import { createCipheriv, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const DATA_DIR = process.env.ARU_PULSE_DIR || "/opt/aru-pulse";
const BUNDLE_PATH = process.env.ARU_PULSE_BUNDLE || join(DATA_DIR, "bundle.json");
const STATE_PATH = process.env.ARU_PULSE_STATE || join(DATA_DIR, "state.json");
const LOGS_PATH = process.env.ARU_PULSE_LOGS || join(DATA_DIR, "logs.json");
const SECRET_PATH = process.env.ARU_PULSE_SECRET || join(DATA_DIR, ".secret");
const PORT = Number(process.env.PORT || 8792);
const TIMEZONE = process.env.TZ || "Asia/Shanghai";

if (!existsSync(DATA_DIR)) {
  mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
}

function loadJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

function loadSecret() {
  if (process.env.ARU_PULSE_TOKEN) return process.env.ARU_PULSE_TOKEN.trim();
  if (existsSync(SECRET_PATH)) return readFileSync(SECRET_PATH, "utf8").trim();
  const generated = randomBytes(12).toString("hex");
  writeFileSync(SECRET_PATH, generated + "\n", { mode: 0o600 });
  return generated;
}

const bundle = loadJson(BUNDLE_PATH, {});
const pingSecret = loadSecret();

function formatTime(d = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).formatToParts(d);
  const m = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hh = m.hour === "24" ? "00" : m.hour;
  return `${m.year}/${m.month}/${m.day} ${hh}:${m.minute}:${m.second}`;
}

function loadState() {
  return loadJson(STATE_PATH, {
    lastPingAt: 0,
    lastEvent: "",
    lastWakeAt: 0,
    idleMinutes: 180,
    quietStartHour: 2,
    quietEndHour: 11
  });
}

function saveState(state) {
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

function loadLogs() {
  return loadJson(LOGS_PATH, []);
}

function appendLog(type, app) {
  const logs = loadLogs();
  const entry = {
    ts: Date.now(),
    time: formatTime(),
    type: String(type || "app_open"),
    app: String(app || "手机")
  };
  logs.unshift(entry);
  if (logs.length > 500) logs.length = 500;
  writeFileSync(LOGS_PATH, JSON.stringify(logs, null, 2));
  return entry;
}

function inQuietHours(state) {
  const h = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: TIMEZONE,
      hour: "2-digit",
      hour12: false
    }).format(new Date())
  ) % 24;
  return state.quietStartHour < state.quietEndHour
    ? h >= state.quietStartHour && h < state.quietEndHour
    : h >= state.quietStartHour || h < state.quietEndHour;
}

async function sendWake(content) {
  if (!bundle.submitURL || !bundle.encryptionKey || !bundle.submitToken || !bundle.triggerId) {
    return { skipped: true };
  }
  const eventId = randomUUID();
  const key = Buffer.from(bundle.encryptionKey, "base64");
  const payload = Buffer.from(
    JSON.stringify({
      schema: "aru.wake-bridge.payload.v2",
      eventId,
      triggerId: bundle.triggerId,
      content: String(content).trim()
    }),
    "utf8"
  );
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const ciphertext = Buffer.concat([cipher.update(payload), cipher.final()]);
  const envelope = {
    schema: "aru.wake-bridge.sealed-event.v1",
    eventId,
    sealedPayload: Buffer.concat([nonce, ciphertext, cipher.getAuthTag()]).toString("base64")
  };
  const res = await fetch(bundle.submitURL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${bundle.submitToken}`,
      "content-type": "application/json"
    },
    body: JSON.stringify(envelope)
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text}`);
  const st = loadState();
  st.lastWakeAt = Date.now();
  saveState(st);
  return { ok: true, eventId };
}

function renderHtml(logs, token) {
  const initLogs = JSON.stringify(logs).replace(/</g, "\\u003c");
  const safeToken = JSON.stringify(token);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>手机使用记录</title><style>body{margin:0;font-family:-apple-system,sans-serif;background:#f5f6f8;color:#1d1d1f;padding:16px}.row{background:#fff;padding:10px 14px;border-radius:10px;margin-bottom:8px;display:flex;justify-content:space-between;font-size:14px}</style></head><body><div id="list"></div><script>const T=${safeToken};function esc(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}function draw(L){document.getElementById("list").innerHTML=L.map(x=>'<div class="row"><span>'+esc(x.app)+' · '+(x.type==="app_close"?"关闭":"打开")+'</span><span>'+esc(x.time)+'</span></div>').join("")}draw(${initLogs});setInterval(async()=>{const r=await fetch("/api/logs?token="+encodeURIComponent(T));if(r.ok){const d=await r.json();draw(d.logs||[])}},12000);</script></body></html>`;
}

setInterval(async () => {
  const st = loadState();
  if (inQuietHours(st)) return;
  if (Date.now() - (st.lastWakeAt || 0) >= (st.idleMinutes || 180) * 60000) {
    try {
      await sendWake("aru-pulse idle check");
    } catch {}
  }
}, 5 * 60000);

createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://localhost");
  if (url.pathname === "/health") {
    return res
      .writeHead(200, { "content-type": "application/json; charset=utf-8" })
      .end(JSON.stringify({ ok: true, count: loadLogs().length }));
  }

  const token = url.searchParams.get("token") || "";
  if (token !== pingSecret) {
    return res.writeHead(401).end("unauthorized");
  }

  if (url.pathname === "/" || url.pathname === "/logs") {
    return res
      .writeHead(200, { "content-type": "text/html; charset=utf-8" })
      .end(renderHtml(loadLogs(), token));
  }

  if (url.pathname === "/api/logs") {
    return res
      .writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "access-control-allow-origin": "*"
      })
      .end(JSON.stringify({ ok: true, logs: loadLogs() }));
  }

  if (url.pathname === "/ping" || url.pathname === "/knock") {
    const ev = url.searchParams.get("event");
    let type = url.searchParams.get("type") || (ev ? ev.split(/\s+/)[0] : "app_open");
    const app =
      url.searchParams.get("app") ||
      (ev ? ev.split(/\s+/).slice(1).join(" ") || "手机" : "手机");

    if (type === "auto") {
      const prev = loadLogs().find((x) => x.app === app);
      type =
        prev && prev.type === "app_open" && Date.now() - prev.ts < 21600000
          ? "app_close"
          : "app_open";
    }

    const entry = appendLog(type, app);
    const st = loadState();
    st.lastPingAt = Date.now();
    st.lastEvent = `${entry.type} ${entry.app}`;
    saveState(st);

    if (url.pathname === "/knock") {
      try {
        const wake = await sendWake(`${entry.time} · ${entry.type} ${entry.app}`);
        return res
          .writeHead(200, { "content-type": "application/json; charset=utf-8" })
          .end(JSON.stringify({ ok: true, entry, wake }));
      } catch (e) {
        return res
          .writeHead(500, { "content-type": "application/json; charset=utf-8" })
          .end(JSON.stringify({ error: e.message }));
      }
    }

    return res
      .writeHead(200, { "content-type": "application/json; charset=utf-8" })
      .end(JSON.stringify({ ok: true, entry }));
  }

  res.writeHead(404).end("Not Found");
}).listen(PORT, "0.0.0.0", () => {
  console.log(`aru-pulse listening on ${PORT}`);
});

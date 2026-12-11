# aru-pulse

零依赖轻量化 iPhone App 打开/关闭使用记录监控与 Aru 外部唤醒服务（Node.js 18+）。

## 功能特点

- **零外部依赖**：仅使用 Node.js 内置模块（`node:http`、`node:fs`、`node:crypto`）。
- **单链接自动切换开/关状态**：iPhone 快捷指令自动化只需配置一条 `type=auto` 请求，服务端自动根据该 App 6 小时内的上一条状态判定 `app_open` / `app_close`。
- **实时看板与 JSON 接口**：内置 `/` 网页看板与跨域 `/api/logs` 接口，方便接入 Aru 房间卡片或由协作者通过 `runCode` 读取。
- **可选 Aru 外部唤醒**：支持 `aru.wake-bridge.sealed-event.v1` AES-256-GCM 加密投递（`/knock` 实时敲门与定时静默巡检）。

## 快速部署

```bash
mkdir -p /opt/aru-pulse && chmod 700 /opt/aru-pulse
cp pulse.mjs /opt/aru-pulse/pulse.mjs
openssl rand -hex 12 > /opt/aru-pulse/.secret && chmod 600 /opt/aru-pulse/.secret
```

如需启用 Aru 外部唤醒，将导出凭据保存为 `/opt/aru-pulse/bundle.json`（参考 `bundle.example.json`）。

使用 systemd 常驻运行：

```ini
[Unit]
Description=Aru Pulse Monitor
After=network-online.target

[Service]
WorkingDirectory=/opt/aru-pulse
ExecStart=/usr/bin/node /opt/aru-pulse/pulse.mjs
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

## iPhone 快捷指令配置

1. 打开「快捷指令」→「自动化」→ 新建「App」自动化。
2. 同时勾选「已打开」与「已关闭」，选择「立即运行」并关闭运行通知。
3. 添加动作「获取 URL 的内容」，填写：
   `https://你的域名/ping?token=你的TOKEN&type=auto&app=抖音`

# FreeToken

免费大模型额度情报 + 登录领取 + CC Switch 配置管理 + 本地智能路由网关。

- **桌面端（Electron + React）**：`apps/desktop`，使用说明见 [docs/desktop.md](docs/desktop.md)。
- **共享核心与网关**：`packages/core`（路由引擎 / schema / 配置构建器）、`packages/gateway`（Hono 本地网关与协议翻译）。
- **情报后端（纯 PHP + JSON 文件，无数据库）**：`backend/`，宝塔部署见 [docs/baota-deploy.md](docs/baota-deploy.md)，OpenAPI 契约见 [contracts/intel.openapi.yaml](contracts/intel.openapi.yaml)。

## 快速开始

```bash
pnpm install
pnpm dev          # 启动桌面端（开发模式）
pnpm test         # core / gateway / desktop 测试
pnpm typecheck
pnpm lint
```

Windows 打包：

```powershell
$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'
pnpm --filter @freetoken/desktop package:win
```

安装包输出到 `apps/desktop/release/FreeToken-Setup-<version>-x64.exe`。

## 核心能力

- **情报中心**：自动同步后端发现的免费额度活动、免费模型与平台；支持提交活动链接分析；离线可用（内置快照）。
- **登录领取**：独立会话内嵌浏览器 + 领取攻略步骤；登录 / 验证码 / 人机验证由用户手动完成，不绕过平台风控。
- **客户端配置**：一键为 OpenCode / Claude Code / Codex CLI 写入本地网关配置（自动备份、差异预览、可一键移除）。
- **本地网关**：`127.0.0.1:18610`，虚拟模型 ID（`ft-auto` / `ft-free` / `ft-normal` / `ft-fast` / `ft-smart` / `ft-reasoning` / `ft-x-*`），OpenAI Chat、Anthropic Messages、Responses 入站兼容；普通模式按供应商顺序，免费模式只在免费模型间自动切换，全部不可用时返回 429，绝不静默回退付费。
- **用量统计**：tokens / 费用 / 请求次数折线图与柱状图、按供应商与模型聚合、最近请求记录。
- **版本管理与更新提示**：从 GitHub Releases 自动检查新版本，发现新版本时弹窗提示，提供安装包 / Release 页面下载入口；可在设置中关闭自动检查或手动检查。
- **PHP 情报后端**：零依赖纯 PHP 程序，数据全部保存在 `data/*.json` 文件里，不需要 Composer / MySQL / Redis / Supervisor / Node；只需一个 `DEEPSEEK_API_KEY`（DeepSeek Search / Fetch / JSON Output），宝塔上只需 PHP + Nginx + 一条每 10 分钟计划任务。

## 数据与安全

- 桌面端数据保存在 `%APPDATA%\FreeToken\freetoken.sqlite`（macOS 为 `~/Library/Application Support/FreeToken`）；供应商 API Key 通过系统安全存储（DPAPI / Keychain）加密保存。
- 本地网关 Token 首次启动生成（`ft-local-` + 36 位十六进制），所有 `/v1/*` 请求都必须携带。
- 后端写接口使用 `INTEL_API_KEY` 鉴权；上报只包含平台、结果与错误码，不含任何凭证或对话内容。

更多细节（页面说明、路由策略、虚拟模型、协议支持、数据位置、常见问题）见 [docs/desktop.md](docs/desktop.md)。

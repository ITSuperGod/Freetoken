# Ftoken Desktop 使用说明

Ftoken Desktop 是一个 Electron 桌面端，把四件事放在一个窗口里完成：

1. **免费额度情报**：同步自建 PHP 后端（或离线使用内置快照）的免费大模型 Token 活动、免费模型与平台信息，支持提交活动链接分析。
2. **登录领取**：内嵌浏览器按平台持久化登录态并自动恢复上次页面；页面出现 API Key 时自动加密保存并导入供应商、同步本地网关；登录、短信/邮箱验证、人机验证仍由你手动完成。
3. **客户端配置（CC Switch）**：一键把 OpenCode / Claude Code / Codex CLI 的模型配置指向本地网关，写入前自动备份，随时可移除。
4. **本地智能路由网关**：客户端只认识虚拟模型 ID（`ft-auto` / `ft-free` 等），网关映射到真实上游模型、自动切换与冷却，并记录 token / 费用折线图。
5. **版本管理与更新提示**：从 GitHub Releases 自动检查新版本，发现新版本时弹窗展示更新说明与下载入口。

## 目录结构

```
apps/desktop        Electron 桌面端（主进程、预加载、渲染进程、内嵌网关入口、测试）
packages/core       共享类型 / 路由引擎 / 情报 schema / 客户端配置构建器
packages/gateway    Hono 本地网关（OpenAI 兼容 + Anthropic + Responses 协议转换与 SSE 翻译）
backend             纯 PHP + JSON 文件存储的情报后端（见 docs/baota-deploy.md）
contracts           后端 OpenAPI 契约
docs                部署与使用文档
```

## 开发环境

- Node.js 22+（开发使用 24）
- pnpm 12（仓库根目录 `packageManager` 已固定）
- Windows 打包需要能下载 Electron 与 NSIS 二进制；`package:win` 脚本默认使用 npmmirror 镜像，外部已设置环境变量时尊重外部配置：

```powershell
# 默认已内置，无需手动设置；如需覆盖：
$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'
```

```bash
pnpm install
pnpm dev            # 启动 Electron（electron-vite dev）
pnpm build          # 构建主进程 / preload / 渲染进程 / 网关到 apps/desktop/out
pnpm typecheck      # 全 workspace 类型检查
pnpm test           # core / gateway / desktop 单元测试
pnpm lint           # ESLint
pnpm --filter @freetoken/desktop package:win   # 构建并生成安装包与差异更新资源到 apps/desktop/release
```

> 打包配置位于 `apps/desktop/electron-builder.yml`：x64 NSIS 安装包，`asar: false`（使 `resources/app` 成为可按文件替换的真实目录）。产物包括 `Ftoken-Setup-<version>-x64.exe`、`Ftoken-app-<version>.json`（差异清单）与 `Ftoken-app-<version>.bin.gz`（按文件独立 gzip 分块的差异文件包）。应用图标使用 `apps/desktop/build/icon.ico` 与 `icon.png`（由设计标志生成），未配置代码签名。

情报服务地址由客户端内置写死（`apps/desktop/src/shared/config.ts`），不是用户配置项，也不在界面中展示；后端仅管理员可通过独立后台（密码登录）访问。后端不可达时情报、路由、客户端配置仍可离线使用。

## 页面与功能

### 情报中心

- 展示后端快照中的活动、免费模型、平台和截止时间，可按类型 / 平台 / 状态筛选。
- 自动定时同步（默认 15 分钟，可在设置修改）；有增量事件与未读提示。
- 首次启动使用打包内置的 `intel-snapshot.json`；后端不可达时保留本地缓存并显示离线提示。
- 「分析链接」提交任意活动页 URL 给后端，后端同步调用 DeepSeek Fetch/Chat 抽取（最长约 2 分钟），管理员在 `/admin` 审核后才会发布到快照。
- 活动详情展示原文证据与领取攻略；过期或多次被上报失效的活动会被后端标记待复核。

### 登录领取

领取页自动完成「打开平台 → 获取 Key → 导入供应商」，默认只突出当前该做的一件事，其余内容收在「详细攻略步骤、日志与结果回报」里：

1. **打开并登录平台**：在左侧选择活动（或在情报详情点击「一键开始领取」会自动打开平台页面），中间内嵌 `WebContentsView` 打开平台控制台/登录页；左栏支持点击顶部折叠按钮收起/展开，给浏览器留出更多空间。登录、验证码、短信/邮箱验证由你亲自完成。
2. **按指引创建 API Key**：攻略只有文字指引时不再逐步暂停等确认，完整清单直接展示在右侧；结构化攻略会在页面加载完成后自动执行，只有需要人工的步骤才暂停提示。
3. **自动保存并导入供应商**：页面出现 API Key 时自动识别（输入框/展示框/文本节点），加密保存到本地并自动创建/更新供应商、同步本地网关，无需再点导入；没有识别到时也可以手动粘贴 Key，粘贴后自动保存并导入。
4. **登录状态持久化**：每个平台使用独立持久化分区（`persist:platform-<slug>`），Cookie 变化、导航、定时（约 6 秒）与退出前都会刷盘 `flushStorageData` / `cookies.flushStore`；下次启动进入「登录领取」会自动恢复上次打开的平台页面与地址，无需重复登录。也可点「重新打开页面」回到平台控制台，或点「关闭页面」关闭视图并清除自动恢复记录（平台登录态仍保留）。

- 地址栏可直接输入网址并回车，在当前内嵌浏览器中打开；页面内链接、新窗口链接，以及情报详情里的来源页面 / 平台官网 / 原文证据链接都会一键在「登录领取」的内嵌浏览器中打开，不再跳转到系统浏览器。
- **自动识别与防误判**：只接受 `sk-...` / `sk-or-v1-...` / `gsk_...` / `AIza...` / `hf_...` / `napi_...` / `pplx-...` 等 Key 格式，或在带有「API Key / 密钥 / 令牌」提示的输入框中的高熵字符串；会过滤占位符（`xxxxxx`、`example`、`your_key` 等）、掩码 `****`、链接与普通文本。
- 攻略步骤支持 `goto / click / fill / wait / waitFor / assertText / extract / human`；`human` 步骤会暂停并显示提示，等你完成后点「继续」；执行中可中止并保留当前页面和登录会话。
- 支持工具栏左右按钮、鼠标横向拖动、触控板横向滚动与 `Shift + 滚轮` 横向滑动页面。
- **平台密钥本地保存与剩余额度**：自动捕获或手动粘贴的 Key 会使用 `safeStorage` 加密保存到本地（仅元数据表保存尾号/状态）。之后可随时点击「查询剩余额度」：支持 DeepSeek、SiliconFlow、OpenRouter 余额接口，以及通用 `/user/balance`、`/models` 验证；其它平台会按本地配置额度与本地用量估算。若平台返回 401/403 或过期错误，会标记「已过期」并提示「重新登录平台获取新 Key」。
- **自动获取模型 ID**：捕获 Key 后、一键导入供应商前（以及供应商列表的刷新按钮、编辑框的「自动获取模型 ID」按钮）会自动调用平台 `/models` 接口（OpenAI/Anthropic/Gemini 等常见返回格式，依次尝试 `<Base URL>/models`、`/v1/models`、`/models`），把获取到的模型 ID 合并保存到平台密钥记录与供应商配置并同步本地网关；若自动获取失败，右侧密钥卡片会显示失败原因，仍可手动获取或粘贴模型 ID。已保存的供应商在编辑框中留空模型时也会自动尝试获取一次。
- **一键导入（手动兜底）**：右侧「API Key 与一键导入」仍可手动粘贴 Key、更换已保存的 Key，或点「一键导入到供应商」/「更新供应商配置」（也会在「供应商 → 从情报导入」中提供同样入口），用已保存密钥、API Base URL、自动获取的模型 ID 与额度创建或更新供应商并同步本地网关。
- 不绕过验证码、不模拟破解风控；成功 / 失败可在「详细攻略步骤、日志与结果回报」中上报后端 `/api/v1/intel/reports`（离线时排队，联网后自动补报）。
- 内嵌浏览器只允许 http/https 导航。

### 客户端配置（CC Switch）

| 客户端 | 配置文件 | 说明 |
| --- | --- | --- |
| OpenCode | `~/.config/opencode/opencode.json` | 写入 `provider.freetoken`（`@ai-sdk/openai-compatible`，baseURL 指向本地网关 `/v1`），可选将默认模型设为 `freetoken/auto` |
| Claude Code | `~/.claude/settings.json` | 设置 `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_MODEL=ft-auto` / `ANTHROPIC_SMALL_FAST_MODEL=ft-fast` |
| Codex CLI | `~/.codex/config.toml` | 写入 `[model_providers.freetoken]`（`wire_api = "responses"`，base_url 指向本地网关 `/v1`）。如曾写入旧版 `chat` 配置，请重新写入并重启 Codex。 |
| Gemini CLI | `~/.gemini/settings.json` | 仅展示手动配置参考（Claude/Gemini 的专用接口不在 V1 自动写入范围） |

- 写入前显示差异预览（未保存变更），采用「临时文件 + rename」原子写入。
- 原文件存在时先备份为 `<file>.freetoken-<时间戳>.bak`；重复写入内容未变化时不会产生新备份。
- 原文件 JSON / TOML 解析失败时拒绝覆盖并报错，原文件保持不变。
- 「移除 Ftoken 配置」只删除本工具写入的字段，不影响其它配置。

### 模型路由与本地网关

网关由 Electron `utilityProcess` 启动，只监听 `127.0.0.1`（默认端口 `18610`），使用本机 Token（`ft-local-` + 36 位十六进制）鉴权；请求头支持 `Authorization: Bearer <token>` 与 `x-api-key: <token>`。

支持的入站接口：

- OpenAI：`POST /v1/chat/completions`、`GET /v1/models`
- Anthropic：`POST /v1/messages`、`POST /v1/messages/count_tokens`（含 SSE 与 `tool_use` 翻译）
- OpenAI Responses：`POST /v1/responses`（含 `response.*` 事件流）
- `GET /healthz`、`GET /`

虚拟模型：

| 模型 ID | 行为 |
| --- | --- |
| `ft-auto` / `auto` / `freetoken/auto` / `ft/auto` | 跟随当前模式：普通模式按供应商顺序，免费模式只用免费模型 |
| `ft-free` | 始终只用勾选「免费」的模型，额度耗尽 / 限流自动换下一个；全部不可用时返回 429 `free_exhausted`，**绝不静默回退到付费模型** |
| `ft-normal` | 始终按供应商优先级顺序使用所有已启用模型 |
| `ft-fast` / `ft-smart` / `ft-reasoning` | 仅使用带对应标签的模型 |
| `ft-x-<name>` | 用户自定义别名（可配置多个目标，按顺序路由） |
| `<provider>/<model>` | 强制指定供应商的某个模型 |
| 其它 | 按模型 ID 在所有已启用供应商中查找匹配项 |

路由与响应头：

- 响应头会带上 `x-freetoken-target`（`providerId/model`）、`x-freetoken-mode`、`x-freetoken-attempts`、`x-freetoken-model`（客户端请求的虚拟 ID）、`x-freetoken-provider`。
- 上游响应体中的 `model` 字段会还原为客户端请求的虚拟模型 ID。
- 普通模式：会话粘性 15 分钟；402 / 额度类错误标记耗尽直到重置；404 冷却 5 分钟；5xx 指数退避。单次请求默认最多向 3 个目标发送，切换前分别等待 250、500 毫秒。
- **上游调用保护（v0.5.1）**：在「供应商」编辑页按套餐填写并发（默认 2）、RPM、TPM（留空不限）。默认每个供应商独立，跨供应商配置同一账号时填写相同共享组名，组内取最严限额。限定用途禁止网关转发及连接测试；免费套餐标记不修改模型的免费属性。保护范围为本地网关的推理请求与连接测试，不包括直接请求上游的其他软件或模型目录、余额查询。
- 近 60 秒按请求开始计 RPM，TPM 按输入估算和显式输出上限预留，响应结束后按上游用量或估计值保留 60 秒。估算可能与上游不同。「模型路由」每 5 秒刷新统计。每组最多排队 32 个请求，按到达顺序等待最多 65 秒，连接测试不排队。配置更新会取消等待中的请求。
- 401 暂停共享组，请检查密钥后重置；403 停止本次转发并标记目标失效。429 整组按 Retry-After 冷却（缺省 30 秒），可切换其他可用组。组级统计、冷却和排队仅在网关进程内保留。
- 模型和共享组分别统计连续故障。网络或 5xx 连续失败 3 次才暂停，默认网络 5 秒、服务端 30 秒，模型持续返回 5xx 时延长等待。可在「设置 → 本地网关 → 模型故障冷却」关闭或调整时长（1–300 秒）。手动测试跳过本地故障冷却，仍遵守上游要求的等待时间、共享组限流及并发限制。
- 免费模式：在免费模型间按优先级切换，并结合额度账本（可配置 tokens / requests / 金额、重置周期与时区、软限制比例）与观测用量；被限流或额度用尽自动切换下一个。
- 运行状态持久化在本地数据库（重启后仍保留冷却与额度消耗），可在「模型路由」页查看原因、手动重置或修正额度。

### 供应商管理

- 供应商列表支持按名称 / slug / 地址 / 备注搜索，也支持单个折叠或「全部展开 / 全部收起」；模型数超过 16 个的供应商默认折叠并展示免费模型摘要，便于快速查看下一个供应商。
- 编辑供应商时可搜索模型 ID / 显示名 / 标签，并按全部 / 免费 / 已启用 / 已停用筛选、批量设为免费或取消免费；大型模型列表默认分页显示，支持「显示更多 / 显示全部结果」。
- 「免费」复选框与模型标签中的 `free` 会双向同步：取消免费并保存后会真正从免费模型列表中移除，主进程保存时也会清理残留的 `free` 标签，确保供应商卡片、免费模型列表与本地网关免费模式一致。

### 用量统计

- 记录每次经网关的请求：请求模型、实际模型、供应商、模式、输入/输出/缓存 tokens、费用估算（按供应商配置的单价，CNY/USD 分列）、延迟、是否流式、尝试次数、状态与错误码。
- 折线 / 柱状图：tokens 趋势、费用趋势、请求次数与成功数分布；可按 24 小时 / 7 天 / 30 天 / 全部切换。
- 明细表：按供应商、模型、模式聚合，以及最近请求记录；支持清空。

### 设置

- 情报服务：内置地址展示、测试连接、立即同步、同步间隔。
- 本地网关：监听端口（1024–65535）、Token 显示/复制/重新生成、开机自动启动、保存并重启网关。
- 版本管理与更新：展示当前版本，自动或手动从 GitHub Releases（`ITSuperGod/Freetoken`）检查新版本；发现新版本时弹出更新说明，安装版 Windows 可应用内文件级差异更新（只下载并替换变更文件）并自动重启，同时保留完整安装包兜底。
- 数据目录与客户端配置路径、快速开始指引、安全说明。

### 版本管理与更新提示

- 更新信息来自 GitHub Releases API（`https://api.github.com/repos/ITSuperGod/Freetoken/releases`），应用启动约 2 秒后自动检查一次，此后每 6 小时检查一次；可在「设置 → 版本管理与更新」关闭自动检查或手动点击「检查更新」。
- 版本比较使用语义化版本（支持 `v0.2.0` / `0.2.0` 等 tag，忽略草稿和无法解析的标签，优先正式版）。当 GitHub 上最新 Release 版本高于当前应用版本时，会在应用内弹窗提示，展示版本号、发布时间、更新说明与推荐安装包信息。
- 弹窗与设置页提供「立即差异更新 / 立即更新」按钮：新版本 Release 带 `Ftoken-app-<version>.json` 与 `Ftoken-app-<version>.bin.gz` 且当前 `resources/app` 为真实目录时，先下载并校验差异清单（大小 + SHA-256），对比本地文件找出新增 / 变更 / 需删除的文件，然后通过 HTTP Range 仅下载变更文件的 gzip 分块（服务器忽略 Range 返回 200 时自动改为一次下载完整差异文件包），逐文件校验大小与 SHA-256 并暂存；点击安装后在 `%APPDATA%\Ftoken\updates` 内备份受影响文件、替换变更文件并清理旧文件，任何一步失败自动回滚，成功后重启应用进入新版本，本地配置与数据库会保留。
- 若差异清单一律不可用（无差异资源、`app.asar` 旧安装、本地目录不可写等）或差异下载 / 校验失败（用户主动取消除外），会自动回退到完整安装包：流式下载推荐 NSIS 安装包到 `%APPDATA%\Ftoken\updates`，校验大小与 GitHub Release 提供的 SHA-256 摘要后，自动退出应用并静默运行 NSIS 安装器（`/S --updated --force-run`），安装完成后自动重新拉起新版本。v0.4.1 及更早版本仅识别完整安装包，因此升级到 v0.5.0 需要一次完整安装包更新，之后即可享受文件级差异更新。
- 所有更新资源（差异清单、差异文件包、完整安装包）下载均优先走镜像加速站（默认 `https://gh-proxy.com/`、`https://ghfast.top/`），某个镜像失败、超时或返回内容校验不通过时自动尝试下一个镜像，最后回退 GitHub 直连；可用环境变量 `FTOKEN_UPDATE_MIRRORS` 覆盖镜像前缀列表（逗号分隔，设为 `off` 表示仅 GitHub 直连）。
- 下载过程中可取消并回到待更新状态；校验失败、网络错误或安装启动失败会显示可读错误并支持重试，同时保留「查看 Release 页面 / 手动下载」入口。开发模式或非 Windows 环境不支持静默覆盖安装，仍回退为浏览器下载。
- 同一版本在一次应用运行期间只自动弹窗一次；关闭弹窗后可通过侧边栏底部「发现新版本」提示或设置页再次打开，侧边栏会同步展示下载进度 / 待安装 / 安装中状态。
- 检查结果会缓存 10 分钟并持久化最近一次成功结果；GitHub 不可达、请求超时或匿名 API 频率受限时只显示可读错误，不影响情报、领取、网关等其它功能。可通过环境变量 `GITHUB_TOKEN` 提高 GitHub API 请求限额。

## 热键与交互说明

- 网关 Token 首次启动自动生成并持久化；重新生成或修改端口后会自动重启网关，并更新客户端配置预览（已写入的客户端配置需重新点一次「一键写入配置」）。
- 供应商 API Key 使用 Electron `safeStorage`（Windows DPAPI / macOS Keychain）加密后保存在本地 `secrets` 表；不可用时退化为本地 base64 编码并在安全说明中提示。渲染进程永远不会拿到明文 Key。

## 数据与安全

- 数据目录：Windows 为 `%APPDATA%\Ftoken`，macOS 为 `~/Library/Application Support/Ftoken`。从旧版 `FreeToken` 升级时会自动复制旧数据目录并迁移数据库文件名。核心数据库 `ftoken.sqlite`（sql.js WASM，内存运行、事务后原子写盘 `tmp + rename`，损坏时自动备份并以空库启动）。
- 本地数据库存有：设置、加密后的密钥（供应商 API Key 与平台密钥）、供应商与模型、自定义别名、用量记录、运行状态与冷却、情报快照/事件缓存、分析提交缓存、待补报队列、领取日志、平台密钥元数据。
- 网关只监听 `127.0.0.1`，所有 `/v1/*` 与 `/healthz` 之外的业务接口都校验本地 Token。
- 情报后端只接收链接分析请求与匿名领取成功/失败上报（平台、offer id、错误码、版本号等），不包含任何 API Key、Cookie 或对话内容。
- 领取用内嵌浏览器启用 `sandbox` 与 `contextIsolation`，仅注入页面滑动交互辅助脚本，不读取或导出平台登录 Cookie；提取到本地的平台密钥仅保存在本机加密存储中，用于余额查询、一键导入供应商及本地网关调用，恢复登录提示不会上传任何密钥。

## 测试

```bash
pnpm --filter @freetoken/core test
pnpm --filter @freetoken/gateway test
pnpm --filter @freetoken/desktop test
php backend/tests/run.php
```

- core：路由引擎、虚拟模型解析、情报 schema、客户端配置构建、用量聚合等。
- gateway：OpenAI / Anthropic / Responses 协议与 SSE 翻译、重试切换、免费模式不回退付费、响应头与别名还原。
- desktop：设置、密钥存储、供应商 CRUD、平台密钥保存/余额查询/一键导入、客户端配置写入/备份/回滚、用量统计、情报同步/离线队列、版本比较与 GitHub Release 更新检查、镜像回退、差异清单校验 / 分块下载 / 应用与回滚等主进程服务（使用临时 sql.js 数据库与模拟 fetch）。

## 常见问题

- **端口被占用 / 网关启动失败**：在「模型路由」页查看网关日志，并在「设置」里换一个端口后保存重启。
- **客户端连接 401**：确认客户端配置里的 Token 与「设置 → 本地网关」当前 Token 一致（重新生成 Token 后需要重新写入客户端配置）。
- **免费模式报 `free_exhausted`**：所有免费模型都在冷却或额度耗尽，免费模式不会回退到付费模型；等待重置或到「模型路由 → 目标运行状态」手动重置 / 修正额度，或切到普通模式。
- **客户端配置被手动改过**：在「客户端配置」页重新预览并写入即可，旧文件仍保留在 `.freetoken-*.bak` 备份中。
- **应用图标**：桌面端侧边栏、窗口、安装包与快捷方式均使用 Ftoken 标志；构建资源为 `apps/desktop/build/icon.ico` / `icon.png`，替换后重新打包即可。
- **检查更新失败 / 提示暂无 Release**：检查网络能否访问 GitHub API；公开仓库需先在 GitHub 创建 Release（tag 使用语义化版本，例如 `v0.5.0`）并上传 `Ftoken-Setup-<version>-x64.exe`、`Ftoken-app-<version>.json` 与 `Ftoken-app-<version>.bin.gz`，新版本才会推送给旧版本客户端。
- **镜像不可用或下载较慢**：默认镜像站为第三方 GitHub 文件代理，可能偶发不可用；客户端会自动切换下一个镜像并回退 GitHub 直连。如需强制直连可设置 `FTOKEN_UPDATE_MIRRORS=off`。
- **应用窗口 / 进程意外退出**：主进程会把启动、单实例、退出原因与未捕获异常写入 `%APPDATA%\Ftoken\logs\main.log`（超过 512 KB 自动轮转为 `main.log.1`）；渲染进程崩溃会自动重载界面，未捕获异常会记录日志并尽量保持应用运行。若仍出现退出，可把该日志用于定位。注意：同一时间只允许运行一个 Ftoken 实例，再次启动只会聚焦已有窗口。

## 发布新版本

1. 修改根目录与 `apps/desktop/package.json` 的 `version`（例如 `0.5.0`），提交并推送代码。
2. 打包：`pnpm --filter @freetoken/desktop package:win`（自动启用镜像），在 `apps/desktop/release/` 生成：
   - `Ftoken-Setup-<version>-x64.exe`
   - `Ftoken-app-<version>.json`
   - `Ftoken-app-<version>.bin.gz`
3. 在 GitHub 仓库 `ITSuperGod/Freetoken` 创建新 Release（不要覆盖旧 Release 资产），tag 填 `v<version>`，上传以上三个文件并填写更新说明。
4. 旧版本客户端会在下次启动或打开「设置 → 检查更新」时发现该 Release 并弹窗提示：v0.5.0 起点击「立即差异更新」仅下载发生变化的文件并替换重启；首次从 v0.4.1 及更早版本升级时自动使用完整安装包，升级到 v0.5.0 后后续版本即可使用文件级差异更新。

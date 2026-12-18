# FreeToken Intel 后端部署（宝塔面板）

后端是**零依赖的纯 PHP 单目录程序**：不需要 Composer、Laravel、MySQL、Redis、Supervisor、Node 或 Chromium。
所有数据保存在 `backend/data/` 下的 JSON 文件里，**没有数据库、没有迁移、没有队列**。

- 运行数据：`backend/data/state.json`（平台、活动、候选、提交、事件、上报）
- 对外快照：`backend/data/intel-snapshot.json`（`GET /api/v1/intel/snapshot` 直接返回它）
- 配置：`backend/config.php`（从 `config.example.php` 复制）

## 1. 环境要求

宝塔软件商店安装：

- PHP **8.1+**（推荐 8.3 / 8.4），只需默认开启的 `curl`、`mbstring`、`json`、`session` 扩展
- Nginx（宝塔自带即可）
- 不需要安装 MySQL、Redis、Composer

## 2. 上传代码

把仓库中的 `backend/` 目录上传到 `/www/wwwroot/freetoken-backend`（目录名随意，下文以此为例），确保包含：

```
backend/
├── bin/run.php              # 计划任务入口
├── public/index.php         # API + 管理后台入口（站点运行目录）
├── public/.htaccess
├── src/                     # 全部业务代码（纯 PHP）
├── config.example.php
├── data/                    # 运行数据（自动生成，需可写）
└── tests/run.php
```

> **注意**：站点根目录/运行目录必须指向 `backend/public`，不要把项目根目录暴露到 Web，否则 `config.php` 和 `data/` 可能被直接访问。

## 3. 配置 `config.php`

```bash
cd /www/wwwroot/freetoken-backend
cp config.example.php config.php
```

编辑 `config.php`（只有一个 AI Key 必填）：

```php
return [
    // 唯一必填：DeepSeek 官方 API Key（Search / Fetch / Chat 全部走它）
    'deepseek_api_key' => 'sk-你的key',
    'deepseek_base_url' => 'https://api.deepseek.com',
    'deepseek_model' => 'deepseek-flash',

    // 后端写接口 Key（可选；桌面端不提供用户配置，若启用需同步改 apps/desktop/src/shared/config.ts 里的内置值）
    'intel_api_key' => '自己生成一串足够长的随机字符串',

    // 管理后台 /admin 登录密码，务必修改
    'admin_password' => '换成强密码',

    // 可选：留空会自动使用当前访问域名
    'app_url' => '',

    'timezone' => 'Asia/Shanghai',
    'http_timeout' => 120,

    // 搜索发现间隔（分钟，默认 3 小时）；每次最多新增分析 20 条
    'search_interval_minutes' => 180,
    'search_max_new' => 20,
    'source_fetch_limit' => 10,
    'analyze_max' => 10,
];
```

也可以用环境变量覆盖：`DEEPSEEK_API_KEY`、`DEEPSEEK_BASE_URL`、`DEEPSEEK_MODEL`、`INTEL_API_KEY`、`ADMIN_PASSWORD`、`APP_URL`、`FREETOKEN_DATA_DIR`。

设置目录权限（宝塔 PHP-FPM 一般以 `www` 用户运行）：

```bash
chown -R www:www /www/wwwroot/freetoken-backend
chmod 640 /www/wwwroot/freetoken-backend/config.php
```

## 4. 宝塔站点设置

宝塔 → 网站 → 添加站点（PHP 项目）：

- 域名：你的域名（开启 HTTPS / Let's Encrypt）
- 根目录：`/www/wwwroot/freetoken-backend/public`
- PHP 版本：8.3（或 8.4 / 8.2）
- 伪静态（Nginx）：

```nginx
location / {
    try_files $uri $uri/ /index.php?$query_string;
}
```

**同步分析超时设置（重要）**：桌面端提交链接分析时，后端会在一次请求内调用 DeepSeek Fetch + Chat，通常十几秒完成，最慢约 2 分钟。请在宝塔站点「配置文件」的 `server { ... }` 内加上：

```nginx
fastcgi_read_timeout 300s;
```

并确认 PHP 配置里 `max_execution_time` 不小于 300（程序内部也会对分析请求调用 `set_time_limit(0)`）。

## 5. 初始化（无需数据库）

第一次访问任意接口或执行计划任务时，程序会自动生成：

- `data/state.json`：预置 27 个主流平台、6 个搜索词、9 个官方来源页面，活动为空
- `data/intel-snapshot.json`：空白快照

不需要执行任何迁移或种子命令。

## 6. 定时任务（宝塔 → 计划任务）

添加一个「Shell 脚本」任务，执行周期 **每 10 分钟**（不用每分钟）：

```bash
/www/server/php/83/bin/php /www/wwwroot/freetoken-backend/bin/run.php >> /www/wwwroot/freetoken-backend/data/cron.log 2>&1
```

> 宝塔 PHP 8.3 的 CLI 路径通常是 `/www/server/php/83/bin/php`；PHP 8.4 改成 `84`。

这一条命令会自动判断哪些任务到期并执行（未到期自动跳过，并用文件锁避免重叠）：

1. **搜索发现**：默认每 3 小时用 DeepSeek Search 按搜索词发现新链接，写入提交队列（`search_interval_minutes`，默认 180）。搜索调用失败时不会推进 `last_search_at`，下一次计划任务会自动重试。
2. **来源监控**：按每个来源的 `fetch_interval_minutes`（种子默认 720 分钟）用 DeepSeek Fetch 检查官方价格/文档页，内容变化时重新分析。
3. **分析队列**：把待处理提交逐条同步抓取 + DeepSeek 抽取为待审核候选（每次最多 `analyze_max` 条）。

`cron.log` 只在运行时追加一行摘要，可定期清空。

## 7. 管理后台

访问 `https://你的域名/admin`，用 `config.php` 里的 `admin_password` 登录。

- **待审核候选**：查看 DeepSeek 抽取出的活动、原文逐字证据、领取攻略；点「审核通过并发布」后活动与事件才会写入 `intel-snapshot.json`；也可以拒绝。
- **提交记录**：查看桌面端提交的链接、搜索/来源抓取产生的提交、状态和错误。
- **已发布活动**：查看当前生效的活动列表。
- **运行状态**：查看配置是否完整、最近搜索/抓取时间，也可以点「立即运行一次采集」。

也可以在桌面端点「分析链接」后，点击结果卡片上的「审核页面」直接打开后台。

## 8. 首次验证

```bash
cd /www/wwwroot/freetoken-backend
/usr/bin/php8.3 tests/run.php          # 可选：70 条断言自测（不需要真实 DeepSeek Key）
/www/server/php/83/bin/php bin/run.php  # 手动跑一次计划任务
```

- 打开 `https://你的域名/api/v1/intel/snapshot` 应看到 JSON（含 27 个平台）。
- 桌面端情报后端地址已内置为 `http://token.itbaike.cn`（见 `apps/desktop/src/shared/config.ts`），启动后会自动同步；可在「设置 → 情报服务」点「测试连接」验证。
- 在桌面端提交一条活动链接：后端同步返回抽取结果，审核通过后桌面端下次同步即可看到新活动。
- 若配置了 `INTEL_API_KEY`，写接口（analyze / reports）必须携带 `X-Api-Key` 或 `Authorization: Bearer <key>`，否则返回 401；桌面端内置值需与服务端一致。

## 9. 本地运行 / 调试

```bash
cp backend/config.example.php backend/config.php
# 编辑 config.php 或设置环境变量 DEEPSEEK_API_KEY=...
php -S 127.0.0.1:8000 -t backend/public backend/public/index.php
```

Windows PowerShell 示例：

```powershell
$env:DEEPSEEK_API_KEY='test-key'
$env:DEEPSEEK_BASE_URL='http://127.0.0.1:28802'   # 可指向本地 mock
php -S 127.0.0.1:8000 -t backend/public backend/public/index.php
```

运行测试：

```bash
php backend/tests/run.php
```

## 10. 桌面端内置快照

桌面端安装包可以内置一份初始快照：把服务器上的 `backend/data/intel-snapshot.json` 复制到桌面端 `apps/desktop/resources/intel-snapshot.json` 后重新打包即可。

## 11. 备份 / 升级 / 重置

- **备份**：只需备份 `config.php` 和 `data/` 目录。
- **升级代码**：覆盖 `src/`、`public/`、`bin/`、`tests/` 即可，保留 `config.php` 与 `data/`。
- **重置数据**：删除 `data/state.json`、`data/intel-snapshot.json`、`data/rate-limit/`，下次请求会自动重新生成初始数据。
- **查看数据**：`data/state.json` 就是全部数据，可直接用编辑器或 `jq` 查看。

## 12. 常见问题

- **接口返回 500 / “数据目录不可写”**：确认 `backend/data/` 对 `www` 用户可写：`chown -R www:www backend/data`。
- **链接分析 504 Gateway Timeout**：Nginx 加上 `fastcgi_read_timeout 300s;`，并确认 PHP 的 `max_execution_time` / `request_terminate_timeout` 足够大。桌面端已把该请求超时设为 300 秒。
- **提示 `DEEPSEEK_API_KEY 未配置`**：检查 `config.php` 的 `deepseek_api_key`，或服务器环境变量是否正确传递；纯 PHP 无需清缓存。
- **写接口 401**：服务端启用了 `INTEL_API_KEY`，但桌面端内置 Key（`apps/desktop/src/shared/config.ts` 的 `INTEL_API_KEY`）不一致；或者你的站点在加写鉴权后建议对桌面端用户使用同一个内置值。
- **管理后台登录后又跳回登录页**：确认 PHP session 目录（宝塔 PHP 配置的 `session.save_path`）可写，浏览器允许该站点 Cookie。
- **计划任务没执行搜索**：搜索默认 3 小时一次（`search_interval_minutes`）、来源默认 12 小时一次，未到期会跳过；看 `backend/data/cron.log` 或后台「运行状态」的最近运行/搜索时间。后台若出现「计划任务最近 30 分钟内没有运行记录」，说明宝塔计划任务路径或 PHP 版本不对；也可以在后台点「立即运行一次采集」。
- **搜到候选但桌面端没有活动**：搜索/分析只会把结果放入「待审核候选」，需要在 `/admin` 逐条点击「审核通过」后才会进入快照并推送到桌面端。
- **DeepSeek 费用**：Search / Fetch 每 1000 次成功请求 5 元，失败/空结果不计费；抽取使用 `deepseek-flash` 的 JSON Output，空闲时段价格减半。默认每 3 小时搜索 6 个搜索词、每次最多新增 20 条分析，日成本一般在分/毛级别。
- **安全**：站点运行目录必须是 `public/`；设置 `intel_api_key`；修改 `admin_password`；不要把生产 `config.php` 提交到 Git。
- **并发**：数据文件通过 `.lock` 文件锁串行读写并原子替换；计划任务有 `run.lock` 防止重叠。单机自用足够，不建议多实例同时挂同一份数据目录。

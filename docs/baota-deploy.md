# FreeToken Intel 后端部署（宝塔面板）

后端是纯 PHP 的 Laravel 12 + Filament 5 应用，只依赖 **PHP 8.3+ + MySQL 8**（或 SQLite），不需要 Redis、Supervisor、Node、Chromium。

## 1. 环境清单

宝塔软件商店安装并确认：

- PHP 8.3（或 8.4），扩展：`fileinfo`、`opcache`、`pdo_mysql`、`mbstring`、`curl`、`openssl`、`bcmath`、`intl`、`gd`、`zip`
- MySQL 8.x
- Nginx

## 2. 上传代码与安装依赖

把仓库中的 `backend/` 目录上传到 `/www/wwwroot/freetoken-backend`（目录名随意，下文以此为例；不需要上传 `node_modules`、`vendor` 也没关系，在服务器上安装）。

```bash
cd /www/wwwroot/freetoken-backend
# 服务器上需要 composer 2；没有的话宝塔「软件商店」或 curl -sS https://getcomposer.org/installer | php
/usr/bin/php8.3 $(which composer) install --no-dev --optimize-autoloader
```

> 也可以用本地 `composer install --no-dev` 后连同 `vendor/` 一起上传。

## 3. 配置 `.env`

```bash
cp .env.example .env
/usr/bin/php8.3 artisan key:generate
```

编辑 `.env`：

```dotenv
APP_NAME="FreeToken Intel"
APP_ENV=production
APP_DEBUG=false
APP_URL=https://你的域名

APP_LOCALE=zh_CN

DB_CONNECTION=mysql
DB_HOST=127.0.0.1
DB_PORT=3306
DB_DATABASE=freetoken
DB_USERNAME=freetoken
DB_PASSWORD=你的数据库密码

QUEUE_CONNECTION=database
CACHE_STORE=database
SESSION_DRIVER=database

# 唯一必填的 AI Key：搜索、抓取、抽取全部使用 DeepSeek 官方 Search / Fetch / Chat API
DEEPSEEK_API_KEY=sk-你的key
DEEPSEEK_BASE_URL=https://api.deepseek.com
DEEPSEEK_MODEL=deepseek-flash

# 写接口（analyze / reports）鉴权 Key：桌面端「设置 → 后端」填写同一个值；强烈建议设置
INTEL_API_KEY=自己生成一串足够长的随机字符串

# 首次安装建管理员账号（php artisan db:seed 创建）
ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=换成强密码
```

## 4. 初始化数据库

```bash
/usr/bin/php8.3 artisan migrate --force
/usr/bin/php8.3 artisan db:seed --force
```

`db:seed` 会写入 27 个主流平台（域名 / 别名 / 控制台地址）、默认搜索词、9 个官方价格/额度来源页面和管理员账号。

## 5. 宝塔站点设置

宝塔 → 网站 → 添加站点（PHP 项目）：

- 域名：你的域名（开启 HTTPS / Let's Encrypt）
- 根目录：`/www/wwwroot/freetoken-backend/public`
- PHP 版本：8.3
- 伪静态（Nginx）：

```nginx
location / {
    try_files $uri $uri/ /index.php?$query_string;
}
```

- 运行目录如果站点根目录被设置为项目根，请把「运行目录」设为 `/public`。
- 建议在站点配置里禁止访问隐藏文件（宝塔默认已禁止 `.env`）。
- 如需限制后台入口，可在 Nginx 给 `/admin` 加 IP 白名单，或仅通过你自己的域名访问（后台需要登录）。

访问 `https://你的域名/admin`，用 `ADMIN_EMAIL` / `ADMIN_PASSWORD` 登录。

## 6. 定时任务（宝塔 → 计划任务）

添加一个「Shell 脚本」任务，执行周期 **每分钟**：

```bash
cd /www/wwwroot/freetoken-backend && /www/server/php/83/bin/php artisan schedule:run && /www/server/php/83/bin/php artisan queue:work --stop-when-empty --max-time=50 >> /dev/null 2>&1
```

> 如果宝塔 PHP 8.3 的 CLI 路径不同，把 `/www/server/php/83/bin/php` 换成实际路径（宝塔通常是 `/www/server/php/83/bin/php`）。PHP 8.4 改为 `84`。

这一条命令同时完成两件事：

1. `schedule:run`：每 12 小时执行 `intel:search`（DeepSeek Search 按搜索词发现新活动）、每小时执行 `intel:fetch-sources`（DeepSeek Fetch 监控官方来源页面变化）、每 10 分钟导出快照。
2. `queue:work --stop-when-empty --max-time=50`：消费分析任务队列（`database` 队列），每次最多跑 50 秒，不会阻塞下一分钟的计划任务。

## 7. 首次验证

```bash
cd /www/wwwroot/freetoken-backend
/usr/bin/php8.3 artisan about --only=drivers
/usr/bin/php8.3 artisan intel:snapshot
/usr/bin/php8.3 artisan schedule:list
```

- 打开 `https://你的域名/api/v1/intel/snapshot` 应看到 JSON（含 27 个平台）。
- 在后台「链接分析」点「分析链接」，粘贴一条活动链接；或在服务器执行 `/usr/bin/php8.3 artisan intel:analyze "https://..."`。
- 完成后在后台「待审候选」查看抽取结果、原文证据、领取攻略，确认无误点「通过」，活动与事件才会发布到 API。
- 若填写了 `INTEL_API_KEY`，桌面端需要在设置里填同样的 Key；没有填写 key 的写请求会返回 401。

## 8. 手动触发采集

```bash
php artisan intel:search --max=20          # 立即按搜索词搜索一轮
php artisan intel:fetch-sources --limit=10 # 立即检查一轮监控来源
php artisan intel:analyze "https://xxx" --force  # 强制重新分析某个链接
php artisan intel:snapshot                 # 手动导出快照到 storage/app/intel-snapshot.json
```

桌面端安装包可以内置一份 `intel-snapshot.json` 作为离线初始数据：把 `storage/app/intel-snapshot.json` 放到桌面端 `apps/desktop/resources/intel-snapshot.json` 后重新打包即可。

## 9. 常见问题

- **页面 500 / 空白**：看 `storage/logs/laravel.log`，并确认 `storage/`、`bootstrap/cache/` 对 `www` 用户可写：`chown -R www:www storage bootstrap/cache`。
- **分析一直排队**：确认宝塔计划任务里的 `queue:work` 那半句存在且 PHP CLI 路径正确；队列表是 `jobs`。
- **「DEEPSEEK_API_KEY 未配置」**：`.env` 填写后执行 `php artisan config:clear`。
- **DeepSeek 费用**：Search / Fetch 每 1000 次成功请求 5 元，失败/空结果不计费；抽取使用 `deepseek-flash` 的 JSON Output，空闲时段价格减半。默认每 12 小时搜索 6 个搜索词、每次最多新增 20 条分析，日成本一般在分/毛级别。
- **安全**：`APP_DEBUG=false`；设置 `INTEL_API_KEY`；`ADMIN_PASSWORD` 不要用默认值；删除仓库自带的 `.env` 不要上传生产密钥到 Git。

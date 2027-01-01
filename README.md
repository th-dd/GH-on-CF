# GH-on-CF

单文件 Cloudflare Worker，用于把 GitHub 资源代理到自己的域名。只需部署 `index.js`，不依赖 D1、KV 或 Durable Object。

## 与原项目的区别

主要参考对象是 [hubporg/CF-GitHub-Proxy](https://github.com/hubporg/CF-GitHub-Proxy) 的 `workers.js`（更早来自 [hunshcn/gh-proxy](https://github.com/hunshcn/gh-proxy)）。这里保留“把 GitHub URL 接在代理域名后”的用法，也继续支持 `PREFIX`、`whiteList`、`Config.jsdelivr`、`Config.rewriteAssetRedirect`，但实现已按自己的需求重写。

### 额外支持

- **GitHub Pages**：支持公开 `*.github.io` 和 `PAGES_CUSTOM_HOSTS` 白名单中的自定义域名；Pages HTML 里的本站链接会改写为代理地址，根相对资源请求会按 Referer 指回对应 Pages 主机。
- **GHCR**：支持 `/https://ghcr.io/...` 和 `docker pull <代理域名>/OWNER/IMAGE`。
- **Actions artifacts**：`github.com/OWNER/REPO/actions/runs/RUN/artifacts/ID` 会自动转成 API zip；API 请求会把 `Accept` 覆盖为 `application/vnd.github+json`。
- **GitHub 网页代理**：仓库首页、issues 等页面会反代回来，页面里的 `github.com` 链接改写成代理地址。
- **Worker 侧 `GITHUB_TOKEN`**：客户端没带 Authorization 时，Worker 会给 API、raw、gist、media、codeload 以及 `github.com` 的 archive/raw/release 下载补 Bearer；私有 release 直链 404 时会再查 API，按同名 asset 走 `application/octet-stream`。
- **短路径**：支持 `OWNER/REPO/archive/...`、`OWNER/REPO/raw/...`、`OWNER/REPO/releases/download/...` 和 `OWNER.github.io/...`。
- **缓存、Range 和并发分段**：使用 Cloudflare Cache API 缓存，raw / codeload / asset / api 的 TTL 可分别配置；Range 命中缓存直接返回 206；单连接客户端可在 Worker 内并发分段回源。
- **下载兼容性**：用 `FixedLengthStream` 保留 `Content-Length`，增加 `x-ghp-length` 等辅助头，兼容按大小分段下载的客户端。
- **Azure SAS 跳转**：跟踪签名资源跳转时，转到 `*.blob.core.windows.net` 会去掉 Authorization/Cookie，避免 401。

### 好用在哪

- **单文件，不依赖外置首页**：首页和样式都内嵌在 `index.js`；原项目首页放在外部 `ASSET_URL`。因此只需要部署一个文件。
- **大文件下载更稳**：支持 Range 206、并发分段回源并保留 `Content-Length`，比原项目直接透传单连接更适合容易被下载器中断的场景。
- **少一次跳转**：archive 直接改写到 codeload，`blob` 直接改写到 raw 主机；签名 CDN 跳转默认在 Worker 内跟随。
- **重复请求更省**：raw、源码归档、release 资产和 API 都可以走 Cache API，减少回源和 API 配额消耗。
- **私有资源更省事**：配置一次 `GITHUB_TOKEN`，客户端不用在每个 URL 里带 token；私有 release 404 还有 API 回退。
- **一个域名覆盖更多场景**：GitHub 文件、API、网页、Pages、GHCR 共用同一入口。
- **配置集中**：缓存 TTL、并发分段、jsDelivr、Pages 域名白名单都在 `index.js` 顶部。

### 差异与取舍

- 首页内嵌使 `index.js` 约 63KB（原 `workers.js` 约 7KB）。
- Worker 侧 Token 只在客户端未提供 Authorization 时注入；共享 Token 意味着知道链接即可访问对应私有资源。
- 私有 Pages、私有仓库网页和 npm registry 仍不支持，见“已知限制”。

## 支持范围

- 文件与下载：raw / gist / LFS media、release 资产、源码 archive、codeload
- GitHub API、Actions artifacts（网页工件链接会自动改写）
- GitHub 网页代理（仓库首页、issues 等），页面里的 github.com 链接会改写为代理地址
- GitHub Pages 公开站点（`*.github.io`）及 `PAGES_CUSTOM_HOSTS` 白名单里的自定义域名
- GHCR：`/https://ghcr.io/...` 和 `docker pull <代理域名>/OWNER/IMAGE`
- Range 请求、单连接客户端并发分段回源、Cloudflare Cache API 缓存

## 部署前准备

- 一个 Cloudflare 账号
- 绑定到该账号的域名（可选；也可以直接使用 `*.workers.dev`）
- 可选：GitHub Token。不配置也能代理公开资源；配置后可提高 API 配额，并能访问私有仓库资源
- 本机 Node.js（仅本地 Wrangler 部署方式需要）

## 部署方式一：Fork 仓库 + Cloudflare Git 集成（推荐）

1. 在 GitHub 上 Fork 本仓库。仓库名可保留默认的 `GH-on-CF`；Cloudflare 里 Worker 名填小写 `gh-on-cf`（Wrangler 要求名称只含小写字母、数字和连字符）。
2. 打开 Cloudflare Dashboard，进入 **Workers & Pages** → **Create application** → **GitHub**，按提示授权并安装 **Cloudflare Workers & Pages** GitHub App，然后选择这个 fork 仓库。
3. 在项目配置页确认：

   - Worker 名称：`gh-on-cf`
   - 生产分支：`main`
   - 根目录：`/`
   - 构建命令：留空
   - 部署命令：保持默认 `npx wrangler deploy`

4. 点击 **Save and Deploy**。首次构建完成后，Worker 会得到一个 `https://gh-on-cf.<你的子域>.workers.dev` 地址。
5. 以后每次向 fork 仓库的 `main` 分支 push，Cloudflare 都会自动重新部署。

仓库已包含 `wrangler.toml`，入口指定为 `index.js`，不需要在面板里手动填写入口。若改动 Worker 名称，要同步修改 `wrangler.toml` 的 `name`，否则 Workers Builds 会因名称不一致失败。

可选配置仍在 Worker 的 **Settings** 中：**Variables and Secrets** 添加 `GITHUB_TOKEN`，**Domains & Routes** 添加 `Custom Domain`。

## 部署方式二：Cloudflare 控制台直接粘贴

1. 登录 Cloudflare Dashboard，进入 **Workers & Pages** → **Create** → **Create Worker**。
2. 给 Worker 起名（例如 `gh-on-cf`），先完成创建。
3. 点击 **Edit code**，把编辑器内容全部替换为仓库里的 `index.js`，然后点击 **Deploy**。
4. 可选：在 **Settings** → **Variables and Secrets** 中添加 Secret，名称为 `GITHUB_TOKEN`，值为 GitHub Token。
5. 可选：在 **Settings** → **Domains & Routes** 中点击 **Add**，绑定 `Custom Domain`（例如 `ghp.example.com`）或 `Route`。

Worker 不需要配置 KV、D1、Durable Object；不接 Git 时直接粘贴 `index.js` 即可。

## 部署方式三：本地 Wrangler

在仓库根目录执行：

```bash
npm install -g wrangler
wrangler login

# 读取 wrangler.toml，部署 index.js
wrangler deploy

# 可选：设置 GitHub Token Secret
wrangler secret put GITHUB_TOKEN
```

绑定自定义域名可在 Cloudflare 控制台的 **Settings → Domains & Routes** 中完成。

## GitHub Token

未配置 Token 时使用匿名额度，GitHub API 约 60 次/小时；配置后 API 额度为 5000 次/小时，并可为私有仓库提供只读访问。

- 私有仓库 raw / release / API / Actions artifacts：建议使用只读 fine-grained PAT，按需授予 `Contents`、`Actions` 等读取权限。
- 私有 GHCR 镜像：需要带 `read:packages` 权限的 classic PAT。
- 在 Cloudflare 控制台添加 Secret `GITHUB_TOKEN`，或在仓库根目录执行 `wrangler secret put GITHUB_TOKEN`。

Token 是 Worker 的全局绑定，客户端未提供 Authorization 时由 Worker 注入。知道代理链接的人都能访问共享 Token 对应的私有资源，请按需控制链接范围。

## 基本配置

编辑 `index.js` 顶部的 `Config` 和常量即可：

- `PREFIX`：默认 `/`。若自定义路由为 `example.com/gh/*`，改为 `/gh/`。
- `PAGES_CUSTOM_HOSTS`：需要代理的公开 Pages 自定义域名白名单，写小写主机名；`*.github.io` 无需列出。
- `Config.cache`：Cache API 缓存开关与各类型缓存秒数。
- `Config.parallel`：单连接客户端的并发分段回源；失败会自动回退单连接。
- `Config.jsdelivr`：是否把 `github.com/OWNER/REPO/blob/...` 跳到 jsDelivr。

## 使用示例

以下 `<proxy>` 代表部署后的 Worker 域名：

```text
# raw 文件
https://<proxy>/https://raw.githubusercontent.com/OWNER/REPO/BRANCH/PATH

# release 资产
https://<proxy>/https://github.com/OWNER/REPO/releases/download/TAG/FILE

# 源码压缩包
https://<proxy>/https://github.com/OWNER/REPO/archive/refs/heads/main.zip

# GitHub API
https://<proxy>/https://api.github.com/repos/OWNER/REPO

# Actions artifact
https://<proxy>/https://github.com/OWNER/REPO/actions/runs/RUN_ID/artifacts/ARTIFACT_ID

# GitHub Pages 公开站点
https://<proxy>/https://OWNER.github.io/
https://<proxy>/OWNER.github.io/

# GitHub Pages 自定义域名（需在 PAGES_CUSTOM_HOSTS 白名单中）
https://<proxy>/https://docs.example.com/

# GHCR 镜像
docker pull <proxy>/OWNER/IMAGE:TAG
https://<proxy>/https://ghcr.io/...

# Git clone（私有仓库需客户端自带 GitHub Token）
git clone https://<proxy>/https://github.com/OWNER/REPO.git
```

也支持 `OWNER/REPO/archive/...`、`OWNER/REPO/raw/...`、`OWNER/REPO/releases/download/...` 这类短路径。

## 本地开发

```bash
wrangler dev
```

或者把 Token 放进当前目录的 `.dev.vars`：

```text
GITHUB_TOKEN=your_token
```

## 部署后验证

```bash
curl -I https://<proxy>/
curl -I https://<proxy>/https://raw.githubusercontent.com/actions/checkout/main/README.md
curl -s -o /dev/null -w '%{http_code}\n' https://<proxy>/v2/

# Range 请求应返回 206
curl -s -r 0-99 -o /dev/null -w '%{http_code} %{size_download}\n' \
  https://<proxy>/https://raw.githubusercontent.com/actions/checkout/main/README.md
```

## 已知限制

- 仅支持公开 GitHub Pages；私有 Pages 需要登录态，不支持。
- 私有仓库的 GitHub 网页（github.com HTML）不注入 Token，匿名或仅客户端 Token 可能 404。
- npm registry 不在路由范围内。
- raw / 资产缓存键不包含 Authorization；私有内容可能被缓存给后续访问者。
- `GITHUB_TOKEN` 为全局共享，链接外泄等于资源外泄。

## 许可

本项目采用 [MITNC-1.1（MIT + No Capture）](LICENSE)。这是 source-available 许可证，不是 OSI 开源许可；普通个人和商业使用基本不受影响，具体以 [LICENSE](LICENSE) 为准。

## 来源

实现思路与灵感参考 [hubporg/CF-GitHub-Proxy](https://github.com/hubporg/CF-GitHub-Proxy)（MIT，Copyright (c) 2025 Geekertao，源自 [hunshcn/gh-proxy](https://github.com/hunshcn/gh-proxy)，MIT，Copyright (c) 2020 hunshcn）；当前代码为单文件重写版本，上游项目仍沿用各自原许可。

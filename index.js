'use strict'

// 前缀，如果自定义路由为example.com/gh/*，将PREFIX改为 '/gh/'，注意，少一个杠都会错！
const PREFIX = '/'
// 分支文件使用jsDelivr镜像的开关，0为关闭，默认关闭
const Config = {
    jsdelivr: 0,
    // 是否把 GitHub 签名资源跳转（release-assets / objects 等）重写为代理链接返回给客户端。
    // 0（默认）：Worker 内部跟随跳转并直接流式返回，1 次往返，与旧版行为一致。
    // 1：返回 302 让客户端再请求一次代理，URL 保持可见（便于浏览器扩展统一接管）。
    rewriteAssetRedirect: 0,
    // 边缘缓存（Cloudflare Cache API，按接入点缓存）。0 可关闭。
    cache: {
        enabled: 1,
        raw: 300,       // raw / gist / media，GitHub 自身也是 max-age=300
        codeload: 300,  // 源码归档（分支会变化，保守 5 分钟）
        asset: 600,     // release 资产 / objects 等 CDN
        api: 300,       // api.github.com 的匿名 GET，减少共享配额消耗
        // 超过该大小不写缓存：响应流要一边回给客户端一边写缓存，太大会占内存
        maxSize: 64 * 1024 * 1024
    },
    // 单连接客户端（浏览器普通下载）走 Worker 内部并发分段。
    // 只对支持 Range 且缓存未命中的 GET 生效；失败会自动回退单连接。
    parallel: {
        enabled: 1,
        chunks: 6,                  // 总分段数，含首段探测；Cloudflare 同时等响应头最多 6 路
        probeSize: 1024 * 1024,     // 首段大小，同时用于探测 Content-Range
        minChunkSize: 2 * 1024 * 1024,
        maxSize: 32 * 1024 * 1024   // 超过则回退单连接，避免占内存
    }
}

const whiteList = [] // 白名单，路径里面有包含字符的才会通过，e.g. ['/username/']
// 公开 GitHub Pages 的自定义域名白名单；*.github.io 无需列出。
// 需要支持其他自定义域名时，直接在这里追加（小写）。
const PAGES_CUSTOM_HOSTS = [
    'th-dd.top',
    'www.th-dd.top',
    'docs.th-dd.top',
    'blog.th-dd.top',
    'markets.th-dd.top'
]

// 可选：在 Cloudflare Worker 里配置加密变量 GITHUB_TOKEN（只读 fine-grained PAT 即可），
// 可把 api.github.com 的匿名配额从 60 次/小时提高到 5000 次/小时（所有访问共享该 token 配额）。
// 没配置时保持匿名访问。

const HOME_HTML = String.raw`
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="description" content="th-dd 的 GitHub 资源加速站，基于 Cloudflare Workers。">
  <title>GitHub 资源加速 · th-dd</title>
  <style>
    :root {
      --bg-primary: #1a1a1a;
      --bg-card: #141414a6;
      --bg-card-inner: #28282880;
      --text-primary: #fff;
      --text-secondary: #ccc;
      --text-muted: #888;
      --border-color: #ffffff1a;
      --overlay-color: #00000026;
      --bg-blur: 3px;
      --card-blur: 8px;
      --accent: #a589e1;
      --accent-hover: #bca3ef;
      --code-bg: #0d0d0dcc;
      --shadow: 0 8px 32px rgba(0, 0, 0, 0.35);
    }
    :root.light {
      --bg-primary: #f0f0f0;
      --bg-card: #ffffffd9;
      --bg-card-inner: #e6e6e6cc;
      --text-primary: #1a1a1a;
      --text-secondary: #444;
      --text-muted: #777;
      --border-color: #0000001a;
      --overlay-color: #ffffff4d;
      --bg-blur: 3px;
      --card-blur: 8px;
      --shadow: 0 8px 32px rgba(0, 0, 0, 0.1);
    }
    * { box-sizing: border-box; }
    html { scroll-behavior: smooth; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", Roboto, sans-serif;
      line-height: 1.65;
      color: var(--text-primary);
      background: var(--bg-primary);
      transition: background 0.25s ease, color 0.25s ease;
    }
    .background-image {
      position: fixed;
      top: 0;
      left: 0;
      z-index: 0;
      width: 100%;
      height: 100%;
      background-image: url(https://api.yppp.net/api);
      background-position: 50%;
      background-repeat: no-repeat;
      background-size: cover;
      filter: blur(var(--bg-blur));
      transform: scale(1.02);
      will-change: filter;
    }
    .background-overlay {
      position: fixed;
      top: 0;
      left: 0;
      z-index: 1;
      width: 100%;
      height: 100%;
      background: var(--overlay-color);
    }
    .wrap {
      position: relative;
      z-index: 2;
      max-width: 860px;
      margin: 0 auto;
      padding: 56px 20px 48px;
    }
    .theme-toggle {
      position: fixed;
      top: 16px;
      right: 16px;
      z-index: 10;
      width: 40px;
      height: 40px;
      display: grid;
      place-items: center;
      border: 1px solid var(--border-color);
      border-radius: 12px;
      background: var(--bg-card);
      color: var(--text-primary);
      cursor: pointer;
      backdrop-filter: blur(var(--card-blur));
      box-shadow: var(--shadow);
    }
    .theme-toggle .moon { display: none; }
    :root.light .theme-toggle .moon { display: block; }
    :root.light .theme-toggle .sun { display: none; }
    .hero { text-align: center; margin-bottom: 28px; }
    h1 {
      margin: 0 0 8px;
      font-size: clamp(28px, 5vw, 40px);
      letter-spacing: -0.02em;
      line-height: 1.2;
    }
    .lead { margin: 0 auto 18px; max-width: 480px; color: var(--text-secondary); }
    .host-pill {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      padding: 7px 8px 7px 14px;
      border: 1px solid var(--border-color);
      border-radius: 999px;
      background: var(--bg-card);
      backdrop-filter: blur(var(--card-blur));
      box-shadow: var(--shadow);
      font-size: 14px;
    }
    .host-pill code { font-size: 13px; color: var(--text-primary); }
    .dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #24c660;
      box-shadow: 0 0 0 4px rgba(36, 198, 96, 0.18);
      flex: none;
    }
    .mini-copy {
      border: 0;
      border-radius: 999px;
      padding: 4px 12px;
      background: rgba(165, 137, 225, 0.16);
      color: var(--accent);
      font-size: 12px;
      cursor: pointer;
    }
    .search {
      display: flex;
      max-width: 600px;
      margin: 22px auto 0;
      gap: 8px;
    }
    .search input {
      flex: 1;
      min-width: 0;
      padding: 12px 16px;
      border: 1px solid var(--border-color);
      border-radius: 12px;
      background: var(--bg-card);
      color: var(--text-primary);
      font-size: 15px;
      outline: none;
      backdrop-filter: blur(var(--card-blur));
    }
    .search input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px rgba(165, 137, 225, 0.2); }
    .search input::placeholder { color: var(--text-muted); }
    .search button {
      display: grid;
      place-items: center;
      width: 48px;
      flex: none;
      border: 1px solid var(--border-color);
      border-radius: 12px;
      background: var(--bg-card);
      color: var(--text-primary);
      cursor: pointer;
      backdrop-filter: blur(var(--card-blur));
    }
    .search button:hover { border-color: var(--accent); color: var(--accent); }
    .search-hint { margin: 10px 0 0; font-size: 12px; color: var(--text-muted); }
    .card {
      margin-top: 18px;
      padding: 22px;
      border: 1px solid var(--border-color);
      border-radius: 16px;
      background: var(--bg-card);
      backdrop-filter: blur(var(--card-blur));
      box-shadow: var(--shadow);
    }
    .step {
      display: flex;
      align-items: center;
      gap: 10px;
      margin: 0 0 14px;
      font-size: 17px;
    }
    .step .num {
      display: inline-grid;
      place-items: center;
      width: 26px;
      height: 26px;
      flex: none;
      border-radius: 8px;
      background: rgba(165, 137, 225, 0.18);
      color: var(--accent);
      font-size: 13px;
      font-weight: 700;
    }
    .hint { margin: 0 0 12px; color: var(--text-secondary); font-size: 14px; }
    pre {
      position: relative;
      margin: 0 0 12px;
      padding: 16px 72px 16px 16px;
      border: 1px solid var(--border-color);
      border-radius: 12px;
      background: var(--code-bg);
      color: #e5edf9;
      overflow-x: auto;
      font-size: 13px;
      line-height: 1.7;
    }
    pre:last-child { margin-bottom: 0; }
    code {
      font-family: "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace;
      font-size: 0.95em;
    }
    .copy-button {
      position: absolute;
      top: 10px;
      right: 10px;
      padding: 4px 9px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 7px;
      background: rgba(255, 255, 255, 0.08);
      color: #cbd5e1;
      font-size: 12px;
      cursor: pointer;
      opacity: 0.55;
      transition: opacity 0.2s ease;
    }
    pre:hover .copy-button, .copy-button:focus-visible { opacity: 1; }
    .examples { display: grid; gap: 8px; }
    .example {
      width: 100%;
      padding: 10px 12px;
      text-align: left;
      border: 1px solid var(--border-color);
      border-radius: 10px;
      background: var(--bg-card-inner);
      color: var(--text-secondary);
      font-family: "SFMono-Regular", Consolas, monospace;
      font-size: 12px;
      cursor: pointer;
      overflow-wrap: anywhere;
    }
    .example:hover { border-color: var(--accent); color: var(--text-primary); }
    footer {
      margin-top: 32px;
      text-align: center;
      color: var(--text-muted);
      font-size: 13px;
    }
    footer a { color: var(--accent); text-decoration: none; }
    footer a:hover { text-decoration: underline; }
    .sep { margin: 0 8px; opacity: 0.5; }
+    @keyframes fadeUp {
      from { opacity: 0; transform: translateY(14px); }
      to { opacity: 1; transform: translateY(0); }
    }
    @keyframes panelIn {
      from { opacity: 0; transform: translateY(-6px); }
      to { opacity: 1; transform: translateY(0); }
    }
    @keyframes detailIn {
      from { opacity: 0; transform: translateY(-4px) scale(0.99); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }
    @keyframes pop {
      0% { transform: scale(1); }
      45% { transform: scale(1.06); }
      100% { transform: scale(1); }
    }
    @keyframes bgFloat {
      from { transform: scale(1.02); }
      to { transform: scale(1.06); }
    }
    @keyframes dotPulse {
      0%, 100% { box-shadow: 0 0 0 4px rgba(36, 198, 96, 0.18); }
      50% { box-shadow: 0 0 0 7px rgba(36, 198, 96, 0.05); }
    }
    .background-image { animation: bgFloat 26s ease-in-out infinite alternate; }
    .wrap > * { animation: fadeUp 0.55s cubic-bezier(0.22, 1, 0.36, 1) backwards; }
    .wrap > *:nth-child(1) { animation-delay: 0.02s; }
    .wrap > *:nth-child(2) { animation-delay: 0.08s; }
    .wrap > *:nth-child(3) { animation-delay: 0.14s; }
    .wrap > *:nth-child(4) { animation-delay: 0.2s; }
    .wrap > *:nth-child(5) { animation-delay: 0.26s; }
    .theme-toggle { transition: transform 0.25s cubic-bezier(0.22, 1, 0.36, 1), background 0.25s ease, border-color 0.25s ease; }
    .theme-toggle:hover { transform: rotate(12deg) scale(1.05); }
    .theme-toggle:active { transform: scale(0.92); }
    .card, .info { transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1), border-color 0.25s ease, box-shadow 0.25s ease; }
    .card:hover, .info:hover { transform: translateY(-3px); border-color: rgba(165, 137, 225, 0.38); box-shadow: 0 12px 40px rgba(0, 0, 0, 0.3); }
    .search input, .search button, .mini-copy, .copy-button, .sr-copy, .example { transition: transform 0.2s ease, border-color 0.2s ease, background 0.2s ease, color 0.2s ease, box-shadow 0.2s ease; }
    .search button:hover { transform: translateY(-1px); }
    .search button svg { transition: transform 0.2s ease; }
    .search button:hover svg { transform: translateX(3px); }
    .search button:active, .mini-copy:active, .copy-button:active, .sr-copy:active, .example:active { transform: scale(0.96); }
    .example:hover { transform: translateX(4px); }
    .sr-item { animation: panelIn 0.35s cubic-bezier(0.22, 1, 0.36, 1) backwards; }
    .sr-detail { animation: detailIn 0.25s ease; }
    .search-results:not([hidden]) { animation: panelIn 0.3s ease; }
    .dot { animation: dotPulse 2.6s ease-in-out infinite; }
    .is-copied { animation: pop 0.26s ease; }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        animation-duration: 0.01ms !important;
        animation-iteration-count: 1 !important;
        transition-duration: 0.01ms !important;
        scroll-behavior: auto !important;
      }
    }

    @media (max-width: 520px) {
      .wrap { padding-top: 40px; }
      .card { padding: 18px; }
      pre { padding-right: 68px; }
    }
  </style>
</head>
<body>
  <div class="background-image"></div>
  <div class="background-overlay"></div>
  <button id="theme-toggle" class="theme-toggle" type="button" aria-label="切换主题">
    <span class="sun">☀️</span>
    <span class="moon">🌙</span>
  </button>
  <main class="wrap">
    <header class="hero">
      <h1>GitHub 资源加速</h1>
      <p class="lead">release、archive、raw、API，全部通过 Cloudflare 边缘节点加速。</p>
      <div class="host-pill">
        <span class="dot" aria-hidden="true"></span>
        <code>{host}</code>
        <button class="mini-copy" type="button" data-copy="{host}">复制</button>
      </div>
      <form class="search" id="search-form" autocomplete="off">
        <input type="text" id="search-input" placeholder="粘贴 GitHub 文件或 API 链接" aria-label="GitHub 链接">
        <button type="submit" aria-label="加速">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M5 12h14M13 6l6 6-6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
      </form>
      <p class="search-hint">带不带 <code>https://</code> 都可以</p>
    </header>

    <section class="card">
      <h2 class="step"><span class="num">1</span>直接拼接</h2>
      <p class="hint">在原链接前加上 <code>https://{host}/</code>：</p>
      <pre><code>https://{host}/https://github.com/owner/repo/releases/download/v1.0.0/app.zip</code><button class="copy-button" type="button">复制</button></pre>
    </section>

    <section class="card">
      <h2 class="step"><span class="num">2</span>支持的链接</h2>
      <p class="hint">点击示例可填入上方输入框：</p>
      <div class="examples">
        <button class="example" type="button" data-url="https://github.com/owner/repo/archive/refs/heads/main.zip">https://github.com/owner/repo/archive/refs/heads/main.zip</button>
        <button class="example" type="button" data-url="https://github.com/owner/repo/releases/download/v1.0.0/app.zip">https://github.com/owner/repo/releases/download/v1.0.0/app.zip</button>
        <button class="example" type="button" data-url="https://raw.githubusercontent.com/owner/repo/main/README.md">https://raw.githubusercontent.com/owner/repo/main/README.md</button>
        <button class="example" type="button" data-url="https://api.github.com/repos/owner/repo">https://api.github.com/repos/owner/repo</button>
      </div>
    </section>

    <section class="card">
      <h2 class="step"><span class="num">3</span>Git 操作</h2>
      <p class="hint">clone 时同样把加速地址拼在前面：</p>
      <pre><code>git clone https://{host}/https://github.com/owner/repo.git</code><button class="copy-button" type="button">复制</button></pre>
    </section>

    <footer>
      <a href="https://th-dd.top" target="_blank" rel="noopener">th-dd.top</a>
      <span class="sep">·</span>
      <span>Powered by Cloudflare Workers</span>
      <br>
      <span>© 2026 叹号大帝</span>
    </footer>
  </main>
  <script>
    (function () {
      var root = document.documentElement;
      var saved = null;
      try { saved = localStorage.getItem("theme"); } catch (e) {}
      if (saved === "light") root.classList.add("light");
      var toggle = document.getElementById("theme-toggle");
      if (toggle) {
        toggle.addEventListener("click", function () {
          var light = root.classList.toggle("light");
          try { localStorage.setItem("theme", light ? "light" : "dark"); } catch (e) {}
        });
      }
      function copyText(text, button) {
        function done() {
          var old = button.textContent;
          button.textContent = "已复制";
          button.classList.remove("is-copied");
          void button.offsetWidth;
          button.classList.add("is-copied");
          setTimeout(function () { button.classList.remove("is-copied"); }, 300);
          setTimeout(function () { button.textContent = old; }, 1600);
        }
        function fallback() {
          var area = document.createElement("textarea");
          area.value = text;
          area.style.position = "fixed";
          area.style.opacity = "0";
          document.body.appendChild(area);
          area.select();
          try { document.execCommand("copy"); } catch (e) {}
          document.body.removeChild(area);
          done();
        }
        if (navigator.clipboard && window.isSecureContext) {
          navigator.clipboard.writeText(text).then(done).catch(fallback);
        } else { fallback(); }
      }
      var input = document.getElementById("search-input");
      var form = document.getElementById("search-form");
      if (form) {
        form.addEventListener("submit", function (event) {
          event.preventDefault();
          var value = input.value.trim();
          if (!value) return;
          window.location.href = "/" + value;
        });
      }
      document.addEventListener("click", function (event) {
        var button = event.target.closest("button");
        if (!button) return;
        if (button.classList.contains("copy-button")) {
          var code = button.parentElement && button.parentElement.querySelector("code");
          if (code) copyText(code.textContent, button);
        } else if (button.classList.contains("mini-copy")) {
          copyText(button.getAttribute("data-copy") || "", button);
        } else if (button.classList.contains("example")) {
          if (input) {
            input.value = button.getAttribute("data-url") || button.textContent;
            input.focus();
          }
        }
      });
    })();
  </script>
</body>
</html>

`

/** @type {ResponseInit} */
const PREFLIGHT_INIT = {
    status: 204,
    headers: new Headers({
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET,POST,PUT,PATCH,TRACE,DELETE,HEAD,OPTIONS',
        'access-control-max-age': '1728000',
    }),
}


const exp1 = /^(?:https?:\/\/)?github\.com\/.+?\/.+?\/(?:releases|archive)\/.*$/i
const exp2 = /^(?:https?:\/\/)?github\.com\/.+?\/.+?\/(?:blob|raw)\/.*$/i
const exp3 = /^(?:https?:\/\/)?github\.com\/.+?\/.+?\/(?:info|git-).*$/i
const exp4 = /^(?:https?:\/\/)?raw\.(?:githubusercontent|github)\.com\/.+?\/.+?\/.+?\/.+$/i
const exp5 = /^(?:https?:\/\/)?gist\.(?:githubusercontent|github)\.com\/.+?\/.+?\/.+$/i
const exp6 = /^(?:https?:\/\/)?github\.com\/.+?\/.+?\/tags.*$/i
const exp7 = /^(?:https?:\/\/)?api\.github\.com\/.*$/i
// —— GitHub 资源 CDN（签名直链 / 归档分流）——
// release-assets：新版 release 资产（302 目标，带 sig/jwt 签名）
// objects：旧版资产 CDN 主机名
// github-releases：更早的资产主机名
// codeload：源码归档（archive/tar.gz/zip）分流主机
// media：Git LFS 媒体文件
const exp8 = /^(?:https?:\/\/)?(?:release-assets|objects|github-releases|pkg-containers)\.githubusercontent\.com\/.*$/i
const exp9 = /^(?:https?:\/\/)?codeload\.github\.com\/.*$/i
const exp10 = /^(?:https?:\/\/)?media\.githubusercontent\.com\/.*$/i
const exp11 = /^(?:https?:\/\/)?ghcr\.io(?:\/.*)?$/i
// GitHub Pages 公开站点（*.github.io）
const expPages = /^(?:https?:\/\/)?[^/]+\.github\.io(?:\/.*)?$/i
// GitHub 网页（仓库首页、issues、搜索等，非文件直链）
const expPage = /^(?:https?:\/\/)?(?:www\.)?github\.com(?:\/.*)?$/i

// 可作为「入口」由用户直接粘贴的链接
const ENTRY_EXPS = [exp1, exp2, exp3, exp4, exp5, exp6, exp7, exp11, expPages]
// 仅作为「跳转目标 / 直链」的 CDN 链接
const ASSET_EXPS = [exp8, exp9, exp10]

/**
 * @param {any} body
 * @param {number} status
 * @param {Object<string, string>} headers
 */
function makeRes(body, status = 200, headers = {}) {
    headers['access-control-allow-origin'] = '*'
    return new Response(body, {status, headers})
}


/**
 * @param {string} urlStr
 */
function newUrl(urlStr) {
    try {
        return new URL(urlStr)
    } catch (err) {
        return null
    }
}

/** @returns {Cache | null} */
function getCache() {
    try {
        return (typeof caches !== 'undefined' && caches.default) ? caches.default : null
    } catch (err) {
        return null
    }
}

/**
 * 返回该 URL 可缓存的秒数，0 表示不缓存。
 * @param {URL} urlObj
 * @param {Request} req
 */
function getCacheTtl(urlObj, req) {
    const c = Config.cache
    if (!c || !c.enabled) return 0
    if (req.method !== 'GET' && req.method !== 'HEAD') return 0
    const host = urlObj.hostname
    const pathname = urlObj.pathname
    if (host === 'api.github.com') {
        // 带 Authorization 的请求结果可能因人而异；/rate_limit 需要实时值
        if (req.headers.get('authorization') || req.headers.get('cookie')) return 0
        if (pathname === '/rate_limit' || pathname.startsWith('/rate_limit/')) return 0
        return c.api
    }
    if (host === 'raw.githubusercontent.com' || host === 'gist.githubusercontent.com'
        || host === 'media.githubusercontent.com') {
        return c.raw
    }
    if (host === 'codeload.github.com') return c.codeload
    if (isPagesHostname(host)) return c.raw
    if (host === 'release-assets.githubusercontent.com' || host === 'objects.githubusercontent.com'
        || host === 'github-releases.githubusercontent.com') {
        return c.asset
    }
    if (host === 'github.com') {
        if (/\/releases\/(?:latest\/)?download\//.test(pathname)) return c.asset
        if (/\/archive\//.test(pathname) || /\/raw\//.test(pathname)) return c.raw
        return 0
    }
    return 0
}

/**
 * github.com/owner/repo/archive/xxx.zip|tar.gz -> codeload 直链，省一次 302 往返。
 * @param {string} urlStr
 * @returns {string | null}
 */
function toCodeloadUrl(urlStr) {
    const u = newUrl(/^https?:\/\//i.test(urlStr) ? urlStr : 'https://' + urlStr)
    if (!u || u.hostname !== 'github.com') return null
    const m = /^\/([^/]+)\/([^/]+)\/archive\/(.+)$/i.exec(u.pathname)
    if (!m) return null
    let rest = m[3]
    let type = null
    if (rest.endsWith('.tar.gz')) {
        type = 'tar.gz'
        rest = rest.slice(0, -7)
    } else if (rest.endsWith('.zip')) {
        type = 'zip'
        rest = rest.slice(0, -4)
    }
    if (!type || !rest) return null
    return 'https://codeload.github.com/' + m[1] + '/' + m[2] + '/' + type + '/' + rest
}

/**
 * github.com/owner/repo/(blob|raw)/rest -> raw.githubusercontent.com/owner/repo/rest
 * 直接命中 raw，省一次 302；短 /raw 路径和完整 /blob 链接都能真正走 Worker 缓存。
 * @param {string} urlStr
 * @returns {string | null}
 */
function toRawUrl(urlStr) {
    const u = newUrl(/^https?:\/\//i.test(urlStr) ? urlStr : 'https://' + urlStr)
    if (!u || u.hostname !== 'github.com') return null
    const m = /^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/(.+)$/i.exec(u.pathname)
    if (!m) return null
    const target = new URL('https://raw.githubusercontent.com/' + m[1] + '/' + m[2] + '/' + m[3])
    target.search = u.search
    return target.href
}

/**
 * GitHub 网页的工件下载链接
 * github.com/owner/repo/actions/runs/run/artifacts/id
 * 直接匿名访问会 404；转成 API 的 artifact zip 地址。
 * @param {string} urlStr
 * @returns {string | null}
 */
function toArtifactApiUrl(urlStr) {
    const u = newUrl(/^https?:\/\//i.test(urlStr) ? urlStr : 'https://' + urlStr)
    if (!u || (u.hostname !== 'github.com' && u.hostname !== 'www.github.com')) return null
    const m = /^\/([^/]+)\/([^/]+)\/actions\/runs\/[^/]+\/artifacts\/([^/]+)\/?$/.exec(u.pathname)
    if (!m) return null
    return 'https://api.github.com/repos/' + encodeURIComponent(m[1])
        + '/' + encodeURIComponent(m[2]) + '/actions/artifacts/'
        + encodeURIComponent(m[3]) + '/zip'
}

/**
 * 把 ghcr.io 链接或容器注册表根路径 /v2/... 转成 GHCR 上游地址。
 * 支持 ghp.th-dd.top/https://ghcr.io/... 和 docker pull ghp.th-dd.top/OWNER/IMAGE。
 * @param {string} path
 * @returns {string | null}
 */
function toGhcrUrl(path) {
    if (/^(?:https?:\/\/)?ghcr\.io(?:\/|$)/i.test(path)) {
        return /^https?:\/\//i.test(path) ? path : 'https://' + path
    }
    if (/^v2(?:\/|$)/.test(path)) return 'https://ghcr.io/' + path
    return null
}

/**
 * 判断是否公开 GitHub Pages 主机名：*.github.io 或自定义域名白名单。
 * @param {string} host
 */
function isPagesHostname(host) {
    host = (host || '').toLowerCase()
    if (PAGES_CUSTOM_HOSTS.indexOf(host) !== -1) return true
    return host.endsWith('.github.io') && host !== 'github.io'
}

/**
 * 把 Pages 链接或短路径转成上游地址。
 * 支持 https://OWNER.github.io/... 和短路径 OWNER.github.io/...
 * @param {string} path
 * @returns {string | null}
 */
function toPagesUrl(path) {
    if (/^https?:\/\//i.test(path)) {
        const u = newUrl(path)
        if (!u || !isPagesHostname(u.hostname)) return null
        return u.href
    }
    const shortHost = path.split(/[/?#]/, 1)[0]
    if (isPagesHostname(shortHost)) return 'https://' + path
    return null
}

/**
 * 从 Referer 解析出 Pages 站点主机。用于把 Pages 页面里的根相对资源
 * （/assets/x、fetch('/api') 等）继续路由到同一个 Pages 站点。
 * @param {string | null} referer
 * @returns {string | null}
 */
function pagesHostFromReferer(referer) {
    if (!referer) return null
    let ref
    try {
        ref = new URL(referer)
    } catch (err) {
        return null
    }
    const m = /^\/(?:https?:\/\/)?([^/]+)(?:\/|$)/i.exec(ref.pathname)
    if (!m || !isPagesHostname(m[1])) return null
    return m[1].toLowerCase()
}

const ghcrTokenCache = new Map()

/**
 * GHCR 不接受把 GitHub PAT 直接当 Bearer，必须先走 token 端点。
 * public 包匿名 token 即可；private 包需要 PAT 带 read:packages（classic）
 * 或 Packages:Read（fine-grained）。
 * @param {string} pathname
 * @returns {Promise<string | null>}
 */
async function getGhcrToken(pathname) {
    const m = /^\/v2\/(.+)\/(?:manifests|blobs|tags|referrers)\//.exec(pathname)
    if (!m) return null
    const scope = 'repository:' + m[1] + ':pull'
    const cached = ghcrTokenCache.get(scope)
    if (cached && cached.expires > Date.now()) return cached.token
    const tokenUrl = new URL('https://ghcr.io/token')
    tokenUrl.searchParams.set('service', 'ghcr.io')
    tokenUrl.searchParams.set('scope', scope)
    const headers = { 'accept': 'application/json', 'user-agent': 'ghp-worker' }
    let hasPat = false
    if (typeof GITHUB_TOKEN !== 'undefined' && GITHUB_TOKEN) {
        headers.authorization = 'Basic ' + btoa('x-access-token:' + GITHUB_TOKEN)
        hasPat = true
    }
    let token = null
    for (let attempt = 0; attempt < (hasPat ? 2 : 1); attempt++) {
        try {
            if (attempt === 1) delete headers.authorization
            const res = await fetch(tokenUrl.href, { headers })
            if (!res.ok) {
                cancelBody(res)
                continue
            }
            const data = await res.json()
            if (data && typeof data.token === 'string' && data.token) {
                token = data.token
                break
            }
        } catch (err) {
            // 网络错误或响应不是 JSON，继续尝试匿名/回退原请求
        }
    }
    if (!token) return null
    // token 端点未返回 expires_in；保守缓存 4 分钟
    ghcrTokenCache.set(scope, { token: token, expires: Date.now() + 240000 })
    return token
}

/**
 * 把短路径下载（owner/repo/archive|raw|releases/download）补成完整 GitHub URL，
 * 让它们走文件代理和缓存，而不是落进页面兜底分支。
 * @param {string} path
 */
function normalizeShortPath(path) {
    if (/^https?:\/\//i.test(path)) return path
    if (/^[^/]+\/[^/]+\/(?:archive|raw|releases\/download)\//i.test(path)) {
        return 'https://github.com/' + path
    }
    return path
}

/**
 * 从缓存中截取单个 Range。失败返回 null，调用方回源。
 * @param {Response} cached
 * @param {string} rangeHeader
 */
function rangeFromCache(cached, rangeHeader) {
    const total = knownLength(cached.headers)
    if (total === null || total <= 0) return null
    if (cached.headers.get('content-encoding')) return null
    if (!cached.body) return null
    const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
    if (!m) return null
    let start, end
    if (m[1] === '') {
        if (m[2] === '') return null
        const suffix = Number(m[2])
        if (!Number.isFinite(suffix) || suffix <= 0) return null
        start = Math.max(0, total - suffix)
        end = total - 1
    } else {
        start = Number(m[1])
        end = m[2] === '' ? total - 1 : Number(m[2])
        if (!Number.isFinite(start) || !Number.isFinite(end)) return null
    }
    if (start >= total || end < start) {
        const headers = new Headers(cached.headers)
        headers.set('content-range', 'bytes */' + total)
        headers.delete('content-length')
        return new Response(null, { status: 416, headers })
    }
    end = Math.min(end, total - 1)
    const headers = new Headers(cached.headers)
    headers.set('content-range', 'bytes ' + start + '-' + end + '/' + total)
    headers.set('content-length', String(end - start + 1))
    headers.set('x-ghp-length', String(end - start + 1))
    headers.set('accept-ranges', 'bytes')
    const length = end - start + 1
    return new Response(fixedLengthStream(sliceStream(cached.body, start, end), length), { status: 206, headers })
}

/**
 * 只保留 [start, end] 字节，流式跳过前面部分。
 * @param {ReadableStream} body
 * @param {number} start
 * @param {number} end
 */
function sliceStream(body, start, end) {
    const reader = body.getReader()
    let pos = 0
    let closed = false
    return new ReadableStream({
        async pull(controller) {
            try {
                while (!closed) {
                    const chunk = await reader.read()
                    if (chunk.done) {
                        closed = true
                        controller.close()
                        return
                    }
                    const value = chunk.value
                    const chunkStart = pos
                    pos += value.byteLength
                    if (pos <= start) continue
                    const from = Math.max(0, start - chunkStart)
                    const to = Math.min(value.byteLength, end - chunkStart + 1)
                    if (to > from) controller.enqueue(value.subarray(from, to))
                    if (pos > end) {
                        closed = true
                        controller.close()
                        reader.cancel().catch(function () {})
                    }
                    return
                }
            } catch (err) {
                closed = true
                controller.error(err)
            }
        },
        cancel() {
            closed = true
            reader.cancel().catch(function () {})
        }
    })
}

/**
 * 从响应头读取文件长度。Cache API 可能丢掉 content-length，使用内部备份头兜底。
 * @param {Headers} headers
 * @returns {number | null}
 */
function knownLength(headers) {
    const raw = headers.get('content-length') || headers.get('x-ghp-length')
    if (!raw) return null
    const n = Number(raw)
    return Number.isFinite(n) && n >= 0 ? n : null
}

/**
 * 流式响应默认会被 Cloudflare 去掉 content-length，导致 MDM 无法分段。
 * 用 FixedLengthStream 固定长度，并保留响应头。
 * @param {ReadableStream | null} stream
 * @param {number | null} length
 * @returns {ReadableStream | null}
 */
function fixedLengthStream(stream, length) {
    if (!stream || length === null || typeof FixedLengthStream !== 'function') return stream
    try {
        const fixed = new FixedLengthStream(length)
        stream.pipeTo(fixed.writable).catch(function () {})
        return fixed.readable
    } catch (err) {
        return stream
    }
}

/**
 * 命中缓存后构造响应（含 Range / HEAD / 304）。
 * @param {Response} cached
 * @param {Request} req
 * @returns {Response | null}
 */
function cacheHitResponse(cached, req, e, rangeCacheKey, ttl) {
    const headers = new Headers(cached.headers)
    headers.set('x-ghp-cache', 'HIT')
    const length = knownLength(headers)
    if (length !== null) headers.set('content-length', String(length))
    if (req.method === 'HEAD') {
        return new Response(null, { status: cached.status, headers })
    }
    const range = req.headers.get('range')
    if (range) {
        const ranged = rangeFromCache(cached, range)
        if (!ranged) return null
        ranged.headers.set('x-ghp-cache', 'HIT')
        // 下次同样的分段请求直接走 Range 缓存，避免每次从完整缓存头部重新丢弃读取
        if (rangeCacheKey && ttl && ranged.status === 206) {
            storeCache(e, rangeCacheKey, ranged, ttl, 206, 200)
        }
        return ranged
    }
    const inm = req.headers.get('if-none-match')
    const etag = headers.get('etag')
    if (inm && etag && inm === etag) {
        headers.delete('content-length')
        return new Response(null, { status: 304, headers })
    }
    return new Response(fixedLengthStream(cached.body, length), { status: cached.status, headers })
}

/**
 * 为 Range 请求构造独立的缓存键（URL + Range）。
 * @param {string} fullKeyUrl
 * @param {string} rangeHeader
 */
function buildRangeCacheKey(fullKeyUrl, rangeHeader) {
    const keyUrl = new URL(fullKeyUrl)
    keyUrl.searchParams.set('__ghp_range', rangeHeader.trim().replace(/\s+/g, ' '))
    return new Request(keyUrl.href, { method: 'GET' })
}

/**
 * 命中 Range 缓存：206 响应在缓存里按 200 存（Cache API 不接受 206），这里还原。
 * @param {Response} cached
 * @param {Request} req
 */
function rangeCacheHitResponse(cached, req) {
    if (cached.status !== 200 || !cached.headers.get('content-range')) return null
    const headers = new Headers(cached.headers)
    headers.set('x-ghp-cache', 'HIT')
    const length = knownLength(headers)
    if (length !== null) headers.set('content-length', String(length))
    if (req.method === 'HEAD') {
        return new Response(null, { status: 206, headers })
    }
    return new Response(fixedLengthStream(cached.body, length), { status: 206, headers })
}

/**
 * 异步写入缓存，不阻塞当前响应。
 * @param {FetchEvent} e
 * @param {Request} cacheKey
 * @param {Response} res
 * @param {number} ttl
 */
async function storeCache(e, cacheKey, res, ttl, expectedStatus = 200, storeStatus = expectedStatus) {
    const cache = getCache()
    if (!cache || !ttl || res.status !== expectedStatus) return
    const len = knownLength(res.headers)
    if (len !== null && len > Config.cache.maxSize) return
    const headers = new Headers(res.headers)
    headers.set('cache-control', 'public, max-age=' + ttl)
    if (len !== null) headers.set('x-ghp-length', String(len))
    headers.delete('set-cookie')
    headers.delete('vary')
    let body
    try {
        body = res.clone().body
    } catch (err) {
        return
    }
    const toPut = new Response(body, { status: storeStatus, headers })
    const promise = cache.put(cacheKey, toPut).catch(function () {})
    if (e && typeof e.waitUntil === 'function') {
        e.waitUntil(promise)
    }
}

/**
 * 解析 Content-Range: bytes start-end/total。
 * @param {string | null} value
 */
function parseContentRange(value) {
    const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec((value || '').trim())
    if (!m) return null
    const start = Number(m[1])
    const end = Number(m[2])
    const total = Number(m[3])
    if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(total)) return null
    return { start: start, end: end, total: total }
}

/** @param {Response | null} res */
function cancelBody(res) {
    try {
        if (res && res.body) res.body.cancel().catch(function () {})
    } catch (err) {}
}

/**
 * 按给定顺序把多个响应 body 串成一个流。
 * @param {(ReadableStream | null)[]} bodies
 */
function concatStreams(bodies) {
    const readers = []
    for (const body of bodies) {
        if (body) readers.push(body.getReader())
    }
    let index = 0
    return new ReadableStream({
        async pull(controller) {
            try {
                while (index < readers.length) {
                    const result = await readers[index].read()
                    if (result.done) {
                        index++
                        continue
                    }
                    controller.enqueue(result.value)
                    return
                }
                controller.close()
            } catch (err) {
                controller.error(err)
            }
        },
        cancel(reason) {
            for (const reader of readers) {
                reader.cancel(reason).catch(function () {})
            }
        }
    })
}

/**
 * 对支持 Range 的文件，在单个 GET 内并发分段取回，再按顺序流式合并。
 * 命中缓存、客户端自带 Range、HEAD、API 不走这里；任何异常回退单连接。
 * @param {Request} req
 * @param {URL} urlObj
 * @param {Headers} baseHeaders
 * @param {Request} cacheKey
 * @param {number} ttl
 * @param {FetchEvent} e
 * @returns {Promise<Response | null>}
 */
async function parallelFetch(req, urlObj, baseHeaders, cacheKey, ttl, e) {
    const cfg = Config.parallel
    if (!cfg || !cfg.enabled) return null
    if (req.method !== 'GET') return null
    if (req.headers.get('range') || req.headers.get('if-none-match') || req.headers.get('if-modified-since')) return null
    if (urlObj.hostname === 'api.github.com') return null
    const probeSize = Math.max(1, cfg.probeSize || 1024 * 1024)
    const probeHeaders = new Headers(baseHeaders)
    probeHeaders.set('range', 'bytes=0-' + (probeSize - 1))
    const meta = { finalUrl: null }
    /** @type {RequestInit} */
    const probeInit = { method: 'GET', headers: probeHeaders, redirect: 'manual' }
    let probeRes
    try {
        probeRes = await proxy(urlObj, probeInit, meta)
    } catch (err) {
        return null
    }
    if (probeRes.status === 200) {
        // 上游忽略 Range（如 codeload）或响应较小；这就是完整响应
        storeCache(e, cacheKey, probeRes, ttl)
        return probeRes
    }
    if (probeRes.status !== 206) {
        cancelBody(probeRes)
        return null
    }
    const probeRange = parseContentRange(probeRes.headers.get('content-range'))
    if (!probeRange || probeRange.start !== 0) {
        cancelBody(probeRes)
        return null
    }
    const total = probeRange.total
    if (!Number.isFinite(total) || total <= 0) {
        cancelBody(probeRes)
        return null
    }
    if (total <= probeRange.end + 1) {
        // 整个文件都在首段中，转为普通 200 并缓存
        const headers = new Headers(probeRes.headers)
        headers.delete('content-range')
        headers.set('content-length', String(total))
        const fullRes = new Response(probeRes.body, { status: 200, headers })
        storeCache(e, cacheKey, fullRes, ttl)
        return fullRes
    }
    if (total > (cfg.maxSize || 32 * 1024 * 1024)) {
        cancelBody(probeRes)
        return null
    }
    if (!meta.finalUrl) {
        cancelBody(probeRes)
        return null
    }
    const encoding = probeRes.headers.get('content-encoding')
    if (encoding && encoding.toLowerCase() !== 'identity') {
        cancelBody(probeRes)
        return null
    }
    const maxParts = Math.max(1, (cfg.chunks || 4) - 1)
    const remaining = total - (probeRange.end + 1)
    const minChunkSize = Math.max(1, cfg.minChunkSize || 2 * 1024 * 1024)
    const parts = Math.min(maxParts, Math.max(1, Math.ceil(remaining / minChunkSize)))
    const partSize = Math.ceil(remaining / parts)
    const ranges = []
    let start = probeRange.end + 1
    while (start < total) {
        const end = Math.min(total - 1, start + partSize - 1)
        ranges.push([start, end])
        start = end + 1
    }
    const rangeHeadersBase = new Headers(baseHeaders)
    rangeHeadersBase.delete('host')
    rangeHeadersBase.delete('range')
    rangeHeadersBase.delete('if-none-match')
    rangeHeadersBase.delete('if-modified-since')
    rangeHeadersBase.set('accept-encoding', 'identity')
    const requests = ranges.map(function (range) {
        const headers = new Headers(rangeHeadersBase)
        headers.set('range', 'bytes=' + range[0] + '-' + range[1])
        return fetch(meta.finalUrl, { method: 'GET', headers: headers, redirect: 'follow' })
    })
    let settled = null
    try {
        settled = await Promise.allSettled(requests)
    } catch (err) {
        settled = null
    }
    const bodies = []
    let ok = !!settled && settled.length === ranges.length
    if (settled) {
        for (let i = 0; i < settled.length; i++) {
            const item = settled[i]
            if (item.status !== 'fulfilled') {
                ok = false
                continue
            }
            const res = item.value
            const cr = parseContentRange(res.headers.get('content-range'))
            if (res.status !== 206 || !cr || cr.start !== ranges[i][0] || cr.end !== ranges[i][1] || cr.total !== total) {
                ok = false
                cancelBody(res)
                continue
            }
            bodies.push(res.body)
        }
    }
    if (!ok || bodies.length !== ranges.length) {
        for (const body of bodies) {
            try {
                if (body) body.cancel().catch(function () {})
            } catch (err) {}
        }
        cancelBody(probeRes)
        return null
    }
    const headers = new Headers(probeRes.headers)
    headers.delete('content-range')
    headers.set('content-length', String(total))
    headers.set('x-ghp-length', String(total))
    headers.set('accept-ranges', 'bytes')
    headers.set('x-ghp-parallel', String(ranges.length + 1))
    const fullRes = new Response(fixedLengthStream(concatStreams([probeRes.body].concat(bodies)), total), { status: 200, headers })
    // 不写完整缓存：MDM 会先发完整 GET 读到一半就断开改 Range，
    // 缓存拿到的会是带完整 Content-Length 的残缺正文，导致后续 Range 截断。
    return fullRes
}


addEventListener('fetch', e => {
    const ret = fetchHandler(e)
        .catch(err => makeRes('cfworker error:\n' + err.stack, 502))
    e.respondWith(ret)
})


function checkUrl(u) {
    for (let i of [...ENTRY_EXPS, ...ASSET_EXPS]) {
        if (u.search(i) === 0) {
            return true
        }
    }
    const parsed = newUrl(u)
    if (parsed && isPagesHostname(parsed.hostname)) return true
    return false
}

// 只判断「入口」类链接（用于决定 302 是否重写为代理地址）
function isEntryUrl(u) {
    for (let i of ENTRY_EXPS) {
        if (u.search(i) === 0) {
            return true
        }
    }
    const parsed = newUrl(u)
    if (parsed && isPagesHostname(parsed.hostname)) return true
    return false
}

/**
 * @param {FetchEvent} e
 */
async function fetchHandler(e) {
    const req = e.request
    const urlStr = req.url
    const urlObj = new URL(urlStr)
    let path = urlObj.searchParams.get('q')
    if (path) {
        return Response.redirect('https://' + urlObj.host + PREFIX + path, 301)
    }
    // cfworker 会把路径中的 `//` 合并成 `/`
    path = urlObj.href.substr(urlObj.origin.length + PREFIX.length).replace(/^https?:\/+/, 'https://')
    // Pages 页面里的根相对请求（/assets/x、fetch('/api') 等）经 Referer 指回同一个 Pages 站点
    const pagesRefHost = pagesHostFromReferer(req.headers.get('referer'))
    if ((path === '' || path === 'index.html') && pagesRefHost) {
        return httpHandler(req, 'https://' + pagesRefHost + '/', e)
    }
    if (path === '' || path === 'index.html') {
        return new Response(HOME_HTML.replace(/\{host\}/g, urlObj.host), {
            headers: {
                'content-type': 'text/html; charset=utf-8',
                'cache-control': 'no-cache',
            },
        })
    }
    // GitHub Pages 公开站点（*.github.io）
    const pagesUrl = toPagesUrl(path)
    if (pagesUrl) return httpHandler(req, pagesUrl, e)
    if (pagesRefHost && !/^https?:\/\//i.test(path)) {
        return httpHandler(req, 'https://' + pagesRefHost + '/' + path.replace(/^\/+/, ''), e)
    }
    // 短路径下载统一走文件代理，避免落进页面兜底分支
    path = normalizeShortPath(path)
    // GitHub 网页工件链接转成 API zip，避免走页面分支拿到 404
    const artifactApiUrl = toArtifactApiUrl(path)
    if (artifactApiUrl) return httpHandler(req, artifactApiUrl, e)
    const ghcrUrl = toGhcrUrl(path)
    if (ghcrUrl) return httpHandler(req, ghcrUrl, e)
    if (path.search(exp7) === 0) {
        return httpHandler(req, path, e)
    } else if (path.search(exp1) === 0 || path.search(exp5) === 0 || path.search(exp6) === 0 || path.search(exp3) === 0 || path.search(exp4) === 0
        || path.search(exp8) === 0 || path.search(exp9) === 0 || path.search(exp10) === 0) {
        // github.com 的 archive 直连 codeload，省掉一次 302 往返
        const codeloadUrl = toCodeloadUrl(path)
        return httpHandler(req, codeloadUrl || path, e)
    } else if (path.search(exp2) === 0) {
        if (Config.jsdelivr) {
            const newUrl = path.replace('/blob/', '@').replace(/^(?:https?:\/\/)?github\.com/, 'https://cdn.jsdelivr.net/gh')
            return Response.redirect(newUrl, 302)
        } else {
            path = path.replace('/blob/', '/raw/')
            // github.com 的 /raw/ 会 302 到 raw.githubusercontent；直接改写，省一次跳转并可缓存
            const rawUrl = toRawUrl(path)
            return httpHandler(req, rawUrl || path, e)
        }
    } else if (path.search(exp4) === 0) {
        const newUrl = path.replace(/(?<=com\/.+?\/.+?)\/(.+?\/)/, '@$1').replace(/^(?:https?:\/\/)?raw\.(?:githubusercontent|github)\.com/, 'https://cdn.jsdelivr.net/gh')
        return Response.redirect(newUrl, 302)
    } else if (path.search(expPage) === 0) {
        return pageHandler(req, path)
    } else {
        // 剩余路径按 GitHub 网页/静态资源处理，方便页面内根相对请求继续走代理
        return pageHandler(req, 'https://github.com/' + path.replace(/^\/+/, ''))
    }
}

/**
 * 把 GitHub 网页按原样反代回来，并把页面里的 github.com 链接改写为代理地址。
 * 静态资源（githubassets / avatars 等）仍由浏览器直连 GitHub CDN。
 * @param {Request} req
 * @param {string} pathname
 */
async function pageHandler(req, pathname) {
    let urlStr = pathname
    if (urlStr.search(/^https?:\/\//) !== 0) {
        urlStr = 'https://' + urlStr
    }
    const target = new URL(urlStr)
    const reqHdr = new Headers(req.headers)
    reqHdr.delete('host')
    reqHdr.delete('accept-encoding')
    reqHdr.delete('cf-connecting-ip')
    reqHdr.delete('x-forwarded-for')
    reqHdr.delete('true-client-ip')
    const res = await fetch(target.href, {
        method: req.method,
        headers: reqHdr,
        redirect: 'manual',
        body: (req.method === 'GET' || req.method === 'HEAD') ? undefined : req.body,
    })
    const resHdr = new Headers(res.headers)
    if (res.status === 404) {
        // GitHub 页面不存在时统一跳到自定义 404 页
        return new Response(null, {
            status: 302,
            headers: {
                location: 'https://s.th-dd.top/404',
                'access-control-allow-origin': '*',
            },
        })
    }
    if (typeof resHdr.getSetCookie === 'function') {
        const cookies = resHdr.getSetCookie()
        if (cookies.length) {
            resHdr.delete('set-cookie')
            for (const cookie of cookies) {
                resHdr.append('set-cookie', cookie.replace(/;\s*Domain=(?:\.)?github\.com/gi, ''))
            }
        }
    }
    const location = resHdr.get('location')
    if (location) {
        const locUrl = new URL(location, target.href)
        if (locUrl.hostname === 'github.com' || locUrl.hostname === 'www.github.com') {
            resHdr.set('location', PREFIX + locUrl.href)
        } else {
            resHdr.set('location', locUrl.href)
        }
        return new Response(res.body, { status: res.status, headers: resHdr })
    }
    const contentType = (resHdr.get('content-type') || '').toLowerCase()
    if (req.method !== 'HEAD' && contentType.includes('text/html')) {
        resHdr.delete('content-length')
        resHdr.delete('content-encoding')
        const rewriter = new HTMLRewriter()
        for (const [selector, attr] of [
            ['a[href]', 'href'],
            ['area[href]', 'href'],
            ['form[action]', 'action'],
            ['link[href]', 'href'],
            ['script[src]', 'src'],
            ['img[src]', 'src'],
            ['source[src]', 'src'],
        ]) {
            rewriter.on(selector, {
                element(el) {
                    const value = el.getAttribute(attr)
                    if (!value) return
                    if (/^(?:data:|mailto:|javascript:|tel:|#)/i.test(value)) return
                    let parsed
                    try {
                        parsed = new URL(value, target.href)
                    } catch (err) {
                        return
                    }
                    if (parsed.hostname !== 'github.com' && parsed.hostname !== 'www.github.com') return
                    el.setAttribute(attr, PREFIX + parsed.href)
                },
            })
        }
        return rewriter.transform(new Response(res.body, { status: res.status, headers: resHdr }))
    }
    return new Response(res.body, { status: res.status, headers: resHdr })
}


/**
 * Pages 的 HTML 里，把本站链接（根相对 / 同站绝对地址）改写为代理地址，
 * 这样点击站内链接和加载资源不会离开代理。CSS url() / JS fetch 的根相对请求
 * 由 fetchHandler 的 Referer 回退处理。
 * @param {Request} req
 * @param {URL} urlObj
 * @param {Response} res
 */
function maybeRewritePagesHtml(req, urlObj, res) {
    if (req.method !== 'GET' || res.status !== 200 || !isPagesHostname(urlObj.hostname)) return res
    const contentType = (res.headers.get('content-type') || '').toLowerCase()
    if (!contentType.includes('text/html')) return res
    const headers = new Headers(res.headers)
    headers.delete('content-length')
    headers.delete('content-encoding')
    const base = urlObj.href
    const rewriter = new HTMLRewriter()
    for (const [selector, attr] of [
        ['a[href]', 'href'],
        ['area[href]', 'href'],
        ['form[action]', 'action'],
        ['link[href]', 'href'],
        ['script[src]', 'src'],
        ['img[src]', 'src'],
        ['source[src]', 'src'],
        ['iframe[src]', 'src'],
        ['embed[src]', 'src'],
        ['video[src]', 'src'],
        ['video[poster]', 'poster'],
        ['audio[src]', 'src'],
        ['object[data]', 'data'],
    ]) {
        rewriter.on(selector, {
            element(el) {
                const value = el.getAttribute(attr)
                if (!value) return
                if (/^(?:data:|mailto:|javascript:|tel:|#)/i.test(value)) return
                let parsed
                try {
                    parsed = new URL(value, base)
                } catch (err) {
                    return
                }
                if (!isPagesHostname(parsed.hostname)) return
                el.setAttribute(attr, PREFIX + parsed.href)
            },
        })
    }
    return rewriter.transform(new Response(res.body, { status: res.status, headers: headers }))
}

/**
 * @param {Request} req
 * @param {string} pathname
 */
async function httpHandler(req, pathname, e) {
    const reqHdrRaw = req.headers

    // preflight
    if (req.method === 'OPTIONS' &&
        reqHdrRaw.has('access-control-request-headers')
    ) {
        return new Response(null, PREFLIGHT_INIT)
    }

    const reqHdrNew = new Headers(reqHdrRaw)
    // 不把访客真实 IP 传给 GitHub；GitHub 实际看到的是 Cloudflare 出口 IP。
    reqHdrNew.delete('cf-connecting-ip')
    reqHdrNew.delete('x-forwarded-for')
    reqHdrNew.delete('true-client-ip')

    let urlStr = pathname
    let flag = !Boolean(whiteList.length)
    for (let i of whiteList) {
        if (urlStr.includes(i)) {
            flag = true
            break
        }
    }
    if (!flag) {
        return new Response("blocked", {status: 403})
    }
    if (urlStr.search(/^https?:\/\//) !== 0) {
        urlStr = 'https://' + urlStr
    }
    const urlObj = newUrl(urlStr)
    if (urlObj.hostname === 'ghcr.io') {
        if (urlObj.pathname === '/v2' || urlObj.pathname === '/v2/') {
            // 容器客户端先探 /v2/；GHCR 匿名访问会 401，由 Worker 统一认证后直接返回 200
            return new Response(req.method === 'HEAD' ? null : '{}', {
                status: 200,
                headers: {
                    'content-type': 'application/json; charset=utf-8',
                    'content-length': req.method === 'HEAD' ? '0' : '2',
                    'docker-distribution-api-version': 'registry/2.0',
                    'cache-control': 'no-cache',
                    'access-control-allow-origin': '*',
                },
            })
        }
        if (!reqHdrNew.has('authorization')) {
            const ghcrToken = await getGhcrToken(urlObj.pathname)
            if (ghcrToken) reqHdrNew.set('authorization', 'Bearer ' + ghcrToken)
        }
    }
    const isApiHost = urlObj.hostname === 'api.github.com'
    const isRawHost = urlObj.hostname === 'raw.githubusercontent.com'
        || urlObj.hostname === 'gist.githubusercontent.com'
        || urlObj.hostname === 'media.githubusercontent.com'
    const isCodeloadHost = urlObj.hostname === 'codeload.github.com'
    const isGitHubFile = urlObj.hostname === 'github.com'
        && /\/(?:archive|raw|releases\/(?:latest\/)?download)\//.test(urlObj.pathname)
    if ((isApiHost || isRawHost || isCodeloadHost || isGitHubFile) && !reqHdrNew.has('authorization')
        && typeof GITHUB_TOKEN !== 'undefined' && GITHUB_TOKEN) {
        reqHdrNew.set('authorization', 'Bearer ' + GITHUB_TOKEN)
    }
    if (urlObj.hostname === 'api.github.com'
        && /\/actions\/artifacts\/[^/]+\/zip$/.test(urlObj.pathname)) {
        // 工件 zip 端点要 JSON 协商才会 302 到文件；浏览器默认 text/html 会 415
        reqHdrNew.set('accept', 'application/vnd.github+json')
    }

    const ttl = getCacheTtl(urlObj, req)
    const bypassCache = /no-cache|no-store/i.test(req.headers.get('cache-control') || '')
        || req.headers.get('pragma') === 'no-cache'
    let cacheKeyUrl = req.url
    if (urlObj.hostname === 'api.github.com') {
        // 不同 Accept / API 版本代表不同响应，一并进缓存键
        const keyUrl = new URL(req.url)
        const accept = req.headers.get('accept')
        if (accept) keyUrl.searchParams.set('__ghp_accept', accept)
        const apiVersion = req.headers.get('x-github-api-version')
        if (apiVersion) keyUrl.searchParams.set('__ghp_api_version', apiVersion)
        cacheKeyUrl = keyUrl.href
    }
    const rangeHeader = req.headers.get('range')
    const cacheUsable = Boolean(ttl && !bypassCache)
    const cacheKey = new Request(cacheKeyUrl, { method: 'GET' })
    const rangeCacheKey = (cacheUsable && rangeHeader)
        ? buildRangeCacheKey(cacheKeyUrl, rangeHeader)
        : null
    if (cacheUsable) {
        const cache = getCache()
        if (cache) {
            // Range 缓存优先：MDM 等分段下载重复请求时可直接命中对应分段
            if (rangeCacheKey) {
                let cachedRange = null
                try {
                    cachedRange = await cache.match(rangeCacheKey)
                } catch (err) {
                    cachedRange = null
                }
                if (cachedRange) {
                    const hit = rangeCacheHitResponse(cachedRange, req)
                    if (hit) return maybeRewritePagesHtml(req, urlObj, hit)
                }
            }
            let cached = null
            try {
                cached = await cache.match(cacheKey)
            } catch (err) {
                cached = null
            }
            if (cached) {
                const hit = cacheHitResponse(cached, req, e, rangeCacheKey, ttl)
                if (hit) return maybeRewritePagesHtml(req, urlObj, hit)
            }
        }
    }
    // 缓存统一按未压缩内容保存，避免不同 Accept-Encoding 互相污染，也便于 Range 截取
    if (ttl) reqHdrNew.delete('accept-encoding')

    // 单连接客户端：若目标是支持 Range 的文件，并发分段回源
    if (cacheUsable && req.method === 'GET') {
        const parallelRes = await parallelFetch(req, urlObj, reqHdrNew, cacheKey, ttl, e)
        if (parallelRes) return maybeRewritePagesHtml(req, urlObj, parallelRes)
    }

    /** @type {RequestInit} */
    const reqInit = {
        method: req.method,
        headers: reqHdrNew,
        redirect: 'manual',
        body: req.body
    }
    let res = await proxy(urlObj, reqInit)
    if (res.status === 404 && (req.method === 'GET' || req.method === 'HEAD')
        && urlObj.hostname === 'github.com') {
        const assetRes = await fetchReleaseAssetByBrowserUrl(req, urlObj, reqHdrNew)
        if (assetRes) {
            cancelBody(res)
            res = assetRes
        }
    }
    if (cacheUsable && req.method === 'GET') {
        if (rangeHeader) {
            // Cache API 不能直接存 206；按 200 存，命中时再还原为 206
            if (res.status === 206 && rangeCacheKey) {
                storeCache(e, rangeCacheKey, res, ttl, 206, 200)
            } else if (res.status === 200) {
                storeCache(e, cacheKey, res, ttl)
            }
        } else if (res.status === 200) {
            storeCache(e, cacheKey, res, ttl)
        }
    }
    return maybeRewritePagesHtml(req, urlObj, res)
}

/**
 * 私有仓库的 release 页面下载链接不认 Authorization，会返回 404。
 * 用 GitHub API 找到同名 asset，再按 octet-stream 走 API 下载。
 * @param {Request} req
 * @param {URL} urlObj
 * @param {Headers} reqHdrNew
 * @returns {Promise<Response | null>}
 */
async function fetchReleaseAssetByBrowserUrl(req, urlObj, reqHdrNew) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return null
    const dec = function (value) {
        try {
            return decodeURIComponent(value)
        } catch (err) {
            return value
        }
    }
    let apiUrl
    let assetName
    const tagged = /^\/([^/]+)\/([^/]+)\/releases\/download\/([^/]+)\/(.+)$/.exec(urlObj.pathname)
    if (tagged) {
        apiUrl = 'https://api.github.com/repos/' + encodeURIComponent(dec(tagged[1]))
            + '/' + encodeURIComponent(dec(tagged[2]))
            + '/releases/tags/' + encodeURIComponent(dec(tagged[3]))
        assetName = dec(tagged[4])
    } else {
        const latest = /^\/([^/]+)\/([^/]+)\/releases\/latest\/download\/(.+)$/.exec(urlObj.pathname)
        if (!latest) return null
        apiUrl = 'https://api.github.com/repos/' + encodeURIComponent(dec(latest[1]))
            + '/' + encodeURIComponent(dec(latest[2])) + '/releases/latest'
        assetName = dec(latest[3])
    }
    let authorization = reqHdrNew.get('authorization')
    if (!authorization && typeof GITHUB_TOKEN !== 'undefined' && GITHUB_TOKEN) {
        authorization = 'Bearer ' + GITHUB_TOKEN
    }
    if (!authorization) return null
    let metaRes
    try {
        metaRes = await fetch(apiUrl, {
            headers: {
                'accept': 'application/vnd.github+json',
                'authorization': authorization,
                'x-github-api-version': '2022-11-28',
                'user-agent': 'ghp-worker'
            }
        })
    } catch (err) {
        return null
    }
    if (!metaRes.ok) {
        cancelBody(metaRes)
        return null
    }
    let release
    try {
        release = await metaRes.json()
    } catch (err) {
        return null
    }
    const assets = release && Array.isArray(release.assets) ? release.assets : []
    const asset = assets.find(function (item) {
        return item && item.name === assetName && item.url
    })
    if (!asset) return null
    const assetUrl = newUrl(asset.url)
    if (!assetUrl) return null
    const headers = new Headers(reqHdrNew)
    headers.set('accept', 'application/octet-stream')
    headers.set('authorization', authorization)
    /** @type {RequestInit} */
    const init = {
        method: req.method,
        headers: headers,
        redirect: 'manual'
    }
    try {
        return await proxy(assetUrl, init)
    } catch (err) {
        return null
    }
}


/**
 *
 * @param {URL} urlObj
 * @param {RequestInit} reqInit
 */
async function proxy(urlObj, reqInit, meta) {
    const res = await fetch(urlObj.href, reqInit)
    const resHdrOld = res.headers
    const resHdrNew = new Headers(resHdrOld)

    const status = res.status

    if (resHdrNew.has('location')) {
        let _location = resHdrNew.get('location')
        // 入口链接（github.com / api.github.com 等）仍按旧逻辑重写为代理地址；
        // 签名 CDN 跳转默认在 Worker 内部跟随，避免多一次往返、也避免签名暴露在地址栏。
        if (isEntryUrl(_location) || (Config.rewriteAssetRedirect && checkUrl(_location)))
            resHdrNew.set('location', PREFIX + _location)
        else {
            reqInit.redirect = 'follow'
            const nextUrl = newUrl(_location)
            if (nextUrl && nextUrl.hostname.endsWith('.blob.core.windows.net')
                && reqInit.headers) {
                // Actions 工件跳转到 Azure Blob 的 SAS 地址时，继续带 GitHub
                // Authorization 会被 Azure 当成自己的认证，返回 401。
                // 去掉认证头；签名 URL 本身已带 SAS。
                const nextHeaders = new Headers(reqInit.headers)
                nextHeaders.delete('authorization')
                nextHeaders.delete('cookie')
                reqInit = { ...reqInit, headers: nextHeaders }
            }
            return proxy(nextUrl, reqInit, meta)
        }
    }
    resHdrNew.set('access-control-expose-headers', '*')
    resHdrNew.set('access-control-allow-origin', '*')

    resHdrNew.delete('content-security-policy')
    resHdrNew.delete('content-security-policy-report-only')
    resHdrNew.delete('clear-site-data')

    if (meta) meta.finalUrl = urlObj.href

    return new Response(res.body, {
        status,
        headers: resHdrNew,
    })
}

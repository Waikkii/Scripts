/*
 * TestFlight 公开邀请监控 — Surge iOS
 * 只读取公开页面；开放时通知。支持多个链接。
 * 在仓库的 APPS 中增加条目即可。
 * 修改后请在 Surge 中更新此远程脚本，再运行检查。
 */
"use strict";

const VERSION = "1.1.0";
const APPS = [
  { name: "微信 WeChat", url: "https://testflight.apple.com/join/6z7W3rx1" },
  // { name: "另一个应用", url: "https://testflight.apple.com/join/替换成邀请码" },
];

// 留空使用 Surge 当前路由。需要指定出口时，填写已有的策略组名称。
const POLICY = "";
const REQUEST_TIMEOUT = 12;
const LABELS = { open: "开放加入", full: "名额已满", closed: "暂停招募" };
const MANUAL = typeof $trigger !== "undefined";

function plainText(html) {
  return html.replace(/<[^>]*>/g, " ")
    .replace(/&#(x[0-9a-f]+|[0-9]+);/gi, (entity, value) => {
      const code = /^x/i.test(value) ? parseInt(value.slice(1), 16) : Number(value);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    })
    .replace(/&apos;|&rsquo;|&lsquo;|[\u2018\u2019]/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/\s+/g, " ").trim();
}

function statusText(html) {
  // 限定到真正的状态区域；已满页面也包含隐藏的安装按钮。
  const clean = String(html || "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  const start = /<div\b[^>]*\bclass\s*=\s*["'][^"']*\bbeta-status\b[^"']*["'][^>]*>/i.exec(clean);
  if (!start) return "";

  // 状态区域内有嵌套的图标 div，不能在第一个 </div> 处截断。
  const tags = /<\/?div\b[^>]*>/gi;
  const from = start.index + start[0].length;
  tags.lastIndex = from;
  let depth = 1;
  let tag;
  let block = null;
  while ((tag = tags.exec(clean))) {
    depth += /^<\//.test(tag[0]) ? -1 : 1;
    if (depth === 0) {
      block = clean.slice(from, tag.index);
      break;
    }
  }
  if (block === null) return "";
  const span = /<span\b[^>]*>([\s\S]*?)<\/span\s*>/i.exec(block);
  return span ? plainText(span[1]) : "";
}

function classifyMessage(message) {
  if (/^This beta is full\.?$/i.test(message)) return "full";
  if (/^This beta (?:isn't|is not) accepting (?:any )?new testers right now\.?$/i.test(message)) return "closed";
  if (/^To join (?:the )?.+ beta, open the link .+ after you install TestFlight\.?$/i.test(message)) return "open";

  // Apple 实际可能返回简体或繁体中文，即使请求头指定英文。
  const compact = message.replace(/\s+/g, "");
  if (/^此Beta版(?:本)?(?:的)?(?:测试员|測試員|测试人员|測試人員)(?:名额|名額)?已(?:额|額)?(?:满|滿)[。.]?$/i.test(compact)) return "full";
  if (/^此Beta版(?:本)?(?:目前)?不(?:再)?接受(?:任何)?新(?:的)?(?:测试员|測試員|测试人员|測試人員)[。.]?$/i.test(compact)) return "closed";
  if (/^要加入Beta版.+测试[，,]请先在.+上安装TestFlight[，,]然后打开链接[。.]?$/i.test(compact)
      || /^若要參與.+的Beta版測試[，,]請安裝TestFlight[，,]然後從.+上打開連結[。.]?$/i.test(compact)) return "open";
  return "unknown";
}

function classify(html) {
  return classifyMessage(statusText(html));
}

function logUnknownPage(app, page, message) {
  const body = typeof page.body === "string" ? page.body : "";
  const title = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(body);
  const headers = page.headers || {};
  const contentTypeKey = Object.keys(headers).find(key => key.toLowerCase() === "content-type");
  console.log("TestFlight 页面诊断 " + JSON.stringify({
    version: VERSION, app: app.name, http: page.status,
    contentType: contentTypeKey ? headers[contentTypeKey] : "",
    bodyType: typeof page.body, length: body.length,
    title: title ? plainText(title[1]).slice(0, 120) : "",
    statusText: message.slice(0, 200),
  }));
}

function loadState(key) {
  try { return JSON.parse($persistentStore.read(key) || "{}") || {}; }
  catch (_) { return {}; }
}

function saveState(key, state) {
  if (!$persistentStore.write(JSON.stringify(state), key)) {
    console.log("警告：状态未能保存，可能出现重复提醒。");
  }
}

function requestPage(url) {
  return new Promise((resolve, reject) => {
    const options = {
      url,
      timeout: REQUEST_TIMEOUT,
      "auto-redirect": false,
      "auto-cookie": false,
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
        "Accept": "text/html",
        "Accept-Language": "en-US,en;q=0.9",
        "Cache-Control": "no-cache",
      },
    };
    if (POLICY) options.policy = POLICY;
    $httpClient.get(options, (error, response, body) => {
      if (error) return reject(new Error(String(error)));
      if (!response || Number(response.status) !== 200) {
        return reject(new Error("HTTP " + (response ? response.status : "无响应")));
      }
      resolve({ body, status: response.status, headers: response.headers });
    });
  });
}

async function checkApp(app) {
  const key = "tf-monitor-" + app.code;
  const previous = loadState(key);
  const first = !previous.checkedAt || previous.version !== VERSION;
  const checkedAt = new Date().toISOString();
  try {
    const page = await requestPage(app.url);
    const message = statusText(page.body);
    const status = classifyMessage(message);
    if (status === "unknown") {
      logUnknownPage(app, page, message);
      throw new Error("页面状态无法识别：" + (message.slice(0, 100) || "未找到 TestFlight 状态文字"));
    }
    const notify = status === "open" && previous.status !== "open";
    if (notify) {
      $notification.post("TestFlight 有名额", app.name,
        "邀请页面已开放。点击打开链接，前往 TestFlight 加入。", {
          url: app.url,
          sound: true,
        });
    }
    saveState(key, { status, checkedAt, confirmedAt: checkedAt, error: null, version: VERSION });
    const line = app.name + "：" + LABELS[status];
    console.log(checkedAt + " " + line);
    return { line, first, notified: notify };
  } catch (error) {
    // 检测失败不改变上次确认的开放/已满状态，避免恢复网络后重复提醒。
    const message = String(error.message || error).slice(0, 160);
    saveState(key, Object.assign({}, previous, { checkedAt, error: message, version: VERSION }));
    const line = app.name + "：检测失败（" + message + "）";
    console.log(checkedAt + " " + line);
    return { line, first, notified: false };
  }
}

async function main() {
  console.log("TestFlight v" + VERSION + " 开始检查");
  if (!APPS.length) throw new Error("请先在 APPS 中添加 TestFlight 邀请链接。");
  if (APPS.length > 20) throw new Error("此版本每次最多检查 20 个链接，请缩小监控列表。");
  const seen = {};
  const apps = APPS.map(item => {
    const match = /^https:\/\/testflight\.apple\.com\/join\/([a-z0-9]{8})\/?(?:[?#].*)?$/i.exec(String(item.url || "").trim());
    if (!match) throw new Error("邀请链接格式错误：" + (item.name || item.url || "空条目"));
    return { name: String(item.name || match[1]), code: match[1], url: "https://testflight.apple.com/join/" + match[1] };
  }).filter(app => {
    if (seen[app.code]) return false;
    seen[app.code] = true;
    return true;
  });
  const results = await Promise.all(apps.map(checkApp));
  if ((MANUAL || results.some(r => r.first)) && !results.some(r => r.notified)) {
    $notification.post("TestFlight 检查结果", "v" + VERSION + " · 已检查 " + apps.length + " 个链接",
      results.map(r => r.line).join("\n"), { sound: false });
  }
}

main().catch(error => {
  const message = String(error.message || error);
  console.log(message);
  const key = "tf-monitor-setup-error";
  if (MANUAL || $persistentStore.read(key) !== message) {
    $notification.post("TestFlight 监控配置需要修改", "", message);
    $persistentStore.write(message, key);
  }
}).then(() => $done());

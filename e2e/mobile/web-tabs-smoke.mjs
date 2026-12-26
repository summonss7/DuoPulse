#!/usr/bin/env node
// DuoPulse — стенд ВКЛАДОК WEB-ОВЕРЛЕЯ мобильной ветки (карточка duopulse-290,
// жалоба «в мобильной версии не могу открыть несколько вкладок, и если зашёл
// на страницу — нет меню закладок сверху, они только при старте»). Оверлей был
// одним WebView: каждый адрес заменял страницу, «домой» разбирал оверлей, лист
// вкладок знал только видео, строки закладок в шапке не было. Фикс — страницы
// вкладками (своя WebView у каждой, MobileWebHelper), «домой» прячет, лист
// старта показывает и видео, и страницы, третий ряд шапки — строка закладок.
// debug-APK + CDP 9223 (конвенция смоуков 144/165/211/212) + локальный сервер
// (10.0.2.2). Нативная шапка оверлея — НЕ DOM: uiautomator-дамп (иконки шапки
// узнаются по классу MobileWebHelper$…Icon, Address EditText — по
// content-desc «Адресная строка»; стартовый экран таких не отдаёт). Результат —
// e2e/mobile/web-tabs-smoke-last-run.json (gitignore, рантайм-артефакт).
import { execFile, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { join, dirname } from "node:path";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ADB = process.env.ANDROID_HOME
  ? join(process.env.ANDROID_HOME, "platform-tools", "adb.exe")
  : "adb";
const CDP_PORT = Number(process.env.CDP_PORT || 9223);
const HTTP_PORT = Number(process.env.DP290_HTTP_PORT || 8898); // 8899 — excluded-диапазон Windows
const PKG = "dev.duopulse.mobile";

/** Свежий debug-APK: env DP290_APK либо новейший по ВРЕМЕНИ из gen-выходов и
 *  builds/ (в builds/ может лежать артефакт прошлой недели — грабля 218/237). */
function newestApk() {
  const found = [];
  const walk = (d, depth) => {
    if (depth > 4) return;
    let ents = [];
    try { ents = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (/debug\.apk$/i.test(e.name)) found.push(p);
    }
  };
  walk(join(ROOT, "src-tauri", "gen", "android", "app", "build", "outputs", "apk"), 0);
  walk(join(ROOT, "builds"), 0);
  found.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return found[0];
}
const APK = process.env.DP290_APK || newestApk();
if (!APK || !statSync(APK, { throwIfNoEntry: false })) throw new Error("debug-APK не найден");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync(ADB, ["-s", process.env.ANDROID_SERIAL || "emulator-5554", ...a],
  { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const checks = [];
const check = (name, ok, extra = "") => {
  checks.push({ name, ok: !!ok, extra });
  console.log(`  ${ok ? "✓" : "✗"} ${name}${extra ? ` — ${extra}` : ""}`);
  if (!ok) process.exitCode = 1;
};

// --- страницы стенда (уникальный ?r=: мёртвые CDP-цели висят в /json) --------
const R = `${Date.now()}${process.pid}`;
const page = (name) => `<!doctype html><meta charset=utf-8>` +
  `<meta name=viewport content="width=device-width,initial-scale=1">` +
  `<title>DP290-${name.toUpperCase()}</title><h1>page ${name}</h1>` +
  // duopulse-335: ссылка «видео YouTube» на каждой странице — меню долгого
  // нажатия открывает её ленивой вкладкой плеера, не поднимая плеер
  `<p><a id="lyt" href="https://m.youtube.com/watch?v=dQw4w9WgXcQ"` +
  ` style="display:inline-block;padding:28px 44px;font-size:22px">yt-video</a></p>` +
  (name === "a"
    ? `<p><a id="lb" href="/b.html" style="display:inline-block;padding:28px 44px;font-size:22px">link-to-b</a></p>` +
      `<input id="inp" value="">`
    : "");
const server = createServer((req, res) => {
  const m = /^\/([abc])\.html/.exec(req.url || "");
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page(m ? m[1] : "c"));
});
await new Promise((r) => server.listen(HTTP_PORT, "127.0.0.1", r));
const BASE = `http://10.0.2.2:${HTTP_PORT}`;

// --- установка и запуск --------------------------------------------------------
console.log(`APK: ${APK}`);
// мягкая клавиатура: у AVD hw.keyboard=yes она погашена — проверка фокуса
// омнибокса (mInputShown) требует флаг на время прогона (паттерн 250/256)
const imePrev = adb("shell", "settings", "get", "secure", "show_ime_with_hard_keyboard").trim();
adb("shell", "settings", "put", "secure", "show_ime_with_hard_keyboard", "1");
let cleaned = false;
const cleanup = () => {
  if (cleaned) return;
  cleaned = true;
  try { adb("shell", "settings", "put", "secure", "show_ime_with_hard_keyboard",
    imePrev === "null" || !imePrev ? "0" : imePrev); } catch { /* эмулятор ушёл */ }
  try { adb("shell", "am", "force-stop", PKG); } catch { /* уже мёртв */ }
};
process.on("exit", cleanup); // и на исключении: флаг и приложение не текут
adb("install", "-r", APK);
adb("shell", "pm", "clear", PKG);
adb("logcat", "-c");
adb("shell", "am", "start", "-n", `${PKG}/.MainActivity`);
let pid = "";
for (let i = 0; i < 30 && !pid; i++) {
  try { pid = adb("shell", "pidof", PKG).trim(); } catch { /* pidof без процесса — код 1 */ }
  if (!pid) await sleep(500);
}
if (!pid) throw new Error("процесс приложения не поднялся");
adb("forward", `tcp:${CDP_PORT}`, `localabstract:webview_devtools_remote_${pid}`);

const targets = async () => {
  try {
    return (await (await fetch(`http://localhost:${CDP_PORT}/json`)).json())
      .filter((t) => t.type === "page");
  } catch { return []; } // сокет webview_devtools_remote поднимается позже старта
};
async function connect(t) {
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  // таймаут на коннект: мёртвая цель прошлого WebView не открывает сокет
  // и не роняет его — без потолка стенд висит
  await new Promise((res, rej) => {
    const timer = setTimeout(() => { try { ws.close(); } catch { /* мёртвая */ } rej(new Error("cdp timeout")); }, 4000);
    ws.onopen = () => { clearTimeout(timer); res(); };
    ws.onerror = (e) => { clearTimeout(timer); rej(e); };
  });
  let i = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };
  const evalJs = (expr) => new Promise((res, rej) => {
    const id = ++i;
    pending.set(id, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result.result.value)));
    ws.send(JSON.stringify({
      id, method: "Runtime.evaluate",
      params: { expression: expr, returnByValue: true, awaitPromise: true },
    }));
  });
  const invoke = (cmd, args) =>
    evalJs(`window.__TAURI__.core.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
  return { url: t.url, evalJs, invoke, close: () => ws.close() };
}

/** Живая CDP-цель страницы оверлея по предикату {t: title, u: href} (мёртвые
 *  цели висят в /json — опрос коннектом; цель фоновой вкладки отвечает тоже). */
async function pageTarget(pred, ms = 20000) {
  for (let a = 0; a < ms / 500; a++) {
    for (const t of await targets()) {
      const c = await connect(t).catch(() => null);
      if (!c) continue;
      const info = await c.evalJs("JSON.stringify({t:document.title,u:location.href})")
        .then(JSON.parse).catch(() => null);
      if (info && pred(info)) return c;
      c.close();
    }
    await sleep(500);
  }
  throw new Error(`страница оверлея не найдена: ${pred}`);
}

/** UI-webview DuoPulse (DOM-предикат: хук шапки есть только в мобильной ветке). */
async function uiPage() {
  for (let a = 0; a < 30; a++) {
    for (const t of await targets()) {
      const c = await connect(t).catch(() => null);
      if (!c) continue;
      const ok = await c.evalJs("typeof window.__duopulseHeaderState").catch(() => "");
      if (ok === "function") return c;
      c.close();
    }
    await sleep(500);
  }
  throw new Error("UI-webview мобильной ветки не найден");
}

/** uiautomator-дамп: нативная шапка оверлея (Kotlin-вьюхи, из CDP недостижимы;
 *  GONE-вьюхи в dump не попадают). Ретрай: dump падает «could not get idle
 *  state» на анимациях. */
function dump() {
  const dumpPath = `/sdcard/window_dump_${process.pid}.xml`;
  let xml = "";
  for (let a = 0; a < 4 && !xml.includes("<node"); a++) {
    try {
      adb("shell", "uiautomator", "dump", dumpPath);
      xml = adb("exec-out", "cat", dumpPath);
    } catch { /* ретрай */ }
    if (!xml.includes("<node")) { try { adb("shell", "rm", "-f", dumpPath); } catch { /* пусто */ } }
  }
  if (!xml.includes("<node")) throw new Error("uiautomator dump не удался");
  return [...xml.matchAll(/<node [^>]*?>/g)].map((m) => m[0]);
}
const attr = (node, name) => (node.match(new RegExp(`${name}="([^"]*)"`)) || [])[1] || "";
const tap = (node) => {
  const [, x1, y1, x2, y2] = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/).map(Number);
  adb("shell", "input", "tap", String(Math.round((x1 + x2) / 2)), String(Math.round((y1 + y2) / 2)));
};
/** Тап по нативной иконке шапки оверлея: uiautomator отдаёт кастомные вьюхи
 *  классом android.view.View (View.getAccessibilityClassName — не имя подкласса),
 *  а одноимённые кнопки стартового экрана (DOM) — android.widget.Button;
 *  различаем по классу, content-desc у них одинаковые. */
const icon = (desc) => (n) =>
  attr(n, "class") === "android.view.View" && attr(n, "content-desc") === desc;
async function tapWhere(pred, ms = 8000) {
  for (let i = 0; i < ms / 400; i++) {
    const n = dump().find(pred);
    if (n) { tap(n); return true; }
    await sleep(400);
  }
  return false;
}
const overlayUp = (nodes) => nodes.some((n) => attr(n, "content-desc") === "Адресная строка");
/** Текст поля адреса шапки; пустое поле uiautomator показывает подсказкой
 *  («Адрес или поиск») — это и есть пустой омнибокс. */
const addrText = (nodes) => {
  const t = attr(nodes.find((n) => attr(n, "content-desc") === "Адресная строка") || "", "text");
  return t === "Адрес или поиск" ? "" : t;
};
const badgeOf = (nodes) => {
  for (const n of nodes) {
    if (/^\d{1,2}$/.test(attr(n, "text")) && attr(n, "class").includes("TextView")) return attr(n, "text");
  }
  return null;
};
/** Текст в ШАПКЕ оверлея (выше WebView оверлея — последний WebView дампа):
 *  чип строки закладок. Заголовок страницы телом страницы не рисуется, но
 *  проверка привязана к шапке, а не к экрану целиком. */
const webViewTop = (nodes) => {
  const wv = nodes.filter((n) => attr(n, "class") === "android.webkit.WebView").at(-1);
  const m = wv && wv.match(/bounds="\[\d+,(\d+)\]/);
  return m ? Number(m[1]) : Infinity;
};
const headerTextNodes = (nodes, text) => {
  const top = webViewTop(nodes);
  return nodes.filter((n) => {
    if (attr(n, "text") !== text || !attr(n, "class").includes("TextView")) return false;
    const m = n.match(/bounds="\[\d+,(\d+)\]/);
    return !!m && Number(m[1]) < top;
  });
};
const hasText = (nodes, text) => headerTextNodes(nodes, text).length > 0;
/** Диагностика ложного «чипа»: где ещё на экране встретился текст. */
const whereText = (nodes, text) =>
  nodes.filter((n) => attr(n, "text") === text)
    .map((n) => `${attr(n, "class").split(".").pop()}@${(n.match(/bounds="[^"]*"$/) || [""])[0]}`)
    .join(" | ") || "нет";
async function tapHeaderText(text, ms = 8000) {
  for (let i = 0; i < ms / 400; i++) {
    const n = headerTextNodes(dump(), text)[0];
    if (n) { tap(n); return true; }
    await sleep(400);
  }
  return false;
}
const kbShown = () => /mInputShown=true/.test(adb("shell", "dumpsys", "input_method"));
async function until(fn, ms = 8000) {
  let v;
  for (let i = 0; i < ms / 300; i++) {
    v = await Promise.resolve().then(fn).catch(() => null); // fn бывает синхронным
    if (v) return v;
    await sleep(300);
  }
  return v;
}

// ── сценарий ────────────────────────────────────────────────────────────────
let ui = await uiPage();
console.log("UI-webview найден");
const snap = async () => JSON.parse(await ui.evalJs("JSON.stringify(window.__duopulseMobileTabs())"));
const webList = async () => JSON.parse(await ui.invoke("mobile_web_tabs", undefined));
const opened = JSON.parse(await ui.invoke("mobile_web_tabs", undefined));
check("старт: web-вкладок нет (mobile_web_tabs — пустой список)",
  Array.isArray(opened) && opened.length === 0, JSON.stringify(opened));

// 1) первая страница — вкладка оверлея
const A = await ui.invoke("mobile_web_open", { url: `${BASE}/a.html?r=${R}`, incognito: false });
const a = await pageTarget((i) => i.t === "DP290-A" && i.u.includes("/a.html"));
await a.evalJs("window.__mark = 424242; document.getElementById('inp').value = 'typed-a'; 'ok'");
const t0 = await a.evalJs("performance.timeOrigin");
let s = await snap();
let nodes = dump();
check("open: страница — вкладка оверлея (зеркало 1, бейдж «1», шапка на месте)",
  A === "opened" && s.webTabs.length === 1 && s.count === 1 && badgeOf(nodes) === "1" && overlayUp(nodes),
  `webTabs=${s.webTabs.length} count=${s.count} badge=${badgeOf(nodes)}`);

// 2) «⌂ домой»: оверлей прячется, страница остаётся вкладкой
check("⌂ шапки оверлея найден (HomeIcon)", await tapWhere(icon("На стартовый экран")));
const homeOmnibox = await until(async () => {
  const v = await ui.evalJs("document.getElementById('mOmnibox').value");
  return v === "" ? v : null;
}, 5000);
nodes = dump();
const listHome = await webList();
check("«домой»: оверлей спрятан, омнибокс старта пуст, страница ЖИВА вкладкой",
  homeOmnibox === "" && !overlayUp(nodes) && listHome.length === 1 && listHome[0].title === "DP290-A",
  `overlay=${overlayUp(nodes)} tabs=${listHome.length}`);

// 3) вторая страница со старта — вторая вкладка; первая не перезагружена
await ui.invoke("mobile_web_open", { url: `${BASE}/b.html?r=${R}`, incognito: false });
const b = await pageTarget((i) => i.t === "DP290-B" && i.u.includes("r="));
s = await snap();
nodes = dump();
const markA = await a.evalJs("window.__mark");
const tA = await a.evalJs("performance.timeOrigin");
check("вторая страница — ВТОРАЯ вкладка (не замена): бейдж «2», адрес — второй",
  s.webTabs.length === 2 && s.count === 2 && badgeOf(nodes) === "2" && addrText(nodes).includes("b.html"),
  `webTabs=${s.webTabs.length} badge=${badgeOf(nodes)}`);
check("первая вкладка не перезагружена: документ тот же, пометка и поле целы",
  markA === 424242 && tA === t0 && (await a.evalJs("document.getElementById('inp').value")) === "typed-a",
  `mark=${markA} timeOrigin${tA === t0 ? " тот же" : " ИЗМЕНИЛСЯ"}`);

// 4) лист вкладок из шапки оверлея: web-строки
check("кнопка «Вкладки» шапки найдена (TabsIcon)", await tapWhere(icon("Вкладки")));
await until(async () => (await snap()).switcherOpen);
nodes = dump();
const labels = JSON.parse(await ui.evalJs(
  "JSON.stringify([...document.querySelectorAll('.m-tabs-web .m-tabs-main')].map((e) => e.textContent))"));
check("лист вкладок: две web-строки (🌐 заголовок), оверлей спрятан",
  labels.length === 2 && labels[0] === "🌐 DP290-A" && labels[1] === "🌐 DP290-B" && !overlayUp(nodes),
  JSON.stringify(labels));

// 5) выбор строки → оверлей показывает первую вкладку, документ тот же
const idA = s.webTabs.find((w) => w.title === "DP290-A").id;
await ui.evalJs(
  `(function(){var r=document.querySelector('.m-tabs-web[data-web-id="${idA}"] .m-tabs-main');` +
  "if(!r)return false;r.click();return true})()");
const shown = await until(async () => (overlayUp(dump()) ? true : null));
s = await snap();
nodes = dump();
check("выбор строки: первая вкладка снова на экране (адрес a.html), лист закрыт",
  shown && addrText(nodes).includes("a.html") && !s.switcherOpen, `addr=${addrText(nodes).slice(-22)}`);
check("документ первой вкладки тот же (timeOrigin/пометка) — переключение не перезагружает",
  (await a.evalJs("performance.timeOrigin")) === t0 && (await a.evalJs("window.__mark")) === 424242);

// 6) долгое нажатие на ссылку → «Открыть в новой вкладке» — ФОНОМ (duopulse-335:
//    «открывалось в новой вкладке, но не переходило в неё»): активной остаётся
//    текущая страница, новая грузится в фоне и лежит строкой в листе
const rect = JSON.parse(await a.evalJs("JSON.stringify((function(){var r=document.getElementById('lb')" +
  ".getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,d:window.devicePixelRatio}})())"));
nodes = dump();
const wvs = nodes.filter((n) => attr(n, "class") === "android.webkit.WebView");
const [, wx, wy] = wvs.at(-1).match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/).map(Number);
adb("shell", "input", "swipe", String(Math.round(wx + rect.x * rect.d)), String(Math.round(wy + rect.y * rect.d)),
  String(Math.round(wx + rect.x * rect.d)), String(Math.round(wy + rect.y * rect.d)), "900");
const menuShown = await tapWhere((n) => /Открыть в новой вкладке/.test(attr(n, "text")));
const linkPage = await pageTarget((i) => i.u.endsWith("/b.html"), 12000).catch(() => null);
// фоновая вкладка грузится НЕ активной: её заголовок появляется в зеркале листа
const bgTab = await until(async () => {
  const w = (await snap()).webTabs.find((x) => x.url.endsWith("/b.html"));
  return w && w.title === "DP290-B" ? w : null;
}, 12000);
s = await snap();
nodes = dump();
check("долгое нажатие → меню → «Открыть в новой вкладке»: третья вкладка с адресом ссылки",
  menuShown && !!linkPage && s.webTabs.length === 3 && s.webTabs.some((w) => w.url.endsWith("/b.html")),
  `menu=${menuShown} webTabs=${s.webTabs.length}`);
check("duopulse-335: перехода НЕТ — активной остаётся первая страница (адрес a.html), оверлей на экране",
  overlayUp(nodes) && addrText(nodes).includes("a.html"), `addr=${addrText(nodes).slice(-22)}`);
check("duopulse-335: фоновая вкладка грузится в фоне (заголовок DP290-B в зеркале), бейдж «3»",
  !!bgTab && badgeOf(nodes) === "3", `title=${bgTab ? bgTab.title : "-"} badge=${badgeOf(nodes)}`);
check("duopulse-335: документ активной страницы не тронут (пометка и поле целы)",
  (await a.evalJs("window.__mark")) === 424242 &&
  (await a.evalJs("document.getElementById('inp').value")) === "typed-a");

// 6b) duopulse-335: открытая фоном вкладка показывается выбором в листе шапки
check("кнопка «Вкладки» шапки найдена (TabsIcon — лист с фоновой)", await tapWhere(icon("Вкладки")));
await until(async () => (await snap()).switcherOpen);
const idBg = s.webTabs.find((w) => w.url.endsWith("/b.html")).id;
await ui.evalJs(
  `(function(){var r=document.querySelector('.m-tabs-web[data-web-id="${idBg}"] .m-tabs-main');` +
  "if(!r)return false;r.click();return true})()");
const bgShown = await until(async () => {
  const t = addrText(dump());
  return t.endsWith("/b.html") ? t : null;
}, 10000);
nodes = dump();
check("duopulse-335: выбор фоновой вкладки в листе показывает её (адрес b.html), лист закрыт",
  !!bgShown && overlayUp(nodes) && !(await snap()).switcherOpen, `addr=${bgShown || "-"}`);

// 6c) duopulse-335 (сам запрос Артёма: «открывать с главной YouTube много
//     вкладок и смотреть потом»): ссылка видео YouTube из меню долгого
//     нажатия — ленивая вкладка встроенного плеера, плеер НЕ поднимается
const yrect = JSON.parse(await linkPage.evalJs("JSON.stringify((function(){var r=document.getElementById('lyt')" +
  ".getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,d:window.devicePixelRatio}})())"));
nodes = dump();
{
  const w = nodes.filter((n) => attr(n, "class") === "android.webkit.WebView");
  const [, x0, y0] = w.at(-1).match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/).map(Number);
  adb("shell", "input", "swipe", String(Math.round(x0 + yrect.x * yrect.d)), String(Math.round(y0 + yrect.y * yrect.d)),
    String(Math.round(x0 + yrect.x * yrect.d)), String(Math.round(y0 + yrect.y * yrect.d)), "900");
}
const ytMenu = await tapWhere((n) => /Открыть в новой вкладке/.test(attr(n, "text")));
const ytTab = await until(async () => {
  const s2 = await snap();
  return s2.tabs.length === 1 && s2.tabs[0].videoId === "dQw4w9WgXcQ" ? s2 : null;
}, 8000);
const ytTitled = await until(async () => ((ytTab && (await snap()).tabs[0]?.title) ? true : null), 10000);
await sleep(700); // пинг шапки (debounce 200 мс) — бейдж оверлея
nodes = dump();
check("duopulse-335: «Открыть в новой вкладке» на видео YouTube — ленивая вкладка плеера (iframe не грузится), плеер НЕ поднялся",
  ytMenu && !!ytTab && ytTab.activeVideoId === null && ytTab.tabs[0].loaded === false && overlayUp(nodes) &&
  addrText(nodes).endsWith("/b.html"),
  `menu=${ytMenu} tabs=${ytTab ? ytTab.tabs.length : "-"} active=${ytTab ? ytTab.activeVideoId : "-"} addr=${addrText(nodes).slice(-14)}`);
check("duopulse-335: бейдж шапки оверлея вырос живьём (3 страницы + видео = «4»)",
  !!ytTab && badgeOf(nodes) === "4", `badge=${badgeOf(nodes)}`);
check("duopulse-335: заголовок фоновой вкладки — название видео из player-ответа", !!ytTitled,
  ytTab ? `title=${JSON.stringify((await snap()).tabs[0]?.title || "").slice(0, 60)}` : "");

// 6d) duopulse-335: выбор видео-вкладки в листе поднимает плеер; «назад»
//     возвращает на страницу; ✕ листа закрывает видео-вкладку
check("кнопка «Вкладки» шапки найдена (TabsIcon — лист с видео)", await tapWhere(icon("Вкладки")));
await until(async () => (await snap()).switcherOpen);
await ui.evalJs(
  "(function(){var r=document.querySelector('.m-tabs-row:not(.m-tabs-web) .m-tabs-main');" +
  "if(!r)return false;r.click();return true})()");
const ytShown = await until(async () => {
  const s2 = await snap();
  return s2.activeVideoId === "dQw4w9WgXcQ" && s2.tabs[0]?.loaded ? s2 : null;
}, 10000);
await sleep(800);
nodes = dump();
check("duopulse-335: выбор видео-вкладки в листе грузит её и поднимает плеер (оверлей спрятан)",
  !!ytShown && !overlayUp(nodes), `active=${ytShown ? ytShown.activeVideoId : "-"} overlay=${overlayUp(nodes)}`);
adb("shell", "input", "keyevent", "4"); // системный «назад» из плеера
const backToPage = await until(async () => {
  const n2 = dump();
  return overlayUp(n2) && addrText(n2).endsWith("/b.html") ? n2 : null;
}, 10000);
check("duopulse-335: «назад» из плеера возвращает на страницу (оверлей на экране), видео снято с активной",
  !!backToPage && (await snap()).activeVideoId === null, `overlay=${!!backToPage}`);
check("кнопка «Вкладки» шапки найдена (TabsIcon — закрыть видео)", await tapWhere(icon("Вкладки")));
await until(async () => (await snap()).switcherOpen);
await ui.evalJs(
  "(function(){var d=document.querySelector('.m-tabs-row:not(.m-tabs-web) .m-tabs-del');" +
  "if(!d)return false;d.click();return true})()");
const videoClosed = await until(async () => ((await snap()).tabs.length === 0 ? true : null), 8000);
check("duopulse-335: ✕ строки листа закрывает видео-вкладку (в листе снова только 3 страницы)",
  !!videoClosed && (await snap()).count === 3, `count=${(await snap()).count}`);
await ui.evalJs("(function(){var b=document.querySelector('.m-tabs-wrap:not([hidden]) .m-sheet-backdrop');" +
  "if(!b)return false;b.click();return true})()");
adb("shell", "input", "keyevent", "4"); // со старта — «назад» возвращает оверлей
const overlayBack = await until(async () => {
  const n2 = dump();
  return overlayUp(n2) && addrText(n2).endsWith("/b.html") ? n2 : null;
}, 10000);
check("после закрытия листа «назад» возвращает оверлей на страницу b.html", !!overlayBack,
  `overlay=${!!overlayBack}`);

// 7) «⋮» → «Новая вкладка»: пустая вкладка, омнибокс в фокусе
check("«⋮» шапки найден (DotsIcon)", await tapWhere(icon("Меню")));
check("пункт «Новая вкладка» найден и нажат",
  await tapWhere((n) => /⧉\s+Новая вкладка/.test(attr(n, "text"))));
const blank = await until(async () => {
  const l = await webList();
  return l.length === 4 && l.at(-1).url === "" ? l : null;
});
const kb = await until(() => (kbShown() ? true : null), 6000);
const addrBlank = addrText(dump());
check("«Новая вкладка»: пустая вкладка активна, омнибокс пуст и в фокусе (клавиатура)",
  !!blank && addrBlank === "" && !!kb, `tabs=${blank ? blank.length : "?"} addr=${JSON.stringify(addrBlank)} kb=${!!kb}`);

// 8) «назад» на пустой закрывает её, сосед активен
// «назад» при поднятой клавиатуре сначала прячет её (системное поведение) —
// второе нажатие закрывает вкладку
let afterBlank = null;
for (let i = 0; i < 3 && !afterBlank; i++) {
  adb("shell", "input", "keyevent", "4");
  afterBlank = await until(async () => {
    const l = await webList();
    return l.length === 3 ? l : null;
  }, 4000);
}
check("«назад» на пустой вкладке закрывает её (3 вкладки), клавиатура спрятана",
  !!afterBlank && !kbShown() && overlayUp(dump()), `tabs=${afterBlank ? afterBlank.length : "?"}`);

// 9) строка закладок шапки: ☆ страницы → чип в шапке оверлея
await ui.invoke("mobile_web_open", { url: `${BASE}/c.html?r=${R}`, incognito: false });
await pageTarget((i) => i.t === "DP290-C" && i.u.includes("r="));
nodes = dump();
check("до закладки чипа DP290-C в шапке нет", !hasText(nodes, "DP290-C"),
  hasText(nodes, "DP290-C") ? "текст на экране: " + whereText(nodes, "DP290-C") : "");
check("звёздочка шапки найдена (StarIcon)", await tapWhere(icon("В избранное")));
// duopulse-307: ☆ теперь СПРАШИВАЕТ раздел (нижний лист, паритет Windows) —
// кладём в «Избранное» (дефолт): чип строки = закладка дефолтной группы
check("шит выбора раздела открыт, тап «Избранное (по умолчанию)»",
  await tapWhere((n) => attr(n, "text") === "Избранное (по умолчанию)" &&
    attr(n, "class").includes("TextView")));
const chip = await until(() => (hasText(dump(), "DP290-C") ? true : null), 10000);
check("☆ страницы: закладка появилась ЧИПОМ в шапке оверлея (строка закладок)", !!chip);

// 10) тап по чипу — адрес в текущей вкладке
check("«⋮» → «Новая вкладка» (для чипа)", await tapWhere(icon("Меню")) &&
  await tapWhere((n) => /⧉\s+Новая вкладка/.test(attr(n, "text"))));
await until(async () => ((await webList()).at(-1)?.url === "" ? true : null));
await sleep(700); // окно пункта «Новая вкладка» доедает анимацию закрытия
check("чип DP290-C найден и нажат", await tapHeaderText("DP290-C"));
const chipNav = await until(() => (addrText(dump()).includes("c.html") ? true : null));
check("тап по чипу строки: адрес закладки открыт в ТЕКУЩЕЙ вкладке",
  !!chipNav, `addr=${addrText(dump()).slice(-24)}`);

// 11) настройка «Закладки под адресом»: ряд шапки — живое зеркало
await ui.evalJs(`(function(){var s=document.getElementById('mBmbar');s.value='off';` +
  "s.dispatchEvent(new Event('change'));return s.value})()");
const off = await until(() => (hasText(dump(), "DP290-C") ? null : true), 10000);
await ui.evalJs(`(function(){var s=document.getElementById('mBmbar');s.value='on';` +
  "s.dispatchEvent(new Event('change'));return s.value})()");
const on = await until(() => (hasText(dump(), "DP290-C") ? true : null), 10000);
check("«Закладки под адресом» выкл/вкл: ряд шапки исчезает и возвращается (пинг без смены адреса)",
  !!off && !!on, `off=${!!off} on=${!!on}`);
check("звёздочка: снять закладку", await tapWhere(icon("Убрать из избранного")));
check("снятая закладка исчезает из строки шапки",
  !!await until(() => (hasText(dump(), "DP290-C") ? null : true), 10000));

// 12) ✕ листа закрывает web-вкладку по id
await ui.evalJs("window.__duopulseShowTabs && window.__duopulseShowTabs()");
await sleep(400);
const victim = (await webList()).find((w) => w.url.endsWith("/b.html"));
const clicked = victim ? await ui.evalJs(
  `(function(){var d=document.querySelector('.m-tabs-web[data-web-id="${victim.id}"] .m-tabs-del');` +
  "if(!d)return false;d.click();return true})()") : false;
const gone = await until(async () => {
  const l = await webList();
  return l.some((w) => w.url.endsWith("/b.html")) ? null : l;
});
s = await snap();
check("✕ строки листа закрывает web-вкладку по id (зеркало вслед за Kotlin)",
  clicked && !!gone && s.webTabs.length === gone.length && !s.webTabs.some((w) => w.url.endsWith("/b.html")),
  `tabs=${s.webTabs.length}`);
// лист закрываем «назад»-кликом по фону — оверлей виден, DOM жив
await ui.evalJs("(function(){var b=document.querySelector('.m-tabs-wrap:not([hidden]) .m-sheet-backdrop');" +
  "if(b)b.click();return true})()");

// 13) «назад» по исчерпании истории закрывает вкладки — до нуля, оверлей разобран
for (let i = 0; i < 8 && (await webList()).length > 0; i++) {
  adb("shell", "input", "keyevent", "4");
  await sleep(1000);
}
const fin = await webList();
nodes = dump();
check("«назад» исчерпал историю: вкладки закрылись до нуля, оверлей разобран (строки адреса нет)",
  fin.length === 0 && !overlayUp(nodes) && (await snap()).webTabs.length === 0, `tabs=${fin.length}`);
check("приложение живо после закрытия последней вкладки", adb("shell", "pidof", PKG).trim() === pid);

// 14) «Закрыть все» — и web-вкладки
await ui.invoke("mobile_web_open", { url: `${BASE}/a.html?r=${R}&k=2`, incognito: false });
await pageTarget((i) => i.t === "DP290-A" && i.u.includes("k=2"));
await ui.invoke("mobile_web_open", { url: `${BASE}/c.html?r=${R}&k=2`, incognito: false });
await pageTarget((i) => i.t === "DP290-C" && i.u.includes("k=2"));
await ui.evalJs("window.__duopulseShowTabs && window.__duopulseShowTabs()");
await sleep(400);
await ui.evalJs("(function(){var b=document.querySelector('.m-tabs-close-all');if(b)b.click();return !!b})()");
const allGone = await until(async () => ((await webList()).length === 0 ? true : null));
check("«Закрыть все»: web-вкладки закрыты, оверлей разобран", !!allGone && !overlayUp(dump()));

// 15) вход в инкогнито закрывает web-вкладки (приватный профиль — новая сессия)
await ui.invoke("mobile_web_open", { url: `${BASE}/b.html?r=${R}&k=3`, incognito: false });
await pageTarget((i) => i.t === "DP290-B" && i.u.includes("k=3"));
await ui.evalJs("window.__duopulseTogglePrivate && window.__duopulseTogglePrivate()");
const privGone = await until(async () => ((await webList()).length === 0 ? true : null));
check("вход в инкогнито закрывает web-вкладки (оверлей на общем профиле снесён)",
  !!privGone && !overlayUp(dump()));
await sleep(1500);
await ui.evalJs("window.__duopulseTogglePrivate && window.__duopulseTogglePrivate()");
await sleep(2500);

// 15b) logcat фаз 1–15 (до рестартов: ниже logcat -c в restart())
const fatal15 = adb("logcat", "-d", "-s", "AndroidRuntime:E").split("\n").filter((l) => l.includes(PKG));
const loaded15 = adb("logcat", "-d", "-s", "DuoPulseWeb").split("\n").filter((l) => l.includes("overlay-loaded:"));
check("logcat: без крахов приложения; страницы оверлея грузились",
  fatal15.length === 0 && loaded15.length >= 4, `fatal=${fatal15.length} loaded=${loaded15.length}`);

// ── duopulse-292: восстановление web-вкладок после перезапуска ───────────────
// рестарт: force-stop → чистый logcat → старт; ui — НОВАЯ CDP-цель старого
// UI-webview (процесс умер), forward перевешивается на новый pid
async function restart() {
  adb("shell", "am", "force-stop", PKG);
  adb("logcat", "-c");
  adb("shell", "am", "start", "-n", `${PKG}/.MainActivity`);
  pid = "";
  for (let i = 0; i < 40 && !pid; i++) {
    try { pid = adb("shell", "pidof", PKG).trim(); } catch { /* pidof без процесса — код 1 */ }
    if (!pid) await sleep(500);
  }
  if (!pid) throw new Error("процесс приложения не поднялся после рестарта");
  adb("forward", `tcp:${CDP_PORT}`, `localabstract:webview_devtools_remote_${pid}`);
  ui = await uiPage();
  return ui;
}
/** Файл сессии web-вкладок в профиле (debug-APK: run-as; CRLF adb вырезаем). */
const sessionFile = () => {
  try { return adb("shell", "run-as", PKG, "cat", "files/webtabs-session.json").replace(/\r/g, "").trim(); }
  catch { return ""; } // файла нет — persistSession ещё не звали
};
const sessionTabs = () => {
  try { return JSON.parse(sessionFile() || "null")?.tabs ?? null; } catch { return null; }
};
/** Сколько страниц оверлея реально грузилось с момента последнего logcat -c. */
const loadedCount = () =>
  adb("logcat", "-d", "-s", "DuoPulseWeb").split("\n").filter((l) => l.includes("overlay-loaded:")).length;

// 16) сессия web-вкладок пишется в профиль
await ui.invoke("mobile_web_open", { url: `${BASE}/a.html?r=${R}&k=4`, incognito: false });
await pageTarget((i) => i.t === "DP290-A" && i.u.includes("k=4"));
await ui.invoke("mobile_web_open", { url: `${BASE}/b.html?r=${R}&k=4`, incognito: false });
await pageTarget((i) => i.t === "DP290-B" && i.u.includes("k=4"));
const sesTabs = await until(() => {
  const t = sessionTabs();
  return Array.isArray(t) && t.length === 2 ? t : null;
}, 10000);
check("сессия web-вкладок пишется в профиль: обе страницы с адресами и заголовками",
  !!sesTabs && sesTabs.some((t) => (t.url || "").includes("a.html") && (t.url || "").includes("k=4") && t.title === "DP290-A") &&
  sesTabs.some((t) => (t.url || "").includes("b.html") && (t.url || "").includes("k=4") && t.title === "DP290-B"),
  `file=${sessionFile() ? "есть" : "нет"} tabs=${sesTabs ? sesTabs.length : "?"}`);

// 17) сессия переживает перезапуск: лист показывает прежние страницы
await restart();
const restored = await until(async () => {
  const l = JSON.parse(await ui.evalJs("JSON.stringify(window.__duopulseMobileTabs().webTabs)"));
  return l.length === 2 ? l : null;
}, 15000);
nodes = dump();
check("после force-stop и старта лист вкладок показывает прежние страницы (зеркало 2)",
  !!restored && restored.some((w) => w.url.includes("a.html") && w.url.includes("k=4")) &&
  restored.some((w) => w.url.includes("b.html") && w.url.includes("k=4")),
  JSON.stringify(restored ? restored.map((w) => `${w.title}:${w.url.split("?")[0]}`) : "нет"));
check("старт после рестарта: бейдж «2», оверлей НЕ поднимался (страницы — только строки листа)",
  // бейдж стартового экрана — DOM UI-webview (.m-tabs-badge): uiautomator его
  // классом TextView не отдаёт (нативные TextView — у шапки оверлея, не поднят)
  (await ui.evalJs(
    "(function(){var b=document.querySelector('.m-tabs-badge');return b&&!b.hidden?b.textContent:null})()")) === "2" &&
  !overlayUp(nodes), `badge=${badgeOf(nodes)}`);

// 18) восстановленные вкладки ленивы: не грузятся сами (logcat/цели пусты)
check("восстановленные НЕ грузятся при старте: overlay-loaded нет, CDP-целей страниц нет",
  loadedCount() === 0 && !(await targets()).some((t) => (t.url || "").includes("k=4")),
  `loaded=${loadedCount()} targets=${(await targets()).length}`);

// 19) первый выбор строки — материализует вкладку; вторая остаётся ленивой
await ui.evalJs("window.__duopulseShowTabs && window.__duopulseShowTabs()");
await sleep(400);
const rowsRestored = JSON.parse(await ui.evalJs(
  "JSON.stringify([...document.querySelectorAll('.m-tabs-web .m-tabs-main')].map((e) => e.textContent))"));
check("лист после рестарта: две 🌐-строки с прежними заголовками",
  rowsRestored.length === 2 && rowsRestored[0] === "🌐 DP290-A" && rowsRestored[1] === "🌐 DP290-B",
  JSON.stringify(rowsRestored));
const firstId = restored.find((w) => w.url.includes("a.html")).id;
await ui.evalJs(
  `(function(){var r=document.querySelector('.m-tabs-web[data-web-id="${firstId}"] .m-tabs-main');` +
  "if(!r)return false;r.click();return true})()");
const ra = await pageTarget((i) => i.t === "DP290-A" && i.u.includes("k=4"), 15000);
await ra.evalJs("window.__mark = 777; 'ok'");
const t0r = await ra.evalJs("performance.timeOrigin");
await until(() => (loadedCount() === 1 ? true : null), 8000);
check("первое переключение материализует вкладку (адрес a.html), вторая осталась ленивой (loaded=1)",
  addrText(dump()).includes("a.html") && loadedCount() === 1 &&
  !(await targets()).some((t) => (t.url || "").includes("b.html") && (t.url || "").includes("k=4")),
  `loaded=${loadedCount()}`);

// 20) второе переключение — вторая материализуется, первая не перезагружена
await ui.evalJs("window.__duopulseShowTabs && window.__duopulseShowTabs()");
await sleep(400);
const secondId = restored.find((w) => w.url.includes("b.html")).id;
await ui.evalJs(
  `(function(){var r=document.querySelector('.m-tabs-web[data-web-id="${secondId}"] .m-tabs-main');` +
  "if(!r)return false;r.click();return true})()");
const rb = await pageTarget((i) => i.t === "DP290-B" && i.u.includes("k=4"), 15000);
check("второе переключение: обе страницы открыты (loaded=2), первая НЕ перезагружена (документ тот же)",
  loadedCount() === 2 && (await ra.evalJs("window.__mark")) === 777 &&
  (await ra.evalJs("performance.timeOrigin")) === t0r, `loaded=${loadedCount()}`);

// 21) инкогнито: сессию не пишет и не восстанавливает
await ui.evalJs("window.__duopulseTogglePrivate && window.__duopulseTogglePrivate()");
const privMirror = await until(async () =>
  ((await JSON.parse(await ui.evalJs("JSON.stringify(window.__duopulseMobileTabs().webTabs)")).length === 0)
    ? true : null), 8000);
await ui.invoke("mobile_web_open", { url: `${BASE}/c.html?r=${R}&k=5`, incognito: true });
const rc = await pageTarget((i) => i.t === "DP290-C" && i.u.includes("k=5"));
check("инкогнито: приватный лист без страниц (зеркало гасится), приватная страница открылась",
  !!privMirror && !!rc);
await sleep(800); // pushWebTabs приватного оверлея не должен тронуть файл сессии
const sesPrivate = sessionTabs();
check("инкогнито сессию НЕ пишет: в файле нет приватной страницы",
  Array.isArray(sesPrivate) && !sesPrivate.some((t) => (t.url || "").includes("k=5")) &&
  !sesPrivate.some((t) => (t.url || "").includes("a.html")), // живые погибли teardown'ом входа
  `file=${sessionFile() ? sessionFile().slice(0, 80) : "пусто"}`);
await restart();
const afterInc = await until(async () => {
  const l = JSON.parse(await ui.evalJs("JSON.stringify(window.__duopulseMobileTabs().webTabs)"));
  return l;
}, 8000);
check("после убийства в инкогнито приватная страница НЕ восстановлена (список без неё)",
  !afterInc.some((w) => w.url.includes("k=5")) && !sessionFile().includes("k=5"),
  `list=${JSON.stringify(afterInc.map((w) => w.url.split("?")[0]))}`);

// 22) logcat после рестартов (loaded-проверка была выше — logcat -c в restart())
const fatal = adb("logcat", "-d", "-s", "AndroidRuntime:E").split("\n").filter((l) => l.includes(PKG));
check("logcat после рестартов: без крахов приложения", fatal.length === 0, `fatal=${fatal.length}`);

// ── итог ----------------------------------------------------------------------
const report = { card: "duopulse-290", when: new Date().toISOString(), apk: APK.split("\\").pop(), checks };
try {
  writeFileSync(join(ROOT, "e2e", "mobile", "web-tabs-smoke-last-run.json"), JSON.stringify(report, null, 2));
  console.log(`итог: ${checks.filter((c) => c.ok).length}/${checks.length} проверок — ` +
    "e2e/mobile/web-tabs-smoke-last-run.json");
} catch (e) {
  console.error(`отчёт не записан: ${e.message}`);
}
a.close();
b.close();
for (const c of [ra, rb, rc]) { try { c.close(); } catch { /* цель умерла с рестартом */ } }
ui.close();
server.close();
cleanup();
process.exit(process.exitCode || 0);

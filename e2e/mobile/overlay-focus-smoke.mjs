#!/usr/bin/env node
// e2e/mobile/overlay-focus-smoke.mjs — стенд ФОКУСА ВВОДА WEB-ОВЕРЛЕЯ мобильной
// ветки (карточка duopulse-349; находка этапа 3/4 duopulse-321 — падение
// проверки 8 «Enter по сфокусированной «▶»» стенда google-video: «фокус=false»).
//
// Жалоба: WebView оверлея не получает фокус окна при показе и не берёт его от
// свайпа — внешняя клавиатура/D-pad/пульт работают в оверлее только после
// тапа по странице. Диагноз: WebView берёт Android-фокус только от тапа (так
// просит Chromium), openUi/show его не запрашивали, а с моделью вкладок
// (duopulse-290) каждый новый адрес — НОВЫЙ WebView без фокуса (прежний,
// уже в фокусе, уходит в GONE). Фикс — MobileWebHelper.focusContent: показ
// оверлея (openUi/show), смена активной вкладки (activate), GO омнибокса и
// чип закладки, касание контента (жест прокрутки — steal, поверх правки
// омнибокса); hide() фокус снимает. Омнибокс в фокусе (пустая вкладка —
// клавиатура) не перебивается.
//
// debug-APK (env DP349_APK — чужой бинарник для A/B; иначе новейший по ВРЕМЕНИ
// из gen-выходов и builds/) + CDP 9223 + локальный HTTP-стенд 10.0.2.2:8949
// (страница с полем, логом keydown и длинной прокруткой; адрес — с уникальным
// ?r=: мёртвые CDP-цели прошлых сессий висят в /json). Состояние фокуса — с
// двух сторон: DOM (document.hasFocus / activeElement / лог клавиш — CDP) и
// Android (uiautomator dump: focused="true" у android.webkit.WebView оверлея и
// EditText «Адресная строка»; клавиатура — mInputShown из dumpsys input_method).
// Клавиши — настоящие keyevent'ы adb (input text/keyevent) БЕЗ тапов по
// странице; тапы — только по нативной шапке в названных шагах. 13 проверок:
//   1  приложение поднято, UI-webview отвечает (перед сценой — синхронизация
//      со стартовой страницей через uiautomator; ANR-диалог debug-сборки на
//      загруженном эмуляторе закрывается «Wait» — справочно в строке проверки)
//   2  открытие оверлея (mobile_web_open): document.hasFocus()=true без касания
//      (фокус страницы подтверждается лесенкой продукта после загрузки —
//      waitFocused до 5 с; касаний нет)
//   1a стартовая страница отвечает uiautomator (главная нить доела холодный
//      старт; ANR-диалог debug-сборки на загруженном эмуляторе закрывается «Wait»)
//   3  Android: WebView оверлея focused="true", омнибокс — без фокуса
//   4  аппаратная клавиша доходит до страницы без тапа (Enter по DOM-
//      сфокусированной кнопке → keydown «Enter» и click — сценарий «▶» выдачи)
//   5  …и печатают в DOM-сфокусированное поле страницы (value; keydown.key от
//      `input text` при сфокусированном редакторе подменяет IME)
//   6  «⌂» (hide): оверлей спрятан
//   7  системный «назад» (show): hasFocus=true без касания; клавиша, посланная
//      при спрятанном оверлее, в скрытую страницу НЕ ушла
//   8  «⋮» → «Новая вкладка»: омнибокс в фокусе, клавиатура всплывает — как раньше
//   9  …WebView пустой вкладки фокус НЕ взял
//  10  свайп по контенту пустой вкладки: WebView focused="true", омнибокс без фокуса
//  11  омнибокс → адрес → «Перейти»: страница загружена, hasFocus=true, омнибокс
//      без фокуса (GO отдаёт фокус странице)
//  12  «назад» по исчерпании истории закрывает вкладку: соседняя активна И в
//      фокусе (activate)
//  13  logcat без крашей приложения
// Мягкая клавиатура: шаги 2–7 — show_ime_with_hard_keyboard=0 (иначе Gboard
// перехватывает `input text`: keydown «Unidentified»), шаг 8 — 1.
// Результат — e2e/mobile/overlay-focus-smoke-last-run.json (gitignore).

import { execFileSync } from "node:child_process";
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const ROOT = process.cwd();
const PKG = "dev.duopulse.mobile";
const CDP_PORT = Number(process.env.CDP_PORT || 9223);
const HTTP_PORT = Number(process.env.DP349_HTTP_PORT || 8949);
const OUT = join(ROOT, "e2e", "mobile", "overlay-focus-smoke-last-run.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Свежий debug-APK: env DP349_APK либо новейший по ВРЕМЕНИ из gen-выходов и
 *  builds/ (паттерн web-tabs-smoke). */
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
const APK = process.env.DP349_APK || newestApk();
if (!APK) throw new Error("debug-APK не найден (gen-выходы/builds) — задайте DP349_APK");

const SERIAL = process.env.ANDROID_SERIAL ||
  execFileSync("adb", ["devices"], { encoding: "utf8" })
    .split(/\r?\n/).slice(1).find((l) => l.trim().endsWith("device"))?.split("\t")[0].trim() || "";
if (!SERIAL) throw new Error("эмулятор не найден (adb devices)");
// таймаут на каждый вызов (зависший эмулятор вешает стенд); установка
// debug-APK (universal, ~550 МБ) идёт минутами
const adb = (...args) => execFileSync("adb", ["-s", SERIAL, ...args], {
  encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024,
  timeout: args[0] === "install" ? 600000 : 30000,
});

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok, ...(extra ? { extra } : {}) });
  console.log(`${ok ? "✓" : "✗"} ${name}${extra ? ` — ${extra}` : ""}`);
};

// --- страница стенда -----------------------------------------------------------
const R = `${Date.now()}${process.pid}`;
const page = (name) => `<!doctype html><meta charset=utf-8>` +
  `<meta name=viewport content="width=device-width,initial-scale=1">` +
  `<title>DP349-${name.toUpperCase()}</title>` +
  `<style>body{margin:0;font:16px sans-serif;background:#fff;color:#111}` +
  `.blk{height:700px;border-bottom:1px solid #ccc}input{font-size:20px;padding:12px;width:70%}</style>` +
  `<h1>DP349 ${name}</h1><input id="inp" value="" autocomplete="off">` +
  `<p><button id="btn" tabindex="0">btn</button></p>` +
  `<p id="log"></p><div class="blk">1</div><div class="blk">2</div><div class="blk">3</div>` +
  `<script>window.__keys=[];window.__click='';addEventListener('keydown',function(e){window.__keys.push(e.key);` +
  `document.getElementById('log').textContent+='['+e.key+']'});` +
  `addEventListener('click',function(e){window.__click+=(e.target.id||e.target.tagName)+';'},true);</script>`;
const server = createServer((req, res) => {
  const m = /^\/(focus|go)\.html/.exec(req.url || "");
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page(m ? m[1] : "focus"));
});
await new Promise((r) => server.listen(HTTP_PORT, "127.0.0.1", r));
const URL1 = `http://10.0.2.2:${HTTP_PORT}/focus.html?r=${R}`;
const GO_INPUT = `10.0.2.2:${HTTP_PORT}/go.html`; // омнибокс: IPv4-литерал с портом → http://

// --- CDP -----------------------------------------------------------------------
async function startApp() {
  adb("shell", "am", "force-stop", PKG);
  adb("shell", "am", "start", "-n", `${PKG}/.MainActivity`);
  let pid = "";
  for (let i = 0; i < 30 && !pid; i++) {
    try { pid = adb("shell", "pidof", PKG).trim(); } catch { /* pidof без процесса — код 1 */ }
    if (!pid) await sleep(500);
  }
  if (!pid) throw new Error("процесс приложения не поднялся");
  adb("forward", `tcp:${CDP_PORT}`, `localabstract:webview_devtools_remote_${pid}`);
}

const targets = async () => {
  try {
    return (await (await fetch(`http://localhost:${CDP_PORT}/json`)).json()).filter((t) => t.type === "page");
  } catch {
    return []; // /json ещё не поднялся или процесс сменился — гонка старта
  }
};

async function connect(t) {
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  // таймаут на коннект: мёртвая цель прошлого документа держит сокет молча
  await new Promise((res, rej) => {
    const timer = setTimeout(() => { try { ws.close(); } catch { /* мёртв */ } rej(new Error("cdp timeout")); }, 4000);
    ws.onopen = () => { clearTimeout(timer); res(); };
    ws.onerror = (e) => { clearTimeout(timer); rej(e); };
  });
  let i = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
  };
  // таймаут на КАЖДЫЙ eval (спрятанный оверлей страницей не отвечает —
  // промис без таймаута висит вечно)
  const evalJs = (expr, ms = 6000) => new Promise((res, rej) => {
    const id = ++i;
    const to = setTimeout(() => { pending.delete(id); rej(new Error("eval-timeout")); }, ms);
    pending.set(id, (m) => {
      clearTimeout(to);
      m.error ? rej(new Error(m.error.message)) : res(m.result.result.value);
    });
    ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression: expr, returnByValue: true, awaitPromise: true } }));
  });
  return { evalJs, close: () => ws.close() };
}

/** UI-webview DuoPulse (DOM-предикат: глобал видеовхода мобильной ветки). */
async function uiPage() {
  for (let a = 0; a < 40; a++) {
    for (const t of await targets()) {
      if (!t.url.includes("tauri.localhost")) continue;
      const c = await connect(t).catch(() => null);
      if (!c) continue;
      const ok = await c.evalJs("typeof window.__duopulseOpenVideo").catch(() => "");
      if (ok === "function") return { c, t };
      c.close();
    }
    await sleep(1000);
  }
  throw new Error("UI-webview DuoPulse не найден в CDP-целях");
}

async function invoke(cmd, args) {
  for (let i = 0; i < 3; i++) {
    const r = await ui.c.evalJs(
      `window.__TAURI_INTERNALS__.invoke('${cmd}', ${JSON.stringify(args)})`, 12000
    ).catch((e) => `err:${e.message}`);
    if (!String(r).startsWith("err:")) return r;
    await sleep(2500);
  }
  return "err:retries";
}

/** Состояние фокуса DOM: все цели с адресом под re; hasFocus — хотя бы у одной
 *  (about:blank в /json бывает и у чужих фреймов). null — целей нет. */
const STATE = `JSON.stringify({ url: location.href, ready: document.readyState,
  has: document.hasFocus(),
  ae: document.activeElement ? document.activeElement.tagName + (document.activeElement.id ? '#' + document.activeElement.id : '') : null,
  keys: (window.__keys || []).join(''), val: (document.getElementById('inp') || {}).value ?? null,
  click: window.__click || '' })`;
async function domState(re) {
  const list = [];
  for (const t of await targets()) {
    if (!re.test(t.url)) continue;
    const c = await connect(t).catch(() => null);
    if (!c) continue;
    const s = await c.evalJs(STATE, 5000).catch(() => null);
    c.close();
    if (s) { try { list.push(JSON.parse(s)); } catch { /* не JSON — мимо */ } }
  }
  if (!list.length) return null;
  return { ...list.find((s) => s.has) || list[0], has: list.some((s) => s.has), n: list.length };
}
async function evalIn(re, expr) {
  for (const t of await targets()) {
    if (!re.test(t.url)) continue;
    const c = await connect(t).catch(() => null);
    if (!c) continue;
    const v = await c.evalJs(expr, 5000).catch(() => null);
    c.close();
    return v;
  }
  return null;
}
async function waitLoaded(re, ms = 20000) {
  for (let i = 0; i < ms / 500; i++) {
    const s = await domState(re);
    if (s && s.ready === "complete" && re.test(s.url)) return s;
    await sleep(500);
  }
  return null;
}
/** Дождаться document.hasFocus()=true у страницы под re (передача фокуса
 *  подтверждается после загрузки — лесенка продукта; касаний нет). null —
 *  за отведённое время страница так и не в фокусе: вернём последнее состояние. */
async function waitFocused(re, ms = 5000) {
  let s = null;
  for (let i = 0; i < ms / 400; i++) {
    s = await domState(re);
    if (s && s.has === true) return s;
    await sleep(400);
  }
  return s;
}

// --- Android: uiautomator ------------------------------------------------------
const DUMP = "/sdcard/dp349-dump.xml";
async function dump() {
  let xml = "";
  for (let a = 0; a < 6 && !xml.includes("<node"); a++) {
    try {
      // успех — только свежий дамп (не добравшись до покоя, команда может
      // выйти без ошибки, а файл останется прежним)
      const out = adb("shell", "uiautomator", "dump", DUMP);
      if (!/dumped to/.test(out)) throw new Error("dump не записан");
      xml = adb("shell", "cat", DUMP).replace(/\r/g, "");
    } catch { /* dump гонится за анимацией — повтор */ }
    if (!xml.includes("<node")) await sleep(400);
  }
  if (!xml.includes("<node")) throw new Error("uiautomator dump не удался");
  return [...xml.matchAll(/<node [^>]*>/g)].map((m) => m[0]);
}
const attr = (n, name) => (n.match(new RegExp(`${name}="([^"]*)"`)) || [])[1] || "";
const bounds = (n) => (n.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/) || []).slice(1, 5).map(Number);
const center = (b) => [Math.round((b[0] + b[2]) / 2), Math.round((b[1] + b[3]) / 2)];

/** Фокус по-android: WebView оверлея — его верх ниже шапки (> 200 px) и он
 *  высокий (UI-webview старта под оверлеем в дампе тоже есть — его верх 0);
 *  омнибокс — EditText «Адресная строка»; клавиатура — mInputShown. */
async function androidFocus() {
  const nodes = await dump();
  const wv = nodes.filter((n) => attr(n, "class") === "android.webkit.WebView")
    .map((n) => ({ n, b: bounds(n) })).filter(({ b }) => b.length === 4 && b[1] > 200 && b[3] - b[1] > 400);
  const om = nodes.find((n) => attr(n, "content-desc") === "Адресная строка") || "";
  return {
    overlay: wv.length > 0,
    wvFocused: viewFocused(),
    wvBounds: wv[0]?.b || null,
    omniFocused: !!om && attr(om, "focused") === "true",
    omniText: om ? attr(om, "text") : null,
    kb: /mInputShown=true/.test(adb("shell", "dumpsys", "input_method")),
    // диагностика «оверлея нет в дампе»: что вообще на экране
    seen: wv.length ? "" : nodes.slice(0, 40).map((n) => `${attr(n, "class").split(".").pop()}:${(attr(n, "text") || attr(n, "content-desc")).slice(0, 18)}`).join(" ").slice(0, 600),
  };
}
/** Фокус Android-вью WebView оверлея — по иерархии окна (dumpsys activity
 *  top: у сфокусированного вью флаг F во второй группе флагов:
 *  `android.webkit.WebView{hash VFEDHVCL. .F...... bounds}`). uiautomator для
 *  WebView помечает фокус виртуального узла контента и делает это с
 *  запозданием — после show/activate страница уже в фокусе, узел ещё нет
 *  (поймано: шаги «назад» и закрытие вкладки краснели при hasFocus=true).
 *  UI-webview старта — другой класс (dev.duopulse.mobile.RustWebView). */
function viewFocused() {
  return adb("shell", "dumpsys", "activity", "top").split(/\r?\n/).some((l) => {
    const m = /^android\.webkit\.WebView\{[0-9a-f]+ +\S+ +(\S+)/.exec(l.trim());
    return !!m && m[1][1] === "F";
  });
}
/** Тап по нативной иконке шапки оверлея: uiautomator отдаёт кастомные вьюхи
 *  классом android.view.View, одноимённые кнопки стартового экрана (DOM) —
 *  android.widget.Button (паттерн web-tabs-smoke). */
const icon = (desc) => (n) => attr(n, "class") === "android.view.View" && attr(n, "content-desc") === desc;
async function tapWhere(pred, ms = 8000) {
  for (let i = 0; i < ms / 400; i++) {
    let n = null;
    try { n = (await dump()).find(pred); } catch { /* ретрай */ }
    if (n) {
      const [x, y] = center(bounds(n));
      adb("shell", "input", "tap", String(x), String(y));
      return true;
    }
    await sleep(400);
  }
  return false;
}

// ── сценарий ──────────────────────────────────────────────────────────────────
console.log(`APK: ${APK}`);
// мягкая клавиатура на AVD с hw.keyboard=yes погашена флагом. Шаги 2–7 держат
// её ВЫКЛ (флаг 0): при видимой Gboard `input text` идёт через IME (keydown
// «Unidentified», текст коммитится) — доказательство «аппаратные клавиши
// доходят до страницы» теряется; шаг 8 («Новая вкладка»: клавиатура
// всплывает) включает флаг на время (паттерн 250/256)
const IME_FLAG = ["shell", "settings", "put", "secure", "show_ime_with_hard_keyboard"];
const imePrev = adb("shell", "settings", "get", "secure", "show_ime_with_hard_keyboard").trim();
adb(...IME_FLAG, "0");
let cleaned = false;
const cleanup = () => {
  if (cleaned) return;
  cleaned = true;
  try { adb("shell", "settings", "put", "secure", "show_ime_with_hard_keyboard",
    imePrev === "null" || !imePrev ? "0" : imePrev); } catch { /* эмулятор ушёл */ }
  try { adb("shell", "am", "force-stop", PKG); } catch { /* уже мёртв */ }
  server.close();
};
process.on("exit", cleanup); // и на исключении: флаг, приложение и порт не текут

let ui = null;
try {
  adb("install", "-r", "-d", APK); // -d: A/B на APK до правки старше стоящего
  adb("shell", "pm", "clear", PKG);
  try { adb("logcat", "-c"); } catch { /* «failed to clear the 'system' log» — буфер занят, не показателен */ }
  await startApp();
  ui = await uiPage();
  // синхронизация со стартовой страницей: uiautomator добивается покоя, только
  // когда главная нить доела холодный старт (на загруженном эмуляторе
  // debug-сборка стартует >5 с, и система вешает ANR-диалог «isn't responding»
  // поверх сцены — проверки дальше врут); диалог закрываем «Wait»
  let anrNote = "";
  for (let i = 0; i < 4; i++) {
    let nodes = [];
    try { nodes = await dump(); } catch { /* не добился покоя — ретрай */ }
    const waitBtn = nodes.find((n) => attr(n, "class") === "android.widget.Button" && attr(n, "text") === "Wait");
    if (waitBtn) {
      const [wx, wy] = center(bounds(waitBtn));
      adb("shell", "input", "tap", String(wx), String(wy));
      anrNote = `ANR-диалог холодного старта закрыт «Wait» ×${i + 1}`;
      await sleep(1500);
      continue;
    }
    if (nodes.length) break;
    await sleep(500);
  }
  check("1 приложение поднято, UI-webview отвечает", true, anrNote);

  // 2–5) открытие оверлея: фокус — без единого касания страницы
  await invoke("mobile_web_open", { url: URL1 });
  const s2 = await waitLoaded(/focus\.html/);
  const d2 = await waitFocused(/focus\.html/);
  check("2 открытие оверлея (mobile_web_open): document.hasFocus()=true без касания",
    !!d2 && d2.has === true && d2.ready === "complete",
    d2 ? `hasFocus=${d2.has} activeElement=${d2.ae} ready=${d2.ready}` : "страница не ответила");
  const a3 = await androidFocus();
  check("3 Android: WebView оверлея focused=\"true\", омнибокс — без фокуса",
    a3.overlay && a3.wvFocused && !a3.omniFocused, JSON.stringify(a3));
  // Enter по DOM-сфокусированной кнопке (сценарий жалобы — «▶» выдачи Google):
  // фокус — скриптом, тапов нет; клавиша — настоящая (keyevent 66)
  await evalIn(/focus\.html/, "document.getElementById('btn').focus()");
  await sleep(300);
  adb("shell", "input", "keyevent", "66");
  await sleep(900);
  let d4 = await domState(/focus\.html/);
  check("4 аппаратная клавиша доходит до страницы без тапа (Enter по DOM-сфокусированной кнопке → keydown «Enter» и click)",
    !!d4 && /Enter/.test(d4.keys) && /btn/.test(d4.click),
    d4 ? `keys=${d4.keys} click=${d4.click} hasFocus=${d4.has} activeElement=${d4.ae}` : "нет");
  // печать в DOM-сфокусированное поле: value — доказательство (keydown.key от
  // `input text` при сфокусированном редакторе подменяет IME — «Unidentified»)
  await evalIn(/focus\.html/, "document.getElementById('inp').focus()");
  await sleep(300);
  adb("shell", "input", "text", "abc");
  await sleep(1200);
  d4 = await domState(/focus\.html/);
  check("5 …и печатают в DOM-сфокусированное поле страницы",
    !!d4 && d4.val === "abc", d4 ? `value=${JSON.stringify(d4.val)} keys=${d4.keys}` : "нет");

  // 6–7) «⌂» прячет оверлей; клавиша при спрятанном — не в скрытую страницу;
  //      системный «назад» возвращает оверлей с фокусом (show)
  // поле страницы теряет DOM-фокус: иначе `input text` при живом IME-соединении
  // редактора коммитится в скрытую страницу мимо фокуса вью (грабля проверки)
  await evalIn(/focus\.html/, "document.activeElement && document.activeElement.blur()");
  await sleep(200);
  const homeOk = await tapWhere(icon("На стартовый экран"));
  await sleep(1200);
  const a6 = await androidFocus();
  check("6 «⌂» шапки (hide): оверлей спрятан", homeOk && !a6.overlay, `tap=${homeOk} overlay=${a6.overlay}`);
  adb("shell", "input", "text", "z");
  await sleep(800);
  // «домой» фокусирует омнибокс старта — клавиатура может стоять: первый
  // «назад» тогда закрывает её, оверлей возвращает следующий
  let a7 = null;
  for (let i = 0; i < 3; i++) {
    adb("shell", "input", "keyevent", "4");
    await sleep(1500);
    a7 = await androidFocus();
    if (a7.overlay) break;
  }
  adb("shell", "input", "keyevent", "59"); // SHIFT — после возврата оверлея клавиша снова странице
  await sleep(700);
  const d7 = await waitFocused(/focus\.html/);
  check("7 системный «назад» (show): оверлей виден, hasFocus=true без касания; клавиша «z» при спрятанном оверлее в скрытую страницу не ушла, следующая — дошла",
    a7.overlay && !!d7 && d7.has === true && !/[zZ]/.test(d7.keys) && /Shift/.test(d7.keys),
    `overlay=${a7.overlay} wvFocused=${a7.wvFocused}` + (d7 ? ` hasFocus=${d7.has} keys=${d7.keys}` : " страница не ответила"));

  // 8–10) «Новая вкладка»: омнибокс в фокусе и клавиатура — как раньше; свайп по
  //       контенту пустой вкладки отдаёт фокус WebView (steal)
  adb(...IME_FLAG, "1"); // мягкая клавиатура нужна проверке «всплывает»
  await sleep(800);
  const menuOk = await tapWhere(icon("Меню"));
  const itemOk = await tapWhere((n) => /⧉\s*Новая вкладка/.test(attr(n, "text")));
  await sleep(1200); // окно пункта доедает анимацию закрытия; запрос фокуса омнибокса — через 180 мс
  const a8 = await androidFocus();
  check("8 «⋮» → «Новая вкладка»: омнибокс в фокусе, клавиатура всплывает (как раньше)",
    menuOk && itemOk && a8.overlay && a8.omniFocused && a8.kb, `menu=${menuOk} item=${itemOk} ${JSON.stringify(a8)}`);
  check("9 …WebView пустой вкладки фокус НЕ взял", a8.overlay && !a8.wvFocused, JSON.stringify(a8));
  const b = a8.wvBounds || [0, 400, 1080, 2000];
  const sx = center(b)[0], sy = Math.round(b[1] + (b[3] - b[1]) * 0.7);
  adb("shell", "input", "swipe", String(sx), String(sy), String(sx), String(sy - 200), "300");
  await sleep(900);
  const a10 = await androidFocus();
  const d10 = await domState(/^about:blank/);
  check("10 свайп по контенту: WebView focused=\"true\", омнибокс — без фокуса",
    a10.overlay && a10.wvFocused && !a10.omniFocused,
    `${JSON.stringify(a10)} | about:blank hasFocus=${d10 ? d10.has : "нет ответа"}`);

  // 11) омнибокс: адрес + «Перейти» — фокус странице
  const omTap = await tapWhere((n) => attr(n, "content-desc") === "Адресная строка");
  await sleep(600);
  adb("shell", "input", "text", GO_INPUT);
  await sleep(400);
  const goOk = await tapWhere((n) => attr(n, "content-desc") === "Перейти");
  const s11 = await waitLoaded(/go\.html/);
  const d11 = await waitFocused(/go\.html/);
  const a11 = await androidFocus();
  check("11 омнибокс → адрес → «Перейти»: страница загружена, hasFocus=true, омнибокс без фокуса",
    omTap && goOk && !!d11 && d11.has === true && a11.overlay && !a11.omniFocused,
    `tap=${omTap} go=${goOk}` + (d11 ? ` ready=${d11.ready} hasFocus=${d11.has}` : " go.html не ответила") +
    ` wvFocused=${a11.wvFocused} omniFocused=${a11.omniFocused}`);

  // 12) «назад» по исчерпании истории закрывает вкладку — соседняя активна и в
  //     фокусе (activate)
  // история вкладки с go.html начинается с about:blank либо пуста: «назад»
  // идёт по ней до закрытия вкладки — соседняя (focus.html) активна
  let a12 = null;
  for (let i = 0; i < 3; i++) {
    adb("shell", "input", "keyevent", "4");
    await sleep(1500);
    a12 = await androidFocus();
    if (!a12.overlay || /focus\.html/.test(a12.omniText || "")) break;
  }
  const d12 = await waitFocused(/focus\.html/);
  // соседняя страница принимает клавишу: Enter по её DOM-сфокусированной кнопке
  let d12k = null;
  if (d12) {
    await evalIn(/focus\.html/, "document.getElementById('btn').focus()");
    await sleep(300);
    adb("shell", "input", "keyevent", "66");
    await sleep(900);
    d12k = await domState(/focus\.html/);
  }
  check("12 «назад» по исчерпании истории закрывает вкладку: соседняя активна и в фокусе (Enter по её кнопке — второй click)",
    a12.overlay && a12.wvFocused && !!d12 && d12.has === true && /focus\.html/.test(a12.omniText || "") &&
      !!d12k && (d12k.click.match(/btn;/g) || []).length === 2,
    `overlay=${a12.overlay} wvFocused=${a12.wvFocused} omni=${a12.omniFocused}` +
    (d12 ? ` hasFocus=${d12.has}` : " focus.html не ответила") + (d12k ? ` click=${d12k.click}` : ""));

  // 13) logcat
  const fatal = adb("logcat", "-d", "-s", "AndroidRuntime:E").split("\n").filter((l) => l.includes(PKG));
  check("13 logcat без крашей приложения", fatal.length === 0, fatal.slice(0, 2).join(" | ").slice(0, 200));

  await invoke("mobile_web_close", {});
} catch (e) {
  results.push({ name: "стенд упал", ok: false, error: String(e.message || e) });
  console.log("✗ стенд упал:", e.message || e);
}
if (ui) ui.c.close();

writeFileSync(OUT, JSON.stringify({ when: new Date().toISOString(), apk: APK, results }, null, 1));
const good = results.filter((r) => r.ok).length;
console.log(`итог: ${good}/${results.length} — ${OUT}`);
process.exit(results.length > 0 && good === results.length ? 0 : 1);

// E2E-приёмка duopulse-322 «Google Pay: окно оплаты не загрузилось, OR_BIBED_15»
// (жалоба Артёма, notino.ua → «Continue with Google Pay»). Диагноз №1: окно
// оплаты Google Pay открывается скриптовым window.open с фичами окна и живёт
// связью с открывшей страницей; DuoPulse любой NewWindowRequested превращал в
// фоновую ВКЛАДКУ (Handled=true без put_NewWindow) — у неё window.opener === null,
// window.name пуст: popup-механика сайтов (окна входа OAuth, виджеты оплаты,
// банки) в DuoPulse не работала в принципе. Сам Google Pay этим не спасён —
// диагноз №2 и его доказательства в e2e/popups/google-pay-live.mjs (в WebView2
// нет PaymentRequest → pay.js уходит в устаревший popup-поток, который падает
// внутри скрипта самой Google).
// Фикс: запрос с фичами окна (размер/позиция) → настоящее popup-ОКНО
// (WebviewWindowBuilder + NewWindowResponse::Create: put_NewWindow хранит
// связь с opener — window.opener, window.name, postMessage, window.close()).
//
// Живой CDP-прогон (паттерн e2e/favicon/fav-refresh.mjs: временный APPDATA,
// vite dev, собранный debug-exe) + локальный HTTP-стенд (открывшая страница и
// страница popup с самоотчётом). Проверки 0–17: popup с фичами — окно, не вкладка;
// window.open вернул окно; window.opener есть и указует на открывшую страницу;
// window.name сохранён; postMessage popup → opener и opener → popup; размер
// окна = запрошенный; Chrome-идентичность popup (первый запрос);
// скриншот; popup не стал вкладкой; window.close() закрывает окно (closed в
// opener); ссылка target=_blank — по-прежнему фоновая вкладка; window.open без
// фич — вкладка; popup из инкогнито-вкладки — с opener и в ИНКОГНИТО-среде
// (duopulse-324: чужое хранилище — запись инкогнито, не общего профиля);
// родной window.close() мимо шима (страховка WindowCloseRequested);
// консоль без ошибок.
// duopulse-326 (+3, 18a–18c): канал контентного бандла popup → Core. WebView2
// после put_NewWindow не подключает первому настоящему документу окна канал
// «страница → хозяин» (chrome.webview.postMessage → WebMessageReceived:
// сообщения не получает никто; Core → страница и следующие документы
// работают). Фикс — init-скрипт content/popup-ipc-shim.js (первым в popup):
// сообщения бандла уходят POST на адрес-маркер, Core перехватывает запрос в
// WebResourceRequested и передаёт тому же обработчику, что у вкладок. Страница
// popup'а зовёт известные команды бандла (m0-badge, cosmetic) тем же
// postMessage, что бандл, и ждёт ответы; то же — в инкогнито-popup (второй
// отчёт страницы читается заголовком вкладки). A/B: DUOPULSE_POPUP_IPC=0.
// Фаза инкогнито читает отчёт заголовком вкладки (document.title открывшей
// страницы → tabs.list) — не зависит от того, где цель CDP инкогнито-вкладки.
// ГРАБЛЯ: WEBVIEW2_USER_DATA_FOLDER ниже заставляет WebView2 игнорировать явный
// data_directory — схема инкогнито «отдельная user data folder» в этом стенде
// всегда выглядела общим хранилищем (так и родилась карточка 324).
//
// duopulse-337 (+5, 19–19d): первый запрос ВКЛАДКИ. Вкладка с адресом сайта
// создавалась сразу с адресом — навигация стартует раньше обработчиков Core
// (with_webview — сообщение в главный поток), первый запрос уходил с
// идентичностью WebView2 (UA с Edg/, бренды WebView2 в sec-ch-ua), тогда как
// popup-окно (webview на about:blank, обработчики до навигации) несёт Chrome.
// Теперь вкладка (в т.ч. инкогнито с адресом, ленивая, фоновая, app-окно)
// рождается на about:blank и уходит на адрес из замыкания после обработчиков;
// родовой about:blank не трогает запись вкладки (адрес, документ, история).
// Проверки по httpLog стенда (первый запрос /opener.html стартовой вкладки —
// она ленивая, путь materialize; инкогнито-вкладки фазы E; все документы
// стенда) и по снимкам tabs:updated «медленной» новой вкладки (адрес в баре
// всегда целевой — about:blank не мелькает). A/B: DUOPULSE_DEFERRED_START=0 —
// прежний старт, 19/19b/19d краснеют.
// Запуск:  node e2e/popups/popup-window.mjs [путь-к-duopulse.exe]
// Результат: e2e/popups/popup-window-last-run.json (gitignore, рантайм).
// Скриншот popup-окна — %TEMP%/duopulse-322-popup.png.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE =
  process.argv[2] ||
  process.env.DP322_EXE ||
  path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe");
const EXE_PS = EXE.replaceAll("/", "\\");
const CDP_PORT = Number(process.env.CDP_PORT || 9262);
const HTTP_PORT = Number(process.env.E2E_322_PORT || 8952);
const LAST_RUN = path.join(ROOT, "e2e", "popups", "popup-window-last-run.json");
const SHOT = path.join(os.tmpdir(), "duopulse-322-popup.png");
const FEATURES = "popup=yes,width=520,height=420,left=80,top=80";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, { maxBuffer: 32 * 1024 * 1024 }, (err, stdout) =>
      err ? reject(err) : resolve(String(stdout).trim()),
    ),
  );
const waitFor = async (fn, ms, stepMs = 250) => {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > ms) return null;
    await sleep(stepMs);
  }
};

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok, extra: String(extra) });
  console.log(`${ok ? "OK  " : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};
const consoleLog = [];
const httpLog = [];

// --- процессы ---------------------------------------------------------------
const procs = async (filterPs) => {
  try {
    const out = await run("powershell", [
      "-NoProfile",
      "-Command",
      `Get-CimInstance Win32_Process -Filter "${filterPs}" | ForEach-Object { "$($_.ProcessId)|$($_.ExecutablePath)|$($_.CommandLine)" }`,
    ]);
    return out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const [pid, exePath, cmd] = l.split("|");
        return { pid: Number(pid), exePath, cmd: cmd || "" };
      });
  } catch {
    return [];
  }
};
const killTree = async (pid) => {
  try {
    await run("taskkill", ["/PID", String(pid), "/T", "/F"]);
  } catch {
    /* уже мёртв — ок */
  }
};
const vitePids = async () =>
  (await procs("Name='node.exe'")).filter((p) => /vite/i.test(p.cmd)).map((p) => p.pid);
const killOurExes = async () => {
  for (const p of await procs("Name='duopulse.exe'")) {
    if (p.exePath && p.exePath.toLowerCase() === EXE_PS.toLowerCase()) await killTree(p.pid);
  }
};

// --- локальный стенд ----------------------------------------------------------
const OPENER_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>opener</title></head>
<body style="background:#fff;font:16px sans-serif"><h1>opener</h1>
<a id="blank" href="/popup.html?f=blank" target="_blank">blank link</a>
<script>
window.__errs = [];
addEventListener('error', (e) => window.__errs.push(String(e.message)));
addEventListener('unhandledrejection', (e) => window.__errs.push('rej:' + String(e.reason)));
window.__r = { got: [], ret: 'pending' };
addEventListener('message', (e) => {
  const d = e.data;
  window.__r.got.push(typeof d === 'string' ? d : JSON.stringify(d));
  if (d && typeof d === 'object' && d.dp322) {
    document.title = 'DP322 ' + JSON.stringify({ snap: d, ret: window.__r.ret, ls: localStorage.getItem('dp322') });
  }
});
window.__open = (tag, name, features) => {
  const w = window.open('/popup.html?f=' + encodeURIComponent(tag), name, features);
  window.__w = w;
  window.__r.ret = w === null ? 'null' : typeof w;
  return window.__r.ret;
};
window.__send = (msg) => { if (!window.__w) return 'no-w'; window.__w.postMessage(msg, '*'); return 'sent'; };
const q = new URLSearchParams(location.search);
// инкогнито-фаза (duopulse-324): вкладка инкогнито пишет СВОЙ ключ до popup
if (q.get('inc')) localStorage.setItem('dp322', 'incognito-profile');
if (q.get('auto')) setTimeout(() => window.__open(q.get('auto'), 'gppopup-' + q.get('auto'), q.get('feat')), 400);
</script></body></html>`;
const POPUP_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>popup</title></head>
<body style="background:#fff;font:16px sans-serif"><h1>popup</h1><pre id="o">…</pre>
<script>
window.__errs = [];
addEventListener('error', (e) => window.__errs.push(String(e.message)));
window.__got = [];
addEventListener('message', (e) => window.__got.push(typeof e.data === 'string' ? e.data : JSON.stringify(e.data)));
// duopulse-326: канал контентного бандла popup → Core. Известные команды бандла
// (m0-badge — content/m0-spike.js, cosmetic — content/cosmetic.js) тем же
// window.chrome.webview.postMessage, что зовёт бандл; ответы — «message»
// window.chrome.webview. Итог — компактная строка «<ответ>:<поле>».
window.__core = [];
window.__ipc = { m0: 'pending', cosmetic: 'pending' };
const wv = window.chrome && window.chrome.webview ? window.chrome.webview : null;
if (!wv) { window.__ipc = { m0: 'no-webview', cosmetic: 'no-webview' }; }
wv && wv.addEventListener('message', (e) => {
  let m = null;
  try { m = JSON.parse(e.data); } catch (err) {}
  if (m && m.duopulse) window.__core.push(m.duopulse);
});
window.__askCore = (key, request, replyName) => new Promise((res) => {
  const onMsg = (e) => {
    let m = null;
    try { m = JSON.parse(e.data); } catch (err) { return; }
    if (!m || m.duopulse !== replyName) return;
    clearTimeout(timer);
    wv.removeEventListener('message', onMsg);
    window.__ipc[key] = m.duopulse + ':' + (m.enabled ?? m.active);
    res(m);
  };
  const timer = setTimeout(() => {
    wv.removeEventListener('message', onMsg);
    window.__ipc[key] = 'timeout';
    res(null);
  }, 6000);
  wv.addEventListener('message', onMsg);
  wv.postMessage(JSON.stringify(request));
});
window.__snap = () => ({ href: location.href, name: window.name, opener: !!window.opener,
  openerSame: (() => { try { return window.opener ? window.opener.location.href : null; } catch (e) { return 'ERR:' + e.message; } })(),
  closed: window.closed, closeShim: String(window.close).indexOf('popup-close') !== -1,
  inner: [innerWidth, innerHeight], outer: [outerWidth, outerHeight], pos: [screenX, screenY],
  ls: localStorage.getItem('dp322'), ua: navigator.userAgent,
  brands: (navigator.userAgentData?.brands || []).map((b) => b.brand + '/' + b.version),
  got: window.__got.slice(), errs: window.__errs.slice(),
  ipc: { ...window.__ipc }, core: window.__core.slice() });
const snap = window.__snap();
document.getElementById('o').textContent = JSON.stringify(snap, null, 1);
if (window.opener) window.opener.postMessage({ dp322: snap }, '*');
// duopulse-326: второй отчёт — когда обе команды Core ответили (или истекли);
// инкогнито-фаза читает итог заголовком открывшей вкладки
if (wv) Promise.all([
  window.__askCore('m0', { duopulse: 'm0-badge', probe: 'popup-window-stand' }, 'm0-badge-enabled'),
  window.__askCore('cosmetic', { duopulse: 'cosmetic', url: location.href }, 'cosmetic-resources'),
]).then(() => { if (window.opener) window.opener.postMessage({ dp322: window.__snap() }, '*'); });
</script></body></html>`;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  // заголовки идентичности запроса (UA-строка и client hints) — диагностика
  // «Chrome снаружи, Edge WebView2 в sec-ch-ua»
  // wv — запрос из webview: Chromium шлёт «Accept-Encoding: gzip, deflate, br,
  // zstd», ureq самофетча Core — «gzip» (с duopulse-339 client hints у Core те
  // же, что у вкладки — по ним не отличить)
  httpLog.push({ url: u.pathname + u.search, ua: req.headers["user-agent"] ?? null, ch: req.headers["sec-ch-ua"] ?? null, wv: /\bbr\b/.test(req.headers["accept-encoding"] ?? "") });
  // duopulse-337: «медленный» документ — новая вкладка полторы секунды стоит
  // без ContentLoading: родовой about:blank отложенного старта успел бы
  // попасть в снимки tabs:updated (проверка 19a)
  const page =
    u.pathname === "/opener.html"
      ? OPENER_HTML
      : u.pathname === "/popup.html"
        ? POPUP_HTML
        : u.pathname === "/slow.html"
          ? "<!doctype html><html><head><meta charset='utf-8'><title>DP337 slow</title></head><body><h1>slow</h1></body></html>"
          : null;
  if (!page) {
    res.writeHead(404);
    return res.end("no");
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  if (u.pathname === "/slow.html") {
    setTimeout(() => res.end(page), 1500);
    return;
  }
  res.end(page);
});

// --- CDP ----------------------------------------------------------------------
const targets = async () => {
  try {
    const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
    return await r.json();
  } catch {
    return [];
  }
};
const findTarget = async (pred) => (await targets()).find((t) => t.type === "page" && pred(t));

function connect(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const pending = new Map();
  const notes = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
    } else if (!m.id) {
      if (m.method === "Runtime.consoleAPICalled") {
        notes.push(m.params.type + ": " + m.params.args.map((a) => a.value ?? a.description ?? "").join(" "));
      }
      if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
        consoleLog.push("[console] " + m.params.args.map((a) => a.value ?? a.description ?? "").join(" "));
      }
      if (m.method === "Runtime.exceptionThrown") {
        consoleLog.push("[exc] " + JSON.stringify(m.params.exceptionDetails.exception ?? {}).slice(0, 300));
      }
    }
  };
  const open = new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error("ws " + url));
  });
  open.catch(() => {});
  // цель умерла (окно/вкладка закрылись) — ждать ответа вечно нельзя
  let closed = false;
  ws.onclose = () => {
    closed = true;
    for (const p of pending.values()) p.rej(new Error("cdp closed"));
    pending.clear();
  };
  const send = (method, params = {}, ms = 15000) =>
    open.then(
      () =>
        new Promise((res, rej) => {
          if (closed) {
            rej(new Error("cdp closed"));
            return;
          }
          const i = ++id;
          const timer = setTimeout(() => {
            pending.delete(i);
            rej(new Error("cdp timeout " + method));
          }, ms);
          pending.set(i, {
            res: (v) => {
              clearTimeout(timer);
              res(v);
            },
            rej: (e) => {
              clearTimeout(timer);
              rej(e);
            },
          });
          ws.send(JSON.stringify({ id: i, method, params }));
        }),
    );
  const evalIn = (expr) =>
    send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }).then((r) => {
      if (r?.exceptionDetails) {
        const d = r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "?";
        return "EXC: " + String(d).slice(0, 300);
      }
      return r?.result?.value;
    });
  const click = async (selector) => {
    const rect = await evalIn(
      `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`,
    );
    if (!Array.isArray(rect)) return false;
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
      await send("Input.dispatchMouseEvent", { type, x: rect[0], y: rect[1], button: "left", clickCount: 1 });
    }
    return true;
  };
  const snapOf = () =>
    evalIn("window.__snap ? window.__snap() : null").then((v) => (v && v.href ? v : null));
  return { send, evalIn, click, snapOf, notes, close: () => ws.close() };
}

/** Снимок popup-страницы по подстроке адреса (соединение живо — закрыть снаружи). */
const popupByMark = async (mark, ms = 10000) => {
  const t = await waitFor(() => findTarget((t) => t.url.includes(mark)), ms);
  if (!t) return null;
  const c = connect(t.webSocketDebuggerUrl);
  await c.send("Runtime.enable").catch(() => {});
  const snap = await waitFor(() => c.snapOf(), 8000);
  return { c, snap };
};

/** Страница с меткой в адресе жива (мёртвые цели WebView2 могут оставаться в /json). */
const alive = async (mark, ms = 3000) => {
  const t = await findTarget((t) => t.url.includes(mark));
  if (!t) return false;
  const c = connect(t.webSocketDebuggerUrl);
  const ok = await c.evalIn("1").then(
    (v) => v === 1,
    () => false,
  );
  c.close();
  return ok === true;
};

let tabRowsRaw = "";
let targetUrls = [];
const tabRows = async (ui) => {
  const r = await ui.evalIn(
    `window.__duopulse.tabs.list().then((r) => JSON.stringify(r.tabs.map((t) => t.id + ' ' + t.url + ' | ' + (t.title || ''))))`,
  );
  tabRowsRaw = typeof r === "string" ? r : JSON.stringify(r);
  if (typeof r !== "string" || r.startsWith("EXC")) return [];
  try {
    return JSON.parse(r);
  } catch {
    return [];
  }
};
/** Закрыть вкладки popup-страниц прошлых фаз (на старом коде окно не закрывается само). */
const closePopups = async (ui) => {
  for (const row of await tabRows(ui)) {
    const id = row.split(" ")[0];
    // только по адресу вкладки: заголовок открывшей страницы несёт отчёт popup'а
    // (JSON с «popup.html» внутри) — по всей строке закрывали саму вкладку-открывшую
    if (id && row.split(" | ")[0].includes("/popup.html")) {
      await ui.evalIn(
        `window.__duopulse.tabs.close({ id: ${JSON.stringify(id)} }).then(() => 'ok', () => 'err')`,
      );
    }
  }
  await sleep(500);
};

/** Фаза стенда: упавшая с исключением — одной красной строкой «фаза …»,
 * прогон идёт дальше (в HEAD от 24.12 определения не было — стенд падал
 * «phase is not defined» после проверки 10; поймано прогоном duopulse-324). */
const phase = async (name, fn) => {
  try {
    await fn();
  } catch (e) {
    check(`фаза «${name}»`, false, String(e?.message || e));
  }
};

let app = null;
let viteBefore = [];
let tmp = null;
let exitCode = 1;
let appErr = "";
const started = new Date().toISOString();

try {
  console.log(`exe: ${EXE}`);
  await new Promise((res) => server.listen(HTTP_PORT, "127.0.0.1", res));
  const base = `http://127.0.0.1:${HTTP_PORT}`;

  viteBefore = await vitePids();
  spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore" });
  const viteUp = await waitFor(
    // vite 6 слушает [::1]:5173 — «localhost», не 127.0.0.1
    () => fetch("http://localhost:5173/").then((r) => r.ok),
    120000,
    500,
  );
  if (!viteUp) throw new Error("vite dev не поднялся на 5173");

  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dp322-"));
  fs.mkdirSync(path.join(tmp, "local"), { recursive: true });
  appErr = "";
  app = spawn(EXE, [], {
    stdio: ["ignore", "ignore", "pipe"],
    env: {
      ...process.env,
      APPDATA: tmp,
      DUOPULSE_START_URL: `${base}/opener.html`,
      DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
      // папка данных WebView2 — своя: каталог %LOCALAPPDATA%\<identifier> делит с
      // работающим DuoPulse хозяина, а аргументы окружения (порт прокси, CDP) у
      // экземпляров разные — второй падает 0x8007139F
      LOCALAPPDATA: path.join(tmp, "local"),
      WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
      DUOPULSE_CDP_PORT: String(CDP_PORT),
    },
  });
  app.stderr.on("data", (d) => (appErr += String(d)));
  const cdpUp = await waitFor(
    async () => (await targets()).length > 0,
    90000,
    400,
  );
  if (!cdpUp) throw new Error(`CDP не поднялся; stderr приложения: ${appErr.slice(-400)}`);

  // открывшая страница (стартовая вкладка)
  const opener = await waitFor(async () => {
    const t = await findTarget((t) => t.url.startsWith(`${base}/opener.html`) && !t.url.includes("auto="));
    if (!t) return null;
    const c = connect(t.webSocketDebuggerUrl);
    await c.send("Runtime.enable").catch(() => {});
    const ready = await c.evalIn("typeof window.__open === 'function' ? 'ready' : 'no'");
    if (ready !== "ready") {
      c.close();
      return null;
    }
    return c;
  }, 60000);
  if (!opener) throw new Error("стартовая вкладка с opener.html не готова");
  const openerUrl = await opener.evalIn("location.href");

  // UI-webview (двойники 5173 различаем по data-dl-init)
  const ui = await waitFor(async () => {
    for (const t of await targets()) {
      if (!/^http:\/\/(localhost|127\.0\.0\.1):5173/.test(t.url)) continue;
      const c = connect(t.webSocketDebuggerUrl);
      const ok = await c
        .send("Runtime.enable")
        .then(() => c.evalIn("!!document.querySelector('[data-dl-init]')"))
        .catch(() => false);
      if (ok === true) return c;
      c.close();
    }
    return null;
  }, 30000);
  if (!ui) throw new Error("UI-webview не найден");

  const uaTab = await opener.evalIn("navigator.userAgent");
  const brandsTab = await opener.evalIn(
    "(navigator.userAgentData?.brands || []).map((b) => b.brand + '/' + b.version).join(',')",
  );
  targetUrls = (await targets()).map((t) => `${t.type} ${t.url}`);
  const before = await tabRows(ui);
  check(
    "0. старт: список вкладок читается",
    before.length > 0,
    `${before.length} вкладок; raw=${tabRowsRaw.slice(0, 200)}; цели: ${targetUrls.join(" ; ").slice(0, 500)}`,
  );

  // --- фаза A: popup с фичами окна ---------------------------------------------
  const ret = await opener.evalIn(`window.__open('feat', 'gppopup', ${JSON.stringify(FEATURES)})`);
  const a = await popupByMark("/popup.html?f=feat");
  const snap = a?.snap ?? null;
  const outerW = snap?.outer?.[0] ?? -1;
  const afterA = await tabRows(ui);
  check(
    "1. window.open с фичами (popup,width,height,left,top) открыл ОКНО, не вкладку",
    !!snap && outerW > 0 && outerW < 900 && afterA.length === before.length,
    `outer=${JSON.stringify(snap?.outer ?? null)} inner=${JSON.stringify(snap?.inner ?? null)} вкладок ${before.length}→${afterA.length}`,
  );
  check("2. window.open вернул окно (не null)", ret === "object", `ret=${ret}`);
  check(
    "3. в popup есть window.opener — открывшая страница",
    snap?.opener === true && snap?.openerSame === openerUrl,
    `opener=${snap?.opener} openerSame=${snap?.openerSame}`,
  );
  check("4. window.name сохранён", snap?.name === "gppopup", `name=${JSON.stringify(snap?.name)}`);
  const gotA = await waitFor(
    () => opener.evalIn("window.__r.got.filter((g) => g.includes('dp322')).length").then((n) => (n > 0 ? n : null)),
    5000,
  );
  check(
    "5. postMessage popup → opener доставлен",
    !!gotA,
    `got=${JSON.stringify(await opener.evalIn("window.__r.got.slice(-2)"))}`,
  );
  const sent = await opener.evalIn("window.__send('hi-from-opener')");
  const gotB = await waitFor(
    () => a?.c.evalIn("window.__got.includes('hi-from-opener')").then((v) => (v === true ? v : null)),
    5000,
  );
  check(
    "6. postMessage opener → popup доставлен",
    sent === "sent" && !!gotB,
    `got=${JSON.stringify(await a?.c.evalIn("window.__got"))}`,
  );
  check(
    "7. размер popup = запрошенный (520×420)",
    !!snap && Math.abs(snap.inner[0] - 520) <= 4 && Math.abs(snap.inner[1] - 420) <= 4,
    `inner=${JSON.stringify(snap?.inner ?? null)}`,
  );
  // Идентичность popup по тому, что видит сервер: первый запрос несёт UA без
  // Edg/ и sec-ch-ua с брендами Google Chrome. До duopulse-325 JS-навигатор
  // при этом оставался «Microsoft Edge WebView2», а подресурсы страницы уходили
  // с брендами WebView2 — согласованность JS ↔ провод проверяют 8a–8d ниже.
  const firstReq = httpLog.find((h) => h.url.startsWith("/popup.html?f=feat"));
  check(
    "8. Chrome-идентичность popup: UA в JS как у вкладки (без Edg/), первый запрос — с брендами Google Chrome (sec-ch-ua)",
    !!snap &&
      snap.ua === uaTab &&
      !/Edg\//.test(snap.ua) &&
      !/Edg\//.test(firstReq?.ua ?? "Edg/") &&
      /Google Chrome/.test(firstReq?.ch ?? ""),
    `запрос: ${(firstReq?.ua ?? "").slice(-26)} | ${(firstReq?.ch ?? "").slice(0, 70)} | brands в JS: ${snap?.brands?.slice(0, 2).join(",")}`,
  );
  // duopulse-325: JS-навигатор согласован с проводом. До правки brands в JS —
  // «Microsoft Edge WebView2» (и во вкладке, и в popup), а подресурсы страницы
  // (fetch) уходили с брендами WebView2 при Chrome-брендах у запроса документа.
  const parseCh = (ch) =>
    [...String(ch ?? "").matchAll(/"([^"]+)";v="([^"]*)"/g)].map((m) => `${m[1]}/${m[2]}`).sort();
  const jsPairs = (list) =>
    (Array.isArray(list) ? list : String(list).split(","))
      .filter(Boolean)
      .map((b) => b.replace(/^"|"$/g, ""))
      .sort();
  const popupBrands = snap?.brands ?? [];
  const expected = parseCh(firstReq?.ch);
  const wireMark = `identity-probe-${Date.now()}`;
  // недоступная цель — не авария стенда: проверки ниже покраснеют по факту проводов
  const fetchProbe = async (c, mark) => {
    try {
      await c.evalIn(`fetch('/${mark}', { cache: 'no-store' }).then((r) => r.text()).then(() => 1)`);
    } catch {
      /* цель недоступна — проверки ниже покраснеют по факту проводов */
    }
  };
  await fetchProbe(opener, `${wireMark}?tab`);
  if (a) await fetchProbe(a.c, `${wireMark}?popup`);
  const wireTab = await waitFor(async () => httpLog.find((h) => h.url === `/${wireMark}?tab`) ?? null, 5000);
  const wirePopup = await waitFor(async () => httpLog.find((h) => h.url === `/${wireMark}?popup`) ?? null, 5000);
  check(
    "8a. navigator.userAgentData без «WebView2»/«Microsoft Edge» — вкладка и popup (duopulse-325)",
    popupBrands.length > 0 &&
      brandsTab.length > 0 &&
      [brandsTab, popupBrands.join(",")].every((s) => !/WebView|Edge/.test(s) && /Google Chrome/.test(s)),
    `вкладка: ${brandsTab.slice(0, 90)} | popup: ${popupBrands.join(",")}`,
  );
  check(
    "8b. бренды в JS = бренды sec-ch-ua реальных запросов: документ popup, fetch из вкладки и popup (duopulse-325)",
    expected.length === 3 &&
      JSON.stringify(jsPairs(popupBrands)) === JSON.stringify(expected) &&
      JSON.stringify(jsPairs(brandsTab)) === JSON.stringify(expected) &&
      JSON.stringify(parseCh(wireTab?.ch)) === JSON.stringify(expected) &&
      JSON.stringify(parseCh(wirePopup?.ch)) === JSON.stringify(expected),
    `документ popup: ${expected.join(",")} | JS вкладки: ${brandsTab} | JS popup: ${popupBrands.join(",")} | fetch вкладки: ${parseCh(wireTab?.ch).join(",")} | fetch popup: ${parseCh(wirePopup?.ch).join(",")}`,
  );
  const major = (brandsTab.match(/Google Chrome\/(\d+)/) ?? [])[1] ?? "";
  const surface = await opener.evalIn(`(() => {
    const d = navigator.userAgentData;
    const g = Object.getOwnPropertyDescriptor(Navigator.prototype, 'userAgentData').get;
    return d.getHighEntropyValues(['fullVersionList', 'uaFullVersion', 'architecture', 'bitness', 'platformVersion'])
      .then((v) => JSON.stringify({
        full: v.fullVersionList.map((b) => b.brand + '/' + b.version).sort(),
        uaFull: v.uaFullVersion, arch: v.architecture, bit: v.bitness, pv: v.platformVersion,
        jsonBrands: JSON.parse(JSON.stringify(d)).brands.map((b) => b.brand + '/' + b.version).sort(),
        inst: d instanceof NavigatorUAData, tag: Object.prototype.toString.call(d),
        own: Object.getOwnPropertyNames(d).length, proto: Object.getPrototypeOf(d) === NavigatorUAData.prototype,
        hev: [d.getHighEntropyValues.name, d.getHighEntropyValues.length, String(d.getHighEntropyValues).includes('native code')].join('/'),
        getter: [g.name, g.length, String(g).includes('native code')].join('/'),
        navOwn: Object.getOwnPropertyNames(navigator).includes('userAgentData'),
      }));
  })()`);
  let sf = null;
  try {
    sf = JSON.parse(surface);
  } catch {
    /* упавшее выражение — красная строка проверки ниже */
  }
  const sfChecks = sf
    ? {
        // версии — как у Rust (major/full из UA: «159.0.0.0», GREASE «24.0.0.0»);
        // имя GREASE-бренда само содержит слэш — сравниваем целиком
        fullVersionList: !/WebView|Edge/.test(sf.full.join(","))
          && JSON.stringify(sf.full) === JSON.stringify(expected.map((p) => p.replace(/\/([^/]+)$/, "/$1.0.0.0"))),
        uaFullVersion: String(sf.uaFull).startsWith(major),
        toJSON: !/WebView|Edge/.test(sf.jsonBrands.join(",")),
        instanceof: sf.inst === true,
        "toString-тег": sf.tag === "[object NavigatorUAData]",
        "свои свойства": sf.own === 0,
        прототип: sf.proto === true,
        метод: sf.hev === "getHighEntropyValues/1/true",
        геттер: sf.getter === "get userAgentData/0/true",
        "navigator без своего свойства": sf.navOwn === false,
      }
    : null;
  const sfBad = sfChecks ? Object.keys(sfChecks).filter((k) => !sfChecks[k]) : ["выражение упало"];
  // worker'ам init-скрипт не достаётся (в них документы не создаются), а вызов
  // Emulation без прикреплённой сессии DevTools до них не доходит (проверено
  // карточкой) — бренды рантайма в worker'ах остаются известной границей:
  // замер справочно в extra, критерием не является
  const workerBrands = await opener.evalIn(`new Promise((res) => {
    try {
      const src = "postMessage((navigator.userAgentData && navigator.userAgentData.brands || []).map((b) => b.brand + '/' + b.version).join(','))";
      const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      w.onmessage = (e) => { w.terminate(); res(e.data); };
      w.onerror = () => res('ERR');
      setTimeout(() => res('TIMEOUT'), 8000);
    } catch (e) { res('EXC ' + e.message); }
  })`);
  check(
    "8c. getHighEntropyValues и поверхность navigator.userAgentData (duopulse-325)",
    !!sf && sfBad.length === 0,
    sf
      ? `fullVersionList: ${sf.full.join(",")} | uaFullVersion ${sf.uaFull} | arch ${sf.arch}/${sf.bit} | platformVersion ${sf.pv} | instanceof ${sf.inst} | тег ${sf.tag} | своих свойств ${sf.own} | метод ${sf.hev} | геттер ${sf.getter} | своё свойство navigator ${sf.navOwn} | не сошлось: ${sfBad.join(", ") || "—"} | worker (справочно): ${workerBrands}`
      : String(surface),
  );
  const shot = a
    ? await a.c.send("Page.captureScreenshot", { format: "png" }).then((r) => r?.data ?? null).catch(() => null)
    : null;
  if (shot) fs.writeFileSync(SHOT, Buffer.from(shot, "base64"));
  check("9. скриншот popup-окна", !!shot, SHOT);

  // --- duopulse-326: канал контентного бандла popup → Core ----------------------
  // Первый настоящий документ popup'а (страница из window.open) нативным
  // WebMessage не владеет — сообщения не доходят ни до Core, ни до opener'а;
  // init-скрипт popup::ipc_shim носит их POST-ом на адрес-маркер Core. Страница
  // popup'а зовёт известные команды бандла тем же postMessage, что и сам бандл
  // (m0-badge, cosmetic); ответы Core — «message» window.chrome.webview.
  // A/B: DUOPULSE_POPUP_IPC=0 — транспорт выключен, 18a–18c краснеют.
  const snapIpc = await waitFor(
    () =>
      a
        ?.c.snapOf()
        .then((s) => (s?.ipc && s.ipc.m0 !== "pending" && s.ipc.cosmetic !== "pending" ? s : null))
        .catch(() => null),
    9000,
  );
  check(
    "18a. duopulse-326: команда контентного бандла из ПЕРВОГО документа popup (m0-badge) дошла до Core и вернулась ответом",
    !!snapIpc && String(snapIpc.ipc.m0).startsWith("m0-badge-enabled:"),
    `ipc=${JSON.stringify(snapIpc?.ipc ?? null)}`,
  );
  check(
    "18b. duopulse-326: вторая команда бандла (cosmetic → cosmetic-resources) из первого документа — с ответом Core",
    !!snapIpc && String(snapIpc.ipc.cosmetic).startsWith("cosmetic-resources:"),
    `ipc=${JSON.stringify(snapIpc?.ipc ?? null)} | ответы Core документу: ${JSON.stringify(snapIpc?.core ?? [])}`,
  );
  // соединение с popup живо до фазы B — window.close() уходит через него

  // --- фаза B: window.close() из popup ------------------------------------------
  let gone = false;
  let closed = null;
  let closeNotes = "";
  if (a) {
    await a.c.evalIn("window.close(); 1").catch(() => {});
    await sleep(1200);
    closeNotes = a.c.notes.join(" ; ").slice(0, 300);
    gone = await waitFor(async () => !(await alive("/popup.html?f=feat")), 6000);
    closed = await opener.evalIn("window.__w.closed").catch((e) => "ERR " + e.message);
    a.c.close();
  }
  check(
    "10. window.close() из popup закрыл окно (closed в opener)",
    !!a && gone && closed === true,
    `gone=${gone} closed=${closed} шим в документе=${snap?.closeShim} консоль: ${closeNotes}` +
      (gone && closed === true ? "" : ` | цели: ${(await targets()).map((t) => t.url).join(" ; ").slice(0, 400)} | вкладки: ${JSON.stringify(await tabRows(ui).catch((e) => String(e)))}`),
  );
  await closePopups(ui);
  // --- фаза C: ссылка target=_blank → вкладка (регресс 057/088) ------------------
  await phase("11. ссылка target=_blank", async () => {
    const nC = (await tabRows(ui)).length;
    const clicked = await opener.click("#blank");
    const c = await popupByMark("/popup.html?f=blank");
    c?.c.close();
    const nC2 = (await tabRows(ui)).length;
    check(
      "11. ссылка target=_blank (без фич) — по-прежнему вкладка, не окно",
      clicked && !!c?.snap && nC2 === nC + 1 && c.snap.outer?.[0] > 900,
      `вкладок ${nC}→${nC2} outer=${JSON.stringify(c?.snap?.outer ?? null)}`,
    );
    await closePopups(ui);
  });

  // --- фаза D: window.open без фич → вкладка (как в Chrome) ----------------------
  await phase("12. window.open без фич", async () => {
    const nD = (await tabRows(ui)).length;
    await opener.evalIn("window.__open('plain', 'plainwin', '')");
    const d = await popupByMark("/popup.html?f=plain");
    d?.c.close();
    const nD2 = (await tabRows(ui)).length;
    check(
      "12. window.open без фич — вкладка, не окно",
      !!d?.snap && nD2 === nD + 1 && d.snap.outer?.[0] > 900,
      `вкладок ${nD}→${nD2} outer=${JSON.stringify(d?.snap?.outer ?? null)}`,
    );
    await closePopups(ui);
  });

  // --- фаза E: popup из инкогнито-вкладки -----------------------------------------
  await phase("13-15. инкогнито", async () => {
    await opener.evalIn("localStorage.setItem('dp322', 'normal-profile'); localStorage.getItem('dp322')");
    const incUrl = `${base}/opener.html?auto=inc&inc=1&feat=${encodeURIComponent(FEATURES)}`;
    await ui.evalIn(
      `window.__duopulse.tabs.open({ url: ${JSON.stringify(incUrl)}, incognito: true }).then(() => 'ok', (e) => 'err:' + e)`,
    );
    const row = await waitFor(
      async () => (await tabRows(ui)).find((r) => r.includes("auto=inc") && r.includes("DP322 ")) || null,
      25000,
    );
    let inc = null;
    if (row) {
      try {
        inc = JSON.parse(row.slice(row.indexOf("DP322 ") + 6));
      } catch {
        inc = null;
      }
    }
    // Отчёт открывшей страницы: {snap:{dp322:<снимок popup>}, ret, ls} (ls —
    // localStorage самой инкогнито-вкладки).
    const ps = inc?.snap?.dp322 ?? {};
    check(
      "13. popup из инкогнито-вкладки: открылся с window.opener",
      ps.opener === true && String(ps.openerSame).includes("auto=inc") && ps.outer?.[0] < 900,
      row
        ? `opener=${ps.opener} openerSame=${ps.openerSame} outer=${JSON.stringify(ps.outer)} ret=${inc?.ret}`
        : "отчёт в заголовке вкладки не появился",
    );
    // Среда popup'а — ИНКОГНИТО (duopulse-324): вкладка инкогнито записала
    // свой ключ, popup видит его (не null и не «normal-profile»), а общий
    // профиль ключа инкогнито не видит.
    const normalLs = await opener.evalIn("localStorage.getItem('dp322')");
    check(
      "14. popup из инкогнито-вкладки живёт в инкогнито-среде (чужое хранилище: запись инкогнито, общий профиль её не видит)",
      !!inc && inc.ls === "incognito-profile" && ps.ls === "incognito-profile" && normalLs === "normal-profile",
      `ls вкладка=${JSON.stringify(inc?.ls)} popup=${JSON.stringify(ps.ls)} общий=${JSON.stringify(normalLs)}`,
    );
    check(
      "15. Chrome-идентичность инкогнито-popup (UA без Edg/)",
      !!inc && !/Edg\//.test(ps.ua ?? "Edg/"),
      `ua=${ps.ua}`
    );
    // duopulse-326: канал popup → Core в ИНКОГНИТО-popup — второй отчёт
    // страницы (после ответов Core) читаем заголовком вкладки, как первый
    const rowIpc = await waitFor(
      async () => {
        for (const r of await tabRows(ui)) {
          if (!r.includes("auto=inc") || !r.includes("DP322 ")) continue;
          try {
            const ipc = JSON.parse(r.slice(r.indexOf("DP322 ") + 6)).snap?.dp322?.ipc;
            if (ipc && ipc.m0 !== "pending" && ipc.cosmetic !== "pending") return ipc;
          } catch {
            /* чужой заголовок */
          }
        }
        return null;
      },
      20000,
    );
    check(
      "18c. duopulse-326: команды бандла из инкогнито-popup доходят до Core (m0-badge, cosmetic) с ответом",
      !!rowIpc &&
        String(rowIpc.m0).startsWith("m0-badge-enabled:") &&
        String(rowIpc.cosmetic).startsWith("cosmetic-resources:"),
      `ipc=${JSON.stringify(rowIpc ?? null)}`,
    );
  });

  // --- фаза F: родной window.close() мимо шима (функция из iframe) — страховка
  // WindowCloseRequested; последняя фаза: полузакрытое окно не мешает остальным
  await phase("17. родной window.close()", async () => {
    await opener.evalIn(`window.__open('native', 'gpnative', ${JSON.stringify(FEATURES)})`);
    const f = await popupByMark("/popup.html?f=native");
    if (!f) {
      check("17. родной window.close() (мимо шима) закрывает окно", false, "popup не открылся");
      return;
    }
    await f.c
      .evalIn(
        "(() => { const fr = document.createElement('iframe'); document.body.appendChild(fr); const nat = fr.contentWindow.close; fr.remove(); nat.call(window); return 'ok'; })()",
      )
      .catch(() => {});
    f.c.close();
    const closedNative = await waitFor(
      () => opener.evalIn("window.__w.closed").then((v) => (v === true ? v : null)).catch(() => null),
      6000,
    );
    check("17. родной window.close() (мимо шима) закрывает окно", closedNative === true, `closed=${closedNative}`);
    await closePopups(ui);
  });

  // --- фаза G: первый запрос ВКЛАДКИ — Chrome-идентичность (duopulse-337) ---------
  // До правки вкладка с адресом создавалась сразу с адресом: навигация обгоняла
  // обработчики Core (with_webview — сообщение в главный поток), и первый
  // запрос уходил с идентичностью WebView2. Теперь webview рождается на
  // about:blank, навигация идёт из замыкания ПОСЛЕ обработчиков (как popup).
  // A/B: DUOPULSE_DEFERRED_START=0 — прежний старт, 19/19b/19d краснеют.
  await phase("19. первый запрос вкладки", async () => {
    const chrome = (r) => !!r && !/Edg\//.test(r.ua ?? "Edg/") && /Google Chrome/.test(r.ch ?? "");
    const show = (r) => `запрос: ${(r?.ua ?? "").slice(-26)} | ${(r?.ch ?? "").slice(0, 70)}`;
    // стартовая вкладка стенда — ленивая первая вкладка (путь materialize →
    // spawn_webview): её первый запрос — /opener.html
    const startReq = httpLog.find((h) => h.url.startsWith("/opener.html"));
    check(
      "19. duopulse-337: первый запрос стартовой вкладки — UA без Edg/, sec-ch-ua с брендами Google Chrome",
      chrome(startReq),
      show(startReq),
    );
    // инкогнито-вкладка с адресом (фаза E) — тот же отложенный старт: до правки
    // её webview стартовал с UI-бандла и уходил на адрес ДО обработчиков
    const incReq = httpLog.find((h) => h.url.startsWith("/opener.html?auto=inc"));
    check(
      "19b. duopulse-337: первый запрос инкогнито-вкладки с адресом — Chrome-идентичность",
      chrome(incReq),
      show(incReq),
    );
    // Родовой about:blank не мелькает в баре: снимки tabs:updated новой
    // «медленной» вкладки за время до ContentLoading — адрес всегда целевой
    const listening = await ui.evalIn(`(() => {
      window.__dp337 = [];
      const cb = window.__TAURI_INTERNALS__.transformCallback((ev) => {
        for (const t of (ev?.payload?.tabs || [])) window.__dp337.push(t.id + ' ' + t.url + ' | ' + (t.title ?? ''));
      });
      return window.__TAURI_INTERNALS__.invoke('plugin:event|listen', { event: 'tabs:updated', target: { kind: 'Any' }, handler: cb }).then(() => 'ok', (e) => 'err:' + e);
    })()`);
    const slowUrl = `${base}/slow.html?r=${Date.now()}`;
    const opened = await ui.evalIn(
      `window.__duopulse.tabs.open({ url: ${JSON.stringify(slowUrl)} }).then(() => 'ok', (e) => 'err:' + e)`,
    );
    const slowRow = await waitFor(
      async () => (await tabRows(ui)).find((r) => r.includes("/slow.html") && r.includes("DP337 slow")) ?? null,
      15000,
    );
    const seenRaw = await ui.evalIn("JSON.stringify(window.__dp337)");
    const seen = typeof seenRaw === "string" && !seenRaw.startsWith("EXC") ? JSON.parse(seenRaw) : [];
    const slowId = slowRow ? slowRow.split(" ")[0] : "";
    const slowSeen = seen.filter((r) => r.startsWith(`${slowId} `));
    const slowUrls = slowSeen.map((r) => r.slice(slowId.length + 1).split(" | ")[0]);
    check(
      "19c. duopulse-337: новая вкладка с адресом загружается (tabs.open, «медленный» документ)",
      listening === "ok" && opened === "ok" && !!slowRow && slowUrls.includes(slowUrl),
      `listen=${listening} open=${opened} строка=${slowRow ?? "нет"} снимков вкладки=${slowUrls.length}`,
    );
    check(
      "19a. duopulse-337: about:blank не мелькает в таб-баре — во всех снимках tabs:updated адрес новой вкладки целевой",
      slowUrls.length > 0 && slowUrls.every((u) => u === slowUrl) && !seen.some((r) => / about:blank/.test(r)),
      `снимков ${seen.length}, новой вкладки ${slowUrls.length}, адреса: ${[...new Set(slowUrls)].join(" ; ") || "?"}`,
    );
    if (slowId) {
      await ui.evalIn(`window.__duopulse.tabs.close({ id: ${JSON.stringify(slowId)} }).then(() => 'ok', () => 'err')`);
    }
    // Все документы стенда из webview (отличаем от самофетча Core по
    // Accept-Encoding: с duopulse-339 клиентские подсказки у Core те же, что у
    // вкладки, а при живой вкладке Core документ не запрашивает вовсе):
    // стартовая, инкогнито, фоновые вкладки (target=_blank, window.open без
    // фич), новая вкладка; popup-окна — те же
    const docs = httpLog.filter((h) => /^\/(opener|popup|slow)\.html/.test(h.url) && h.wv);
    const bad = docs.filter((h) => !chrome(h));
    check(
      `19d. duopulse-337: все запросы документов стенда из webview (${docs.length}) — Chrome-идентичность (UA без Edg/, бренды Google Chrome)`,
      docs.length > 0 && bad.length === 0,
      bad.length ? bad.slice(0, 3).map((h) => `${h.url.slice(0, 44)}: ${show(h)}`).join(" ; ") : "нарушений нет",
    );
  });

  check(
    "16. консоль без ошибок",
    // «JSON error: missing field `cmd`» — известный dev-шум Tauri-IPC (не ошибка стенда)
    consoleLog.filter((l) => !/favicon/i.test(l) && !l.includes("missing field")).length === 0,
    consoleLog.slice(0, 5).join(" ; "),
  );

  opener.close();
  ui.close();
  exitCode = results.every((r) => r.ok) ? 0 : 1;
} catch (e) {
  check("стенд завершился аварийно", false, String(e?.message || e));
} finally {
  if (app?.pid) await killTree(app.pid).catch(() => {});
  await killOurExes();
  for (const pid of await vitePids()) {
    if (!viteBefore.includes(pid)) await killTree(pid).catch(() => {});
  }
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* webview2 держит файлы профиля — временный каталог останется в %TEMP% */
  }
  server.close();
  fs.writeFileSync(
    LAST_RUN,
    JSON.stringify(
      { started, finished: new Date().toISOString(), exe: EXE, results, consoleLog, httpLog, screenshot: SHOT, appErr },
      null,
      1,
    ),
  );
  console.log(`${results.filter((r) => r.ok).length}/${results.length} — ${LAST_RUN}`);
  if (process.env.DP322_STDERR) {
    // хвост stderr приложения — диагностика (panic, «popup: …», ошибки)
    console.log(appErr.split(/\r?\n/).filter((l) => l.trim()).slice(-45).join(String.fromCharCode(10)));
  }
  process.exit(exitCode);
}

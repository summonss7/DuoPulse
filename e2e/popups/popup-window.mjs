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
// фич — вкладка; popup из инкогнито-вкладки — с opener и в среде открывшей
// вкладки (то же хранилище — изоляция инкогнито пока отсутствует, отдельная
// карточка); родной window.close() мимо шима (страховка WindowCloseRequested);
// консоль без ошибок.
// Цель CDP инкогнито-вкладки по порту отладки недоступна — фаза инкогнито читает
// отчёт заголовком вкладки (document.title открывшей страницы → tabs.list).
//
// duopulse-337 (+4, 19–19d без 19b): первый запрос ВКЛАДКИ. Вкладка с адресом сайта
// создавалась сразу с адресом — навигация стартует раньше обработчиков Core
// (with_webview — сообщение в главный поток), первый запрос уходил с
// идентичностью WebView2 (UA с Edg/, бренды WebView2 в sec-ch-ua), тогда как
// popup-окно (webview на about:blank, обработчики до навигации) несёт Chrome.
// Теперь вкладка (в т.ч. инкогнито с адресом, ленивая, фоновая, app-окно)
// рождается на about:blank и уходит на адрес из замыкания после обработчиков;
// родовой about:blank не трогает запись вкладки (адрес, документ, история).
// Проверки по httpLog стенда (первый запрос /opener.html стартовой вкладки —
// она ленивая, путь materialize; все документы
// стенда) и по снимкам tabs:updated «медленной» новой вкладки (адрес в баре
// всегда целевой — about:blank не мелькает). A/B: DUOPULSE_DEFERRED_START=0 —
// прежний старт, 19/19d краснеют (19b — инкогнито-вкладка с адресом —
// появляется вместе с инкогнито-фазой E стенда).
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
if (q.get('auto')) setTimeout(() => window.__open(q.get('auto'), 'gppopup-' + q.get('auto'), q.get('feat')), 400);
</script></body></html>`;
const POPUP_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>popup</title></head>
<body style="background:#fff;font:16px sans-serif"><h1>popup</h1><pre id="o">…</pre>
<script>
window.__errs = [];
addEventListener('error', (e) => window.__errs.push(String(e.message)));
window.__got = [];
addEventListener('message', (e) => window.__got.push(typeof e.data === 'string' ? e.data : JSON.stringify(e.data)));
window.__snap = () => ({ href: location.href, name: window.name, opener: !!window.opener,
  openerSame: (() => { try { return window.opener ? window.opener.location.href : null; } catch (e) { return 'ERR:' + e.message; } })(),
  closed: window.closed, closeShim: String(window.close).indexOf('popup-close') !== -1,
  inner: [innerWidth, innerHeight], outer: [outerWidth, outerHeight], pos: [screenX, screenY],
  ls: localStorage.getItem('dp322'), ua: navigator.userAgent,
  brands: (navigator.userAgentData?.brands || []).map((b) => b.brand + '/' + b.version),
  got: window.__got.slice(), errs: window.__errs.slice() });
const snap = window.__snap();
document.getElementById('o').textContent = JSON.stringify(snap, null, 1);
if (window.opener) window.opener.postMessage({ dp322: snap }, '*');
</script></body></html>`;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  // заголовки идентичности запроса (UA-строка и client hints) — диагностика
  // «Chrome снаружи, Edge WebView2 в sec-ch-ua»
  httpLog.push({ url: u.pathname + u.search, ua: req.headers["user-agent"] ?? null, ch: req.headers["sec-ch-ua"] ?? null });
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
  // navigator.userAgentData в JS остаётся «Edge WebView2» (override клиентских
  // хинтов duopulse-259 JS-навигатор не меняет — во вкладках так же, пробник
  // карточки): идентичность popup сверяем по тому, что видит сервер — первый
  // запрос несёт UA без Edg/ и sec-ch-ua с брендами Google Chrome.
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
  const shot = a
    ? await a.c.send("Page.captureScreenshot", { format: "png" }).then((r) => r?.data ?? null).catch(() => null)
    : null;
  if (shot) fs.writeFileSync(SHOT, Buffer.from(shot, "base64"));
  check("9. скриншот popup-окна", !!shot, SHOT);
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
    const incUrl = `${base}/opener.html?auto=inc&feat=${encodeURIComponent(FEATURES)}`;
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
    // Среда popup'а — открывшей вкладки: то же хранилище, что видит она сама
    // (в изолированной инкогнито-среде оба null).
    check(
      "14. popup из инкогнито-вкладки живёт в среде открывшей вкладки (то же хранилище)",
      !!inc && ps.ls === inc.ls,
      `ls вкладка=${JSON.stringify(inc?.ls)} popup=${JSON.stringify(ps.ls)}`,
    );
    check(
      "15. Chrome-идентичность инкогнито-popup (UA без Edg/)",
      !!inc && !/Edg\//.test(ps.ua ?? "Edg/"),
      `ua=${ps.ua}`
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
    // Все документы стенда из webview (отличаем от самофетча Core: проба
    // фавикона favicon.rs ходит ureq с UA Chrome/134 и без client hints —
    // запросы webview несут sec-ch-ua): стартовая, инкогнито, фоновые вкладки
    // (target=_blank, window.open без фич), новая вкладка; popup-окна — те же
    const docs = httpLog.filter((h) => /^\/(opener|popup|slow)\.html/.test(h.url) && h.ch);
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

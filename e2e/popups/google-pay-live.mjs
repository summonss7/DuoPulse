// E2E-живая проверка duopulse-322 «Google Pay: окно оплаты не загрузилось» на
// НАСТОЯЩЕЙ кнопке Google Pay (TEST-окружение, публичный тестовый merchantId из
// документации Google Pay API). Локальная страница-«магазин» на http://localhost
// грузит pay.js, ставит кнопку и в её onClick зовёт loadPaymentData — как настоящий
// магазин. Стенд кликает кнопку настоящей мышью (CDP Input — жест), ловит окно
// оплаты и доводит поток до отрисованного листа оплаты / входа в Google.
//
// Механика потока (pay.js, чтение исходников 25.12.2026):
//  • кнопка pay.js при клике только зовёт onClick магазина и — в popup-режиме —
//    предоткрывает «экран загрузки» https://pay.google.com/gp/p/loading
//    (window.open с фичами width=600,height=600, имя gp-js-popup-<hash>);
//  • поток покупки стартует ВЫЗОВОМ магазина: paymentsClient.loadPaymentData(...)
//    в onClick; без него окно так и стоит на /loading и через ~5,5 с само
//    показывает «A apărut o eroare» (jserror ha`pB6Zqd — загрузчик модулей
//    Google не нашёл источник параметров, который никто не передал). Это НЕ сбой
//    Google Pay: до 25.12.2026 стенд не звал loadPaymentData, и «ограничение
//    платформы WebView2 без Payment Request API» из отчёта 24.12 было дефектом
//    стенда — тот же результат даёт Edge с отнятым PaymentRequest;
//  • дальше pay.js повторным window.open(адрес, то же имя) переводит то же окно
//    на настоящий лист оплаты https://pay.google.com/gp/p/ui/pay?…; лист
//    поднимает платёжный фрейм payments.google.com и для незалогиненного профиля
//    ведёт на вход в Google (accounts.google.com) — дальше стенду без аккаунта
//    хода нет, это и есть финальное состояние проверки;
//  • DuoPulse: окно обязано быть настоящим popup-окном с window.opener и именем
//    (src-tauri/src/popup.rs) — до правки каждое такое окно становилось фоновой
//    вкладкой без opener, Google Pay отвечал «pop-up отключены» (OR_BIBED_15).
// Payment Request API в WebView2 нет — pay.js выбирает popup-поток
// (buyFlowActivityMode 2), тот же, что в Firefox/Safari; «hosted»-поток (mode 5,
// лист браузера по paymentRequest.show()) — только в Edge/Chrome. Опыт с флагом
// --enable-blink-features=PaymentRequest: API в WebView2 появляется,
// canMakePayment → true и pay.js берёт mode 5, но листа (UI браузера) нет —
// тупик, в продукте флаг не используется.
//
// Запуск:  node e2e/popups/google-pay-live.mjs <путь-к-duopulse.exe> [метка]
//          debug-exe поднимает vite сам (UI грузится с 5173).
// Референсы (консоль, без отчёта): --edge — настоящий Edge (headless, свой
//          профиль): hosted-поток, mode 5, окна нет; --edge-nopr — Edge с
//          отнятым PaymentRequest: popup-поток как в WebView2, должен дойти до
//          того же входа в Google.
// Снимки: окно оплаты — CDP; экран целиком через 4 с и 12 с после клика
//          (%TEMP%/duopulse-322-gpay-<метка>-desk{4,12}.png) — лист оплаты виден
//          только на экране, CDP-снимок окна его не гарантирует.
// Результат: e2e/popups/google-pay-live-last-run.json (gitignore, рантайм;
// только режим DuoPulse). Живой Google Pay: состав и язык страниц зависят от
// сессии/региона — проверки по адресам и механике (окно/вкладка, opener, уход
// с /loading, отсутствие маркеров ошибки), не по тексту листа.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EDGE_MODE = process.argv[2] === "--edge" || process.argv[2] === "--edge-nopr";
const EDGE_NO_PR = process.argv[2] === "--edge-nopr";
const EXE = EDGE_MODE ? null : process.argv[2];
const TAG = process.argv[3] || (EDGE_MODE ? (EDGE_NO_PR ? "edge-nopr" : "edge") : "run");
// Edge: свободный порт на прогон — висячий браузер прошлого прогона не должен
// достаться новому (было: несколько живых экземпляров на одном 9278, стенд
// цеплялся к чужому)
let CDP_PORT = Number(process.env.CDP_PORT || (EDGE_MODE ? 0 : 9278));
const HTTP_PORT = Number(process.env.E2E_322_LIVE_PORT || 8968);
const EDGE = process.env.DP322_EDGE || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const LAST_RUN = path.join(ROOT, "e2e", "popups", "google-pay-live-last-run.json");
const SHOT_POPUP = path.join(os.tmpdir(), `duopulse-322-gpay-${TAG}-popup.png`);
const SHOT_DESK = [4, 12].map((s) => path.join(os.tmpdir(), `duopulse-322-gpay-${TAG}-desk${s}.png`));
const MERCHANT_URL = `http://localhost:${HTTP_PORT}/gpay.html`;
const PAY_JS = "https://pay.google.com/gp/p/js/pay.js";
const NL = String.fromCharCode(10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) =>
  new Promise((resolve, reject) =>
    // windowsHide: консоль PowerShell не должна всплывать на снимки экрана
    execFile(cmd, args, { maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, stdout) =>
      err ? reject(err) : resolve(String(stdout).trim()),
    ),
  );
const waitFor = async (fn, ms, stepMs = 250) => {
  const t0 = Date.now();
  for (;;) {
    const v = await Promise.resolve(fn()).catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > ms) return null;
    await sleep(stepMs);
  }
};
const flat = (s) => String(s ?? "").split(/\s+/).join(" ").trim();
const parse = (s) => {
  try {
    return JSON.parse(s);
  } catch (x) {
    return null; // навигация — контекст меняется
  }
};

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok, extra: String(extra) });
  console.log(`${ok ? "OK  " : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

const REQUEST = [
  "{ apiVersion: 2, apiVersionMinor: 0, allowedPaymentMethods: METHODS,",
  "  transactionInfo: { totalPriceStatus: 'FINAL', totalPrice: '1.00', currencyCode: 'USD' },",
  "  merchantInfo: { merchantId: '12345678901234567890', merchantName: 'DuoPulse e2e' } }",
].join(" ");
const MERCHANT = [
  "<!doctype html><html><head>",
  '<meta charset="utf-8"><title>gpay-merchant-duopulse-322</title></head>',
  '<body style="background:#fff;font:15px sans-serif;color:#111">',
  "<h3>Google Pay TEST button (DuoPulse e2e duopulse-322)</h3>",
  '<div id="btn" style="width:240px;height:48px"></div>',
  '<pre id="log" style="white-space:pre-wrap"></pre>',
  "<script>",
  "window.__gpayLog = []; window.__openCalls = [];",
  "const log = (m) => { window.__gpayLog.push(String(m)); document.getElementById('log').textContent += m + String.fromCharCode(10); };",
  "const nativeOpen = window.open;",
  // журнал window.open: адрес/имя/фичи — видно, чем Google Pay открывает окно
  "window.open = function (url, name, features) {",
  "  window.__openCalls.push({ url: String(url), name: String(name), features: String(features) });",
  "  log('window.open ' + String(url).slice(0, 160) + ' | ' + name + ' | ' + features);",
  "  return nativeOpen.apply(this, arguments);",
  "};",
  "window.addEventListener('message', (e) => { try { log('message from ' + e.origin + ': ' + (typeof e.data === 'string' ? e.data.slice(0, 120) : JSON.stringify(e.data).slice(0, 120))); } catch (x) {} });",
  "</script>",
  `<script async src="${PAY_JS}"></script>`,
  "<script>",
  "const METHODS = [{ type: 'CARD', parameters: { allowedAuthMethods: ['PAN_ONLY', 'CRYPTOGRAM_3DS'], allowedCardNetworks: ['VISA', 'MASTERCARD'] } }];",
  "window.addEventListener('load', async () => {",
  "  try {",
  "    for (let i = 0; i < 60 && !(window.google && google.payments && google.payments.api); i++) await new Promise((r) => setTimeout(r, 500));",
  "    const client = new google.payments.api.PaymentsClient({ environment: 'TEST', merchantInfo: { merchantId: '12345678901234567890', merchantName: 'DuoPulse e2e' } });",
  "    const PAY = " + REQUEST + ";",
  "    const button = client.createButton({",
  "      buttonType: 'buy', buttonSizeMode: 'fill', buttonLocale: 'en',",
  "      onClick: () => {",
  // кнопка pay.js только зовёт onClick — поток покупки стартует ВЫЗОВОМ магазина
  // (loadPaymentData); без него окно стоит на /loading и само показывает ошибку
  "        log('button onClick'); window.__gpayStarted = true;",
  "        client.loadPaymentData(PAY).then((d) => log('loadPaymentData RESOLVE ' + JSON.stringify(d).slice(0, 400)), (e) => log('loadPaymentData REJECT ' + (e && e.statusCode) + ' ' + (e && e.statusMessage) + ' ' + JSON.stringify(e).slice(0, 400)));",
  "      },",
  "      allowedPaymentMethods: METHODS",
  "    });",
  "    document.getElementById('btn').appendChild(button);",
  "    log('button created');",
  "    window.__gpayReady = true;",
  "    const ready = await Promise.resolve(client.isReadyToPay({ apiVersion: 2, apiVersionMinor: 0, allowedPaymentMethods: METHODS })).catch((e) => ({ error: String(e) }));",
  "    window.__gpayReadyResult = ready;",
  "    log('isReadyToPay ' + JSON.stringify(ready));",
  "  } catch (e) { log('ERR ' + e); window.__gpayErr = String(e); }",
  "});",
  "</script></body></html>",
].join(NL);

const httpLog = [];
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  httpLog.push({ url: u.pathname + u.search, ua: req.headers["user-agent"] ?? null, ch: req.headers["sec-ch-ua"] ?? null });
  if (u.pathname === "/gpay.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return res.end(MERCHANT);
  }
  res.writeHead(404);
  res.end("no");
});

/** Наблюдатель в каждую цель: сообщения (кому/от кого), window.open. */
const OBS = [
  "(() => {",
  "  if (window.__dpObs) return;",
  "  const L = (window.__dpObs = { log: [], t0: Date.now() });",
  "  const cut = (d) => { try { return String(typeof d === 'string' ? d : JSON.stringify(d) ?? d).slice(0, 180); } catch (x) { return String(d).slice(0, 180); } };",
  "  const log = (m) => { if (L.log.length < 120) L.log.push(Date.now() - L.t0 + ' ' + m); };",
  "  const who = (w) => (w === window ? 'self' : w === window.opener ? 'opener' : w === window.parent ? 'parent' : w === window.top ? 'top' : 'other');",
  "  window.addEventListener('message', (e) => log('RECV<' + e.origin + '> from=' + who(e.source) + ' ports=' + e.ports.length + ' ' + cut(e.data)), true);",
  "  const pm = Window.prototype.postMessage;",
  "  Window.prototype.postMessage = function (msg, target) {",
  "    let to = String(target);",
  "    try { if (this !== window) to += '@' + who(this); } catch (x) {}",
  "    log('SEND>' + to + ' ' + cut(msg));",
  "    return pm.apply(this, arguments);",
  "  };",
  "  const oo = window.open;",
  "  window.open = function (u, n, f) { const r = oo.apply(this, arguments); log('OPEN ' + u + ' | ' + n + ' | ' + f + ' -> ' + (r ? 'win' : 'null')); return r; };",
  "  log('obs ' + location.href.slice(0, 90) + ' opener=' + !!window.opener + ' child=' + (window.parent !== window));",
  "})();",
].join(NL);
/** --edge-nopr: отнять у страницы путь «hosted» (PaymentRequest), чтобы Edge
 *  показал popup-поток — тот же, что в WebView2. */
const HIDE = EDGE_NO_PR
  ? "(() => { try { Object.defineProperty(window, 'PaymentRequest', { value: undefined, configurable: true, writable: true }); } catch (x) {} })();"
  : "";
const SCRIPT = OBS + HIDE;

const isPayWindow = (t) =>
  /pay\.google\.com\/gp\/p\/(loading|ui\/pay[/?#])/.test(String(t?.url ?? "")) || /accounts\.google\.com/.test(String(t?.url ?? ""));
const isSheet = (u) => /accounts\.google\.com/.test(u) || /pay\.google\.com\/gp\/p\/ui\/pay[/?#]/.test(u);
const isPayframe = (t) => t?.type === "iframe" && /payframe/.test(String(t?.url ?? ""));
const ERROR_RE = /OR_BIBED|A ap[aă]rut o eroare|Something went wrong/i;

const SNAP = [
  "JSON.stringify({",
  "  href: location.href.slice(0, 300), opener: !!window.opener, openerTop: !!window.opener && window.opener === window.opener.top,",
  "  name: window.name.slice(0, 48), inner: [innerWidth, innerHeight], outer: [outerWidth, outerHeight],",
  "  ua: navigator.userAgent, brands: (navigator.userAgentData?.brands || []).map((b) => b.brand).join(','),",
  "})",
].join(NL);
const stateExpr = (n) =>
  `JSON.stringify({ href: location.href.slice(0, 300), title: document.title.slice(0, 120), text: document.body ? document.body.innerText.slice(0, ${n}) : '' })`;

function cdp(url) {
  const ws = new WebSocket(url);
  let id = 0;
  let closed = false;
  const pending = new Map();
  const listeners = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
    } else if (m.method) {
      for (const l of listeners) {
        try {
          l(m);
        } catch (x) {
          /* диагностический слушатель не должен ронять стенд */
        }
      }
    }
  };
  const open = new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error("ws " + url));
  });
  open.catch(() => {});
  ws.onclose = () => {
    closed = true;
    for (const p of pending.values()) p.rej(new Error("cdp closed"));
    pending.clear();
  };
  const send = (method, params = {}, sessionId, ms = 15000) => {
    if (closed) return Promise.reject(new Error("cdp closed"));
    return open.then(
      () =>
        new Promise((res, rej) => {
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
          ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
        }),
    );
  };
  return { send, on: (l) => listeners.push(l), close: () => ws.close() };
}

/** Браузерный CDP: цели открываются в момент создания (setDiscoverTargets), в Edge
 *  новые страницы ещё и стоят на первой инструкции (auto-attach c
 *  waitForDebuggerOnStart) — наблюдатель и изъятие PaymentRequest встают раньше
 *  скриптов документа. Пейфрейм — OOPIF: discovery его не присылает, берём из
 *  /json/list. */
function makeTracer(browser) {
  const infos = new Map();
  const sessions = new Map();
  const owners = new Map();
  const reqUrls = new Map();
  const reqTypes = new Map();
  const diag = [];
  const net = [];
  const bodies = [];
  const jsErrors = [];
  const attaching = new Set();
  const tpSeen = new Set();
  const state = { armed: false, autoAttach: false };
  const isPayTarget = (id) => {
    const info = infos.get(id);
    return !!info && info.type === "page" && isPayWindow(info);
  };
  const roleOf = (info) => {
    const url = String(info?.url ?? "");
    if (info?.type === "page" && url.startsWith(MERCHANT_URL)) return "merchant";
    if (isPayframe(info)) return "payframe";
    if (info?.type === "page" && state.armed) return "candidate";
    return "other";
  };
  const where = (sessionId) => {
    const o = owners.get(sessionId);
    if (!o) return "?";
    return o.role === "candidate" ? (isPayTarget(o.id) ? "popup" : "cand") : o.role;
  };
  const note = (w, line) => {
    if (diag.length < 400) diag.push({ t: Date.now(), where: w, line: flat(line).slice(0, 260) });
  };
  const attach = (targetId) => {
    if (attaching.has(targetId) || sessions.has(targetId)) return;
    attaching.add(targetId);
    return browser
      .send("Target.attachToTarget", { targetId, flatten: true })
      .catch((e) => note("sys", "attach " + targetId.slice(0, 6) + ": " + e.message));
  };
  const onAttached = async ({ sessionId, targetInfo, waitingForDebugger }) => {
    const role = roleOf(targetInfo);
    infos.set(targetInfo.targetId, targetInfo);
    owners.set(sessionId, { id: targetInfo.targetId, role });
    sessions.set(targetInfo.targetId, sessionId);
    if (role === "other") {
      if (waitingForDebugger) await browser.send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {});
      return;
    }
    for (const d of ["Page", "Runtime", "Network", "Log"]) await browser.send(d + ".enable", {}, sessionId).catch(() => {});
    await browser.send("Page.addScriptToEvaluateOnNewDocument", { source: SCRIPT }, sessionId).catch(() => {});
    await browser.send("Runtime.evaluate", { expression: SCRIPT }, sessionId).catch(() => {});
    if (waitingForDebugger) await browser.send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {});
  };
  const onEvent = (sessionId, method, p) => {
    const w = where(sessionId);
    if (w === "?") return;
    if (method === "Runtime.consoleAPICalled") {
      const line = p.args.map((a) => a.value ?? a.description ?? "").join(" ");
      // шум dev-сборки: Tauri-IPC «missing field `cmd`» каждые полсекунды
      if (!line.includes("missing field `cmd`")) note(w, "console." + p.type + ": " + line);
    } else if (method === "Runtime.exceptionThrown")
      note(w, "EXC: " + String(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text ?? "").slice(0, 300));
    else if (method === "Log.entryAdded") {
      const text = String(p.entry.text);
      // Tracking Prevention (Edge/WebView2) — по строке на каждый запрос, считаем
      if (text.includes("Tracking Prevention")) {
        if (!tpSeen.has(w)) {
          tpSeen.add(w);
          note(w, "LOG " + p.entry.level + "/" + p.entry.source + ": Tracking Prevention blocked access to storage … (далее сосчитаны)");
        }
        return;
      }
      note(w, "LOG " + p.entry.level + "/" + p.entry.source + ": " + text + " " + String(p.entry.url ?? "").slice(0, 160));
    } else if (method === "Network.requestWillBeSent") {
      reqUrls.set(sessionId + "|" + p.requestId, p.request.url);
      reqTypes.set(sessionId + "|" + p.requestId, p.type);
      if (p.request.url.includes("jserror")) jsErrors.push({ sessionId, requestId: p.requestId, where: w });
    } else if (method === "Network.responseReceived") {
      if (net.length < 500) net.push({ where: w, status: p.response.status, mime: String(p.response.mimeType), type: String(p.type), url: p.response.url.slice(0, 400) });
      if (p.response.status >= 400 && !/favicon\.ico/.test(p.response.url)) note(w, "HTTP " + p.response.status + " " + p.response.url.slice(0, 200));
    } else if (method === "Network.loadingFailed")
      note(w, "NETFAIL " + p.errorText + " " + p.type + " " + String(p.blockedReason ?? "") + " " + String(reqUrls.get(sessionId + "|" + p.requestId) ?? "").slice(0, 220));
    else if (method === "Network.requestBlockedByClient") note(w, "BLOCKED " + String(reqUrls.get(sessionId + "|" + p.requestId) ?? "").slice(0, 220));
    else if (method === "Network.loadingFinished" && w === "popup" && ["Fetch", "XHR", "Document"].includes(reqTypes.get(sessionId + "|" + p.requestId))) {
      // тела ответов окна оплаты (документ, browserinfo, jserror) — разбор при падении
      const rid = p.requestId;
      const url = String(reqUrls.get(sessionId + "|" + rid) ?? "");
      browser
        .send("Network.getResponseBody", { requestId: rid }, sessionId)
        .then((r) => {
          if (bodies.length < 14) bodies.push({ url: url.slice(0, 300), body: String(r?.body ?? "").slice(0, 8000), b64: !!r?.base64Encoded });
        })
        .catch(() => {});
    }
  };
  browser.on((m) => {
    if (m.method === "Target.targetCreated" || m.method === "Target.targetInfoChanged") {
      const info = m.params.targetInfo;
      infos.set(info.targetId, info);
      attachIfWanted(info.targetId);
    } else if (m.method === "Target.attachedToTarget") onAttached(m.params).catch((e) => note("sys", "attached: " + e.message));
    else if (m.method === "Target.detachedFromTarget") {
      const o = owners.get(m.params.sessionId);
      if (o) {
        sessions.delete(o.id);
        owners.delete(m.params.sessionId);
      }
    } else if (m.sessionId) onEvent(m.sessionId, m.method, m.params);
  });
  const attachIfWanted = (targetId) => {
    if (state.autoAttach) return; // страницы цепляет auto-attach (иначе каждая цель — двумя сессиями)
    if (sessions.has(targetId) || attaching.has(targetId)) return;
    if (roleOf(infos.get(targetId)) !== "other") attach(targetId);
  };
  const sessionOfRole = (role) => {
    for (const [id, s] of sessions) if (roleOf(infos.get(id)) === role) return s;
    return null;
  };
  const popupSession = () => {
    for (const [id, s] of sessions) if (isPayTarget(id)) return s;
    return null;
  };
  return { infos, sessions, owners, diag, net, bodies, jsErrors, state, isPayTarget, where, roleOf, attach, attachIfWanted, sessionOfRole, popupSession };
}

const STALE_EDGE_PS = `Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -match 'dp322-live-' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
/** только свои: headless-Edge стенда узнаём по временному профилю dp322-live-*,
 *  обычный Edge пользователя команда не трогает */
const killStaleEdge = () => run("powershell", ["-NoProfile", "-Command", STALE_EDGE_PS]).catch(() => {});
const freePort = () =>
  new Promise((res, rej) => {
    const s = net.createServer();
    s.once("error", rej);
    s.listen(0, "127.0.0.1", () => {
      const port = s.address().port;
      s.close(() => res(port));
    });
  });
const killTree = async (pid) => {
  try {
    await run("taskkill", ["/PID", String(pid), "/T", "/F"]);
  } catch {
    /* уже мёртв — ок */
  }
};
const nodePids = async () =>
  (await run("powershell", [
    "-NoProfile",
    "-Command",
    `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'vite' } | ForEach-Object { "$($_.ProcessId)" }`,
  ]).catch(() => ""))
    .split(/\r?\n/)
    .filter(Boolean);

/** Снимок всего экрана (физические пиксели) с окном приложения на переднем
 *  плане: лист оплаты после клика виден только на экране; паттерн bm-hover —
 *  DPI-aware CopyFromScreen, ALT-трюк для SetForegroundWindow. */
const deskShot = (file, exe) =>
  run("powershell", [
    "-NoProfile",
    "-WindowStyle",
    "Hidden",
    "-Command",
    [
      "Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing;",
      'Add-Type @"',
      "using System; using System.Runtime.InteropServices;",
      'public class Win32 { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e); }',
      '"@',
      "[Win32]::SetProcessDPIAware() | Out-Null",
      `$p = Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -eq '${exe}' } | Select-Object -First 1`,
      "if ($p) { $g = Get-Process -Id $p.ProcessId; [Win32]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [Win32]::SetForegroundWindow($g.MainWindowHandle) | Out-Null; [Win32]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero); Start-Sleep -Milliseconds 700 }",
      "$s = [System.Windows.Forms.SystemInformation]::VirtualScreen",
      "$b = New-Object System.Drawing.Bitmap($s.Width, $s.Height)",
      "$g = [System.Drawing.Graphics]::FromImage($b)",
      "$g.CopyFromScreen($s.Left, $s.Top, 0, 0, $b.Size)",
      `$b.Save("${file.replaceAll(String.fromCharCode(92), "/")}", [System.Drawing.Imaging.ImageFormat]::Png)`,
    ].join(NL),
  ]).catch(() => {});

let app = null;
let tmp = null;
let browser = null;
let viteBefore = [];
let appErr = "";
let exitCode = 1;
let deskDone = Promise.resolve();
const report = { started: new Date().toISOString(), mode: EDGE_MODE ? (EDGE_NO_PR ? "edge-nopr" : "edge") : "duopulse", tag: TAG, exe: EXE };

try {
  await new Promise((res) => server.listen(HTTP_PORT, "127.0.0.1", res));
  if (!CDP_PORT) CDP_PORT = await freePort();
  if (EDGE_MODE) await killStaleEdge();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dp322-live-"));
  fs.mkdirSync(path.join(tmp, "local"), { recursive: true });
  if (EDGE_MODE) {
    if (!fs.existsSync(EDGE)) throw new Error(`Edge не найден: ${EDGE}`);
    console.log(`Edge headless [${TAG}] noPR=${EDGE_NO_PR} cdp=${CDP_PORT}`);
    app = spawn(
      EDGE,
      ["--headless=new", `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${path.join(tmp, "profile")}`, "--window-size=1200,800", "--no-first-run", "--no-default-browser-check", MERCHANT_URL],
      { stdio: "ignore" },
    );
  } else {
    if (!EXE || !fs.existsSync(EXE)) throw new Error("укажите путь к duopulse.exe первым аргументом");
    console.log(`exe: ${EXE} [${TAG}]`);
    viteBefore = await nodePids(); // чужие vite (другие сеансы) не трогаем
    const needsVite = EXE.replaceAll(String.fromCharCode(92), "/").includes("/target/debug/");
    if (needsVite) {
      spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore", windowsHide: true });
      // vite 6 слушает [::1]:5173 — «localhost», не 127.0.0.1
      const viteUp = await waitFor(() => fetch("http://localhost:5173/").then((r) => r.ok), 120000, 500);
      if (!viteUp) throw new Error("vite dev не поднялся на 5173");
    }
    app = spawn(EXE, [], {
      stdio: ["ignore", "ignore", "pipe"],
      env: {
        ...process.env,
        APPDATA: tmp,
        LOCALAPPDATA: path.join(tmp, "local"),
        WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
        DUOPULSE_START_URL: MERCHANT_URL,
        DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
        DUOPULSE_CDP_PORT: String(CDP_PORT),
      },
    });
    app.stderr.on("data", (d) => (appErr += String(d)));
  }
  const version = await waitFor(() => fetch(`http://127.0.0.1:${CDP_PORT}/json/version`).then((r) => r.json()), 90000, 400);
  const list0 = version?.webSocketDebuggerUrl
    ? []
    : await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).then((r) => r.json());
  const browserUrl = version?.webSocketDebuggerUrl ?? list0.find((t) => t.type === "page")?.webSocketDebuggerUrl;
  if (!browserUrl) throw new Error(`CDP-эндпоинт браузера недоступен; stderr: ${appErr.slice(-300)}`);
  browser = cdp(browserUrl);
  const tracer = makeTracer(browser);
  await browser.send("Target.setDiscoverTargets", { discover: true });
  // Edge: новые цели (окно оплаты) стоят на первой инструкции, пока в них не встанет
  // сниппет — иначе /gp/p/loading стартует без изъятия PaymentRequest
  tracer.state.autoAttach = EDGE_MODE && !!(await browser.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }).catch(() => null));
  // цели, существовавшие до подписки, discovery повторно не присылает
  const known = await browser.send("Target.getTargets").catch(() => ({ targetInfos: [] }));
  for (const info of known.targetInfos ?? []) {
    tracer.infos.set(info.targetId, info);
    tracer.attachIfWanted(info.targetId);
  }
  const evalIn = async (sessionId, expr) => {
    try {
      const r = await browser.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
      if (r?.exceptionDetails) return "EXC: " + String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "?").slice(0, 300);
      return r?.result?.value;
    } catch (e) {
      return "ERR " + e.message;
    }
  };
  const shot = (sessionId) =>
    browser.send("Page.captureScreenshot", { format: "png" }, sessionId).then((r) => r?.data ?? null).catch(() => null);
  const isReady = (v) => v === "ready" || String(v).startsWith("err:");
  const readyExpr = "window.__gpayReady === true ? 'ready' : typeof window.__gpayErr === 'string' ? 'err:' + window.__gpayErr : 'no'";

  // страница-«магазин» + её пейфрейм (OOPIF из /json/list)
  const merchantSession = await waitFor(() => tracer.sessionOfRole("merchant"), 90000, 300);
  if (!merchantSession) throw new Error("страница «магазина» не найдена в целях CDP");
  // изъятие PaymentRequest действует только на старте документа — перезагружаем
  if (EDGE_NO_PR) {
    await browser.send("Page.reload", { ignoreCache: true }, merchantSession);
    await sleep(1500);
  }
  const ready = await waitFor(() => evalIn(merchantSession, readyExpr).then((v) => (isReady(v) ? v : null)), 90000, 400);
  if (!ready || String(ready).startsWith("err:")) throw new Error(`кнопка Google Pay не поднялась: ${ready}`);
  await waitFor(() => evalIn(merchantSession, "window.__gpayReadyResult !== undefined ? 'y' : 'n'").then((v) => v === "y"), 20000, 300);
  const payframeS = await waitFor(
    async () => {
      const list = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`).then((r) => r.json()).catch(() => []);
      for (const t of list) {
        if (!isPayframe(t) || tracer.sessions.has(t.id)) continue;
        tracer.infos.set(t.id, { targetId: t.id, type: t.type, url: t.url });
        tracer.attach(t.id);
      }
      await sleep(300);
      return tracer.sessionOfRole("payframe");
    },
    15000,
    500,
  );
  const readyResult = await evalIn(merchantSession, "JSON.stringify(window.__gpayReadyResult ?? null)");
  const rect = await evalIn(
    merchantSession,
    "(() => { const host = document.getElementById('btn'); const el = host.querySelector('iframe') || host.firstElementChild || host; const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, r.width, r.height, el.tagName]; })()",
  );
  console.log(
    "магазин:",
    ready,
    "| isReadyToPay:",
    readyResult,
    "| PaymentRequest магазин/пейфрейм:",
    await evalIn(merchantSession, "typeof window.PaymentRequest"),
    "/",
    payframeS ? await evalIn(payframeS, "typeof window.PaymentRequest") : "?",
    "| log:",
    await evalIn(merchantSession, "JSON.stringify(window.__gpayLog ?? [])"),
  );
  if (!EDGE_MODE)
    check(
      "1. кнопка Google Pay TEST отрисована (pay.js загрузился, isReadyToPay отвечено)",
      Array.isArray(rect) && rect[2] > 20 && readyResult !== null,
      `isReadyToPay=${readyResult} кнопка=${JSON.stringify(rect)}`,
    );
  if (!Array.isArray(rect)) throw new Error("кнопка не найдена");

  // кнопка — настоящая мышь (жест); с этого момента новые page-цели — кандидаты в окно оплаты
  tracer.state.armed = true;
  const tClick = Date.now();
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await browser.send("Input.dispatchMouseEvent", { type, x: rect[0], y: rect[1], button: "left", clickCount: 1 }, merchantSession);
  }
  if (!EDGE_MODE) {
    // экран через 4 с и 12 с: лист оплаты — окно приложения, CDP его не видит
    deskDone = (async () => {
      await sleep(4000);
      await deskShot(SHOT_DESK[0], path.resolve(EXE));
      await sleep(8000);
      await deskShot(SHOT_DESK[1], path.resolve(EXE));
    })();
    deskDone.catch(() => {});
  }

  // фаза A: окно оплаты появилось и ушло с экрана загрузки (до 45 с)
  let url = "";
  let title = "";
  let text = "";
  let snapLoad = null;
  let tPopup = 0;
  let tError = 0;
  let progressed = false;
  const tPopupAt = Date.now();
  for (let i = 0; i < 225 && !progressed; i++) {
    await sleep(200);
    const ps = tracer.popupSession();
    if (!ps) continue;
    if (!tPopup) {
      tPopup = Date.now();
      snapLoad = parse(await evalIn(ps, SNAP));
    }
    const o = parse(await evalIn(ps, stateExpr(1500)));
    if (!o) continue; // навигация — контекст меняется
    ({ href: url, title, text } = o);
    progressed = isSheet(url);
    if (!tError && ERROR_RE.test(text)) tError = Date.now();
    if (tError && Date.now() - tError > 4000) break;
  }
  // фаза B: финальная страница отрисовалась (до 15 с; текст ≥ 40 знаков, адрес стабилен)
  let tProgress = progressed ? Date.now() : 0;
  let stableUrl = "";
  let stableSince = 0;
  for (let i = 0; i < 38; i++) {
    await sleep(400);
    const ps = tracer.popupSession();
    if (!ps) break;
    const o = parse(await evalIn(ps, stateExpr(2500)));
    if (!o) continue;
    ({ href: url, title, text } = o);
    if (!tError && ERROR_RE.test(text)) tError = Date.now();
    if (!tProgress && isSheet(url)) tProgress = Date.now();
    if (url === stableUrl) {
      if (flat(text).length >= 40 && Date.now() - stableSince > 1200) break;
    } else {
      stableUrl = url;
      stableSince = Date.now();
    }
    if (tError && Date.now() - tError > 4000) break;
  }
  progressed = progressed || isSheet(url);
  const psEnd = tracer.popupSession();
  let snapEnd = null;
  if (psEnd) {
    snapEnd = parse(await evalIn(psEnd, SNAP));
    const shotPopup = await shot(psEnd);
    if (shotPopup) fs.writeFileSync(SHOT_POPUP, Buffer.from(shotPopup, "base64"));
  }
  const merchantLog = await evalIn(merchantSession, "JSON.stringify(window.__gpayLog ?? [])");
  const openCalls = await evalIn(merchantSession, "JSON.stringify(window.__openCalls ?? [])");
  const started = await evalIn(merchantSession, "window.__gpayStarted === true");
  console.log("window.open страницы:", String(openCalls).slice(0, 500));
  console.log(
    "окно оплаты:",
    url.slice(0, 200),
    "|",
    title,
    `| появилось через ${tPopup ? tPopup - tClick : "?"} мс, лист через ${tProgress ? tProgress - tPopupAt : "?"} мс${tError ? `, ошибка через ${tError - tPopupAt} мс` : ""}`,
  );
  console.log("снимок окна при появлении:", JSON.stringify(snapLoad));
  console.log("снимок окна в конце:", JSON.stringify(snapEnd));
  console.log("текст окна:", flat(text).slice(0, 300));

  // jserror-отчёты самой страницы оплаты (для разбора падений)
  const jserror = [];
  for (const je of tracer.jsErrors.slice(0, 3)) {
    const body = await browser.send("Network.getRequestPostData", { requestId: je.requestId }, je.sessionId).then((r) => r?.postData ?? null).catch(() => null);
    const dec = (s) => {
      try {
        return decodeURIComponent(String(s).split("+").join(" "));
      } catch (x) {
        return String(s);
      }
    };
    const kv = (k) => {
      const m = new RegExp("[?&]" + k + "=([^&]*)").exec(String(body));
      return m ? dec(m[1]) : "";
    };
    jserror.push({ where: je.where, error: kv("error").slice(0, 1500), trace: kv("trace").slice(0, 2500) });
  }
  for (const row of jserror) console.log(`jserror[${row.where}] ${row.error} | ${row.trace.slice(0, 300)}`);

  // трассировка: сообщения всех целей + консоль/сеть, общей шкалой времени
  const timeline = [...tracer.diag];
  for (const [id, s] of tracer.sessions) {
    const raw = await evalIn(s, "window.__dpObs ? JSON.stringify({ t0: window.__dpObs.t0, log: window.__dpObs.log.slice(0, 80) }) : null");
    const o = parse(raw);
    for (const line of o?.log ?? []) timeline.push({ t: o.t0 + Number(line.slice(0, line.indexOf(" "))), where: tracer.where(s), line: line.slice(line.indexOf(" ") + 1) });
  }
  timeline.sort((a, b) => a.t - b.t);
  const t0 = Math.min(...timeline.map((e) => e.t), tClick);
  for (const e of timeline.slice(0, 45)) console.log(`  +${String(e.t - t0).padStart(6)} [${e.where}] ${e.line.slice(0, 240)}`);
  const modes = [...new Set(timeline.filter((e) => /buyFlowActivityMode/.test(e.line)).map((e) => (/buyFlowActivityMode":(\d+)/.exec(e.line) || [])[1]).filter(Boolean))];
  console.log("buyFlowActivityMode пейфрейма:", modes.join(",") || "?");

  await deskDone;
  report.openCalls = openCalls;
  report.snapLoad = snapLoad;
  report.snapEnd = snapEnd;
  report.popup = { url, title, text, tPopupMs: tPopup ? tPopup - tClick : null, tProgressMs: tProgress ? tProgress - tPopupAt : null, tErrorMs: tError ? tError - tPopupAt : null };
  report.merchantLog = merchantLog;
  report.modes = modes;
  report.jserror = jserror;
  report.timeline = timeline.slice(0, 300).map((e) => ({ ms: e.t - t0, where: e.where, line: e.line }));
  report.net = tracer.net;
  report.bodies = tracer.bodies;

  if (EDGE_MODE) {
    exitCode = 0;
  } else {
    const failed = ERROR_RE.test(text);
    const win = snapEnd ?? snapLoad;
    const popupWindow = !!win && win.opener === true && /^gp-js-popup-/.test(String(win.name)) && win.inner?.[0] > 0 && win.outer?.[0] < 1400 && win.inner?.[0] < 1300;
    check(
      "2. pay.js предоткрыл экран загрузки /gp/p/loading с фичами окна (window.open width/height)",
      /pay\.google\.com\/gp\/p\/loading/.test(String(openCalls)) && /width=600,height=600/.test(String(openCalls)),
      String(openCalls).slice(0, 260),
    );
    check("3. магазин вызвал loadPaymentData — поток покупки стартовал (кнопка pay.js только зовёт onClick)", started === true, String(merchantLog).slice(-260));
    check("4. окно оплаты — popup-ОКНО (не полноразмерная вкладка), с window.opener и именем gp-js-popup-*", popupWindow, JSON.stringify(win));
    check("5. окно ушло с /gp/p/loading на лист оплаты (/gp/p/ui/pay) или вход в Google (accounts.google.com)", isSheet(url), url.slice(0, 160));
    check(
      "6. финальная страница окна отрисовалась (≥ 40 знаков) и без маркеров ошибки (OR_BIBED / eroare / Something went wrong)",
      !failed && flat(text).length >= 40,
      failed ? flat(text).slice(0, 300) : `${flat(text).length} знаков`,
    );
    check("7. после перехода окно сохранило связь с открывшей страницей (window.opener)", snapEnd?.opener === true, JSON.stringify({ opener: snapEnd?.opener, openerTop: snapEnd?.openerTop }));
    check("8. журнал магазина без ошибки buy-flow (loadPaymentData не отклонён) за время наблюдения", !/loadPaymentData REJECT|ERR /.test(String(merchantLog)), String(merchantLog).slice(-200));
    const exc = timeline.filter((e) => e.where === "popup" && /^EXC:/.test(e.line));
    check("9. консоль окна оплаты без необработанных исключений", exc.length === 0, exc.map((e) => e.line.slice(0, 160)).join(" | "));
    exitCode = results.every((r) => r.ok) ? 0 : 1;
  }
} catch (e) {
  if (EDGE_MODE) console.log("REF ERR", String(e?.message || e));
  else check("стенд завершился аварийно", false, String(e?.message || e));
} finally {
  if (browser) {
    if (EDGE_MODE) await browser.send("Browser.close", {}, undefined, 4000).catch(() => {});
    browser.close();
  }
  if (app?.pid) await killTree(app.pid);
  if (EDGE_MODE) await killStaleEdge();
  else for (const pid of await nodePids()) if (!viteBefore.includes(pid)) await killTree(pid).catch(() => {});
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* webview2 держит файлы профиля — временный каталог останется в %TEMP% */
  }
  server.close();
  report.finished = new Date().toISOString();
  report.results = results;
  report.httpLog = httpLog;
  report.appErr = appErr;
  report.screenshots = EDGE_MODE ? [] : [SHOT_POPUP, ...SHOT_DESK];
  if (!EDGE_MODE) fs.writeFileSync(LAST_RUN, JSON.stringify(report, null, 1));
  console.log(`${results.filter((r) => r.ok).length}/${results.length} — ${EDGE_MODE ? `референс ${report.mode}` : LAST_RUN}`);
  process.exit(exitCode);
}

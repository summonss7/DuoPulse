// E2E-живая проверка duopulse-322 «Google Pay: окно оплаты не загрузилось,
// OR_BIBED_15» на НАСТОЯЩЕЙ кнопке Google Pay (TEST-окружение, публичный
// тестовый merchantId из документации Google Pay API). Локальная страница-
// «магазин» на http://localhost грузит pay.js, ставит кнопку и логирует вызовы
// window.open (адрес, имя, фичи — видно, чем Google Pay открывает окно оплаты:
// «width=600,height=600,menubar=no,toolbar=no,scrollbars=no»).
// Стенд кликает кнопку настоящей мышью (CDP Input — жест), снимает кадр
// «магазина», ловит окно оплаты (цель pay.google.com/gp/p/loading|ui/pay или
// accounts.google.com) и собирает текст, снимок окна (opener, имя, размер),
// ресурсы (status), консоль и трассировку сообщений окно ↔ пейфрейм ↔ магазин
// (наблюдатель ставится в каждую цель в момент её создания через браузерный
// CDP: Target.setDiscoverTargets + attach): на коде до фикса окно открывалось
// вкладкой без opener — Google Pay отвечал «A apărut o eroare …»; после фикса —
// popup-окно с opener.
//
// Диагноз по ходу карточки: pay.js выбирает поток по наличию window.PaymentRequest
// (Yi/Zi: нет API → mode 2 = устаревший popup-поток /gp/p/loading; есть →
// «hosted»/payment handler: пейфрейм сам становится листом оплаты). В WebView2
// PaymentRequest нет, а popup-поток у Google в Chromium падает сам (Edge с
// отнятым PaymentRequest — та же ошибка через ~5,6 с; окно не получает ни одного
// сообщения от пейфрейма).
//
// Запуск:  node e2e/popups/google-pay-live.mjs <путь-к-duopulse.exe> [метка]
//          DP322_LISTS=" " — прогон с пустым набором списков адблока (A/B).
//          DP322_PR=1 — опыт: странице (и пейфрейму) подсунут PaymentRequest-шим
//          с canMakePayment → true; смотрим, пойдёт ли hosted-поток в WebView2.
// Референс: node e2e/popups/google-pay-live.mjs --edge [метка] — та же
//          страница в настоящем Edge (headless, временный профиль); DP322_EDGE_KEEPPR=1
//          — не трогать PaymentRequest (рабочий hosted-поток Edge), иначе страница
//          его лишается (DP322_EDGE_VARIANT=2 — ещё и serviceWorker) и показывает
//          падающий popup-протокол для сверки. Печать только на консоль.
// Результат: e2e/popups/google-pay-live-last-run.json (gitignore, рантайм;
// только режим DuoPulse); скриншоты — %TEMP%/duopulse-322-gpay-<метка>-
// merchant.png и …-popup.png.
// Живой Google Pay: состав и язык страниц зависят от сессии/региона — проверки
// по маркерам ошибки (OR_BIBED_15, «eroare») и по механике (окно/вкладка,
// opener, уход с /loading), не по тексту листа оплаты.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EDGE_MODE = process.argv[2] === "--edge";
const EXE = EDGE_MODE ? null : process.argv[2];
const TAG = process.argv[3] || (EDGE_MODE ? "edge" : "run");
const CDP_PORT = Number(process.env.CDP_PORT || 9278);
const HTTP_PORT = Number(process.env.E2E_322_LIVE_PORT || 8968);
const EDGE = process.env.DP322_EDGE || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const LAST_RUN = path.join(ROOT, "e2e", "popups", "google-pay-live-last-run.json");
const SHOT_MERCHANT = path.join(os.tmpdir(), `duopulse-322-gpay-${TAG}-merchant.png`);
const SHOT_POPUP = path.join(os.tmpdir(), `duopulse-322-gpay-${TAG}-popup.png`);
const MERCHANT_URL = `http://localhost:${HTTP_PORT}/gpay.html`;
const PAY_JS = "https://pay.google.com/gp/p/js/pay.js";
const NL = String.fromCharCode(10);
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
    const v = await Promise.resolve(fn()).catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > ms) return null;
    await sleep(stepMs);
  }
};
const flat = (s) => String(s ?? "").split(/\s+/).join(" ").trim();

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
  "window.__gpayLog = []; window.__openCalls = []; window.__w = null;",
  "const log = (m) => { window.__gpayLog.push(String(m)); document.getElementById('log').textContent += m + String.fromCharCode(10); };",
  "const nativeOpen = window.open;",
  "window.open = function (url, name, features) {",
  "  window.__openCalls.push({ url: String(url), name: String(name), features: String(features) });",
  "  log('window.open ' + url + ' | ' + name + ' | ' + features);",
  "  const ret = nativeOpen.apply(this, arguments); window.__w = ret; return ret;",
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
  "    const button = client.createButton({",
  "      buttonType: 'buy', buttonSizeMode: 'fill', buttonLocale: 'en',",
  "      onClick: () => log('button onClick'),",
  "      allowedPaymentMethods: METHODS, paymentDataRequest: " + REQUEST + ",",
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

/** Наблюдатель в каждую цель: сообщения (кому/от кого/начало данных), window.open. */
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
/** Режим Edge: отнять у страницы путь «hosted» (PaymentRequest), чтобы Google Pay
 *  показал popup-протокол — тот же, что в WebView2. */
const HIDE =
  EDGE_MODE && !process.env.DP322_EDGE_KEEPPR
    ? [
        "(() => {",
        "  try { Object.defineProperty(window, 'PaymentRequest', { value: undefined, configurable: true, writable: true }); } catch (x) {}",
        process.env.DP322_EDGE_VARIANT === "2"
          ? "  try { Object.defineProperty(Navigator.prototype, 'serviceWorker', { get: () => undefined, configurable: true }); } catch (x) {}"
          : "  ",
        "})();",
      ].join(NL)
    : "";
/** Опыт DP322_PR: в WebView2 PaymentRequest нет — даём странице API-шим, чей
 *  canMakePayment отвечает «да»: pay.js обязан выбрать hosted-поток. */
const PR =
  !EDGE_MODE && process.env.DP322_PR === "1"
    ? [
        "(() => {",
        "  if (window.PaymentRequest) return;",
        "  const log = (m) => { (window.__prLog = window.__prLog || []).push(String(m)); };",
        "  class PaymentRequest {",
        "    constructor(methodData, details, options) {",
        "      if (!Array.isArray(methodData) || !methodData.length) throw new TypeError('methodData must be a non-empty list');",
        "      this.id = 'pr-' + Math.random().toString(36).slice(2);",
        "      log('new ' + JSON.stringify(methodData).slice(0, 160));",
        "    }",
        "    canMakePayment() { log('canMakePayment'); return Promise.resolve(true); }",
        "    show() { log('show'); return new Promise(() => {}); }",
        "    abort() { log('abort'); }",
        "    canEnroll() { return Promise.resolve(false); }",
        "  }",
        "  Object.defineProperty(window, 'PaymentRequest', { value: PaymentRequest, configurable: true, writable: true });",
        "})();",
      ].join(NL)
    : "";
const SCRIPT = OBS + HIDE + PR;

const isPayWindow = (t) =>
  /pay\.google\.com\/gp\/p\/(loading|ui\/pay[/?])/.test(String(t?.url ?? "")) || /accounts\.google\.com/.test(String(t?.url ?? ""));
const isPayframe = (t) => t?.type === "iframe" && /payframe/.test(String(t?.url ?? ""));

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

/** Браузерный CDP: цели открываются в момент создания (setDiscoverTargets),
 *  attach — сессия цели. После клика (armed) каждая новая page-цель —
 *  кандидат в окно оплаты: наблюдатель ставится раньше ответа документа.
 *  Пейфрейм — OOPIF: discovery его не присылает, берём из /json/list. */
function makeTracer(browser) {
  const infos = new Map();
  const sessions = new Map();
  const owners = new Map();
  const reqUrls = new Map();
  const hosts = new Map();
  const diag = [];
  const attaching = new Set();
  const tpSeen = new Set();
  const jsErrors = [];
  const state = { armed: false };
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
      note(w, "EXC: " + String(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text ?? ""));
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
      if (p.request.url.includes("jserror")) jsErrors.push({ sessionId, requestId: p.requestId });
    }
    else if (method === "Network.responseReceived") {
      try {
        const host = new URL(p.response.url).host;
        const row = hosts.get(host) ?? { n: 0, bad: 0 };
        hosts.set(host, row);
        row.n++;
        if (p.response.status >= 400) {
          row.bad++;
          note(w, "HTTP " + p.response.status + " " + p.response.url.slice(0, 200));
        }
      } catch (x) {
        /* data:- и прочие без host */
      }
    } else if (method === "Network.loadingFailed")
      note(
        w,
        "NETFAIL " + p.errorText + " " + p.type + " " + String(p.blockedReason ?? "") + " " + String(reqUrls.get(sessionId + "|" + p.requestId) ?? "").slice(0, 220),
      );
    else if (method === "Network.requestBlockedByClient")
      note(w, "BLOCKED " + String(reqUrls.get(sessionId + "|" + p.requestId) ?? "").slice(0, 220));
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
    if (sessions.has(targetId) || attaching.has(targetId)) return;
    if (roleOf(infos.get(targetId)) !== "other") attach(targetId);
  };
  const sessionOfRole = (role) => {
    for (const [id, s] of sessions) if (roleOf(infos.get(id)) === role) return s;
    return null;
  };
  return { infos, sessions, owners, diag, hosts, state, isPayTarget, where, roleOf, attach, attachIfWanted, sessionOfRole, jsErrors };
}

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

let app = null;
let tmp = null;
let browser = null;
let viteBefore = [];
let appErr = "";
let exitCode = 1;
const report = { started: new Date().toISOString(), mode: EDGE_MODE ? "edge" : "duopulse", tag: TAG };

try {
  await new Promise((res) => server.listen(HTTP_PORT, "127.0.0.1", res));
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dp322-live-"));
  fs.mkdirSync(path.join(tmp, "local"), { recursive: true });
  if (EDGE_MODE) {
    if (!fs.existsSync(EDGE)) throw new Error(`Edge не найден: ${EDGE}`);
    console.log(`Edge headless [${TAG}] keepPR=${!!process.env.DP322_EDGE_KEEPPR} variant=${process.env.DP322_EDGE_VARIANT || 1}`);
    app = spawn(
      EDGE,
      [
        "--headless=new",
        `--remote-debugging-port=${CDP_PORT}`,
        `--user-data-dir=${path.join(tmp, "profile")}`,
        "--window-size=1200,800",
        "--no-first-run",
        "--no-default-browser-check",
        MERCHANT_URL,
      ],
      { stdio: "ignore" },
    );
  } else {
    if (!EXE || !fs.existsSync(EXE)) throw new Error("укажите путь к duopulse.exe первым аргументом");
    console.log(`exe: ${EXE} [${TAG}] lists=${process.env.DP322_LISTS === undefined ? "default" : JSON.stringify(process.env.DP322_LISTS)} PR=${!!PR}`);
    viteBefore = await nodePids(); // чужие vite (другие сеансы) не трогаем
    const needsVite = EXE.replaceAll(String.fromCharCode(92), "/").includes("/target/debug/");
    if (needsVite) {
      spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore" });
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
        ...(process.env.DP322_LISTS !== undefined ? { DUOPULSE_ADBLOCK_LISTS: process.env.DP322_LISTS } : {}),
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
  const iframeExpr =
    "JSON.stringify(Array.from(document.querySelectorAll('iframe')).map((f) => [String(f.src).slice(0, 110), f.clientWidth, f.clientHeight]))";

  // страница-«магазин» + её пейфрейм (OOPIF из /json/list)
  const merchantSession = await waitFor(() => tracer.sessionOfRole("merchant"), 90000, 300);
  if (!merchantSession) throw new Error("страница «магазина» не найдена в целях CDP");
  // шим/изъятие PaymentRequest действует только на старте документа — перезагружаем
  if (EDGE_MODE || PR) {
    await browser.send("Page.reload", { ignoreCache: true }, merchantSession);
    await sleep(1500);
  }
  let ready = await waitFor(() => evalIn(merchantSession, readyExpr).then((v) => (isReady(v) ? v : null)), 90000, 400);
  if (!ready || String(ready).startsWith("err:")) throw new Error(`кнопка Google Pay не поднялась: ${ready}`);
  await waitFor(() => evalIn(merchantSession, "window.__gpayReadyResult !== undefined ? 'y' : 'n'").then((v) => v === "y"), 20000, 300);
  let payframeS = await waitFor(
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
  console.log("магазин:", ready, "| isReadyToPay:", readyResult, "| log:", await evalIn(merchantSession, "JSON.stringify(window.__gpayLog ?? [])"));
  console.log(
    "пейфрейм-сессия:",
    !!payframeS,
    "| PaymentRequest магазин/пейфрейм:",
    await evalIn(merchantSession, "typeof window.PaymentRequest") + " / " + (payframeS ? await evalIn(payframeS, "typeof window.PaymentRequest") : "?"),
    "| фреймы:",
    await evalIn(merchantSession, iframeExpr),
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
  const popupSession = () => {
    for (const [id, s] of tracer.sessions) if (tracer.isPayTarget(id)) return s;
    return null;
  };
  const popupS = await waitFor(popupSession, PR ? 6000 : 45000, 100);
  const openCalls = await evalIn(merchantSession, "JSON.stringify(window.__openCalls ?? [])");
  console.log("window.open страницы:", String(openCalls).slice(0, 400));
  if (!EDGE_MODE)
    check("2. Google Pay вызвал window.open с фичами окна (адрес/имя/фичи в отчёте)", /width=|height=/.test(String(openCalls)), String(openCalls).slice(0, 260));
  report.openCalls = openCalls;

  let url = "";
  let title = "";
  let text = "";
  let snap = null;
  let tError = 0;
  let progressed = false;
  let payframeState = null;
  const tPopup = Date.now();
  const stateExpr = (n) =>
    `JSON.stringify({ href: location.href.slice(0, 300), title: document.title.slice(0, 120), text: document.body ? document.body.innerText.slice(0, ${n}) : '', inner: [innerWidth, innerHeight] })`;
  if (PR) {
    // опыт hosted-потока: следим за пейфреймом (он сам должен стать листом оплаты)
    for (let i = 0; i < 50 && payframeS; i++) {
      await sleep(500);
      const st = await evalIn(payframeS, stateExpr(500));
      let o = null;
      try {
        o = JSON.parse(st);
      } catch (x) {
        o = null; // навигация — контекст меняется
      }
      if (!o) continue;
      payframeState = o;
      progressed = /accounts\.google\.com/.test(o.href) || /ui\/pay[/?]/.test(o.href);
      if (progressed) break;
      if (!tError && /OR_BIBED|eroare|Something went wrong/i.test(o.text)) tError = Date.now();
      if (tError && Date.now() - tError > 3000) break;
    }
    url = payframeState?.href ?? "";
    title = payframeState?.title ?? "";
    text = payframeState?.text ?? "";
    console.log("пейфрейм:", JSON.stringify(payframeState).slice(0, 900));
    console.log("фреймы магазина после клика:", await evalIn(merchantSession, iframeExpr));
    console.log("журнал PaymentRequest-шима (магазин):", await evalIn(merchantSession, "JSON.stringify(window.__prLog ?? null)"));
    console.log("журнал PaymentRequest-шима (пейфрейм):", payframeS ? await evalIn(payframeS, "JSON.stringify(window.__prLog ?? null)") : "нет сессии");
    const shotMerchant = await shot(merchantSession);
    if (shotMerchant) fs.writeFileSync(SHOT_MERCHANT, Buffer.from(shotMerchant, "base64"));
  }
  if (popupS) {
    // дать странице оплаты пройти «loading» и ответить
    for (let i = 0; i < 125; i++) {
      await sleep(200);
      const st = await evalIn(popupS, stateExpr(1500));
      let o = null;
      try {
        o = JSON.parse(st);
      } catch (x) {
        o = null; // навигация — контекст меняется
      }
      if (!o) continue;
      ({ href: url, title, text } = o);
      progressed = /accounts\.google\.com/.test(url) || /ui\/pay[/?]/.test(url);
      if (progressed) break;
      if (!tError && /OR_BIBED|eroare|Something went wrong/i.test(text)) tError = Date.now();
      if (tError && Date.now() - tError > 4000) break;
    }
    snap = await evalIn(
      popupS,
      [
        "JSON.stringify({",
        "  href: location.href.slice(0, 200), opener: !!window.opener, openerTop: !!window.opener && window.opener === window.opener.top,",
        "  openerFrames: window.opener ? window.opener.length : -1, name: window.name.slice(0, 40),",
        "  inner: [innerWidth, innerHeight], outer: [outerWidth, outerHeight],",
        "  ua: navigator.userAgent, brands: (navigator.userAgentData?.brands || []).map((b) => b.brand).join(','),",
        "  chromeKeys: Object.keys(window.chrome || {}),",
        "  res: performance.getEntriesByType('resource').map((e) => [String(e.name).slice(0, 260), e.responseStatus]),",
        "})",
      ].join(NL),
    );
    const shotPopup = await shot(popupS);
    if (shotPopup) fs.writeFileSync(SHOT_POPUP, Buffer.from(shotPopup, "base64"));
  }
  const merchantLog = await evalIn(merchantSession, "JSON.stringify(window.__gpayLog ?? [])");
  for (const je of tracer.jsErrors.slice(0, 3)) {
    const body = await browser.send("Network.getRequestPostData", { requestId: je.requestId }, je.sessionId).then((r) => r?.postData ?? null).catch(() => null);
    console.log("jserror:", String(body).slice(0, 1600));
  }
  console.log("sessionStorage ключи (пейфрейм):", payframeS ? await evalIn(payframeS, "JSON.stringify(Object.keys(sessionStorage).map((k) => k.slice(0, 60)))") : "нет сессии");
  console.log("sessionStorage ключи (окно оплаты):", popupS ? await evalIn(popupS, "JSON.stringify(Object.keys(sessionStorage).map((k) => k.slice(0, 60)))") : "нет окна");
  console.log("окно оплаты:", url, "|", title, tError ? `| ошибка через ${tError - tPopup} мс` : "");
  console.log("текст:", flat(text).slice(0, 400));
  let snapObj = null;
  try {
    snapObj = JSON.parse(snap);
  } catch (x) {
    snapObj = null;
  }
  const { res, ...snapRest } = snapObj ?? {};
  console.log("снимок окна:", JSON.stringify(snapRest ?? snap).slice(0, 700));
  console.log("ресурсы окна (status):", JSON.stringify((res ?? []).map((r) => [r[1], r[0].replace(/\?.*$/, "").slice(0, 110)])));
  console.log("журнал магазина:", String(merchantLog).slice(0, 900));
  console.log("hosts (n/bad):", JSON.stringify([...tracer.hosts].map(([h, r]) => [h, r.n, r.bad])));

  // трассировка: сообщения всех целей + консоль/сеть, общей шкалой времени
  const timeline = [...tracer.diag];
  for (const [id, s] of tracer.sessions) {
    const raw = await evalIn(s, "window.__dpObs ? JSON.stringify({ t0: window.__dpObs.t0, log: window.__dpObs.log.slice(0, 80) }) : null");
    let o = null;
    try {
      o = JSON.parse(raw);
    } catch (x) {
      o = null;
    }
    for (const line of o?.log ?? [])
      timeline.push({ t: o.t0 + Number(line.slice(0, line.indexOf(" "))), where: tracer.where(s), line: line.slice(line.indexOf(" ") + 1) });
  }
  timeline.sort((a, b) => a.t - b.t);
  const t0 = timeline[0]?.t ?? tClick;
  for (const e of timeline.slice(0, 60)) console.log(`  +${String(e.t - t0).padStart(6)} [${e.where}] ${e.line}`);
  report.popup = { url, title, text, tErrorMs: tError ? tError - tPopup : null };
  report.payframe = payframeState;
  report.snap = snapObj;
  report.merchantLog = merchantLog;
  report.timeline = timeline.slice(0, 300).map((e) => ({ ms: e.t - t0, where: e.where, line: e.line }));
  report.hosts = [...tracer.hosts].map(([h, r]) => [h, r.n, r.bad]);

  if (!EDGE_MODE && !PR) {
    const failed = /OR_BIBED|A ap[aă]rut o eroare|Something went wrong/i.test(text);
    const isWindow = !!snapObj && snapObj.outer?.[0] > 0 && snapObj.outer?.[0] < 1400 && snapObj.inner?.[0] < 1300;
    check("3. окно оплаты открылось (pay.google.com/gp/p/loading|ui/pay или accounts.google.com)", !!url, String(url).slice(0, 200));
    check("4. окно оплаты — popup-ОКНО (не полноразмерная вкладка), с window.opener", isWindow && snapObj?.opener === true, JSON.stringify(snapRest ?? snap).slice(0, 260));
    check(
      "5. Google Pay НЕ показал ошибку «A apărut o eroare … [OR_BIBED_15]»",
      !!url && !failed && flat(text).length > 10,
      failed ? flat(text).slice(0, 300) : flat(text).slice(0, 160),
    );
    check("6. окно оплаты прошло /gp/p/loading: лист оплаты (ui/pay) или вход в Google", !!url && progressed, String(url).slice(0, 160));
    exitCode = results.every((r) => r.ok) ? 0 : 1;
  } else if (PR) {
    const failed = /OR_BIBED|eroare|Something went wrong/i.test(text);
    check("PR. hosted-поток: window.open не звался (окно оплаты не нужно)", !/width=|height=/.test(String(openCalls)), String(openCalls).slice(0, 200));
    check("PR. пейфрейм дошёл до листа оплаты (ui/pay) или входа в Google, без ошибки", !!url && progressed && !failed, `${String(url).slice(0, 160)} | ${flat(text).slice(0, 160)}`);
    exitCode = results.every((r) => r.ok) ? 0 : 1;
  } else {
    exitCode = 0;
  }
} catch (e) {
  if (EDGE_MODE) console.log("REF ERR", String(e?.message || e));
  else check("стенд завершился аварийно", false, String(e?.message || e));
} finally {
  if (browser) browser.close();
  if (app?.pid) await killTree(app.pid);
  if (!EDGE_MODE) {
    for (const pid of await nodePids()) {
      if (!viteBefore.includes(pid)) await killTree(pid).catch(() => {});
    }
  }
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
  report.screenshots = [SHOT_MERCHANT, SHOT_POPUP];
  if (!EDGE_MODE) fs.writeFileSync(LAST_RUN, JSON.stringify(report, null, 1));
  console.log(`${results.filter((r) => r.ok).length}/${results.length} — ${EDGE_MODE ? "референс Edge" : LAST_RUN}`);
  process.exit(exitCode);
}

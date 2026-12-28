// E2E-стенд duopulse-339 «самофетч Core ходил на сайт с чужой идентичностью —
// Chrome/134 без client hints и кук профиля» (находка duopulse-337 по httpLog
// стенда e2e/popups/popup-window.mjs). Риск: для анти-бот-защиты второй
// «клиент» с того же IP — версия движка не совпадает с вебвью, подсказок нет,
// кук сессии нет. Фикс: (A) при живой не-инкогнито вкладке хоста Core документ
// не запрашивает — history.favicon будит пробу вкладки, значок приходит
// событием history:favicon_changed; (C) однодоменную иконку и корневые
// фолбэки качает САМА страница (fetch с куками, настоящий отпечаток движка;
// ответ — WebMessage «favicon-payload»); (B) оставшиеся запросы Core — с
// идентичностью вкладки (favicon::request_headers: UA без Edg/, sec-ch-ua,
// Accept-Language, Sec-Fetch, Referer); (D) бот-блок подсказки — повтор раз в
// 6 ч, а не каждую минуту.
//
// Живой CDP-прогон (паттерн e2e/favicon/fav-refresh.mjs: временный APPDATA,
// vite dev, debug-exe) + локальный HTTP-стенд: КАЖДЫЙ порт — отдельный «сайт»
// (ключ кэша фавиконов — хост с портом), каждый запрос пишется в журнал с
// заголовками и статусом. Запрос webview отличаем от Core по Accept-Encoding
// (вебвью — «gzip, deflate, br, zstd», ureq — «gzip»). Трасса запросов Core —
// stderr процесса (DUOPULSE_FAVICON_LOG=1, строки «[favicon] … GET …»).
// Сайты:
//   PA1/PA2 — страница без <link rel=icon>, корневой /favicon.ico — PNG
//             (PA1 открывается вкладкой, PA2 — только Core);
//   PL1/PL2 — то же на localhost (подсказки на буквенном хосте);
//   PB  — «защищённый»: документ и /icon.png только с кукой sid (иначе 403
//         «бот»), /enter ставит куку и редиректит на /index.html с иконкой;
//   PC  — как PB: негатив-кэш от бот-блока лечится живой вкладкой;
//   PD  — как PB без <link rel=icon>: только корневой /favicon.ico с кукой;
//   PE→PF — страница с кросс-доменной иконкой (PF — «CDN»: PNG без ACAO);
//   PG→PH — страница с иконкой, которую PH всем отдаёт HTML-«челленджем»;
//   PI1 — страница без иконки для инкогнито-проверки.
// Проверки:
//   1) значок открытой вкладки добыт без Core (страница сама скачала
//      /favicon.ico); без вкладки Core ходит с идентичностью вебвью: UA
//      равен (без Edg/, та же версия), sec-ch-ua равен (loopback —
//      доверенный контекст: подсказки есть у обеих сторон), Accept-Language
//      равен, Sec-Fetch как у Chrome, Referer у иконки; константы Chrome/134
//      нет;
//   2) живая вкладка защищённого сайта: иконку принёс fetch САМОЙ страницы с
//      кукой, ни одного 403, Core на сайт не ходил;
//   3) негатив-кэш бот-блока лечится открытой вкладкой — Core больше не ходил;
//   4) history.favicon при живой вкладке без <link rel=icon>: документ из
//      Core не запрошен, корневой /favicon.ico скачала страница с кукой;
//   5) кросс-доменная иконка: Core с идентичностью вкладки (Referer — origin
//      страницы), страница её не просила (CORS);
//   6) бот-блок: один запрос Core на «челлендж», повторы пробы (смена
//      заголовка ×3 сразу и ×3 после истечения прежней паузы 60 с) новых
//      запросов не дали. ГРАБЛИ: сам WebView2 грузит <link rel=icon> и
//      /favicon.ico документа (dest=image) — запросы считать только по Core;
//      клиентские подсказки вебвью шлёт и на 127.0.0.1/localhost;
//   7) инкогнито-вкладка — не «живая»: Core ходит сам, с идентичностью;
//   8) консоль UI без ошибок.
// DUOPULSE_339_LIVE=1 — дополнительная фаза живого защищённого сайта
// (chat.deepseek.com, AWS WAF): Core документ не запрашивал (справочно, в
// итог.exit-кода не входит). Стенд идёт ~2,5 мин (пауза 60 с в фазе 6).
// Результат: e2e/favicon/identity-smoke-last-run.json (gitignore, рантайм).
//
// Запуск:  node e2e/favicon/identity-smoke.mjs [путь-к-duopulse.exe]
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const step = (s) => console.log(`-- шаг: ${s}`);
const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = process.argv[2] || path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe");
const EXE_PS = EXE.replaceAll("/", "\\");
const CDP_PORT = Number(process.env.CDP_PORT || 9273);
const LIVE = process.env.DUOPULSE_339_LIVE === "1";
const LAST_RUN = path.join(ROOT, "e2e", "favicon", "identity-smoke-last-run.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, (err, stdout) => (err ? reject(err) : resolve(String(stdout).trim()))),
  );
const killOurExes = async () => {
  const main = path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe").replaceAll("/", "\\");
  try {
    await run("powershell", [
      "-NoProfile",
      "-Command",
      `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -eq '${EXE_PS}' -or $_.ExecutablePath -eq '${main}' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F | Out-Null }`,
    ]);
  } catch {
    /* уже мертвы — ок */
  }
};

const results = [];
const check = (name, ok, extra = "", live = false) => {
  results.push({ name, ok: !!ok, extra, live });
  console.log(`${ok ? "OK" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};
const consoleLog = [];

function connect(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
    } else if (!m.id) {
      if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
        consoleLog.push("[ui] " + m.params.args.map((a) => a.value ?? a.description ?? "").join(" "));
      }
      if (m.method === "Runtime.exceptionThrown") {
        consoleLog.push("[ui] EXC: " + JSON.stringify(m.params.exceptionDetails.exception ?? {}).slice(0, 300));
      }
    }
  };
  const open = new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  open.catch(() => {});
  const send = (method, params = {}) =>
    open.then(
      () =>
        new Promise((res, rej) => {
          const i = ++id;
          pending.set(i, { res, rej });
          ws.send(JSON.stringify({ id: i, method, params }));
        }),
    );
  const evalIn = (expr, awaitPromise = true) =>
    send("Runtime.evaluate", { expression: expr, awaitPromise, returnByValue: true }).then((r) => {
      if (r?.exceptionDetails) {
        const d = r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "?";
        return "EXC: " + String(d).slice(0, 200);
      }
      return r?.result?.value;
    });
  return { ws, send, evalIn };
}

const waitFor = async (fn, ms, stepMs = 250) => {
  for (let end = Date.now() + ms; Date.now() < end; ) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v;
    await sleep(stepMs);
  }
  return null;
};

// --- программный PNG 8×8 одним цветом (crc32 + IHDR + IDAT + IEND) -----------
const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
const crc32 = (buf) => {
  let c = -1;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};
function png(rgb) {
  const w = 8;
  const h = 8;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0; // фильтр none
    for (let x = 0; x < w; x++) raw.set(rgb, y * (w * 3 + 1) + 1 + x * 3);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // глубина
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const PNG_RED = png([230, 40, 40]);

// --- стенд: каждый порт — отдельный «сайт» -------------------------------------
const [PA1, PL1, PA2, PL2, PB, PC, PD, PE, PF, PG, PH, PI1] = [
  8971, 8972, 8973, 8974, 8975, 8976, 8977, 8978, 8979, 8980, 8981, 8982,
];
const R4 = (port) => `127.0.0.1:${port}`;
const html = (title, head = "") =>
  `<html><head><title>${title}</title>${head}</head><body><h1>${title}</h1></body></html>`;
const LINK = (href) => `<link rel="icon" type="image/png" href="${href}">`;
const log = []; // каждый запрос стенда
const servers = [];

function serve(port, site) {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const h = req.headers;
    const entry = {
      port,
      path: u.pathname + u.search,
      time: Date.now(),
      status: 0,
      cookie: /(^|;\s*)sid=ok/.test(h.cookie ?? ""),
      ua: h["user-agent"] ?? "",
      ch: h["sec-ch-ua"] ?? null,
      lang: h["accept-language"] ?? null,
      dest: h["sec-fetch-dest"] ?? null,
      mode: h["sec-fetch-mode"] ?? null,
      site: h["sec-fetch-site"] ?? null,
      referer: h.referer ?? null,
      enc: h["accept-encoding"] ?? "",
    };
    // вебвью (Chromium) — «gzip, deflate, br, zstd»; ureq — «gzip»
    entry.core = !/\bbr\b/.test(entry.enc);
    log.push(entry);
    const send = (code, type, body, extra = {}) => {
      entry.status = code;
      res.writeHead(code, { "Content-Type": type, "Content-Length": Buffer.byteLength(body), ...extra });
      res.end(body);
    };
    const p = u.pathname;
    if (site.kind === "challenge") {
      return send(200, "text/html; charset=utf-8", html("challenge", "<script>var awsWafIntegration = {};</script>"));
    }
    if (site.kind === "cdnfile") {
      return p === "/cdn/icon-180.png" ? send(200, "image/png", PNG_RED) : send(404, "text/plain", "no");
    }
    if (site.kind === "cdn") {
      return send(200, "text/html; charset=utf-8", html("Сайт с CDN-иконкой", LINK(`http://${R4(PF)}/cdn/icon-180.png`)));
    }
    if (site.kind === "blocked") {
      if (p === "/") return send(200, "text/html; charset=utf-8", html("Сайт с заблокированной иконкой", LINK(`http://${R4(PH)}/blocked/icon.png`)));
      return send(404, "text/plain", "no");
    }
    if (site.kind === "guard") {
      if (p === "/enter") return send(302, "text/plain", "", { "Set-Cookie": "sid=ok; Path=/", Location: "/index.html" });
      if (!entry.cookie) return send(403, "text/html; charset=utf-8", html("бот"));
      if (p === "/index.html" || p === "/bm-check") {
        return send(200, "text/html; charset=utf-8", html("Защищённый сайт", site.icon === "link" ? LINK("/icon.png") : ""));
      }
      if (p === "/icon.png") return send(200, "image/png", PNG_RED);
      if (p === "/favicon.ico") return site.icon === "none" ? send(200, "image/png", PNG_RED) : send(404, "text/plain", "no");
      return send(404, "text/plain", "no");
    }
    // plain
    if (p === "/page" || p === "/incognito.html" || p === "/bm-check") {
      return send(200, "text/html; charset=utf-8", html("Стенд 339"));
    }
    if (p === "/favicon.ico") return send(200, "image/png", PNG_RED);
    return send(404, "text/plain", "no");
  });
  servers.push(server);
  return new Promise((r) => server.listen(port, "127.0.0.1", r));
}
for (const [port, site] of [
  [PA1, { kind: "plain" }],
  [PA2, { kind: "plain" }],
  [PL1, { kind: "plain" }],
  [PL2, { kind: "plain" }],
  [PB, { kind: "guard", icon: "link" }],
  [PC, { kind: "guard", icon: "link" }],
  [PD, { kind: "guard", icon: "none" }],
  [PE, { kind: "cdn" }],
  [PF, { kind: "cdnfile" }],
  [PG, { kind: "blocked" }],
  [PH, { kind: "challenge" }],
  [PI1, { kind: "plain" }],
]) {
  await serve(port, site);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "duopulse-339-fav-"));
const coreLog = path.join(tmp, "core-stderr.log");
// висячий vite с прошлых стендов держит 5173 — освобождаем
try {
  const out = await run("powershell", [
    "-NoProfile",
    "-Command",
    `(Get-NetTCPConnection -LocalPort 5173 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess`,
  ]);
  if (out && /^\d+$/.test(out)) await run("taskkill", ["/PID", out, "/T", "/F"]).catch(() => {});
} catch {
  /* порт свободен */
}
const vite = spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore" });
for (let i = 0; i < 60; i++) {
  try {
    await fetch("http://localhost:5173/");
    break;
  } catch {
    await sleep(500);
  }
}

await killOurExes();
const app = spawn(EXE, [], {
  stdio: ["ignore", "ignore", fs.openSync(coreLog, "w")],
  env: {
    ...process.env,
    APPDATA: tmp,
    DUOPULSE_START_URL: "duopulse://start",
    DUOPULSE_ADBLOCK_LISTS: "",
    DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
    WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
    DUOPULSE_CDP_PORT: String(CDP_PORT),
    DUOPULSE_FAVICON_LOG: "1",
  },
});

const dbFile = path.join(tmp, "DuoPulse", "profile", "duopulse.db");
/** Строка кэша фавиконов хоста python-ом (node без sqlite; паттерн fav-refresh). */
const rowInfo = (host) =>
  run(
    "python",
    [
      "-c",
      'import sqlite3,sys,json\nc=sqlite3.connect("file:"+sys.argv[1]+"?mode=ro",uri=True)\nr=c.execute("SELECT substr(data,1,40),src FROM favicons WHERE host=?",(sys.argv[2],)).fetchone()\nprint(json.dumps({"data":r[0],"src":r[1]} if r else None))',
      dbFile,
      host,
    ],
  ).then((s) => JSON.parse(s));
const coreTrace = () => {
  try {
    return fs.readFileSync(coreLog, "utf8").split(/\r?\n/).filter((l) => l.includes("[favicon]"));
  } catch {
    return [];
  }
};

let ui = null;
try {
  step("ждём CDP-цель UI");
  ui = await waitFor(async () => {
    try {
      const list = await (await fetch(`http://localhost:${CDP_PORT}/json`)).json();
      return list.find((t) => t.type === "page" && /localhost:5173/.test(t.url) && !/panel=/.test(t.url)) ?? null;
    } catch {
      return null;
    }
  }, 60000);
  check("приложение поднялось (CDP-цель UI)", !!ui, ui?.url ?? "не дождались");
  if (!ui) throw new Error("нет CDP");
  ui = connect(ui.webSocketDebuggerUrl);
  await ui.send("Runtime.enable").catch(() => {});
  await waitFor(() => ui.evalIn(`document.querySelectorAll('.tab').length > 0 ? 1 : 0`, false), 15000);

  const T = `window.__duopulse.tabs`;
  const tabList = async () => {
    const raw = await ui.evalIn(`${T}.list().then((r) => JSON.stringify(r), (e) => 'err:' + e)`);
    if (typeof raw !== "string" || raw.startsWith("err") || raw.startsWith("EXC")) return [];
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : (v.tabs ?? []);
  };
  const openTab = (url, incognito = false) =>
    ui.evalIn(`${T}.open(${JSON.stringify({ url, incognito })}).then(() => 'ok', (e) => 'err:' + e)`);
  const closeTab = async (port) => {
    const t = (await tabList()).find((x) => String(x.url ?? "").includes(`:${port}/`));
    if (!t) return "нет вкладки";
    const r = await ui.evalIn(`${T}.close(${JSON.stringify({ id: t.id })}).then(() => 'ok', (e) => 'err:' + e)`);
    await waitFor(async () => !(await tabList()).some((x) => x.id === t.id), 8000);
    return r;
  };
  const fav = async (url) => {
    const raw = await ui.evalIn(
      `window.__TAURI_INTERNALS__.invoke('history_favicon', { params: { url: ${JSON.stringify(url)} } }).then((r) => JSON.stringify(r), (e) => 'err:' + e)`,
    );
    return typeof raw === "string" && raw.startsWith("{") ? JSON.parse(raw) : { icon: null, raw };
  };
  const waitRow = (host, ms = 15000) =>
    waitFor(async () => {
      const r = await rowInfo(host);
      return r && String(r.data).startsWith("data:image") ? r : null;
    }, ms);
  /** Запрос документа вебвью (не Core) на порту — эталон идентичности вкладки. */
  const docOf = (port, path, from = 0) =>
    log.find((e) => e.time >= from && e.port === port && !e.core && e.dest === "document" && e.path.startsWith(path)) ?? null;
  const waitDoc = (port, path) => waitFor(() => docOf(port, path), 15000);
  const on = (port, from = 0) => log.filter((e) => e.port === port && e.time >= from);
  const ICON = "data:image/png;base64,";
  const coreOn = (port, from = 0) => on(port, from).filter((e) => e.core);

  // --- 1. живая вкладка + идентичность Core без вкладки ------------------------
  step("1) значок открытой вкладки — руками страницы; без вкладки Core — с идентичностью вебвью");
  const t1 = Date.now();
  await openTab(`http://${R4(PA1)}/page`);
  const ref = await waitDoc(PA1, "/page");
  const row1 = await waitRow(R4(PA1));
  check(
    "1a) значок открытой вкладки добыт без Core: /favicon.ico скачала сама страница (fetch, dest=empty)",
    !!ref && !!row1 && on(PA1, t1).some((e) => e.path === "/favicon.ico" && !e.core && e.dest === "empty") && coreOn(PA1, t1).length === 0,
    JSON.stringify({ doc: !!ref, row: !!row1, core: coreOn(PA1, t1).length, hits: on(PA1, t1).map((e) => `${e.path}${e.core ? "[Core]" : ""}:${e.status}`).join(" ") }),
  );
  check("1a') Core документ открытой вкладки не запрашивал", !coreTrace().some((l) => /Document\s+GET http:\/\/127\.0\.0\.1:8971\//.test(l)));
  await closeTab(PA1);
  await sleep(400);
  const r1 = await fav(`http://${R4(PA2)}/bm-check`);
  const coreDoc = coreOn(PA2).find((e) => e.path.startsWith("/bm-check"));
  const coreIco = coreOn(PA2).find((e) => e.path === "/favicon.ico");
  check(
    "1b) без вкладки Core запросил документ и корневую иконку и вернул значок",
    !!coreDoc && !!coreIco && String(r1.icon ?? "").startsWith(ICON),
    JSON.stringify({ doc: !!coreDoc, ico: !!coreIco, icon: String(r1.icon ?? "").slice(0, 30) }),
  );
  check(
    "1c) UA документа и иконки = UA вебвью (без Edg/, та же версия движка)",
    !!coreDoc && coreDoc.ua === ref?.ua && coreIco?.ua === ref?.ua && !/Edg\//.test(coreDoc?.ua ?? "Edg/"),
    `core=${(coreDoc?.ua ?? "").slice(-30)} webview=${(ref?.ua ?? "").slice(-30)}`,
  );
  check(
    "1d) loopback — доверенный контекст: подсказки Core (документ и иконка) равны подсказкам вебвью",
    !!coreDoc && !!ref?.ch && coreDoc.ch === ref.ch && coreIco?.ch === ref.ch && coreDoc.ch.includes("Google Chrome"),
    `core=${coreDoc?.ch} webview=${ref?.ch}`,
  );
  check(
    "1e) Accept-Language Core = у вебвью; Sec-Fetch документа как у навигации; Referer у иконки = страница",
    !!coreDoc && !!ref?.lang && coreDoc.lang === ref.lang && coreDoc.dest === "document" && coreDoc.mode === "navigate" && coreDoc.site === "none" && coreIco?.dest === "image" && coreIco?.referer === `http://${R4(PA2)}/bm-check`,
    JSON.stringify({ lang: [coreDoc?.lang, ref?.lang], dest: coreDoc?.dest, mode: coreDoc?.mode, site: coreDoc?.site, ref: coreIco?.referer }),
  );
  check("1f) константы Chrome/134 нет ни в одном запросе Core", !log.some((e) => e.core && /Chrome\/134/.test(e.ua)));

  step("1g) localhost: буквенный хост — подсказки Core равны подсказкам вебвью");
  await openTab(`http://localhost:${PL1}/page`);
  const refL = await waitDoc(PL1, "/page");
  await waitRow(`localhost:${PL1}`).catch(() => {});
  await closeTab(PL1);
  await sleep(400);
  await fav(`http://localhost:${PL2}/bm-check`);
  const coreL = coreOn(PL2).find((e) => e.path.startsWith("/bm-check"));
  check(
    "1g) localhost: UA и sec-ch-ua Core = вебвью (обе стороны с подсказками либо обе без)",
    !!coreL && !!refL && coreL.ua === refL.ua && coreL.ch === refL.ch,
    `core=${coreL?.ch} webview=${refL?.ch}`,
  );

  // --- 2. живая вкладка защищённого сайта --------------------------------------
  step("2) живая вкладка защищённого сайта: иконку качает страница с кукой");
  const t2 = Date.now();
  await openTab(`http://${R4(PB)}/enter`);
  const rowB = await waitRow(R4(PB));
  const got2 = await fav(`http://${R4(PB)}/index.html`);
  const hitsB = on(PB, t2);
  check(
    "2a) значок в кэше, history.favicon его отдал",
    !!rowB && String(got2.icon ?? "").startsWith(ICON),
    JSON.stringify({ row: !!rowB, icon: String(got2.icon ?? "").slice(0, 30) }),
  );
  check(
    "2b) ни одного 403: сайт отдал документ и иконку только клиенту с кукой",
    hitsB.length > 0 && !hitsB.some((e) => e.status === 403),
    hitsB.filter((e) => e.status === 403).map((e) => e.path).join(" ") || "403 нет",
  );
  check(
    "2c) иконку запросил fetch самой страницы (кука, dest=empty), Core на сайт не ходил",
    hitsB.some((e) => e.path === "/icon.png" && e.cookie && !e.core && e.dest === "empty") && coreOn(PB, t2).length === 0 && !coreTrace().some((l) => l.includes(`:${PB}/`)),
    JSON.stringify({ hits: hitsB.map((e) => `${e.path}${e.core ? "[Core]" : ""}:${e.status}`).join(" ") }),
  );
  await closeTab(PB);

  // --- 3. негатив-кэш бот-блока лечится живой вкладкой --------------------------
  step("3) негатив-кэш бот-блока: Core без кук получил 403 — открытая вкладка приносит значок");
  const r3 = await fav(`http://${R4(PC)}/index.html`);
  const coreC = coreOn(PC);
  check(
    "3a) без вкладки Core получил бот-блок (403) и записал негатив",
    !r3.icon && coreC.length >= 2 && coreC.every((e) => e.status === 403),
    coreC.map((e) => `${e.path}:${e.status}`).join(" ") || "запросов Core нет",
  );
  const n3 = coreC.length;
  const t3 = Date.now();
  await openTab(`http://${R4(PC)}/enter`);
  const rowC = await waitRow(R4(PC));
  check(
    "3b) открытая вкладка принесла значок (fetch страницы с кукой)",
    !!rowC && on(PC, t3).some((e) => e.path === "/icon.png" && e.cookie && !e.core),
    JSON.stringify(rowC ?? (await rowInfo(R4(PC)))),
  );
  check("3c) после открытия вкладки Core на сайт больше не ходил", coreOn(PC).length === n3, `Core: ${coreOn(PC).length - n3} новых`);
  const got3 = await fav(`http://${R4(PC)}/index.html`);
  check("3d) history.favicon отдаёт значок", String(got3.icon ?? "").startsWith(ICON));
  await closeTab(PC);

  // --- 4. history.favicon при живой вкладке без <link rel=icon> -----------------
  step("4) живая вкладка без <link rel=icon>: корневую иконку качает страница, документ из Core не нужен");
  const t4 = Date.now();
  await openTab(`http://${R4(PD)}/enter`);
  await waitDoc(PD, "/index.html");
  const rowD = await waitRow(R4(PD), 12000);
  const got4 = await fav(`http://${R4(PD)}/bm-check`);
  await sleep(600);
  const hitsD = on(PD, t4);
  check(
    "4a) значок пришёл: /favicon.ico скачала страница с кукой (dest=empty)",
    !!rowD && String(got4.icon ?? "").startsWith(ICON) && hitsD.some((e) => e.path === "/favicon.ico" && e.cookie && !e.core && e.dest === "empty"),
    JSON.stringify({ row: !!rowD, hits: hitsD.map((e) => `${e.path}${e.core ? "[Core]" : ""}:${e.status}`).join(" ") }),
  );
  check(
    "4b) документ из Core не запрошен, Core на сайт не ходил вообще",
    coreOn(PD, t4).length === 0 && !coreTrace().some((l) => l.includes(`:${PD}/`)),
    `Core: ${coreOn(PD, t4).map((e) => e.path).join(" ") || "нет"}; трасса: ${coreTrace().filter((l) => l.includes(`:${PD}/`)).length}`,
  );
  await closeTab(PD);

  // --- 5. кросс-доменная иконка: Core с идентичностью --------------------------
  step("5) кросс-доменная иконка («CDN» без CORS): Core с идентичностью вкладки");
  await openTab(`http://${R4(PE)}/`);
  const rowE = await waitRow(R4(PE));
  const cdn = on(PF);
  check("5a) значок пришёл", !!rowE, JSON.stringify(rowE ?? (await rowInfo(R4(PE)))));
  // сам WebView2 тоже грузит <link rel=icon> документа (dest=image) — считаем только Core
  const cdnCore = cdn.filter((e) => e.core);
  check(
    "5b) иконку с «CDN» забрал Core — один запрос, UA и подсказки вебвью, Referer — origin страницы, Sec-Fetch как у картинки (same-site: тот же IP, другой порт)",
    cdnCore.length === 1 && cdnCore[0].ua === ref?.ua && cdnCore[0].ch === ref?.ch && cdnCore[0].referer === `http://${R4(PE)}/` && cdnCore[0].dest === "image" && cdnCore[0].mode === "no-cors" && cdnCore[0].site === "same-site",
    JSON.stringify(cdn.map((e) => ({ core: e.core, ua: e.ua.slice(-24), ref: e.referer, dest: e.dest, site: e.site, ch: !!e.ch }))),
  );
  await closeTab(PE);

  // --- 6. бот-блок: один запрос, повторы не раньше 6 ч -------------------------
  step("6) бот-блок подсказки: один запрос Core на «челлендж», повтор — не раньше 6 ч");
  const t6 = Date.now();
  await openTab(`http://${R4(PG)}/`);
  await waitFor(() => on(PH).length > 0, 10000);
  await sleep(1500);
  // WebView2 сам грузит <link rel=icon> (тот же адрес «челленджа») — считаем только Core
  const challenge = () => coreOn(PH);
  check(
    "6a) на «челлендж» ушёл один запрос Core (страница чужую иконку не просит: CORS)",
    challenge().length === 1 && challenge()[0].core,
    challenge().map((e) => `${e.core ? "[Core]" : "[webview]" }${e.path}:${e.status}`).join(" "),
  );
  const titleIn = async (title) => {
    // смена заголовка документа — повод для новой пробы (PROBE_INTERVAL 1,5 с)
    const list = await (await fetch(`http://localhost:${CDP_PORT}/json`)).json();
    const target = list.find((t) => t.type === "page" && t.url.startsWith(`http://${R4(PG)}/`));
    if (!target) return false;
    const c = connect(target.webSocketDebuggerUrl);
    try {
      await c.evalIn(`(document.title = ${JSON.stringify(title)}, 1)`, false);
    } finally {
      c.ws.close();
    }
    return true;
  };
  for (let i = 1; i <= 3; i++) {
    await titleIn(`повтор ${i}`);
    await sleep(2000);
  }
  check("6b) сразу после бот-блока повторных запросов нет (3 смены заголовка)", challenge().length === 1, `запросов: ${challenge().length}`);
  const left = 66000 - (Date.now() - t6);
  if (left > 0) {
    console.log(`   пауза до истечения прежней паузы HINT_COOLDOWN (60 с): ${Math.round(left / 1000)} с`);
    await sleep(left);
  }
  for (let i = 4; i <= 6; i++) {
    await titleIn(`повтор ${i}`);
    await sleep(2000);
  }
  check(
    "6c) и через минуту (прежняя пауза истекла бы) — по-прежнему один запрос",
    challenge().length === 1,
    `запросов: ${challenge().length}`,
  );
  await closeTab(PG);

  // --- 7. инкогнито-вкладка — не «живая» ----------------------------------------
  step("7) инкогнито-вкладка — не «живая»: Core ходит сам, с идентичностью");
  await openTab(`http://${R4(PI1)}/incognito.html`, true);
  const refI = await waitDoc(PI1, "/incognito.html");
  await sleep(800);
  const n7 = log.length;
  const r7 = await fav(`http://${R4(PI1)}/bm-check`);
  await sleep(500);
  const core7 = coreOn(PI1);
  const page7 = on(PI1).filter((e) => !e.core && e.dest === "empty");
  check(
    "7a) при инкогнито-вкладке документ и иконку запросил Core (путь без вкладки)",
    !!refI && core7.length >= 2 && core7.some((e) => e.path.startsWith("/bm-check") || e.path.startsWith("/incognito.html")) && String(r7.icon ?? "").startsWith(ICON),
    JSON.stringify({ core: core7.map((e) => `${e.path}:${e.status}`), icon: String(r7.icon ?? "").slice(0, 30), extra: on(PI1, n7).map((e) => e.path) }),
  );
  check("7b) Core ходил с идентичностью вкладки (UA равен, без Edg/)", core7.length > 0 && core7.every((e) => e.ua === ref?.ua && !/Edg\//.test(e.ua)), `core=${(core7[0]?.ua ?? "").slice(-30)} webview=${(ref?.ua ?? "").slice(-30)}`);
  check("7c) инкогнито-страницу самофетч не беспокоил (её fetch иконки — след визита — не делался)", page7.length === 0, JSON.stringify(page7.map((e) => e.path)));
  await closeTab(PI1);

  // --- живой защищённый сайт (справочно) ---------------------------------------
  if (LIVE) {
    step("L) живой защищённый сайт chat.deepseek.com (AWS WAF)");
    const coreBefore = coreTrace().length;
    await openTab("https://chat.deepseek.com/");
    const rowL = await waitRow("chat.deepseek.com", 45000);
    const traceL = coreTrace().slice(coreBefore).filter((l) => l.includes("deepseek"));
    check("L1) Core не запрашивал документ chat.deepseek.com (живая вкладка)", !traceL.some((l) => /Document\s+GET https:\/\/chat\.deepseek\.com/.test(l)), traceL.join(" | ") || "трассы deepseek нет", true);
    check("L2) значок сайта получен", !!rowL, JSON.stringify(rowL ?? (await rowInfo("chat.deepseek.com").catch(() => null))), true);
    await closeTab("chat");
  }

  // --- 8. консоль ---------------------------------------------------------------
  check("8) консоль UI без ошибок", consoleLog.length === 0, consoleLog.slice(0, 3).join(" | "));
} catch (e) {
  check("стенд завершился без падения", false, String(e));
} finally {
  try { app.kill(); } catch {}
  try { vite.kill(); } catch {}
  for (const s of servers) { try { s.close(); } catch {} }
  await killOurExes();
  await run("taskkill", ["/PID", String(vite.pid), "/T", "/F"]).catch(() => {});
  await run("taskkill", ["/PID", String(app.pid), "/T", "/F"]).catch(() => {});
  await sleep(800);
  const trace = coreTrace();
  for (let i = 0; i < 3; i++) {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
      break;
    } catch {
      await sleep(700);
    }
  }
  if (trace.length) {
    console.log("\nТрасса запросов Core ([favicon]):");
    for (const line of trace.slice(0, 40)) console.log("  " + line);
  }
}

if (consoleLog.length) {
  console.log("\nКонсоль приложения (ошибки):");
  for (const line of consoleLog) console.log("  " + line);
}
const failed = results.filter((r) => !r.ok && !r.live);
const liveFailed = results.filter((r) => !r.ok && r.live);
console.log(`\nИтог: ${results.filter((r) => !r.live).length - failed.length}/${results.filter((r) => !r.live).length} проверок прошло` + (LIVE ? `; живая фаза: ${results.filter((r) => r.live).length - liveFailed.length}/${results.filter((r) => r.live).length}` : ""));
fs.writeFileSync(LAST_RUN, JSON.stringify({ when: new Date().toISOString(), exe: EXE, results, consoleErrors: consoleLog }, null, 2));
if (failed.length) {
  console.log("Провалены:\n" + failed.map((r) => `  ${r.name} — ${r.extra}`).join("\n"));
  process.exitCode = 1;
}

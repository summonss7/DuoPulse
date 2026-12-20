// e2e/page/view-source-smoke.mjs — стенд «ПРОСМОТРЕТЬ КОД СТРАНИЦЫ»
// (карточка duopulse-301, «как в Chrome»): пункт контекстного меню собирает
// HTML и открывает вкладку-просмотрщик duopulse://viewsource?id=<N>. Нативное
// COM-меню CDP не открывает (грабли duopulse-context-menu-e2e-probe: порядок
// пунктов — только живая мышь) — стенд идёт детерминированным входом
// bridge viewsource.begin (тот же скрипт сбора, что у пункта меню; меню
// проверяется руками/скриншотом).
//
// Запуск: node e2e/page/view-source-smoke.mjs [путь-к-duopulse.exe]
// (до запуска: cargo build обязателен — маршрут duopulse://viewsource в Core;
// UI-бандл debug-exe живёт на vite 5173, npm run build не нужен).
//
// Проверки (11): локальная страница вкладкой; viewsource.begin открывает
// вкладку-просмотрщик (снапшот __duopulseViewsource); режим response —
// исходный ответ сервера; viewsource.get по метке webview (канонический
// адрес вкладки id=<N>); исходник — ТЕКСТ (теги не исполняются, скрипт-ловушка
// не сработал); скриншот просмотрщика; CSP connect-src 'none' — честный
// фолбэк «снимок DOM»; большая страница ~2 МБ доезжает целиком (хвост в pre);
// перезагрузка просмотрщика читает тот же слот (id в адресе); адрес без id —
// подсказка «исходник не найден».
//
// Результат — e2e/page/view-source-last-run.json (gitignore, рантайм-артефакт).
// Чистка — деревом: taskkill /T на vite и exe (грабли карточки 239).

import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = process.argv[2] || path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe");
const CDP_PORT = Number(process.env.DUOPULSE_CDP_PORT || 9248);
const HTTP_PORT = Number(process.env.HTTP_PORT || 8946);
const LAST_RUN = path.join(ROOT, "e2e", "page", "view-source-last-run.json");
const SHOT = path.join(process.env.TEMP || "/tmp", "duopulse-301-viewsource.png");
const STARTED = new Date().toISOString();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) =>
  new Promise((r) => {
    const p = spawn(cmd, args, { stdio: "ignore" });
    p.on("exit", () => r());
  });

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok, extra: String(extra).slice(0, 300) });
  console.log(`${ok ? "OK" : "FAIL"}  ${name}${extra ? ` — ${String(extra).slice(0, 200)}` : ""}`);
};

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
    }
  };
  // коннект к мёртвой/спящей цели без таймаута вешает стенд (грабли CDP):
  // открытую цель отличаем от мёртвой гонкой 3 с
  const open = Promise.race([
    new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = rej;
    }),
    sleep(3000).then(() => {
      throw new Error("connect timeout");
    }),
  ]);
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
  // каждый вызов — с таймаутом: спящая вкладка (WebView2 suspend) не отвечает
  // на Runtime.evaluate ВООБЩЕ (грабля «таймауты на каждый вызов»); null —
  // «не дождались», pred посчитает цель не-совпавшей
  const evalIn = (expr, awaitPromise = true, timeoutMs = 4000) =>
    Promise.race([
      send("Runtime.evaluate", { expression: expr, awaitPromise, returnByValue: true }).then(
        (r) => {
          if (r?.exceptionDetails) {
            const d = r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "?";
            return "EXC: " + String(d).slice(0, 300);
          }
          return r?.result?.value;
        },
      ),
      sleep(timeoutMs).then(() => null),
    ]);
  return { ws, send, evalIn };
}

const waitFor = async (fn, ms, stepMs = 400) => {
  for (let end = Date.now() + ms; Date.now() < end; ) {
    const v = await fn();
    if (v) return v;
    await sleep(stepMs);
  }
  return null;
};

/** Список целей CDP (тип page). */
async function targets() {
  try {
    return (await (await fetch(`http://localhost:${CDP_PORT}/json`)).json()).filter(
      (t) => t.type === "page",
    );
  } catch {
    return [];
  }
}

/** Цели, чей eval не ответил (спящие вкладки) — не перещупываем каждый
 *  waitFor-раунд: гонки 4 с уже хватило, повторные коннекты лишь жгут бюджет. */
const deadTargets = new Set();

/** Найти цель по предикату (eval в каждой кандидате); urlRe отсекает
 *  заведомо чужие (контентные вкладки) без коннекта. */
async function findTarget(pred, urlRe = null) {
  for (const t of await targets()) {
    if (urlRe && !urlRe.test(t.url)) continue;
    if (deadTargets.has(t.webSocketDebuggerUrl)) continue;
    const w = connect(t.webSocketDebuggerUrl);
    const v = await w.evalIn("1", false).catch(() => null);
    if (v === null) {
      deadTargets.add(t.webSocketDebuggerUrl);
      continue; // не отвечает: спящая/мёртвая цель (в /json висят вечно)
    }
    try {
      if (await pred(w, t)) return { t, ws: w };
    } catch {
      /* цель умерла — следующая */
    }
  }
  return null;
}

/** invoke из webview (как UI зовёт Core: __TAURI_INTERNALS__). */
const invokeExpr = (cmd, argsJson = "") =>
  `window.__TAURI_INTERNALS__.invoke("${cmd}", ${argsJson || "undefined"})`;

// --- локальный стенд: страница с маркерами, CSP-вариант (connect-src 'none'
// --- честно валит fetch → фолбэк «снимок DOM») и ~2 МБ страница ----------
const PAGE = `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8"><title>VS Smoke Page</title></head>
<body><h1 id="vs-marker">DuoPulse View-Source Smoke</h1>
<p>страница-источник для проверки «Просмотреть код страницы»</p>
<script>window.__vsExecuted = 1;</script>
<!-- VS-TAIL-MARKER -->
</body></html>`;
const BIG = `<!DOCTYPE html>
<html><head><title>VS Big</title></head><body><h1>Большая страница</h1>
${("A".repeat(79) + "\n").repeat(25000)}
<!-- VS-BIG-END --></body></html>`;

const httpServer = http.createServer((req, res) => {
  if (req.url.startsWith("/page")) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(PAGE);
  } else if (req.url.startsWith("/csp")) {
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "connect-src 'none'",
    });
    res.end(PAGE.replace("VS Smoke Page", "VS CSP Page"));
  } else if (req.url.startsWith("/big")) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(BIG);
  } else {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => httpServer.listen(HTTP_PORT, "127.0.0.1", r));

// чистка прошлых прогонов: только НАШ exe (Артём может держать свой DuoPulse)
const EXE_PS = EXE.replace(/\\/g, "\\");
try {
  await run("powershell", [
    "-NoProfile",
    "-Command",
    `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -eq '${EXE_PS}' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F }`,
  ]);
} catch {
  /* уже мертвы — ок */
}

const vite = spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore" });
// UI-бандл debug-exe живёт на vite 5173: exe обязан стартовать УЖЕ при
// поднятом сервере — иначе main-webview застревает на странице ошибки
// ERR_CONNECTION_REFUSED (без автоповтора; invoke оттуда падает — гонка
// первых прогонов). Ждём ответа сервера до старта exe.
const viteUp = await waitFor(
  () => fetch("http://localhost:5173/").then((r) => (r.ok ? true : null)).catch(() => null),
  60000,
  300,
);
if (!viteUp) {
  if (vite.pid) {
    try {
      await run("taskkill", ["/PID", String(vite.pid), "/T", "/F"]);
    } catch {
      /* уже мёртв */
    }
  }
  throw new Error("vite 5173 не поднялся за 60 с");
}
const tmp = fs.mkdtempSync(path.join(process.env.TEMP || "/tmp", "duopulse-301-"));
const app = spawn(EXE, [], {
  stdio: "ignore",
  env: {
    ...process.env,
    APPDATA: tmp,
    DUOPULSE_ADBLOCK_LISTS: "",
    DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
    DUOPULSE_CDP_PORT: String(CDP_PORT),
    WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
  },
});

/** UI-хром «main»: цель localhost:5173 с меткой main И живым хромом
 *  (кнопка «⋮» #mainBtn — отсекает застрявшую страницу ошибки, где
 *  __TAURI_INTERNALS__ есть, но IPC-канал мёртв). */
async function findMainUI() {
  return findTarget(async (w) => {
    const v = await w.evalIn(
      `(() => {
        try {
          if (window.__TAURI_INTERNALS__.metadata.currentWebview.label !== "main") return null;
          return document.getElementById("mainBtn") !== null ? "ready" : null;
        } catch { return null; }
      })()`,
      false,
    );
    return v === "ready";
  }, /localhost:5173/);
}

/** Новая вкладка-просмотрщик: __duopulseViewsource с url-источником srcUrl
 *  (у ранних просмотрщиков url другой — отселяем). */
async function findViewer(srcUrl) {
  return findTarget(
    async (w) => {
      const v = await w.evalIn(
        `(() => { try { return window.__duopulseViewsource(); } catch { return null; } })()`,
        false,
      );
      return (
        typeof v === "object" &&
        v !== null &&
        v.status !== undefined &&
        v.status === "shown" &&
        v.url === srcUrl
      );
    },
    /localhost:5173/,
  );
}

async function openTab(url) {
  const ui = await findMainUI();
  if (!ui) throw new Error("нет UI-цели main");
  const r = await ui.ws.evalIn(invokeExpr("tabs_open", `{ params: { url: "${url}" } }`));
  // invoke упал (EXC-строка) — адрес в чек с деталью уйдёт waitFor-таймаутом
  if (typeof r === "string" && r.startsWith("EXC")) {
    console.log(`tabs_open(${url}): ${r}`);
  }
}

try {
  // --- 1. страница-источник открылась вкладкой ------------------------------
  const main = await waitFor(() => findMainUI(), 90000);
  check("браузер поднялся (UI-цель main по CDP)", !!main, main ? main.t.url : "не дождались");
  if (!main) throw new Error("нет UI-цели");

  await openTab(`http://127.0.0.1:${HTTP_PORT}/page`);
  const srcTab = await waitFor(
    () => findTarget((w, t) => Promise.resolve(t.url.startsWith(`http://127.0.0.1:${HTTP_PORT}/page`)), new RegExp(`127\\.0\\.0\\.1:${HTTP_PORT}/page`)),
    30000,
  );
  const marker = srcTab ? await srcTab.ws.evalIn(`document.getElementById("vs-marker") !== null`, false) : false;
  if (!srcTab) {
    console.log("targets:", (await targets()).map((t) => `${t.url}`).join(" | "));
  }
  check("страница-источник открыта вкладкой (маркер в DOM)", !!marker, srcTab ? srcTab.t.url : "не дождались");

  // --- 2. viewsource.begin → вкладка-просмотрщик ---------------------------
  // вход — invoke viewsource.begin (детерминированный путь e2e; пункт
  // контекстного меню запускает ТОТ ЖЕ скрипт сбора в своём webview)
  await main.ws.evalIn(invokeExpr("viewsource_begin"));
  const viewer1 = await waitFor(() => findViewer(`http://127.0.0.1:${HTTP_PORT}/page`), 20000);
  const snap1 = viewer1
    ? await viewer1.ws.evalIn(`window.__duopulseViewsource()`, false)
    : null;
  check(
    "viewsource.begin открыл вкладку-просмотрщик (снапшот shown)",
    snap1?.status === "shown",
    JSON.stringify(snap1).slice(0, 200),
  );

  // --- 3. режим response: исходный ответ сервера, размер и адрес -----------
  check(
    "исходник собран ответом сервера (mode=response, байты на месте)",
    snap1?.mode === "response" && snap1?.bytes > 200 && snap1?.url === `http://127.0.0.1:${HTTP_PORT}/page`,
    `mode=${snap1?.mode} bytes=${snap1?.bytes}`,
  );

  // --- 4. канонический адрес/контекст: viewsource.get по метке webview ------
  const ctx = await viewer1.ws.evalIn(
    `(async () => window.__TAURI_INTERNALS__.invoke("viewsource_get",
      { params: { label: window.__TAURI_INTERNALS__.metadata.currentWebview.label } }))()`,
  );
  check(
    "viewsource.get по метке webview отдаёт тот же слот (id в каноническом URL)",
    ctx?.url === snap1?.url && ctx?.html?.length === snap1?.bytes,
    `url=${ctx?.url} len=${ctx?.html?.length}`,
  );

  // --- 5. исходник — ТЕКСТ, разметка не исполняется -------------------------
  const asText = await viewer1.ws.evalIn(
    `(() => {
      const pre = document.querySelector(".viewsource-pre");
      return {
        hasTag: pre ? pre.textContent.includes("<h1 id=\\"vs-marker\\">") : false,
        hasTail: pre ? pre.textContent.includes("VS-TAIL-MARKER") : false,
        hasDoctype: pre ? pre.textContent.includes("<!DOCTYPE html>") : false,
        notParsed: document.querySelector(".viewsource-pre h1") === null,
        scriptRan: window.__vsExecuted === 1,
        head: document.title,
      };
    })()`,
    false,
  );
  check(
    "исходник показан как текст (теги не парсятся, скрипт-ловушка не сработала)",
    asText?.hasTag === true && asText?.notParsed === true && asText?.scriptRan === false,
    JSON.stringify(asText),
  );

  // --- 5b. скриншот просмотрщика для глаз Артёма (viewer1 ещё активен) ------
  const shot = await viewer1.ws
    .send("Page.enable")
    .then(() => viewer1.ws.send("Page.captureScreenshot", { format: "png" }))
    .then((r) => r?.data)
    .catch(() => null);
  if (shot) {
    fs.writeFileSync(SHOT, Buffer.from(shot, "base64"));
    check("скриншот просмотрщика сохранён", true, SHOT);
  } else {
    check("скриншот просмотрщика сохранён", false, "captureScreenshot не отдал кадр");
  }

  // --- 6. CSP connect-src 'none' → честный фолбэк «снимок DOM» --------------
  await openTab(`http://127.0.0.1:${HTTP_PORT}/csp`);
  const cspTab = await waitFor(
    () => findTarget((w, t) => Promise.resolve(t.url.startsWith(`http://127.0.0.1:${HTTP_PORT}/csp`)), new RegExp(`127\\.0\\.0\\.1:${HTTP_PORT}/csp`)),
    30000,
  );
  // документ обязан ДОЛЕТЕТЬ: сбор в недогруженной вкладке получил бы пустой
  // исходник (eval уходит в старый/пустой документ)
  await waitFor(
    () => cspTab && cspTab.ws.evalIn(`document.readyState === "complete"`, false).then((v) => v === true),
    15000,
  );
  await main.ws.evalIn(invokeExpr("viewsource_begin"));
  const viewer2 = await waitFor(() => findViewer(`http://127.0.0.1:${HTTP_PORT}/csp`), 20000);
  const snap2 = viewer2
    ? await viewer2.ws.evalIn(`window.__duopulseViewsource()`, false)
    : null;
  check(
    "CSP connect-src 'none' — фолбэк снимка DOM (mode=dom, исходник цел)",
    snap2?.mode === "dom" && snap2?.bytes > 200 && snap2?.status === "shown",
    `mode=${snap2?.mode} bytes=${snap2?.bytes}`,
  );

  // --- 7. большая страница ~2 МБ доезжает целиком ---------------------------
  await openTab(`http://127.0.0.1:${HTTP_PORT}/big`);
  const bigTab = await waitFor(
    () => findTarget((w, t) => Promise.resolve(t.url.startsWith(`http://127.0.0.1:${HTTP_PORT}/big`)), new RegExp(`127\\.0\\.0\\.1:${HTTP_PORT}/big`)),
    30000,
  );
  await waitFor(
    () => bigTab && bigTab.ws.evalIn(`document.readyState === "complete"`, false).then((v) => v === true),
    15000,
  );
  await main.ws.evalIn(invokeExpr("viewsource_begin"));
  const viewer3 = await waitFor(() => findViewer(`http://127.0.0.1:${HTTP_PORT}/big`), 30000);
  const snap3 = viewer3
    ? await viewer3.ws.evalIn(`window.__duopulseViewsource()`, false)
    : null;
  const bigTail = viewer3
    ? await viewer3.ws.evalIn(
        `document.querySelector(".viewsource-pre").textContent.slice(-400).includes("VS-BIG-END")`,
        false,
      )
    : false;
  check(
    "большая страница ~2 МБ доехала целиком (WebMessage/IPC, хвост в pre)",
    snap3?.bytes > 1_500_000 && bigTail === true,
    `bytes=${snap3?.bytes} tail=${bigTail}`,
  );

  // --- 8. перезагрузка просмотрщика читает тот же слот (id в адресе) -------
  // релоадим АКТИВНЫЙ просмотрщик (viewer3): фоновые вкладки WebView2
  // усыпляет, eval в спящую не отвечает (грабля таймаутов CDP)
  await viewer3.ws.evalIn(`location.reload()`);
  const snap3r = await waitFor(
    () =>
      viewer3.ws
        .evalIn(`window.__duopulseViewsource ? window.__duopulseViewsource() : null`, false)
        .then((v) => (v && v.status === "shown" ? v : null)),
    20000,
  );
  check(
    "перезагрузка просмотрщика читает тот же слот (id в каноническом URL)",
    snap3r?.status === "shown" && snap3r?.url === snap3?.url && snap3r?.bytes === snap3?.bytes,
    `bytes ${snap3?.bytes} → ${snap3r?.bytes}`,
  );

  // --- 9. адрес без id — внятная подсказка, не пустой экран -----------------
  const open9 = await main.ws.evalIn(
    invokeExpr("tabs_open", `{ params: { url: "duopulse://viewsource" } }`),
  );
  if (typeof open9 === "string" && open9.startsWith("EXC")) {
    console.log(`tabs_open(duopulse://viewsource): ${open9}`);
  }
  const viewer0 = await waitFor(
    () =>
      findTarget(async (w) => {
        const s = await w.evalIn(
          `window.__duopulseViewsource ? window.__duopulseViewsource() : null`,
          false,
        );
        return typeof s === "object" && s !== null && s.status === "empty" && s.url === null;
      }, /localhost:5173/),
    25000,
  );
  const snap0 = viewer0 ? await viewer0.ws.evalIn(`window.__duopulseViewsource()`, false) : null;
  const hint0 = viewer0
    ? await viewer0.ws.evalIn(`!!document.querySelector(".docs-hint")`, false)
    : false;
  check(
    "адрес без id — подсказка «исходник не найден» (status=empty)",
    snap0?.status === "empty" && hint0 === true,
    JSON.stringify(snap0).slice(0, 150),
  );
} catch (e) {
  check("стенд дошёл до конца", false, String(e).slice(0, 300));
} finally {
  const okAll = results.every((r) => r.ok);
  fs.writeFileSync(
    LAST_RUN,
    JSON.stringify(
      {
        started: STARTED,
        finished: new Date().toISOString(),
        exe: EXE,
        ok: okAll,
        passed: results.filter((r) => r.ok).length,
        failed: results.filter((r) => !r.ok).length,
        checks: results,
        screenshot: SHOT,
      },
      null,
      2,
    ),
  );
  console.log(`\n${okAll ? "ALL PASS" : "HAS FAILURES"}: ${results.filter((r) => r.ok).length}/${results.length}`);
  httpServer.close();
  // чистка деревом (грабли 239): npm-оболочка и webview2-дети — /T
  try {
    await run("powershell", [
      "-NoProfile",
      "-Command",
      `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -eq '${EXE_PS}' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F }`,
    ]);
  } catch {
    /* уже мертвы */
  }
  app.kill();
  if (vite.pid) {
    try {
      await run("taskkill", ["/PID", String(vite.pid), "/T", "/F"]);
    } catch {
      /* npm-оболочка могла умереть раньше */
    }
  }
  process.exit(okAll ? 0 : 1);
}

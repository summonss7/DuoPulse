// Стенд ИЗОЛЯЦИИ ИНКОГНИТО-ВКЛАДОК от общего профиля (карточка duopulse-324,
// диагноз по ходу duopulse-322: вкладка tabs.open({incognito}) читала localStorage
// общего профиля — режим «инкогнито» не скрывал ничего).
//
// Живой CDP-прогон (паттерн e2e/popups/popup-window.mjs: временный APPDATA +
// LOCALAPPDATA, vite dev, собранный exe) + локальный HTTP-стенд: страницы
// САМООТЧИТЫВАЮТСЯ серверу (fetch POST /report: localStorage, document.cookie,
// маркер инкогнито, window.opener) — цель CDP инкогнито-вкладки стенду не нужна.
// Управление — через UI-webview: window.__duopulse.tabs.{open,list,close}.
//
// Механика (duopulse-324): инкогнито — webview в режиме InPrivate WebView2
// (IsInPrivateModeEnabled) в общей среде; popup из инкогнито — тоже InPrivate.
// ГРАБЛЯ диагностики: переменная WEBVIEW2_USER_DATA_FOLDER (её ставят все
// e2e-стенды, чтобы не делить каталог данных WebView2 с работающим DuoPulse
// хозяина — иначе старт падает 0x8007139F) ЗАСТАВЛЯЕТ WebView2 игнорировать
// явный data_directory — прежняя схема инкогнито (отдельная user data folder во
// %TEMP%) в стендах схлопывалась в общий профиль: замер 322 «видел» общее
// хранилище, хотя в продукте среда была отдельной. InPrivate от каталога не
// зависит — проверяется и со стороны стенда, и в продукте одинаково.
//
// Проверки: стартовый профиль записал ключ и куку; инкогнито-вкладка не видит
// их (ключ null); маркер инкогнито на месте; браузерный процесс один; среда
// writable (своя запись); вторая инкогнито-вкладка видит запись первой;
// обычная вкладка не видит запись инкогнито (новая и уже открытая); popup из
// инкогнито-вкладки — в инкогнито-среде (видит запись инкогнито, с opener,
// окно — не вкладка); после закрытия всех инкогнито-вкладок повторное
// открытие — чистый профиль (с паузой и сразу); общий профиль цел (ключ и
// кука пережили цикл); popup из обычной вкладки — в общем профиле (контроль
// механики 322); без ошибок на страницах.
//
// Запуск:  node e2e/incognito/isolation-smoke.mjs [путь-к-duopulse.exe]
// Результат: e2e/incognito/isolation-last-run.json (gitignore, рантайм);
// диагностика сред — processes (браузерные процессы WebView2 с user-data-dir).
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE =
  process.argv[2] ||
  process.env.DP324_EXE ||
  path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe");
const EXE_PS = EXE.replaceAll("/", "\\");
const CDP_PORT = Number(process.env.CDP_PORT || 9267);
const HTTP_PORT = Number(process.env.E2E_324_PORT || 8954);
const LAST_RUN = path.join(ROOT, "e2e", "incognito", "isolation-last-run.json");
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
    // синхронный возврат (не промис) тоже допустим
    const v = await Promise.resolve()
      .then(fn)
      .catch(() => null);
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

// --- процессы ---------------------------------------------------------------
const procs = async (filterPs, project) => {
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
        return project({ pid: Number(pid), exePath, cmd: cmd || "" });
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
  (await procs("Name='node.exe'", (p) => p)).filter((p) => /vite/i.test(p.cmd)).map((p) => p.pid);
const killOurExes = async () => {
  for (const p of await procs("Name='duopulse.exe'", (p) => p)) {
    if (p.exePath && p.exePath.toLowerCase() === EXE_PS.toLowerCase()) await killTree(p.pid);
  }
};
/** Браузерные процессы WebView2 (без --type=renderer/gpu/utility) этого приложения:
 * браузерный процесс — прямой ребёнок duopulse.exe; user-data-dir и порт
 * отладки — из командной строки (диагностика «сколько сред»). */
const browsers = async (appPid) =>
  (
    await procs("Name='msedgewebview2.exe'", (p) => ({
      ...p,
      browser: !/--type=/.test(p.cmd),
      udf: (p.cmd.match(/--user-data-dir="?([^" ]+)/) || [])[1] ?? null,
      port: (p.cmd.match(/--remote-debugging-port=(\d+)/) || [])[1] ?? null,
      exe: (p.cmd.match(/--webview-exe-name=([^ ]+)/) || [])[1] ?? null,
    }))
  ).filter((p) => p.browser && /duopulse/i.test(p.exe ?? ""));

// --- локальный стенд ----------------------------------------------------------
// Страница самоотчёта: ?tag=имя (обязательно), &set=значение — записать ключ и
// куку ДО отчёта, &pop=<tag>&feat=<фичи> — открыть popup через 400 мс.
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>dp324</title></head>
<body style="background:#fff;font:16px sans-serif"><h1>dp324</h1>
<script>
window.__errs = [];
addEventListener('error', (e) => window.__errs.push(String(e.message)));
const q = new URLSearchParams(location.search);
const tag = q.get('tag') || 'notag';
const set = q.get('set');
if (set) { localStorage.setItem('k', set); document.cookie = 'c=' + set + '; path=/'; }
const snap = () => ({ tag, ls: localStorage.getItem('k'), ck: document.cookie,
  inc: window.__DUOPULSE_INCOGNITO__ === undefined ? null : window.__DUOPULSE_INCOGNITO__,
  opener: !!window.opener, href: location.href, errs: window.__errs.slice() });
fetch('/report?tag=' + encodeURIComponent(tag), { method: 'POST', body: JSON.stringify(snap()) })
  .catch((e) => { document.title = 'DP324 ' + JSON.stringify({ ...snap(), fetchErr: String(e) }); });
if (q.get('pop')) setTimeout(() => { window.__w = window.open('/p.html?tag=' + encodeURIComponent(q.get('pop')), 'dp324pop-' + tag, q.get('feat')); }, 400);
</script></body></html>`;
const reports = [];
const reportOf = (tag) => reports.filter((r) => r.snap?.tag === tag).pop()?.snap ?? null;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/report") {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      let snap;
      try {
        snap = JSON.parse(body);
      } catch {
        snap = { bad: body.slice(0, 200) };
      }
      reports.push({ at: Date.now(), snap });
      res.writeHead(204);
      res.end();
    });
    return;
  }
  if (u.pathname !== "/p.html") {
    res.writeHead(404);
    return res.end("no");
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(PAGE);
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
  return { send, evalIn, close: () => ws.close() };
}

/** Открыть вкладку (инкогнито — флагом), дождаться самоотчёта страницы. */
const openPage = async (ui, base, query, incognito) => {
  const url = `${base}/p.html?` + new URLSearchParams(query);
  const opened = await ui.evalIn(
    `window.__duopulse.tabs.open(${JSON.stringify({ url, incognito })}).then(() => 'ok', (e) => 'err:' + e)`,
  );
  const report = await waitFor(() => reportOf(query.tag), 25000, 200);
  return { opened, report };
};
const tabList = async (ui) => {
  const r = await ui.evalIn(
    `window.__duopulse.tabs.list().then((r) => JSON.stringify(r.tabs.map((t) => ({ id: t.id, url: t.url, incognito: !!t.incognito }))))`,
  );
  if (typeof r !== "string" || r.startsWith("EXC")) return [];
  try {
    return JSON.parse(r);
  } catch {
    return [];
  }
};
const closeTabsWhere = async (ui, pred) => {
  for (const t of (await tabList(ui)).filter(pred)) {
    await ui.evalIn(
      `window.__duopulse.tabs.close({ id: ${JSON.stringify(t.id)} }).then(() => 'ok', (e) => 'err:' + e)`,
    );
  }
  await sleep(400);
};

let app = null;
let viteBefore = [];
let tmp = null;
let exitCode = 1;
let appErr = "";
const started = new Date().toISOString();
const diagnostics = {};
const fmt = (r) => (r ? `ls=${JSON.stringify(r.ls)} ck=${JSON.stringify(r.ck)}` : "отчёта нет");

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

  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dp324-"));
  fs.mkdirSync(path.join(tmp, "local"), { recursive: true });
  appErr = "";
  // Стартовая вкладка — ОБЫЧНАЯ: запись ключа и куки общего профиля.
  app = spawn(EXE, [], {
    stdio: ["ignore", "ignore", "pipe"],
    env: {
      ...process.env,
      APPDATA: tmp,
      LOCALAPPDATA: path.join(tmp, "local"),
      // папка данных WebView2 — своя (паттерн 322): каталог реального
      // %LOCALAPPDATA%\<identifier>\EBWebView делит с работающим DuoPulse
      // хозяина, а аргументы окружения (порт прокси, CDP) у экземпляров разные —
      // второй падает 0x8007139F
      WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
      DUOPULSE_START_URL: `${base}/p.html?tag=start&set=from-normal`,
      DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
      DUOPULSE_CDP_PORT: String(CDP_PORT),
    },
  });
  app.stderr.on("data", (d) => (appErr += String(d)));
  const cdpUp = waitFor(
    async () => (await targets()).length > 0,
    90000,
    400,
  );
  const startReport = waitFor(() => reportOf("start"), 60000, 300);
  // detached-промисы: отказ раньше await не должен ронять процесс мимо finally
  startReport.catch(() => {});
  cdpUp.catch(() => {});
  if (!(await cdpUp)) throw new Error(`CDP не поднялся; stderr приложения: ${appErr.slice(-400)}`);

  // UI-webview (двойники различаем по data-dl-init): debug-exe грузит UI с vite
  // (localhost:5173), релизный exe — вшитый бандл (tauri.localhost)
  const ui = await waitFor(async () => {
    for (const t of await targets()) {
      if (
        !/^https?:\/\/((localhost|127\.0\.0\.1):5173|tauri\.localhost)\//.test(t.url) ||
        t.url.includes("?panel=")
      ) {
        continue;
      }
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

  // --- фаза A: общий профиль записал, инкогнито не видит ----------------------
  const s = await startReport;
  check(
    "1. общий профиль: стартовая вкладка записала ключ и куку",
    s?.ls === "from-normal" && s?.ck === "c=from-normal" && s?.inc === null,
    fmt(s),
  );
  const inc1 = await openPage(ui, base, { tag: "inc-read" }, true);
  check(
    "2. инкогнито-вкладка не видит ключ/куку общего профиля (ключ null)",
    inc1.opened === "ok" && inc1.report?.ls === null && !String(inc1.report?.ck).includes("from-normal"),
    `open=${inc1.opened} ${fmt(inc1.report)}`,
  );
  check(
    "3. маркер инкогнито — у инкогнито-вкладки",
    inc1.report?.inc === 1,
    `inc=${JSON.stringify(inc1.report?.inc)}`,
  );
  diagnostics.afterIncognito = {
    browsers: await browsers(app.pid),
    targets: (await targets()).map((t) => `${t.type} ${t.url}`.slice(0, 120)),
    tabs: await tabList(ui),
  };
  // Инкогнито — InPrivate-профиль в общей среде (duopulse-324): браузерный
  // процесс один (свой — узнаём по порту отладки). Прежняя схема с отдельным
  // data_directory держала второй процесс.
  const ours = diagnostics.afterIncognito.browsers.filter((b) => b.port === String(CDP_PORT));
  check(
    "4. инкогнито — та же среда WebView2 (браузерный процесс один, второго нет)",
    ours.length === 1,
    `процессы с портом ${CDP_PORT}: ${ours.map((b) => b.udf).join(" ; ") || "нет"}`,
  );

  // --- фаза B: своя запись инкогнито и обмен внутри среды --------------------
  const inc2 = await openPage(ui, base, { tag: "inc-write", set: "from-inc" }, true);
  check("5. инкогнито-среда writable: запись прочитана", inc2.report?.ls === "from-inc", fmt(inc2.report));
  const inc3 = await openPage(ui, base, { tag: "inc-read2" }, true);
  check(
    "6. вторая инкогнито-вкладка видит запись первой (общая инкогнито-среда)",
    inc3.report?.ls === "from-inc" && String(inc3.report?.ck).includes("from-inc"),
    fmt(inc3.report),
  );

  // --- фаза C: общий профиль не видит инкогнито -------------------------------
  const norm1 = await openPage(ui, base, { tag: "normal-after" }, false);
  const startTarget = await targets().then((ts) => ts.find((t) => t.url.includes("tag=start")));
  let startSees = null;
  if (startTarget) {
    const c = connect(startTarget.webSocketDebuggerUrl);
    startSees = await c
      .evalIn("localStorage.getItem('k') + ' / ' + document.cookie")
      .catch(() => null);
    c.close();
  }
  check(
    "7. обычная вкладка не видит запись инкогнито (новая и уже открытая)",
    norm1.report?.ls === "from-normal" &&
      !String(norm1.report?.ck).includes("from-inc") &&
      norm1.report?.inc === null &&
      (startSees === null || !startSees.includes("from-inc")),
    `новая: ${fmt(norm1.report)} | стартовая (CDP): ${JSON.stringify(startSees)}`,
  );

  // --- фаза D: popup из инкогнито-вкладки — в инкогнито-среде -----------------
  const inc4 = await openPage(ui, base, { tag: "inc-pop", set: "from-inc2", pop: "popup-inc", feat: FEATURES }, true);
  const tabsBefore = (await tabList(ui)).length;
  const popInc = await waitFor(() => reportOf("popup-inc"), 15000, 200);
  const tabsAfter = (await tabList(ui)).length;
  check(
    "8. popup из инкогнито-вкладки живёт в инкогнито-среде (запись инкогнито, не общий профиль)",
    inc4.report?.ls === "from-inc2" &&
      popInc?.ls === "from-inc2" &&
      String(popInc?.ck).includes("from-inc2") &&
      popInc?.opener === true,
    `вкладка: ${fmt(inc4.report)} | popup: ${fmt(popInc)} opener=${popInc?.opener}`,
  );
  check("9. popup — окно, не вкладка (счёт вкладок прежний)", tabsAfter === tabsBefore, `${tabsBefore}→${tabsAfter}`);
  diagnostics.afterPopup = {
    browsers: await browsers(app.pid),
    targets: (await targets()).map((t) => `${t.type} ${t.url}`.slice(0, 120)),
  };

  // --- фаза E: закрытие всех инкогнито — данные уничтожены --------------------
  await closeTabsWhere(ui, (t) => t.incognito);
  const leftIncognito = (await tabList(ui)).filter((t) => t.incognito).length;
  // выгрузка профиля — асинхронная; даём ей время до повторного открытия
  await sleep(3000);
  const inc5 = await openPage(ui, base, { tag: "inc-again" }, true);
  check(
    "10. после закрытия всех инкогнито-вкладок повторное открытие — чистый профиль",
    leftIncognito === 0 && inc5.report?.ls === null && inc5.report?.ck === "",
    `закрыто, остаток ${leftIncognito}; ${fmt(inc5.report)}`,
  );
  // Сразу после закрытия последней (Ctrl+Shift+N / reopen вслед за закрытием):
  // профиль InPrivate не должен пережить закрытие — среда считает webview'ы.
  await closeTabsWhere(ui, (t) => t.incognito);
  const incNow = await openPage(ui, base, { tag: "inc-now" }, true);
  check(
    "11. открытие СРАЗУ после закрытия последней инкогнито-вкладки — чистый профиль",
    incNow.report?.ls === null && incNow.report?.ck === "",
    fmt(incNow.report),
  );
  const norm2 = await openPage(ui, base, { tag: "normal-final" }, false);
  check(
    "12. общий профиль цел после цикла инкогнито (ключ и кука пережили)",
    norm2.report?.ls === "from-normal" && norm2.report?.ck === "c=from-normal",
    fmt(norm2.report),
  );

  // --- фаза F: контроль — popup из обычной вкладки в общем профиле -----------
  const norm3 = await openPage(ui, base, { tag: "normal-pop", pop: "popup-norm", feat: FEATURES }, false);
  const popNorm = await waitFor(() => reportOf("popup-norm"), 15000, 200);
  check(
    "13. контроль: popup из обычной вкладки — в общем профиле (механика 322)",
    norm3.report?.ls === "from-normal" && popNorm?.ls === "from-normal" && popNorm?.opener === true,
    `вкладка: ${fmt(norm3.report)} | popup: ${fmt(popNorm)}`,
  );

  const all = reports.map((r) => r.snap).filter((r) => r && !r.bad);
  check(
    "14. без ошибок на страницах стенда",
    all.length >= 10 && all.every((r) => Array.isArray(r.errs) && r.errs.length === 0),
    `отчётов ${all.length}; errs=${JSON.stringify(all.flatMap((r) => r.errs ?? ["нет поля"]))}`,
  );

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
      { started, finished: new Date().toISOString(), exe: EXE, results, reports, diagnostics, appErr: appErr.slice(-4000) },
      null,
      1,
    ),
  );
  console.log(`${results.filter((r) => r.ok).length}/${results.length} — ${LAST_RUN}`);
  process.exit(exitCode);
}

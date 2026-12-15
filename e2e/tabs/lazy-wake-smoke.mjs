// E2E-стенд duopulse-275 «страница не подгружается при переключении; кнопка
// перезагрузки мертва, пока страница не загружена» (жалоба Артёма, Windows).
// Сценарий-причина: закрытие активной вкладки делало соседа активным МИМО
// activate() — ленивый сосед восстановленной сессии (webview не создан)
// показывал ПУСТОЙ контент до Enter в адресной строке, спящий — заморожен;
// nav.reload на ленивой вкладке молчал (eval некуда).
//
//   1) сессия: 3 вкладки (/a /b /c), активна /a — старт материализует её;
//   2) ЗАКРЫТИЕ активной /a: ленивый сосед /b обязан материализоваться САМ
//      (фикс 275; до фикта — пустой экран до Enter в omnibox);
//   3) nav.reload сразу после закрытия — страница /b грузится (кнопка
//      «обновить» на непрогруженной вкладке больше не молчит);
//   4) клик по ленивой /c — грузится (регрессия материализации);
//   5) фоновая вкладка (window.open → NewWindowRequested) грузится скрытой,
//      активация показывает живой контент (регрессия);
//   6) сон (DUOPULSE_SLEEP_AFTER_SECS=2): неактивные спят; ЗАКРЫТИЕ активной
//      на спящего соседа — сосед просыпается и жив (фикс 275: close будит);
//   7) пробуждение спящей кликом — контент жив (регрессия).
//
// Запуск:  node e2e/tabs/lazy-wake-smoke.mjs [путь-к-duopulse.exe]
// Результат: e2e/tabs/lazy-wake-last-run.json (gitignore, рантайм-артефакт).
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = process.argv[2] || path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe");
const EXE_PS = EXE.replaceAll("/", "\\");
const CDP_PORT = Number(process.env.DUOPULSE_CDP_PORT || 9243);
const HTTP_PORT = Number(process.env.E2E_275_PORT || 8935);
const RESULT = path.join(ROOT, "e2e", "tabs", "lazy-wake-last-run.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, (err, stdout) => (err ? reject(err) : resolve(String(stdout)))),
  );
const killTree = async () => {
  // деревом: taskkill /T — webview2-дети переживают родителя (грабли 239)
  try {
    await run("powershell", ["-NoProfile", "-Command",
      `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -eq '${EXE_PS}' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F }`]);
  } catch { /* уже мертвы */ }
};

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok, extra });
  console.log(`${ok ? "OK  " : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

// --- локальный HTTP: счётчик заходов = «страница грузилась» -------------------
const hits = {};
const httpServer = http.createServer((req, res) => {
  hits[req.url] = (hits[req.url] || 0) + 1;
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(`<html><head><title>275 ${req.url}</title></head><body><h1 id="m">${req.url}</h1></body></html>`);
});
await new Promise((r) => httpServer.listen(HTTP_PORT, "127.0.0.1", r));
const hit = (p) => hits[p] || 0;
const urlOf = (p) => `http://127.0.0.1:${HTTP_PORT}${p}`;

// --- профиль с сессией: 3 вкладки, активна первая ----------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "duopulse-275-"));
fs.mkdirSync(path.join(tmp, "DuoPulse", "profile"), { recursive: true });
fs.writeFileSync(path.join(tmp, "DuoPulse", "profile", "session.json"), JSON.stringify({
  tabs: [
    { url: urlOf("/a"), title: "A 275" },
    { url: urlOf("/b"), title: "B 275" },
    { url: urlOf("/c"), title: "C 275" },
  ],
  active: 0,
  savedAt: Date.now(),
}, null, 2));

const vite = spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore" });
for (let i = 0; i < 90; i++) {
  try { await fetch("http://localhost:5173/"); break; } catch { await sleep(500); }
}
await killTree();
const app = spawn(EXE, [], {
  stdio: "ignore",
  env: {
    ...process.env,
    APPDATA: tmp,
    DUOPULSE_ADBLOCK_LISTS: "",
    DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
    DUOPULSE_SLEEP_AFTER_SECS: "2",
    // CDP-порт — DUOPULSE_CDP_PORT (Core прокидывает через API; WEBVIEW2_* env игнорируется)
    DUOPULSE_CDP_PORT: String(CDP_PORT),
    WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
  },
});

// --- CDP-минимум --------------------------------------------------------------
function connect(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
    }
  };
  const open = new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  open.catch(() => {});
  const send = (method, params = {}) =>
    open.then(() => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); }));
  const evalIn = (expr, awaitPromise = true) =>
    send("Runtime.evaluate", { expression: expr, awaitPromise, returnByValue: true }).then((r) => {
      if (r?.exceptionDetails) return "EXC: " + String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "?").slice(0, 160);
      return r?.result?.value;
    });
  return { ws, send, evalIn };
}
const targets = async () => {
  try { return await (await fetch(`http://localhost:${CDP_PORT}/json`)).json(); } catch { return []; }
};
const waitFor = async (fn, ms, stepMs = 300) => {
  for (let end = Date.now() + ms; Date.now() < end;) { const v = await fn(); if (v) return v; await sleep(stepMs); }
  return null;
};
/** Коннект к цели по предикату url (мёртвые цели прошлых сессий висят в /json
 *  вечно — пробуем коннектом, а не первым совпадением). */
const attach = async (pred, ms = 10000) =>
  waitFor(async () => {
    for (const c of (await targets()).filter((x) => x.type === "page" && pred(x.url))) {
      try { const c2 = connect(c.webSocketDebuggerUrl); await c2.send("Runtime.enable"); return c2; } catch {}
    }
    return null;
  }, ms);

let ui = null;
const act = (expr) => ui.evalIn(expr, true);
const tabsList = () => act(`window.__duopulse.tabs.list()`);
const activateUrl = (u) => act(`(async () => {
  const t = await window.__duopulse.tabs.list();
  const tab = t.tabs.find((x) => x.url === ${JSON.stringify(u)});
  if (!tab) return "no-tab";
  return window.__duopulse.tabs.activate({ id: tab.id }).then(() => "ok");
})()`);
const closeUrl = (u) => act(`(async () => {
  const t = await window.__duopulse.tabs.list();
  const tab = t.tabs.find((x) => x.url === ${JSON.stringify(u)});
  if (!tab) return "no-tab";
  return window.__duopulse.tabs.close({ id: tab.id }).then(() => "ok");
})()`);
const live = (c) => (c ? c.evalIn(`document.readyState + "|" + (document.getElementById("m")?.textContent ?? "")`, false) : "no-cdp");

try {
  // 0. ждём UI И ГОТОВНОСТЬ БАНДЛА: цель появляется раньше, чем bridge
  //    присвоит window.__duopulse — ранние eval-ы молча ловят undefined
  ui = await attach((u) => /localhost:5173/.test(u) && !/panel=/.test(u), 60000);
  check("1 приложение поднялось, UI-цель жива", !!ui);
  if (!ui) throw new Error("нет CDP");
  const bridgeReady = await waitFor(
    () => ui.evalIn(`typeof window.__duopulse?.tabs?.list === "function"`, false),
    20000,
  );
  check("1 bridge готов (window.__duopulse)", bridgeReady === true);
  if (bridgeReady !== true) throw new Error("bridge не готов");

  const l0 = await tabsList();
  check("1 сессия восстановлена: 3 вкладки", l0?.tabs?.length === 3, JSON.stringify(l0?.tabs?.map((t) => t.url)));
  const aLoaded = await waitFor(() => hit("/a") > 0, 10000);
  check("1 активная вкладка сессии /a загрузилась", !!aLoaded, `hits=/a:${hit("/a")}`);
  await sleep(1500); // дать стартовым задачам догрузиться
  console.log(`   стартовые хиты: /a=${hit("/a")} /b=${hit("/b")} /c=${hit("/c")} /favicon=${hit("/favicon.ico")}`);
  check("1 ленивые соседи на старте НЕ грузятся", hit("/b") === 0 && hit("/c") === 0,
    `hits=/b:${hit("/b")} /c:${hit("/c")}`);

  // 2. ГЛАВНЫЙ СЦЕНАРИЙ ЖАЛОБЫ: закрытие активной → ленивый сосед пуст
  const closed = await closeUrl(urlOf("/a"));
  const bLoaded = await waitFor(() => hit("/b") > 0, 8000);
  check("2 закрытие активной /a: ленивый сосед /b грузится сам", bLoaded > 0,
    `close=${closed} hits=/b:${hit("/b")} (до фикса — пустой экран до Enter в omnibox)`);

  // 3. кнопка «обновить» сразу после закрытия: страница /b (пере)грузилась
  const hB = hit("/b");
  const rr = await act(`window.__duopulse.nav.reload().then(() => "ok")`);
  const bReload = await waitFor(() => hit("/b") > Math.max(hB, 0), 8000);
  check("3 nav.reload доводит загрузку активной (кнопка не молчит)", bReload > 0,
    `btn=${rr} hits=/b:${hit("/b")}`);

  // 4. клик по ленивой /c — материализация по активации
  const actC = await activateUrl(urlOf("/c"));
  const cLoaded = await waitFor(() => hit("/c") > 0, 8000);
  check("4 клик по ленивой /c грузит страницу", cLoaded > 0, `activate=${actC} hits=/c:${hit("/c")}`);

  // 5. фоновая вкладка из контента: грузится скрытой, активация показывает живой
  const pageC = await attach((u) => u.includes("/c"));
  const opened = pageC ? await pageC.evalIn(`window.open(${JSON.stringify(urlOf("/d"))}, "_blank"); "ok"`, false) : "no-target";
  // «появилась в баре» — вкладка с её URL в списке Core (строгий === 4 гонка
  // рендера бара: событие tabs.updated приходит после готовности webview)
  const grew = await waitFor(async () =>
    (await tabsList())?.tabs?.some((t) => t.url === urlOf("/d")) === true, 8000);
  check("5 фоновая вкладка /d появилась в баре", !!grew, `open=${opened}`);
  const dHidden = await waitFor(() => hit("/d") > 0, 8000);
  check("5 фоновая /d грузится скрытой", dHidden > 0, `hits=/d:${hit("/d")}`);
  const actD = await activateUrl(urlOf("/d"));
  const dT = await attach((u) => u.includes("/d"));
  check("5 активация фоновой /d — контент жив", String(await live(dT)).includes("/d"), `act=${actD} live=${await live(dT)}`);

  // 6. сон неактивных; закрытие активной на СПЯЩЕГО соседа — wake из close
  await sleep(7000); // SLEEP_AFTER_SECS=2 + скан + запас
  const lS = await tabsList();
  const sleeping = (lS?.tabs ?? []).filter((t) => t.sleeping).map((t) => t.url);
  check("6 неактивные вкладки уснули", (sleeping.length ?? 0) >= 2, JSON.stringify(sleeping));
  const closedD = await closeUrl(urlOf("/d"));
  // сосед-правый нет → левый: /c (спящий) — обязан проснуться
  const lW = await waitFor(async () => {
    const t = await tabsList();
    return t?.tabs?.find((x) => x.url === urlOf("/c") && !x.sleeping && x.active) ?? null;
  }, 8000);
  const cT = await attach((u) => u.includes("/c"));
  const cLive = await live(cT);
  check("6 закрытие активной /d: спящий сосед /c проснулся и жив",
    !!lW && String(cLive).includes("/c"), `close=${closedD} sleeping=${JSON.stringify(sleeping)} live=${cLive}`);

  // 7. пробуждение спящей кликом (регрессия активации)
  const aT = await activateUrl(urlOf("/b"));
  const bT2 = await attach((u) => u.includes("/b"));
  check("7 пробуждение спящей /b кликом — контент жив", String(await live(bT2)).includes("/b"),
    `act=${aT} live=${await live(bT2)}`);

  const failed = results.filter((r) => !r.ok);
  console.log(`\nИТОГ: ${results.length - failed.length}/${results.length}`);
  fs.writeFileSync(RESULT, JSON.stringify({
    exe: EXE, date: new Date().toISOString(),
    passed: results.length - failed.length, total: results.length, results,
  }, null, 2));
  if (failed.length) process.exitCode = 1;
} finally {
  try { app.kill(); } catch {}
  await killTree();
  try { vite.kill(); } catch {}
  // сирота vite на 5173 валит следующие стенды (грабли 239) — добиваем деревом
  try {
    await run("powershell", ["-NoProfile", "-Command",
      `Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'node.exe' -or $_.Name -eq 'npm.cmd' -or $_.Name -eq 'cmd.exe') -and $_.CommandLine -like '*DuoPulse*dev*' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F }`]);
  } catch {}
  fs.rmSync(tmp, { recursive: true, force: true });
  httpServer.close();
}

// E2E-приёмка duopulse-328 «выбор папки при добавлении закладки — как в
// мобильной версии» (пожелание Артёма: «на windows при добавлении закладки
// выбор папок не очень красиво отображается и сложно понять, что к чему
// относится — сделай так же красиво, как мобильной версии»).
// Диагноз: выбор был нативным popup muda — плоский список с подписями
// «Родитель › Ребёнок», вложенность не видна. Фикс: child-webview панель
// хрома ?panel=star (src/chrome/star-panel.ts) с деревом групп как у
// мобильного шита (duopulse-309).
//
// Живой CDP-прогон (паттерн e2e/bookmarks/bm-hover.mjs: временный APPDATA,
// vite dev, собранный debug-exe), мышь и клавиатура — Input.* по цели
// UI-webview и по цели панели. Сид: Медиа › {Клипы › Трейлеры, Музыка},
// Работа › Проекты, Личное. Проверки:
//   A) клик по звёздочке открывает панель ?panel=star: дерево в порядке
//      групп, отступ по глубине (геометрия padding-left), направляющие
//      («├»/«└»/вертикаль), звезда раздела по умолчанию + пометка, шапка с
//      заголовком и адресом, панель точного размера (без скролла и без
//      пустоты); снимки — панель (CDP) и окно (нативные слои);
//   B) клавиатура: ↓/↓/Enter — закладка во второй строке, панель закрылась,
//      звезда залита;
//   C) клик по строке подгруппы — закладка в ней;
//   D) тумблер: повторный клик по звёздочке закрывает панель без закладки;
//   E) Escape закрывает;
//   F) «Новая группа…»: ввод имени → группа создана, закладка в ней; дубль
//      имени — ошибка строкой в панели, панель жива; «Отмена» возвращает пункт;
//   G) длинное дерево: список прокручивается, шапка и «Новая группа…» на месте;
//   H) консоль UI и панели без ошибок.
// Нагрузка (DP328_STRESS=N): N циклов открыть → клик по строке / ↓+Enter /
//   Escape по кругу → закрылась.
// Результат: e2e/bookmarks/star-panel-last-run.json (gitignore, рантайм).
//
// duopulse-329 — флак ранних прогонов «ввод в панель без эффекта» разобран:
// гонка САМОГО раннего стенда (25.12, до 08:35). Фаза A оставляла панель
// открытой; следующий клик по звезде закрывал её (звезда — тумблер; Core
// скрывает webview сразу, разрушает через 250 мс), цель с готовыми строками
// ещё висела в /json — стенд принимал её за живую и слал ввод в скрытый
// разрушаемый webview: visibilityState=hidden, hasFocus=false, ack нет,
// эффекта нет (DP328_TOGGLED=1 — 8/8). «Только debug» — хронология: ранние
// версии стенда работали лишь с debug-exe, релизный exe появился позже и
// сразу с исправленным стендом. С 08:35 стенд дозакрывает панель и ждёт
// исчезновения цели перед открытием, отсекает скрытые цели — отказов нет
// (329: 3 полных прогона и 240 циклов нагрузки; версии стенда 08:35–08:44 —
// 20/20 повторов по 40/40).
// Диагностика на случай рецидива: трасса документа (PROBE_SRC — ввод, IPC
// Tauri (fetch на ipc.localhost), консоль; sessionStorage — переживает
// перезагрузку документа, записи «doc:» считают документы), монитор цели
// (второе CDP-соединение: навигации, подмены контекста, сетевые ходы IPC) и
// panelDiag — строка с ack-ами ввода, vis/focus, трассой и пробой IPC из
// отказавшего документа; счётчики монитора за прогон — строка «МОН:».
// Режимы: DP328_TOGGLED=1 — гонка фазы B раннего стенда; DP328_RAW=1 — стенд
// ранних прогонов (без дозакрытия, отсева скрытых целей, прогрева и
// успокоения, ожидание цели 600 мс); DP328_NOWARM / DP328_NOSETTLE — снять
// прогрев / успокоение; DP328_MIX=0 — нагрузка только кликами;
// DP328_DELAY_MS — пауза между готовностью строк и вводом.
//
// Запуск:  node e2e/bookmarks/star-panel.mjs [путь-к-duopulse.exe]
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const step = (s) => console.log(`-- шаг: ${s}`);
const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = path.resolve(process.argv[2] || path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe"));
/** debug-exe грузит UI с vite 5173 (поднимаем сами); путь в аргументе —
 *  обычно релизный exe с вшитым UI, vite не нужен. */
const OWN_VITE = !process.argv[2];
const EXE_PS = EXE.replaceAll("/", "\\");
const CDP_PORT = Number(process.env.CDP_PORT || 9279);
const HTTP_PORT = Number(process.env.E2E_328_PORT || 8967);
const LAST_RUN = path.join(ROOT, "e2e", "bookmarks", "star-panel-last-run.json");
const SHOT_PANEL = path.join(os.tmpdir(), "duopulse-328-panel.png");
const SHOT_WINDOW = path.join(os.tmpdir(), "duopulse-328-window.png");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, (err, stdout) => (err ? reject(err) : resolve(String(stdout)))),
  );

/** PS-скрипт снимка окна приложения (нативные слои — меню видно, в отличие
 *  от CDP-кадра одного webview): DPI-aware, паттерн e2e/bookmarks/bm-hover.mjs. */
const shotScript = (file) => `
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class Win32 {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
  public struct R { public int L, T, Rt, B; }
}
"@
[Win32]::SetProcessDPIAware() | Out-Null
$proc = Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" |
  Where-Object { $_.ExecutablePath -eq '${EXE_PS}' } | Select-Object -First 1
$p = Get-Process -Id $proc.ProcessId -ErrorAction Stop
$r = New-Object Win32+R
[Win32]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
[Win32]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
[Win32]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 500
[Win32]::GetWindowRect($p.MainWindowHandle, [ref]$r) | Out-Null
$w = $r.Rt - $r.L; $h = $r.B - $r.T
if ($w -le 0 -or $h -le 0) { throw "пустой прямоугольник окна" }
$b = New-Object System.Drawing.Bitmap($w, $h)
$g = [System.Drawing.Graphics]::FromImage($b)
$g.CopyFromScreen($r.L, $r.T, 0, 0, $b.Size)
$b.Save("${file.replaceAll("\\", "/")}", [System.Drawing.Imaging.ImageFormat]::Png)
`;
/** Снимок с одним повтором: первый PS-запрос изредка падает (прогрев
 *  Add-Type), вторая попытка тем же скриптом проходит. */
const shotWindow = async (file) => {
  for (let i = 0; i < 2; i++) {
    try {
      await run("powershell", ["-NoProfile", "-Command", shotScript(file)]);
      return true;
    } catch (e) {
      console.log(`shot: попытка ${i + 1} не вышла —`, String(e).slice(0, 120));
      await sleep(700);
    }
  }
  return false;
};

const killOurExes = async () => {
  try {
    await run("powershell", [
      "-NoProfile",
      "-Command",
      `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -eq '${EXE_PS}' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F | Out-Null }`,
    ]);
  } catch {
    /* уже мертвы — ок */
  }
};

const results = [];
const consoleLog = [];
/** Закрыть CDP-сокет цели (идемпотентно: сокет разрушенного webview молчит). */
const closeWs = (c) => {
  try {
    c?.mon?.ws.close();
  } catch {
    /* монитор уже мёртв */
  }
  try {
    c?.ws.close();
  } catch {
    /* сокет уже мёртв */
  }
};
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok, extra });
  console.log(`${ok ? "OK" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

/** Трасса документа панели (duopulse-329): ввод (capture-слушатели window),
 *  IPC Tauri (каждый invoke — fetch на ipc.localhost, scripts/ipc-protocol.js
 *  tauri: обёртка window.fetch видит команду, статус и заголовок ответа),
 *  консоль warn/error, ошибки. Пишется в sessionStorage webview — переживает
 *  перезагрузку документа: по записям «doc:» видно, что документ подменился
 *  между готовностью строк и вводом. Ставится на старт КАЖДОГО документа цели
 *  (монитор: Page.addScriptToEvaluateOnNewDocument) и в текущий документ при
 *  подключении. */
const PROBE_SRC = String.raw`(() => {
  if (window.__dp328push) return 1;
  const KEY = "__dp328trace";
  const ev = [];
  window.__dp328ev = ev;
  window.__dp328c = 0;
  const push = (s) => {
    ev.push(s);
    if (ev.length > 16) ev.shift();
    try {
      const a = JSON.parse(sessionStorage.getItem(KEY) || "[]");
      a.push([Math.round(performance.now()), Math.round(performance.timeOrigin), s]);
      sessionStorage.setItem(KEY, JSON.stringify(a.slice(-150)));
    } catch {}
  };
  window.__dp328push = push;
  push("doc:" + location.search.slice(0, 24) + " vis=" + document.visibilityState);
  const name = (el) =>
    el instanceof Element
      ? el.id || (typeof el.className === "string" ? el.className.split(" ")[0] : el.tagName)
      : String(el);
  const gid = (el) => (el && el.dataset && el.dataset.groupId) || "";
  for (const t of ["keydown", "mousedown", "click", "focusin", "pagehide", "visibilitychange"])
    window.addEventListener(
      t,
      (e) =>
        push(
          t +
            ":" +
            (e.key || "") +
            ":" +
            name(e.target) +
            (gid(e.target) ? "#" + gid(e.target) : "") +
            (t === "visibilitychange" ? "=" + document.visibilityState : ""),
        ),
      true,
    );
  document.addEventListener(
    "click",
    (e) => {
      if (e.target instanceof Element && e.target.closest("#starPanelList")) window.__dp328c++;
    },
    true,
  );
  window.addEventListener("error", (e) => push("error:" + String(e.message).slice(0, 90)));
  window.addEventListener("unhandledrejection", (e) => push("rej:" + String(e.reason).slice(0, 90)));
  const origFetch = window.fetch;
  window.fetch = function (u) {
    const url = String((u && u.url) || u);
    if (!/ipc\.localhost/.test(url)) return origFetch.apply(this, arguments);
    const cmd = decodeURIComponent(url.split("/").pop().split("?")[0]);
    push("ipc>:" + cmd);
    return origFetch.apply(this, arguments).then(
      (r) => {
        push("ipc<:" + cmd + ":" + r.status + ":" + r.headers.get("Tauri-Response"));
        return r;
      },
      (e) => {
        push("ipc!:" + cmd + ":" + String(e).slice(0, 70));
        throw e;
      },
    );
  };
  for (const lvl of ["warn", "error"]) {
    const orig = console[lvl].bind(console);
    console[lvl] = (...a) => {
      push(lvl + ":" + a.map((x) => String((x && x.message) || x)).join(" ").slice(0, 110));
      orig(...a);
    };
  }
  return 1;
})()`;

/** Монитор цели панели (второе CDP-соединение той же цели, duopulse-329):
 *  события браузера о документе (навигации, жизненный цикл, подмена
 *  контекста), сетевые ходы IPC (fetch на ipc.localhost — транспорт Tauri),
 *  консоль; трасса PROBE_SRC — на старте каждого нового документа. Журнал —
 *  monitorLog (сброс на каждом открытии панели: нужен хвост фазы отказа). */
const monitorLog = [];
const ipcReq = new Map();
const monNote = (s) => {
  monitorLog.push(`${new Date().toISOString().slice(11, 23)} ${s}`);
  if (monitorLog.length > 500) monitorLog.shift();
  const k = s.split(/[ ><=]/)[0];
  monStats[k] = (monStats[k] ?? 0) + 1;
};
/** Счётчики событий монитора за прогон (печать в итоге): аномалии здоровых
 *  циклов — подмены контекста (ctx-), сбои запросов (fail/ipc!), откат IPC на
 *  postMessage (con.warn) — видны без отказа. */
const monStats = {};
const ipcCmd = (url) => decodeURIComponent(String(url).split("/").pop().split("?")[0]).slice(0, 40);
const onMonitorEvent = (method, p) => {
  if (method === "Network.requestWillBeSent") {
    const u = p.request.url;
    if (/ipc\.localhost/.test(u)) {
      ipcReq.set(p.requestId, ipcCmd(u));
      monNote(`ipc> ${ipcCmd(u)}${p.type === "Preflight" ? " (preflight)" : ""}`);
    } else if (p.type === "Document") monNote(`doc> ${u.slice(0, 100)}`);
    return;
  }
  const cmd = ipcReq.get(p.requestId);
  if (cmd === undefined) {
    if (method === "Page.frameNavigated")
      monNote(`nav ${p.frame.parentId ? "sub" : "main"} ${String(p.frame.url).slice(0, 100)}`);
    else if (method === "Page.navigatedWithinDocument") monNote(`within ${String(p.url).slice(0, 80)}`);
    else if (method === "Page.lifecycleEvent") monNote(`lc ${p.name}`);
    else if (method === "Runtime.executionContextCreated")
      monNote(`ctx+ ${p.context.id}${p.context.auxData?.isDefault ? "" : " aux"}`);
    else if (method === "Runtime.executionContextDestroyed") monNote(`ctx- ${p.executionContextId}`);
    else if (method === "Runtime.executionContextsCleared") monNote("ctx*");
    else if (method === "Inspector.targetCrashed") monNote("CRASHED");
    else if (method === "Runtime.exceptionThrown")
      monNote(`exc ${String(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text).slice(0, 140)}`);
    else if (method === "Runtime.consoleAPICalled" && p.type !== "debug")
      monNote(`con.${p.type} ${p.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 150)}`);
    else if (method === "Network.loadingFailed")
      monNote(`fail ${p.type} ${p.errorText}${p.blockedReason ? " blocked=" + p.blockedReason : ""}`);
    return;
  }
  if (method === "Network.responseReceived")
    monNote(`ipc< ${cmd} ${p.response.status}${p.type === "Preflight" ? " (preflight)" : ""}`);
  else if (method === "Network.loadingFinished") {
    monNote(`ipc= ${cmd} ${p.encodedDataLength}b`);
    ipcReq.delete(p.requestId);
  } else if (method === "Network.loadingFailed") {
    monNote(`ipc! ${cmd} ${p.errorText}${p.blockedReason ? " blocked=" + p.blockedReason : ""}`);
    ipcReq.delete(p.requestId);
  }
};
const attachMonitor = async (t) => {
  let m = null;
  try {
    m = connect(t.webSocketDebuggerUrl, "mon", onMonitorEvent);
    await Promise.race([
      Promise.all([
        m.send("Runtime.enable"),
        m.send("Page.enable"),
        m.send("Page.setLifecycleEventsEnabled", { enabled: true }),
        m.send("Page.addScriptToEvaluateOnNewDocument", { source: PROBE_SRC }),
        m.send("Network.enable"),
      ]),
      sleep(4000).then(() => {
        throw new Error("таймаут");
      }),
    ]);
    return m;
  } catch (e) {
    closeWs(m);
    console.log("warn: монитор панели не встал — " + String(e).slice(0, 80));
    return null;
  }
};
/** Навигации главного фрейма UI-webview (vite reload и пр.) — в журнал прогона. */
const uiNav = [];

function connect(url, tag, onEvent = null) {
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
      // подписчик событий цели (монитор панели, навигации UI — duopulse-329)
      if (onEvent) {
        try {
          onEvent(m.method, m.params);
        } catch {
          /* диагностика не роняет прогон */
        }
      }
      if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
        consoleLog.push(`[${tag}] ` + m.params.args.map((a) => a.value ?? a.description ?? "").join(" "));
      }
      if (m.method === "Runtime.exceptionThrown") {
        consoleLog.push(`[${tag}] EXC: ` + JSON.stringify(m.params.exceptionDetails.exception ?? {}).slice(0, 300));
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
          // таймаут на каждый вызов: сокет разрушенного webview может молчать
          const timer = setTimeout(() => {
            pending.delete(i);
            rej(new Error(`${method}: таймаут CDP`));
          }, 15000);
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
  const evalIn = (expr, awaitPromise = true) =>
    send("Runtime.evaluate", { expression: expr, awaitPromise, returnByValue: true }).then((r) => {
      if (r?.exceptionDetails) {
        const d = r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "?";
        return "EXC: " + String(d).slice(0, 200);
      }
      return r?.result?.value;
    });
  return { ws, send, evalIn, tag };
}

const waitFor = async (fn, ms, stepMs = 100) => {
  for (let end = Date.now() + ms; Date.now() < end; ) {
    const v = await fn();
    if (v) return v;
    await sleep(stepMs);
  }
  return null;
};

const httpServer = http.createServer((req, res) => {
  const n = (req.url || "/").split("?")[0].replace(/\W+/g, " ").trim();
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(
    `<html><head><title>Страница ${n || "start"}</title></head><body style="background:#20303a;color:#fff"><h1>${req.url}</h1></body></html>`,
  );
});
await new Promise((r) => httpServer.listen(HTTP_PORT, "127.0.0.1", r));

// орфан vite на 5173 (упавший прошлый прогон) держит порт — убиваем слушателя
// деревом (грабля fav-refresh) и поднимаем свой. Релизный exe (аргумент
// запуска) несёт UI сам — vite не нужен.
let orphan = 0;
if (OWN_VITE) {
  try {
    const out = await run("powershell", [
      "-NoProfile",
      "-Command",
      "(Get-NetTCPConnection -LocalPort 5173 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess)",
    ]);
    orphan = parseInt(out.trim(), 10) || 0;
  } catch {
    /* порта нет */
  }
  if (orphan > 0) {
    console.log(`warn: 5173 держит орфан vite (pid ${orphan}) — убиваем`);
    await run("taskkill", ["/PID", String(orphan), "/T", "/F"]).catch(() => {});
    await sleep(500);
  }
}
const vite = OWN_VITE
  ? spawn("npm", ["run", "dev"], {
      cwd: ROOT,
      shell: true,
      // лог vite — в %TEMP%: cold-start full-reload (dep optimize) видно по «reloading»
      stdio: ["ignore", fs.openSync(path.join(os.tmpdir(), "duopulse-328-vite.log"), "w"), fs.openSync(path.join(os.tmpdir(), "duopulse-328-vite.log"), "w")],
    })
  : null;
let viteUp = !OWN_VITE;
for (let i = 0; OWN_VITE && i < 60; i++) {
  try {
    await fetch("http://localhost:5173/");
    viteUp = true;
    break;
  } catch {
    await sleep(500);
  }
}
if (!viteUp) console.log("warn: vite на 5173 не поднялся за 30 с");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "duopulse-328-star-"));
await killOurExes();
const app = spawn(EXE, [], {
  stdio: "ignore",
  env: {
    ...process.env,
    APPDATA: tmp,
    DUOPULSE_START_URL: `http://127.0.0.1:${HTTP_PORT}/p1`,
    DUOPULSE_ADBLOCK_LISTS: "",
    DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
    WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
    // WebView2-рантайм игнорирует WEBVIEW2_* env (грабли duopulse-265/VPN-CI):
    // порт CDP — через API-канал DUOPULSE_CDP_PORT
    DUOPULSE_CDP_PORT: String(CDP_PORT),
  },
});

const targets = async () => {
  try {
    return await (await fetch(`http://localhost:${CDP_PORT}/json`)).json();
  } catch {
    return [];
  }
};
/** Цель панели звёздочки (index.html?panel=star&url=…). */
const starTarget = async () =>
  (await targets()).find((x) => x.type === "page" && /panel=star/.test(x.url)) ?? null;

let ui = null;
let panel = null;
let fatal = null;
try {
  step("ждём CDP-цель UI");
  const uiTarget = await waitFor(async () => {
    const list = await targets();
    return list.find((t) => t.type === "page" && /localhost:5173|tauri\.localhost/.test(t.url) && !/panel=/.test(t.url)) ?? null;
  }, 60000);
  check("приложение поднялось (CDP-цель UI)", !!uiTarget, uiTarget?.url ?? "не дождались");
  if (!uiTarget) throw new Error("нет CDP");
  ui = connect(uiTarget.webSocketDebuggerUrl, "ui", (method, p) => {
    if (method === "Page.frameNavigated" && !p.frame.parentId)
      uiNav.push(`${new Date().toISOString().slice(11, 23)} ${String(p.frame.url).slice(0, 90)}`);
  });
  await ui.send("Runtime.enable").catch(() => {});
  await ui.send("Page.enable").catch(() => {});
  await waitFor(() => ui.evalIn(`document.querySelectorAll('.tab').length > 0 ? 1 : 0`, false), 15000);

  const T = `window.__duopulse.tabs`;
  const H = `window.__duopulse.history`;
  // прогрев vite: граф панели грузим заранее, чтобы cold-start full-reload
  // (dep optimize) случился ДО измеряемых фаз (в релизном exe пути нет — мимо)
  // DP328_NOWARM=1 / DP328_NOSETTLE=1 — прогрев и успокоение снять (A/B
  // duopulse-329: ранние прогоны 328 шли без них и флакали). DP328_RAW=1 —
  // стенд ранних прогонов 328 целиком: без прогрева, успокоения, дозакрытия
  // панели перед открытием, отсева скрытых целей и с коротким ожиданием
  // исчезновения цели (600 мс) — режим воспроизведения флака (см. 329).
  // DP328_TOGGLED=1 — точная гонка фазы B раннего стенда (см. ниже), включает RAW.
  const TOGGLED = process.env.DP328_TOGGLED === "1";
  const RAW = TOGGLED || process.env.DP328_RAW === "1";
  const NOWARM = RAW || process.env.DP328_NOWARM === "1";
  const NOSETTLE = RAW || process.env.DP328_NOSETTLE === "1";
  if (OWN_VITE && !NOWARM) {
    await ui.evalIn(`import('/src/chrome/star-panel.ts').then(() => 1).catch(() => 0)`);
    await sleep(4000);
  }
  const pageUrl = (n) => `http://127.0.0.1:${HTTP_PORT}/${n}`;
  const PAGE_TITLE = (n) => `Страница ${n}`;

  // --- сид ----------------------------------------------------------------------
  step("сид: дерево групп Медиа › {Клипы › Трейлеры, Музыка}, Работа › Проекты, Личное");
  const media = await ui.evalIn(`${H}.groupAdd(${JSON.stringify({ name: "Медиа" })})`);
  const clips = await ui.evalIn(`${H}.groupAdd(${JSON.stringify({ name: "Клипы", parentId: media.id })})`);
  await ui.evalIn(`${H}.groupAdd(${JSON.stringify({ name: "Трейлеры", parentId: clips.id })})`);
  const music = await ui.evalIn(`${H}.groupAdd(${JSON.stringify({ name: "Музыка", parentId: media.id })})`);
  const work = await ui.evalIn(`${H}.groupAdd(${JSON.stringify({ name: "Работа" })})`);
  await ui.evalIn(`${H}.groupAdd(${JSON.stringify({ name: "Проекты", parentId: work.id })})`);
  const personal = await ui.evalIn(`${H}.groupAdd(${JSON.stringify({ name: "Личное" })})`);
  const seedGroups = (await ui.evalIn(`${H}.groupList()`)).groups;
  const byName = Object.fromEntries(seedGroups.map((x) => [x.name, x]));
  const defaultGroup = seedGroups.find((x) => x.isDefault);
  // ожидаемый порядок дерева — тот же алгоритм, что groupTreeOrder
  const kids = (pid) =>
    seedGroups.filter((x) => (x.parentId ?? null) === pid).sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  const order = [];
  const walk = (x) => {
    order.push(x);
    for (const k of kids(x.id)) walk(k);
  };
  for (const r of kids(null)) walk(r);

  /** Открыть страницу стенда и дождаться: вкладка активна, заголовок прочитан, звезда видна. */
  const openPage = async (n) => {
    await ui.evalIn(`${T}.open({ url: ${JSON.stringify(pageUrl(n))} }).then(() => 1)`);
    const tab = await waitFor(async () => {
      const res = await ui.evalIn(`${T}.list()`);
      const tabs = Array.isArray(res) ? res : (res?.tabs ?? []);
      const a = tabs.find((x) => x.active && x.url === pageUrl(n)) ?? null;
      return a && a.title === PAGE_TITLE(n) && !a.loading ? a : null;
    }, 15000);
    await waitFor(() => ui.evalIn(`document.getElementById('starBtn').hidden ? null : 1`, false), 8000);
    return tab;
  };
  const starCenter = () =>
    ui.evalIn(
      `(() => { const r = document.getElementById('starBtn').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
      false,
    );
  /** Вводы текущей фазы: «клавиша/клик: за сколько ms CDP подтвердил (ack)
   *  получение» либо noack/err — диагностика отказов (panelDiag, duopulse-329). */
  let lastInput = [];
  /** Ответ CDP ждём недолго (≤4 с): renderer скрывающегося webview (уже
   *  закрывающаяся панель) ввод не акиает — событие считается отправленным,
   *  эффект проверяем в DOM. Возвращает время ack (ms) или -1 (ошибка CDP)
   *  или -2 (нет ответа). */
  const ackRace = (p, t0) => Promise.race([p.then(() => Date.now(), () => -1), sleep(4000).then(() => -2)]).then((r) => (r < 0 ? r : r - t0));
  const ackName = (r) => (r === -2 ? "noack" : r === -1 ? "err" : r + "ms");
  /** Предохранитель ввода в панель (урок duopulse-329): «цель в /json +
   *  строки в DOM» не значит «панель жива» — скрытый закрывающийся webview
   *  держит DOM и строки до разрушения (250 мс) и ввод глотает без ack. Перед
   *  вводом сверяем visibilityState; скрытая цель — ввод не шлём, фаза честно
   *  краснеет с названием причины (режимы RAW/TOGGLED шлют и в скрытую — они
   *  для воспроизведения). Возвращает null (видима) или причину. */
  const hiddenPanel = async (ws) => {
    if (RAW || ws.tag !== "panel") return null;
    const v = await Promise.race([
      ws.evalIn(`document.visibilityState`, false).catch(() => "ошибка CDP"),
      sleep(2000).then(() => "таймаут CDP"),
    ]);
    return v === "visible" ? null : `цель панели не видима (${v}) — ввод не отправлялся`;
  };
  const click = async (ws, p) => {
    const hidden = await hiddenPanel(ws);
    if (hidden) {
      lastInput.push(`клик:ПРОПУЩЕН (${hidden})`);
      return hidden;
    }
    const t0 = Date.now();
    const one = (type, extra) =>
      ackRace(ws.send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, ...extra }), t0);
    const a = await one("mouseMoved", {});
    const b = await one("mousePressed", { button: "left", clickCount: 1 });
    const c = await one("mouseReleased", { button: "left", clickCount: 1 });
    const s = `клик(${Math.round(p.x)},${Math.round(p.y)}) move/press/release=${ackName(a)}/${ackName(b)}/${ackName(c)}`;
    lastInput.push(s);
    return a >= 0 && b >= 0 && c >= 0 ? ackName(c) : s;
  };
  /** Клавиша в цель; возвращает время ack keyDown (или -1/-2, см. ackRace). */
  const key = async (ws, k, code, vk, text) => {
    const hidden = await hiddenPanel(ws);
    if (hidden) {
      lastInput.push(`${k}:ПРОПУЩЕН (${hidden})`);
      return false;
    }
    const t0 = Date.now();
    const r = await ackRace(
      ws.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: k,
        code,
        windowsVirtualKeyCode: vk,
        ...(text ? { text, unmodifiedText: text } : {}),
      }),
      t0,
    );
    lastInput.push(`${k}:${ackName(r)}`);
    if (r === -2) console.log(`key ${k}: CDP не ответил за 4 с — продолжаем по DOM`);
    await ackRace(ws.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk }), Date.now());
    return r >= 0;
  };
  /** Соединение с панелью: мёртвые цели прошлых открытий обходятся пробой. */
  const connectStar = async () => {
    for (let i = 0; i < 3; i++) {
      const t = await starTarget();
      if (!t) return null;
      try {
        const c = connect(t.webSocketDebuggerUrl, "panel");
        await Promise.race([c.send("Runtime.enable"), sleep(4000).then(() => {
          throw new Error("мёртвая цель");
        })]);
        // цель ещё в /json, но панель уже закрывается (скрыта) — не наша
        const vis = await c.evalIn(`document.visibilityState`, false);
        // скрытая цель — закрывающаяся панель (не наша); RAW берёт и её
        if (vis === "visible" || RAW) {
          // трасса — в текущий документ сразу; монитор (события CDP цели,
          // трасса на старте новых документов) — вторым соединением (329)
          await c.evalIn(PROBE_SRC, false).catch(() => null);
          c.mon = await attachMonitor(t);
          return c;
        }
        closeWs(c);
        throw new Error("скрытая цель");
      } catch {
        await sleep(400);
      }
    }
    return null;
  };
  const noStar = () => waitFor(async () => ((await starTarget()) ? null : true), RAW ? 600 : 6000);
  /** Диагностика отказа панели (duopulse-329), одна строка: ack-и ввода,
   *  состояние документа и трасса (sessionStorage — переживает перезагрузку
   *  документа, записи «doc:» считают документы цели), список целей панели,
   *  хвост журнала монитора (навигации, подмены контекста, сетевые ходы IPC).
   *  В конце — проба IPC из того же документа (команда ui_panel_close):
   *  «ipc:hang» = канал документа мёртв; «ipc:ok» и закрытие — извне всё
   *  работает, отказ локален во вводе или документе панели. */
  const targetsInfo = async () =>
    (await targets())
      .filter((x) => /panel=/.test(x.url))
      .map((x) => `${x.type}:${String(x.id).slice(0, 6)}:${x.url.replace(/^.*\?/, "?").slice(0, 44)}`)
      .join(" ") || "нет";
  const panelDiag = async (origin0) => {
    const head = `ввод=[${lastInput.join(" | ")}]`;
    lastInput = [];
    const tail = `цели: ${await targetsInfo()} | мон: ${monitorLog.slice(-45).join(" ; ")}`;
    const p = await connectStar();
    if (!p) return `${head} — цели нет | ${tail}`;
    const d = await p.evalIn(
      `JSON.stringify({ vis: document.visibilityState, focus: document.hasFocus(), reloaded: performance.timeOrigin !== ${Number(origin0)}, state: document.readyState, rows: document.querySelectorAll('#starPanelList .star-panel-row').length, active: document.activeElement?.dataset?.groupId ?? document.activeElement?.id ?? document.activeElement?.tagName, clicks: window.__dp328c ?? -1, ev: window.__dp328ev ?? null, docs: (() => { try { return JSON.parse(sessionStorage.getItem("__dp328trace") || "[]").filter((e) => /^doc:/.test(e[2])).length; } catch { return -1; } })(), trace: (() => { try { return JSON.parse(sessionStorage.getItem("__dp328trace") || "[]"); } catch { return null; } })() })`,
      false,
    );
    const probe = await p.evalIn(
      `Promise.race([window.__TAURI_INTERNALS__.invoke('ui_panel_close').then(() => 'ipc:ok', (e) => 'ipc:err:' + String(e).slice(0, 60)), new Promise((r) => setTimeout(() => r('ipc:hang'), 3000))])`,
    );
    closeWs(p);
    const closed = await noStar();
    return `${head} ${String(d)} | проба ${probe}, закрыта извне: ${closed ? "да" : "НЕТ"} | ${tail}`;
  };
  const starred = () =>
    waitFor(() => ui.evalIn(`document.getElementById('starBtn').dataset.on === 'true' ? 1 : null`, false), 6000);
  const bookmarksIn = (groupId, n) =>
    ui.evalIn(`${H}.bookmarkList(${JSON.stringify({ query: null, offset: 0, limit: 100, groupId })})`).then(
      (r) => (r && Array.isArray(r.bookmarks) ? r.bookmarks.some((b) => b.url === pageUrl(n)) : String(r).slice(0, 120)),
    );
  const isStarredNow = () =>
    ui.evalIn(`document.getElementById('starBtn').dataset.on === 'true'`, false);

  /** Открыть панель для активной страницы: клик по звезде → цель → строки готовы. */
  let uiOrigin = await ui.evalIn(`performance.timeOrigin`, false);
  /** UI-webview перезагрузился? (vite full-reload на холодном старте — грабля
   *  090: слушатели хрома теряются, клик уходит в пустоту.) */
  const uiReloaded = async () => {
    const now = await ui.evalIn(`performance.timeOrigin`, false);
    if (now === uiOrigin) return false;
    uiOrigin = now;
    console.log("warn: UI-webview перезагрузился (vite) — ждём хром, повторяем клик");
    await waitFor(
      () =>
        ui.evalIn(
          `document.querySelectorAll('.tab').length > 0 && !document.getElementById('starBtn').hidden ? 1 : null`,
          false,
        ),
      15000,
    );
    await sleep(800);
    return true;
  };
  const openStar = async (minRows) => {
    // журналы — с чистого листа: диагностика отказа читает хвост своей фазы
    monitorLog.length = 0;
    ipcReq.clear();
    lastInput = [];
    // клик по звёздочке — тумблер: фаза стартует с закрытой панелью (RAW —
    // как ранний стенд 328: без дозакрытия и без проверки перезагрузки UI)
    if (!RAW && (await starTarget())) {
      await ui.evalIn(`window.__TAURI_INTERNALS__.invoke('ui_panel_close').then(() => 1)`);
      await noStar();
    }
    if (!RAW) await uiReloaded();
    const opened = () => waitFor(async () => ((await starTarget()) ? 1 : null), 8000);
    await click(ui, await starCenter());
    if (!(await opened())) {
      // клик мог уйти в пустоту (перезагрузка UI) — один повтор
      if (!(await uiReloaded())) {
        console.log(
          "diag: панель не открылась — " +
            (await ui.evalIn(
              `JSON.stringify({ on: document.getElementById('starBtn')?.dataset.on, hidden: document.getElementById('starBtn')?.hidden, active: document.activeElement?.id ?? document.activeElement?.className })`,
              false,
            )),
        );
        return null;
      }
      await click(ui, await starCenter());
      if (!(await opened())) return null;
    }
    const p = await connectStar();
    if (!p) {
      console.log(
        "diag: цель панели скрыта/мертва при подключении — " +
          JSON.stringify((await targets()).filter((x) => /panel=star/.test(x.url)).length),
      );
      return null;
    }
    const ready = await waitFor(
      () => p.evalIn(`document.querySelectorAll('#starPanelList .star-panel-row').length >= ${minRows} ? 1 : null`, false),
      20000,
    );
    if (!ready) {
      // panel-boot грузит модуль с самоспасением (3 попытки по 15 с) — дольше
      // ждать смысла нет; обычно так проявляется висящий import vite (грабля 090)
      console.log(
        `diag: панель без строк за 20 с — ` +
          (await p.evalIn(
            `JSON.stringify({ rows: document.querySelectorAll('#starPanelList .star-panel-row').length, vis: document.visibilityState })`,
            false,
          )),
      );
      closeWs(p);
      return null;
    }
    // документ панели должен успокоиться: перезагрузка документа (vite
    // full-reload) рвёт слушателей и глотает клавиши (грабля 090); DP328_NOSETTLE=1
    // — успокоение снять (A/B duopulse-329)
    for (let i = 0; !NOSETTLE && i < 6; i++) {
      const a = await p.evalIn(`performance.timeOrigin`, false);
      await sleep(450);
      const b = await p.evalIn(`performance.timeOrigin`, false);
      if (a === b) break;
      await waitFor(
        () => p.evalIn(`document.querySelectorAll('#starPanelList .star-panel-row').length >= 1 ? 1 : null`, false),
        6000,
      );
    }
    return p;
  };
  const rowsSnap = (p) =>
    p.evalIn(
      `(() => [...document.querySelectorAll('#starPanelList .star-panel-row')].map((r) => { const cs = getComputedStyle(r); const name = r.querySelector('.star-panel-name'); const badge = r.querySelector('.star-panel-badge'); return { id: Number(r.dataset.groupId), depth: Number(r.dataset.depth), d: r.style.getPropertyValue('--d').trim(), name: (name.firstChild && name.firstChild.nodeType === 3 ? name.firstChild.textContent : name.textContent).trim(), badge: badge ? badge.textContent : null, label: r.getAttribute('aria-label'), tip: r.getAttribute('title'), pad: Math.round(parseFloat(cs.paddingLeft)), guides: [...r.querySelectorAll('.star-tree > i')].map((i) => i.className || '|'), def: r.hasAttribute('data-default') }; }))()`,
      false,
    );
  /** Центр строки (с доводкой в прокрутку). */
  const rowCenter = (p, id) =>
    p.evalIn(
      `(() => { const r = document.querySelector('#starPanelList .star-panel-row[data-group-id="${id}"]'); if (!r) return null; r.scrollIntoView({ block: 'nearest' }); const b = r.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`,
      false,
    );
  /** Центр видимого элемента панели по селектору. */
  const elCenter = (p, sel) =>
    p.evalIn(
      `(() => { const r = document.querySelector(${JSON.stringify(sel)}); if (!r || r.hidden) return null; const b = r.getBoundingClientRect(); return b.width > 0 ? { x: b.left + b.width / 2, y: b.top + b.height / 2 } : null; })()`,
      false,
    );
  const panelShot = async (p) => {
    const r = await p.send("Page.captureScreenshot", { format: "png" }).catch(() => null);
    if (r?.data) fs.writeFileSync(SHOT_PANEL, Buffer.from(r.data, "base64"));
    return !!r?.data;
  };

  // Режим нагрузки (DP328_STRESS=N): N циклов «открыть панель → действие →
  // закрылась» с диагностикой каждого отказа — охота на флаки ввода. Действия
  // чередуются по кругу (DP328_MIX=0 — только клик): клик по строке, ↓+Enter,
  // Escape — отказы 328 шли во всех трёх. DP328_DELAY_MS — пауза между
  // готовностью строк и вводом (A/B: зависит ли отказ от «скорости» ввода).
  const STRESS = Number(process.env.DP328_STRESS || 0);
  const DELAY = Number(process.env.DP328_DELAY_MS || 0);
  const MIX = process.env.DP328_MIX !== "0";
  if (STRESS > 0 && TOGGLED) {
    // Воспроизведение фазы B РАННЕГО стенда 328 (duopulse-329): панель после
    // предыдущей фазы НЕ закрыта, стенд снова кликает по звезде — тумблер её
    // закрывает, стенд цепляется к закрывающейся цели и шлёт ввод туда
    // (строки «готовы», ack нет, эффекта нет). Данные каждого цикла — в extra.
    step(`тумблер-режим: ${STRESS} циклов «панель открыта → клик по звезде → ввод в цель тумблера»`);
    const slowNoStar = () => waitFor(async () => ((await starTarget()) ? null : true), 6000);
    await openPage("s1");
    for (let i = 1; i <= STRESS; i++) {
      await ui.evalIn(`window.__TAURI_INTERNALS__.invoke('ui_panel_close').then(() => 1)`);
      await slowNoStar();
      const first = await openStar(seedGroups.length);
      if (!first) {
        check(`тумблер ${i}: панель открылась`, false, "openStar → null");
        continue;
      }
      const open = String(await first.evalIn(`document.visibilityState`, false));
      closeWs(first); // панель остаётся ОТКРЫТОЙ — как после фазы A раннего стенда
      const again = await openStar(seedGroups.length);
      let at = "стенд не подключился (тумблер закрыл панель раньше)";
      let ack = "-";
      if (again) {
        at = String(
          await Promise.race([
            again.evalIn(
              `JSON.stringify({ vis: document.visibilityState, focus: document.hasFocus(), rows: document.querySelectorAll('#starPanelList .star-panel-row').length, url: location.search.slice(0, 34) })`,
              false,
            ),
            sleep(3000).then(() => "таймаут CDP (цель разрушена)"),
          ]),
        );
        await sleep(400); // как ранний стенд: раскладка/шрифты после рендера строк
        ack = String(await key(again, "Enter", "Enter", 13, "\r"));
        closeWs(again);
      }
      await sleep(1200);
      check(
        `тумблер ${i}: клик по звезде при открытой панели закрыл её (тумблер); ввод в закрывающуюся цель — без эффекта`,
        !(await starTarget()),
        `открытая=${open} при вводе=${at} ack=${ack} ввод=[${lastInput.join(" | ")}] через 1,2 с цели: ${await targetsInfo()} | мон: ${monitorLog.slice(-16).join(" ; ")}`,
      );
    }
  } else if (STRESS > 0 && RAW) {
    // Воспроизведение гонки РАННЕГО стенда 328 (duopulse-329): после действия
    // исчезновения цели не ждём и открываем панель тут же на той же странице
    // (Escape — закладки нет, клик по звезде снова ОТКРЫВАЕТ). Клик по звезде
    // попадает в ещё закрывающуюся панель: цель «есть», строки «готовы» —
    // ввод уходит в скрытый документ. Отказ = через 1,2 с после ввода ВИДИМАЯ
    // панель всё ещё открыта (симптом 328: ack есть, эффекта нет). Остаток
    // убираем командой из UI, чтобы следующий цикл стартовал с чистого листа.
    step(`сырой режим: ${STRESS} циклов открыть → Escape → тут же открыть снова`);
    const slowNoStar = () => waitFor(async () => ((await starTarget()) ? null : true), 6000);
    await openPage("s1");
    for (let i = 1; i <= STRESS; i++) {
      panel = await openStar(seedGroups.length);
      if (!panel) {
        check(`сырой ${i}: панель подключилась`, false, "openStar → null");
        await ui.evalIn(`window.__TAURI_INTERNALS__.invoke('ui_panel_close').then(() => 1)`);
        await slowNoStar();
        continue;
      }
      const at = await panel.evalIn(
        `JSON.stringify({ vis: document.visibilityState, focus: document.hasFocus(), rows: document.querySelectorAll('#starPanelList .star-panel-row').length })`,
        false,
      );
      await key(panel, "Escape", "Escape", 27);
      closeWs(panel);
      panel = null;
      await sleep(1200);
      let left = "цели нет";
      const d = await connectStar();
      if (d) {
        left = String(
          await d.evalIn(
            `JSON.stringify({ vis: document.visibilityState, rows: document.querySelectorAll('#starPanelList .star-panel-row').length, docs: (() => { try { return JSON.parse(sessionStorage.getItem("__dp328trace") || "[]").filter((e) => /^doc:/.test(e[2])).length; } catch { return -1; } })() })`,
            false,
          ),
        );
        closeWs(d);
      }
      const leftVisible = d && /"vis":"visible"/.test(left);
      check(
        `сырой ${i}: Escape закрыл панель (гонка раннего стенда)`,
        !leftVisible,
        `при вводе ${at} ввод=[${lastInput.join(" | ")}] через 1,2 с: ${left}` +
          (leftVisible
            ? ` | цели: ${await targetsInfo()} | мон: ${monitorLog.slice(-40).join(" ; ")}`
            : ""),
      );
      if (d) {
        await ui.evalIn(`window.__TAURI_INTERNALS__.invoke('ui_panel_close').then(() => 1)`);
        await slowNoStar();
      }
    }
  } else if (STRESS > 0) {
    step(`нагрузка: ${STRESS} циклов открыть → ${MIX ? "клик по строке / ↓+Enter / Escape по кругу" : "клик по строке"}`);
    const gidOf = (i) => order[i % order.length].id;
    for (let i = 1; i <= STRESS; i++) {
      const act = MIX ? ["click", "enter", "escape"][i % 3] : "click";
      const actName = { click: "клик по строке", enter: "↓+Enter", escape: "Escape" }[act];
      // страница каждого цикла — своя: закладанную этим же стендом страницу
      // клик по звезде СНЯЛА бы (тумблер закладки), панели не будет
      await openPage(`s${i}`);
      panel = await openStar(seedGroups.length);
      if (!panel) {
        check(`нагрузка ${i}: панель открылась`, false, "openStar → null");
        continue;
      }
      if (DELAY) await sleep(DELAY);
      const gid = gidOf(i);
      const origin = await panel.evalIn(`performance.timeOrigin`, false);
      const visBefore = await panel.evalIn(
        `JSON.stringify({ vis: document.visibilityState, focus: document.hasFocus() })`,
        false,
      );
      let info = "";
      if (act === "click") {
        const pt = await rowCenter(panel, gid);
        const hit = await panel.evalIn(
          `(() => { const el = document.elementFromPoint(${pt?.x ?? -1}, ${pt?.y ?? -1}); return el ? (el.closest('.star-panel-row')?.dataset.groupId ?? el.className ?? el.tagName) : null; })()`,
          false,
        );
        info = `hit=${hit} pt=${JSON.stringify(pt)}`;
        await click(panel, pt);
      } else if (act === "enter") {
        for (let k = 0; k < 1 + (i % 3); k++) await key(panel, "ArrowDown", "ArrowDown", 40);
        await key(panel, "Enter", "Enter", 13, "\r");
      } else await key(panel, "Escape", "Escape", 27);
      const t0 = Date.now();
      closeWs(panel);
      panel = null;
      const closed = await noStar();
      const dt = Date.now() - t0;
      if (closed) {
        check(`нагрузка ${i}: ${actName} закрыл панель`, true, `${info} ${visBefore} ввод=[${lastInput.join(" | ")}] закрытие за ≤${dt} мс`);
        continue;
      }
      check(`нагрузка ${i}: ${actName} закрыл панель`, false, `${info} до=${visBefore} — ` + (await panelDiag(origin)));
    }
  } else {
  // --- A -------------------------------------------------------------------------
  step("A) панель по клику на звёздочку: дерево, отступы, направляющие, шапка");
  const tab1 = await openPage("p1");
  check("A) страница стенда открыта, заголовок вкладки прочитан", !!tab1, tab1?.title ?? "не дождались");
  panel = await openStar(seedGroups.length);
  check("A) клик по звёздочке открыл панель ?panel=star", !!panel, (await starTarget())?.url?.slice(0, 90) ?? "панели нет");
  let rows = [];
  if (panel) {
    const target = await starTarget();
    check(
      "A) панель открыта для адреса страницы (query url=)",
      decodeURIComponent((new URL(target.url).searchParams.get("url") ?? "").toString()) === pageUrl("p1"),
      new URL(target.url).searchParams.get("url") ?? "?",
    );
    rows = (await rowsSnap(panel)) ?? [];
    check("A) строк — по числу групп", rows.length === seedGroups.length, `${rows.length}/${seedGroups.length}`);
    check("A) порядок дерева: подгруппы следом за родителем", JSON.stringify(rows.map((r) => r.name)) === JSON.stringify(order.map((x) => x.name)), rows.map((r) => r.name).join(" | "));
    const depthOk = rows.every((r) => r.depth === byName[r.name].depth && r.d === String(r.depth));
    check("A) глубина строки — как у группы (data-depth и --d)", depthOk, rows.map((r) => `${r.name}:${r.depth}/${r.d}`).join(" "));
    const base = rows.find((r) => r.depth === 1)?.pad ?? 0;
    const padOk = rows.every((r) => r.pad === base + (r.depth - 1) * 18);
    check("A) отступ геометрией: +18px за уровень глубины", padOk, rows.map((r) => `${r.name}:${r.pad}`).join(" "));
    const gOf = (name) => rows.find((r) => r.name === name)?.guides ?? null;
    check(
      "A) направляющие: «├» у Клипов (ниже сестра Музыка), «└» у Музыки и Проектов, у Трейлеров — вертикаль под Медиа + «└»",
      JSON.stringify(gOf("Клипы")) === JSON.stringify(["t"]) &&
        JSON.stringify(gOf("Музыка")) === JSON.stringify(["e"]) &&
        JSON.stringify(gOf("Проекты")) === JSON.stringify(["e"]) &&
        JSON.stringify(gOf("Трейлеры")) === JSON.stringify(["|", "e"]) &&
        ["Избранное", "Личное", "Медиа", "Работа"].every((n) => Array.isArray(gOf(n)) && gOf(n).length === 0),
      ["Клипы", "Музыка", "Проекты", "Трейлеры"].map((n) => `${n}:${JSON.stringify(gOf(n))}`).join(" "),
    );
    const def = rows.find((r) => r.def) ?? null;
    check(
      "A) раздел по умолчанию: флаг, звезда-иконка, пометка «(по умолчанию)» и путь с ней в aria-label",
      !!def &&
        def.name === defaultGroup.name &&
        typeof def.badge === "string" &&
        /\(по умолчанию\)/.test(def.badge) &&
        def.label === `${def.name} (по умолчанию)`,
      def ? `«${def.name}» badge=«${def.badge}» label=«${def.label}»` : "нет строки data-default",
    );
    const sub = rows.find((r) => r.name === "Музыка") ?? {};
    const grand = rows.find((r) => r.name === "Трейлеры") ?? {};
    check(
      "A) путь раздела: подгруппа «Медиа › Музыка», внука «Медиа › Клипы › Трейлеры» — в подсказке и aria-label",
      sub.tip === "Медиа › Музыка" && sub.label === "Медиа › Музыка" && grand.tip === "Медиа › Клипы › Трейлеры" && grand.label === grand.tip,
      `${sub.tip} / ${grand.tip}`,
    );
    const head = await panel.evalIn(
      `(() => ({ page: document.getElementById('starPanelPage').textContent, url: document.getElementById('starPanelUrl').textContent, tip: document.getElementById('starPanelUrl').title }))()`,
      false,
    );
    check("A) шапка: заголовок страницы и её адрес", head?.page === PAGE_TITLE("p1") && head?.tip === pageUrl("p1") && !!head?.url, JSON.stringify(head));
    const fit = await panel.evalIn(
      `(() => { const p = document.getElementById('starPanel').getBoundingClientRect(); const l = document.getElementById('starPanelList'); return { panelH: Math.round(p.height), winH: window.innerHeight, scroll: l.scrollHeight - l.clientHeight, newHidden: document.getElementById('starPanelNew').hidden, formHidden: document.getElementById('starPanelForm').hidden }; })()`,
      false,
    );
    check(
      "A) панель точного размера: окно = разметка, список без скролла, «Новая группа…» на месте (форма скрыта)",
      !!fit && Math.abs(fit.panelH - fit.winH) <= 2 && fit.scroll <= 1 && fit.newHidden === false && fit.formHidden === true,
      JSON.stringify(fit),
    );
    check("A) снимок панели (CDP)", await panelShot(panel), SHOT_PANEL);
    check("A) снимок окна (нативные слои)", await shotWindow(SHOT_WINDOW), SHOT_WINDOW);
  }
  closeWs(panel);
  panel = null;
  await ui.evalIn(`window.__TAURI_INTERNALS__.invoke('ui_panel_close').then(() => 1)`);
  check("A) панель закрылась (команда ui_panel_close)", !!(await noStar()));

  // --- B -------------------------------------------------------------------------
  step("B) клавиатура: ↓/↓/Enter");
  panel = await openStar(seedGroups.length);
  if (panel) {
    const origin = await panel.evalIn(`performance.timeOrigin`, false);
    await key(panel, "ArrowDown", "ArrowDown", 40);
    await key(panel, "ArrowDown", "ArrowDown", 40);
    const active = await panel.evalIn(
      `(() => { const a = document.activeElement; return a && a.classList.contains('star-panel-row') ? a.dataset.groupId : null; })()`,
      false,
    );
    check("B) ↓/↓ — фокус на второй строке дерева", Number(active) === order[1].id, `active=${active}, ждём ${order[1].id}`);
    await key(panel, "Enter", "Enter", 13, "\r");
    closeWs(panel);
    panel = null;
    const closedB = await noStar();
    check("B) Enter закрыл панель", !!closedB, closedB ? "" : await panelDiag(origin));
  }
  check("B) звезда залита", !!(await starred()));
  check(`B) закладка — во второй строке дерева («${order[1].name}»)`, (await bookmarksIn(order[1].id, "p1")) === true, `группа ${order[1].name}`);

  // --- C -------------------------------------------------------------------------
  step("C) клик по строке подгруппы");
  await openPage("p2");
  panel = await openStar(seedGroups.length);
  let originC = 0;
  if (panel) {
    originC = await panel.evalIn(`performance.timeOrigin`, false);
    const c = await rowCenter(panel, music.id);
    await click(panel, c);
    closeWs(panel);
    panel = null;
  }
  const closedC = await noStar();
  check("C) панель закрылась после выбора", !!closedC, closedC ? "" : await panelDiag(originC));
  check("C) закладка — в выбранной подгруппе «Медиа › Музыка»", (await bookmarksIn(music.id, "p2")) === true);
  check("C) звезда залита", !!(await starred()));

  // --- D -------------------------------------------------------------------------
  step("D) тумблер: повторный клик по звёздочке");
  await openPage("p3");
  panel = await openStar(seedGroups.length);
  if (panel) {
    await click(ui, await starCenter());
    closeWs(panel);
    panel = null;
  }
  check("D) повторный клик по звёздочке закрыл панель", !!(await noStar()));
  check("D) закладки не появилось", (await bookmarksIn(null, "p3")) === false && (await isStarredNow()) === false);

  // --- E -------------------------------------------------------------------------
  step("E) Escape");
  await openPage("p4");
  panel = await openStar(seedGroups.length);
  if (panel) {
    const origin = await panel.evalIn(`performance.timeOrigin`, false);
    await key(panel, "Escape", "Escape", 27);
    closeWs(panel);
    panel = null;
    const closedE = await noStar();
    check("E) Escape закрыл панель", !!closedE, closedE ? "" : await panelDiag(origin));
  }
  check("E) закладки не появилось", (await isStarredNow()) === false);

  // --- F -------------------------------------------------------------------------
  step("F) «Новая группа…»: создание раздела и закладка в нём; дубль имени; отмена");
  await openPage("p5");
  panel = await openStar(seedGroups.length);
  if (panel) {
    await click(panel, await elCenter(panel, "#starPanelNew"));
    const formOn = await panel.evalIn(
      `(() => ({ form: !document.getElementById('starPanelForm').hidden, focus: document.activeElement && document.activeElement.id, fit: (() => { const p = document.getElementById('starPanel').getBoundingClientRect(); return Math.round(p.height) - window.innerHeight; })() }))()`,
      false,
    );
    check("F) «Новая группа…» открыла форму с фокусом в поле, панель не прыгнула", formOn?.form === true && formOn?.focus === "starPanelName" && Math.abs(formOn?.fit ?? 99) <= 2, JSON.stringify(formOn));
    await panel.send("Input.insertText", { text: "Черновики 328" });
    const typed = await panel.evalIn(`document.getElementById('starPanelName').value`, false);
    check("F) имя вводится с клавиатуры", typed === "Черновики 328", String(typed));
    await click(panel, await elCenter(panel, "#starPanelForm button[type=submit]"));
    closeWs(panel);
    panel = null;
  }
  check("F) панель закрылась после создания", !!(await noStar()));
  check("F) звезда залита", !!(await starred()));
  const drafts = ((await ui.evalIn(`${H}.groupList()`)).groups ?? []).find((x) => x.name === "Черновики 328") ?? null;
  check("F) группа создана (в корне)", !!drafts && (drafts.parentId ?? null) === null, JSON.stringify(drafts));
  check("F) закладка — в новой группе", !!drafts && (await bookmarksIn(drafts.id, "p5")) === true);

  await openPage("p6");
  panel = await openStar(seedGroups.length + 1);
  if (panel) {
    await click(panel, await elCenter(panel, "#starPanelNew"));
    await panel.send("Input.insertText", { text: "Работа" });
    await click(panel, await elCenter(panel, "#starPanelForm button[type=submit]"));
    const errState = await waitFor(
      () =>
        panel.evalIn(
          `(() => { const e = document.getElementById('starPanelError'); return e.hidden ? null : { text: e.textContent, form: !document.getElementById('starPanelForm').hidden, disabled: document.querySelector('#starPanelForm button[type=submit]').disabled }; })()`,
          false,
        ),
      5000,
    );
    check("F) дубль имени — ошибка строкой в панели, форма жива", !!errState && /Не сохранено/.test(errState.text) && errState.form === true && errState.disabled === false, JSON.stringify(errState));
    await panelShot(panel);
    check("F) панель не закрылась после ошибки", !!(await starTarget()));
    await click(panel, await elCenter(panel, "#starPanelCancel"));
    const cancelled = await panel.evalIn(
      `(() => ({ form: document.getElementById('starPanelForm').hidden, btn: document.getElementById('starPanelNew').hidden, err: document.getElementById('starPanelError').hidden }))()`,
      false,
    );
    check("F) «Отмена» вернула пункт «Новая группа…» и сняла ошибку", cancelled?.form === true && cancelled?.btn === false && cancelled?.err === true, JSON.stringify(cancelled));
    await key(panel, "Escape", "Escape", 27);
    closeWs(panel);
    panel = null;
  }
  check("F) закладки у страницы с отменённой группой нет", (await isStarredNow()) === false);

  // --- G -------------------------------------------------------------------------
  step("G) длинное дерево: прокрутка списка, шапка и «Новая группа…» закреплены");
  for (let i = 1; i <= 18; i++) await ui.evalIn(`${H}.groupAdd(${JSON.stringify({ name: `Длинная ${String(i).padStart(2, "0")}` })})`);
  await openPage("p7");
  const total = seedGroups.length + 1 + 18;
  panel = await openStar(total);
  let originG = 0;
  if (panel) {
    originG = await panel.evalIn(`performance.timeOrigin`, false);
    const before = await panel.evalIn(
      `(() => { const l = document.getElementById('starPanelList'); const head = document.getElementById('starPanelPage').getBoundingClientRect().top; const foot = document.getElementById('starPanelNew').getBoundingClientRect().top; return { overflow: l.scrollHeight - l.clientHeight, head, foot, winH: window.innerHeight, panelH: Math.round(document.getElementById('starPanel').getBoundingClientRect().height) }; })()`,
      false,
    );
    await panel.evalIn(`document.getElementById('starPanelList').scrollTop = 100000; 1`, false);
    await sleep(300);
    const after = await panel.evalIn(
      `(() => { const l = document.getElementById('starPanelList'); const rows = document.querySelectorAll('#starPanelList .star-panel-row'); const last = rows[rows.length - 1].getBoundingClientRect(); const lb = l.getBoundingClientRect(); return { top: l.scrollTop, lastBottom: Math.round(last.bottom), listBottom: Math.round(lb.bottom), rows: rows.length }; })()`,
      false,
    );
    check(
      "G) список прокручивается внутри панели (шапка и пункт на месте), последняя строка достижима",
      before?.overflow > 0 &&
        before?.panelH <= before?.winH + 1 &&
        after?.top > 0 &&
        after?.lastBottom <= after?.listBottom + 1 &&
        after?.rows === total &&
        Math.abs((await panel.evalIn(`document.getElementById('starPanelNew').getBoundingClientRect().top`, false)) - before.foot) <= 1 &&
        Math.abs((await panel.evalIn(`document.getElementById('starPanelPage').getBoundingClientRect().top`, false)) - before.head) <= 1,
      `overflow=${before?.overflow}, scrollTop=${after?.top}, последняя строка ${after?.lastBottom}≤${after?.listBottom}, окно ${before?.panelH}/${before?.winH}`,
    );
    await panelShot(panel);
    await key(panel, "Escape", "Escape", 27);
    closeWs(panel);
    panel = null;
  }
  const closedG = await noStar();
  check("G) Escape закрыл длинную панель", !!closedG, closedG ? "" : await panelDiag(originG));
  }
} catch (e) {
  fatal = String(e?.stack ?? e).slice(0, 600);
  console.log("FATAL:", fatal);
} finally {
  closeWs(panel);
  closeWs(ui);
  await killOurExes();
  if (vite) await run("taskkill", ["/PID", String(vite.pid), "/T", "/F"]).catch(() => {});
  // keep-alive соединения вкладок держат close() навсегда — рвём их явно
  httpServer.closeAllConnections();
  httpServer.close();
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* webview2 держит файлы — временная папка в %TEMP%, уйдёт чисткой */
  }
}

// --- H ---------------------------------------------------------------------------
const errors = consoleLog.filter((l) => !/favicon|ERR_BLOCKED/.test(l));
check("H) консоль UI и панели без ошибок", errors.length === 0, errors.slice(0, 4).join(" || "));

const passed = results.filter((r) => r.ok).length;
console.log(`\nИТОГ: ${passed}/${results.length}${fatal ? ` — АВАРИЙНОЕ ЗАВЕРШЕНИЕ: ${fatal.slice(0, 200)}` : ""}`);
console.log(`МОН: ${JSON.stringify(monStats)}`);
fs.writeFileSync(LAST_RUN, JSON.stringify({ at: new Date().toISOString(), exe: EXE, fatal, results, consoleLog, uiNav, monStats }, null, 2));
process.exitCode = passed === results.length && !fatal ? 0 : 1;

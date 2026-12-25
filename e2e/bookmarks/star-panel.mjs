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
// Результат: e2e/bookmarks/star-panel-last-run.json (gitignore, рантайм).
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
    c?.ws.close();
  } catch {
    /* сокет уже мёртв */
  }
};
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok, extra });
  console.log(`${ok ? "OK" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

function connect(url, tag) {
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
  return { ws, send, evalIn };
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
  ui = connect(uiTarget.webSocketDebuggerUrl, "ui");
  await ui.send("Runtime.enable").catch(() => {});
  await waitFor(() => ui.evalIn(`document.querySelectorAll('.tab').length > 0 ? 1 : 0`, false), 15000);

  const T = `window.__duopulse.tabs`;
  const H = `window.__duopulse.history`;
  // прогрев vite: граф панели грузим заранее, чтобы cold-start full-reload
  // (dep optimize) случился ДО измеряемых фаз (в релизном exe пути нет — мимо)
  if (OWN_VITE) {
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
  const click = async (ws, p) => {
    await ws.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
    await ws.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 });
    await ws.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 });
  };
  /** Клавиша в цель. Ответ CDP на keyDown ждём недолго: renderer скрывающегося
   *  webview (закрывающаяся панель) клавиши не акиает — событие при этом
   *  считается отправленным, эффект проверяем в DOM. */
  const key = async (ws, k, code, vk, text) => {
    const acked = await Promise.race([
      ws
        .send("Input.dispatchKeyEvent", {
          type: "keyDown",
          key: k,
          code,
          windowsVirtualKeyCode: vk,
          ...(text ? { text, unmodifiedText: text } : {}),
        })
        .then(() => true)
        .catch(() => false),
      sleep(4000).then(() => false),
    ]);
    if (!acked) console.log(`key ${k}: CDP не ответил за 4 с — продолжаем по DOM`);
    await ws.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk }).catch(() => {});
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
        if (vis === "visible") return c;
        closeWs(c);
        throw new Error("скрытая цель");
      } catch {
        await sleep(400);
      }
    }
    return null;
  };
  const noStar = () => waitFor(async () => ((await starTarget()) ? null : true), 6000);
  /** Диагностика незакрывшейся панели: перезагрузился ли документ (vite),
   *  живы ли строки и фокус — чтобы отличить флак dev-сервера от дефекта. */
  const panelDiag = async (origin0) => {
    const p = await connectStar();
    if (!p) return "цели нет";
    const d = await p.evalIn(
      `JSON.stringify({ reloaded: performance.timeOrigin !== ${Number(origin0)}, vis: document.visibilityState, ipc: !!window.__TAURI_INTERNALS__, clicks: window.__dp328c ?? -1, ev: window.__dp328ev ?? null })`,
      false,
    );
    closeWs(p);
    return String(d);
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
    // клик по звёздочке — тумблер: фаза стартует с закрытой панелью
    if (await starTarget()) {
      await ui.evalIn(`window.__TAURI_INTERNALS__.invoke('ui_panel_close').then(() => 1)`);
      await noStar();
    }
    await uiReloaded();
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
    // документ панели должен успокоиться: холодный vite делает full-reload
    // (dep optimize) — перезагрузка рвёт слушателей и глотает клавиши (грабля 090)
    for (let i = 0; i < 6; i++) {
      const a = await p.evalIn(`performance.timeOrigin`, false);
      await sleep(450);
      const b = await p.evalIn(`performance.timeOrigin`, false);
      if (a === b) break;
      await waitFor(
        () => p.evalIn(`document.querySelectorAll('#starPanelList .star-panel-row').length >= 1 ? 1 : null`, false),
        6000,
      );
    }
    // трасса ввода и счётчик кликов по списку — диагностика отказов (panelDiag)
    await p.evalIn(
      `(() => { window.__dp328c = 0; window.__dp328ev = []; document.getElementById('starPanelList').addEventListener('click', () => { window.__dp328c++; }, true); for (const t of ['keydown', 'keypress', 'keyup', 'mousedown', 'mouseup', 'click', 'focusout']) window.addEventListener(t, (e) => { const a = window.__dp328ev; const el = e.target; const name = el instanceof Element ? (el.id || (typeof el.className === 'string' ? el.className.split(' ')[0] : el.tagName)) : String(el); a.push(t + ':' + (e.key || '') + ':' + name); if (a.length > 16) a.shift(); }, true); return 1; })()`,
      false,
    );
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

  // Режим нагрузки (DP328_STRESS=N): N циклов «открыть панель → клик по строке
  // → закрылась» с диагностикой каждого отказа — для охоты на флаки ввода.
  const STRESS = Number(process.env.DP328_STRESS || 0);
  if (STRESS > 0) {
    step(`нагрузка: ${STRESS} циклов открыть → клик по строке`);
    const gidOf = (i) => order[i % order.length].id;
    for (let i = 1; i <= STRESS; i++) {
      // страница каждого цикла — своя: закладанную этим же стендом страницу
      // клик по звезде СНЯЛА бы (тумблер закладки), панели не будет
      await openPage(`s${i}`);
      panel = await openStar(seedGroups.length);
      if (!panel) {
        check(`нагрузка ${i}: панель открылась`, false, "openStar → null");
        continue;
      }
      const gid = gidOf(i);
      const origin = await panel.evalIn(`performance.timeOrigin`, false);
      await panel.evalIn(
        `(() => { window.__dp328c = 0; document.getElementById('starPanelList').addEventListener('click', () => { window.__dp328c++; }, true); return 1; })()`,
        false,
      );
      const pt = await rowCenter(panel, gid);
      const hit = await panel.evalIn(
        `(() => { const el = document.elementFromPoint(${pt?.x ?? -1}, ${pt?.y ?? -1}); return el ? (el.closest('.star-panel-row')?.dataset.groupId ?? el.className ?? el.tagName) : null; })()`,
        false,
      );
      const visBefore = await panel.evalIn(`JSON.stringify({ vis: document.visibilityState, focus: document.hasFocus() })`, false);
      await click(panel, pt);
      closeWs(panel);
      panel = null;
      const closed = await noStar();
      if (closed) {
        check(`нагрузка ${i}: клик по строке закрыл панель`, true, `hit=${hit} ${visBefore}`);
        continue;
      }
      const d = await connectStar();
      const info = d
        ? await d.evalIn(
            `JSON.stringify({ vis: document.visibilityState, focus: document.hasFocus(), clicks: window.__dp328c, reloaded: performance.timeOrigin !== ${Number(origin)}, state: document.readyState, active: document.activeElement?.dataset?.groupId ?? document.activeElement?.tagName, targets: 1 })`,
            false,
          )
        : "цели нет";
      closeWs(d);
      check(`нагрузка ${i}: клик по строке закрыл панель`, false, `hit=${hit} pt=${JSON.stringify(pt)} до=${visBefore} после=${info}`);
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
  if (panel) {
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
  check("G) Escape закрыл длинную панель", !!(await noStar()));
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
fs.writeFileSync(LAST_RUN, JSON.stringify({ at: new Date().toISOString(), exe: EXE, fatal, results, consoleLog }, null, 2));
process.exitCode = passed === results.length && !fatal ? 0 : 1;

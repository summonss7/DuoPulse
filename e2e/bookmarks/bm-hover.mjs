// E2E-приёмка duopulse-310 «меню подгруппы закладок по наведению» (жалоба
// Артёма: «при наведении мишки на подгруппу закладок избранного не всплывают
// закладки, нужно нажать — сделай ещё всплывание при наведении»). Открытие по
// наведению формально было с duopulse-147, но клик по открытому наведением
// меню ГАСИЛ его: capture-обработчик mousedown хрома (chrome.ts) закрывал
// любую панель до клика, а строка это «закрытие» фиксировала как тумблер.
// Фикс: машина состояний src/chrome/bm-hover.ts (правила строки меню Chrome) —
// наведённое меню уходит само, когда курсор покинул и папку, и панель (панель
// — отдельный webview: докладывает событием bm-folder-hover, пока грузится —
// геометрия «курсор ушёл из UI-webview в прямоугольник панели»); соседняя
// папка переключает наведённое меню сразу; клик по открытому наведением
// закрепляет; закреплённое наведением не переключается; тумблер закреплённого.
//
// Живой CDP-прогон (паттерн e2e/bookmarks/bm-drag242.mjs: временный APPDATA,
// vite dev, собранный debug-exe), мышь — Input.dispatchMouseEvent по цели
// UI-webview (настоящие pointer-события Chromium), сид: чипы в «Избранном»,
// папки «Работа»/«Медиа» с закладками. Состояние меню читается по CDP-цели
// панель-webview (…?panel=bmfolder&group=<id>):
//   A) курсор на папке 150 мс — меню нет; 250 мс — открылось НАВЕДЕНИЕМ;
//   B) быстрый пролёт (120 мс) папку не раскрывает;
//   C) уход курсора на omnibox — наведённое меню закрылось само;
//   D) курсор ушёл в панель (геометрия: mouseleave документа в прямоугольник
//      панели) — меню живёт; настоящая мышь в панель-webview — живёт;
//      pointerleave панели — закрылось;
//   E) наведение + клик по той же папке — меню закрепилось и переживает уход
//      курсора (регресс жалобы); повторный клик — закрыл (тумблер);
//   F) клик по другой папке без наведения — закреплённое меню, уход не
//      закрывает; клик по соседке переключает; повторный клик закрывает;
//   G) при наведённом меню соседняя папка переключает его без клика;
//   H) закреплённое меню наведением не переключается;
//   I) drag&drop: во время тяги и до ухода курсора со строки меню наведением
//      не открывается (ре-рендер после дропа даёт синтетический pointerover);
//   K) duopulse-313 — ВЫЛЕТ ПОДПАПКИ по наведению (пожелание Артёма: «в
//      закладке music есть подгруппы Румыния, хард, диско — при наведении пусть
//      справа всплывают закладки, при нажатии — как сейчас»): в «Работе» сид
//      подпапок с закладками; 150 мс на строке — вылета нет, 250 мс — второй
//      панель-webview (…?panel=bmsub) раскрыл закладки подпапки без крошки;
//      геометрия по screenX/screenY — вплотную справа от панели, верх на
//      уровне строки; соседняя подпапка переключает и ПЕРЕСТАВЛЯЕТ вылет
//      (set_position/set_size — та же механика, что раскладка вкладок; снимок
//      окна %TEMP%/duopulse-313-flyout.png — живые пиксели нативных слоёв);
//      курсор в вылете (настоящая мышь по цели вылета) держит и вылет, и меню;
//      ушёл — вылет скрыт (visibilityState hidden); строка-закладка панели —
//      вылет закрылся; клик по строке — как прежде спуск внутрь (крошка +
//      закладки), вылет погашен; клик по закладке ВЫЛЕТА — переход, панель и
//      вылет закрылись;
//   L) duopulse-317 — ТЯГА НЕ ГАСИТ открытое наведением меню (жалоба
//      «указываю перетаскивания, но исчезает само окно; раньше работало»):
//      хват чипа строки взводит close-таймер ухода (курсор сошёл с папки), а
//      drag-сессия отбирает у документа поток pointer-событий — прежде окно
//      гасло через 350 мс посреди перетаскивания; теперь во время тяги панель
//      жива, dragenter/dragover панели докладывают «курсор на мне» (меню живёт
//      и после dragend), покинутая панель закрывает его без зомби; тяга
//      ВНУТРИ панели тоже не гасит окно (строка знает о её dragstart событием
//      bm-folder-drag), конец тяги мимо меню — обычное правило ухода;
//   J) консоль без ошибок.
// Результат: e2e/bookmarks/bm-hover-last-run.json (gitignore, рантайм).
//
// Запуск:  node e2e/bookmarks/bm-hover.mjs [путь-к-duopulse.exe]
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const step = (s) => console.log(`-- шаг: ${s}`);
const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = process.argv[2] || path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe");
const EXE_PS = EXE.replaceAll("/", "\\");
const CDP_PORT = Number(process.env.CDP_PORT || 9250);
const HTTP_PORT = Number(process.env.E2E_310H_PORT || 8945);
const LAST_RUN = path.join(ROOT, "e2e", "bookmarks", "bm-hover-last-run.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, (err, stdout) => (err ? reject(err) : resolve(String(stdout)))),
  );
/** PS-скрипт снимка окна приложения (нативные слои — меню видно, в отличие
 *  от CDP-кадра одного webview): DPI-aware, паттерн e2e/bookmarks/bmbar.mjs. */
const shotScript = (file, foreground = true) => `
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
if (${foreground ? 1 : 0} -eq 1) {
  [Win32]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
  [Win32]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
  [Win32]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 500
}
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
const shotWindow = async (file, foreground = true) => {
  for (let i = 0; i < 2; i++) {
    try {
      await run("powershell", ["-NoProfile", "-Command", shotScript(file, foreground)]);
      return true;
    } catch (e) {
      console.log(`shot: попытка ${i + 1} не вышла — `, String(e).slice(0, 120));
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
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok, extra });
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

const waitFor = async (fn, ms, stepMs = 100) => {
  for (let end = Date.now() + ms; Date.now() < end; ) {
    const v = await fn();
    if (v) return v;
    await sleep(stepMs);
  }
  return null;
};

const httpServer = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(`<html><head><title>Стенд 310 hover ${req.url}</title></head><body><h1>${req.url}</h1></body></html>`);
});
await new Promise((r) => httpServer.listen(HTTP_PORT, "127.0.0.1", r));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "duopulse-310-hover-"));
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
  stdio: "ignore",
  env: {
    ...process.env,
    APPDATA: tmp,
    DUOPULSE_START_URL: `http://127.0.0.1:${HTTP_PORT}/start`,
    DUOPULSE_ADBLOCK_LISTS: "",
    DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
    WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
    // WebView2-рантайм игнорирует WEBVIEW2_* env (грабли duopulse-265/VPN-CI):
    // порт CDP — через API-канал DUOPULSE_CDP_PORT
    DUOPULSE_CDP_PORT: String(CDP_PORT),
  },
});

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
  const H = `window.__duopulse.history`;

  // --- сид ---------------------------------------------------------------------
  step("сид: папки «Работа»/«Медиа» с закладками");
  for (const [url, title] of [
    ["https://w1.example/", "Задача 1"],
    ["https://w2.example/", "Задача 2"],
    ["https://m1.example/", "Музыка 1"],
    ["https://m2.example/", "Музыка 2"],
  ]) {
    await ui.evalIn(`${H}.bookmarkAdd(${JSON.stringify({ url, title, groupId: null })})`);
  }
  const gl0 = await ui.evalIn(`${H}.groupList()`);
  const def = gl0.groups.find((g) => g.isDefault);
  const work = await ui.evalIn(`${H}.groupAdd(${JSON.stringify({ name: "Работа" })})`);
  const media = await ui.evalIn(`${H}.groupAdd(${JSON.stringify({ name: "Медиа" })})`);
  for (const [url, gid] of [
    ["https://w1.example/", work.id],
    ["https://w2.example/", work.id],
    ["https://m1.example/", media.id],
    ["https://m2.example/", media.id],
  ]) {
    await ui.evalIn(`${H}.groupToggleBookmark(${JSON.stringify({ url, groupId: gid, on: true })})`);
    await ui.evalIn(`${H}.groupToggleBookmark(${JSON.stringify({ url, groupId: def.id, on: false })})`);
  }
  await waitFor(
    () =>
      ui
        .evalIn(
          `(() => { const f = [...document.querySelectorAll('#bmbar .bm-folder')].map(x => x.dataset.folder); return f.includes(String(${work.id})) && f.includes(String(${media.id})) ? 1 : 0; })()`,
          false,
        )
        .then((v) => v ?? 0),
    10000,
  );
  // ре-рендер строки идёт по tabs.updated: дёргаем вкладку и ждём спокойствия
  await ui.evalIn(`window.__duopulse.tabs.open({ url: "duopulse://start" }).then(() => 1)`);
  await sleep(1500);

  /** Центр папки строки (CSS-пиксели UI-webview). */
  const folderCenter = (id) =>
    ui.evalIn(
      `(() => { const b = document.querySelector('#bmbar .bm-folder[data-folder="${id}"]'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, bottom: r.bottom }; })()`,
      false,
    );
  const neutral = await ui.evalIn(
    `(() => { const r = document.querySelector('#omnibox').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
    false,
  );
  const move = (p) => ui.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
  const click = async (p) => {
    await ui.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 });
    await ui.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 });
  };
  /** Открытая панель-меню: id группы либо null. */
  const panelGroup = async () => {
    const list = await (await fetch(`http://localhost:${CDP_PORT}/json`)).json();
    const t = list.find((x) => x.type === "page" && /panel=bmfolder/.test(x.url));
    return t ? Number(new URL(t.url).searchParams.get("group")) : null;
  };
  const panelTarget = async () => {
    const list = await (await fetch(`http://localhost:${CDP_PORT}/json`)).json();
    return list.find((x) => x.type === "page" && /panel=bmfolder/.test(x.url)) ?? null;
  };
  const waitPanel = (want, ms = 4000) => waitFor(async () => ((await panelGroup()) === want ? want : null), ms);
  const waitNoPanel = (ms = 4000) => waitFor(async () => ((await panelGroup()) === null ? true : null), ms);
  const wc = await folderCenter(work.id);
  const mc = await folderCenter(media.id);

  // --- A -------------------------------------------------------------------------
  step("A) наведение 150 мс — меню нет; 250 мс — открылось наведением");
  await move(neutral);
  await move(wc);
  await sleep(150);
  const early = await panelGroup();
  const openedA = await waitPanel(work.id, 2500);
  check("A) 150 мс — меню ещё нет (пролёт не раскрывает)", early === null, `panel=${early}`);
  check("A) 250 мс на папке — панель-меню открылась без клика", openedA === work.id, `panel=${await panelGroup()}`);

  // --- B -------------------------------------------------------------------------
  step("B) быстрый пролёт по папке (120 мс)");
  await move(neutral);
  await waitNoPanel(4000);
  await move(wc);
  await sleep(120);
  await move(neutral);
  await sleep(800);
  const passB = await panelGroup();
  check("B) пролёт 120 мс папку не раскрыл", passB === null, `panel=${passB}`);

  // --- C -------------------------------------------------------------------------
  step("C) уход курсора на omnibox — наведённое меню закрылось само");
  await move(wc);
  await waitPanel(work.id, 3000);
  await move(neutral);
  const closedC = await waitNoPanel(4000);
  check("C) меню наведения закрылось само после ухода курсора", !!closedC, `panel=${await panelGroup()}`);

  // --- D -------------------------------------------------------------------------
  step("D) курсор ушёл в панель — меню живёт; настоящая мышь в панели — живёт; ушёл из панели — закрылось");
  await move(wc);
  await waitPanel(work.id, 3000);
  // бандл панели грузится в своём webview: ждём строк — её слушатели
  // наведения живы (иначе доклад «курсор ушёл» уходит в пустоту)
  const pt = await panelTarget();
  let panelWs = pt ? connect(pt.webSocketDebuggerUrl) : null;
  if (panelWs) await panelWs.send("Runtime.enable").catch(() => {});
  const rowsD = panelWs
    ? await waitFor(
        () =>
          panelWs
            .evalIn(`document.querySelectorAll('#bmFolder .bm-row[data-url]').length`, false)
            .then((n) => (n >= 2 ? n : null)),
        10000,
      )
    : null;
  check("D) панель-webview нарисовала закладки папки (бандл загружен)", !!rowsD, `rows=${rowsD}`);
  // геометрия: мышь покинула UI-webview В ПРЯМОУГОЛЬНИК панели (панель под папкой, 340 px ширина)
  await ui.evalIn(
    `document.documentElement.dispatchEvent(new MouseEvent('mouseleave', { clientX: ${wc.x}, clientY: ${wc.bottom + 20}, bubbles: false }))`,
    false,
  );
  await move(neutral); // строке — pointerleave (курсор ушёл со строки)
  await sleep(1500);
  const heldD1 = await panelGroup();
  check("D) курсор ушёл в панель (геометрия) — меню живёт", heldD1 === work.id, `panel=${heldD1}`);
  if (panelWs) await panelWs.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 60, y: 24 });
  await sleep(600);
  const heldD2 = await panelGroup();
  check("D) настоящая мышь над панель-webview — меню живёт", heldD2 === work.id, `panel=${heldD2}`);
  if (panelWs) await panelWs.evalIn(`document.dispatchEvent(new PointerEvent('pointerleave'))`, false);
  const closedD = await waitNoPanel(4000);
  check("D) курсор покинул панель — меню закрылось", !!closedD, `panel=${await panelGroup()}`);

  // --- E -------------------------------------------------------------------------
  step("E) наведение + клик по той же папке — закрепилось и переживает уход; повторный клик — закрыл");
  await move(wc);
  await waitPanel(work.id, 3000);
  await sleep(900);
  await click(wc);
  await move(neutral);
  await sleep(1500);
  const pinnedE = await panelGroup();
  check("E) клик по открытому наведением НЕ погасил меню (регресс жалобы) — закреплено", pinnedE === work.id, `panel=${pinnedE}`);
  await click(wc);
  const closedE = await waitNoPanel(4000);
  check("E) повторный клик по закреплённому меню закрыл его (тумблер)", !!closedE, `panel=${await panelGroup()}`);

  // --- F -------------------------------------------------------------------------
  step("F) клик по другой папке без наведения — закреплённое меню, уход не закрывает; переключение кликом");
  await move(neutral);
  await sleep(400);
  await click(mc);
  const openedF = await waitPanel(media.id, 3000);
  await move(neutral);
  await sleep(1500);
  const pinnedF = await panelGroup();
  check("F) клик открыл закреплённое меню, уход курсора его не закрыл", openedF === media.id && pinnedF === media.id, `panel=${pinnedF}`);
  await click(wc);
  const switchedF = await waitPanel(work.id, 3000);
  check("F) клик по соседке переключил меню", switchedF === work.id, `panel=${await panelGroup()}`);
  await click(wc);
  const closedF = await waitNoPanel(4000);
  check("F) повторный клик закрыл", !!closedF, `panel=${await panelGroup()}`);

  // --- G -------------------------------------------------------------------------
  step("G) при наведённом меню соседняя папка переключает его без клика");
  await move(neutral);
  await sleep(400);
  await move(wc);
  await waitPanel(work.id, 3000);
  await move(mc);
  const switchedG = await waitPanel(media.id, 2000);
  check("G) наведение на соседнюю папку переключило меню", switchedG === media.id, `panel=${await panelGroup()}`);
  await move(neutral);
  const closedG = await waitNoPanel(4000);
  check("G) наведённое после переключения меню тоже уходит само", !!closedG, `panel=${await panelGroup()}`);

  // --- H -------------------------------------------------------------------------
  step("H) закреплённое кликом меню наведением не переключается");
  await move(neutral);
  await sleep(400);
  await click(wc);
  await waitPanel(work.id, 3000);
  await move(mc);
  await sleep(700);
  const keptH = await panelGroup();
  check("H) наведение на соседку при закреплённом меню — меню прежнее", keptH === work.id, `panel=${keptH}`);
  await move(neutral);
  await sleep(200);
  await click(wc); // повторный клик по ТОЙ же папке — тумблер закреплённого
  const closedH = await waitNoPanel(4000);
  await move(neutral);
  await sleep(400);
  check(
    "H) повторный клик по закреплённому закрыл его, строка спокойна",
    !!closedH && (await panelGroup()) === null,
    `panel=${await panelGroup()}`,
  );

  // --- I -------------------------------------------------------------------------
  step("I) drag&drop: во время тяги и до ухода со строки наведение молчит");
  await move(neutral);
  await sleep(400);
  await ui.evalIn(
    `(() => { const b = document.querySelector('#bmbar .bm-folder[data-folder="${work.id}"]'); b.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: new DataTransfer() })); return 1; })()`,
    false,
  );
  await move(neutral);
  await move(wc);
  await sleep(700);
  const dragHover = await panelGroup();
  check("I) во время тяги меню по наведению не открылось", dragHover === null, `panel=${dragHover}`);
  // точка дропа — как у настоящей тяги: каждый dragover строки фиксирует
  // координаты курсора (bm-hover.dragAt), по ним после dragend опознаётся
  // синтетический pointerover неподвижного курсора (duopulse-332). Без dragover
  // точка не записана, тишина снимается первым же enter и меню «вскакивает»
  await ui.evalIn(
    `(() => { const b = document.querySelector('#bmbar .bm-folder[data-folder="${work.id}"]'); b.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer(), clientX: ${wc.x}, clientY: ${wc.y} })); return 1; })()`,
    false,
  );
  await ui.evalIn(
    `(() => { const b = document.querySelector('#bmbar .bm-folder[data-folder="${work.id}"]'); b.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: new DataTransfer() })); return 1; })()`,
    false,
  );
  await sleep(700);
  const afterDrop = await panelGroup();
  check("I) сразу после dragend под курсором меню не вскакивает (синтетический pointerover)", afterDrop === null, `panel=${afterDrop}`);
  await move(neutral);
  await sleep(300);
  await move(wc);
  const reopenedI = await waitPanel(work.id, 3000);
  check("I) после ухода и возврата курсора наведение снова открывает", reopenedI === work.id, `panel=${await panelGroup()}`);
  await move(neutral);
  await waitNoPanel(4000);

  // --- K (duopulse-313) ----------------------------------------------------------
  step("K) duopulse-313: вылет подпапки по наведению — справа от панели; клик — как прежде");
  // закладка «Хард» — ЛОКАЛЬНАЯ страница стенда: клик по ней в вылете
  // проверяется по адресу активной вкладки (внешний хост не резолвится и
  // вкладка в модели остаётся about:blank)
  const hardUrl = `http://127.0.0.1:${HTTP_PORT}/hard-1`;
  for (const [url, title] of [
    ["https://s1.example/", "Румынский хит 1"],
    ["https://s2.example/", "Румынский хит 2"],
    [hardUrl, "Хард 1"],
    ["https://s4.example/", "Диско 1"],
  ]) {
    await ui.evalIn(`${H}.bookmarkAdd(${JSON.stringify({ url, title, groupId: null })})`);
  }
  const subs = {};
  for (const name of ["Румыния", "Хард", "Диско"]) {
    subs[name] = await ui.evalIn(`${H}.groupAdd(${JSON.stringify({ name, parentId: work.id })})`);
  }
  for (const [url, name] of [
    ["https://s1.example/", "Румыния"],
    ["https://s2.example/", "Румыния"],
    [hardUrl, "Хард"],
    ["https://s4.example/", "Диско"],
  ]) {
    await ui.evalIn(`${H}.groupToggleBookmark(${JSON.stringify({ url, groupId: subs[name].id, on: true })})`);
    await ui.evalIn(`${H}.groupToggleBookmark(${JSON.stringify({ url, groupId: def.id, on: false })})`);
  }
  // строка закладок перечитывает группы по tabs.updated (высоту панель берёт
  // из её кэша): без обновления панель встала бы по СТАРОМУ составу — 73 px,
  // и строки ниже оказались бы за пределами панель-webview (поймано первым
  // прогоном: «Диско» не открывалась)
  await ui.evalIn(`window.__duopulse.tabs.open({ url: "duopulse://start" }).then(() => 1)`);
  await sleep(1500);
  // меню панели открыто КЛИКОМ (закреплено): исходы внутри панели не зависят
  // от машины наведения строки — её держат фазы A–I
  await move(neutral);
  await sleep(400);
  await click(wc);
  await waitPanel(work.id, 3000);
  const ptK = await panelTarget();
  const pw = ptK ? connect(ptK.webSocketDebuggerUrl) : null;
  if (pw) await pw.send("Runtime.enable").catch(() => {});
  const subsK = pw
    ? await waitFor(
        () =>
          pw
            .evalIn(`document.querySelectorAll('#bmFolder .bm-sub').length`, false)
            .then((n) => (n === 3 ? n : null)),
        10000,
      )
    : null;
  check("K) панель «Работа» нарисовала 3 подпапки (сид music/Румыния-хард-диско)", subsK === 3, `subs=${subsK}`);
  // высота панели — точная по содержимому (duopulse-155): 3 подпапки + 2
  // закладки = 12 + 5·30 + 11 + 4 = 178; ±1 — округление физических пикселей
  const panelH = pw
    ? await waitFor(() => pw.evalIn(`innerHeight >= 177 ? innerHeight : 0`, false).then((v) => v || null), 10000)
    : null;
  check("K) панель встала в полный рост по содержимому (строка перечитала сид)", !!panelH, `h=${panelH}`);

  /** Центр строки подпапки в координатах панель-webview. */
  const rowCenter = (gid) =>
    pw.evalIn(
      `(() => { const r = document.querySelector('#bmFolder .bm-sub[data-sub="${gid}"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top }; })()`,
      false,
    );
  /** Цель вылета (панель-webview …?panel=bmsub). */
  const flyTarget = async () => {
    const list = await (await fetch(`http://localhost:${CDP_PORT}/json`)).json();
    return list.find((x) => x.type === "page" && /panel=bmsub/.test(x.url)) ?? null;
  };
  /** Состояние вылета по живому соединению: видимость, адреса строк, геометрия. */
  let fw = null;
  let fwUrl = "";
  const flyState = async () => {
    const t = await flyTarget();
    if (!t) return null;
    if (!fw || fwUrl !== t.webSocketDebuggerUrl) {
      try {
        fw?.ws.close();
      } catch {}
      fwUrl = t.webSocketDebuggerUrl;
      fw = connect(fwUrl);
      await fw.send("Runtime.enable").catch(() => {});
    }
    try {
      return await Promise.race([
        fw.evalIn(
          `({ vis: document.visibilityState, urls: [...document.querySelectorAll('#bmSubFly .bm-row[data-url]')].map((r) => r.dataset.url), back: !!document.querySelector('#bmSubFly .bm-back'), w: innerWidth, h: innerHeight, sx: Math.round(screenX), sy: Math.round(screenY) })`,
          false,
        ),
        sleep(4000).then(() => "TIMEOUT"),
      ]);
    } catch {
      return "ERR";
    }
  };
  const waitFly = (pred, ms = 6000) =>
    waitFor(async () => {
      const s = await flyState();
      return s && typeof s === "object" && pred(s) ? s : null;
    }, ms, 150);
  const hiddenFly = () => waitFly((s) => s.vis === "hidden", 4000);
  /** Мышь в панель-webview (настоящие pointer-события Chromium). */
  const movePanel = (p) => pw.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
  const clickPanel = async (p) => {
    await pw.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 });
    await pw.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 });
  };
  const clickFly = async (x, y) => {
    await fw?.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await fw?.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  };

  const rc = subsK === 3 ? await rowCenter(subs["Румыния"].id) : null;
  if (rc) await movePanel(rc);
  await sleep(150);
  const earlyK = await flyTarget();
  const flyK1 = rc
    ? await waitFly((s) => s.vis === "visible" && s.urls.length === 2 && s.urls[0] === "https://s1.example/")
    : null;
  check("K) 150 мс на строке — вылета ещё нет (пролёт не раскрывает)", earlyK === null, earlyK ? "цель уже есть" : "");
  check(
    "K) наведение на «Румынию» — вылет раскрыл её закладки, без крошки",
    !!flyK1 && flyK1.urls.join() === "https://s1.example/,https://s2.example/" && !flyK1.back,
    flyK1 ? `urls=${flyK1.urls.join()} h=${flyK1.h}` : "не дождались",
  );
  const pg = pw
    ? await pw.evalIn(`({ sx: Math.round(screenX), sy: Math.round(screenY), w: innerWidth })`, false)
    : null;
  check(
    "K) геометрия: вплотную справа от панели, верх — на уровне строки",
    !!flyK1 && !!pg && Math.abs(flyK1.sx - (pg.sx + pg.w)) <= 2 && Math.abs(flyK1.sy - (pg.sy + rc.top)) <= 2,
    flyK1 && pg ? `fly=(${flyK1.sx},${flyK1.sy} ${flyK1.w}×${flyK1.h}) panel=(${pg.sx},${pg.sy} w${pg.w}) rowTop=${rc?.top}` : "нет данных",
  );
  // ±1 px — округление физических пикселей при масштабе окна (тот же довесок
  // у самой панели: innerHeight на 1 больше логической высоты)
  // duopulse-331: в вылете с ≥2 закладками внизу разделитель (11) и строка
  // «⇅ Сортировка» (30) — bmFolderPanelHeight: 12 + (2 + 1)·30 + 11 + 3
  check("K) высота — по содержимому (2 строки закладок + строка сортировки: 12 + 3·30 + 11 + 3)", !!flyK1 && Math.abs(flyK1.h - 116) <= 1, `h=${flyK1?.h}`);

  const rh = subsK === 3 ? await rowCenter(subs["Хард"].id) : null;
  if (rh) await movePanel(rh);
  const flyK3 = rh
    ? await waitFly((s) => s.vis === "visible" && s.urls.join() === hardUrl)
    : null;
  check(
    "K) соседняя подпапка переключила вылет на «Хард» и переставила его на её строку",
    !!flyK3 && !!pg && Math.abs(flyK3.sy - (pg.sy + rh.top)) <= 2 && Math.abs(flyK3.h - 42) <= 1,
    flyK3 && pg ? `sy=${flyK3.sy} want=${pg.sy + rh.top} h=${flyK3.h}` : "не дождались",
  );
  check("K) снимок окна с вылетом (%TEMP%/duopulse-313-flyout.png)", await shotWindow(path.join(os.tmpdir(), "duopulse-313-flyout.png"), true), "");

  // курсор уходит СО СТРОКИ В ВЫЛЕТ: панель — другой webview, её документ
  // покидается (синтетический pointerleave — CDP-мышь webview не пересекает),
  // настоящая мышь приходит в цель вылета
  await pw?.evalIn(`document.dispatchEvent(new PointerEvent('pointerleave'))`, false);
  await fw?.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 60, y: 20 });
  await sleep(1500); // больше HOVER_CLOSE_MS
  const heldK = await flyState();
  check(
    "K) курсор ушёл в вылет — вылет и меню панели живы",
    heldK?.vis === "visible" && (await panelGroup()) === work.id,
    `vis=${heldK?.vis} panel=${await panelGroup()}`,
  );
  await fw?.evalIn(`document.dispatchEvent(new PointerEvent('pointerleave'))`, false);
  const hidK5 = await hiddenFly();
  check(
    "K) курсор покинул вылет — закрылся, закреплённое меню панели живо",
    !!hidK5 && (await panelGroup()) === work.id,
    `vis=${(await flyState())?.vis}`,
  );
  const rd = subsK === 3 ? await rowCenter(subs["Диско"].id) : null;
  if (rd) await movePanel(rd);
  const flyK6 = rd ? await waitFly((s) => s.vis === "visible" && s.urls.join() === "https://s4.example/") : null;
  const bmRow = await pw?.evalIn(
    `(() => { const r = document.querySelector('#bmFolder .bm-row[data-url]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
    false,
  );
  if (bmRow && typeof bmRow === "object") await movePanel(bmRow);
  const hidK6 = await hiddenFly();
  check(
    "K) наведение «Диско» раскрыло её закладку; уход на строку-закладку панели закрыл вылет",
    !!flyK6 && !!hidK6,
    `fly=${!!flyK6} hidden=${!!hidK6}`,
  );

  // клик по строке — как прежде: спуск внутрь
  if (rc) await movePanel(rc);
  await waitFly((s) => s.vis === "visible" && s.urls.length === 2);
  if (rc) await clickPanel(rc);
  const descendedK = await waitFor(
    () =>
      pw
        ?.evalIn(
          `document.querySelector('#bmFolder .bm-back') && document.querySelectorAll('#bmFolder .bm-row[data-url]').length === 2 ? 1 : 0`,
          false,
        )
        .then((v) => (v === 1 ? 1 : null)),
    4000,
  );
  const hidK7 = await hiddenFly();
  check(
    "K) клик по строке — как прежде: спуск внутрь (крошка + закладки), вылет погашен",
    !!descendedK && !!hidK7,
    `спуск=${!!descendedK} вылет скрыт=${!!hidK7}`,
  );
  // крошка «‹ родитель» — назад в «Работу»; вылет открывается и после спуска
  const back = await pw?.evalIn(
    `(() => { const r = document.querySelector('#bmFolder .bm-back').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
    false,
  );
  if (back && typeof back === "object") {
    await movePanel(back);
    await clickPanel(back);
  }
  await waitFor(
    () =>
      pw
        ?.evalIn(`document.querySelectorAll('#bmFolder .bm-sub').length === 3 ? 1 : 0`, false)
        .then((v) => (v === 1 ? 1 : null)),
    4000,
  );
  if (rh) await movePanel(rh);
  await waitFly((s) => s.vis === "visible" && s.urls.join() === hardUrl);
  await pw?.evalIn(`document.dispatchEvent(new PointerEvent('pointerleave'))`, false);
  await fw?.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 60, y: 20 });
  await sleep(300);
  await clickFly(60, 20);
  const closedK8 = await waitNoPanel(6000);
  const goneK8 = await waitFor(async () => ((await flyTarget()) === null ? 1 : null), 6000);
  const activeK8 = await ui.evalIn(
    `window.__duopulse.tabs.list().then((l) => l.tabs.find((t) => t.active)?.url ?? "")`,
  );
  check(
    "K) клик по закладке ВЫЛЕТА — переход, панель и вылет закрылись",
    !!closedK8 && !!goneK8 && activeK8 === hardUrl,
    `панель закрыта=${!!closedK8} цель вылета ушла=${!!goneK8} url=${activeK8}`,
  );

  // --- L (duopulse-317) ----------------------------------------------------------
  step("L) duopulse-317: тяга строки/панели не гасит открытое наведением меню");
  // чип в «Избранном»: хват чипа — курсор сходит с папки, close-таймер взведён
  const drag317Url = "https://drag317.example/";
  await ui.evalIn(`${H}.bookmarkAdd(${JSON.stringify({ url: drag317Url, title: "Тяга 317" })})`);
  await ui.evalIn(`window.__duopulse.tabs.open({ url: "duopulse://start" }).then(() => 1)`);
  await sleep(1500);
  const chipRect = await ui.evalIn(
    `(() => { const b = document.querySelector('#bmbar .bm-item[data-url="${drag317Url}"]'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
    false,
  );
  check("L) чип тяги присутствует в строке", !!chipRect, JSON.stringify(chipRect));
  if (chipRect) {
    // новый чип сдвинул папки — центр папки пересчитываем ПОСЛЕ него
    const wcL = await folderCenter(work.id);
    await move(neutral);
    await sleep(400);
    await move(wcL);
    const openedL = await waitPanel(work.id, 3000);
    check("L) меню папки открылось наведением", openedL === work.id, `panel=${await panelGroup()}`);
    // хват: курсор с папки на чип (close-таймер взведён) и сразу dragstart —
    // до фикса окно панели исчезало через 350 мс посреди перетаскивания
    await move(chipRect);
    await ui.evalIn(
      `(() => { const b = document.querySelector('#bmbar .bm-item[data-url="${drag317Url}"]'); b.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: new DataTransfer() })); return 1; })()`,
    );
    await sleep(800); // > HOVER_CLOSE_MS: у погибшего меню время уйти
    const duringDrag = await panelGroup();
    check(
      "L) во время тяги чипа окно панели живо (regress жалобы «окно исчезает»)",
      duringDrag === work.id,
      `panel=${duringDrag}`,
    );
    // курсор тащится над панелью: dragenter/dragover докладывают строке
    // «курсор на мне» (pointer-события у drag-сессии) — держит меню и после
    // dragend (дроп в панель)
    const ptL = await panelTarget();
    const pwL = ptL ? connect(ptL.webSocketDebuggerUrl) : null;
    check("L) панель-webview доступна для докладов тяги", !!pwL, "");
    if (pwL) {
      await pwL.evalIn(
        `document.dispatchEvent(new DragEvent('dragenter')); document.dispatchEvent(new DragEvent('dragover')); 1`,
        false,
      );
    }
    await ui.evalIn(
      `(() => { const b = document.querySelector('#bmbar .bm-item[data-url="${drag317Url}"]'); b.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: new DataTransfer() })); return 1; })()`,
    );
    await sleep(800);
    const afterDrop = await panelGroup();
    check("L) после dragend (курсор «на панели») меню живёт", afterDrop === work.id, `panel=${afterDrop}`);
    // курсор покинул панель (pointerleave уже без тяги) — меню ушло, зомби нет
    if (pwL) await pwL.evalIn(`document.dispatchEvent(new PointerEvent('pointerleave')); 1`, false);
    const closedL = await waitNoPanel(4000);
    check("L) курсор покинул панель — меню закрылось (без зомби)", !!closedL, `panel=${await panelGroup()}`);

    // тяга ВНУТРИ панели: строка знает о её dragstart событием bm-folder-drag
    // — окно не гаснет, даже когда drag-сессия забирает поток pointer-событий
    await move(neutral);
    await sleep(400);
    await move(wcL);
    const reopenedL = await waitPanel(work.id, 3000);
    check("L) меню для внутренней тяги открылось наведением", reopenedL === work.id, `panel=${await panelGroup()}`);
    const ptL2 = await panelTarget();
    const pwL2 = ptL2 ? connect(ptL2.webSocketDebuggerUrl) : null;
    check("L) панель для внутренней тяги открыта", !!pwL2, "");
    if (pwL2) {
      await pwL2.evalIn(
        `(() => { const r = document.querySelector('#bmFolder .bm-row[data-url]'); r.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: new DataTransfer() })); document.dispatchEvent(new PointerEvent('pointerleave')); return 1; })()`,
        false,
      );
      await sleep(800); // > HOVER_CLOSE_MS: не знающая о тяге строка уже убила бы
      const inPanelDrag = await panelGroup();
      check(
        "L) тяга ВНУТРИ панели не гасит окно (строка знает о dragstart)",
        inPanelDrag === work.id,
        `panel=${inPanelDrag}`,
      );
      // курсор уходит на чип строки (enter(null), тихо под тягой), конец тяги
      // — dragend взводит обычное правило ухода: меню закрывается
      await move(chipRect);
      await pwL2.evalIn(
        `(() => { const r = document.querySelector('#bmFolder .bm-row[data-url]'); r.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: new DataTransfer() })); return 1; })()`,
        false,
      );
      const closedL2 = await waitNoPanel(4000);
      check("L) конец внутренней тяги мимо меню — закрылось (интерфейс dragend)", !!closedL2, `panel=${await panelGroup()}`);
    }
  }

  // --- J -------------------------------------------------------------------------
  check("J) консоль UI без ошибок", consoleLog.length === 0, consoleLog.slice(0, 3).join(" | "));
} catch (e) {
  check("стенд завершился без падения", false, String(e));
} finally {
  try { app.kill(); } catch {}
  try { vite.kill(); } catch {}
  try { httpServer.close(); } catch {}
  await killOurExes();
  await run("taskkill", ["/PID", String(vite.pid), "/T", "/F"]).catch(() => {});
  await run("taskkill", ["/PID", String(app.pid), "/T", "/F"]).catch(() => {});
  await sleep(800);
  for (let i = 0; i < 3; i++) {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
      break;
    } catch {
      await sleep(700);
    }
  }
}

if (consoleLog.length) {
  console.log("\nКонсоль приложения (ошибки):");
  for (const line of consoleLog) console.log("  " + line);
}
const failed = results.filter((r) => !r.ok);
console.log(`\nИтог: ${results.length - failed.length}/${results.length} проверок прошло`);
fs.writeFileSync(
  LAST_RUN,
  JSON.stringify({ when: new Date().toISOString(), results, consoleErrors: consoleLog }, null, 2),
);
if (failed.length) {
  console.log("Провалены:\n" + failed.map((r) => `  ${r.name} — ${r.extra}`).join("\n"));
  process.exitCode = 1;
}

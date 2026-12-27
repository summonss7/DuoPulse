// E2E-приёмка duopulse-331 «сортировка закладок избранного — по алфавиту, в
// прямом и обратном порядке» (пожелание Артёма: «А можешь добавить возможность
// в закладках избранного чтобы можно было отсортировать закладки там по
// алфавиту по названию и так далее в обратной последовательности и прямой»).
// Сортировка с duopulse-219 была спрятана в правый клик по ПУСТОМУ месту
// строки (заполненной строке такого места нет) и по папке НА СТРОКЕ — в самой
// панели папки, где закладки видны списком, её не было. Фикс: строка
// «⇅ Сортировка: <режим>» внизу панели папки и вылета подпапки (нативное
// меню bmsort — пять режимов чекбоксами), подменю «Сортировка» в меню пустого
// места панели, подменю «Сортировать закладки» в меню чипа строки.
//
// Живой CDP-прогон (паттерн e2e/bookmarks/star-panel.mjs: временный APPDATA,
// релизный exe с вшитым UI — vite не нужен). Нативные меню читаются и
// выбираются НАСТОЯЩИМИ клавишами окна #32768 (e2e/bookmarks/dp242-menu.ps1,
// режимы tree/keys — duopulse-331) — путь «пункт → Core → menu-action →
// UI/панель» сквозной. Сид: «Избранное» (4 чипа: Вега, Альфа, Бета, Гамма —
// порядок вставки ≠ алфавиту, своя дата добавления), папки «Музыка» (те же 4
// имени), «Румына» (2), «Работа» (1), «Пустая». Проверки:
//   A) панель папки по наведению: строка сортировки внизу (последняя, за
//      разделителем), режим «вручную», панель точной высоты (без скролла и
//      пустоты); снимок панели;
//   B) клик по строке — нативное меню пяти режимов, галочка на текущем;
//      выбор клавишами — все пять режимов: список пересортирован, sort_by
//      группы в Core, подпись строки; Escape — без изменений;
//   C) перезакрытие панели наведением — порядок живой (persist sort_by);
//   D) правый клик по пустому месту панели — «Создать раздел…» + подменю
//      «Сортировка» (5 пунктов, галочка); выбор в подменю клавишами;
//      событие menu-action (как Core);
//   E) одна закладка и пустая папка — строки сортировки нет, высота точная;
//   F) вылет подпапки: та же строка, меню bmsort группы вылета, выбор —
//      порядок в вылете;
//   G) меню чипа строки: подменю «Сортировать закладки» (4 режима), выбор
//      клавишами — чипы строки пересортированы; прочие режимы — событием
//      menu-action (как Core);
//   H) регресс 219: меню папки строки и меню пустого места строки с сортировкой;
//   I) консоль UI и панелей без ошибок.
// Результат: e2e/bookmarks/bm-sort-last-run.json (gitignore, рантайм).
// Скриншоты — %TEMP%/duopulse-331-{panel,menu}.png.
//
// Запуск:  node e2e/bookmarks/bm-sort.mjs [путь-к-duopulse.exe]
//   CDP_PORT (по умолчанию 9281), E2E_331_PORT (8973).
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const step = (s) => console.log(`-- шаг: ${s}`);
const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = path.resolve(process.argv[2] || path.join(ROOT, "src-tauri", "target", "release", "duopulse.exe"));
const EXE_PS = EXE.replaceAll("/", "\\");
const CDP_PORT = Number(process.env.CDP_PORT || 9281);
const HTTP_PORT = Number(process.env.E2E_331_PORT || 8973);
const LAST_RUN = path.join(ROOT, "e2e", "bookmarks", "bm-sort-last-run.json");
const MENU_PS = path.join(ROOT, "e2e", "bookmarks", "dp242-menu.ps1");
const SHOT_PANEL = path.join(os.tmpdir(), "duopulse-331-panel.png");
const SHOT_MENU = path.join(os.tmpdir(), "duopulse-331-menu.png");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }, (err, stdout) =>
      err ? reject(err) : resolve(String(stdout)),
    ),
  );

/** PS-скрипт снимка окна приложения (нативные слои — меню видно, в отличие
 *  от CDP-кадра одного webview): DPI-aware, паттерн e2e/bookmarks/bm-hover.mjs. */
const shotScript = (file, noFocus) => `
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
if (${noFocus ? "$false" : "$true"}) {
  [Win32]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
  [Win32]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
  [Win32]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 400
}
[Win32]::GetWindowRect($p.MainWindowHandle, [ref]$r) | Out-Null
$w = $r.Rt - $r.L; $h = $r.B - $r.T
if ($w -le 0 -or $h -le 0) { throw "пустой прямоугольник окна" }
$b = New-Object System.Drawing.Bitmap($w, $h)
$g = [System.Drawing.Graphics]::FromImage($b)
$g.CopyFromScreen($r.L, $r.T, 0, 0, $b.Size)
$b.Save("${file.replaceAll("\\", "/")}", [System.Drawing.Imaging.ImageFormat]::Png)
`;
/** Снимок с повтором: первый PS-запрос изредка падает (прогрев Add-Type). */
const shotWindow = async (file, noFocus) => {
  for (let i = 0; i < 2; i++) {
    try {
      await run("powershell", ["-NoProfile", "-Command", shotScript(file, noFocus)]);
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
const notes = [];
const closeWs = (c) => {
  try {
    c?.ws.close();
  } catch {
    /* сокет уже мёртв */
  }
};
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok, extra: String(extra) });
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "duopulse-331-sort-"));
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

/** Нативное меню процесса: чтение / клавиши / закрытие (dp242-menu.ps1). */
const psMenu = (mode, keys) =>
  run("powershell", [
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    MENU_PS,
    "-ProcId",
    String(app.pid),
    "-Mode",
    mode,
    ...(keys ? ["-Keys", keys] : []),
  ]).catch((e) => "PS-ERR " + String(e).slice(0, 200));
/** Разобрать режим tree: MENU → пункты (галочка, подменю) → подпункты. */
const parseTree = (out) => {
  const t = { menus: [] };
  let cur = null;
  for (const line of String(out).split(/\r?\n/)) {
    const m = /^MENU hwnd=\d+ items=(\d+)/.exec(line);
    if (m) {
      cur = { count: Number(m[1]), items: [] };
      t.menus.push(cur);
      continue;
    }
    // текст — кодовые точки UTF-16 (кириллица через канал вывода PowerShell
    // не доходит: кодировка плавает) — собираем на месте
    const cp = (codes) => String.fromCodePoint(...(codes ? codes.split(",").map(Number).filter((n) => n > 0) : []));
    const i = /^ITEM: cp=([\d,]*) checked=(True|False) sub=(True|False)/.exec(line);
    if (i && cur) {
      cur.items.push({ text: cp(i[1]), checked: i[2] === "True", sub: i[3] === "True", children: [] });
      continue;
    }
    const s = /^\s+SUBITEM: cp=([\d,]*) checked=(True|False)/.exec(line);
    if (s && cur) cur.items[cur.items.length - 1]?.children.push({ text: cp(s[1]), checked: s[2] === "True" });
  }
  return t;
};
/** Ждать открытое меню (popup материализуется в отдельном потоке). */
const waitMenu = async (ms = 10000) => {
  for (let end = Date.now() + ms; Date.now() < end; ) {
    const t = parseTree(await psMenu("tree"));
    if (t.menus.some((m) => m.items.some((i) => i.text))) return t;
    await sleep(300);
  }
  return null;
};
const named = (t) => (t?.menus.flatMap((m) => m.items).filter((i) => i.text)) ?? [];
const menuKeys = (keys) => psMenu("keys", keys);
/** Меню нет (после выбора/Escape). */
const menuGone = async () => {
  await waitFor(async () => ((await psMenu("tree")).includes("NO-MENU-WINDOW") ? 1 : null), 6000);
  return (await psMenu("tree")).includes("NO-MENU-WINDOW");
};

let ui = null;
const panels = [];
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

  const H = `window.__duopulse.history`;
  const base = `http://127.0.0.1:${HTTP_PORT}`;
  const u = (slug) => `${base}/${slug}`;

  // --- сид ----------------------------------------------------------------------
  step("сид: Избранное (4 чипа), Музыка (4 + Румына 2), Работа (1), Пустая");
  const music = await ui.evalIn(`${H}.groupAdd(${JSON.stringify({ name: "Музыка" })})`);
  const romania = await ui.evalIn(`${H}.groupAdd(${JSON.stringify({ name: "Румына", parentId: music.id })})`);
  const work = await ui.evalIn(`${H}.groupAdd(${JSON.stringify({ name: "Работа" })})`);
  const empty = await ui.evalIn(`${H}.groupAdd(${JSON.stringify({ name: "Пустая" })})`);
  const addBm = (slug, title, groupId) =>
    ui.evalIn(
      `${H}.bookmarkAdd(${JSON.stringify({ url: u(slug), title, ...(groupId ? { groupId } : {}) })}).then(() => 1)`,
    );
  // порядок вставки ≠ алфавиту: Вега, Альфа, Бета, Гамма; пауза — своя дата
  for (const [slug, title] of [["c-4", "Чип Вега"], ["c-1", "Чип Альфа"], ["c-2", "Чип Бета"], ["c-3", "Чип Гамма"]]) {
    await addBm(slug, title, null);
    await sleep(1100);
  }
  for (const [slug, title] of [["m-4", "Вега"], ["m-1", "Альфа"], ["m-2", "Бета"], ["m-3", "Гамма"]]) {
    await addBm(slug, title, music.id);
    await sleep(1100);
  }
  for (const [slug, title] of [["r-1", "Яна"], ["r-2", "Дан"]]) {
    await addBm(slug, title, romania.id);
    await sleep(1100);
  }
  await addBm("w-1", "Единственная", work.id);
  // ре-рендер строки идёт по tabs.updated (сид шёл через bridge, мимо UI):
  // дёргаем вкладку стартовой страницы и ждём спокойствия (паттерн bm-hover) —
  // иначе строка и счётчики папок в ней устаревшие и панель открывается
  // с высотой по старому составу (первый прогон: 43 px вместо 221)
  await ui.evalIn(`window.__duopulse.tabs.open({ url: "duopulse://start" }).then(() => 1)`);
  // ожидаемые порядки (алфавит русский: А < Б < В < Г; даты — по вставке)
  const M = {
    manual: ["m-4", "m-1", "m-2", "m-3"],
    title: ["m-1", "m-2", "m-4", "m-3"],
    title_desc: ["m-3", "m-4", "m-2", "m-1"],
    added: ["m-3", "m-2", "m-1", "m-4"],
    added_asc: ["m-4", "m-1", "m-2", "m-3"],
  };
  const C = {
    manual: ["c-4", "c-1", "c-2", "c-3"],
    title: ["c-1", "c-2", "c-4", "c-3"],
    title_desc: ["c-3", "c-4", "c-2", "c-1"],
    added: ["c-3", "c-2", "c-1", "c-4"],
    added_asc: ["c-4", "c-1", "c-2", "c-3"],
  };
  const U = (slugs) => slugs.map(u);
  const sortOf = async (id) => (await ui.evalIn(`${H}.groupList()`)).groups.find((g) => g.id === id)?.sortBy;
  const barReady = await waitFor(
    async () =>
      ui.evalIn(
        `document.querySelectorAll('#bmbar .bm-item:not(.bm-folder)').length === 4 && document.querySelectorAll('#bmbar .bm-folder').length === 3 ? 1 : null`,
        false,
      ),
    15000,
  );
  check("строка закладок: 4 чипа «Избранного» и 3 папки (Румына — вложенная)", !!barReady);
  const chips = () =>
    ui
      .evalIn(`JSON.stringify([...document.querySelectorAll('#bmbar .bm-item:not(.bm-folder)')].map(x => x.dataset.url))`, false)
      .then((v) => (typeof v === "string" ? JSON.parse(v) : v));
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const chipOrder0 = await chips();
  check("чипы в порядке вставки (Вега, Альфа, Бета, Гамма)", eq(chipOrder0, U(C.manual)), JSON.stringify(chipOrder0));

  // --- инструменты ввода/панели ---------------------------------------------------
  const folderCenter = (id) =>
    ui.evalIn(
      `(() => { const b = document.querySelector('#bmbar .bm-folder[data-folder="${id}"]'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
      false,
    );
  const center = (ws, sel) =>
    ws.evalIn(
      `(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
      false,
    );
  const move = (ws, p) => ws.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
  const click = async (ws, p) => {
    await move(ws, p);
    await ws.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 });
    await ws.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 });
  };
  const rightClick = async (ws, p) => {
    await move(ws, p);
    await ws.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "right", buttons: 2, clickCount: 1 });
    await ws.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "right", buttons: 0, clickCount: 1 });
  };
  /** Увести курсор со строки (omnibox) — наведённое меню уходит само. */
  const park = async () => {
    await move(ui, { x: 400, y: 20 });
    await sleep(700);
  };
  /** Курсор «покинул» панель: CDP-мышь webview не пересекает — синтетический
   *  pointerleave документа панели (паттерн bm-hover), иначе наведённое меню
   *  живёт и следующая фаза цепляется к старой цели. */
  const leavePanel = async (ws) => {
    await ws?.evalIn(`document.dispatchEvent(new PointerEvent('pointerleave')); 1`, false).catch(() => {});
  };
  /** Цель панели (bmfolder | bmsub): живую выбираем пробой — мёртвые цели
   *  закрытых панелей висят в /json вечно. */
  const connectPanel = async (kind, readyExpr, ms = 10000) => {
    const re = new RegExp(`panel=${kind}`);
    for (let end = Date.now() + ms; Date.now() < end; ) {
      for (const t of (await targets()).filter((x) => x.type === "page" && re.test(x.url))) {
        const c = connect(t.webSocketDebuggerUrl, kind);
        try {
          await Promise.race([
            c.send("Runtime.enable"),
            sleep(1500).then(() => {
              throw new Error("мёртвая цель");
            }),
          ]);
          if ((await c.evalIn(`document.visibilityState`, false)) === "visible" && (await c.evalIn(readyExpr, false))) {
            panels.push(c);
            return c;
          }
        } catch {
          /* следующая цель */
        }
        closeWs(c);
      }
      await sleep(200);
    }
    return null;
  };
  const noPanel = (kind) =>
    waitFor(async () => {
      for (const t of (await targets()).filter((x) => x.type === "page" && new RegExp(`panel=${kind}`).test(x.url))) {
        const c = connect(t.webSocketDebuggerUrl, kind);
        try {
          await Promise.race([
            c.send("Runtime.enable"),
            sleep(1200).then(() => {
              throw new Error("мёртвая");
            }),
          ]);
          const vis = await c.evalIn(`document.visibilityState`, false);
          closeWs(c);
          if (vis === "visible") return null;
        } catch {
          /* мёртвая */
        }
      }
      return 1;
    }, 8000);
  const snap = (ws, host) =>
    ws
      .evalIn(
        `(() => {
          const h = document.getElementById(${JSON.stringify(host)});
          if (!h) return null;
          const s = h.querySelector('.bm-sort');
          const kids = [...h.children];
          return JSON.stringify({
            rows: [...h.querySelectorAll('.bm-row[data-url]')].map(r => r.dataset.url),
            subs: [...h.querySelectorAll('.bm-sub')].map(r => Number(r.dataset.sub)),
            sort: s ? { by: s.dataset.sortBy, text: s.textContent, last: kids[kids.length - 1] === s,
                         before: kids[kids.length - 1] === s ? kids[kids.length - 2]?.className : null } : null,
            innerHeight, scrollH: h.scrollHeight, docH: document.documentElement.scrollHeight,
            empty: !!h.querySelector('.bm-empty'),
          });
        })()`,
        false,
      )
      .then((v) => (typeof v === "string" ? JSON.parse(v) : v));
  const exactH = (s) => !!s && s.innerHeight >= s.docH - 1 && s.innerHeight <= s.docH + 1 && s.scrollH <= s.innerHeight + 1;
  /** Открыть панель папки наведением (машина bm-hover: 250 мс). */
  const hoverOpen = async (id, readyExpr) => {
    const p = await folderCenter(id);
    if (!p) return null;
    await move(ui, p);
    return connectPanel("bmfolder", readyExpr);
  };

  /** Выбор пункта открытого меню клавишами: DOWN × (n + downOffset) + RETURN.
   *  downOffset — нет ли начального выделения (1 — нет: первое DOWN берёт
   *  пункт 0); уточняется по первому выбору. */
  let downOffset = 1;
  const downs = (n) => Array(n + downOffset).fill("DOWN");
  const pickItem = async (n) => menuKeys([...downs(n), "RETURN"].join(","));
  const SORT5 = [
    "Сортировка: вручную",
    "Сортировка: по алфавиту",
    "Сортировка: по алфавиту (обратно)",
    "Сортировка: по дате (сначала новые)",
    "Сортировка: по дате (сначала старые)",
  ];
  const labels = (items) => items.map((i) => `${i.text}${i.checked ? " [x]" : ""}`).join(" | ") || "меню не открылось";
  const openSort = async (ws, host) => {
    await click(ws, await center(ws, `#${host} .bm-sort`));
    return waitMenu();
  };
  const emitAction = (ws, payload) =>
    ws.evalIn(`window.__TAURI_INTERNALS__.invoke('plugin:event|emit', ${JSON.stringify({ event: "menu-action", payload })}).then(() => 1)`);
  const rowsReady = `document.querySelectorAll('#bmFolder .bm-row[data-url]').length === 4 ? 1 : null`;

  // --- A) панель папки по наведению ---------------------------------------------
  step("A: панель «Музыка» по наведению — строка сортировки, точная высота");
  let pw = await hoverOpen(music.id, rowsReady);
  check("панель папки открылась наведением (цель ?panel=bmfolder)", !!pw);
  if (!pw) throw new Error("панель не открылась");
  await sleep(500);
  const s0 = await snap(pw, "bmFolder");
  check(
    "закладки в порядке вставки; строка сортировки внизу — последняя, за разделителем, режим «вручную»",
    eq(s0?.rows, U(M.manual)) && s0?.sort?.by === "manual" && s0?.sort?.last === true && s0?.sort?.before === "bm-sep" &&
      typeof s0?.sort?.text === "string" && s0.sort.text.length > 3,
    JSON.stringify({ rows: s0?.rows, sort: s0?.sort }),
  );
  check(
    "панель точной высоты со строкой сортировки: без скролла и без пустоты (высота = содержимое)",
    exactH(s0),
    JSON.stringify({ innerHeight: s0?.innerHeight, scrollH: s0?.scrollH, docH: s0?.docH }),
  );
  const shotP = await pw.send("Page.captureScreenshot", { format: "png" }).catch(() => null);
  if (shotP?.data) fs.writeFileSync(SHOT_PANEL, Buffer.from(shotP.data, "base64"));

  // --- B) меню строки сортировки: чтение + настоящий выбор ----------------------
  step("B: клик по строке сортировки — нативное меню, выбор клавишами");
  let items = named(await openSort(pw, "bmFolder"));
  check(
    "клик по строке — нативное меню пяти режимов (bmsort), галочка на «вручную»",
    items.length === 5 && items.map((i) => i.text).join("|") === SORT5.join("|") && items.map((i) => i.checked).join(",") === "true,false,false,false,false",
    labels(items),
  );
  // снимок окна с открытым меню (нативные слои; меню модально — без смены переднего плана)
  const shotOk = await shotWindow(SHOT_MENU, true);
  notes.push(`снимок окна с меню: ${shotOk ? path.basename(SHOT_MENU) : "не вышел"}`);
  await psMenu("close");
  check("Escape закрывает меню без изменений (режим «вручную»)", (await menuGone()) && (await snap(pw, "bmFolder"))?.sort?.by === "manual");

  await openSort(pw, "bmFolder");
  // первый выбор — DOWN,DOWN,RETURN: попадёт в «по алфавиту» (нет начального
  // выделения) или «по дате (новые)» (выделен первый) — по результату уточняем offset
  await menuKeys("DOWN,DOWN,RETURN");
  await sleep(900);
  let s1 = await snap(pw, "bmFolder");
  const firstBy = s1?.sort?.by;
  if (firstBy === "added") downOffset = 0;
  check(
    "выбор пункта клавишами → Core (group_set_sort) → панель перечитана: режим и порядок соответствуют",
    (firstBy === "title" || firstBy === "added") && eq(s1?.rows, U(M[firstBy])) && (await sortOf(music.id)) === firstBy && s1?.sort?.text !== s0?.sort?.text,
    JSON.stringify({ by: firstBy, rows: s1?.rows, offset: downOffset }),
  );
  notes.push(`клавиши меню: начальное выделение ${downOffset === 1 ? "нет (первое DOWN — пункт 0)" : "есть (первый пункт)"}`);
  // целевой режим «по алфавиту» — если первым взялся «по дате», выбираем явно
  if (firstBy !== "title") {
    await openSort(pw, "bmFolder");
    await pickItem(1);
    await sleep(900);
  }
  const s2 = await snap(pw, "bmFolder");
  check(
    "«по алфавиту»: Альфа, Бета, Вега, Гамма; подпись строки — новый режим",
    eq(s2?.rows, U(M.title)) && s2?.sort?.by === "title" && (await sortOf(music.id)) === "title" && s2?.sort?.text !== s0?.sort?.text,
    JSON.stringify({ rows: s2?.rows, sort: s2?.sort }),
  );
  items = named(await openSort(pw, "bmFolder"));
  check(
    "повторное меню — галочка на текущем «по алфавиту»",
    items.length === 5 && items[1]?.checked === true && items.filter((i) => i.checked).length === 1,
    labels(items),
  );
  await psMenu("close");
  await menuGone();
  /** Применить режим n меню строки сортировки и вернуть снимок панели. */
  const pickSort = async (n) => {
    await openSort(pw, "bmFolder");
    await pickItem(n);
    await sleep(900);
    return snap(pw, "bmFolder");
  };
  const s3 = await pickSort(2);
  check(
    "«по алфавиту (обратно)»: Гамма, Вега, Бета, Альфа",
    eq(s3?.rows, U(M.title_desc)) && s3?.sort?.by === "title_desc",
    JSON.stringify({ rows: s3?.rows, sort: s3?.sort }),
  );
  const s4 = await pickSort(3);
  check(
    "«по дате (сначала новые)»: Гамма, Бета, Альфа, Вега",
    eq(s4?.rows, U(M.added)) && s4?.sort?.by === "added",
    JSON.stringify({ rows: s4?.rows, sort: s4?.sort }),
  );
  const s5 = await pickSort(4);
  check(
    "«по дате (сначала старые)»: Вега, Альфа, Бета, Гамма",
    eq(s5?.rows, U(M.added_asc)) && s5?.sort?.by === "added_asc",
    JSON.stringify({ rows: s5?.rows, sort: s5?.sort }),
  );
  const s6 = await pickSort(0);
  check(
    "«вручную»: порядок вставки (Вега, Альфа, Бета, Гамма)",
    eq(s6?.rows, U(M.manual)) && s6?.sort?.by === "manual" && s6?.sort?.text === s0?.sort?.text,
    JSON.stringify({ rows: s6?.rows, sort: s6?.sort }),
  );
  check(
    "после шести перерисовок панель той же точной высоты",
    s6?.innerHeight === s0?.innerHeight && s6?.docH === s0?.docH && exactH(s6),
    JSON.stringify({ before: [s0?.innerHeight, s0?.docH], after: [s6?.innerHeight, s6?.docH] }),
  );

  // --- C) перезакрытие: порядок живой -------------------------------------------
  step("C: уводим курсор — панель закрылась; наведение снова — режим сохранён");
  await pickSort(1); // «по алфавиту»
  await leavePanel(pw);
  closeWs(pw);
  await park();
  check("панель закрылась после ухода курсора", !!(await noPanel("bmfolder")));
  pw = await hoverOpen(music.id, rowsReady);
  const s7 = pw ? await snap(pw, "bmFolder") : null;
  check(
    "открытая заново панель — в сохранённом режиме «по алфавиту» (sort_by группы живой)",
    !!pw && eq(s7?.rows, U(M.title)) && s7?.sort?.by === "title" && exactH(s7),
    JSON.stringify({ rows: s7?.rows, h: [s7?.innerHeight, s7?.docH] }),
  );

  // --- D) меню пустого места панели ----------------------------------------------
  step("D: правый клик по пустому месту панели — «Создать раздел…» + подменю «Сортировка»");
  // пустое место — нижнее поле панели под строкой сортировки (padding 6px)
  const free = await pw.evalIn(`({ x: 40, y: window.innerHeight - 2 })`, false);
  await rightClick(pw, free);
  items = named(await waitMenu());
  const sortSub = items.find((i) => i.sub);
  check(
    "меню пустого места: «Создать раздел…» + подменю «Сортировка» с пятью режимами, галочка на текущем",
    items.length === 2 && items[0]?.text === "Создать раздел…" && /Сортировка/.test(sortSub?.text ?? "") && sortSub?.children?.length === 5 &&
      sortSub.children.map((c) => c.text).join("|") === SORT5.join("|") && sortSub.children[1]?.checked === true,
    items.map((i) => `${i.text}${i.sub ? " › " + i.children.map((c) => c.text).join(" | ") : ""}`).join(" || ") || "меню не открылось",
  );
  await psMenu("close");
  check(
    "Escape — ничего не создано, режим прежний",
    (await menuGone()) && (await sortOf(music.id)) === "title" && ((await snap(pw, "bmFolder"))?.subs?.length ?? -1) === 1,
  );
  // подменю настоящими клавишами: вниз к «Сортировка», вправо, RETURN —
  // первый пункт подменю («вручную»), а НЕ «Создать раздел…»
  await rightClick(pw, free);
  await waitMenu();
  await menuKeys([...downs(1), "RIGHT", "RETURN"].join(","));
  await sleep(900);
  const s8 = await snap(pw, "bmFolder");
  check(
    "выбор в подменю клавишами (RIGHT + RETURN) — «вручную» применён, раздел не создан",
    s8?.sort?.by === "manual" && eq(s8?.rows, U(M.manual)) && s8?.subs?.length === 1,
    JSON.stringify({ rows: s8?.rows, sort: s8?.sort, subs: s8?.subs }),
  );
  // событие menu-action (как Core) — обратный алфавит: панель слушает bmsection/sort
  await emitAction(pw, { menu: "bmsection", act: "sort", groupId: music.id, sortBy: "title_desc" });
  await sleep(900);
  const s9 = await snap(pw, "bmFolder");
  check(
    "событие menu-action bmsection/sort (обратно) — панель перечитана",
    s9?.sort?.by === "title_desc" && eq(s9?.rows, U(M.title_desc)),
    JSON.stringify(s9?.rows),
  );

  // --- E) одна закладка и пустая папка — строки нет -----------------------------
  step("E: «Работа» (1 закладка) и «Пустая» — строки сортировки нет");
  await leavePanel(pw);
  closeWs(pw);
  await park();
  await noPanel("bmfolder");
  const one = await hoverOpen(work.id, `document.querySelectorAll('#bmFolder .bm-row[data-url]').length === 1 ? 1 : null`);
  const se1 = one ? await snap(one, "bmFolder") : null;
  check(
    "папка с одной закладкой — строки сортировки нет, панель точной высоты",
    !!se1 && se1.sort === null && exactH(se1),
    JSON.stringify({ sort: se1?.sort, innerHeight: se1?.innerHeight, docH: se1?.docH }),
  );
  await leavePanel(one);
  closeWs(one);
  await park();
  await noPanel("bmfolder");
  const emp = await hoverOpen(empty.id, `document.querySelector('#bmFolder .bm-empty') ? 1 : null`);
  const se2 = emp ? await snap(emp, "bmFolder") : null;
  check(
    "пустая папка — «Папка пуста», строки сортировки нет",
    !!se2 && se2.sort === null && se2.empty === true && se2.rows.length === 0 && exactH(se2),
    JSON.stringify({ sort: se2?.sort, empty: se2?.empty, innerHeight: se2?.innerHeight, docH: se2?.docH }),
  );

  // --- F) вылет подпапки ----------------------------------------------------------
  step("F: панель «Музыка» → наведение на «Румына» — вылет со строкой сортировки");
  await leavePanel(emp);
  closeWs(emp);
  await park();
  await noPanel("bmfolder");
  pw = await hoverOpen(music.id, rowsReady);
  if (pw) await move(pw, await center(pw, `.bm-sub[data-sub="${romania.id}"]`)); // 250 мс на строке — вылет
  const fw = await connectPanel("bmsub", `document.querySelectorAll('#bmSubFly .bm-row[data-url]').length === 2 ? 1 : null`, 12000);
  const sf0 = fw ? await snap(fw, "bmSubFly") : null;
  check(
    "вылет: 2 закладки в порядке вставки (Яна, Дан), строка сортировки внизу, точная высота",
    !!sf0 && eq(sf0.rows, U(["r-1", "r-2"])) && sf0.sort?.by === "manual" && sf0.sort?.last === true && exactH(sf0),
    JSON.stringify({ rows: sf0?.rows, sort: sf0?.sort, innerHeight: sf0?.innerHeight, docH: sf0?.docH }),
  );
  if (fw) {
    items = named(await openSort(fw, "bmSubFly"));
    check(
      "клик по строке в вылете — то же меню пяти режимов (галочка «вручную»)",
      items.length === 5 && items.map((i) => i.text).join("|") === SORT5.join("|") && items[0]?.checked === true,
      labels(items),
    );
    await pickItem(1);
    await sleep(900);
    const sf1 = await snap(fw, "bmSubFly");
    check(
      "выбор «по алфавиту» в вылете — Дан, Яна; режим группы «Румына» в Core",
      eq(sf1?.rows, U(["r-2", "r-1"])) && sf1?.sort?.by === "title" && (await sortOf(romania.id)) === "title",
      JSON.stringify({ rows: sf1?.rows, by: await sortOf(romania.id) }),
    );
  }

  // --- G) меню чипа строки ---------------------------------------------------------
  step("G: правый клик по чипу строки — подменю «Сортировать закладки»");
  await leavePanel(fw);
  await leavePanel(pw);
  closeWs(fw);
  closeWs(pw);
  await park();
  await noPanel("bmsub");
  check("вылет и панель закрылись после ухода курсора", !!(await noPanel("bmfolder")));
  await rightClick(ui, await center(ui, `#bmbar .bm-item[data-url="${u("c-4")}"]`));
  items = named(await waitMenu());
  const sortMenu = items.find((i) => i.sub);
  check(
    "меню чипа: открыть в новой вкладке/окне, переименовать, удалить + подменю «Сортировать закладки» (4 режима)",
    items.map((i) => i.text).join("|") === "Открыть в новой вкладке|Открыть в новом окне|Переименовать…|Удалить|Сортировать закладки" &&
      sortMenu?.children?.length === 4 &&
      sortMenu.children.map((c) => c.text).join("|") ===
        "Сортировать по алфавиту|Сортировать по алфавиту (обратный порядок)|Сортировать по дате добавления (сначала новые)|Сортировать по дате добавления (сначала старые)",
    items.map((i) => `${i.text}${i.sub ? " › " + i.children.map((c) => c.text).join(" | ") : ""}`).join(" || ") || "меню не открылось",
  );
  // настоящий выбор в подменю: UP → последний пункт («Сортировать закладки»),
  // RIGHT → первый пункт подменю, RETURN → «Сортировать по алфавиту»
  await menuKeys("UP,RIGHT,RETURN");
  await sleep(1200);
  const chipT = await chips();
  check(
    "выбор в подменю клавишами — «по алфавиту»: чипы строки пересортированы",
    eq(chipT, U(C.title)),
    JSON.stringify(chipT),
  );
  // повторно: UP, RIGHT, DOWN, RETURN — 2-й или 3-й пункт подменю
  await rightClick(ui, await center(ui, `#bmbar .bm-item[data-url="${u("c-1")}"]`));
  await waitMenu();
  await menuKeys("UP,RIGHT,DOWN,RETURN");
  await sleep(1200);
  const chipT2 = await chips();
  check(
    "второй выбор в подменю — «обратно» либо «по дате (новые)»: порядок соответствует режиму",
    eq(chipT2, U(C.title_desc)) || eq(chipT2, U(C.added)),
    JSON.stringify({ got: chipT2, desc: U(C.title_desc), added: U(C.added) }),
  );
  notes.push(`второй выбор в подменю: ${eq(chipT2, U(C.title_desc)) ? "обратный алфавит" : eq(chipT2, U(C.added)) ? "по дате (новые)" : "не распознан"}`);
  // «старые» и «по алфавиту» — событием menu-action из UI (как Core)
  await emitAction(ui, { menu: "bmbar", act: "sort", sortBy: "added_asc" });
  await sleep(1200);
  const chipT3 = await chips();
  check("«сначала старые» событием menu-action (как Core) — чипы по дате", eq(chipT3, U(C.added_asc)), JSON.stringify(chipT3));
  await emitAction(ui, { menu: "bmbar", act: "sort", sortBy: "title_desc" });
  await sleep(1200);
  check("«обратный порядок» событием menu-action — чипы в обратном алфавите", eq(await chips(), U(C.title_desc)));

  // --- H) регресс duopulse-219 -------------------------------------------------------
  step("H: регресс 219 — меню папки строки и пустого места строки с сортировкой");
  await rightClick(ui, await folderCenter(music.id));
  items = named(await waitMenu());
  check(
    // duopulse-332: «Создать раздел…» — первый пункт меню папки строки (новая
    // группа соседом сразу под выбранной); остальное — регресс 219
    "меню папки строки: «Создать раздел…», переименовать, удалить + пять «Сортировка: …» (duopulse-219, 332)",
    items.length === 8 && items[0]?.text === "Создать раздел…" && items[1]?.text === "Переименовать…" && items[2]?.text === "Удалить группу" && items.slice(3).map((i) => i.text).join("|") === SORT5.join("|"),
    labels(items),
  );
  await psMenu("close");
  await menuGone();
  await park();
  const freeBar = await ui.evalIn(
    `(() => { const b = document.getElementById('bmbar'); if (!b) return null; const r = b.getBoundingClientRect(); for (let x = r.right - 6; x > r.left + 40; x -= 8) { const el = document.elementFromPoint(x, r.top + r.height / 2); if (el && !el.closest('.bm-item')) return { x, y: r.top + r.height / 2 }; } return null; })()`,
    false,
  );
  if (freeBar) {
    await rightClick(ui, freeBar);
    items = named(await waitMenu());
    check(
      "меню пустого места строки: «Новая группа…» + 4 сортировки (duopulse-219)",
      items.map((i) => i.text).join("|") ===
        "Новая группа…|Сортировать по алфавиту|Сортировать по алфавиту (обратный порядок)|Сортировать по дате добавления (сначала новые)|Сортировать по дате добавления (сначала старые)",
      labels(items),
    );
    await psMenu("close");
    await menuGone();
  } else {
    check("меню пустого места строки: «Новая группа…» + 4 сортировки (duopulse-219)", false, "на строке нет пустого места для клика");
  }

  // --- I) консоль --------------------------------------------------------------------
  step("I: консоль");
  const errs = consoleLog.filter((l) => !/favicon|Failed to load resource|net::ERR/.test(l));
  check("консоль UI и панелей без ошибок", errs.length === 0, errs.slice(0, 4).join(" // "));
} catch (e) {
  fatal = String(e?.stack ?? e);
  console.log("FATAL:", fatal);
} finally {
  const passed = results.filter((r) => r.ok).length;
  const summary = { ok: fatal === null && passed === results.length, passed, total: results.length, fatal, notes, results, consoleLog };
  fs.writeFileSync(LAST_RUN, JSON.stringify(summary, null, 2));
  console.log(`\nИТОГ: ${passed}/${results.length}${fatal ? " + FATAL" : ""} → ${path.basename(LAST_RUN)}`);
  for (const p of panels) closeWs(p);
  closeWs(ui);
  httpServer.close();
  await killOurExes();
  await sleep(800);
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* webview2 может держать файлы — профиль во временном каталоге ОС */
  }
  process.exit(fatal === null && passed === results.length ? 0 : 1);
}

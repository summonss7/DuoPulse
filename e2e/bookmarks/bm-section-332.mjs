#!/usr/bin/env node
// DuoPulse — стенд «Создать раздел…» в меню раздела + наведение после
// перетаскивания (карточка duopulse-332).
//
// Пожелание Артёма: «На windows версии очень сложно создать новый раздел в
// подразделе избранного, нужно попасть мышкой между первыми вторым разделом и
// там появляется кнопочка создать раздел. Можешь сделать чтобы в общем меню
// было создать раздел и оно появлялось бы ниже чем тот раздел на котором я
// нажал правой кнопкой» + «после того как я перетягивал в избранном с папки в
// папку то при наведении мышки на подраздел не открывается список избранного
// нужно по-новому зайти тогда оно откроется».
//
// Фазы (нативные меню читаются и ВЫБИРАЮТСЯ настоящими клавишами окна #32768 —
// e2e/bookmarks/dp242-menu.ps1, паттерн bm-sort):
//   A) меню папки строки (bmgroup): «Создать раздел…» первым пунктом → новая
//      папка СОСЕДОМ СРАЗУ ПОД выбранной (Core: group_add_at с after) — на
//      строке и в Core, сразу с инлайн-правкой имени; повторное меню новой;
//      Escape — без изменений;
//   B) меню подпапки панели (bmsub): раздел соседом под ней В ТОЙ ЖЕ папке;
//   C) вылет подпапки (3-й уровень): тот же пункт, сестра 3-го уровня —
//      потолок глубины ей не мешает;
//   D) наведение после тяги на СТРОКЕ (регресс п.2): после дропа курсор стоит
//      в точке дропа — меню приёмника не вскакивает (синтетический
//      pointerover проглатывается); настоящее движение мыши на соседнюю папку
//      открывает её меню БЕЗ ухода со строки (до правки тишина держалась до
//      ухода курсора со строки, а после дропа он на ней остаётся);
//   E) открытое наведением меню другой папки после дропа уходит (без зомби);
//   F) то же внутри ПАНЕЛИ: вылет подпапки после тяги «из папки в папку»
//      открывается движением курсора.
//
// Тяга — синтетическими DragEvent с new DataTransfer() (реальный HTML5-drag
// через CDP-мышь WebView2 не поднимается: OS drag-loop ждёт настоящую мышь),
// точка dragover/pointerover — координатами события; «настоящее движение» —
// Input.dispatchMouseEvent (настоящие pointer-события Chromium).
//
// Запуск:  node e2e/bookmarks/bm-section-332.mjs [путь-к-duopulse.exe]
//   (по умолчанию debug-exe — под ним поднимается vite; релизный — собранный
//   `npx tauri build --no-bundle`, UI вшит). env: CDP_PORT (9266),
//   E2E_332_PORT (8974). Результат — e2e/bookmarks/bm-section-332-last-run.json.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = path.resolve(process.argv[2] || path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe"));
const EXE_PS = EXE.split("/").join("\\");
// debug-exe грузит UI с vite 5173; релизный — из вшитого dist
const NEED_VITE = /target[\\/]debug/.test(EXE);
const CDP_PORT = Number(process.env.CDP_PORT || 9266);
const HTTP_PORT = Number(process.env.E2E_332_PORT || 8974);
const LAST_RUN = path.join(ROOT, "e2e", "bookmarks", "bm-section-332-last-run.json");
const MENU_PS = path.join(ROOT, "e2e", "bookmarks", "dp242-menu.ps1");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 60000 }, (err, stdout) =>
      err ? reject(err) : resolve(String(stdout)),
    ),
  );
const results = [];
const consoleLog = [];
const notes = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok, extra: String(extra) });
  console.log(`${ok ? "OK" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};
const step = (s) => console.log(`-- шаг: ${s}`);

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
    } else if (!m.id && tag) {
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
const closeWs = (c) => {
  try {
    c?.ws.close();
  } catch {
    /* сокет уже мёртв */
  }
};
const waitFor = async (fn, ms, stepMs = 100) => {
  for (let end = Date.now() + ms; Date.now() < end; ) {
    const v = await fn();
    if (v) return v;
    await sleep(stepMs);
  }
  return null;
};

/** Слушатель порта (орфан vite прошлых прогонов держит 5173 — грабли 239). */
const freePort = (port) =>
  run("powershell", [
    "-NoProfile",
    "-Command",
    `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | ` +
      "ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }",
  ]).catch(() => {});

const httpServer = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><title>dp332 ${req.url}</title><body><h1>dp332 ${req.url}</h1></body>`);
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "duopulse-332-section-"));
let app = null;
let vite = null;
let ui = null;
let fatal = null;
const targets = async () => {
  try {
    return await (await fetch(`http://localhost:${CDP_PORT}/json`)).json();
  } catch {
    return [];
  }
};

const killOurExes = () =>
    run("powershell", [
    "-NoProfile",
    "-Command",
    `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | ` +
      `Where-Object { $_.ExecutablePath -eq '${EXE_PS}' } | ` +
      "ForEach-Object { taskkill /PID $_.ProcessId /T /F | Out-Null }",
  ]).catch(() => {});;

try {
  await new Promise((r) => httpServer.listen(HTTP_PORT, "127.0.0.1", r));
  if (NEED_VITE) {
    await freePort(5173);
    vite = spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore" });
    for (let i = 0; i < 80 && !(await fetch("http://localhost:5173").then(() => 1, () => 0)); i++) await sleep(500);
  }
  app = spawn(EXE, [], {
    stdio: "ignore",
    env: {
      ...process.env,
      APPDATA: tmp,
      DUOPULSE_START_URL: `http://127.0.0.1:${HTTP_PORT}/p0`,
      DUOPULSE_ADBLOCK_LISTS: "",
      DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
      WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
      DUOPULSE_CDP_PORT: String(CDP_PORT),
    },
  });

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
  /** Разобрать режим tree: MENU → пункты (текст — кодовые точки UTF-16). */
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
      const cp = (codes) => String.fromCodePoint(...(codes ? codes.split(",").map(Number).filter((n) => n > 0) : []));
      const i = /^ITEM: cp=([\d,]*) checked=(True|False) sub=(True|False)/.exec(line);
      if (i && cur) cur.items.push({ text: cp(i[1]), checked: i[2] === "True", sub: i[3] === "True" });
    }
    return t;
  };
  const waitMenu = async (ms = 10000) => {
    for (let end = Date.now() + ms; Date.now() < end; ) {
      const t = parseTree(await psMenu("tree"));
      if (t.menus.some((m) => m.items.some((i) => i.text))) return t;
      await sleep(300);
    }
    return null;
  };
  const named = (t) => (t?.menus.flatMap((m) => m.items).filter((i) => i.text)) ?? [];
  const texts = (t) => named(t).map((i) => i.text);
  const menuKeys = (keys) => psMenu("keys", keys);
  const menuGone = async () => waitFor(async () => ((await psMenu("tree")).includes("NO-MENU-WINDOW") ? 1 : null), 6000);

  // --- старт: CDP, UI-webview со строкой закладок -------------------------
  let uiT = null;
  for (let i = 0; i < 120 && !uiT; i++) {
    await sleep(500);
    for (const t of await targets()) {
      if (t.type !== "page") continue;
      const c = connect(t.webSocketDebuggerUrl, null);
      try {
        if ((await c.evalIn("!!document.getElementById('bmbar')", false)) === true) uiT = t;
      } catch {
        /* цель ещё не готова */
      }
      closeWs(c);
      if (uiT) break;
    }
  }
  if (!uiT) throw new Error("UI-webview со строкой закладок не найден (CDP не поднялся?)");
  ui = connect(uiT.webSocketDebuggerUrl, "ui");
  await ui.send("Runtime.enable");
  const waitForExit = waitFor(() => (app.exitCode === null ? null : "exited"), 1000, 500);
  await waitForExit; // мгновенный выход процесса виден сразу (мьютекс, паника)
  if (app.exitCode !== null) throw new Error(`приложение вышло с кодом ${app.exitCode}`);
  await waitFor(() => ui.evalIn("!!document.getElementById('bmbar')", false), 15000); // закладок в свежем профиле нет

  const inv = (cmd, args = {}) =>
    ui.evalIn(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
  const groups = async () => (await inv("history_group_list")).groups;
  const roots = async () => (await groups()).filter((g) => g.parentId == null && !g.isDefault).map((g) => g.name);
  const kids = async (pid) => (await groups()).filter((g) => g.parentId === pid).map((g) => g.name);
  const barOrder = () =>
    ui.evalIn(`[...document.querySelectorAll('#bmbar .bm-folder')].map((b) => Number(b.dataset.folder))`, false);
  const center = (ws, sel) =>
    ws.evalIn(
      `(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b) return null; ` +
        "const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()",
      false,
    );
  const folderCenter = (id) => center(ui, `#bmbar .bm-folder[data-folder="${id}"]`);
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
  const key = async (ws, k, code, vk, text) => {
    await ws.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) });
    await ws.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
  };
  const enterKey = (ws) => key(ws, "Enter", "Enter", 13, "\r");
  /** Увести курсор со строки (под ней) — наведённые меню уходят сами. */
  const parkPoint = () =>
    ui.evalIn(
      "(() => { const r = document.getElementById('bmbar').getBoundingClientRect(); return { x: Math.round(window.innerWidth / 2), y: Math.round(r.bottom + 48) }; })()",
      false,
    );
  const park = async () => {
    const p = await parkPoint();
    if (!p) return;
    await move(ui, { x: p.x, y: p.y - 6 });
    await move(ui, p);
  };
  const panelGroup = async () => {
    const t = (await targets()).find((x) => x.type === "page" && x.url.includes("panel=bmfolder"));
    return t ? Number(/group=(\d+)/.exec(t.url)?.[1] ?? -1) : null;
  };
  const flyGroup = async () => {
    const t = (await targets()).find((x) => x.type === "page" && x.url.includes("panel=bmsub"));
    return t ? Number(/group=(\d+)/.exec(t.url)?.[1] ?? -1) : null;
  };
  const anyPanel = async () => (await targets()).some((t) => t.type === "page" && t.url.includes("panel=bm"));
  const isAlive = async (c) => (await Promise.race([c.evalIn("1", false), sleep(1500)]).catch(() => null)) === 1;
  const panelTargets = async (kind, gid) =>
    (await targets()).filter(
      (t) => t.type === "page" && t.url.includes(`panel=${kind}`) && (gid === undefined || t.url.includes(`group=${gid}`)),
    );
  const openPanelWs = async (kind, gid) => {
    for (let end = Date.now() + 8000; Date.now() < end; ) {
      for (const t of await panelTargets(kind, gid)) {
        const c = connect(t.webSocketDebuggerUrl, kind);
        if (await isAlive(c)) return c;
        closeWs(c); // цель закрытого webview висит в /json — мёртвая
      }
      await sleep(150);
    }
    return null;
  };
  /** Живые цели панелей строки. */
  const livePanels = async () => {
    const out = [];
    for (const t of await panelTargets("bm")) {
      const c = connect(t.webSocketDebuggerUrl, null);
      if (await isAlive(c)) out.push(t);
      closeWs(c);
    }
    return out;
  };
  /** Закрыть ВСЕ панели строки: закреплённую кликом закрывает «клик мимо»
   *  (омнибокс), наведённую — уход курсора; ждём, пока живых целей не останется. */
  const closeAll = async () => {
    await park();
    const p = await parkPoint();
    if (p) await click(ui, p);
    return waitFor(async () => ((await livePanels()).length ? null : 1), 6000);
  };
  /** Инлайн-правка имени в элементе: значение и фокус. */
  const renameState = (ws, sel) =>
    ws.evalIn(
      `(() => { const b = document.querySelector(${JSON.stringify(sel)}); const i = b && b.querySelector('input'); ` +
        "return i ? { value: i.value, focused: document.activeElement === i } : null; })()",
      false,
    );
  const typeRename = async (ws, sel, name) => {
    await ws.evalIn(`(() => { const i = document.querySelector(${JSON.stringify(sel)}).querySelector('input'); if (i) { i.focus(); i.select(); } return 1; })()`, false);
    await ws.send("Input.insertText", { text: name });
    await enterKey(ws);
  };

  /** Исполнить в странице чистую функцию с аргументами (код функции
   *  сериализуется — без конкатенации шаблонов, опечатки исключены). */
  const page = (ws, fn, ...args) =>
    ws.evalIn(`(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(",")})`, false);
  /** Тяга чипа строки → папка строки: курсор сошёл на чип (enter(null)),
   *  dragover/drop по папке-приёмнику в точке (x, y), dragend. */
  const dragChipToFolder = (url, folderId, x, y) => {
    const chip = [...document.querySelectorAll("#bmbar .bm-item")].find((c) => c.dataset.url === url);
    const t = document.querySelector(`#bmbar .bm-folder[data-folder="${folderId}"]`);
    if (!chip || !t) return "no " + (chip ? "folder" : "chip");
    chip.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, clientX: 10, clientY: 10 }));
    const dt = new DataTransfer();
    chip.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));
    for (let i = 0; i < 3; i++)
      t.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
    t.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
    chip.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: dt }));
    return "ok";
  };
  /** Синтетический pointerover по элементу в точке (x, y). */
  const hoverAt = (sel, x, y) => {
    const t = document.querySelector(sel);
    if (!t) return "no " + sel;
    t.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, clientX: x, clientY: y }));
    return "ok";
  };
  /** Тяга закладки панели → подпапка: dragover/drop по строке подпапки в точке. */
  const dragRowToSub = (rowSel, subSel, x, y) => {
    const row = document.querySelector(rowSel);
    const t = document.querySelector(subSel);
    if (!row || !t) return "no " + (row ? "sub" : "row");
    row.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, clientX: 20, clientY: 20 }));
    const dt = new DataTransfer();
    row.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));
    for (let i = 0; i < 3; i++)
      t.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
    t.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
    row.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: dt }));
    return "ok";
  };

  // --- сид -----------------------------------------------------------------
  const U1 = `http://127.0.0.1:${HTTP_PORT}/p1`;
  const U2 = `http://127.0.0.1:${HTTP_PORT}/p2`;
const U3 = `http://127.0.0.1:${HTTP_PORT}/p3`;
  const mk = async (name, parentId = null) => inv("history_group_add", { params: parentId == null ? { name } : { name, parentId } });
  const r1 = await mk("Раздел A");
  const r2 = await mk("Раздел B");
  const r3 = await mk("Раздел C");
  const s1 = await mk("Под 1", r1.id);
  const s2 = await mk("Под 2", r1.id);
  const x3 = await mk("Глубокий", s1.id);
  await inv("history_bookmark_add", { params: { url: U1, title: "В папке", groupId: r1.id } });
  await inv("history_bookmark_add", { params: { url: U2, title: "Чип 2", groupId: null } });
  await inv("history_bookmark_add", { params: { url: U3, title: "Чип 3", groupId: null } });
  // сид через bridge НЕ перерисовывает строку (ре-рендер — по tabs.updated)
  await inv("tabs_open", { params: { url: "duopulse://start" } });
  const seeded = await waitFor(() => ui.evalIn(`!!document.querySelector('#bmbar .bm-folder[data-folder="${r3.id}"]')`, false), 10000);
  if (!seeded) throw new Error(`сид не отрисовался на строке: r1=${JSON.stringify(r1)} r3=${JSON.stringify(r3)} bar=${await barOrder()}`);
  step("A) меню папки строки: «Создать раздел…» — соседом сразу под выбранной");

  await rightClick(ui, await folderCenter(r1.id));
  const treeA = await waitMenu();
  const textsA = texts(treeA);
  check("A1) правый клик по папке строки — нативное меню, «Создать раздел…» первым", textsA[0] === "Создать раздел…", textsA.join(" | "));
  check(
    "A2) состав меню: создать / переименовать / удалить группу / сортировка",
    textsA.includes("Переименовать…") && textsA.includes("Удалить группу") && textsA.some((t) => t.startsWith("Сортировка:")),
    textsA.join(" | "),
  );
  await menuKeys("DOWN,RETURN"); // первый пункт
  check("A3) меню закрылось после выбора", await menuGone());
  const gA = await waitFor(async () => (await groups()).find((g) => g.name === "Новая группа") ?? null, 6000);
  check("A4) группа создана (родитель выбранной — корень)", !!gA && gA.parentId == null, JSON.stringify(gA));
  check("A5) в Core новая стоит СРАЗУ ПОД «Раздел A»", JSON.stringify(await roots()) === JSON.stringify(["Раздел A", "Новая группа", "Раздел B", "Раздел C"]), (await roots()).join(" > "));
  const orderA = await barOrder();
  check("A6) на строке новая папка отрисована под выбранной", gA && JSON.stringify(orderA.slice(0, 4)) === JSON.stringify([r1.id, gA.id, r2.id, r3.id]), orderA.join(","));
  const editA = await renameState(ui, `#bmbar .bm-folder[data-folder="${gA?.id}"]`);
  check("A7) имя новой папки — сразу в инлайн-правке", !!editA && editA.value === "Новая группа", JSON.stringify(editA));
  await park(); // наведённое меню папки уходит, правка имени остаётся в фокусе
  await sleep(500);
  await typeRename(ui, `#bmbar .bm-folder[data-folder="${gA.id}"]`, "Созданный");
  const renamedA = await waitFor(async () => ((await roots())[1] === "Созданный" ? 1 : null), 6000);
  check("A8) ввод имени + Enter — записано, место под «Раздел A» сохранено", !!renamedA, (await roots()).join(" > "));
  await sleep(400);
  await rightClick(ui, await folderCenter(gA.id));
  const textsA2 = texts(await waitMenu());
  check("A9) у новой папки то же меню с «Создать раздел…»", textsA2[0] === "Создать раздел…", textsA2.join(" | "));
  await menuKeys("ESC");
  await menuGone();
  await park();
  check("A10) Escape — без изменений (групп столько же)", (await roots()).length === 4, (await roots()).join(" > "));

  step("B) меню подпапки панели: раздел соседом под ней в той же папке");
  await click(ui, await folderCenter(r1.id)); // закреплено кликом
  const pw = await openPanelWs("bmfolder", r1.id);
  check("B0) панель папки открыта", !!pw);
  if (pw) {
    await pw.send("Runtime.enable");
    const subSel = (id) => `#bmFolder .bm-sub[data-sub="${id}"]`;
    await waitFor(() => pw.evalIn(`!!document.querySelector('${subSel(s1.id)}')`, false), 6000);
    await rightClick(pw, await center(pw, subSel(s1.id)));
    const textsB = texts(await waitMenu());
    check("B1) правый клик по подпапке — «Создать раздел…» первым", textsB[0] === "Создать раздел…", textsB.join(" | "));
    check(
      "B2) состав: переименовать / на уровень выше / удалить папку",
      textsB.includes("Переименовать…") && textsB.includes("Переместить на уровень выше") && textsB.includes("Удалить папку"),
      textsB.join(" | "),
    );
    await menuKeys("DOWN,RETURN");
    await menuGone();
    const gB = await waitFor(async () => (await groups()).find((g) => g.name === "Новый раздел" && g.parentId === r1.id) ?? null, 6000);
    check("B3) раздел создан В ТОЙ ЖЕ папке (родитель подпапки, не «как попало»)", !!gB, JSON.stringify(gB));
    check("B4) в Core стоит сразу под «Под 1»", JSON.stringify(await kids(r1.id)) === JSON.stringify(["Под 1", "Новый раздел", "Под 2"]), (await kids(r1.id)).join(" > "));
    const rowsB = await pw.evalIn("[...document.querySelectorAll('#bmFolder .bm-sub')].map((b) => Number(b.dataset.sub))", false);
    check("B5) в панели новая строка отрисована под «Под 1»", gB && JSON.stringify(rowsB) === JSON.stringify([s1.id, gB.id, s2.id]), String(rowsB));
    const editB = gB ? await renameState(pw, subSel(gB.id)) : null;
    check("B6) имя нового раздела — сразу в инлайн-правке", !!editB && editB.value === "Новый раздел", JSON.stringify(editB));
    await typeRename(pw, subSel(gB.id), "Вложенный");
    const renamedB = await waitFor(async () => ((await kids(r1.id))[1] === "Вложенный" ? 1 : null), 6000);
    check("B7) имя записано, место сохранено", !!renamedB, (await kids(r1.id)).join(" > "));
    await sleep(400);
    await rightClick(pw, await center(pw, subSel(gB.id)));
    const textsB2 = texts(await waitMenu());
    check("B8) у нового раздела то же меню", textsB2[0] === "Создать раздел…", textsB2.join(" | "));
    await menuKeys("ESC");
    await menuGone();
    closeWs(pw);
  }

  step("C) вылет подпапки (3-й уровень): тот же пункт, сестра 3-го уровня");
  // панель R1 закреплена кликом; настоящая мышь на строку «Под 1» открывает вылет
  const pwC = await openPanelWs("bmfolder", r1.id);
  let fly = null;
  if (pwC) {
    await move(pwC, await center(pwC, `#bmFolder .bm-sub[data-sub="${s1.id}"]`));
    fly = await openPanelWs("bmsub", s1.id);
    closeWs(pwC);
  }
  check("C0) наведение на подпапку панели открывает вылет (duopulse-313)", !!fly);
  if (fly) {
    await fly.send("Runtime.enable");
    const flySel = (id) => `.bm-sub[data-sub="${id}"]`;
    await waitFor(() => fly.evalIn(`!!document.querySelector('${flySel(x3.id)}')`, false), 6000);
    await rightClick(fly, await center(fly, flySel(x3.id)));
    const textsC = texts(await waitMenu());
    check("C1) меню строки 3-го уровня — «Создать раздел…» первым", textsC[0] === "Создать раздел…", textsC.join(" | "));
    await menuKeys("DOWN,RETURN");
    await menuGone();
    const gC = await waitFor(async () => (await groups()).find((g) => g.name === "Новый раздел" && g.parentId === s1.id) ?? null, 6000);
    check("C2) сестра 3-го уровня создана под «Глубокий» (потолок глубины ей не мешает)", !!gC && JSON.stringify(await kids(s1.id)) === JSON.stringify(["Глубокий", "Новый раздел"]), (await kids(s1.id)).join(" > "));
    await waitFor(
      () => fly.evalIn(`(() => { const b = document.querySelector(${JSON.stringify(flySel(gC?.id))}); return b && b.querySelector("input") ? 1 : null; })()`, false),
      5000,
    );
    const rowsC = await fly.evalIn("[...document.querySelectorAll('.bm-sub')].map((b) => Number(b.dataset.sub))", false);
    check("C3) в вылете новая строка под «Глубокий», имя — в правке", gC && JSON.stringify(rowsC) === JSON.stringify([x3.id, gC.id]) && !!(await renameState(fly, flySel(gC.id))), String(rowsC));
    closeWs(fly);
  }

  step("D) наведение после тяги на СТРОКЕ (регресс п.2)");
  const closedD = await closeAll(); // панель R1 закреплена кликом (фаза B)
  check("D0) панели закрыты перед тягой", !!closedD && (await livePanels()).length === 0);
  const pR2 = await folderCenter(r2.id);
  // тяга чипа U2 → папка R2: курсор сошёл с папки на чип, dragover/drop в точке pR2
  const drag1 = await page(ui, dragChipToFolder, U2, r2.id, pR2.x, pR2.y);
  const movedD = await waitFor(() => ui.evalIn(`!document.querySelector('#bmbar .bm-item[data-url="${U2}"]')`, false), 6000);
  check("D1) дроп чипа на папку строки прошёл (чип ушёл в папку)", drag1 === "ok" && movedD === true, String(drag1));
  // ре-рендер после дропа: синтетический pointerover на папке-приёмнике В ТОЧКЕ дропа
  await page(ui, hoverAt, `#bmbar .bm-folder[data-folder="${r2.id}"]`, pR2.x, pR2.y);
  await sleep(900);
  check("D2) курсор стоит в точке дропа — меню приёмника не вскакивает", (await panelGroup()) === null, `panel=${await panelGroup()}`);
  const pR3 = await folderCenter(r3.id);
  await move(ui, { x: Math.round((pR2.x + pR3.x) / 2), y: Math.round(pR3.y + 5) });
  await move(ui, pR3);
  const openedD = await waitFor(async () => ((await panelGroup()) === r3.id ? 1 : null), 2500);
  check("D3) РЕГРЕССИЯ п.2: после дропа наведение на другую папку строки открывает её меню БЕЗ ухода со строки", !!openedD, `panel=${await panelGroup()}`);

  step("E) открытое наведением меню другой папки после дропа уходит (без зомби)");
  await closeAll(); // меню R3 открыто наведением (фаза D)
  await move(ui, await folderCenter(r1.id));
  const hoverE = await waitFor(async () => ((await panelGroup()) === r1.id ? 1 : null), 3000);
  check("E0) папка R1 открыта НАВЕДЕНИЕМ", !!hoverE, `panel=${await panelGroup()}`);
  // тяга чипа «Чип 3»: курсор сошёл на чип (enter(null) — таймер ухода взведён),
  // тяга его держит (duopulse-317), дроп на R2 — курсор на другой папке
  const chipBy = (u) => `[...document.querySelectorAll('#bmbar .bm-item')].find((c) => c.dataset.url === ${JSON.stringify(u)})`;
  const dragE = await page(ui, (url) => {
    const chip = [...document.querySelectorAll("#bmbar .bm-item")].find((c) => c.dataset.url === url);
    if (!chip) return "no chip";
    chip.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, clientX: 10, clientY: 10 }));
    const dt = new DataTransfer();
    chip.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));
    return "ok";
  }, U3);
  await sleep(600); // > HOVER_CLOSE_MS: тяга держит открытое меню (duopulse-317)
  check("E1) во время тяги наведённое меню другой папки живёт (317)", dragE === "ok" && (await panelGroup()) === r1.id, `panel=${await panelGroup()}`);
  // как при настоящем перетаскивании: курсор идёт на папку-приёмник (pointer-
  // события тяги машина глушит — меню R1 живёт), дроп — в точке, где он и стоит;
  // после ре-рендера строки браузер сам шлёт pointerover под неподвижным
  // курсором — в точке последнего dragover (стенд его не подкладывает)
  await move(ui, { x: pR2.x, y: pR2.y - 6 });
  await move(ui, pR2);
  const aliveE = await panelGroup();
  check("E1b) курсор на папке-приёмнике во время тяги — меню R1 живёт, меню R2 не открылось", aliveE === r1.id, `panel=${aliveE}`);
  await page(ui, (url, folderId, x, y) => {
    const t = document.querySelector(`#bmbar .bm-folder[data-folder="${folderId}"]`);
    const chip = [...document.querySelectorAll("#bmbar .bm-item")].find((c) => c.dataset.url === url);
    if (!t || !chip) return 1;
    const dt = new DataTransfer();
    for (let i = 0; i < 3; i++)
      t.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
    t.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: dt }));
    chip.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: dt }));
    return 1;
  }, U3, r2.id, pR2.x, pR2.y);
  const closedE = await waitFor(async () => ((await panelGroup()) === null ? 1 : null), 3000);
  check("E2) после дропа меню R1 закрылось (курсор на другой папке — правило ухода, без зомби)", !!closedE, `panel=${await panelGroup()}`);
  await sleep(400);
  check("E3) меню приёмника R2 само не открылось", (await panelGroup()) === null, `panel=${await panelGroup()}`);
  const movedE = await waitFor(() => ui.evalIn(`!${chipBy(U3)}`, false), 5000);
  check("E4) чип «Чип 3» переложен в папку R2", movedE === true);

  step("F) тяга ВНУТРИ панели «из папки в папку»: вылет подпапки открывается движением курсора");
  await closeAll();
  await click(ui, await folderCenter(r1.id)); // закреплено кликом
  const pwF = await openPanelWs("bmfolder", r1.id);
  check("F0) панель папки R1 открыта", !!pwF);
  if (pwF) {
    await pwF.send("Runtime.enable");
    const rowSel = `#bmFolder .bm-row[data-url="${U1}"]`;
    const subF = `#bmFolder .bm-sub[data-sub="${s2.id}"]`;
    await waitFor(() => pwF.evalIn(`!!document.querySelector('${rowSel}')`, false), 6000);
    const pS2 = await center(pwF, subF);
    // тяга закладки на подпапку «Под 2»: pointerover по строке (курсор не на
    // подпапке), dragstart, dragover по «Под 2» (документ запоминает точку
    // тяги), drop, dragend — как при перетаскивании мышкой «из папки в папку»
    const dragF = await page(pwF, dragRowToSub, rowSel, subF, pS2.x, pS2.y);
    const movedF = await waitFor(() => pwF.evalIn(`!document.querySelector('${rowSel}')`, false), 6000);
    check("F1) закладка переложена в подпапку тягой внутри панели", dragF === "ok" && movedF === true, String(dragF));
    // ре-рендер после дропа: синтетический pointerover на «Под 2» В ТОЧКЕ дропа
    await page(pwF, hoverAt, subF, pS2.x, pS2.y);
    await sleep(900);
    check("F2) курсор стоит в точке дропа — вылет не вскакивает", (await flyGroup()) === null, `fly=${await flyGroup()}`);
    // настоящее движение: реальная мышь на строку «Под 1»
    const pS1 = await center(pwF, `#bmFolder .bm-sub[data-sub="${s1.id}"]`);
    await move(pwF, { x: Math.round(pS1.x + 30), y: Math.round((pS1.y + pS2.y) / 2) });
    await move(pwF, pS1);
    const openedF = await waitFor(async () => ((await flyGroup()) === s1.id ? 1 : null), 2500);
    check("F3) РЕГРЕССИЯ п.2 (панель): после тяги внутри панели наведение на подпапку открывает вылет", !!openedF, `fly=${await flyGroup()}`);
    closeWs(pwF);
  }

  step("G) консоль");
  const errs = consoleLog.filter((l) => !/net::ERR_|Failed to load resource/i.test(l));
  check("G1) консоль UI и панелей без ошибок", errs.length === 0, errs.slice(0, 3).join(" || "));
} catch (e) {
  fatal = String(e?.stack ?? e).slice(0, 600);
  console.log("FATAL", fatal);
} finally {
  const failed = results.filter((r) => !r.ok);
  console.log(`\nИтог: ${results.length - failed.length}/${results.length}${fatal ? " + FATAL" : ""}`);
  try {
    fs.writeFileSync(
      LAST_RUN,
      JSON.stringify({ at: new Date().toISOString(), exe: EXE, results, fatal, consoleLog: consoleLog.slice(0, 40) }, null, 2),
    );
  } catch {
    /* диск недоступен — итог уже в консоли */
  }
  closeWs(ui);
  try {
    app?.kill();
  } catch {}
  try {
    vite?.kill();
  } catch {}
  // чистка — деревом (taskkill /T): vite.kill()/app.kill() оставляют сирот
  // (5173) и держателей файлов webview2 (грабли 239)
  if (app) await run("taskkill", ["/PID", String(app.pid), "/T", "/F"]).catch(() => {});
  if (vite) await run("taskkill", ["/PID", String(vite.pid), "/T", "/F"]).catch(() => {});
  await killOurExes();
  if (NEED_VITE) await freePort(5173);
  await sleep(1500);
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    console.log("временный профиль остался:", tmp);
  }
  // HTTP-стенд закрыть явно — иначе node не выходит (порт слушается)
  httpServer.closeAllConnections();
  httpServer.close();
  process.exit(failed.length || fatal ? 1 : 0);
}

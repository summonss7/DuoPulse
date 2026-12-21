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
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT}`,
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

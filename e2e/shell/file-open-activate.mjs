#!/usr/bin/env node
// e2e/shell/file-open-activate.mjs — стенд ПОДНЯТИЯ ОКНА ПРИ ОТКРЫТИИ ФАЙЛА
// ИЗ ПРОВОДНИКА (карточка duopulse-333, жалоба «открываю файлы, которые
// открываются DuoPulse — видео, изображения — DuoPulse не раскрывается, а
// стоит свёрнутым в трее; открываю сам — файл внутри уже открыт»).
//
// Диагноз карточки: трея у DuoPulse нет — окно просто СВЁРНУТО (кнопка
// «свернуть»), а второй экземпляр (duopulse.exe <файл>) форвардит argv
// живому; тот открывал вкладку и звал show()+set_focus(): SW_SHOW свёрнутое
// окно не разворачивает, а tao set_focus для свёрнутого — пустая операция
// (`if is_visible && !is_minimized && !is_foreground`). Фикс —
// activate_main_window (main.rs): свернутое развернуть → показать → фокус.
//
// Запуск: node e2e/shell/file-open-activate.mjs [<exe>]
//   exe — сборка с ВШИТЫМ UI (по умолчанию src-tauri/target/release/
//   duopulse.exe; debug-билду нужен vite 5173 — не поддерживается).
// single-instance ВКЛЮЧЁН (проверяется именно форвард argv): чужой
// duopulse.exe держит мьютекс → SKIP всего стенда (duopulse-163).
//
// Механика: живой экземпляр (изолированный APPDATA, CDP — DUOPULSE_CDP_PORT
// 9266), окно переводится в нужное состояние Win32-помощником win-state.ps1
// (свернуть — как кнопка: WM_SYSCOMMAND SC_MINIMIZE), затем второй экземпляр с
// PNG-файлом (кириллица+пробел в имени — как из проводника). Состояние окна и
// передний план читаются GetForegroundWindow / IsIconic / IsWindowVisible /
// IsZoomed, открытая вкладка — по целям CDP (/json, цель с file:-адресом).
// «Чужое окно на переднем плане» — форма PowerShell (win-state.ps1 -Cmd form).
// Проверки (13):
//   1  окно живого экземпляра найдено, видимо, не свернуто
//   2  фон: чужое окно впереди, DuoPulse виден сзади (предусловие)
//   3  второй экземпляр с файлом гаснет (форвард argv), в живом — вкладка файла
//   4  окно сзади → на переднем плане
//   5  окно свёрнуто (предусловие)
//   6  свернутое → развёрнуто и видимо
//   7  свернутое → на переднем плане
//   8  свернутое → геометрия прежняя
//   9  развёрнутое на весь экран и свёрнутое → снова развёрнутое на весь экран
//      (IsZoomed) и на переднем плане
//  10  спрятанное окно (SW_HIDE) → снова видимо и на переднем плане
//  11  все 4 файла — вкладками живого экземпляра
//  12  второй процесс браузера не поднимался (один duopulse.exe нашего exe)
//  13  чистка: после выхода процессов нашего exe нет
// A/B: на exe до фикса (2.0.21) краснеют 6–9 — окно так и стоит свёрнутым.
//
// Результат — e2e/shell/file-open-activate-last-run.json (gitignore,
// рантайм-артефакт). Чистка — деревом (taskkill /T, грабли 239).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawn } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = path.resolve(
  process.argv[2] || path.join(ROOT, "src-tauri", "target", "release", "duopulse.exe"),
);
const CDP_PORT = Number(process.env.DUOPULSE_CDP_PORT || 9266);
const WIN_PS = path.join(import.meta.dirname, "win-state.ps1");
const LAST_RUN = path.join(ROOT, "e2e", "shell", "file-open-activate-last-run.json");
const FORM_TITLE = "duopulse-333-bg";
const EXE_PS = EXE.replace(/'/g, "''");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) =>
  new Promise((r) => {
    const p = spawn(cmd, args, { stdio: "ignore" });
    p.on("exit", () => r());
  });

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok, extra });
  console.log(`${ok ? "OK" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

// PowerShell с таймаутом (висящий вызов не должен вешать стенд)
function ps(args, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const p = spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      p.kill();
      reject(new Error(`powershell timeout: ${args.join(" ")}`));
    }, timeoutMs);
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.once("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.once("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out.trim());
      else reject(new Error(`powershell ${code}: ${err.slice(0, 300)}`));
    });
  });
}
const win = (cmd, o = {}) =>
  ps(
    [
      "-File",
      WIN_PS,
      "-Cmd",
      cmd,
      "-ProcId",
      String(o.procId || 0),
      "-Hwnd",
      String(o.hwnd || 0),
      "-Title",
      o.title || "",
    ],
    o.timeoutMs,
  );
const state = async (hwnd) => JSON.parse(await win("state", { hwnd }));
async function waitState(hwnd, pred, ms) {
  const t0 = Date.now();
  let s = await state(hwnd);
  while (!pred(s) && Date.now() - t0 < ms) {
    await sleep(150);
    s = await state(hwnd);
  }
  return s;
}
// процессы duopulse.exe: нашего exe (same) или чужого — фильтр по пути
const procs = async (same) =>
  Number(
    await ps([
      "-Command",
      `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath ${same ? "-eq" : "-ne"} '${EXE_PS}' } | Measure-Object | Select-Object -ExpandProperty Count`,
    ]),
  ) || 0;

// цели CDP с file:-адресом (вкладки открытых файлов)
async function fileTabs() {
  try {
    const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`, { signal: AbortSignal.timeout(3000) });
    return (await res.json())
      .filter((t) => t.type === "page" && t.url.startsWith("file:"))
      .map((t) => {
        try {
          return decodeURIComponent(t.url);
        } catch {
          return t.url;
        }
      });
  } catch {
    return [];
  }
}
const hasFile = (tabs, file) => tabs.some((u) => u.endsWith(file));

// второй экземпляр: по условию должен форвардить argv и погаснуть
function shellOpen(file, env, cwd) {
  const p = spawn(EXE, [file], { stdio: "ignore", env, cwd });
  return new Promise((res, rej) => {
    const timer = setTimeout(() => {
      p.kill();
      rej(new Error("второй экземпляр не погас за 20 с"));
    }, 20000);
    p.once("error", (e) => {
      clearTimeout(timer);
      rej(e);
    });
    p.once("exit", (code) => {
      clearTimeout(timer);
      res(code);
    });
  });
}

// маленький PNG (8-bit RGB) — файл ассоциации, как картинка из проводника
function crc32(buf) {
  let crc = 0xffffffff;
  for (const b of buf) {
    let c = (crc ^ b) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
    crc = ((crc >>> 8) ^ c) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, rgb) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) row.set(rgb, 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

let app = null;
let form = null;
let tmp = null;
const killTree = async (p) => {
  if (!p) return;
  try {
    p.kill();
  } catch {}
  await run("taskkill", ["/PID", String(p.pid), "/T", "/F"]);
};

const fmt = (s) =>
  s ? `iconic=${s.iconic} visible=${s.visible} zoomed=${s.zoomed} fg=${s.fg} rect=${s.rect}` : "—";

try {
  const foreign = await procs(false).catch(() => 1);
  if (foreign > 0) {
    check("SKIP: чужой duopulse.exe держит мьютекс single-instance", true, `${foreign} — duopulse-163`);
  } else {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "duopulse-333-"));
    const files = ["фото 1.png", "фото 2.png", "фото 3.png", "фото 4.png"];
    const colors = [
      [220, 40, 40],
      [40, 180, 60],
      [40, 90, 220],
      [230, 190, 30],
    ];
    files.forEach((name, i) => fs.writeFileSync(path.join(tmp, name), png(64, 48, colors[i])));
    const env = {
      ...process.env,
      APPDATA: tmp,
      DUOPULSE_ADBLOCK_LISTS: "",
      // CDP-порт — DUOPULSE_CDP_PORT (Core прокидывает remote-debugging-port
      // через API, паттерн docs-smoke)
      DUOPULSE_CDP_PORT: String(CDP_PORT),
      WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
    };
    delete env.DUOPULSE_E2E_NO_SINGLE_INSTANCE; // форвард argv — суть стенда
    app = spawn(EXE, [], { stdio: "ignore", env });

    // --- 1. окно живого экземпляра -------------------------------------------
    let hwnd = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < 60000 && !hwnd) {
      await sleep(500);
      hwnd = Number(await win("find", { procId: app.pid, title: "DuoPulse" }));
    }
    let s = hwnd ? await waitState(hwnd, (x) => x.visible && !x.iconic, 20000) : null;
    check(
      "1. окно живого экземпляра найдено, видимо, не свернуто",
      !!hwnd && s?.visible === 1 && s?.iconic === 0,
      fmt(s),
    );

    // --- 2. фон: чужое окно на переднем плане --------------------------------
    form = spawn(
      "powershell",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", WIN_PS, "-Cmd", "form", "-Title", FORM_TITLE],
      { stdio: "ignore", windowsHide: true },
    );
    let formHwnd = 0;
    const t1 = Date.now();
    while (Date.now() - t1 < 15000 && !formHwnd) {
      await sleep(300);
      formHwnd = Number(await win("find", { title: FORM_TITLE }));
    }
    s = hwnd ? await waitState(hwnd, (x) => x.fg === 0 && x.fgHwnd === formHwnd, 8000) : null;
    check(
      "2. фон: чужое окно впереди, DuoPulse виден сзади",
      !!formHwnd && s?.visible === 1 && s?.iconic === 0 && s?.fg === 0,
      `form=${formHwnd} ${fmt(s)}`,
    );

    // второй экземпляр с файлом + ожидание «окно развёрнуто, видимо, впереди»
    const openAndRaise = async (file) => {
      const code = await shellOpen(path.join(tmp, file), env, tmp);
      let tabs = [];
      const t = Date.now();
      while (Date.now() - t < 8000) {
        tabs = await fileTabs();
        if (hasFile(tabs, file)) break;
        await sleep(200);
      }
      const st = await waitState(hwnd, (x) => x.visible && !x.iconic && x.fg, 6000);
      return { code, tabs, st };
    };

    // --- 3–4. окно сзади -------------------------------------------------------
    if (hwnd) {
      const r = await openAndRaise(files[0]);
      check(
        "3. второй экземпляр с файлом гаснет (форвард argv), в живом — вкладка файла",
        r.code === 0 && hasFile(r.tabs, files[0]),
        `exit=${r.code} file:-вкладок=${r.tabs.length}`,
      );
      check("4. окно сзади → на переднем плане", r.st?.fg === 1, fmt(r.st));

      // --- 5–8. окно свёрнуто ---------------------------------------------------
      const before = await state(hwnd); // нормальная геометрия до сворачивания
      await win("min", { hwnd });
      const minimized = await waitState(hwnd, (x) => x.iconic === 1, 5000);
      check("5. окно свёрнуто", minimized?.iconic === 1, fmt(minimized));
      const r2 = await openAndRaise(files[1]);
      check(
        "6. свернутое окно → развёрнуто и видимо",
        r2.st?.iconic === 0 && r2.st?.visible === 1 && hasFile(r2.tabs, files[1]),
        `${hasFile(r2.tabs, files[1]) ? "вкладка открыта" : "вкладки нет"} ${fmt(r2.st)}`,
      );
      check("7. свернутое окно → на переднем плане", r2.st?.fg === 1, fmt(r2.st));
      check(
        "8. свернутое окно → геометрия прежняя",
        JSON.stringify(r2.st?.rect) === JSON.stringify(before?.rect),
        `до=${before?.rect} после=${r2.st?.rect}`,
      );
      if (r2.st?.iconic === 1) {
        // старый код: окно так и стоит свёрнутым — разворачиваем сами, чтобы
        // дойти до следующих фаз
        await win("restore", { hwnd });
        await waitState(hwnd, (x) => x.iconic === 0, 5000);
      }

      // --- 9. на весь экран и свёрнуто -------------------------------------------
      await win("max", { hwnd });
      const zoomed = await waitState(hwnd, (x) => x.zoomed === 1, 5000);
      await win("min", { hwnd });
      const min2 = await waitState(hwnd, (x) => x.iconic === 1, 5000);
      const r3 = await openAndRaise(files[2]);
      check(
        "9. развёрнутое на весь экран и свёрнутое → снова на весь экран и впереди",
        zoomed?.zoomed === 1 && min2?.iconic === 1 && r3.st?.zoomed === 1 && r3.st?.fg === 1,
        `до: zoomed=${zoomed?.zoomed} iconic=${min2?.iconic}; после: ${fmt(r3.st)}`,
      );

      // --- 10. спрятанное окно ---------------------------------------------------
      await win("restore", { hwnd });
      await waitState(hwnd, (x) => x.zoomed === 0, 5000);
      await win("hide", { hwnd });
      const hidden = await waitState(hwnd, (x) => x.visible === 0, 5000);
      const r4 = await openAndRaise(files[3]);
      check(
        "10. спрятанное окно (SW_HIDE) → снова видимо и на переднем плане",
        hidden?.visible === 0 && r4.st?.visible === 1 && r4.st?.fg === 1,
        `до: ${fmt(hidden)}; после: ${fmt(r4.st)}`,
      );

      // --- 11–12. итог -----------------------------------------------------------
      const tabs = await fileTabs();
      check(
        "11. все 4 файла — вкладками живого экземпляра",
        files.every((f) => hasFile(tabs, f)),
        `file:-вкладок=${tabs.length}`,
      );
    }
    const ours = await procs(true);
    check("12. второй процесс браузера не поднимался (один duopulse.exe нашего exe)", ours === 1, `${ours}`);
  }
} catch (e) {
  check("стенд завершился без исключения", false, String(e).slice(0, 200));
} finally {
  // чистка ДЕРЕВОМ (грабли 239)
  await killTree(app);
  await killTree(form);
  try {
    await run("powershell", [
      "-NoProfile",
      "-Command",
      `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -eq '${EXE_PS}' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F }`,
    ]);
  } catch {
    /* уже мертвы — ок */
  }
  let left = -1;
  if (tmp) {
    for (let i = 0; i < 20 && left !== 0; i++) {
      left = await procs(true).catch(() => -1);
      if (left !== 0) await sleep(500);
    }
    check("13. чистка: после выхода процессов нашего exe нет", left === 0, `${left}`);
  }
  try {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  } catch {}
  const passed = results.filter((r) => r.ok).length;
  fs.mkdirSync(path.dirname(LAST_RUN), { recursive: true });
  fs.writeFileSync(
    LAST_RUN,
    JSON.stringify({ when: new Date().toISOString(), exe: EXE, passed, total: results.length, results }, null, 2),
  );
  console.log(`\n${passed}/${results.length} проверок прошло; артефакт: ${LAST_RUN}`);
  process.exit(passed === results.length ? 0 : 1);
}

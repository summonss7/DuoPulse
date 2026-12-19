// e2e/page/image-open-smoke.mjs — стенд ОТКРЫТИЯ ИЗОБРАЖЕНИЙ в десктопной
// ветке (карточка duopulse-286, пожелание «можно ли открыть изображение для
// просмотра в нашем браузере … в списке программ не зарегистрирована наша
// программа»). Две фазы:
//
// A. argv → вкладка (как Проводник запускает «Открыть с помощью → DuoPulse»
//    и двойной клик): debug-exe + vite 5173 (UI дев-сборки) + CDP (порт
//    DUOPULSE_CDP_PORT, 9244) + картинки-фикстуры (PNG/ICO программно, JPEG —
//    ffmpeg из PATH, SVG текстом) в песочнице APPDATA. duopulse.exe "<файл>"
//    → вкладка file:// с image-документом WebView2 (contentType, naturalWidth);
//    второй экземпляр при живом браузере форвардит argv вкладкой же (SKIP по
//    чужому мьютексу duopulse-163, как docs-smoke 264).
// B. установщик: картинки НЕ в fileAssociations (NSIS-шаблон Tauri каждой
//    ассоциацией ЗАБИРАЕТ дефолт .ext — APP_ASSOCIATE), а в хуке
//    src-tauri/windows/hooks.nsh. Здесь:
//    B1 — makensis из кэша tauri (%LOCALAPPDATA%\tauri\NSIS; нет — SKIP)
//    компилирует мини-установщик с !include реального хука: синтаксис,
//    макросы и переменные шаблона (${MAINBINARYNAME}, $UpdateMode) живы;
//    B2 — инструкции реестра из тела обоих макросов хука исполняются
//    эмуляцией NSIS-команд (WriteRegStr/DeleteRegValue/DeleteRegKey → reg
//    add/delete; неизвестная инструкция роняет стенд) в настоящий HKCU.
//    Скомпилированный мини-установщик НЕ запускается: Defender машины
//    разработчика (PUA-защита + облако) блокирует крошечный неподписанный NSIS-
//    стаб с записью ассоциаций — EACCES на spawn и событие 2010 в журнале;
//    исполнение настоящего хука проверяет сам установщик релиза.
//    Проверяется: дефолты десяти расширений и UserChoice не тронуты; ProgId
//    «DuoPulse.Image» с командой; свои значения в .ext\OpenWithProgids (меню
//    «Открыть с помощью»); Applications\duopulse.exe (FriendlyAppName +
//    SupportedTypes); ветка удаления при обновлении ($UpdateMode=1) регистрацию
//    не снимает, обычная — снимает всё; системный список «Открыть с помощью»
//    сверяется тем же API, которым его строит Проводник (SHAssocEnumHandlers).
//
// Запуск: node e2e/page/image-open-smoke.mjs [путь-к-debug-exe]
// DP286_SKIP_HOOK=1 — только фаза A. DP286_DEBUG=1 — дамп CDP-целей.
// Результат — e2e/page/image-open-last-run.json (gitignore, рантайм-артефакт).
// Скриншот вкладки — %TEMP%/duopulse-286-desktop-tab.png.
// Чистка — деревом: taskkill /T на exe и vite (грабли карточки 239); чужой
// (Артёмов) exe и чужие node-процессы не трогаем — только свои PID.

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { deflateSync } from "node:zlib";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = process.argv[2] || path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe");
const CDP_PORT = Number(process.env.DUOPULSE_CDP_PORT || 9244);
const LAST_RUN = path.join(ROOT, "e2e", "page", "image-open-last-run.json");
const MAKENSIS = process.env.DP286_MAKENSIS ||
  path.join(process.env.LOCALAPPDATA || "", "tauri", "NSIS", "makensis.exe");
const HOOKS = path.join(ROOT, "src-tauri", "windows", "hooks.nsh");
// тот же список, что SHELL_IMAGE_EXTENSIONS (main.rs) — сверяет cargo-тест
const EXTS = ["jpg", "jpeg", "jfif", "png", "gif", "webp", "bmp", "svg", "avif", "ico"];
const PROGID = "DuoPulse.Image";
/** Список «Открыть с помощью» тем же API, которым его строит Проводник
 * (shell32 SHAssocEnumHandlers) — детерминированно и без окон на экране:
 * живой диалог OpenAs_RunDLL в сеансе инструмента сворачивается в
 * -32000,-32000 и UIA его не читает, а этот API возвращает те же данные
 * (путь exe каждого кандидата; сверено с живым диалогом на машине).
 * BOM — PowerShell 5.1 читает скрипт без BOM как ANSI. */
const HANDLERS_PS1 =
  "\ufeff" +
  [
    "param([string]$Ext = \".jpg\")",
    "$ErrorActionPreference = 'Stop'",
    'Add-Type @"',
    "using System;",
    "using System.Collections.Generic;",
    "using System.Runtime.InteropServices;",
    "namespace Dp286 {",
    '  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("F04061AC-1659-4a3f-A954-775AA57FC083")]',
    "  public interface IAssocHandler {",
    "    [PreserveSig] int GetName([MarshalAs(UnmanagedType.LPWStr)] out string ppsz);",
    "  }",
    '  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("973810AE-9599-4B88-9E4D-6EE98C9552DA")]',
    "  public interface IEnumAssocHandlers {",
    "    [PreserveSig] int Next(uint celt, [MarshalAs(UnmanagedType.Interface)] out IAssocHandler rgelt, out uint pceltFetched);",
    "  }",
    "  public static class Shell {",
    "    [DllImport(\"shell32.dll\", CharSet = CharSet.Unicode)]",
    "    static extern int SHAssocEnumHandlers(string pszExtra, int afFilter, out IEnumAssocHandlers ppEnumHandler);",
    "    public static List<string> Handlers(string ext) {",
    "      var r = new List<string>();",
    "      IEnumAssocHandlers e;",
    "      int hr = SHAssocEnumHandlers(ext, 0, out e);",
    "      if (hr != 0) { r.Add(\"HR=\" + hr); return r; }",
    "      for (int i = 0; i < 64; i++) {",
    "        IAssocHandler h; uint fetched;",
    "        if (e.Next(1, out h, out fetched) != 0 || fetched == 0) break;",
    "        string name; h.GetName(out name);",
    "        r.Add(name);",
    "        Marshal.ReleaseComObject(h);",
    "      }",
    "      Marshal.ReleaseComObject(e);",
    "      return r;",
    "  }",
    "}",
    "}",
    '"@',
    "foreach ($n in [Dp286.Shell]::Handlers($Ext)) { Write-Output $n }",
  ].join("\n") + "\n";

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
const skip = (name, why) => {
  results.push({ name, ok: true, skip: true, extra: why });
  console.log(`SKIP  ${name} — ${why}`);
};

// --- CDP -------------------------------------------------------------------------
function connect(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
  };
  const open = new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error("ws"));
  });
  open.catch(() => {});
  const send = (method, params = {}) =>
    open.then(
      () =>
        new Promise((res, rej) => {
          const i = ++id;
          // таймаут на каждый вызов: спрятанные/мёртвые цели иначе вешают стенд
          const timer = setTimeout(() => {
            pending.delete(i);
            rej(new Error(`cdp timeout ${method}`));
          }, 10000);
          pending.set(i, (m) => {
            clearTimeout(timer);
            m.error ? rej(new Error(m.error.message)) : res(m.result);
          });
          ws.send(JSON.stringify({ id: i, method, params }));
        }),
    );
  const evalJs = async (expression) =>
    (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.value;
  return { send, evalJs, close: () => ws.close() };
}
const targets = async () => {
  try {
    return (await (await fetch(`http://localhost:${CDP_PORT}/json`)).json()).filter((t) => t.type === "page");
  } catch {
    return [];
  }
};
/** Вкладка-картинка: цель file:// с именем файла (мёртвые цели закрываем). */
async function tabOf(encodedName, ms = 30000) {
  let dumped = false;
  for (let end = Date.now() + ms; Date.now() < end; ) {
    if (process.env.DP286_DEBUG && !dumped) {
      dumped = true;
      await sleep(2500);
      console.log("[debug] targets:", JSON.stringify((await targets()).map((t) => [t.type, t.url])));
      console.log("[debug] want:", encodedName);
    }
    for (const t of await targets()) {
      if (!/^file:\/\//i.test(t.url) || !t.url.includes(encodedName)) continue;
      const c = connect(t.webSocketDebuggerUrl);
      const info = await c.evalJs(`(() => {
        const i = document.querySelector("img");
        return {
          ct: document.contentType,
          img: i ? [i.naturalWidth, i.naturalHeight, i.complete] : null,
          svg: !!document.querySelector("svg"),
        };
      })()`).catch(() => null);
      if (info) return { c, info };
      c.close();
    }
    await sleep(500);
  }
  return null;
}

// --- фикстуры -------------------------------------------------------------------
const tmp = fs.mkdtempSync(path.join(process.env.TEMP || "/tmp", "duopulse-286-"));
const crc32 = (buf) => {
  let crc = 0xffffffff;
  for (const b of buf) {
    let c = (crc ^ b) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
};
function png(w, h, paint) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = paint(x, y);
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0)),
  ]);
}
const quadrants = (x, y) =>
  x % 80 < 40 ? (y % 80 < 40 ? [214, 48, 49] : [46, 204, 113]) : y % 80 < 40 ? [52, 152, 219] : [241, 196, 15];
const pngBytes = png(1200, 800, quadrants);
// ICO с PNG-записью (Vista+): ICONDIR + ICONDIRENTRY + PNG 32×32
const iconPng = png(32, 32, (x) => (x < 16 ? [0, 0, 0] : [255, 255, 255]));
const ico = Buffer.concat([
  Buffer.from([0, 0, 1, 0, 1, 0]),
  Buffer.from([32, 32, 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 22, 0, 0, 0]),
  Buffer.from([iconPng.length & 255, (iconPng.length >> 8) & 255, (iconPng.length >> 16) & 255, (iconPng.length >> 24) & 255]),
  iconPng,
]);
const hasFfmpeg = (() => {
  try {
    execFileSync(process.env.DP286_FFMPEG || "ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
const FIX = [
  // кириллица + пробел в имени — как из Проводника
  { key: "jpg", name: "фото 286.jpg", w: hasFfmpeg ? 900 : 1200, h: hasFfmpeg ? 600 : 800, ct: "image/jpeg" },
  { key: "png", name: "shot-286.png", w: 1200, h: 800, ct: "image/png" },
  { key: "ico", name: "icon-286.ico", w: 32, h: 32, ct: /^image\/(x-icon|vnd\.microsoft\.icon)$/ },
  { key: "svg", name: "лого 286.svg", svg: true, ct: "image/svg\\+xml" },
];
for (const f of FIX) f.file = path.join(tmp, f.name);
fs.writeFileSync(FIX[1].file, pngBytes);
fs.writeFileSync(FIX[2].file, ico);
fs.writeFileSync(FIX[3].file,
  `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="300" height="200" fill="#6c5ce7"/><text x="150" y="108" font-size="28" text-anchor="middle">DuoPulse 286</text></svg>`);
if (hasFfmpeg) {
  execFileSync(process.env.DP286_FFMPEG || "ffmpeg",
    ["-y", "-f", "lavfi", "-i", "testsrc2=size=900x600:rate=1", "-frames:v", "1", "-q:v", "3", FIX[0].file],
    { stdio: "ignore" });
} else fs.writeFileSync(FIX[0].file, pngBytes);

// --- реестр (фаза B) -------------------------------------------------------------
const reg = (args) => {
  try {
    return execFileSync("reg", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).replace(/\r/g, "");
  } catch {
    return "";
  }
};
const regOk = (args) => {
  try {
    execFileSync("reg", args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const regVal = (key, name = "") => {
  const out = reg(["query", key, ...(name ? ["/v", name] : ["/ve"])]);
  const line = out.split("\n").find((l) => /REG_\w/.test(l));
  return line ? line.trim().split(/\s{3,}/).slice(2).join("    ") : undefined;
};
const regHas = (key) => reg(["query", key]) !== "";
const CLASSES = "HKCU\\Software\\Classes";
const snapDefaults = () =>
  Object.fromEntries([
    ...EXTS.map((e) => [`.${e}`, regVal(`${CLASSES}\\.${e}`)]),
    ...EXTS.map((e) => [
      `user.${e}`,
      regVal(`HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.${e}\\UserChoice`),
    ]),
  ]);
const diffOf = (a, b) =>
  JSON.stringify(Object.fromEntries(Object.keys(a).filter((k) => a[k] !== b[k]).map((k) => [k, `${a[k]} → ${b[k]}`])));

/** Разбор строки NSIS на токены: кавычки — границы строки, внутри строки
 *  escape-последовательности NSIS ($\" — кавычка, $$ — доллар); backslash
 *  литерален (пути реестра). */
function nsisTokens(line) {
  const t = [];
  let i = 0;
  while (i < line.length) {
    if (/\s/.test(line[i])) {
      i++;
      continue;
    }
    if (line[i] === '"') {
      i++;
      let s = "";
      while (i < line.length && line[i] !== '"') {
        if (line[i] === "$" && i + 2 < line.length && line[i + 1] === "\\" && line[i + 2] === '"') {
          s += '"';
          i += 3;
        } else if (line[i] === "$" && line[i + 1] === "$") {
          s += "$";
          i += 2;
        } else {
          s += line[i++];
        }
      }
      i++;
      t.push(s);
    } else {
      const m = /^\S+/.exec(line.slice(i));
      t.push(m[0]);
      i += m[0].length;
    }
  }
  return t;
}

/** Инструкции реестра из тела макроса hooks.nsh: вложенные !insertmacro
 *  развёрнуты (${EXT} подставлен), переменные шаблона — как у tauri-bundler
 *  (${MAINBINARYNAME}, $INSTDIR). Поддержаны ровно те формы, что пишет хук;
 *  чужое (неизвестный макрос, инструкция, условие) — ошибка стенда, а не
 *  тихий пропуск: хук вырос — эмулятор обязан вырасти вместе с ним. */
function macroInstructions(src, name, vars, mode) {
  const lines = src.split(/\r?\n/);
  // «!macro NAME» или «!macro NAME ПАРАМЕТР…»
  const start = lines.findIndex((l) => new RegExp(`^!macro ${name}(\\s+\\S+)*\\s*$`).test(l.trim()));
  if (start < 0) throw new Error(`в hooks.nsh нет макроса ${name}`);
  const out = [];
  let active = true;
  for (let i = start + 1; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (/^!macroend\s*$/.test(raw)) return out;
    if (raw === "" || raw.startsWith(";") || raw.startsWith("#")) continue;
    if (raw.startsWith("${If}")) {
      if (raw !== "${If} $UpdateMode <> 1") throw new Error(`эмулятор: неизвестное условие «${raw}»`);
      active = mode !== "update";
      continue;
    }
    if (raw === "${EndIf}") {
      active = true;
      continue;
    }
    if (!active) continue;
    const l = raw
      .replace(/\$\{EXT\}/g, vars.EXT || "")
      .replace(/\$\{MAINBINARYNAME\}/g, "duopulse")
      .replace(/\$INSTDIR/g, vars.instDir || "");
    const tk = nsisTokens(l);
    if (tk[0] === "!insertmacro") {
      if (tk[1] === "DP_IMAGE_SHELL_NOTIFY") continue; // SHChangeNotify — не реестр
      if (tk[1] === "DP_IMAGE_OPENWITH" || tk[1] === "DP_IMAGE_OPENWITH_REMOVE") {
        if (!tk[2]) throw new Error(`эмулятор: !insertmacro ${tk[1]} без расширения`);
        out.push(...macroInstructions(src, tk[1], { ...vars, EXT: tk[2] }, mode));
        continue;
      }
      throw new Error(`эмулятор: неизвестный вложенный макрос «${tk[1]}»`);
    }
    const op = tk[0];
    if (op === "WriteRegStr" && tk[1] === "SHCTX" && tk.length === 5) {
      out.push({ op, subkey: `HKCU\\${tk[2]}`, name: tk[3], data: tk[4] });
    } else if (op === "DeleteRegValue" && tk[1] === "SHCTX" && tk.length === 4) {
      out.push({ op, subkey: `HKCU\\${tk[2]}`, name: tk[3] });
    } else if (op === "DeleteRegKey" && tk[1] === "SHCTX" && tk.length === 3) {
      out.push({ op, subkey: `HKCU\\${tk[2]}` });
    } else {
      throw new Error(`эмулятор: неизвестная инструкция «${raw}»`);
    }
  }
  throw new Error(`в hooks.nsh у макроса ${name} нет !macroend`);
}

/** Исполнить инструкции реестра; возвращает список отказов. */
function applyInstructions(list) {
  const fails = [];
  for (const ins of list) {
    let ok;
    if (ins.op === "WriteRegStr") {
      ok = regOk(["add", ins.subkey, ...(ins.name ? ["/v", ins.name] : ["/ve"]), "/t", "REG_SZ", "/d", ins.data ?? "", "/f"]);
    } else if (ins.op === "DeleteRegValue") {
      ok = regOk(["delete", ins.subkey, "/v", ins.name, "/f"]);
    } else {
      ok = regOk(["delete", ins.subkey, "/f"]);
    }
    if (!ok) fails.push(`${ins.op} ${ins.subkey} ${ins.name}`);
  }
  return fails;
}

async function main() {
  // --- чистка прошлых прогонов: только НАШ exe (Артём может держать свой DuoPulse)
  const EXE_PS = EXE.replace(/\\/g, "\\\\");
  await run("powershell", [
    "-NoProfile", "-Command",
    `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -eq '${EXE_PS}' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F }`,
  ]);
  const foreign = execFileSync("powershell", [
    "-NoProfile", "-Command",
    `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -ne '${EXE_PS}' } | Measure-Object | Select-Object -ExpandProperty Count`,
  ], { encoding: "utf8" }).trim();

  // ============================== A. argv → вкладка ==============================
  if (process.env.DP286_SKIP_TABS) {
    skip("argv → вкладка (фаза A целиком)", "DP286_SKIP_TABS");
  } else {
  const vite = spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore" });
  for (let t = 0; t < 60; t++) {
    try {
      await fetch("http://localhost:5173/");
      break;
    } catch {
      await sleep(500);
    }
  }
  const appEnv = {
    ...process.env,
    DUOPULSE_ADBLOCK_LISTS: "",
    DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
    // CDP-порт — DUOPULSE_CDP_PORT (Core сам прокидывает remote-debugging-port
    // через API: elevated-процессам WebView2 режет WEBVIEW2_* env)
    DUOPULSE_CDP_PORT: String(CDP_PORT),
    WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
  };
  // каждая картинка — холодным стартом своего экземпляра в своей песочнице
  // APPDATA (хранилище Core — sqlite, двух владельцев одного каталога быть не
  // может; каталог обязан существовать до старта); WebView2-папка общая:
  // экземпляры делят браузерный процесс и CDP-порт. По очереди: шквал
  // одновременных запусков WebView2 даёт ERROR_BUSY на старте (флак среды).
  const launch = (file, n, env = appEnv) => {
    const appdata = path.join(tmp, `p${n}`);
    fs.mkdirSync(appdata, { recursive: true });
    const a = spawn(EXE, [file], { stdio: ["ignore", "ignore", "pipe"], env: { ...env, APPDATA: appdata } });
    // хвост stderr — диагностика «вкладка не найдена» (старт Core пишет тайминги)
    a.stderrLog = "";
    a.stderr.on("data", (d) => {
      a.stderrLog = (a.stderrLog + String(d)).slice(-600);
    });
    return a;
  };
  let app = null;
  try {
    const tabs = {};
    for (const [i, f] of FIX.entries()) {
      app = launch(f.file, i);
      tabs[f.key] = await tabOf(encodeURIComponent(f.name));
      if (f.key === "jpg" && tabs[f.key]) {
        const shot = await tabs[f.key].c.send("Page.captureScreenshot", { format: "png" }).catch(() => null);
        if (shot?.data) {
          fs.writeFileSync(path.join(process.env.TEMP || tmp, "duopulse-286-desktop-tab.png"), Buffer.from(shot.data, "base64"));
        }
      }
      tabs[f.key]?.c.close();
      f.log = (app.stderrLog || "").replace(/\s+/g, " ").slice(-200);
      if (app.exitCode === null) await run("taskkill", ["/PID", String(app.pid), "/T", "/F"]).catch(() => {});
      app = null;
      await sleep(1000);
    }
    // jpg: кириллица/пробел — как из Проводника
    const tab = tabs.jpg;
    check("argv .jpg (кириллица+пробел): вкладка file:// с image-документом WebView2",
      !!tab && tab.info.ct === "image/jpeg" && tab.info.img?.[2] === true,
      tab ? `${tab.info.ct} ${tab.info.img?.join("×")}` : `вкладка не найдена за 30 с — ${FIX[0].log}`);
    check("jpg: размеры = фикстуре", !!tab && tab.info.img?.[0] === FIX[0].w && tab.info.img?.[1] === FIX[0].h,
      tab ? `${tab.info.img?.[0]}×${tab.info.img?.[1]}` : "");
    for (const f of FIX.slice(1)) {
      const t2 = tabs[f.key];
      let ok = !!t2;
      let extra = "";
      if (t2) {
        if (f.svg) {
          ok = t2.info.ct === "image/svg+xml" && t2.info.svg;
          extra = `${t2.info.ct} svg=${t2.info.svg}`;
        } else {
          ok = (f.ct instanceof RegExp ? f.ct.test(t2.info.ct) : t2.info.ct === f.ct) &&
            t2.info.img?.[0] === f.w && t2.info.img?.[1] === f.h;
          extra = `${t2.info.ct} ${t2.info.img?.join("×")}`;
        }
      } else extra = `вкладка не найдена — ${f.log}`;
      check(`argv .${f.key}: вкладка с image-документом`, ok, extra);
    }

    // второй экземпляр при живом браузере: argv форвардится вкладкой
    if (foreign === "0") {
      const envLive = { ...appEnv };
      delete envLive.DUOPULSE_E2E_NO_SINGLE_INSTANCE;
      app = launch(FIX[0].file, "live", envLive);
      const first = await tabOf(encodeURIComponent(FIX[0].name));
      first?.c.close();
      // та же песочница: мьютекс single-instance — на профиль
      const second = spawn(EXE, [FIX[1].file], { stdio: "ignore", env: envLive });
      const exit = await new Promise((r) => {
        second.on("exit", (code) => r(code));
        setTimeout(() => r("timeout"), 20000);
      });
      const t3 = await tabOf(encodeURIComponent(FIX[1].name));
      check("второй экземпляр при живом браузере: гаснет, картинка — вкладкой в первом (форвард argv)",
        exit !== "timeout" && !!t3, `exit=${exit}`);
      t3?.c.close();
    } else {
      skip("второй экземпляр при живом браузере: форвард argv", "чужой DuoPulse держит мьютекс (duopulse-163)");
    }
  } finally {
    if (app && app.exitCode === null) await run("taskkill", ["/PID", String(app.pid), "/T", "/F"]).catch(() => {});
    // npm-shell оставляет сироту на 5173 (грабли 239) — дерево своего PID
    if (vite.exitCode === null) await run("taskkill", ["/PID", String(vite.pid), "/T", "/F"]).catch(() => {});
  }
  }

  // ============================== B. хук установщика ==============================
  if (process.env.DP286_SKIP_HOOK) {
    skip("хук установщика: реестр HKCU", "DP286_SKIP_HOOK");
    return;
  }
  const hook = fs.readFileSync(HOOKS, "utf8");

  // B1. makensis: реальный хук компилируется внутри мини-установщика
  if (!fs.existsSync(MAKENSIS)) {
    skip("makensis: hooks.nsh компилируется (мини-установщик с реальным хуком)",
      `нет makensis (${MAKENSIS}) — кэш tauri появляется после первой сборки NSIS`);
  } else {
    const dir = path.join(tmp, "hook");
    fs.mkdirSync(dir, { recursive: true });
    const nsis = path.join(dir, "hooktest.nsi");
    const out = path.join(dir, "hooktest.exe");
    const W = (p) => p.replace(/\//g, "\\");
    fs.writeFileSync(nsis, `Unicode true
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!define MAINBINARYNAME "duopulse"
!include "${W(HOOKS)}"
Var UpdateMode
Name "DuoPulse hooktest"
OutFile "${W(out)}"
InstallDir "${W(path.join(dir, "app"))}"
Section
  StrCpy $UpdateMode 0
  !insertmacro NSIS_HOOK_POSTINSTALL
  WriteUninstaller "$INSTDIR\\uninstall.exe"
SectionEnd
Section "Uninstall"
  StrCpy $UpdateMode 0
  !insertmacro NSIS_HOOK_POSTUNINSTALL
SectionEnd
`, "utf8");
    let compile = "";
    try {
      compile = execFileSync(MAKENSIS, ["-INPUTCHARSET", "UTF8", "/V2", nsis],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      compile = `FAIL ${e.stdout || ""} ${e.stderr || ""}`;
    }
    check("makensis: hooks.nsh компилируется (мини-установщик с реальным хуком)",
      fs.existsSync(out) && !/\bError\b|aborting/.test(compile),
      compile.split("\n").filter((l) => /Error|error|aborting/.test(l)).join(" | ").slice(0, 300) || "exe собран");
    // сам exe не запускаем и не оставляем: Defender блокирует такой стаб
    fs.rmSync(out, { force: true });
  }

  // B2. инструкции реестра обоих макросов — в настоящий HKCU
  const instDir = path.join(tmp, "hook", "app");
  fs.mkdirSync(instDir, { recursive: true });
  // ProgId должен указывать на существующий exe — иначе shell прячет пункт
  fs.copyFileSync(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "where.exe"),
    path.join(instDir, "duopulse.exe"));

  const before = snapDefaults();
  const fails = applyInstructions(macroInstructions(hook, "NSIS_HOOK_POSTINSTALL", { instDir }, "install"));
  check("POSTINSTALL: инструкции реестра исполнены без отказов", fails.length === 0, fails.join("; "));
  const after = snapDefaults();
  check("дефолты десяти расширений и UserChoice не тронуты (хук НЕ забирает «по умолчанию»)",
    JSON.stringify(before) === JSON.stringify(after), diffOf(before, after));
  const cmd = regVal(`${CLASSES}\\${PROGID}\\shell\\open\\command`);
  check("ProgId DuoPulse.Image: команда «open» ведёт на duopulse.exe \"%1\"",
    cmd === `"${instDir}\\duopulse.exe" "%1"`, cmd);
  check("ProgId DuoPulse.Image: иконка — exe",
    regVal(`${CLASSES}\\${PROGID}\\DefaultIcon`) === `"${instDir}\\duopulse.exe",0`);
  const missing = EXTS.filter((e) => regVal(`${CLASSES}\\.${e}\\OpenWithProgids`, PROGID) === undefined);
  check("OpenWithProgids всех десяти расширений: значение DuoPulse.Image (меню «Открыть с помощью»)",
    missing.length === 0, missing.length ? `нет: ${missing.join(",")}` : "jpg…ico");
  const supported = EXTS.filter((e) => regVal(`${CLASSES}\\Applications\\duopulse.exe\\SupportedTypes`, `.${e}`) === undefined);
  check("Applications\\duopulse.exe: SupportedTypes (десять) + FriendlyAppName",
    supported.length === 0 && regVal(`${CLASSES}\\Applications\\duopulse.exe`, "FriendlyAppName") === "DuoPulse",
    supported.length ? `нет: ${supported.join(",")}` : "");

  // живой список «Открыть с помощью» — API Проводника (SHAssocEnumHandlers):
  // DuoPulse обязан присутствовать как кандидат по каждому из расширений
  const hs = path.join(tmp, "handlers.ps1");
  fs.writeFileSync(hs, HANDLERS_PS1, "utf8");
  const handlersOf = (ext) => {
    try {
      return execFileSync("powershell",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", hs, "-Ext", ext],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30000 })
        .split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    } catch {
      return [];
    }
  };
  const ours = (ext) =>
    handlersOf(ext).some((h) => h.toLowerCase() === (instDir + "\\duopulse.exe").toLowerCase());
  for (const ext of [".jpg", ".png", ".webp", ".svg", ".ico"]) {
    check("системный список «Открыть с помощью» " + ext + ": DuoPulse в списке (SHAssocEnumHandlers)",
      ours(ext));
  }

  // обновление: ветка удаления при $UpdateMode=1 регистрацию не снимает
  applyInstructions(macroInstructions(hook, "NSIS_HOOK_POSTUNINSTALL", { instDir }, "update"));
  check("POSTUNINSTALL при обновлении ($UpdateMode=1): регистрация остаётся",
    regVal(`${CLASSES}\\.${EXTS[0]}\\OpenWithProgids`, PROGID) !== undefined && regHas(`${CLASSES}\\${PROGID}`) &&
      regHas(`${CLASSES}\\Applications\\duopulse.exe`));
  const fails2 = applyInstructions(macroInstructions(hook, "NSIS_HOOK_POSTUNINSTALL", { instDir }, "uninstall"));
  check("POSTUNINSTALL: инструкции реестра исполнены без отказов", fails2.length === 0, fails2.join("; "));
  const gone = {
    progid: regHas(`${CLASSES}\\${PROGID}`),
    ext: EXTS.filter((e) => regVal(`${CLASSES}\\.${e}\\OpenWithProgids`, PROGID) !== undefined),
    app: regHas(`${CLASSES}\\Applications\\duopulse.exe`),
  };
  check("POSTUNINSTALL (обычный): регистрация снята целиком", !gone.progid && gone.ext.length === 0 && !gone.app,
    JSON.stringify(gone));
  check("после снятия DuoPulse в системном списке «Открыть с помощью» больше нет",
    !ours(".jpg"));
  const final = snapDefaults();
  check("после снятия дефолты расширений прежние", JSON.stringify(final) === JSON.stringify(before), diffOf(before, final));
}

try {
  await main();
} catch (e) {
  results.push({ name: "стенд упал", ok: false, extra: String(e?.stack || e) });
  console.error(e);
}
const passed = results.filter((r) => r.ok).length;
fs.writeFileSync(LAST_RUN, JSON.stringify({ when: new Date().toISOString(), exe: EXE, results, passed, total: results.length }, null, 2));
console.log(`\n${passed}/${results.length} — ${LAST_RUN}`);
process.exitCode = passed === results.length ? 0 : 1;

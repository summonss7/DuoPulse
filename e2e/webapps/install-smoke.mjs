// e2e/webapps/install-smoke.mjs — стенд УСТАНОВКИ САЙТОВ ПРИЛОЖЕНИЯМИ, этап 2
// (карточка duopulse-249, зонтичная 243): ярлык .lnk оживает — полный цикл
// «⋮»-меню → панель → install (ярлыки в env-песочнице DUOPULSE_WEBAPPS_*_DIR,
// реальные «Рабочий стол»/«Пуск» не трогаем); окно приложения в живом браузере
// кнопкой «Открыть» на duopulse://apps; закрытие окон (Chrome-семантика);
// cold-старт по ярлыку (--duopulse-app=<id>: ТОЛЬКО app-окно, main не
// создаётся); повторный запуск при живом окне — single-instance форвард;
// несуществующий id — деграда браузером; снос через duopulse://apps.
//
// Запуск: node e2e/webapps/install-smoke.mjs [путь-к-duopulse.exe]
// (до запуска: cargo build — свежий exe; UI — живьём из vite 5173).
//
// Проверки (20): контент-вкладка; UI-цель; панель установки пунктом меню;
// мета (адрес + имя из манифеста); install + .lnk читается (цель/аргумент);
// single-instance форвард с тем же id (окно ОДНО — фокус; SKIP, если чужой
// duopulse.exe держит мьютекс — duopulse-163); «Открыть» поднимает окно
// (контент-бандл жив); заголовок окна = заголовок страницы (on_title);
// блокировщик 403 на BLOCK_TEST_PATH (паттерн 190); свой origin _blank —
// навигация в app-окне; чужой origin _blank — вкладка в main; закрытие
// app-окна не гасит браузер; повторное «Открыть» и закрытие main не гасит
// app-окно; main закрыт — чужой origin _blank поднимает браузер ЗАНОВО
// вкладкой (duopulse-255, семантика Chrome; app-окно не уезжает); последнее
// окно — выход; cold-старт: только app-окно (нет UI-цели,
// нет окна main, заголовок страницы, контент); несуществующий id — деграда
// (main поднят, app-окна нет, процесс жив); удаление сносит .lnk.
//
// Результат — e2e/webapps/install-smoke-last-run.json (gitignore,
// рантайм-артефакт). Чистка — деревом: taskkill /T на vite и все exe
// (грабли 239: vite.kill() оставляет сироту на 5173).

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { spawn } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = process.argv[2] || path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe");
const HTTP_PORT = Number(process.env.HTTP_PORT || 8898); // 8899 — excludedportrange (грабли duopulse-120)
const CDP_PORT = Number(process.env.CDP_PORT || 9237);
const CDP_PORT_COLD = Number(process.env.CDP_PORT_COLD || 9238);
const CDP_PORT_DEGRADE = Number(process.env.CDP_PORT_DEGRADE || 9239);
const LAST_RUN = path.join(ROOT, "e2e", "webapps", "install-smoke-last-run.json");

const APP_URL = `http://127.0.0.1:${HTTP_PORT}/app`;
const APP_ID = crypto.createHash("sha256").update(APP_URL).digest("hex").slice(0, 16);
const MANIFEST_NAME = "DP249 Manifest App";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) =>
  new Promise((r) => {
    const p = spawn(cmd, args, { stdio: "ignore" });
    p.on("exit", () => r());
  });
/** spawn со сбором stdout (для PowerShell-помощников). */
const capture = (cmd, args) =>
  new Promise((r) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("exit", () => r(out.trim()));
  });

const results = [];
/** ok === "skip" — проверка неприменима в этой среде (не FAIL, не в зачёт). */
const check = (name, ok, extra = "") => {
  const row = { name, ok: !!ok, extra: String(extra).slice(0, 400) };
  if (ok === "skip") {
    row.ok = true;
    row.skipped = true;
  }
  results.push(row);
  console.log(`${row.skipped ? "SKIP" : ok ? "OK" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

/** CDP-коннект: таймауты на вызовы; мёртвые цели прошлых сессий не мешают. */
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
        return "EXC: " + String(d).slice(0, 300);
      }
      return r?.result?.value;
    });
  return { ws, send, evalIn };
}

const waitFor = async (fn, ms, stepMs = 400) => {
  for (let end = Date.now() + ms; Date.now() < end; ) {
    const v = await fn();
    if (v) return v;
    await sleep(stepMs);
  }
  return null;
};

/** Список CDP-целей порта; безопасно к мгновенным отказам сокета. */
const targets = async (port) => {
  try {
    const list = await (await fetch(`http://localhost:${port}/json`)).json();
    return list.filter((t) => t.type === "page");
  } catch {
    return [];
  }
};
/** Найти цель по предикату (DOM-предикат — паттерн соседних стендов). */
const findTarget = async (port, predicate, ms = 60000) =>
  waitFor(async () => {
    for (const t of await targets(port)) {
      if (predicate(t)) return t;
    }
    return null;
  }, ms);

// --- страницы стенда ---------------------------------------------------------
// /app — устанавливаемая: манифест + иконка; /app2 — свой origin для _blank;
// /other — ЧУЖОЙ origin: сервер тот же, но localhost ≠ 127.0.0.1 (origin —
// схема+хост+порт), как кросс-доменный сайт.
// PNG-иконка 192×192 RGBA — программно (crc32+IHDR+IDAT+IEND, паттерн
// webapps-install-smoke 250; БЕЗ внешних файлов): duopulse-255 пересобирает
// её в многослойный ICO (BMP 16–48 + PNG 64–192) — 1×1 фикстура давала
// контейнер с одной записью 1px
const PNG_ICON = (() => {
  const table = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const SIZE = 192;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0);
  ihdr.writeUInt32BE(SIZE, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8 бит, RGBA
  const scanline = Buffer.alloc(1 + SIZE * 4);
  for (let x = 0; x < SIZE; x++) {
    const o = 1 + x * 4;
    scanline[o] = 0x0a; scanline[o + 1] = 0x8f; scanline[o + 2] = 0x3c; scanline[o + 3] = 0xff;
  }
  const idat = zlib.deflateSync(Buffer.concat(Array.from({ length: SIZE }, () => scanline)));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0)),
  ]);
})();
const page = (title, marker, extraHead = "") =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${extraHead}</head>` +
  `<body><h1>${title}</h1><script>window.DP249 = ${JSON.stringify(marker)};</script></body></html>`;
const APP_PAGE = page(
  "DP249 App Page",
  "app",
  `<link rel="manifest" href="/manifest.json"><link rel="icon" href="/icon.png" sizes="192x192">`,
);
const APP2_PAGE = page("DP249 Second Page", "app2");
const OTHER_PAGE = page("DP249 Other Origin", "other");
const MANIFEST = JSON.stringify({
  name: MANIFEST_NAME,
  short_name: "DP249 App",
  start_url: "/app",
  display: "standalone",
  icons: [{ src: "/icon.png", sizes: "192x192", type: "image/png" }],
});

const httpServer = http.createServer((req, res) => {
  if (req.url.startsWith("/app2")) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(APP2_PAGE);
  } else if (req.url.startsWith("/app")) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(APP_PAGE);
  } else if (req.url.startsWith("/other")) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(OTHER_PAGE);
  } else if (req.url.startsWith("/manifest.json")) {
    res.writeHead(200, { "Content-Type": "application/manifest+json" });
    res.end(MANIFEST);
  } else if (req.url.startsWith("/icon.png")) {
    res.writeHead(200, { "Content-Type": "image/png" });
    res.end(PNG_ICON);
  } else {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => httpServer.listen(HTTP_PORT, "127.0.0.1", r));

// --- PowerShell-помощник: заголовки окон процесса, WM_CLOSE, чтение .lnk ---
// Делегат EnumWindows НЕ стримит Write-Output наружу — собираем в ArrayList
// и печатаем ПОСЛЕ перебора (паттерн e2e/bookmarks/dp242-menu.ps1).
const tmp = fs.mkdtempSync(path.join(process.env.TEMP || "/tmp", "duopulse-249-"));
const PS_HELPER = path.join(tmp, "win.ps1");
fs.writeFileSync(
  PS_HELPER,
  String.raw`
param([string]$Action, [int]$ProcId, [string]$Title, [string]$LnkPath)
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class W32 {
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lp);
  public delegate bool EnumWindowsProc(IntPtr h, IntPtr lp);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);
}
"@
if ($Action -eq "list") {
  $titles = New-Object System.Collections.ArrayList
  $cb = {
    param($h, $lp)
    $wpid = 0
    [W32]::GetWindowThreadProcessId($h, [ref]$wpid) | Out-Null
    if ($wpid -eq $ProcId -and [W32]::IsWindowVisible($h)) {
      $sb = New-Object System.Text.StringBuilder(512)
      if ([W32]::GetWindowTextW($h, $sb, 512) -gt 0) { [void]$titles.Add($sb.ToString()) }
    }
    return $true
  }
  [W32]::EnumWindows($cb, [IntPtr]::Zero) | Out-Null
  $titles | ForEach-Object { Write-Output $_ }
} elseif ($Action -eq "close") {
  $hits = New-Object System.Collections.ArrayList
  $cb2 = {
    param($h, $lp)
    $wpid = 0
    [W32]::GetWindowThreadProcessId($h, [ref]$wpid) | Out-Null
    if ($wpid -eq $ProcId -and [W32]::IsWindowVisible($h)) {
      $sb = New-Object System.Text.StringBuilder(512)
      if ([W32]::GetWindowTextW($h, $sb, 512) -gt 0 -and $sb.ToString() -eq $Title) { [void]$hits.Add($h) }
    }
    return $true
  }
  [W32]::EnumWindows($cb2, [IntPtr]::Zero) | Out-Null
  foreach ($h in $hits) { [W32]::PostMessageW($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null }
  if ($hits.Count -gt 0) { Write-Output "ok" } else { Write-Output "notfound" }
} elseif ($Action -eq "lnk") {
  $sh = New-Object -ComObject WScript.Shell
  $lnk = $sh.CreateShortcut($LnkPath)
  Write-Output ("target=" + $lnk.TargetPath)
  Write-Output ("args=" + $lnk.Arguments)
}
`,
);
const psWin = (action, pid, title = "") =>
  capture("powershell", [
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    PS_HELPER,
    "-Action",
    action,
    "-ProcId",
    String(pid),
    "-Title",
    title,
  ]);
const psLnk = (lnkPath) =>
  capture("powershell", [
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    PS_HELPER,
    "-Action",
    "lnk",
    "-LnkPath",
    lnkPath,
  ]);
/** Заголовки видимых топ-левел окон процесса (консоль debug-exe не мешает). */
const winTitles = async (pid) => {
  const out = await psWin("list", pid);
  return out ? out.split(/\r?\n/).filter(Boolean) : [];
};

// Ярлыки — в песочницу стенда: реальные «Рабочий стол»/«Пуск» не трогаем.
// «Пуск» — подпапка «DuoPulse Apps» (shortcut.rs STARTMENU_SUBDIR).
const DESKTOP_DIR = path.join(tmp, "desktop");
const STARTMENU_DIR = path.join(tmp, "startmenu");
fs.mkdirSync(DESKTOP_DIR, { recursive: true });
fs.mkdirSync(STARTMENU_DIR, { recursive: true });
const lnkDesktop = path.join(DESKTOP_DIR, `${MANIFEST_NAME}.lnk`);
const lnkStart = path.join(STARTMENU_DIR, "DuoPulse Apps", `${MANIFEST_NAME}.lnk`);

// --- чистка прошлых прогонов: только НАШ exe (Artem может держать свой) ------
const EXE_PS = EXE.replace(/\\/g, "\\");
await capture("powershell", [
  "-NoProfile",
  "-Command",
  `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -eq '${EXE_PS}' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F }`,
]);
// Чужой DuoPulse держит мьютекс single-instance → форвард ушёл бы в него
// (duopulse-163): фаза single-instance тогда выключается (SKIP).
const foreign = (
  await capture("powershell", [
    "-NoProfile",
    "-Command",
    `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -ne '${EXE_PS}' } | Measure-Object | Select-Object -ExpandProperty Count`,
  ])
).trim();
const singleInstanceFree = foreign === "0";

/** Общее окружение экземпляров стенда (профиль/ярлыки/CDP — свои песочницы). */
const envFor = (cdpPort, extra = {}) => ({
  ...process.env,
  APPDATA: tmp,
  DUOPULSE_ADBLOCK_LISTS: "",
  DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
  DUOPULSE_CDP_PORT: String(cdpPort),
  DUOPULSE_WEBAPPS_DESKTOP_DIR: DESKTOP_DIR,
  DUOPULSE_WEBAPPS_STARTMENU_DIR: STARTMENU_DIR,
  WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
  ...extra,
});

let vite = null;
let app = null; // главный (A) экземпляр
const procs = [];
try {
  step: {
    vite = spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore" });
    procs.push(vite);

    // --- фаза A: установка через реальный путь «⋮»-меню → панель ----------
    // Мьютекс свободен → single-instance ВКЛЮЧЁН у A: проверяем форвард
    // ярлыка в живой экземпляр; чужой duopulse.exe — гасим у себя (duopulse-163).
    const envA = envFor(CDP_PORT, { DUOPULSE_START_URL: APP_URL });
    if (singleInstanceFree) delete envA.DUOPULSE_E2E_NO_SINGLE_INSTANCE;
    app = spawn(EXE, [], { stdio: "ignore", env: envA });
    procs.push(app);

    const tab = await findTarget(CDP_PORT, (t) => t.url.startsWith(APP_URL), 90000);
    check("контент-вкладка стенда поднялась (CDP)", !!tab, tab?.url ?? "не дождались");
    if (!tab) break step;
    const tabWs = connect(tab.webSocketDebuggerUrl);
    await tabWs.send("Runtime.enable").catch(() => {});

    const ui = await findTarget(
      CDP_PORT,
      (t) => /localhost:5173/.test(t.url) && !/panel=/.test(t.url),
      90000,
    );
    check("UI-цель (vite 5173) поднялась", !!ui, ui?.url ?? "не дождались");
    if (!ui) break step;
    const uiWs = connect(ui.webSocketDebuggerUrl);
    await uiWs.send("Runtime.enable").catch(() => {});
    await waitFor(() => uiWs.evalIn(`document.querySelectorAll('.tab').length > 0 ? 1 : 0`, false), 20000);

    // 3. панель установки открывается пунктом «⋮»-меню (реальный путь)
    await uiWs.evalIn(
      `document.querySelector('#mainMenu').hidden = false; document.querySelector('#mainMenu button[data-act="installApp"]').click(); 1`,
    );
    const panel = await findTarget(CDP_PORT, (t) => /panel=webapp/.test(t.url), 30000);
    check(
      "панель «Установить как приложение…» открыта пунктом «⋮»-меню",
      !!panel,
      panel?.url ?? "не дождались",
    );
    if (!panel) break step;
    const panelWs = connect(panel.webSocketDebuggerUrl);
    await panelWs.send("Runtime.enable").catch(() => {});

    // 4. мета собрана (probe → webapps:meta → форма)
    const metaOk = await waitFor(async () => {
      const site = await panelWs.evalIn(`document.getElementById('webappInstallSite').textContent`, false);
      const name = await panelWs.evalIn(`document.getElementById('webappInstallName').value`, false);
      return site === APP_URL && name === MANIFEST_NAME ? name : null;
    }, 20000);
    const metaSeen = metaOk
      ? ""
      : String(
          await panelWs.evalIn(
            `document.getElementById('webappInstallSite').textContent + ' | ' + document.getElementById('webappInstallName').value`,
            false,
          ),
        );
    check("мета собрана: адрес и имя из манифеста в форме", !!metaOk, metaSeen);

    // 5. установка кнопкой панели + ярлыки читаются
    await panelWs.evalIn(`document.getElementById('webappInstallOk').click(); 1`);
    let statusSeen = "";
    const installedRaw = await waitFor(async () => {
      statusSeen = String(
        await panelWs.evalIn(
          `document.getElementById('webappInstallStatus').textContent + ' || ' + document.getElementById('webappInstallOk').textContent + ' || ' + document.getElementById('webappInstallOk').disabled`,
          false,
        ),
      );
      return /^Установлено/.test(statusSeen) ? statusSeen : null;
    }, 30000);
    const installed = !!installedRaw;
    const lnkInfo = await psLnk(lnkDesktop);
    const lnkTarget = (/target=(.*)/.exec(lnkInfo) || [])[1] || "";
    const lnkArgs = (/args=(.*)/.exec(lnkInfo) || [])[1] || "";
    const lnkOk =
      fs.existsSync(lnkDesktop) &&
      fs.existsSync(lnkStart) &&
      lnkTarget.toLowerCase() === EXE.toLowerCase() &&
      lnkArgs === `--duopulse-app=${APP_ID}`;
    check(
      "установка: ярлыки .lnk записаны и читаются (цель exe, аргумент app)",
      installed && lnkOk,
      `status=${JSON.stringify(statusSeen)} lnk=${JSON.stringify(lnkInfo)}`,
    );
    if (!installed || !lnkOk) break step;

    // --- фаза B: окно приложения в живом браузере --------------------------
    // 6. «Открыть» на duopulse://apps поднимает окно приложения
    await uiWs.evalIn(`document.querySelector('#mainMenu button[data-act="apps"]').click(); 1`);
    const appsPage = await findTarget(
      CDP_PORT,
      (t) =>
        /localhost:5173/.test(t.url) &&
        !/panel=/.test(t.url) &&
        t.webSocketDebuggerUrl !== ui.webSocketDebuggerUrl,
      30000,
    );
    check("страница duopulse://apps открыта пунктом меню", !!appsPage, appsPage?.url ?? "не дождались");
    if (!appsPage) break step;
    const appsWs = connect(appsPage.webSocketDebuggerUrl);
    await appsWs.send("Runtime.enable").catch(() => {});
    const appsReady = await waitFor(
      () => appsWs.evalIn(`document.querySelector('.apps-open') ? 1 : 0`, false),
      20000,
    );
    await appsWs.evalIn(`document.querySelector('.apps-open').click(); 1`);
    const appTarget = await findTarget(
      CDP_PORT,
      (t) => t.url.startsWith(APP_URL) && t.webSocketDebuggerUrl !== tab.webSocketDebuggerUrl,
      30000,
    );
    check(
      "кнопка «Открыть» на duopulse://apps поднимает окно приложения",
      !!appTarget && !!appsReady,
      appTarget?.url ?? "не дождались",
    );
    if (!appTarget) break step;
    const appWs = connect(appTarget.webSocketDebuggerUrl);
    await appWs.send("Runtime.enable").catch(() => {});
    const marker = await waitFor(() => appWs.evalIn(`window.DP249`, false), 20000);
    const bundle = await appWs.evalIn(`typeof window.__duopulseContent?.state === "function"`, false);
    check(
      "контент app-окна загрузился, бандл DuoPulse жив (машинерия по трассе)",
      marker === "app" && bundle === true,
      `marker=${marker} bundle=${bundle}`,
    );

    // 7. заголовок окна = заголовок страницы (on_title маршрутизация)
    const titles7 = await waitFor(async () => {
      const list = await winTitles(app.pid);
      return list.includes("DP249 App Page") ? list : null;
    }, 20000);
    check(
      "заголовок app-окна синхронизирован с title страницы",
      !!titles7,
      JSON.stringify(titles7 ?? (await winTitles(app.pid))),
    );

    // 8. блокировщик жив в app-окне: BLOCK_TEST_PATH → 403 (паттерн 190)
    const blockStatus = await appWs.evalIn(
      `fetch('/duopulse_block_test_probe').then(r => r.status, () => 'net-fail')`,
    );
    check("блокировщик жив в app-окне (BLOCK_TEST_PATH → 403)", blockStatus === 403, String(blockStatus));

    // --- фазы duopulse-255: иконка сайта, AUMID-ярлык, меню приложения -------
    // 8a. .lnk несёт иконку САЙТА (IconLocation = профиль/webapps/<id>.ico),
    // не иконку exe — жалоба «иконка у всех как у дуо пульса»
    const lnkIcon = (
      await capture("powershell", [
        "-NoProfile",
        "-Command",
        `$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${lnkDesktop.replace(/'/g, "''")}'); $s.IconLocation`,
      ])
    ).trim();
    const icoPath = path.join(tmp, "DuoPulse", "profile", "webapps", `${APP_ID}.ico`);
    const iconIsSite = lnkIcon.toLowerCase().includes(`${APP_ID.toLowerCase()}.ico`) && lnkIcon.toLowerCase().includes("webapps");
    check(
      "ярлык с иконкой сайта (IconLocation → профиль/webapps/<id>.ico)",
      iconIsSite && fs.existsSync(icoPath),
      `icon=${lnkIcon}`,
    );
    // 8b. контейнер .ico многослойный (BMP 16–48 + PNG ≥64, рецепт Chrome):
    // мелкие виды «Пуска»/таскбара на одиночном PNG-in-ICO рендерятся плохо
    const icoLayers = (() => {
      try {
        const b = fs.readFileSync(icoPath);
        if (b.length < 6 || b[2] !== 1) return [];
        const n = b.readUInt16LE(4);
        return Array.from({ length: n }, (_, i) => {
          const dim = b[6 + i * 16];
          return dim === 0 ? 256 : dim;
        });
      } catch {
        return [];
      }
    })();
    check(
      "иконка многослойная (BMP-мелкие + PNG-крупные слои)",
      // исходник 192px: сетка Chrome без апскейла (icons.rs PNG_SIZES
      // 64/96/128/256) — крупнейший слой 128; BMP-мелкие 16–48 обязательны
      icoLayers.includes(16) && icoLayers.includes(48) && icoLayers.includes(128) && icoLayers.length >= 7,
      `layers=${JSON.stringify(icoLayers)}`,
    );
    // 8c. кнопка «⋮» меню приложения в app-окне (маркер __DUOPULSE_APP__ —
    // init-скрипт окна приложения; в обычных вкладках кнопки нет)
    const menuBtn = await appWs.evalIn(`document.querySelector('.dp-appmenu-btn') ? 1 : 0`);
    const tabBtn = await tabWs.evalIn(`document.querySelector('.dp-appmenu-btn') ? 1 : 0`);
    check(
      "кнопка «⋮» меню приложения — только в app-окне",
      menuBtn === 1 && tabBtn === 0,
      `app=${menuBtn} tab=${tabBtn}`,
    );
    // 8d. Ctrl+= масштабирует app-окно по сетке меню (100 → 110%): WebView2
    // SetZoomFactor меняет devicePixelRatio — видно из страницы; зум пишется
    // по id (webapps/windows.json) — переживёт закрытие окна
    const dprBefore = await appWs.evalIn(`window.devicePixelRatio`);
    await appWs.evalIn(
      `window.dispatchEvent(new KeyboardEvent('keydown', { key: '=', ctrlKey: true, cancelable: true })); 1`,
    );
    const dprZoomed = await waitFor(
      () => appWs.evalIn(`Math.abs(window.devicePixelRatio - ${dprBefore} * 1.1) < 0.02 ? window.devicePixelRatio : 0`, false),
      15000,
    );
    check(
      "Ctrl+= — масштаб app-окна по сетке меню (100 → 110%)",
      !!dprZoomed && Math.abs(dprZoomed - dprBefore * 1.1) < 0.05,
      `before=${dprBefore} after=${dprZoomed}`,
    );
    // 8e. зум и геометрия пишутся по id (webapps/windows.json): фазы 11–12
    // ниже сами закрывают и переоткрывают app-окно — сохранение зума
    // проверяем сразу после переоткрытия (фаза 13)

    // дальше фазы 9+ работают с тем же окном — коннект appWs не менялся

    // 9. свой origin target=_blank → навигация в app-окне
    await appWs.evalIn(`window.open('http://127.0.0.1:${HTTP_PORT}/app2'); 1`);
    const selfNav = await waitFor(() => appWs.evalIn(`window.DP249`, false), 20000);
    check("свой origin _blank — навигация в app-окне", selfNav === "app2", `marker=${selfNav}`);

    // 10. чужой origin target=_blank → вкладка в main (app-окно не уходит)
    await appWs.evalIn(`window.open('http://localhost:${HTTP_PORT}/other'); 1`);
    const foreignTab = await findTarget(
      CDP_PORT,
      (t) => t.url.startsWith(`http://localhost:${HTTP_PORT}/other`),
      30000,
    );
    const stayed = await appWs.evalIn(`window.DP249`, false);
    check(
      "чужой origin _blank — вкладка в main, app-окно осталось на месте",
      !!foreignTab && stayed === "app2",
      `tab=${!!foreignTab} app=${stayed}`,
    );

    // 11. single-instance: повторный запуск ярлыка при живом окне — форвард,
    // окно ОДНО (фокус), второй процесс гаснет
    if (singleInstanceFree) {
      const second = spawn(EXE, [`--duopulse-app=${APP_ID}`], {
        stdio: "ignore",
        env: { ...process.env, APPDATA: tmp },
      });
      const secondExit = new Promise((r) => second.on("exit", (code) => r(code)));
      const exitCode = await Promise.race([secondExit, sleep(20000).then(() => "timeout")]);
      await sleep(1500); // колбэк живого экземпляра фокусирует открытое окно
      const appWindowsNow = (await targets(CDP_PORT)).filter(
        (t) => t.url.startsWith(APP_URL) && t.webSocketDebuggerUrl !== tab.webSocketDebuggerUrl,
      );
      check(
        "single-instance форвардит --duopulse-app: второй процесс гаснет, окно одно",
        exitCode === 0 && appWindowsNow.length === 1,
        `exit=${exitCode} окон=${appWindowsNow.length}`,
      );
    } else {
      check(
        "single-instance форвард (SKIP)",
        "skip",
        `чужой duopulse.exe держит мьютекс (${foreign}) — duopulse-163`,
      );
    }

    // 12. закрытие app-окна не гасит браузер
    const closeRes = await psWin("close", app.pid, "DP249 Second Page");
    const appGone = await waitFor(async () => {
      const list = await targets(CDP_PORT);
      return list.every(
        (t) => !t.url.startsWith(APP_URL) || t.webSocketDebuggerUrl === tab.webSocketDebuggerUrl,
      )
        ? true
        : null;
    }, 20000);
    const uiAlive = !!(await findTarget(
      CDP_PORT,
      (t) => /localhost:5173/.test(t.url) && !/panel=/.test(t.url),
      10000,
    ));
    check(
      "закрытие app-окна не гасит браузер",
      closeRes === "ok" && !!appGone && uiAlive,
      `close=${closeRes} appGone=${!!appGone} ui=${uiAlive}`,
    );

    // 13. повторное «Открыть» поднимает окно снова; закрытие main не гасит его
    await appsWs.evalIn(`document.querySelector('.apps-open').click(); 1`);
    const appTarget2 = await findTarget(
      CDP_PORT,
      (t) => t.url.startsWith(APP_URL) && t.webSocketDebuggerUrl !== tab.webSocketDebuggerUrl,
      30000,
    );
    const titles13 = await winTitles(app.pid);
    const mainTitle = titles13.find((t) => t.startsWith("DuoPulse "));
    const closeMain = mainTitle ? await psWin("close", app.pid, mainTitle) : "notitle";
    const app2Alive = await waitFor(async () => {
      const list = await targets(CDP_PORT);
      return list.some(
        (t) => t.url.startsWith(APP_URL) && t.webSocketDebuggerUrl !== tab.webSocketDebuggerUrl,
      )
        ? true
        : null;
    }, 20000);
    check(
      "повторное «Открыть» поднимает окно; закрытие main не гасит app-окно",
      !!appTarget2 && closeMain === "ok" && !!app2Alive,
      `reopen=${!!appTarget2} closeMain=${closeMain} appAlive=${!!app2Alive}`,
    );

    const appWs2 = appTarget2 && connect(appTarget2.webSocketDebuggerUrl);
    if (appWs2) await appWs2.send("Runtime.enable").catch(() => {});

    // 8e. зум пережил закрытие/переоткрытие app-окна (фазы 11–12): окно
    // поднято заново по строке стора — SetZoomFactor применил сохранённые 110%
    const dprReopened = appWs2
      ? await waitFor(() => appWs2.evalIn(`window.devicePixelRatio`, false), 20000)
      : null;
    check(
      "зум app-окна пережил закрытие (webapps/windows.json по id)",
      !!dprReopened && Math.abs(dprReopened - dprBefore * 1.1) < 0.05,
      `reopenedDpr=${dprReopened} (было ${dprBefore}, зум 110%)`,
    );

    // 14. main закрыт (фаза 13) — чужой origin _blank поднимает браузер
    // ЗАНОВО вкладкой /other (duopulse-255, семантика Chrome: прежняя деграда
    // навигацией в app-окне «уезжала» из приложения; окно main — по требованию);
    // app-окно остаётся на своей странице
    const degradeNav = appWs2
      ? await appWs2
          .evalIn(`window.open('http://localhost:${HTTP_PORT}/other'); 1`)
          .then(() => waitFor(() => appWs2.evalIn(`window.DP249`, false), 20000))
      : null;
    const raisedTab = await findTarget(
      CDP_PORT,
      (t) => t.url.startsWith(`http://localhost:${HTTP_PORT}/other`),
      30000,
    );
    check(
      "main закрыт: чужой origin _blank — браузер поднят заново вкладкой /other",
      degradeNav === "app" && !!raisedTab,
      `appMarker=${degradeNav} raisedTab=${!!raisedTab}`,
    );

    // 15. последнее окно — выход приложения (стандартное поведение Tauri):
    // фаза 14 подняла main снова — закрываем ОБА окна, процесс завершается
    // (инстанс A не должен переживать свои фазы: C/D делят ту же песочницу)
    const titles14 = await winTitles(app.pid);
    const appTitleNow = titles14.find((t) => /^DP249 /.test(t));
    const mainTitleNow = titles14.find((t) => /^DuoPulse /.test(t));
    if (appTitleNow) await psWin("close", app.pid, appTitleNow);
    if (mainTitleNow) await psWin("close", app.pid, mainTitleNow);
    const exited = await Promise.race([
      new Promise((r) => app.on("exit", () => r(true))),
      sleep(20000).then(() => false),
    ]);
    check(
      "последнее окно — выход приложения (закрыты app-окно и поднятый main)",
      !!exited,
      `app=${appTitleNow} main=${mainTitleNow}`,
    );

    // --- фаза C: холодный старт по ярлыку ----------------------------------
    const cold = spawn(EXE, [`--duopulse-app=${APP_ID}`], {
      stdio: "ignore",
      env: envFor(CDP_PORT_COLD),
    });
    procs.push(cold);
    const coldTarget = await findTarget(CDP_PORT_COLD, (t) => t.url.startsWith(APP_URL), 90000);
    const coldWs = coldTarget && connect(coldTarget.webSocketDebuggerUrl);
    if (coldWs) await coldWs.send("Runtime.enable").catch(() => {});
    const coldMarker = coldWs ? await waitFor(() => coldWs.evalIn(`window.DP249`, false), 30000) : null;
    await sleep(1000);
    const coldUiTargets = (await targets(CDP_PORT_COLD)).filter((t) => /localhost:5173/.test(t.url));
    const coldTitles = await winTitles(cold.pid);
    check(
      "cold-старт --duopulse-app: ТОЛЬКО app-окно (main не создаётся, контент жив)",
      coldMarker === "app" &&
        coldUiTargets.length === 0 &&
        coldTitles.includes("DP249 App Page") &&
        !coldTitles.some((t) => t.startsWith("DuoPulse ")),
      `marker=${coldMarker} ui=${coldUiTargets.length} titles=${JSON.stringify(coldTitles)}`,
    );
    await run("taskkill", ["/PID", String(cold.pid), "/T", "/F"]);

    // --- фаза D: несуществующий id — деграда; удаление через apps ----------
    const degrade = spawn(EXE, ["--duopulse-app=ffffffffffffffff"], {
      stdio: "ignore",
      env: envFor(CDP_PORT_DEGRADE, { DUOPULSE_START_URL: APP_URL }),
    });
    procs.push(degrade);
    const dgUi = await findTarget(
      CDP_PORT_DEGRADE,
      (t) => /localhost:5173/.test(t.url) && !/panel=/.test(t.url),
      90000,
    );
    const dgTab = await findTarget(CDP_PORT_DEGRADE, (t) => t.url.startsWith(APP_URL), 90000);
    await sleep(2000); // паника бы уже случилась
    const dgAlive = (
      await capture("powershell", [
        "-NoProfile",
        "-Command",
        `(Get-Process -Id ${degrade.pid} -ErrorAction SilentlyContinue) -ne $null`,
      ])
    ).trim();
    check(
      "несуществующий id — деграда: main поднят, app-окна нет, процесс жив",
      !!dgUi && !!dgTab && dgAlive === "True",
      `ui=${!!dgUi} tab=${!!dgTab} alive=${dgAlive}`,
    );

    // удаление через duopulse://apps: .lnk снесены, список пуст
    const dgUiWs = dgUi && connect(dgUi.webSocketDebuggerUrl);
    if (dgUiWs) await dgUiWs.send("Runtime.enable").catch(() => {});
    if (dgUiWs) {
      await waitFor(() => dgUiWs.evalIn(`document.querySelectorAll('.tab').length > 0 ? 1 : 0`, false), 20000);
      await dgUiWs.evalIn(`document.querySelector('#mainMenu button[data-act="apps"]').click(); 1`);
    }
    const dgApps = await findTarget(
      CDP_PORT_DEGRADE,
      (t) =>
        /localhost:5173/.test(t.url) &&
        !/panel=/.test(t.url) &&
        dgUi &&
        t.webSocketDebuggerUrl !== dgUi.webSocketDebuggerUrl,
      30000,
    );
    const dgAppsWs = dgApps && connect(dgApps.webSocketDebuggerUrl);
    if (dgAppsWs) await dgAppsWs.send("Runtime.enable").catch(() => {});
    const hadRow = await waitFor(
      () => (dgAppsWs ? dgAppsWs.evalIn(`document.querySelector('.apps-remove') ? 1 : 0`, false) : null),
      20000,
    );
    if (dgAppsWs && hadRow) await dgAppsWs.evalIn(`document.querySelector('.apps-remove').click(); 1`);
    const lnksGone = await waitFor(
      () => (!fs.existsSync(lnkDesktop) && !fs.existsSync(lnkStart) ? true : null),
      30000,
    );
    const emptyList = await waitFor(
      () => (dgAppsWs ? dgAppsWs.evalIn(`document.querySelector('.apps-empty') ? 1 : 0`, false) : null),
      20000,
    );
    check(
      "удаление на duopulse://apps сносит .lnk и убирает из списка",
      !!hadRow && !!lnksGone && !!emptyList,
      `row=${!!hadRow} lnksGone=${!!lnksGone} empty=${!!emptyList}`,
    );
  }
} catch (e) {
  check("стенд упал", false, String(e).slice(0, 300));
} finally {
  const passed = results.filter((r) => r.ok && !r.skipped).length;
  const skipped = results.filter((r) => r.skipped).length;
  fs.mkdirSync(path.dirname(LAST_RUN), { recursive: true });
  fs.writeFileSync(
    LAST_RUN,
    JSON.stringify(
      {
        when: new Date().toISOString(),
        exe: EXE,
        appId: APP_ID,
        singleInstanceChecked: singleInstanceFree,
        passed,
        skipped,
        total: results.length,
        results,
      },
      null,
      2,
    ),
  );
  // чистка ДЕРЕВОМ (грабли 239) + временные файлы стенда
  for (const p of procs) {
    try { p.kill(); } catch {}
    if (p.pid) await run("taskkill", ["/PID", String(p.pid), "/T", "/F"]).catch(() => {});
  }
  for (let i = 0; i < 3 && fs.existsSync(tmp); i++) {
    await sleep(800);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
  httpServer.close();
  console.log(`\n${passed}/${results.length} проверок прошло${skipped ? `, ${skipped} SKIP` : ""}; артефакт: ${LAST_RUN}`);
  process.exit(passed + skipped === results.length ? 0 : 1);
}

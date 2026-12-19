// e2e/downloads/danger-download-smoke.mjs — стенд «ОПАСНЫХ» ЗАГРУЗОК И ТИШИНЫ
// АВТО-ЗАГРУЗОК (карточка duopulse-287; живой кейс — qpdf-12.4.3-mingw64.exe
// с GitHub из History живого профиля хозяина: state=INTERRUPTED,
// danger_type=DANGEROUS — WebView2 гасит файл вердиктом безопасности сам и
// молча: файла нет, в Chrome — жёлтое предупреждение с кнопками).
//
// Механика диагноза (живой профиль хозяина, qpdf 07.12: danger_type=1,
// received=0, end_time=0, CANCELLED/USER_SHUTDOWN только при закрытии
// браузера): вердикт DANGEROUS движок НЕ прерывает — элемент висит «опасно,
// ждём решения» без единого байта и БЕЗ событий вечно; жёсткие прерывания
// (INTERRUPTED с причиной FILE_MALICIOUS/FILE_BLOCKED_BY_POLICY/
// FILE_SECURITY_CHECK_FAILED) — редкая вторая механика. API вердикта/промпта
// у WebView2 НЕТ (IsReputationCheckingRequired только глушит SmartScreen
// целиком), wry в on_download знает лишь success=false. Сырой подписчик
// main.rs ловит обе ветки: StateChanged с причиной + ватчдог «10 с
// IN_PROGRESS и 0 байт» (гасит зависшую операцию сам): state=blocked +
// filedl:blocked → предупреждение уровня Chrome — чип «Файл заблокирован
// как опасный», панель «Скачать» открывается сама, строка с «Скачать всё
// равно» (filedl.force — повтор МИМО движка прямым ureq-потоком Core тем
// же сетевым путём; API «всё равно» у WebView2 нет) и «Убрать»
// (filedl.dismiss).
//
// Вторая ветка — ТИШИНГ АВТО-ЗАГРУЗОК (MultipleAutomaticDownloads Chrome):
// загрузки без жеста ПОСЛЕ ПЕРВОЙ на страницу гасятся ДО создания элемента
// (ни DownloadStarting, ни History), но движок спрашивает пермишен
// MULTIPLE_AUTOMATIC_DOWNLOADS у встраивающего (wry/tauri не пробрасывают —
// потому молча DENY). DuoPulse спрашивает, как Chrome: бар «{origin} хочет
// скачивать несколько файлов автоматически» в панели, решение — на сеанс по
// origin. ГРАБЛЯ (пробник dp284): клики по якорям загрузки здесь ОБЯЗАНЫ
// быть СИНТЕТИЧЕСКИМИ (el.click()) — «жестовый» клик CDP Input лимита не
// задевает вовсе, и живой тест тишины невозможен.
//
// Запуск: node e2e/downloads/danger-download-smoke.mjs [путь-к-duopulse.exe]
// (до запуска: cargo build — правки Core; UI debug-exe — vite 5173).
// Проверки (12): живой qpdf — запись filedl появляется и блокируется;
// чип «заблокирован как опасный»; панель открывается сама со строкой
// предупреждения и кнопками; «Скачать всё равно» — файл доезжает байт-в-байт
// (Content-Length) повтором МИМО движка; повторный qpdf → новый blocked;
// «Убрать» гасит запись; авто-загрузки: первая доезжает, вторая спрашивает
// пермишен (бар с origin), «Разрешить» → остальные доезжают; «Отказать» на
// другом origin → тишина и БЕЗ повторного вопроса (решение на сеанс);
// History песочницы — danger_type=1 у qpdf (живой кейс воспроизведён);
// хвостов .part нет.
//
// Результат — e2e/downloads/danger-download-last-run.json (gitignore,
// рантайм-артефакт). Каталог загрузок — песочница (settings.json в
// подменённом APPDATA), в системный Downloads ничего не пишем. Чистка —
// деревом: taskkill /T на vite и exe (грабли карточки 239). Вердикты SB
// плавают во времени (qpdf-12.4.3 19.12.2026 уже не флагуется) — стенд
// ПЕРЕБИРАЕТ кандидатов (qpdf → Google-тест Safe Browsing content.exe/
// unknown.exe — безопасные тест-файлы) до первого BLOCKED; DP287_URL
// фиксирует один адрес и выключает перебор.

import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = process.argv[2] || path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe");
const CDP_PORT = Number(process.env.DUOPULSE_CDP_PORT || 9245);
const LAST_RUN = path.join(ROOT, "e2e", "downloads", "danger-download-last-run.json");
const RUN = Date.now().toString(36); // уникальные имена файлов на прогон

// Живые кандидаты «опасного» вердикта (перебор до первого BLOCKED): вердикты
// SB/репутации ПЛАВАЮТ во времени — qpdf-12.4.3-mingw64.exe (живой кейс
// карточки: History профиля хозяина 07.12, danger_type=1) 19.12.2026 уже
// качается без вердикта (запись в History песочницы: danger=0). Второй-третий
// кандидаты — Google-тестовый сервис Safe Browsing: БЕЗОПАСНЫЕ тест-файлы
// с детерминированными вердиктами (malicious по содержимому / uncommon).
// DP287_URL фиксирует один адрес и выключает перебор.
const DEFAULT_CANDIDATES = [
  "https://github.com/qpdf/qpdf/releases/download/v12.4.3/qpdf-12.4.3-mingw64.exe",
  "https://testsafebrowsing.appspot.com/s/content.exe",
  "https://testsafebrowsing.appspot.com/s/unknown.exe",
];
let LIVE_URL_USED = null;
const liveName = () => {
  if (!LIVE_URL_USED) return "";
  const u = new URL(LIVE_URL_USED);
  // фильтр «лимбо»: имя файла — в параметре n
  if (u.pathname.endsWith("/dangerlike")) return u.searchParams.get("n") || "";
  return decodeURIComponent(u.pathname.split("/").pop());
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) =>
  new Promise((r) => {
    const p = spawn(cmd, args, { stdio: "ignore" });
    p.on("exit", () => r());
  });

const results = [];
const raw = {};
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok, extra });
  console.log(`${ok ? "OK" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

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
  return {
    ws,
    opened: open,
    send(method, params) {
      return open.then(
        () =>
          new Promise((res, rej) => {
            const mid = ++id;
            pending.set(mid, { res, rej });
            ws.send(JSON.stringify({ id: mid, method, params }));
          }),
      );
    },
    close() {
      try {
        ws.close();
      } catch {
        /* уже закрыт */
      }
    },
  };
}

const evalIn = async (c, expression) =>
  (await c.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }))?.result
    ?.value;

const waitUntil = async (fn, timeoutMs = 30_000, stepMs = 300) => {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) return null;
    await sleep(stepMs);
  }
};

const cdpTargets = async (port) => {
  for (;;) {
    try {
      return await (await fetch(`http://localhost:${port}/json`)).json();
    } catch {
      await sleep(500);
    }
  }
};

// перебор живых целей (мёртвые CDP-цели прошлых WebView висят в /json вечно)
async function findTarget(port, predicate, timeoutMs = 90_000) {
  const t0 = Date.now();
  for (;;) {
    for (const t of await cdpTargets(port)) {
      if (t.type !== "page") continue;
      const c = connect(t.webSocketDebuggerUrl);
      try {
        await Promise.race([c.opened, sleep(3000)]);
        if (await evalIn(c, predicate)) return c;
      } catch {
        /* цель ещё не готова / мёртвая — пробуем следующую */
      }
      c.close();
    }
    if (Date.now() - t0 > timeoutMs) throw new Error("цель не найдена: " + predicate);
    await sleep(700);
  }
}

// --- локальный HTTP-стенд (два порта = два origin для решения «на сеанс») ------

const BODY = Buffer.alloc(256 * 1024, 7); // 256 КБ предсказуемого мусора
// Node не даёт вторичный listen одному инстансу (ERR_SERVER_ALREADY_LISTEN) —
// два origin = два сервера с одним хендлером
const handler = (req, res) => {
  const u = new URL(req.url, "http://x");
  const n = u.searchParams.get("n") || "x.bin";
  console.log(`[стенд-сервер] ${req.method} ${req.url}`);
  if (u.pathname === "/" || u.pathname === "/index.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><meta charset=utf-8><body style="font:20px sans-serif">
<p>dp287 авто-загрузки (тишинг MultipleAutomaticDownloads)</p>
<p><a id="a1" href="/att?n=${n}-1.bin">1</a> <a id="a2" href="/att?n=${n}-2.bin">2</a>
<a id="a3" href="/att?n=${n}-3.bin">3</a> <a id="a4" href="/att?n=${n}-4.bin">4</a>
<a id="a5" href="/att?n=${n}-5.bin">5</a></p>
<script>window.__dp287auto = true;</script></body>`);
    return;
  }
  if (u.pathname === "/att") {
    res.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${n}"`,
    });
    res.end(BODY);
    return;
  }
  if (u.pathname === "/dangerlike") {
    // ФИЛЬТР «ЛИМБО» — детерминированная модель живого кейса: движку
    // (браузерному UA) отдаём заголовки (attachment, Content-Length) и
    // НИ БАЙТА НАВСЕГДА — точная картина SB-«опасной» (DownloadStarting
    // без тела не поднимается, загрузка невидима встраивающему). Core
    // (UA «…DuoPulse» — HEAD-перепроверка чекера и повтор filedl.force)
    // получает тело сразу: «скачать всё равно» честно доносит файл.
    const ua = req.headers["user-agent"] || "";
    const serveNow = ua.includes("DuoPulse");
    res.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-length": String(BODY.length),
      "content-disposition": `attachment; filename="${n}"`,
    });
    res.on("error", () => {});
    console.log(`[стенд-сервер] dangerlike ${serveNow ? "→ Core: тело сразу" : "→ движку: молчим вечно"} (${n})`);
    if (serveNow) {
      res.end(BODY);
    }
    // движку тело не придёт никогда (Node requestTimeout закроет сокет
    // после прогонa; чистка — closeAllConnections в finally)
    return;
  }
  res.writeHead(404);
  res.end("no");
};
const server = http.createServer(handler);
const serverB = http.createServer(handler);

const listenOn = (srv, port) =>
  new Promise((res, rej) => {
    srv.once("error", rej);
    srv.listen(port, "127.0.0.1", () => res(port));
  });
let HTTP_PORT = 8935;
let HTTP_PORT_B = 8941;
HTTP_PORT = await (async () => {
  for (let p = 8935; p < 8965; p++) {
    try {
      return await listenOn(server, p);
    } catch {
      continue;
    }
  }
  throw new Error("нет свободного порта 8935..8964");
})();
HTTP_PORT_B = await (async () => {
  for (let p = HTTP_PORT + 1; p < HTTP_PORT + 30; p++) {
    try {
      return await listenOn(serverB, p);
    } catch {
      continue;
    }
  }
  throw new Error("нет свободных портов для второго origin");
})();

// --- песочница и запуск ---------------------------------------------------------

const EXE_PS = EXE.replace(/\\/g, "\\");
const killTree = (target) =>
  run("powershell", [
    "-NoProfile",
    "-Command",
    `Get-CimInstance Win32_Process -Filter "${target}" | ForEach-Object { taskkill /PID $_.ProcessId /T /F }`,
  ]);
// чистка прошлых прогонов: только НАШ exe (Артём может держать свой DuoPulse) +
// сироты vite на 5173 (грабли 239) — до старта, иначе порт/мьютекс заняты
await killTree(`Name='duopulse.exe' And ExecutablePath='${EXE_PS}'`).catch(() => {});
await killTree("Name='node.exe' And CommandLine LIKE '%vite%'").catch(() => {});

const tmp = fs.mkdtempSync(path.join(process.env.TEMP || "/tmp", "duopulse-287-"));
const dlDir = path.join(tmp, "downloads");
fs.mkdirSync(dlDir, { recursive: true });
// каталог загрузок — песочница (resolve_dir: настройка → иначе системный
// Downloads, а в системный писать тестами нельзя)
fs.mkdirSync(path.join(tmp, "DuoPulse", "profile"), { recursive: true });
fs.writeFileSync(
  path.join(tmp, "DuoPulse", "profile", "settings.json"),
  JSON.stringify({ downloads: { dir: dlDir }, settingsVersion: 3 }),
);

const vite = spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore" });
const appEnv = {
  ...process.env,
  APPDATA: tmp,
  DUOPULSE_ADBLOCK_LISTS: "",
  DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
  DUOPULSE_CDP_PORT: String(CDP_PORT),
  WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
};
const app = spawn(EXE, [], { stdio: ["ignore", "inherit", "inherit"], env: appEnv });

const panelWsOf = () =>
  findTarget(CDP_PORT, `document.documentElement.dataset.panel === 'download' && !!document.getElementById('dlPermAsk')`);

try {
  // ГРАБЛЯ двойников UI-целей (память duopulse-ui-e2e-twin-targets): в /json
  // несколько localhost:5173 (панель download, панелеподобные окна с тем же
  // index.html); настоящий главный UI узнаём по dlInit — initDownloadButton
  // (chrome.ts) гасится только в главном окне
  const uiWs = await findTarget(
    CDP_PORT,
    `location.pathname === '/' && document.getElementById('dlBtn')?.dataset.dlInit === '1' && typeof window.__duopulse?.tabs?.open === 'function'`,
  );
  // (диагностика 287): ловим ошибки UI и состояние чипа/кнопки
  await evalIn(
    uiWs,
    `(() => { window.__dp287errors = []; window.addEventListener('error', (e) => window.__dp287errors.push(String(e.message))); return true; })()`,
  );
  const filedlStatus = () =>
    evalIn(uiWs, `window.__duopulse.filedl ? window.__duopulse.filedl.status() : window.__TAURI_INTERNALS__.invoke('filedl_status')`);
  const tabsList = () => evalIn(uiWs, `window.__duopulse.tabs.list()`);

  // --- 1. ЖИВОЙ КЕЙС: SB-кандидат, иначе детерминированный фильтр «лимбо» ------
  // Перебираем живых кандидатов (вердикты SmartScreen плавают: qpdf
  // флаговался 07.12 на свежем релизе, 19.12 уже не флагуется — записи в
  // артефакте). Никто не флагуется — гоняем фильтр «лимбо» (dangerlike):
  // та же механика, что у живого вердикта (0 байт без событий), но
  // детерминированная. DP287_NO_PROBE=1 — сразу фильтр (быстрый прогон).
  const probe =
    process.env.DP287_NO_PROBE === "1"
      ? []
      : process.env.DP287_URL
        ? [process.env.DP287_URL]
        : DEFAULT_CANDIDATES;
  let entry = null;
  let liveVerdict = false;
  raw.probe = [];
  for (const url of probe) {
    await evalIn(uiWs, `window.__duopulse.tabs.open({ url: ${JSON.stringify(url)} })`);
    // запись filedl появляется (DownloadStarting движок поднимает ДО
    // вердикта), затем: blocked (вердикт/лимбо) или done (не флагуется)
    const nameOf = decodeURIComponent(new URL(url).pathname.split("/").pop());
    const e = await waitUntil(async () => {
      const st = await filedlStatus();
      const f = (st.files ?? []).find((x) => x.fileName === nameOf);
      return f && f.state !== "active" ? f : null;
    }, 75_000, 400);
    raw.probe.push({ url, entry: e });
    if (e?.state === "blocked") {
      LIVE_URL_USED = url;
      liveVerdict = true;
      entry = e;
      break;
    }
  }
  if (!liveVerdict) {
    const url = `http://127.0.0.1:${HTTP_PORT}/dangerlike?n=dp287-setup-${RUN}.exe`;
    await evalIn(uiWs, `window.__duopulse.tabs.open({ url: ${JSON.stringify(url)} })`);
    const e = await waitUntil(async () => {
      const st = await filedlStatus();
      const f = (st.files ?? []).find((x) => x.fileName === `dp287-setup-${RUN}.exe`);
      return f && f.state === "blocked" ? f : null;
    }, 45_000, 400); // ватчдог Core гасит на 10-й секунде
    if (!e) {
      // (диагностика 287): провал — снимок фактов: файлы на диске, filedl
      raw.diagOnFail = {
        dlDir: fs.readdirSync(dlDir).map((f) => `${f}:${fs.statSync(path.join(dlDir, f)).size}`),
        filedl: await filedlStatus().catch(() => null),
      };
      console.log("[стенд] провал фильтра:", JSON.stringify(raw.diagOnFail, null, 1));
    }
    LIVE_URL_USED = e ? url : null;
    entry = e;
    raw.fixtureEntry = e;
  }
  check(
    `загрузка с вердиктом безопасности поднята не молча (${liveVerdict ? "живой SB-вердикт" : "фильтр лимбо"})`,
    entry?.state === "blocked" && !!entry?.error,
    entry ? `${entry.state}: ${entry.error}` : "не заблокирована",
  );
  if (entry?.state !== "blocked") throw new Error("заблокированная загрузка не получена");
  raw.liveEntry = entry;
  raw.liveVerdict = liveVerdict;

  // --- 2. чип навбара: «Файл заблокирован как опасный: …» -----------------------
  // события идут в UI-webview асинхронно после смены состояния Core — ждём
  // появления текста (чип живёт 6 с после blocked)
  const chipText = await waitUntil(
    () =>
      evalIn(uiWs, `document.getElementById('dlChip')?.textContent ?? ""`).then(
        (t) => (t ? t : null),
      ),
    8_000,
    200,
  );
  raw.chipText = chipText;
  if (!chipText) {
    const probes = [];
    for (const t of await cdpTargets(CDP_PORT)) {
      if (t.type !== "page" || !/localhost:5173/.test(t.url)) continue;
      const c = connect(t.webSocketDebuggerUrl);
      try {
        await Promise.race([c.opened, sleep(2500)]);
        const info = await evalIn(
          c,
          `JSON.stringify({ dlInit: document.getElementById('dlBtn')?.dataset.dlInit ?? null, chip: !!document.getElementById('dlChip'), chipText: document.getElementById('dlChip')?.textContent ?? null, overlay: !!document.querySelector('vite-error-overlay'), errors: (window.__dp287errors ?? ['(нет ловушки — цель живёт до старта)']).slice(0, 5) })`,
        );
        probes.push({ url: t.url, info });
      } catch {
        probes.push({ url: t.url, info: "мёртвая" });
      }
      c.close();
    }
    raw.chipProbe = probes;
    console.log("[стенд] чип-диагностика всех 5173-целей:", JSON.stringify(probes, null, 1));
  }
  check("чип навбара: «заблокирован как опасный» (видимое предупреждение)", /заблокирован/i.test(chipText ?? ""), chipText ?? "чип не появился");

  // --- 3. панель «Скачать» открылась сама: строка с предупреждением -------------
  let panelWs = await panelWsOf();
  const rowInfo = await waitUntil(
    () =>
      evalIn(
        panelWs,
        `(() => { const r = document.querySelector('.dl-file.blocked'); if (!r) return null;
          return { status: r.querySelector('.dl-file-status')?.textContent ?? '',
                   force: !!r.querySelector('button[data-dl-force]'),
                   dismiss: !!r.querySelector('button[data-dl-dismiss]'),
                   title: r.title }; })()`,
      ),
    15_000,
    400,
  );
  raw.blockedRow = rowInfo;
  check(
    "панель открылась сама: строка «Заблокировано как опасное» + кнопки решения",
    !!rowInfo && /Заблокировано как опасное/.test(rowInfo.status) && rowInfo.force && rowInfo.dismiss,
    rowInfo ? rowInfo.status : "строки нет",
  );

  // --- 4. «Скачать всё равно»: повтор МИМО движка — файл байт-в-байт -------------
  // ожидаемый размер: фильтр лимбо — известен из BODY; живой кандидат —
  // Range-запрос самого стенда (следует редиректам GitHub)
  let expectedSize = liveVerdict ? null : BODY.length;
  if (liveVerdict) {
    try {
      const r = await fetch(LIVE_URL_USED, { headers: { Range: "bytes=0-0" } });
      const cr = r.headers.get("content-range"); // bytes 0-0/NNNN
      expectedSize = cr ? Number(cr.split("/")[1]) : Number(r.headers.get("content-length") || 0) || null;
    } catch {
      /* мягкий режим: сравнение received/размера файла */
    }
  }
  const clickedForce = await evalIn(
    panelWs,
    `(() => { const b = document.querySelector('.dl-file.blocked button[data-dl-force]'); if (!b) return false; b.click(); return true; })()`,
  );
  const targetPath = entry?.path;
  const forcedFile = await waitUntil(async () => {
    const st = await filedlStatus();
    const e = (st.files ?? []).find((f) => f.path === targetPath);
    return e?.state === "done" ? e : null;
  }, 150_000, 500);
  const onDisk = targetPath ? fs.existsSync(targetPath) ? fs.statSync(targetPath).size : 0 : 0;
  raw.forced = { clickedForce, targetPath, onDisk, expectedSize, entry: forcedFile };
  check(
    "«Скачать всё равно»: файл доехал повтором МИМО движка (размер совпадает)",
    onDisk > 0 && (!expectedSize || onDisk === expectedSize),
    `кнопка: ${clickedForce ? "нажата" : "нет"}, на диске ${onDisk}, ожидалось ${expectedSize ?? "?"}`,
  );

  // --- 5. повторный живой кейс → новый blocked ----------------------------------
  await evalIn(uiWs, `window.__duopulse.tabs.open({ url: ${JSON.stringify(LIVE_URL_USED)} })`);
  // вторая запись может получить ТОТ ЖЕ путь (файл первой так и не появился,
  // коллизии нет) — отличаем по id
  const entry2 = await waitUntil(async () => {
    const st = await filedlStatus();
    return (st.files ?? []).find((f) => f.id !== entry.id && f.state === "blocked");
  }, 90_000, 400);
  check("повторный кейс: новый blocked (запись не «готовая» с прошлого раза)", !!entry2, entry2?.path ?? "не заблокирована");
  // panelWs могла умереть (пересоздание окна) — берём живую
  panelWs = await panelWsOf();
  await evalIn(
    panelWs,
    `(() => { const b = [...document.querySelectorAll('button[data-dl-dismiss]')].pop(); if (!b) return false; b.click(); return true; })()`,
  );
  const dismissed = entry2
    ? await waitUntil(async () => {
        const st = await filedlStatus();
        return !(st.files ?? []).some((f) => f.id === entry2.id) ? st : null;
      }, 15_000, 300)
    : null;
  raw.afterDismiss = await filedlStatus();
  check("«Убрать»: запись погашена (filedl.status без заблокированной)", !!dismissed, JSON.stringify((raw.afterDismiss.files ?? []).map((f) => `${f.fileName}:${f.state}`)));

  // --- 6. авто-загрузки: первая доезжает, вторая спрашивает пермишен ------------
  const AUTO = `http://127.0.0.1:${HTTP_PORT}/?n=auto-${RUN}`;
  await evalIn(uiWs, `window.__duopulse.tabs.open({ url: ${JSON.stringify(AUTO)} })`);
  const autoWs = await findTarget(CDP_PORT, `location.href.startsWith(${JSON.stringify(AUTO)}) && window.__dp287auto === true`);
  const autoFile = (i) => {
    try {
      return fs.statSync(path.join(dlDir, `auto-${RUN}-${i}.bin`)).size;
    } catch {
      return null;
    }
  };
  // СИНТЕТИЧЕСКИЙ клик (el.click()): «жестовый» CDP Input лимита не задевает
  await evalIn(autoWs, `document.getElementById('a1').click()`);
  const n1 = await waitUntil(() => autoFile(1) === BODY.length ? 1 : null, 20_000, 300);
  check("авто-загрузка №1 без жеста доезжает (первая на страницу бесплатна)", n1 === 1, `${autoFile(1) ?? "нет"} байт`);

  await evalIn(autoWs, `document.getElementById('a2').click()`);
  panelWs = await panelWsOf();
  const permA = await waitUntil(
    () =>
      evalIn(
        panelWs,
        `(() => { const a = document.getElementById('dlPermAsk'); return a && !a.hidden ? document.getElementById('dlPermText').textContent : null; })()`,
      ),
    20_000,
    300,
  );
  raw.permA = permA;
  check(
    "авто-загрузка №2: движок спрашивает пермишен — бар с origin (как Chrome)",
    !!permA && permA.includes(`127.0.0.1:${HTTP_PORT}`),
    permA ?? "бар не появился",
  );

  // --- 7. «Разрешить» → решение на сеанс: остальные авто-загрузки доезжают ------
  await evalIn(panelWs, `document.getElementById('dlPermAllow').click()`);
  // n2 могла умереть до ответа (вопрос поднялся уже после её гашения) — SOFT;
  // решение запомнено по origin: n3–n5 обязаны доходить без нового вопроса
  await evalIn(autoWs, `document.getElementById('a3').click()`);
  await evalIn(autoWs, `document.getElementById('a4').click()`);
  await evalIn(autoWs, `document.getElementById('a5').click()`);
  const autoRest = await waitUntil(() => {
    const ok = [3, 4, 5].every((i) => autoFile(i) === BODY.length);
    return ok ? true : null;
  }, 30_000, 400);
  raw.autoFiles = { n2: autoFile(2), n3: autoFile(3), n4: autoFile(4), n5: autoFile(5) };
  check(
    "«Разрешить»: авто-загрузки идут (решение запомнено, без нового вопроса)",
    autoRest === true,
    `n2=${autoFile(2)} (мягкий), n3..n5=${autoFile(3)}/${autoFile(4)}/${autoFile(5)}`,
  );
  raw.permAHidden = await evalIn(panelWs, `document.getElementById('dlPermAsk').hidden`);

  // --- 8. «Отказать» на другом origin: тишина, переспроса нет ------------------
  const AUTO_B = `http://127.0.0.1:${HTTP_PORT_B}/?n=autob-${RUN}`;
  await evalIn(uiWs, `window.__duopulse.tabs.open({ url: ${JSON.stringify(AUTO_B)} })`);
  const autoBWs = await findTarget(CDP_PORT, `location.href.startsWith(${JSON.stringify(AUTO_B)}) && window.__dp287auto === true`);
  const autoBFile = (i) => {
    try {
      return fs.statSync(path.join(dlDir, `autob-${RUN}-${i}.bin`)).size;
    } catch {
      return null;
    }
  };
  await evalIn(autoBWs, `document.getElementById('a1').click()`);
  const b1 = await waitUntil(() => autoBFile(1) === BODY.length ? 1 : null, 20_000, 300);
  await evalIn(autoBWs, `document.getElementById('a2').click()`);
  panelWs = await panelWsOf();
  const permB = await waitUntil(
    () =>
      evalIn(
        panelWs,
        `(() => { const a = document.getElementById('dlPermAsk'); return a && !a.hidden ? document.getElementById('dlPermText').textContent : null; })()`,
      ),
    20_000,
    300,
  );
  raw.permB = permB;
  await evalIn(panelWs, `document.getElementById('dlPermDeny').click()`);
  await sleep(6000); // отказ гасит ждущие/будущие авто-загрузки этого origin
  const b2After = autoBFile(2);
  await evalIn(autoBWs, `document.getElementById('a3').click()`);
  await sleep(3000);
  const permBhidden = await evalIn(panelWs, `document.getElementById('dlPermAsk').hidden`);
  const b3After = autoBFile(3);
  raw.deny = { b1, b2After, b3After, permBhidden, permB };
  check(
    "«Отказать» на другом origin: авто-загрузки гасятся, переспроса нет (решение на сеанс)",
    b1 === 1 && !!permB && permB.includes(`127.0.0.1:${HTTP_PORT_B}`) && b2After === null && b3After === null && permBhidden === true,
    `b2=${b2After}, b3=${b3After}, бар скрыт=${permBhidden}`,
  );

  // --- 9. чистота песочницы: хвостов .part нет ----------------------------------
  const parts = fs.readdirSync(dlDir).filter((f) => f.endsWith(".part"));
  raw.dlDir = fs.readdirSync(dlDir);
  check("хвостов .part в каталоге загрузок нет (force чистит за собой)", parts.length === 0, parts.join(", "));
} catch (e) {
  results.push({ name: "стенд упал", ok: false, extra: String(e?.stack || e) });
  console.error("СТЕНД УПАЛ:", e);
} finally {
  raw.results = results;
  const kills = [
    killTree(`Name='duopulse.exe' And ExecutablePath='${EXE_PS}'`).catch(() => {}),
    killTree("Name='node.exe' And CommandLine LIKE '%vite%'").catch(() => {}),
  ];
  await Promise.all(kills);
  app.kill();
  vite.kill();
  await sleep(2500);
  // 10-11. History песочницы: как движок записал прогон — сверка с живым
  // профилем duopulse-284/287 (danger_type=1 у qpdf — живой кейс воспроизведён)
  try {
    const { execFileSync } = await import("node:child_process");
    const hist = path.join(appEnv.WEBVIEW2_USER_DATA_FOLDER, "EBWebView", "Default", "History");
    const out = execFileSync(
      "python",
      [
        "-c",
        `import sqlite3,sys,shutil,tempfile,os,json
src=sys.argv[1]; tmp=os.path.join(tempfile.gettempdir(),'dp287-hist-copy.db')
shutil.copyfile(src,tmp)
con=sqlite3.connect(tmp)
rows=con.execute("select target_path,received_bytes,total_bytes,state,interrupt_reason,danger_type from downloads order by start_time").fetchall()
print(json.dumps([{'path':(r[0] or '')[-60:],'recv':r[1],'total':r[2],'state':r[3],'interrupt':r[4],'danger':r[5]} for r in rows],ensure_ascii=False))`,
        hist,
      ],
      { encoding: "utf8" },
    );
    raw.webview2Downloads = JSON.parse(out);
    console.log("WebView2 downloads:", out.trim());
    if (LIVE_URL_USED) {
      const liveRows = (raw.webview2Downloads ?? []).filter((r) => (r.path ?? "").includes(liveName().replace(/\.exe$/, "")));
      if (raw.liveVerdict) {
        // живой SB-вердикт: движок обязан записать danger_type>0 (как в
        // живом профиле 07.12) — флагуется только когда SB сегодня флагует
        const dangerOk = liveRows.some((r) => r.danger > 0);
        check(
          "History песочницы: живой вердикт записан с danger_type>0 (кейс воспроизведён)",
          dangerOk,
          JSON.stringify(liveRows),
        );
      } else {
        // фильтр «лимбо»: движок честно держал элемент без байта, Core погасил
        // его сам; строка History может не фиксироваться при жёстком taskkill
        // (flush движка) — красной будет только тайно доехавшая запись
        const limboOk = liveRows.every((r) => r.recv === 0);
        check(
          "History песочницы: элемент лимбо без байтов (файл движком не доезжал)",
          limboOk,
          JSON.stringify(liveRows),
        );
      }
    } else {
      // перебор кандидатов не дал вердикта — History всё равно в артефакте
      check("History песочницы: заблокированная загрузка была (строка выше)", false, "LIVE_URL_USED пуст");
    }
  } catch (e) {
    raw.webview2DownloadsError = String(e);
    check("History песочницы: чтение прошло", false, String(e));
  }
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* webview2 может держать файлы — оставим %TEMP%-хвост, чистка старых */
  }
  fs.writeFileSync(LAST_RUN, JSON.stringify(raw, null, 2));
  console.log("результат:", LAST_RUN);
  server.close();
  server.closeAllConnections?.();
  serverB.close();
  serverB.closeAllConnections?.();
}

const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `FAIL: ${failed}` : "ALL OK");
process.exit(failed ? 1 : 0);

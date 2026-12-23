// e2e/downloads/parallel-progress-smoke.mjs — стенд ПАРАЛЛЕЛЬНЫХ ЗАДАНИЙ панели
// «Скачать» (карточка duopulse-319, жалоба «нажал скачать один фильм — началось
// вшивание субтитров; нажал скачать вторую серию — рост процентов сшивания
// первой прекратился, а после второй написало, что сшивка первой тоже
// закончилась; зашёл проверить — просто проценты не двигались»).
//
// Запуск: node e2e/downloads/parallel-progress-smoke.mjs [путь-к-duopulse.exe]
//   (UI debug-exe — vite 5173, стенд поднимает сам, чужой живой vite использует;
//   Core — текущий cargo build, правок Core карточка не несёт). DP319_FFMPEG —
//   путь ffmpeg.exe фикстур (иначе профиль DuoPulse → PATH), DP319_KEEP=1 — не
//   сносить песочницу, DP319_START2=same|reopen — второе задание из той же
//   панели (после фикса) либо через переоткрытие панели (путь самой жалобы:
//   прежде кнопка была погашена до финала).
//
// Диагноз карточки: Core шлёт download:progress КАЖДОГО задания со своим
// jobId (Rust без изменений), а панель слушала только последний activeJobId и
// перерисовывала список заданий лишь при открытии и на finished — строка
// первого задания стояла, пока качало второе. Фикс: список ЖИВОЙ (строка
// правится на месте: полоса, процент, скорость, своя «Отмена»), большая полоса
// следует за живым заданием, «Скачать» доступна при идущем задании, чип
// кнопки «⬇» при параллельных — проценты обоих.
//
// Фазы (фикстуры — локальный HTTP 127.0.0.1: HLS 1080p 360 с (вшивание libx264
// veryfast ≈ 300 кадров/с — 48 с вшивались за 5 с, и оба задания кончались
// одновременно), «медленные» 480p/360p (задержка сегмента — параллельный
// прогресс виден), дорожки .vtt для плашки, прогрессивный клип; ffmpeg
// testsrc2; промежуточные файлы — %TEMP%):
//   A. задание 1 — видео best + вшивание (честный ffmpeg, фаза hardsub);
//      ПОКА ОНО ВШИВАЕТСЯ — задание 2 (480p): процент строки 1 растёт и во
//      время загрузки 2, и после её финала; чип кнопки «⬇» — «2× · a% · b%»;
//      финал 2 НЕ гасит большую полосу — она возвращается к вшиванию 1; финал
//      1 — «(с субтитрами).mp4», промежуточный снесён.
//   B. панель, переоткрытая при идущем задании 3 (360p): большая полоса и
//      «Отмена» задания возвращаются; «Отмена» СТРОКИ отменяет задание 3.
// 20 проверок. A/B на панели до фикса: same — «Скачать» погашена, второе не
// стартует (13 красных); reopen — за 22 точки перекрытия строка первого без
// процента, полоса после финала второго гаснет, чип «2× · подготовка…» (10
// красных).
//
// Результат — e2e/downloads/parallel-progress-smoke-last-run.json (gitignore,
// рантайм-артефакт). Каталог загрузок — песочница (settings.json в подменённом
// APPDATA), в системный Downloads ничего не пишем. Чистка — деревом: taskkill /T
// на СВОЙ exe по PID и на СВОЙ npm vite по PID (чужой vite/duopulse.exe —
// например, параллельной карточки — не трогаем: если vite 5173 уже слушает,
// стенд его использует и не сносит).

import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { execFileSync, spawn } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = process.argv[2] || path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe");
const CDP_PORT = Number(process.env.DUOPULSE_CDP_PORT || 9262);
const LAST_RUN = path.join(ROOT, "e2e", "downloads", "parallel-progress-smoke-last-run.json");
// путь старта второго задания: same — из той же панели (после фикса «Скачать»
// свободна при идущем задании); reopen — панель переоткрывают (путь самой
// жалобы: прежде кнопка была погашена до финала) — A/B обоих путей
const START2 = process.env.DP319_START2 || "same";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const raw = {};
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok, extra: String(extra ?? "") });
  console.log(`${ok ? "OK" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

function findTool(name) {
  const cands = [
    process.env[`DP319_${name.replace(/\.exe$/, "").toUpperCase()}`],
    path.join(process.env.APPDATA || "", "DuoPulse", "profile", "dl", "bin", name),
  ].filter(Boolean);
  for (const c of cands) if (fs.existsSync(c)) return c;
  try {
    return execFileSync("where", [name], { encoding: "utf8" }).trim().split(/\r?\n/)[0];
  } catch {
    return null;
  }
}

const FFMPEG = findTool("ffmpeg.exe");
const FFPROBE = findTool("ffprobe.exe");
if (!FFMPEG || !FFPROBE) {
  console.error("нужны ffmpeg.exe/ffprobe.exe (профиль DuoPulse, PATH или DP319_FFMPEG)");
  process.exit(2);
}

// --- CDP-помощники (паттерн page-media-smoke) ------------------------------------

function connect(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const pending = new Map();
  const listeners = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
    } else if (m.method && listeners.has(m.method)) {
      for (const fn of listeners.get(m.method)) fn(m.params);
    }
  };
  const opened = new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  return {
    opened,
    send(method, params) {
      // таймаут на каждый вызов: спящие/умирающие цели иначе вешают стенд
      return Promise.race([opened, sleep(5000).then(() => Promise.reject(new Error("cdp open timeout")))]).then(
        () =>
          new Promise((res, rej) => {
            const mid = ++id;
            pending.set(mid, { res, rej });
            setTimeout(() => {
              if (pending.delete(mid)) rej(new Error(`cdp timeout: ${method}`));
            }, 60_000);
            ws.send(JSON.stringify({ id: mid, method, params }));
          }),
      );
    },
    on(method, fn) {
      if (!listeners.has(method)) listeners.set(method, []);
      listeners.get(method).push(fn);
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

const evalIn = async (c, expression) => {
  const r = await c.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r?.exceptionDetails) {
    throw new Error(String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
  }
  return r?.result?.value;
};

const cdpTargets = async () => {
  for (;;) {
    try {
      return await (await fetch(`http://localhost:${CDP_PORT}/json`)).json();
    } catch {
      await sleep(500);
    }
  }
};

// цель по предикату в документе. urlRe — отсев по адресу из /json, обход С
// ХВОСТА списка: закрытая панель остаётся мёртвой целью раньше новой, и проба
// её коннектом с таймаутом стоила ~8 с на круг — второе задание стартовало,
// когда первое уже догорало (грабка A/B по пути переоткрытия)
const findTarget = async (predicate, timeoutMs = 90_000, urlRe = null) => {
  const t0 = Date.now();
  for (;;) {
    const list = (await cdpTargets()).filter((t) => t.type === "page" && (!urlRe || urlRe.test(t.url)));
    for (const t of [...list].reverse()) {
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
};

const waitUntil = async (fn, timeoutMs = 30_000, stepMs = 300) => {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) return null;
    await sleep(stepMs);
  }
};

// --- фикстуры -------------------------------------------------------------------------

const tmp = fs.mkdtempSync(path.join(process.env.TEMP || "/tmp", "duopulse-319-"));
const fx = path.join(tmp, "fx");
const hls = (dir, size, secs) => {
  fs.mkdirSync(path.join(fx, dir), { recursive: true });
  execFileSync(
    FFMPEG,
    [
      "-y", "-loglevel", "error",
      "-f", "lavfi", "-i", `testsrc2=size=${size}:rate=30`,
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
      "-t", String(secs),
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-g", "60",
      "-c:a", "aac", "-b:a", "96k",
      "-hls_time", "4", "-hls_list_size", "0",
      "-hls_segment_filename", path.join(fx, dir, "s%03d.ts"),
      path.join(fx, dir, "index.m3u8"),
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
};
// 1080p 360 с (10800 кадров): перекодирование вшивания (libx264 veryfast)
// длится десятки секунд (48 с вшивались за ~5 с — оба задания кончались
// одновременно, «окна после финала второго» не было) — второе задание успевает
// пройти рядом; 480p/360p — «медленные»
const tFx = Date.now();
hls("hls/q1080", "1920x1080", 360);
hls("slow/q480", "426x240", 24);
hls("slower/q360", "426x240", 32);
const fxSecs = (Date.now() - tFx) / 1000;
execFileSync(
  FFMPEG,
  [
    "-y", "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc2=size=426x240:rate=30",
    "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000",
    "-t", "12", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac",
    "-movflags", "+faststart", path.join(fx, "clip.mp4"),
  ],
  { stdio: ["ignore", "ignore", "pipe"] },
);
const vtt = (word) =>
  "WEBVTT\n\n" +
  Array.from({ length: 24 }, (_, i) => {
    const a = `${String(i * 2).padStart(2, "0")}:00.000`;
    const b = `${String(i * 2 + 2).padStart(2, "0")}:00.000`;
    return `00:${a} --> 00:${b}\n${word} реплика ${i + 1}\n`;
  }).join("\n");
fs.writeFileSync(path.join(fx, "ru.vtt"), vtt("Русская"));
fs.writeFileSync(path.join(fx, "en.vtt"), vtt("English"));

// --- локальный HTTP-стенд ---------------------------------------------------------------

const MIME = {
  ".m3u8": "application/vnd.apple.mpegurl",
  ".ts": "video/mp2t",
  ".mp4": "video/mp4",
  ".vtt": "text/vtt; charset=utf-8",
};

// страница hdrezka-формата (паттерн page-media-smoke): конфиг PlayerJS в
// инлайн-<script> («\/» в streams), <h1> без «смотреть онлайн» — имя файла,
// дорожки ru/en → плашка → вшивание
const LADDERS = ["1080p|/hls/q1080", "480p|/slow/q480", "360p|/slower/q360"];
const cfgPage = () =>
  String.raw`<!doctype html><meta charset=utf-8>
<title>Сериал «Тест», 1 сезон 2 серия смотреть онлайн бесплатно в хорошем качестве</title>
<body style="font:16px sans-serif"><h1>Сериал «Тест», 1 сезон 2 серия — «Серия» смотреть онлайн</h1>
<p>dp319 стенд параллельных заданий: конфиг PlayerJS (hdrezka-формат)</p>
<div id="cdnplayer"></div><video id="cdnplayer-video" src="/media/clip.mp4" preload="metadata" width="320" height="180" style="background:#222;display:block"></video>
<script>var landing = { main: { initPlayer: function () {} } };var grid = 0;var project_id = "1";
landing.main.initPlayer(1,2,3,4,{"id":"cdnplayer","streams":"${LADDERS.map((l) => {
    const [label, p] = l.split("|");
    return `[${label}]http://127.0.0.1:PORT${p}/index.m3u8`;
  })
    .join(",")
    .replace(/\//g, "\\/")}","default_quality":"1080p",
"subtitle":"[Русский]http:\/\/127.0.0.1:PORT\/subs\/ru.vtt,[English]http:\/\/127.0.0.1:PORT\/subs\/en.vtt",
"subtitle_lns":{"откл.":"","Русский":"ru","English":"en"},"subtitle_def":"ru"});
</script></body>`;

const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/cfg") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(cfgPage().replaceAll("127.0.0.1:PORT", `127.0.0.1:${HTTP_PORT}`));
    return;
  }
  let file = null;
  let delay = 0;
  const m = /^\/(hls|slow|slower)\/(q\d+)\/([\w.-]+)$/.exec(u.pathname);
  if (m) {
    file = path.join(fx, m[1], m[2], m[3]);
    // «медленные» ступени: задержка сегмента — параллельная загрузка видна
    if (m[3].endsWith(".ts")) delay = m[1] === "slow" ? 700 : m[1] === "slower" ? 1200 : 0;
  }
  if (u.pathname === "/media/clip.mp4") file = path.join(fx, "clip.mp4");
  if (u.pathname === "/subs/ru.vtt") file = path.join(fx, "ru.vtt");
  if (u.pathname === "/subs/en.vtt") file = path.join(fx, "en.vtt");
  if (!file || !fs.existsSync(file)) {
    res.writeHead(404);
    res.end("no");
    return;
  }
  const send = () => {
    const stat = fs.statSync(file);
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
    if (range) {
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
      res.writeHead(206, {
        "content-type": MIME[path.extname(file)],
        "content-range": `bytes ${start}-${end}/${stat.size}`,
        "accept-ranges": "bytes",
        "content-length": String(end - start + 1),
      });
      fs.createReadStream(file, { start, end }).pipe(res);
    } else {
      res.writeHead(200, {
        "content-type": MIME[path.extname(file)],
        "content-length": String(stat.size),
        "accept-ranges": "bytes",
      });
      fs.createReadStream(file).pipe(res);
    }
  };
  if (delay) setTimeout(send, delay);
  else send();
});

let HTTP_PORT = 8962;
await new Promise((res, rej) => {
  server.on("error", (e) => (e.code === "EACCES" || e.code === "EADDRINUSE") && rej(e));
  server.listen(HTTP_PORT, "127.0.0.1", res);
}).catch(async () => {
  for (HTTP_PORT = 8963; HTTP_PORT < 8980; HTTP_PORT++) {
    try {
      await new Promise((res, rej) => {
        server.once("error", rej);
        server.listen(HTTP_PORT, "127.0.0.1", res);
      });
      return;
    } catch {
      /* следующий порт */
    }
  }
  throw new Error("нет свободного порта 8962..8979");
});
const pageUrl = (p) => `http://127.0.0.1:${HTTP_PORT}${p}`;

// --- песочница и запуск ---------------------------------------------------------------

const dlDir = path.join(tmp, "downloads");
const profile = path.join(tmp, "DuoPulse", "profile");
const binDir = path.join(profile, "dl", "bin");
fs.mkdirSync(binDir, { recursive: true });
// каталог загрузок — песочница (иначе системный Downloads)
fs.writeFileSync(
  path.join(profile, "settings.json"),
  JSON.stringify({ downloads: { dir: dlDir }, settingsVersion: 3 }),
);
// только ffmpeg/ffprobe: страница с конфигом идёт прямым путём без yt-dlp
fs.copyFileSync(FFMPEG, path.join(binDir, "ffmpeg.exe"));
fs.copyFileSync(FFPROBE, path.join(binDir, "ffprobe.exe"));

// vite: чужой живой 5173 (параллельная карточка) — используем и не сносим
const viteUp = async () => {
  try {
    return (await fetch("http://localhost:5173/", { signal: AbortSignal.timeout(1500) })).ok;
  } catch {
    return false;
  }
};
let vite = null;
if (!(await viteUp())) {
  vite = spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore" });
  // UI-webview грузит UI с vite: не готов — chrome-error; даём подняться
  await waitUntil(viteUp, 45_000, 500);
}

const appEnv = {
  ...process.env,
  APPDATA: tmp,
  DUOPULSE_ADBLOCK_LISTS: "",
  DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
  DUOPULSE_CDP_PORT: String(CDP_PORT),
  WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
};
const app = spawn(EXE, [], { stdio: "ignore", env: appEnv });
const killTree = (pid) => {
  try {
    execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  } catch {
    /* уже ушёл */
  }
};

const listFiles = () => (fs.existsSync(dlDir) ? fs.readdirSync(dlDir).sort() : []);
const probeFile = (name) => {
  const out = execFileSync(
    FFPROBE,
    ["-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name", "-of", "json", path.join(dlDir, name)],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  const j = JSON.parse(out);
  return {
    duration: Number(j.format?.duration ?? 0),
    video: j.streams.some((s) => s.codec_type === "video"),
    audio: j.streams.some((s) => s.codec_type === "audio"),
    size: fs.statSync(path.join(dlDir, name)).size,
  };
};

const ACTIVE = new Set(["prepare", "tools", "download", "convert", "subs", "hardsub"]);
const TERMINAL = new Set(["done", "error", "canceled"]);
const isBurn = (text) => /вшиван|hardsub|burn/i.test(text ?? "");
const isFetch = (text) => /загрузк|download|fetch/i.test(text ?? "");
const pctOf = (text) => {
  const m = /(\d+)%/.exec(text ?? "");
  return m ? Number(m[1]) : null;
};
const series = [];

let ui = null;
try {
  const t0 = Date.now();
  // UI-webview хрома: в dev ДВЕ цели «localhost:5173/» (хром и стартовая
  // страница в страничном режиме) — хром отличаем по инициализированной
  // кнопке «⬇» (data-dl-init): разметка с #dlBtn есть раньше, чем хром
  // навесит обработчик — клик по «сырой» кнопке панель не открывал
  ui = await findTarget(
    `typeof window.__duopulse?.tabs?.open === 'function' && !!document.getElementById('dlBtn') && document.getElementById('dlBtn').dataset.dlInit === '1'`,
    90_000,
    /^http:\/\/localhost:5173\/?$/,
  );
  const core = (cmd, args) => evalIn(ui, `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
  const status = async () => (await core("download_status")).jobs ?? [];
  const newest = (jobs) => jobs.reduce((m, j) => Math.max(m, j.jobId), 0);
  const startFromPanel = async (quality, hardsub) => {
    await inPanel(`document.getElementById('dlQuality').value = ${JSON.stringify(quality)}`);
    await inPanel(`document.getElementById('dlHardsub').checked = ${hardsub ? "true" : "false"}`);
    const prev = newest(await status());
    await inPanel(`document.getElementById('dlGo').click()`);
    return waitUntil(async () => {
      const n = newest(await status());
      return n > prev ? n : null;
    }, 15_000);
  };

  // открыть страницу вкладкой (АКТИВНОЙ: Core спрашивает медиа и дуо-набор у
  // активной вкладки), дождаться готовности и CDP-цели
  const cfgUrl = pageUrl("/cfg");
  await evalIn(ui, `window.__duopulse.tabs.open({ url: ${JSON.stringify(cfgUrl)} })`);
  const page = await findTarget(
    `location.href.startsWith(${JSON.stringify(cfgUrl)}) && !!window.__duopulseContent && !!document.querySelector('h1')`,
    90_000,
    new RegExp(`^http://127\.0\.0\.1:${HTTP_PORT}/`),
  );
  // дорожки страницы в плашку (вшивание): базовый набор tracksInfo → selectTracks
  const ti = await evalIn(
    page,
    `(() => { const c = window.__duopulseContent; try { return c.tracksInfo ? c.tracksInfo() : null; } catch (e) { return { error: String(e) }; } })()`,
  );
  const ids = (ti?.base ?? []).map((b) => b.id).filter((x) => typeof x === "string");
  if (ids.length >= 2) await evalIn(page, `window.__duopulseContent.selectTracks(${JSON.stringify(ids.slice(0, 2))})`);
  const plaque = await waitUntil(async () => {
    const s = await evalIn(
      page,
      `(() => { const s = window.__duopulseContent.state(); return { enabled: s.enabled, trackCount: s.engine ? s.engine.trackCount : -1 }; })()`,
    );
    return s.enabled && s.trackCount >= 2 ? s : null;
  }, 45_000);
  check("0 страница конфига открыта, дорожки ru+en выбраны в плашку", !!page && !!plaque, JSON.stringify(plaque ?? ti?.error ?? null));

  // панель «Скачать» — кнопкой «⬇» навбара; окно панели пересоздаётся на
  // каждое открытие (fresh state) — цель ищем по времени создания документа
  let panel = null;
  let panelSince = 0;
  const inPanel = (js) => evalIn(panel, js);
  // исключения и ошибки консоли панели — в артефакт (тихий Exception в
  // обработчике события иначе невидим)
  const panelErrors = [];
  const watchPanel = async () => {
    panel.on("Runtime.exceptionThrown", (p) =>
      panelErrors.push(String(p?.exceptionDetails?.exception?.description ?? p?.exceptionDetails?.text ?? "?").slice(0, 400)),
    );
    panel.on("Runtime.consoleAPICalled", (p) => {
      if (p?.type !== "error") return;
      panelErrors.push(
        String((p.args ?? []).map((a) => a?.value ?? a?.description ?? "").join(" ")).slice(0, 400),
      );
    });
    await panel.send("Runtime.enable").catch(() => {});
  };
  const openPanel = async () => {
    panelSince = Date.now();
    await evalIn(ui, `document.getElementById('dlBtn').click()`);
    panel = await findTarget(
      `new URLSearchParams(location.search).get('panel') === 'download' && performance.timeOrigin >= ${panelSince - 3000} && !!document.getElementById('dlGo')`,
      90_000,
      /[?&]panel=download/,
    );
    await watchPanel();
    return panel;
  };
  // панель готова к запуску, когда refreshAll внёс адрес страницы: клик раньше
  // честно отклоняется «адрес страницы не похож на ссылку» (грабля A/B:
  // переоткрытая панель не успевала — второе задание не стартовало ни на старой,
  // ни на новой панели)
  const panelReady = () =>
    waitUntil(async () => (await inPanel(`document.getElementById('dlUrl').textContent`)) !== "", 30_000);
  await openPanel();
  await panelReady();
  // адрес в панель вносит refreshAll ДО renderMode() (видимость полей) —
  // чекбокс вшивания ждём явно, иначе гонка (прогон после соседнего стенда)
  const ready1 = await waitUntil(
    async () =>
      (await inPanel(
        `document.getElementById('dlGo').disabled === false && !!document.getElementById('dlHardsub') && !document.getElementById('dlHardsubField').hidden`,
      )) === true,
    20_000,
  );
  check(
    "1 панель открыта кнопкой «⬇»: адрес страницы подхвачен, «Скачать» свободна, чекбокс вшивания на месте",
    ready1 === true,
    await inPanel(`document.getElementById('dlUrl').textContent`),
  );

  // точка ряда: Core (фаза:процент по заданиям) + панель (строки списка,
  // большая полоса, баннеры) + чип кнопки «⬇» — одним пакетом
  const snapPanel = () =>
    inPanel(`(() => {
      const $ = (id) => document.getElementById(id);
      const rows = [...document.querySelectorAll('#dlJobs .dl-job')].map((r) => {
        const bar = r.querySelector('.dl-job-bar');
        const text = r.querySelector('.dl-job-text') ? r.querySelector('.dl-job-text').textContent : r.textContent;
        return {
          // панель до фикса не ставит data-job-id — строку узнаём по «#N» текста
          // (A/B обязано падать по существу, а не «строка не найдена»)
          id: r.dataset.jobId !== undefined ? Number(r.dataset.jobId) : Number((/^#(\d+)/.exec(text) || [])[1]),
          active: r.classList.contains('active'),
          text,
          barPct: bar ? bar.style.getPropertyValue('--pct') : null,
          cancel: !!r.querySelector('.dl-job-cancel'),
        };
      });
      return {
        rows,
        bigHidden: $('dlProgress').hidden,
        bigText: $('dlProgressText').textContent,
        bigCancelHidden: $('dlCancel').hidden,
        goDisabled: $('dlGo').disabled,
        done: $('dlDone').hidden ? '' : $('dlDone').textContent,
        error: $('dlError').hidden ? '' : $('dlError').textContent,
      };
    })()`);
  const sample = async () => {
    const [jobs, s, chip] = await Promise.all([
      status(),
      snapPanel(),
      evalIn(ui, `(document.getElementById('dlChip') || {}).textContent || ''`),
    ]);
    const point = {
      t: Date.now() - t0,
      jobs: Object.fromEntries(jobs.map((j) => [j.jobId, `${j.phase}:${Math.round(j.percent)}`])),
      rows: s.rows,
      bigHidden: s.bigHidden,
      bigText: s.bigText,
      bigCancelHidden: s.bigCancelHidden,
      done: s.done,
      error: s.error,
      chip,
    };
    series.push(point);
    return { jobs, s, point };
  };
  const rowOf = (p, id) => p.rows.find((r) => r.id === id) ?? null;
  const phaseOf = (p, id) => (p.jobs[id] ?? ":").split(":")[0];
  const alive = (p, id) => ACTIVE.has(phaseOf(p, id));
  const pctRow = (p, id) => pctOf(rowOf(p, id)?.text);
  const distinct = (vals) => [...new Set(vals.filter((v) => v !== null))];
  const grow = (vals) => {
    const d = distinct(vals);
    return d.length >= 3 && d.at(-1) > d[0] ? d : null;
  };

  // --- A. задание 1: best + вшивание; рядом из той же панели — задание 2 --------
  const idA = await startFromPanel("best", true);
  check("2 задание 1 запущено КНОПКОЙ панели (best + вшивание)", idA !== null, `jobId=${idA}`);
  let idB = null;
  let firstRowA = null;
  let goWhileBurning = null;
  let timedOut = false;
  let settleFrom = 0;
  let triedB = false;
  for (;;) {
    const { jobs, s } = await sample();
    if (firstRowA === null && rowOf({ rows: s.rows }, idA)?.active) firstRowA = rowOf({ rows: s.rows }, idA);
    const a = jobs.find((j) => j.jobId === idA);
    if (!triedB && a?.phase === "hardsub") {
      triedB = true;
      // ПОКА первое вшивается — второе из ТОЙ ЖЕ панели (жалоба: «нажал
      // скачать вторую серию»); прежде кнопка была погашена до финала
      goWhileBurning = { goDisabled: s.goDisabled, bigText: s.bigText };
      if (START2 === "reopen") {
        await evalIn(ui, `document.getElementById('dlBtn').click()`);
        await sleep(500);
        await openPanel();
        await panelReady();
        idB = await startFromPanel("480", false);
      } else {
        idB = await startFromPanel("480", false);
      }
      check(
        START2 === "reopen"
          ? "3 пока идёт вшивание: панель переоткрыта, второе задание стартовало (путь жалобы)"
          : "3 пока идёт вшивание: «Скачать» свободна, второе задание стартовало из той же панели",
        (START2 === "reopen" || goWhileBurning.goDisabled === false) && idB !== null,
        `goDisabled=${goWhileBurning.goDisabled}; полоса в момент старта: «${goWhileBurning.bigText}»; jobId2=${idB}`,
      );
    }
    const b = jobs.find((j) => j.jobId === idB);
    // второе так и не стартовало (панель до фикса: «Скачать» погашена) —
    // дальше ждать нечего
    if (idB === null && a && TERMINAL.has(a.phase)) break;
    if (idB !== null && a && b && TERMINAL.has(a.phase) && TERMINAL.has(b.phase)) {
      // устоявшийся ряд ещё 3 с: финальное состояние панели оцениваем по нему,
      // а не по первому тику, где Core уже «done», а события finished ещё не
      // обработаны
      if (!settleFrom) settleFrom = Date.now();
      else if (Date.now() - settleFrom > 3000) break;
    }
    if (Date.now() - t0 > 180_000) {
      timedOut = true;
      break;
    }
    await sleep(250);
  }
  const overlap = series.filter((p) => idB !== null && alive(p, idB) && phaseOf(p, idA) === "hardsub");
  // «после второго» — только точки, где второе УЖЕ было живым (иначе в окно
  // попадает момент его старта: строка первого ещё показывает финал загрузки)
  const firstB = series.findIndex((p) => alive(p, idB));
  const after = series.slice(firstB + 1).filter((p) => !alive(p, idB) && phaseOf(p, idA) === "hardsub");
  check(
    "4 задание 1 дошло до вшивания, задание 2 стартовало рядом (без таймаута)",
    !timedOut && idB !== null && overlap.length > 0,
    `точек ряда: ${series.length}, перекрытие: ${overlap.length}, после второго: ${after.length}`,
  );
  check(
    "5 строка задания 1 — живая: своя полоса и «Отмена»",
    !!firstRowA && firstRowA.active && firstRowA.cancel && firstRowA.barPct !== null,
    JSON.stringify(firstRowA),
  );
  // главная проверка жалобы: пока качает второе — процент строки ПЕРВОГО растёт
  const g1 = grow(overlap.map((p) => pctRow(p, idA)));
  check(
    "6 ВО ВРЕМЯ загрузки второго процент строки первого (вшивание) РАСТЁТ",
    g1 !== null,
    g1 ? `значения: ${g1.join(" → ")}` : `значения: ${distinct(overlap.map((p) => pctRow(p, idA))).join(", ") || "—"}`,
  );
  const g2 = distinct(overlap.map((p) => pctRow(p, idB)));
  check(
    "7 строка задания 2 — живая: процент меняется, полоса и «Отмена» на месте",
    g2.length >= 2 && overlap.some((p) => rowOf(p, idB)?.active && rowOf(p, idB)?.cancel && rowOf(p, idB)?.barPct),
    `значения: ${g2.join(", ") || "—"}`,
  );
  check(
    "8 большая полоса во время перекрытия — за заданием 2 (последнее запущенное)",
    overlap.some((p) => !p.bigHidden && isFetch(p.bigText)),
    overlap.find((p) => !p.bigHidden && isFetch(p.bigText))?.bigText ?? "нет точки с загрузкой на полосе",
  );
  const chips = [...new Set(overlap.map((p) => p.chip).filter(Boolean))];
  check("9 чип кнопки «⬇» при двух живых заданиях — проценты обоих («2× · a% · b%»)", chips.some((c) => /^2× · \d+% · \d+%$/.test(c)), `чипы: ${chips.join(" / ") || "—"}`);
  // финал 2 раньше финала 1: полоса НЕ гаснет, а возвращается к вшиванию 1
  const afterRows = series.slice(firstB + 1).filter((p) => !alive(p, idB) && alive(p, idA));
  const back = afterRows.find((p) => !p.bigHidden && isBurn(p.bigText) && !p.bigCancelHidden && /готово|done/i.test(p.done));
  check(
    "10 после финала задания 2 большая полоса вернулась к вшиванию задания 1 (не погасла), баннер «Готово» второго показан",
    !!back && afterRows.length > 0 && !afterRows.at(-1).bigHidden && isBurn(afterRows.at(-1).bigText),
    back ? `полоса: «${back.bigText}»; баннер: «${back.done}»` : `нет точки: ${afterRows.length} точек после финала второго`,
  );
  const g3 = grow(after.map((p) => pctRow(p, idA)));
  check(
    "11 ПОСЛЕ финала задания 2 процент строки задания 1 продолжает расти",
    g3 !== null,
    g3 ? `значения: ${g3.join(" → ")}` : `значения: ${distinct(after.map((p) => pctRow(p, idA))).join(", ") || "—"}`,
  );
  check(
    "12 чип кнопки «⬇» после финала второго — снова процент одного задания",
    after.some((p) => /^\d+%/.test(p.chip)) && !after.some((p) => /^2×/.test(p.chip)),
    `чипы: ${[...new Set(after.map((p) => p.chip).filter(Boolean))].join(" / ") || "—"}`,
  );

  const finalJobs = await status();
  const jobA = finalJobs.find((j) => j.jobId === idA);
  const jobB = finalJobs.find((j) => j.jobId === idB);
  const files = listFiles();
  const burned = files.find((f) => f.includes("(с субтитрами)")) ?? null;
  const other = files.filter((f) => f !== burned);
  const info = burned ? probeFile(burned) : null;
  raw.finalJobs = { a: jobA, b: jobB };
  raw.files = files;
  const nameB = (jobB?.outPath ?? "").split(/[\\/]/).pop();
  check(
    "13 оба задания done: «(с субтитрами).mp4» с видео и звуком на диске, промежуточный без сабов снесён, второй файл — итог задания 2",
    jobA?.phase === "done" &&
      jobB?.phase === "done" &&
      !!burned &&
      other.length === 1 &&
      other[0] === nameB &&
      info?.video === true &&
      info?.audio === true &&
      info.duration > 40,
    `job1=${jobA?.phase} job2=${jobB?.phase}; файлы: ${files.join(" | ") || "—"}; итог 2: ${nameB}; ${
      info ? `${info.duration.toFixed(1)} с, ${(info.size / 1048576).toFixed(1)} МБ` : "нет итога вшивания"
    }`,
  );
  const endSnap = await snapPanel();
  const endRowA = endSnap.rows.find((r) => r.id === idA) ?? null;
  raw.jobsHtml = endRowA ? "(строка на месте)" : await inPanel(`document.getElementById('dlJobs').outerHTML.slice(0, 900)`).catch((e) => String(e));
  raw.settle = series.filter((p) => !alive(p, idB) && !alive(p, idA)).map((p) => p.rows.map((r) => `${r.id}:${r.text.slice(0, 30)}`).join(" | "));
  check(
    "14 панель в финале: строка задания 1 «готово · …(с субтитрами).mp4», баннер «Готово», полоса спрятана, «Скачать» свободна",
    !!endRowA &&
      !endRowA.active &&
      /готово|done/i.test(endRowA.text) &&
      endRowA.text.includes("(с субтитрами)") &&
      !endRowA.text.includes(":\\") &&
      endSnap.bigHidden === true &&
      /готово|done/i.test(endSnap.done) &&
      endSnap.goDisabled === false,
    `строка: «${endRowA?.text}»; баннер: «${endSnap.done}»; полоса: ${endSnap.bigHidden ? "спрятана" : "видна"}`,
  );

  // --- B. панель, переоткрытая при идущем задании: полоса, «Отмена» строки ------
  const idC = await startFromPanel("360", false);
  check("15 задание 3 (медленная ступень) запущено для фазы переоткрытия", idC !== null, `jobId=${idC}`);
  await waitUntil(async () => ((await snapPanel()).rows.some((r) => r.id === idC && r.active)), 15_000);
  // закрыть (та же кнопка — тумблер) и открыть заново: fresh-панель обязана
  // подхватить идущее задание — прежде после переоткрытия его нельзя было
  // даже отменить
  await evalIn(ui, `document.getElementById('dlBtn').click()`);
  await sleep(900);
  await openPanel();
  const adopted = await waitUntil(async () => {
    const s = await snapPanel();
    return !s.bigHidden && isFetch(s.bigText) ? s : null;
  }, 20_000);
  check(
    "16 переоткрытая панель подхватила идущее задание 3: большая полоса с «Отмена», строка живая со своей «Отмена»",
    !!adopted && adopted.bigCancelHidden === false && rowOf({ rows: adopted.rows }, idC)?.active === true && rowOf({ rows: adopted.rows }, idC)?.cancel === true,
    adopted ? `полоса: «${adopted.bigText}»; строка: «${rowOf({ rows: adopted.rows }, idC)?.text}»` : "полоса не показана",
  );
  await inPanel(`document.querySelector('#dlJobs .dl-job[data-job-id="${idC}"] .dl-job-cancel').click()`);
  const canceled = await waitUntil(async () => {
    const j = (await status()).find((x) => x.jobId === idC);
    return j && TERMINAL.has(j.phase) ? j : null;
  }, 15_000);
  const cSnap = await waitUntil(async () => {
    const s = await snapPanel();
    return s.rows.find((r) => r.id === idC && !r.active) ? s : null;
  }, 10_000);
  check(
    "17 «Отмена» СТРОКИ отменяет задание 3: Core canceled, строка «отменено» без полосы, полоса панели спрятана",
    canceled?.phase === "canceled" &&
      !!cSnap &&
      /отменен|cancel/i.test(cSnap.rows.find((r) => r.id === idC)?.text ?? "") &&
      cSnap.bigHidden === true &&
      /отменен|cancel/i.test(cSnap.error),
    `core=${canceled?.phase}; строка: «${cSnap?.rows.find((r) => r.id === idC)?.text}»; баннер: «${cSnap?.error}»; полоса: ${cSnap?.bigHidden ? "спрятана" : "видна"}`,
  );
  check("18 отменённое задание не оставило файлов", listFiles().length === 2, listFiles().join(" | "));
  raw.panelErrors = panelErrors;
  check("19 в консоли панели нет исключений и ошибок", panelErrors.length === 0, panelErrors.join(" || ").slice(0, 900));
} catch (e) {
  check("стенд дошёл до конца", false, String(e?.stack ?? e).slice(0, 600));
} finally {
  raw.series = series;
  raw.fxSecs = typeof fxSecs === "number" ? fxSecs : null;
  killTree(app.pid);
  if (vite) killTree(vite.pid);
  server.close();
  await sleep(1500);
  const hard = results.filter((r) => !r.ok).length;
  fs.writeFileSync(LAST_RUN, JSON.stringify({ at: new Date().toISOString(), exe: EXE, start2: START2, failed: hard, results, raw }, null, 1));
  console.log(hard ? `FAIL: ${hard}` : "ALL OK");
  if (!process.env.DP319_KEEP) {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* webview2 может держать файлы — оставим %TEMP%-хвост */
    }
  } else {
    console.log("песочница сохранена:", tmp);
  }
  process.exit(hard ? 1 : 0);
}

// e2e/downloads/page-media-smoke.mjs — стенд ПРЯМОГО ПУТИ ЗАГРУЗКИ: медиа
// САМОЙ страницы минуя yt-dlp (карточка duopulse-297, жалоба «попытался
// скачать фильм — пишет такую ошибку»: yt-dlp отвечал «Unsupported URL» на
// mentalist-hdrezka.net — сайт он не знает, а плеер hdrezka-семейства несёт
// всё сам: "streams":"[360p]url or зеркало,[480p]…" в инлайн-конфиге).
//
// Запуск: node e2e/downloads/page-media-smoke.mjs [путь-к-duopulse.exe]
//   (до запуска: cargo build — правки Core/бандла в тесте; UI debug-exe — vite
//   5173, стенд поднимает сам). env DP297_LIVE=hard — живая фаза hdrezka
//   обязательна (по умолчанию мягкая: сайт/сеть стенда не роняют прогон),
//   DP297_LIVE=0 — без живой фазы; DP297_FFMPEG — путь ffmpeg.exe фикстур
//   (иначе профиль DuoPulse → PATH); DP297_KEEP=1 — не сносить песочницу.
//
// Фазы (фикстуры — локальный HTTP 127.0.0.1: HLS трёх разрешений + дорожки
// .vtt + прогрессивный клип, ffmpeg testsrc2; промежуточные файлы — %TEMP%):
//   A. страница с конфигом PlayerJS (hdrezka-формат, «\/» и \uXXXX внутри
//      строк): качество 720 → кадр 360p, best → 480p (первое зеркало лучшей
//      ступени — мёртвый порт: перебор зеркал), 360 (ниже всех ступеней) →
//      лучшая из имеющихся (как запасной /b у yt-dlp); имя — по <h1> без
//      «смотреть онлайн» + метка диапазона; yt-dlp.exe/deno.exe в песочнице НЕТ — путь обошёлся без них; музыка
//      m4a/mp3; вшивание субтитров (дорожки конфига → плашка → «(с
//      субтитрами).mp4», промежуточный снесён).
//   B. страница только с <video src> (запасной путь): «yt-dlp» песочницы —
//      подстава (rustc: честные «WARNING: [generic] Falling back… | ERROR:
//      Unsupported URL» скриншота жалобы) → прямая дорога по адресу <video>;
//      страница без видео — понятная ошибка «сайт не поддерживается»;
//      медленный HLS (сегмент 1,5 с) — живой процент/скорость и отмена без
//      хвостов.
//   C. живая mentalist-hdrezka.net (мягкая): дорожки пути playerjs-site →
//      фрагмент 60–72 с качеством 480 (+ вшивание, если дорожки выбрались) —
//      модель жалобы.
//
// Результат — e2e/downloads/page-media-smoke-last-run.json (gitignore,
// рантайм-артефакт). Каталог загрузок — песочница (settings.json в
// подменённом APPDATA), в системный Downloads ничего не пишем.
// Чистка — деревом: taskkill /T на exe (грабли карточки 239) и на СВОЙ npm
// vite по PID (чужой vite/duopulse.exe — например, параллельной карточки —
// не трогаем: exe фильтруем по пути).

import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { execFileSync, spawn } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = process.argv[2] || path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe");
const CDP_PORT = Number(process.env.DUOPULSE_CDP_PORT || 9246);
const LIVE_URL = "https://mentalist-hdrezka.net/238-subtitles/3-season/16-episode";
const LIVE_MODE = process.env.DP297_LIVE ?? "soft"; // soft | hard | 0
const LAST_RUN = path.join(ROOT, "e2e", "downloads", "page-media-smoke-last-run.json");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const raw = {};
// soft-проверки не роняют прогон (живой сайт/сеть стенда), помечаются в отчёте
const check = (name, ok, extra = "", soft = false) => {
  results.push({ name, ok: !!ok, soft, extra });
  console.log(`${ok ? "OK" : soft ? "SOFT" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

function findTool(name) {
  const cands = [
    process.env[`DP297_${name.replace(/\.exe$/, "").toUpperCase()}`],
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
  console.error("нужны ffmpeg.exe/ffprobe.exe (профиль DuoPulse, PATH или DP297_FFMPEG)");
  process.exit(2);
}

// --- CDP-помощники (паттерн gmail-attach-smoke) ----------------------------------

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

const waitUntil = async (fn, timeoutMs = 30_000, stepMs = 300) => {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) return null;
    await sleep(stepMs);
  }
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

async function findTarget(predicate, timeoutMs = 90_000) {
  const t0 = Date.now();
  for (;;) {
    for (const t of await cdpTargets()) {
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

// --- фикстуры: HLS трёх разрешений, прогрессивный клип, дорожки --------------------

const tmp = fs.mkdtempSync(path.join(process.env.TEMP || "/tmp", "duopulse-297-"));
const fx = path.join(tmp, "fx");
fs.mkdirSync(fx, { recursive: true });
for (const [q, size] of [
  ["q1080", "854x480"], // метки на сайте врут так же: «1080p» ≠ 1920×1080
  ["q720", "640x360"],
  ["q480", "426x240"],
]) {
  fs.mkdirSync(path.join(fx, "hls", q), { recursive: true });
  execFileSync(
    FFMPEG,
    [
      "-y", "-loglevel", "error",
      "-f", "lavfi", "-i", `testsrc2=size=${size}:rate=25`,
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
      "-t", "24", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-g", "50",
      "-c:a", "aac", "-b:a", "96k",
      "-hls_time", "4", "-hls_list_size", "0",
      "-hls_segment_filename", path.join(fx, "hls", q, "s%03d.ts"),
      path.join(fx, "hls", q, "index.m3u8"),
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
}
execFileSync(
  FFMPEG,
  [
    "-y", "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc2=size=426x240:rate=25",
    "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000",
    "-t", "12", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac",
    "-movflags", "+faststart", path.join(fx, "clip.mp4"),
  ],
  { stdio: ["ignore", "ignore", "pipe"] },
);
const vtt = (word) =>
  "WEBVTT\n\n" +
  Array.from({ length: 12 }, (_, i) => {
    const a = `${String(i * 2).padStart(2, "0")}:00.000`;
    const b = `${String(i * 2 + 2).padStart(2, "0")}:00.000`;
    return `00:${a} --> 00:${b}\n${word} реплика ${i + 1}\n`;
  }).join("\n");
fs.writeFileSync(path.join(fx, "ru.vtt"), vtt("Русская"));
fs.writeFileSync(path.join(fx, "en.vtt"), vtt("English"));

// --- локальный HTTP-стенд -----------------------------------------------------------

const MIME = {
  ".m3u8": "application/vnd.apple.mpegurl",
  ".ts": "video/mp2t",
  ".mp4": "video/mp4",
  ".vtt": "text/vtt; charset=utf-8",
};

// страница hdrezka-формата: конфиг в инлайн-<script> («\/» и \uXXXX внутри
// строк — как на живом сайте), <h1> с хвостом «смотреть онлайн», <video> с
// источником (детектор видео бандла должен увидеть элемент)
function cfgPage(kind, full) {
  const base = `http://127.0.0.1:${HTTP_PORT}/${kind}`;
  const streams = full
    ? `[1080p]http://127.0.0.1:1/dead.m3u8 or ${base}/q1080/index.m3u8,[720p]${base}/q720/index.m3u8,[480p]${base}/q480/index.m3u8`
    : `[480p]${base}/q480/index.m3u8`;
  const p = `127.0.0.1:${HTTP_PORT}`;
  return `<!doctype html><meta charset=utf-8>
<title>Сериал «Тест», 1 сезон 2 серия смотреть онлайн бесплатно в хорошем качестве</title>
<body style="font:16px sans-serif"><h1>Сериал «Тест», 1 сезон 2 серия — «Серия» смотреть онлайн</h1>
<p>dp297 стенд прямого пути: конфиг PlayerJS (hdrezka-формат)</p>
<div id="cdnplayer"></div><video id="cdnplayer-video" src="/media/clip.mp4" preload="metadata" width="320" height="180" style="background:#222;display:block"></video>
<script>var landing = { main: { initPlayer: function () {} } };var grid = 0;var project_id = "1";
landing.main.initPlayer(1,2,3,4,{"id":"cdnplayer","streams":"${streams.replace(/\//g, "\\/")}","default_quality":"480p",
"subtitle":"[\\u0420\\u0443\\u0441\\u0441\\u043a\\u0438\\u0439]http:\\/\\/${p}\\/subs\\/ru.vtt,[English]http:\\/\\/${p}\\/subs\\/en.vtt",
"subtitle_lns":{"\\u043e\\u0442\\u043a\\u043b.":"","\\u0420\\u0443\\u0441\\u0441\\u043a\\u0438\\u0439":"ru","English":"en"},"subtitle_def":"ru"});
</script></body>`;
}

const PAGES = {
  "/cfg": () => cfgPage("hls", true),
  "/slow": () => cfgPage("slow", false),
  "/plain": () => `<!doctype html><meta charset=utf-8><title>Клип прямой — смотреть онлайн</title>
<body style="font:16px sans-serif"><h1>Клип прямой — смотреть онлайн</h1><p>dp297 стенд: только video src (запасной путь)</p>
<video src="/media/clip.mp4" controls style="width:320px;display:block"></video></body>`,
  "/nomedia": () => `<!doctype html><meta charset=utf-8><title>Без видео</title>
<body><h1>Страница без видео</h1><p>dp297 стенд</p></body>`,
};

const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (PAGES[u.pathname]) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(PAGES[u.pathname]());
    return;
  }
  let file = null;
  let delay = 0;
  let m = /^\/hls\/(q\d+)\/([\w.-]+)$/.exec(u.pathname);
  if (m) file = path.join(fx, "hls", m[1], m[2]);
  m = /^\/slow\/(q\d+)\/([\w.-]+)$/.exec(u.pathname);
  if (m) {
    file = path.join(fx, "hls", m[1], m[2]);
    delay = m[2].endsWith(".ts") ? 1500 : 0; // медленный сегмент: прогресс и отмена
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
    const ext = path.extname(file);
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "");
    if (range) {
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
      res.writeHead(206, {
        "content-type": MIME[ext],
        "content-range": `bytes ${start}-${end}/${stat.size}`,
        "accept-ranges": "bytes",
        "content-length": String(end - start + 1),
      });
      fs.createReadStream(file, { start, end }).pipe(res);
    } else {
      res.writeHead(200, {
        "content-type": MIME[ext],
        "content-length": String(stat.size),
        "accept-ranges": "bytes",
      });
      fs.createReadStream(file).pipe(res);
    }
  };
  if (delay) setTimeout(send, delay);
  else send();
});

let HTTP_PORT = 8940;
await new Promise((res, rej) => {
  server.on("error", (e) => (e.code === "EACCES" || e.code === "EADDRINUSE") && rej(e));
  server.listen(HTTP_PORT, "127.0.0.1", res);
}).catch(async () => {
  for (HTTP_PORT = 8941; HTTP_PORT < 8960; HTTP_PORT++) {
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
  throw new Error("нет свободного порта 8940..8959");
});
const pageUrl = (p) => `http://127.0.0.1:${HTTP_PORT}${p}`;

// --- песочница и запуск ---------------------------------------------------------------

// чистка прошлых прогонов: только НАШ exe (Артём может держать свой DuoPulse)
const EXE_PS = EXE.replace(/\\/g, "\\\\");
const killTree = (filter) =>
  new Promise((r) => {
    const p = spawn(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `Get-CimInstance Win32_Process -Filter "${filter}" | ForEach-Object { taskkill /PID $_.ProcessId /T /F }`,
      ],
      { stdio: "ignore" },
    );
    p.on("exit", () => r());
    p.on("error", () => r());
  });
await killTree(`Name='duopulse.exe' And ExecutablePath='${EXE_PS}'`);

const dlDir = path.join(tmp, "downloads");
const profile = path.join(tmp, "DuoPulse", "profile");
const binDir = path.join(profile, "dl", "bin");
fs.mkdirSync(dlDir, { recursive: true });
// каталог загрузок — песочница (resolve_dir: настройка → иначе системный
// Downloads, а в системный писать тестами нельзя)
fs.mkdirSync(binDir, { recursive: true });
fs.writeFileSync(
  path.join(profile, "settings.json"),
  JSON.stringify({ downloads: { dir: dlDir }, settingsVersion: 3 }),
);
// инструменты: только ffmpeg/ffprobe (копия из профиля/PATH) — yt-dlp.exe и
// deno.exe НЕ ставим: фаза A доказывает, что прямой путь в них не нуждается
fs.copyFileSync(FFMPEG, path.join(binDir, "ffmpeg.exe"));
fs.copyFileSync(FFPROBE, path.join(binDir, "ffprobe.exe"));

const vite = spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore" });
const appEnv = {
  ...process.env,
  APPDATA: tmp,
  DUOPULSE_ADBLOCK_LISTS: "",
  DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
  DUOPULSE_CDP_PORT: String(CDP_PORT),
  WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
};
const app = spawn(EXE, [], { stdio: "ignore", env: appEnv });

const listFiles = () => fs.readdirSync(dlDir).sort();
const probeFile = (name) => {
  try {
    const out = execFileSync(
      FFPROBE,
      ["-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name,width,height", "-of", "json", path.join(dlDir, name)],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const j = JSON.parse(out);
    const v = j.streams.find((s) => s.codec_type === "video");
    const a = j.streams.find((s) => s.codec_type === "audio");
    return {
      duration: Number(j.format?.duration ?? 0),
      vcodec: v?.codec_name ?? null,
      width: v?.width,
      height: v?.height,
      acodec: a?.codec_name ?? null,
      size: fs.statSync(path.join(dlDir, name)).size,
    };
  } catch (e) {
    return { error: String(e.stderr ? Buffer.from(e.stderr).toString("utf8") : e).slice(0, 400) };
  }
};

// сверщики итога: кадр WxH в диапазоне длительности / звук без видео
const isVideo = (w, h, minDur, maxDur) => (info) =>
  info.width === w && info.height === h && info.duration >= minDur && info.duration <= maxDur
    ? true
    : `кадр ${info.width ?? "—"}x${info.height ?? "—"} (${info.vcodec ?? "нет видео"}), ${info.duration.toFixed(1)} с`;
const isAudio = (codec, minDur, maxDur) => (info) =>
  info.vcodec === null && info.acodec === codec && info.duration >= minDur && info.duration <= maxDur
    ? true
    : `${info.vcodec ?? "без видео"} ${info.acodec}, ${info.duration.toFixed(1)} с`;

let ui = null;
const softLive = LIVE_MODE !== "hard";
try {
  ui = await findTarget(`typeof window.__duopulse?.tabs?.open === 'function'`);
  const status = () => evalIn(ui, `window.__TAURI_INTERNALS__.invoke('download_status')`);
  const begin = (params) => evalIn(ui, `window.__TAURI_INTERNALS__.invoke('download_begin', ${JSON.stringify({ params })})`);
  const cancel = (jobId) =>
    evalIn(ui, `window.__TAURI_INTERNALS__.invoke('download_cancel', ${JSON.stringify({ params: { jobId } })})`);

  const jobOf = async (jobId) => ((await status()).jobs || []).find((x) => x.jobId === jobId) ?? null;
  const watchJob = async (jobId, timeoutMs = 120_000) => {
    const seen = { maxPercent: 0, phases: new Set(), speed: "", eta: "" };
    const t0 = Date.now();
    for (;;) {
      const j = await jobOf(jobId);
      if (j) {
        seen.phases.add(j.phase);
        if (j.percent > seen.maxPercent) seen.maxPercent = j.percent;
        if (j.speed && !seen.speed) seen.speed = j.speed;
        if (j.eta && !seen.eta) seen.eta = j.eta;
        if (["done", "error", "canceled"].includes(j.phase)) return { job: j, seen, timeout: false };
      }
      if (Date.now() - t0 > timeoutMs) return { job: j, seen, timeout: true };
      await sleep(150);
    }
  };

  // открыть страницу вкладкой (она обязана стать активной: Core спрашивает
  // медиа у АКТИВНОЙ вкладки), дождаться готовности и CDP-цели
  const openPage = async (url, ready, timeoutMs = 90_000) => {
    await evalIn(ui, `window.__duopulse.tabs.open({ url: ${JSON.stringify(url)} })`);
    const page = await findTarget(`location.href.startsWith(${JSON.stringify(url)}) && (${ready})`, timeoutMs);
    const tabs = await evalIn(
      ui,
      // tabs.list() асинхронен — ждём внутри страницы (awaitPromise eval)
      `(async () => { const l = await window.__duopulse.tabs.list(); return (Array.isArray(l) ? l : l.tabs || []).map((t) => ({ active: t.active, url: t.url })); })()`,
    ).catch(() => []);
    const active = tabs.some((t) => t.active && t.url.startsWith(url));
    return { page, active, tabs };
  };

  // одно задание: старт → терминальная фаза → новый файл с ожидаемым именем
  // (expectName null — первый новый .mp4: живая фаза, имя даёт сайт)
  const runJob = async (label, url, params, expectName, verify, soft = false) => {
    const before = listFiles();
    const { jobId } = await begin({ url, ...params });
    const { job, seen, timeout } = await watchJob(jobId);
    const files = listFiles().filter((f) => !before.includes(f));
    const name = expectName ?? files.find((f) => f.endsWith(".mp4")) ?? null;
    const info = name ? probeFile(name) : null;
    raw[label] = { jobId, job, seen: { ...seen, phases: [...seen.phases] }, files, info };
    let verdict = true;
    if (timeout) verdict = "таймаут";
    else if (job?.phase !== "done") verdict = `phase=${job?.phase} ${job?.error ?? ""}`;
    else if (!name) verdict = `файла нет; новые: ${files.join(", ") || "—"}`;
    else if (info.error) verdict = info.error;
    else if (verify) verdict = verify(info, files);
    const why =
      typeof verdict === "string"
        ? verdict
        : info
          ? `${info.vcodec ?? "без видео"} ${info.width ?? ""}x${info.height ?? ""} + ${info.acodec}, ${info.duration.toFixed(1)} с, ${(info.size / 1048576).toFixed(1)} МБ; фазы: ${[...seen.phases].join(">")}`
          : "";
    check(`${label}: ${name ?? "файл"}`, verdict === true, why, soft);
    return { job, info, files };
  };

  // дорожки страницы в плашку (вшивание): базовый набор tracksInfo → selectTracks;
  // готовность — движок держит ≥2 дорожек (displayTracks: именно их снимает
  // ответ duoSet),overlayVisible на живом сайте без воспроизведения может быть false
  const enablePlaque = async (page) => {
    const ti = await evalIn(
      page,
      `(() => { const c = window.__duopulseContent; try { return c.tracksInfo ? c.tracksInfo() : null; } catch (e) { return { error: String(e) }; } })()`,
    );
    const ids = (ti?.base ?? []).map((b) => b.id).filter((x) => typeof x === "string");
    if (ids.length >= 2) {
      await evalIn(page, `window.__duopulseContent.selectTracks(${JSON.stringify(ids.slice(0, 2))})`).catch((e) => {
        raw.selectError = String(e);
      });
    }
    const state = () =>
      evalIn(
        page,
        `(() => { const s = window.__duopulseContent.state(); return { enabled: s.enabled, overlay: s.overlayVisible, trackCount: s.engine ? s.engine.trackCount : -1, canTracks: s.canTracks }; })()`,
      );
    const on = await waitUntil(async () => {
      const s = await state();
      return s.enabled && s.trackCount >= 2 ? s : null;
    }, 45_000);
    return { ti, ids, on, state: on ?? (await state().catch(() => null)) };
  };

  // --- A. страница с конфигом плеера ------------------------------------------
  const cfgUrl = pageUrl("/cfg");
  const stem = "Сериал «Тест», 1 сезон 2 серия — «Серия»";
  const cfg = await openPage(cfgUrl, `!!window.__duopulseContent && !!document.querySelector('h1')`);
  check("A1 страница конфига открыта АКТИВНОЙ вкладкой, бандл в документе", !!cfg.page && cfg.active, cfg.active ? "" : JSON.stringify(cfg.tabs).slice(0, 400));
  const st0 = await status();
  check(
    "A2 в песочнице нет yt-dlp/deno, ffmpeg на месте",
    st0.ytdlpReady === false && st0.denoReady === false && st0.ffmpegReady === true,
    `ytdlp=${st0.ytdlpReady} deno=${st0.denoReady} ffmpeg=${st0.ffmpegReady}`,
  );

  // имя итога: заголовок + метка диапазона ВПЛОТНУЮ (шаблон yt-dlp-пути тот же)
  const nm = (range, ext) => `${stem}${range}.${ext}`;
  await runJob(
    "A3 качество 720, фрагмент 2–10 с — прямой путь без yt-dlp",
    cfgUrl,
    { mode: "video", quality: "720", rangeStartSec: 2, rangeEndSec: 10 },
    nm("(0m02s-0m10s)", "mp4"),
    isVideo(640, 360, 6, 14),
  );
  await runJob(
    "A4 best: лучшая ступень 480p, мёртвое первое зеркало пропущено",
    cfgUrl,
    { mode: "video", quality: "best", rangeStartSec: 0, rangeEndSec: 6 },
    nm("(0m00s-0m06s)", "mp4"),
    isVideo(854, 480, 5, 10),
  );
  await runJob(
    "A5 качество 360 (ниже всех ступеней): как yt-dlp — лучшая из имеющихся",
    cfgUrl,
    { mode: "video", quality: "360", rangeStartSec: 4, rangeEndSec: 8 },
    nm("(0m04s-0m08s)", "mp4"),
    isVideo(854, 480, 3, 8),
  );
  await runJob(
    "A6 музыка mp3, фрагмент 2–6 с",
    cfgUrl,
    { mode: "audio", audioMp3: true, rangeStartSec: 2, rangeEndSec: 6 },
    nm("(0m02s-0m06s)", "mp3"),
    isAudio("mp3", 3, 7),
  );
  await runJob(
    "A7 музыка m4a — звук копией",
    cfgUrl,
    { mode: "audio", audioMp3: false, rangeStartSec: 2, rangeEndSec: 6 },
    nm("(0m02s-0m06s)", "m4a"),
    isAudio("aac", 3, 7),
  );

  // вшивание: дорожки конфига → плашка → «(с субтитрами).mp4»
  const plaque = await enablePlaque(cfg.page);
  raw.plaque = plaque;
  check(
    "A8 дорожки конфига (ru+en) выбраны в плашку",
    !!plaque.on && plaque.ids.length >= 2,
    JSON.stringify(plaque.on ?? plaque.state ?? plaque.ti ?? null).slice(0, 300),
  );
  const intermediate = nm("(0m02s-0m08s)", "mp4");
  await runJob(
    "A9 вшивание субтитров: фрагмент 2–8 с",
    cfgUrl,
    { mode: "video", quality: "480", rangeStartSec: 2, rangeEndSec: 8, hardsub: true },
    `${stem}(0m02s-0m08s) (с субтитрами).mp4`,
    (info, files) => (files.includes(intermediate) ? "промежуточный файл без сабов остался" : isVideo(426, 240, 4, 10)(info)),
  );
  const st1 = await status();
  check(
    "A10 после всех заданий yt-dlp/deno так и не понадобились",
    st1.ytdlpReady === false && st1.denoReady === false,
    `ytdlp=${st1.ytdlpReady} deno=${st1.denoReady}`,
  );

  // --- B. запасной путь, понятная ошибка, отмена --------------------------------
  // подстава yt-dlp — честные строки скриншота жалобы (rustc, 5 строк)
  const standinOk = (() => {
    try {
      let rustc = null;
      try {
        rustc = execFileSync("where", ["rustc"], { encoding: "utf8" }).trim().split(/\r?\n/)[0];
      } catch {
        return "rustc не найден в PATH";
      }
      const src = path.join(tmp, "standin.rs");
      fs.writeFileSync(
        src,
        [
          "fn main() {",
          "    let last = std::env::args().last().unwrap_or_default();",
          '    eprintln!("WARNING: [generic] Falling back on generic information extractor");',
          '    eprintln!("ERROR: Unsupported URL: {}", last);',
          "    std::process::exit(1);",
          "}",
          "",
        ].join("\n"),
      );
      // линкер gnu-тулчейна — dlltool из mingw64 (память проекта о сборке)
      const mingw = "D:\\tools\\mingw64\\bin";
      execFileSync(rustc, ["-O", "-o", path.join(binDir, "yt-dlp.exe"), src], {
        env: { ...process.env, PATH: `${fs.existsSync(mingw) ? `${mingw};` : ""}${process.env.PATH}` },
        stdio: ["ignore", "ignore", "pipe"],
      });
      fs.copyFileSync(path.join(process.env.SystemRoot, "System32", "whoami.exe"), path.join(binDir, "deno.exe"));
      return true;
    } catch (e) {
      return `сборка подставы: ${String(e).slice(0, 200)}`;
    }
  })();
  check("B1 подстава yt-dlp (Unsupported URL) и deno установлены в песочницу", standinOk === true, standinOk === true ? "" : String(standinOk));

  await openPage(pageUrl("/plain"), `!!document.querySelector('video[src]')`);
  await runJob(
    "B2 запасной путь: только video src, «yt-dlp» не знает адрес",
    pageUrl("/plain"),
    { mode: "video", quality: "best" },
    "Клип прямой.mp4",
    isVideo(426, 240, 11, 13),
  );

  await openPage(pageUrl("/nomedia"), `!!document.querySelector('h1')`);
  const filesBefore3 = listFiles();
  const { jobId: jobId3 } = await begin({ url: pageUrl("/nomedia"), mode: "video", quality: "best" });
  const { job: job3 } = await watchJob(jobId3, 60_000);
  raw.noMedia = job3;
  check(
    "B3 страница без видео: понятная ошибка вместо сырого Unsupported URL",
    job3?.phase === "error" && /не поддерживается/.test(job3?.error ?? "") && listFiles().length === filesBefore3.length,
    `${job3?.phase}: ${(job3?.error ?? "").slice(0, 220)}`,
  );

  await openPage(pageUrl("/slow"), `!!window.__duopulseContent`);
  const filesBefore4 = listFiles();
  const { jobId: jobId4 } = await begin({ url: pageUrl("/slow"), mode: "video", quality: "best" });
  // живой прогресс (фаза download, процент > 0), затем отмена
  const live = await waitUntil(async () => {
    const j = await jobOf(jobId4);
    return j && j.phase === "download" && j.percent > 0 ? j : null;
  }, 45_000, 200);
  raw.liveProgress = live ? { percent: live.percent, speed: live.speed, eta: live.eta } : null;
  check("B4 живой процент/скорость прямого пути", !!live, JSON.stringify(raw.liveProgress));
  await cancel(jobId4);
  const { job: job4 } = await watchJob(jobId4, 20_000);
  const left = listFiles().filter((f) => !filesBefore4.includes(f));
  check("B5 отмена: задание canceled, незаконченный файл убран", job4?.phase === "canceled" && left.length === 0, `phase=${job4?.phase}; хвосты: ${left.join(", ") || "—"}`);

  // --- C. живая страница жалобы (мягкая фаза) -----------------------------------
  if (LIVE_MODE !== "0") {
    const livePage = await openPage(LIVE_URL, `!!window.__duopulseContent`, 75_000).catch((e) => ({ page: null, error: String(e) }));
    const ready = livePage.page
      ? await waitUntil(
          () =>
            evalIn(
              livePage.page,
              `(() => { const c = window.__duopulseContent; const t = c && c.tracksInfo && c.tracksInfo(); return t && t.path === "playerjs-site" ? t : null; })()`,
            ),
          60_000,
        )
      : null;
    check(
      "C1 живой hdrezka: страница открыта, конфиг плеера разобран (путь playerjs-site)",
      !!ready,
      ready ? `базовых дорожек: ${ready.base?.length}` : String(livePage.error ?? "путь не найден за 60 с"),
      softLive,
    );
    if (livePage.page && ready) {
      await runJob(
        "C2 живой hdrezka: фрагмент 60–72 с качеством 480 (модель жалобы)",
        LIVE_URL,
        { mode: "video", quality: "480", rangeStartSec: 60, rangeEndSec: 72 },
        null,
        (info) => (!!info.vcodec && info.duration >= 6 && info.duration <= 24 ? true : `${info.vcodec} ${info.width}x${info.height}, ${info.duration.toFixed(1)} с`),
        softLive,
      );
      const livePlaque = await enablePlaque(livePage.page);
      raw.livePlaque = { ids: livePlaque.ids, on: livePlaque.on, state: livePlaque.state };
      if (livePlaque.on && livePlaque.ids.length >= 2) {
        const before = listFiles();
        const { jobId } = await begin({ url: LIVE_URL, mode: "video", quality: "480", rangeStartSec: 60, rangeEndSec: 68, hardsub: true });
        const { job } = await watchJob(jobId, 180_000);
        const out = listFiles().filter((f) => !before.includes(f) && f.includes("(с субтитрами)"));
        check(
          "C3 живой hdrezka: вшивание субтитров плашки (как на скриншоте)",
          job?.phase === "done" && out.length === 1,
          job?.phase === "done" ? out[0] : `${job?.phase}: ${(job?.error ?? "").slice(0, 220)}`,
          softLive,
        );
        raw.liveHardsub = { job, out };
      } else {
        check(
          "C3 живой hdrezka: вшивание субтитров плашки",
          false,
          `дорожки не выбрались — вшивать нечего: ${JSON.stringify(livePlaque.state ?? livePlaque.ti ?? null).slice(0, 200)}`,
          softLive,
        );
      }
    }
  }
} catch (e) {
  check("стенд дошёл до конца", false, String(e).slice(0, 400));
} finally {
  await killTree(`Name='duopulse.exe' And ExecutablePath='${EXE_PS}'`);
  try {
    execFileSync("taskkill", ["/PID", String(vite.pid), "/T", "/F"], { stdio: "ignore" });
  } catch {
    /* уже ушёл */
  }
  try {
    app.kill();
  } catch {
    /* уже ушёл */
  }
  server.close();
  const hard = results.filter((r) => !r.ok && !r.soft).length;
  const soft = results.filter((r) => !r.ok && r.soft).length;
  fs.writeFileSync(
    LAST_RUN,
    JSON.stringify({ at: new Date().toISOString(), exe: EXE, live: LIVE_MODE, failed: hard, softFailed: soft, results, raw }, null, 1),
  );
  console.log(hard ? `FAIL: ${hard}` : soft ? `ALL OK (soft: ${soft})` : "ALL OK");
  await sleep(1500);
  if (!process.env.DP297_KEEP) {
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

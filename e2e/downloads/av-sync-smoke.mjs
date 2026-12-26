// e2e/downloads/av-sync-smoke.mjs — стенд ЦЕЛОСТНОСТИ СКАЧАННОГО ВИДЕО (карточка
// duopulse-334, жалоба «скачанный фильм в какой-то момент притормаживает, а
// потом субтитры и звук не совпадают; качал несколько серий одновременно»).
//
// Запуск: node e2e/downloads/av-sync-smoke.mjs [путь-к-duopulse.exe]
//   (до запуска: cargo build — правки Core в тесте; UI debug-exe — vite 5173,
//   стенд поднимает сам). env DP334_FFMPEG/DP334_FFPROBE/DP334_YTDLP — пути
//   инструментов (иначе профиль DuoPulse → PATH); DUOPULSE_CDP_PORT (9264);
//   DP334_KEEP=1 — не сносить песочницу.
//
// Диагноз карточки: прямой путь качает HLS ffmpeg'ом копией, а его демуксер
// при сбое сегмента (5xx/обрыв/таймаут CDN — при параллельных загрузках
// обычное дело) повторяет запрос без паузы и затем молча ПРОПУСКАЕТ сегмент —
// код выхода 0; обрезанный сегмент принимается как есть. В файле дыра на длину
// сегмента: у раздельных плейлистов видео/звука — только в одной дорожке.
// Фикс: Core проверяет скачанный файл по пакетам ffprobe (download/integrity.rs)
// и качает снова; та же потеря дважды подряд — свойство источника, принимаем.
//
// Фикстуры (ffmpeg testsrc2, 24 с, сегменты по 4 с; промежуточные — %TEMP%):
// локальный HTTP-стенд 127.0.0.1 с подсаживаемыми сбоями сегментов по «проходам»
// (проход — одна попытка ffmpeg: начинается запросом первого сегмента после
// сегментов середины ролика). Проверки:
//   A/B старые аргументы ffmpeg: сбой сегмента → код 0 и дыра 4 с (жалоба
//   воспроизведена); чистая загрузка — без повторов; сбой на 1-й попытке →
//   перекач → файл цел; постоянный сбой одного сегмента → принят за свойство
//   источника (2 прохода); разные потери трижды → ошибка «Файл скачан с
//   потерями», файл оставлен; миксованный плейлист; обрезанный сегмент; путь
//   yt-dlp (og:video): повторы фрагмента с паузой, итог цел.
// Результат — e2e/downloads/av-sync-smoke-last-run.json (gitignore, рантайм-
// артефакт). Каталог загрузок — песочница (settings.json в подменённом APPDATA).

import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { execFileSync, spawn } from "node:child_process";

// процесс без блокировки event loop (spawnSync глушит HTTP-стенд)
const runP = (exe, args) =>
  new Promise((resolve) => {
    const child = spawn(exe, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let err = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d) => (err += d));
    child.stdout.resume();
    child.on("close", (status) => resolve({ status, stderr: err }));
  });

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = process.argv[2] || path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe");
const CDP_PORT = Number(process.env.DUOPULSE_CDP_PORT || 9264);
const LAST_RUN = path.join(ROOT, "e2e", "downloads", "av-sync-smoke-last-run.json");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const raw = {};
const check = (name, ok, extra = "", soft = false) => {
  results.push({ name, ok: !!ok, soft, extra });
  console.log(`${ok ? "OK" : soft ? "SOFT" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

function findTool(name) {
  const key = `DP334_${name.replace(/\.exe$/, "").toUpperCase()}`;
  const cands = [process.env[key], path.join(process.env.APPDATA || "", "DuoPulse", "profile", "dl", "bin", name)].filter(Boolean);
  for (const c of cands) if (fs.existsSync(c)) return c;
  try {
    return execFileSync("where", [name], { encoding: "utf8" }).trim().split(/\r?\n/)[0];
  } catch {
    return null;
  }
}
const FFMPEG = findTool("ffmpeg.exe");
const FFPROBE = findTool("ffprobe.exe");
const YTDLP = findTool("yt-dlp.exe");
if (!FFMPEG || !FFPROBE) {
  console.error("нужны ffmpeg.exe/ffprobe.exe (профиль DuoPulse, PATH или DP334_FFMPEG/DP334_FFPROBE)");
  process.exit(2);
}

// --- CDP-помощники (паттерн page-media-smoke) --------------------------------------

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
  if (r?.exceptionDetails) throw new Error(String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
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

// --- фикстуры ----------------------------------------------------------------------

const tmp = fs.mkdtempSync(path.join(process.env.TEMP || "/tmp", "duopulse-334-"));
const fx = path.join(tmp, "fx");
fs.mkdirSync(path.join(fx, "a"), { recursive: true });
fs.mkdirSync(path.join(fx, "b"), { recursive: true });
const ff = (args) => execFileSync(FFMPEG, ["-y", "-loglevel", "error", ...args], { stdio: ["ignore", "ignore", "pipe"] });
const SRC = ["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "24"];
const V = ["-map", "0:v", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-g", "50", "-keyint_min", "50", "-sc_threshold", "0"];
const AU = ["-map", "1:a", "-c:a", "aac", "-b:a", "96k", "-ac", "2"];
const hls = (dir, seg, pl) => ["-f", "hls", "-hls_time", "4", "-hls_list_size", "0", "-hls_segment_filename", path.join(fx, dir, seg), path.join(fx, dir, pl)];
// B: мастер с раздельными плейлистами видео/звука (топология эмбеда кино-сайта)
ff([...SRC, ...V, ...hls("b", "v%03d.ts", "video.m3u8")]);
ff([...SRC, ...AU, ...hls("b", "a%03d.ts", "audio.m3u8")]);
// A: миксованные сегменты
ff([...SRC, ...V, ...AU, ...hls("a", "s%03d.ts", "index.m3u8")]);
ff([...SRC, ...V, ...AU, "-movflags", "+faststart", path.join(fx, "clip.mp4")]);
fs.writeFileSync(
  path.join(fx, "b", "master.m3u8"),
  [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="original",DEFAULT=YES,AUTOSELECT=YES,URI="audio.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.42c01e,mp4a.40.2",AUDIO="aud"',
    "video.m3u8",
    "",
  ].join("\n"),
);

// --- локальный HTTP-стенд со сбоями сегментов --------------------------------------

const MIME = { ".m3u8": "application/vnd.apple.mpegurl", ".ts": "video/mp2t", ".mp4": "video/mp4" };
// fault: { mode: "503"|"cut", byPass: { 1: "b/v004.ts", ... } } | { mode, seg, count }
let fault = null;
let pass = 0;
let lastIdx = 0; // максимальный номер сегмента в текущем проходе
const segHits = new Map(); // сегмент → число запросов сбоем
const failTimes = new Map(); // сегмент → моменты отказов (мс) — паузы повторов
const served = new Map(); // сегмент → Set(проходов, где отдан целиком)
let HTTP_PORT = 8966;

const cfgPage = (kind, streams, title) => `<!doctype html><meta charset=utf-8>
<title>${title} смотреть онлайн</title>
<body style="font:16px sans-serif"><h1>${title} смотреть онлайн</h1>
<p>dp334 стенд целостности: конфиг PlayerJS (hdrezka-формат)</p>
<div id="cdnplayer"></div><video id="cdnplayer-video" src="/media/clip.mp4" preload="metadata" width="320" height="180" style="background:#222;display:block"></video>
<script>var landing = { main: { initPlayer: function () {} }};var grid = 0;var project_id = "1";
landing.main.initPlayer(1,2,3,4,${JSON.stringify({ id: "cdnplayer", streams, default_quality: "720p" })});
</script></body>`;
const PAGES = {};
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (PAGES[u.pathname]) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(PAGES[u.pathname]());
    return;
  }
  const m = /^\/(a|b)\/([\w.-]+)$/.exec(u.pathname);
  let file = m ? path.join(fx, m[1], m[2]) : null;
  if (u.pathname === "/media/clip.mp4") file = path.join(fx, "clip.mp4");
  if (!file || !fs.existsSync(file)) {
    res.writeHead(404);
    res.end("no");
    return;
  }
  const body = fs.readFileSync(file);
  const seg = m ? `${m[1]}/${m[2]}` : null;
  if (seg && seg.endsWith(".ts")) {
    const idx = Number(/(\d+)\.ts$/.exec(seg)[1]);
    if (idx === 0 && lastIdx >= 2) {
      pass++;
      lastIdx = 0;
    }
    lastIdx = Math.max(lastIdx, idx);
    const byPass = fault && fault.byPass && fault.byPass[pass] === seg;
    const counted = fault && fault.seg === seg && (segHits.get(seg) || 0) < fault.count;
    if (byPass || counted) {
      segHits.set(seg, (segHits.get(seg) || 0) + 1);
      if (!failTimes.has(seg)) failTimes.set(seg, []);
      failTimes.get(seg).push(Date.now());
      if (fault.mode === "cut") {
        res.writeHead(200, { "content-type": "video/mp2t", "content-length": String(body.length) });
        res.write(body.subarray(0, Math.floor(body.length * 0.6)));
        setTimeout(() => res.socket.destroy(), 30);
      } else {
        res.writeHead(503, { "content-type": "text/plain" });
        res.end("busy");
      }
      return;
    }
    if (!served.has(seg)) served.set(seg, new Set());
    served.get(seg).add(pass);
  }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream", "content-length": String(body.length) });
  res.end(body);
});
await new Promise((res, rej) => {
  server.on("error", (e) => (e.code === "EACCES" || e.code === "EADDRINUSE") && rej(e));
  server.listen(HTTP_PORT, "127.0.0.1", res);
}).catch(async () => {
  for (HTTP_PORT = 8967; HTTP_PORT < 8990; HTTP_PORT++) {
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
  throw new Error("нет свободного порта 8966..8989");
});
const base = `http://127.0.0.1:${HTTP_PORT}`;
PAGES["/cfg"] = () => cfgPage("b", `[720p]${base}/b/master.m3u8`, "Сериал «Тест», 1 сезон 2 серия");
PAGES["/cfga"] = () => cfgPage("a", `[480p]${base}/a/index.m3u8`, "Сериал «Микс», 1 сезон 3 серия");
PAGES["/og"] = () => `<!doctype html><meta charset=utf-8><title>Клип og</title>
<meta property="og:video" content="${base}/b/master.m3u8">
<body style="font:16px sans-serif"><h1>Клип og</h1><p>dp334 стенд: путь yt-dlp (og:video, без видео в разметке)</p></body>`;

// дыры дорожек файла по DTS пакетов (пороги — как в Core, integrity.rs)
function analyze(file) {
  try {
    const head = JSON.parse(
      execFileSync(FFPROBE, ["-v", "error", "-show_entries", "stream=index,codec_type:stream_disposition=attached_pic", "-of", "json", file], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }),
    );
    const streams = (head.streams || [])
      .filter((s) => s.disposition?.attached_pic !== 1 && ["video", "audio"].includes(s.codec_type))
      .map((s) => [s.index, s.codec_type]);
    const out = execFileSync(FFPROBE, ["-v", "error", "-show_entries", "packet=stream_index,dts_time", "-of", "csv=p=0", file], { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] });
    const last = new Map();
    const holes = [];
    let end = 0;
    for (const line of out.split("\n")) {
      const [i, d] = line.trim().split(",");
      const k = streams.find((s) => s[0] === Number(i));
      const t = Number(d);
      if (!k || !Number.isFinite(t)) continue;
      const p = last.get(k[0]);
      if (p !== undefined) {
        const g = t - p;
        if (g > (k[1] === "video" ? 0.5 : 0.3)) holes.push(`${k[1]}@${p.toFixed(1)}+${g.toFixed(2)}`);
      }
      last.set(k[0], t);
      if (k[1] === "video") end = Math.max(end, t);
    }
    return { holes, streams: streams.length, end, size: fs.statSync(file).size };
  } catch (e) {
    return { error: String(e.stderr ? Buffer.from(e.stderr).toString("utf8") : e).slice(0, 400) };
  }
}
const intact = (a) => !a.error && a.streams === 2 && a.holes.length === 0 && a.end > 23.5;
const hit = (r, seg) => r.segHits.find(([k]) => k === seg)?.[1] || 0; // запросы сегмента, на которые стенд ответил сбоем
const why = (a) => (a.error ? a.error : `${a.streams} дорожки, конец ${a.end.toFixed(1)} с, дыры: ${a.holes.join(" ") || "нет"}`);

// --- песочница и запуск ---------------------------------------------------------------

const killTree = (filter) =>
  new Promise((r) => {
    const p = spawn("powershell", ["-NoProfile", "-Command", `Get-CimInstance Win32_Process -Filter "${filter}" | ForEach-Object { taskkill /PID $_.ProcessId /T /F }`], {
      stdio: "ignore",
    });
    p.on("exit", () => r());
    p.on("error", () => r());
  });
// орфан vite на 5173 (упавший прошлый прогон) держит порт — убиваем слушателя
try {
  const out = execFileSync("cmd", ["/c", "netstat -ano -p tcp"], { encoding: "utf8" });
  for (const line of out.split(/\r?\n/)) {
    const m = /127\.0\.0\.1:5173\s+\S+\s+LISTENING\s+(\d+)/.exec(line) || /0\.0\.0\.0:5173\s+\S+\s+LISTENING\s+(\d+)/.exec(line) || /\[::1\]:5173\s+\S+\s+LISTENING\s+(\d+)/.exec(line) || /\[::\]:5173\s+\S+\s+LISTENING\s+(\d+)/.exec(line);
    if (m) execFileSync("taskkill", ["/PID", m[1], "/T", "/F"], { stdio: "ignore" });
  }
} catch {
  /* нет слушателя */
}
const EXE_PS = EXE.replace(/\//g, "\\");
await killTree(`Name='duopulse.exe' And ExecutablePath='${EXE_PS}'`);

const dlDir = path.join(tmp, "downloads");
const profile = path.join(tmp, "DuoPulse", "profile");
const binDir = path.join(profile, "dl", "bin");
fs.mkdirSync(dlDir, { recursive: true });
fs.mkdirSync(binDir, { recursive: true });
fs.writeFileSync(path.join(profile, "settings.json"), JSON.stringify({ downloads: { dir: dlDir }, settingsVersion: 3 }));
fs.copyFileSync(FFMPEG, path.join(binDir, "ffmpeg.exe"));
fs.copyFileSync(FFPROBE, path.join(binDir, "ffprobe.exe"));
if (YTDLP) fs.copyFileSync(YTDLP, path.join(binDir, "yt-dlp.exe"));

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

let ui = null;
try {
  ui = await findTarget(`typeof window.__duopulse?.tabs?.open === 'function'`);
  const status = () => evalIn(ui, `window.__TAURI_INTERNALS__.invoke('download_status')`);
  const begin = (params) => evalIn(ui, `window.__TAURI_INTERNALS__.invoke('download_begin', ${JSON.stringify({ params })})`);
  const jobOf = async (jobId) => ((await status()).jobs || []).find((x) => x.jobId === jobId) ?? null;

  const openPage = async (url, ready) => {
    await evalIn(ui, `window.__duopulse.tabs.open({ url: ${JSON.stringify(url)} })`);
    const page = await findTarget(`location.href.startsWith(${JSON.stringify(url)}) && (${ready})`);
    const tabs = await evalIn(
      ui,
      `(async () => { const l = await window.__duopulse.tabs.list(); return (Array.isArray(l) ? l : l.tabs || []).map((t) => ({ active: t.active, url: t.url })); })()`,
    ).catch(() => []);
    return { page, active: tabs.some((t) => t.active && t.url.startsWith(url)) };
  };

  // одно задание: старт → терминальная фаза → новый .mp4 в каталоге загрузок
  const runJob = async (label, url, params, f, timeoutMs = 120_000) => {
    const before = new Set(fs.readdirSync(dlDir));
    fault = f;
    pass = 0;
    lastIdx = 0;
    segHits.clear();
    served.clear();
    failTimes.clear();
    const t0 = Date.now();
    const { jobId } = await begin({ url, ...params });
    let job = null;
    const phases = new Set();
    for (;;) {
      job = await jobOf(jobId);
      if (job) {
        phases.add(job.phase);
        if (["done", "error", "canceled"].includes(job.phase)) break;
      }
      if (Date.now() - t0 > timeoutMs) break;
      await sleep(100);
    }
    const files = fs.readdirSync(dlDir).filter((x) => !before.has(x));
    const file = files.find((x) => x.endsWith(".mp4")) ?? null;
    const info = file ? analyze(path.join(dlDir, file)) : null;
    const res = { jobId, job, files, file, info, phases: [...phases], ms: Date.now() - t0, pass, segHits: [...segHits], failTimes: [...failTimes].map(([k, v]) => [k, v.slice(-3)]), served: [...served].map(([k, v]) => `${k}:${[...v].join("/")}`) };
    raw[label] = res;
    return res;
  };

  const cfgUrl = `${base}/cfg`;
  const cfg = await openPage(cfgUrl, `!!window.__duopulseContent && !!document.querySelector('h1')`);
  check("стенд: страница конфига (мастер: видео и звук раздельно) открыта активной вкладкой", !!cfg.page && cfg.active, cfg.active ? "" : JSON.stringify(cfg));
  const st0 = await status();
  check("стенд: ffmpeg в песочнице на месте", st0.ffmpegReady === true);

  // A/B: прежнее поведение — те же аргументы ffmpeg, что собирал build_direct_args
  fault = { mode: "503", byPass: { 0: "b/v004.ts", 1: "b/v004.ts", 2: "b/v004.ts", 3: "b/v004.ts", 4: "b/v004.ts" } };
  pass = 0;
  lastIdx = 0;
  const abOut = path.join(tmp, "ab.mp4");
  const ab = await runP(FFMPEG, ["-y", "-nostdin", "-hide_banner", "-loglevel", "error", "-nostats", "-rw_timeout", "60000000", "-i", `${base}/b/master.m3u8`, "-map", "0:v:0", "-map", "0:a:0?", "-dn", "-c:v", "copy", "-c:a", "copy", "-f", "mp4", abOut]);
  const abInfo = analyze(abOut);
  raw.ab = { exit: ab.status, stderr: ab.stderr, info: abInfo };
  const abHole = abInfo.holes?.[0] ?? "";
  const abLen = Number(abHole.split("+")[1]) || 0;
  check(
    "A/B прежнее поведение: сбой сегмента → ffmpeg код 0 и дыра ~4 с только в видео (жалоба воспроизведена)",
    ab.status === 0 && abInfo.holes?.length === 1 && abHole.startsWith("video@") && abLen >= 3.5,
    `exit=${ab.status}, ${why(abInfo)}`,
  );
  fault = null;

  const video = { mode: "video", quality: "720" };

  // чистая загрузка: без сбоев — один проход, файл цел
  let r = await runJob("clean", cfgUrl, video, null);
  check(
    "чистая загрузка: готово, файл цел, без повторов",
    r.job?.phase === "done" && intact(r.info) && r.pass === 0,
    `phase=${r.job?.phase} ${r.job?.error ?? ""}; ${why(r.info)}; проходов=${r.pass + 1}; ${r.files.join(", ")}`,
  );

  // сбой сегмента на 1-й попытке → перекач → файл целый
  r = await runJob("retry", cfgUrl, video, { mode: "503", byPass: { 0: "b/v004.ts" } });
  check(
    "сбой сегмента на 1-й попытке: Core заметил дыру, перекачал — готово, файл цел",
    r.job?.phase === "done" && intact(r.info) && r.pass >= 1 && hit(r, "b/v004.ts") >= 1 && r.served.includes("b/v004.ts:1"),
    `phase=${r.job?.phase} ${r.job?.error ?? ""}; ${why(r.info)}; проходов=${r.pass + 1}; сбоев v004=${hit(r, "b/v004.ts")}; v004 отдан: ${r.served.filter((x) => x.startsWith("b/v004"))}`,
  );
  check("перекач идёт с паузой (CDN отпускает): задание длилось ≥ 4 с", r.ms >= 4000, `${(r.ms / 1000).toFixed(1)} с`);

  // постоянный сбой одного сегмента: та же потеря дважды — свойство источника
  r = await runJob("accept", cfgUrl, video, { mode: "503", byPass: { 0: "b/v004.ts", 1: "b/v004.ts", 2: "b/v004.ts" } });
  check(
    "та же потеря на двух попытках подряд: принята как свойство источника (готово за 2 прохода, без третьего перекача)",
    r.job?.phase === "done" && r.pass === 1 && hit(r, "b/v004.ts") >= 2 && r.info.holes?.length === 1,
    `phase=${r.job?.phase}; ${why(r.info)}; проходов=${r.pass + 1}`,
  );

  // потери в разных местах трижды → честная ошибка, файл оставлен; запасной
  // путь yt-dlp не подменяет итог превью-кликом страницы (на /cfg есть <video>)
  r = await runJob("lost", cfgUrl, video, { mode: "503", byPass: { 0: "b/v004.ts", 1: "b/v003.ts", 2: "b/v004.ts" } });
  check(
    "потери в разных местах все три попытки: ошибка «Файл скачан с потерями», файл оставлен, без подмены превью",
    r.job?.phase === "error" && /Файл скачан с потерями/.test(r.job?.error ?? "") && r.files.length === 1 && r.files[0].endsWith(".mp4") && r.pass === 2,
    `phase=${r.job?.phase}; ${(r.job?.error ?? "").slice(0, 160)}; файлы: ${r.files.join(", ")}; проходов=${r.pass + 1}`,
  );
  check("текст ошибки называет потерю и путь файла", /потерян фрагмент/.test(r.job?.error ?? "") && r.files.some((f) => (r.job?.error ?? "").includes(f)), (r.job?.error ?? "").slice(0, 200));

  // миксованный плейлист: дыра в обеих дорожках тоже замечается
  const cfgaUrl = `${base}/cfga`;
  const cfga = await openPage(cfgaUrl, `!!window.__duopulseContent && !!document.querySelector('h1')`);
  r = await runJob("muxed", cfgaUrl, { mode: "video", quality: "720" }, { mode: "503", byPass: { 0: "a/s004.ts" } });
  check(
    "миксованный плейлист: сбой сегмента → перекач — готово, файл цел",
    !!cfga.page && r.job?.phase === "done" && intact(r.info) && r.pass >= 1,
    `phase=${r.job?.phase} ${r.job?.error ?? ""}; ${why(r.info)}; проходов=${r.pass + 1}`,
  );

  // обрезанный сегмент (Content-Length больше тела): маркер stderr + дыра → перекач
  await openPage(cfgUrl, `!!window.__duopulseContent && !!document.querySelector('h1')`);
  r = await runJob("cut", cfgUrl, video, { mode: "cut", byPass: { 0: "b/v004.ts" } });
  check(
    "обрезанный сегмент (сервер оборвал тело): замечен, перекач — готово, файл цел",
    r.job?.phase === "done" && intact(r.info) && r.pass >= 1 && r.served.includes("b/v004.ts:1"),
    `phase=${r.job?.phase} ${r.job?.error ?? ""}; ${why(r.info)}; проходов=${r.pass + 1}`,
  );

  // путь yt-dlp (og:video, в разметке нет видео): фрагмент 503 ×3 → повторы с паузой
  const ogUrl = `${base}/og`;
  const og = await openPage(ogUrl, `!!document.querySelector('h1')`);
  if (YTDLP) {
    r = await runJob("ytdlp", ogUrl, video, { mode: "503", seg: "b/v004.ts", count: 3 }, 180_000);
    const ft = r.failTimes.find(([k]) => k === "b/v004.ts")?.[1] ?? [];
    const gaps = ft.slice(1).map((t, i) => t - ft[i]);
    check(
      "путь yt-dlp: 3 отказа фрагмента пережиты повторами — готово, файл цел",
      !!og.page && r.job?.phase === "done" && intact(r.info) && ft.length === 3,
      `phase=${r.job?.phase} ${(r.job?.error ?? "").slice(0, 160)}; ${r.info ? why(r.info) : "файла нет"}; отказов v004=${ft.length}; ${r.files.join(", ")}`,
    );
    check(
      "путь yt-dlp: между повторами фрагмента пауза растёт (1 с, 2 с — --retry-sleep exp=1:8)",
      gaps.length === 2 && gaps[0] >= 900 && gaps[0] < 2500 && gaps[1] >= 1800 && gaps[1] < 4000,
      `интервалы между отказами: ${gaps.join(", ")} мс`,
    );
  } else {
    check("путь yt-dlp: нет yt-dlp.exe — фаза пропущена", false, "yt-dlp.exe не найден (профиль/PATH/DP334_YTDLP)", true);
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
  const hard = results.filter((x) => !x.ok && !x.soft).length;
  const soft = results.filter((x) => !x.ok && x.soft).length;
  fs.writeFileSync(LAST_RUN, JSON.stringify({ at: new Date().toISOString(), exe: EXE, failed: hard, softFailed: soft, results, raw: { ...raw, ab: raw.ab ? { exit: raw.ab.exit, info: raw.ab.info } : undefined } }, null, 1));
  console.log(hard ? `FAIL: ${hard}` : soft ? `ALL OK (soft: ${soft})` : `ALL OK`);
  await sleep(1500);
  if (!process.env.DP334_KEEP) {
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

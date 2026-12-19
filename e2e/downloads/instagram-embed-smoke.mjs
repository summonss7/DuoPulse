// E2E-смоук INSTAGRAM БЕЗ ВХОДА на десктопе (карточка duopulse-294, жалоба
// «ввожу строку https://www.instagram.com/share/Jpp_Q6tm8 — кроме просмотреть
// могу и скачать, сейчас даже просмотреть не могу, хочет чтоб я залогинился»):
// debug-exe + CDP (порт 9247, env DUOPULSE_CDP_PORT) + ЖИВОЙ Instagram.
// Паритет мобильного MobileInstagram: публикация, открытая без входа извне,
// заворачивается контент-бандлом в страницу-эмбед (content/instagram-embed.ts:
// share-ссылку разворачивает публичный oEmbed) — ролик показывается без
// login-стены, адрес файла лежит в <video src> эмбеда, его берёт прямой путь
// загрузки duopulse-297 (page-media → download/direct.rs, без yt-dlp/deno).
// Проверки:
//   1) share-ссылка вкладкой → адрес вкладки стал /reel/<код>/embed/captioned/
//      (oEmbed), в документе <video src> = адрес CDN Instagram, автор в тексте;
//   2) прямая ссылка публикации извне → тоже эмбед;
//   3) переход ИЗНУТРИ Instagram (location.href на страницу публикации с
//      referrer эмбеда) — не заворачивается (цикл);
//   4) панель «Скачать» → download_begin прямой путь: файл в песочнице,
//      кодек КОПИЕЙ (какой вариант отдаёт CDN — зависит от клиента:
//      десктопу vp9 1080x1920, мобильному h264 720x1280 — не сверять кадр),
//      длительность ролика (ffprobe), задание done.
// Песочница APPDATA + каталог загрузок в %TEMP%, в системный Downloads ничего
// не пишем. Чистка — деревом: taskkill /T (грабли 239).
// Запуск: node e2e/downloads/instagram-embed-smoke.mjs [debug-exe]
// Результат — e2e/downloads/instagram-embed-last-run.json (gitignore,
// рантайм-артефакт).
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = process.argv[2] || path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe");
const CDP_PORT = Number(process.env.DUOPULSE_CDP_PORT || 9247);
const SHARE = process.env.DP294_SHARE || "https://www.instagram.com/share/Jpp_Q6tm8";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36";
const LAST_RUN = path.join(ROOT, "e2e", "downloads", "instagram-embed-last-run.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const raw = {};
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok, extra });
  console.log(`${ok ? "OK" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

function findTool(name) {
  const cands = [path.join(process.env.APPDATA || "", "DuoPulse", "profile", "dl", "bin", name)].filter(Boolean);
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
  console.error("нужны ffmpeg.exe/ffprobe.exe (профиль DuoPulse или PATH)");
  process.exit(2);
}

// --- публикация share-ссылки: тот же публичный oEmbed --------------------------
const oe = await (
  await fetch(`https://www.instagram.com/api/v1/oembed/?url=${encodeURIComponent(SHARE)}`, {
    headers: { "User-Agent": UA },
    signal: AbortSignal.timeout(20000),
  })
).json();
const perma = /instagram\.com\/(p|reel|tv)\/([\w-]+)/.exec(oe.html || "");
if (!perma) throw new Error(`oEmbed не отдал permalink: ${JSON.stringify(oe).slice(0, 200)}`);
const POST = `https://www.instagram.com/${perma[1]}/${perma[2]}/`;
const EMBED = `${POST}embed/captioned/`;
const AUTHOR = String(oe.author_name || "");
console.log(`публикация: ${POST} (автор ${AUTHOR})`);

// --- CDP-помощники (паттерн page-media-smoke) ----------------------------------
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
let cdpTargets = async () => {
  try {
    return await (await fetch(`http://localhost:${CDP_PORT}/json`)).json();
  } catch {
    return [];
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
    if (Date.now() - t0 > timeoutMs) return null;
    await sleep(700);
  }
}

// --- песочница и запуск ---------------------------------------------------------------
const EXE_PS = EXE.replace(/\\/g, "\\\\");
const killTree = (filter) =>
  new Promise((r) => {
    const p = spawn(
      "powershell",
      ["-NoProfile", "-Command", `Get-CimInstance Win32_Process -Filter "${filter}" | ForEach-Object { taskkill /PID $_.ProcessId /T /F }`],
      { stdio: "ignore" },
    );
    p.on("exit", () => r());
    p.on("error", () => r());
  });
await killTree(`Name='duopulse.exe' And ExecutablePath='${EXE_PS}'`);

const tmp = fs.mkdtempSync(path.join(process.env.TEMP || "/tmp", "duopulse-294-"));
const dlDir = path.join(tmp, "downloads");
const profile = path.join(tmp, "DuoPulse", "profile");
const binDir = path.join(profile, "dl", "bin");
fs.mkdirSync(dlDir, { recursive: true });
fs.mkdirSync(binDir, { recursive: true });
fs.writeFileSync(path.join(profile, "settings.json"), JSON.stringify({ downloads: { dir: dlDir }, settingsVersion: 3 }));
// инструменты: только ffmpeg/ffprobe — прямой путь в yt-dlp/deno не нуждается
fs.copyFileSync(FFMPEG, path.join(binDir, "ffmpeg.exe"));
fs.copyFileSync(FFPROBE, path.join(binDir, "ffprobe.exe"));

// чистый профиль → куки Instagram нет (сессии быть не может)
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

let ui = null;
try {
  ui = await findTarget(`typeof window.__duopulse?.tabs?.open === 'function'`);
  if (!ui) throw new Error("UI-страница DuoPulse не найдена (exe с CDP-портом?)");
  const begin = (params) => evalIn(ui, `window.__TAURI_INTERNALS__.invoke('download_begin', ${JSON.stringify({ params })})`);
  const status = () => evalIn(ui, `window.__TAURI_INTERNALS__.invoke('download_status')`);
  const jobOf = async (jobId) => ((await status()).jobs || []).find((x) => x.jobId === jobId) ?? null;

  /** Живая CDP-цель с предикатом страницы; exclude — id целей, которые не
   *  считаем (первая вкладка эмбеда уже удовлетворяет тем же условиям). */
  const findPage = async (predicate, timeoutMs, exclude = new Set()) => {
    const t0 = Date.now();
    for (;;) {
      for (const t of await cdpTargets()) {
        if (t.type !== "page" || exclude.has(t.id)) continue;
        const c = connect(t.webSocketDebuggerUrl);
        try {
          await Promise.race([c.opened, sleep(3000)]);
          if (await evalIn(c, predicate)) return { c, id: t.id };
        } catch {
          /* цель ещё не готова / мёртвая — пробуем следующую */
        }
        c.close();
      }
      if (Date.now() - t0 > timeoutMs) return null;
      await sleep(700);
    }
  };
  const onEmbed = `location.href.startsWith(${JSON.stringify(EMBED)})`;
  const withVideo = `(${onEmbed} && (function(){var v=document.querySelector('video');return !!v && /^https:\\/\\/[^/]*cdninstagram\\.com\\/.*\\.mp4/.test(v.src||'')})())`;

  // 1) share-ссылка вкладкой → эмбед
  await evalIn(ui, `window.__duopulse.tabs.open({ url: ${JSON.stringify(SHARE)} })`);
  const first = await findPage(withVideo, 60_000);
  check("1 share-ссылка → ВКЛАДКА ушла на страницу-ЭМБЕД, <video src> = адрес CDN (oEmbed)", !!first);
  if (!first) throw new Error("эмбед не открылся");
  const page = first.c;
  const st = JSON.parse(
    await evalIn(
      page,
      `JSON.stringify({ href: location.href, text: ((document.body && document.body.innerText) || "").replace(/\\s+/g, " ").slice(0, 400), src: document.querySelector("video").src })`,
    ),
  );
  check("1b публикация показана без входа (автор в тексте страницы)", st.text.includes(AUTHOR), st.text.slice(0, 140));
  raw.embed = st;

  // 2) прямая ссылка публикации извне → эмбед (НОВАЯ вкладка, не первая)
  await evalIn(ui, `window.__duopulse.tabs.open({ url: ${JSON.stringify(POST)} })`);
  const second = await findPage(onEmbed, 40_000, new Set([first.id]));
  check("2 прямая ссылка публикации, открытая извне, → эмбед (другая вкладка)", !!second);
  second?.c.close();

  // 3) изнутри Instagram — не заворачивается: со страницы эмбеда уходим на
  //    страницу публикации (referrer = instagram.com); страница могла уйти
  //    дальше своими редиректами — важен лишь instagram.com БЕЗ /embed/
  await evalIn(page, `location.href = ${JSON.stringify(POST)}; 1`);
  const inside = await findPage(
    `/(^|\\.)instagram\\.com$/.test(location.hostname) && !location.href.includes('/embed/')`,
    40_000,
  );
  const insideHref = inside ? await evalIn(inside.c, "location.href") : "";
  check("3 переход ИЗНУТРИ Instagram на страницу публикации — без заворота в эмбед (иначе цикл)", !!insideHref, insideHref.slice(0, 90));
  inside?.c.close();

  // 4) панель «Скачать»: прямой путь по адресу эмбеда
  const before = listFiles();
  const { jobId } = await begin({
    url: EMBED,
    mode: "video",
    trackId: "",
    quality: "best",
    audioMp3: false,
    subsPlain: false,
    hardsub: false,
    rangeStartSec: null,
    rangeEndSec: null,
    dir: null,
  });
  let job = null;
  for (let i = 0; i < 800; i++) {
    job = await jobOf(jobId);
    if (job && ["done", "error", "canceled"].includes(job.phase)) break;
    await sleep(150);
  }
  const files = listFiles().filter((f) => !before.includes(f));
  const name = files.find((f) => f.endsWith(".mp4")) ?? null;
  const info = name ? probeFile(name) : null;
  raw.job = { jobId, job, files, info };
  check("4b задание панели дошло до done (прямой путь, без yt-dlp)", job?.phase === "done", `phase=${job?.phase} ${job?.error ?? ""}`);
  check(
    "4c файл ролика в каталоге загрузок: кодек копией, ≥720px, ~111 с (вариант — по клиенту)",
    !!info && !info.error &&
      ["h264", "vp9", "hevc", "av1"].includes(info.vcodec) &&
      (info.width ?? 0) >= 720 && info.duration > 100 && info.size > 5 * 1048576,
    info ? `${info.vcodec ?? "—"} ${info.width ?? ""}x${info.height ?? ""} + ${info.acodec}, ${info.duration.toFixed(1)} с, ${(info.size / 1048576).toFixed(1)} МБ` : "файла нет",
  );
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
  const failed = results.filter((r) => !r.ok).length;
  fs.writeFileSync(LAST_RUN, JSON.stringify({ at: new Date().toISOString(), exe: EXE, share: SHARE, failed, results, raw }, null, 1));
  console.log(failed ? `FAIL: ${failed}` : "ALL OK");
  await sleep(1500);
  if (!process.env.DP294_KEEP) {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* webview2 может держать файлы — оставим %TEMP%-хвост */
    }
  }
  process.exit(failed ? 1 : 0);
}

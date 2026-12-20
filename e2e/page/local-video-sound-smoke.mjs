// DuoPulse e2e — стенд ЗВУКА ЛОКАЛЬНОГО ВИДЕО (карточка duopulse-304, жалоба
// «браузер открывает видео, а звука нет»): десктоп открывает файлы видео как
// file://-вкладки, движок WebView2 НЕ декодирует AC-3/E-AC-3/DTS/TrueHD —
// «киношный» файл играл молчаливой картинкой. Фикс: Core (video_sound.rs)
// пробит ffprobe перекодирует звук в AAC (видео копией), вкладка
// перезагружается на починенную копию profile/video-audiofix; статус —
// плашка duopulse-audio-fix (content/video-sound.ts). Здесь же регрессии:
// файл с поддержанным AAC не трогаем, хук аудио-баланса (duopulse-270)
// file://-видео больше не цепляет (taint — createMediaElementSource молчал),
// повторное открытие берёт копию из кэша без конвертации.
//
// Паттерн docs-smoke/image-open-smoke: debug-exe + CDP (DUOPULSE_CDP_PORT,
// порт 9248), песочница APPDATA, DUOPULSE_E2E_NO_SINGLE_INSTANCE=1, файл —
// argv (путь ассоциации «двойной клик»). Фикстуры — ffmpeg (тон+testsrc):
// test.mp4 (AAC — играет со звуком ДО фикса) и test_ac3.mkv (AC-3 — без
// звука до фикса). Инструменты (ffmpeg/ffprobe) стенд копирует в песочницу
// профиля из живого профиля/PATH (DP304_TOOLS), иначе приложение скачает их
// сам (95 МБ, один раз — как загрузки).
//
// ЗВУК доказывается кодеком: копия обязана нести aac (слышимость AAC в
// WebView2 доказана пробником карточки: captureStream RMS 0.089 у AAC и
// «no audio track» у AC-3), видео — копией исходного h264. Проверок 10.
// Результат — e2e/page/local-video-sound-last-run.json (gitignore,
// рантайм-артефакт). Чистка — деревом (taskkill /T, грабли 239).

import { spawn, execSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const PORT = Number(process.env.DUOPULSE_CDP_PORT || 9248);
const EXE = process.env.DP304_EXE || path.resolve("src-tauri/target/debug/duopulse.exe");
const TMP = path.join(os.tmpdir(), "duopulse-304-stand");
const APPDATA = path.join(TMP, "appdata");
const LOCALAPPDATA = path.join(TMP, "localappdata");
const PROFILE = path.join(APPDATA, "DuoPulse", "profile");
const CACHE_DIR = path.join(PROFILE, "video-audiofix");
const MP4 = path.join(TMP, "test.mp4");
const MKV = path.join(TMP, "test_ac3.mkv");
const WINDOWS = process.platform === "win32";

const results = [];
const soft = [];
let exeHandle = null;

function check(name, ok, extra = "") {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${extra ? " | " + extra : ""}`);
}

async function cdpTargets() {
  const r = await fetch(`http://localhost:${PORT}/json`);
  return r.json();
}

function connect(t) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    const api = {
      ws,
      _id: 0,
      _p: new Map(),
      send(method, params = {}) {
        return new Promise((r, j) => {
          const i = ++api._id;
          api._p.set(i, { r, j });
          ws.send(JSON.stringify({ id: i, method, params }));
        });
      },
      eval(expression, awaitPromise = false) {
        return api
          .send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise })
          .then((r) => (r.exceptionDetails ? { exc: r.exceptionDetails.text } : r.result?.value));
      },
    };
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && api._p.has(m.id)) {
        const p = api._p.get(m.id);
        api._p.delete(m.id);
        m.error ? p.j(new Error(JSON.stringify(m.error))) : p.r(m.result);
      }
    };
    ws.onopen = () => res(api);
    ws.onerror = () => rej(new Error("CDP ws error"));
  });
}

async function waitTarget(urlPart, timeoutMs = 45000) {
  for (let i = 0; i < timeoutMs / 500; i++) {
    await sleep(500);
    try {
      const t = await cdpTargets();
      const hit = t.find(
        (x) => x.type === "page" && x.url.includes(urlPart) && !x.url.startsWith("duopulse://"),
      );
      if (hit) return hit;
    } catch {}
  }
  return null;
}

function launch(argvFile) {
  exeHandle = spawn(EXE, [argvFile], {
    cwd: TMP,
    env: {
      ...process.env,
      APPDATA,
      LOCALAPPDATA,
      DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
      DUOPULSE_CDP_PORT: String(PORT),
      DUOPULSE_E2E_WINDOW: "40,40,1100,700",
    },
    stdio: "ignore",
    detached: true,
  });
  exeHandle.unref();
}

function killTree() {
  if (exeHandle?.pid) {
    try {
      execSync(`taskkill /T /F /PID ${exeHandle.pid}`, { stdio: "ignore" });
    } catch {}
  }
  // страховка: любые от нашего exe
  try {
    execSync(
      `powershell -NoProfile -Command "Get-Process duopulse -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${EXE.replace(/\\/g, "\\\\")}' } | ForEach-Object { taskkill /T /F $_.Id }"`,
      { stdio: "ignore" },
    );
  } catch {}
}

function ffmpegBin() {
  const envs = process.env.DP304_TOOLS;
  if (envs && fs.existsSync(path.join(envs, "ffmpeg.exe"))) return envs;
  const live = path.join(process.env.APPDATA, "DuoPulse", "profile", "dl", "bin");
  if (fs.existsSync(path.join(live, "ffmpeg.exe"))) return live;
  const where = execSync("where ffmpeg", { encoding: "utf8" }).trim().split("\n")[0];
  if (where) return path.dirname(where.trim());
  return null;
}

function run(bin, args) {
  const r = execSync(`"${bin}" ${args.join(" ")}`, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return r;
}

async function main() {
  if (!WINDOWS) throw new Error("стенд десктопный (WebView2)");
  fs.mkdirSync(APPDATA, { recursive: true });
  fs.mkdirSync(LOCALAPPDATA, { recursive: true });

  const tools = ffmpegBin();
  if (!tools) throw new Error("ffmpeg не найден: путь — DP304_TOOLS, живой профиль или PATH");
  const ffmpeg = path.join(tools, "ffmpeg.exe");
  const ffprobe = path.join(tools, "ffprobe.exe");

  // инструменты в песочницу профиля — конвертация без докачки 95 МБ
  const sandboxBin = path.join(PROFILE, "dl", "bin");
  fs.mkdirSync(sandboxBin, { recursive: true });
  fs.rmSync(CACHE_DIR, { recursive: true, force: true });
  for (const b of [ffmpeg, ffprobe]) fs.copyFileSync(b, path.join(sandboxBin, path.basename(b)));

  // фикстуры: mp4/AAC (играл со звуком всегда) и mkv/AC-3 (играл без звука)
  run(ffmpeg, [
    "-y -hide_banner -loglevel error -f lavfi -i testsrc2=size=640x360:rate=30:duration=8",
    '-f lavfi -i "sine=frequency=440:duration=8"',
    "-c:v libx264 -pix_fmt yuv420p -c:a aac -b:a 128k -shortest",
    JSON.stringify(MP4),
  ]);
  run(ffmpeg, [
    "-y -hide_banner -loglevel error -f lavfi -i testsrc2=size=640x360:rate=30:duration=8",
    '-f lavfi -i "sine=frequency=440:duration=8"',
    "-c:v libx264 -pix_fmt yuv420p -c:a ac3 -b:a 192k -shortest",
    JSON.stringify(MKV),
  ]);
  check("фикстуры собраны (ffmpeg)", fs.existsSync(MP4) && fs.existsSync(MKV), tools);

  killTree();
  await sleep(500);

  // ── Фаза A: AC-3 — конвертация и перезагрузка на починенную копию
  launch(MKV);
  let t = await waitTarget("test_ac3.mkv");
  check("A1: file://-вкладка видео открылась по argv", !!t, t?.url || "");
  if (!t) throw new Error("вкладка не открылась");
  let api = await connect(t);
  check(
    "A2: content-бандл в file://-документе (модуль звука установлен)",
    (await api.eval("typeof window.__duopulseVideoSound")) === "object",
  );

  let phase = "";
  let convSeen = false;
  for (let i = 0; i < 60; i++) {
    const snap = await api.eval("JSON.stringify(window.__duopulseVideoSound || null)");
    phase = snap ? JSON.parse(snap).phase : "";
    if (phase === "converting") {
      convSeen = true;
      break;
    }
    if (phase === "done") break; // быстрая конвертация уже кончилась — честно
    await sleep(500);
  }
  check("A3: дорожка распознана, фаза конвертации поднята", convSeen || phase === "done", `phase=${phase}`);

  // перезагрузка на починенную копию
  let fixedUrl = null;
  for (let i = 0; i < 90 && !fixedUrl; i++) {
    await sleep(1000);
    try {
      const ts = await cdpTargets();
      const hit = ts.find(
        (x) => x.type === "page" && x.url.includes("video-audiofix") && x.url.endsWith(".mp4"),
      );
      if (hit) fixedUrl = hit.url;
    } catch {}
  }
  check("A4: вкладка перезагрузилась на починенную копию", !!fixedUrl, fixedUrl || "");
  if (fixedUrl) {
    const t2 = await waitTarget("video-audiofix");
    api = await connect(t2);
    const plaque = await api.eval(
      "String(document.getElementById('__duopulseVideoSoundFix') === null)",
    );
    check("A5: плашка снята после done", plaque === "true");
    const out = fixedUrl.replace("file:///", "").replace(/\//g, "\\");
    const exists = fs.existsSync(out);
    let audio = "";
    let video = "";
    if (exists) {
      const probe = run(ffprobe, [
        "-v error -show_entries stream=codec_name -select_streams a -of csv=p=0",
        JSON.stringify(out),
      ]);
      audio = probe.trim();
      const probeV = run(ffprobe, [
        "-v error -show_entries stream=codec_name -select_streams v -of csv=p=0",
        JSON.stringify(out),
      ]);
      video = probeV.trim();
    }
    check(
      "A6: копия в кэше профиля, звук перекодирован в AAC (видео копией)",
      exists && audio === "aac" && video === "h264",
      exists ? `audio=${audio} video=${video}` : "файл не найден: " + out,
    );
  } else {
    check("A5: плашка снята после done", false, "нет копии — плашку не проверяем");
    check("A6: копия в кэше профиля, звук перекодирован в AAC (видео копией)", false);
  }
  killTree();
  await sleep(500);

  // ── Фаза B: AAC-файл не трогаем; хук аудио-баланса file:// не цепляет
  launch(MP4);
  t = await waitTarget("test.mp4");
  check("B1: mp4/AAC открылся", !!t, t?.url || "");
  if (t) {
    api = await connect(t);
    await sleep(4000); // пробник успевает пробежать и молчать
    const snap = await api.eval("JSON.stringify(window.__duopulseVideoSound || null)");
    const st = snap ? JSON.parse(snap) : null;
    const cacheEntries = fs.existsSync(CACHE_DIR)
      ? fs.readdirSync(CACHE_DIR).filter((f) => f.endsWith(".mp4"))
      : [];
    check(
      "B2: поддержанный кодек не конвертируется (тишина статуса, кэш не растёт)",
      st?.phase === "" && cacheEntries.length <= 1,
      `phase='${st?.phase}' cache=${cacheEntries.length}`,
    );
    // регресс taint (duopulse-304): «Применять к видео» раньше занулял звук
    await api.eval(
      "document.dispatchEvent(new CustomEvent('duopulse-audio-set',{detail:{applyToPlayback:true,gains:{}}}))",
    );
    await sleep(800);
    const audio = await api.eval("JSON.stringify(window.__duopulseAudio || null)");
    const a = audio ? JSON.parse(audio) : null;
    check(
      "B3: хук аудио-баланса file://-видео больше не глушит (taint-регресс)",
      a?.enabled === true && a?.hooked === 0,
      audio,
    );
  }
  killTree();
  await sleep(500);

  // ── Фаза C: повторное открытие AC-3 — копия из кэша, без конвертации
  launch(MKV);
  t = await waitTarget("test_ac3.mkv");
  let cachedUrl = null;
  let convertingSeen = false;
  for (let i = 0; i < 30 && !cachedUrl; i++) {
    await sleep(500);
    try {
      const ts = await cdpTargets();
      const hit = ts.find(
        (x) => x.type === "page" && x.url.includes("video-audiofix") && x.url.endsWith(".mp4"),
      );
      if (hit) cachedUrl = hit.url;
      const raw = t ? await connect(t) : null;
      if (raw) {
        const snap = await raw.eval("JSON.stringify(window.__duopulseVideoSound || null)");
        if (snap && JSON.parse(snap).phase === "converting") convertingSeen = true;
      }
    } catch {}
  }
  const cacheNow = fs.existsSync(CACHE_DIR)
    ? fs.readdirSync(CACHE_DIR).filter((f) => f.endsWith(".mp4"))
    : [];
  check(
    "C1: повторное открытие берёт копию из кэша (без конвертации, без дублей)",
    !!cachedUrl && !convertingSeen && cacheNow.length === 1,
    `url=${cachedUrl ? "есть" : "нет"} converting=${convertingSeen} cache=${cacheNow.length}`,
  );
  check("C2: приложение живо после цикла", !!cachedUrl);

  killTree();
  return { results, soft };
}

const when = new Date().toISOString();
let summary;
try {
  summary = await main();
} catch (e) {
  summary = { results, soft };
  results.push({ name: "стенд завершился ошибкой", ok: false, extra: String(e) });
  console.error("FATAL:", e);
} finally {
  killTree();
}

const failed = summary.results.filter((r) => !r.ok);
const out = {
  when,
  exe: EXE,
  passed: summary.results.length - failed.length,
  failed: failed.length,
  soft: summary.soft.length,
  results: summary.results,
  softNotes: summary.soft,
};
fs.writeFileSync(
  path.join("e2e", "page", "local-video-sound-last-run.json"),
  JSON.stringify(out, null, 2) + "\n",
);
console.log(
  `\nИТОГ: ${out.passed}/${out.results.length} PASS` + (out.soft ? ` (+${out.soft} soft)` : ""),
);
process.exit(failed.length ? 1 : 0);

// e2e/mobile/image-open-smoke.mjs — стенд ПРОСМОТРА ИЗОБРАЖЕНИЙ ИЗ «ОТКРЫТЬ
// С ПОМОЩЬЮ» мобильной ветки (карточка duopulse-286, пожелание «открыть
// изображение для просмотра в нашем браузере … если можно на Андроиде такое
// сделать тоже»): intent-filter image/* (генерит tauri-CLI из fileAssociations
// tauri.android.conf.json), Kotlin-хелпер MobileImageHelper копирует
// контентный URI в cache/image/<hex-id>-<имя>, фронтенд (src/mobile/image.ts)
// открывает web-оверлей: страницу-просмотрщик и байты отдаёт intercept
// оверлея (MobileWebHelper.shouldInterceptRequest) на псевдохосте
// duopulseimage.localhost — без сети; вписывание в экран и щипок — жесты
// Chromium.
//
// Запуск (эмулятор поднят; debug-APK стенд ставит сам — релиз подписан другим
// ключом):
//   node e2e/mobile/image-open-smoke.mjs
// Переопределения: CDP_PORT (9223), ANDROID_SERIAL, APK (путь к debug-APK;
// по умолчанию — новейшая версия в builds/duopulse_<в>_android_debug/, при
// равной версии — свежая по времени: грабля устаревшего APK duopulse-237).
// Фикстуры — PNG, собранные здесь же (zlib + crc32, паттерн 250), SVG и
// «битый» файл; JPEG/WebP — ffmpeg из PATH (нет — под именем .jpg/.webp лежит
// PNG-байты: контент сниффает Chromium, проверяется конвейер, не кодек).
// Лежат в %TEMP%\duopulse-286 (одноразовые, в репо не идут).
//
// Проверки (26):
//   1) DuoPulse — обработчик VIEW image/* (pm query-activities: jpeg/png/
//      webp/svg), http(s)-ссылку при том же mime НЕ забирает (схемы у фильтра
//      нет) — «открыть в приложении» не перехватывает ссылки браузеров;
//   2) холодный старт VIEW jpeg (кириллица + пробел в имени, грант как у
//      реального менеджера) → UI-хук __duopulseMobileImage (open, имя, адрес)
//      → CDP-цель оверлея с адресом duopulseimage.localhost → страница:
//      __duopulseImage (имя без hex-префикса, размеры = фикстуре), картинка
//      загружена (naturalWidth), /raw/ отдан перехватом (200, image/jpeg,
//      байт = файлу), шапка оверлея показывает адрес (uiautomator), скриншот;
//   3) щипок двумя пальцами (CDP Input.dispatchTouchEvent) — visualViewport.scale
//      растёт: жесты Chromium в просмотрщике живы;
//   4) чужие имена перехват не отдаёт: /raw/<без hex-префикса> — 403, несуществующее — 404, «../» — 403;
//   5) «назад» закрывает оверлей (шапка без адреса), приложение живо;
//   6) VIEW при живом приложении (onNewIntent → poll фокуса) открывает png с новым именем;
//   7) SEND («Поделиться», URI в EXTRA_STREAM + дубль в data ради гранта) открывает webp;
//   8) VIEW без mime (фильтр по pathPattern) — открывает, старшие хелперы PDF/docx/видео интент НЕ разбирают (в их папках cache новых файлов нет — гард claims, duopulse-286);
//   9) SVG открывается картинкой (скрипты SVG в <img> не исполняются);
//   10) битый файл — честная ошибка на странице (__duopulseImage.failed, текст), без краха;
//   11) без гранта → noperm (подсказка UI, оверлей не открыт), без краха (duopulse-141);
//   12) копии в cache/image чистятся (после 9 открытий ≤ 8 — KEEP_COPIES);
//   13) logcat: хелпер копировал и перехват отвечал (DuoPulseImage), крахов
//       AndroidRuntime нет.
//
// Результат — e2e/mobile/image-open-smoke-last-run.json (gitignore, рантайм-
// артефакт). Скриншоты — %TEMP%/duopulse-286-*.png.

import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync, readFileSync, mkdtempSync, readdirSync, statSync, existsSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const PKG = "dev.duopulse.mobile";
const PORT = Number(process.env.CDP_PORT || 9223);
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "image-open-smoke-last-run.json");
const HOST = "duopulseimage.localhost";
const KEEP_COPIES = 8;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SERIAL = process.env.ANDROID_SERIAL ||
  execFileSync("adb", ["devices"], { encoding: "utf8" })
    .split(/\r?\n/).slice(1).find((l) => l.trim().endsWith("device"))?.split("\t")[0].trim() || "";
if (!SERIAL) throw new Error("эмулятор не найден (adb devices)");
const adb = (...args) =>
  execFileSync("adb", ["-s", SERIAL, ...args], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024,
  }).replace(/\r/g, ""); // CRLF adb-вывода под node (грабля мобильных смоуков)
const adbSoft = (...args) => {
  try { return adb(...args); } catch { return ""; }
};
const alive = () => adbSoft("shell", "pidof", PKG).trim() !== "";

// --- свежий debug-APK: новейшая версия в builds/, при равной — свежая по времени
const verOf = (d) => (d.match(/^duopulse_(.+)_android_debug$/) || [])[1] || "";
const cmpVer = (a, b) => {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d;
  }
  return 0;
};
const APK = process.env.APK || (() => {
  const dir = join(HERE, "..", "..", "builds");
  const cands = [];
  for (const d of readdirSync(dir).filter((d) => verOf(d))) {
    const apk = readdirSync(join(dir, d)).find((f) => f.endsWith("-debug.apk"));
    if (apk) {
      const p = join(dir, d, apk);
      cands.push({ p, ver: verOf(d), mtime: statSync(p).mtimeMs });
    }
  }
  cands.sort((a, b) => cmpVer(a.ver, b.ver) || b.mtime - a.mtime);
  return cands[0]?.p || "";
})();

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok, ...(extra ? { extra } : {}) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};
const waitFor = async (fn, ms, stepMs = 600) => {
  for (let end = Date.now() + ms; Date.now() < end; ) {
    let v;
    try { v = await fn(); } catch { v = null; }
    if (v) return v;
    await sleep(stepMs);
  }
  return null;
};
const shot = (name) => {
  const p = join(tmpdir(), `duopulse-286-${name}.png`);
  writeFileSync(p, execFileSync("adb", ["-s", SERIAL, "exec-out", "screencap", "-p"],
    { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 }));
  console.log(`скриншот: ${p}`);
  return readFileSync(p);
};
const dump = () => adbSoft("shell", "uiautomator", "dump", "/sdcard/window_dump.xml") &&
  adbSoft("shell", "cat", "/sdcard/window_dump.xml");
/** Оверлей показан: его шапка (нативный EditText) держит адрес страницы. */
const overlayShown = () => dump().includes(HOST);
const runAsLs = (dir) => adbSoft("shell", "run-as", PKG, "ls", "-1", `cache/${dir}`)
  .split("\n").map((s) => s.trim()).filter(Boolean);
const forceStop = async () => {
  adbSoft("shell", "am", "force-stop", PKG);
  await sleep(700);
};

// --- фикстуры: PNG программно (zlib + crc32), SVG, битый ----------------------
const tmp = mkdtempSync(join(tmpdir(), "duopulse-286-"));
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
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = paint(x, y);
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 6 })), chunk("IEND", Buffer.alloc(0)),
  ]);
}
// четыре цветных квадранта + рамка: видно и на скриншоте
const W = 1200, H = 800;
const quadrants = (x, y) => {
  if (x < 12 || y < 12 || x >= W - 12 || y >= H - 12) return [255, 255, 255];
  if (x < W / 2 && y < H / 2) return [214, 48, 49];
  if (x >= W / 2 && y < H / 2) return [46, 204, 113];
  if (x < W / 2) return [52, 152, 219];
  return [241, 196, 15];
};
const pngBytes = png(W, H, quadrants);
const smallPng = png(64, 48, (x, y) => (x + y) % 2 ? [255, 0, 0] : [0, 0, 255]);
const svgText = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="300" height="200" fill="#6c5ce7"/><circle cx="150" cy="100" r="70" fill="#ffeaa7"/><text x="150" y="108" font-size="28" text-anchor="middle">DuoPulse 286</text></svg>`;
const hasFfmpeg = spawnSync(process.env.DP286_FFMPEG || "ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;
const writeFf = (args, fallback) => {
  const p = args[args.length - 1]; // последний аргумент ffmpeg — выходной файл
  if (hasFfmpeg) spawnSync(process.env.DP286_FFMPEG || "ffmpeg",
    ["-y", "-f", "lavfi", "-i", "testsrc2=size=900x600:rate=1", "-frames:v", "1", ...args],
    { stdio: "ignore" });
  if (!existsSync(p)) writeFileSync(p, fallback); // без ffmpeg — PNG-байты: сниффер Chromium
  return p;
};
const FIXTURES = [
  { key: "jpg", name: "фото 286.JPG", mime: "image/jpeg", bytes: writeFf(["-q:v", "3", join(tmp, "j.jpg")], pngBytes), dims: true },
  { key: "png", name: "shot-286.png", mime: "image/png", bytes: join(tmp, "p.png") },
  { key: "webp", name: "кліп 286.webp", mime: "image/webp", bytes: writeFf(["-c:v", "libwebp", join(tmp, "w.webp")], pngBytes), dims: true },
  { key: "svg", name: "лого 286.svg", mime: "image/svg+xml", text: svgText },
  { key: "broken", name: "битий 286.png", mime: "image/png", bytes: Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 7) & 0xff)) },
];
writeFileSync(join(tmp, "p.png"), pngBytes);
for (const f of FIXTURES) {
  // каждая фикстура — файл с уникальным локальным именем (текст, байты или путь ffmpeg)
  const local = join(tmp, `${f.key}.bin`);
  if (f.text) writeFileSync(local, f.text);
  else if (Buffer.isBuffer(f.bytes)) writeFileSync(local, f.bytes);
  else copyFileSync(f.bytes, local);
  f.local = local;
  f.size = statSync(local).size;
}
for (let i = 0; i < 9; i++) {
  writeFileSync(join(tmp, `tiny-${i}.png`), smallPng);
}

async function main() {
  if (APK) console.log(`APK: ${APK} (ffmpeg: ${hasFfmpeg ? "есть" : "нет — jpeg/webp как PNG-байты"})`);
  else console.log("APK: не найден в builds/ — работаем с уже установленным");

  // --- установка debug-APK (релиз подписан другим ключом — сносим, ставим) ---
  await forceStop();
  adbSoft("shell", "pm", "uninstall", PKG);
  if (APK) adb("install", "-r", APK.replace(/\\/g, "/"));

  const onDevice = [];
  const push = (local, name) => {
    adb("push", local.replace(/\\/g, "/"), `/sdcard/Download/${name}`);
    onDevice.push(name);
  };
  for (const f of FIXTURES) push(f.local, f.name);
  for (let i = 0; i < 9; i++) push(join(tmp, `tiny-${i}.png`), `tiny-286-${i}.png`);

  /** content-URI MediaStore (паттерн video-release-smoke 179: documents-URI из
   *  shell не грантится, MediaStore грантит). Картинки живут в images/media. */
  async function mediaUri(name) {
    for (let t = 0; t < 12; t++) {
      for (const coll of ["images/media", "file"]) {
        const out = adbSoft("shell",
          `content query --uri content://media/external/${coll} --projection _id ` +
          `--where "_display_name='${name.replace(/'/g, "''")}'"`);
        const m = out.match(/_id=(\d+)/);
        if (m) return `content://media/external/${coll}/${m[1]}`;
      }
      adbSoft("shell", "am", "broadcast", "-a", "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
        "-d", `file:///sdcard/Download/${encodeURIComponent(name)}`);
      await sleep(1000);
    }
    throw new Error(`MediaStore не увидел ${name}`);
  }
  for (const f of FIXTURES) f.uri = await mediaUri(f.name);
  console.log(`MediaStore: ${FIXTURES.map((f) => `${f.key}=${f.uri.split("/").pop()}`).join(" ")}`);

  // 1) DuoPulse — обработчик image/*; https-ссылку не забирает
  const handlers = (extra) => adbSoft("shell", "pm", "query-activities", "--brief",
    "-a", "android.intent.action.VIEW", ...extra);
  for (const mime of ["image/jpeg", "image/png", "image/webp", "image/svg+xml", "image/avif"]) {
    const out = handlers(["-t", mime, "-d", "content://media/external/images/media/1"]);
    check(`pm query-activities VIEW ${mime}: DuoPulse в обработчиках`, out.includes(PKG), out.split("\n").length - 1 + " канд.");
  }
  check("VIEW image/jpeg по https-ссылке: DuoPulse НЕ обработчик (фильтр без схемы)",
    !handlers(["-t", "image/jpeg", "-d", "https://example.com/a.jpg"]).includes(PKG));
  check("SEND image/png: DuoPulse — получатель «Поделиться»",
    adbSoft("shell", "pm", "query-activities", "--brief", "-a", "android.intent.action.SEND",
      "-t", "image/png").includes(PKG));

  // --- CDP --------------------------------------------------------------------
  const forwardCdp = () => {
    const p = adb("shell", "pidof", PKG).trim();
    if (!p) throw new Error("процесс DuoPulse не жив");
    adb("forward", `tcp:${PORT}`, `localabstract:webview_devtools_remote_${p}`);
  };
  const targets = async () => {
    try {
      return (await (await fetch(`http://localhost:${PORT}/json`)).json()).filter((t) => t.type === "page");
    } catch { return []; }
  };
  async function connect(t) {
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("ws")); });
    let i = 0;
    const pending = new Map();
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    };
    const send = (method, params = {}) => new Promise((res, rej) => {
      const id = ++i;
      // таймаут на каждый вызов: спрятанные/мёртвые цели иначе вешают стенд
      const timer = setTimeout(() => { pending.delete(id); rej(new Error(`cdp timeout ${method}`)); }, 8000);
      pending.set(id, (m) => { clearTimeout(timer); m.error ? rej(new Error(m.error.message)) : res(m.result); });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evalJs = async (expression) =>
      (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.value;
    return { evalJs, send, close: () => ws.close() };
  }
  /** Страница по предикату (мёртвые CDP-цели прошлых WebView висят в /json
   *  вечно — перебираем цели пробой коннекта, грабля 250). */
  async function findPage(predicate) {
    for (let a = 0; a < 30; a++) {
      for (const t of await targets()) {
        const c = await connect(t).catch(() => null);
        if (!c) continue;
        let ok = false;
        try { ok = await predicate(c, t); } catch { ok = false; }
        if (ok) return c;
        c.close();
      }
      await sleep(600);
    }
    return null;
  }
  const uiPage = () => findPage(async (c) => await c.evalJs("typeof window.__duopulseMobileImage") === "function");
  const uiState = (ui) => ui.evalJs("window.__duopulseMobileImage()");
  const viewerPage = (url) => findPage(async (_c, t) => t.url === url);

  const intent = (args) => adb("shell", "am", "start", "-a", "android.intent.action.VIEW",
    ...args, "-n", `${PKG}/.MainActivity`);
  const view = (f, extra = []) => intent(["-d", f.uri, "-t", f.mime, "--grant-read-uri-permission", ...extra]);

  /** Открыть и вернуть связи UI + состояние. Состояние хука «залежавшееся»
   *  (open/name прошлой картинки фронтенд не сбрасывает — закрытие оверлея
   *  мимо него), потому ждём именно ожидаемое: по умолчанию open + имя файла. */
  async function openViewer(f, launch, { cold = false, expect } = {}) {
    if (cold) await forceStop();
    const want = expect || ((s) => s.open && s.name === f.name);
    launch();
    await waitFor(() => adbSoft("shell", "pidof", PKG).trim() !== "", 15000);
    forwardCdp();
    const ui = await uiPage();
    if (!ui) throw new Error("UI-страница не найдена (хук __duopulseMobileImage)");
    const state = await waitFor(async () => {
      const s = await uiState(ui);
      return s && want(s) ? s : null;
    }, 30000);
    return { ui, state };
  }

  adb("logcat", "-c");

  // 2) холодный старт: jpeg с кириллицей
  const first = FIXTURES[0];
  let { ui, state } = await openViewer(first, () => view(first), { cold: true });
  check("холодный старт VIEW image/jpeg: фронтенд принял файл (__duopulseMobileImage.open)",
    !!state && state.open === true, state ? `name=${state.name} ${state.error || ""}` : "таймаут");
  const page = state?.url ? await viewerPage(state.url) : null;
  check("web-оверлей открыл страницу-просмотрщик (CDP-цель duopulseimage.localhost)", !!page, state?.url || "");
  const info = page ? await waitFor(() => page.evalJs("window.__duopulseImage && window.__duopulseImage.width ? window.__duopulseImage : null"), 10000) : null;
  check("картинка загружена: размеры = фикстуре, имя без hex-префикса",
    !!info && info.name === first.name && (hasFfmpeg ? info.width === 900 && info.height === 600 : info.width === W && info.height === H),
    info ? `${info.width}×${info.height} «${info.name}»` : "не загрузилась");
  check("страница — наш просмотрщик (title = имя файла, img вписан в экран)",
    !!page && await page.evalJs(`document.title === ${JSON.stringify(first.name)} && !!document.getElementById("img") && getComputedStyle(document.querySelector("img")).objectFit === "contain"`));
  const raw = page ? await page.evalJs(`fetch(document.getElementById("img").src).then(async (r) => ({ status: r.status, type: r.headers.get("content-type"), len: (await r.arrayBuffer()).byteLength }))`) : null;
  check("/raw/ отдан перехватом: 200, image/jpeg, байт = файлу",
    !!raw && raw.status === 200 && raw.type === "image/jpeg" && raw.len === first.size,
    raw ? `${raw.status} ${raw.type} ${raw.len}/${first.size}` : "");
  check("шапка оверлея показывает адрес просмотрщика (uiautomator)", await waitFor(overlayShown, 8000));
  const shot1 = shot("jpeg");
  check("скриншот не пустой (> 10 КБ)", shot1.length > 10 * 1024, `${shot1.length} байт`);
  check("хелпер: копия в cache/image (run-as)", await waitFor(() => runAsLs("image").some((n) => n.endsWith(first.name)), 5000),
    runAsLs("image").join(", "));
  ui.close();

  // 3) щипок двумя пальцами — нативный зум Chromium
  if (page) {
    const before = await page.evalJs("visualViewport.scale");
    const vw = await page.evalJs("innerWidth"), vh = await page.evalJs("innerHeight");
    const cx = vw / 2, cy = vh / 2;
    const pt = (dx) => [{ x: cx - dx, y: cy, id: 1 }, { x: cx + dx, y: cy, id: 2 }];
    await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: pt(40) });
    for (let d = 60; d <= 180; d += 20) {
      await page.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: pt(d) });
      await sleep(16);
    }
    await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await sleep(700);
    const after = await page.evalJs("visualViewport.scale");
    check("щипок: visualViewport.scale растёт (жесты Chromium в просмотрщике)", after > before + 0.2, `${before.toFixed(2)} → ${Number(after).toFixed(2)}`);
    shot("jpeg-zoom");

    // 4) чужие пути перехват не отдаёт
    // «/../../secret.png» браузер нормализует в «/secret.png» — тоже без префикса (403)
    const guard = await page.evalJs(`Promise.all([
      fetch("/raw/secret.png"), fetch("/raw/0123456789abcdef-nope.png"),
      fetch("/raw/..%2F..%2Fsecret.png"), fetch("/nope.png"), fetch("/../../secret.png"),
    ]).then((rs) => rs.map((r) => r.status))`);
    check("перехват отдаёт только копии хелпера: без hex-префикса 403, нет файла 404, «../» 403",
      JSON.stringify(guard) === JSON.stringify([403, 404, 403, 403, 403]), JSON.stringify(guard));
  }

  // 5) «назад» закрывает оверлей
  adb("shell", "input", "keyevent", "4");
  check("«назад» закрывает просмотрщик (шапка без адреса)", await waitFor(() => !overlayShown(), 8000));
  check("после «назад» приложение живо", alive());

  // 6) VIEW при живом приложении
  const second = FIXTURES[1];
  ({ state } = await openViewer(second, () => view(second)));
  check("VIEW при живом приложении (onNewIntent): открыт новый файл", !!state && state.open && state.name === second.name,
    state ? state.name || state.error || "" : "таймаут");
  const page2 = state?.url ? await viewerPage(state.url) : null;
  const info2 = page2 ? await waitFor(() => page2.evalJs("window.__duopulseImage && window.__duopulseImage.width ? window.__duopulseImage : null"), 8000) : null;
  check("png: размеры = фикстуре", !!info2 && info2.width === W && info2.height === H, info2 ? `${info2.width}×${info2.height}` : "");
  page2?.close();
  adb("shell", "input", "keyevent", "4");
  await waitFor(() => !overlayShown(), 8000);

  // 7) SEND («Поделиться»): URI в EXTRA_STREAM + дубль в data (грант цепляется к data)
  const third = FIXTURES[2];
  ({ state } = await openViewer(third, () => adb("shell", "am", "start", "-a", "android.intent.action.SEND",
    "-t", third.mime, "-d", third.uri, "--grant-read-uri-permission",
    "--eu", "android.intent.extra.STREAM", third.uri, "-n", `${PKG}/.MainActivity`)));
  check("SEND («Поделиться» image/webp): открыт", !!state && state.open && state.name === third.name,
    state ? state.name || state.error || "" : "таймаут");
  check("webp: шапка оверлея с адресом", await waitFor(overlayShown, 8000));
  adb("shell", "input", "keyevent", "4");
  await waitFor(() => !overlayShown(), 8000);

  // 8) VIEW без mime: не разбирается хелперами PDF/docx/видео (гард claims)
  const counts = Object.fromEntries(["pdf", "docx", "video"].map((d) => [d, runAsLs(d).length]));
  const svgF = FIXTURES[3];
  ({ state } = await openViewer(svgF, () => intent(["-d", svgF.uri, "--grant-read-uri-permission"])));
  check("VIEW без mime (pathPattern .svg): открыт", !!state && state.open && state.name === svgF.name,
    state ? state.name || state.error || "" : "таймаут");
  const pageSvg = state?.url ? await viewerPage(state.url) : null;
  const infoSvg = pageSvg ? await waitFor(() => pageSvg.evalJs("window.__duopulseImage && (window.__duopulseImage.width || window.__duopulseImage.failed) ? window.__duopulseImage : null"), 8000) : null;
  check("svg: картинка загружена (300×200)", !!infoSvg && infoSvg.width === 300 && infoSvg.height === 200,
    infoSvg ? `${infoSvg.width}×${infoSvg.height}` : "");
  pageSvg?.close();
  adb("shell", "input", "keyevent", "4");
  await waitFor(() => !overlayShown(), 8000);
  const after = Object.fromEntries(["pdf", "docx", "video"].map((d) => [d, runAsLs(d).length]));
  check("старшие хелперы PDF/docx/видео чужой интент не разбирают (их папки не растут)",
    JSON.stringify(counts) === JSON.stringify(after), `${JSON.stringify(counts)} → ${JSON.stringify(after)}`);

  // 10) битый файл — честная ошибка, без краха
  const broken = FIXTURES[4];
  ({ state } = await openViewer(broken, () => view(broken)));
  const pageBroken = state?.url ? await viewerPage(state.url) : null;
  const infoBroken = pageBroken ? await waitFor(() => pageBroken.evalJs("window.__duopulseImage && window.__duopulseImage.failed ? { failed: true, text: document.getElementById('err').textContent, shown: getComputedStyle(document.getElementById('err')).display } : null"), 8000) : null;
  check("битый файл: честная ошибка на странице, без краха",
    !!infoBroken && infoBroken.failed && infoBroken.shown === "block" && alive(),
    infoBroken ? infoBroken.text : "");
  shot("broken");
  pageBroken?.close();
  adb("shell", "input", "keyevent", "4");
  await waitFor(() => !overlayShown(), 8000);

  // 11) без гранта → noperm (холодный старт: чистое состояние хука — без
  // залежавшегося open/name прежних картинок)
  ({ state } = await openViewer(second, () => intent(["-d", second.uri, "-t", second.mime]),
    { cold: true, expect: (s) => /noperm/.test(s.error || "") }));
  check("без гранта: noperm — подсказка UI, оверлей не открыт, без краха",
    !!state && !state.open && /noperm/.test(state.error || "") && !overlayShown() && alive(),
    state ? state.error || "" : "таймаут");

  // 12) чистка копий: 9 маленьких открытий → в cache/image ≤ KEEP_COPIES
  for (let i = 0; i < 9; i++) {
    const name = `tiny-286-${i}.png`;
    const uri = await mediaUri(name);
    await openViewer({ uri, mime: "image/png", name }, () => view({ uri, mime: "image/png" }));
    adb("shell", "input", "keyevent", "4");
    await waitFor(() => !overlayShown(), 8000);
  }
  const copies = runAsLs("image");
  check(`копии чистятся: после 13 открытий в cache/image ≤ ${KEEP_COPIES}`, copies.length > 0 && copies.length <= KEEP_COPIES, `${copies.length} шт.`);

  // 13) logcat
  const logHelper = adb("shell", "logcat", "-d", "-s", "DuoPulseImage");
  check("logcat: хелпер копировал (DuoPulseImage copied)", /copied/.test(logHelper));
  check("logcat: перехват отвечал байтами (DuoPulseImage serve)", /serve/.test(logHelper));
  const crash = adb("shell", "logcat", "-d", "-s", "AndroidRuntime:E", "DEBUG:F");
  check("logcat: крахов приложения нет", !crash.includes(PKG) && !/FATAL EXCEPTION/.test(crash));

  await forceStop();
  for (const name of onDevice) adbSoft("shell", "rm", "-f", `/sdcard/Download/${name}`);
  rmSync(tmp, { recursive: true, force: true });
}

try {
  await main();
} catch (e) {
  results.push({ name: "стенд упал", ok: false, extra: String(e?.stack || e) });
  console.error(e);
  adbSoft("shell", "am", "force-stop", PKG);
}
const passed = results.filter((r) => r.ok).length;
writeFileSync(OUT, JSON.stringify({ when: new Date().toISOString(), apk: APK, results, passed, total: results.length }, null, 2));
console.log(`\n${passed}/${results.length} проверок прошло — ${OUT}`);
process.exitCode = passed === results.length ? 0 : 1;

// E2E-смоук ПРЕРОЛЛ-ДЕТЕКТОРА САМООБУЧЕНИЯ АДБЛОКА мобильной ветки в
// web-оверлее (карточка duopulse-315, паритет десктопа duopulse-314).
//
// Детерминирован ПОЛНОСТЬЮ офлайн: кино-сайт эмулирует локальный стенд —
// страница с рекламным маркером «Реклама · Пропустить через 5», играющим
// коротким <video> (креатив с «чужого» хоста 127.0.0.1:8901, «под маской
// cover.png» hdrezka не нужна — адрес разовый уже признак), длинным
// контент-видео (>5 мин, негативный кэш) и fetch VAST-цепочки
// (127.0.0.1:8902, токен adstag в пути). «Чужие» хосты — loopback-порты
// через adb reverse: у страницы хост 10.0.2.2:8898 (NAT-алиас хоста), у
// креатива/VAST — 127.0.0.1:порт (JS URL.host честно различает их, Core
// срезает порт и выучивает правило ||127.0.0.1^ — etld ≠, гварды пускают).
//
// Цикл (debug-APK + CDP 9223):
//   1) пейлоад assets/duopulse/ad-learn.js в документе оверлея (маркер
//      __dpAdLearn, document-start);
//   2) жест-тап (ОВЕРЛЕЙ ТРЕБУЕТ ЖЕСТА для медиа — muted autoplay не
//      сработает, тап как в background-audio-smoke 218): креатив и контент
//      играют, VAST-фетч дошёл (до обучения — хиты стенда >0);
//   3) доклад дошёл: logcat «ad-learn: +N правил» с хостами креатива/VAST;
//   4) mobile_adblock_status: псевдо-список duopulse-learned rules≥1;
//   5) learned-файл в профиле (run-as): «||127.0.0.1^»;
//   6) ВТОРАЯ навигация (reload): выученные хосты БЛОКИРУЮТСЯ (0 новых
//      хитов креатива/VAST на стенд-сервере, у <video> ошибка), контент не
//      задет (content.mp4 грузится и играет после нового жеста);
//   7) рестарт приложения (force-stop → am start): правила в статусе
//      уцелели, learned-движок из файла снова режет креатив (0 хитов);
//   8) инкогнито: пейлоад в документе, но доклады гасятся гейтом
//      privateMode (0 новых «ad-learn:» строк logcat при играющем
//      контенте — профиль не пополняется).
//
// ГРАБЛИ (пойманы/учтены):
//  - оверлей требует жеста для видео: muted video.play() отклоняется —
//    страницы стенда запускают медиа кликом ЛЮБОЙ точки документа, стенд
//    тапает центр WebView (замер кнопки устаревает: упавшее ад-видео
//    сдвигает лейаут между замером и тапом — первый прогон ловил это);
//  - видео-ресурсы обязаны идти с Cache-Control: no-store — кэш WebView
//    отдал бы креатив после обучения без хитов (ложное «блокируется»);
//  - ffmpeg-фикстуры — в %TEMP%, НЕ в репо (паттерн 218);
//  - сервер слушает 127.0.0.1 (NAT 10.0.2.2 и adb reverse попадают туда же;
//    8899 и соседние — запретный диапазон Windows, memory);
//  - adb reverse переживает force-stop приложения — пересреловка после
//    рестарта не нужна, но форвард CDP (pid) — нужен;
//  - мёртвые CDP-цели прошлых WebView висят в /json вечно — коннект по
//    живому URL + проба eval с таймаутом;
//  - полный logcat может быть >1 МБ — читаем хвост (-t) и чистим (-c) на
//    фазах (грабля star-picker 309).
//
// Запуск (APK собран, эмулятор поднят):
//   node e2e/mobile/ad-learn-smoke.mjs
// Переопределения: DP315_APK, DP315_FFMPEG, DP315_HTTP_PORT (8898),
// DP315_AD_PORT (8901), DP315_VAST_PORT (8902), CDP_PORT, ANDROID_SERIAL.
// Скриншоты — %TEMP%/duopulse-315-*.png. Результат —
// e2e/mobile/ad-learn-smoke-last-run.json (gitignore, рантайм-артефакт).
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const PKG = "dev.duopulse.mobile";
const CDP_PORT = Number(process.env.CDP_PORT || 9223);
const HTTP_PORT = Number(process.env.DP315_HTTP_PORT || 8898);
const AD_PORT = Number(process.env.DP315_AD_PORT || 8901);
const VAST_PORT = Number(process.env.DP315_VAST_PORT || 8902);
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const OUT = join(HERE, "ad-learn-smoke-last-run.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cut = (u, n = 110) => String(u || "").slice(0, n);

const SERIAL = process.env.ANDROID_SERIAL ||
  execFileSync("adb", ["devices"], { encoding: "utf8" })
    .split(/\r?\n/).slice(1).find((l) => l.trim().endsWith("device"))?.split("\t")[0].trim() || "";
if (!SERIAL) throw new Error("эмулятор не найден (adb devices)");
const adb = (...args) =>
  execFileSync("adb", ["-s", SERIAL, ...args], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024,
  });
const adbSoft = (...args) => { try { return adb(...args); } catch { return ""; } };
const shot = (name) => {
  const p = join(tmpdir(), `duopulse-315-${name}.png`);
  // бинарный вывод через utf8-хелпер adb портится (грабля 309) — screencap
  // на /sdcard + pull, pull принимает Windows-путь
  adb("shell", "screencap", "-p", "/sdcard/duopulse-315.png");
  adb("pull", "/sdcard/duopulse-315.png", p);
  adbSoft("shell", "rm", "/sdcard/duopulse-315.png");
  console.log(`скриншот: ${p}`);
};

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok, ...(extra ? { extra: cut(extra, 300) } : {}) });
  console.log(`${ok ? "✓" : "✗"} ${name}${extra ? ` — ${cut(extra, 160)}` : ""}`);
  if (!ok) process.exitCode = 1;
};

// ── APK: новейший debug-артефакт по времени из builds (грабля 237) ─────────
const APK = process.env.DP315_APK ||
  (() => {
    const dir = join(ROOT, "builds");
    const cands = readdirSync(dir)
      .filter((d) => /android_debug$/.test(d))
      .flatMap((d) => readdirSync(join(dir, d)).map((f) => ({
        f, t: statSync(join(dir, d, f)).mtimeMs, dir: d,
      })))
      .filter((x) => /-debug\.apk$/.test(x.f) && !/unaligned/.test(x.f));
    cands.sort((a, b) => b.t - a.t);
    return cands[0] && join(dir, cands[0].dir, cands[0].f);
  })();
if (!APK || !existsSync(APK)) throw new Error("debug-APK не найден в builds/ (DP315_APK?)");
console.log(`APK: ${APK}`);

// ── фикстуры ffmpeg: креатив 20 c + контент 320 c (%TEMP%, не в репо) ─────
function makeFixtures() {
  const dir = join(tmpdir(), "duopulse-315");
  mkdirSync(dir, { recursive: true });
  const ad = join(dir, "ad.mp4");
  const content = join(dir, "content.mp4");
  const ffmpeg = process.env.DP315_FFMPEG || "ffmpeg";
  if (!existsSync(ad))
    execFileSync(ffmpeg,
      ["-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=10",
        "-f", "lavfi", "-i", "sine=frequency=660", "-t", "20",
        "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest",
        "-movflags", "+faststart", ad],
      { stdio: ["ignore", "ignore", "ignore"] });
  if (!existsSync(content))
    execFileSync(ffmpeg,
      ["-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=10",
        "-f", "lavfi", "-i", "sine=frequency=440", "-t", "320",
        "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest",
        "-movflags", "+faststart", content],
      { stdio: ["ignore", "ignore", "ignore"] });
  return { ad: readFileSync(ad), content: readFileSync(content) };
}
const FIX = makeFixtures();

// ── локальный сервер: страница/контент (10.0.2.2:NAT) + креатив/VAST ──────
// (adb reverse → 127.0.0.1:порт — «чужие» хосты для детектора)
const hits = {}; // «порт path» → число запросов ДОШЕДШИХ до стенда
const hitKey = (port, path) => `${port}${path}`;
function mkServer(port, handler) {
  return new Promise((r) => {
    const s = createServer(handler);
    s.listen(port, "127.0.0.1", () => r(s));
  });
}
const noStore = { "cache-control": "no-store" };
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>duopulse-315 стенд</title></head>
<body style="font:16px sans-serif">
<div id="mark">Реклама · Пропустить через 5</div>
<video id="ad" muted playsinline preload="auto" src="http://127.0.0.1:${AD_PORT}/f15.mp4" width="160"></video>
<video id="content" muted playsinline preload="auto" src="/content.mp4" width="320"></video>
<button id="play" style="font-size:22px;padding:24px 60px">▶ играть</button>
<script>
window.__dp315 = { adT: 0, adErr: 0, ctT: 0, ctErr: 0, vastOk: 0, vastErr: 0, click: 0, playErr: "" };
fetch("http://127.0.0.1:${VAST_PORT}/adstag/chain.xml")
  .then(() => { window.__dp315.vastOk = 1 })
  .catch(() => { window.__dp315.vastErr = 1 });
const ad = document.getElementById("ad"), ct = document.getElementById("content");
ad.addEventListener("error", () => { window.__dp315.adErr = 1 });
ct.addEventListener("error", () => { window.__dp315.ctErr = 1 });
// КЛИК В ЛЮБОМ МЕСТЕ документа запускает медиа: лейаут страницы двигается
// между замером кнопки и тапом (упавшее ад-видео меняет высоту) — жест
// важен, а не точность попадания по кнопке.
document.addEventListener("click", () => {
  window.__dp315.click++;
  for (const v of [ad, ct]) v.play().catch((e) => {
    window.__dp315.playErr = String((e && e.name) || e);
  });
});
setInterval(() => {
  window.__dp315.adT = +ad.currentTime.toFixed(1);
  window.__dp315.ctT = +ct.currentTime.toFixed(1);
}, 500);
</script></body></html>`;
function serve(port, files, extra) {
  return mkServer(port, (req, res) => {
    const path = req.url.split("?")[0];
    hits[hitKey(port, path)] = (hits[hitKey(port, path)] || 0) + 1;
    if (path === "/page.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...noStore }).end(PAGE);
    } else if (files[path]) {
      res.writeHead(200, {
        "content-type": "video/mp4", "content-length": files[path].length, ...noStore, ...extra,
      }).end(files[path]);
    } else if (path === "/adstag/chain.xml") {
      res.writeHead(200, { "content-type": "text/xml", "access-control-allow-origin": "*", ...noStore })
        .end("<VAST>duopulse-315 stand chain</VAST>");
    } else if (path === "/favicon.ico") {
      res.writeHead(204).end();
    } else {
      res.writeHead(404).end("nope");
    }
  });
}
const servers = [
  await serve(HTTP_PORT, { "/content.mp4": FIX.content }),
  await serve(AD_PORT, { "/f15.mp4": FIX.ad }),
  await serve(VAST_PORT, {}),
];
const hitsOf = (key) => hits[key] || 0;
const hitLine = () =>
  `page=${hitsOf(hitKey(HTTP_PORT, "/page.html"))} ad=${hitsOf(hitKey(AD_PORT, "/f15.mp4"))} ` +
  `vast=${hitsOf(hitKey(VAST_PORT, "/adstag/chain.xml"))} content=${hitsOf(hitKey(HTTP_PORT, "/content.mp4"))}`;

// ── CDP ────────────────────────────────────────────────────────────────────
async function startApp() {
  adb("shell", "am", "force-stop", PKG);
  adb("shell", "am", "start", "-n", `${PKG}/.MainActivity`);
  let pid = "";
  for (let i = 0; i < 30 && !pid; i++) {
    pid = adbSoft("shell", "pidof", PKG).trim();
    if (!pid) await sleep(500);
  }
  if (!pid) throw new Error("процесс приложения не поднялся");
  adb("forward", `tcp:${CDP_PORT}`, `localabstract:webview_devtools_remote_${pid}`);
}
const targets = async () => {
  try {
    return (await (await fetch(`http://localhost:${CDP_PORT}/json`)).json()).filter((t) => t.type === "page");
  } catch {
    return [];
  }
};
async function connect(t) {
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let i = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
  };
  // таймаут на КАЖДЫЙ eval (спрятанный оверлей не отвечает; мёртвые цели
  // прошлых сессий висят в /json — коннект без таймаута вешает стенд)
  const evalJs = (expr, ms = 8000) => new Promise((res, rej) => {
    const id = ++i;
    const to = setTimeout(() => { pending.delete(id); rej(new Error("eval-timeout")); }, ms);
    pending.set(id, (m) => {
      clearTimeout(to);
      m.error ? rej(new Error(m.error.message)) : res(m.result.result.value);
    });
    ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression: expr, returnByValue: true, awaitPromise: true } }));
  });
  return { evalJs, url: t.url, close: () => ws.close() };
}
/** UI-webview DuoPulse (DOM-предикат: глобал видеовхода мобильной ветки). */
async function uiPage() {
  for (let a = 0; a < 40; a++) {
    for (const t of await targets()) {
      if (!t.url.includes("tauri.localhost")) continue;
      const c = await connect(t).catch(() => null);
      if (!c) continue;
      const ok = await c.evalJs("typeof window.__duopulseOpenVideo", 5000).catch(() => "");
      if (ok === "function") return c;
      c.close();
    }
    await sleep(1000);
  }
  throw new Error("UI-webview DuoPulse не найден в CDP-целях");
}
const invoke = async (ui, cmd, args) => {
  for (let i = 0; i < 3; i++) {
    const r = await ui.evalJs(
      `window.__TAURI_INTERNALS__.invoke('${cmd}', ${JSON.stringify(args)})`, 15000
    ).catch((e) => `err:${e.message}`);
    if (!String(r).startsWith("err:")) return r;
    await sleep(2000);
  }
  return "err:retries";
};
/** Живая цель оверлея с нашей страницей (http, не tauri.localhost, отвечает). */
async function overlayConn() {
  for (const t of await targets()) {
    if (!t.url.startsWith("http") || t.url.includes("tauri.localhost")) continue;
    const c = await connect(t).catch(() => null);
    if (!c) continue;
    const ok = await c.evalJs("1", 4000).catch(() => null);
    if (ok === 1) return c;
    c.close();
  }
  return null;
}
const dp315 = async (conn) => {
  const raw = await conn.evalJs("JSON.stringify(window.__dp315 || null)").catch(() => "");
  try { return JSON.parse(raw); } catch { return null; }
};

// ── нативный UI: uiautomator → границы WebView оверлея (тап-жест) ──────────
async function overlayWv() {
  for (let a = 0; a < 6; a++) {
    try {
      const out = adb("shell", "uiautomator", "dump", "/sdcard/uidump.xml");
      if (!/dumped to/.test(out)) throw new Error("dump не записан");
      const xml = adb("shell", "cat", "/sdcard/uidump.xml").replace(/\r/g, "");
      const wvs = [...xml.matchAll(/<node[^>]*class="android\.webkit\.WebView"[^>]*>/g)]
        .map((m) => m[0].match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/).slice(1).map(Number));
      // шапка оверлея нативная — WebView оверлея ниже 200 px и крупнее 800
      const wv = wvs.filter((b) => b[1] > 200 && b[3] - b[1] > 800)
        .sort((a, b) => (b[2] - b[0]) * (b[3] - b[1]) - (a[2] - a[0]) * (a[3] - a[1]))[0];
      if (wv) return wv;
    } catch { /* dump гонится за анимацией — повтор */ }
    await sleep(400);
  }
  return null;
}
/** Настоящий тап adb в ЦЕНТР WebView оверлея — клик ЛЮБОЙ точки документа
 *  запускает медиа (жест оверлей требует для видео: muted video.play()
 *  программно отклоняется; попадание по кнопке не важно — лейаут между
 *  замером и тапом сдвигается, когда ад-видео падает). */
async function tapPlay() {
  const wv = await overlayWv();
  if (!wv) return "WebView оверлея не найден";
  const sx = Math.round((wv[0] + wv[2]) / 2);
  const sy = Math.round(wv[1] + (wv[3] - wv[1]) * 0.5);
  adb("shell", "input", "tap", String(sx), String(sy));
  console.log(`  тап-жест в центр оверлея ${sx},${sy}`);
  return "";
}

/** logcat DuoPulseWeb (хвост — буфер чужими логами не рвём). */
const learnLines = () =>
  adbSoft("logcat", "-d", "-t", "2000", "-s", "DuoPulseWeb").split(/\r?\n/)
    .filter((l) => l.includes("ad-learn:"));

// ── смоук ──────────────────────────────────────────────────────────────────
const PAGE_URL = `http://10.0.2.2:${HTTP_PORT}/page.html`;
try {
  adb("install", "-r", APK);
  // детерминизм реранов: learned-файл/стартовая память профиля прошлых
  // прогонов сносим (паттерн pass-capture 165) — фаза «до обучения»
  // обязана видеть хиты креатива/VAST
  adb("shell", "pm", "clear", PKG);
  adb("reverse", `tcp:${AD_PORT}`, `tcp:${AD_PORT}`);
  adb("reverse", `tcp:${VAST_PORT}`, `tcp:${VAST_PORT}`);
  await startApp();
  const ui = await uiPage();

  // ── фаза A: страница с прероллом ─────────────────────────────────────────
  await invoke(ui, "mobile_web_open", { url: PAGE_URL });
  let conn = null;
  let hooked = false;
  for (let i = 0; i < 30 && !hooked; i++) {
    await sleep(1000);
    conn = await overlayConn();
    if (conn) {
      const state = await dp315(conn);
      hooked = state !== null && (await conn.evalJs("window.__dpAdLearn === true").catch(() => false)) === true;
    }
  }
  shot("page");
  check("1 пейлоад в документе оверлея (маркер __dpAdLearn, document-start)",
    hooked, conn ? conn.url : "оверлей не отвечает");

  // ── фаза B: жест по «▶» → играют оба видео, VAST дошёл ──────────────────
  adb("logcat", "-c");
  const whyTap = await tapPlay();
  let st = null;
  for (let i = 0; i < 20 && !(st && st.adT > 0.3 && st.ctT > 0.3); i++) {
    await sleep(1000);
    conn = conn || await overlayConn();
    if (conn) st = await dp315(conn);
  }
  shot("preroll");
  check("2 жест-тап: креатив И контент играют (muted, жест оверлея)",
    !whyTap && !!st && st.adT > 0.3 && st.ctT > 0.3,
    `${whyTap} | ${JSON.stringify(st)} | хиты: ${hitLine()}`);
  // до обучения хосты креатива/VAST должны ДОХОДИТЬ (иначе «блокировка» фазы D лжива)
  const adHits0 = hitsOf(hitKey(AD_PORT, "/f15.mp4"));
  const vastHits0 = hitsOf(hitKey(VAST_PORT, "/adstag/chain.xml"));
  const contentHits0 = hitsOf(hitKey(HTTP_PORT, "/content.mp4"));
  check("2а до обучения: креатив и VAST доходят до стенда, контент грузится",
    adHits0 > 0 && vastHits0 > 0 && contentHits0 > 0 && st?.vastOk === 1,
    hitLine() + ` | vastOk=${st?.vastOk}`);

  // ── фаза C: доклад дошёл → выучено ───────────────────────────────────────
  let learned = [];
  for (let i = 0; i < 20 && !learned.length; i++) {
    await sleep(1500);
    learned = learnLines();
  }
  const plus = learned.map((l) => l.match(/ad-learn: \+(\d+) правил/)?.[1]).filter(Boolean);
  check("3 доклад детектора: logcat «ad-learn: +N» с хостами креатива/VAST",
    learned.length > 0 && plus.some((n) => Number(n) >= 1) &&
    learned.some((l) => l.includes(`127.0.0.1:${AD_PORT}`)),
    learned.map((l) => cut(l.trim(), 150)).join(" | ") || "logcat молчит");
  let status = null;
  for (let i = 0; i < 8; i++) {
    const r = await invoke(ui, "mobile_adblock_status", {});
    status = typeof r === "object" ? r : null;
    const learnedList = status?.lists?.find((l) => l.name === "duopulse-learned");
    if (learnedList?.rules >= 1) break;
    await sleep(1500);
  }
  const learnedList = status?.lists?.find((l) => l.name === "duopulse-learned");
  check("4 mobile_adblock_status: псевдо-список duopulse-learned rules≥1",
    learnedList?.rules >= 1 && learnedList.source === "learned:",
    learnedList ? `rules=${learnedList.rules} source=${learnedList.source}` : "списка нет");
  const learnedFile = adbSoft("shell", "run-as", PKG,
    "cat", "files/profile/filters/duopulse-learned.txt");
  check("5 learned-файл в профиле (run-as): правило ||127.0.0.1^",
    learnedFile.includes("||127.0.0.1^"), cut(learnedFile.split(/\r?\n/).filter(Boolean).join(" | "), 150));

  // ── фаза D: вторая навигация — выученное блокируется, контент жив ────────
  if (conn) conn.close();
  conn = await overlayConn();
  if (conn) { await conn.evalJs("location.reload()").catch(() => {}); conn.close(); }
  conn = null;
  await sleep(2500);
  const whyTap2 = await tapPlay();
  let st2 = null;
  for (let i = 0; i < 20 && !(st2 && st2.ctT > 0.3); i++) {
    await sleep(1000);
    conn = conn || await overlayConn();
    if (conn) st2 = await dp315(conn);
  }
  shot("blocked");
  check("6 вторая навигация: выученные хосты блокируются (0 новых хитов креатива/VAST)",
    !whyTap2 && !!st2 && st2.adErr === 1 && st2.vastErr === 1 &&
    hitsOf(hitKey(AD_PORT, "/f15.mp4")) === adHits0 &&
    hitsOf(hitKey(VAST_PORT, "/adstag/chain.xml")) === vastHits0,
    `${whyTap2} | ${JSON.stringify(st2)} | было: ad=${adHits0} vast=${vastHits0} → ${hitLine()}`);
  check("6а контент не задет: content.mp4 грузится и играет после новой навигации",
    !!st2 && st2.ctT > 0.3 && st2.ctErr === 0 &&
    hitsOf(hitKey(HTTP_PORT, "/content.mp4")) > contentHits0,
    `ctT=${st2?.ctT} ctErr=${st2?.ctErr} | хиты: ${hitLine()}`);

  // ── фаза E: рестарт приложения — правила пережили, движок из файла ──────
  const rulesBefore = learnedList?.rules ?? 0;
  await startApp(); // force-stop → am start → forward по новому pid
  const ui2 = await uiPage();
  let status2 = null;
  for (let i = 0; i < 8; i++) {
    status2 = await invoke(ui2, "mobile_adblock_status", {});
    const l = status2?.lists?.find((x) => x.name === "duopulse-learned");
    if (l?.rules >= 1) break;
    await sleep(1500);
  }
  const learnedAfterRestart = status2?.lists?.find((x) => x.name === "duopulse-learned");
  check("7 рестарт: duopulse-learned в статусе уцелел (rules≥1 из файла)",
    (learnedAfterRestart?.rules ?? 0) >= rulesBefore && rulesBefore >= 1,
    `rules=${learnedAfterRestart?.rules} (до рестарта ${rulesBefore})`);
  const adHits1 = hitsOf(hitKey(AD_PORT, "/f15.mp4"));
  const vastHits1 = hitsOf(hitKey(VAST_PORT, "/adstag/chain.xml"));
  await invoke(ui2, "mobile_web_open", { url: PAGE_URL });
  let hooked2 = false;
  for (let i = 0; i < 20 && !hooked2; i++) {
    await sleep(1000);
    conn = await overlayConn();
    if (conn) hooked2 = (await conn.evalJs("window.__dpAdLearn === true").catch(() => false)) === true;
  }
  await tapPlay();
  let st3 = null;
  for (let i = 0; i < 15 && !(st3 && st3.ctT > 0.3); i++) {
    await sleep(1000);
    conn = conn || await overlayConn();
    if (conn) st3 = await dp315(conn);
  }
  check("7а после рестарта: learned-движок режет креатив (0 новых хитов), контент жив",
    !!st3 && st3.ctT > 0.3 && st3.adErr === 1 &&
    hitsOf(hitKey(AD_PORT, "/f15.mp4")) === adHits1 &&
    hitsOf(hitKey(VAST_PORT, "/adstag/chain.xml")) === vastHits1,
    `${JSON.stringify(st3)} | было: ad=${adHits1} vast=${vastHits1} → ${hitLine()}`);

  // ── фаза F: инкогнито — доклады гасятся гейтом privateMode ───────────────
  await invoke(ui2, "mobile_web_close", {});
  await sleep(1200);
  adb("logcat", "-c");
  await invoke(ui2, "mobile_web_open", { url: PAGE_URL, incognito: true });
  let incState = null;
  let incHooked = false;
  for (let i = 0; i < 20 && !incHooked; i++) {
    await sleep(1000);
    conn = await overlayConn();
    if (conn) {
      incState = await dp315(conn);
      incHooked = incState !== null && (await conn.evalJs("window.__dpAdLearn === true").catch(() => false)) === true;
    }
  }
  shot("incognito");
  let whyInc = "контент не играет (без жеста докладов и нет)";
  if (incHooked) {
    const t = await tapPlay();
    let s = null;
    for (let i = 0; i < 15 && !(s && s.ctT > 0.3); i++) {
      await sleep(1000);
      conn = await overlayConn();
      if (conn) s = await dp315(conn);
    }
    whyInc = t || (s && s.ctT > 0.3 ? "" : "контент не играет");
    if (s && s.ctT > 0.3) {
      await sleep(3500); // тик детектора: content-доклад обязан был уйти
      const incLines = learnLines();
      check("8 инкогнито: пейлоад в документе, доклады гасятся гейтом (0 «ad-learn:» строк)",
        incLines.length === 0, `ctT=${s.ctT} | logcat: ${incLines.map((l) => cut(l, 100)).join(" | ") || "тишина"}`);
    } else {
      check("8 инкогнито: пейлоад в документе, доклады гасятся гейтом (0 «ad-learn:» строк)",
        false, `${whyInc} | ${JSON.stringify(s)}`);
    }
  } else {
    check("8 инкогнито: пейлоад в документе, доклады гасятся гейтом (0 «ad-learn:» строк)",
      false, "инкогнито-оверлей не поднялся");
  }

  // гигиена: инкогнито-оверлей закрыть — профильный режим вернётся сам
  await invoke(ui2, "mobile_web_close", {});
  if (conn) conn.close();
  ui2.close();
} catch (e) {
  results.push({ name: "смоук упал", ok: false, error: String(e.message || e) });
  console.log("✗ смоук упал:", e.message || e);
  process.exitCode = 1;
} finally {
  for (const s of servers) s.close();
  adbSoft("reverse", "--remove", `tcp:${AD_PORT}`);
  adbSoft("reverse", "--remove", `tcp:${VAST_PORT}`);
}
writeFileSync(OUT, JSON.stringify({ when: new Date().toISOString(), apk: APK.split("\\").pop(), hits, results }, null, 1));
console.log(`итог: ${results.filter((r) => r.ok).length}/${results.length} — ${OUT}`);
process.exit(results.length > 0 && results.every((r) => r.ok) ? 0 : 1);

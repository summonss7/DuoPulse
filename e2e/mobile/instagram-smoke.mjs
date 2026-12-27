// E2E-смоук INSTAGRAM БЕЗ ВХОДА в web-оверлее + строка закладок шапки (карточка
// duopulse-294, жалоба «ввожу строку https://www.instagram.com/share/Jpp_Q6tm8 —
// кроме просмотреть могу и скачать, сейчас даже просмотреть не могу, хочет чтоб
// я залогинился; чаще всего нужно в android-версии» и «меню закладок на
// страницах не такое, как на стартовой странице — сделай одинаковым»):
// debug-APK на эмуляторе (у релиза нет CDP-сокета webview_devtools_remote,
// порт 9223) + ЖИВОЙ Instagram.
//
// Фикс: публикация Instagram без сессии грузится страницей-ЭМБЕДОМ
// (/reel/<код>/embed/captioned/ — показывает ролик, автора и подпись без
// входа; MobileInstagram.kt): share-ссылку разворачивает oEmbed, переход
// изнутри Instagram эмбедом не заворачивается (цикл). Адрес файла лежит в
// <video src> эмбеда — пейлоад assets/duopulse/page-video.js находит его,
// «⬇» шапки появляется, пункт «⬇ Скачать видео» / тап «⬇» качает файл в
// Movies/DuoPulse (MobilePageVideo, пилюля хода внизу оверлея). Строка
// закладок шапки — зеркало чипов старта: long-press чипа открывает то же
// меню закладки (хук __duopulseBookmarkMenu).
//
// Проверки:
//   A) посторонний адрес не тронут: локальная страница стенда — как была;
//      ☆ страницы → чип строки закладок шапки (по названию);
//      long-press чипа (живой палец) → меню закладки старта: «Открыть в
//      новой вкладке», «Переименовать…», «Удалить закладку»; удалить — чип
//      ушёл после возврата на страницу;
//   B) share-ссылка из омнибокса → оверлей на ЭМБЕДЕ: адрес /embed/captioned/,
//      автор публикации в тексте, <video> с прямым адресом CDN;
//   C) logcat: instagram: share/… → oEmbed → эмбед;
//   D) пейлоад в документе: __duopulsePageVideo отдаёт {url,name} (адрес =
//      src <video>, имя с кодом публикации);
//   E) «⬇» шапки появился (uiautomator, content-desc «Скачать: аудио, видео
//      или субтитры»);
//   F) ⋮-меню: пункты «⬇ Скачать видео» и «↗ Открыть страницу Instagram»;
//   G) тап «⬇ Скачать видео» → файл в Movies/DuoPulse с кодом публикации,
//      > 1 МБ, сигнатура MP4 (ftyp); пилюля «⬇ Сохранено:»; logcat
//      page-video: сохранено;
//   H) «↗ Открыть страницу Instagram» → обычная страница (без /embed/ —
//      instaSkip, без цикла);
//   I) сессия Instagram (кука sessionid) → публикация грузится обычной
//      страницей; кука снята — снова эмбед (прямая ссылка извне).
// Запуск (эмулятор поднят): node e2e/mobile/instagram-smoke.mjs
// (env APK — debug-APK, по умолчанию новейший по времени из builds/
// duopulse_*_android_debug; DP294_SHARE — другая share-ссылка).
// Результат — e2e/mobile/instagram-smoke-last-run.json (gitignore,
// рантайм-артефакт). Скриншоты — %TEMP%/duopulse-294-*.png.
// ГРАБЛИ: adb без таймаута вешает стенд (зависший эмулятор — рестарт вручную,
// память duopulse-mobile-smoke-emulator-traps) — таймаут на каждый вызов;
// connect к мёртвой CDP-цели висит — таймаут; атрибуты <node> разбирать по
// каждому тегу (порядок нестабилен); нативные иконки шапки — класс
// android.view.View (DOM-кнопки старта — android.widget.Button).
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { readdirSync, writeFileSync, existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PKG = "dev.duopulse.mobile";
const PORT = Number(process.env.CDP_PORT || 9223);
// 8893 — вне Windows excluded-диапазонов (память duopulse-e2e-windows-excluded-ports)
const HTTP_PORT = Number(process.env.DP294_HTTP_PORT || 8893);
const SHARE = process.env.DP294_SHARE || "https://www.instagram.com/share/Jpp_Q6tm8";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36";
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const OUT = join(HERE, "instagram-smoke-last-run.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// свежий debug-APK из builds/ (новейший по ВРЕМЕНИ: в каталоге версии может
// лежать артефакт прошлой недели — грабля duopulse-218/237)
const APK = process.env.DP294_APK ||
  readdirSync(join(ROOT, "builds"))
    .filter((d) => /^duopulse_.+_android_debug$/.test(d))
    .flatMap((d) => readdirSync(join(ROOT, "builds", d))
      .filter((f) => f.endsWith(".apk"))
      .map((f) => join(ROOT, "builds", d, f)))
    .filter((f) => existsSync(f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
if (!APK || !existsSync(APK)) throw new Error("debug-APK не найден (builds/duopulse_*_android_debug)");
console.log("APK:", APK);

const SERIAL = process.env.ANDROID_SERIAL ||
  execFileSync("adb", ["devices"], { encoding: "utf8", timeout: 20000 })
    .split(/\r?\n/).slice(1).find((l) => l.trim().endsWith("device"))?.split("\t")[0].trim() || "";
if (!SERIAL) throw new Error("эмулятор не найден (adb devices)");
const adb = (...args) =>
  execFileSync("adb", ["-s", SERIAL, ...args], {
    // duopulse-346: полный logcat / дамп uiautomator переполняли буфер adb (ENOBUFS)
    maxBuffer: 64 * 1024 * 1024,
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 45000,
  });
const shot = (name) => {
  const p = join(tmpdir(), `duopulse-294-${name}.png`);
  // Buffer без encoding: utf8-строка портила бинарные байты PNG (память
  // duopulse-mobile-smoke-emulator-traps); exec-out не конвертит переводы строк
  writeFileSync(p, execFileSync("adb", ["-s", SERIAL, "exec-out", "screencap", "-p"], { timeout: 30000 }));
  console.log(`скриншот: ${p}`);
};

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

// --- публикация share-ссылки: тот же публичный oEmbed, что и MobileInstagram ---
const oe = await (
  await fetch(`https://www.instagram.com/api/v1/oembed/?url=${encodeURIComponent(SHARE)}`, {
    headers: { "User-Agent": UA },
    signal: AbortSignal.timeout(20000),
  })
).json();
const perma = /instagram\.com\/(p|reel|tv)\/([\w-]+)/.exec(oe.html || "");
if (!perma) throw new Error(`oEmbed не отдал permalink: ${JSON.stringify(oe).slice(0, 200)}`);
const KIND = perma[1];
const CODE = perma[2];
const AUTHOR = String(oe.author_name || "");
const POST = `https://www.instagram.com/${KIND}/${CODE}/`;
const EMBED = `${POST}embed/captioned/`;
console.log(`публикация: ${POST} (автор ${AUTHOR})`);

// --- локальный http-стенд: страница «не Instagram» (регресс) ------------------
const PAGE = `<!doctype html><meta charset="utf-8"><title>dp294</title>
<body><h1>DuoPulse instagram smoke</h1><p id="p">stand</p></body>`;
const server = createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE);
});
await new Promise((r) => server.listen(HTTP_PORT, "127.0.0.1", r));
const STAND = `http://10.0.2.2:${HTTP_PORT}/`;
const uniq = () => Math.random().toString(36).slice(2, 8);

// --- CDP ----------------------------------------------------------------------
const forwardCdp = () => {
  const p = adb("shell", "pidof", PKG).trim();
  adb("forward", `tcp:${PORT}`, `localabstract:webview_devtools_remote_${p}`);
};
const targets = async () => {
  try {
    const r = await fetch(`http://localhost:${PORT}/json`, { signal: AbortSignal.timeout(4000) });
    return (await r.json()).filter((t) => t.type === "page");
  } catch {
    return [];
  }
};

async function connect(t) {
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    // мёртвая цель прошлого WebView: ни onopen, ни onerror — только таймаут
    const timer = setTimeout(() => {
      try { ws.close(); } catch { /* уже закрыт */ }
      rej(new Error("connect timeout"));
    }, 2500);
    ws.onopen = () => { clearTimeout(timer); res(); };
    ws.onerror = () => { clearTimeout(timer); rej(new Error("connect error")); };
  });
  let i = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
  };
  const evalJs = (expr) => new Promise((res, rej) => {
    const id = ++i;
    const timer = setTimeout(() => { pending.delete(id); rej(new Error("eval timeout")); }, 8000);
    pending.set(id, (m) => {
      clearTimeout(timer);
      m.error ? rej(new Error(m.error.message)) : res(m.result.result.value);
    });
    ws.send(JSON.stringify({
      id, method: "Runtime.evaluate",
      params: { expression: expr, returnByValue: true, awaitPromise: true },
    }));
  });
  const invoke = (cmd, args) =>
    evalJs(`window.__TAURI__.core.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
  return { url: t.url, evalJs, invoke, close: () => ws.close() };
}

/** Живая страница оверлея, удовлетворяющая предикату адреса (мёртвые цели
 *  висят в /json вечно — опрос коннектом с таймаутом). */
async function overlayPage(pred, ms = 20000) {
  for (let a = 0; a < ms / 500; a++) {
    for (const t of await targets()) {
      const c = await connect(t).catch(() => null);
      if (!c) continue;
      const href = await c.evalJs("location.href").catch(() => "");
      if (href && pred(href)) return c;
      c.close();
    }
    await sleep(500);
  }
  return null;
}

/** UI-webview DuoPulse (DOM-предикат: хук инкогнито есть только в ветке). */
async function uiPage() {
  for (let a = 0; a < 30; a++) {
    for (const t of await targets()) {
      const c = await connect(t).catch(() => null);
      if (!c) continue;
      const ok = await c.evalJs("typeof window.__duopulseTogglePrivate").catch(() => "");
      if (ok === "function") return c;
      c.close();
    }
    await sleep(500);
  }
  throw new Error("UI-webview мобильной ветки не найден");
}

/** Ввод адреса в omnibox старта + Enter — полный UI-путь navigate → open. */
const omniboxGo = (ui, url) =>
  ui.evalJs(`(function(){
    var ob = document.getElementById("mOmnibox");
    ob.value = ${JSON.stringify(url)};
    ob.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    return true;
  })()`);

// --- uiautomator ---------------------------------------------------------------
/** Узлы экрана: атрибуты каждого <node> разбираем отдельно (порядок
 *  нестабилен); bounds — физические пиксели. */
const uiDump = () => {
  const dumpPath = `/sdcard/window_dump_${process.pid}.xml`;
  adb("shell", "uiautomator", "dump", dumpPath);
  const xml = adb("exec-out", "cat", dumpPath);
  return [...xml.matchAll(/<node\b([^>]*)>/g)].map((m) => {
    const a = {};
    for (const x of m[1].matchAll(/([\w-]+)="([^"]*)"/g)) a[x[1]] = x[2];
    const b = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(a.bounds || "") || [0, 0, 0, 0, 0];
    return {
      text: a.text || "",
      desc: a["content-desc"] || "",
      cls: a.class || "",
      clickable: a.clickable === "true",
      x1: +b[1], y1: +b[2], x2: +b[3], y2: +b[4],
    };
  });
};
const center = (n) => [Math.round((n.x1 + n.x2) / 2), Math.round((n.y1 + n.y2) / 2)];

/** Тап по узлу (предикат; при нескольких — clickable), с повторами дампа. */
async function uiTap(pred, label, tries = 6) {
  for (let i = 0; i < tries; i++) {
    const hits = uiDump().filter(pred);
    const hit = hits.find((n) => n.clickable) ?? hits[0];
    if (hit) {
      const [x, y] = center(hit);
      adb("shell", "input", "tap", String(x), String(y));
      console.log(`  тап «${label}» @${x},${y}`);
      return true;
    }
    await sleep(700);
  }
  console.log(`  узел «${label}» не найден в dump`);
  return false;
}

const logcat = () => adb("logcat", "-d");
/** Ждать строку logcat (наш тег DuoPulseWeb), с потолком. */
async function waitLog(needle, ms) {
  for (let a = 0; a < ms / 1000; a++) {
    if (logcat().includes(needle)) return true;
    await sleep(1000);
  }
  return false;
}

/** Снимок страницы оверлея: адрес, текст, видео-элемент. */
const STATE = `JSON.stringify({
  href: location.href,
  text: ((document.body && document.body.innerText) || "").replace(/\\s+/g, " ").slice(0, 600),
  video: (function () {
    var v = document.querySelector("video");
    return v ? { src: v.currentSrc || v.src || "", w: v.videoWidth, h: v.videoHeight } : null;
  })(),
})`;

// --- прогон -------------------------------------------------------------------
let exit = 0;
let ui = null;
let savedName = "";
try {
  adb("shell", "am", "force-stop", PKG);
  await sleep(800);
  adb("install", "-r", APK);
  adb("shell", "am", "force-stop", PKG);
  adb("shell", "logcat", "-c"); // чистый буфер: строки instagram/page-video — наши
  await sleep(500);
  adb("shell", "am", "start", "-n", `${PKG}/dev.duopulse.mobile.MainActivity`);
  await sleep(2500); // окно и webview поднимаются не мгновенно
  forwardCdp();
  ui = await uiPage();
  console.log("UI-webview:", ui.url);

  // ── A: посторонняя страница не тронута + строка закладок шапки ───────────
  const r1 = uniq();
  omniboxGo(ui, `${STAND}?r=${r1}`);
  let ov = await overlayPage((h) => h.includes(`r=${r1}`), 15000);
  check("A1 посторонний адрес открыт как есть (локальная страница стенда)", !!ov);
  if (!ov) throw new Error("локальная страница не открылась");
  await sleep(1500);
  const st1 = JSON.parse(await ov.evalJs(STATE));
  check("A2 адрес страницы не переписан (не Instagram — без заворота)", st1.href === `${STAND}?r=${r1}`, st1.href);
  ov.close();

  // ☆ шапки → закладка → чип строки закладок (название = title страницы dp294)
  const starred = await uiTap((n) => n.desc === "В избранное" && n.cls === "android.view.View", "☆ (В избранное)");
  check("A3 ☆ шапки нажата (звёздочка нативной шапки)", starred);
  // duopulse-307: ☆ спрашивает раздел (нижний лист, как на Windows) —
  // закладка дефолтной группы даёт чип строки шапки
  const picked = await uiTap((n) => n.text === "Избранное (по умолчанию)", "Избранное (по умолчанию)");
  check("A3b шит раздела открыт, выбрана группа по умолчанию", picked);
  await sleep(1500);
  let nodes = uiDump();
  const chipNode = (nodes) => nodes.find((n) => n.text === "dp294" && n.cls === "android.widget.TextView");
  const chip1 = chipNode(nodes);
  check("A4 чип закладки появился в строке шапки (текст чипа читается нативно)", !!chip1);
  if (chip1) {
    shot("bmbar-chip");
    const [cx, cy] = center(chipNode(uiDump()) ?? chip1);
    // живое долгое нажатие (как палец): та же точка, 700 мс
    adb("shell", "input", "swipe", String(cx), String(cy), String(cx), String(cy), "700");
    await sleep(1500);
    nodes = uiDump();
    const labels = ["Открыть в новой вкладке", "Переименовать…", "Удалить закладку"];
    const seen = labels.filter((l) => nodes.some((n) => n.text === l));
    check(
      "A5 long-press чипа → меню закладки старта (открыть/переименовать/удалить)",
      seen.length === labels.length,
      seen.join(" | "),
    );
    shot("bmbar-menu");
    const removed = await uiTap((n) => n.text === "Удалить закладку", "Удалить закладку");
    check("A6 «Удалить закладку» нажата (лист меню)", removed);
    await sleep(1200);
    adb("shell", "input", "keyevent", "4"); // «назад» → оверлей (строка перечитывается)
    await sleep(1800);
    nodes = uiDump();
    check(
      "A7 после удаления и возврата на страницу чипа в строке нет",
      !!uiDump().find((n) => n.desc === "Меню" && n.cls === "android.view.View") && !chipNode(nodes),
    );
  }

  // ── B: share-ссылка из омнибокса → эмбед ──────────────────────────────────
  omniboxGo(ui, SHARE);
  ov = await overlayPage((h) => h.startsWith(EMBED), 30000);
  check("B1 share-ссылка из омнибокса → оверлей на странице-ЭМБЕДЕ (/embed/captioned/)", !!ov);
  if (!ov) throw new Error("эмбед не открылся");
  let st = null;
  for (let a = 0; a < 40; a++) {
    st = JSON.parse(await ov.evalJs(STATE).catch(() => '{"href":"","text":"","video":null}'));
    if (st.video && /^https:\/\/[^/]*cdninstagram\.com\//.test(st.video.src) && st.text.includes(AUTHOR)) break;
    await sleep(700);
  }
  check("B2 публикация показана без входа (автор в тексте страницы)", st.text.includes(AUTHOR), st.text.slice(0, 160));
  check(
    "B3 <video> эмбеда несёт прямой адрес файла CDN",
    !!st.video && /^https:\/\/[^/]*cdninstagram\.com\/.*\.mp4/.test(st.video.src),
    st.video ? st.video.src.slice(0, 90) : "видео нет",
  );
  shot("embed");
  check(
    "C logcat: share → oEmbed → эмбед (instagram: share/…)",
    logcat().includes("instagram: share/") && logcat().includes(`instagram: share → https://www.instagram.com/`),
  );

  // ── D: пейлоад адреса видео ─────────────────────────────────────────────
  const info = JSON.parse(await ov.evalJs("(window.__duopulsePageVideo && window.__duopulsePageVideo()) || '{}'"));
  check(
    "D пейлоад: __duopulsePageVideo отдаёт адрес = src <video>, имя «автор код»",
    info.url === st.video?.src && String(info.name || "") === `${AUTHOR} ${CODE}`,
    `${String(info.name)} · ${String(info.url || "").slice(0, 60)}`,
  );

  // ── E: «⬇» шапки ────────────────────────────────────────────────────────
  await sleep(1500);
  nodes = uiDump();
  check(
    "E «⬇» шапки появился при видео страницы (content-desc «Скачать: аудио, видео или субтитры»)",
    nodes.some((n) => n.desc === "Скачать: аудио, видео или субтитры"),
  );

  // ── F: ⋮-меню ───────────────────────────────────────────────────────────
  const menuOk = await uiTap((n) => n.desc === "Меню" && n.cls === "android.view.View", "⋮ (Меню)");
  check("F1 нативное «⋮»-меню открыто", menuOk);
  await sleep(600);
  nodes = uiDump();
  const hasItem = (s) => nodes.some((n) => n.text.includes(s) || n.desc.includes(s));
  check("F2 ⋮-меню: пункт «⬇ Скачать видео»", hasItem("Скачать видео"));
  check("F3 ⋮-меню: пункт «↗ Открыть страницу Instagram» (выход из эмбеда)", hasItem("Открыть страницу Instagram"));
  shot("menu");

  // ── G: скачать ──────────────────────────────────────────────────────────
  const tapped = await uiTap((n) => n.text.includes("Скачать видео"), "⬇ Скачать видео");
  check("G1 тап пункта «⬇ Скачать видео» (uiautomator)", tapped);
  const saved = tapped ? await waitLog("page-video: сохранено", 150000) : false;
  check("G2 загрузка дошла (logcat page-video: сохранено)", saved,
    (logcat().split(/\r?\n/).filter((l) => l.includes("page-video:")).pop() || "").slice(0, 160));
  await sleep(400);
  nodes = uiDump();
  check(
    "G3 пилюля исхода внизу оверлея («⬇ Сохранено: …»)",
    nodes.some((n) => n.text.includes("Сохранено:")),
    (nodes.find((n) => n.text.startsWith("⬇"))?.text || "").slice(0, 120),
  );
  shot("saved");
  // файл в Movies/DuoPulse: размер и сигнатура MP4 (каталога нет — не падать)
  let ls = "";
  try { ls = adb("shell", "ls", "-l", "/sdcard/Movies/DuoPulse/"); } catch { /* каталога ещё нет */ }
  const row = ls.split(/\r?\n/).map((l) => /^\S+\s+\S+\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+(.+)$/.exec(l))
    .find((m) => m && m[2].includes(CODE));
  const size = row ? Number(row[1]) : 0;
  savedName = row ? row[2].trim() : "";
  check("G4 файл с кодом публикации в Movies/DuoPulse, больше 1 МБ", !!row && size > 1024 * 1024, row ? `${savedName} · ${size} Б` : "файла нет");
  if (row) {
    const head = execFileSync("adb", ["-s", SERIAL, "exec-out", `head -c 12 '${"/sdcard/Movies/DuoPulse/" + savedName}'`], { timeout: 20000 });
    check("G5 сигнатура MP4 (ftyp) — файл целиком, не страница ошибки", head.includes("ftyp"), head.toString("latin1").replace(/[^\x20-\x7e]/g, "."));
  } else {
    check("G5 сигнатура MP4 (ftyp) — файла нет", false);
  }

  // ── H: выход из эмбеда пунктом меню ──────────────────────────────────────
  // («назад» не жмём: на странице это история — уводит с эмбеда)
  const menuOk2 = await uiTap((n) => n.desc === "Меню" && n.cls === "android.view.View", "⋮ (Меню)");
  const full = menuOk2 ? await uiTap((n) => n.text.includes("Открыть страницу Instagram"), "↗ Открыть страницу Instagram") : false;
  check("H1 тап пункта «↗ Открыть страницу Instagram»", full);
  if (full) {
    const plain = await overlayPage((h) => h.startsWith(POST) && !h.includes("/embed/"), 20000);
    check("H2 открылась обычная страница публикации (без /embed/ — instaSkip, без цикла)", !!plain);
    plain?.close();
    shot("full-page");
  }

  // ── I: сессия Instagram → обычная страница ───────────────────────────────
  const cur = await overlayPage((h) => h.includes("instagram.com/"), 10000);
  if (cur) {
    await cur.evalJs(`document.cookie = "sessionid=1; path=/; secure"; 1`);
    cur.close();
  }
  omniboxGo(ui, POST);
  const logged = await overlayPage((h) => h.startsWith(POST) && !h.includes("/embed/"), 20000);
  check("I1 с кукой sessionid публикация грузится обычной страницей (не эмбедом)", !!logged);
  logged?.close();
  const cur2 = await overlayPage((h) => h.includes("instagram.com/"), 10000);
  if (cur2) {
    await cur2.evalJs(`document.cookie = "sessionid=; path=/; max-age=0; secure"; 1`);
    cur2.close();
  }
  omniboxGo(ui, POST);
  const anon = await overlayPage((h) => h.startsWith(EMBED), 25000);
  check("I2 кука снята — прямая ссылка публикации извне снова ведёт в эмбед", !!anon);
  anon?.close();

  // ── чистота ─────────────────────────────────────────────────────────────
  const crashes = logcat().split(/\r?\n/).filter((l) => /FATAL EXCEPTION|AndroidRuntime: Process: dev\.duopulse/.test(l));
  check("logcat без крахов (FATAL EXCEPTION нет)", crashes.length === 0, crashes[0] || "");
} catch (e) {
  check("прогон доведён до конца", false, String(e && e.message ? e.message : e));
  exit = 1;
} finally {
  if (savedName) {
    try { adb("shell", "rm", "-f", `'/sdcard/Movies/DuoPulse/${savedName}'`); } catch { /* уберёт руками */ }
  }
  server.close();
  adb("shell", "am", "force-stop", PKG);
  const pass = results.filter((r) => r.ok).length;
  writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), apk: APK, share: SHARE, post: POST, pass, total: results.length, results }, null, 2));
  console.log(`\n${pass}/${results.length} PASS`);
  process.exit(exit || (pass === results.length ? 0 : 1));
}

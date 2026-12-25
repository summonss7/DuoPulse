// e2e/mobile/canvas-default-smoke.mjs — стенд ХОЛСТА СТРАНИЦЫ ПО УМОЛЧАНИЮ
// мобильной ветки (карточка duopulse-323, жалоба Артёма «на некоторых сайтах
// дизайн открывается не так, как он реально предусмотрен: цвета такие, что
// ничего не видно, шрифт сливается с фоном; в Chrome эти же сайты нормальные»,
// пример — notino.ua).
//
// Диагноз карточки: WebView оверлея непрозрачно тёмный (duopulse-202 — без
// белой вспышки до первой отрисовки сайта: wv.setBackgroundColor("#0a0e17")),
// и Chromium этим цветом рисует ХОЛСТ страницы, если сайт не задал фон
// <html>/<body> (LocalFrameView::base_background_color_). Сайты, полагающиеся
// на холст браузера (в Chrome белый), стояли тёмным текстом на тёмном; у notino
// фона нет ни в разметке, ни в CSS — воспроизведено на релизе 2.0.16 (та же
// картина у страницы проверки Cloudflare).
//
// Фикс — document-start пейлоад assets/duopulse/canvas-default.js (регистрирует
// MobileWebHelper.installCanvasDefault): пока сайт не задал фон, холст рисует
// скрипт цветом Chromium по умолчанию (#fff / #121212 по схеме корня) — одним
// правилом html в cascade-слое; как только сайт задаёт фон — правило снято.
//
// Стенд: debug-APK (стенд ставит сам — релиз подписан другим ключом) + CDP 9223
// + локальный http-стенд (10.0.2.2:8966). Цвет холста читается ПИКСЕЛЯМИ
// screencap (сырой PNG декодируется здесь же: zlib + unfilter) в области
// WebView оверлея (границы — последний android.webkit.WebView в дампе
// uiautomator) — проверяется то, что видит пользователь, а не CSSOM.
// Системная схема эмулятора — светлая.
//
// Проверки:
//   1) пейлоад в документе: window.__dpCanvasDefault, constructed-лист принят;
//   2) сайт БЕЗ фона — холст БЕЛЫЙ (как в Chrome), текст читаем (чёрные пиксели
//      текста на белом);
//   3) фон задан только <body> — подложка снята, цвет <body> на весь холст
//      (распространение фона <body> работает, как в браузере);
//   4) тёмный сайт (html{background}) — свой цвет, подложки нет;
//   5) <meta name="color-scheme" content="dark"> без фона — холст #121212
//      (ColorAdjustBackgroundColor Chromium);
//   6) поздний фон (сайт дописывает <style> после load) — подложка снята;
//   7) iframe без фона — прозрачен поверх холста родителя (не побелён);
//   8) до первой отрисовки — тёмная подложка без белой вспышки (duopulse-202):
//      медленный ответ стенда, кадр снимается во время загрузки, затем — белый
//      холст загрузившейся страницы без фона;
//   9) about:blank (пустая вкладка) — подложка приложения, не белая;
//  10) logcat: маркер DPCANVAS, крахов нет.
//
// Запуск (эмулятор поднят): node e2e/mobile/canvas-default-smoke.mjs
// Переопределения: CDP_PORT (9223), ANDROID_SERIAL, APK (путь к debug-APK; по
// умолчанию — новейшая версия в builds/duopulse_<в>_android_debug/), DP323_HTTP_PORT.
// Результат — e2e/mobile/canvas-default-smoke-last-run.json (gitignore,
// рантайм-артефакт). Скриншоты — %TEMP%/duopulse-323-*.png.
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { writeFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const PKG = "dev.duopulse.mobile";
const PORT = Number(process.env.CDP_PORT || 9223);
// 8966 — вне Windows excluded-диапазонов (память duopulse-e2e-windows-excluded-ports)
const HTTP_PORT = Number(process.env.DP323_HTTP_PORT || 8966);
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "canvas-default-smoke-last-run.json");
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
if (!APK) throw new Error("debug-APK не найден в builds/duopulse_<в>_android_debug/ (env APK)");

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok, ...(extra ? { extra } : {}) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};
const waitFor = async (fn, ms, stepMs = 400) => {
  for (let end = Date.now() + ms; Date.now() < end; ) {
    let v;
    try { v = await fn(); } catch { v = null; }
    if (v) return v;
    await sleep(stepMs);
  }
  return null;
};

// --- экран: сырой PNG → пиксели ------------------------------------------------
/** Декод screencap PNG (8 бит, RGB/RGBA, без interlace): IDAT → inflate →
 *  unfilter. Возвращает {w, h, bpp, px}. */
function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("screencap: не PNG");
  let w = 0, h = 0, bpp = 4;
  const idat = [];
  for (let o = 8; o + 12 <= buf.length; ) {
    const len = buf.readUInt32BE(o);
    const type = buf.toString("latin1", o + 4, o + 8);
    const data = buf.subarray(o + 8, o + 8 + len);
    if (type === "IHDR") {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      if (data[8] !== 8 || data[12] !== 0) throw new Error(`PNG: depth=${data[8]} interlace=${data[12]}`);
      bpp = data[9] === 6 ? 4 : data[9] === 2 ? 3 : data[9] === 4 ? 2 : 1;
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    o += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const px = new Uint8Array(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const cur = px.subarray(y * stride, (y + 1) * stride);
    const prev = y ? px.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev ? prev[i] : 0;
      const c = i >= bpp && prev ? prev[i - bpp] : 0;
      let v = raw[src + i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[i] = v & 255;
    }
  }
  return { w, h, bpp, px };
}
const rgbAt = (img, x, y) => {
  const o = (y * img.w + x) * img.bpp;
  return [img.px[o], img.px[o + 1], img.px[o + 2]];
};
const hex = (c) => "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
const near = (c, t, tol = 6) => c.every((v, i) => Math.abs(v - t[i]) <= tol);
const allNear = (cs, t) => cs.every((c) => near(c, t));
const BLACKISH = (c) => c[0] < 48 && c[1] < 48 && c[2] < 48;

const shot = (name) => {
  dismissSystemDialogs();
  const p = join(tmpdir(), `duopulse-323-${name}.png`);
  // Buffer без encoding: utf8-строка портила бинарные байты PNG (память
  // duopulse-mobile-smoke-emulator-traps); exec-out не конвертит переводы строк
  const buf = execFileSync("adb", ["-s", SERIAL, "exec-out", "screencap", "-p"],
    { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
  writeFileSync(p, buf);
  console.log(`скриншот: ${p}`);
  return decodePng(buf);
};
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Системные диалоги поверх приложения («… keeps stopping», «… isn't
 *  responding» — на свежем AVD падает по кругу системный Bluetooth, холодный
 *  старт debug-APK даёт ANR) затемняют экран и прячут WebView от uiautomator:
 *  закрываем кнопкой, иначе пиксели читаются «в тени». */
const dismissSystemDialogs = () => {
  for (let a = 0; a < 2; a++) {
    adbSoft("shell", "uiautomator", "dump", "/sdcard/dp323.xml");
    const dump = adbSoft("shell", "cat", "/sdcard/dp323.xml");
    if (!/keeps stopping|isn't responding|не отвечает/i.test(dump)) return;
    const node = [...dump.matchAll(/<node[^>]*>/g)].map((n) => n[0])
      .find((s) => /text="(Close app|Wait|Закрыть|Подождать|Ожидать|Ждать)"/.test(s));
    const q = node && node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!q) return;
    const [, x1, y1, x2, y2] = q.map(Number);
    adbSoft("shell", "input", "tap", String((x1 + x2) >> 1), String((y1 + y2) >> 1));
    console.log("  (закрыт системный диалог поверх приложения)");
    sleepSync(600);
  }
};

/** Границы WebView оверлея — последний android.webkit.WebView в дампе (под ним
 *  UI-webview старта; память duopulse-mobile-smoke-emulator-traps). */
const webviewBounds = () => {
  dismissSystemDialogs();
  adbSoft("shell", "uiautomator", "dump", "/sdcard/dp323.xml");
  const dump = adbSoft("shell", "cat", "/sdcard/dp323.xml");
  let m = null;
  for (const n of dump.matchAll(/<node[^>]*class="android\.webkit\.WebView"[^>]*>/g)) {
    m = n[0].match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
  }
  return m ? m.slice(1).map(Number) : null;
};
/** Запасной путь — геометрия из самой страницы: WebView во всю ширину экрана,
 *  снизу доверху до шапки оверлея (screen.height − innerHeight). */
const boundsViaJs = (ov) => ov.evalJs(`(function () {
  var d = window.devicePixelRatio;
  var top = Math.round((screen.height - innerHeight) * d);
  return [0, top, Math.round(screen.width * d), top + Math.round(innerHeight * d)];
})()`);

// --- локальный http-стенд -------------------------------------------------------
const page = (title, body) => `<!doctype html><meta charset="utf-8"><title>${title}</title>${body}`;
const HEAD = `<style>body{margin:0;font:28px system-ui}</style>`;
const TEXT = `<div style="padding:20px 28px;color:#000">DuoPulse 323 — текст страницы без фона</div>`;
const PAGES = {
  // сайт без фона: ни html, ни body не задают — холст даёт браузер
  bare: page("dp323-bare", `${HEAD}<body>${TEXT}</body>`),
  // фон задан только <body>: распространяется на холст, подложка снята
  body: page("dp323-body", `<style>body{margin:0;background:#f0e68c;font:28px system-ui}</style><body>${TEXT}</body>`),
  // тёмный сайт: свой фон на <html>
  dark: page("dp323-dark", `<style>html{background:#101820}body{margin:0;color:#eee;font:28px system-ui}</style><body><div style="padding:20px 28px">DuoPulse 323 — тёмный сайт</div></body>`),
  // тёмная схема корня без фона: холст Chromium #121212
  scheme: page("dp323-scheme", `<meta name="color-scheme" content="dark"><style>body{margin:0;color:#eee;font:28px system-ui}</style><body><div style="padding:20px 28px">DuoPulse 323 — color-scheme dark</div></body>`),
  // поздний фон: через 4000 мс после load сайт дописывает <style> в head
  // (кадр «до» снимается с дампом на закрытие системных диалогов — запас по времени)
  late: page("dp323-late", `${HEAD}<body>${TEXT}</body><script>
window.addEventListener("load", function () {
  setTimeout(function () {
    var s = document.createElement("style");
    s.textContent = "html{background:#e0ffe0}";
    document.head.appendChild(s);
  }, 4000);
});
</script>`),
  // родитель с фоном + iframe без фона: фрейм прозрачен, зелёный виден
  iframe: page("dp323-iframe", `<style>html{background:#00c853}body{margin:0;font:28px system-ui}
iframe{display:block;width:100%;height:40vh;border:0}</style><body><div style="padding:20px 28px;color:#fff">DuoPulse 323 — родитель</div><iframe src="/frame"></iframe></body>`),
  frame: page("dp323-frame", `${HEAD}<body>${TEXT}</body>`),
};
const SLOW_MS = 7000;
const server = createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  if (path === "/slow") {
    // первая отрисовка не раньше ответа: кадр во время загрузки — подложка
    setTimeout(() => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGES.bare), SLOW_MS);
    return;
  }
  const key = path.slice(1);
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGES[key] || PAGES.bare);
});
await new Promise((r) => server.listen(HTTP_PORT, "127.0.0.1", r));
const STAND = `http://10.0.2.2:${HTTP_PORT}`;
const uniq = () => Math.random().toString(36).slice(2, 8);

// --- CDP ----------------------------------------------------------------------
const forwardCdp = () => {
  const p = adb("shell", "pidof", PKG).trim();
  adb("forward", `tcp:${PORT}`, `localabstract:webview_devtools_remote_${p}`);
};
const targets = async () => {
  try {
    return (await (await fetch(`http://localhost:${PORT}/json`)).json()).filter((t) => t.type === "page");
  } catch {
    return []; // сокет devtools поднимается позже приложения (безопасный опрос)
  }
};
async function connect(t) {
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error("cdp connect"));
    // мёртвая цель не отвечает ни onopen, ни onerror (грабля 290)
    setTimeout(() => rej(new Error("cdp connect timeout")), 4000);
  });
  const pending = new Map();
  let i = 0;
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
  };
  const evalJs = (expr) => new Promise((res, rej) => {
    const id = ++i;
    const timer = setTimeout(() => {
      pending.delete(id);
      rej(new Error("cdp eval timeout"));
    }, 15000);
    pending.set(id, (m) => {
      clearTimeout(timer);
      if (m.error) rej(new Error(m.error.message));
      else res(m.result.result.value);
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

/** UI-webview DuoPulse (DOM-предикат: хук инкогнито есть только в ветке). */
async function uiPage() {
  for (let a = 0; a < 60; a++) {
    if (a % 5 === 4) dismissSystemDialogs(); // холодный старт debug-сборки → ANR-диалог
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

/** Живая CDP-цель страницы стенда с данным ?r= (мёртвые цели прошлого открытия
 *  висят в /json — отсекаются пробой коннекта и заголовком). */
async function overlayPage(r, title, ms = 20000) {
  for (let a = 0; a < ms / 500; a++) {
    for (const t of await targets()) {
      if (!t.url.includes(`r=${r}`)) continue;
      const c = await connect(t).catch(() => null);
      if (!c) continue;
      const got = await c.evalJs("document.title").catch(() => "");
      if (got === title) return c;
      c.close();
    }
    await sleep(500);
  }
  return null;
}

/** Цвета холста: точки по правому краю области WebView (текст — слева) —
 *  вверху, в середине, над системной панелью навигации (полоса ~50 css px). */
const canvasColors = (img, b) => {
  const x = Math.min(b[2], img.w) - 40;
  const ys = [b[1] + 30, Math.round((b[1] + b[3]) / 2), Math.min(b[3], img.h) - 150];
  return ys.map((y) => rgbAt(img, x, Math.max(0, Math.min(img.h - 1, y))));
};
const diagOf = (ov) => ov.evalJs("window.__dpCanvasDefault || null");

// --- прогон -------------------------------------------------------------------
let exit = 0;
let ui = null;
try {
  adb("shell", "am", "force-stop", PKG);
  await sleep(600);
  // debug-APK: релиз подписан другим ключом — обновление падает, ставим начисто
  // (DP323_NO_INSTALL=1 — повторный прогон на уже стоящей сборке)
  if (process.env.DP323_NO_INSTALL !== "1") {
    let out = adbSoft("install", "-r", "-d", APK);
    if (!/Success/.test(out)) {
      adbSoft("uninstall", PKG);
      out = adbSoft("install", APK);
    }
    if (!/Success/.test(out)) throw new Error(`debug-APK не встал: ${out.trim().split("\n").pop()}`);
  }
  /** Старт приложения до готовности UI-webview (проброс CDP — по живому pid). */
  const startApp = async () => {
    adb("shell", "am", "start", "-n", `${PKG}/dev.duopulse.mobile.MainActivity`);
    await waitFor(() => adbSoft("shell", "pidof", PKG).trim() !== "", 15000);
    await sleep(700);
    forwardCdp();
    await waitFor(async () => (await targets()).length > 0, 60000, 700);
    return uiPage();
  };
  // холодный старт после установки debug-сборки долог — основной поток занят
  // инициализацией неоптимизированной сборки, система показывает ANR-диалог;
  // прогреваем и ЧИСТИМ буферы logcat: ANR/краши смотрим у измеряемого запуска
  ui = await startApp();
  adb("shell", "am", "force-stop", PKG);
  await sleep(800);
  adb("shell", "logcat", "-c");
  adb("shell", "logcat", "-c", "-b", "events");
  ui = await startApp();
  console.log("UI-webview:", ui.url);

  const closeOverlay = async () => {
    await ui.invoke("mobile_web_close", {}).catch(() => null);
    await sleep(900);
  };
  /** Открыть страницу стенда, дождаться живой CDP-цели и load. */
  const openPage = async (path, title) => {
    const r = uniq();
    await ui.invoke("mobile_web_open", { url: `${STAND}/${path}?r=${r}`, incognito: false });
    const ov = await overlayPage(r, title);
    if (!ov) return null;
    await waitFor(() => ov.evalJs("document.readyState === 'complete'"), 15000);
    return ov;
  };

  // 1–2) сайт без фона
  const bare = await openPage("bare", "dp323-bare");
  check("сайт без фона: страница открылась в оверлее", !!bare);
  if (!bare) throw new Error("оверлей стенда не открылся");
  await sleep(1500); // шапка оверлея встала, анимации нет — дамп снимается с чистого
  let b = await waitFor(webviewBounds, 12000, 1500);
  const viaJs = !b;
  if (!b) b = await boundsViaJs(bare).catch(() => null);
  check("границы WebView оверлея найдены (uiautomator либо геометрия экрана из страницы)",
    Array.isArray(b) && b[2] > b[0] && b[3] > b[1] + 200, b ? `[${b}]${viaJs ? " (из страницы)" : ""}` : "");
  const diag = await diagOf(bare);
  check("пейлоад в документе: __dpCanvasDefault, холст рисуется (#ffffff)",
    !!diag && diag.painted === true && diag.color === "#ffffff", JSON.stringify(diag));
  const sheets = await bare.evalJs("document.adoptedStyleSheets.length");
  check("пейлоад в документе: constructed-лист принят (adoptedStyleSheets ≥ 1)", sheets >= 1, `sheets=${sheets}`);
  const imgBare = shot("bare");
  const csBare = canvasColors(imgBare, b);
  check("сайт без фона: холст БЕЛЫЙ (как в Chrome) — вверху/в середине/у низа области WebView",
    allNear(csBare, [255, 255, 255]), csBare.map(hex).join(" "));
  // текст читаем: тёмные пиксели в строках текста (слева, где текст)
  let dark = 0;
  for (let y = b[1] + 60; y < b[1] + 130; y += 4) {
    for (let x = b[0] + 80; x < b[0] + 900; x += 2) {
      if (BLACKISH(rgbAt(imgBare, x, y))) dark++;
    }
  }
  check("сайт без фона: текст читаем — чёрные пиксели текста на белом холсте", dark > 40, `тёмных пикселей=${dark}`);
  await closeOverlay();

  // 3) фон только <body>
  const body = await openPage("body", "dp323-body");
  check("фон только <body>: страница открылась в оверлее", !!body);
  if (body) {
    const d = await diagOf(body);
    check("фон только <body>: подложка снята (сайт рисует холст сам)", !!d && d.painted === false, JSON.stringify(d));
    const cs = canvasColors(shot("body"), b);
    check("фон только <body>: цвет <body> на весь холст (распространение фона, как в браузере)",
      allNear(cs, [0xf0, 0xe6, 0x8c]), cs.map(hex).join(" "));
  }
  await closeOverlay();

  // 4) тёмный сайт
  const darkPage = await openPage("dark", "dp323-dark");
  check("тёмный сайт: страница открылась в оверлее", !!darkPage);
  if (darkPage) {
    const d = await diagOf(darkPage);
    check("тёмный сайт: подложки нет (свой фон <html>)", !!d && d.painted === false, JSON.stringify(d));
    const cs = canvasColors(shot("dark"), b);
    check("тёмный сайт: свой фон #101820 на холсте", allNear(cs, [0x10, 0x18, 0x20]), cs.map(hex).join(" "));
  }
  await closeOverlay();

  // 5) тёмная схема корня без фона
  const scheme = await openPage("scheme", "dp323-scheme");
  check("color-scheme dark без фона: страница открылась в оверлее", !!scheme);
  if (scheme) {
    const d = await diagOf(scheme);
    check("color-scheme dark без фона: пейлоад рисует холст #121212",
      !!d && d.painted === true && d.color === "#121212", JSON.stringify(d));
    const cs = canvasColors(shot("scheme"), b);
    check("color-scheme dark без фона: холст #121212 (ColorAdjustBackgroundColor Chromium)",
      allNear(cs, [0x12, 0x12, 0x12]), cs.map(hex).join(" "));
  }
  await closeOverlay();

  // 6) поздний фон: сразу после load — белый холст, через 2,5 с — цвет сайта
  const late = await openPage("late", "dp323-late");
  check("поздний фон: страница открылась в оверлее", !!late);
  if (late) {
    const d0 = await diagOf(late);
    check("поздний фон: сразу после load подложка стоит (холст #ffffff по CDP)",
      !!d0 && d0.painted === true && d0.color === "#ffffff", JSON.stringify(d0));
    const before = canvasColors(shot("late-before"), b);
    check("поздний фон: до правки сайта холст белый", allNear(before, [255, 255, 255]), before.map(hex).join(" "));
    await sleep(5200);
    const d = await diagOf(late);
    check("поздний фон: <style> после load — подложка снята по мутации head", !!d && d.painted === false, JSON.stringify(d));
    const after = canvasColors(shot("late-after"), b);
    check("поздний фон: холст цвета сайта #e0ffe0", allNear(after, [0xe0, 0xff, 0xe0]), after.map(hex).join(" "));
  }
  await closeOverlay();

  // 7) iframe без фона поверх холста родителя
  const frame = await openPage("iframe", "dp323-iframe");
  check("iframe: страница-родитель открылась в оверлее", !!frame);
  if (frame) {
    const d = await diagOf(frame);
    check("iframe: у родителя свой фон — подложки нет", !!d && d.painted === false, JSON.stringify(d));
    await sleep(1200); // фрейм догружается
    const img = shot("iframe");
    const x = b[2] - 40;
    const top = rgbAt(img, x, b[1] + 30);
    const inFrame = rgbAt(img, x, Math.round(b[1] + (b[3] - b[1]) * 0.45));
    check("iframe: родитель — свой зелёный холст", near(top, [0x00, 0xc8, 0x53]), hex(top));
    check("iframe: фрейм без фона ПРОЗРАЧЕН — сквозь него холст родителя (не побелен)",
      near(inFrame, [0x00, 0xc8, 0x53]), `${hex(inFrame)} @45% высоты`);
  }
  await closeOverlay();

  // 8) подложка до первой отрисовки (duopulse-202): медленный ответ
  const r8 = uniq();
  await ui.invoke("mobile_web_open", { url: `${STAND}/slow?r=${r8}`, incognito: false });
  await sleep(1200); // ответ стенда — через 7 с: кадр во время загрузки
  const loading = canvasColors(shot("loading"), b);
  check("до первой отрисовки: тёмная подложка #0a0e17, без белой вспышки (duopulse-202)",
    allNear(loading, [0x0a, 0x0e, 0x17], 3), loading.map(hex).join(" "));
  const slow = await overlayPage(r8, "dp323-bare", SLOW_MS + 12000);
  check("медленная страница без фона: загрузилась", !!slow);
  if (slow) {
    await waitFor(() => slow.evalJs("document.readyState === 'complete'"), 10000);
    await sleep(500);
    const cs = canvasColors(shot("slow-loaded"), b);
    check("медленная страница без фона: после первой отрисовки — белый холст",
      allNear(cs, [255, 255, 255]), cs.map(hex).join(" "));
  }
  await closeOverlay();

  // 9) about:blank — пустая вкладка остаётся подложкой приложения
  const opened = await ui.invoke("mobile_web_open", { url: "about:blank", incognito: false }).catch((e) => `ERR:${e.message}`);
  await sleep(1500);
  await sleep(1500);
  if (b) { // раскладка оверлея та же, что у страниц стенда
    const cs = canvasColors(shot("blank"), b);
    check("about:blank (пустая вкладка): подложка приложения #0a0e17, не белая",
      allNear(cs, [0x0a, 0x0e, 0x17], 3), cs.map(hex).join(" "));
  } else {
    check("about:blank (пустая вкладка): подложка приложения #0a0e17, не белая", false,
      `оверлей не показан (mobile_web_open → ${String(opened).slice(0, 80)})`);
  }
  await closeOverlay();

  // 10) logcat
  const log = adb("shell", "logcat", "-d", "-s", "DuoPulseWeb", "AndroidRuntime:E");
  check("logcat: маркер DPCANVAS холста (#ffffff — сайт без фона)",
    log.includes("canvas-default: холст #ffffff"), "");
  check("logcat: крахов AndroidRuntime нет", !/FATAL EXCEPTION/.test(log), "");
  const events = adbSoft("shell", "logcat", "-d", "-b", "events");
  check("logcat: ANR приложения нет (am_anr)", !events.includes(`am_anr`) || !new RegExp(`am_anr[^\\n]*${PKG.replace(/\\./g, "\\.")}`).test(events), "");
} catch (e) {
  exit = 1;
  console.error("СМОУК ПАЛ:", e.message);
} finally {
  server.close();
  if (ui) await ui.invoke("mobile_web_close", {}).catch(() => null);
  writeFileSync(OUT, JSON.stringify({
    started: new Date().toISOString(),
    serial: SERIAL, apk: APK.replace(/^.*[\\/]builds[\\/]/, "builds/"), httpPort: HTTP_PORT,
    checks: results, allPassed: results.length > 0 && results.every((r) => r.ok),
  }, null, 2));
  const bad = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - bad}/${results.length} проверок прошло; результат: ${OUT}`);
  process.exit(exit || (bad ? 1 : 0));
}

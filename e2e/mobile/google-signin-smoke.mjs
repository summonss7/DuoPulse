// E2E-смоук GOOGLE-ВХОДА web-оверлея (карточки duopulse-279 и duopulse-285,
// жалобы «на мобильной версии не могу зайти в аккаунт» → после фикса 279 «ничего
// не поменялось»: интерстишл accounts.google.com «Couldn't sign you in — This
// browser or app may not be secure», /v3/signin/rejected?…&rrk=46).
// РЕШАЮЩАЯ ПРОВЕРКА — ШАГ EMAIL. Смоук 279 проверял лишь открытие формы
// identifier и давал «9/9 PASS» на сломанном коде: вердикт о клиенте Google
// выносит после ввода адреса (форма открывается и отклонённому клиенту).
// Стенд вводит НЕСУЩЕСТВУЮЩИЙ адрес: клиент принят — «Couldn't find this
// account» (PASS, дальше — шаг пароля);rejected — баг-сигнатура (FAIL);
// капча/«sorry» — репутация стенда (много прогонов с одного IP и устройства),
// инконклюзив, но не rejected.
// Диагноз 285 (бисекция на эмуляторе: настоящий Chrome того же устройства —
// эталон, CDP-подмены заголовков/хинтов — варианты; три исхода Google:
// вход / капча / rejected rrk=46):
//   1) в «расширенном» режиме (ДЕФОЛТ) страницы входа Google получали
//      десктопный профиль «Windows Chrome» (правка 247 «одна одежда кук») —
//      Google отклоняет его из Android WebView детерминированно при ЛЮБЫХ
//      client hints (7 вариантов метаданных — все rejected); мобильный
//      профиль проходит. Фикс: uaFor — логин-хосты Google всегда мобильные;
//   2) «почти Chrome» больше не проходит: Google сверяет хинты между собой и
//      с формой строки UA — GREASE-бренд свой у каждого мажора движка
//      (захардкоженная на 133 пара на WebView иной версии = несуществующий
//      Chrome → rejected; проверка A3), форма «reduced» UA (Android 10; K +
//      Chrome/M.0.0.0) обязана идти в паре с порядком брендов GREASE-первым,
//      architecture/bitness пустые как у Chrome Android, navigator.platform
//      «Linux armv81» (при реальном платформе WebView — капча).
// Фикс (MobileWebHelper): chromeMobileUa (reduced-строка), applyChromeIdentity
// из СИСТЕМНЫХ хинтов (getUserAgentMetadata до подмен: GREASE/версии движка,
// платформа/модель; меняется только имя «Android WebView» → «Google Chrome»),
// installChromePlatform (document-start: navigator.platform по активной
// строке UA документа), googleLoginHost всегда мобильный профиль.
// Заголовок X-Requested-With: <пакет> WebView шлёт всегда (allow-list API —
// no-op) — блокировкой он НЕ является (мобильный профиль проходит с ним),
// A1 информационная.
// Смоук: debug-APK (у релиза нет CDP-сокета, конвенция duopulse-144/165 —
// порт 9223), режимы yt_desktop2 false/true переключаются run-as-префом,
// живые accounts.google.com. /sorry = бот-блок IP стенда — инконклюзив.
// Запуск (эмулятор поднят): node e2e/mobile/google-signin-smoke.mjs
//   env APK=<путь> — свежий debug-артефакт (иначе новейший из gen-выходов).
// ГРАБЛИ: кнопка Next после ввода адреса живая не сразу — пауза 1,5 с и клик
// CDP Input (доверенный) по центру кнопки; getHighEntropyValues (прежний
// «getHighEntropyHints не экспонирован» — опечатка в имени метода); вердикт
// читается по URL (/signin/rejected, rrk) и тексту ошибки под полем.
// Результат — e2e/mobile/google-signin-smoke-last-run.json (gitignore,
// рантайм-артефакт). Скриншоты — %TEMP%/duopulse-279-*.png.
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const PKG = "dev.duopulse.mobile";
const PORT = Number(process.env.CDP_PORT || 9223);
// 8936 — вне Windows excluded-диапазонов (память duopulse-e2e-windows-excluded-ports)
const HTTP_PORT = Number(process.env.DP279_HTTP_PORT || 8936);
// несуществующие ящики (вердикт о КЛИЕНТЕ Google выносит до проверки пароля);
// на фазу — свой адрес: повтор того же адреса подряд — сам по себе повод для
// капчи, стенду нужен вердикт о клиенте, а не счётчик попыток входа
const EMAIL = { mobile: "dp285.nobody.a7f3a@gmail.com", desktop: "dp285.nobody.b9c1e@gmail.com" };
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "google-signin-smoke-last-run.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SERIAL = process.env.ANDROID_SERIAL ||
  execFileSync("adb", ["devices"], { encoding: "utf8" })
    .split(/\r?\n/).slice(1).find((l) => l.trim().endsWith("device"))?.split("\t")[0].trim() || "";
if (!SERIAL) throw new Error("эмулятор не найден (adb devices)");
const adb = (...args) =>
  execFileSync("adb", ["-s", SERIAL, ...args], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  });
const adbSoft = (...args) => { try { return adb(...args); } catch { return ""; } };
const shot = (name) => {
  const p = join(tmpdir(), `duopulse-279-${name}.png`);
  // exec-out без encoding: бинарные байты PNG портит utf8 (память duopulse-mobile-smoke-emulator-traps)
  writeFileSync(p, execFileSync("adb", ["-s", SERIAL, "exec-out", "screencap", "-p"]));
  console.log(`скриншот: ${p}`);
};

const results = [];
const check = (name, ok, extra = "", soft = false) => {
  results.push({ name, ok, soft, extra });
  console.log(`${ok ? (soft ? "SOFT " : "PASS") : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

// --- свежий debug-APK ---------------------------------------------------------
const newest = (dir, re) => readdirSync(dir)
  .filter((f) => re.test(f))
  .map((f) => { const p = join(dir, f); return { p, t: statSync(p).mtimeMs }; })
  .sort((a, b) => b.t - a.t)[0]?.p;
// новейший по времени из gen-выходов: в x86_64/debug может лежать артефакт
// прошлой недели (грабля устаревшего APK из builds/, duopulse-218/237)
const APK = process.env.APK || (() => {
  const base = join(HERE, "..", "..", "src-tauri", "gen", "android", "app", "build", "outputs", "apk");
  return [
    newest(join(base, "x86_64", "debug"), /app-x86_64-debug\.apk$/),
    newest(join(base, "universal", "debug"), /app-universal-debug\.apk$/),
  ].filter(Boolean).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
})();
if (!APK) throw new Error("debug-APK не найден (build/outputs или env APK)");
console.log(`APK: ${APK}`);
console.log("==> установка debug-APK (релиз подписан другим ключом)…");
adb("install", "-r", APK);

// --- echo-сервер: снимаем ЗАГОЛОВКИ проводов -----------------------------------
const hits = [];
const server = createServer((req, res) => {
  hits.push({ url: req.url, headers: req.headers });
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
    .end(`<!doctype html><meta charset=utf-8><title>dp279</title>dp279`);
});
await new Promise((r) => server.listen(HTTP_PORT, "127.0.0.1", r));
const ECHO = `http://10.0.2.2:${HTTP_PORT}/`;

// --- CDP ----------------------------------------------------------------------
const targets = async () => {
  try {
    return (await (await fetch(`http://localhost:${PORT}/json`)).json())
      .filter((t) => t.type === "page");
  } catch { return []; }
};
async function connect(t) {
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let i = 0; const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++i;
    pending.set(id, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJs = (expr) => send("Runtime.evaluate",
    { expression: expr, returnByValue: true, awaitPromise: true })
    .then((r) => r.result?.value);
  const invoke = (cmd, args) =>
    evalJs(`window.__TAURI__.core.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
  return { url: t.url, send, evalJs, invoke, close: () => ws.close() };
}
async function uiPage() {
  for (let a = 0; a < 60; a++) {
    for (const t of await targets()) {
      const c = await connect(t).catch(() => null);
      if (!c) continue;
      const ok = await c.evalJs("typeof window.__duopulseTogglePrivate").catch(() => "");
      if (ok === "function") return c;
      c.close();
    }
    await sleep(500);
  }
  throw new Error("UI-webview не найден (приложение не живо?)");
}
/** Цель оверлея с адресом под предикатом (мёртвые цели прошлых сессий
 *  отсеиваются пробой eval — коннект перебирает кандидатов). */
async function overlayBy(pred, ms = 30000) {
  for (let a = 0; a < ms / 500; a++) {
    for (const t of await targets()) {
      if (!pred(t)) continue;
      const c = await connect(t).catch(() => null);
      if (!c) continue;
      try { await c.evalJs("1"); return c; } catch { c.close(); }
    }
    await sleep(500);
  }
  throw new Error("оверлей-цель не найдена");
}

// --- запуск приложения с заданным режимом YouTube (yt_desktop2) ---------------
function startApp(ytDesktop) {
  adb("shell", "am", "force-stop", PKG);
  sleep(500);
  const xml = `<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map>\n    <boolean name="yt_desktop2" value="${ytDesktop}" />\n</map>\n`;
  const b64 = Buffer.from(xml).toString("base64");
  adb("shell", `run-as ${PKG} sh -c "mkdir -p shared_prefs && echo ${b64} | base64 -d > shared_prefs/duopulse_web.xml"`);
  adb("shell", "logcat", "-c"); // чтение лога фаз — чистым дампом (см. ниже)
  adb("shell", "am", "start", "-n", `${PKG}/.MainActivity`);
  let p = "";
  for (let i = 0; i < 60; i++) {
    try { p = adb("shell", "pidof", PKG).trim(); } catch { p = ""; }
    if (p) break; sleep(1000);
  }
  if (!p) throw new Error("приложение не стартовало");
  adb("forward", `tcp:${PORT}`, `localabstract:webview_devtools_remote_${p}`);
}

/** Фингерпринт страницы оверлея: строка UA, client hints (low + high entropy),
 *  navigator.platform. */
const fingerprint = (c) => c.evalJs(`(async () => {
  const uad = navigator.userAgentData;
  let high = null;
  try { high = await uad.getHighEntropyValues(["platform","platformVersion","mobile","model","fullVersionList","architecture","bitness","formFactors"]); } catch (e) { high = null; }
  return JSON.stringify({ ua: navigator.userAgent, brands: uad?.brands || null,
    platform: uad?.platform ?? null, mobile: uad?.mobile ?? null, navPlatform: navigator.platform, high });
})()`);

const ERR_JS = "(document.querySelector('[jsname=B34EJ], .o6r97ug, .Ejg7Ic, [data-error-vector]')?.innerText || '').trim()";
const TEXT_JS = "(document.body?.innerText || '').replace(/\\s+/g, ' ').slice(0, 400)";

/** ШАГ EMAIL (решающая проверка, duopulse-285): несуществующий адрес →
 *  вердикт Google о клиенте. PASS — «Couldn't find this account»;
 *  REJECTED — /v3/signin/rejected (баг-сигнатура, rrk в extra);
 *  CAPTCHA / SORRY — репутация стенда, инконклюзив; OTHER — вердикта нет. */
async function emailStep(c, email) {
  await c.evalJs(`(() => {
    const el = document.querySelector('#identifierId');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(email)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true; })()`);
  // кнопка Next живая не сразу — пауза, затем доверенный клик по центру
  await sleep(1500);
  const box = await c.evalJs(`(() => {
    const b = document.querySelector('#identifierNext');
    if (!b || b.disabled || b.getAttribute('aria-disabled') === 'true') return '';
    const r = b.getBoundingClientRect();
    return Math.round(r.x + r.width / 2) + ',' + Math.round(r.y + r.height / 2); })()`).catch(() => "");
  if (box) {
    const [x, y] = box.split(",").map(Number);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await c.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    }
  } else {
    await c.evalJs("document.querySelector('#identifierNext')?.click()");
  }
  let href = "", err = "", text = "";
  for (let a = 0; a < 80; a++) {
    await sleep(500);
    href = await c.evalJs("location.href").catch(() => "");
    if (/\/signin\/rejected|\/sorry\//.test(href)) break;
    err = await c.evalJs(ERR_JS).catch(() => "");
    if (err) break;
    if (a % 4 === 3) {
      text = await c.evalJs(TEXT_JS).catch(() => "");
      if (/type the text you (hear|see)|введите текст|введіть текст/i.test(text)) break;
    }
  }
  await sleep(1500);
  href = await c.evalJs("location.href").catch(() => "");
  text = await c.evalJs(TEXT_JS).catch(() => "");
  err = await c.evalJs(ERR_JS).catch(() => "");
  const rrk = /(?:[?&])rrk=(\d+)/.exec(href)?.[1] || "";
  const verdict =
    /\/signin\/rejected/.test(href) ? "REJECTED" :
    /\/sorry\//.test(href) || /unusual traffic|нестандартном/i.test(text) ? "SORRY" :
    /type the text you (hear|see)|введите текст|введіть текст/i.test(text) ? "CAPTCHA" :
    err ? "PASS" : "OTHER";
  return { verdict, rrk, href, err: err.slice(0, 120), text: text.slice(0, 200) };
}

/** Живой прогон accounts.google.com в текущем режиме: форма → шаг email. */
async function googleSignIn(ui, tag) {
  await ui.invoke("mobile_web_open", { url: "https://accounts.google.com/", incognito: false });
  const ov = await overlayBy((t) => t.url.includes("accounts.google.com"), 30000).catch(() => null);
  if (!ov) return { ok: false, why: "нет CDP-цели accounts.google.com" };
  let href = "", form = false;
  for (let a = 0; a < 60; a++) {
    href = await ov.evalJs("location.href").catch(() => "");
    form = await ov.evalJs("!!document.querySelector('#identifierId')").catch(() => false);
    if (form || /rejected|sorry/.test(href)) break;
    await sleep(500);
  }
  const fp = JSON.parse(await fingerprint(ov));
  let step = { verdict: "NOFORM", href };
  if (form) step = await emailStep(ov, tag.startsWith("mobile") ? EMAIL.mobile : EMAIL.desktop);
  shot(`${tag}-accounts`);
  ov.close();
  return { ok: true, href, fp, form, ...step };
}

/** Проверка шага email: rejected/«нет вердикта» — FAIL; капча/бот-блок —
 *  инконклюзив (SOFT): стенд много раз ходит с одного IP и устройства, Google
 *  имеет право попросить капчу — это НЕ баг-сигнатура. */
function checkStep(name, g) {
  if (g.verdict === "REJECTED") {
    check(name, false, `rejected${g.rrk ? ` rrk=${g.rrk}` : ""}: ${g.href.slice(0, 90)}`);
  } else if (g.verdict === "PASS") {
    check(name, true, `«${g.err.slice(0, 60)}» — клиент принят`);
  } else if (g.verdict === "CAPTCHA" || g.verdict === "SORRY") {
    check(name, true, `ИНКОНКЛЮЗИВ (${g.verdict === "CAPTCHA" ? "капча — репутация стенда, не rejected" : "бот-блок IP стенда (/sorry)"}); повторить прогон позже`, true);
  } else {
    check(name, false, `${g.verdict}: ${g.text || g.href.slice(0, 90)}`);
  }
}

// =============================================================================
// ФАЗА A: мобильный режим YouTube (yt_desktop2=false) — профиль из жалобы 259
// =============================================================================
console.log("\n== ФАЗА A: мобильная версия YouTube (yt_desktop2=false) ==");
startApp("false");
let ui = await uiPage();

// A1: X-Requested-With — информационно: allow-list API помечен «no longer
// does anything» (origin trial завершён, дока androidx), движок WebView его
// игнорирует — заголовок из WebView-приложения не убрать. Блокировкой входа
// он НЕ является (бисекция 285: мобильный профиль проходит с живым XRW);
// значение — в артефакт для наблюдения.
hits.length = 0;
const rA = `p${Date.now()}`;
await ui.invoke("mobile_web_open", { url: `${ECHO}?r=${rA}`, incognito: false });
await sleep(2500);
const wireA = hits.find((h) => h.url.includes(`r=${rA}`));
if (!wireA) throw new Error("echo-страница не дошла до стенда");
results.push({ name: "A1. провод: X-Requested-With (информационно, API движком игнорируется)",
  ok: true, extra: wireA.headers["x-requested-with"] || "отсутствует" });
console.log(`INFO  A1. X-Requested-With: ${wireA.headers["x-requested-with"] || "<отсутствует>"}`);
// A2: UA — reduced-строка Chrome (duopulse-259/285): без маркеров WebView,
// «Android 10; K», Chrome/M.0.0.0 — форма живого Chrome
const uaA = wireA.headers["user-agent"] || "";
const MAJOR = /Chrome\/(\d+)\.0\.0\.0/.exec(uaA)?.[1] || "";
check("A2. провод: UA — reduced-строка Chrome (Android 10; K, Chrome/M.0.0.0, без «wv»/«Version/4.0»)",
  /^Mozilla\/5\.0 \(Linux; Android 10; K\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/\d+\.0\.0\.0( Mobile)? Safari\/537\.36$/.test(uaA),
  uaA.slice(0, 110));

// A3–A5: живой Google-вход в мобильном профиле
const gA = await googleSignIn(ui, "mobile-mode");
if (gA.ok) {
  const brands = (gA.fp.brands || []).map((b) => `${b.brand}/${b.version}`);
  // GREASE первым (как на проводе Chrome), «Android WebView» нет
  check("A3. client hints: бренды Chrome — GREASE первым, «Google Chrome» есть, «WebView» нет",
    brands.length >= 2 && !/Google Chrome|Chromium/.test(brands[0]) && brands.some((b) => b.startsWith("Google Chrome/")),
    brands.join(", "));
  const gc = (gA.fp.high?.fullVersionList || []).find((b) => b.brand === "Google Chrome")?.version || "";
  check("A4. client hints: полная версия — настоящая сборка движка, мажор совпадает со строкой",
    /^\d+\.\d+\.\d+\.\d+$/.test(gc) && gc.split(".")[0] === MAJOR && !/^\d+\.0\.0\.0$/.test(gc), gc);
  check("A5. как Chrome Android: navigator.platform «Linux armv81», architecture/bitness пустые",
    gA.fp.navPlatform === "Linux armv81" && gA.fp.high?.architecture === "" && gA.fp.high?.bitness === "",
    `platform=${gA.fp.navPlatform} arch=${JSON.stringify(gA.fp.high?.architecture)} bitness=${JSON.stringify(gA.fp.high?.bitness)}`);
  checkStep("A6. ШАГ EMAIL: клиент принят Google (не /signin/rejected)", gA);
} else {
  check("A3. client hints: бренды Chrome — GREASE первым, «Google Chrome» есть, «WebView» нет", false, gA.why);
}

// =============================================================================
// ФАЗА B: расширенный режим (yt_desktop2=true, ДЕФОЛТ приложения) — режим, в
// котором жаловался Артём: страницы входа Google обязаны идти МОБИЛЬНЫМ
// профилем (десктопный «Windows Chrome» из WebView Google отклоняет всегда)
// =============================================================================
console.log("\n== ФАЗА B: расширенный/десктопный режим (yt_desktop2=true, дефолт) ==");
startApp("true");
ui = await uiPage();

const gB = await googleSignIn(ui, "desktop-mode");
if (gB.ok) {
  // регресс 285: логин-хост Google — мобильный профиль и в расширенном режиме
  check("B1. расширенный режим: accounts.google.com — МОБИЛЬНЫЙ профиль UA (не «Windows Chrome»)",
    /Android 10; K/.test(gB.fp.ua) && /Windows NT/.test(gB.fp.ua) === false && gB.fp.mobile === true,
    gB.fp.ua.slice(0, 90));
  const brands = (gB.fp.brands || []).map((b) => `${b.brand}/${b.version}`);
  check("B2. client hints расширенного режима на логин-хосте: бренды Chrome, GREASE первым",
    brands.length >= 2 && !/Google Chrome|Chromium/.test(brands[0]) && brands.some((b) => b.startsWith("Google Chrome/")),
    brands.join(", "));
  checkStep("B3. ШАГ EMAIL (расширенный режим): клиент принят Google (не /signin/rejected)", gB);
} else {
  check("B1. расширенный режим: accounts.google.com — МОБИЛЬНЫЙ профиль UA (не «Windows Chrome»)", false, gB.why);
}

// B4: YouTube в расширенном режиме — по-прежнему ДЕСКТОПНЫЙ профиль (192/247:
// «одна одежда» YouTube остаётся, мобильным стал только вход Google)
await ui.invoke("mobile_web_open", { url: "https://m.youtube.com/", incognito: false });
const yt = await overlayBy((t) => /youtube\.com/.test(t.url), 30000).catch(() => null);
let ytUa = "";
if (yt) {
  // m → www переключается youTubeModeUrl + loadWithUa: даём устояться
  for (let a = 0; a < 30; a++) {
    ytUa = await yt.evalJs("navigator.userAgent").catch(() => "");
    if (/Windows NT/.test(ytUa)) break;
    await sleep(500);
  }
  shot("desktop-mode-youtube");
  yt.close();
}
check("B4. YouTube в расширенном режиме — по-прежнему десктопный профиль (Windows UA)",
  /Windows NT 10\.0; Win64; x64/.test(ytUa) && /Chrome\/\d+\.0\.0\.0/.test(ytUa), ytUa.slice(0, 90));

// B5: лог фикса. Буфер logcat ЧИСТИМ на старте прогона (logcat -c в
// startApp) и читаем полный дамп без -T: «-T '<мм-дд …>» через adb-shell
// с пробелом рвётся на аргументы; часы эмулятора к тому же плывут в
// снапшотах — время устройства ненадёжно (грабли этого же стенда).
const log = adbSoft("shell", "logcat", "-d", "-s", "DuoPulseWeb").trim();
const hintsLine = /chrome-identity: hints android-mobile[^\r\n]*/.exec(log)?.[0] || "";
// бренды в строке через «, » — до поля full=
const brandsLog = /brands=(.*?) full=/.exec(hintsLine)?.[1] || "";
check("B5. лог: chrome-identity применён — мобильные хинты из СИСТЕМНЫХ (GREASE движка первым, «Google Chrome»), без исключений",
  brandsLog.split(/\s*,\s*/).length === 3 && !/^Google Chrome/.test(brandsLog) && brandsLog.includes("Google Chrome/") &&
    !/chrome-identity-meta:|системные хинты не прочитаны|platform document-start не зарегистрирован/.test(log),
  brandsLog || "строки нет");

// --- итог ----------------------------------------------------------------------
const failed = results.filter((r) => !r.ok).length;
const soft = results.filter((r) => r.ok && r.soft).length;
const steps = [gA, gB].filter((g) => g?.ok);
const noPass = steps.length > 0 && !steps.some((g) => g.verdict === "PASS");
if (noPass) {
  check("ШАГ EMAIL: хотя бы одна фаза с решающим PASS (иначе прогон инконклюзив целиком)", false,
    steps.map((g) => g.verdict).join(" / "));
}
const summary = { ok: failed === 0 && !noPass, total: results.length, failed, soft, at: new Date().toISOString(),
  apk: APK, phases: { mobile: gA, desktop: gB, youtubeUa: ytUa }, log };
writeFileSync(OUT, JSON.stringify(summary, null, 1));
const failedNow = results.filter((r) => !r.ok).length;
console.log(`\n${failedNow === 0 ? "OK" : "FAIL"}: ${results.length - failedNow}/${results.length}${soft ? ` (инконклюзивов: ${soft})` : ""}`);
console.log(`итог: ${OUT}`);
adb("shell", "am", "force-stop", PKG);
process.exit(failedNow === 0 ? 0 : 1);

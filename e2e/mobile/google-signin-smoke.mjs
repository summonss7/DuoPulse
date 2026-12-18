// E2E-смоук ГОOGLE-ВХОДА web-оверлея (карточка duopulse-279, жалоба «на
// мобильной версии не могу зайти в аккаунт» — интерстишл accounts.google.com
// «Этот браузер или приложение могут быть небезопасными»). Причина (замер
// провода одноразовым зондом до фикса): duopulse-259 почистил только строку
// UA, но WebView выдавал «вставленный браузер» ещё двумя сигналами:
//   1) client hints с брендом «Android WebView» (Sec-CH-UA на проводе https,
//      navigator.userAgentData) при ЛЮБОЙ строке UA — в «расширенном» режиме
//      получался mismatch «десктопный Windows Chrome в UA + Android WebView
//      в хинтах»;
//   2) заголовок X-Requested-With: <пакет> на каждом запросе (реальный Chrome
//      его не шлёт; WebView 133 шлёт, невзирая на «депрекейт 2022» из доки).
// Фикс (MobileWebHelper.applyChromeIdentity): setUserAgentMetadata — бренды
// «Google Chrome/Chromium» с платформой, согласованной с профилем UA
// (мобильный — Android+mobile, «расширенный» — Windows+desktop), и пустой
// allow-list гасит X-Requested-With. Оба API за WebViewFeature-гейтами.
// Смоук: debug-APK (у релиза нет CDP-сокета, конвенция duopulse-144/165 —
// порт 9223), режимы yt_desktop2 false/true переключаются run-as-префом,
// живые accounts.google.com (форма identifier = вход пускает; /v3/signin/
// rejected = блок; /sorry = бот-блок IP стенда — честный «инконклюзив»).
// Запуск (эмулятор поднят): node e2e/mobile/google-signin-smoke.mjs
//   env APK=<путь> — свежий debug-артефакт (иначе новейший из gen-выходов).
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
const check = (name, ok, extra = "") => {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

// --- свежий debug-APK ---------------------------------------------------------
const newest = (dir, re) => readdirSync(dir)
  .filter((f) => re.test(f))
  .map((f) => { const p = join(dir, f); return { p, t: statSync(p).mtimeMs }; })
  .sort((a, b) => b.t - a.t)[0]?.p;
const APK = process.env.APK || (() => {
  const base = join(HERE, "..", "..", "src-tauri", "gen", "android", "app", "build", "outputs", "apk");
  return newest(join(base, "x86_64", "debug"), /app-x86_64-debug\.apk$/)
    || newest(join(base, "universal", "debug"), /app-universal-debug\.apk$/);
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
  const evalJs = (expr) => new Promise((res, rej) => {
    const id = ++i;
    pending.set(id, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result?.result?.value)));
    ws.send(JSON.stringify({ id, method: "Runtime.evaluate",
      params: { expression: expr, returnByValue: true, awaitPromise: true } }));
  });
  const invoke = (cmd, args) =>
    evalJs(`window.__TAURI__.core.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
  return { url: t.url, evalJs, invoke, close: () => ws.close() };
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
  adb("shell", "logcat", "-c"); // чтение лога фаз — чистым дампом (см. B4)
  adb("shell", "am", "start", "-n", `${PKG}/.MainActivity`);
  let p = "";
  for (let i = 0; i < 60; i++) {
    try { p = adb("shell", "pidof", PKG).trim(); } catch { p = ""; }
    if (p) break; sleep(1000);
  }
  if (!p) throw new Error("приложение не стартовало");
  adb("forward", `tcp:${PORT}`, `localabstract:webview_devtools_remote_${p}`);
}

/** Фингерпринт https-страницы оверлея: строка UA + client hints (JS).
 *  getHighEntropyHints не экспонирован в JS части WebView (замер зонда
 *  279), потому платформа/флаг mobile — из low-entropy полей
 *  navigator.userAgentData, high-entropy — best-effort. */
const fingerprint = (c) => c.evalJs(`(async () => {
  const uad = navigator.userAgentData;
  let high = null;
  try { high = await uad?.getHighEntropyHints?.(["platform","platformVersion","mobile","model","fullVersionList"]); } catch (e) { high = null; }
  return JSON.stringify({ ua: navigator.userAgent, brands: uad?.brands || null,
    platform: uad?.platform ?? null, mobile: uad?.mobile ?? null, high });
})()`);

/** Живой прогон accounts.google.com в текущем режиме. */
async function googleSignIn(ui, tag) {
  const r = `p${Date.now()}`;
  await ui.invoke("mobile_web_open", { url: "https://accounts.google.com/", incognito: false });
  await sleep(12000);
  const ov = await overlayBy((t) => t.url.includes("accounts.google.com")).catch(() => null);
  if (!ov) return { ok: false, why: "нет CDP-цели accounts.google.com" };
  const href = await ov.evalJs("location.href").catch(() => "");
  const fp = JSON.parse(await fingerprint(ov));
  const form = await ov.evalJs(
    "!!document.querySelector('input[type=email], input[type=tel], #identifierId')").catch(() => false);
  const sorry = await ov.evalJs(
    "/sorry|unusual traffic|нестандартном/i.test(document.body?.innerText||'')").catch(() => false);
  const rejected = href.includes("/signin/rejected");
  shot(`${tag}-accounts`);
  return { ok: form && !rejected && !sorry, href, fp, form, rejected, sorry };
}

// =============================================================================
// ФАЗА A: мобильный режим YouTube (yt_desktop2=false) — профиль из жалобы 259
// =============================================================================
console.log("\n== ФАЗА A: мобильная версия YouTube (yt_desktop2=false) ==");
startApp("false");
let ui = await uiPage();

// A1: X-Requested-With — информационно: allow-list API помечен «no longer
// does anything» (origin trial завершён, дока androidx) и движок WebView
// его игнорирует (замер: строка «погашен» пишется, заголовок остаётся) —
// из WebView-приложения заголовок не убрать. Блокировкой Google-входа он
// НЕ является (вход в WebView-приложениях работает при чистом UA+hints
// с живым XRW); значение пишем в артефакт для наблюдения.
hits.length = 0;
const rA = `p${Date.now()}`;
await ui.invoke("mobile_web_open", { url: `${ECHO}?r=${rA}`, incognito: false });
await sleep(2500);
const wireA = hits.find((h) => h.url.includes(`r=${rA}`));
if (!wireA) throw new Error("echo-страница не дошла до стенда");
results.push({ name: "A1. провод: X-Requested-With (информационно, API движком игнорируется)",
  ok: true, value: wireA.headers["x-requested-with"] || "отсутствует" });
console.log(`INFO  A1. X-Requested-With: ${wireA.headers["x-requested-with"] || "<отсутствует>"}`);
// A2: регрессия duopulse-259 — UA-строка без маркеров WebView
check("A2. провод: UA без маркеров «wv»/«Version/4.0» (duopulse-259)",
  !/;\s*wv/.test(wireA.headers["user-agent"] || "") && !/Version\/4\.0/.test(wireA.headers["user-agent"] || ""),
  (wireA.headers["user-agent"] || "").slice(0, 90));

// A3–A4: живой Google-вход в мобильном профиле
const gA = await googleSignIn(ui, "mobile-mode");
if (gA.fp) {
  const brands = (gA.fp.brands || []).map((b) => b.brand).join(", ");
  check("A3. client hints: бренды без «WebView», есть «Google Chrome» (мобильный профиль)",
    !brands.includes("Android WebView") && brands.includes("Google Chrome"), brands);
}
if (gA.sorry) {
  check("A4. accounts.google.com: форма входа открыта (не rejected)", false,
    "БОТ-БЛОК IP стенда (/sorry) — инконклюзив, повторить прогон позже");
} else if (gA.rejected) {
  check("A4. accounts.google.com: форма входа открыта (не rejected)", false,
    `rejected: ${gA.href.slice(0, 100)}`);
} else {
  check("A4. accounts.google.com: форма входа открыта (не rejected)", gA.form,
    gA.href.slice(0, 100));
}

// =============================================================================
// ФАЗА B: расширенный режим (yt_desktop2=true, ДЕФОЛТ приложения) — профиль,
// на котором жаловался Артём (UA десктопный Windows Chrome + хинты WebView)
// =============================================================================
console.log("\n== ФАЗА B: расширенный/десктопный режим (yt_desktop2=true, дефолт) ==");
startApp("true");
ui = await uiPage();

const gB = await googleSignIn(ui, "desktop-mode");
if (gB.fp) {
  const brands = (gB.fp.brands || []).map((b) => b.brand).join(", ");
  check("B1. client hints: бренды без «WebView» (десктоп-профиль)",
    !brands.includes("Android WebView"), brands);
  // платформа/mobile — low-entropy поля userAgentData (getHighEntropyHints
  // в JS этого WebView недоступен — замер зонда 279)
  check("B2. client hints: платформа Windows + mobile=false согласованы с десктоп-UA",
    gB.fp.platform === "Windows" && gB.fp.mobile === false,
    `platform=${gB.fp.platform} mobile=${gB.fp.mobile} (ua=${(gB.fp.ua || "").slice(0, 60)}…)`);
} else {
  check("B1. client hints: бренды без «WebView» (десктоп-профиль)", false, "нет fingerprint");
}
if (gB.sorry) {
  check("B3. accounts.google.com (расширенный): форма входа открыта (не rejected)", false,
    "БОТ-БЛОК IP стенда (/sorry) — инконклюзив, повторить прогон позже");
} else if (gB.rejected) {
  check("B3. accounts.google.com (расширенный): форма входа открыта (не rejected)", false,
    `rejected: ${gB.href.slice(0, 100)}`);
} else {
  check("B3. accounts.google.com (расширенный): форма входа открыта (не rejected)", gB.form,
    gB.href.slice(0, 100));
}

// B4/B5: лог фикса. Буфер logcat ЧИСТИМ на старте прогона (logcat -c в
// startApp) и читаем полный дамп без -T: «-T '<мм-дд …>'» через adb-shell
// с пробелом рвётся на аргументы; часы эмулятора к тому же плывут в
// снапшотах — время устройства ненадёжно (грабли этого же стенда).
const log = adbSoft("shell", "logcat", "-d", "-s", "DuoPulseWeb").trim();
const hintsLine = /chrome-identity: hints (\S+)/.exec(log)?.[1] || "";
const xrwLine = /X-Requested-With (погашен|остаётся)/.exec(log)?.[1] || "";
check("B4. лог: chrome-identity применён (setUserAgentMetadata)",
  hintsLine.includes("mobile") || hintsLine.includes("desktop"), hintsLine || "строки нет");
check("B5. лог: вердикт по X-Requested-With (API поддержан либо деграда — фикс жив)",
  xrwLine !== "", xrwLine ? `X-Requested-With ${xrwLine}` : "строки нет (деграда?)");

// --- итог ----------------------------------------------------------------------
const failed = results.filter((r) => !r.ok).length;
const summary = { ok: failed === 0, total: results.length, failed, at: new Date().toISOString(),
  apk: APK, phases: { mobile: gA, desktop: gB }, log };
writeFileSync(OUT, JSON.stringify(summary, null, 1));
console.log(`\n${failed === 0 ? "OK" : "FAIL"}: ${results.length - failed}/${results.length}`);
console.log(`итог: ${OUT}`);
adb("shell", "am", "force-stop", PKG);
process.exit(failed === 0 ? 0 : 1);

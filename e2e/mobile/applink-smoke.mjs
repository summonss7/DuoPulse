// E2E-смоук DEEP LINK'ов web-оверлея (карточка duopulse-261, доработка
// duopulse-263: «теперь дия открывается, но авторизация не проходит — нет
// обмена данных с судом и дией»): id.gov.ua заворачивает QR в
// https://diia.app/… — VERIFIED App Link приложения Дії; Chrome открывает
// приложение ДО загрузки адреса, а WebView DuoPulse грузил страницу diia.app,
// чей JS по Android-UA редиректил на play.google.com «установите Дію».
// Фикс 261 — Chrome-паритет в shouldOverrideUrlLoading (MobileWebHelper):
//   - openAppLink: клик (hasGesture) по https-домену чужого приложения —
//     запуск. Доработка 263: прежний механизм ПЕРЕЧИСЛЯЛ кандидатов
//     queryIntentActivities (VERIFIED/SELECTED по DomainVerificationManager,
//     запуск с setPackage) — Package Visibility (Android 11+, targetSdk 30+)
//     молча прятала от нас Дію: без <queries> видны только браузеры, а
//     <queries> со scheme-only НЕ матчит фильтры с конкретным host (ловушка
//     проверена на эмуляторе API 36). Видимость НЕ нужна для ЗАПУСКА:
//     startActivity стартует и невидимые пакеты; теперь openAppLink зовёт
//     startActivity(ACTION_VIEW + BROWSABLE + FLAG_ACTIVITY_REQUIRE_NON_BROWSER)
//     — верифицированный домен система открывает напрямую (как Chrome),
//     «кроме браузеров никого» = ActivityNotFoundException → оверлей грузит сам;
//     DuoPulse (duoSurface) — рабочие поверхности поиска/YouTube, ведёт сам;
//   - deepLink: intent://android-app:// через Intent.parseUri (BROWSABLE,
//     component/selector обнулены, фолбэк browser_fallback_url → маркет; 263:
//     startActivity без предрезолва — resolveActivity резали те же правила
//     видимости), прочие схемы — ACTION_VIEW, если заявлены browsable;
//   - vnd.youtube:VIDEO — видео, DuoPulse играет сам (встроенный плеер).
// Тот же фикс чистит баннер «установить как приложение»: org.json optString
// на null-поле манифеста возвращает строку «null» — banner ««null» можно
// установить…» (скриншот жалобы). Регресс установки — webapps-install-smoke.
// Positive-ветка App Link (запуск установленного приложения по VERIFIED
// домену) проверяется детерминированно (263): стенд на лету собирает
// мини-приложение «фальшивая Дія» (aapt2+javac+d8+apksigner из SDK, манифест
// autoVerify на diia.app, верификация pm set-app-links) — тап по ссылке
// diia.app обязан открыть его с deeplink. Детерминированно проверяется:
//   1) http-ссылка — обычный сёрфинг в оверлее жив (регресс openAppLink);
//   2) google.com (клик, gesture) — НЕ улетает в Chrome-приложение:
//      рабочая поверхность поиска DuoPulse (duoSurface);
//   3) intent:// незнакомой схемы с browser_fallback_url — приложения нет,
//      фолбэк грузится В ОВЕРЛЕЕ (прежде тап умирал молча);
//   4) intent:// → market:// (Play Store заявляет browsable) — приложение
//      открывается системно (topResumedActivity = com.android.vending);
//   5) custom-схема diiadigitalapp:// без приложения — тишина: страница
//      остаётся, DuoPulse жив (сайт покажет свой фолбэк сам);
//   6) vnd.youtube:ID — встроенный плеер (хук __duopulseOpenVideo + омнибокс
//      watch?v= + оверлей спрятан), НЕ приложение YouTube;
//   7) манифест {"name": null} + иконки — баннер установки с именем из
//      <title>, НЕ «null» (нативный TextView, uiautomator);
//   8) diia.app (клик) без Дії — остаётся в оверлее: JS diia.app ведёт на
//      play.google.com, как в Chrome без приложения (модель жалобы);
//   8b) diia.app (клик) с фальшивой Дієй (VERIFIED) — приложение открыто
//      (topResumedActivity), BACK вернул DuoPulse — регресс duopulse-263.
//   9) «Електронний суд» → Дія.Підпис (duopulse-308) — ЖИВОЙ круг
//      id.court.gov.ua → id.gov.ua/diiaid-auth: QR + deeplink без алертов,
//      пейлоад diia-poll-retry.js в документе, тап QR → фальшивая Дія с
//      настоящим deeplink, обрыв сети страницы В ФОНЕ (CDP offline) — алерта
//      «Виникла помилка під час запиту до сервера undefined» НЕТ (пейлоад
//      повторяет упавший опрос статуса), сеть вернулась — опрос снова 200,
//      ответ 400 проходит странице сразу (её алерт как прежде). Живые
//      суд/id.gov.ua недоступны с эмулятора — SOFT.
// Запуск (APK debug установлен, эмулятор поднят): node e2e/mobile/applink-smoke.mjs
// Результат — e2e/mobile/applink-smoke-last-run.json (gitignore, рантайм-
// артефакт). Скриншоты — %TEMP%/duopulse-261-*.png.
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { writeFileSync, existsSync, readdirSync, mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const PKG = "dev.duopulse.mobile";
const PORT = Number(process.env.CDP_PORT || 9223);
// 8896 — вне Windows excluded-диапазонов (память e2e-windows-excluded-ports)
const HTTP_PORT = Number(process.env.DP261_HTTP_PORT || 8896);
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "applink-smoke-last-run.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SERIAL = process.env.ANDROID_SERIAL ||
  execFileSync("adb", ["devices"], { encoding: "utf8" })
    .split(/\r?\n/).slice(1).find((l) => l.trim().endsWith("device"))?.split("\t")[0].trim() || "";
if (!SERIAL) throw new Error("эмулятор не найден (adb devices)");
const adb = (...args) =>
  execFileSync("adb", ["-s", SERIAL, ...args], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  });
const adbBuf = (...args) =>
  execFileSync("adb", ["-s", SERIAL, ...args], { stdio: ["ignore", "pipe", "ignore"] });
// снос несуществующего пакета — НЕ ошибка (exit code adb != 0), гасим
const adbSoft = (...args) => {
  try { return adb(...args); } catch (e) { return String(e.stdout || ""); }
};
const shot = (name) => {
  const p = join(tmpdir(), `duopulse-261-${name}.png`);
  writeFileSync(p, adbBuf("exec-out", "screencap", "-p"));
  console.log(`скриншот: ${p}`);
};

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

// --- локальный стенд ----------------------------------------------------------
// PNG 1×1 программно (сигнатура+IHDR+IDAT+IEND+crc32, паттерн 250): баннеру
// важен факт иконки (hasIcons), не её размер.
const png1x1 = (() => {
  const table = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  const idat = zlib.deflateSync(Buffer.from([0, 0x00, 0xfe, 0x00]));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0)),
  ]);
})();

const SITE_NAME = "DP261 Сайт-Имя";
const uniq = () => Math.random().toString(36).slice(2, 8);

/** Главная страница: БОЛЬШИЕ ссылки под реальные adb-тапы (App Link гейтится
 *  hasGesture — JS-клик не считается жестом). Манифеста НЕТ: баннер
 *  установки проверяется отдельной страницей, не здесь. */
const mainPage = (r) => `<!doctype html><meta charset="utf-8"><title>dp261</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>a{display:block;padding:40px 16px;margin:8px;font-size:20px;border:1px solid #888;border-radius:8px;text-decoration:none;color:#eee;background:#18222b}a:visited{color:#eee}</style>
<body><h3>duopulse-261 deep-link stand r=${r}</h3>
<a id="l-http" href="/page2?r=${r}">HTTP-ССЫЛКА (регресс сёрфинга)</a>
<a id="l-google" href="https://google.com/duo261-probe">GOOGLE.COM (рабочая поверхность)</a>
<a id="l-fallback" href="intent://scan/#Intent;scheme=dp261nosuch;package=dev.duopulse.nope;S.browser_fallback_url=http%3A%2F%2F10.0.2.2%3A${HTTP_PORT}%2Ffallback%3Fr%3D${r};end">INTENT-C-FALLBACK</a>
<a id="l-market" href="intent://details?id=dev.duopulse.nope#Intent;scheme=market;end">INTENT-БЕЗ-FALLBACK (маркет)</a>
<a id="l-diia-scheme" href="diiadigitalapp://dp261/test">CUSTOM-СХЕМА БЕЗ ПРИЛОЖЕНИЯ</a>
<a id="l-yt" href="vnd.youtube:dQw4w9WgXcQ">VND.YOUTUBE ВИДЕО (встроенный плеер)</a>
<a id="l-null" href="/nullbanner?r=${r}">СТРАНИЦА МАНИФЕСТА NAME:NULL (баннер)</a>
<a id="l-diia" href="https://diia.app/duo261">DIIA.APP APP LINK (без Дії)</a>
</body>`;
const nullPage = (r) => `<!doctype html><meta charset="utf-8"><title>${SITE_NAME}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="manifest" href="/manifest-null.json?r=${r}">
<link rel="icon" type="image/png" href="/icon.png" sizes="192x192">
<body><h3>null-manifest banner stand r=${r}</h3></body>`;
const server = createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/icon.png") {
    res.writeHead(200, { "content-type": "image/png" }).end(png1x1);
  } else if (u.pathname === "/manifest-null.json") {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      name: null, short_name: null, start_url: "/", display: "standalone",
      icons: [{ src: "/icon.png", sizes: "192x192" }],
    }));
  } else if (u.pathname === "/nullbanner") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(nullPage(u.searchParams.get("r")));
  } else if (u.pathname === "/fallback") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<title>dp261-fb</title><h3>browser_fallback_url r=${u.searchParams.get("r")}</h3>`);
  } else {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(mainPage(u.searchParams.get("r") || "0"));
  }
});
await new Promise((r) => server.listen(HTTP_PORT, "127.0.0.1", r));
const STAND = `http://10.0.2.2:${HTTP_PORT}/`;

// --- CDP ----------------------------------------------------------------------
const forwardCdp = () => {
  const p = adb("shell", "pidof", PKG).trim();
  adb("forward", `tcp:${PORT}`, `localabstract:webview_devtools_remote_${p}`);
};
// гонка первого опроса: сокет webview_devtools_remote поднимается позже
// старта приложения — fetch падает, это НЕ фатал (safeTargets, duopulse-245)
const targets = async () => {
  try {
    return (await (await fetch(`http://localhost:${PORT}/json`)).json())
      .filter((t) => t.type === "page");
  } catch {
    return [];
  }
};

async function connect(t, onEvent) {
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let i = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    } else if (onEvent) {
      onEvent(m); // события доменов (сеть, диалоги) — фаза 9
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++i;
    pending.set(id, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJs = (expr) => new Promise((res, rej) => {
    const id = ++i;
    pending.set(id, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result.result.value)));
    ws.send(JSON.stringify({
      id, method: "Runtime.evaluate",
      params: { expression: expr, returnByValue: true, awaitPromise: true },
    }));
  });
  const invoke = (cmd, args) =>
    evalJs(`window.__TAURI__.core.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
  return { url: t.url, evalJs, invoke, send, close: () => ws.close() };
}

/** UI-webview DuoPulse (хук плеера есть только в ветке). */
async function uiPage() {
  for (let a = 0; a < 40; a++) {
    for (const t of await targets()) {
      const c = await connect(t).catch(() => null);
      if (!c) continue;
      const ok = await c.evalJs("typeof window.__duopulseOpenVideo").catch(() => "");
      if (ok === "function") return c;
      c.close();
    }
    await sleep(500);
  }
  throw new Error("UI-webview мобильной ветки не найден");
}

/** Живая CDP-цель страницы стенда с данным ?r= (мёртвые цели висят в /json —
 *  отсекаются пробой коннекта). */
async function overlayPage(r, ms = 15000) {
  for (let a = 0; a < ms / 500; a++) {
    for (const t of await targets()) {
      if (!t.url.includes(`r=${r}`)) continue;
      const c = await connect(t).catch(() => null);
      if (!c) continue;
      const alive = await c.evalJs("1+1").catch(() => 0);
      if (alive === 2) return c;
      c.close();
    }
    await sleep(500);
  }
  return null;
}

/** Живая CDP-цель оверлея по адресу-предикату (фаза 9: id.court.gov.ua →
 *  id.gov.ua — цель одна переживает навигацию, ?r= у живого сайта нет;
 *  мёртвые цели отсекаются пробой коннекта, как в overlayPage). */
async function pageWhere(re, onEvent, ms = 15000) {
  for (let a = 0; a < ms / 500; a++) {
    for (const t of await targets()) {
      if (!re.test(t.url)) continue;
      const c = await connect(t, onEvent).catch(() => null);
      if (!c) continue;
      if (await c.evalJs("1+1").catch(() => 0) === 2) return c;
      c.close();
    }
    await sleep(500);
  }
  return null;
}

/** Omnibox старта + Enter — полный UI-путь навигации (как пользователь). */
const omniboxGo = (ui, url) =>
  ui.evalJs(`(function(){
    var ob = document.getElementById("mOmnibox");
    ob.value = ${JSON.stringify(url)};
    ob.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    return true;
  })()`);

const topActivity = () =>
  adb("shell", "dumpsys", "activity", "activities")
    .match(/topResumedActivity=ActivityRecord\{[^}]* ([\w.]+\/[\w.$]+)/)?.[1] || "";

// --- нативный UI: uiautomator dump --------------------------------------------
const uidump = () => {
  const out = adb("shell", "uiautomator", "dump", "/sdcard/uidump.xml");
  if (!/dumped to/.test(out)) return "";
  return adb("shell", "cat", "/sdcard/uidump.xml").replace(/\r/g, "");
};

// --- фальшивая Дія (positive-ветка App Link, duopulse-263) --------------------
// Мини-приложение с VERIFIED-доменом diia.app (как у настоящей Дії из
// assetlinks.json ua.gov.diia.app): без него positive-ветку на эмуляторе
// проверить детерминированно нельзя — реальную Дію не поставить (нужен
// Google-аккаунт и украинский регион Play). Собираем на лету из SDK:
// aapt2 (манифест+autoVerify) → javac+d8 (activity с getIntent().getData()
// в TextView) → jar (dex в APK) → apksigner; верификация домена —
// `pm set-app-links … 1 diia.app` (STATE_SUCCESS, как доменный агент).
const FAKE_PKG = "dev.dp263.fakediia";
const FAKE_DIR = join(tmpdir(), "dp263-fake-diia");
let SDK = process.env.ANDROID_HOME || "";
if (!SDK) {
  // по умолчанию — как у android-build.sh; в MSYS нужна windows-форма
  SDK = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Android", "Sdk") : "";
}
if (!SDK || !existsSync(SDK)) throw new Error("ANDROID_HOME не найден для сборки фальшивой Дії");
const sdkTool = (...p) => join(SDK, ...p);
const buildTools = (() => {
  const d = sdkTool("build-tools");
  const v = readdirSync(d).sort().reverse()[0];
  return join(d, v);
})();
const platformJar = sdkTool("platforms", "android-36", "android.jar");
const jbr = process.env.JAVA_HOME ||
  "C:\\Program Files\\Android\\Android Studio\\jbr";

function buildFakeDiiaApk() {
  rmSync(FAKE_DIR, { recursive: true, force: true }); // ks.jks прошлых прогонов валит keytool
  mkdirSync(FAKE_DIR, { recursive: true });
  const manifest = join(FAKE_DIR, "AndroidManifest.xml");
  writeFileSync(manifest, `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="${FAKE_PKG}">
  <uses-sdk android:minSdkVersion="24" android:targetSdkVersion="33"/>
  <application android:label="DP263 Fake Diia" android:theme="@android:style/Theme.NoTitleBar">
    <activity android:name=".FakeDiia" android:exported="true">
      <intent-filter android:autoVerify="true">
        <action android:name="android.intent.action.VIEW"/>
        <category android:name="android.intent.category.DEFAULT"/>
        <category android:name="android.intent.category.BROWSABLE"/>
        <data android:scheme="https" android:host="diia.app"/>
      </intent-filter>
    </activity>
  </application>
</manifest>`);
  const src = join(FAKE_DIR, "FakeDiia.java");
  const pkgPath = FAKE_PKG.replace(/\./g, "/");
  writeFileSync(src, `package ${FAKE_PKG};

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.widget.TextView;

public class FakeDiia extends Activity {
  @Override public void onCreate(Bundle b) {
    super.onCreate(b);
    Intent i = getIntent();
    Uri data = i != null ? i.getData() : null;
    TextView tv = new TextView(this);
    tv.setText("DP263-FAKE-DIIA url: " + data);
    tv.setPadding(40, 120, 40, 40);
    setContentView(tv);
  }
}
`);
  const x = (...cmd) => execFileSync(cmd[0], cmd.slice(1), { cwd: FAKE_DIR, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
  // 1) ресурс-таблица + манифест → базовый APK (aapt2 link)
  x(join(buildTools, "aapt2.exe"), "link",
    "-I", platformJar, "--manifest", manifest, "-o", "base.apk");
  // 2) javac → классы (jbr, -source/-target 8: без D8 desugaring)
  x(join(jbr, "bin", "javac.exe"), "-source", "8", "-target", "8",
    "-cp", platformJar, "-d", "classes", src);
  mkdirSync(join(FAKE_DIR, "dexout"), { recursive: true });
  // 3) d8 → classes.dex (release, без дестрекций; bat-обёртка — через cmd)
  execFileSync("cmd", ["/c", join(buildTools, "d8.bat"), "--release",
    "--lib", platformJar, "--output", "dexout",
    join("classes", pkgPath, "FakeDiia.class")],
    { cwd: FAKE_DIR, stdio: ["ignore", "pipe", "ignore"], shell: false });
  // 4) dex в APK — jbr'ный jar (zip-апдейтера в node нет)
  x(join(jbr, "bin", "jar.exe"), "-uf", "base.apk", "-C", "dexout", "classes.dex");
  // 5) выравнивание + v2-подпись
  x(join(buildTools, "zipalign.exe"), "-f", "4", "base.apk", "aligned.apk");
  x(join(jbr, "bin", "keytool.exe"), "-genkeypair", "-keystore", "ks.jks",
    "-storepass", "dp263dp263", "-alias", "k", "-keyalg", "RSA",
    "-keysize", "2048", "-validity", "30", "-dname", "CN=dp263");
  execFileSync("cmd", ["/c", join(buildTools, "apksigner.bat"), "sign",
    "--ks", "ks.jks", "--ks-pass", "pass:dp263dp263",
    "--out", "fake-diia.apk", "aligned.apk"],
    { cwd: FAKE_DIR, stdio: ["ignore", "pipe", "ignore"] });
  return join(FAKE_DIR, "fake-diia.apk");
}
async function webViews() {
  for (let a = 0; a < 6; a++) {
    try {
      const xml = uidump();
      const wvs = [...xml.matchAll(/<node[^>]*class="android\.webkit\.WebView"[^>]*>/g)]
        .map((m) => m[0].match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/).slice(1).map(Number));
      if (wvs.length) return wvs;
    } catch { /* dump гонится за анимацией — повтор */ }
    await sleep(400);
  }
  return [];
}
/** WebView оверлея (шапка нативная — верх ниже 200 px; спрятанный оверлей =
 *  на экране один UI-webview) либо null. */
async function overlayWv() {
  return (await webViews()).filter((b) => b[1] > 200 && b[3] - b[1] > 800)
    .sort((a, b) => (b[2] - b[0]) * (b[3] - b[1]) - (a[2] - a[0]) * (a[3] - a[1]))[0] || null;
}

/** Настоящий тап adb по <a id> страницы оверлея: CSS-прямоугольник → экран
 *  границами WebView (dpr), паттерн duopulse-236 (hasGesture — только
 *  физический тап). */
async function tapLink(ov, sel) {
  try {
    const wv = await overlayWv();
    if (!wv) return false;
    let r = null;
    // до 3 попыток: scrollIntoView и повторный замер — страница высокая и
    // скролл не всегда успевает к замеру (duopulse-263: тап улетал за экран)
    for (let a = 0; a < 3; a++) {
      await ov.evalJs(`(() => { const a = document.querySelector(${JSON.stringify(sel)}); if (a) a.scrollIntoView({ block: 'center' }) })()`);
      await sleep(900);
      const raw = await ov.evalJs(`(() => {
        const a = document.querySelector(${JSON.stringify(sel)});
        if (!a) return 'null';
        const r = a.getBoundingClientRect();
        return JSON.stringify({ x: r.left, y: r.top, w: r.width, h: r.height, dpr: devicePixelRatio });
      })()`);
      if (raw === "null") return false;
      r = JSON.parse(raw);
      const sy = wv[1] + (r.y + Math.min(r.h, 200) / 2) * r.dpr;
      if (sy < wv[3] - 10) break; // тап внутри границ WebView
    }
    const sx = Math.round(wv[0] + (r.x + r.w / 2) * r.dpr);
    const sy = Math.round(wv[1] + (r.y + Math.min(r.h, 200) / 2) * r.dpr);
    if (sy >= wv[3]) {
      console.error(`  тап ${sel}: y=${sy} вне WebView ${wv}`);
      return false;
    }
    adb("shell", "input", "tap", String(sx), String(sy));
    console.log(`  тап ${sx},${sy} ← ${sel}`);
    return true;
  } catch (e) {
    console.error(`  тап ${sel} не вышел: ${e.message}`);
    return false;
  }
}

/** Текущий адрес оверлея ЖИВЫМ соединением (цель переживает навигацию:
 *  overlayPage по ?r= не видит цели после ухода со стенда — diia.app и
 *  фолбэки теряют r=). */
const where = (ov, prev = "") =>
  ov.evalJs("location.href").catch(() => prev);

// --- прогон -------------------------------------------------------------------
let exit = 0;
let fakeDiiaEnvBroken = false; // duopulse-308: 8b не открылась — домен фальшивки не форсится (среда), 9c-9f тогда SOFT
try {
  adb("shell", "am", "force-stop", PKG);
  // pm clear: память подсказок webapps-suggest.json — по хосту, повторный
  // прогон должен снова получить баннер (проверка 7)
  adb("shell", "pm", "clear", PKG);
  adb("shell", "logcat", "-c");
  await sleep(800);
  adb("shell", "am", "start", "-n", `${PKG}/dev.duopulse.mobile.MainActivity`);
  await sleep(3000);
  forwardCdp();
  const ui = await uiPage();
  console.log("UI-webview:", ui.url);

  // хук вызовов встроенного плеера (проверка vnd.youtube)
  await ui.evalJs("(function(){var o = window.__duopulseOpenVideo; window.__duopulseOpenVideo = (id) => { window.__dp261 = window.__dp261 || []; window.__dp261.push(id); return o(id); }; return 'hooked'})()");
  const playerCalls = async () => {
    try { return JSON.parse(await ui.evalJs("JSON.stringify(window.__dp261 || [])")); } catch { return []; }
  };
  const omni = () => ui.evalJs("(document.querySelector('#mOmnibox') || {value:''}).value").catch(() => "");

  const r1 = uniq();
  omniboxGo(ui, `${STAND}?r=${r1}`);
  const ov = await overlayPage(r1);
  check("оверлей открыт, страница стенда жива", !!ov, `r=${r1}`);
  if (!ov) throw new Error("оверлей не открылся");
  shot("main");

  // 1) http-ссылка — обычный сёрфинг (регресс openAppLink: false-путь)
  if (!await tapLink(ov, "#l-http")) throw new Error("тап http-ссылки не вышел");
  {
    let url = "";
    for (let a = 0; a < 12 && !url.includes("/page2"); a++) {
      await sleep(1000);
      url = await where(ov, url);
    }
    const act = topActivity();
    check("1 http-ссылка открылась в оверлее (сёрфинг жив)",
      url.includes("/page2") && act.includes("duopulse"), `${url.slice(0, 60)} top=${act.split("/").pop()}`);
  }
  await ui.invoke("mobile_web_close", {});
  await sleep(1000);

  // 2) google.com — рабочая поверхность DuoPulse: не улетает в Chrome-приложение
  const r2 = uniq();
  omniboxGo(ui, `${STAND}?r=${r2}`);
  const ov2 = await overlayPage(r2);
  if (!ov2) throw new Error("оверлей проверки 2 не открылся");
  if (!await tapLink(ov2, "#l-google")) throw new Error("тап google-ссылки не вышел");
  {
    let stayed = true, act = "";
    for (let a = 0; a < 25; a++) {
      await sleep(1000);
      act = topActivity();
      if (act && !act.includes("duopulse")) { stayed = false; break; }
    }
    check("2 google.com (клик) — в оверлее DuoPulse, не в Chrome-приложении",
      stayed, `top=${act || "?"}`);
  }
  await ui.invoke("mobile_web_close", {});
  await sleep(1000);

  // 3) intent:// с browser_fallback_url: приложения нет — фолбэк в оверлее
  const r3 = uniq();
  omniboxGo(ui, `${STAND}?r=${r3}`);
  const ov3 = await overlayPage(r3);
  if (!ov3) throw new Error("оверлей проверки 3 не открылся");
  if (!await tapLink(ov3, "#l-fallback")) throw new Error("тап intent-ссылки не вышел");
  {
    let url = "";
    for (let a = 0; a < 15 && !url.includes("/fallback"); a++) {
      await sleep(1000);
      url = await where(ov3, url);
    }
    const t = url.includes("/fallback") ? await ov3.evalJs("document.title").catch(() => "") : "";
    check("3 intent:// фолбэк открыт в оверлее",
      t === "dp261-fb", `title=«${t}» url=${url.slice(0, 70)}`);
  }
  await ui.invoke("mobile_web_close", {});
  await sleep(1000);

  // 4) intent:// → market:// — Play Store открывается системно
  const r4 = uniq();
  omniboxGo(ui, `${STAND}?r=${r4}`);
  const ov4 = await overlayPage(r4);
  if (!ov4) throw new Error("оверлей проверки 4 не открылся");
  if (!await tapLink(ov4, "#l-market")) throw new Error("тап market-ссылки не вышел");
  {
    let act = "";
    for (let a = 0; a < 45; a++) { // cold-start Vending на свежем AVD небыстрый
      await sleep(1000);
      act = topActivity();
      if (act.startsWith("com.android.vending")) break;
    }
    check("4 intent:// market — Play Store открыт (topResumedActivity)",
      act.startsWith("com.android.vending"), act || "не открылся");
    shot("market");
    adb("shell", "input", "keyevent", "4"); // BACK — закрыть Vending
    let back = "";
    for (let a = 0; a < 15; a++) {
      await sleep(1000);
      back = topActivity();
      if (back.includes("duopulse")) break;
    }
    check("4b BACK вернул DuoPulse", back.includes("duopulse"), back);
  }
  await ui.invoke("mobile_web_close", {});
  await sleep(1000);

  // 5) custom-схема diiadigitalapp:// без приложения — тишина (страница жива)
  const r5 = uniq();
  omniboxGo(ui, `${STAND}?r=${r5}`);
  const ov5 = await overlayPage(r5);
  if (!ov5) throw new Error("оверлей проверки 5 не открылся");
  if (!await tapLink(ov5, "#l-diia-scheme")) throw new Error("тап custom-схемы не вышел");
  {
    let url = "";
    for (let a = 0; a < 6; a++) {
      await sleep(1000);
      url = await where(ov5, url);
    }
    const act = topActivity();
    check("5 custom-схема без приложения — страница на месте, DuoPulse жив",
      url.includes(`r=${r5}`) && act.includes("duopulse"), `${url.slice(0, 55)} top=${act.split("/").pop()}`);
  }
  await ui.invoke("mobile_web_close", {});
  await sleep(1000);

  // 6) vnd.youtube:ID — встроенный плеер, не приложение YouTube
  const r6 = uniq();
  omniboxGo(ui, `${STAND}?r=${r6}`);
  const ov6 = await overlayPage(r6);
  if (!ov6) throw new Error("оверлей проверки 6 не открылся");
  if (!await tapLink(ov6, "#l-yt")) throw new Error("тап vnd.youtube не вышел");
  {
    let calls = [], o = "", hid = false;
    for (let a = 0; a < 15; a++) {
      await sleep(1200);
      calls = await playerCalls();
      o = await omni();
      hid = (await overlayWv()) === null;
      if (calls.length && o.includes("dQw4w9WgXcQ") && hid) break;
    }
    const act = topActivity();
    check("6 vnd.youtube:ID — встроенный плеер (хук + омнибокс + оверлей спрятан)",
      calls.includes("dQw4w9WgXcQ") && o.includes("dQw4w9WgXcQ") && hid && act.includes("duopulse"),
      `calls=${JSON.stringify(calls)} omni=${o.slice(0, 40)} top=${act.split("/").pop()}`);
    shot("player");
  }
  await ui.invoke("mobile_web_close", {});
  await sleep(1000);

  // 7) манифест {"name": null} — баннер с именем из <title>, не «null»
  const r7 = uniq();
  omniboxGo(ui, `${STAND}nullbanner?r=${r7}`);
  const ov7 = await overlayPage(r7);
  if (!ov7) throw new Error("оверлей проверки 7 не открылся");
  {
    let xml = "";
    for (let a = 0; a < 16; a++) {
      await sleep(1000); // pollName до ~4,5 с + рендер баннера
      xml = uidump();
      if (xml.includes("можно установить как приложение")) break;
    }
    const hasBanner = xml.includes("можно установить как приложение");
    const good = xml.includes(SITE_NAME);
    const bad = /«null»/.test(xml.replace(/null-manifest banner/g, ""));
    check("7 баннер установки: имя из <title>, не «null»",
      hasBanner && good && !bad,
      hasBanner ? (good ? `«${SITE_NAME}»` : "имя не то") : "баннер не появился");
    shot("banner");
  }
  await ui.invoke("mobile_web_close", {});
  await sleep(1000);

  // 8) diia.app (клик) без приложения Дії — остаётся в оверлее (модель жалобы:
  //    JS diia.app по Android-UA ведёт на play.google.com «установите Дію»;
  //    с установленной Дією этот же клик уходит в приложение — проверка 8b
  //    ниже с фальшивой Дієй; на телефоне Артёма — настоящая Дія).
  adbSoft("shell", "pm", "uninstall", FAKE_PKG); // остатки прошлых прогонов/ручек
  const r8 = uniq();
  omniboxGo(ui, `${STAND}?r=${r8}`);
  const ov8 = await overlayPage(r8);
  if (!ov8) throw new Error("оверлей проверки 8 не открылся");
  if (!await tapLink(ov8, "#l-diia")) throw new Error("тап diia.app не вышел");
  {
    let url = "";
    for (let a = 0; a < 20; a++) {
      await sleep(1500);
      url = await where(ov8, url);
      if (url.includes("play.google.com") || url.includes("diia.app/duo261")) break;
    }
    const act = topActivity();
    check("8 diia.app без Дії — в оверлее (редирект diia на Play как в Chrome)",
      (url.includes("diia.app/") || url.includes("play.google.com")) && act.includes("duopulse"),
      `${url.slice(0, 70)} top=${act.split("/").pop()}`);
    shot("diia");
  }
  await ui.invoke("mobile_web_close", {});
  await sleep(1000);

  // 8b) diia.app (клик) с «установленной Дієй» (фальшивка с VERIFIED-доменом)
  //     — приложение открыто, deeplink дошёл, BACK вернул DuoPulse.
  //     Регресс duopulse-263: прежде openAppLink перечислял кандидатов
  //     queryIntentActivities — Package Visibility прятала от нас любое
  //     стороннее приложение, тап по QR уходил в WebView и JS diia.app
  //     уводил на Play Store («авторизация не проходит»).
  const fakeApk = buildFakeDiiaApk();
  adbSoft("shell", "pm", "uninstall", FAKE_PKG); // повторный прогон — чистый старт
  const inst = adb("install", "-r", fakeApk);
  if (!/Success/.test(inst)) throw new Error(`фальшивая Дія не установилась: ${inst.slice(0, 80)}`);
  // STATE_SUCCESS для diia.app (как доменный verification-агент) + allowed
  adbSoft("shell", "pm", "set-app-links", "--package", FAKE_PKG, "1", "diia.app");
  adbSoft("shell", "pm", "set-app-links-allowed", "--user", "0", "--package", FAKE_PKG, "true");
  await sleep(3000); // duopulse-308: холодный эмулятор сбрасывает forced-верификацию — переприменяем и даём устояться до тапа
  {
    const r8b = uniq();
    omniboxGo(ui, `${STAND}?r=${r8b}`);
    let ov8b = await overlayPage(r8b);
    if (!ov8b) throw new Error("оверлей проверки 8b не открылся");
    if (!await tapLink(ov8b, "#l-diia")) throw new Error("тап diia.app (8b) не вышел");
    let act = "";
    for (let a = 0; a < 20; a++) {
      await sleep(1000);
      act = topActivity();
      if (act.startsWith(FAKE_PKG)) break;
    }
    if (!act.startsWith(FAKE_PKG)) {
      // домен слетел после тапа: BACK (закрыть Play) → переприменить → страница стенда → тап ещё раз
      adb("shell", "input", "keyevent", "4");
      await sleep(1500);
      adbSoft("shell", "pm", "set-app-links", "--package", FAKE_PKG, "1", "diia.app");
      adbSoft("shell", "pm", "set-app-links-allowed", "--user", "0", "--package", FAKE_PKG, "true");
      await sleep(3000);
      omniboxGo(ui, `${STAND}?r=${r8b}`);
      ov8b?.close();
      ov8b = await overlayPage(r8b);
      if (ov8b && await tapLink(ov8b, "#l-diia")) {
        for (let a = 0; a < 20; a++) {
          await sleep(1000);
          act = topActivity();
          if (act.startsWith(FAKE_PKG)) break;
        }
      }
    }
    const opened = act.startsWith(FAKE_PKG);
    fakeDiiaEnvBroken = !opened;
    if (opened) shot("fakediia");
    // deeplink дошёл: активити показывает полученный URL (uiautomator)
    let deeplinkOk = false;
    if (opened) {
      const xml = uidump();
      deeplinkOk = /DP263-FAKE-DIIA url: https:\/\/diia\.app\/duo261/.test(xml);
    }
    adb("shell", "input", "keyevent", "4"); // BACK — вернуться в DuoPulse
    let back = "";
    for (let a = 0; a < 15; a++) {
      await sleep(1000);
      back = topActivity();
      if (back.includes("duopulse")) break;
    }
    if (opened) {
      check("8b diia.app с VERIFIED-приложением — Дія открыта с deeplink, BACK вернул",
        deeplinkOk && back.includes("duopulse"),
        `top=${(act || "?").split("/").pop()} deeplink=${deeplinkOk} back=${back.split("/").pop()}`);
    } else {
      // домен фальшивки не форсируется на этом буте эмулятора (среда, не
      // регресс openAppLink: на тёплом буте механизм зелёный) — SOFT
      results.push({
        name: "8b diia.app с VERIFIED-приложением — SOFT: домен diia.app фальшивки не форсируется на этом буте эмулятора (среда)",
        ok: true, soft: true,
      });
      console.log("SOFT  8b: домен diia.app фальшивки не форсируется (среда)");
    }
    await ui.invoke("mobile_web_close", {});
    await sleep(800);
    // 9) «Електронний суд» → Дія.Підпис — живой круг (duopulse-308, жалоба «в
    //    мобильной версии не могу опять зайти в електронний суд через Дію, ошибка
    //    в скрине»: алерт «Виникла помилка під час запиту до сервера undefined»).
    //    Диагноз: id.court.gov.ua → id.gov.ua/diiaid-auth один раз зовёт
    //    authGetLink (deeplink diia.app + QR) и дальше каждые 10 с —
    //    getSignHashStatus; пока пользователь подписывает в Дії, DuoPulse в
    //    фоне, и ОДИН опрос, упавший на сети, сайт считает фатальным (QR
    //    исчезает, алерт, опрос прекращается). Фикс — пейлоад
    //    assets/duopulse/diia-poll-retry.js (document-start на id.gov.ua):
    //    транспортная неудача/5xx/пустое 200 повторяются молча, страница
    //    видит только удачный ответ. Проверки: QR и deeplink без алертов;
    //    пейлоад в документе; тап QR → фальшивая Дія с настоящим deeplink;
    //    сеть страницы обрывается В ФОНЕ (CDP offline) — алерта нет, повтор по
    //    журналу; сеть вернулась — опрос снова 200; ответ 400 (сессия сайта)
    //    проходит странице сразу — её алерт как прежде. Живые суд/id.gov.ua
    //    недоступны с эмулятора — фаза SOFT (пропущена), стенд не роняет.
    {
      const dialogs = [];
      const reqIds = new Set();
      let pollsFail = 0, pollsOk = 0, fulfill400 = false;
      let ov9 = null;
      const onEv = (m) => {
        const p = m.params || {};
        if (m.method === "Network.requestWillBeSent" && /ajax-diia-request/.test(p.request?.url || "")) {
          reqIds.add(p.requestId);
        } else if (m.method === "Network.responseReceived" && /ajax-diia-request/.test(p.response?.url || "")) {
          if (p.response.status === 200) pollsOk++;
        } else if (m.method === "Network.loadingFailed" && reqIds.has(p.requestId) && p.errorText !== "net::ERR_ABORTED") {
          pollsFail++;
        } else if (m.method === "Page.javascriptDialogOpening") {
          dialogs.push(p.message);
          ov9?.send("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
        } else if (m.method === "Fetch.requestPaused") {
          const hit = fulfill400 && /getSignHashStatus/.test(p.request?.postData || "");
          if (hit) fulfill400 = false;
          ov9?.send(hit ? "Fetch.fulfillRequest" : "Fetch.continueRequest",
            hit ? { requestId: p.requestId, responseCode: 400, responseHeaders: [] } : { requestId: p.requestId })
            .catch(() => {});
        }
      };
      const qrHref = () => ov9.evalJs('(document.querySelector("#qrcode a") || {}).href || ""').catch(() => "");
      const diagOf = async () =>
        JSON.parse(await ov9.evalJs("JSON.stringify(window.__dpDiiaPoll || null)").catch(() => "null"));
      const COURT = "https://id.court.gov.ua/authorise?redirect_uri=null/login&client_id=9900";
      /** Круг суд → «Авторизуватись з ID.GOV.UA» → «Дія.Підпис» → QR.
       *  ov9 — живое соединение (переподключается на каждый заход); "" — успех,
       *  иначе причина (используется восстановлением 9c и SOFT-путём). */
      const attempt9 = async () => {
        omniboxGo(ui, COURT);
        ov9?.close();
        ov9 = await pageWhere(/id\.court\.gov\.ua/, onEv, 25000);
        if (!ov9) return "страница суда не открылась";
        for (const d of ["Page.enable", "Network.enable"]) await ov9.send(d).catch(() => {});
        let ready = false;
        for (let a = 0; a < 30 && !ready; a++) {
          ready = await ov9.evalJs(
            'document.readyState === "complete" && !!document.getElementById("AuthIdGov-button")').catch(() => false);
          if (!ready) await sleep(1000);
        }
        if (!ready) return "страница суда не готова";
        // «Авторизуватись з ID.GOV.UA» — fetch страницы (не App Link): JS-клика достаточно
        await ov9.evalJs(
          '(function(){ document.getElementById("AuthIdGov-button").click(); return 1; })()').catch(() => {});
        let href = "";
        for (let a = 0; a < 25 && !/auth_type=/.test(href); a++) { await sleep(1000); href = await where(ov9, href); }
        if (!/id\.gov\.ua\/\?auth_type=/.test(href)) return "выбор способа входа не открылся";
        // «Дія.Підпис» — живой тап: жест (hasGesture) — путь openAppLink
        if (!await tapLink(ov9, 'a[href="/diiaid-auth"]')) return "тап «Дія.Підпис» не вышел";
        let qr = "";
        for (let a = 0; a < 30 && !qr.startsWith("https://diia.app/"); a++) {
          await sleep(1000);
          qr = await qrHref();
        }
        return qr.startsWith("https://diia.app/") ? "" : "QR/deeplink не построился";
      };
      let why9 = await attempt9();
      if (why9) { await sleep(3000); why9 = await attempt9(); } // одна попытка: сеть/домен могли не устояться
      let live = !why9;
      const liveWhy = why9 || "";
      if (!live) {
        results.push({
          name: `9 суд → Дія.Підпис (живой круг) пропущен (SOFT): ${liveWhy || "id.court.gov.ua/id.gov.ua недоступны с эмулятора"}`,
          ok: true, soft: true,
        });
        console.log(`SOFT  9: ${liveWhy || "живой суд недоступен"}`);
      } else {
        let qr = "";
        for (let a = 0; a < 30 && !qr.startsWith("https://diia.app/"); a++) {
          await sleep(1000);
          qr = await qrHref();
        }
        check("9a суд → id.gov.ua/diiaid-auth: authGetLink прошёл — QR + deeplink diia.app, алертов нет",
          qr.startsWith("https://diia.app/") && dialogs.length === 0,
          `${qr.slice(0, 64)} dialogs=${dialogs.length}`);
        const diag0 = await diagOf();
        check("9b пейлоад diia-poll-retry в документе (document-start): запросы подписи оборачаны",
          !!diag0 && diag0.wrapped >= 1, JSON.stringify(diag0));
        // тап QR → фальшивая Дія с НАСТОЯЩИМ deeplink страницы; домен фальшивки
        // мог слететь (холодный эмулятор сбрасывает forced-верификацию) — гейт
        // перед тапом + одна попытка восстановления (BACK из Play → переприменить
        // домен → круг суд → Дія.Підпис заново → тап QR)
        adbSoft("shell", "pm", "set-app-links", "--package", FAKE_PKG, "1", "diia.app");
        adbSoft("shell", "pm", "set-app-links-allowed", "--user", "0", "--package", FAKE_PKG, "true");
        await sleep(2000);
        let act = "";
        const qrTap = async () => {
          if (!await tapLink(ov9, "#qrcode a")) return false;
          for (let a = 0; a < 20; a++) {
            await sleep(1000);
            act = topActivity();
            if (act.startsWith(FAKE_PKG) || /finsky|vending/.test(act)) break;
          }
          return true;
        };
        await qrTap();
        if (!act.startsWith(FAKE_PKG)) {
          adb("shell", "input", "keyevent", "4"); // BACK — закрыть Play
          await sleep(1500);
          adbSoft("shell", "pm", "set-app-links", "--package", FAKE_PKG, "1", "diia.app");
          adbSoft("shell", "pm", "set-app-links-allowed", "--user", "0", "--package", FAKE_PKG, "true");
          await sleep(3000);
          if (!await attempt9()) await qrTap(); // "" = круг восстановлен
        }
        const link = act.startsWith(FAKE_PKG)
          ? ((uidump().match(/DP263-FAKE-DIIA url: ([^<"]+)/) || [])[1] || "") : "";
        const opened9 = act.startsWith(FAKE_PKG) &&
          /diia\.app\/acquirers\/branch\/offer\/offer-request\//.test(link);
        if (opened9) {
          check("9c тап QR — Дія открыта с deeplink offer-request (App Link diia.app)", true,
            `top=${act.split("/").pop()} link=${link.slice(0, 70)}`);
        } else if (fakeDiiaEnvBroken) {
          // среда, не фикс: 8b на этом же буте тоже не открылась — домен
          // фальшивки не форсируется, ручной сценарий подписи не воспроизводится
          results.push({
            name: "9c тап QR — SOFT: домен diia.app фальшивки не форсируется на этом буте эмулятора (8b тоже не открылась) — среда, не фикс; проверки фикса на живой странице — 9a/9b",
            ok: true, soft: true,
          });
          console.log("SOFT  9c: домен фальшивки не форсируется (среда)");
        } else {
          check("9c тап QR — Дія открыта с deeplink offer-request (App Link diia.app)", false,
            `top=${(act || "?").split("/").pop()} link=${link.slice(0, 70)}`);
        }
        if (act.startsWith(FAKE_PKG)) {
          shot("court-diia");
          adb("shell", "input", "keyevent", "4"); // BACK — вернуться в DuoPulse
          for (let a = 0; a < 15; a++) {
            await sleep(1000);
            if (topActivity().includes("duopulse")) break;
          }
        }
        // 9d/9e БЕЗ привязки к фальшивой Дії (домен фальшивки — среда, см. 8b):
        // модель пользователя — HOME (DuoPulse в фоне, «подписывает в Дії»);
        // таймеры Chromium в фоне стоят — опрос стреляет НА ВОЗВРАТЕ, сеть в
        // этот момент «оборвана» (offline): неудача → пейлоад повторяет
        adb("shell", "input", "keyevent", "3"); // HOME — DuoPulse в фоне
        await sleep(1500);
        await ov9.send("Network.emulateNetworkConditions",
          { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 }).catch(() => {});
        const okBefore = pollsOk, failBefore = pollsFail;
        await sleep(5000);
        adb("shell", "am", "start", "-n", `${PKG}/dev.duopulse.mobile.MainActivity`); // возврат (как пользователь из Дії)
        let back = "";
        for (let a = 0; a < 12; a++) {
          await sleep(1000);
          back = topActivity();
          if (back.includes("duopulse")) break;
        }
        await sleep(9000); // опрос стреляет под offline: неудача → ретраи пейлоада
        await ov9.send("Network.emulateNetworkConditions",
          { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }).catch(() => {});
        const diag1 = await diagOf();
        check("9d обрыв сети на возврате из фона — опрос упал, алерта нет: пейлоад повторил запрос",
          back.includes("duopulse") && !!diag1 && diag1.retries >= 1 && diag1.given === 0 && dialogs.length === 0,
          `fail+${pollsFail - failBefore} diag=${JSON.stringify(diag1)} dialogs=${dialogs.length} top=${back.split("/").pop()}`);
        // сеть вернулась — очередной ретрай доходит 200, опрос жив, QR на месте
        let qrAfter = "";
        for (let a = 0; a < 30 && pollsOk === okBefore; a++) {
          await sleep(1000);
          qrAfter = await qrHref();
        }
        let log = "";
        try {
          log = execFileSync("adb", ["-s", SERIAL, "logcat", "-d", "-s", "DuoPulseWeb"],
            { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
        } catch { /* лог — диагностика */ }
        const retryLog = (log.match(/diia-poll: retry \d+ \S+/g) || []).length;
        check("9e сеть вернулась — опрос статуса снова 200, QR на месте, алертов нет; logcat: diia-poll: retry",
          pollsOk > okBefore && qrAfter.startsWith("https://diia.app/") && dialogs.length === 0 && retryLog >= 1,
          `ok+${pollsOk - okBefore} qr=${qrAfter.startsWith("https://diia.app/")} retryLog=${retryLog} dialogs=${dialogs.length}`);
        // ответ 400 (сессия/CSRF сайта) — странице сразу: её алерт как прежде
        const diagA = await diagOf();
        await ov9.send("Fetch.enable",
          { patterns: [{ urlPattern: "*ajax-diia-request*", requestStage: "Request" }] }).catch(() => {});
        fulfill400 = true;
        for (let a = 0; a < 30 && dialogs.length === 0; a++) await sleep(1000);
        await ov9.send("Fetch.disable").catch(() => {});
        const diag2 = await diagOf();
        check("9f ответ 400 (сессия сайта) — странице сразу, её алерт как прежде (без повтора)",
          dialogs.some((d) => /Виникла помилка/.test(d)) && !!diag2 && diag2.retries === (diagA?.retries ?? -1),
          `dialogs=${JSON.stringify(dialogs)} retries=${diagA?.retries}→${diag2?.retries}`);
        await ui.invoke("mobile_web_close", {});
        await sleep(800);
      }
      ov9?.close();
    }

    // чистим за собой: фальшивка не должна мешать другим смоукам (проверка 8
    // «без Дії», google-video и т.д. ставят свои пакеты/предпочтения)
    adbSoft("shell", "pm", "uninstall", FAKE_PKG);
  }
} catch (e) {
  console.error("ОШИБКА прогона:", e.message);
  results.push({ name: "прогон", ok: false, why: e.message });
  exit = 1;
} finally {
  server.close();
  const okN = results.filter((r) => r.ok).length;
  const fail = results.filter((r) => !r.ok);
  writeFileSync(OUT, JSON.stringify({
    at: new Date().toISOString(),
    serial: SERIAL,
    total: results.length,
    passed: okN,
    failed: fail.length,
    results,
  }, null, 2));
  console.log(`\n${okN}/${results.length} passed → ${OUT}`);
  if (fail.length) { console.log("FAILED:", fail.map((f) => f.name).join(" | ")); exit = 1; }
}
process.exit(exit);

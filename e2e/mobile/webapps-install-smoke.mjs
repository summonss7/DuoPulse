// E2E-смоук УСТАНОВКИ САЙТА ПРИЛОЖЕНИЕМ мобильной ветки (карточка
// duopulse-250, этап 3/3 duopulse-243): debug-APK на эмуляторе + CDP 9223
// (конвенция смоуков 144/165/245). Проверяет ПОЛНЫЙ пользовательский цикл:
//   - web-оверлей с локальной страницей стенда (манифест + PNG-иконка,
//     порт 8896 — вне Windows excluded-диапазонов);
//   - пейлоад меты assets/duopulse/webapp-meta.js в документе (doc-start,
//     маркер __dpWebappMeta) и probe после загрузки (подпись пункта меню
//     знает имя из манифеста — «Установить приложение «DP250 Stand App»»);
//   - пункт «📦 Установить приложение» нативного «⋮»-меню (uiautomator:
//     «⋮» по content-desc «Меню» — у стартового экрана «⋮»-кнопка отдаёт
//     label атрибутом TEXT (desc пуст, duopulse-302), маркер уникален
//     именно за шапкой оверлея);
//   - системный диалог пиннинга (requestPinShortcut) — тап «Додати»/
//     «Добавить»/«Add» по локали эмулятора; ярлык в dumpsys shortcut
//     (id = hex(sha256(url))[:16], как стор десктопа 249); ПОВТОРНАЯ
//     установка — тот же id, дублей нет (фиксированный ?r=dp250);
//   - webapps.json (run-as, debug-APK) ведётся: id/url/name;
//   - deep-link: am start MainActivity --es duopulse_webapp_url (запуск
//     интентом с теми же extras — пиннутый ярлык системой не «am start»-ится,
//     карточка предписывает именно так) → standalone-режим appMode:
//     нативной шапки НЕТ в uiautomator-дампе (desc «Меню»/«Адресная строка»
//     отсутствуют), контент жив по CDP;
//   - системный «назад» (keyevent 4) закрывает appMode-ВКЛАДКУ; модель вкладок
//     duopulse-290: при живых соседях оверлей ПРЯЧЕТСЯ (сосед не показывается
//     — внешняя вкладка), сосед-WebView остаётся жив, «мёртвая CDP-цель»
//     больше не маркер — проверяем спрятанный оверлей (шапка без «Меню»,
//     стартовый экран с «Меню» — text стартового «⋮», duopulse-302),
//     вкладок меньше, pidof жив;
//   - повторный запуск интентом — снова сайт в appMode; обычный
//     mobile_web_open — прежний режим со шапкой (проверка «appMode не
//     протекает в обычные сессии»).
// Фазы duopulse-256 (жалоба на установленный ярлык Aila):
//   - баннер «установить как приложение» после probe (как мини-инфобар
//     Chrome): появился с именем из манифеста, «✕» закрыл, повторный заход
//     на хост — НЕ показывается снова (webapps-suggest.json по хосту);
//   - ХОЛОДНЫЙ СТАРТ ярлыка: am force-stop → am start с extra → оверлей в
//     appMode ЖИВ (прежде setContentView wry выбрасывал оверлей из onCreate —
//     «ярлык открывает просто DuoPulse», помогал лишь тёплый запуск);
//   - клавиатура (show_ime_with_hard_keyboard=1 на эмуляторе): тап в поле
//     внизу страницы → innerHeight сжался (IME-инсеты в паддинге оверлея —
//     edge-to-edge гасил автосжатие, «клавиатура перекрывает окно»), поле
//     в видимой части, «назад» вернул высоту.
// Запуск (APK собран scripts/android-build.sh debug или задан DP250_APK,
// эмулятор поднят):  node e2e/mobile/webapps-install-smoke.mjs
// Результат — e2e/mobile/webapps-install-smoke-last-run.json (gitignore,
// рантайм-артефакт). Скриншоты — %TEMP%/duopulse-250-*.png.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import zlib from "node:zlib";

const PKG = "dev.duopulse.mobile";
const PORT = Number(process.env.CDP_PORT || 9223);
const HTTP_PORT = Number(process.env.DP250_HTTP_PORT || 8896);
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const OUT = join(HERE, "webapps-install-smoke-last-run.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// свежий debug-APK из builds/ (паттерн page-translate-smoke)
const APK = process.env.DP250_APK ||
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
  execFileSync("adb", ["devices"], { encoding: "utf8" })
    .split(/\r?\n/).slice(1).find((l) => l.trim().endsWith("device"))?.split("\t")[0].trim() || "";
if (!SERIAL) throw new Error("эмулятор не найден (adb devices)");
const adb = (...args) =>
  execFileSync("adb", ["-s", SERIAL, ...args], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 16 * 1024 * 1024, // duopulse-256: dumpsys shortcut и PNG главного
    // экрана в shot() переваливают дефолтный 1 МБ → spawnSync ENOBUFS
  });
const shot = (name) => {
  const p = join(tmpdir(), `duopulse-250-${name}.png`);
  // Buffer без encoding: utf8 портила бинарные PNG (память mobile-smoke-traps);
  // maxBuffer: PNG живого лаунчера ~1.4 МБ (duopulse-256)
  writeFileSync(p, execFileSync("adb", ["-s", SERIAL, "exec-out", "screencap", "-p"], {
    maxBuffer: 16 * 1024 * 1024,
  }));
  console.log(`скриншот: ${p}`);
};

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok, extra });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

// --- локальный стенд: страница с манифестом и PNG-иконкой --------------------
// PNG собирается программно (1×1 RGB, сигнатура+IHDR+IDAT+IEND+crc32):
// детерминированно, без внешних файлов — BitmapFactory декодирует честно.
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
  ihdr[8] = 8; ihdr[9] = 2; // 8 бит, RGB
  const idat = zlib.deflateSync(Buffer.from([0, 0xff, 0x00, 0x00])); // фильтр 0 + красный
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0)),
  ]);
})();

const APP_NAME = "DP250 Stand App";
// фиксированный r: id ярлыка стабилен между прогонами — повторная установка
// ОБНОВЛЯЕТ тот же ярлык (проверяем «без дублей»), мёртвые CDP-цели того же
// URL отсекаются пробой коннекта (паттерн background-audio)
const STAND_R = "dp250";
const MANIFEST = {
  name: APP_NAME,
  short_name: "DP250",
  start_url: "/?r=" + STAND_R,
  display: "standalone",
  theme_color: "#0a0e17",
  icons: [{ src: "/icon.png", sizes: "192x192" }],
};
const PAGE = `<!doctype html><meta charset="utf-8"><title>dp250</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="manifest" href="/manifest.json">
<link rel="icon" type="image/png" href="/icon.png" sizes="192x192">
<body><h1 id="h">DP250 webapp install stand</h1>
<input id="msg" placeholder="dp250-msg" style="position:fixed;left:8px;bottom:8px;width:60%;height:44px">
</body>`;
const server = createServer((req, res) => {
  if (req.url?.startsWith("/manifest.json")) {
    res.writeHead(200, { "content-type": "application/manifest+json" }).end(JSON.stringify(MANIFEST));
  } else if (req.url?.startsWith("/icon.png")) {
    res.writeHead(200, { "content-type": "image/png" }).end(png1x1);
  } else {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE);
  }
});
await new Promise((r) => server.listen(HTTP_PORT, "127.0.0.1", r));
const STAND = `http://10.0.2.2:${HTTP_PORT}/?r=${STAND_R}`;
const appId = createHash("sha256").update(STAND.trim()).digest("hex").slice(0, 16);
console.log("адрес установки:", STAND, "→ id:", appId);

// --- CDP ----------------------------------------------------------------------
const forwardCdp = () => {
  const p = adb("shell", "pidof", PKG).trim();
  adb("forward", `tcp:${PORT}`, `localabstract:webview_devtools_remote_${p}`);
};
const targets = async () =>
  (await (await fetch(`http://localhost:${PORT}/json`)).json())
    .filter((t) => t.type === "page");
const safeTargets = async () => {
  try {
    return await targets();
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
  return { url: t.url, evalJs, invoke, close: () => ws.close() };
}
async function uiPage() {
  for (let a = 0; a < 30; a++) {
    for (const t of await safeTargets()) {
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
/** Живая цель страницы стенда (мёртвые висят в /json — отсеиваем пробой). */
async function overlayPage(ms = 20000) {
  for (let a = 0; a < ms / 500; a++) {
    for (const t of await safeTargets()) {
      if (!t.url.includes(`r=${STAND_R}`)) continue;
      const c = await connect(t).catch(() => null);
      if (!c) continue;
      const title = await c.evalJs("document.title").catch(() => "");
      if (title === "dp250") return c;
      c.close();
    }
    await sleep(500);
  }
  throw new Error("страница стенда в оверлее не найдена");
}

// --- uiautomator --------------------------------------------------------------
async function uiDump() {
  const dumpPath = `/sdcard/window_dump_${process.pid}.xml`;
  // duopulse-256: при неудаче (ERROR: could not get idle state — анимация
  // попапа) uiautomator НЕ перезаписывает файл, а cat возвращал ПРОШЛЫЙ дамп
  // (экран до меню) — сносим файл перед дампом и требуем успеха, иначе ретрай
  for (let t = 0; t < 6; t++) {
    try { adb("shell", "rm", "-f", dumpPath); } catch { }
    let out = "";
    try {
      out = adb("shell", "uiautomator", "dump", dumpPath);
    } catch { /* вылет uiautomator — ретрай */ }
    if (!out.includes("dumped")) { await sleep(500); continue; }
    try {
      return adb("exec-out", "cat", dumpPath);
    } catch { await sleep(500); }
  }
  return "";
}
/** Границы WebView ОВЕРЛЕЯ в ФИЗИЧЕСКИХ пикселях — последний WebView в
 *  дампе (оверлей добавляется ПОСЛЕ UI-webview Tauri); тап по элементу
 *  страницы = webview-топ + CSS×dpr (паттерн mobile-fullscreen). */
async function webViewBounds() {
  const xml = await uiDump();
  const hits = [...xml.matchAll(/class="android\.webkit\.WebView"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g)];
  const m = hits[hits.length - 1];
  return m ? { x: +m[1], y: +m[2], w: +m[3] - +m[1], h: +m[4] - +m[2] } : null;
}
const dumpNodes = (xml) => [...xml.matchAll(/<node[^>]*?text="([^"]*)"[^>]*?content-desc="([^"]*)"[^>]*?clickable="([^"]*)"[^>]*?bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g)]
  .map((m) => ({ text: m[1], desc: m[2], clickable: m[3] === "true", x1: +m[4], y1: +m[5], x2: +m[6], y2: +m[7] }));
async function uiTapText(pred, label, tries = 6) {
  for (let i = 0; i < tries; i++) {
    const nodes = dumpNodes(await uiDump());
    const hits = nodes.filter(pred);
    const hit = hits.find((n) => n.clickable) ?? hits[0];
    if (hit) {
      const x = Math.round((hit.x1 + hit.x2) / 2);
      const y = Math.round((hit.y1 + hit.y2) / 2);
      adb("shell", "input", "tap", String(x), String(y));
      console.log(`  тап «${label}» @${x},${y}`);
      return true;
    }
    await sleep(700);
  }
  console.log(`  узел «${label}» не найден в dump`);
  return false;
}

// --- прогон -------------------------------------------------------------------
let exit = 0;
let ui = null;
let ov = null;
try {
  try { adb("shell", "pm", "uninstall", PKG); } catch { /* не была установлена */ }
  adb("install", "-r", APK);
  adb("shell", "am", "force-stop", PKG);
  await sleep(800);
  adb("shell", "am", "start", "-n", `${PKG}/dev.duopulse.mobile.MainActivity`);
  await sleep(2500);
  forwardCdp();
  ui = await uiPage();
  console.log("UI-webview:", ui.url);
  check("приложение поднято, UI-webview жив (CDP)", true);

  // 1) оверлей со страницей стенда (прямой invoke — уровень Core)
  await ui.invoke("mobile_web_open", { url: STAND, incognito: false });
  ov = await overlayPage().catch(() => null);
  check("оверлей: страница стенда с манифестом открыта", !!ov);
  if (!ov) throw new Error("оверлей не открылся");

  // 2) пейлоад меты в документе (document-start, маркер)
  const marker = await ov.evalJs("window.__dpWebappMeta === true");
  check("пейлоад webapp-meta в документе (doc-start, маркер __dpWebappMeta)", marker === true);

  // 3) probe после загрузки: снапшот собран, имя из манифеста (подпись пункта)
  let meta = null;
  for (let a = 0; a < 20 && !meta; a++) {
    meta = await ov.evalJs("window.__duopulseWebappMeta ? JSON.stringify(window.__duopulseWebappMeta) : 'null'")
      .then((s) => JSON.parse(s)).catch(() => null);
    if (!meta) await sleep(500);
  }
  check("probe после загрузки: снапшот меты собран (fetch манифеста из страницы)",
    !!meta && meta.manifest?.fetched === true, meta ? "" : "снапшота нет");
  check("мета: имя из манифеста (manifest.name)", !!meta && meta.manifest?.name === APP_NAME,
    meta ? String(meta.manifest?.name) : "");
  check("мета: иконка манифеста — кандидат /icon.png",
    !!meta && meta.manifest?.icons?.some((i) => i.url.endsWith("/icon.png")) === true);

  // 3a) duopulse-256: баннер «установить как приложение» после probe —
  //     как мини-инфобар Chrome (жалоба «не писала мне уведомление, хотя
  //     на хроме пишет»): имя из манифеста, «✕» закрывает
  let bannerSeen = false;
  for (let a = 0; a < 12 && !bannerSeen; a++) {
    bannerSeen = (await uiDump()).includes("можно установить как приложение");
    if (!bannerSeen) await sleep(700);
  }
  const bannerXml = bannerSeen ? await uiDump() : "";
  check("баннер установки появился после probe («можно установить как приложение»)", bannerSeen);
  check("баннер: имя сайта из манифеста", bannerSeen && bannerXml.includes(APP_NAME));
  shot("suggest-banner");
  const closedBanner = await uiTapText((n) => n.text === "✕", "✕ баннера");
  let bannerGone = false;
  for (let a = 0; a < 8 && !bannerGone; a++) {
    bannerGone = !(await uiDump()).includes("можно установить как приложение");
    if (!bannerGone) await sleep(500);
  }
  check("«✕» закрыл баннер установки", closedBanner && bannerGone);

  // 3b) подсказка одноразовая: новая страница ТОГО ЖЕ хоста не поднимает
  //     баннер снова (память webapps-suggest.json по хосту)
  await ov.evalJs("location.href='/'");
  let probe2 = 0;
  for (let a = 0; a < 14; a++) { // дать probe нового документа отработать
    await sleep(500);
    probe2 += 1;
    if ((await uiDump()).includes("можно установить как приложение")) break;
  }
  check("повторный заход на хост: баннер НЕ показывается снова (одноразовая подсказка)",
    probe2 >= 14, `тиков ${probe2}`);
  await ov.evalJs(`location.href='${STAND}'`);
  let standBack = false;
  for (let a = 0; a < 20 && !standBack; a++) {
    standBack = await ov.evalJs("location.href").then((u) => String(u).includes(`r=${STAND_R}`)).catch(() => false);
    if (!standBack) await sleep(500);
  }
  if (!standBack) throw new Error("не вернулись на страницу стенда после 3b");
  // duopulse-256: навигация 3b сбрасывала подпись пункта меню (probe
  // собирает заново после onPageFinished), а standBack выходит по URL ещё
  // ВО ВРЕМЯ загрузки — меню открывалось раньше подписи и пункт выходил без
  // имени сайта. Ждём мету с именем + тик pollName (300 мс) перед «⋮»
  let nameBack = null;
  for (let a = 0; a < 20 && !nameBack; a++) {
    nameBack = await ov.evalJs(
      "(window.__duopulseWebappMeta&&window.__duopulseWebappMeta.manifest&&window.__duopulseWebappMeta.manifest.name)||null")
      .catch(() => null);
    if (!nameBack) await sleep(500);
  }
  check("3b: мета с именем собрана заново после возврата", nameBack === APP_NAME, String(nameBack));
  await sleep(600);

  // 4) ⋮-меню: пункт установки с именем из меты
  const menuOk = await uiTapText((n) => n.desc === "Меню" && n.clickable, "⋮ (Меню)");
  check("нативное «⋮»-меню открыто (content-desc «Меню»)", menuOk);
  // дамп сразу после тапа ловил экран ДО отрисовки попапа (свежий дамп без
  // меню) — поллинг до появления пункта, а не один выстрел
  let menuXml = "";
  for (let a = 0; a < 10 && !(menuXml.includes("Установить приложение") && menuXml.includes(APP_NAME)); a++) {
    menuXml = await uiDump();
    if (!menuXml.includes("Установить приложение")) await sleep(600);
  }
  check("⋮-меню содержит пункт «Установить приложение «" + APP_NAME + "»»",
    menuXml.includes("Установить приложение") && menuXml.includes(APP_NAME),
    `Установить=${menuXml.includes("Установить приложение")}, имя=${menuXml.includes(APP_NAME)}, дамп ${menuXml.length} байт`);
  const tapped = await uiTapText((n) => n.text.includes("Установить приложение"), "📦 Установить приложение");
  check("тап пункта «Установить приложение» — установка запущена", tapped);
  if (!tapped) throw new Error("пункт меню не нажат");

  // 5) системный диалог пиннинга (requestPinShortcut) → кнопка подтверждения
  //    по локали эмулятора: укр «Додати…»/рус «Добавить…»/en — у Pixel Launcher
  //    это «Add to home screen» (ловушка API 36: строгий матч «Add» её не
  //    ловил) — потому ПРЕФИКСНЫЙ паттерн; Cancel/Скасувати не трогаем
  const ADD = /^(Додати|Добавить|Add)(\b|$)/;
  const isAdd = (s) => !!s && ADD.test(s);
  let addBtn = null;
  for (let a = 0; a < 25 && !addBtn; a++) {
    addBtn = dumpNodes(await uiDump()).find((n) => isAdd(n.text) || isAdd(n.desc));
    if (!addBtn) await sleep(800);
  }
  check("системный диалог пиннинга появился (кнопка «Додати/Добавить/Add»)", !!addBtn);
  shot("pin-dialog");
  if (addBtn) {
    adb("shell", "input", "tap",
      String(Math.round((addBtn.x1 + addBtn.x2) / 2)),
      String(Math.round((addBtn.y1 + addBtn.y2) / 2)));
    await sleep(1200);
  } else {
    throw new Error("диалог пиннинга не появился");
  }

  // 6) ярлык закреплён: id в dumpsys shortcut (hex(sha256(url))[:16])
  let pinnedSeen = false;
  let countBefore = 0;
  for (let a = 0; a < 10 && !pinnedSeen; a++) {
    const dumpsys = adb("shell", "dumpsys", "shortcut");
    pinnedSeen = dumpsys.includes(appId);
    if (!pinnedSeen) await sleep(700);
  }
  // счёт ДО повтора — сравнение «до/после» устойчиво к формату dumpsys
  if (pinnedSeen) countBefore = adb("shell", "dumpsys", "shortcut").split(appId).length - 1;
  check("ярлык закреплён: dumpsys shortcut содержит id " + appId, pinnedSeen,
    `вхождений id: ${countBefore}`);

  // 7) webapps.json ведётся (run-as, debug-APK): id/url/name; org.json
  //    пишет слэши экранированными (http:\/\/…) — потому честный JSON-парс,
  //    не поиск сырой подстроки (первый прогон наивным includes падал зря)
  let regRow = null;
  try {
    const reg = JSON.parse(adb("shell", "run-as", PKG, "cat", "files/webapps.json").trim());
    regRow = Array.isArray(reg) ? reg.find((r) => r.id === appId) ?? null : null;
  } catch { /* битый/отсутствующий — regRow null */ }
  check("webapps.json: запись id/url/name",
    !!regRow && regRow.url === STAND && regRow.name === APP_NAME,
    regRow ? "" : "записи нет");

  // 7a) duopulse-256: иконка ярлыка на главном экране — артефакт-скриншот
  //     (глазами: сайт КРАСНЫЙ квадрат В ПОЛНЫЙ размер значка + тёмный
  //     бейдж-круг с зелёным пульсом DuoPulse в нижне-правом углу; прежде
  //     сайт сидел крошкой ~40% в центре на подложке)
  adb("shell", "input", "keyevent", "3"); // HOME — лаунчер с ярлыком
  await sleep(1500);
  shot("home-icon");
  adb("shell", "am", "start", "-n", `${PKG}/dev.duopulse.mobile.MainActivity`);
  await sleep(1800); // singleTask возвращает задачу с живым оверлеем

  // 8) ПОВТОРНАЯ установка — тот же ярлык (обновление, не дубль)
  const menu2 = await uiTapText((n) => n.desc === "Меню" && n.clickable, "⋮ (Меню, повтор)");
  let reTapped = false;
  if (menu2) reTapped = await uiTapText((n) => n.text.includes("Установить приложение"), "📦 повторно");
  let addBtn2 = null;
  for (let a = 0; a < 25 && !addBtn2; a++) {
    addBtn2 = dumpNodes(await uiDump()).find((n) => isAdd(n.text) || isAdd(n.desc));
    if (!addBtn2) await sleep(800);
  }
  if (addBtn2) {
    adb("shell", "input", "tap",
      String(Math.round((addBtn2.x1 + addBtn2.x2) / 2)),
      String(Math.round((addBtn2.y1 + addBtn2.y2) / 2)));
    await sleep(1200);
  }
  const dumpsys2 = adb("shell", "dumpsys", "shortcut");
  const idAfter = dumpsys2.split(appId).length - 1;
  check("повторная установка: тот же id, ярлык без дублей",
    reTapped && !!addBtn2 && idAfter === countBefore && countBefore >= 1,
    `вхождений id: ${countBefore} → ${idAfter}`);

  // 9) deep-link: intent с extra → appMode (шапки нет в дампе, контент жив)
  adb("shell", "am", "start", "-n", `${PKG}/dev.duopulse.mobile.MainActivity`,
    "--es", "duopulse_webapp_url", STAND);
  await sleep(2500); // перезагрузка адреса в оверлее
  const appDump = dumpNodes(await uiDump());
  const headerGone = !appDump.some((n) => n.desc === "Меню" || n.desc === "Адресная строка");
  check("intent с extra: оверлей в standalone-режиме — шапки нет (без «Меню»/«Адресной строки»)", headerGone);
  const alive = await ov.evalJs("document.title").catch(() => null);
  check("appMode: контент жив (CDP, title=dp250)", alive === "dp250", String(alive));
  shot("app-mode");

  // 10) системный «назад» закрывает appMode-ВКЛАДКУ (duopulse-291: модель
  //     вкладок 290 — при живых соседях закрывается только внешняя вкладка,
  //     оверлей ПРЯЧЕТСЯ, сосед не показывается; сосед-WebView жив, потому
  //     «мёртвая CDP-цель» больше не маркер закрытия)
  const webBefore = JSON.parse(await ui.evalJs(
    "JSON.stringify(window.__duopulseMobileTabs ? window.__duopulseMobileTabs().webTabs : [])"));
  adb("shell", "input", "keyevent", "4");
  await sleep(1500);
  // стартовый экран за оверлеем: ждём его маркер в дампе (после hide()
  // uiautomator может не доспать до idle и отдать пустой/прошлый дамп —
  // ловушка duopulse-256; пустой дамп не годится как «оверлей спрятан»).
  // Маркер: «⋮» старта — DOM-кнопка, uiautomator отдаёт её TEXT (aria-label
  // «Меню» с duopulse-302; content-desc пуст), в отличие от нативного «⋮»
  // шапки оверлея (desc «Меню», text пуст)
  let backNodes = [];
  let startShown = false;
  for (let t = 0; t < 10 && !startShown; t++) {
    backNodes = dumpNodes(await uiDump());
    startShown = backNodes.some((n) => n.text === "Меню"); // старт: «⋮» = text
    if (!startShown) await sleep(700);
  }
  const overlayHidden = !backNodes.some((n) => n.desc === "Меню" || n.desc === "Адресная строка");
  const webAfter = JSON.parse(await ui.evalJs(
    "JSON.stringify(window.__duopulseMobileTabs ? window.__duopulseMobileTabs().webTabs : [])"));
  const pid = adb("shell", "pidof", PKG).trim();
  check("«назад» закрыл appMode-вкладку: оверлей спрятан (сосед не показан, duopulse-290), вкладок меньше, приложение живо",
    overlayHidden && startShown && webAfter.length === webBefore.length - 1 && pid.length > 0,
    `оверлей=${overlayHidden ? "спрятан" : "ВИДИМ"} старт=${startShown} webTabs=${webBefore.length}→${webAfter.length} pid=${pid ? "есть" : "нет"}`);

  // 11) повторный запуск интентом — снова сайт в appMode
  adb("shell", "am", "start", "-n", `${PKG}/dev.duopulse.mobile.MainActivity`,
    "--es", "duopulse_webapp_url", STAND);
  let ov2 = null;
  for (let a = 0; a < 20 && !ov2; a++) {
    ov2 = await overlayPage(700).catch(() => null);
    if (!ov2) await sleep(300);
  }
  const appDump2 = dumpNodes(await uiDump());
  const headerGone2 = !appDump2.some((n) => n.desc === "Меню" || n.desc === "Адресная строка");
  check("повторный тап ярлыка: снова сайт в standalone (шапки нет)", !!ov2 && headerGone2);

  // 11a) ХОЛОДНЫЙ СТАРТ ярлыка (duopulse-256, жалоба «ярлык открывает просто
  //      DuoPulse, помогает лишь предварительный запуск»): процесс убит —
  //      am start с extra обязан поднять standalone-оверлей; прежде в onCreate
  //      оверлей открывался ДО webview Tauri, и setContentView wry его
  //      выбрасывал — пользователь видел стартовый экран
  ov2?.close();
  adb("shell", "am", "force-stop", PKG);
  await sleep(1000);
  adb("shell", "am", "start", "-n", `${PKG}/dev.duopulse.mobile.MainActivity`,
    "--es", "duopulse_webapp_url", STAND);
  let cold = null;
  for (let a = 0; a < 40 && !cold; a++) {
    // pidof сразу после am start — процесса ещё нет, ВЫХОД 1: execFileSync
    // бросает «Command failed» (первый прогон пал на первом же опросе)
    const pid = (() => { try { return adb("shell", "pidof", PKG).trim(); } catch { return ""; } })();
    if (pid) {
      adb("forward", `tcp:${PORT}`, `localabstract:webview_devtools_remote_${pid}`);
      cold = await overlayPage(700).catch(() => null);
    }
    if (!cold) await sleep(700);
  }
  const coldDump = cold ? dumpNodes(await uiDump()) : [];
  const coldHeaderGone = !coldDump.some((n) => n.desc === "Меню" || n.desc === "Адресная строка");
  check("ХОЛОДНЫЙ СТАРТ ярлыка: интент поднял standalone-оверлей (шапки нет, контент жив)",
    !!cold && coldHeaderGone, cold ? "" : "оверлей не найден");
  shot("cold-start");
  // force-stop убил старые CDP-соединения — UI-webview ищем заново (проверке
  // 12 нужен живой invoke)
  ui = await uiPage();

  // 11b) клавиатура поверх standalone-оверлея (duopulse-256, жалоба
  //      «клавиатура перекрывает окно, нереально работать»): у AVD
  //      hw.keyboard=yes гасит soft-keyboard — включаем флагом; тап в поле
  //      внизу страницы → IME-инсеты сжимают WebView (innerHeight меньше),
  //      поле в видимой части, «назад» возвращает высоту
  if (cold) {
    adb("shell", "settings", "put", "secure", "show_ime_with_hard_keyboard", "1");
    const vp = JSON.parse(await cold.evalJs(
      "(function(){var r=document.getElementById('msg').getBoundingClientRect();" +
        "return JSON.stringify({cx:r.left+r.width/2,cy:r.top+r.height/2," +
        "bottom:r.bottom,iw:innerWidth,ih:innerHeight})})()"));
    const hBefore = vp.ih;
    const wb = await webViewBounds();
    const dpr = wb && vp.iw ? wb.w / vp.iw : 2;
    check("клавиатура: границы WebView в дампе найдены", !!wb, wb ? "" : "WebView в дампе нет");
    if (wb) {
      adb("shell", "input", "tap",
        String(Math.round(wb.x + vp.cx * dpr)), String(Math.round(wb.y + vp.cy * dpr)));
      let hAfter = hBefore;
      for (let a = 0; a < 20 && hAfter >= hBefore - 40; a++) {
        hAfter = Number(await cold.evalJs("innerHeight").catch(() => hAfter)) || hAfter;
        if (hAfter >= hBefore - 40) await sleep(500);
      }
      const rect = JSON.parse(await cold.evalJs(
        "(function(){var r=document.getElementById('msg').getBoundingClientRect();" +
          "return JSON.stringify({bottom:r.bottom,h:innerHeight,focused:" +
          "document.activeElement===document.getElementById('msg')})})()"));
      shot("ime-open");
      check(`клавиатура: окно сжалось над ней (innerHeight ${hBefore} → ${hAfter})`,
        hAfter < hBefore - 40);
      check(`клавиатура: поле ввода в видимой части (bottom ${rect.bottom} ≤ ${rect.h})`,
        rect.focused && rect.bottom <= rect.h + 1,
        rect.focused ? "" : "фокус в поле не встал");
      adb("shell", "input", "keyevent", "4"); // скрыть клавиатуру (IME гасит BACK раньше оверлея)
      let hBack = hAfter;
      for (let a = 0; a < 20 && hBack < hBefore - 40; a++) {
        hBack = Number(await cold.evalJs("innerHeight").catch(() => hBack)) || hBack;
        if (hBack < hBefore - 40) await sleep(500);
      }
      check(`«назад» скрыл клавиатуру — высота окна вернулась (${hBack})`,
        hBack >= hBefore - 40);
    }
    adb("shell", "settings", "put", "secure", "show_ime_with_hard_keyboard", "0");
  }

  // 12) обычное открытие оверлея — прежний режим со шапкой (appMode не протёк)
  const rN = Math.random().toString(36).slice(2, 8);
  await ui.invoke("mobile_web_open", { url: `${STAND}&n=${rN}`, incognito: false });
  let headerBack = false;
  for (let a = 0; a < 10 && !headerBack; a++) {
    headerBack = dumpNodes(await uiDump()).some((n) => n.desc === "Меню");
    if (!headerBack) await sleep(600);
  }
  check("обычный mobile_web_open: прежний режим со шапкой (desc «Меню»)", headerBack);

  // 13) чистый финал
  await ui.invoke("mobile_web_close", {});
  check("оверлей закрыт (mobile_web_close)", true);
  ov2?.close();
} catch (e) {
  exit = 1;
  console.error("СМОУК ПАЛ:", e.message);
} finally {
  // флаг soft-keyboard гасим всегда — эмулятор остаётся чистым для других стендов
  try { adb("shell", "settings", "put", "secure", "show_ime_with_hard_keyboard", "0"); } catch { }
  try { ui?.invoke("mobile_web_close", {}).catch(() => {}); } catch { /* уже закрыт */ }
  server.close();
  writeFileSync(OUT, JSON.stringify({
    started: new Date().toISOString(),
    serial: SERIAL, httpPort: HTTP_PORT, apk: APK, standUrl: STAND, appId,
    checks: results, allPassed: results.every((r) => r.ok),
  }, null, 2));
  const bad = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - bad}/${results.length} проверок прошло; результат: ${OUT}`);
  process.exit(exit || (bad ? 1 : 0));
}

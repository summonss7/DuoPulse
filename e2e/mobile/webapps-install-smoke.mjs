// E2E-смоук УСТАНОВКИ САЙТА ПРИЛОЖЕНИЕМ мобильной ветки (карточка
// duopulse-250, этап 3/3 duopulse-243): debug-APK на эмуляторе + CDP 9223
// (конвенция смоуков 144/165/245). Проверяет ПОЛНЫЙ пользовательский цикл:
//   - web-оверлей с локальной страницей стенда (манифест + PNG-иконка,
//     порт 8896 — вне Windows excluded-диапазонов);
//   - пейлоад меты assets/duopulse/webapp-meta.js в документе (doc-start,
//     маркер __dpWebappMeta) и probe после загрузки (подпись пункта меню
//     знает имя из манифеста — «Установить приложение «DP250 Stand App»»);
//   - пункт «📦 Установить приложение» нативного «⋮»-меню (uiautomator:
//     «⋮» по content-desc «Меню» — у стартового экрана «⋮» = «Настройки»,
//     маркер уникален именно за шапкой оверлея);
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
//   - системный «назад» (keyevent 4) закрывает оверлей, приложение живо
//     (pidof; мёртвая CDP-цель не отвечает);
//   - повторный запуск интентом — снова сайт в appMode; обычный
//     mobile_web_open — прежний режим со шапкой (проверка «appMode не
//     протекает в обычные сессии»).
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
  });
const shot = (name) => {
  const p = join(tmpdir(), `duopulse-250-${name}.png`);
  // Buffer без encoding: utf8 портила бинарные PNG (память mobile-smoke-traps)
  writeFileSync(p, execFileSync("adb", ["-s", SERIAL, "exec-out", "screencap", "-p"]));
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
<link rel="manifest" href="/manifest.json">
<link rel="icon" type="image/png" href="/icon.png" sizes="192x192">
<body><h1 id="h">DP250 webapp install stand</h1></body>`;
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
  adb("shell", "uiautomator", "dump", dumpPath);
  return adb("exec-out", "cat", dumpPath);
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

  // 4) ⋮-меню: пункт установки с именем из меты
  const menuOk = await uiTapText((n) => n.desc === "Меню" && n.clickable, "⋮ (Меню)");
  check("нативное «⋮»-меню открыто (content-desc «Меню»)", menuOk);
  let menuXml = "";
  if (menuOk) menuXml = await uiDump();
  check("⋮-меню содержит пункт «Установить приложение «" + APP_NAME + "»»",
    menuXml.includes("Установить приложение") && menuXml.includes(APP_NAME));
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

  // 10) системный «назад» закрывает оверлей, приложение живо
  adb("shell", "input", "keyevent", "4");
  await sleep(1500);
  const deadEval = await Promise.race([
    ov.evalJs("1").then(() => "alive").catch(() => "dead"),
    sleep(3000).then(() => "dead"),
  ]);
  const pid = adb("shell", "pidof", PKG).trim();
  check("«назад» закрыл оверлей (CDP-цель мертва), приложение живо (pidof)",
    deadEval === "dead" && pid.length > 0, `eval=${deadEval} pid=${pid ? "есть" : "нет"}`);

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

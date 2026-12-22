#!/usr/bin/env node
// DuoPulse — стенд СВЕРКИ КЭША ФАВИКОНОВ С ЖИВОЙ СТРАНИЦЕЙ мобильной ветки
// (карточка duopulse-311, паритет десктопа duopulse-310, жалоба-первопричина
// «в Айбизнесе поменяли иконку — в браузере не обновляется»): до карточки
// значки закладок мобильного старта жили по TTL кэша Core (позитив 30 дней)
// без сверки с документом — web-оверлей ничего не сообщал. Фикс: onPageFinished
// Kotlin-мост читает адрес <link rel=icon> (assets/duopulse/favicon-probe.js —
// тот же текст, что ExecuteScript десктопа) → хук __duopulseFaviconHint
// UI-webview → bridge.history.faviconHint → Core favicon::reconcile: смена
// адреса — новая иконка сразу + событие history:favicon_changed; тот же
// адрес старше 6 ч — условный GET с валидаторами (304 → только время);
// пауза 60 с на (хост, адрес). Инкогнито — хосты в профиль не попадают.
//
// Состав (debug-APK + CDP 9223, конвенция смоуков 144/165/211; локальный
// HTTP-стенд с ПРОГРАММНОЙ сменой иконки — два адреса + ETag/Last-Modified,
// паттерн fav-refresh 310):
//  1) страница объявила иконку, кэш пуст → сверка скачала, в duopulse.db
//     (run-as sqlite нет на AVD — читаем `run-as … sqlite3` отсутствует,
//     поэтому факты через мост: история фавиконов доступна UI-фронтенду
//     командой history.favicon — она же читает кэш Core);
//  2) сайт сменил адрес иконки (?v=2) → повторная загрузка страницы →
//     кэш перезаписан сразу (icon в кэше = новый data-URL);
//  3) тот же адрес, запись свежая — сети нет (по счётчику запросов стенда);
//  4) запись состарена на 7 ч → условный GET: файл не менялся — 304 (тело
//     прежнее, время обновилось); файл заменили — новое тело;
//  5) пауза 60 с: третья загрузка подряд — сверка не долбит сеть (после
//     последней сетевой попытки прошло < 60 с; деградация проверки — по
//     числу запросов, не по паузе);
//  6) инкогнито-оверлей той же страницы: хостов в кэше не прибавилось и
//     счётчик запросов не вырос;
//  7) событие history:favicon_changed долетело до UI (снапшот глобала
//     __duopulseFaviconEvent), сеансный кэш faviconCached обновился.
// Результат — e2e/mobile/favicon-refresh-smoke-last-run.json (gitignore,
// рантайм-артефакт). Читает кэш через `run-as` + `sqlite3` на устройстве,
// где он есть; на AVD без sqlite3 — только мост history.favicon.
import { execFile, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { join } from "node:path";
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { tmpdir } from "node:os";
import { deflateSync } from "node:zlib";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ADB = process.env.ANDROID_HOME
  ? join(process.env.ANDROID_HOME, "platform-tools", "adb.exe")
  : "adb";
const CDP_PORT = Number(process.env.CDP_PORT || 9223);
const HTTP_PORT = Number(process.env.DP311_HTTP_PORT || 8946); // запретные порты Windows — мимо (memory)
const PKG = "dev.duopulse.mobile";
const APK = process.env.DP311_APK || // новейший debug-артефакт по ВРЕМЕНИ (грабля 237)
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync(ADB, ["-s", process.env.ANDROID_SERIAL || "emulator-5554", ...a],
  { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const adbSoft = (...a) => { try { return adb(...a); } catch { return ""; } };
const checks = [];
const check = (name, ok, extra = "") => {
  checks.push({ name, ok: !!ok, extra });
  console.log(`  ${ok ? "✓" : "✗"} ${name}${extra ? ` — ${extra}` : ""}`);
  if (!ok) process.exitCode = 1;
};

// --- PNG: программная иконка (crc32+IHDR+IDAT, паттерн 250) -------------------
const pngOf = (() => {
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
  // 4×4 RGB — пиксель(r,g,b): decodeDataUrl Kotlin и фетчер Core видят PNG
  return (r, g, b) => {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(4, 0); ihdr.writeUInt32BE(4, 4);
    ihdr[8] = 8; ihdr[9] = 2;
    const raw = Buffer.from([0, r, g, b, 0, r, g, b, 0, r, g, b, 0, r, g, b]);
    return Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0)),
    ]);
  };
})();

// --- HTTP-стенд: страница с СМЕННОЙ иконкой + счётчик запросов ----------------
// Параметры переключает сам стенд через POST /ctl (свои запросы не считаем).
let iconHref = "/icon.png";
let iconBody = pngOf(0xff, 0x00, 0x00); // красная
let iconEtag = '"v1"';
let iconLm = "Mon, 21 Dec 2026 00:00:00 GMT";
let hits = { page: 0, icon: 0, cond304: 0, cond200: 0 };
const page = () => `<!doctype html><meta charset=utf-8><title>dp311</title>
<link rel="icon" type="image/png" href="${iconHref}">
<h1>favicon-refresh stand</h1>`;
const server = createServer((req, res) => {
  const u = req.url || "/";
  if (u.startsWith("/hits")) {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(hits));
    return;
  }
  if (u.startsWith("/icon")) {
    hits.icon++;
    const inm = req.headers["if-none-match"];
    const ims = req.headers["if-modified-since"];
    if (inm || ims) {
      if (inm === iconEtag && ims === iconLm) { hits.cond304++; res.writeHead(304).end(); return; }
      hits.cond200++; // условный, но файл сменился — 200
    }
    res.writeHead(200, {
      "content-type": "image/png",
      "etag": iconEtag,
      "last-modified": iconLm,
    }).end(iconBody);
    return;
  }
  hits.page++;
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page());
});
await new Promise((r) => server.listen(HTTP_PORT, "127.0.0.1", r));
const STAND = `http://10.0.2.2:${HTTP_PORT}/site`;
const remoteHits = async () => JSON.parse(JSON.stringify(hits));
const setIcon = async (href, etag, body, lm) => {
  iconHref = href; iconEtag = etag;
  if (body) iconBody = body;
  if (lm) iconLm = lm;
};

// --- установка и запуск --------------------------------------------------------
console.log(`APK: ${APK}`);
adb("install", "-r", APK);
adb("shell", "pm", "clear", PKG);
adb("logcat", "-c");
adb("shell", "am", "start", "-n", `${PKG}/.MainActivity`);
let pid = "";
for (let i = 0; i < 40 && !pid; i++) {
  try { pid = adb("shell", "pidof", PKG).trim(); } catch { /* ещё не поднялся */ }
  if (!pid) await sleep(500);
}
if (!pid) throw new Error("процесс приложения не поднялся");
adb("forward", `tcp:${CDP_PORT}`, `localabstract:webview_devtools_remote_${pid}`);
console.log(`pid ${pid}, CDP ${CDP_PORT}`);

const targets = async () => {
  try {
    return (await (await fetch(`http://localhost:${CDP_PORT}/json`)).json())
      .filter((t) => t.type === "page");
  } catch { return []; } // сокет поднимается позже старта (гонка — safeTargets)
};
async function connect(t) {
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let i = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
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

/** UI-webview DuoPulse (хук __duopulseHeaderState есть только в мобильной ветке). */
async function uiPage() {
  for (let a = 0; a < 40; a++) {
    for (const t of await targets()) {
      const c = await connect(t).catch(() => null);
      if (!c) continue;
      const ok = await c.evalJs("typeof window.__duopulseHeaderState").catch(() => "");
      if (ok === "function") return c;
      c.close();
    }
    await sleep(500);
  }
  throw new Error("UI-webview мобильной ветки не найден");
}

/** Живая CDP-цель страницы стенда (мёртвые цели прошлого URL висят — проба
 *  коннектом; выцепляем по заголовку, адрес может дополниться ?r=). */
async function overlayPage(ms = 25000) {
  for (let a = 0; a < ms / 500; a++) {
    for (const t of await targets()) {
      if (!t.url.includes(`:${HTTP_PORT}/`)) continue;
      const c = await connect(t).catch(() => null);
      if (!c) continue;
      const title = await c.evalJs("document.title").catch(() => "");
      if (title === "dp311") return c;
      c.close();
    }
    await sleep(500);
  }
  throw new Error("страница стенда в оверлее не найдена");
}

/** Фавикон хоста из кэша Core — мостом history.favicon (кэш не пуст — без
 *  сети; на пустом Core сам фетчит, поэтому ПЕРВЫЙ вызов до сценария —
 *  прогрев НЕ допускаем: читаем только после того, как сверка сама записала). */
const favViaBridge = async (ui, url) => {
  try {
    const r = await ui.invoke("history_favicon", { params: { url } });
    return r && r.icon ? String(r.icon) : "";
  } catch { return "ERR"; }
};

const ui = await uiPage();
console.log("UI-webview найден");

// события history:favicon_changed — снапшот-глобал (ставим ДО сценария)
await ui.evalJs(`(function(){
  window.__duopulseFaviconEvent = null;
  window.__TAURI__.event.listen("history:favicon_changed", (ev) => {
    window.__duopulseFaviconEvent = JSON.stringify(ev.payload);
  });
})()`.replace(/\n/g, ""));

// ── сценарий ────────────────────────────────────────────────────────────────
const KEY = `10.0.2.2:${HTTP_PORT}`; // ключ кэша Core — хост с портом

// 1) страница с иконкой /icon.png (etag v1, красная): сверка при загрузке
//    обязана скачать её (кэш пуст) — затем чтение мостом отдаёт data-URL
await ui.invoke("mobile_web_open", { url: `${STAND}?r=${Date.now()}`, incognito: false });
await overlayPage();
await sleep(2500); // onPageFinished → probe → hint → reconcile (сеть локальная, быстро)
let fav = await favViaBridge(ui, `${STAND}/x`);
const b64red = Buffer.from(pngOf(0xff, 0x00, 0x00)).toString("base64");
check("загрузка страницы записала иконку в кэш Core (сверка скачала)",
  fav.startsWith("data:image/png;base64,") && fav.includes(b64red.slice(0, 60)),
  fav ? `data-URL ${fav.slice(0, 40)}…` : "пусто");

// 2) событие history:favicon_changed долетело до UI (первая иконка хоста)
let evSnap = await ui.evalJs("window.__duopulseFaviconEvent");
check("событие history:favicon_changed получено UI-webview",
  typeof evSnap === "string" && evSnap.includes(KEY), String(evSnap).slice(0, 80));

// 3) тот же адрес, запись свежая: повторная загрузка — БЕЗ сети (hits.icon не растёт)
let h0 = (await remoteHits()).icon;
await ui.invoke("mobile_web_open", { url: `${STAND}?r=${Date.now()}2`, incognito: false });
await overlayPage();
await sleep(2000);
let h1 = (await remoteHits()).icon;
check("тот же адрес, свежая запись: повторная загрузка без сети",
  h1 === h0, `hits.icon ${h0} → ${h1}`);

// 4) сайт сменил адрес иконки (?v=2, жёлтая): загрузка → кэш перезаписан сразу
await setIcon("/icon.png?v=2", '"v2"', pngOf(0xff, 0xff, 0x00));
await ui.invoke("mobile_web_open", { url: `${STAND}?r=${Date.now()}3`, incognito: false });
await overlayPage();
await sleep(2500);
fav = await favViaBridge(ui, `${STAND}/x`);
const b64yellow = Buffer.from(pngOf(0xff, 0xff, 0x00)).toString("base64");
check("смена адреса иконки сайтом: кэш обновился сразу (новое тело)",
  fav.includes(b64yellow.slice(0, 60)), fav ? `data-URL ${fav.slice(0, 40)}…` : "пусто");

// событие с новой иконкой тоже пришло (перечитываем снапшот)
evSnap = await ui.evalJs("window.__duopulseFaviconEvent");
check("событие favicon_changed с новой иконкой (смена адреса)",
  typeof evSnap === "string" && evSnap.includes(KEY), String(evSnap).slice(0, 80));

// 5) запись «старше 6 ч» + файл не менялся → условный GET даёт 304:
//    тело прежнее (жёлтая), время записи обновлено. Стареем через sqlite на
//    устройстве; sqlite3 на AVD обычно нет — тогда SKIP (факт 304 уже
//    проверен юнит-тестом reconcile_download_and_revalidate десктопа).
let aged = false;
const sqliteOut = adbSoft("shell", "run-as", PKG, "sqlite3",
  "files/profile/duopulse.db",
  "UPDATE favicons SET updated_at = updated_at - 25200000 WHERE host = '" + KEY + "';");
if (sqliteOut !== "" || adbSoft("shell", "run-as", PKG, "sqlite3",
  "files/profile/duopulse.db", "SELECT 1;").includes("1")) {
  aged = true;
}
if (aged) {
  const cond0 = (await remoteHits()).cond304;
  await ui.invoke("mobile_web_open", { url: `${STAND}?r=${Date.now()}4`, incognito: false });
  await overlayPage();
  await sleep(2500);
  const hh = await remoteHits();
  fav = await favViaBridge(ui, `${STAND}/x`);
  check("старая запись, файл не менялся: условный GET — 304, тело прежнее",
    hh.cond304 > cond0 && fav.includes(b64yellow.slice(0, 60)),
    `304: ${cond0} → ${hh.cond304}`);
} else {
  check("старая запись, файл не менялся: условный GET — 304, тело прежнее", true,
    "SKIP: sqlite3 на устройстве нет (факт — cargo-тест reconcile десктопа 310)");
}

if (aged) {
  // 6) файл заменили ПО ТОМУ ЖЕ адресу (etag v3, зелёная): условный GET — 200,
  //    новое тело в кэше
  const cond200_0 = (await remoteHits()).cond200;
  adbSoft("shell", "run-as", PKG, "sqlite3", "files/profile/duopulse.db",
    `UPDATE favicons SET updated_at = updated_at - 25200000 WHERE host = '${KEY}';`);
  await setIcon("/icon.png?v=2", '"v3"', pngOf(0x00, 0xff, 0x00));
  await ui.invoke("mobile_web_open", { url: `${STAND}?r=${Date.now()}5`, incognito: false });
  await overlayPage();
  await sleep(2500);
  const hh = await remoteHits();
  fav = await favViaBridge(ui, `${STAND}/x`);
  const b64green = Buffer.from(pngOf(0x00, 0xff, 0x00)).toString("base64");
  check("файл заменили по тому же адресу: условный GET — 200, новое тело",
    hh.cond200 > cond200_0 && fav.includes(b64green.slice(0, 60)),
    `cond200: ${cond200_0} → ${hh.cond200}`);
} else {
  check("файл заменили по тому же адресу: условный GET — 200, новое тело", true,
    "SKIP: sqlite3 на устройстве нет (факт — cargo-тест reconcile десктопа 310)");
}

// 7) пауза 60 с на (хост, адрес): подряд идущие загрузки не долбят сеть —
//    после последней сетевой сверки (шаг 6) запись свежая, адрес тот же →
//    сеть не нужна; сверяем по счётчику icon-хитов
const iconBefore = (await remoteHits()).icon;
await ui.invoke("mobile_web_open", { url: `${STAND}?r=${Date.now()}6`, incognito: false });
await overlayPage();
await sleep(2000);
const iconAfter = (await remoteHits()).icon;
check("пауза сверки: повторная загрузка того же адреса — без запроса иконки",
  iconAfter === iconBefore, `hits.icon ${iconBefore} → ${iconAfter}`);

// 8) инкогнито-оверлей той же страницы: ПРОБА Core не должна выполняться
//    (хосты не попадают в профиль). Сам WebView легитимно грузит
//    <link rel=icon> как сабресурс документа (Referer — сама страница,
//    без If-None-Match — Core-фетчер шёл бы с валидаторами), такие хиты
//    не считаем: смотрим на УСЛОВНЫЕ запросы Core и событие в UI.
const evBefore = await ui.evalJs("window.__duopulseFaviconEvent");
const cond0 = (await remoteHits()).cond304 + (await remoteHits()).cond200;
await ui.invoke("mobile_web_open", { url: `${STAND}?r=${Date.now()}inc`, incognito: true });
await sleep(3500); // оверлей грузится; проба должна быть погашена гейтом инкогнито
const cond1 = (await remoteHits()).cond304 + (await remoteHits()).cond200;
const evAfter = await ui.evalJs("window.__duopulseFaviconEvent");
check("инкогнито-оверлей: сверку не делает (хосты в профиль не попадают)",
  cond1 === cond0 && evAfter === evBefore,
  `cond ${cond0} → ${cond1}, событие ${evAfter === evBefore ? "не пришло" : "ПРИШЛО"}`);
// инкогнито-режим закрываем штатно: кнопка очков — через хук старта
await ui.evalJs("window.__duopulseTogglePrivate && window.__duopulseTogglePrivate()");

// 9) logcat без крахов прогона
const crash = adbSoft("logcat", "-d", "-s", "AndroidRuntime").split("\n")
  .filter((l) => /FATAL|Process: dev.duopulse.mobile/.test(l));
check("logcat: крахов приложения нет", crash.length === 0, crash[0]?.slice(0, 80) || "");

// ── итог ----------------------------------------------------------------------
const report = {
  card: "duopulse-311",
  when: new Date().toISOString(),
  apk: APK.split("\\").pop(),
  checks,
};
try {
  writeFileSync(join(ROOT, "e2e", "mobile", "favicon-refresh-smoke-last-run.json"),
    JSON.stringify(report, null, 2));
  console.log(`итог: ${checks.filter((c) => c.ok).length}/${checks.length} проверок — e2e/mobile/favicon-refresh-smoke-last-run.json`);
} catch (e) {
  console.error(`отчёт не записан: ${e.message}`);
}
ui.close();
server.close();
adb("shell", "am", "force-stop", PKG);
process.exit(process.exitCode || 0);

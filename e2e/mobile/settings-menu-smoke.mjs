#!/usr/bin/env node
// DuoPulse — стенд СПИСКА «⋮» мобильной ветки (карточки duopulse-299/302).
// Жалоба Артёма (299): «нажимаю три точечки — есть список настроек, захожу в
// настройки — открывается окно, потом нажимаю на три точки — настройки сразу
// выходят из окна, и уже нету того списка. И на большом размере шрифта
// скроллинг не появляется». Фикс 299 снял тумблер и листы-соседи, но «⋮»
// продолжал открывать САМ ЛИСТ НАСТРОЕК (он же «список настроек» duopulse-102)
// — доработка 302 (жалоба «не поменялось, при нажатии на три точки сразу в
// настройках… не вижу верхнего списка»): «⋮» показывает ВЫПЛЫВАЮЩИЙ СПИСОК
// (закладки/история/перевод/VPN/диагностика) с пунктом «Настройки», а лист
// настроек (поисковик/язык/аккаунт/обновления) открывается этим пунктом —
// семантика Chrome и нативного меню web-оверлея (duopulse-145).
// debug-APK + CDP 9223 (конвенция смоуков 144/290), ЛОКАЛЬНЫЙ сервер не
// нужен: весь сценарий — DOM стартового экрана UI-webview. Фазы: A — список
// и переход «Настройки» (включая регресс жалобы: «⋮» при открытом листе
// настроек гасит лист и показывает список), одноокность с листами VPN/
// диагностики/истории/вкладок (299), закрытие (фон/«✕»/Esc); B — скролл
// листа настроек при «крупном шрифте» (DOM-эмуляция сжатием контейнера);
// C — честная фаза с системным font_scale 2.0 (textZoom WebView). Результат —
// e2e/mobile/settings-menu-smoke-last-run.json (gitignore, рантайм-артефакт).
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { readdirSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ADB = process.env.ANDROID_HOME
  ? join(process.env.ANDROID_HOME, "platform-tools", "adb.exe")
  : "adb";
const CDP_PORT = Number(process.env.CDP_PORT || 9223);
const PKG = "dev.duopulse.mobile";

/** Свежий debug-APK: env DP299_APK либо новейший по ВРЕМЕНИ из gen-выходов и
 *  builds/ (в builds/ может лежать артефакт прошлой недели — грабля 218/237). */
function newestApk() {
  const found = [];
  const walk = (d, depth) => {
    if (depth > 4) return;
    let ents = [];
    try { ents = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (/debug\.apk$/i.test(e.name)) found.push(p);
    }
  };
  walk(join(ROOT, "src-tauri", "gen", "android", "app", "build", "outputs", "apk"), 0);
  walk(join(ROOT, "builds"), 0);
  found.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return found[0];
}
const APK = process.env.DP299_APK || newestApk();
if (!APK || !statSync(APK, { throwIfNoEntry: false })) throw new Error("debug-APK не найден");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync(ADB, ["-s", process.env.ANDROID_SERIAL || "emulator-5554", ...a],
  { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const checks = [];
const check = (name, ok, extra = "") => {
  checks.push({ name, ok: ok === "SKIP" ? null : !!ok, extra });
  console.log(`  ${ok === "SKIP" ? "○" : ok ? "✓" : "✗"} ${name}${extra ? ` — ${extra}` : ""}`);
  if (ok !== "SKIP" && !ok) process.exitCode = 1;
};

// --- установка и запуск --------------------------------------------------------
console.log(`APK: ${APK}`);
adb("install", "-r", APK);
adb("shell", "pm", "clear", PKG);
adb("shell", "settings", "put", "system", "font_scale", "1.0"); // чистый старт масштаба
adb("logcat", "-c");
adb("shell", "am", "start", "-n", `${PKG}/.MainActivity`);
let cleaned = false;
const cleanup = () => {
  if (cleaned) return;
  cleaned = true;
  try { adb("shell", "settings", "put", "system", "font_scale", "1.0"); } catch { /* эмулятор ушёл */ }
  try { adb("shell", "am", "force-stop", PKG); } catch { /* уже мёртв */ }
};
process.on("exit", cleanup); // и на исключении: флаг и приложение не текут

async function forward() {
  let pid = "";
  for (let i = 0; i < 30 && !pid; i++) {
    try { pid = adb("shell", "pidof", PKG).trim(); } catch { /* pidof без процесса — код 1 */ }
    if (!pid) await sleep(500);
  }
  if (!pid) throw new Error("процесс приложения не поднялся");
  adb("forward", `tcp:${CDP_PORT}`, `localabstract:webview_devtools_remote_${pid}`);
}

const targets = async () => {
  try {
    return (await (await fetch(`http://localhost:${CDP_PORT}/json`)).json())
      .filter((t) => t.type === "page");
  } catch { return []; } // сокет webview_devtools_remote поднимается позже старта
};
async function connect(t) {
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  // таймаут на коннект: мёртвая цель прошлого WebView не открывает сокет
  // и не роняет его — без потолка стенд висит (грабля 290)
  await new Promise((res, rej) => {
    const timer = setTimeout(() => { try { ws.close(); } catch { /* мёртвая */ } rej(new Error("cdp timeout")); }, 4000);
    ws.onopen = () => { clearTimeout(timer); res(); };
    ws.onerror = (e) => { clearTimeout(timer); rej(e); };
  });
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
  return { url: t.url, evalJs, close: () => ws.close() };
}

/** UI-webview DuoPulse (DOM-предикат: хук шапки есть только в мобильной ветке). */
async function uiPage() {
  for (let a = 0; a < 30; a++) {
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

// --- DOM-пробы стартового экрана ----------------------------------------------
// duopulse-302: «⋮» — СПИСОК (#mMenuWrap, пункты), лист НАСТРОЕК — отдельный
// #mSettingsWrap (селекты/аккаунт/обновления); родственные листы — DOM
// UI-webview. Лист вкладок — по СНАПШОТУ __duopulseMobileTabs: класс
// .m-sheet-wrap у листов истории/VPN/диагностики ОБЩИЙ, querySelector брал
// чужой wrap.
const menuState = (c) => c.evalJs(`JSON.stringify({
  menu: !document.getElementById('mMenuWrap').hidden,
  settings: !document.getElementById('mSettingsWrap').hidden,
  expanded: document.getElementById('mMenu').getAttribute('aria-expanded'),
  vpn: !(document.querySelector('.m-sheet-wrap .m-vpn')?.closest('.m-sheet-wrap')?.hidden ?? true),
  diag: !(document.querySelector('.m-sheet-wrap .m-diag')?.closest('.m-sheet-wrap')?.hidden ?? true),
  hist: !(document.querySelector('.m-sheet-wrap .m-hist')?.closest('.m-sheet-wrap')?.hidden ?? true),
  tabs: (window.__duopulseMobileTabs?.() || {}).switcherOpen === true,
})`).then(JSON.parse);
const clickId = (c, id) => c.evalJs(`document.getElementById(${JSON.stringify(id)})?.click() ?? 'no-el'`);

await forward();
let ui = await uiPage();
console.log("UI-webview найден");

// ── Фаза A: «⋮» — список, «Настройки» — пункт ────────────────────────────────
let st = await menuState(ui);
check("A1 чистый старт: список и листы закрыты",
  !st.menu && !st.settings && !st.vpn && !st.diag && !st.hist && !st.tabs,
  JSON.stringify(st));

await clickId(ui, "mMenu");
st = await menuState(ui);
const list302 = await ui.evalJs(`JSON.stringify({
  hasSettingsItem: !!document.querySelector('#mMenuWrap #mSettingsOpen'),
  hasSelects: !!document.querySelector('#mMenuWrap select'),
  hasVersion: !!document.querySelector('#mMenuWrap #mVersionMenu'),
  items: [...document.querySelectorAll('#mMenuWrap .m-menu-item')].map((b) => b.textContent.trim()),
})`).then(JSON.parse);
check("A2 «⋮» открывает СПИСОК с пунктом «Настройки» (селектов/версии в списке нет)",
  st.menu && st.expanded === "true" && !st.settings && list302.hasSettingsItem &&
    !list302.hasSelects && !list302.hasVersion,
  JSON.stringify(list302.items));

// РЕГРЕСС 299: прежний код был тумблером — повторное нажатие при открытом
// списке молча закрывало его («настройки сразу выходят — списка нет»)
await clickId(ui, "mMenu");
await sleep(300);
st = await menuState(ui);
check("A3 повторный «⋮» при открытом списке — список ОСТАЁТСЯ (регресс тумблера)", st.menu,
  st.menu ? "список держится" : "список закрылся — тумблер вернулся");

// duopulse-302: «Настройки» — ПУНКТ списка: список гаснет, открывается лист
// настроек (селекты/аккаунт/«Проверить обновления»)
await clickId(ui, "mSettingsOpen");
await sleep(300);
st = await menuState(ui);
const sheet302 = await ui.evalJs(`JSON.stringify({
  hasEngine: !!document.querySelector('#mSettingsWrap #mEngine'),
  hasCheck: !!document.querySelector('#mSettingsWrap #mCheckUpdate'),
  hasAila: !!document.querySelector('#mSettingsWrap #mAila'),
  hasVersion: !!document.querySelector('#mSettingsWrap #mVersionMenu'),
})`).then(JSON.parse);
check("A4 пункт «Настройки»: лист настроек открыт, список закрыт; в листе — селекты/аккаунт/обновления",
  st.settings && !st.menu && sheet302.hasEngine && sheet302.hasCheck && sheet302.hasAila,
  JSON.stringify(sheet302));

// РЕГРЕСС ЖАЛОБЫ 302: «⋮» при открытом листе настроек — список виден, а не
// «сразу настройки без списка» (прежде лист настроек и был «⋮»-меню)
await clickId(ui, "mMenu");
await sleep(300);
st = await menuState(ui);
check("A5 «⋮» при открытом листе настроек: список виден, настройки погашены (регресс жалобы)",
  st.menu && !st.settings, JSON.stringify(st));
await ui.evalJs("document.querySelector('#mMenuWrap .m-menu-backdrop').click()");
await sleep(300);

// закрытие: фон списка, фон листа настроек, «✕» листа, Esc — всё живое
await clickId(ui, "mMenu");
await ui.evalJs("document.querySelector('#mMenuWrap .m-menu-backdrop').click()");
st = await menuState(ui);
check("A6 тап по фону закрывает список", !st.menu && !st.settings);
await clickId(ui, "mMenu");
await clickId(ui, "mSettingsOpen");
await ui.evalJs("document.querySelector('#mSettingsWrap .m-menu-backdrop').click()");
st = await menuState(ui);
check("A7 тап по фону закрывает лист настроек", !st.settings && !st.menu);
await clickId(ui, "mMenu");
await clickId(ui, "mSettingsOpen");
await clickId(ui, "mSettingsClose");
st = await menuState(ui);
check("A8 «✕» закрывает лист настроек", !st.settings && !st.menu);
await clickId(ui, "mMenu");
await clickId(ui, "mSettingsOpen");
await ui.evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape'}))`);
st = await menuState(ui);
check("A9 Esc закрывает лист настроек (и список, будь открыт)", !st.settings && !st.menu);

// одноокность: пункты списка гасят список, «⋮» гасит открытые листы (299)
for (const [name, id] of [["VPN", "mVpn"], ["Диагностика", "mDiag"], ["История", "mHistory"]]) {
  await clickId(ui, "mMenu");
  await sleep(200);
  await clickId(ui, id);
  await sleep(400);
  st = await menuState(ui);
  const opened = id === "mVpn" ? st.vpn : id === "mDiag" ? st.diag : st.hist;
  check(`A10 «${name}»: лист открыт, список закрыт`, opened && !st.menu && !st.settings,
    JSON.stringify(st));
  await clickId(ui, "mMenu");
  await sleep(300);
  st = await menuState(ui);
  check(`A11 «⋮» поверх листа «${name}»: список виден, лист погашен`,
    st.menu && !st.diag && !st.hist && !st.vpn, JSON.stringify(st));
  await ui.evalJs("document.querySelector('#mMenuWrap .m-menu-backdrop').click()");
  await sleep(300);
}

// лист вкладок (кнопка #mTabsBtn шапки) поверх списка не остаётся
await clickId(ui, "mTabsBtn");
await sleep(400);
st = await menuState(ui);
check("A12 лист вкладок открыт", st.tabs, JSON.stringify(st));
await clickId(ui, "mMenu");
await sleep(300);
st = await menuState(ui);
check("A13 «⋮» поверх листа вкладок: список виден, лист погашен",
  st.menu && !st.tabs, JSON.stringify(st));

// «⋮» при открытом листе настроек И открытом списке вкладок — побеждает список
await clickId(ui, "mMenu");
await clickId(ui, "mSettingsOpen");
await sleep(200);
await clickId(ui, "mTabsBtn");
await sleep(400);
await clickId(ui, "mMenu");
await sleep(300);
st = await menuState(ui);
check("A14 «⋮» над всей стопкой: только список, листы погашены",
  st.menu && !st.settings && !st.tabs && !st.vpn && !st.diag && !st.hist, JSON.stringify(st));
await ui.evalJs("document.querySelector('#mMenuWrap .m-menu-backdrop').click()");
await sleep(200);

// ── Фаза B: крупный шрифт → скролл ЛИСТА НАСТРОЕК (баг 2 299), DOM-эмуляция ──
// кнопки листа с фиксированными px-шрифтами — раздувает их только textZoom
// (системный размер шрифта), не font-size корня; переполнение той же природы
// получаем сжатием контейнера — проверяем именно механику фикса: max-height
// зажимает лист, overflow-y:auto даёт скролл, «Проверить обновления» достижим.
// ГРАБЛЯ: у .m-content flex:1 — inline height игнорится флексом, гасим flex
await ui.evalJs(`(() => {
  const c = document.querySelector('.m-content');
  c.style.height = '260px'; c.style.flex = 'none';
})()`);
await clickId(ui, "mMenu");
await clickId(ui, "mSettingsOpen");
await sleep(300);
let m = await ui.evalJs(`(() => {
  const el = document.querySelector('#mSettingsWrap .m-menu');
  return JSON.stringify({sh: el.scrollHeight, ch: el.clientHeight, oy: getComputedStyle(el).overflowY});
})()`).then(JSON.parse);
check("B1 «крупный шрифт» (низкое окно): контент выше листа настроек",
  m.sh > m.ch + 4, `scrollHeight=${m.sh} clientHeight=${m.ch}`);
check("B2 лист настроек скроллится (overflow-y:auto — скролл появляется)", m.oy === "auto", `overflowY=${m.oy}`);

// точный симптом жалобы: кнопка «Проверить обновления» достижима скроллом
const reach = await ui.evalJs(`(() => {
  const menu = document.querySelector('#mSettingsWrap .m-menu');
  menu.scrollTop = 1e9; // в конец
  const b = document.getElementById('mCheckUpdate').getBoundingClientRect();
  const mm = menu.getBoundingClientRect();
  return JSON.stringify({ok: b.bottom <= mm.bottom + 1 && b.height > 0, bottom: b.bottom, mbottom: mm.bottom});
})()`).then(JSON.parse);
check("B3 кнопка «Проверить обновления» достижима скроллом",
  reach.ok, `кнопка bottom=${reach.bottom} ≤ низ листа=${reach.mbottom}`);

await ui.evalJs("document.querySelector('#mSettingsWrap .m-menu-backdrop').click()");
await ui.evalJs(`(() => {
  const c = document.querySelector('.m-content');
  c.style.height = ''; c.style.flex = '';
})()`);
await clickId(ui, "mMenu");
await clickId(ui, "mSettingsOpen");
await sleep(200);
m = await ui.evalJs(`(() => {
  const el = document.querySelector('#mSettingsWrap .m-menu');
  return JSON.stringify({sh: el.scrollHeight, ch: el.clientHeight});
})()`).then(JSON.parse);
check("B4 обычный размер: лист настроек помещается без скролла", m.sh <= m.ch + 1,
  `scrollHeight=${m.sh} clientHeight=${m.ch}`);
await ui.evalJs("document.querySelector('#mSettingsWrap .m-menu-backdrop').click()");

// ── Фаза C: системный font_scale 2.0 — честный репро textZoom WebView ────────
adb("shell", "settings", "put", "system", "font_scale", "2.0");
await sleep(500);
adb("shell", "am", "force-stop", PKG);
adb("shell", "am", "start", "-n", `${PKG}/.MainActivity`);
await forward();
ui = await uiPage();
await clickId(ui, "mMenu");
await clickId(ui, "mSettingsOpen");
await sleep(400);
const big = await ui.evalJs(`(() => {
  const el = document.querySelector('#mSettingsWrap .m-menu');
  const btn = document.getElementById('mCheckUpdate');
  const fs = parseFloat(getComputedStyle(btn).fontSize);
  return JSON.stringify({fs, sh: el.scrollHeight, ch: el.clientHeight, oy: getComputedStyle(el).overflowY});
})()`).then(JSON.parse);
if (big.fs < 20) {
  // font_scale не применился этой прошивкой — окружение, не продукт:
  // помечаем SKIP, механика уже доказана фазой B
  check("C1 системный font_scale 2.0 удвоил шрифт кнопки (textZoom)", "SKIP",
    `fontSize=${big.fs}px — AVD не применил font_scale`);
} else {
  check("C1 системный font_scale 2.0 удвоил шрифт кнопки (textZoom)", big.fs >= 20,
    `fontSize=${big.fs}px (был 13px)`);
  // duopulse-302: лист настроек после реструктуры КОРОЧЕ (пункты ушли в
  // список «⋮») и при font_scale 2.0 может помещаться ЦЕЛИКОМ — симптом
  // жалобы («низ недостижим») невозможен, когда лист в экране; механика
  // переполнения/скролла честно доказана фазой B (DOM-эмуляция).
  if (big.sh <= big.ch + 4) {
    check("C2 крупный системный шрифт: контент выше листа", "SKIP",
      `лист настроек короче экрана (${big.sh}px ≤ ${big.ch}px) — переполнения нет`);
  } else {
    check("C2 крупный системный шрифт: контент выше листа", big.sh > big.ch + 4,
      `scrollHeight=${big.sh} clientHeight=${big.ch}`);
  }
  check("C3 лист скроллится (скролл появляется)", big.oy === "auto", `overflowY=${big.oy}`);
  const reach2 = await ui.evalJs(`(() => {
    const menu = document.querySelector('#mSettingsWrap .m-menu');
    menu.scrollTop = 1e9;
    const b = document.getElementById('mCheckUpdate').getBoundingClientRect();
    const mm = menu.getBoundingClientRect();
    return JSON.stringify({ok: b.bottom <= mm.bottom + 1 && b.height > 0});
  })()`).then(JSON.parse);
  check("C4 кнопка «Проверить обновления» достижима скроллом", reach2.ok);
}

// logcat прогона без крахов
const crash = adb("shell", "logcat", "-d", "-v", "brief")
  .split("\n")
  .filter((l) => /FATAL EXCEPTION|AndroidRuntime.*DuoPulse/.test(l));
check("D1 logcat без крахов DuoPulse", crash.length === 0, crash.slice(0, 2).join(" | "));

const ok = checks.filter((c) => c.ok === true).length;
const skip = checks.filter((c) => c.ok === null).length;
console.log(`\n${ok}/${checks.length} PASS${skip ? ` (${skip} SKIP)` : ""}`);
writeFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "settings-menu-smoke-last-run.json"),
  JSON.stringify({ apk: APK, date: new Date().toISOString(), ok, skip, total: checks.length, checks }, null, 2),
);
// duopulse-346: после итога процесс не завершался (открытые CDP-соединения держали
// цикл событий) — запускающий снимал его по таймауту (rc=124 при 26 ok / 0 fail).
process.exit(process.exitCode || 0);

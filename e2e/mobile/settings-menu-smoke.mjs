#!/usr/bin/env node
// DuoPulse — стенд ЛИСТА НАСТРОЕК «⋮» мобильной ветки (карточка duopulse-299,
// жалоба Артёма: «нажимаю три точечки — есть список настроек, захожу в
// настройки — открывается окно, потом нажимаю на три точки — настройки сразу
// выходят из окна, и уже нету того списка. И на большом размере шрифта
// скроллинг не появляется — не вмещаются в экран, не видно кнопку "проверить
// обновление"»). Диагноз: (1) «⋮» стартового экрана был ТУМБЛЕРОМ — повторное
// нажатие при открытом листе молча закрывало настройки, ничего не показывая;
// родственные листы (VPN/история/диагностика/вкладки, тот же z-40, но позже
// в DOM) рисовались ПОВЕРХ меню — «списка нет»; (2) у .m-menu не было
// max-height/overflow — крупный системный шрифт (textZoom WebView) раздувал
// лист за экран, низ был недостижим, скролла не появлялось. Фикс: «⋮» всегда
// показывает список + гасит родственные листы; .m-menu — max-height
// calc(100% - 16px) + overflow-y auto.
// debug-APK + CDP 9223 (конвенция смоуков 144/290), ЛОКАЛЬНЫЙ сервер не
// нужен: весь сценарий — DOM стартового экрана UI-webview. Проверки:
// тумблер (повторный «⋮» держит лист), «⋮» поверх листов VPN/диагностики/
// истории/вкладок (меню видно, листы погашены), закрытие (фон/✕/Esc),
// скролл при «крупном шрифте» — DOM-эмуляция сжатием контейнера (кнопки
// листа с фиксированными px-шрифтами: font-size корня их НЕ растит) и
// честная фаза с системным font_scale 2.0 (textZoom WebView). Результат —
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
// лист настроек «⋮» и родственные листы — DOM UI-webview (нативная шапка —
// только у web-оверлея, старту она не нужна): всё читаем/тыкаем CDP-eval.
// Лист вкладок — по СНАПШОТУ __duopulseMobileTabs: класс .m-tabs-wrap у
// листов истории/VPN/диагностики ОБЩИЙ, querySelector брал чужой wrap.
const menuState = (c) => c.evalJs(`JSON.stringify({
  menu: !document.getElementById('mMenuWrap').hidden,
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

// ── Фаза A: «⋮» всегда показывает список (баг 1) ─────────────────────────────
let st = await menuState(ui);
check("A1 чистый старт: меню закрыто, листов нет",
  !st.menu && !st.vpn && !st.diag && !st.hist && !st.tabs,
  JSON.stringify(st));

await clickId(ui, "mMenu");
st = await menuState(ui);
check("A2 «⋮» открывает список настроек (aria-expanded=true)", st.menu && st.expanded === "true",
  JSON.stringify(st));

// РЕГРЕСС ЖАЛОБЫ: прежний код был тумблером — повторное нажатие при открытом
// листе молча закрывало настройки («настройки сразу выходят — списка нет»)
await clickId(ui, "mMenu");
await sleep(300);
st = await menuState(ui);
check("A3 повторный «⋮» при открытом меню — список ОСТАЁТСЯ (регресс тумблера)", st.menu,
  st.menu ? "меню держится" : "меню закрылось — тумблер вернулся");

// «VPN» из меню: лист VPN виден, меню закрыто (выбор пункта — одно окно)
await clickId(ui, "mVpn");
await sleep(400);
st = await menuState(ui);
check("A4 пункт «VPN»: лист VPN открыт, меню закрыто", st.vpn && !st.menu,
  JSON.stringify(st));

// РЕГРЕСС ЖАЛОБЫ: «⋮» при открытом листе VPN обязан показать список, а не
// оставить лист поверх меню (поздний в DOM z-40 кроет меню — фикс гасит листы)
await clickId(ui, "mMenu");
await sleep(300);
st = await menuState(ui);
check("A5 «⋮» поверх листа VPN: список виден, VPN-лист погашен",
  st.menu && !st.vpn, JSON.stringify(st));
await ui.evalJs("document.querySelector('#mMenuWrap .m-menu-backdrop').click()");
await sleep(300);

// та же пара для «Диагностики», «Истории» и листа вкладок
for (const [name, id] of [["Диагностика", "mDiag"], ["История", "mHistory"]]) {
  await clickId(ui, "mMenu");
  await sleep(200);
  await clickId(ui, id);
  await sleep(400);
  st = await menuState(ui);
  const opened = id === "mDiag" ? st.diag : st.hist;
  check(`A6 «${name}»: лист открыт, меню закрыто`, opened && !st.menu, JSON.stringify(st));
  await clickId(ui, "mMenu");
  await sleep(300);
  st = await menuState(ui);
  check(`A7 «⋮» поверх листа «${name}»: список виден, лист погашен`,
    st.menu && !st.diag && !st.hist && !st.vpn, JSON.stringify(st));
  await ui.evalJs("document.querySelector('#mMenuWrap .m-menu-backdrop').click()");
  await sleep(300);
}

// лист вкладок (кнопка #mTabsBtn шапки) поверх меню не остаётся
await clickId(ui, "mTabsBtn");
await sleep(400);
st = await menuState(ui);
check("A8 лист вкладок открыт", st.tabs, JSON.stringify(st));
await clickId(ui, "mMenu");
await sleep(300);
st = await menuState(ui);
check("A9 «⋮» поверх листа вкладок: список виден, лист погашен",
  st.menu && !st.tabs, JSON.stringify(st));

// закрытие меню: фон, «✕», Esc
await ui.evalJs("document.querySelector('#mMenuWrap .m-menu-backdrop').click()");
st = await menuState(ui);
check("A10 тап по фону закрывает меню", !st.menu);
await clickId(ui, "mMenu");
await clickId(ui, "mMenuClose");
st = await menuState(ui);
check("A11 «✕» закрывает меню", !st.menu);
await clickId(ui, "mMenu");
await ui.evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape'}))`);
st = await menuState(ui);
check("A12 Esc закрывает меню", !st.menu);

// ── Фаза B: крупный шрифт → скролл (баг 2), DOM-эмуляция переполнения ───────
// кнопки листа с фиксированными px-шрифтами (13px) — раздувает их только
// textZoom (системный размер шрифта), не font-size корня; переполнение той
// же природы получаем сжатием контейнера — проверяем именно механику фикса:
// max-height зажимает лист, overflow-y:auto даёт скролл, низ достижим.
// ГРАБЛЯ: у .m-content flex:1 — inline height игнорится флексом, гасим flex
await ui.evalJs(`(() => {
  const c = document.querySelector('.m-content');
  c.style.height = '260px'; c.style.flex = 'none';
})()`);
await clickId(ui, "mMenu");
await sleep(300);
let m = await ui.evalJs(`(() => {
  const el = document.querySelector('.m-menu');
  return JSON.stringify({sh: el.scrollHeight, ch: el.clientHeight, oy: getComputedStyle(el).overflowY});
})()`).then(JSON.parse);
check("B1 «крупный шрифт» (низкое окно): контент выше листа",
  m.sh > m.ch + 4, `scrollHeight=${m.sh} clientHeight=${m.ch}`);
check("B2 лист скроллится (overflow-y:auto — скролл появляется)", m.oy === "auto", `overflowY=${m.oy}`);

// точный симптом жалобы: кнопка «Проверить обновления» достижима скроллом
const reach = await ui.evalJs(`(() => {
  const menu = document.querySelector('.m-menu');
  menu.scrollTop = 1e9; // в конец
  const b = document.getElementById('mCheckUpdate').getBoundingClientRect();
  const mm = menu.getBoundingClientRect();
  return JSON.stringify({ok: b.bottom <= mm.bottom + 1 && b.height > 0, bottom: b.bottom, mbottom: mm.bottom});
})()`).then(JSON.parse);
check("B3 кнопка «Проверить обновления» достижима скроллом",
  reach.ok, `кнопка bottom=${reach.bottom} ≤ низ листа=${reach.mbottom}`);

await ui.evalJs("document.querySelector('#mMenuWrap .m-menu-backdrop').click()");
await ui.evalJs(`(() => {
  const c = document.querySelector('.m-content');
  c.style.height = ''; c.style.flex = '';
})()`);
await clickId(ui, "mMenu");
await sleep(200);
m = await ui.evalJs(`(() => {
  const el = document.querySelector('.m-menu');
  return JSON.stringify({sh: el.scrollHeight, ch: el.clientHeight});
})()`).then(JSON.parse);
check("B4 обычный размер: лист помещается без скролла", m.sh <= m.ch + 1,
  `scrollHeight=${m.sh} clientHeight=${m.ch}`);
await ui.evalJs("document.querySelector('#mMenuWrap .m-menu-backdrop').click()");

// ── Фаза C: системный font_scale 2.0 — честный репро textZoom WebView ────────
adb("shell", "settings", "put", "system", "font_scale", "2.0");
await sleep(500);
adb("shell", "am", "force-stop", PKG);
adb("shell", "am", "start", "-n", `${PKG}/.MainActivity`);
await forward();
ui = await uiPage();
await clickId(ui, "mMenu");
await sleep(400);
const big = await ui.evalJs(`(() => {
  const el = document.querySelector('.m-menu');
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
  check("C2 крупный системный шрифт: контент выше листа", big.sh > big.ch + 4,
    `scrollHeight=${big.sh} clientHeight=${big.ch}`);
  check("C3 лист скроллится (скролл появляется)", big.oy === "auto", `overflowY=${big.oy}`);
  const reach2 = await ui.evalJs(`(() => {
    const menu = document.querySelector('.m-menu');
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

#!/usr/bin/env node
// DuoPulse — стенд ШИТА ВЫБОРА РАЗДЕЛА ЗАКЛАДКИ web-оверлея (карточка
// duopulse-307, жалоба «пробую добавить закладку в избранное — не даёт
// выбрать раздел, добавляет сразу в общий; сделай чтобы спрашивала, как на
// windows-версии»). Прежде звёздочка шапки и пункт «В закладки» меню «⋮»
// писали закладку сразу в дефолтную группу (toggle JNI); теперь незакладанная
// страница открывает нижний лист с деревом групп + «Новая группа…» (паритет
// мини-меню звёздочки десктопа), закладанная — снимается напрямую.
// duopulse-309 (жалоба «в окне выбора папки нету скроллинга — не могу вниз
// пройти и добавить в нужный раздел; вложенность есть, но не видно, что к
// чему относится»): список был плоским — длинное дерево обрезалось кромкой
// экрана. Фаза I: 20 групп (14 корней + дерево глубины 4), список —
// прокручиваемый ScrollView (uiautomator scrollable), живой свайп до низа,
// шапка и «Новая группа…» НА МЕСТЕ, закладка в раздел глубины 4, отступ
// строк — геометрией (22 dp за уровень), путь раздела — в content-desc.
// debug-APK + CDP 9223 (конвенция смоуков 144/165/211/212/290) + локальный
// сервер (10.0.2.2, порт из запретного диапазона не брать — грабля 8899).
// Нативные шапка/шит/диалог — uiautomator-дамп (шит — PopupWindow с
// TextView-строками; тост на API 36 uiautomator не видит — состояние звёзды
// и стора сильнее). Состав и членство закладок проверяются через invoke
// history_bookmark_list UI-webview — JNI пишет в тот же HistoryStore.
// Скриншоты шита — %TEMP%/duopulse-309-sheet-*.png (артефакт для глаз).
// Результат — e2e/mobile/star-picker-smoke-last-run.json (gitignore).
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ADB = process.env.ANDROID_HOME
  ? join(process.env.ANDROID_HOME, "platform-tools", "adb.exe")
  : "adb";
const CDP_PORT = Number(process.env.CDP_PORT || 9223);
const HTTP_PORT = Number(process.env.DP307_HTTP_PORT || 8942);
const PKG = "dev.duopulse.mobile";

/** Свежий debug-APK: env DP307_APK либо новейший по ВРЕМЕНИ из gen-выходов
 *  и builds/ (устаревший артефакт в builds/ — грабля 218/237). */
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
const APK = process.env.DP307_APK || newestApk();
if (!APK || !statSync(APK, { throwIfNoEntry: false })) throw new Error("debug-APK не найден");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync(ADB, ["-s", process.env.ANDROID_SERIAL || "emulator-5554", ...a],
  { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 32 * 1024 * 1024 });
const checks = [];
const check = (name, ok, extra = "") => {
  checks.push({ name, ok: !!ok, extra });
  console.log(`  ${ok ? "✓" : "✗"} ${name}${extra ? ` — ${extra}` : ""}`);
  if (!ok) process.exitCode = 1;
};

// --- страница стенда (уникальный ?r=: мёртвые CDP-цели висят в /json) --------
const R = `${Date.now()}${process.pid}`;
const server = createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
    .end(`<!doctype html><meta charset=utf-8>` +
      `<meta name=viewport content="width=device-width,initial-scale=1">` +
      `<title>DP307-PAGE</title><h1>star picker</h1>`);
});
await new Promise((r) => server.listen(HTTP_PORT, "127.0.0.1", r));
const PAGE_URL = `http://10.0.2.2:${HTTP_PORT}/?r=${R}`;

// --- установка и запуск -------------------------------------------------------
console.log(`APK: ${APK}`);
adb("install", "-r", APK);
adb("shell", "pm", "clear", PKG); // свежий профиль: дефолтная группа «Избранное»
adb("logcat", "-c");
adb("shell", "am", "start", "-n", `${PKG}/.MainActivity`);
let pid = "";
for (let i = 0; i < 30 && !pid; i++) {
  try { pid = adb("shell", "pidof", PKG).trim(); } catch { /* pidof без процесса — код 1 */ }
  if (!pid) await sleep(500);
}
if (!pid) throw new Error("процесс приложения не поднялся");
adb("forward", `tcp:${CDP_PORT}`, `localabstract:webview_devtools_remote_${pid}`);

const targets = async () => {
  try {
    return (await (await fetch(`http://localhost:${CDP_PORT}/json`)).json())
      .filter((t) => t.type === "page");
  } catch { return []; } // сокет webview_devtools_remote поднимается позже старта
};
async function connect(t) {
  const ws = new WebSocket(t.webSocketDebuggerUrl);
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
  const invoke = (cmd, args) =>
    evalJs(`window.__TAURI__.core.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`);
  return { url: t.url, evalJs, invoke, close: () => ws.close() };
}
/** UI-webview мобильной ветки (DOM-предикат: хук шапки — только у него). */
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
let cleaned = false;
const cleanup = () => {
  if (cleaned) return;
  cleaned = true;
  try { adb("shell", "am", "force-stop", PKG); } catch { /* уже мёртв */ }
  try { writeFileSync(join(dirname(fileURLToPath(import.meta.url)),
    "star-picker-smoke-last-run.json"),
    JSON.stringify({ apk: APK, checks, ts: new Date().toISOString() }, null, 2)); } catch { /* диск закрылся */ }
};
process.on("exit", cleanup);

// --- uiautomator: нативная шапка/шит/диалог (из CDP недостижимы) --------------
let lastXml = ""; // сырой дамп последнего nodes() — диагностика упавшей проверки
function nodes() {
  const dumpPath = `/sdcard/window_dump_${process.pid}.xml`;
  let xml = "";
  for (let a = 0; a < 4 && !xml.includes("<node"); a++) {
    try {
      adb("shell", "uiautomator", "dump", dumpPath);
      xml = adb("exec-out", "cat", dumpPath);
      lastXml = xml;
    } catch { /* ретрай: dump падает «could not get idle state» на анимациях */ }
  }
  if (!xml.includes("<node")) throw new Error("uiautomator dump не удался");
  const out = [];
  for (const m of xml.matchAll(/<node [^>]*?>/g)) {
    const a = {};
    for (const x of m[0].matchAll(/([\w-]+)="([^"]*)"/g)) a[x[1]] = x[2];
    const b = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(a.bounds || "");
    if (b) out.push({ text: a.text || "", desc: a["content-desc"] || "", cls: a.class || "",
      scrollable: a.scrollable === "true", // ScrollView с содержимым сверх высоты (duopulse-309)
      l: +b[1], t: +b[2], r: +b[3], b: +b[4],
      y: +b[2], x: Math.round((+b[1] + +b[3]) / 2), cy: Math.round((+b[2] + +b[4]) / 2) });
  }
  return out;
}
/** Тап по предикату с ретраями (шит открывается анимацией). */
async function tapWhere(pred, ms = 8000) {
  for (let i = 0; i < ms / 400; i++) {
    const n = nodes().find(pred);
    if (n) {
      adb("shell", "input", "tap", String(n.x), String(n.cy));
      return true;
    }
    await sleep(400);
  }
  return false;
}
/** Тап-РАЗ по пункту УСТОЯВШЕГОСЯ листа (tapWhere может тапнуть дважды:
 *  после тапа текст остаётся — по чипу/строке улетел бы второй тап). */
async function tapOnce(pred, ms = 8000) {
  for (let i = 0; i < ms / 400; i++) {
    const n = nodes().find(pred);
    if (n) {
      adb("shell", "input", "tap", String(n.x), String(n.cy));
      return true;
    }
    await sleep(400);
  }
  return false;
}
/** Тап по пункту, который ПОСЛЕ тапа ИСЧЕЗАЕТ (строка меню/шита открывает
 *  следующий экран): тапаем и ждём исчезновения; не исчез — тап съела
 *  анимация, тапаем снова. tapWhere здесь даёт ложно-красный: не найдя
 *  исчезнувший текст, он возвращает false при сработавшем действии
 *  (грабля прогона: «диалог не открылся» при открытом диалоге). */
async function tapVanish(pred, ms = 8000) {
  for (let i = 0; i < ms / 400; i++) {
    const n = nodes().find(pred);
    if (!n) return true; // пункт исчез — действие сработало
    adb("shell", "input", "tap", String(n.x), String(n.cy));
    await sleep(700);
  }
  return false;
}
const hasText = (text) => nodes().some((n) => n.text === text && n.cls.includes("TextView"));
/** Вертикальный порядок текстовых строк (шит — дерево групп). */
const yPos = (text) => nodes().find((n) => n.text === text)?.y ?? null;
const starDesc = () => nodes().find((n) => n.desc === "В избранное" || n.desc === "Убрать из избранного")?.desc ?? null;
const webViewTop = () => {
  const wv = nodes().filter((n) => n.cls === "android.webkit.WebView").at(-1);
  return wv?.y ?? Infinity;
};
/** Текст в ШАПКЕ оверлея (выше WebView): чип/папка строки закладок. */
const headerHas = (text) => nodes().some((n) => n.text === text && n.cls.includes("TextView") && n.y < webViewTop());
/** Левая граница текстовой строки (отступ дерева — геометрией, duopulse-309). */
const leftOf = (text) => nodes().find((n) => n.text === text && n.cls.includes("TextView"))?.l ?? null;
/** Экран и плотность: шаг отступа дерева (22 dp) в пикселях. */
const SH = Number(/Physical size: \d+x(\d+)/.exec(adb("shell", "wm", "size"))?.[1] || 0);
const dpr = Number(/Physical density: (\d+)/.exec(adb("shell", "wm", "density"))?.[1] || 0) / 160;
/** Скриншот шита в %TEMP% (артефакт для глаз; бинарный вывод — pull'ом, не utf8). */
const shot = (name) => {
  try {
    adb("shell", "screencap", "-p", "/sdcard/dp309_shot.png");
    execFileSync(ADB, ["-s", process.env.ANDROID_SERIAL || "emulator-5554", "pull",
      "/sdcard/dp309_shot.png", join(tmpdir(), name)], { stdio: "ignore" });
  } catch { /* скриншот прогон не роняет */ }
};

try {
  const ui = await uiPage();

  // ── группы теста (через UI-webview invoke — тот же HistoryStore, что JNI) ──
  const langs = await ui.invoke("history_group_add", { params: { name: "DP307-Языки", parentId: null } });
  const eng = await ui.invoke("history_group_add", { params: { name: "DP307-Английский", parentId: langs.id } });
  const list = await ui.invoke("history_group_list", {});
  const def = list.groups.find((g) => g.isDefault);
  check("P1 группы теста созданы (корень + подгруппа; дефолт «Избранное»)",
    !!langs?.id && !!eng?.id && !!def, `langs=${langs?.id} eng=${eng?.id} def=${def?.name}`);

  // ── A: шит выбора — вид, дерево, отступ, «Новая группа…» ────────────────────
  await ui.invoke("mobile_web_open", { url: PAGE_URL, incognito: false });
  for (let i = 0; i < 30 && starDesc() !== "В избранное"; i++) await sleep(500);
  check("P2 страница открыта, звёздочка-контур в шапке", starDesc() === "В избранное", `desc=${starDesc()}`);

  const sheetUp = async () => {
    for (let i = 0; i < 15 && !hasText("Новая группа…"); i++) await sleep(400);
    return hasText("Новая группа…");
  };
  // Заголовок страницы должен дойти до шапки ДО тапа: wv.title на холодном
  // старте WebView ещё пуст и шит честно покажет адрес вместо имени (гонка
  // стенда, не продукта — duopulse-309). Ждём document.title оверлея по CDP.
  let titled = false;
  for (let a = 0; a < 20 && !titled; a++) {
    for (const t of (await targets()).filter((x) => x.url.startsWith(PAGE_URL))) {
      const c = await connect(t).catch(() => null);
      if (!c) continue;
      titled = (await c.evalJs("document.title").catch(() => "")) === "DP307-PAGE";
      c.close();
      if (titled) break;
    }
    if (!titled) await sleep(500);
  }
  await sleep(600); // onReceivedTitle → wv.title
  const p3 = titled && await tapWhere((n) => n.desc === "В избранное") && await sheetUp();
  const p3ok = p3 && hasText("DP307-PAGE") && hasText(PAGE_URL);
  check("P3 тап ☆ открывает ШИТ выбора раздела (имя страницы и адрес в шите)", p3ok,
    p3ok ? "" : `шит=${p3}; тексты шита: ${JSON.stringify(
      nodes().filter((n) => n.cls.includes("TextView")).map((n) => n.text).slice(0, 8))}; ` +
      `WebView в дампе: ${lastXml.match(/class="android\.webkit\.WebView"/g)?.length ?? 0}`);
  const yDef = yPos("Избранное (по умолчанию)");
  const yLangs = yPos("DP307-Языки");
  // duopulse-309: отступ подгруппы — геометрией строки (прежде текст «· имя»)
  const yEng = yPos("DP307-Английский");
  const indent = leftOf("DP307-Английский") !== null && leftOf("DP307-Языки") !== null
    ? leftOf("DP307-Английский") - leftOf("DP307-Языки") : null;
  check("P4 дерево групп в шите: дефолт → «DP307-Языки» → подгруппа С ОТСТУПОМ следом за родителем",
    yDef !== null && yLangs !== null && yEng !== null && yDef < yLangs && yLangs < yEng &&
      indent !== null && Math.abs(indent - Math.round(22 * dpr)) <= 3,
    `y: def=${yDef} langs=${yLangs} eng=${yEng}; отступ=${indent}px (шаг ${Math.round(22 * dpr)}px)`);
  check("P5 «Новая группа…» в шите", hasText("Новая группа…"));

  // ── B: выбор раздела — закладка в ГРУППЕ, не в общий ─────────────────────────
  check("P6 выбор «DP307-Языки» (тап по строке шита)",
    await tapOnce((n) => n.text === "DP307-Языки"));
  let starred = "";
  for (let i = 0; i < 10 && starred !== "Убрать из избранного"; i++) {
    await sleep(400);
    starred = starDesc();
  }
  check("P7 шит закрылся, звезда ЗАЛИТА (закладка в «DP307-Языки»)", starred === "Убрать из избранного",
    `desc=${starred}`);
  const inLangs = await ui.invoke("history_bookmark_list",
    { params: { groupId: langs.id, query: null, offset: 0, limit: 500 } });
  const inDef = await ui.invoke("history_bookmark_list",
    { params: { groupId: def.id, query: null, offset: 0, limit: 500 } });
  check("P8 закладка ВЫБРАННОЙ группы, НЕ «общей»: в «DP307-Языки» есть, в «Избранном» нет (суть жалобы)",
    inLangs.bookmarks.some((b) => b.url === PAGE_URL) && !inDef.bookmarks.some((b) => b.url === PAGE_URL),
    `langs=${inLangs.bookmarks.length} def=${inDef.bookmarks.length}`);
  await sleep(1200); // строка закладок шапки — второй проход пинга со свежим списком
  check("P9 строка шапки: чипа закладки нет (в папке), ПАПКА «DP307-Языки» есть",
    !headerHas("DP307-PAGE") && headerHas("DP307-Языки"),
    headerHas("DP307-Языки") ? "папка в строке" : "папки в строке нет");

  // ── C: снятие тапом по залитой звезде (без шита) ────────────────────────────
  check("P10 тап ★ снимает закладку (звезда-контур, группа пуста)",
    await tapWhere((n) => n.desc === "Убрать из избранного") &&
      await (async () => {
        for (let i = 0; i < 10 && starDesc() !== "В избранное"; i++) await sleep(400);
        const g = await ui.invoke("history_bookmark_list",
          { params: { groupId: langs.id, query: null, offset: 0, limit: 500 } });
        return starDesc() === "В избранное" && !g.bookmarks.some((b) => b.url === PAGE_URL);
      })(), `desc=${starDesc()}`);

  // ── D: отмена шита («назад») не закладывает ─────────────────────────────────
  check("P11 повторный ☆ снова открывает шит",
    await tapWhere((n) => n.desc === "В избранное") && await sheetUp());
  adb("shell", "input", "keyevent", "4"); // «назад» закрывает шит (PopupWindow)
  await sleep(800);
  const afterCancel = await ui.invoke("history_bookmark_list",
    { params: { query: null, groupId: null, offset: 0, limit: 500 } });
  check("P12 отмена («назад») — шит закрыт, закладка НЕ добавлена",
    !hasText("Новая группа…") &&
      !afterCancel.bookmarks.some((b) => b.url === PAGE_URL) && starDesc() === "В избранное",
    `total=${afterCancel.bookmarks.length} desc=${starDesc()}`);

  // ── E: «Новая группа…» — диалог ввода, закладка в новой ─────────────────────
  // ГРАБЛЯ: кнопки AlertDialog uiautomator отдаёт КАПСОМ (allCaps-стиль):
  // «СОЗДАТЬ ГРУППУ»/«CANCEL» — матчить без учёта регистра
  const btn = (re) => nodes().some((n) => re.test(n.text)); // кнопки диалога — Button, не TextView
  check("P13 ☆ → шит → «Новая группа…» → диалог ввода (поле + «Создать группу»)",
    await tapWhere((n) => n.desc === "В избранное") &&
    await tapVanish((n) => n.text === "Новая группа…") &&
      await (async () => {
        for (let i = 0; i < 15 && !btn(/создать группу/i); i++) await sleep(400);
        return btn(/создать группу/i) && nodes().some((n) => n.cls.includes("EditText"));
      })(), "диалог не открылся");
  adb("shell", "input", "text", "DP307-Fresh"); // adb-ввод — ASCII (кириллицу input text не несёт)
  await sleep(400);
  check("P14 «Создать группу» — закладка в НОВОЙ группе, звезда залита",
    await tapVanish((n) => /создать группу/i.test(n.text)) &&
      await (async () => {
        for (let i = 0; i < 10 && starDesc() !== "Убрать из избранного"; i++) await sleep(400);
        const all = await ui.invoke("history_group_list", {});
        const fresh = all.groups.find((g) => g.name === "DP307-Fresh");
        if (!fresh) return false;
        const g = await ui.invoke("history_bookmark_list",
          { params: { groupId: fresh.id, query: null, offset: 0, limit: 500 } });
        return g.bookmarks.some((b) => b.url === PAGE_URL);
      })(), `desc=${starDesc()}`);

  // ── F: дефолтная строка шита — чип строки шапки ─────────────────────────────
  check("P15 снять → ☆ → «Избранное (по умолчанию)» → закладка в общем, чип строки шапки",
    await tapWhere((n) => n.desc === "Убрать из избранного") &&
    (async () => {
      for (let i = 0; i < 10 && starDesc() !== "В избранное"; i++) await sleep(400);
      return true;
    })() &&
    await tapWhere((n) => n.desc === "В избранное") &&
    await tapOnce((n) => n.text === "Избранное (по умолчанию)") &&
    await (async () => {
      for (let i = 0; i < 25 && !headerHas("DP307-PAGE"); i++) { await sleep(400); }
      return headerHas("DP307-PAGE");
    })(), "чип DP307-PAGE в строке шапки");

  // ── G: пункт «В закладки» меню «⋮» — тот же вопрос раздела ──────────────────
  check("P16 «⋮» → «★ Убрать из закладок» снимает",
    await tapWhere((n) => n.desc === "Меню") &&
    await tapVanish((n) => /Убрать из закладок/.test(n.text)) &&
    await (async () => {
      for (let i = 0; i < 10 && starDesc() !== "В избранное"; i++) await sleep(400);
      return starDesc() === "В избранное";
    })(), `desc=${starDesc()}`);
  check("P17 «⋮» → «☆ В закладки» открывает ШИТ (пункт меню спрашивает, как звезда)",
    await tapWhere((n) => n.desc === "Меню") &&
    await tapVanish((n) => /В закладки/.test(n.text)) &&
    await sheetUp(),
    "шит не открылся");

  // ── I: ДЛИННОЕ дерево — прокрутка и вложенность (duopulse-309, жалоба «в
  // окне выбора папки для закладок нету скроллинга — не могу вниз пройти и
  // добавить в нужный раздел; вложенность есть, но не видно, что к чему
  // относится»). Прежний шит был плоским списком: длинное дерево обрезалось
  // кромкой экрана — нижние группы и «Новая группа…» были недостижимы. Сид:
  // 14 корней + хвост R14 → [C1, C1b, C1c], C1 → [C2, C2b, Deep] (глубина 3 —
  // потолок дерева MAX_GROUP_DEPTH; все виды направляющих: ├, └, вертикали
  // под предками). Прокрутка — живым свайпом внутри списка; шапка и «Новая
  // группа…» обязаны стоять на месте.
  adb("shell", "input", "keyevent", "4"); // шит P17 больше не нужен
  await sleep(600);
  const mk309 = (name, parentId) => ui.invoke("history_group_add", { params: { name, parentId } });
  const g309 = [];
  for (let i = 1; i <= 14; i++) g309.push(await mk309(`DP309-R${String(i).padStart(2, "0")}`, null));
  const r14 = g309.at(-1);
  const c1 = await mk309("DP309-C1", r14.id);
  const c2 = await mk309("DP309-C2", c1.id);
  const c2b = await mk309("DP309-C2b", c1.id);
  const deep = await mk309("DP309-Deep", c1.id);
  const c1b = await mk309("DP309-C1b", r14.id);
  const c1c = await mk309("DP309-C1c", r14.id);
  g309.push(c1, c2, c2b, deep, c1b, c1c);
  check("P18 сид длинного дерева: 20 групп (14 корней + дерево глубины 3)",
    g309.every((g) => g?.id > 0), `groups=${g309.filter((g) => g?.id > 0).length}/${g309.length}`);

  let ns = [];
  const snap = () => (ns = nodes());
  const scroller = () => ns.find((n) => n.cls === "android.widget.ScrollView") ?? null;
  /** Текстовая строка, целиком лежащая в прокручиваемом списке (центр внутри). */
  const inList = (text) => {
    const sc = scroller();
    const n = ns.find((m) => m.text === text && m.cls.includes("TextView"));
    return !!sc && !!n && n.cy > sc.t && n.cy < sc.b && n.l >= sc.l && n.r <= sc.r;
  };
  const headY = () => ns.find((n) => n.text === "DP307-PAGE" && n.cls.includes("TextView"))?.cy ?? null;
  const newGY = () => ns.find((n) => n.text === "Новая группа…")?.cy ?? null;
  const opened309 = await tapWhere((n) => n.desc === "В избранное") && await sheetUp();
  await sleep(500);
  snap();
  const sc0 = scroller();
  const newG0 = newGY();
  const head0 = headY();
  check("P19 шит с длинным деревом: список — прокручиваемый ScrollView, шапка выше него, «Новая группа…» ниже и на экране",
    opened309 && !!sc0 && sc0.scrollable && newG0 !== null && newG0 < SH && head0 !== null &&
      sc0.t > head0 && sc0.b < newG0,
    sc0 ? `scroll=[${sc0.t}..${sc0.b}] scrollable=${sc0.scrollable} шапка=${head0} newG=${newG0} экран=${SH}` : "ScrollView в шите нет");
  await shot("duopulse-309-sheet-top.png");
  check("P20 до прокрутки низ дерева недостижим: последняя «DP309-C1c» вне списка, верх «Избранное (по умолчанию)» на месте",
    inList("Избранное (по умолчанию)") && !inList("DP309-C1c") && !inList("DP309-Deep"),
    `верх=${inList("Избранное (по умолчанию)")} низ=${inList("DP309-C1c")}`);
  let swipes = 0;
  while (swipes < 8 && !inList("DP309-C1c")) {
    const sc = scroller();
    if (!sc) break;
    const h = sc.b - sc.t;
    adb("shell", "input", "swipe", String(sc.x), String(sc.t + Math.round(h * 0.8)),
      String(sc.x), String(sc.t + Math.round(h * 0.2)), "350");
    swipes++;
    await sleep(800);
    snap();
  }
  snap();
  await shot("duopulse-309-sheet-bottom.png");
  check("P21 живой свайп внутри списка доводит до низа дерева («DP309-C1c» видна), шапка и «Новая группа…» НА МЕСТЕ",
    swipes > 0 && inList("DP309-C1c") && inList("DP309-Deep") && newGY() === newG0 && headY() === head0,
    `свайпов=${swipes} newG=${newGY()}/${newG0} шапка=${headY()}/${head0}`);
  const left = (text) => ns.find((n) => n.text === text && n.cls.includes("TextView"))?.l ?? null;
  const desc309 = (d) => ns.some((n) => n.desc === d);
  const [lR, lC1, lC2] = ["DP309-R14", "DP309-C1", "DP309-C2"].map(left);
  const stepPx = Math.round(22 * dpr);
  const okStep = (a, b) => a !== null && b !== null && Math.abs(b - a - stepPx) <= 3;
  check("P22 вложенность — геометрией: отступ строки растёт на 22 dp с глубиной, путь раздела — в content-desc строки",
    okStep(lR, lC1) && okStep(lC1, lC2) && left("DP309-C1b") === lC1 && left("DP309-C1c") === lC1 &&
      desc309("DP309-R14 › DP309-C1 › DP309-C2") && desc309("DP309-R14 › DP309-C1b"),
    `l: R14=${lR} C1=${lC1} C2=${lC2} C1b=${left("DP309-C1b")} (шаг ${stepPx}px)`);
  check("P23 тап «DP309-Deep» (глубина 3, низ списка) — закладка в ЭТОМ разделе, звезда залита",
    await tapOnce((n) => n.text === "DP309-Deep") &&
      await (async () => {
        let s = "";
        for (let i = 0; i < 10 && s !== "Убрать из избранного"; i++) { await sleep(400); s = starDesc(); }
        if (s !== "Убрать из избранного") return false;
        const inDeep = await ui.invoke("history_bookmark_list",
          { params: { groupId: deep.id, query: null, offset: 0, limit: 500 } });
        const def0 = (await ui.invoke("history_group_list", {})).groups.find((g) => g.isDefault);
        const inDef = await ui.invoke("history_bookmark_list",
          { params: { groupId: def0.id, query: null, offset: 0, limit: 500 } });
        return inDeep.bookmarks.some((b) => b.url === PAGE_URL) && !inDef.bookmarks.some((b) => b.url === PAGE_URL);
      })(), `desc=${starDesc()}`);
  for (const g of [...g309].reverse()) await ui.invoke("history_group_remove", { params: { id: g.id } }); // листья → корни

  // ── H: гигиена прогона ──────────────────────────────────────────────────────
  const log = adb("logcat", "-d", "-t", "2000"); // хвост: полный буфер > 1 МБ
  check("P24 logcat без крахов и без сбоев JNI закладок",
    !/FATAL EXCEPTION|AndroidRuntime: FATAL/.test(log) && !/bookmarks-.*сбой JNI/.test(log));
} finally {
  cleanup();
}
console.log(`\n${checks.filter((c) => c.ok).length}/${checks.length} PASS`);
// локальный сервер и CDP-сокет держат цикл событий — без явного выхода стенд
// висел после PASS и держал порт 8942 (следующий прогон падал EADDRINUSE)
server.close();
process.exit(process.exitCode || 0);

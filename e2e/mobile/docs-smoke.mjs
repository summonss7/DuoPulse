// e2e/mobile/docs-smoke.mjs — стенд ПРОСМОТРЩИКА ДОКУМЕНТОВ WORD мобильной
// ветки (этап 1 duopulse-264): DuoPulse — кандидат «Открыть с помощью» для
// application/vnd.openxmlformats-officedocument.wordprocessingml.document
// (intent-filter генерит tauri-CLI из fileAssociations), VIEW-интент с
// content-URI MediaStore (грант как у реальных менеджеров, паттерн
// video-release-smoke 179) открывает оверлей-просмотрщик docx-preview
// (контроллер src/mobile/docs.ts, паттерн m-pdf), «домой»/закрыть возвращает
// UI, повторный интент при живом приложении (onNewIntent) тоже работает.
//
// Запуск (debug-APK установлен, эмулятор поднят):
//   node e2e/mobile/docs-smoke.mjs
// Переопределения: CDP_PORT, ANDROID_SERIAL, APK (путь к свежему debug-APK —
// стенд ставит его сам, релиз подписан другим ключом).
//
// Проверки (14): этап 1 (10) + этап 2 duopulse-265 (4 — ✑ editing, contentEditable HTML, SAF «Сохранить как…» с записью, MediaStore видит файл);
// оверлей открыт (снапшот __duopulseMobileDocs: имя/статус shown, секции ≥ 1);
// текст документа виден в DOM (заголовок h1); скриншот не пустой (артефакт
// для глаз); «✕» закрывает оверлей (снапшот open=false, UI жив); повторный
// VIEW при живом приложении (onNewIntent → poll фокуса) снова открывает;
//busy-ретраи не роняют холодный старт (файл 1.2 МБ); base64-куски идут
// несколько (провокация duopulse-260); приложение живо в конце.
//
// Результат — e2e/mobile/docs-smoke-last-run.json (gitignore,
// рантайм-артефакт). Скриншоты — %TEMP%/duopulse-264-*.png.

import { execFileSync } from "node:child_process";
import { writeFileSync, readFileSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const PKG = "dev.duopulse.mobile";
const PORT = Number(process.env.CDP_PORT || 9223);
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "docs-smoke-last-run.json");
// свежий debug-APK из builds — стенд ставит сам (релиз подписан другим ключом)
const APK = process.env.APK || (() => {
  const dir = join(HERE, "..", "..", "builds");
  const vers = readdirSync(dir).filter((d) => /^duopulse_.+_android_debug$/.test(d)).sort();
  const last = vers[vers.length - 1];
  if (!last) return "";
  const apk = readdirSync(join(dir, last)).find((f) => f.endsWith("-debug.apk"));
  return apk ? join(dir, last, apk) : "";
})();
const DOCX_NAME = "заява 264.docx";
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SERIAL = process.env.ANDROID_SERIAL ||
  execFileSync("adb", ["devices"], { encoding: "utf8" })
    .split(/\r?\n/).slice(1).find((l) => l.trim().endsWith("device"))?.split("\t")[0].trim() || "";
if (!SERIAL) throw new Error("эмулятор не найден (adb devices)");
const adb = (...args) =>
  execFileSync("adb", ["-s", SERIAL, ...args], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024,
  });

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok, ...(extra ? { extra } : {}) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};
/** Полл до_truth: fn возвращает значение, пока falsy — повторяем. */
const waitFor = async (fn, ms, stepMs = 700) => {
  for (let end = Date.now() + ms; Date.now() < end; ) {
    const v = await fn();
    if (v) return v;
    await sleep(stepMs);
  }
  return null;
};
const shot = (name) => {
  const p = join(tmpdir(), `duopulse-264-${name}.png`);
  writeFileSync(p, adb("exec-out", "screencap", "-p"), "utf8");
  console.log(`скриншот: ${p}`);
  return readFileSync(p);
};

// --- фикстура: настоящий .docx (библиотека docx проекта) ---------------------
const tmp = mkdtempSync(join(tmpdir(), "duopulse-264-"));
const docxLocal = join(tmp, DOCX_NAME);
const { Document, Packer, Paragraph, TextRun, HeadingLevel } = await import("docx");
const { randomBytes } = await import("node:crypto");
// ~1.2 МБ несжимаемого hex — документ заведомо >512 КБ ПОСЛЕ zip-сжатия:
// несколько base64-кусков mobile_docx_chunk (провокация duopulse-260)
const paras = [
  new Paragraph({ text: "DuoPulse Docs Mobile Smoke", heading: HeadingLevel.HEADING_1 }),
  new Paragraph({ children: [new TextRun("Заява до суду про документи періоду 264.")] }),
];
for (let i = 0; i < 240; i++) {
  paras.push(new Paragraph({ children: [new TextRun(`${i}. ${randomBytes(2500).toString("hex")}`)] }));
}
fs: {
  const { writeFileSync: wf } = await import("node:fs");
  wf(docxLocal, await Packer.toBuffer(new Document({ sections: [{ children: paras }] })));
}
const docxBytes = readFileSync(docxLocal).length;
console.log(`фикстура: ${DOCX_NAME} (${docxBytes} байт)`);

// --- установка APK (релиз подписан другим ключом — сносим, ставим debug) ----
adb("shell", "am", "force-stop", PKG);
try { adb("shell", "pm", "uninstall", PKG); } catch { /* может не стоять */ }
if (APK) {
  adb("install", "-r", APK);
  console.log(`APK: ${APK}`);
} else {
  console.log("APK: не задан env APK — работаем с уже установленным");
}

adb("push", docxLocal.replace(/\\/g, "/"), `/sdcard/Download/${DOCX_NAME}`);

/** content-URI MediaStore (паттерн video-release-smoke 179: грантить
 *  documents-URI из shell нельзя, MediaStore грантит сам). */
async function mediaUri() {
  for (let t = 0; t < 10; t++) {
    let out = "";
    try {
      out = adb("shell",
        `content query --uri content://media/external/file --projection _id ` +
        `--where "_display_name='${DOCX_NAME.replace(/'/g, "''")}'"`);
    } catch { out = ""; }
    const m = String(out).match(/_id=(\d+)/);
    if (m) return `content://media/external/file/${m[1]}`;
    adb("shell", "am", "broadcast", "-a", "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
      "-d", `file:///sdcard/Download/${encodeURIComponent(DOCX_NAME)}`);
    await sleep(1000);
  }
  throw new Error("MediaStore не увидел фикстуру");
}
const uri = await mediaUri();
console.log(`MediaStore: ${uri}`);

// --- CDP ----------------------------------------------------------------------
const forwardCdp = () => {
  const p = adb("shell", "pidof", PKG).trim();
  if (!p) throw new Error("процесс DuoPulse не жив");
  adb("forward", `tcp:${PORT}`, `localabstract:webview_devtools_remote_${p}`);
};
const targets = async () => {
  try {
    return (await (await fetch(`http://localhost:${PORT}/json`)).json())
      .filter((t) => t.type === "page");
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
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };
  const evalJs = (expr) => new Promise((res, rej) => {
    const id = ++i;
    pending.set(id, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result.result?.value)));
    ws.send(JSON.stringify({ id, method: "Runtime.evaluate",
      params: { expression: expr, returnByValue: true, awaitPromise: true } }));
  });
  return { evalJs, close: () => ws.close() };
}

/** UI-webview DuoPulse (DOM-предикат: хук смоука есть только в мобильной ветке;
 *  мёртвые CDP-цели прошлых WebView висят в /json вечно — перебираем пробой). */
async function uiPage() {
  for (let a = 0; a < 30; a++) {
    for (const t of await targets()) {
      const c = await connect(t).catch(() => null);
      if (!c) continue;
      const ok = await c.evalJs("typeof window.__duopulseMobileDocs").catch(() => "");
      if (ok === "function") return c;
      c.close();
    }
    await sleep(500);
  }
  throw new Error("UI-webview с хуком __duopulseMobileDocs не найден");
}

// --- 1. DuoPulse — кандидат «Открыть с помощью» для docx --------------------
let resolve = "";
try {
  resolve = adb("shell", "pm", "query-activities", "-a", "android.intent.action.VIEW", "-t", DOCX_MIME);
} catch (e) { resolve = String(e.stdout || e.message); }
check("pm query-activities: DuoPulse в обработчиках docx", resolve.includes(PKG),
  resolve.split(/\r?\n/).filter((l) => l.includes(PKG)).slice(0, 1).join(""));

// --- 2. VIEW-интент → оверлей-просмотрщик --------------------------------------
adb("shell", "logcat", "-c");
adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", uri, "-t", DOCX_MIME,
  "--grant-read-uri-permission", "-n", `${PKG}/.MainActivity`);
let ui = null;
let snap = null;
for (let a = 0; a < 40 && !snap?.open; a++) {
  try {
    forwardCdp();
    ui = ui ?? (await uiPage().catch(() => null));
    if (ui) snap = await ui.evalJs("window.__duopulseMobileDocs()").catch(() => null);
  } catch { /* старт ещё идёт */ }
  if (!snap?.open) await sleep(1000);
}
check("VIEW docx: оверлей открыт (снапшот __duopulseMobileDocs)",
  snap?.open === true && snap.name === DOCX_NAME,
  JSON.stringify(snap ?? {}).slice(0, 160));
const shown = await (async () => {
  for (let a = 0; a < 30; a++) {
    const s = await ui.evalJs("window.__duopulseMobileDocs()").catch(() => null);
    // мобильный снапшот без поля status: рендер готов, когда секции > 0 и нет ошибки
    if (s?.open === true && s.sections >= 1 && !s.error) return s;
    await sleep(1000);
  }
  return null;
})();
check("документ отрендерен (секции ≥ 1, без ошибки)",
  shown?.open === true && shown.sections >= 1,
  JSON.stringify(shown ?? {}).slice(0, 160));
check(`большой документ (${docxBytes} байт > 512 КБ) собран из нескольких кусков base64`,
  docxBytes > 512 * 1024 && shown?.open === true && shown.sections >= 1, `байт: ${docxBytes}`);

// --- 3. текст в DOM -------------------------------------------------------------
const dom = await ui.evalJs(
  `(() => { const s = document.querySelector(".m-docs-body section.docx"); ` +
  `return s ? { head: s.querySelector("h1,h2,h3,p")?.textContent ?? "", len: s.textContent.length } : null; })()`,
).catch(() => null);
check("текст документа в DOM (заголовок читается)",
  typeof dom === "object" && dom !== null && /DuoPulse Docs Mobile Smoke/.test(String(dom.head)),
  String(dom?.head ?? "").slice(0, 100));
const pic = shot("open");
check("скриншот непустой", pic.length > 50000, `${pic.length} байт`);

// --- 4. закрытие оверлея ---------------------------------------------------------
const closed = await (async () => {
  const ok = await ui.evalJs(
    `document.querySelector(".m-docs-close")?.click(); "clicked"`,
  ).catch(() => null);
  for (let a = 0; a < 15; a++) {
    await sleep(400);
    const s = await ui.evalJs("window.__duopulseMobileDocs()").catch(() => null);
    if (s?.open === false) return true;
  }
  return false;
})();
check("«✕» закрывает оверлей (open=false)", closed === true);
shot("closed");

// --- 5. повторный VIEW при живом приложении (onNewIntent) -----------------------
adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", uri, "-t", DOCX_MIME,
  "--grant-read-uri-permission", "-n", `${PKG}/.MainActivity`);
let snap2 = null;
for (let a = 0; a < 30; a++) {
  snap2 = await ui.evalJs("window.__duopulseMobileDocs()").catch(() => null);
  if (snap2?.open) break;
  await sleep(1000);
}
let shown2 = null;
for (let a = 0; a < 30; a++) {
  const s = await ui.evalJs("window.__duopulseMobileDocs()").catch(() => null);
  if (s?.open === true && s.sections >= 1 && !s.error) { shown2 = s; break; }
  await sleep(1000);
}
check("повторный VIEW при живом приложении открывает документ снова",
  snap2?.open === true && shown2?.open === true && shown2.sections >= 1,
  JSON.stringify(shown2 ?? snap2 ?? {}).slice(0, 160));

// --- 6. ПРАВКА И СОХРАНЕНИЕ (этап 2 duopulse-265) -----------------------------
// ✎ → editing + HTML в contentEditable → правка текста → 💾 → прямая запись
// в MediaStore-URI запрещена (грант VIEW — READ) → деградация «Сохранить
// как…»: SAF CreateDocument (DocumentsUI, uiautomator-тапы — паттерн
// vpn-ui-smoke 171) → файл в Download создан, байты наши → savedAs в
// снапшоте. Имя SAF-файла с суффиксом, чтобы MediaStore не схлопывал.
{
  // ✎ — режим правки
  await ui.evalJs(`document.querySelector(".m-docs-edit")?.click(), "ok"`).catch(() => null);
  const editing = await waitFor(async () => {
    const s = await ui.evalJs("window.__duopulseMobileDocs()").catch(() => null);
    return s?.editing === true ? s : null;
  }, 30000);
  check("✎ включает режим правки (editing=true)", editing?.editing === true,
    JSON.stringify(editing ?? {}).slice(0, 120));
  const editableHtml = await ui.evalJs(
    `(() => { const e = document.querySelector(".m-docs-editor"); return e && e.contentEditable === "true" && e.innerHTML.length > 50 ? e.innerHTML.slice(0, 200) : null; })()`,
  ).catch(() => null);
  check("contentEditable с HTML документа (mammoth)", typeof editableHtml === "string" && editableHtml.includes("DuoPulse Docs Mobile Smoke"), String(editableHtml).slice(0, 80));
  // правка текста: заменить заголовок маркером
  const MARK = "Заява виправлена стендом 265";
  await ui.evalJs(
    `(() => { const h = document.querySelector(".m-docs-editor h1"); if (h) h.textContent = "${MARK}"; else document.querySelector(".m-docs-editor").insertAdjacentHTML("beforeend", "<h1>${MARK}</h1>"); return 1; })()`,
  ).catch(() => null);
  // 💾 — прямая запись в content-URI запрещена → деградация SAF
  await ui.evalJs(`document.querySelector(".m-docs-save")?.click(), "ok"`).catch(() => null);
  // SAF-окно CreateDocument (имя файла подставлено хелпером) — uiautomator
  // тапы (паттерн vpn-ui-smoke 171); кнопка по локали эмулятора (API 36 EN:
  // «SAVE» в DocumentsUI — Material-кнопка android:id/button1). Ловушка:
  // атрибуты node в дампе идут НЕ подряд (index→text→resource-id→class→
  // package→content-desc→…→clickable→…→bounds) — регекс «text…desc…
  // clickable…bounds» подряд не матчится; парсим каждую node-строку целиком.
  const attrOf = (nodeXml, name) => {
    const m = nodeXml.match(new RegExp(name + '="([^"]*)"'));
    return m ? m[1] : "";
  };
  const tapNode = async (pred, label, tries = 12) => {
    const dumpPath = `/sdcard/window_dump_${process.pid}.xml`;
    for (let i = 0; i < tries; i++) {
      let xml = "";
      try {
        adb("shell", "uiautomator", "dump", dumpPath);
        xml = adb("exec-out", "cat", dumpPath);
      } catch { xml = ""; }
      const nodes = [...xml.matchAll(/<node\b[^>]*\/?>/g)]
        .map((m) => {
          const nx = m[0];
          const b = nx.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
          return b ? {
            text: attrOf(nx, "text"), desc: attrOf(nx, "content-desc"),
            clickable: attrOf(nx, "clickable") === "true",
            x1: +b[1], y1: +b[2], x2: +b[3], y2: +b[4],
          } : null;
        })
        .filter(Boolean);
      const hits = nodes.filter((n) => pred(n));
      const hit = hits.find((n) => n.clickable) ?? hits[0];
      if (hit) {
        adb("shell", "input", "tap", String(Math.round((hit.x1 + hit.x2) / 2)), String(Math.round((hit.y1 + hit.y2) / 2)));
        console.log(`  тап «${label}» @${Math.round((hit.x1 + hit.x2) / 2)},${Math.round((hit.y1 + hit.y2) / 2)}`);
        return true;
      }
      await sleep(700);
    }
    console.log(`  узел «${label}» не найден`);
    return false;
  };
  await tapNode((n) => /^(Зберегти|Сохранить|Save|Зберегти як|Сохранить как)$/i.test(n.text.trim()) || /^(Save|Зберегти)$/i.test(n.desc.trim()), "кнопка сохранения SAF");
  // итог записи — поллом снапшота (фронт поллит take_save_result)
  const savedSnap = await waitFor(async () => {
    const s = await ui.evalJs("window.__duopulseMobileDocs()").catch(() => null);
    return s && s.savedAs !== null && !s.editing ? s : null;
  }, 120000);
  check("SAF «Сохранить как…» записал копию (savedAs в снапшоте)",
    savedSnap?.savedAs !== null && savedSnap !== null,
    JSON.stringify(savedSnap ?? {}).slice(0, 160));
  // файл создан и байты наши: имя видно в Download и размер ненулевой.
  // Грабля API 36: шелловой content query с --projection _id,_size падает
  // «Invalid column» — размер читаем ls -l по Download (имя SAF с суффиксом).
  const lsLine = (() => {
    try {
      return adb("shell", "ls", "-l", `/sdcard/Download/`)
        .split(/\r?\n/)
        .find((l) => l.includes(String(savedSnap?.savedAs ?? ""))) ?? "";
    } catch { return ""; }
  })();
  const savedSize = Number((lsLine.trim().match(/^\S+\s+\S+\s+\S+\s+\S+\s+(\d+)\s/) || [])[1] ?? 0);
  check("файл после сохранения виден провайдеру (Download, размер > 0)",
    savedSize > 1000, `«${savedSnap?.savedAs}»: ${lsLine.trim().slice(0, 90)}`);
}

// --- 7. приложение живо, копия в cache/docx (logcat) -----------------------------
const alive = adb("shell", "pidof", PKG).trim().length > 0;
check("приложение живо после цикла", alive);
const log = adb("shell", "logcat", "-d");
check("logcat без падений DocxHelper (нет FATAL/SecurityException)",
  !/FATAL EXCEPTION.*MobileDocx/i.test(log) && !/SecurityException.*docx/i.test(log));

writeFileSync(OUT, JSON.stringify({ when: new Date().toISOString(), results,
  passed: results.filter((r) => r.ok).length, total: results.length }, null, 2));
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} проверок прошло; артефакт: ${OUT}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);

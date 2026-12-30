// e2e/page/docs-smoke.mjs — стенд ПРОСМОТРЩИКА ДОКУМЕНТОВ WORD (этап 1
// duopulse-264): .docx, открытый из проводника (duopulse.exe "<файл>" в argv —
// путь ассоциации Windows, main.rs shell-open), показывается внутренней
// страницей duopulse://docs?src=… с рендером docx-preview. Старый формат .doc
// — страница-подсказка «пересохраните в .docx» (ассоциацию у Word не
// отбираем, сюда файл попадает ручным «Открыть с помощью»).
//
// Запуск: node e2e/page/docs-smoke.mjs [путь-к-duopulse.exe]
// (до запуска: npm run build не нужен — UI-бандл debug-exe живёт на vite
// 5173; cargo build обязателен — маршрут duopulse://docs в Core).
//
// Проверки (21): этап 1 (9) + этап 2 duopulse-265 (5 — ✎ editing, contentEditable HTML, 💾 сохранение в исходный файл, перечитка страницы, cold-start повтор с правкой) + duopulse-359 (7 —
// «звірка.xls» с xlsx-начинкой открывается ТАБЛИЦЕЙ по argv (содержимое
// решает, не расширение), ячейки/общие строки/числа в таблице, дата серила
// по стилю книги → «30.12.2026», переключатель листов, перерисовка при
// переключении, ✎ у таблиц скрыта, настоящий OLE .xls — подсказка
// «пересохраните в .xlsx»);
// канонический адрес вкладки — duopulse://docs?src=… (docs.context по метке
// webview); имя файла в шапке страницы; текст документа отрендерен
// docx-preview (заголовок и абзац читаются, страниц ≥ 1); большой документ
// собран из НЕСКОЛЬКИХ кусков base64 (провокация duopulse-260: >512 КБ);
// .doc — подсказка о старом формате без падения; второй экземпляр при живом
// окне — single-instance форвард argv (SKIP, если чужой duopulse.exe держит
// мьютекс — duopulse-163).
//
// Результат — e2e/page/docs-last-run.json (gitignore, рантайм-артефакт).
// Чистка — деревом: taskkill /T на vite и exe (грабли карточки 239).

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = process.argv[2] || path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe");
const CDP_PORT = Number(process.env.DUOPULSE_CDP_PORT || 9240);
const LAST_RUN = path.join(ROOT, "e2e", "page", "docs-last-run.json");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) =>
  new Promise((r) => {
    const p = spawn(cmd, args, { stdio: "ignore" });
    p.on("exit", () => r());
  });

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok, extra });
  console.log(`${ok ? "OK" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

function connect(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
    }
  };
  const open = new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  open.catch(() => {});
  const send = (method, params = {}) =>
    open.then(
      () =>
        new Promise((res, rej) => {
          const i = ++id;
          pending.set(i, { res, rej });
          ws.send(JSON.stringify({ id: i, method, params }));
        }),
    );
  const evalIn = (expr, awaitPromise = true) =>
    send("Runtime.evaluate", { expression: expr, awaitPromise, returnByValue: true }).then(
      (r) => {
        if (r?.exceptionDetails) {
          const d = r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "?";
          return "EXC: " + String(d).slice(0, 300);
        }
        return r?.result?.value;
      },
    );
  return { ws, send, evalIn };
}

const waitFor = async (fn, ms, stepMs = 400) => {
  for (let end = Date.now() + ms; Date.now() < end; ) {
    const v = await fn();
    if (v) return v;
    await sleep(stepMs);
  }
  return null;
};

/** Настоящий .docx библиотекой docx (пакет проекта): заголовок + абзацы;
 *  big=true — несжимаемый контент (случайный hex: deflate пакует повторяющийся
 *  текст в разы — провокация нескольких кусков base64 требует >512 КБ
 *  ПОСЛЕ zip-сжатия, duopulse-260). */
async function makeDocx(file, { big = false } = {}) {
  const { Document, Packer, Paragraph, TextRun, HeadingLevel } = await import("docx");
  const { randomBytes } = await import("node:crypto");
  const paras = [
    new Paragraph({ text: "DuoPulse Docs Smoke", heading: HeadingLevel.HEADING_1 }),
    new Paragraph({
      children: [new TextRun("Заява до суду про перегляд документів періоду 264.")],
    }),
  ];
  if (big) {
    // ~1.2 МБ случайного hex по абзацам — deflate почти не сжимает
    for (let i = 0; i < 240; i++) {
      const hex = randomBytes(2500).toString("hex");
      paras.push(new Paragraph({ children: [new TextRun(`${i}. ${hex}`)] }));
    }
  }
  const doc = new Document({ sections: [{ children: paras }] });
  const buf = await Packer.toBuffer(doc);
  fs.writeFileSync(file, buf);
  return buf.length;
}

/** Настоящая .xlsx-книга минимальной OOXML-структуры (duopulse-359): JSZip из
 *  node_modules проекта (общая зависимость с docx-preview). Ячейки — строка
 *  (inline), объект {num, style} (число со стилем cellXfs), общий текст.
 *  Стили книги: s=1 — встроенная дата (numFmtId 14), s=2 — кастомный формат
 *  с временем — проверка конвертации серила Excel в дату. */
async function makeXlsx(sheets) {
  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();
  const colLetters = (i) => {
    let s = "";
    for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) {
      s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    }
    return s;
  };
  const shared = [];
  for (const s of sheets)
    for (const row of s.rows)
      for (const c of row)
        if (c && typeof c === "object" && c.text !== undefined && !shared.includes(c.text))
          shared.push(c.text);
  const textCell = (c, col, r) => {
    const addr = `${colLetters(col)}${r}`;
    if (c === null || c === undefined || c === "") return "";
    if (typeof c === "string") return `<c r="${addr}" t="inlineStr"><is><t>${c}</t></is></c>`;
    if (c.text !== undefined) {
      const i = shared.indexOf(c.text);
      return `<c r="${addr}" t="s"><v>${i}</v></c>`;
    }
    const st = c.style ? ` s="${c.style}"` : "";
    return `<c r="${addr}"${st}><v>${c.num}</v></c>`;
  };
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
      .map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join("")}</sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
      )
      .join("")}</Relationships>`,
  );
  zip.file(
    "xl/styles.xml",
    `<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd.mm.yyyy\\ hh:mm"/></numFmts><cellXfs count="3"><xf numFmtId="0" xfId="0"/><xf numFmtId="14" xfId="0"/><xf numFmtId="164" xfId="0"/></cellXfs></styleSheet>`,
  );
  if (shared.length)
    zip.file(
      "xl/sharedStrings.xml",
      `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}" uniqueCount="${shared.length}">${shared
        .map((t) => `<si><t>${t}</t></si>`)
        .join("")}</sst>`,
    );
  sheets.forEach((s, i) => {
    zip.file(
      `xl/worksheets/sheet${i + 1}.xml`,
      `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${s.rows
        .map((row, r) => `<row r="${r + 1}">${row.map((c, col) => textCell(c, col, r + 1)).join("")}</row>`)
        .join("")}</sheetData></worksheet>`,
    );
  });
  return zip.generateAsync({ type: "nodebuffer" });
}

// чистка прошлых прогонов: только НАШ exe (Артём может держать свой DuoPulse)
const EXE_PS = EXE.replace(/\\/g, "\\");
try {
  await run("powershell", [
    "-NoProfile",
    "-Command",
    `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -eq '${EXE_PS}' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F }`,
  ]);
} catch {
  /* уже мертвы — ок */
}

// Чужой DuoPulse держит мьютекс single-instance → форвард ушёл бы в него
// (duopulse-163): фаза форварда тогда выключается (SKIP).
const foreign = (
  await (async () => {
    const p = spawn("powershell", [
      "-NoProfile",
      "-Command",
      `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -ne '${EXE_PS}' } | Measure-Object | Select-Object -ExpandProperty Count`,
    ]);
    return await new Promise((r) => {
      let out = "";
      p.stdout.on("data", (d) => (out += d));
      p.on("exit", () => r(out));
    });
  })()
).trim();
const singleInstanceFree = foreign === "0";

const vite = spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore" });
const tmp = fs.mkdtempSync(path.join(process.env.TEMP || "/tmp", "duopulse-264-"));
const docxPath = path.join(tmp, "заява до суду.docx"); // кириллица+пробелы — как из shell
const bigPath = path.join(tmp, "великий документ.docx");
const legacyPath = path.join(tmp, "старий формат.doc");
const smallBytes = await makeDocx(docxPath);
const bigBytes = await makeDocx(bigPath, { big: true });
// полная OLE2-сигнатура .doc (как у настоящих файлов; duopulse-359 —
// старый формат узнаётся и сниффом байт, и расширением)
fs.writeFileSync(legacyPath, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));

const appEnv = {
  ...process.env,
  APPDATA: tmp,
  DUOPULSE_ADBLOCK_LISTS: "",
  DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
  // CDP-порт — DUOPULSE_CDP_PORT (Core сам прокидывает remote-debugging-port
  // через API: elevated-процессам WebView2 режет WEBVIEW2_* env, задача 6.6)
  DUOPULSE_CDP_PORT: String(CDP_PORT),
  WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
};
const envLive = { ...appEnv };
if (singleInstanceFree) delete envLive.DUOPULSE_E2E_NO_SINGLE_INSTANCE;
const app = spawn(EXE, [docxPath], { stdio: "ignore", env: appEnv });

/** Цель-страница docs: цель localhost:5173 с хуком __duopulseDocs (у живого
 *  экземпляра таких целей НЕСКОЛЬКО — хром «main» и вкладка page-docs-N;
 *  проверяем хуком, а не порядком в /json). */
async function findDocsTargets() {
  let list = [];
  try {
    list = await (await fetch(`http://localhost:${CDP_PORT}/json`)).json();
  } catch {
    return [];
  }
  const out = [];
  for (const t of list) {
    if (t.type !== "page" || !/localhost:5173/.test(t.url) || /panel=/.test(t.url)) continue;
    const w = connect(t.webSocketDebuggerUrl);
    const has = await w
      .send("Runtime.evaluate", {
        expression: `typeof window.__duopulseDocs === "function"`,
        returnByValue: true,
      })
      .then((r) => r?.result?.value === true)
      .catch(() => false);
    if (has) out.push({ t, ws: w });
    else w.ws.close();
  }
  return out;
}

try {
  let docs = await waitFor(() => findDocsTargets().then((a) => (a.length ? a : null)), 90000);
  check("первая вкладка docs поднялась по argv (CDP-цель)", !!docs, docs?.[0]?.t?.url ?? "не дождались");
  if (!docs) throw new Error("нет CDP-цели");
  let ws = docs[0].ws;
  await ws.send("Runtime.enable").catch(() => {});

  // --- 1. это страница docs, не file:// ------------------------------------
  let snap = await waitFor(
    () => ws.evalIn(`typeof window.__duopulseDocs === "function" ? window.__duopulseDocs() : null`),
    30000,
  );
  const snap1 = typeof snap === "object" && snap !== null ? snap : {};
  check("страница docs живёт (снапшот __duopulseDocs)", snap1.status !== undefined, JSON.stringify(snap1).slice(0, 200));

  // --- 2. канонический адрес вкладки — duopulse://docs?src=… ---------------
  // контекст читаем через __TAURI_INTERNALS__ (как Core держит URL вкладки):
  // docs.context обязан отозваться по метке webview и отдать путь/имя
  const ctx = await ws.evalIn(
    `(async () => {
      const i = window.__TAURI_INTERNALS__;
      const label = i?.metadata?.currentWebview?.label;
      return await i.invoke("docs_context", { params: { label } });
    })()`,
  );
  const ctx1 = typeof ctx === "object" && ctx !== null ? ctx : {};
  check(
    "docs.context отдаёт путь/имя по каноническому URL вкладки",
    ctx1.name === "заява до суду.docx" && String(ctx1.path).endsWith("заява до суду.docx"),
    JSON.stringify(ctx1).slice(0, 200),
  );

  // --- 3. рендер docx-preview: заголовок и абзац ----------------------------
  const rendered = await waitFor(
    () =>
      ws.evalIn(
        `(() => {
          const s = document.querySelector("section.docx");
          if (!s) return null;
          const h = s.querySelector("h1,h2,h3,p");
          return { head: h?.textContent ?? "", snap: window.__duopulseDocs() };
        })()`,
      ),
    30000,
  );
  const r1 = typeof rendered === "object" && rendered !== null ? rendered : {};
  check(
    "документ отрендерен (заголовок в section.docx)",
    String(r1.head).includes("DuoPulse Docs Smoke"),
    String(r1.head).slice(0, 120),
  );
  check(
    "статус shown, имя и страницы в снапшоте",
    r1.snap?.status === "shown" && r1.snap?.name === "заява до суду.docx" && r1.snap?.sections >= 1,
    JSON.stringify(r1.snap ?? {}).slice(0, 200),
  );
  check("малый документ прочитан целиком", smallBytes > 0 && r1.snap?.status === "shown", `${smallBytes} байт`);

  // --- 4. большой документ: несколько кусков base64 --------------------------
  // отдельная WEBVIEW2-песочница и полная смерть прошлого экземпляра:
  // шквал запусков на одной папке ложно валит старт (грабли ERROR_BUSY)
  await run("taskkill", ["/PID", String(app.pid), "/T", "/F"]).catch(() => {});
  await waitFor(async () => (app.exitCode !== null ? app.exitCode : null), 30000, 300);
  const env2 = { ...appEnv, WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data-2") };
  const app2 = spawn(EXE, [bigPath], { stdio: "ignore", env: env2 });
  let docs2 = await waitFor(() => findDocsTargets().then((a) => (a.length ? a : null)), 90000);
  ws = docs2?.[0]?.ws ?? null;
  if (ws) {
    await ws.send("Runtime.enable").catch(() => {});
    const bigRender = await waitFor(
      () =>
        ws.evalIn(
          `(() => {
            const s = window.__duopulseDocs?.();
            if (!s || s.status !== "shown") return null;
            const sec = document.querySelectorAll("section.docx").length;
            return { snap: s, sections: sec };
          })()`,
        ),
      60000,
    );
    const b = typeof bigRender === "object" && bigRender !== null ? bigRender : {};
    check(
      "большой документ (>512 КБ, несколько кусков duopulse-260) отрендерен",
      b.snap?.status === "shown" && bigBytes > 512 * 1024 && b.sections >= 1,
      `${bigBytes} байт, секций: ${b.sections ?? 0}`,
    );
  } else {
    check("большой документ: цель не поднялась", false, "не дождались");
  }
  if (!app2.killed) await run("taskkill", ["/PID", String(app2.pid), "/T", "/F"]).catch(() => {});
  await waitFor(async () => (app2.exitCode !== null ? app2.exitCode : null), 30000, 300);

  // --- 5. старый формат .doc — подсказка --------------------------------------
  const env3 = { ...appEnv, WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data-3") };
  const app3 = spawn(EXE, [legacyPath], { stdio: "ignore", env: env3 });
  let docs3 = await waitFor(() => findDocsTargets().then((a) => (a.length ? a : null)), 90000);
  ws = docs3?.[0]?.ws ?? null;
  if (ws) {
    await ws.send("Runtime.enable").catch(() => {});
    const legacy = await waitFor(() => ws.evalIn(`window.__duopulseDocs?.()`), 30000);
    const l = typeof legacy === "object" && legacy !== null ? legacy : {};
    const legacyText = await ws.evalIn(`document.querySelector(".docs-hint")?.textContent ?? ""`);
    check(
      ".doc — подсказка о старом формате (страница не падает)",
      l.status === "legacy" && String(legacyText).includes(".docx"),
      `${l.status ?? "?"}: ${String(legacyText).slice(0, 80)}`,
    );
  } else {
    check(".doc: цель не поднялась", false, "не дождались");
  }
  if (!app3.killed) await run("taskkill", ["/PID", String(app3.pid), "/T", "/F"]).catch(() => {});
  await waitFor(async () => (app3.exitCode !== null ? app3.exitCode : null), 30000, 300);

  // --- 5b. ТАБЛИЦЫ EXCEL (duopulse-359) ---------------------------------------
  // «Звірка 2026_12_29.xls» — xlsx-контейнер с чужим расширением (так
  // экспортируют генераторы): открывается ТАБЛИЦЕЙ по argv; маршрут решает
  // СОДЕРЖИМОЕ zip, не расширение. Настоящий OLE .xls — подсказка
  // «пересохраните в .xlsx» (как .doc у Word).
  {
    const xlsPath = path.join(tmp, "звірка 2026_12_29.xls"); // кириллица+пробелы — как из shell
    const oleXlsPath = path.join(tmp, "справжній старий.xls");
    // серил 2026-12-30 (дни от 1899-12-30) — дата «30.12.2026» в таблице
    const serial = (Date.parse("2026-12-30") - Date.parse("1899-12-30")) / 86400000;
    fs.writeFileSync(
      xlsPath,
      await makeXlsx([
        {
          name: "Звірка",
          rows: [
            ["Товар", "Кількість", "Дата"],
            ["Дріт", { num: "12.5" }, { num: String(serial), style: 1 }],
            ["Кабель", { num: "3" }, { num: `${serial}.6326388889`, style: 2 }],
          ],
        },
        { name: "Другий лист", rows: [["рядок другого листа"]] },
      ]),
    );
    fs.writeFileSync(oleXlsPath, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));

    const env7 = { ...appEnv, WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data-7") };
    const app7 = spawn(EXE, [xlsPath], { stdio: "ignore", env: env7 });
    const docs7 = await waitFor(() => findDocsTargets().then((a) => (a.length ? a : null)), 90000);
    const w7 = docs7?.[0]?.ws ?? null;
    if (w7) {
      await w7.send("Runtime.enable").catch(() => {});
      const table = await waitFor(
        () =>
          w7.evalIn(
            `(() => { const s = window.__duopulseDocs?.(); if (!s || s.status !== "shown" || s.kind !== "sheet") return null; const t = document.querySelector(".xlsx-table"); return t ? { snap: s, text: t.textContent.slice(0, 2000), rows: t.querySelectorAll("tbody tr").length } : null; })()`,
          ),
        30000,
      );
      const tb = typeof table === "object" && table !== null ? table : {};
      check(
        "«звірка.xls» (xlsx-начинка) открылась ТАБЛИЦЕЙ по argv",
        tb.snap?.kind === "sheet" && tb.rows >= 3,
        JSON.stringify(tb.snap ?? {}).slice(0, 160),
      );
      check(
        "ячейки книги в таблице (общие строки и числа, не индексы)",
        String(tb.text).includes("Товар") && String(tb.text).includes("Дріт") && String(tb.text).includes("12.5"),
        String(tb.text).slice(0, 100),
      );
      const text2 = await w7.evalIn(`document.querySelector(".xlsx-table")?.textContent ?? ""`);
      check(
        "дата по стилю книги: серил → «30.12.2026», сырого серила нет",
        String(text2).includes("30.12.2026") && !/\d{5}\.\d/.test(String(text2)),
        String(text2).slice(0, 100),
      );
      check(
        "переключатель листов в шапке (2 листа)",
        (await w7.evalIn(
          `(() => { const s = document.querySelector(".docs-sheets"); return s && !s.hidden && s.options.length === 2 && s.options[0].textContent === "Звірка" ? 1 : 0; })()`,
        )) === 1,
      );
      await w7.evalIn(
        `(() => { const s = document.querySelector(".docs-sheets"); s.value = "Другий лист"; s.dispatchEvent(new Event("change")); return 1; })()`,
        false,
      );
      const switched = await waitFor(
        () =>
          w7.evalIn(
            `(() => { const s = window.__duopulseDocs?.(); const b = document.querySelector(".xlsx-table")?.textContent ?? ""; return s?.sheet === "Другий лист" && b.includes("рядок другого листа") && !b.includes("Товар") ? 1 : 0; })()`,
          ),
        30000,
      );
      check("переключение листа перерисовывает таблицу", switched === 1);
      check(
        "правка таблицы недоступна (✎ скрыта)",
        (await w7.evalIn(`document.querySelector(".docs-edit")?.hidden === true ? 1 : 0`)) === 1,
      );
      w7.ws.close();
    } else {
      check("«звірка.xls»: цель не поднялась", false, "не дождались");
    }
    if (!app7.killed) await run("taskkill", ["/PID", String(app7.pid), "/T", "/F"]).catch(() => {});
    await waitFor(async () => (app7.exitCode !== null ? app7.exitCode : null), 30000, 300);

    const env8 = { ...appEnv, WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data-8") };
    const app8 = spawn(EXE, [oleXlsPath], { stdio: "ignore", env: env8 });
    const docs8 = await waitFor(() => findDocsTargets().then((a) => (a.length ? a : null)), 90000);
    const w8 = docs8?.[0]?.ws ?? null;
    if (w8) {
      await w8.send("Runtime.enable").catch(() => {});
      const legacyXls = await waitFor(() => w8.evalIn(`window.__duopulseDocs?.()`), 30000);
      const lx = typeof legacyXls === "object" && legacyXls !== null ? legacyXls : {};
      const legacyText = await w8.evalIn(`document.querySelector(".docs-hint")?.textContent ?? ""`);
      check(
        "настоящий OLE .xls — подсказка «пересохраните в .xlsx»",
        lx.status === "legacy" && String(legacyText).includes(".xlsx"),
        `${lx.status ?? "?"}: ${String(legacyText).slice(0, 90)}`,
      );
      w8.ws.close();
    } else {
      check("OLE .xls: цель не поднялась", false, "не дождались");
    }
    if (!app8.killed) await run("taskkill", ["/PID", String(app8.pid), "/T", "/F"]).catch(() => {});
    await waitFor(async () => (app8.exitCode !== null ? app8.exitCode : null), 30000, 300);
  }

  // --- 6. ПРАВКА И СОХРАНЕНИЕ (этап 2 duopulse-265) -------------------------
  // открыть документ → ✎ (editing=true, HTML в contentEditable) → правка
  // текста → 💾 → байты НА ДИСКЕ изменились → страница перечитала (shown с
  // новой правкой) → cold-start повторно открывает сохранённый текст
  {
    const env5 = { ...appEnv, WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data-5") };
    const app5 = spawn(EXE, [docxPath], { stdio: "ignore", env: env5 });
    let docs5 = await waitFor(() => findDocsTargets().then((a) => (a.length ? a : null)), 90000);
    ws = docs5?.[0]?.ws ?? null;
    if (ws) {
      await ws.send("Runtime.enable").catch(() => {});
      await waitFor(
        () => ws.evalIn(`window.__duopulseDocs?.()?.status === "shown" ? 1 : 0`, false),
        30000,
      );
      // ✎ — режим правки
      let s = await ws.evalIn(
        `document.querySelector(".docs-edit")?.click(), "clicked"`,
      ).catch(() => null);
      const editing = await waitFor(
        () => ws.evalIn(`window.__duopulseDocs?.()?.editing === true ? 1 : 0`, false),
        30000,
      );
      check("✎ включает режим правки (снапшот editing)", editing === 1, `snap: ${JSON.stringify(await ws.evalIn("window.__duopulseDocs?.()", false)).slice(0, 120)}`);
      const editableHtml = await ws.evalIn(
        `(() => { const e = document.querySelector(".docs-editor"); return e && e.contentEditable === "true" && e.innerHTML.length > 50 ? e.innerHTML.slice(0, 200) : null; })()`,
      );
      check("contentEditable с HTML документа (mammoth)", typeof editableHtml === "string" && editableHtml.includes("DuoPulse Docs Smoke"), String(editableHtml).slice(0, 80));
      // правка текста как из-под пользователя: заменить заголовок
      const MARK = "Заява ВИПРАВЛЕНА стендом 265";
      await ws.evalIn(
        `(() => { const h = document.querySelector(".docs-editor h1"); if (h) h.textContent = "${MARK}"; else document.querySelector(".docs-editor").insertAdjacentHTML("beforeend", "<h1>${MARK}</h1>"); return 1; })()`,
        false,
      );
      // 💾 — сохранение в исходный файл
      const bytesBefore = fs.readFileSync(docxPath).length;
      await ws.evalIn(`document.querySelector(".docs-save")?.click(), "clicked"`, false);
      const saved = await waitFor(
        () => ws.evalIn(`window.__duopulseDocs?.()?.edited === true ? 1 : 0`, false),
        30000,
      );
      check("💾 сохраняет в исходный файл (снапшот edited)", saved === 1);
      const bytesAfter = fs.readFileSync(docxPath).length;
      check("байты файла на диске изменились", bytesAfter !== bytesBefore, `${bytesBefore} → ${bytesAfter}`);
      // страница перечитала документ (без перезапуска)
      const reread = await waitFor(
        () => ws.evalIn(
          `(() => { const s = window.__duopulseDocs?.(); const b = document.querySelector(".docs-body section.docx")?.textContent ?? ""; return s && !s.editing && s.status === "shown" && b.includes("${MARK}") ? 1 : 0; })()`,
          false,
        ),
        30000,
      );
      check("после сохранения страница перечитала файл (правка видна)", reread === 1);
      // cold-start повторно: argv открывает сохранённый файл
      if (!app5.killed) await run("taskkill", ["/PID", String(app5.pid), "/T", "/F"]).catch(() => {});
      await waitFor(async () => (app5.exitCode !== null ? app5.exitCode : null), 30000, 300);
      const env6 = { ...appEnv, WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data-6") };
      const app6 = spawn(EXE, [docxPath], { stdio: "ignore", env: env6 });
      const docs6 = await waitFor(() => findDocsTargets().then((a) => (a.length ? a : null)), 90000);
      const w6 = docs6?.[0]?.ws ?? null;
      const rereadCold = w6
        ? await w6.evalIn(
            `(async () => { for (let i = 0; i < 30; i++) { const b = document.querySelector(".docs-body section.docx")?.textContent ?? ""; if (b.includes("${MARK}")) return 1; await new Promise(r => setTimeout(r, 1000)); } return 0; })()`,
          ).catch(() => 0)
        : 0;
      check("повторное открытие файла показывает сохранённый текст", rereadCold === 1);
      if (w6) w6.ws.close();
      if (!app6.killed) await run("taskkill", ["/PID", String(app6.pid), "/T", "/F"]).catch(() => {});
      await waitFor(async () => (app6.exitCode !== null ? app6.exitCode : null), 30000, 300);
    } else {
      check("правка/сохранение: цель не поднялась", false, "не дождались");
    }
  }

  // --- 6. single-instance форвард при живом окне (duopulse-163) --------------
  // Мьютекс свободен → поднимаем живой экземпляр с single-instance ВКЛЮЧЁН,
  // второй процесс с .docx форвардит argv и гаснет (exit 0), в живом
  // открывается ВТОРАЯ docs-вкладка. Чужой DuoPulse — SKIP.
  if (singleInstanceFree) {
    const env4 = { ...envLive, WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data-4") };
    const app4 = spawn(EXE, [docxPath], { stdio: "ignore", env: env4 });
    const docs4 = await waitFor(() => findDocsTargets().then((a) => (a.length ? a : null)), 90000);
    if (docs4) {
      for (const d of docs4) d.ws.ws.close();
      const appLive = spawn(EXE, [docxPath], { stdio: "ignore", env: env4 });
      // exitCode 0 фальшив в булевом контексте — ждём событие exit, не опрос
      const exited = await new Promise((res) => {
        const timer = setTimeout(() => res(null), 30000);
        appLive.once("exit", (code) => {
          clearTimeout(timer);
          res(code);
        });
      });
      const docsAfter = exited !== null
        ? await waitFor(
            () => findDocsTargets().then((a) => (a.length >= 2 ? a : null)),
            30000,
          )
        : [];
      for (const d of docsAfter) d.ws.ws.close();
      check(
        "второй экземпляр с .docx гаснет (форвард argv), в живом — вторая docs-вкладка",
        exited === 0 && docsAfter.length === 2,
        `exit=${exited}, docs-вкладок: ${docs4.length} → ${docsAfter.length}`,
      );
    } else {
      check("single-instance: живой экземпляр не поднялся", false, "не дождались");
    }
    if (!app4.killed) await run("taskkill", ["/PID", String(app4.pid), "/T", "/F"]).catch(() => {});
    await waitFor(async () => (app4.exitCode !== null ? app4.exitCode : null), 30000, 300);
  } else {
    check(
      "single-instance форвард (SKIP)",
      true,
      `чужой duopulse.exe держит мьютекс (${foreign}) — duopulse-163`,
    );
  }
} catch (e) {
  check("стенд завершился без исключения", false, String(e).slice(0, 200));
} finally {
  const passed = results.filter((r) => r.ok).length;
  fs.mkdirSync(path.dirname(LAST_RUN), { recursive: true });
  fs.writeFileSync(
    LAST_RUN,
    JSON.stringify({ when: new Date().toISOString(), exe: EXE, passed, total: results.length, results }, null, 2),
  );
  // чистка ДЕРЕВОМ (грабли 239: vite.kill() оставляет сироту на 5173) + наш exe
  try { app.kill(); } catch {}
  try { vite.kill(); } catch {}
  await run("taskkill", ["/PID", String(app.pid), "/T", "/F"]).catch(() => {});
  await run("taskkill", ["/PID", String(vite.pid), "/T", "/F"]).catch(() => {});
  try {
    await run("powershell", [
      "-NoProfile",
      "-Command",
      `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -eq '${EXE_PS}' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F }`,
    ]);
  } catch {
    /* уже мертвы — ок */
  }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  console.log(`\n${passed}/${results.length} проверок прошло; артефакт: ${LAST_RUN}`);
  process.exit(passed === results.length ? 0 : 1);
}

// Просмотрщик таблиц Excel (.xlsx, duopulse-359): разбор OOXML-книги
// (JSZip — общая зависимость с docx-preview, в бандле не дублируется) и рендер
// таблицей в контейнер. Страница duopulse://docs различает Word/Excel по
// СОДЕРЖИМОМУ zip (word/document.xml vs xl/workbook.xml), а не по расширению:
// желаемая «Звірка *.xls» — это xlsx-контейнер с чужим расширением (так
// экспортируют многие генераторы). Настоящий бинарный .xls (OLE-сигнатура,
// Excel 97-2003) парсинга нет — страница показывает подсказку «пересохраните
// в .xlsx» (как .doc у Word).
import JSZip from "jszip";

/** Снапшот рендера книги (для строки статуса и window.__duopulseDocs). */
export interface XlsxSnapshot {
  /** Имена листов книги (порядок книги). */
  sheets: string[];
  /** Имя отрисованного листа. */
  sheet: string;
  /** Строк в отрисованной таблице (после потолка). */
  rows: number;
  /** Широта таблицы: максимум колонок. */
  cols: number;
  /** Таблица урезана потолком строк (MAX_ROWS). */
  truncated: boolean;
}

const ZIP_MAGIC = [0x50, 0x4b]; // «PK»
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]; // составной файл (старые Office)

/** Похоже ли на ZIP-контейнер (docx/xlsx — оба). */
export function isZipBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === ZIP_MAGIC[0] && bytes[1] === ZIP_MAGIC[1];
}

/** Бинарный формат Office 97-2003 (OLE/CFB) — старые .doc и .xls. */
export function isOleBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && OLE_MAGIC.every((x, i) => bytes[i] === x);
}

/** Что внутри ZIP-контейнера: Word (word/document.xml), Excel
 *  (xl/workbook.xml) или чужой zip. */
export async function zipContentKind(
  bytes: Uint8Array,
): Promise<"word" | "sheet" | "unknown"> {
  const zip = await JSZip.loadAsync(bytes);
  if (zip.file("word/document.xml")) return "word";
  if (zip.file("xl/workbook.xml")) return "sheet";
  return "unknown";
}

/** Потолок строк таблицы: звірки — десятки строк, а лист на миллион строк
 *  заморозил бы вкладку; дальше — обрезка с пометкой truncated. */
const MAX_ROWS = 10_000;

/** «A1» → 0, «AB12» → 27 (0-базный индекс колонки из адреса ячейки). */
function colIndexOf(addr: string): number {
  let n = 0;
  for (const ch of addr) {
    if (ch >= "A" && ch <= "Z") n = n * 26 + (ch.charCodeAt(0) - 64);
    else if (ch >= "a" && ch <= "z") n = n * 26 + (ch.charCodeAt(0) - 96);
    else break;
  }
  return n - 1;
}

/** Номер колонки → буквы (0 → A, 27 → AB) — шапка таблицы. */
function colName(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  }
  return s;
}

const BUILTIN_DATE_FMTS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, // даты/время локали
  ...Array.from({ length: 10 }, (_, i) => 27 + i), // 27–36 варианты дат
  45, 46, 47, // время
  ...Array.from({ length: 9 }, (_, i) => 50 + i), // 50–58 варианты дат
]);

/** Файл из zip по имени БЕЗ УЧЁТА РЕГИСТРА: генераторы пишут и
 *  «xl/sharedStrings.xml», и «xl/SharedStrings.xml» (TDSheet желаемой
 *  «Звірки» — с заглавных; zip-каталог регистрозависим). */
function zipFile(zip: JSZip, name: string): JSZip.JSZipObject | null {
  const exact = zip.file(name);
  if (exact) return exact;
  const lower = name.toLowerCase();
  for (const f of Object.keys(zip.files)) {
    if (f.toLowerCase() === lower) return zip.file(f);
  }
  return null;
}

/** Код формата — дата/время? Кастомные коды узнаём по буквам d/m/y/h/s вне
 *  кавычек и [скобок]-локалей («0.00» и «#,##0» букв не дают). */
function fmtIsDate(code: string): boolean {
  const stripped = code
    .replace(/"[^"]*"/g, "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\\./g, "");
  return /[dmyhs]/i.test(stripped);
}

/** Excel-серил → JS Date (25569 дней от 1899-12-30 до unix-эпохи; для
 *  современных дат фальшивое 29.02.1900 Excel не задевает). */
function serialToDate(serial: number): Date {
  return new Date(Math.round((serial - 25569) * 86_400_000));
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function fmtCellDate(d: Date, withTime: boolean): string {
  const day = `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
  return withTime && (d.getUTCHours() || d.getUTCMinutes() || d.getUTCSeconds())
    ? `${day} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
    : day;
}

interface Book {
  sheets: { name: string; path: string }[];
  shared: string[];
  dateStyles: Set<number>;
  timeStyles: Set<number>;
}

async function parseBook(zip: JSZip): Promise<Book> {
  const parser = new DOMParser();
  const readText = async (name: string): Promise<string> =>
    (await zipFile(zip, name)?.async("string")) ?? "";

  // workbook.xml: имена листов + r:id; порядок и адреса — через rels
  const wb = parser.parseFromString(await readText("xl/workbook.xml"), "application/xml");
  const rels = parser.parseFromString(
    await readText("xl/_rels/workbook.xml.rels"),
    "application/xml",
  );
  const relById = new Map<string, string>();
  for (const rel of rels.getElementsByTagName("Relationship")) {
    const target = rel.getAttribute("Target") ?? "";
    relById.set(
      rel.getAttribute("Id") ?? "",
      target.startsWith("/") ? target.slice(1) : `xl/${target}`,
    );
  }
  const sheets = [...wb.getElementsByTagName("sheet")]
    .map((s) => ({
      name: s.getAttribute("name") ?? "Лист",
      path: relById.get(s.getAttribute("r:id") ?? "") ?? "",
    }))
    .filter((s) => s.path);
  if (!sheets.length) throw new Error("в книге нет листов (xl/workbook.xml)");

  // sharedStrings: <si> — строка целиком (в т.ч. rich-текст: склейка всех <t>)
  const shared: string[] = [];
  const sst = await zipFile(zip, "xl/sharedStrings.xml")?.async("string");
  if (sst) {
    for (const si of parser.parseFromString(sst, "application/xml").getElementsByTagName("si")) {
      let text = "";
      for (const t of si.getElementsByTagName("t")) text += t.textContent ?? "";
      shared.push(text);
    }
  }

  // styles.xml: какие СТИЛИ ЯЧЕЕК (индексы cellXfs — атрибут s ячейки) — дата
  // и дата со временем. Кастомный numFmt ПЕРЕБИВАЕТ встроенный код того же
  // номера: желаемая «Звірка» (генератор TDSheet) переопределяет 51 числом
  // «0.00;[Red]-0.00», а builtin 51 — дата; решает formatCode переопределения
  // (пустой код — не дата), builtin-набор — только для номеров без кастома.
  const dateStyles = new Set<number>();
  const timeStyles = new Set<number>();
  const stylesXml = await readText("xl/styles.xml");
  if (stylesXml) {
    const st = parser.parseFromString(stylesXml, "application/xml");
    const custom = new Map<string, string>();
    for (const f of st.getElementsByTagName("numFmt")) {
      custom.set(f.getAttribute("numFmtId") ?? "", f.getAttribute("formatCode") ?? "");
    }
    [...st.getElementsByTagName("cellXfs")]
      .flatMap((xfs) => [...xfs.getElementsByTagName("xf")])
      .forEach((xf, i) => {
        const id = xf.getAttribute("numFmtId") ?? "";
        if (!id) return; // без numFmtId — General (число/строка)
        const n = Number(id);
        const isDate = custom.has(id)
          ? fmtIsDate(custom.get(id) ?? "")
          : BUILTIN_DATE_FMTS.has(n);
        if (isDate) {
          dateStyles.add(i);
          if (/[hs]/i.test((custom.get(id) ?? "").replace(/"[^"]*"/g, ""))) timeStyles.add(i);
        }
      });
  }
  return { sheets, shared, dateStyles, timeStyles };
}

/** Значение ячейки как текст (числа — как записаны в XML, даты — по стилю).
 *  Пустой <v> — пустая ячейка: генераторы ставят t="e" (ошибка формулы)
 *  БЕЗ значения на каждой пустой ячейке (желаемая «Звірка» сплошь такая) —
 *  «#ОШИБКА» на весь экран ничего не значит; код ошибки показываем только
 *  когда он есть в файле (#REF! и т.п.). */
function cellText(
  cell: Element,
  book: Book,
): string {
  const t = cell.getAttribute("t");
  const v = cell.getElementsByTagName("v")[0]?.textContent ?? "";
  if (!v && t !== "inlineStr") return "";
  if (t === "s") return book.shared[Number(v)] ?? "";
  if (t === "inlineStr") {
    let text = "";
    for (const el of cell.getElementsByTagName("t")) text += el.textContent ?? "";
    return text;
  }
  if (t === "b") return v === "1" ? "TRUE" : "FALSE";
  if (t === "e") return v;
  // число: стиль-дата → серил в дату (серил в строку показывать нельзя —
  // «45985» вместо «30.12.2026»)
  const style = Number(cell.getAttribute("s") ?? "0");
  const num = Number(v);
  if (v && book.dateStyles.has(style) && Number.isFinite(num) && num > 0) {
    return fmtCellDate(serialToDate(num), book.timeStyles.has(style));
  }
  return v;
}

/** Отрисовать книгу .xlsx в контейнер таблицей (заголовочная строка букв и
 *  колонка номеров строк — как в Excel). Повторный вызов с тем же контейнером
 *  перерисовывает его (переключение листа). maxRows — потолок строк
 *  (дефолт MAX_ROWS; тесты урезают потолок — happy-dom на 10k-строчной
 *  таблице на минуты медленнее живого WebView2). */
export async function renderXlsx(
  bytes: Uint8Array,
  container: HTMLElement,
  sheetName?: string,
  maxRows: number = MAX_ROWS,
): Promise<XlsxSnapshot> {
  const zip = await JSZip.loadAsync(bytes);
  const book = await parseBook(zip);
  const sheet =
    book.sheets.find((s) => s.name === sheetName) ?? book.sheets[0];
  const xml = await zipFile(zip, sheet.path)?.async("string");
  if (!xml) throw new Error(`лист «${sheet.name}» не прочитан (${sheet.path})`);

  const parser = new DOMParser();
  const doc = parser.parseFromString(xml, "application/xml");

  container.textContent = "";
  const table = document.createElement("table");
  table.className = "xlsx-table";

  const rows: string[][] = [];
  let maxCols = 0;
  let truncated = false;
  let rendered = 0;
  for (const row of doc.getElementsByTagName("row")) {
    if (rendered >= maxRows) {
      truncated = true;
      break;
    }
    const cells: string[] = [];
    for (const cell of row.getElementsByTagName("c")) {
      const text = cellText(cell, book);
      if (!text) continue; // пустые и стилевые ячейки без значений
      const idx = colIndexOf(cell.getAttribute("r") ?? "");
      if (idx >= 0) cells[idx] = text;
    }
    maxCols = Math.max(maxCols, cells.length);
    rows.push(cells);
    rendered++;
  }

  // шапка: буквы колонок (настоящие th — семантика заголовков)
  const thead = table.createTHead();
  const headRow = thead.insertRow();
  const th = (text: string): HTMLTableCellElement => {
    const el = document.createElement("th");
    el.textContent = text;
    return el;
  };
  headRow.append(th("#"));
  for (let c = 0; c < maxCols; c++) {
    headRow.append(th(colName(c)));
  }
  const tbody = table.createTBody();
  rows.forEach((cells, i) => {
    const tr = tbody.insertRow();
    tr.insertCell().textContent = String(i + 1);
    for (let c = 0; c < maxCols; c++) {
      tr.insertCell().textContent = cells[c] ?? "";
    }
  });
  container.append(table);

  return {
    sheets: book.sheets.map((s) => s.name),
    sheet: sheet.name,
    rows: rows.length,
    cols: maxCols,
    truncated,
  };
}

// Тесты просмотрщика таблиц Excel (duopulse-359): сигнатуры форматов
// (ZIP vs OLE), разбор книги (листы/общие строки/инлайн-строки/числа/даты
// по стилям), шапка колонок, переключение листов, потолок строк. Книгу
// собираем JSZip'ом (та же библиотека, что и в рендере) — живой рендер
// вкладки duopulse://docs покрывает смоук e2e/page/docs-smoke.mjs.
// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from "vitest";
import JSZip from "jszip";
import { isOleBytes, isZipBytes, renderXlsx } from "./xlsx";

/** Серил Excel для даты (дней от 1899-12-30). */
const serialOf = (iso: string): number =>
  (Date.parse(iso) - Date.parse("1899-12-30")) / 86_400_000;

interface FixtureCell {
  text?: string; // общий текст (sharedStrings)
  inline?: string;
  num?: string;
  str?: string; // результат формулы
  bool?: boolean;
  style?: number;
}
interface FixtureSheet {
  name: string;
  rows: (FixtureCell | string | null)[][];
}

/** Индекс колонки → адресные буквы (0 → A, 26 → AA) — как Excel в r-адресе. */
const colLetters = (i: number): string => {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  }
  return s;
};

/** Собрать xlsx-контейнер минимальной, но настоящей структуры OOXML. */
async function makeBook(sheets: FixtureSheet[], withSst = true): Promise<Uint8Array> {
  const zip = new JSZip();
  const contentTypes = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    ...sheets.map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    ),
    "</Types>",
  ].join("");
  zip.file("[Content_Types].xml", contentTypes);
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
      .map(
        (s, i) =>
          `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
      )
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
  // стили: s=1 — встроенная дата 14, s=2 — кастомный формат с временем
  zip.file(
    "xl/styles.xml",
    `<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd.mm.yyyy\\ hh:mm"/></numFmts><cellXfs count="3"><xf numFmtId="0" xfId="0"/><xf numFmtId="14" xfId="0"/><xf numFmtId="164" xfId="0"/></cellXfs></styleSheet>`,
  );
  if (withSst) {
    const shared: string[] = [];
    for (const s of sheets)
      for (const row of s.rows)
        for (const c of row)
          if (typeof c === "object" && c && typeof c.text === "string") shared.push(c.text);
    zip.file(
      "xl/sharedStrings.xml",
      `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}" uniqueCount="${shared.length}">${shared
        .map((t) => `<si><t>${t}</t></si>`)
        .join("")}</sst>`,
    );
  }
  sheets.forEach((s, i) => {
    const rowsXml = s.rows
      .map((row, r) => {
        const cellsXml = row
          .map((c, col) => {
            const addr = `${colLetters(col)}${r + 1}`;
            if (c === null || c === undefined || c === "") return "";
            if (typeof c === "string")
              return `<c r="${addr}" t="inlineStr"><is><t>${c}</t></is></c>`;
            if (c.text !== undefined)
              return `<c r="${addr}" t="s"><v>${sharedIndexOf(sheets, c.text)}</v></c>`;
            if (c.inline !== undefined)
              return `<c r="${addr}" t="inlineStr"><is><t>${c.inline}</t></is></c>`;
            if (c.str !== undefined) return `<c r="${addr}" t="str"><v>${c.str}</v></c>`;
            if (c.bool !== undefined) return `<c r="${addr}" t="b"><v>${c.bool ? 1 : 0}</v></c>`;
            const st = c.style ? ` s="${c.style}"` : "";
            return `<c r="${addr}"${st}><v>${c.num ?? ""}</v></c>`;
          })
          .join("");
        return `<row r="${r + 1}">${cellsXml}</row>`;
      })
      .join("");
    zip.file(
      `xl/worksheets/sheet${i + 1}.xml`,
      `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`,
    );
  });
  return zip.generateAsync({ type: "uint8array" });
}

function sharedIndexOf(sheets: FixtureSheet[], text: string): number {
  const shared: string[] = [];
  for (const s of sheets)
    for (const row of s.rows)
      for (const c of row)
        if (typeof c === "object" && c && typeof c.text === "string" && !shared.includes(c.text))
          shared.push(c.text);
  return shared.indexOf(text);
}

describe("сигнатуры форматов", () => {
  it("ZIP и OLE различаются по магии", () => {
    expect(isZipBytes(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]))).toBe(true);
    expect(isZipBytes(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3, 4]))).toBe(false);
    expect(isOleBytes(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))).toBe(true);
    expect(isOleBytes(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xa1, 0xb1, 0x1a, 0xe1]))).toBe(false);
    expect(isZipBytes(new Uint8Array([0x3c, 0x3f, 0x78, 0x6d]))).toBe(false);
    expect(isZipBytes(new Uint8Array([0x50, 0x4b]))).toBe(false);
  });
});

describe("renderXlsx", () => {
  let bytes: Uint8Array;
  beforeAll(async () => {
    bytes = await makeBook([
      {
        name: "Звірка",
        rows: [
          ["Товар", "Кількість", "Дата", { text: "Опис" }],
          ["Дріт", { num: "12.5" }, { num: String(serialOf("2026-12-30")), style: 1 }, { bool: true }],
          [
            "Кабель",
            { num: "3" },
            { num: String(serialOf("2026-12-30") + 0.6326388889), style: 2 },
            { str: "=A1&B1" },
          ],
          [null, null, null, { inline: "інлайн-рядок" }],
        ],
      },
      {
        name: "Другий лист",
        rows: [["лист 2", null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, { text: "AA-колонка" }]],
      },
    ]);
  });

  it("рисует таблицу: заголовки-буквы, общие строки, инлайн, числа", async () => {
    const box = document.createElement("div");
    const snap = await renderXlsx(bytes, box);
    expect(snap.sheets).toEqual(["Звірка", "Другий лист"]);
    expect(snap.sheet).toBe("Звірка");
    expect(snap.rows).toBe(4);
    const table = box.querySelector("table.xlsx-table");
    expect(table).toBeTruthy();
    const head = [...table!.querySelectorAll("thead th")].map((th) => th.textContent);
    expect(head[0]).toBe("#");
    expect(head[1]).toBe("A");
    const first = [...table!.querySelectorAll("tbody tr")][0];
    expect(first.textContent).toContain("Товар");
    // числа — со второй строки (первая — шапка листа)
    const second = [...table!.querySelectorAll("tbody tr")][1];
    expect(second.textContent).toContain("12.5");
    // текст из sharedStrings пришёл по индексу, а не «0»/«1»
    expect(box.textContent).toContain("Опис");
  });

  it("даты по стилям: встроенный формат и кастомный со временем", async () => {
    const box = document.createElement("div");
    await renderXlsx(bytes, box);
    const text = box.textContent ?? "";
    expect(text).toContain("30.12.2026");
    expect(text).toMatch(/30\.12\.2026 15:/); // серил + 0.63… → 15:11
    // сырой серил в таблице не остался
    expect(text).not.toMatch(/\d{5}\.\d/);
  });

  it("булевы и формульные строки, пропуски ячеек", async () => {
    const box = document.createElement("div");
    await renderXlsx(bytes, box);
    const text = box.textContent ?? "";
    expect(text).toContain("TRUE");
    expect(text).toContain("=A1&B1");
    expect(text).toContain("інлайн-рядок");
  });

  it("переключение листа по имени", async () => {
    const box = document.createElement("div");
    const snap = await renderXlsx(bytes, box, "Другий лист");
    expect(snap.sheet).toBe("Другий лист");
    expect(box.textContent).toContain("лист 2");
    expect(box.textContent).not.toContain("Товар");
  });

  it("широкая строка — шапка с двухбуквенной колонкой AA", async () => {
    const box = document.createElement("div");
    await renderXlsx(bytes, box, "Другий лист");
    const head = [...box.querySelectorAll("thead th")].map((th) => th.textContent);
    expect(head[27]).toBe("AA"); // 27-я колонка (индекс 26 + сдвиг «#»)
  });

  it("потолок строк: обрезка с пометкой truncated", async () => {
    // потолок урезаем параметром: полный MAX_ROWS (10k строк) в happy-dom
    // рендерится минутами — код обрезки тот же
    const big = await makeBook([
      {
        name: "big",
        rows: Array.from({ length: 120 }, (_, i) => [`рядок ${i + 1}`]),
      },
    ]);
    const box = document.createElement("div");
    const snap = await renderXlsx(big, box, undefined, 50);
    expect(snap.truncated).toBe(true);
    expect(snap.rows).toBe(50);
    expect(box.querySelectorAll("tbody tr").length).toBe(50);
    expect(box.textContent).toContain("рядок 50");
    expect(box.textContent).not.toContain("рядок 51");
  });

  it("битый zip — внятная ошибка, а не падение", async () => {
    const box = document.createElement("div");
    await expect(renderXlsx(new Uint8Array([1, 2, 3, 4]), box)).rejects.toThrow();
  });
});

/** Минимальная книга одним листом (для ловушек настоящих файлов): имя файла
 *  sharedStrings, numFmts и ячейки — как их пишут разные генераторы. */
async function makeRawBook(opts: {
  sstName?: string; // «xl/sharedStrings.xml» | «xl/SharedStrings.xml»
  numFmts?: string; // блок <numFmts>…</numFmts> как есть
  cellXfs?: string; // блок <cellXfs>…</cellXfs> как есть
  rowsXml: string; // содержимое <sheetData>
}): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="L1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
  );
  zip.file(
    "xl/styles.xml",
    `<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${opts.numFmts ?? ""}<cellXfs count="3">${opts.cellXfs ?? '<xf numFmtId="0" xfId="0"/>'}</cellXfs></styleSheet>`,
  );
  if (opts.sstName)
    zip.file(
      opts.sstName,
      `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>текст из общих строк</t></si></sst>`,
    );
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${opts.rowsXml}</sheetData></worksheet>`,
  );
  return zip.generateAsync({ type: "uint8array" });
}

describe("ловушки настоящих файлов (duopulse-359)", () => {
  it("SharedStrings.xml с заглавной буквы читается (генератор TDSheet «Звірки»)", async () => {
    const bytes = await makeRawBook({
      sstName: "xl/SharedStrings.xml",
      rowsXml: `<row r="1"><c r="A1" t="s"><v>0</v></c></row>`,
    });
    const box = document.createElement("div");
    const snap = await renderXlsx(bytes, box);
    expect(snap.rows).toBe(1);
    expect(box.textContent).toContain("текст из общих строк");
  });

  it("кастомный numFmt перебивает builtin: 51 «0.00» — число, не дата 1900-го", async () => {
    // настоящий numFmtId=51 переопределён числом — желаемая «Звірка» именно
    // такая: builtin 51 — дата, но решает переопределение
    const bytes = await makeRawBook({
      numFmts: '<numFmts count="2"><numFmt numFmtId="50" formatCode=""/><numFmt numFmtId="51" formatCode="0.00;[Red]-0.00"/></numFmts>',
      cellXfs: '<xf numFmtId="0" xfId="0"/><xf numFmtId="51" xfId="0"/>',
      rowsXml: `<row r="1"><c r="A1" s="1"><v>172.5</v></c><c r="B1" s="1"><v>-52.75</v></c></row>`,
    });
    const box = document.createElement("div");
    await renderXlsx(bytes, box);
    const text = box.textContent ?? "";
    expect(text).toContain("172.5");
    expect(text).toContain("-52.75");
    expect(text).not.toContain("1900");
  });

  it("t=\"e\" без <v> — пустая ячейка, а не «#ОШИБКА» (плейсхолдеры TDSheet)", async () => {
    const bytes = await makeRawBook({
      sstName: "xl/sharedStrings.xml",
      rowsXml: `<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="e"/><c r="C1" t="e"><v>#REF!</v></c></row>`,
    });
    const box = document.createElement("div");
    await renderXlsx(bytes, box);
    const text = box.textContent ?? "";
    expect(text).toContain("текст из общих строк");
    expect(text).not.toContain("#ОШИБКА");
    // настоящий код ошибки из файла показываем как есть
    expect(text).toContain("#REF!");
  });
});

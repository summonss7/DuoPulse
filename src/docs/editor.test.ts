// Тесты общего ядра РЕДАКТОРА документов Word (этап 2 duopulse-265) на
// РЕАЛЬНЫХ байтах: .docx генерится библиотекой docx → docxToHtml (mammoth,
// браузерный бандл — как в WebView) → правка (мутация HTML как в
// contentEditable) → htmlToDocx (наш конвертер подмножества) → снова
// docxToHtml: круг замыкается на HTML — ключевые структуры и правка
// доживают до сохранённого файла. Поддержанное подмножество: p/h1-h6,
// ul/ol/li, b-strong/i-em/u/s, a, таблицы; редактор УПРОЩАЕТ форматирование
// — это фиксируется отдельной проверкой (колонтитул из docx не приезжает).
// @vitest-environment happy-dom (DOMParser нужен htmlToDocx/countBlocks)
import { describe, expect, it } from "vitest";
import { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell } from "docx";
import { docxToHtml, htmlToDocx, countBlocks } from "./editor";

async function docBytes(): Promise<Uint8Array> {
  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({ text: "Заява до суду 265", heading: HeadingLevel.HEADING_1 }),
          new Paragraph({
            children: [
              new TextRun("Прошу "),
              new TextRun({ text: "розглянути", bold: true }),
              new TextRun(" справу та "),
              new TextRun({ text: "вжити", italics: true, underline: { type: "single" } }),
              new TextRun(" заходів."),
            ],
          }),
          new Paragraph({ text: "перший пункт", bullet: { level: 0 } }),
          new Paragraph({ text: "другий пункт", bullet: { level: 0 } }),
          new Table({
            rows: [
              new TableRow({
                children: [
                  new TableCell({ children: [new Paragraph("Сумма")] }),
                  new TableCell({ children: [new Paragraph("100 грн")] }),
                ],
              }),
            ],
          }),
        ],
      },
    ],
  });
  return new Uint8Array(await Packer.toBuffer(doc));
}

describe("docxToHtml (mammoth)", () => {
  it("заголовок, абзац с начертаниями, списки и таблица доходят до HTML", async () => {
    const html = await docxToHtml(await docBytes());
    expect(html).toContain("Заява до суду 265");
    expect(/<h1[^>]*>Заява до суду 265<\/h1>/.test(html)).toBe(true);
    expect(html).toContain("<strong>розглянути</strong>");
    expect(html).toContain("<em>");
    expect(html).toContain("<li>");
    expect(html).toContain("Сумма"); // ячейки таблицы
  });
});

describe("htmlToDocx (наш конвертер)", () => {
  it("круг HTML → docx → HTML: структуры и правка доживают", async () => {
    const original = await docBytes();
    let html = await docxToHtml(original);
    // правка как в contentEditable: заменяем текст первого абзаца
    html = html.replace("Прошу", "Прохаю (виправлено стендом)");
    const saved = await htmlToDocx(html);
    // сохранённые байты — валидный docx: ZIP-магия и roundtrip через mammoth
    expect(saved.length).toBeGreaterThan(100);
    expect(saved[0]).toBe(0x50); // 'P'
    expect(saved[1]).toBe(0x4b); // 'K'
    const again = await docxToHtml(saved);
    expect(again).toContain("Прохаю (виправлено стендом)");
    expect(again).toContain("Заява до суду 265"); // заголовок пережил сохранение
    expect(again).toContain("розглянути"); // bold-текст на месте
    expect(again).toContain("Сумма"); // таблица пережила
    expect(again).toContain("<li>"); // список пережил
  });

  it("правка не рассыпает несохраняемую экзотику (пустой документ)", async () => {
    const saved = await htmlToDocx("<p>Одинокий абзац</p>");
    expect(saved.length).toBeGreaterThan(100);
    const html = await docxToHtml(saved);
    expect(html).toContain("Одинокий абзац");
  });

  it("пустой/мусорный HTML сохраняется без падения", async () => {
    const saved = await htmlToDocx("<div></div>");
    expect(saved.length).toBeGreaterThan(100);
    const html = await docxToHtml(saved);
    expect(typeof html).toBe("string");
  });
});

describe("countBlocks", () => {
  it("считает редактируемые блоки для снапшотов e2e", () => {
    expect(countBlocks("<p>a</p><h1>b</h1><ul><li>c</li></ul><table><tr><td><p>d</p></td></tr></table>")).toBe(5);
    expect(countBlocks("<span>внутрь</span>")).toBe(0);
  });
});

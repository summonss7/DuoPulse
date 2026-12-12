// Общее ядро РЕДАКТОРА документов Word (этап 2 duopulse-265): docx →
// семантический HTML (mammoth, браузерный entry) → contentEditable в UI →
// HTML → .docx (библиотека docx поверх ПОДМНОЖЕСТВА mammoth-разметки:
// p/h1–h6, ul/ol/li, b-strong/i-em/u/s-strike, a, br, таблицы). Редактор
// сознательно УПРОЩАЕТ форматирование (кнопка «✎» предупреждает): колонтитулы,
// сноски, картинки и экзотика Word не переносятся — правка текста документов
// (заявления, расписки), а не вёрстка. Чистые функции — тест на реальных
// байтах (editor.test.ts); DOM/UI — страницы duopulse://docs и мобильный
// оверлей. docx и mammoth — динамические импорты: библиотеки грузятся только
// при входе в режим правки/первом документе.
import type {
  Document as DocxDocument,
  ExternalHyperlink,
  FileChild,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
} from "docx";

/** Инлайновый run нашего подмножества HTML (стили + перенос строки + ссылка). */
export type EditorRun = {
  text: string;
  bold?: boolean;
  italics?: boolean;
  underline?: boolean;
  strike?: boolean;
  link?: string;
  breaks?: number;
};

/** docx → HTML (mammoth): warnings конвертации не роняют правку —
 *  «редактор упрощает форматирование». */
export async function docxToHtml(bytes: Uint8Array): Promise<string> {
  const mammoth = await import("mammoth/mammoth.browser.js");
  const copy = new Uint8Array(bytes); // detach-страховка: mammoth берёт ArrayBuffer
  const { value } = await mammoth.convertToHtml({ arrayBuffer: copy.buffer });
  return value;
}

/** Инлайновые узлы →Runs (b/strong, i/em, u, s/strike/del, a, br).
 *  Вложенность (strong внутри em) — рекурсией с накоплением стилей. */
function runsOf(node: Node, style: Partial<EditorRun> = {}, runs: EditorRun[] = []): EditorRun[] {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent ?? "";
    if (text) runs.push({ text, ...style } as EditorRun);
    return runs;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return runs;
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (tag === "br") {
    const last = runs[runs.length - 1];
    if (last) last.breaks = (last.breaks ?? 0) + 1;
    else runs.push({ text: "", breaks: 1 });
    return runs;
  }
  const next: Partial<EditorRun> = { ...style };
  if (tag === "b" || tag === "strong") next.bold = true;
  if (tag === "i" || tag === "em") next.italics = true;
  if (tag === "u") next.underline = true;
  if (tag === "s" || tag === "strike" || tag === "del") next.strike = true;
  if (tag === "a") next.link = el.getAttribute("href") ?? undefined;
  for (const child of Array.from(el.childNodes)) runsOf(child, next, runs);
  return runs;
}

/** Собрать Runs библиотеки docx из наших EditorRun (breaks → TextRun break). */
async function docxRuns(runs: EditorRun[]): Promise<(TextRun | ExternalHyperlink)[]> {
  const { TextRun: TR, ExternalHyperlink: Link } = await import("docx");
  const out: (TextRun | ExternalHyperlink)[] = [];
  for (const r of runs) {
    const opts: Record<string, unknown> = { text: r.text };
    if (r.bold) opts.bold = true;
    if (r.italics) opts.italics = true;
    if (r.underline) opts.underline = { type: "single" };
    if (r.strike) opts.strike = true;
    if (r.link) {
      if (r.text) out.push(new Link({ link: r.link, children: [new TR(opts)] }));
      continue;
    }
    if (r.breaks) opts.break = r.breaks;
    out.push(new TR(opts));
  }
  return out;
}

/** Маркер списка параграфа: bullet (ul) или numbering-reference (ol). */
type ListMark = { bullet: number } | { numbering: { reference: string; level: number } } | null;

/** Один блочный элемент → Paragraph | Table | null. */
async function blockOf(el: Element, mark: ListMark): Promise<Paragraph | Table | null> {
  const docx = await import("docx");
  const tag = el.tagName.toLowerCase();
  if (tag === "table") {
    const rows: TableRow[] = [];
    for (const tr of Array.from(el.querySelectorAll("tr"))) {
      const cells: TableCell[] = [];
      for (const td of Array.from(tr.children)) {
        const paras: Paragraph[] = [];
        for (const p of Array.from(td.querySelectorAll("p"))) {
          paras.push(new docx.Paragraph({ children: await docxRuns(runsOf(p)) }));
        }
        if (!paras.length) paras.push(new docx.Paragraph(""));
        cells.push(new docx.TableCell({ children: paras }));
      }
      if (cells.length) rows.push(new docx.TableRow({ children: cells }));
    }
    if (!rows.length) return null;
    return new docx.Table({
      width: { size: 100, type: docx.WidthType.PERCENTAGE },
      rows,
    });
  }
  const heading =
    tag === "h1" ? docx.HeadingLevel.HEADING_1 :
    tag === "h2" ? docx.HeadingLevel.HEADING_2 :
    tag === "h3" ? docx.HeadingLevel.HEADING_3 :
    tag === "h4" ? docx.HeadingLevel.HEADING_4 :
    tag === "h5" ? docx.HeadingLevel.HEADING_5 :
    tag === "h6" ? docx.HeadingLevel.HEADING_6 : undefined;
  const opts: Record<string, unknown> = {};
  if (heading) opts.heading = heading;
  if (mark && "bullet" in mark) opts.bullet = { level: mark.bullet };
  if (mark && "numbering" in mark && mark.numbering) opts.numbering = mark.numbering;
  return new docx.Paragraph({ children: await docxRuns(runsOf(el)), ...opts });
}

/** HTML → .docx: обход тела (ul/ol раскрывают li — mammoth отдаёт li>p),
 *  нумерованные списки — общий reference duo-ol-1..3 (уровни 0–2),
 *  маркерируемые — встроенный bullet. */
export async function htmlToDocx(html: string): Promise<Uint8Array> {
  const docx = await import("docx");
  const doc = new DOMParser().parseFromString(html, "text/html");
  const blocks: FileChild[] = [];

  const walkList = async (list: Element, depth: number): Promise<void> => {
    const level = Math.min(depth, 2);
    const ordered = list.tagName.toLowerCase() === "ol";
    const mark: ListMark = ordered
      ? { numbering: { reference: `duo-ol-${level + 1}`, level } }
      : { bullet: level };
    for (const li of Array.from(list.children)) {
      if (li.tagName.toLowerCase() !== "li") continue;
      const inner = Array.from(li.children).filter((c) => c.tagName.toLowerCase() === "p");
      if (inner.length) {
        for (const p of inner) {
          const par = await blockOf(p, mark);
          if (par) blocks.push(par);
        }
      } else {
        const par = await blockOf(li, mark);
        if (par) blocks.push(par);
      }
      // вложенные списки внутри li
      for (const c of Array.from(li.children)) {
        const ct = c.tagName.toLowerCase();
        if (ct === "ul" || ct === "ol") await walkList(c, depth + 1);
      }
    }
  };

  for (const el of Array.from(doc.body.children)) {
    const tag = el.tagName.toLowerCase();
    if (tag === "ul" || tag === "ol") {
      await walkList(el, 0);
      continue;
    }
    const b = await blockOf(el, null);
    if (b) blocks.push(b);
  }
  if (!blocks.length) blocks.push(new docx.Paragraph(""));
  const numbering = {
    config: [1, 2, 3].map((n) => ({
      reference: `duo-ol-${n}`,
      levels: [0, 1, 2].map((level) => ({
        level,
        format: docx.LevelFormat.DECIMAL,
        text: `%${level + 1}.`,
        alignment: "start" as const,
      })),
    })),
  };
  const document: DocxDocument = new docx.Document({ numbering, sections: [{ children: blocks }] });
  // Packer.toBlob, НЕ toBuffer: toBuffer — Node-only (Buffer), в WebView2
  // падает «nodebuffer is not supported by this platform» (поймано смоуком
  // duopulse-265); Blob живёт и в браузере, и в Node (глобальный Blob).
  const blob = await docx.Packer.toBlob(document);
  return new Uint8Array(await blob.arrayBuffer());
}

/** Число редактируемых блоков HTML (для снапшотов e2e). */
export function countBlocks(html: string): number {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return doc.body.querySelectorAll("p,h1,h2,h3,h4,h5,h6,li,table").length;
}

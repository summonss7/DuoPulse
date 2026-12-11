// Общее ядро просмотрщика документов Word (этап 1 duopulse-264): сборка
// байтов из base64-кусков (десктоп docs.read_chunk / мобильный
// mobile_docx_chunk — один контракт DocsChunkResult) и рендер docx-preview.
// Используют обе платформы: внутренняя страница duopulse://docs
// (src/pages/docs.ts) и мобильный оверлей (src/mobile/docs.ts). Правка и
// сохранение — этап 2 (карточка duopulse-265): сюда же лягут mammoth-HTML
// и конвертер обратно в .docx.
import type { DocsChunkResult } from "../bridge/gen/types";

/** Сборка байтов документа из base64-кусков (контракт DocsChunkResult).
 *  Куски декодируются ПО-ОТДЕЛЬНОСТИ: канал кодирует каждый кусок со своим
 *  padding, на документе больше одного куска склейка строк оставляет «=»
 *  в середине — atob целиком падает InvalidCharacterError (duopulse-260,
 *  тот же код в src/mobile/pdf.ts). */
export function assembleBytes(chunks: readonly string[]): Uint8Array {
  const parts = chunks.map((s) => {
    const raw = atob(s);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  });
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Прочитать документ кусками до next == total: fetchChunk — платформенный
 *  invoke (docs.read_chunk / mobile_docx_chunk), путь/offset — его дело. */
export async function readDocBytes(
  fetchChunk: (offset: number) => Promise<DocsChunkResult>,
): Promise<Uint8Array> {
  const chunks: string[] = [];
  let offset = 0;
  for (;;) {
    const c = await fetchChunk(offset);
    chunks.push(c.data);
    if (c.next >= c.total) break;
    offset = c.next;
  }
  return assembleBytes(chunks);
}

/** Старый бинарный формат Word (.doc, без x): парсинга нет — просмотрщик
 *  показывает подсказку «пересохраните в .docx». */
export function isLegacyDoc(path: string): boolean {
  return /\.doc$/i.test(path);
}

export interface RenderedDoc {
  /** Сантиметры страницы документа (для строки статуса «страниц: N»). */
  sections: number;
}

/** Отрисовать .docx в контейнер (docx-preview, динамический импорт —
 *  библиотека тяжёлая, грузится только при первом документе). Контейнер
 *  обязан быть в документе: docx-preview меряет стили. */
export async function renderDocx(
  bytes: Uint8Array,
  container: HTMLElement,
): Promise<RenderedDoc> {
  const { renderAsync } = await import("docx-preview");
  await renderAsync(bytes, container, undefined, {
    inWrapper: true,
    ignoreLastRenderedPageBreak: true,
  });
  return { sections: container.querySelectorAll("section.docx").length };
}

/** Вписать страницы документа в ширину окна (CSS zoom — пересчитывает
 *  геометрию, в отличие от transform не рвёт высоту прокрутки): docx-preview
 *  рисует страницы фиксированной шириной Word, узкое окно — уменьшаем.
 *  Возвращает применённый масштаб. */
export function fitDocWidth(docRoot: HTMLElement, availPx: number): number {
  const page = docRoot.querySelector<HTMLElement>("section.docx");
  const w = page?.offsetWidth ?? 0;
  const zoom = w > 0 && w > availPx ? availPx / w : 1;
  docRoot.style.zoom = zoom < 0.999 ? String(zoom) : "";
  return zoom;
}

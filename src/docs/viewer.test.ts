// Тесты чистых функций общего ядра просмотрщика документов Word
// (этап 1 duopulse-264): сборка байтов из base64-кусков (контракт
// DocsChunkResult — общий у десктопного docs.read_chunk и мобильного
// mobile_docx_chunk), чтение кусками до next == total, распознавание
// старого формата .doc. DOM-часть (renderDocx/fitDocWidth, страницы
// duopulse://docs) — живые прогоны: смоук e2e/page/docs-smoke.mjs.
import { describe, expect, it } from "vitest";
import { assembleBytes, isLegacyDoc, readDocBytes } from "./viewer";
import type { DocsChunkResult } from "../bridge/gen/types";

describe("assembleBytes", () => {
  it("склеивает куски в исходные байты", () => {
    const bytes = new TextEncoder().encode("DuoPulse DOCX");
    const b64 = btoa(String.fromCharCode(...bytes));
    // разрез по границе, кратной 4: каждый кусок — валидный base64
    const mid = Math.ceil(b64.length / 2 / 4) * 4;
    const out = assembleBytes([b64.slice(0, mid), b64.slice(mid)]);
    expect(new TextDecoder().decode(out)).toBe("DuoPulse DOCX");
  });

  it("пустой список — пустой документ", () => {
    expect(assembleBytes([]).length).toBe(0);
  });

  it("декодирует куски ПО-ОТДЕЛЬНОСТИ: padding внутри склейки (duopulse-260)", () => {
    // каждый кусок кодируется со своим «=»: строковая склейка невалидна
    const one = btoa(String.fromCharCode(...new TextEncoder().encode("ABCDEF")));
    const parts = [one.slice(0, 4), one.slice(4)]; // «QUJD» + «REVG»
    const out = assembleBytes(parts);
    expect(new TextDecoder().decode(out)).toBe("ABCDEF");
  });
});

describe("readDocBytes", () => {
  const chunker = (bytes: Uint8Array, size: number) => {
    const raw = btoa(String.fromCharCode(...bytes));
    return (offsetChunk: number): Promise<DocsChunkResult> => {
      // offset здесь — номер вызова: имитация последовательных кусков
      const data = raw.slice(offsetChunk * size, (offsetChunk + 1) * size);
      const next = Math.min((offsetChunk + 1) * size, raw.length);
      return Promise.resolve({ data, next, total: raw.length });
    };
  };

  it("читает документ до next == total одним куском", async () => {
    const bytes = new TextEncoder().encode("PK-маленький документ");
    const fetch = chunker(bytes, 4096);
    const out = await readDocBytes(() => fetch(0));
    expect(new TextDecoder().decode(out)).toBe("PK-маленький документ");
  });

  it("читает большой документ последовательными кусками", async () => {
    const bytes = new Uint8Array(5000).map((_, i) => i % 251);
    const fetch = chunker(bytes, 64);
    let call = -1;
    const out = await readDocBytes(() => fetch(++call));
    expect(out.length).toBe(5000);
    expect(out).toEqual(bytes);
  });
});

describe("isLegacyDoc", () => {
  it("старый формат Word (.doc без x) узнаётся", () => {
    expect(isLegacyDoc("C:\\Docs\\old.doc")).toBe(true);
    expect(isLegacyDoc("C:\\Docs\\old.Doc")).toBe(true);
    expect(isLegacyDoc("/data/cache/old.doc")).toBe(true);
  });

  it(".docx и прочие — не старый формат", () => {
    expect(isLegacyDoc("C:\\Docs\\new.docx")).toBe(false);
    expect(isLegacyDoc("C:\\Docs\\new.DOCX")).toBe(false);
    expect(isLegacyDoc("C:\\Docs\\notes.txt")).toBe(false);
    expect(isLegacyDoc("C:\\Docs\\без расширения")).toBe(false);
  });
});

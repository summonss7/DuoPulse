// DuoPulse — тесты чистых помощников страницы «Код страницы» (duopulse-301):
// форматирование размера шапки. Сама страница стартует при импорте модуля
// (роутер src/main.ts) — без Tauri IPC init тихо падает в console.error и
// не мешает проверкам чистых функций.
import { describe, expect, it } from "vitest";
import { formatBytes } from "./viewsource";

describe("formatBytes (duopulse-301)", () => {
  it("байты, килобайты и мегабайты — одна дробь, без хвостов", () => {
    expect(formatBytes(0)).toBe("0 Б");
    expect(formatBytes(743)).toBe("743 Б");
    expect(formatBytes(1024)).toBe("1 КБ");
    // 12697/1024 = 12.397 — округление до десятых, не вверх
    expect(formatBytes(12697)).toBe("12.4 КБ");
    expect(formatBytes(1024 * 1024)).toBe("1 МБ");
    expect(formatBytes(1.8 * 1024 * 1024)).toBe("1.8 МБ");
    expect(formatBytes(2 * 1024 * 1024 + 100 * 1024)).toBe("2.1 МБ");
  });
});

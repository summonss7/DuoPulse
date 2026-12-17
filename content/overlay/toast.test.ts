// duopulse-278: тост отказов загрузки дорожек — чистые функции (язык из id,
// текст по отказам с подсказкой про квоту tlang) и DOM-поведение (плашка
// неинтерактивна, автоскрытие, повторный flash заменяет текст).
// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SubtitlesToast,
  TOAST_AUTO_HIDE_MS,
  formatSelectFailures,
  langOfTrackId,
} from "./toast";

beforeEach(() => {
  // контейнер тоста живёт в общем документе файла — чистим между тестами
  document.querySelectorAll("[data-duopulse-toast]").forEach((n) => n.remove());
});

describe("langOfTrackId", () => {
  it("язык перевода из пары, база с подтегами, embed-дорожка, голый код", () => {
    expect(langOfTrackId("yt:en+es")).toBe("es");
    expect(langOfTrackId("yt:fr")).toBe("fr");
    expect(langOfTrackId("yt:en:asr")).toBe("en");
    expect(langOfTrackId("embed:ru:1")).toBe("ru");
    expect(langOfTrackId("ru")).toBe("ru");
  });
});

describe("formatSelectFailures", () => {
  it("429 — подсказка про квоту YouTube и облако", () => {
    const text = formatSelectFailures([{ id: "yt:en+es", reason: "HTTP 429" }]);
    expect(text).toContain("es — HTTP 429");
    expect(text).toContain("квота");
    expect(text).toContain("облако");
  });

  it("без 429 подсказки нет; больше двух отказов — многоточие", () => {
    const plain = formatSelectFailures([{ id: "yt:fr", reason: "плеер не отдал дорожку (таймаут)" }]);
    expect(plain).toContain("fr — плеер не отдал дорожку (таймаут)");
    expect(plain).not.toContain("облако");
    const many = formatSelectFailures([
      { id: "yt:en+ru", reason: "HTTP 429" },
      { id: "yt:en+de", reason: "пустой ответ перевода" },
      { id: "yt:en+ja", reason: "другая" },
    ]);
    expect(many).toContain("…");
    expect(many).not.toContain("ja");
    expect(formatSelectFailures([])).toBe("");
  });
});

describe("SubtitlesToast DOM", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("flash — неинтерактивная плашка поверх документа, автоскрытие", () => {
    vi.useFakeTimers();
    const toast = new SubtitlesToast();
    toast.flash("тест", null);
    const el = document.querySelector<HTMLElement>("[data-duopulse-toast]");
    expect(el).not.toBeNull();
    expect(el!.textContent).toBe("тест");
    expect(el!.style.opacity).toBe("1");
    expect(el!.style.pointerEvents).toBe("none");
    vi.advanceTimersByTime(TOAST_AUTO_HIDE_MS);
    expect(el!.style.opacity).toBe("0");
  });

  it("повторный flash заменяет текст и освежает автоскрытие", () => {
    vi.useFakeTimers();
    const toast = new SubtitlesToast();
    toast.flash("первый", null);
    vi.advanceTimersByTime(TOAST_AUTO_HIDE_MS - 1000);
    toast.flash("второй", null);
    const el = document.querySelector<HTMLElement>("[data-duopulse-toast]")!;
    expect(el.textContent).toBe("второй");
    expect(el.style.opacity).toBe("1");
    vi.advanceTimersByTime(TOAST_AUTO_HIDE_MS - 1000);
    expect(el.style.opacity).toBe("1"); // таймер освежён — ещё виден
    vi.advanceTimersByTime(1000);
    expect(el.style.opacity).toBe("0");
  });
});

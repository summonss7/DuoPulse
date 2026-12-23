// duopulse-200, DOM-уровень потолка строки: гигантский cue (окно ASR
// музыкальной секции живого клипа — 587 знаков / 22 строки, плейн-ветка
// парсера json3 без aAppend склеивает окно целиком) рендерится хвостом
// не длиннее MAX_ROW_LINES строк — плашка не растёт «на весь экран». Геометрия
// видео в happy-dom нулевая (плашка скрыта), но строки уже в DOM — их и
// проверяем; обычные реплики проходят без изменений.
// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import type { ActiveRow } from "../engine/subtitles-engine";
import { SubtitlesOverlay } from "./overlay";
import { MAX_ROW_LINES } from "./style";

const row = (text: string, top = false): ActiveRow => ({ trackId: "yt:ro:asr", text, top });

beforeEach(() => {
  // контейнер плашки живёт в общем документе файла — чистим между тестами
  document.querySelectorAll("[data-duopulse-subtitles]").forEach((n) => n.remove());
});

describe("SubtitlesOverlay.renderRows — потолок строки (duopulse-200)", () => {
  it("гигантский cue рендерится хвостом ≤ MAX_ROW_LINES строк с меткой «…»", () => {
    const overlay = new SubtitlesOverlay();
    const giant = Array.from({ length: 22 }, (_, i) => `строка ${i}`).join("\n");
    overlay.show([row(giant)], document.createElement("video"));
    const el = document.querySelector<HTMLElement>("[data-duopulse-subtitles] .duopulse-subtitles-row");
    expect(el).not.toBeNull();
    const shown = el!.textContent ?? "";
    expect(shown.startsWith("…")).toBe(true);
    expect(shown.split("\n").length).toBe(MAX_ROW_LINES);
    expect(shown).toContain("строка 21"); // хвост — живая реплика, а не голова окна
  });

  it("плашка-верх (duopulse-178) подчиняется тому же потолку", () => {
    const overlay = new SubtitlesOverlay();
    overlay.show(
      [row("нормальная реплика"), row(`${"длинно ".repeat(80)}\nи ещё\nи ещё`, true)],
      document.createElement("video"),
    );
    const top = document.querySelector<HTMLElement>(
      "[data-duopulse-subtitles] [style*='translateX'] .duopulse-subtitles-row",
    );
    expect(top).not.toBeNull();
    expect((top!.textContent ?? "").startsWith("…")).toBe(true);
    expect((top!.textContent ?? "").split("\n").length).toBeLessThanOrEqual(MAX_ROW_LINES);
  });

  it("обычная реплика и двухстрочный диалог — без обрезки", () => {
    const overlay = new SubtitlesOverlay();
    overlay.show([row("Привет"), row("— Сколько?\n— Пять")], document.createElement("video"));
    const rows = [...document.querySelectorAll<HTMLElement>(".duopulse-subtitles-row")].map(
      (el) => el.textContent,
    );
    expect(rows).toEqual(["Привет", "— Сколько?\n— Пять"]);
  });
});

// duopulse-312: рамка вокруг строк (жалоба «пишут роли и служебную
// информацию — плохо видно субтитры»): плашки в DOM — в дефолте сплошной
// фон и обводка по кругу (основная и верхняя), plateFrame=false возвращает
// градиент гайда без обводки. Геометрия видео в happy-dom нулевая (fit не
// зовётся) — стиль плашек применяем setStyle, как делает панель.
describe("SubtitlesOverlay — рамка вокруг строк (duopulse-312)", () => {
  const plateCssText = (): string[] =>
    [...document.querySelectorAll<HTMLElement>("[data-duopulse-subtitles] > div")].map(
      (p) => (p.getAttribute("style") ?? "").split(" ").join(""),
    );

  const shown = (): SubtitlesOverlay => {
    const overlay = new SubtitlesOverlay();
    overlay.show([row("Привет"), row("Hello", true)], document.createElement("video"));
    return overlay;
  };

  it("дефолт (duopulse-318): градиент гайда 06 §6, непрозрачность 0,55, поля в два раза ближе к буквам — у обеих плашек", () => {
    shown().setStyle({});
    const css = plateCssText();
    expect(css).toHaveLength(2);
    for (const c of css) {
      expect(c).toContain("background:linear-gradient(rgba(10,14,23,0.550),rgba(10,14,23,0.000))");
      expect(c).toContain("padding:0.14em0.325em");
      expect(c).toContain("border-radius:6px");
      expect(c).toContain("blur(2px)");
      expect(c).not.toContain("box-shadow:");
    }
  });

  it("plateFrame=true — рамка: сплошной фон, обводка по кругу, поля 100% — прежние 0.28em 0.65em; обратно — градиент", () => {
    const overlay = shown();
    overlay.setStyle({ plateFrame: true, platePaddingPct: 100 });
    for (const c of plateCssText()) {
      expect(c).toContain("background:rgba(10,14,23,");
      expect(c).toContain("box-shadow:0000.1emrgba(10,14,23,1.000),00.12em0.45emrgba(10,14,23,0.550)");
      expect(c).toContain("padding:0.28em0.65em");
      expect(c).toContain("border-radius:0.6em");
      expect(c).toContain("blur(6px)");
      expect(c).not.toContain("linear-gradient");
    }
    const plate = document.querySelector("[data-duopulse-subtitles] > div");
    overlay.setStyle({ plateFrame: false });
    expect(document.querySelector("[data-duopulse-subtitles] > div")).toBe(plate);
    expect(plateCssText()[0]).toContain("background:linear-gradient(");
    expect(plateCssText()[0]).not.toContain("box-shadow:");
  });

  it("plateEnabled=false (duopulse-318) — подложки нет: фон none, без обводки и размытия; включение возвращает", () => {
    const overlay = shown();
    overlay.setStyle({ plateEnabled: false });
    for (const c of plateCssText()) {
      expect(c).toContain("background:none");
      expect(c).not.toContain("box-shadow:");
      expect(c).toContain("backdrop-filter:none");
    }
    overlay.setStyle({ plateEnabled: true });
    expect(plateCssText()[0]).toContain("background:linear-gradient(");
    expect(plateCssText()[0]).toContain("blur(2px)");
  });
});

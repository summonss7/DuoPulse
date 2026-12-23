// duopulse-312/318: вид мобильной плашки (паритет десктопа). Вид мобильной
// ветки фиксирован дефолтом стиля (своих настроек вида нет): applySettings
// обязан применить дефолт стиля — градиент подложки 0,55 с полями 50% (рамка
// по умолчанию выкл — duopulse-318, прежде с 312 была рамка с обводкой);
// размытие кадра над embed-iframe с видео не включаем. Инлайн-стиль читаем
// атрибутом без пробелов — так он и был записан.
// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { ActiveRow } from "../../../content/engine/subtitles-engine";
import { DuoOverlay } from "./overlay";
import { defaultDuoSettings } from "./state";

const frameCss = (): string => {
  const overlay = new DuoOverlay(document.createElement("div"));
  overlay.applySettings(defaultDuoSettings());
  const css = (overlay.root.firstElementChild as HTMLElement).getAttribute("style") ?? "";
  overlay.remove();
  return css.split(" ").join("");
};

describe("DuoOverlay — вид подложки (duopulse-312; дефолт без рамки — duopulse-318)", () => {
  it("плашка по умолчанию: градиент подложки 0,55, поля в два раза ближе к буквам, без обводки и blur", () => {
    const css = frameCss();
    expect(css).toContain("background:linear-gradient(rgba(10,14,23,0.550),rgba(10,14,23,0.000))");
    expect(css).toContain("padding:0.14em0.325em");
    expect(css).toContain("border-radius:0.5em");
    expect(css).not.toContain("box-shadow:");
    expect(css).not.toContain("blur(");
  });

  it("строки набора — по-прежнему перевод над оригиналом поверх плашки", () => {
    const overlay = new DuoOverlay(document.createElement("div"));
    overlay.applySettings(defaultDuoSettings());
    overlay.setRows([
      { trackId: "yt:ro:asr", text: "Hello", role: "original" },
      { trackId: "gtx:ru", text: "Привет", role: "translation" },
    ] as ActiveRow[]);
    expect(overlay.root.hidden).toBe(false);
    expect([...overlay.root.querySelectorAll(".m-duo-row")].map((r) => r.textContent)).toEqual([
      "Привет",
      "Hello",
    ]);
  });
});

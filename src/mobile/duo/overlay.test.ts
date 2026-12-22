// duopulse-312: рамка мобильной плашки (паритет десктопа). Вид мобильной
// ветки фиксирован дефолтом стиля (своих настроек вида нет): applySettings
// обязан применить сплошной фон и обводку по кругу; размытие кадра над
// embed-iframe с видео не включаем. Инлайн-стиль читаем атрибутом без
// пробелов — так он и был записан.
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

describe("DuoOverlay — рамка вокруг строк (duopulse-312)", () => {
  it("плашка в рамке: сплошной фон подложки, обводка по кругу, поля в em, без blur", () => {
    const css = frameCss();
    expect(css).toContain("background:rgba(10,14,23,0.663)");
    expect(css).toContain("box-shadow:0000.1emrgba(10,14,23,1.000),00.12em0.45emrgba(10,14,23,0.550)");
    expect(css).toContain("padding:0.28em0.65em");
    expect(css).toContain("border-radius:0.6em");
    expect(css).not.toContain("blur(");
    expect(css).not.toContain("linear-gradient");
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

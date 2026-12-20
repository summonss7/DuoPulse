// @vitest-environment happy-dom
// DuoPulse — инлайн-переименование на строке закладок (duopulse-149):
// поле вместо подписи, Enter — сохранить (пустое имя разрешено закладке —
// чип-значок как в Chrome), Escape/blur — отмена, повторный вызов — фокус
// на живое поле. Папка (allowEmpty: false) пустое имя не сохраняет.
import { afterEach, describe, expect, it, vi } from "vitest";
import { beginInlineRename, bmSaveError } from "./bm-rename";

/** Чип-кнопка как на строке: иконка + подпись (может отсутствовать). */
const chip = (label?: string): HTMLButtonElement => {
  const btn = document.createElement("button");
  btn.className = label === undefined ? "bm-item bm-icon-only" : "bm-item";
  btn.draggable = true;
  const ico = document.createElement("i");
  ico.className = "bm-ico";
  btn.append(ico);
  if (label !== undefined) {
    const el = document.createElement("span");
    el.className = "bm-label";
    el.textContent = label;
    btn.append(el);
  }
  document.body.append(btn);
  return btn;
};

const type = (btn: HTMLElement, value: string): void => {
  const input = btn.querySelector<HTMLInputElement>("input.bm-rename")!;
  input.value = value;
};

const press = (btn: HTMLElement, key: string): void => {
  const input = btn.querySelector<HTMLInputElement>("input.bm-rename")!;
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );
};

describe("duopulse-149: beginInlineRename", () => {
  it("Enter — сохранить изменение, поле уходит, подпись возвращается", () => {
    const btn = chip("Сайт");
    const save = vi.fn();
    beginInlineRename({ host: btn, initial: "Сайт", allowEmpty: true, ariaLabel: "переименовать", save });
    type(btn, "Новый сайт");
    press(btn, "Enter");
    expect(save).toHaveBeenCalledWith("Новый сайт");
    expect(btn.querySelector("input")).toBeNull();
    expect((btn.querySelector(".bm-label") as HTMLElement).hidden).toBe(false);
    expect(btn.draggable).toBe(true);
  });

  it("пустое имя: закладке разрешено (allowEmpty), папке — нет", () => {
    const bmBtn = chip("Сайт");
    const bmSave = vi.fn();
    beginInlineRename({ host: bmBtn, initial: "Сайт", allowEmpty: true, ariaLabel: "x", save: bmSave });
    type(bmBtn, "   ");
    press(bmBtn, "Enter");
    expect(bmSave).toHaveBeenCalledWith("");

    const folderBtn = chip("Музыка");
    const folderSave = vi.fn();
    beginInlineRename({ host: folderBtn, initial: "Музыка", allowEmpty: false, ariaLabel: "x", save: folderSave });
    type(folderBtn, "");
    press(folderBtn, "Enter");
    expect(folderSave).not.toHaveBeenCalled();
  });

  it("Escape и blur — отмена без сохранения; правка чипа-значка без подписи", () => {
    const escBtn = chip("Сайт");
    const escSave = vi.fn();
    beginInlineRename({ host: escBtn, initial: "Сайт", allowEmpty: true, ariaLabel: "x", save: escSave });
    press(escBtn, "Escape");
    expect(escSave).not.toHaveBeenCalled();
    expect(escBtn.querySelector("input")).toBeNull();

    const iconBtn = chip(undefined);
    const save = vi.fn();
    beginInlineRename({ host: iconBtn, initial: "", allowEmpty: true, ariaLabel: "x", save });
    type(iconBtn, "Имя");
    iconBtn.querySelector("input")!.dispatchEvent(new FocusEvent("blur"));
    expect(save).not.toHaveBeenCalled(); // blur — отмена, не сохранение
    expect(iconBtn.querySelector("input")).toBeNull();
  });
});

// ── duopulse-303: короткие имена и видимость ошибки сохранения ──────────────
describe("duopulse-303: beginInlineRename + bmSaveError", () => {
  afterEach(() => {
    vi.useRealTimers();
    document.querySelector(".bm-save-error")?.remove();
  });

  it("Enter с именем из 1 символа — save вызван с ним (минимумов длины нет)", () => {
    const btn = chip("Группа");
    const save = vi.fn();
    beginInlineRename({ host: btn, initial: "Группа", allowEmpty: false, ariaLabel: "x", save });
    type(btn, "1");
    press(btn, "Enter");
    expect(save).toHaveBeenCalledWith("1");
  });

  it("bmSaveError показывает плашку с текстом ошибки и гаснет через 6 с", () => {
    vi.useFakeTimers();
    bmSaveError("группа «1» уже есть");
    const el = document.querySelector<HTMLElement>(".bm-save-error")!;
    expect(el.hidden).toBe(false);
    expect(el.textContent).toContain("Не сохранено");
    expect(el.textContent).toContain("группа «1» уже есть");
    vi.advanceTimersByTime(6000);
    expect(el.hidden).toBe(true);
  });

  it("повторный вызов переиспользует плашку и перезапускает таймер", () => {
    vi.useFakeTimers();
    bmSaveError("ошибка-1");
    const first = document.querySelector(".bm-save-error")!;
    vi.advanceTimersByTime(4000);
    bmSaveError("ошибка-2");
    const second = document.querySelector(".bm-save-error")!;
    expect(second).toBe(first); // одна плашка, не копилка
    expect(second.textContent).toContain("ошибка-2");
    vi.advanceTimersByTime(4000); // 4с после второго вызова — жива
    expect((second as HTMLElement).hidden).toBe(false);
    vi.advanceTimersByTime(2000);
    expect((second as HTMLElement).hidden).toBe(true);
  });
});

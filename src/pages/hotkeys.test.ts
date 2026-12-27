// @vitest-environment happy-dom
// Тесты горячих клавиш внутренних страниц (src/pages/hotkeys.ts, duopulse-321):
// фокус внутри duopulse://newtab/settings — Ctrl+T/W/Tab уходят теми же командами
// Core, что и таб-бар хрома.
import { beforeEach, describe, expect, it, vi } from "vitest";

const tabs = {
  list: vi.fn(),
  open: vi.fn(),
  close: vi.fn(),
  reopen: vi.fn(),
  activate: vi.fn(),
};
vi.mock("../bridge", () => ({ bridge: { tabs } }));

const press = (init: Partial<KeyboardEvent>) => {
  const e = new KeyboardEvent("keydown", { ctrlKey: true, bubbles: true, cancelable: true, ...init });
  window.dispatchEvent(e);
  return e;
};

describe("pages/hotkeys: клавиши таб-бара во внутренних страницах", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    tabs.list.mockResolvedValue({ tabs: [{ id: "page-newtab-1", active: true }, { id: "tab-2", active: false }] });
    for (const f of [tabs.open, tabs.close, tabs.reopen, tabs.activate]) f.mockResolvedValue({ tabs: [] });
    await import("./hotkeys");
  });

  const flush = () => new Promise((r) => setTimeout(r, 0));

  it("Ctrl+W закрывает активную вкладку (её id — из tabs.list)", async () => {
    expect(press({ key: "w" }).defaultPrevented).toBe(true);
    await flush();
    expect(tabs.close).toHaveBeenCalledWith({ id: "page-newtab-1" });
    expect(tabs.open).not.toHaveBeenCalled();
  });

  it("Ctrl+T открывает новую вкладку, Ctrl+Shift+T — восстановление, Ctrl+Shift+N — инкогнито", async () => {
    press({ key: "t" });
    press({ key: "T", shiftKey: true });
    press({ key: "N", shiftKey: true });
    await flush();
    expect(tabs.open).toHaveBeenCalledWith({});
    expect(tabs.reopen).toHaveBeenCalledTimes(1);
    expect(tabs.open).toHaveBeenCalledWith({ incognito: true });
  });

  it("Ctrl+Tab и Ctrl+Shift+Tab переключают по кольцу от активной", async () => {
    press({ key: "Tab" });
    await flush();
    expect(tabs.activate).toHaveBeenCalledWith({ id: "tab-2" });
    tabs.activate.mockClear();
    tabs.list.mockResolvedValue({ tabs: [{ id: "a", active: false }, { id: "b", active: true }] });
    press({ key: "Tab", shiftKey: true });
    await flush();
    expect(tabs.activate).toHaveBeenCalledWith({ id: "a" });
  });

  it("без Ctrl, с Alt/Meta, авто-повтор и чужие клавиши не перехватываются", async () => {
    const plain = new KeyboardEvent("keydown", { ctrlKey: false, key: "w", cancelable: true });
    window.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(false);
    press({ key: "w", altKey: true });
    press({ key: "t", metaKey: true, ctrlKey: false });
    press({ key: "t", repeat: true });
    press({ key: "a" });
    await flush();
    for (const f of [tabs.open, tabs.close, tabs.reopen, tabs.activate, tabs.list]) expect(f).not.toHaveBeenCalled();
  });

  it("список вкладок в виде массива (старый контракт) тоже разбирается", async () => {
    tabs.list.mockResolvedValue([{ id: "x", active: true }]);
    press({ key: "w" });
    await flush();
    expect(tabs.close).toHaveBeenCalledWith({ id: "x" });
  });
});

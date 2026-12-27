// Тесты init-скрипта горячих клавиш таб-бара в контенте (content/chrome-hotkeys.js,
// задача 1.2; Ctrl+W — duopulse-321). Скрипт — IIFE без зависимостей: исполняем
// его source (тот же файл кладёт в Core include_str!) в фейковом окружении —
// window.chrome.webview и подписка keydown на захвате.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

const source = readFileSync(new URL("./chrome-hotkeys.js", import.meta.url), "utf8");

type FakeEvent = {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
  preventDefault: ReturnType<typeof vi.fn>;
  stopImmediatePropagation: ReturnType<typeof vi.fn>;
};
type Handler = (e: FakeEvent) => void;

/** Окно с фейковым chrome.webview после исполнения скрипта. */
function run() {
  const postMessage = vi.fn();
  let handler: Handler | null = null;
  const window: {
    chrome?: { webview: { postMessage: typeof vi.fn } };
    __DUOPULSE_HOTKEYS__?: boolean;
    addEventListener: (type: string, h: Handler, capture?: boolean) => void;
  } = {
    chrome: { webview: { postMessage } },
    addEventListener: (type, h, capture) => {
      if (type === "keydown" && capture === true) handler = h;
    },
  };
  new Function("window", '"use strict";\n' + source)(window);
  const press = (init: Partial<FakeEvent>) => {
    const e: FakeEvent = {
      key: "w",
      ctrlKey: true,
      altKey: false,
      metaKey: false,
      shiftKey: false,
      repeat: false,
      preventDefault: vi.fn(),
      stopImmediatePropagation: vi.fn(),
      ...init,
    };
    handler?.(e);
    return e;
  };
  const posted = () => postMessage.mock.calls.map((c) => JSON.parse(c[0] as string).key as string);
  return { window, postMessage, posted, press };
}

describe("chrome-hotkeys: горячие клавиши таб-бара в контенте", () => {
  it("слушатель keydown — на захвате (страница клавишу не перехватит раньше)", () => {
    const { postMessage, press } = run();
    press({ key: "t" });
    expect(postMessage).toHaveBeenCalledTimes(1);
  });

  it("Ctrl+W — закрыть активную вкладку: уходит ctrl+w, в обоих регистрах (duopulse-321)", () => {
    const { posted, press } = run();
    press({ key: "w" });
    press({ key: "W" });
    expect(posted()).toEqual(["ctrl+w", "ctrl+w"]);
  });

  it("Ctrl+Shift+W и авто-повтор Ctrl+W закрытием не считаются", () => {
    const { posted, press } = run();
    press({ key: "w", shiftKey: true });
    press({ key: "w", repeat: true });
    expect(posted()).toEqual([]);
  });

  it("без Ctrl, а также с Alt или Meta — не наши клавиши (вебвизу/странице)", () => {
    const { posted, press } = run();
    press({ key: "w", ctrlKey: false });
    press({ key: "t", ctrlKey: false });
    press({ key: "w", altKey: true });
    press({ key: "t", metaKey: true, ctrlKey: false });
    expect(posted()).toEqual([]);
  });

  it("прежний набор цел: Ctrl+Tab / Ctrl+Shift+Tab / Ctrl+T / Ctrl+Shift+T / Ctrl+Shift+N / Ctrl+D", () => {
    const { posted, press } = run();
    press({ key: "Tab" });
    press({ key: "Tab", shiftKey: true });
    press({ key: "t" });
    press({ key: "T", shiftKey: true });
    press({ key: "n", shiftKey: true });
    press({ key: "d" });
    expect(posted()).toEqual(["ctrl+tab", "ctrl+shift+tab", "ctrl+t", "ctrl+shift+t", "ctrl+shift+n", "ctrl+d"]);
  });

  it("обработанная клавиша не доходит до страницы: preventDefault + stopImmediatePropagation", () => {
    const { press } = run();
    const handled = press({ key: "w" });
    expect(handled.preventDefault).toHaveBeenCalledTimes(1);
    expect(handled.stopImmediatePropagation).toHaveBeenCalledTimes(1);
    const ignored = press({ key: "w", shiftKey: true });
    expect(ignored.preventDefault).not.toHaveBeenCalled();
    expect(ignored.stopImmediatePropagation).not.toHaveBeenCalled();
  });

  it("повторное исполнение скрипта в одном документе второго слушателя не заводит", () => {
    const { window, postMessage } = run();
    expect(window.__DUOPULSE_HOTKEYS__).toBe(true);
    const again = { ...window, addEventListener: vi.fn() };
    new Function("window", '"use strict";\n' + source)(again);
    expect(again.addEventListener).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
  });
});

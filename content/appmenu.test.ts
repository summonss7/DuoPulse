// Юнит-тесты кнопки «⋮» меню приложения и Ctrl-зума app-окон (duopulse-255):
// кнопка в документе app-окна, клик → WebMessage «app-menu» с точкой под
// кнопкой, Ctrl+= / Ctrl+- / Ctrl+0 → «app-zoom» с гашением события,
// посторонние клавиши не перехватываются, stop() чистит DOM и слушатель.
// DOM — happy-dom; канал Core — мок (паттерн webapp.test.ts).
// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppMenuButton, installAppMenu, type AppMenuPorts } from "./appmenu";

vi.mock("./messaging", () => ({
  postToCore: (): void => {},
  onCoreMessage: (): (() => void) => () => {},
}));

function recordingPorts(): AppMenuPorts & { posted: Record<string, unknown>[] } {
  const posted: Record<string, unknown>[] = [];
  return { posted, post: (m) => posted.push(m) };
}

let menu: AppMenuButton | null = null;

beforeEach(() => {
  document.documentElement.innerHTML = "";
});

afterEach(() => {
  menu?.stop();
  menu = null;
});

describe("AppMenuButton", () => {
  it("кнопка «⋮» в документе app-окна", () => {
    menu = installAppMenu(document, window, recordingPorts());
    const btn = document.querySelector(".dp-appmenu-btn");
    expect(btn).not.toBeNull();
    expect((btn as HTMLButtonElement).getAttribute("aria-label")).toBe(
      "Меню приложения",
    );
    expect(menu.state().visible).toBe(true);
  });

  it("клик — «app-menu» с точкой под кнопкой", () => {
    const ports = recordingPorts();
    menu = installAppMenu(document, window, ports);
    const btn = document.querySelector(".dp-appmenu-btn") as HTMLButtonElement;
    btn.click();
    expect(ports.posted).toHaveLength(1);
    const msg = ports.posted[0];
    expect(msg["duopulse"]).toBe("app-menu");
    expect(typeof msg["x"]).toBe("number");
    expect(typeof msg["y"]).toBe("number");
  });

  it("Ctrl+= / Ctrl+- / Ctrl+0 — «app-zoom» с гашением", () => {
    const ports = recordingPorts();
    menu = installAppMenu(document, window, ports);
    const key = (key: string) => {
      const e = new KeyboardEvent("keydown", {
        key,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(e);
      return e;
    };
    let posted = 0;
    expect(key("=").defaultPrevented).toBe(true);
    expect(ports.posted[posted++]).toEqual({ duopulse: "app-zoom", act: "in" });
    expect(key("+").defaultPrevented).toBe(true);
    expect(ports.posted[posted++]).toEqual({ duopulse: "app-zoom", act: "in" });
    expect(key("-").defaultPrevented).toBe(true);
    expect(ports.posted[posted++]).toEqual({ duopulse: "app-zoom", act: "out" });
    expect(key("_").defaultPrevented).toBe(true);
    expect(ports.posted[posted++]).toEqual({ duopulse: "app-zoom", act: "out" });
    expect(key("0").defaultPrevented).toBe(true);
    expect(ports.posted[posted++]).toEqual({ duopulse: "app-zoom", act: "reset" });
    // всего пять сообщений — ничего лишнего
    expect(ports.posted).toHaveLength(posted);
  });

  it("посторонние клавиши и без Ctrl не перехватываются", () => {
    const ports = recordingPorts();
    menu = installAppMenu(document, window, ports);
    const plain = new KeyboardEvent("keydown", { key: "=", cancelable: true });
    window.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(false);
    const other = new KeyboardEvent("keydown", {
      key: "x",
      ctrlKey: true,
      cancelable: true,
    });
    window.dispatchEvent(other);
    expect(other.defaultPrevented).toBe(false);
    const alted = new KeyboardEvent("keydown", {
      key: "0",
      ctrlKey: true,
      altKey: true,
      cancelable: true,
    });
    window.dispatchEvent(alted);
    expect(alted.defaultPrevented).toBe(false);
    expect(ports.posted).toHaveLength(0);
  });

  it("stop() снимает кнопку и слушатель (навигация/тесты)", () => {
    const ports = recordingPorts();
    menu = installAppMenu(document, window, ports);
    menu.stop();
    expect(document.querySelector(".dp-appmenu-btn")).toBeNull();
    const e = new KeyboardEvent("keydown", {
      key: "0",
      ctrlKey: true,
      cancelable: true,
    });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    expect(ports.posted).toHaveLength(0);
  });
});

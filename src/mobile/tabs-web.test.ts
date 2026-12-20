// Тесты web-вкладок мобильной ветки (duopulse-290, жалоба «в мобильной версии
// не могу открыть несколько вкладок, и если зашёл на страницу — нет меню
// закладок сверху»): страницы web-оверлея стали вкладками того же листа.
// Чистые функции — разбор зеркала из Kotlin и подпись строки, пункты строки
// закладок для шапки оверлея; DOM — лист переключателя с зеркалом (happy-dom,
// паттерн tabs.test.ts). Живой прогон многовкладочного оверлея —
// e2e/mobile/web-tabs-smoke.mjs.

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

// bookmarks тянет десктопную bmbar (модель строки): её panel-window на уровне
// модуля слушает chrome-panel-closed — мокаем event (паттерн bookmarks.test.ts)
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(true),
}));
import { bmBarItems } from "./bookmarks";
import {
  MobileTabs,
  parseWebTabs,
  webTabLabel,
  type TabsHost,
  type TabsSnapshot,
  type WebTabInfo,
} from "./tabs";

describe("parseWebTabs (зеркало web-вкладок из Kotlin)", () => {
  it("массив объектов читается, id/заголовок/адрес — как есть", () => {
    expect(parseWebTabs([{ id: 3, title: "Google", url: "https://google.com/" }])).toEqual([
      { id: 3, title: "Google", url: "https://google.com/" },
    ]);
  });

  it("JSON-строка (команда mobile_web_tabs) — тот же разбор", () => {
    expect(parseWebTabs('[{"id":"7","title":"x","url":"about:blank"}]')).toEqual([]);
    expect(parseWebTabs('[{"id":7,"title":"x","url":"about:blank"}]')).toEqual([
      { id: 7, title: "x", url: "about:blank" },
    ]);
  });

  it("мусор/пусто/не массив/битый JSON — пусто", () => {
    for (const bad of [null, undefined, "", "{}", "not json", 5, { tabs: [] }]) {
      expect(parseWebTabs(bad)).toEqual([]);
    }
  });

  it("битые id, дубли и не-объекты выкидываются; пустой адрес — «пустая вкладка»", () => {
    const list = parseWebTabs([
      null,
      "junk",
      { id: 0, title: "нулевому не бываем" },
      { id: -2, title: "отрицательный" },
      { id: 1.5, title: "дробный" },
      { id: "5", title: "строчный" },
      { id: 5, title: "первый" },
      { id: 5, title: "дубль" },
      { id: 6 },
    ]);
    expect(list).toEqual([
      { id: 5, title: "первый", url: "" },
      { id: 6, title: "", url: "" },
    ]);
  });

  it("длины режутся: заголовок 200, адрес 2000", () => {
    const [t] = parseWebTabs([{ id: 1, title: "t".repeat(500), url: "https://a/" + "p".repeat(3000) }]);
    expect(t.title).toHaveLength(200);
    expect(t.url).toHaveLength(2000);
  });
});

describe("webTabLabel (подпись строки web-вкладки)", () => {
  it("заголовок страницы — первый", () => {
    expect(webTabLabel({ id: 1, title: "  Google  ", url: "https://google.com/" })).toBe("Google");
  });

  it("без заголовка — хост; без адреса — «…»", () => {
    expect(webTabLabel({ id: 1, title: "", url: "https://example.com/path?q=1" })).toBe("example.com");
    expect(webTabLabel({ id: 1, title: "", url: "about:blank" })).toBe("about:blank");
    expect(webTabLabel({ id: 1, title: "", url: "" })).toBe("…");
  });
});

describe("bmBarItems (строка закладок для шапки web-оверлея)", () => {
  const model = {
    chips: [
      { url: "https://a.com/", title: "Alpha" },
      { url: "https://example.com/x", title: "   " },
    ],
    folders: [{ id: 4, name: "Работа", parentId: null }],
  };

  it("чипы затем папки — порядок строки старта; закладка без названия — чип-значок (подпись хостом)", () => {
    // duopulse-294: чип несёт вид значка старта — цвет и буква бейджа
    expect(bmBarItems(model, true)).toEqual([
      { label: "Alpha", url: "https://a.com/", hue: expect.any(Number), letter: "A" },
      {
        label: "example.com",
        url: "https://example.com/x",
        iconOnly: true,
        hue: expect.any(Number),
        letter: "E",
      },
      { label: "Работа", group: 4 },
    ]);
  });

  it("строка выключена или модель не загружена — пусто (оверлей ряд прячет)", () => {
    expect(bmBarItems(model, false)).toEqual([]);
    expect(bmBarItems(null, true)).toEqual([]);
    expect(bmBarItems({ chips: [], folders: [] }, true)).toEqual([]);
  });
});

describe("MobileTabs + зеркало web-вкладок (duopulse-290)", () => {
  beforeEach(() => {
    localStorage.clear();
    // iframe вкладок не ходят в сеть: стенду нужен только postMessage
    (
      window as unknown as { happyDOM: { settings: { disableIframePageLoading: boolean } } }
    ).happyDOM.settings.disableIframePageLoading = true;
    document.body.innerHTML = `
      <header class="m-bar-top"><button id="mPrivate"></button></header>
      <main class="m-content"></main>`;
  });

  const make = (extra: Partial<TabsHost> = {}) =>
    new MobileTabs({
      content: document.querySelector<HTMLElement>(".m-content")!,
      bar: document.querySelector<HTMLElement>(".m-bar-top")!,
      note: () => {},
      isPrivate: () => false,
      onActive: () => {},
      ...extra,
    });

  const a: WebTabInfo = { id: 11, title: "Google", url: "https://google.com/" };
  const b: WebTabInfo = { id: 12, title: "", url: "https://example.com/" };
  const badge = () => document.querySelector<HTMLElement>(".m-tabs-badge")!;
  /** Снапшот e2e-хука (снапшот-функция ставится конструктором MobileTabs). */
  const snap = () =>
    (window as unknown as { __duopulseMobileTabs: () => TabsSnapshot }).__duopulseMobileTabs();

  it("без web-вкладок — как прежде: count и бейдж по видео", () => {
    const tabs = make();
    tabs.open("abc12345");
    expect(tabs.count).toBe(1);
    expect(badge().textContent).toBe("1");
    expect(snap().webTabs).toEqual([]);
  });

  it("setWebTabs: count и бейдж считают видео + страницы, снапшот несёт зеркало", () => {
    const tabs = make();
    tabs.open("abc12345");
    tabs.setWebTabs([a, b]);
    expect(tabs.count).toBe(3);
    expect(badge().textContent).toBe("3");
    expect(badge().hidden).toBe(false);
    expect(snap().count).toBe(3);
    expect(snap().webTabs).toEqual([a, b]);
    // чистый старт: ни видео, ни страниц — бейдж скрыт
    tabs.closeAll();
    tabs.setWebTabs([]);
    expect(tabs.count).toBe(0);
    expect(badge().hidden).toBe(true);
  });

  it("тот же список ничего не перерисовывает, изменённый — перерисовывает лист", () => {
    const tabs = make();
    tabs.setWebTabs([a]);
    tabs.openSwitcher();
    const row = document.querySelector(".m-tabs-web");
    expect(row).not.toBeNull();
    tabs.setWebTabs([{ ...a }]);
    expect(document.querySelector(".m-tabs-web")).toBe(row);
    tabs.setWebTabs([a, b]);
    const rows = document.querySelectorAll(".m-tabs-web");
    expect(rows).toHaveLength(2);
    expect(rows[0]).not.toBe(row); // состав изменился — лист перерисован
  });

  it("closeSwitcher (duopulse-299): закрывает открытый лист извне, без листа — тихо", () => {
    const tabs = make();
    tabs.closeSwitcher(); // лист не открыт — не падает
    expect(snap().switcherOpen).toBe(false);
    tabs.openSwitcher();
    expect(snap().switcherOpen).toBe(true);
    tabs.closeSwitcher();
    expect(snap().switcherOpen).toBe(false);
    expect(document.querySelector<HTMLElement>(".m-tabs-wrap")!.hidden).toBe(true);
  });

  it("лист: строки web-вкладок с подписью (заголовок или хост); тап — selectWeb(id), ✕ — closeWeb(id)", () => {
    const selectWeb = vi.fn();
    const closeWeb = vi.fn();
    const tabs = make({ selectWeb, closeWeb });
    tabs.setWebTabs([a, b]);
    tabs.openSwitcher();
    const rows = [...document.querySelectorAll<HTMLElement>(".m-tabs-web")];
    expect(rows.map((r) => r.dataset.webId)).toEqual(["11", "12"]);
    expect(rows[0].querySelector(".m-tabs-main")!.textContent).toBe("🌐 Google");
    expect(rows[1].querySelector(".m-tabs-main")!.textContent).toBe("🌐 example.com");
    rows[0].querySelector<HTMLButtonElement>(".m-tabs-main")!.click();
    expect(selectWeb).toHaveBeenCalledWith(11);
    expect(selectWeb).toHaveBeenCalledTimes(1);
    // тап по строке закрыл лист
    expect(snap().switcherOpen).toBe(false);
    tabs.openSwitcher();
    document
      .querySelectorAll<HTMLElement>(".m-tabs-web")[1]
      .querySelector<HTMLButtonElement>(".m-tabs-del")!
      .click();
    expect(closeWeb).toHaveBeenCalledWith(12);
    expect(closeWeb).toHaveBeenCalledTimes(1);
  });

  it("«Закрыть все» гасит и видео, и web-вкладки (closeWebAll); лист без единой строки закрывается", () => {
    const closeWebAll = vi.fn();
    const tabs = make({ closeWebAll });
    tabs.open("abc12345");
    tabs.setWebTabs([a]);
    tabs.openSwitcher();
    document.querySelector<HTMLButtonElement>(".m-tabs-close-all")!.click();
    expect(closeWebAll).toHaveBeenCalledTimes(1);
    // duopulse-292: кнопка листа стирает сессию web-вкладок (true);
    // выход из инкогнито — closeAll() без параметра — сессию сохраняет
    expect(closeWebAll).toHaveBeenCalledWith(true);
    tabs.closeAll();
    expect(closeWebAll).toHaveBeenLastCalledWith(false);
    // Kotlin ответил пустым зеркалом — лист не остаётся с «Вкладок нет»
    tabs.openSwitcher();
    tabs.setWebTabs([]);
    expect(snap().switcherOpen).toBe(false);
  });
});

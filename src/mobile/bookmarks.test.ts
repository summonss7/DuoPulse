// Тесты закладок мобильной ветки (duopulse-104): чистые функции — план
// перекладывания между группами (move-семантика десктопа 099), подпись хоста,
// выбор чипа-цели тяги. DOM-логика тяги (long-press, призрак, шит) — живой
// прогон на эмуляторе (e2e, прецеденты duopulse-083/102); открытие/закрытие
// экрана из меню «⋮» поверх видео (duopulse-193) — happy-dom ниже.

// @vitest-environment happy-dom
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(true),
}));
// duopulse-219: bookmarks тянет десктопную bmbar (модель строки) — её
// panel-window на уровне модуля слушает chrome-panel-closed; мокаем event
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));

import {
  bmBarEnabled,
  bmSortModeOf,
  bookmarkMenuItems,
  dropTargetOf,
  folderRowsForView,
  hostLabel,
  planGroupDrop,
  MobileBookmarks,
  sortBookmarksView,
} from "./bookmarks";
import type { BookmarkGroupInfo } from "../bridge";

describe("planGroupDrop (семантика 099: из вида группы — перенос, из «Все» — добавление)", () => {
  it("из вида группы в другую: убрать из текущей + добавить в целевую", () => {
    expect(planGroupDrop(5, 7, false)).toEqual({ removeFrom: 5, addTo: 7 });
  });

  it("из вида группы, закладка уже в целевой: только убрать из текущей", () => {
    expect(planGroupDrop(5, 7, true)).toEqual({ removeFrom: 5, addTo: null });
  });

  it("из «Все» в группу: добавить членство, текущих не трогаем (много-членство)", () => {
    expect(planGroupDrop("all", 7, false)).toEqual({ removeFrom: null, addTo: 7 });
  });

  it("из «Все» в группу, где уже состоит: ничего не делать", () => {
    expect(planGroupDrop("all", 7, true)).toEqual({ removeFrom: null, addTo: null });
  });

  it("перекладывание в ту же группу (вид = цель): без изменений", () => {
    expect(planGroupDrop(7, 7, false)).toEqual({ removeFrom: null, addTo: null });
  });
});

describe("hostLabel", () => {
  it("хост без www, мусор — как есть", () => {
    expect(hostLabel("https://www.youtube.com/watch?v=abc")).toBe("youtube.com");
    expect(hostLabel("http://example.com/path")).toBe("example.com");
    expect(hostLabel("не url")).toBe("не url");
  });
});

describe("dropTargetOf", () => {
  const chip = (drop?: string): HTMLElement =>
    ({ dataset: drop === undefined ? {} : { drop } }) as unknown as HTMLElement;

  it("только чипы групп с числовым data-drop — цели тяги", () => {
    expect(dropTargetOf(chip("7"))).toBe(7);
    expect(dropTargetOf(chip("-1"))).toBe(-1);
    expect(dropTargetOf(chip(""))).toBeNull();
    expect(dropTargetOf(chip("abc"))).toBeNull();
    expect(dropTargetOf(chip())).toBeNull(); // «Все»/«+» без data-drop
  });
});

// ── duopulse-193: экран закладок из меню «⋮» поверх открытого видео ────────
// Каркас мобильной ветки + заглушка history.*: openView/closeView честно
// возвращают старт-экран в состояние «как до открытия» (видео под экраном
// не должно подменяться стартом).
describe("MobileBookmarks openView/closeView (duopulse-193)", () => {
  const api = {
    history: {
      groupList: vi.fn().mockResolvedValue({ groups: [] }),
      bookmarkList: vi.fn().mockResolvedValue({ bookmarks: [], total: 0 }),
    },
  };

  beforeEach(() => {
    document.body.innerHTML = `
      <div id="mobile">
        <div id="mUrlrow"><input id="mOmnibox"><button id="mGo"></button></div>
        <main class="m-content">
          <section id="mStart"><p class="m-hint"></p></section>
        </main>
      </div>`;
  });

  const make = (): MobileBookmarks =>
    new MobileBookmarks(
      { currentVideo: () => null, open: () => {}, note: () => {} },
      api as unknown as ConstructorParameters<typeof MobileBookmarks>[1],
    );

  it("из меню поверх видео: закрытие возвращает к видео, старт остаётся скрыт", async () => {
    const bm = make();
    const start = document.querySelector<HTMLElement>("#mStart")!;
    start.hidden = true; // открыто видео (onTabActive)
    await bm.openView();
    expect(start.hidden).toBe(true); // не показать старт под закладками
    bm.closeView();
    expect(start.hidden).toBe(true); // вернулись к видео, не к старту
  });

  it("со стартового экрана: закрытие возвращает старт", async () => {
    const bm = make();
    const start = document.querySelector<HTMLElement>("#mStart")!;
    await bm.openView();
    expect(start.hidden).toBe(true);
    bm.closeView();
    expect(start.hidden).toBe(false);
  });

  it("closeView(false) не трогает старт (закрытие всех вкладок — старт уже показан)", async () => {
    const bm = make();
    const start = document.querySelector<HTMLElement>("#mStart")!;
    start.hidden = true;
    await bm.openView();
    start.hidden = false; // onTabActive(null): вкладки кончились, старт виден
    bm.closeView(false);
    expect(start.hidden).toBe(false); // экран свернулся, старт не спрятали
  });
});

// ── duopulse-219: строка закладок под адресом + сортировка списка ──────────
const bm = (url: string, title: string, addedAt: number) => ({ url, title, addedAt, groups: [] });

describe("bmBarEnabled (duopulse-219): дефолт включена, «off» прячет", () => {
  it("нет записи или мусор — включена; off — выключена", () => {
    expect(bmBarEnabled(() => null)).toBe(true);
    expect(bmBarEnabled(() => "мусор")).toBe(true);
    expect(bmBarEnabled(() => "off")).toBe(false);
  });
});

describe("bmSortModeOf (duopulse-219)", () => {
  it("сохранённый режим читается, мусор — manual", () => {
    expect(bmSortModeOf(() => null)).toBe("manual");
    expect(bmSortModeOf(() => "мусор")).toBe("manual");
    expect(bmSortModeOf(() => "title_desc")).toBe("title_desc");
    expect(bmSortModeOf(() => "added_asc")).toBe("added_asc");
  });
});

describe("sortBookmarksView (duopulse-219)", () => {
  const list = [
    bm("https://w.example/", "Википедия", 3000),
    bm("https://g.example/", "GitHub", 2000),
    bm("https://m.example/", "mdn", 1000),
  ];

  it("manual — порядок как загружен, исходный массив не меняется", () => {
    expect(sortBookmarksView(list, "manual").map((b) => b.url)).toEqual([
      "https://w.example/",
      "https://g.example/",
      "https://m.example/",
    ]);
    expect(list[0].url).toBe("https://w.example/");
  });

  it("алфавит и обратный — зеркальные (base, без регистра)", () => {
    expect(sortBookmarksView(list, "title").map((b) => b.url)).toEqual([
      "https://g.example/",
      "https://m.example/",
      "https://w.example/",
    ]);
    expect(sortBookmarksView(list, "title_desc").map((b) => b.url)).toEqual([
      "https://w.example/",
      "https://m.example/",
      "https://g.example/",
    ]);
  });

  it("дата добавления: новые/старые первыми, тайбрейк url", () => {
    expect(sortBookmarksView(list, "added").map((b) => b.url)).toEqual([
      "https://w.example/",
      "https://g.example/",
      "https://m.example/",
    ]);
    expect(sortBookmarksView(list, "added_asc").map((b) => b.url)).toEqual([
      "https://m.example/",
      "https://g.example/",
      "https://w.example/",
    ]);
  });
});

// Строка под адресом: каркас DOM, чипы/папки, переключатель и сортировка
// показа — на happy-dom (как duopulse-193 выше); тяга — живой прогон e2e.
describe("MobileBookmarks: строка под адресом (duopulse-219)", () => {
  const groups = [
    { id: 1, name: "Избранное", position: 0, sortBy: "manual", isDefault: true, count: 1, parentId: null, depth: 1 },
    { id: 5, name: "Музыка", position: 1, sortBy: "manual", isDefault: false, count: 0, parentId: null, depth: 1 },
  ];
  const api = () => ({
    history: {
      groupList: vi.fn().mockResolvedValue({ groups }),
      bookmarkList: vi.fn().mockImplementation(({ groupId }: { groupId: number | null }) =>
        Promise.resolve(
          groupId === 1
            ? { bookmarks: [bm("https://w.example/", "Видео", 2)], total: 1 }
            : { bookmarks: [], total: 0 },
        ),
      ),
    },
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));

  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = `
      <div id="mobile">
        <div id="mUrlrow"><input id="mOmnibox"><button id="mGo"></button></div>
        <main class="m-content">
          <section id="mStart"><p class="m-hint"></p></section>
        </main>
      </div>`;
  });

  const make = (): MobileBookmarks =>
    new MobileBookmarks(
      { currentVideo: () => null, open: () => {}, note: () => {} },
      api() as unknown as ConstructorParameters<typeof MobileBookmarks>[1],
    );

  it("строка встаёт под адресом: чип закладки + папка группы, тап — открыть", async () => {
    const opened: string[] = [];
    const inst = new MobileBookmarks(
      { currentVideo: () => null, open: (u) => opened.push(u), note: () => {} },
      api() as unknown as ConstructorParameters<typeof MobileBookmarks>[1],
    );
    await settle();
    const bar = document.querySelector<HTMLElement>("#mBmBar")!;
    expect(bar).toBeTruthy();
    expect(bar.previousElementSibling?.id).toBe("mUrlrow"); // под строкой поиска
    expect(bar.hidden).toBe(false); // есть чипы
    const chip = bar.querySelector<HTMLElement>(".m-bmbar-chip[data-url]")!;
    chip.dispatchEvent(new Event("click", { bubbles: true }));
    expect(opened).toEqual(["https://w.example/"]);
    // папка-группа тоже на строке
    expect(bar.querySelector(".m-bmbar-folder")?.textContent).toContain("Музыка");
    expect(inst).toBeTruthy();
  });

  it("переключатель: выключение прячет строку, включение возвращает", async () => {
    const bmInst = make();
    await settle();
    const bar = document.querySelector<HTMLElement>("#mBmBar")!;
    expect(bar.hidden).toBe(false);
    bmInst.setBarEnabled(false);
    expect(bar.hidden).toBe(true);
    expect(localStorage.getItem("duopulse.mobile.bmbar")).toBe("off");
    bmInst.setBarEnabled(true);
    await settle();
    expect(bar.hidden).toBe(false); // снова с чипами
    expect(localStorage.getItem("duopulse.mobile.bmbar")).toBe(null);
  });

  it("папка открывает экран закладок в этой группе", async () => {
    const bmInst = make();
    await settle();
    const folder = document.querySelector<HTMLElement>(".m-bmbar-folder")!;
    folder.dispatchEvent(new Event("click", { bubbles: true }));
    await settle();
    const dbg = (window as unknown as { __bmDebug: () => { open: boolean; sel: unknown } }).__bmDebug();
    expect(dbg.open).toBe(true);
    expect(dbg.sel).toBe(5);
    bmInst.closeView();
  });

  it("сохранённый режим сортировки применяется к показу списка", async () => {
    localStorage.setItem("duopulse.mobile.bmsort", "title_desc");
    const rich = api();
    rich.history.bookmarkList.mockImplementation(({ groupId }: { groupId: number | null }) =>
      Promise.resolve(
        groupId === 1
          ? {
              bookmarks: [bm("https://w.example/", "Видео", 5), bm("https://a.example/", "Аудио", 9)],
              total: 2,
            }
          : { bookmarks: [], total: 0 },
      ),
    );
    const bmInst = new MobileBookmarks(
      { currentVideo: () => null, open: () => {}, note: () => {} },
      rich as unknown as ConstructorParameters<typeof MobileBookmarks>[1],
    );
    await bmInst.openGroup(1); // вид группы по умолчанию — обе закладки
    const dbg = (window as unknown as { __bmDebug: () => { bookmarks: { url: string }[]; sortMode: string } })
      .__bmDebug();
    expect(dbg.sortMode).toBe("title_desc");
    expect(dbg.bookmarks.map((b) => b.url)).toEqual([
      "https://w.example/",
      "https://a.example/",
    ]);
    bmInst.closeView();
  });
});

// ── duopulse-235: фавикон сайта в значках закладок ──────────────────────────
// Значок = бейдж-буква + applyFavicon (общий с десктопом): команда Core
// history.favicon отдаёт data-URL → <img> поверх бейджа, загрузка гасит букву
// (has-fav); «иконки нет» — бейдж, как прежде. Значок строки списка — внутри
// кнопки открытия (тап по иконке — открыть закладку). Сам фетч — в Rust
// (favicon.rs) и живой прогон e2e.
describe("MobileBookmarks: фавикон сайта в значках (duopulse-235)", () => {
  const invokeMock = vi.mocked(invoke);
  const icon = "data:image/png;base64,AAA";
  const withIcon = "https://fav235a.example/watch?v=1";
  const noIcon = "https://fav235b.example/";
  const bookmarks = [
    bm(withIcon, "Видео", 2),
    bm(noIcon, "Без иконки", 1),
  ];
  const api = () => ({
    history: {
      groupList: vi.fn().mockResolvedValue({ groups: [] }),
      bookmarkList: vi.fn().mockResolvedValue({ bookmarks, total: bookmarks.length }),
    },
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));

  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = `
      <div id="mobile">
        <div id="mUrlrow"><input id="mOmnibox"><button id="mGo"></button></div>
        <main class="m-content">
          <section id="mStart"><p class="m-hint"></p></section>
        </main>
      </div>`;
    // history.favicon — мок Core: одному хосту иконка, прочим «иконки нет»
    invokeMock.mockImplementation((cmd, args) => {
      if (cmd !== "history_favicon") return Promise.resolve(true);
      const { url } = (args as { params: { url: string } }).params;
      return Promise.resolve({ icon: url === withIcon ? icon : null });
    });
  });

  afterEach(() => invokeMock.mockReturnValue(Promise.resolve(true)));

  const make = (opened: string[] = []): MobileBookmarks =>
    new MobileBookmarks(
      { currentVideo: () => null, open: (u) => opened.push(u), note: () => {} },
      api() as unknown as ConstructorParameters<typeof MobileBookmarks>[1],
    );

  it("чип строки: history.favicon → img поверх бейджа, загрузка гасит букву", async () => {
    make();
    await settle();
    const badge = document.querySelector<HTMLElement>(`.m-bmbar-chip[data-url="${withIcon}"] .m-bmbar-badge`)!;
    expect(badge.textContent).toBe("В"); // до ответа Core — бейдж-буква
    await vi.waitFor(() => expect(badge.querySelector("img.bm-fav")).not.toBeNull());
    expect(invokeMock).toHaveBeenCalledWith("history_favicon", { params: { url: withIcon } });
    const img = badge.querySelector("img.bm-fav") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe(icon);
    img.dispatchEvent(new Event("load"));
    expect(badge.classList.contains("has-fav")).toBe(true);
    expect(badge.style.background).toBe(""); // цвет домена уступил иконке
  });

  it("строка списка: значок внутри кнопки открытия — тап по иконке открывает", async () => {
    const opened: string[] = [];
    const inst = make(opened);
    await inst.openView();
    const row = [...document.querySelectorAll<HTMLElement>(".m-bm-row")].find((r) => r.dataset.url === withIcon)!;
    expect(row).toBeTruthy();
    const badge = row.querySelector<HTMLElement>(".m-bm-main > .m-bm-badge")!;
    expect(badge).toBeTruthy(); // не снаружи кнопки: иначе тап по значку мимо
    expect(row.querySelector(".m-bm-main > .m-bm-texts > .m-bm-title")?.textContent).toBe("Видео");
    await vi.waitFor(() => expect(badge.querySelector("img.bm-fav")).not.toBeNull());
    badge.querySelector("img.bm-fav")!.dispatchEvent(new Event("click", { bubbles: true }));
    expect(opened).toEqual([withIcon]);
  });

  it("иконки нет — остаётся бейдж-буква цветом домена", async () => {
    const inst = make();
    await inst.openView();
    const row = [...document.querySelectorAll<HTMLElement>(".m-bm-row")].find((r) => r.dataset.url === noIcon)!;
    const badge = row.querySelector<HTMLElement>(".m-bm-badge")!;
    await settle();
    await settle(); // ответ Core «иконки нет» отыграл
    expect(invokeMock).toHaveBeenCalledWith("history_favicon", { params: { url: noIcon } });
    expect(badge.querySelector("img.bm-fav")).toBeNull();
    expect(badge.classList.contains("has-fav")).toBe(false);
    expect(badge.textContent).toBe("Б");
    expect(badge.style.background).toContain("linear-gradient");
  });
});

// ── duopulse-294: строка закладок шапки web-оверлея — зеркало старта ────────
// Жалоба «меню закладок избранного на страницах не такое, как на стартовой
// странице — сделай одинаковым»: нативные чипы Kotlin рисуют по пунктам
// barItems(), потому чип несёт и ВИД значка старта — букву и цвет бейджа,
// фавикон из кэша сеанса, у закладки без названия — чип-значок без подписи.
// Фавикон приходит позже модели — строка старта прогревает кэш и пингует
// оверлей хуком __duopulseBookmarkBarPing; long-press чипа шапки открывает
// то же меню закладки (openBarMenu → хук __duopulseBookmarkMenu mobile.ts).
describe("MobileBookmarks: пункты строки для шапки web-оверлея (duopulse-294)", () => {
  const invokeMock = vi.mocked(invoke);
  const icon = "data:image/png;base64,BBB";
  const withIcon = "https://fav294a.example/page";
  const plain = "https://example.com/x";
  const list = [
    bm(withIcon, "С иконкой", 1),
    bm(plain, "   ", 1),
  ];
  const api = () => ({
    history: {
      groupList: vi.fn().mockResolvedValue({ groups: [] }),
      bookmarkList: vi.fn().mockResolvedValue({ bookmarks: list, total: list.length }),
    },
  });

  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = `
      <div id="mobile">
        <div id="mUrlrow"><input id="mOmnibox"><button id="mGo"></button></div>
        <main class="m-content">
          <section id="mStart"><p class="m-hint"></p></section>
        </main>
      </div>`;
    invokeMock.mockImplementation((cmd, args) => {
      if (cmd !== "history_favicon") return Promise.resolve(true);
      const { url } = (args as { params: { url: string } }).params;
      return Promise.resolve({ icon: url === withIcon ? icon : null });
    });
  });

  afterEach(() => invokeMock.mockReturnValue(Promise.resolve(true)));

  const make = (): MobileBookmarks =>
    new MobileBookmarks(
      { currentVideo: () => null, open: () => {}, note: () => {} },
      api() as unknown as ConstructorParameters<typeof MobileBookmarks>[1],
    );
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("чип несёт вид значка старта: фавикон из кэша, иначе буква цветом домена; без названия — значок", async () => {
    // фавикон приходит позже модели — строка прогревает кэш и пингует оверлей
    // перерисовать (хук __duopulseBookmarkBarPing); «иконки нет» — без пинга
    const ping = vi.fn();
    (window as unknown as { __duopulseBookmarkBarPing?: () => void }).__duopulseBookmarkBarPing = ping;
    const inst = make();
    await vi.waitFor(() => expect(inst.barItems()[0]?.fav).toBe(icon));
    expect(ping).toHaveBeenCalledTimes(1);
    const [fav, untitled] = inst.barItems();
    expect(fav).toMatchObject({ label: "С иконкой", url: withIcon, fav: icon });
    expect(fav?.hue).toBeUndefined(); // иконка есть — бейдж-буква не нужна
    expect(fav?.iconOnly).toBeUndefined();
    expect(untitled).toEqual({
      label: "example.com",
      url: plain,
      iconOnly: true, // чип-значок без подписи, как .m-bmbar-icon старта
      hue: expect.any(Number),
      letter: "E",
    });
    delete (window as unknown as { __duopulseBookmarkBarPing?: () => void }).__duopulseBookmarkBarPing;
  });

  it("перерисовка строки при уже прогретом кэше — без нового пинга", async () => {
    const ping = vi.fn();
    (window as unknown as { __duopulseBookmarkBarPing?: () => void }).__duopulseBookmarkBarPing = ping;
    try {
      make(); // хост fav294a уже в кэше (предыдущий тест) — иконка была в пунктах сразу
      await settle();
      expect(ping).not.toHaveBeenCalled();
    } finally {
      delete (window as unknown as { __duopulseBookmarkBarPing?: () => void }).__duopulseBookmarkBarPing;
    }
  });

  it("openBarMenu: закладка строки — то же меню, что long-press старта; чужой адрес — false", async () => {
    const inst = make();
    await settle();
    expect(inst.openBarMenu("https://no-such.example/")).toBe(false);
    expect(inst.openBarMenu(withIcon)).toBe(true);
    const sheetOpen = () => (window as unknown as { __bmDebug: () => { sheetOpen: boolean } }).__bmDebug().sheetOpen;
    expect(sheetOpen()).toBe(true);
    // пункты — меню чипа строки (без «Перетащить»): открыть / переименовать / удалить
    const labels = [...document.querySelectorAll(".m-sheet-item")].map((b) => b.textContent);
    expect(labels).toHaveLength(3);
    expect(labels.join("|")).not.toContain("Перетащить");
    expect(labels.join("|")).toContain("Переименовать");
  });
});

// ── duopulse-267: папки-строки и переименование нижним листом ───────────────
// Жалоба «не могу переименовать название закладки в избранном, перетягивание
// тоже не работает»: прежний инлайн-инпут терял правку по blur (тап мимо поля
// молча отбрасывал введённое), [hidden] не прятал кнопку строки (display:flex
// перебивал UA-правило), а цель тяги была только в мелких чипах сверху.
// Здесь — чистая модель папок-строк и DOM-циклы листа; живые тачи — e2e.
const g267 = (
  id: number,
  name: string,
  parentId: number | null,
  position: number,
  depth: number,
  count = 0,
): BookmarkGroupInfo => ({
  id,
  name,
  parentId,
  position,
  depth,
  count,
  sortBy: "manual",
  isDefault: false,
});

describe("bookmarkMenuItems (duopulse-268: long-press закладки — меню «как на компьютере»)", () => {
  it("строка экрана: открыть / переименовать / перетащить / удалить", () => {
    expect(bookmarkMenuItems(true)).toEqual(["open", "rename", "drag", "delete"]);
  });
  it("чип строки под адресом: без «Перетащить» (тяги на строке нет)", () => {
    expect(bookmarkMenuItems(false)).toEqual(["open", "rename", "delete"]);
  });
});

describe("folderRowsForView (duopulse-267)", () => {
  const groups = [
    g267(1, "Избранное", null, 0, 1, 2),
    g267(2, "Море", null, 1, 1, 1),
    g267(3, "Рыбы", 2, 0, 2, 1),
    g267(4, "Глубина", 3, 0, 3, 0),
    g267(5, "Горы", null, 2, 1, 0),
  ];

  it("«Все» — все группы в порядке дерева (подгруппы за родителем)", () => {
    expect(folderRowsForView(groups, "all").map((g) => g.id)).toEqual([1, 2, 3, 4, 5]);
  });

  it("вид группы — её поддерво без самой группы; лист без детей — пуст", () => {
    expect(folderRowsForView(groups, 2).map((g) => g.id)).toEqual([3, 4]);
    expect(folderRowsForView(groups, 3).map((g) => g.id)).toEqual([4]);
    expect(folderRowsForView(groups, 4)).toEqual([]);
    expect(folderRowsForView(groups, 5)).toEqual([]);
  });

  it("битый parentId (родителя нет) не зацикливает и не теряет поддерево", () => {
    const broken = groups.concat([g267(9, "Сирота", 77, 0, 2)]);
    const all = folderRowsForView(broken, "all").map((g) => g.id);
    expect(all).toContain(9); // сирота показывается корнем (groupTreeOrder)
  });
});

describe("MobileBookmarks: лист-ввод вместо инлайн (duopulse-267)", () => {
  const groups267 = [
    { id: 1, name: "Избранное", position: 0, sortBy: "manual", isDefault: true, count: 1, parentId: null, depth: 1 },
    { id: 2, name: "Море", position: 1, sortBy: "manual", isDefault: false, count: 0, parentId: null, depth: 1 },
  ];
  const bookmarks267 = [bm("https://tide.example/", "Прилив", 5)];
  const api267 = () => ({
    history: {
      groupList: vi.fn().mockResolvedValue({ groups: groups267 }),
      bookmarkList: vi.fn().mockResolvedValue({ bookmarks: bookmarks267, total: 1 }),
      bookmarkUpdate: vi.fn().mockResolvedValue(true),
      groupAdd: vi.fn().mockResolvedValue({ id: 3 }),
      groupRename: vi.fn().mockResolvedValue(true),
    },
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));

  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = `
      <div id="mobile">
        <div id="mUrlrow"><input id="mOmnibox"><button id="mGo"></button></div>
        <main class="m-content">
          <section id="mStart"><p class="m-hint"></p></section>
        </main>
      </div>`;
  });

  const make = () => {
    const api = api267();
    const inst = new MobileBookmarks(
      { currentVideo: () => null, open: () => {}, note: () => {} },
      api as unknown as ConstructorParameters<typeof MobileBookmarks>[1],
    );
    return { inst, api };
  };

  it("папки-строки над списком: «Все» — все группы, тап открывает группу", async () => {
    const { inst } = make();
    await inst.openView();
    const folders = [...document.querySelectorAll<HTMLElement>(".m-bm-folder")];
    expect(folders.map((f) => f.dataset.drop)).toEqual(["1", "2"]);
    expect(folders[1].dataset.url).toBeUndefined(); // папка сама не перетаскивается
    folders[1].querySelector(".m-bm-main")!.dispatchEvent(new Event("click", { bubbles: true }));
    await settle();
    const dbg = (window as unknown as { __bmDebug: () => { sel: unknown } }).__bmDebug();
    expect(dbg.sel).toBe(2);
    inst.closeView();
  });

  it("✎ — лист с полем: blur НЕ роняет правку, «Сохранить» пишет в Core", async () => {
    const { inst, api } = make();
    await inst.openView();
    const row = [...document.querySelectorAll<HTMLElement>(".m-bm-row")].find(
      (r) => r.dataset.url === "https://tide.example/",
    )!;
    row.querySelector(".m-bm-act")!.dispatchEvent(new Event("click", { bubbles: true })); // ✎
    const input = document.querySelector<HTMLInputElement>(".m-sheet-input")!;
    expect(input.value).toBe("Прилив"); // прежний заголовок в поле
    input.value = "Прилив у скал";
    input.dispatchEvent(new Event("blur")); // потеря фокуса — правка живёт
    expect(document.querySelector(".m-sheet-input")).not.toBeNull();
    const save = [...document.querySelectorAll<HTMLButtonElement>(".m-sheet-item")].find(
      (b) => b.textContent === "Сохранить",
    )!;
    save.dispatchEvent(new Event("click", { bubbles: true }));
    await settle();
    await settle();
    expect(api.history.bookmarkUpdate).toHaveBeenCalledWith({
      url: "https://tide.example/",
      title: "Прилив у скал",
    });
    expect(document.querySelector(".m-sheet-input")).toBeNull(); // лист закрыт
    inst.closeView();
  });

  it("«+» — лист «Новая группа», кнопка «Создать группу» зовёт groupAdd", async () => {
    const { inst, api } = make();
    await inst.openView();
    const plus = [...document.querySelectorAll<HTMLElement>(".m-bm-chip")].find(
      (c) => c.textContent === "+",
    )!;
    plus.dispatchEvent(new Event("click", { bubbles: true }));
    const input = document.querySelector<HTMLInputElement>(".m-sheet-input")!;
    expect(input).not.toBeNull(); // прежний инлайн-инпут чипа (.m-bm-chip-input) удалён
    expect(document.querySelector(".m-bm-chip-input")).toBeNull();
    input.value = "Горы";
    const create = [...document.querySelectorAll<HTMLButtonElement>(".m-sheet-item")].find(
      (b) => b.textContent === "Создать группу",
    )!;
    create.dispatchEvent(new Event("click", { bubbles: true }));
    await settle();
    expect(api.history.groupAdd).toHaveBeenCalledWith({ name: "Горы", parentId: null });
    expect(document.querySelector(".m-sheet-input")).toBeNull(); // лист закрыт
    inst.closeView();
  });

  it("имя группы из 1–2 символов сохраняется (duopulse-303: «мне надо иногда даже один»)", async () => {
    const { inst, api } = make();
    await inst.openView();
    const plus = [...document.querySelectorAll<HTMLElement>(".m-bm-chip")].find(
      (c) => c.textContent === "+",
    )!;
    plus.dispatchEvent(new Event("click", { bubbles: true }));
    const input = document.querySelector<HTMLInputElement>(".m-sheet-input")!;
    input.value = "1"; // короткое имя — равноправно, минимумов длины нет
    const create = [...document.querySelectorAll<HTMLButtonElement>(".m-sheet-item")].find(
      (b) => b.textContent === "Создать группу",
    )!;
    create.dispatchEvent(new Event("click", { bubbles: true }));
    await settle();
    expect(api.history.groupAdd).toHaveBeenCalledWith({ name: "1", parentId: null });
    expect(document.querySelector(".m-sheet-input")).toBeNull();
    inst.closeView();
  });

  it("пустое имя закладки сохраняется — иконка без имени, как на Windows (duopulse-271)", async () => {
    const { inst, api } = make();
    await inst.openView();
    const row = [...document.querySelectorAll<HTMLElement>(".m-bm-row")].find(
      (r) => r.dataset.url === "https://tide.example/",
    )!;
    row.querySelector(".m-bm-act")!.dispatchEvent(new Event("click", { bubbles: true })); // ✎
    const input = document.querySelector<HTMLInputElement>(".m-sheet-input")!;
    input.value = "   "; // пробелы = пустое имя после trim
    const save = [...document.querySelectorAll<HTMLButtonElement>(".m-sheet-item")].find(
      (b) => b.textContent === "Сохранить",
    )!;
    save.dispatchEvent(new Event("click", { bubbles: true }));
    await settle();
    await settle();
    expect(api.history.bookmarkUpdate).toHaveBeenCalledWith({
      url: "https://tide.example/",
      title: "",
    });
    expect(document.querySelector(".m-sheet-input")).toBeNull();
    inst.closeView();
  });

  it("пустое имя ГРУППЫ по-прежнему запрещено (безымянная не отличима)", async () => {
    const { inst, api } = make();
    await inst.openView();
    const plus = [...document.querySelectorAll<HTMLElement>(".m-bm-chip")].find(
      (c) => c.textContent === "+",
    )!;
    plus.dispatchEvent(new Event("click", { bubbles: true }));
    const input = document.querySelector<HTMLInputElement>(".m-sheet-input")!;
    input.value = "   ";
    const create = [...document.querySelectorAll<HTMLButtonElement>(".m-sheet-item")].find(
      (b) => b.textContent === "Создать группу",
    )!;
    create.dispatchEvent(new Event("click", { bubbles: true }));
    await settle();
    expect(api.history.groupAdd).not.toHaveBeenCalled();
    expect(document.querySelector(".m-sheet-input")).toBeNull(); // лист закрылся без записи
    inst.closeView();
  });
});

// ── duopulse-273: паритет с десктопом — закладка ВНУТРИ папки тоже имеет
// long-press меню с «Открыть в новой вкладке» (десктоп получил те же пункты
// в контекстном меню строки панели папки; жалоба Артёма была про десктоп,
// «в мобильной приведи в соответствие»). Проверяем вид группы: pointerdown
// → LONG_PRESS_MS → лист меню; выбор «Открыть в новой вкладке» закрывает
// экран и открывает адрес (host.open = navigate(url, newTab)).
describe("MobileBookmarks: long-press закладки в виде папки (duopulse-273)", () => {
  const groups273 = [
    { id: 1, name: "Избранное", position: 0, sortBy: "manual", isDefault: true, count: 0, parentId: null, depth: 1 },
    { id: 2, name: "Море", position: 1, sortBy: "manual", isDefault: false, count: 1, parentId: null, depth: 1 },
  ];
  const api273 = () => ({
    history: {
      groupList: vi.fn().mockResolvedValue({ groups: groups273 }),
      bookmarkList: vi.fn().mockImplementation(({ groupId }: { groupId: number | null }) =>
        Promise.resolve(
          groupId === 2
            ? { bookmarks: [bm("https://tide.example/", "Прилив", 5)], total: 1 }
            : { bookmarks: [], total: 0 },
        ),
      ),
    },
  });

  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = `
      <div id="mobile">
        <div id="mUrlrow"><input id="mOmnibox"><button id="mGo"></button></div>
        <main class="m-content">
          <section id="mStart"><p class="m-hint"></p></section>
        </main>
      </div>`;
  });

  it("вид папки: long-press строки — меню с «Открыть в новой вкладке», выбор открывает адрес", async () => {
    const opened: string[] = [];
    const inst = new MobileBookmarks(
      { currentVideo: () => null, open: (u: string) => opened.push(u), note: () => {} },
      api273() as unknown as ConstructorParameters<typeof MobileBookmarks>[1],
    );
    await inst.openGroup(2); // внутри папки «Море»
    const dbg = (window as unknown as { __bmDebug: () => { sel: unknown } }).__bmDebug();
    expect(dbg.sel).toBe(2);
    const row = [...document.querySelectorAll<HTMLElement>(".m-bm-row")].find(
      (r) => r.dataset.url === "https://tide.example/",
    )!;
    expect(row).toBeTruthy(); // закладка отрисована в виде папки

    // long-press (350 мс) — лист меню закладки открывается
    row
      .querySelector<HTMLElement>(".m-bm-main")!
      .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 450));
    const items = [...document.querySelectorAll<HTMLButtonElement>(".m-sheet-item")].map(
      (b) => b.textContent,
    );
    expect(items.join("\n")).toContain("Открыть в новой вкладке");

    // выбор — экран закрывается, адрес открывается (как navigate(url, true))
    const open = [...document.querySelectorAll<HTMLButtonElement>(".m-sheet-item")].find((b) =>
      b.textContent?.includes("Открыть в новой вкладке"),
    )!;
    open.dispatchEvent(new Event("click", { bubbles: true }));
    expect(opened).toEqual(["https://tide.example/"]);
    expect(document.querySelector(".m-sheet-item")).toBeNull(); // лист закрыт
    inst.closeView();
  });
});

// ── duopulse-309: шит выбора раздела — дерево и прокрутка (жалоба «в окне
// выбора папки для закладок нет скроллинга — вниз не пройти и в нужный раздел
// не добавить; вложенность папок есть, но не видно, что к чему относится»).
// Прежде группы лежали прямо в листе без потолка высоты (длинное дерево
// уходило за верх экрана), вложенность — текстовым префиксом «· ». Геометрию
// и прокрутку CSS happy-dom не считает — сверяем структуру дерева, разметку
// направляющих и сами правила mobile.css (та же геометрия, что у нативного
// шита оверлея — PickGuides в MobileWebHelper).
describe("MobileBookmarks: шит выбора раздела — дерево и прокрутка (duopulse-309)", () => {
  const g309 = (id: number, name: string, parentId: number | null, position: number, depth: number) => ({
    id,
    name,
    parentId,
    position,
    depth,
    count: 0,
    sortBy: "manual",
    isDefault: false,
  });
  // Избранное → Языки → Английский → Сериалы; Немецкий — брат Английского; Музыка
  const groups309 = [
    { id: 1, name: "Избранное", position: 0, sortBy: "manual", isDefault: true, count: 0, parentId: null, depth: 1 },
    g309(2, "Языки", null, 1, 1),
    g309(3, "Английский", 2, 0, 2),
    g309(4, "Сериалы", 3, 0, 3),
    g309(5, "Немецкий", 2, 1, 2),
    g309(6, "Музыка", null, 2, 1),
  ];
  const settle = () => new Promise((r) => setTimeout(r, 0));

  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = `
      <div id="mobile">
        <div id="mUrlrow"><input id="mOmnibox"><button id="mGo"></button></div>
        <main class="m-content">
          <section id="mStart"><p class="m-hint"></p></section>
        </main>
      </div>`;
  });

  const openPicker = async () => {
    const api = {
      history: {
        groupList: vi.fn().mockResolvedValue({ groups: groups309 }),
        bookmarkList: vi.fn().mockResolvedValue({ bookmarks: [], total: 0 }),
        bookmarkAdd: vi.fn().mockResolvedValue(undefined),
      },
    };
    const inst = new MobileBookmarks(
      { currentVideo: () => ({ url: "https://dp309.example/", title: "DP309" }), open: () => {}, note: () => {} },
      api as unknown as ConstructorParameters<typeof MobileBookmarks>[1],
    );
    await (inst as unknown as { onStar: () => Promise<void> }).onStar();
    await settle();
    return { inst, api };
  };
  const rows = () => [...document.querySelectorAll<HTMLButtonElement>(".m-sheet-group")];
  /** Направляющие строки: класс (v — вертикаль под предком, t — «├», e — «└») @ left. */
  const marks = (b: Element) =>
    [...b.querySelectorAll<HTMLElement>(".m-tree > i")].map((i) => `${i.className || "v"}@${i.style.left}`);

  it("группы — в прокручиваемом .m-sheet-scroll, «Новая группа…» вне прокрутки", async () => {
    const { inst } = await openPicker();
    const scroll = document.querySelector(".m-sheet-scroll");
    expect(scroll).not.toBeNull();
    expect(scroll!.querySelectorAll(".m-sheet-group")).toHaveLength(6);
    const newG = [...document.querySelectorAll<HTMLButtonElement>(".m-sheet-item")].find(
      (b) => b.textContent === "Новая группа…",
    )!;
    expect(newG.parentElement).toBe(document.querySelector(".m-sheet")); // закреплена вне списка
    inst.closeView();
  });

  it("вложенность — не текстом: имена без «· », отступ по data-depth, путь в aria-label", async () => {
    const { inst } = await openPicker();
    expect(rows().map((b) => b.textContent)).toEqual([
      "Избранное (по умолчанию)",
      "Языки",
      "Английский",
      "Сериалы",
      "Немецкий",
      "Музыка",
    ]);
    expect(rows().map((b) => b.dataset.depth)).toEqual(["1", "1", "2", "3", "2", "1"]);
    expect(rows()[3].style.getPropertyValue("--d")).toBe("3");
    expect(rows()[3].getAttribute("aria-label")).toBe("Языки › Английский › Сериалы");
    expect(rows()[0].getAttribute("aria-label")).toContain("(по умолчанию)"); // пометка — акцентом (.m-sheet-badge)
    expect(rows()[0].querySelector(".m-sheet-badge")?.textContent).toBe(" (по умолчанию)");
    expect(rows()[0].dataset.default).toBe("");
    inst.closeView();
  });

  it("направляющие: «├» — колонка детей тянется дальше, «└» — последний; вертикаль под предком с детьми ниже", async () => {
    const { inst } = await openPicker();
    const m = rows().map(marks);
    expect(m[0]).toEqual([]); // Избранное — корень
    expect(m[1]).toEqual([]); // Языки — корень
    expect(m[2]).toEqual(["t@7px"]); // Английский: ниже брат Немецкий
    expect(m[3]).toEqual(["v@7px", "e@25px"]); // Сериалы: под Языками ещё Немецкий; у Английского детей больше нет
    expect(m[4]).toEqual(["e@7px"]); // Немецкий: последний у Языки (Музыка — дядя, не брат)
    expect(m[5]).toEqual([]); // Музыка — корень
    inst.closeView();
  });

  it("выбор вложенной строки — закладка в ЕЁ группе, лист закрыт", async () => {
    const { inst, api } = await openPicker();
    rows()[3].dispatchEvent(new Event("click", { bubbles: true }));
    await settle();
    expect(api.history.bookmarkAdd).toHaveBeenCalledWith({
      url: "https://dp309.example/",
      title: "DP309",
      groupId: 4,
    });
    expect(document.querySelector(".m-sheet-scroll")).toBeNull();
    inst.closeView();
  });

  it("CSS: список прокручивается внутри листа с потолком высоты; отступ и направляющие — по --d", () => {
    const css = readFileSync(resolve(process.cwd(), "src/mobile/mobile.css"), "utf8").replace(/\r/g, "");
    expect(css).toMatch(/\n\.m-sheet \{[^}]*max-height:\s*calc\(100%[^}]*\}/); // потолок листа
    expect(css).toMatch(/\n\.m-sheet-scroll \{[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto/);
    // строки — несжимаемые: иначе flex плющит их в высоту листа вместо прокрутки
    expect(css).toMatch(/\n\.m-sheet-scroll > \* \{[^}]*flex-shrink:\s*0/);
    expect(css).toMatch(/\n\.m-sheet-scroll \{[^}]*max-height:\s*50vh/); // потолок листа — как у нативного шита
    expect(css).not.toMatch(/\n\.m-sheet-group \{[^}]*overflow:\s*hidden/); // обрезка — только у .m-sheet-name
    expect(css).toMatch(/\n\.m-sheet-name \{[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis/);
    expect(css).toMatch(
      /\n\.m-sheet-group \{[^}]*padding-left:\s*calc\(14px \+ 30px \+ \(var\(--d\) - 1\) \* var\(--tree-step\)\)/,
    );
    expect(css).toMatch(/\n\.m-tree \{[^}]*width:\s*calc\(\(var\(--d\) - 1\) \* var\(--tree-step\)\)/);
    expect(css).toMatch(/\n\.m-tree > i\.e \{[^}]*bottom:\s*50%/); // «└» — до середины строки
    expect(css).toMatch(/\n\.m-tree \{[^}]*top:\s*-2px/); // заход в gap строк — вертикали не рвутся
    expect(css).toMatch(/\n\.m-tree > i\.t::after \{[^}]*top:\s*calc\(50% \+ 0\.25px\)/);
    expect(css).toMatch(/\n\.m-tree > i\.e::after \{[^}]*top:\s*calc\(100% - 0\.75px\)/);
    expect(css).toMatch(/\.m-sheet-group\[data-default\]::before \{\s*background-image:/); // звезда у дефолта
  });
});

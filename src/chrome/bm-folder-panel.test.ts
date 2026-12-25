// @vitest-environment happy-dom
// DuoPulse — перестановка закладок в панели папки (карточка duopulse-147):
// чистая panelReorder — вынуть/вставить с клампом индекса. duopulse-173:
// правый клик в панели — «Создать раздел…» (меню строки и пустого места,
// подгруппа внутри открытой папки, инлайн-правка имени новой строки).
// duopulse-189: контекстные меню стали нативными popup'ами (ui_menu_open):
// правый клик шлёт команду с payload, выбор возвращается событием
// menu-action в панель — тест эмулирует выбор дёрганьем колбека listen.
// duopulse-273: строке закладки добавлены «Открыть в новой вкладке/окне»
// (паритет с чипом строки 268) — исполнение tabs.open / webapps.openEphemeral.
import { describe, expect, it, vi } from "vitest";

const { invokes, menuCbs, emits } = vi.hoisted(() => ({
  invokes: [] as { cmd: string; args: Record<string, unknown> }[],
  // duopulse-313: доклады вылета (bm-sub-hover/bm-sub-enter) — event.emit
  emits: [] as { event: string; payload: unknown }[],
  // слушатели по событию: menu-action — наши, chrome-panel-closed — чужой
  menuCbs: [] as { event: string; fire: (payload: unknown) => void }[],
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: Record<string, unknown>) => {
    invokes.push({ cmd, args });
    return Promise.resolve();
  },
}));
vi.mock("@tauri-apps/api/event", () => ({
  emit: (event: string, payload: unknown) => {
    emits.push({ event, payload });
    return Promise.resolve();
  },
  listen: (event: string, cb: (ev: { payload: unknown }) => void) => {
    menuCbs.push({ event, fire: (p) => cb({ payload: p }) });
    return Promise.resolve(() => {});
  },
}));
const bm = vi.hoisted(() => ({
  groupList: vi.fn(),
  bookmarkList: vi.fn(),
  groupAdd: vi.fn(),
  groupRename: vi.fn(),
  groupMove: vi.fn(),
  groupReorder: vi.fn(),
  groupRemove: vi.fn(),
  groupSetSort: vi.fn(),
  groupToggleBookmark: vi.fn(),
  bookmarkMove: vi.fn(),
  bookmarkRemove: vi.fn(),
  bookmarkUpdate: vi.fn(),
  favicon: vi.fn(),
}));
// duopulse-273: opentab/openwin строки панели — tabs.open / webapps.openEphemeral
const tw = vi.hoisted(() => ({
  tabsOpen: vi.fn(),
  webappsEphemeral: vi.fn(),
}));
// duopulse-313: клик по закладке вылета — nav.navigate
const nv = vi.hoisted(() => ({ navNavigate: vi.fn() }));
// events — карта контракта (duopulse-258: панель слушает history:changed)
vi.mock("../bridge", () => ({
  bridge: {
    history: bm,
    events: { historyChanged: "history:changed" },
    tabs: { open: tw.tabsOpen },
    webapps: { openEphemeral: tw.webappsEphemeral },
    nav: { navigate: nv.navNavigate },
  },
}));
import { canNestSections, openBmFolderPanel, panelReorder } from "./bm-folder-panel";

/** Последний вызов ui_menu_open (или null). */
const lastMenu = () =>
  [...invokes].reverse().find((i) => i.cmd === "ui_menu_open") ?? null;

/** Эмулировать выбор пункта меню (Core → панель-webview). */
const pickMenu = (payload: unknown) =>
  menuCbs.filter((m) => m.event === "menu-action").forEach((m) => m.fire(payload));

describe("panelReorder — порядок закладок папки", () => {
  const urls = ["a", "b", "c", "d"];

  it("вынуть и вставить по индексу (0 = верх)", () => {
    expect(panelReorder(urls, "d", 0)).toEqual(["d", "a", "b", "c"]);
    expect(panelReorder(urls, "a", 2)).toEqual(["b", "c", "a", "d"]);
    expect(panelReorder(urls, "b", 3)).toEqual(["a", "c", "d", "b"]);
  });

  it("индекс клампится; вставка на свою старую позицию — нет хода", () => {
    expect(panelReorder(urls, "a", 99)).toEqual(["b", "c", "d", "a"]);
    expect(panelReorder(urls, "a", -5)).toEqual(["a", "b", "c", "d"]);
    expect(panelReorder(urls, "c", 2)).toEqual(["a", "b", "c", "d"]);
  });

  it("исходный список не мутируется", () => {
    panelReorder(urls, "a", 0);
    expect(urls).toEqual(["a", "b", "c", "d"]);
  });
});

describe("duopulse-173/189: контекстные меню панели папки — нативные", () => {
  it("canNestSections: дерево ≤ 3 уровней (глубина 1–2 — можно, 3 — нет)", () => {
    expect(canNestSections(1)).toBe(true);
    expect(canNestSections(2)).toBe(true);
    expect(canNestSections(3)).toBe(false);
    expect(canNestSections(null)).toBe(true); // до первого рендера — не мешаем
  });

  it("правый клик мимо закладки → «Создать раздел…»: команда меню + выбор → подгруппа и инлайн-правка", async () => {
    const groups: {
      id: number; name: string; parentId: number | null; depth: number;
      position: number; sortBy: string; count: number; isDefault: boolean;
    }[] = [
      { id: 7, name: "Музыка", parentId: null, depth: 1, position: 0, sortBy: "manual", count: 1, isDefault: false },
    ];
    bm.groupList.mockImplementation(() => Promise.resolve({ groups }));
    bm.bookmarkList.mockResolvedValue({
      bookmarks: [{ url: "https://m.example/", title: "Радио", addedAt: 1 }],
      total: 1,
    });
    bm.favicon.mockResolvedValue({ icon: null });
    bm.groupRename.mockResolvedValue(undefined);
    window.history.replaceState(null, "", "/?panel=bmfolder&group=7");
    document.body.innerHTML = '<div id="bmFolder"></div>';
    openBmFolderPanel();
    await vi.waitFor(() => expect(document.querySelector(".bm-row[data-url]")).toBeTruthy());

    // правый клик по пустому месту панели — нативное меню bmsection
    const empty = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 });
    document.getElementById("bmFolder")!.dispatchEvent(empty);
    expect(empty.defaultPrevented).toBe(true);
    expect(lastMenu()?.args).toMatchObject({ kind: "bmsection" });

    // выбор пункта: подгруппа «Новый раздел» внутри открытой группы 7
    bm.groupAdd.mockImplementation((_p: { name: string }) => {
      const g = { id: 12, name: _p.name, parentId: 7, depth: 2, position: 0, sortBy: "manual", count: 0, isDefault: false };
      groups.push(g);
      return Promise.resolve(g);
    });
    pickMenu({ menu: "bmsection", act: "section" });
    await vi.waitFor(() => expect(bm.groupAdd).toHaveBeenCalledWith({ name: "Новый раздел", parentId: 7 }));
    // новая строка отрисована и сразу в инлайн-правке имени
    const input = (await vi.waitFor(() =>
      document.querySelector<HTMLInputElement>('.bm-sub[data-sub="12"] input.bm-rename'),
    ))!;
    input.value = "Румынская";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(bm.groupRename).toHaveBeenCalledWith({ id: 12, name: "Румынская" }));
  });

  it("duopulse-258: history:changed (фоновое слияние синка) перечитывает открытую папку", async () => {
    const groups: {
      id: number; name: string; parentId: number | null; depth: number;
      position: number; sortBy: string; count: number; isDefault: boolean;
    }[] = [
      { id: 7, name: "Музыка", parentId: null, depth: 1, position: 0, sortBy: "manual", count: 1, isDefault: false },
    ];
    let marks = [{ url: "https://old.example/", title: "Старая", addedAt: 1 }];
    bm.groupList.mockImplementation(() => Promise.resolve({ groups }));
    bm.bookmarkList.mockImplementation(() =>
      Promise.resolve({ bookmarks: marks, total: marks.length }),
    );
    document.getElementById("bmFolder")!.replaceChildren(); // чистим прошлый тест
    openBmFolderPanel();
    await vi.waitFor(() =>
      expect(document.querySelector('.bm-row[data-url="https://old.example/"]')).toBeTruthy(),
    );

    // синк принёс закладку с другого устройства — панель перечитана без
    // действий пользователя (прежде — только при переоткрытии папки)
    marks = [...marks, { url: "https://new.example/", title: "Новая", addedAt: 2 }];
    menuCbs
      .filter((m) => m.event === "history:changed")
      .forEach((m) => m.fire({ applied: 1, removed: 0 }));
    await vi.waitFor(() =>
      expect(document.querySelector('.bm-row[data-url="https://new.example/"]')).toBeTruthy(),
    );
  });

  it("правый клик по закладке — меню bmrow с url и canNest по глубине; «Удалить» и «Переименовать» работают", async () => {
    const groups: {
      id: number; name: string; parentId: number | null; depth: number;
      position: number; sortBy: string; count: number; isDefault: boolean;
    }[] = [
      { id: 7, name: "2026", parentId: 3, depth: 3, position: 0, sortBy: "manual", count: 1, isDefault: false },
    ];
    bm.groupList.mockImplementation(() => Promise.resolve({ groups }));
    // фазовые подписи: ждём именно НОВЫЙ рендер (openGroup уже новой фазы)
    bm.bookmarkList.mockImplementation(() =>
      Promise.resolve({
        bookmarks: [{ url: "https://m.example/", title: groups[0].depth === 3 ? "Фаза-3" : "Фаза-1", addedAt: 1 }],
        total: 1,
      }),
    );
    document.getElementById("bmFolder")!.replaceChildren(); // чистим прошлый тест
    openBmFolderPanel();
    await vi.waitFor(() =>
      expect(document.querySelector(".bm-row[data-url] .bm-label")?.textContent).toBe("Фаза-3"),
    );

    // 3-й уровень: canNest=false (пункт «Создать раздел…» Core не добавит)
    document.querySelector(".bm-row[data-url]")!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }),
    );
    expect(lastMenu()?.args.payload).toMatchObject({
      url: "https://m.example/",
      canNest: false,
    });
    expect(lastMenu()?.args.kind).toBe("bmrow");

    // глубина 1: тот же клик по строке — canNest=true
    groups[0] = { ...groups[0], depth: 1, parentId: null };
    openBmFolderPanel();
    await vi.waitFor(() =>
      expect(document.querySelector(".bm-row[data-url] .bm-label")?.textContent).toBe("Фаза-1"),
    );
    document.querySelector(".bm-row[data-url]")!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }),
    );
    expect(lastMenu()?.args.payload).toMatchObject({
      url: "https://m.example/",
      canNest: true,
    });
    expect(lastMenu()?.args.kind).toBe("bmrow");

    // duopulse-189 (суть жалобы): выбор «Удалить» — закладка уходит из панели
    bm.bookmarkRemove.mockResolvedValue(undefined);
    bm.bookmarkList.mockImplementation(() => Promise.resolve({ bookmarks: [], total: 0 }));
    pickMenu({ menu: "bmrow", act: "delete", url: "https://m.example/" });
    await vi.waitFor(() => expect(bm.bookmarkRemove).toHaveBeenCalledWith({ url: "https://m.example/" }));
    await vi.waitFor(() => expect(document.querySelector(".bm-row[data-url]")).toBeNull());

    // «Переименовать…» — инлайн-правка на строке (вернём закладку)
    bm.bookmarkList.mockImplementation(() =>
      Promise.resolve({
        bookmarks: [{ url: "https://m.example/", title: "Фаза-1", addedAt: 1 }],
        total: 1,
      }),
    );
    openBmFolderPanel();
    await vi.waitFor(() => expect(document.querySelector(".bm-row[data-url]")).toBeTruthy());
    pickMenu({ menu: "bmrow", act: "rename", url: "https://m.example/" });
    await vi.waitFor(() =>
      expect(document.querySelector<HTMLInputElement>(".bm-row[data-url] input.bm-rename")).toBeTruthy(),
    );

    // клик мимо закладки на 3-м уровне — меню нет (вкладывать уже нельзя);
    // дожидаемся нового рендера (openGroup станет depth 3) — в этой фазе
    // mock отдаёт «Фаза-1», метка служит только маркером рендера
    groups[0] = { ...groups[0], depth: 3 };
    openBmFolderPanel();
    await vi.waitFor(() =>
      expect(document.querySelector(".bm-row[data-url] .bm-label")?.textContent).toBe("Фаза-1"),
    );
    const before = invokes.length;
    const off = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 });
    document.getElementById("bmFolder")!.dispatchEvent(off);
    expect(off.defaultPrevented).toBe(false);
    expect(invokes.length).toBe(before); // команды меню не было
  });
});

describe("duopulse-242: меню подпапки и вынос из вложенности", () => {
  /** Открыть панель папки 7 (Network) с подпапкой 19 (AI) внутри; возвращает
   *  живой массив групп (моки переносов мутируют его — панель перерисуется). */
  const openWithSub = async (): Promise<
    { id: number; name: string; parentId: number | null; depth: number;
      position: number; sortBy: string; count: number; isDefault: boolean }[]
  > => {
    const groups = [
      { id: 7, name: "Network", parentId: null, depth: 1, position: 1, sortBy: "manual", count: 2, isDefault: false },
      { id: 19, name: "AI", parentId: 7, depth: 2, position: 10, sortBy: "manual", count: 2, isDefault: false },
    ];
    bm.groupList.mockImplementation(() => Promise.resolve({ groups }));
    bm.bookmarkList.mockResolvedValue({ bookmarks: [], total: 0 });
    bm.favicon.mockResolvedValue({ icon: null });
    window.history.replaceState(null, "", "/?panel=bmfolder&group=7");
    document.getElementById("bmFolder")!.replaceChildren();
    openBmFolderPanel();
    await vi.waitFor(() => expect(document.querySelector('.bm-sub[data-sub="19"]')).toBeTruthy());
    return groups;
  };

  it("правый клик по подпапке — меню bmsub с её id (раньше меню не было)", async () => {
    await openWithSub();
    const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 });
    document.querySelector('.bm-sub[data-sub="19"]')!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(lastMenu()?.args).toMatchObject({ kind: "bmsub", payload: { id: 19 } });
  });

  it("«Переместить на уровень выше» — groupMove под родителя открытой папки (null = строка)", async () => {
    const groups = await openWithSub();
    bm.groupMove.mockImplementation((p: { id: number; parentId: number | null }) => {
      const g = groups.find((x) => x.id === p.id);
      if (g) g.parentId = p.parentId;
      return Promise.resolve();
    });
    pickMenu({ menu: "bmsub", act: "up", groupId: 19 });
    await vi.waitFor(() => expect(bm.groupMove).toHaveBeenCalledWith({ id: 19, parentId: null }));
    // перерисовка: AI больше не ребёнок Network — ушла на уровень строки
    await vi.waitFor(() => expect(document.querySelector('.bm-sub[data-sub="19"]')).toBeNull());
  });

  it("duopulse-332: «Создать раздел…» в меню подпапки — соседом ПОД ней (groupAdd с afterId), строка в той же папке", async () => {
    const groups = await openWithSub();
    bm.groupAdd.mockImplementation((p: { name: string; parentId: number | null }) => {
      const g = { id: 31, name: p.name, parentId: p.parentId, depth: 2, position: 11, sortBy: "manual", count: 0, isDefault: false };
      groups.push(g);
      return Promise.resolve(g);
    });
    pickMenu({ menu: "bmsub", act: "section", groupId: 19 });
    // родитель — папка подпапки (7), а не случайная открытая; afterId — сама подпапка
    await vi.waitFor(() =>
      expect(bm.groupAdd).toHaveBeenCalledWith({ name: "Новый раздел", parentId: 7, afterId: 19 }),
    );
    // новая строка отрисована под AI (по позиции) сразу с инлайн-правкой имени
    await vi.waitFor(() => expect(document.querySelector('.bm-sub[data-sub="31"]')).toBeTruthy());
    const order = [...document.querySelectorAll(".bm-sub")].map((el) => el.getAttribute("data-sub"));
    expect(order.slice(-2)).toEqual(["19", "31"]);
    expect(document.querySelector('.bm-sub[data-sub="31"] input')).toBeTruthy();
  });

  it("duopulse-332: действие меню исполняет только webview, открывший меню (caller)", async () => {
    await openWithSub();
    // событие приходит во все панели: чужая подпись (вылет) — тишина
    pickMenu({ menu: "bmsub", act: "section", groupId: 19, caller: "chrome-panel-sub" });
    pickMenu({ menu: "bmsub", act: "delete", groupId: 19, caller: "chrome-panel-sub" });
    pickMenu({ menu: "bmsub", act: "up", groupId: 19, caller: "chrome-panel-sub" });
    await new Promise((r) => setTimeout(r, 60));
    expect(bm.groupAdd).not.toHaveBeenCalled();
    expect(bm.groupRemove).not.toHaveBeenCalled();
    expect(bm.groupMove).not.toHaveBeenCalled();
    expect(document.querySelector('.bm-sub[data-sub="19"]')).toBeTruthy();
  });

  it("«Удалить папку» — groupRemove, строка подпапки уходит", async () => {
    const groups = await openWithSub();
    bm.groupRemove.mockImplementation((p: { id: number }) => {
      const at = groups.findIndex((x) => x.id === p.id);
      if (at >= 0) groups.splice(at, 1);
      return Promise.resolve();
    });
    pickMenu({ menu: "bmsub", act: "delete", groupId: 19 });
    await vi.waitFor(() => expect(bm.groupRemove).toHaveBeenCalledWith({ id: 19 }));
    await vi.waitFor(() => expect(document.querySelector('.bm-sub[data-sub="19"]')).toBeNull());
  });

  it("«Переименовать…» — инлайн-правка имени подпапки на её строке", async () => {
    await openWithSub();
    bm.groupRename.mockResolvedValue(undefined);
    pickMenu({ menu: "bmsub", act: "rename", groupId: 19 });
    const input = (await vi.waitFor(() =>
      document.querySelector<HTMLInputElement>('.bm-sub[data-sub="19"] input.bm-rename'),
    ))!;
    input.value = "ИИ";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(bm.groupRename).toHaveBeenCalledWith({ id: 19, name: "ИИ" }));
  });
});

describe("duopulse-273: закладка в папке — «Открыть в новой вкладке/новом окне»", () => {
  it("правый клик по строке — меню bmrow; opentab — вкладка и панель закрыта, openwin — ephemeral-окно с именем", async () => {
    const groups = [
      { id: 7, name: "Network", parentId: null, depth: 1, position: 1, sortBy: "manual", count: 1, isDefault: false },
    ];
    bm.groupList.mockImplementation(() => Promise.resolve({ groups }));
    bm.bookmarkList.mockResolvedValue({
      bookmarks: [{ url: "https://m.example/", title: "Документация", addedAt: 1 }],
      total: 1,
    });
    bm.favicon.mockResolvedValue({ icon: null });
    window.history.replaceState(null, "", "/?panel=bmfolder&group=7");
    document.getElementById("bmFolder")!.replaceChildren();
    openBmFolderPanel();
    await vi.waitFor(() =>
      expect(document.querySelector('.bm-row[data-url="https://m.example/"]')).toBeTruthy(),
    );

    // правый клик по строке закладки — нативное меню bmrow с адресом
    document.querySelector(".bm-row[data-url]")!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }),
    );
    expect(lastMenu()?.args.kind).toBe("bmrow");
    expect(lastMenu()?.args.payload).toMatchObject({
      url: "https://m.example/",
      canNest: true,
    });

    // «Открыть в новой вкладке» — вкладка с адресом закладки (как средний
    // клик), панель закрывается (ui_panel_close)
    tw.tabsOpen.mockResolvedValue(undefined);
    pickMenu({ menu: "bmrow", act: "opentab", url: "https://m.example/" });
    await vi.waitFor(() =>
      expect(tw.tabsOpen).toHaveBeenCalledWith({ url: "https://m.example/" }),
    );
    await vi.waitFor(() =>
      expect([...invokes].some((i) => i.cmd === "ui_panel_close")).toBe(true),
    );

    // «Открыть в новом окне» — ephemeral-окно с url и именем закладки
    // (пункт строит Core — здесь проверяем исполнение выбора панелью)
    tw.webappsEphemeral.mockResolvedValue(undefined);
    pickMenu({ menu: "bmrow", act: "openwin", url: "https://m.example/" });
    await vi.waitFor(() =>
      expect(tw.webappsEphemeral).toHaveBeenCalledWith({
        url: "https://m.example/",
        title: "Документация",
      }),
    );
  });
});


describe("duopulse-313: вылет подпапки по наведению (панель)", () => {
  type G = {
    id: number; name: string; parentId: number | null; depth: number;
    position: number; sortBy: string; count: number; isDefault: boolean;
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** Панель «music» (7): подпапки «Румыния» (19, 2 закладки + подпапка 3-го
   *  уровня «Manele» 30) и «Диско» (20, 1 закладка). */
  const openMusic = async (): Promise<G[]> => {
    const groups: G[] = [
      { id: 7, name: "music", parentId: null, depth: 1, position: 0, sortBy: "manual", count: 1, isDefault: false },
      { id: 19, name: "Румыния", parentId: 7, depth: 2, position: 0, sortBy: "manual", count: 2, isDefault: false },
      { id: 20, name: "Диско", parentId: 7, depth: 2, position: 1, sortBy: "manual", count: 1, isDefault: false },
      { id: 30, name: "Manele", parentId: 19, depth: 3, position: 0, sortBy: "manual", count: 1, isDefault: false },
    ];
    bm.groupList.mockImplementation(() => Promise.resolve({ groups }));
    bm.bookmarkList.mockImplementation((p: { groupId?: number | null }) => {
      const marks: Record<number, { url: string; title: string; addedAt: number }[]> = {
        7: [{ url: "https://m.example/", title: "Микс", addedAt: 1 }],
        19: [
          { url: "https://r1.example/", title: "Хит 1", addedAt: 1 },
          { url: "https://r2.example/", title: "Хит 2", addedAt: 2 },
        ],
        20: [{ url: "https://d1.example/", title: "Диско 1", addedAt: 1 }],
        30: [{ url: "https://n1.example/", title: "Manele 1", addedAt: 1 }],
      };
      const list = marks[p.groupId ?? 0] ?? [];
      return Promise.resolve({ bookmarks: list, total: list.length });
    });
    bm.favicon.mockResolvedValue({ icon: null });
    window.history.replaceState(null, "", "/?panel=bmfolder&group=7");
    document.getElementById("bmFolder")!.replaceChildren();
    openBmFolderPanel();
    await vi.waitFor(() => expect(document.querySelectorAll("#bmFolder .bm-sub").length).toBe(2));
    invokes.length = 0;
    return groups;
  };
  /** Курсор пришёл на строку панели (делегированный pointerover). */
  const over = (sel: string) =>
    document.querySelector<HTMLElement>(`#bmFolder ${sel}`)!.dispatchEvent(
      new MouseEvent("pointerover", { bubbles: true }),
    );
  const subShows = () => invokes.filter((i) => i.cmd === "ui_panel_sub_show");
  const subHides = () => invokes.filter((i) => i.cmd === "ui_panel_sub_hide");
  /** Доклад вылета (отдельный webview): курсор на нём / покинул его. */
  const flyReports = (over: boolean) =>
    menuCbs.filter((m) => m.event === "bm-sub-hover").forEach((m) => m.fire(over));

  it("250 мс на строке подпапки — ui_panel_sub_show (группа, верх строки, высота содержимого); 150 мс — ещё нет", async () => {
    await openMusic();
    over('.bm-sub[data-sub="19"]');
    await sleep(150);
    expect(subShows()).toHaveLength(0); // пролёт не раскрывает
    await vi.waitFor(() => expect(subShows()).toHaveLength(1), { timeout: 2000 });
    // высота — bmFolderPanelHeight без крошки: подпапка Manele + 2 закладки
    // + разделитель = 12 + 3·30 + 11 + 3; duopulse-331: в подпапке с 2
    // закладками внизу строка сортировки (+30 +11 + 2 зазора) = 159
    expect(subShows()[0]?.args).toEqual({ groupId: 19, rowTop: 0, height: 159 });
  });

  it("курсор ушёл в вылет (доклад bm-sub-hover) — вылет живёт; покинул его — закрылся; строка-закладка панели — закрылся", async () => {
    await openMusic();
    over('.bm-sub[data-sub="19"]');
    await vi.waitFor(() => expect(subShows()).toHaveLength(1), { timeout: 2000 });
    // панель — другой webview: её документ покинут, но вылет докладывает
    // «курсор на мне» — вылет держится
    document.dispatchEvent(new MouseEvent("pointerleave"));
    flyReports(true);
    await sleep(600); // больше HOVER_CLOSE_MS (350)
    expect(subHides()).toHaveLength(0);
    flyReports(false);
    await vi.waitFor(() => expect(subHides()).toHaveLength(1), { timeout: 2000 });

    over('.bm-sub[data-sub="20"]');
    await vi.waitFor(() => expect(subShows()).toHaveLength(2), { timeout: 2000 });
    expect(subShows()[1]?.args).toMatchObject({ groupId: 20 });
    over(".bm-row[data-url]");
    await vi.waitFor(() => expect(subHides()).toHaveLength(2), { timeout: 2000 });
  });

  it("клик по строке подпапки — как прежде спуск внутрь (крошка + содержимое), вылет погашен", async () => {
    await openMusic();
    over('.bm-sub[data-sub="19"]');
    await vi.waitFor(() => expect(subShows()).toHaveLength(1), { timeout: 2000 });
    document.querySelector<HTMLElement>('.bm-sub[data-sub="19"]')!.click();
    await vi.waitFor(() => expect(document.querySelector("#bmFolder .bm-back")).toBeTruthy());
    expect(
      document.querySelector('#bmFolder .bm-row[data-url="https://r1.example/"]'),
    ).toBeTruthy();
    expect(document.querySelector('#bmFolder .bm-sub[data-sub="30"]')).toBeTruthy();
    expect(bm.bookmarkList).toHaveBeenLastCalledWith({ query: null, groupId: 19, offset: 0, limit: 500 });
    expect(subHides()).toHaveLength(1);
  });

  it("перерисовка панели (history:changed) гасит открытый вылет", async () => {
    await openMusic();
    over('.bm-sub[data-sub="20"]');
    await vi.waitFor(() => expect(subShows()).toHaveLength(1), { timeout: 2000 });
    menuCbs.filter((m) => m.event === "history:changed").forEach((m) => m.fire({ applied: 0, removed: 0 }));
    await vi.waitFor(() => expect(subHides()).toHaveLength(1));
  });

  it("клик по подпапке ВНУТРИ вылета (bm-sub-enter) — спуск в основной панели двумя уровнями", async () => {
    await openMusic();
    menuCbs
      .filter((m) => m.event === "bm-sub-enter")
      .forEach((m) => m.fire({ groupId: 999, parentId: 7 })); // чужая — тишина
    expect(bm.bookmarkList).toHaveBeenLastCalledWith({ query: null, groupId: 7, offset: 0, limit: 500 });
    menuCbs
      .filter((m) => m.event === "bm-sub-enter")
      .forEach((m) => m.fire({ groupId: 30, parentId: 19 }));
    await vi.waitFor(() =>
      expect(
        document.querySelector('#bmFolder .bm-row[data-url="https://n1.example/"]'),
      ).toBeTruthy(),
    );
    // крошка ведёт на «Румынию» — панель стоит на два уровня глубже
    expect(document.querySelector("#bmFolder .bm-back .bm-label")?.textContent).toBe("Румыния");
    expect(bm.bookmarkList).toHaveBeenLastCalledWith({ query: null, groupId: 30, offset: 0, limit: 500 });
  });
});

describe("duopulse-313: режим вылета (?panel=bmsub) — та же панель рядом", () => {
  type G = {
    id: number; name: string; parentId: number | null; depth: number;
    position: number; sortBy: string; count: number; isDefault: boolean;
  };
  /** Свежий экземпляр модуля в режиме вылета: группа 19 — закладка и
   *  подпапка 3-го уровня «Manele» (30). */
  const openFly = async (group = 19) => {
    vi.resetModules();
    invokes.length = 0;
    emits.length = 0;
    menuCbs.length = 0;
    const groups: G[] = [
      { id: 7, name: "music", parentId: null, depth: 1, position: 0, sortBy: "manual", count: 1, isDefault: false },
      { id: 19, name: "Румыния", parentId: 7, depth: 2, position: 0, sortBy: "manual", count: 2, isDefault: false },
      { id: 30, name: "Manele", parentId: 19, depth: 3, position: 0, sortBy: "manual", count: 1, isDefault: false },
    ];
    bm.groupList.mockImplementation(() => Promise.resolve({ groups }));
    bm.bookmarkList.mockImplementation((p: { groupId?: number | null }) =>
      Promise.resolve({
        bookmarks: [
          p.groupId === 7
            ? { url: "https://m.example/", title: "Микс", addedAt: 1 }
            : { url: "https://r1.example/", title: "Хит 1", addedAt: 1 },
        ],
        total: 1,
      }),
    );
    bm.favicon.mockResolvedValue({ icon: null });
    if (!document.getElementById("bmSubFly")) {
      document.body.insertAdjacentHTML("beforeend", '<div id="bmSubFly"></div>');
    }
    document.getElementById("bmSubFly")!.replaceChildren();
    window.history.replaceState(null, "", `/?panel=bmsub&group=${group}`);
    const mod = await import("./bm-folder-panel");
    mod.openBmFolderPanel();
    await vi.waitFor(() =>
      expect(document.querySelectorAll("#bmSubFly .bm-row[data-url]").length).toBe(1),
    );
    return { mod, groups };
  };

  it("вылет рисует содержимое подпапки без крошки; на старте не докладывает «покинут»", async () => {
    await openFly();
    expect(document.querySelector('#bmSubFly .bm-row[data-url="https://r1.example/"]')).toBeTruthy();
    expect(document.querySelector('#bmSubFly .bm-sub[data-sub="30"]')).toBeTruthy(); // подпапка 3-го уровня
    expect(document.querySelector("#bmSubFly .bm-back")).toBeNull();
    // вылет рождается рядом со строкой панели (курсор не на нём): доклад
    // «покинут» на старте гасил бы наведённое меню прежде, чем курсор дойдёт
    expect(emits.filter((e) => e.event === "bm-sub-hover")).toHaveLength(0);
    expect(emits.filter((e) => e.event === "bm-folder-hover")).toHaveLength(0);
  });

  it("bm-sub-show с другой группой — вылет перерисован под неё", async () => {
    await openFly();
    menuCbs.filter((m) => m.event === "bm-sub-show").forEach((m) => m.fire({ groupId: 7, side: "right" }));
    await vi.waitFor(() =>
      expect(document.querySelector('#bmSubFly .bm-row[data-url="https://m.example/"]')).toBeTruthy(),
    );
    expect(document.querySelector('#bmSubFly .bm-row[data-url="https://r1.example/"]')).toBeNull();
  });

  it("доклад наведения вылета — bm-folder-hover (строке) и bm-sub-hover (панели) вместе", async () => {
    await openFly();
    // экземпляры модуля прошлых тестов делят document (их слушатели молчат
    // по делу) — смотрим ПОСЛЕДНИЙ доклад каждого события
    const last = (name: string) => {
      const payloads = emits.filter((e) => e.event === name).map((e) => e.payload);
      return payloads[payloads.length - 1];
    };
    document.dispatchEvent(new MouseEvent("pointerenter"));
    expect(last("bm-folder-hover")).toBe(true);
    expect(last("bm-sub-hover")).toBe(true);
    document.dispatchEvent(new MouseEvent("pointerleave"));
    expect(last("bm-folder-hover")).toBe(false);
    expect(last("bm-sub-hover")).toBe(false);
  });

  it("клик по закладке вылета — переход и закрытие всей панели", async () => {
    await openFly();
    nv.navNavigate.mockResolvedValue(undefined);
    document.querySelector<HTMLElement>('#bmSubFly .bm-row[data-url="https://r1.example/"]')!.click();
    await vi.waitFor(() => expect(nv.navNavigate).toHaveBeenCalledWith({ url: "https://r1.example/" }));
    await vi.waitFor(() =>
      expect([...invokes].some((i) => i.cmd === "ui_panel_close")).toBe(true),
    );
  });

  it("клик по подпапке внутри вылета — событие bm-sub-enter (спуск делает основная панель)", async () => {
    await openFly();
    document.querySelector<HTMLElement>('#bmSubFly .bm-sub[data-sub="30"]')!.click();
    expect(emits.filter((e) => e.event === "bm-sub-enter").map((e) => e.payload)).toEqual([
      { groupId: 30, parentId: 19 },
    ]);
    // сама панель со своего места не ушла
    expect(document.querySelector('#bmSubFly .bm-row[data-url="https://r1.example/"]')).toBeTruthy();
  });
});


describe("duopulse-331: сортировка закладок в панели папки", () => {
  type G = {
    id: number; name: string; parentId: number | null; depth: number;
    position: number; sortBy: string; count: number; isDefault: boolean;
  };
  type Mark = { url: string; title: string; addedAt: number };
  const marks: Mark[] = [
    { url: "https://c.example/", title: "Вега", addedAt: 3 },
    { url: "https://a.example/", title: "Альфа", addedAt: 1 },
    { url: "https://b.example/", title: "Бета", addedAt: 2 },
  ];
  const rowsNow = () =>
    [...document.querySelectorAll<HTMLElement>("#bmFolder .bm-row[data-url]")].map((r) => r.dataset.url);

  /** Свежий экземпляр модуля (слушатели панели — на живом #bmFolder): папка
   *  «Музыка» (7) с marks и режимом сортировки sortBy. */
  const openFolder = async (list: Mark[], sortBy = "manual") => {
    vi.resetModules();
    invokes.length = 0;
    menuCbs.length = 0;
    const groups: G[] = [
      { id: 7, name: "Музыка", parentId: null, depth: 1, position: 0, sortBy, count: list.length, isDefault: false },
    ];
    bm.groupList.mockImplementation(() => Promise.resolve({ groups }));
    bm.bookmarkList.mockResolvedValue({ bookmarks: list, total: list.length });
    bm.favicon.mockResolvedValue({ icon: null });
    bm.groupSetSort.mockResolvedValue(undefined);
    bm.groupAdd.mockReset();
    document.body.innerHTML = '<div id="bmFolder"></div>';
    window.history.replaceState(null, "", "/?panel=bmfolder&group=7");
    const mod = await import("./bm-folder-panel");
    mod.openBmFolderPanel();
    await vi.waitFor(() => expect(rowsNow().length).toBe(list.length));
    return { mod, groups };
  };

  it("bmSortLabel: пять режимов различимы, неизвестный — как ручной", async () => {
    const { mod } = await openFolder(marks);
    expect(mod.bmSortLabel("мусор")).toBe(mod.bmSortLabel("manual"));
    expect(mod.bmSortLabel(undefined)).toBe(mod.bmSortLabel("manual"));
    expect(new Set(["manual", "title", "title_desc", "added", "added_asc"].map(mod.bmSortLabel)).size).toBe(5);
  });

  it("в папке с ≥2 закладками внизу — разделитель и строка сортировки с текущим режимом; клик — меню bmsort", async () => {
    const { mod } = await openFolder(marks, "title");
    const el = document.getElementById("bmFolder")!;
    const row = el.querySelector<HTMLElement>(".bm-sort");
    expect(row).toBeTruthy();
    expect(el.lastElementChild).toBe(row); // строка — последняя
    expect(el.children[el.children.length - 2].className).toBe("bm-sep"); // перед ней разделитель
    expect(row!.dataset.sortBy).toBe("title");
    expect(row!.querySelector(".bm-label")?.textContent).toBe(mod.bmSortLabel("title"));
    // bookmark-строки не пострадали
    expect(rowsNow()).toHaveLength(3);
    invokes.length = 0;
    row!.click();
    const m = [...invokes].reverse().find((i) => i.cmd === "ui_menu_open");
    expect(m?.args).toMatchObject({ kind: "bmsort", payload: { groupId: 7, sortBy: "title" } });
    // меню — не переход и не закрытие панели
    expect(invokes.some((i) => i.cmd === "ui_panel_close")).toBe(false);
  });

  it("одной закладке и пустой папке строка сортировки не нужна", async () => {
    await openFolder([{ url: "https://a.example/", title: "Альфа", addedAt: 1 }]);
    expect(document.querySelector("#bmFolder .bm-sort")).toBeNull();
    await openFolder([]);
    expect(document.querySelector("#bmFolder .bm-row.bm-empty")).toBeTruthy();
    expect(document.querySelector("#bmFolder .bm-sort")).toBeNull();
  });

  it("выбор режима (menu-action bmsection/sort) — group_set_sort и список в новом порядке; «Создать раздел…» не срабатывает", async () => {
    const { groups } = await openFolder(marks, "manual");
    expect(rowsNow()).toEqual(["https://c.example/", "https://a.example/", "https://b.example/"]);
    expect(document.querySelector<HTMLElement>("#bmFolder .bm-sort")!.dataset.sortBy).toBe("manual");
    // Core меняет sort_by — следующий group_list отдаёт его же, список — по алфавиту
    bm.groupSetSort.mockImplementation(() => {
      groups[0].sortBy = "title";
      bm.bookmarkList.mockResolvedValue({ bookmarks: [marks[1], marks[2], marks[0]], total: 3 });
      return Promise.resolve(undefined);
    });
    pickMenu({ menu: "bmsection", act: "sort", groupId: 7, sortBy: "title" });
    await vi.waitFor(() => expect(bm.groupSetSort).toHaveBeenCalledWith({ id: 7, sortBy: "title" }));
    await vi.waitFor(() =>
      expect(rowsNow()).toEqual(["https://a.example/", "https://b.example/", "https://c.example/"]),
    );
    expect(document.querySelector<HTMLElement>("#bmFolder .bm-sort")!.dataset.sortBy).toBe("title");
    expect(bm.groupAdd).not.toHaveBeenCalled(); // действие сортировки не ушло в ветку section
    // обратный алфавит — тот же путь
    bm.groupSetSort.mockImplementation(() => {
      groups[0].sortBy = "title_desc";
      bm.bookmarkList.mockResolvedValue({ bookmarks: [marks[0], marks[2], marks[1]], total: 3 });
      return Promise.resolve(undefined);
    });
    pickMenu({ menu: "bmsection", act: "sort", groupId: 7, sortBy: "title_desc" });
    await vi.waitFor(() => expect(bm.groupSetSort).toHaveBeenCalledWith({ id: 7, sortBy: "title_desc" }));
    await vi.waitFor(() =>
      expect(rowsNow()).toEqual(["https://c.example/", "https://b.example/", "https://a.example/"]),
    );
  });

  it("провал group_set_sort виден в консоли, панель перечитана, режим прежний", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await openFolder(marks, "manual");
    bm.groupSetSort.mockRejectedValue(new Error("группа 7 не найдена"));
    pickMenu({ menu: "bmsection", act: "sort", groupId: 7, sortBy: "title" });
    await vi.waitFor(() => expect(bm.groupSetSort).toHaveBeenCalledWith({ id: 7, sortBy: "title" }));
    await vi.waitFor(() => expect(errSpy).toHaveBeenCalled());
    expect(rowsNow()).toHaveLength(3);
    expect(document.querySelector<HTMLElement>("#bmFolder .bm-sort")!.dataset.sortBy).toBe("manual");
    errSpy.mockRestore();
  });

  it("мусорное действие сортировки (без группы) ничего не пишет", async () => {
    await openFolder(marks, "manual");
    bm.groupSetSort.mockClear();
    pickMenu({ menu: "bmsection", act: "sort", sortBy: "title" });
    pickMenu({ menu: "bmsection", act: "sort", groupId: -1, sortBy: "title" });
    expect(bm.groupSetSort).not.toHaveBeenCalled();
    expect(bm.groupAdd).not.toHaveBeenCalled();
  });

  it("правый клик по пустому месту — меню bmsection несёт группу и режим (подменю «Сортировка»); по строке сортировки — bmsort", async () => {
    await openFolder(marks, "added");
    const el = document.getElementById("bmFolder")!;
    el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    expect(lastMenu()?.args).toMatchObject({ kind: "bmsection", payload: { groupId: 7, sortBy: "added" } });
    invokes.length = 0;
    el.querySelector<HTMLElement>(".bm-sort")!.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 9, clientY: 9 }),
    );
    expect(lastMenu()?.args).toMatchObject({ kind: "bmsort", payload: { groupId: 7, sortBy: "added" } });
  });

  it("вылет подпапки (?panel=bmsub) — та же строка сортировки, меню bmsort группы вылета", async () => {
    vi.resetModules();
    invokes.length = 0;
    menuCbs.length = 0;
    const groups: G[] = [
      { id: 7, name: "Румыния", parentId: 1, depth: 2, position: 0, sortBy: "added_asc", count: 2, isDefault: false },
    ];
    bm.groupList.mockImplementation(() => Promise.resolve({ groups }));
    bm.bookmarkList.mockResolvedValue({ bookmarks: marks.slice(0, 2), total: 2 });
    bm.favicon.mockResolvedValue({ icon: null });
    bm.groupSetSort.mockResolvedValue(undefined);
    document.body.innerHTML = '<div id="bmSubFly"></div>';
    window.history.replaceState(null, "", "/?panel=bmsub&group=7");
    const mod = await import("./bm-folder-panel");
    mod.openBmFolderPanel();
    await vi.waitFor(() =>
      expect(document.querySelectorAll("#bmSubFly .bm-row[data-url]").length).toBe(2),
    );
    const row = document.querySelector<HTMLElement>("#bmSubFly .bm-sort");
    expect(row).toBeTruthy();
    expect(row!.dataset.sortBy).toBe("added_asc");
    row!.click();
    expect(lastMenu()?.args).toMatchObject({ kind: "bmsort", payload: { groupId: 7, sortBy: "added_asc" } });
  });
});

// @vitest-environment happy-dom
// DuoPulse — панель звёздочки «Добавить в избранное» (карточка duopulse-328):
// чистый рендер дерева групп — порядок, отступ по глубине, направляющие,
// пометка раздела по умолчанию, шапка страницы (та же геометрия, что у
// мобильного шита duopulse-309).
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: () => Promise.resolve(undefined),
}));
vi.mock("@tauri-apps/api/event", () => ({
  emitTo: () => Promise.resolve(),
  listen: () => Promise.resolve(() => {}),
}));

import type { BookmarkGroupInfo } from "../bridge/gen/types";
import { renderStarPanel, starShortUrl, STAR_TREE_STEP, starTreeMarks } from "./star-panel";

const g = (
  id: number,
  name: string,
  depth: number,
  parentId: number | null,
  over: Partial<BookmarkGroupInfo> = {},
): BookmarkGroupInfo => ({
  id,
  name,
  depth,
  parentId,
  isDefault: false,
  position: id,
  count: 0,
  sortBy: "manual",
  ...over,
});

/** Дерево: Избранное (по умолчанию), Личное, Медиа › {Клипы › Трейлеры, Музыка}, Работа › Проекты. */
const fav = g(1, "Избранное", 1, null, { isDefault: true, position: 0 });
const personal = g(2, "Личное", 1, null);
const media = g(3, "Медиа", 1, null);
const clips = g(4, "Клипы", 2, 3);
const trailers = g(5, "Трейлеры", 3, 4);
const music = g(6, "Музыка", 2, 3);
const work = g(7, "Работа", 1, null);
const projects = g(8, "Проекты", 2, 7);
const TREE = [fav, personal, media, clips, trailers, music, work, projects];
const ORDER = ["Избранное", "Личное", "Медиа", "Клипы", "Трейлеры", "Музыка", "Работа", "Проекты"];

/** Хост — та же разметка, что #starPanel в index.html. */
const host = (): HTMLElement => {
  const el = document.createElement("div");
  el.innerHTML = `
    <div class="star-panel-head">
      <div class="star-panel-page" id="starPanelPage"></div>
      <div class="star-panel-url" id="starPanelUrl"></div>
    </div>
    <div class="star-panel-list" id="starPanelList"></div>`;
  document.body.replaceChildren(el);
  return el;
};
const rows = (el: HTMLElement): HTMLButtonElement[] => [
  ...el.querySelectorAll<HTMLButtonElement>("#starPanelList .star-panel-row"),
];
const nameText = (b: Element): string => {
  const name = b.querySelector(".star-panel-name")!;
  return ((name.firstChild ?? name).textContent ?? "").trim();
};
const guides = (b: Element): string[] =>
  [...b.querySelectorAll(".star-tree > i")].map((i) => i.className || "|");

describe("панель звёздочки (duopulse-328)", () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });

  it("строки — в порядке дерева: корни по позиции, подгруппы следом за родителем", () => {
    const el = host();
    // Core может отдать список в любом порядке
    const shuffled = [work, trailers, fav, music, personal, projects, clips, media];
    renderStarPanel(el, { page: { title: "T", url: "https://a.example/" }, groups: shuffled });
    expect(rows(el).map(nameText)).toEqual(ORDER);
    expect(rows(el).map((b) => b.dataset.groupId)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"]);
  });

  it("отступ — по глубине: data-depth и --d каждой строки", () => {
    const el = host();
    renderStarPanel(el, { page: { title: "T", url: "https://a.example/" }, groups: TREE });
    expect(rows(el).map((b) => b.dataset.depth)).toEqual(["1", "1", "1", "2", "3", "2", "1", "2"]);
    expect(rows(el).map((b) => b.style.getPropertyValue("--d").trim())).toEqual(
      rows(el).map((b) => b.dataset.depth),
    );
  });

  it("направляющие: «├» у подгруппы, у которой есть сёстры ниже, «└» — у последней; вертикаль предка тянется через внука", () => {
    const el = host();
    renderStarPanel(el, { page: { title: "T", url: "https://a.example/" }, groups: TREE });
    // корень — направляющих нет; Клипы: ещё есть Музыка («t»); Музыка и Проекты — последние («e»)
    expect(rows(el).map(guides)).toEqual([
      [],
      [],
      [],
      ["t"],
      ["|", "e"],
      ["e"],
      [],
      ["e"],
    ]);
    const trailerLines = [...rows(el)[4].querySelectorAll<HTMLElement>(".star-tree > i")];
    const musicLines = [...rows(el)[5].querySelectorAll<HTMLElement>(".star-tree > i")];
    // линии Трейлеров: под Медиа (её дети продолжаются — Музыка ниже) и под Клипами
    expect(trailerLines[0].style.left).toBe("7px");
    expect(trailerLines[1].style.left).toBe(`${STAR_TREE_STEP + 7}px`);
    expect(musicLines[0].style.left).toBe("7px");
    // сами направляющие — не текст строки (aria-hidden), имя чистое, без префиксов
    expect(rows(el)[4].querySelector(".star-tree")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("starTreeMarks: пустой уголок «└», когда подгруппа — единственный ребёнок", () => {
    const mark = starTreeMarks([media, clips], 1);
    expect([...mark.querySelectorAll("i")].map((i) => i.className)).toEqual(["e"]);
    // корень — без направляющих
    expect(starTreeMarks([media], 0).childElementCount).toBe(0);
  });

  it("раздел по умолчанию: data-default, пометка «(по умолчанию)» отдельным span, aria-label — путь с пометкой", () => {
    const el = host();
    renderStarPanel(el, { page: { title: "T", url: "https://a.example/" }, groups: TREE });
    const [b] = rows(el);
    expect(b.hasAttribute("data-default")).toBe(true);
    expect(nameText(b)).toBe("Избранное");
    expect(b.querySelector(".star-panel-badge")?.textContent).toBe(" (по умолчанию)");
    expect(b.getAttribute("aria-label")).toBe("Избранное (по умолчанию)");
    expect(b.getAttribute("title")).toBe("Избранное");
    // у остальных пометки и флага нет
    for (const other of rows(el).slice(1)) {
      expect(other.hasAttribute("data-default")).toBe(false);
      expect(other.querySelector(".star-panel-badge")).toBeNull();
    }
  });

  it("подгруппа: подсказка и aria-label — путь «Родитель › Ребёнок», внука — полный путь", () => {
    const el = host();
    renderStarPanel(el, { page: { title: "T", url: "https://a.example/" }, groups: TREE });
    const byName = Object.fromEntries(rows(el).map((b) => [nameText(b), b]));
    expect(byName["Музыка"].getAttribute("title")).toBe("Медиа › Музыка");
    expect(byName["Музыка"].getAttribute("aria-label")).toBe("Медиа › Музыка");
    expect(byName["Трейлеры"].getAttribute("title")).toBe("Медиа › Клипы › Трейлеры");
    expect(byName["Личное"].getAttribute("title")).toBe("Личное");
  });

  it("шапка: заголовок и адрес страницы; пустой заголовок — адрес; длинный адрес — с многоточием", () => {
    const el = host();
    const long = `https://example.com/${"path/".repeat(40)}end`;
    renderStarPanel(el, { page: { title: "Мой заголовок", url: long }, groups: TREE });
    expect(el.querySelector("#starPanelPage")?.textContent).toBe("Мой заголовок");
    expect(el.querySelector("#starPanelUrl")?.textContent).toBe(starShortUrl(long));
    expect(el.querySelector("#starPanelUrl")?.getAttribute("title")).toBe(long);
    renderStarPanel(el, { page: { title: "", url: "https://example.com/" }, groups: TREE });
    expect(el.querySelector("#starPanelPage")?.textContent).toBe("https://example.com/");
  });

  it("повторный рендер не удваивает строки", () => {
    const el = host();
    renderStarPanel(el, { page: { title: "T", url: "https://a.example/" }, groups: TREE });
    renderStarPanel(el, { page: { title: "T", url: "https://a.example/" }, groups: TREE });
    expect(rows(el)).toHaveLength(8);
  });

  it("starShortUrl: короткий адрес целиком, длинный — многоточие посередине, хвост сохранён", () => {
    expect(starShortUrl("https://example.com/a")).toBe("https://example.com/a");
    const short = starShortUrl(`https://example.com/${"x".repeat(200)}/end`);
    expect(short).toContain("…");
    expect(short.startsWith("https://example.com/")).toBe(true);
    expect(short.endsWith("/end")).toBe(true);
    expect(Array.from(short).length).toBeLessThanOrEqual(72);
  });
});

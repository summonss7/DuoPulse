// DuoPulse — звёздочка избранного в навбаре (карточка duopulse-057, п.5
// первого запуска: «не нашёл как добавить страницу в избранное»; группы —
// карточка duopulse-058). Кнопка справа от адресной строки: состояние
// закладки активной вкладки (history.bookmark_list, до 500 — как страница
// управления). Клик по незакладённой странице открывает панель выбора
// папки (дерево групп + «Новая группа…»; null-группа — «Избранное»);
// клик по закладённой — убирает закладку. Видна только на внешних
// http/https-страницах (внутренние duopulse:// в избранное не идут);
// Ctrl+D в UI дублирует добавление в группу по умолчанию — в контентной
// вкладке ту же команду ловит content/chrome-hotkeys.js и Core делает тот
// же toggle (tabs.updated после него обновит кнопку: chrome.ts подписывает
// setActivePage на смену вкладок).
// Карточка duopulse-086: HTML-меню под навбаром уходило под страницу
// (контентные webview рисуются поверх UI) — с 086 выбор был нативным popup
// muda. Карточка duopulse-328 (пожелание «выбор папок не красиво
// отображается, сложно понять, что к чему относится — сделай как в
// мобильной версии»): выбор — child-webview панель хрома ?panel=star с
// деревом групп (src/chrome/star-panel.ts); клик по звёздочке — тумблер
// панели, выбор строки возвращается тем же событием «menu-action».
import { bridge } from "../bridge";
import type { TabInfo } from "../bridge";
import { t } from "../i18n";
import { onOverlayMenuAction } from "./overlay-menu";
import { refreshBmBar } from "./bmbar";
import { anchorPanel, closePanel, currentPanel, openPanel } from "./panel-window";
import { renderStarPanel } from "./star-panel";

const err = (e: unknown): void => console.error("star:", e);
const btn = document.getElementById("starBtn") as HTMLButtonElement;

/** Канонический URL активной вкладки (пустой — страница не из избранных). */
let url = "";
/** Заголовок для новой закладки (document.title вкладки из снапшота). */
let title = "";
let starred = false;

function render(): void {
  btn.dataset.on = String(starred);
  btn.setAttribute("aria-pressed", String(starred));
  btn.title = starred
    ? t("Убрать из избранного (Ctrl+D)")
    : t("Добавить в избранное — выбор группы (Ctrl+D — в «Избранное»)")
}

/** Свежее состояние закладок из Core (после открытия/смены страницы и тумбла). */
async function refreshState(): Promise<void> {
  if (!url) return;
  try {
    const { bookmarks } = await bridge.history.bookmarkList({
      query: null,
      offset: 0,
      limit: 500,
    });
    starred = bookmarks.some((b) => b.url === url);
    render();
  } catch (e) {
    err(e);
  }
}

/** Добавить закладку в группу (действие из панели выбора). target —
 *  страница, для которой панель открывалась: по умолчанию активная. */
async function addTo(groupId: number | null, target: string = url, targetTitle: string = title): Promise<void> {
  if (!target) return;
  try {
    await bridge.history.bookmarkAdd({ url: target, title: targetTitle, groupId });
    await refreshState();
    void refreshBmBar(); // строка закладок (duopulse-143): чип появился сразу
  } catch (e) {
    err(e);
  }
}

/** Панель выбора папки (карточка duopulse-328; группа по умолчанию —
 *  первой, с пометкой; «Новая группа…» с вводом имени — в панели). Панель —
 *  child-webview хрома (duopulse-090) с деревом групп, как шит мобильной
 *  ветки (duopulse-309). Хост наполняется здесь, в UI-webview, только для
 *  замера высоты — панель дорисует то же самое у себя по ?url=/?title=
 *  (star-panel.ts). Повторный клик по звёздочке — закрыть (тумблер, как у
 *  прочих кнопок-панелей: chrome.ts не гасит панель по mousedown на ней). */
async function openMenu(): Promise<void> {
  if (currentPanel() === "star") {
    closePanel();
    return;
  }
  try {
    const { groups } = await bridge.history.groupList();
    const host = document.getElementById("starPanel");
    if (host) renderStarPanel(host, { page: { title, url }, groups });
    const rect = anchorPanel("star", btn);
    openPanel(
      "star",
      rect.x,
      rect.y,
      rect.w,
      rect.h,
      true,
      `&url=${encodeURIComponent(url)}&title=${encodeURIComponent(title)}`,
    );
  } catch (e) {
    err(e);
  }
}

async function toggle(): Promise<void> {
  if (!url) return;
  try {
    if (starred) {
      await bridge.history.bookmarkRemove({ url });
      await refreshState();
      void refreshBmBar(); // строка закладок: чип исчез сразу
    } else {
      await openMenu();
    }
  } catch (e) {
    err(e);
  }
}

// выбор из панели: строка группы — добавить закладку. Событие то же, что
// приносило нативное меню (карточка 086), но с адресом страницы, для
// которой панель открывалась: вкладка могла смениться, пока панель была
// открыта (клик по другой вкладке панель закрывает, клавиатурное
// переключение — нет).
onOverlayMenuAction((a) => {
  if (a.menu !== "star" || typeof a.groupId !== "number") return;
  const target = typeof a.url === "string" && a.url ? a.url : url;
  void addTo(a.groupId, target, typeof a.title === "string" ? a.title : title);
});

/** Смена активной вкладки/её URL (подписка chrome.ts на tabs.updated; событие
 *  приходит и после SPA-навигации — карточка 057, и после Ctrl+D из контента:
 *  Core эмитит tabs.updated по toggle_bookmark_active). */
export function setActivePage(tab: TabInfo | undefined): void {
  const external = !!tab && /^https?:/i.test(tab.url);
  const next = external ? (tab as TabInfo).url : "";
  // меню закрывается только при реальной смене страницы: tabs.updated
  // приходит и по ходу загрузки той же вкладки (loading/title) —
  // оверлей не должен мигнуть закрытием (карточка duopulse-086)
  url = next;
  title = tab?.title ?? "";
  starred = false;
  btn.hidden = !external;
  render();
  if (external) void refreshState();
}

/** Инициализация: клик, Ctrl+D (фокус в UI); закрытие панели — в ней самой. */
export function initStar(): void {
  btn.addEventListener("click", () => void toggle());
  window.addEventListener(
    "keydown",
    (e) => {
      if (!e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || e.repeat) return;
      if (e.key !== "d" && e.key !== "D") return;
      e.preventDefault();
      if (!url) return;
      // Ctrl+D — без меню: добавить в «Избранное» / убрать
      const call = starred
        ? bridge.history.bookmarkRemove({ url })
        : bridge.history.bookmarkAdd({ url, title, groupId: null });
      void call.then(refreshState).then(refreshBmBar).catch(err);
    },
    true
  );
}

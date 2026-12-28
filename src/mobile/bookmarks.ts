// DuoPulse — закладки мобильной ветки (карточка duopulse-104): группы-чипы,
// список, звёздочка в шапке плеера и перекладывание закладки пальцем между
// группами (long-press → тяга → чип группы). duopulse-193: экран открывается
// не только со стартового экрана, но и пунктом «Закладки» меню «⋮» — поверх
// открытого видео («назад» возвращает к видео, не к старту). Данные — те же команды
// history.*, что на десктопе (lib.rs регистрирует подмножество для мобильной
// либы), клиент bridge переиспользуется как есть. Модель — как на десктопе
// (099): закладка может состоять в нескольких группах; из вида конкретной
// группы тяга на чип — перенос (убрать из текущей + добавить в целевую),
// из «Все» — добавление в целевую (остальные членства не трогаем).
// duopulse-219: строка закладок ПОД адресом (паритет десктопной bmbar,
// пожелание «переходить по закладкам прямо оттуда») — по умолчанию включена,
// переключатель в меню «⋮»; и сортировка списка закладок (алфавит/обратно/
// по дате) — кнопка «⇅» в шапке экрана.
// duopulse-235: значки закладок — фавикон сайта из Core (history.favicon, как
// на десктопе) поверх бейджа-буквы: в чипах строки и строках списка (список
// раньше был вовсе без значков — «не понять, куда нажимать»).
// duopulse-267 (жалоба «не могу переименовать название закладки в избранном,
// перетягивание тоже не работает»): переименование закладки и группы — нижний
// лист с явными «Сохранить»/«Отмена» (прежний инлайн-инпут терял правку по
// blur — тап мимо поля отбрасывал введённое, а кнопки «Готово» клавиатуры
// пользователь может не нажать; [hidden] строки не прятал кнопку открытия —
// display:flex перебивал UA-правило, поле втискивалось рядом, вид ломался);
// папки-группы — строками над списком: видимый крупный цель тяги («закладку
// в папку») и навигация тапом; экран под user-select:none — нативный long-press
// WebView по тексту строки не запускает выделение, которое отбирает жест у
// тяги (pointercancel) на живом устройстве.

import { bridge } from "../bridge";
import type { BookmarkGroupInfo, HistoryBookmark } from "../bridge";
import { MAX_GROUP_DEPTH, groupPath, groupTreeOrder } from "../chrome/groups-tree";
import { applyFavicon, badgeHue, badgeHost, badgeLetter, bmBarModel, faviconCached, warmFavicon } from "../chrome/bmbar";
import { t } from "../i18n";

/** Значок закладки (duopulse-235): бейдж-буква цветом домена, поверх —
 *  фавикон сайта (applyFavicon: Core разбирает `<link rel=icon>` страницы);
 *  иконка загрузилась — буква гаснет, иконки нет — остаётся буква. */
function bmBadge(cls: string, url: string, label: string): HTMLElement {
  const host = badgeHost(url);
  const hue = badgeHue(host || url);
  const ico = document.createElement("i");
  ico.className = cls;
  ico.textContent = badgeLetter(label, host);
  ico.style.background = `linear-gradient(145deg, hsl(${hue} 46% 46%), hsl(${hue} 46% 33%))`;
  applyFavicon(ico, url);
  return ico;
}

/** Что выбрал пользователь в ряду чипов: «Все» или конкретная группа. */
export type GroupSel = "all" | number;

/** План перекладывания (чистая функция — семантика 099, тестируется):
 *  view — текущий вид списка, target — чип-группа, onTarget — закладка уже
 *  состоит в целевой группе. Убрать из текущей — только при переносе из вида
 *  группы; добавить — если в целевой ещё нет. null — шаг не нужен. */
export function planGroupDrop(
  view: GroupSel,
  target: number,
  onTarget: boolean,
): { removeFrom: number | null; addTo: number | null } {
  if (view === target) return { removeFrom: null, addTo: null }; // вид = цель: ничего
  return {
    removeFrom: typeof view === "number" ? view : null,
    addTo: onTarget ? null : target,
  };
}

/** Подпись строки закладки: хост ссылки («www.youtube.com»). */
export function hostLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Чип — валидная цель тяги: группа (число), не текущий вид списка. */
export function dropTargetOf(chip: HTMLElement): number | null {
  const d = chip.dataset.drop;
  if (!d) return null;
  const id = Number(d);
  return Number.isFinite(id) && d !== "" ? id : null;
}

/** Папки-строки для списка (duopulse-267, чистая — тестируется): в «Все» —
 *  все группы дерева, в виде группы — её поддерво (сама группа не входит:
 *  тянуть «в себя» нельзя, путь наружу — чипы/кнопка закрытия). Порядок —
 *  groupTreeOrder исходного списка; битые parentId уже обработаны там. */
export function folderRowsForView(
  groups: BookmarkGroupInfo[],
  sel: GroupSel,
): BookmarkGroupInfo[] {
  const ordered = groupTreeOrder(groups);
  if (sel === "all") return ordered;
  const ids = new Set<number>();
  const addKids = (id: number): void => {
    for (const g of groups) {
      if (g.parentId === id && !ids.has(g.id)) {
        ids.add(g.id);
        addKids(g.id);
      }
    }
  };
  addKids(sel);
  return ordered.filter((g) => ids.has(g.id));
}

/** Пункт строки закладок для шапки web-оверлея (duopulse-290, жалоба
 *  «зашёл на страницу — нет меню закладок сверху, только при старте»): чип с
 *  url либо папка с id группы. duopulse-294 (жалоба «меню закладок на
 *  страницах не такое, как на старте — сделай одинаковым»): чип несёт и вид
 *  значка старта — букву, цвет и фавикон (нативные чипы Kotlin рисуют тем же). */
export interface BmBarItem {
  label: string;
  url?: string;
  group?: number;
  /** Закладка без названия — чип-значок без подписи (как .m-bmbar-icon старта). */
  iconOnly?: boolean;
  /** Цвет бейджа-буквы (hue, как bmBadge старта). */
  hue?: number;
  /** Буква бейджа. */
  letter?: string;
  /** Фавикон сайта (data-URL из кэша сеанса) — есть в кэше, иначе бейдж-буква. */
  fav?: string;
}

/** Чистая: модель строки → пункты шапки оверлея (чипы, затем папки — тот же
 *  порядок, что рисует renderBar старта); закладка без названия — чип-значок
 *  (подпись хостом — только для подсказки/поиска). Модели нет/строка
 *  выключена — пусто. */
export function bmBarItems(
  model: { chips: { url: string; title: string }[]; folders: { id: number; name: string }[] } | null,
  enabled: boolean,
): BmBarItem[] {
  if (!enabled || !model) return [];
  return [
    ...model.chips.map((c) => {
      const host = badgeHost(c.url);
      const title = c.title.trim();
      const fav = faviconCached(c.url);
      const item: BmBarItem = { label: title || hostLabel(c.url), url: c.url };
      if (!title) item.iconOnly = true;
      if (!fav) {
        item.hue = badgeHue(host || c.url);
        item.letter = badgeLetter(title, host);
      } else {
        item.fav = fav;
      }
      return item;
    }),
    ...model.folders.map((f) => ({ label: f.name, group: f.id })),
  ];
}

/** Задержка long-press до старта тяги, мс (как перетаскивание на рабочем
 *  столе Android; короче — конфликт со скроллом списка). */
export const LONG_PRESS_MS = 350;

// ── duopulse-219: сортировка списка и строка под адресом ───────────────────

/** Режим сортировки экрана закладок: manual — как загружено (позиции группы
 *  / свежие первыми в «Все»), остальные — пересортируют показ; режим живёт
 *  в localStorage (настройка вида, не данных). */
export type BmSortMode = "manual" | "title" | "title_desc" | "added" | "added_asc";

/** Ключ localStorage строки под адресом: "off" — скрыта (по умолчанию вкл). */
const BMBAR_PREF = "duopulse.mobile.bmbar";
/** Ключ localStorage режима сортировки экрана закладок. */
const BMSORT_PREF = "duopulse.mobile.bmsort";

/** Строка закладок под адресом включена (чистая, тестится): по умолчанию —
 *  да (пожелание Артёма), «off» в localStorage её прячет. */
export function bmBarEnabled(get: (k: string) => string | null = (k) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}): boolean {
  return get(BMBAR_PREF) !== "off";
}

/** Прочитать сохранённый режим сортировки (чистая, тестится): мусор — manual. */
export function bmSortModeOf(get: (k: string) => string | null = (k) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}): BmSortMode {
  const v = get(BMSORT_PREF);
  return v === "title" || v === "title_desc" || v === "added" || v === "added_asc" ? v : "manual";
}

/** Пересортировать список для показа (чистая, тестится): manual — копия как
 *  загружено; алфавит — localeCompare base (как COLLATE NOCASE ядра),
 *  тайбрейк url; даты — новые/старые первыми. Исходный массив не трогаем. */
export function sortBookmarksView(list: HistoryBookmark[], mode: BmSortMode): HistoryBookmark[] {
  const out = list.slice();
  const byUrl = (a: HistoryBookmark, b: HistoryBookmark): number =>
    a.url < b.url ? -1 : a.url > b.url ? 1 : 0;
  const byTitle = (a: HistoryBookmark, b: HistoryBookmark): number =>
    a.title.trim().localeCompare(b.title.trim(), undefined, { sensitivity: "base" }) || byUrl(a, b);
  if (mode === "title") out.sort(byTitle);
  else if (mode === "title_desc") out.sort((a, b) => byTitle(b, a));
  else if (mode === "added") out.sort((a, b) => b.addedAt - a.addedAt || byUrl(a, b));
  else if (mode === "added_asc") out.sort((a, b) => a.addedAt - b.addedAt || byUrl(a, b));
  return out;
}

/** Порог «палец шевельнулся» до активации — это скролл, тягу не начинаем. */
const MOVE_CANCEL_PX = 10;

/** Шаг отступа дерева выбора раздела (px, duopulse-309) — зеркалит
 *  --tree-step в mobile.css (.m-sheet-group). */
const TREE_STEP = 18;

/** Пункты меню long-press закладки (duopulse-268, чистая — тестируется):
 *  «как на компьютере» — открыть/переименовать/перетащить/удалить.
 *  drag=false — чип строки под адресом: тяги на строке нет (цели
 *  data-drop живут на экране закладок), «Перетащить» не показываем. */
export function bookmarkMenuItems(drag: boolean): string[] {
  const items = ["open", "rename"];
  if (drag) items.push("drag");
  items.push("delete");
  return items;
}

/** Транспорт invoke (тесты подменяют). */
export type BmInvoke = Pick<typeof bridge, "history">;

/** Контекст мобильной ветки, который даёт mobile.ts. */
export interface BmHost {
  /** Открытое видео (закладки на мобильной ветке — только видео YouTube):
   *  url watch-страницы и заголовок; null — видео не открыто. */
  currentVideo: () => { url: string; title: string } | null;
  /** Открыть адрес (тап по закладке — как ввод в omnibox). */
  open: (url: string) => void;
  /** Строка статуса мобильной ветки. */
  note: (text: string) => void;
  /** Тихий круг синка Aila (duopulse-268, жалоба «переименовал на
   *  компьютере, а на мобильной — длинное старое название»): приложение
   *  Android в фоне замораживается, периодические круги воркера не крутятся,
   *  и открытое избранное показывает устаревшие заголовки до ближайшего
   *  круга. Открытие экрана закладок дёргает круг само; после него экран
   *  перечитает событие history:changed. Ошибки глотает передающий. */
  pullSync?: () => Promise<void>;
}

export class MobileBookmarks {
  private readonly root: HTMLElement;
  private readonly view: HTMLElement;
  private readonly chips: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly back: HTMLElement;
  private readonly star: HTMLButtonElement;
  private readonly sheetWrap: HTMLElement;
  private readonly sheet: HTMLElement;

  private groups: BookmarkGroupInfo[] = [];
  private bookmarks: HistoryBookmark[] = [];
  private sel: GroupSel = "all";
  private starred = false;
  /** Строка закладок под адресом (duopulse-219) и режим сортировки списка. */
  private readonly barRow: HTMLElement;
  private sortBtn!: HTMLButtonElement;
  private sortMode: BmSortMode = "manual";
  /** Признак для звёздочки: сейчас открыто видео (url/title — из host). */

  /** Старт-экран был спрятан до открытия экрана закладок: при закрытии
   *  возвращаем как было (duopulse-193 — экран открывается и поверх
   *  открытого видео из меню «⋮», «назад» должен вернуть к видео, а не
   *  к старту; из меню start и так скрыт вкладкой). */
  private startWasHidden = false;

  constructor(
    private readonly host: BmHost,
    private readonly api: BmInvoke = bridge,
  ) {
    // Скелет: секция внутри .m-content (поверх старт-экрана), звёздочка — в
    // строке адреса (вторая строка шапки, рядом с →; duopulse-105), шит (низ)
    // — общий для выбора группы и меню чипа.
    const urlrow = document.querySelector<HTMLElement>("#mobile #mUrlrow");
    const content = document.querySelector<HTMLElement>("#mobile .m-content");
    if (!urlrow || !content) throw new Error("mobile: нет каркаса для закладок");

    this.star = document.createElement("button");
    this.star.id = "mStar";
    this.star.className = "m-icon";
    this.star.hidden = true;
    this.star.title = t("В избранное");
    this.star.setAttribute("aria-label", t("В избранное"));
    this.star.innerHTML =
      '<svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M8 2.2l1.7 3.6 3.9.5-2.9 2.7.8 3.9L8 11l-3.5 1.9.8-3.9-2.9-2.7 3.9-.5z"/></svg>';
    urlrow.insertBefore(this.star, urlrow.querySelector("#mGo"));

    this.view = document.createElement("section");
    this.view.id = "mBookmarks";
    this.view.className = "m-bm";
    this.view.hidden = true;
    this.view.innerHTML = `
      <div class="m-bm-head">
        <button class="m-bm-back" title="${t("Закрыть")}" aria-label="${t("Закрыть")}">
          <svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.5 5.5 8l4.5 4.5"/></svg>
          <b>${t("Закладки")}</b>
        </button>
        <span class="m-bm-hint">${t("зажмите закладку и тяните на группу или папку")}</span>
        <button class="m-bm-sort" title="${t("Сортировка")}" aria-label="${t("Сортировка")}">
          <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 3v10M5 13l-2.5-2.5M5 13l2.5-2.5M11 13V3M11 3 8.5 5.5M11 3l2.5 2.5"/></svg>
        </button>
      </div>
      <div class="m-bm-chips" role="tablist"></div>
      <div class="m-bm-list"></div>
    `;
    content.append(this.view);

    this.sheetWrap = document.createElement("div");
    this.sheetWrap.className = "m-sheet-wrap";
    this.sheetWrap.hidden = true;
    this.sheetWrap.innerHTML = `
      <div class="m-sheet-backdrop"></div>
      <div class="m-sheet" role="menu"></div>
    `;
    content.append(this.sheetWrap);

    this.back = this.view.querySelector(".m-bm-back")!;
    this.chips = this.view.querySelector(".m-bm-chips")!;
    this.listEl = this.view.querySelector(".m-bm-list")!;
    this.sheet = this.sheetWrap.querySelector(".m-sheet")!;
    this.sortBtn = this.view.querySelector(".m-bm-sort")!;
    this.root = this.view;

    // duopulse-219: строка закладок под адресом — в шапке, рядом после
    // .m-urlrow (последний ряд шапки); в тест-фикстуре родитель попроще —
    // цепляем к нему, логика та же. Пустая/выключенная — hidden.
    this.barRow = document.createElement("div");
    this.barRow.id = "mBmBar";
    this.barRow.className = "m-bmbar";
    this.barRow.hidden = true;
    urlrow.parentElement?.insertBefore(this.barRow, urlrow.nextSibling);

    this.back.addEventListener("click", () => this.closeView());
    this.sortBtn.addEventListener("click", () => this.openSortSheet());
    this.sheetWrap.querySelector(".m-sheet-backdrop")!.addEventListener("click", () => this.closeSheet());
    this.star.addEventListener("click", () => void this.onStar());
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        this.closeSheet();
        this.closeView();
      }
    });

    // Тяга: long-press по строке → палец на чип группы. Скролл глушим
    // preventDefault на touchmove (non-passive) только пока тяга активна —
    // до её старта список скроллится свободно.
    this.listEl.addEventListener("touchmove", (e) => {
      if (this.drag.active) e.preventDefault();
    }, { passive: false });
    // long-press на тачу рождает системное контекстное меню/выделение —
    // глушим в списке и чипах (тяга наша)
    this.view.addEventListener("contextmenu", (e) => e.preventDefault());
    this.listEl.addEventListener("pointerdown", (e) => this.onPointerDown(e));
    // отпускание после долгого нажатия (меню) — не клик по строке (267)
    this.listEl.addEventListener(
      "click",
      (e) => {
        if (this.menuJustHeld) {
          this.menuJustHeld = false;
          e.stopImmediatePropagation();
          e.preventDefault();
        }
      },
      true,
    );
    window.addEventListener("pointermove", (e) => this.onPointerMove(e), true);
    window.addEventListener("pointerup", (e) => this.onPointerUp(e), true);
    window.addEventListener("pointercancel", () => this.endDrag(false), true);

    // Кнопка на стартовом экране — «Закладки».
    const startBtn = document.querySelector("#mStart");
    if (startBtn) {
      const btn = document.createElement("button");
      btn.className = "m-quick m-bm-open";
      btn.textContent = t("Закладки");
      btn.addEventListener("click", () => void this.openView());
      startBtn.insertBefore(btn, startBtn.querySelector(".m-hint"));
    }

    // Тест-хук e2e-стендов (как __duoDebug): снапшот состояния + syncVideo.
    (window as unknown as { __bmDebug?: () => unknown }).__bmDebug = () => ({
      open: !this.view.hidden,
      sel: this.sel,
      groups: this.groups,
      bookmarks: this.bookmarks,
      starred: this.starred,
      drag: this.drag.active,
      armed: this.dragArmedUrl,
      sheetOpen: !this.sheetWrap.hidden,
      sortMode: this.sortMode,
      barHidden: this.barRow.hidden,
      barChips: this.barRow.children.length,
    });

    // duopulse-219: стартовый показ строки под адресом и режим сортировки
    this.sortMode = bmSortModeOf();
    void this.refreshBar();
  }

  // ── строка закладок под адресом (duopulse-219) ───────────────────────────

  /** Перерисовать строку под адресом по свежим данным Core: чипы — группа
   *  по умолчанию + безгрупповые (модель десктопной строки), папки — корневые
   *  группы и дети «Избранного»; тап по чипу — открыть, по папке — экран
   *  закладок в этой группе. Выключена настройкой или пустая — скрыта. */
  async refreshBar(): Promise<void> {
    if (!bmBarEnabled()) {
      this.barRow.hidden = true;
      this.barModel = null;
      return;
    }
    try {
      const [{ groups }, ung] = await Promise.all([
        this.api.history.groupList(),
        this.api.history.bookmarkList({ query: null, groupId: -1, offset: 0, limit: 500 }),
      ]);
      const defId = groups.find((g) => g.isDefault)?.id ?? null;
      const defMembers =
        defId !== null
          ? (await this.api.history.bookmarkList({ query: null, groupId: defId, offset: 0, limit: 500 })).bookmarks
          : [];
      this.renderBar(bmBarModel(groups, defMembers, ung.bookmarks));
    } catch {
      this.barRow.hidden = true; // история недоступна — строку не показываем
      this.barModel = null;
    }
  }

  /** Строка закладок данными (duopulse-290): тот же список, что рисует
   *  renderBar, — его отдаёт хук __duopulseBookmarkBar шапке web-оверлея
   *  (MobileWebHelper): на открытой странице закладки под рукой, а не только
   *  на старте. Выключена настройкой или ещё не загружена — пусто. */
  barItems(): BmBarItem[] {
    return bmBarItems(this.barModel, bmBarEnabled());
  }

  /** Меню long-press чипа строки (duopulse-294: long-press чипа шапки
   *  web-оверлея открывает то же меню, что и у чипа старта, duopulse-268 —
   *  хук __duopulseBookmarkMenu mobile.ts). Закладка ищется в модели строки;
   *  ответ — нашлась ли (нет — оверлей остаётся на странице). */
  openBarMenu(url: string): boolean {
    const b = this.barChips.find((c) => c.url === url);
    if (!b) return false;
    this.openBookmarkMenu(b, false);
    return true;
  }

  private renderBar(model: ReturnType<typeof bmBarModel>): void {
    this.barChips = model.chips; // меню long-press чипа (268) ищет закладку
    this.barModel = model;
    const chip = (url: string, title: string): HTMLButtonElement => {
      const label = title.trim();
      const el = document.createElement("button");
      el.type = "button";
      el.className = label ? "m-bmbar-chip" : "m-bmbar-chip m-bmbar-icon";
      el.dataset.url = url;
      el.title = label ? `${label}\n${url}` : url;
      el.append(bmBadge("m-bmbar-badge", url, label));
      if (label) {
        const span = document.createElement("span");
        span.className = "m-bmbar-label";
        span.textContent = label;
        el.append(span);
      }
      el.addEventListener("click", () => this.host.open(url));
      // duopulse-268: long-press чипа строки — меню закладки (без «Перетащить»)
      this.armLongPress(el, () => {
        const b = this.barChips.find((c) => c.url === url);
        if (b) this.openBookmarkMenu(b, false);
      });
      return el;
    };
    const folder = (id: number, name: string): HTMLButtonElement => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "m-bmbar-chip m-bmbar-folder";
      el.innerHTML =
        '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M1.8 4.2c0-.6.5-1.1 1.1-1.1h3l1.4 1.6h5.8c.6 0 1.1.5 1.1 1.1v6.9c0 .6-.5 1.1-1.1 1.1H2.9c-.6 0-1.1-.5-1.1-1.1z"/></svg>';
      const span = document.createElement("span");
      span.className = "m-bmbar-label";
      span.textContent = name;
      el.append(span);
      el.title = name;
      el.addEventListener("click", () => void this.openGroup(id));
      return el;
    };
    this.barRow.replaceChildren(
      ...model.chips.map((c) => chip(c.url, c.title)),
      ...model.folders.map((f) => folder(f.id, f.name)),
    );
    this.barRow.hidden = !(model.chips.length > 0 || model.folders.length > 0);
    // duopulse-294: фавиконы — и в чипы шапки web-оверлея (нативные берут
    // иконку из того же кэша): прогреть и, когда иконка пришла, попросить
    // оверлей перерисовать строку (хук __duopulseBookmarkBarPing mobile.ts;
    // там дедуп по JSON — лишней перерисовки не будет)
    for (const c of model.chips) {
      if (faviconCached(c.url)) continue; // иконка уже была в пунктах
      void warmFavicon(c.url).then((icon) => {
        if (!icon) return;
        (window as unknown as { __duopulseBookmarkBarPing?: () => void }).__duopulseBookmarkBarPing?.();
      });
    }
  }

  /** Показать/спрятать строку под адресом (переключатель меню «⋮»):
   *  настройка — localStorage, переживает перезапуск; в инкогнито-очистке
   *  WebView теряется — возвращается дефолт «включена». */
  setBarEnabled(on: boolean): void {
    try {
      if (on) localStorage.removeItem(BMBAR_PREF);
      else localStorage.setItem(BMBAR_PREF, "off");
    } catch {
      /* без localStorage — настройка живёт до перезапуска */
    }
    if (on) void this.refreshBar();
    else {
      this.barRow.hidden = true;
      this.barModel = null;
    }
  }

  /** Открыть экран закладок сразу в группе (тап по папке строки, duopulse-219):
   *  поворот вида без отдельного API — sel + обычный openView/reload. */
  async openGroup(groupId: number): Promise<void> {
    this.sel = groupId;
    await this.openView();
  }

  // ── вид списка ──────────────────────────────────────────────────────────

  /** Открыть экран закладок (со стартового экрана или из меню «⋮» поверх
   *  открытого видео/PDF — duopulse-193). */
  async openView(): Promise<void> {
    const start = document.querySelector<HTMLElement>("#mStart");
    if (this.view.hidden && start) this.startWasHidden = start.hidden;
    if (start) start.hidden = true;
    this.view.hidden = false;
    await this.reload();
    // duopulse-268: свежесть при открытии — тихий круг синка (не ждём
    // фонового воркера; без входа/сети — молча). Не чаще раза в 45 с:
    // открытие-закрытие-открытие экрана не плодит кругов.
    const now = Date.now();
    if (now - this.lastPullAt > 45_000) {
      this.lastPullAt = now;
      void this.host.pullSync?.().catch(() => undefined);
    }
  }

  /** Момент последнего тихого круга синка при открытии (троттлинг 45 с). */
  private lastPullAt = 0;

  /** Закрыть экран. restore=false — не трогать старт-экран: вызывающий уже
   *  выставил его сам (закрытие всех вкладок — onTabActive(null)). */
  closeView(restore = true): void {
    if (this.view.hidden) return;
    this.view.hidden = true;
    this.endDrag(false);
    this.closeSheet();
    const start = document.querySelector<HTMLElement>("#mStart");
    if (start && restore) start.hidden = this.startWasHidden;
  }

  /** Обновить экран после синка аккаунта Aila (duopulse-112): перечитать
   *  открытый список и звёздочку — данные могли прийти из облака. Строку под
   *  адресом обновляем и при закрытом экране (duopulse-219: синк меняет чипы). */
  async refreshIfOpen(): Promise<void> {
    void this.refreshBar();
    if (this.view.hidden) return;
    await this.reload();
    await this.syncVideo();
  }

  /** Перечитать группы + закладки текущего вида; показ списка — в режиме
   *  сортировки экрана (duopulse-219), строка под адресом — тоже свежая. */
  async reload(): Promise<void> {
    try {
      const [{ groups }, res] = await Promise.all([
        this.api.history.groupList(),
        this.api.history.bookmarkList({
          query: null,
          groupId: this.sel === "all" ? null : this.sel,
          offset: 0,
          limit: 500,
        }),
      ]);
      this.groups = groups;
      this.bookmarks = sortBookmarksView(res.bookmarks, this.sortMode);
      this.renderChips();
      this.renderList();
      if (this.sel !== "all" && !groups.some((g) => g.id === this.sel)) {
        this.sel = "all";
        await this.reload();
      }
    } catch (e) {
      this.host.note(t("Закладки: {error}", { error: e instanceof Error ? e.message : String(e) }));
    }
    void this.refreshBar();
  }

  /** Шит режима сортировки списка (duopulse-219): настройка вида — данные и
   *  порядок групп не меняются; активный режим отмечен галочкой. */
  private openSortSheet(): void {
    this.closeSheet();
    const modes: readonly [BmSortMode, string][] = [
      ["manual", "Как загружено"],
      ["title", "По алфавиту"],
      ["title_desc", "По алфавиту (обратно)"],
      ["added", "По дате добавления (сначала новые)"],
      ["added_asc", "По дате добавления (сначала старые)"],
    ];
    for (const [mode, label] of modes) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "m-sheet-item";
      b.textContent = `${mode === this.sortMode ? "✓ " : ""}${t(label)}`;
      b.addEventListener("click", () => {
        this.sortMode = mode;
        try {
          if (mode === "manual") localStorage.removeItem(BMSORT_PREF);
          else localStorage.setItem(BMSORT_PREF, mode);
        } catch {
          /* без localStorage — режим живёт до перезапуска */
        }
        this.closeSheet();
        this.renderList();
      });
      this.sheet.append(b);
    }
    this.sheetWrap.hidden = false;
  }

  private renderChips(): void {
    const kids: HTMLElement[] = [];
    const chip = (label: string, sel: GroupSel | null, title: string, drop?: string): HTMLElement => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "m-bm-chip";
      b.textContent = label;
      b.title = title;
      if (sel !== null) {
        b.dataset.sel = String(sel);
        if (this.sel === sel) b.classList.add("m-on");
      }
      if (drop !== undefined) b.dataset.drop = drop;
      kids.push(b);
      return b;
    };
    chip(t("Все"), "all", t("Все закладки"));
    for (const g of groupTreeOrder(this.groups)) {
      const c = chip(
        // Имя группы — данные из БД; дефолтная «Избранное» создаётся Core
        // с русским именем — показываем перевод (duopulse-138, RTL-аудит).
        // duopulse-151: подгруппы — с отступом «· » по глубине
        `${g.depth > 1 ? `${"· ".repeat(g.depth - 1)}` : ""}${g.isDefault ? t(g.name) : g.name} · ${g.count}`,
        g.id,
        g.isDefault ? t("Группа по умолчанию (звёздочка без выбора)") : groupPath(this.groups, g.id),
      );
      c.dataset.drop = String(g.id); // цель тяги (dropTargetOf)
      this.armChipLongPress(c, g);
    }
    const add = chip("+", null, t("Новая группа"));
    add.classList.add("m-bm-chip-add");
    add.addEventListener("click", () => this.editGroupName(null));
    this.chips.replaceChildren(...kids);
    for (const c of this.chips.querySelectorAll<HTMLButtonElement>(".m-bm-chip[data-sel]")) {
      c.addEventListener("click", () => {
        const s = c.dataset.sel!;
        this.sel = s === "all" ? "all" : Number(s);
        void this.reload();
      });
    }
  }

  /** long-press по произвольному элементу (duopulse-268): таймер LONG_PRESS_MS,
   *  шевеление пальца дальше MOVE_CANCEL_PX (скролл) и up/cancel — отмена.
   *  Выделение контента глушится общим user-select:none экрана. Отпускание
   *  ПОСЛЕ долгого нажатия не кликует (как у чипов групп, 267: на живом
   *  устройстве клик после меню срабатывал — вид уезжал под лист). */
  private armLongPress(el: HTMLElement, fn: () => void): void {
    let timer = 0;
    let sx = 0;
    let sy = 0;
    let held = false;
    el.addEventListener("pointerdown", (e) => {
      sx = e.clientX;
      sy = e.clientY;
      held = false;
      timer = window.setTimeout(() => {
        held = true;
        fn();
      }, LONG_PRESS_MS);
    });
    const cancel = (): void => window.clearTimeout(timer);
    el.addEventListener("pointermove", (e) => {
      if (Math.hypot(e.clientX - sx, e.clientY - sy) > MOVE_CANCEL_PX) cancel();
    });
    el.addEventListener("pointerup", cancel);
    el.addEventListener("pointercancel", cancel);
    el.addEventListener("pointerleave", cancel);
    el.addEventListener(
      "click",
      (e) => {
        if (held) {
          held = false;
          e.stopImmediatePropagation();
        }
      },
      true,
    );
  }

  /** long-press по чипу/папке-строке — переименовать/удалить (кнопка «+» и
   *  «Все» не участвуют). До активации — обычный тап-выбор вида/вход в папку.
   *  duopulse-267: отпускание пальца ПОСЛЕ долгого нажатия больше не кликует
   *  (прежде меню открывалось, и тут же срабатывал клик — вид переключался
   *  под меню). */
  private armChipLongPress(chip: HTMLElement, g: BookmarkGroupInfo): void {
    let timer = 0;
    let moved = false;
    let held = false;
    chip.addEventListener("pointerdown", () => {
      moved = false;
      held = false;
      timer = window.setTimeout(() => {
        if (!moved) {
          held = true;
          this.openChipMenu(g);
        }
      }, LONG_PRESS_MS);
    });
    chip.addEventListener("pointermove", () => {
      moved = true;
    });
    const cancel = (): void => {
      window.clearTimeout(timer);
    };
    chip.addEventListener("pointerup", cancel);
    chip.addEventListener("pointercancel", cancel);
    chip.addEventListener("pointerleave", cancel);
    chip.addEventListener(
      "click",
      (e) => {
        if (held) {
          held = false;
          e.stopImmediatePropagation();
        }
      },
      true,
    );
  }

  private openChipMenu(g: BookmarkGroupInfo): void {
    this.closeSheet();
    const mk = (label: string, fn: () => void): HTMLElement => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "m-sheet-item";
      b.textContent = label;
      b.addEventListener("click", () => {
        this.closeSheet();
        fn();
      });
      return b;
    };
    this.sheet.append(mk(t("Переименовать…"), () => this.editGroupName(g)));
    // duopulse-151: подгруппа внутри группы (до 3 уровней)
    if (g.depth < MAX_GROUP_DEPTH) {
      this.sheet.append(
        mk(t("Создать подгруппу…"), () => this.editGroupName(null, g.id)),
      );
    }
    if (!g.isDefault) {
      this.sheet.append(
        mk(t("Удалить группу «{name}» (закладки останутся)", { name: g.name }), () => {
          void this.api.history
            .groupRemove({ id: g.id })
            .then(() => this.reload())
            .catch((e) => this.host.note(t("Группа: {error}", { error: e })));
        }),
      );
    }
    this.sheetWrap.hidden = false;
  }

  /** Новая группа/подгруппа или переименование группы — нижний лист с полем
   *  (duopulse-267; прежний инлайн-инпут в ряду чипов терял правку по blur и
   *  не влезал в горизонтальный скролл). g=null — создание (parent — подгруппа
   *  этого родителя, duopulse-151), иначе переименование. */
  private editGroupName(g: BookmarkGroupInfo | null, parent?: number): void {
    const subgroup = parent != null;
    this.openTextSheet({
      title: g
        ? t("Переименовать группу")
        : subgroup
          ? t("Новая подгруппа")
          : t("Новая группа"),
      value: g?.name ?? "",
      placeholder: subgroup ? t("Имя подгруппы") : g ? t("Новое имя группы") : t("Имя группы"),
      save: g ? t("Сохранить") : subgroup ? t("Создать подгруппу") : t("Создать группу"),
      onSubmit: (name) =>
        (g
          ? this.api.history.groupRename({ id: g.id, name })
          : this.api.history.groupAdd({ name, parentId: parent ?? null }).then(() => undefined)
        )
          .then(() => this.reload())
          .catch((e) => this.host.note(t("Группа: {error}", { error: e }))),
    });
  }

  private renderList(): void {
    const rows: HTMLElement[] = [];
    // duopulse-267: папки-группы строками над закладками — видимые крупные
    // цели тяги («закладку в папку») и навигация по дереву тапом.
    const folders = folderRowsForView(this.groups, this.sel);
    const baseDepth =
      this.sel === "all" ? 1 : this.groups.find((g) => g.id === this.sel)?.depth ?? 1;
    for (const f of folders) rows.push(this.folderRow(f, baseDepth));
    if (this.bookmarks.length === 0) {
      const empty = document.createElement("p");
      empty.className = "m-bm-empty";
      empty.textContent =
        this.groups.length > 1 || this.sel !== "all"
          ? t("В этой группе пока пусто — добавьте видео звёздочкой в строке адреса")
          : t("Закладок пока нет: откройте видео и нажмите звёздочку в строке адреса");
      rows.push(empty);
      this.listEl.replaceChildren(...rows);
      return;
    }
    for (const b of this.bookmarks) rows.push(this.bookmarkRow(b));
    this.listEl.replaceChildren(...rows);
  }

  /** Папка-группа строкой списка (duopulse-267): тап — открыть группу,
   *  long-press — меню группы, и это цель тяги закладки (data-drop).
   *  data-url НЕТ — сама папка не перетаскивается. */
  private folderRow(f: BookmarkGroupInfo, baseDepth: number): HTMLElement {
    const row = document.createElement("div");
    row.className = "m-bm-row m-bm-folder";
    row.dataset.drop = String(f.id);
    const main = document.createElement("button");
    main.type = "button";
    main.className = "m-bm-main";
    main.title = groupPath(this.groups, f.id);
    // duopulse-348: боковые отступы папки — в кнопке (она накрывает всю строку
    // с кромкой пунктира), потому база отступа 16 = 6 (отступ папки) + 10
    main.style.paddingLeft = `${16 + (f.depth - baseDepth) * 16}px`;
    main.innerHTML =
      '<svg class="m-bm-folder-ico" viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M1.8 4.2c0-.6.5-1.1 1.1-1.1h3l1.4 1.6h5.8c.6 0 1.1.5 1.1 1.1v6.9c0 .6-.5 1.1-1.1 1.1H2.9c-.6 0-1.1-.5-1.1-1.1z"/></svg>';
    const texts = document.createElement("span");
    texts.className = "m-bm-texts";
    const title = document.createElement("span");
    title.className = "m-bm-title";
    // дефолтная «Избранное» — перевод имени (duopulse-138, как в чипах)
    title.textContent = f.isDefault ? t(f.name) : f.name;
    texts.append(title);
    const count = document.createElement("span");
    count.className = "m-bm-folder-count";
    count.textContent = String(f.count);
    main.append(texts, count);
    main.addEventListener("click", () => void this.openGroup(f.id));
    row.append(main);
    this.armChipLongPress(row, f); // long-press — меню группы (как у чипа)
    return row;
  }

  /** Меню long-press закладки (duopulse-268: «подержал палец — меню удалить,
   *  переименовать, перетащить, открыть, как на компьютере»; прежде long-press
   *  сразу запускал тягу). drag — разрешить «Перетащить» (строка экрана);
   *  чип строки тяги не имеет. Пункты — bookmarkMenuItems. */
  private openBookmarkMenu(b: { url: string; title: string }, drag: boolean): void {
    this.closeSheet();
    const mk = (label: string, fn: () => void): HTMLElement => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "m-sheet-item";
      btn.textContent = label;
      btn.addEventListener("click", () => {
        this.closeSheet();
        fn();
      });
      return btn;
    };
    const byKey: Record<string, () => void> = {
      open: () => {
        this.closeView();
        this.host.open(b.url);
      },
      rename: () => this.editBookmarkTitle(b),
      drag: () => {
        this.dragArmedUrl = b.url;
        this.host.note(t("Возьмите закладку и тяните на группу или папку"));
      },
      delete: () => {
        void this.api.history
          .bookmarkRemove({ url: b.url })
          .then(() => this.reload())
          .catch((e) => this.host.note(t("Закладка: {error}", { error: String(e) })));
      },
    };
    for (const key of bookmarkMenuItems(drag)) {
      const labels: Record<string, string> = {
        open: t("Открыть в новой вкладке"),
        rename: t("Переименовать…"),
        drag: t("Перетащить"),
        delete: t("Удалить закладку"),
      };
      this.sheet.append(mk(labels[key], byKey[key]));
    }
    this.sheetWrap.hidden = false;
  }

  /** Строка закладки: значок+тексты (тап — открыть), ✎ переименовать, ✕ удалить. */
  private bookmarkRow(b: HistoryBookmark): HTMLElement {
    const row = document.createElement("div");
    row.className = "m-bm-row";
    row.dataset.url = b.url;
    const main = document.createElement("button");
    main.type = "button";
    main.className = "m-bm-main";
    main.title = b.url;
    const title = document.createElement("span");
    title.className = "m-bm-title";
    title.textContent = b.title || hostLabel(b.url);
    const sub = document.createElement("span");
    sub.className = "m-bm-sub";
    const names = (b.groups ?? []).map((r) => r.name).join(" · ");
    sub.textContent = names ? `${hostLabel(b.url)} · ${names}` : hostLabel(b.url);
    // значок сайта внутри кнопки открытия: тап по иконке — открыть закладку
    const texts = document.createElement("span");
    texts.className = "m-bm-texts";
    texts.append(title, sub);
    main.append(bmBadge("m-bm-badge", b.url, b.title), texts);
    main.addEventListener("click", () => {
      this.closeView();
      this.host.open(b.url);
    });
    const ren = document.createElement("button");
    ren.type = "button";
    ren.className = "m-bm-act";
    ren.title = t("Переименовать");
    ren.setAttribute("aria-label", t("Переименовать закладку"));
    ren.textContent = "✎";
    ren.addEventListener("click", () => this.editBookmarkTitle(b));
    const del = document.createElement("button");
    del.type = "button";
    del.className = "m-bm-act";
    del.title = t("Удалить закладку");
    del.setAttribute("aria-label", t("Удалить закладку"));
    del.textContent = "✕";
    del.addEventListener("click", () => {
      void this.api.history
        .bookmarkRemove({ url: b.url })
        .then(() => this.reload())
        .catch((e) => this.host.note(t("Закладка: {error}", { error: String(e) })));
    });
    row.append(main, ren, del);
    return row;
  }

  /** Переименование закладки — нижний лист с «Сохранить»/«Отмена»
   *  (duopulse-267): прежний инлайн-инпут в строке не прятал кнопку открытия
   *  (display:flex перебивал [hidden] — грабля проекта) и терял правку по
   *  blur, из-за чего на живом устройстве переименование не складывалось.
   *  (duopulse-271): пустое имя разрешено — закладка остаётся значком без
   *  подписи (чип строки — иконка, как на Windows; Core давно принимает,
   *  см. bookmark_update_allows_empty_title). */
  private editBookmarkTitle(b: { url: string; title: string }): void {
    this.openTextSheet({
      title: t("Переименовать закладку"),
      value: b.title,
      placeholder: t("Новое название"),
      hint: hostLabel(b.url),
      save: t("Сохранить"),
      allowEmpty: true,
      onSubmit: (title) =>
        this.api.history
          .bookmarkUpdate({ url: b.url, title })
          .then(() => this.reload())
          .catch((e) => this.host.note(t("Закладка: {error}", { error: String(e) }))),
    });
  }

  /** Нижний лист с полем ввода и кнопками «Сохранить»/«Отмена» (duopulse-267):
   *  общая замена инлайн-вводов. Явная кнопка вместо «нажми Enter или потеряешь
   *  правку по blur» — тап мимо поля на живом устройстве отбрасывал введённое.
   *  Enter тоже сохраняет, Escape/«Отмена» — закрывают, blur ничего не роняет.
   *  allowEmpty (duopulse-271) — пустой ввод разрешён закладке (иконка без
   *  имени, как на Windows); папкам остаётся запрет — безымянная группа
   *  не отличается от других. */
  private openTextSheet(opts: {
    title: string;
    value: string;
    placeholder: string;
    hint?: string;
    save: string;
    allowEmpty?: boolean;
    onSubmit: (text: string) => Promise<unknown>;
  }): void {
    this.closeSheet();
    const head = document.createElement("div");
    head.className = "m-sheet-title";
    head.textContent = opts.title;
    this.sheet.append(head);
    const input = document.createElement("input");
    input.className = "m-sheet-input";
    input.type = "text";
    input.placeholder = opts.placeholder;
    input.setAttribute("aria-label", opts.title);
    input.value = opts.value;
    const save = (): void => {
      const text = input.value.trim();
      this.closeSheet();
      if ((!text && !opts.allowEmpty) || text === opts.value) return;
      void opts.onSubmit(text);
    };
    input.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Enter") save();
      if (ev.key === "Escape") this.closeSheet();
    });
    this.sheet.append(input);
    if (opts.hint) {
      const hint = document.createElement("div");
      hint.className = "m-sheet-hint";
      hint.textContent = opts.hint;
      this.sheet.append(hint);
    }
    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "m-sheet-item m-sheet-save";
    saveBtn.textContent = opts.save;
    saveBtn.addEventListener("click", save);
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "m-sheet-item";
    cancel.textContent = t("Отмена");
    cancel.addEventListener("click", () => this.closeSheet());
    this.sheet.append(saveBtn, cancel);
    this.sheetWrap.hidden = false;
    input.focus();
  }

  // ── звёздочка в шапке плеера ────────────────────────────────────────────

  /** Синхронизировать звёздочку с открытым видео (вызывает mobile.ts при
   *  каждом открытии/закрытии плеера). */
  async syncVideo(): Promise<void> {
    const video = this.host.currentVideo();
    this.star.hidden = !video;
    this.starred = false;
    if (!video) {
      this.renderStar();
      return;
    }
    try {
      const { bookmarks } = await this.api.history.bookmarkList({
        query: null,
        offset: 0,
        limit: 500,
      });
      this.starred = bookmarks.some((b) => b.url === video.url);
    } catch {
      /* без истории закладок звезда просто не подсвечена */
    }
    this.renderStar();
  }

  private renderStar(): void {
    this.star.dataset.on = String(this.starred);
    this.star.setAttribute("aria-pressed", String(this.starred));
    this.star.title = this.starred ? t("Убрать из закладок") : t("В закладки — выбор группы");
  }

  private async onStar(): Promise<void> {
    const video = this.host.currentVideo();
    if (!video) return;
    if (this.starred) {
      try {
        await this.api.history.bookmarkRemove({ url: video.url });
        await this.syncVideo();
        void this.refreshBar(); // строка под адресом (duopulse-219)
        this.host.note(t("Закладка удалена"));
      } catch (e) {
        this.host.note(t("Закладка: {error}", { error: String(e) }));
      }
      return;
    }
    await this.openGroupPicker(video.url, video.title);
  }

  /** Направляющие строки дерева (duopulse-309): вертикали под предками, у
   *  которых есть ещё дети ниже, и уголок своей строки («├» — колонка детей
   *  тянется дальше, «└» — последний) — та же геометрия, что у нативного
   *  шита оверлея (PickGuides, MobileWebHelper). Отступ слева — в CSS
   *  (.m-tree), линии — на TREE_STEP + 7px за уровень. */
  private treeMarks(ordered: BookmarkGroupInfo[], i: number): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "m-tree";
    wrap.setAttribute("aria-hidden", "true");
    // Колонка детей уровня l (l = depth − 1 — собственный уголок строки)
    // тянется через строку, если после неё у предка есть ещё ребёнок: первый
    // более поздний пункт с глубиной ≤ l + 1 — его и смотрим.
    const continues = (l: number): boolean => {
      for (let j = i + 1; j < ordered.length; j++) {
        if (ordered[j].depth <= l + 1) return ordered[j].depth === l + 1;
      }
      return false;
    };
    const line = (k: number, kind: "" | "e" | "t"): void => {
      const el = document.createElement("i");
      if (kind) el.className = kind;
      el.style.left = `${k * TREE_STEP + 7}px`;
      wrap.append(el);
    };
    const depth = ordered[i].depth;
    for (let l = 1; l < depth - 1; l++) if (continues(l)) line(l - 1, "");
    if (depth > 1) line(depth - 2, continues(depth - 1) ? "t" : "e");
    return wrap;
  }

  /** Шит выбора группы для новой закладки (как мини-меню звёздочки десктопа):
   *  список групп + «Новая группа…» с инлайн-вводом.
   *
   *  duopulse-309 (жалоба «в окне выбора папки нет скроллинга — вниз не
   *  пройти; вложенность не видно, что к чему относится»): список групп жил
   *  прямо в листе без потолка высоты — длинное дерево уходило за верх
   *  экрана; вложенность — текстовым префиксом «· ». Теперь группы — в
   *  прокручиваемом .m-sheet-scroll («Новая группа…» вне прокрутки), дерево —
   *  отступом по глубине, направляющими и иконкой (CSS по data-depth), путь к
   *  разделу — в content-desc. */
  private async openGroupPicker(url: string, title: string): Promise<void> {
    this.closeSheet();
    let groups: BookmarkGroupInfo[];
    try {
      groups = (await this.api.history.groupList()).groups;
    } catch (e) {
      this.host.note(t("Закладки: {error}", { error: String(e) }));
      return;
    }
    const pick = (groupId: number | null): void => {
      this.closeSheet();
      void this.api.history
        .bookmarkAdd({ url, title, groupId })
        .then(() => this.syncVideo())
        .then(() => this.refreshBar()) // строка под адресом (duopulse-219)
        .then(() => this.host.note(t("Добавлено в закладки")))
        .catch((e) => this.host.note(t("Закладка: {error}", { error: String(e) })));
    };
    const ordered = groupTreeOrder(groups);
    const scroll = document.createElement("div");
    scroll.className = "m-sheet-scroll";
    ordered.forEach((g, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "m-sheet-item m-sheet-group";
      b.style.setProperty("--d", String(g.depth));
      b.dataset.depth = String(g.depth);
      // duopulse-151: подгруппы — путь в подсказке и content-desc
      const path = groupPath(groups, g.id);
      b.title = path;
      if (g.isDefault) {
        b.dataset.default = "";
        b.setAttribute("aria-label", `${path} ${t("(по умолчанию)")}`);
      } else {
        b.setAttribute("aria-label", path);
      }
      // текст тот же, что прежде ({name} (по умолчанию)) — пометка лишь
      // мельче и акцентом; имя — во внутреннем span (многоточие без обрезки
      // самой строки: с overflow:hidden она сжималась как flex-элемент)
      const label = g.isDefault ? t("{name} (по умолчанию)", { name: g.name }) : g.name;
      const at = label.indexOf(g.name);
      const name = document.createElement("span");
      name.className = "m-sheet-name";
      if (g.isDefault && at >= 0 && at + g.name.length < label.length) {
        const badge = document.createElement("span");
        badge.className = "m-sheet-badge";
        badge.textContent = label.slice(at + g.name.length);
        name.append(document.createTextNode(label.slice(0, at + g.name.length)), badge);
      } else {
        name.textContent = label;
      }
      b.append(name, this.treeMarks(ordered, i));
      b.addEventListener("click", () => pick(g.id));
      scroll.append(b);
    });
    this.sheet.append(scroll);
    const newG = document.createElement("button");
    newG.type = "button";
    newG.className = "m-sheet-item m-sheet-new";
    newG.textContent = t("Новая группа…");
    // duopulse-267: как прочие вводы — лист с явной кнопкой (инлайн-инпут в
    // шите терял имя по blur и жил на одной Enter-клавише)
    newG.addEventListener("click", () => {
      this.openTextSheet({
        title: t("Новая группа"),
        value: "",
        placeholder: t("Имя группы"),
        save: t("Создать группу"),
        onSubmit: (name) =>
          this.api.history
            .groupAdd({ name })
            .then((g) => this.api.history.bookmarkAdd({ url, title, groupId: g.id }))
            .then(() => this.syncVideo())
            .then(() => this.refreshBar())
            .then(() => this.host.note(t("Добавлено в «{name}»", { name })))
            .catch((e) => this.host.note(t("Закладка: {error}", { error: String(e) }))),
      });
    });
    this.sheet.append(newG);
    this.sheetWrap.hidden = false;
  }

  closeSheet(): void {
    this.sheetWrap.hidden = true;
    this.sheet.replaceChildren();
  }

  // ── сенсорная тяга: long-press → чип группы ─────────────────────────────

  /** Состояние тяги: source row (url), стартовые координаты, таймер
   *  активации, признак активной тяги, «призрак» под пальцем. */
  private readonly drag: {
    url: string;
    row: HTMLElement | null;
    startX: number;
    startY: number;
    offsetX: number;
    offsetY: number;
    timer: number;
    active: boolean;
    ghost: HTMLElement | null;
    hint: HTMLElement | null;
  } = { url: "", row: null, startX: 0, startY: 0, offsetX: 0, offsetY: 0, timer: 0, active: false, ghost: null, hint: null };

  /** Закладки строки под адресом (renderBar): меню long-press чипа строки
   *  (duopulse-268) ищет закладку по url — без «Перетащить» (тяги на
   *  строке нет). */
  private barChips: { url: string; title: string }[] = [];
  /** Последняя модель строки (barItems — шапка web-оверлея, duopulse-290). */
  private barModel: ReturnType<typeof bmBarModel> | null = null;

  /** Режим «Перетащить» (duopulse-268): url закладки, чью тягу разрешили
   *  пунктом меню; следующее прикосновение к строке стартует тягу сразу. */
  private dragArmedUrl: string | null = null;

  /** Лонг-пресс открыл меню строки (268): отпускание пальца не кликует —
   *  иначе на живом устройстве меню открывалось и тут же уводило на адрес
   *  (грабля чипов групп из 267). Сбрасывается новым pointerdown. */
  private menuJustHeld = false;

  private onPointerDown(e: PointerEvent): void {
    if (this.drag.active) return;
    const row = (e.target as HTMLElement).closest<HTMLElement>(".m-bm-row");
    if (!row || !row.dataset.url) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // кнопки строки (✎/✕) — клики, не тяга; правка — в нижнем листе (267)
    if ((e.target as HTMLElement).closest(".m-bm-act")) return;
    this.menuJustHeld = false; // новый жест — прежнее меню больше не мешает
    this.drag.url = row.dataset.url;
    this.drag.row = row;
    this.drag.startX = e.clientX;
    this.drag.startY = e.clientY;
    const r = row.getBoundingClientRect();
    this.drag.offsetX = e.clientX - r.left;
    this.drag.offsetY = e.clientY - r.top;
    // duopulse-268: режим «Перетащить» из меню закладки — тяга стартует
    // сразу со следующего прикосновения к строке, без долгого нажатия
    if (this.dragArmedUrl === row.dataset.url) {
      this.dragArmedUrl = "";
      this.beginDrag();
      return;
    }
    this.dragArmedUrl = ""; // тап по другой закладке снимает режим
    // long-press — меню закладки (268), тяга — только пунктом «Перетащить»
    this.drag.timer = window.setTimeout(() => {
      const b = this.bookmarks.find((x) => x.url === row.dataset.url);
      this.cancelPending();
      if (b) {
        this.menuJustHeld = true; // отпускание не кликует (грабля 267)
        this.openBookmarkMenu(b, true);
      }
    }, LONG_PRESS_MS);
  }

  private beginDrag(): void {
    const row = this.drag.row;
    if (!row || !row.isConnected) return;
    this.drag.active = true;
    try {
      navigator.vibrate?.(20);
    } catch {
      /* без вибрации не критично */
    }
    const ghost = row.cloneNode(true) as HTMLElement;
    ghost.classList.add("m-bm-ghost");
    ghost.style.width = `${row.getBoundingClientRect().width}px`;
    document.body.append(ghost);
    this.drag.ghost = ghost;
    row.classList.add("m-bm-drag-src");
    document.body.classList.add("m-bm-dragging");
    const hint = document.createElement("div");
    hint.className = "m-bm-drag-hint";
    hint.textContent = t("Тяните на группу или папку");
    document.body.append(hint);
    this.drag.hint = hint;
    this.moveGhost(this.drag.startX, this.drag.startY);
  }

  private moveGhost(x: number, y: number): void {
    const ghost = this.drag.ghost;
    if (!ghost) return;
    ghost.style.left = `${x - this.drag.offsetX}px`;
    ghost.style.top = `${y - this.drag.offsetY}px`;
    const hint = this.drag.hint;
    if (hint) {
      hint.style.left = `${x}px`;
      hint.style.top = `${y - 44}px`;
    }
    // подсветка цели под пальцем (призрак не ловит события): чип группы
    // сверху ИЛИ строка-папка в списке (duopulse-267)
    for (const c of this.view.querySelectorAll(".drop-target")) {
      c.classList.remove("drop-target");
    }
    const el = this.dropElAt(x, y);
    if (el) el.classList.add("drop-target");
  }

  /** Цель тяги под точкой (duopulse-267): чип группы или строка-папка
   *  (data-drop), не текущий вид. */
  private dropElAt(x: number, y: number): HTMLElement | null {
    const ghost = this.drag.ghost;
    const wasHidden = ghost?.style.visibility;
    if (ghost) ghost.style.visibility = "hidden";
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    if (ghost) ghost.style.visibility = wasHidden ?? "";
    const target = el?.closest<HTMLElement>("[data-drop]") ?? null;
    if (!target) return null;
    const id = dropTargetOf(target);
    if (id === null || id === this.sel) return null;
    return target;
  }

  private onPointerMove(e: PointerEvent): void {
    if (!this.drag.row) return;
    if (!this.drag.active) {
      const dx = e.clientX - this.drag.startX;
      const dy = e.clientY - this.drag.startY;
      if (Math.hypot(dx, dy) > MOVE_CANCEL_PX) this.cancelPending();
      return;
    }
    e.preventDefault();
    this.moveGhost(e.clientX, e.clientY);
  }

  private cancelPending(): void {
    window.clearTimeout(this.drag.timer);
    this.drag.row = null;
    this.drag.url = "";
  }

  private onPointerUp(e: PointerEvent): void {
    if (!this.drag.active) {
      this.cancelPending();
      return;
    }
    const el = this.dropElAt(e.clientX, e.clientY);
    const target = el ? dropTargetOf(el) : null;
    const url = this.drag.url;
    this.endDrag(false);
    if (target === null || !url) return;
    void this.dropOnGroup(url, target);
  }

  /** Завершить тягу (сброс — без применения). */
  private endDrag(_apply: boolean): void {
    window.clearTimeout(this.drag.timer);
    this.drag.row?.classList.remove("m-bm-drag-src");
    this.drag.ghost?.remove();
    this.drag.hint?.remove();
    document.body.classList.remove("m-bm-dragging");
    for (const c of this.view.querySelectorAll(".drop-target")) {
      c.classList.remove("drop-target");
    }
    this.drag.url = "";
    this.drag.row = null;
    this.drag.timer = 0;
    this.drag.active = false;
    this.drag.ghost = null;
    this.drag.hint = null;
  }

  /** Применить перекладывание (семантика 099, план — planGroupDrop). */
  private async dropOnGroup(url: string, target: number): Promise<void> {
    const b = this.bookmarks.find((x) => x.url === url);
    const onTarget = b?.groups?.some((g) => g.id === target) === true;
    const plan = planGroupDrop(this.sel, target, onTarget);
    try {
      if (plan.removeFrom !== null) {
        await this.api.history.groupToggleBookmark({ url, groupId: plan.removeFrom, on: false });
      }
      if (plan.addTo !== null) {
        await this.api.history.groupToggleBookmark({ url, groupId: plan.addTo, on: true });
      }
      const name = this.groups.find((g) => g.id === target)?.name ?? String(target);
      this.host.note(
        plan.removeFrom !== null
          ? t("Переложено в «{name}»", { name })
          : t("Добавлено в «{name}»", { name }),
      );
    } catch (e) {
      this.host.note(t("Перекладывание: {error}", { error: String(e) }));
    }
    await this.reload();
  }
}

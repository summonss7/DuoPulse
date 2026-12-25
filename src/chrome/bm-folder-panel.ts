// DuoPulse — панель-меню папки строки закладок (карточка duopulse-147).
// Заменяет нативное muda-меню (duopulse-143): панель-webview bmfolder
// (chrome_panel.rs) показывает содержимое группы — подгруппы и закладки
// с цветными бейджами-доменами (как чипы строки), а главное — умеет
// drag&drop: закладки меняются местами внутри папки (history.bookmark_move,
// первая перестановка переводит папку на ручной порядок — иначе сортировка
// по имени/дате скроет правку), закладку можно перетащить на подгруппу —
// она переложится в неё. Клик по подгруппе — спуск внутрь (хлебная крошка
// «‹ родитель» наверху), клик по закладке — переход активной вкладкой
// (средний клик — новая вкладка), после чего панель закрывается.
// duopulse-149: правый клик по закладке — инлайн-переименование прямо в
// строке (нативное меню bmchip живёт в UI-окне, panel-webview его события
// не получает); пустое имя разрешено — строка с одним бейджем.
// duopulse-160: правый клик — мини-меню «Переименовать… / Удалить закладку»;
// duopulse-189: меню стало НАТИВНЫМ popup'ом (ui_menu_open, шаблон 086) —
// HTML-меню .bm-ctx внутри панели было ВЫШЕ короткой папки (2 закладки
// ≈ 73px < меню ≈ 110px): кламп упирался в потолок, «Удалить закладку»
// выходил за границу панель-webview и прятался за видео вкладки («меню
// прячется за сайт», жалоба Артёма). Системный popup рисуется поверх всех
// webview; координаты — локальные панели (Core прибавляет её позицию),
// выбор возвращается событием menu-action прямо в панель-webview.
// drag&drop работает и через webview-границу:
// закладку можно утащить на папку строки (другую группу) и наоборот — чип
// строки бросается в открытую папку, перенос снимает группу-источник
// (payload своего MIME-типа, общий с bmbar).
// duopulse-173: правый клик в панели — «Создать раздел…»: подгруппа внутри
// открытой папки (уникальное имя «Новый раздел», сразу инлайн-правка на
// новой строке); глубина дерева ≤ 3 — на третьем уровне пункт не предлагается.
// duopulse-242: подпапки СТАЛИ ПЕРЕТАСКИВАЕМЫМИ (раньше draggable был только
// у строк-закладок — вытащить папку из папки было нельзя никак): соседки —
// краевые зоны «рядом»/«внутрь» (dropEdge), крошка «‹ родитель» — вынос на
// уровень выше, фон — в конец подпапок; внешняя папка со строки (BM_FOLDER_MIME)
// — в открытую папку/соседку/на уровень выше. Правый клик по подпапке — меню
// bmsub: «Переименовать…» / «Переместить на уровень выше» / «Удалить папку»
// (жалоба Артёма: «перетащил папку левее — зашла внутрь, назад не достать»).
// duopulse-273: меню строки закладки получило «Открыть в новой вкладке» и
// «Открыть в новом окне» — паритет с чипом строки (268; жалоба Артёма: «те,
// что сверху, — есть, в папочках — нету»); исполнение то же, что средний
// клик (вкладка) и webapps.open_ephemeral (окно без хрома), панель закрывается.
// Группа — из ?group=<id> (передал открывший, ui_panel_open query).
// duopulse-313 (пожелание Артёма: «в закладке music есть подгруппы Румыния,
// хард, диско — при наведении пусть справа всплывают закладки этих групп, а
// при нажатии — как сейчас»): курсор на строке подпапки — рядом с панелью
// раскрывается ВЫЛЕТ с содержимым подпапки: отдельный child-webview
// «chrome-panel-sub» (ui_panel_sub_show: панель-webview обрезает свой HTML —
// duopulse-189) точного размера, тем же модулем в режиме ?panel=bmsub.
// Наведением правит та же машина, что у строки (bm-hover.ts): 250 мс на строке
// — открылось, курсор ушёл и со строки, и с вылета — закрылось через 350 мс,
// соседняя подпапка переключает сразу; во время drag&drop наведения нет.
// Клик по строке остался спуском внутрь (вылет гаснет). Вылет — та же панель:
// клик по закладке — переход, средний — новая вкладка, правый — нативное
// меню строки (ui_menu_open знает его позицию), drag&drop строк — как в
// панели; крошки нет, клик по подпапке внутри вылета — спуск в ОСНОВНОЙ панели.
// duopulse-331 (пожелание Артёма: «добавить возможность в закладках избранного
// отсортировать по алфавиту по названию, в обратной последовательности и
// прямой»): внизу панели (и вылета) — строка «⇅ Сортировка: <режим>» (в папке
// с ≥2 закладками): клик и правый клик — нативное меню пяти режимов (bmsort),
// подменю «Сортировка» — и в меню пустого места. Живой sort_by группы с
// duopulse-219; панель перечитывает список уже в новом порядке. Прежде
// сортировку можно было найти только правым кликом по папке НА СТРОКЕ.
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { bridge } from "../bridge";
import type { BookmarkGroupInfo, HistoryBookmark, HistoryFaviconChanged } from "../bridge";
import {
  applyFavicon,
  applyFaviconChanged,
  badgeHost,
  badgeHue,
  badgeLetter,
  chipView,
  bmFolderPanelHeight,
  bmSortRowInPanel,
  uniqueGroupName,
  BM_DRAG_MIME,
  BM_FOLDER_MIME,
  isExternalBmDrag,
  isExternalFolderDrag,
  parseDragPayload,
  parseDragFolder,
  dropEdge,
  folderPlacement,
} from "./bmbar";
import { canGroupMoveTo } from "./groups-tree";
import { beginInlineRename, bmSaveError } from "./bm-rename";
import { closePanel, hideSubPanel, panelKind, showSubPanel } from "./panel-window";
import { FolderHoverMenu, type HoverOutcome } from "./bm-hover";
import { onOverlayMenuAction, openOverlayMenu } from "./overlay-menu";
import { t } from "../i18n";

const err = (e: unknown): void => console.error("bm-folder-panel:", e);

/** Режим ВЫЛЕТА подпапки (index.html?panel=bmsub, duopulse-313): тот же модуль
 *  в отдельном child-webview рядом с панелью — без крошки, с докладом наведения
 *  строке и панели; следующая группа приходит событием bm-sub-show. */
let fly = false;

/** Хост-панель в разметке (панельный режим index.html?panel=bmfolder или
 *  ?panel=bmsub — вылет подпапки). */
const panel = (): HTMLElement =>
  document.getElementById(fly ? "bmSubFly" : "bmFolder") as HTMLElement;

/** Путь спуска: группы от открытой до текущей (последняя — на экране). */
let stack: number[] = [];

/** Открытая группа последнего рендера (глубина — можно ли вкладывать
 *  ещё раздел, duopulse-173; дерево групп ≤ 3 уровней). */
let openGroup: BookmarkGroupInfo | null = null;

/** Все группы последнего рендера: проверки переносов (canGroupMoveTo) и
 *  план дропа подпапок (duopulse-242). */
let allGroups: BookmarkGroupInfo[] = [];

/** Порядок закладок панели после drag&drop (чистая, тестится): dragged
 * вынимается и вставляется на индекс at (0 = верх, клампится). */
export function panelReorder(urls: string[], dragged: string, at: number): string[] {
  const rest = urls.filter((u) => u !== dragged);
  const to = Math.max(0, Math.min(at, rest.length));
  rest.splice(to, 0, dragged);
  return rest;
}

/** Открыть панель: группа из query, обработчики + первый рендер (вызов из
 *  panel-boot; webview панели одноразовый — слушатели вешаются один раз). */
export function openBmFolderPanel(): void {
  const g = Number(new URLSearchParams(location.search).get("group"));
  if (!Number.isFinite(g)) return;
  fly = panelKind() === "bmsub";
  stack = [g];
  initBmFolderPanel();
  void renderPanel();
}

/** Рендер содержимого текущей группы стека. */
async function renderPanel(): Promise<void> {
  const cur = stack[stack.length - 1];
  closeSubFlyout(); // duopulse-313: вылет живёт, пока жива строка под курсором
  try {
    const { groups } = await bridge.history.groupList();
    const curGroup = groups.find((g) => g.id === cur);
    if (!curGroup) {
      // группу удалили со страницы управления — на уровень выше (или выход)
      stack.pop();
      if (stack.length === 0) {
        closePanel();
        return;
      }
      await renderPanel();
      return;
    }
    openGroup = curGroup;
    allGroups = groups;
    const kids = groups
      .filter((g) => g.parentId === cur)
      .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
    const { bookmarks } = await bridge.history.bookmarkList({
      query: null,
      groupId: cur,
      offset: 0,
      limit: 500,
    });
    renderRows(curGroup, groups, kids, bookmarks);
  } catch (e) {
    err(e);
  }
}

/** Разметка панели: крошка-«назад», подгруппы, закладки. */
function renderRows(
  cur: BookmarkGroupInfo,
  groups: BookmarkGroupInfo[],
  kids: BookmarkGroupInfo[],
  bookmarks: HistoryBookmark[],
): void {
  const el = panel();
  el.replaceChildren();
  // имена для инлайн-правки (duopulse-149) — рендер уже без адреса-фолбэка
  bmTitleByUrl = new Map(bookmarks.map((b) => [b.url, b.title.trim()]));
  subNameById = new Map(kids.map((k) => [k.id, k.name]));
  const parent = cur.parentId != null ? groups.find((g) => g.id === cur.parentId) : undefined;
  if (parent && !fly) {
    // вылет (duopulse-313) без крошки: он и так — содержимое строки панели
    const back = document.createElement("button");
    back.type = "button";
    back.className = "bm-row bm-back";
    back.innerHTML =
      '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.5 5.5 8l4.5 4.5"/></svg>';
    const label = document.createElement("span");
    label.className = "bm-label";
    label.textContent = parent.name;
    back.append(label);
    back.addEventListener("click", () => {
      stack.pop();
      void renderPanel();
    });
    el.append(back);
  }
  for (const k of kids) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "bm-row bm-sub";
    row.dataset.sub = String(k.id);
    row.draggable = true; // duopulse-242: подпапку можно перетащить — рядом,
    // внутрь соседки и ВЫНЕСТИ наружу (крошка «‹ родитель» / строка)
    row.innerHTML =
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M1.8 4.2c0-.6.5-1.1 1.1-1.1h3l1.4 1.6h5.8c.6 0 1.1.5 1.1 1.1v6.9c0 .6-.5 1.1-1.1 1.1H2.9c-.6 0-1.1-.5-1.1-1.1z"/></svg>';
    const label = document.createElement("span");
    label.className = "bm-label";
    label.textContent = k.name;
    const chev = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    chev.setAttribute("class", "bm-chev");
    chev.setAttribute("viewBox", "0 0 16 16");
    chev.setAttribute("width", "12");
    chev.setAttribute("height", "12");
    chev.setAttribute("fill", "none");
    chev.setAttribute("stroke", "currentColor");
    chev.setAttribute("stroke-width", "2");
    chev.setAttribute("stroke-linecap", "round");
    chev.setAttribute("stroke-linejoin", "round");
    chev.innerHTML = '<path d="M6 3.5 10.5 8 6 12.5"/>';
    row.append(label, chev);
    row.addEventListener("click", () => {
      if (fly) {
        // duopulse-313: подпапка внутри вылета — спуск в ОСНОВНОЙ панели
        void emit("bm-sub-enter", { groupId: k.id, parentId: k.parentId }).catch(err);
        return;
      }
      stack.push(k.id); // клик по строке — как прежде: спуск внутрь
      void renderPanel();
    });
    el.append(row);
  }
  if (kids.length > 0) {
    const sep = document.createElement("div");
    sep.className = "bm-sep";
    el.append(sep);
  }
  if (bookmarks.length === 0 && kids.length === 0) {
    const empty = document.createElement("div");
    empty.className = "bm-row bm-empty";
    empty.textContent = t("Папка пуста");
    el.append(empty);
    return;
  }
  for (const b of bookmarks) {
    const view = chipView(b); // подпись может быть пустой (duopulse-149)
    const host = badgeHost(b.url);
    const row = document.createElement("button");
    row.type = "button";
    row.className = "bm-row";
    row.dataset.url = b.url;
    row.draggable = true; // перестановка внутри папки / перенос в подгруппу
    const ico = document.createElement("i");
    ico.className = "bm-ico";
    ico.textContent = badgeLetter(view.label, host);
    ico.style.background = `linear-gradient(145deg, hsl(${badgeHue(host || b.url)} 46% 46%), hsl(${badgeHue(host || b.url)} 46% 33%))`;
    applyFavicon(ico, b.url); // фавикон сайта поверх бейджа (duopulse-155)
    const label = document.createElement("span");
    label.className = "bm-label";
    label.textContent = view.label;
    const site = document.createElement("span");
    site.className = "bm-host";
    site.textContent = host || new URL(b.url).protocol.replace(":", "");
    row.append(ico, label, site);
    row.title = view.tooltip;
    el.append(row);
  }
  // duopulse-331: строка сортировки внизу панели (и вылета) — в папке с ≥2
  // закладками (bmSortRowInPanel — тот же факт, что у высоты панели)
  if (bmSortRowInPanel(bookmarks.length)) {
    const sep2 = document.createElement("div");
    sep2.className = "bm-sep";
    const sort = document.createElement("button");
    sort.type = "button";
    sort.className = "bm-row bm-sort";
    sort.dataset.sortBy = cur.sortBy;
    sort.title = t("Сортировка");
    sort.innerHTML =
      '<svg class="bm-sort-ico" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 3v10M5 13l-2.5-2.5M5 13l2.5-2.5M11 13V3M11 3 8.5 5.5M11 3l2.5 2.5"/></svg>' +
      '<svg class="bm-chev" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6l5 5 5-5"/></svg>';
    const label = document.createElement("span");
    label.className = "bm-label";
    label.textContent = bmSortLabel(cur.sortBy);
    sort.insertBefore(label, sort.querySelector(".bm-chev"));
    sort.addEventListener("click", (e) => {
      // клавиатурный активация (Enter/пробел) — точка (0,0): меню у строки
      let x = e.clientX;
      let y = e.clientY;
      if (!x && !y) {
        const r = sort.getBoundingClientRect();
        x = r.left + 12;
        y = r.bottom - 4;
      }
      showSortMenu(x, y);
    });
    el.append(sep2, sort);
  }
}

/** Тянутая закладка (url) — маркеры вставки и подгруппы-цели. */
let dragUrl = "";
/** Тянутая подпапка (id группы, duopulse-242): перестановка среди сестёр,
 *  вложение в соседку, вынос наружу крошкой «‹ родитель» или на строку. */
let dragSubId: number | null = null;
/** Имена закладок последнего рендера (стартовое значение input правки). */
let bmTitleByUrl = new Map<string, string>();
/** Имена подпапок последнего рендера (правка из меню bmsub, duopulse-242). */
let subNameById = new Map<number, string>();

/** Подписи режимов сортировки папки (duopulse-331) — те же строки, что у
 *  селекта группы страницы управления (словари общие). */
const BM_SORT_LABELS: Record<string, string> = {
  manual: "Вручную",
  title: "По алфавиту",
  title_desc: "По алфавиту (обратно)",
  added: "По дате добавления (сначала новые)",
  added_asc: "По дате добавления (сначала старые)",
};

/** Текст строки сортировки (чистая, тестится): «Сортировка: по алфавиту»;
 *  неизвестный/пустой режим читается как ручной. */
export function bmSortLabel(mode: string | null | undefined): string {
  return `${t("Сортировка")}: ${t(BM_SORT_LABELS[mode ?? "manual"] ?? BM_SORT_LABELS.manual)}`;
}

/** Можно ли создать подгруппу в открытой папке (duopulse-173): дерево
 *  групп ≤ 3 уровней — внутри подгруппы 3-го уровня уже нельзя. */
export function canNestSections(depth: number | null | undefined): boolean {
  return (depth ?? 1) < 3;
}

/** Показать меню строки закладки (duopulse-189): нативный popup поверх всех
 * webview — «Создать раздел…» (если дерево позволяет), «Переименовать…»,
 * «Удалить закладку». x/y — локальные координаты панели: Core прибавляет
 * позицию панель-webview в окне (ui_menu_open); выбор пункта возвращается
 * событием menu-action в панель (обработчик в initBmFolderPanel). */
function showRowMenu(url: string, x: number, y: number): void {
  openOverlayMenu("bmrow", x, y, {
    url,
    canNest: canNestSections(openGroup?.depth),
  });
}

/** Показать меню пустого места панели (duopulse-173): клик мимо закладки —
 *  пустое место, подгруппа, крошка «‹ родитель» — один пункт «Создать
 *  раздел…» для открытой папки (нативный popup, duopulse-189). */
function showSectionMenu(x: number, y: number): void {
  openOverlayMenu("bmsection", x, y, sortPayload());
}

/** Открытая папка и её текущий режим сортировки — payload меню (duopulse-331):
 *  Core строит чекбоксы по нему, id пункта несёт группу и режим. */
function sortPayload(): { groupId: number; sortBy: string } {
  return { groupId: stack[stack.length - 1] ?? -1, sortBy: openGroup?.sortBy ?? "manual" };
}

/** Меню СТРОКИ сортировки (duopulse-331): нативный popup пяти режимов
 *  (kind bmsort) — клик и правый клик по строке. */
function showSortMenu(x: number, y: number): void {
  openOverlayMenu("bmsort", x, y, sortPayload());
}

/** Создать подгруппу внутри открытой папки (duopulse-173): уникальное имя
 *  «Новый раздел» (group_add отклоняет дубликаты), после рендера — сразу
 *  инлайн-правка имени на новой строке (Enter — сохранить, Escape —
 *  оставить имя по умолчанию, как у новой папки строки). */
async function createSection(afterId?: number): Promise<void> {
  // duopulse-332: с afterId раздел создаётся соседом ПОД подпапкой afterId
  // (меню подпапки bmsub:section) — родитель её, а не открытая папка
  let gid: number | null | undefined = stack[stack.length - 1];
  if (afterId !== undefined) {
    const sub = allGroups.find((g) => g.id === afterId);
    if (!sub) return; // строка ушла (дерево изменилось, пока было открыто меню)
    gid = sub.parentId;
    // сосед той же глубины — потолок вложенности мешает лишь папке 3-го уровня
    const parent = allGroups.find((g) => g.id === gid);
    if (!parent || !canNestSections(parent.depth)) return;
  }
  if (gid == null) return;
  try {
    const { groups } = await bridge.history.groupList();
    // duopulse-306: уникальность — среди СИБЛИНГОВ (детей этой папки):
    // одинаковые имена в разных родителях разрешены
    const name = uniqueGroupName(
      t("Новый раздел"),
      groups.filter((g) => g.parentId === gid).map((g) => g.name),
    );
    const g = await bridge.history.groupAdd(
      afterId === undefined ? { name, parentId: gid } : { name, parentId: gid, afterId },
    );
    await renderPanel();
    const row = panel().querySelector<HTMLElement>(`.bm-sub[data-sub="${g.id}"]`);
    row &&
      beginInlineRename({
        host: row,
        initial: name,
        allowEmpty: false, // раздел без имени не виден в дереве
        ariaLabel: t("Создать раздел"),
        save: (title) => {
          void bridge.history
            .groupRename({ id: g.id, name: title })
            .then(renderPanel)
            .catch((e2) => {
              err(e2);
              bmSaveError(e2); // duopulse-303: тихий откат правки — видимо
              void renderPanel();
            });
        },
      });
  } catch (e) {
    err(e);
    bmSaveError(e); // duopulse-303: тихий провал — видимо
    await renderPanel();
  }
}

/** duopulse-313: машина наведения ВЫЛЕТА подпапки (без DOM — bm-hover.ts, та
 *  же, что открывает меню папок строки): курсор на строке подпапки — вылет
 *  содержимого рядом с панелью; курсор ушёл и со строки, и с вылета — закрылся;
 *  соседняя подпапка переключает сразу. */
let subHover: FolderHoverMenu | null = null;
/** Строка подпапки под курсором (делегированный hover). */
let hoverSub: HTMLElement | null = null;

function initSubHover(): void {
  subHover = new FolderHoverMenu(
    {
      set: (fn, ms) => window.setTimeout(fn, ms),
      clear: (id) => window.clearTimeout(id),
    },
    (o: HoverOutcome) => {
      if (o.act === "open") showSubFlyout(o.id);
      else if (o.act === "close") hideSubFlyout();
    },
  );
  panel().addEventListener("pointerover", (e) => {
    const sub = (e.target as HTMLElement).closest<HTMLElement>(".bm-sub");
    if (sub === hoverSub) return;
    hoverSub = sub;
    // координаты — машине: pointerover в точке дропа после dragend
    // синтетический, вылета не открывает (duopulse-332)
    subHover?.enter(sub ? Number(sub.dataset.sub) : null, { x: e.clientX, y: e.clientY });
  });
  // точка курсора тяги (свой drag или внешний — со строки) — машине вылета:
  // по ней после dragend отличаем синтетический pointerover приёмника дропа
  // от настоящего движения (duopulse-332; раньше вылет после тяги молчал,
  // пока курсор не уходил из панели — а после дропа он остаётся в ней)
  document.addEventListener("dragover", (e) => subHover?.dragAt(e.clientX, e.clientY));
  // прокрутка панели уводит строки из-под вылета — гасим (вернётся по новому
  // наведению); перерисовка гасит в renderPanel
  panel().addEventListener("scroll", closeSubFlyout, { passive: true });
  // вылет — отдельный webview: докладывает «курсор на мне» событием bm-sub-hover
  void listen<boolean>("bm-sub-hover", (ev) => subHover?.panel(!!ev.payload));
  // клик по подпапке ВНУТРИ вылета — спуск в основной панели (двумя уровнями:
  // сама подпапка + выбранная), строка панели под ней уже не та — вылет гаснет
  void listen<{ groupId?: unknown; parentId?: unknown }>("bm-sub-enter", (ev) => {
    const gid = Number(ev.payload?.groupId);
    const pid = Number(ev.payload?.parentId);
    const sub = allGroups.find((x) => x.id === pid);
    if (!Number.isFinite(gid) || !sub || sub.parentId !== stack[stack.length - 1]) return;
    stack.push(pid, gid);
    void renderPanel();
  });
}

/** Показать вылет подпапки: уровень её строки, высота по содержимому (та же
 *  формула, что меряет панель, — duopulse-155); сторону и кламп решает Core. */
function showSubFlyout(id: number): void {
  const row = panel().querySelector<HTMLElement>(`.bm-sub[data-sub="${id}"]`);
  const g = allGroups.find((x) => x.id === id);
  if (!row || !g) return;
  const kids = allGroups.filter((x) => x.parentId === id).length;
  showSubPanel(id, Math.round(row.getBoundingClientRect().top), bmFolderPanelHeight(false, kids, g.count));
}

/** Исход «close» самой машины (курсор ушёл и со строки, и с вылета). */
function hideSubFlyout(): void {
  hideSubPanel();
}

/** Закрыть вылет извне (клик по строке — спуск, перерисовка, прокрутка, тяга):
 *  машина сбрасывается — строка под курсором откроет его заново лишь после
 *  нового наведения. */
function closeSubFlyout(): void {
  if (!subHover?.opened) return;
  subHover.closed();
  hideSubFlyout();
}

/** Обработчики панели: клики/средний клик, drag&drop (вешаются один раз —
 *  панель перерисовывает только детей). */
/** Метка этого webview (панель папки либо её вылет) — сверка с подписью
 *  действия меню (`caller`, duopulse-332). */
const ownLabel = (): string => {
  try {
    return getCurrentWebview().label;
  } catch {
    return ""; // тесты без Tauri-метаданных
  }
};

let inited = false;
export function initBmFolderPanel(): void {
  if (inited) return;
  inited = true;
  // duopulse-258: фоновое слияние закладок перечитывает открытую папку —
  // пришедшие/ушедшие закладки и подпапки видны сразу; во время тяги не трогаем
  void listen(bridge.events.historyChanged, () => {
    if (dragUrl === "" && dragSubId === null) void renderPanel();
  });
  // duopulse-310: курсор над панелью — доклад строке закладок (панель —
  // отдельный webview, её pointer-события в строку не приходят): наведённое
  // меню папки живёт, пока курсор на панели, и уходит, когда он её покинул.
  // Первый доклад — по факту: курсор мог уже стоять на панели, когда её
  // бандл загрузился
  const reportHover = (over: boolean): void => {
    void emit("bm-folder-hover", over).catch(err);
    // duopulse-313: вылет — часть меню (строке: курсор на панели) и сам
    // докладывает панели, что курсор на нём (держит наведённый вылет)
    if (fly) void emit("bm-sub-hover", over).catch(err);
  };
  document.addEventListener("pointerenter", () => reportHover(true));
  document.addEventListener("pointerleave", () => {
    reportHover(false);
    hoverSub = null;
    subHover?.leave();
  });
  let under = false;
  try {
    under = document.documentElement.matches(":hover");
  } catch {
    under = false;
  }
  // вылет под курсором не рождается (он рядом со строкой панели): доклад
  // «покинут» на старте гасил бы наведённое меню прежде, чем курсор дойдёт
  if (under || !fly) reportHover(under);
  // duopulse-317: во время drag&drop pointer-события в панель не приходят —
  // их забирает drag-сессия, а взведённый на хвате close-таймер строки гасил
  // окно посреди перетаскивания (жалоба: «указатель перетаскивания
  // появляется, но исчезает само окно»). Курсор над панелью строке докладываем
  // из dragenter/dragover (dragleave — только уход из окна, не между узлами)
  let dragHoverPushed = false;
  const pushDragHover = (over: boolean): void => {
    if (dragHoverPushed === over) return;
    dragHoverPushed = over;
    void emit("bm-folder-hover", over).catch(err);
  };
  document.addEventListener("dragenter", () => pushDragHover(true));
  document.addEventListener("dragover", () => pushDragHover(true));
  document.addEventListener("dragleave", (e) => {
    if (e.relatedTarget) return; // переход между узлами — окно не покидали
    pushDragHover(false);
  });
  if (fly) {
    // навели другую подпапку — Core переставил вылет и прислал её группу
    void listen<{ groupId?: unknown }>("bm-sub-show", (ev) => {
      const g = Number(ev.payload?.groupId);
      if (!Number.isFinite(g) || g === stack[0]) return;
      stack = [g];
      panel().replaceChildren();
      void renderPanel();
    });
  } else {
    initSubHover();
  }
  // сайт сменил иконку (duopulse-310): сеансный кэш значков — новый, строки
  // перерисовываются с ней
  void listen<HistoryFaviconChanged>(bridge.events.historyFaviconChanged, (ev) => {
    applyFaviconChanged(ev.payload.host, ev.payload.icon);
    if (dragUrl === "" && dragSubId === null) void renderPanel();
  });
  // Выбор пункта нативного меню панели (duopulse-189): Core адресует событие
  // панель-webview («bmrow»/«bmsection»); чужие виды сюда не приходят, но
  // фильтр оставляем — слушатель общий у UI-бандла.
  onOverlayMenuAction((a) => {
    if (a.menu !== "bmrow" && a.menu !== "bmsection" && a.menu !== "bmsub") return;
    // duopulse-332: «menu-action» приходит ВООБЩЕ всем webview с listen()
    // (Tauri: слушатель с целью Any получает любое событие с этим именем —
    // emit_to конкретного webview его не отсекает). При открытой панели И
    // вылете пункт меню вылета исполнялся в обеих: раздел создавался дважды
    // («подпапка уже есть»), откат ошибки перерисовывал вылет и закрывал поле
    // имени; «Открыть в новой вкладке» из вылета открывал две вкладки. Core
    // подписывает действие меткой webview, открывшего меню — исполняет только он
    if (typeof a.caller === "string" && a.caller !== ownLabel()) return;
    // меню подпапки (duopulse-242): «Переместить на уровень выше» — главный
    // выход из вложенности без drag&drop (жалоба: «не могу забрать папку
    // назад»); «Переименовать…» — инлайн; «Удалить папку» — как у папок строки
    if (a.menu === "bmsub") {
      const id = typeof a.groupId === "number" ? a.groupId : -1;
      // строка обязана быть в ЭТОЙ панели (подпись caller выше — первичный фильтр)
      if (!panel().querySelector(`.bm-sub[data-sub="${id}"]`)) return;
      if (a.act === "up") {
        void moveSubUp(id);
        return;
      }
      // duopulse-332: «Создать раздел…» соседом сразу под этой подпапкой
      if (a.act === "section") {
        void createSection(id);
        return;
      }
      if (a.act === "delete") {
        void deleteSub(id);
        return;
      }
      if (a.act === "rename") {
        const row = panel().querySelector<HTMLElement>(`.bm-sub[data-sub="${id}"]`);
        if (!row) return; // строка ушла (панель перерисовалась) — тишина
        beginInlineRename({
          host: row,
          initial: subNameById.get(id) ?? "",
          allowEmpty: false, // папка без имени не видна в дереве
          ariaLabel: t("Переименовать группу"),
          save: (title) => {
            void bridge.history
              .groupRename({ id, name: title })
              .then(renderPanel)
              .catch((e2) => {
                err(e2);
                bmSaveError(e2); // duopulse-303: тихий откат правки — видимо
                void renderPanel();
              });
          },
        });
      }
      return;
    }
    // duopulse-331: режим сортировки открытой папки (строка сортировки или
    // подменю пустого места) — живой sort_by группы; панель перечитывает
    // список уже в новом порядке
    if (a.menu === "bmsection" && a.act === "sort") {
      const gid = typeof a.groupId === "number" ? a.groupId : -1;
      const mode = typeof a.sortBy === "string" ? a.sortBy : "manual";
      if (gid < 0) return;
      void bridge.history
        .groupSetSort({ id: gid, sortBy: mode })
        .then(renderPanel)
        .catch((e2) => {
          err(e2);
          void renderPanel();
        });
      return;
    }
    if (a.menu === "bmsection" || a.act === "section") {
      void createSection();
      return;
    }
    const url = typeof a.url === "string" ? a.url : "";
    if (!url) return;
    // duopulse-273: «Открыть в новой вкладке» и «Открыть в новом окне» — как у
    // чипа строки (268, жалоба Артёма: «вверху такая кнопка есть, в папочках
    // нету»): вкладка — tabs.open, окно — окно приложения без хрома
    // (webapps.open_ephemeral, установленному сайту — его окно); панель
    // закрывается, как после клика/среднего клика по строке.
    if (a.act === "opentab") {
      void bridge.tabs
        .open({ url })
        .then(closePanel)
        .catch(err);
      return;
    }
    if (a.act === "openwin") {
      void bridge.webapps
        .openEphemeral({ url, title: bmTitleByUrl.get(url) ?? "" })
        .then(closePanel)
        .catch(err);
      return;
    }
    if (a.act === "rename") {
      const row = [...panel().querySelectorAll<HTMLElement>(".bm-row[data-url]")].find(
        (el) => el.dataset.url === url,
      );
      if (!row) return; // строка ушла (панель перерисовалась) — тишина
      beginInlineRename({
        host: row,
        initial: bmTitleByUrl.get(url) ?? "",
        allowEmpty: true, // пустое имя — только бейдж (как чип-значок строки)
        ariaLabel: t("Переименовать закладку"),
        save: (title) => {
          void bridge.history
            .bookmarkUpdate({ url, title })
            .then(renderPanel)
            .catch((e2) => {
              err(e2);
              bmSaveError(e2); // duopulse-303: тихий откат правки — видимо
              void renderPanel();
            });
        },
      });
      return;
    }
    if (a.act === "delete") {
      void bridge.history
        .bookmarkRemove({ url })
        .then(renderPanel)
        .catch((e2) => {
          err(e2);
          void renderPanel();
        });
    }
  });
  panel().addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest("input")) return; // правка имени
    const row = (e.target as HTMLElement).closest<HTMLElement>(".bm-row[data-url]");
    const url = row?.dataset.url;
    if (url) {
      void bridge.nav
        .navigate({ url })
        .then(closePanel)
        .catch(err);
    }
  });
  // средний клик — новая вкладка (как по чипу строки)
  panel().addEventListener("auxclick", (e) => {
    if (e.button !== 1) return;
    if ((e.target as HTMLElement).closest("input")) return;
    const row = (e.target as HTMLElement).closest<HTMLElement>(".bm-row[data-url]");
    const url = row?.dataset.url;
    if (url) {
      e.preventDefault();
      void bridge.tabs
        .open({ url })
        .then(closePanel)
        .catch(err);
    }
  });
  // правый клик — нативное меню закладки (duopulse-189): «Создать раздел…»
  // / «Переименовать…» / «Удалить закладку» — системный popup поверх всех
  // webview (HTML-меню пряталось за видео у коротких папок, duopulse-189).
  // Правый клик по ПОДПАПКЕ — своё меню bmsub (duopulse-242): переименовать,
  // вынести на уровень выше, удалить; раньше меню у подпапки не было вовсе —
  // клик по ней предлагал «Создать раздел…» из меню пустого места. Клик мимо
  // закладок — «Создать раздел…» в открытой папке (duopulse-173)
  panel().addEventListener("contextmenu", (e) => {
    if ((e.target as HTMLElement).closest("input")) return; // правка имени
    const sub = (e.target as HTMLElement).closest<HTMLElement>(".bm-sub");
    if (sub) {
      e.preventDefault();
      openOverlayMenu("bmsub", e.clientX, e.clientY, { id: Number(sub.dataset.sub) });
      return;
    }
    const row = (e.target as HTMLElement).closest<HTMLElement>(".bm-row[data-url]");
    if (row) {
      e.preventDefault();
      showRowMenu(row.dataset.url as string, e.clientX, e.clientY);
      return;
    }
    // duopulse-331: правый клик по строке сортировки — её меню (на 3-м
    // уровне дерева меню пустого места нет, а сортировать папку можно)
    if ((e.target as HTMLElement).closest(".bm-sort")) {
      e.preventDefault();
      showSortMenu(e.clientX, e.clientY);
      return;
    }
    if (!canNestSections(openGroup?.depth)) return; // 3-й уровень — нельзя
    e.preventDefault();
    showSectionMenu(e.clientX, e.clientY);
  });
  panel().addEventListener("dragstart", (e) => {
    // duopulse-317: строка не видит dragstart панели (другой webview) —
    // сообщаем событием: машина гасит close-таймеры, наведение молчит
    void emit("bm-folder-drag", true).catch(err);
    // duopulse-313: во время тяги вылет по наведению молчит (до ухода курсора)
    subHover?.dragging(true);
    closeSubFlyout();
    const sub = (e.target as HTMLElement).closest<HTMLElement>(".bm-sub");
    if (sub) {
      dragSubId = Number(sub.dataset.sub);
      sub.classList.add("dragging");
      // payload для приёмников в ДРУГИХ webview (строка закладок): id папки
      // — по MIME-типу приёмник заранее показывает краевые зоны (duopulse-242)
      e.dataTransfer?.setData(BM_FOLDER_MIME, JSON.stringify({ folder: dragSubId }));
      if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
      return;
    }
    const row = (e.target as HTMLElement).closest<HTMLElement>(".bm-row[data-url]");
    const url = row?.dataset.url;
    if (!url) return;
    dragUrl = url;
    row?.classList.add("dragging");
    // payload для приёмников в ДРУГИХ webview (строка закладок): url +
    // текущая группа — источник, чтобы перенос снимал членство здесь
    e.dataTransfer?.setData(
      BM_DRAG_MIME,
      JSON.stringify({ url, group: stack[stack.length - 1] ?? null }),
    );
    e.dataTransfer?.setData("text/plain", url);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
  });
  panel().addEventListener("dragover", (e) => {
    // внешний drag (другой webview, duopulse-160/242): закладка — подгруппа
    // или сама папка; ПАПКА — как своя подпапка: краевые зоны, вынос крошкой
    const types = e.dataTransfer ? [...e.dataTransfer.types] : [];
    const extFolder = !dragUrl && dragSubId === null && isExternalFolderDrag(types);
    const external = !dragUrl && dragSubId === null && isExternalBmDrag(types);
    if (!dragUrl && dragSubId === null && !extFolder && !external) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    clearMarks("insert");
    const sub = (e.target as HTMLElement).closest<HTMLElement>(".bm-sub");
    const back = (e.target as HTMLElement).closest<HTMLElement>(".bm-back");
    // ПАПКА (своя подпапка или внешняя, duopulse-242): крошка — вынос на
    // уровень выше; соседка — края «рядом»/середина «внутрь»; фон — конец
    // подпапок (своя) или перенос в открытую папку (внешняя, рамка панели)
    if (dragSubId !== null || extFolder) {
      if (back) {
        back.classList.add("drop-target");
        return;
      }
      if (sub) {
        const r = sub.getBoundingClientRect();
        const zone = dropEdge(e.clientY - r.top, r.height);
        if (zone === "into") {
          const ok =
            extFolder ||
            (dragSubId !== null && canGroupMoveTo(allGroups, dragSubId, Number(sub.dataset.sub)));
          if (ok) sub.classList.add("drop-target");
        } else if (dragSubId === null || Number(sub.dataset.sub) !== dragSubId) {
          sub.classList.add(zone === "before" ? "drop-before" : "drop-after");
        }
        return;
      }
      if (dragSubId !== null) {
        const subs = [...panel().querySelectorAll<HTMLElement>(".bm-sub")];
        subs[subs.length - 1]?.classList.add("drop-after");
      } else {
        panel().classList.add("drop-root");
      }
      return;
    }
    if (sub) {
      // закладка (своя или внешняя) над подгруппой — перенос в неё
      sub.classList.add("drop-target");
      return;
    }
    if (external) {
      // внешняя закладка мимо подпапок — перенос в саму папку (в конец):
      // рамка вокруг панели, раньше подсветки не было вовсе (duopulse-242)
      panel().classList.add("drop-root");
      return;
    }
    // маркер-вставка у первой строки ниже курсора (вертикальный список)
    const rows = [...panel().querySelectorAll<HTMLElement>(".bm-row[data-url]")];
    const next = rows.find((el) => {
      const r = el.getBoundingClientRect();
      return r.top + r.height / 2 > e.clientY;
    });
    (next ?? rows[rows.length - 1])?.classList.add(next ? "drop-before" : "drop-after");
  });
  panel().addEventListener("drop", (e) => {
    if (!dragUrl && dragSubId === null && !e.dataTransfer) return;
    const types = e.dataTransfer ? [...e.dataTransfer.types] : [];
    const extFolder = !dragUrl && dragSubId === null && isExternalFolderDrag(types);
    const sub = (e.target as HTMLElement).closest<HTMLElement>(".bm-sub");
    const back = (e.target as HTMLElement).closest<HTMLElement>(".bm-back");
    const cur = stack[stack.length - 1] ?? -1;
    // ПАПКА: своя подпапка (duopulse-242) или внешняя (строка → панель)
    if (dragSubId !== null || extFolder) {
      const fid = dragSubId ?? parseDragFolder((m) => e.dataTransfer?.getData(m) ?? "");
      dragSubId = null;
      if (fid === null) return;
      e.preventDefault();
      clearMarks();
      const own = allGroups.filter((g) => (g.parentId ?? null) === cur).map((g) => g.id);
      if (back) {
        // крошка «‹ родитель»: вынести папку на уровень выше открытой
        void applyFolderPlacement(fid, { parent: openGroup?.parentId ?? null, beforeId: null });
        return;
      }
      if (sub) {
        const r = sub.getBoundingClientRect();
        const zone = dropEdge(e.clientY - r.top, r.height);
        void applyFolderPlacement(fid, folderPlacement(zone, cur, own, Number(sub.dataset.sub)));
        return;
      }
      // фон/строки закладок: своя — в конец подпапок, внешняя — в папку
      void applyFolderPlacement(fid, { parent: cur, beforeId: null });
      return;
    }
    // внешний drag закладки (чип строки, duopulse-160): подгруппа — перенос в неё,
    // любое другое место панели — перенос в саму папку (в конец)
    if (!dragUrl) {
      const payload = parseDragPayload((m) => e.dataTransfer?.getData(m) ?? "");
      if (!payload) return;
      e.preventDefault();
      clearMarks();
      const target = sub ? Number(sub.dataset.sub) : (stack[stack.length - 1] ?? -1);
      if (Number.isFinite(target) && target >= 0)
        void moveBookmark(payload.url, target, payload.fromGroup);
      return;
    }
    e.preventDefault();
    const url = dragUrl;
    dragUrl = "";
    clearMarks();
    if (sub) {
      void moveBookmark(url, Number(sub.dataset.sub));
      return;
    }
    const rows = [...panel().querySelectorAll<HTMLElement>(".bm-row[data-url]")];
    const next = rows.find((el) => {
      const r = el.getBoundingClientRect();
      return r.top + r.height / 2 > e.clientY;
    });
    const rest = rows.map((el) => el.dataset.url as string).filter((u) => u !== url);
    // позиция в новом списке: перед next (после вынимания) либо в конец
    const at = next ? rest.indexOf(next.dataset.url as string) : rest.length;
    if (at >= 0) void reorderBookmark(url, at);
  });
  panel().addEventListener("dragend", () => {
    dragUrl = "";
    dragSubId = null;
    clearMarks();
    subHover?.dragging(false); // duopulse-313/332: снова после сдвига курсора с точки дропа
    // duopulse-317: тяга панели кончилась — строка снова живёт по правилам
    // наведения (курсор ни на папке, ни на панели — меню уходит само)
    void emit("bm-folder-drag", false).catch(err);
    // дроп мог упасть в ДРУГОЙ webview (строка закладок) и переложить папку
    // — панель перерисуется по факту (duopulse-242, раньше устаревала)
    void renderPanel();
  });
}

/** Снять подсветки: mark="insert" — только маркеры (каждый dragover). */
function clearMarks(mark: "insert" | "all" = "all"): void {
  for (const el of panel().querySelectorAll(".bm-row.drop-before, .bm-row.drop-after")) {
    el.classList.remove("drop-before", "drop-after");
  }
  panel().classList.remove("drop-root"); // рамка «в открытую папку» (duopulse-242)
  if (mark === "all") {
    for (const el of panel().querySelectorAll(".bm-row.drop-target")) {
      el.classList.remove("drop-target"); // подгруппы И крошка «‹ родитель»
    }
    panel().querySelector(".bm-row.dragging")?.classList.remove("dragging");
  }
}

/** Переставить закладку внутри папки; ручной порядок — предусловие
 *  (иначе сортировка по имени/дате скроет правку), первая перестановка
 *  переводит папку на manual. */
async function reorderBookmark(url: string, at: number): Promise<void> {
  const gid = stack[stack.length - 1];
  try {
    const { groups } = await bridge.history.groupList();
    const g = groups.find((x) => x.id === gid);
    if (g && g.sortBy !== "manual") {
      await bridge.history.groupSetSort({ id: gid, sortBy: "manual" });
    }
    await bridge.history.bookmarkMove({ url, groupId: gid, position: at });
    await renderPanel();
  } catch (e) {
    err(e);
    await renderPanel();
  }
}

/** Переложить закладку в подгруппу (drop на строку подгруппы): членство в
 *  текущей папке снимается (перенос, как у чипа строки на папку). fromGroup
 *  известен у внешнего drags (чип строки, duopulse-160) — снимаем его. */
async function moveBookmark(
  url: string,
  target: number,
  fromGroup: number | null = null,
): Promise<void> {
  const gid = stack[stack.length - 1];
  try {
    const src = fromGroup ?? gid;
    if (src !== target) {
      await bridge.history.groupToggleBookmark({ url, groupId: src, on: false });
    }
    await bridge.history.groupToggleBookmark({ url, groupId: target, on: true });
    await renderPanel();
  } catch (e) {
    err(e);
    await renderPanel();
  }
}

/** Исполнить план дропа/выноса ПАПКИ в панели (duopulse-242): «внутрь» —
 *  перенос под родителя-цель (group_move ставит в конец, проверки дерева);
 *  «рядом»/вынос — если родитель чужой, сперва перенос под нового родителя,
 *  затем перестановка перед beforeId. Провал проверки — молча ничего (рамка
 *  подсветки обманывать не должна). */
async function applyFolderPlacement(
  fid: number,
  place: { parent: number | null; beforeId: number | null },
): Promise<void> {
  try {
    const g = allGroups.find((x) => x.id === fid);
    if (!g || g.isDefault) return;
    if ((g.parentId ?? null) !== place.parent) {
      if (!canGroupMoveTo(allGroups, fid, place.parent)) return;
      await bridge.history.groupMove({ id: fid, parentId: place.parent });
    }
    if (place.beforeId !== null && place.beforeId !== fid) {
      await bridge.history.groupReorder({ id: fid, beforeId: place.beforeId });
    }
    await renderPanel();
  } catch (e) {
    err(e);
    await renderPanel();
  }
}

/** Вынести подпапку на уровень выше открытой (menu-action bmsub:up,
 *  duopulse-242): parent открытой папки — корень или общая с ней группа;
 *  вверх глубина только убывает, цикл невозможен (родитель — предок), но
 *  проверку оставляем на общих основаниях. */
async function moveSubUp(id: number): Promise<void> {
  const parent = openGroup?.parentId ?? null;
  try {
    if (!canGroupMoveTo(allGroups, id, parent)) return;
    await bridge.history.groupMove({ id, parentId: parent });
    await renderPanel();
  } catch (e) {
    err(e);
    await renderPanel();
  }
}

/** Удалить подпапку открытой папки (menu-action bmsub:delete, duopulse-242):
 *  Core сносит группу с подгруппами, закладки остаются без членства — как
 *  «Удалить группу» у папок строки (duopulse-163). */
async function deleteSub(id: number): Promise<void> {
  try {
    await bridge.history.groupRemove({ id });
    await renderPanel();
  } catch (e) {
    err(e);
    await renderPanel();
  }
}

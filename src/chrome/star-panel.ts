// DuoPulse — панель звёздочки «Добавить в избранное» (карточка duopulse-328,
// пожелание Артёма: «на windows при добавлении закладки выбор папок не очень
// красиво отображается и сложно понять, что к чему относится — сделай так же
// красиво, как в мобильной версии»). Прежде выбор был нативным popup muda
// (chrome_menu.rs): плоский список с подписями «Родитель › Ребёнок» —
// вложенность в нём не видна. Теперь — child-webview панель хрома (механизм
// duopulse-090, index.html?panel=star) с деревом групп как у мобильного
// шита (duopulse-309): отступ по глубине, направляющие линии, иконка папки
// (звезда у раздела по умолчанию), пометка «(по умолчанию)» мельче и
// акцентом, прокрутка длинного списка, «Новая группа…» с вводом имени прямо
// в панели (прежде пункт вёл на страницу управления).
//
// Разделение труда: renderStarPanel — чистый рендер разметки хоста; его
// зовёт и UI-webview (наполняет скрытый хост, чтобы открыть панель точного
// размера — star.ts), и сама панель (?url=/?title= открывшего + свежий
// список групп). Добавление закладки делает UI-webview (star.ts): панель
// шлёт то же событие «menu-action» {menu:"star", groupId, url, title}, что
// и прежнее нативное меню; адрес страницы панель несёт свой — вкладка могла
// смениться, пока панель была открыта.
import { emitTo } from "@tauri-apps/api/event";
import { bridge } from "../bridge";
import type { BookmarkGroupInfo } from "../bridge";
import { t } from "../i18n";
import { groupPath, groupTreeOrder } from "./groups-tree";
import { closePanel } from "./panel-window";

const err = (e: unknown): void => console.error("star-panel:", e);

/** Что закладываем: адрес — ключ закладки, заголовок — строка шапки. */
export interface StarPanelPage {
  title: string;
  url: string;
}

/** Данные разметки панели: страница + группы Core. */
export interface StarPanelData {
  page: StarPanelPage;
  groups: BookmarkGroupInfo[];
}

/** Шаг отступа дерева за уровень глубины, px (TREE_STEP мобильного шита). */
export const STAR_TREE_STEP = 18;

/** Адрес в одну строку с многоточием посередине (как в прежнем нативном
 *  меню): длинный URL не растягивает шапку, видны и хост, и конец пути. */
export function starShortUrl(url: string, max = 72): string {
  const chars = Array.from(url);
  if (chars.length <= max) return url;
  const head = Math.ceil(((max - 1) * 5) / 9);
  const tail = max - 1 - head;
  return `${chars.slice(0, head).join("")}…${chars.slice(chars.length - tail).join("")}`;
}

/** Направляющие строки дерева (геометрия мобильного treeMarks, duopulse-309):
 *  вертикали под предками, у которых есть ещё дети ниже, и уголок своей
 *  строки («├» — колонка детей тянется дальше, «└» — последний). Линии —
 *  на k·STAR_TREE_STEP + 7px от левого края (CSS .star-tree). */
export function starTreeMarks(ordered: BookmarkGroupInfo[], i: number): HTMLElement {
  const wrap = document.createElement("span");
  wrap.className = "star-tree";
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
    el.style.left = `${k * STAR_TREE_STEP + 7}px`;
    wrap.append(el);
  };
  const depth = ordered[i].depth;
  for (let l = 1; l < depth - 1; l++) if (continues(l)) line(l - 1, "");
  if (depth > 1) line(depth - 2, continues(depth - 1) ? "t" : "e");
  return wrap;
}

/** Разметка панели в хосте index.html (#starPanel): шапка «что закладываем»
 *  и дерево групп — корни по позиции, подгруппы следом за родителем, отступ
 *  и направляющие по глубине, путь раздела — в подсказке и aria-label. */
export function renderStarPanel(host: HTMLElement, data: StarPanelData): void {
  const page = host.querySelector<HTMLElement>("#starPanelPage");
  const urlEl = host.querySelector<HTMLElement>("#starPanelUrl");
  const list = host.querySelector<HTMLElement>("#starPanelList");
  if (!page || !urlEl || !list) return;
  const { title, url } = data.page;
  page.textContent = title || url;
  page.title = title;
  urlEl.textContent = starShortUrl(url);
  urlEl.title = url;
  list.replaceChildren();
  const ordered = groupTreeOrder(data.groups);
  ordered.forEach((g, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "star-panel-row";
    b.dataset.groupId = String(g.id);
    b.dataset.depth = String(g.depth);
    b.style.setProperty("--d", String(g.depth));
    if (g.isDefault) b.dataset.default = "";
    // duopulse-151: подгруппы — путь в подсказке и aria-label
    const path = groupPath(data.groups, g.id);
    b.title = path;
    // текст тот же, что в мобильном шите ({name} (по умолчанию)) — пометка
    // лишь мельче и акцентом; имя — во внутреннем span (многоточие без
    // обрезки самой строки: с overflow:hidden она сжималась как flex-элемент)
    const label = g.isDefault ? t("{name} (по умолчанию)", { name: g.name }) : g.name;
    const at = g.isDefault ? label.indexOf(g.name) : -1;
    const badgeText = at >= 0 ? label.slice(at + g.name.length) : "";
    b.setAttribute("aria-label", badgeText ? `${path}${badgeText}` : path);
    const name = document.createElement("span");
    name.className = "star-panel-name";
    if (badgeText) {
      const badge = document.createElement("span");
      badge.className = "star-panel-badge";
      badge.textContent = badgeText;
      name.append(document.createTextNode(label.slice(0, at + g.name.length)), badge);
    } else {
      name.textContent = label;
    }
    b.append(name, starTreeMarks(ordered, i));
    list.append(b);
  });
}

/** Открыть панель (вызов из panel-boot; webview панели одноразовый —
 *  слушатели вешаются один раз): страница — из ?url=/?title= (передал
 *  star.ts), группы — из Core. */
export function openStarPanel(): void {
  const host = document.getElementById("starPanel");
  const q = new URLSearchParams(location.search);
  const page: StarPanelPage = { title: q.get("title") ?? "", url: q.get("url") ?? "" };
  if (!host || !page.url) {
    closePanel(); // открыли без страницы — показывать нечего
    return;
  }
  wire(host, page);
  void render(host, page);
}

async function render(host: HTMLElement, page: StarPanelPage): Promise<void> {
  try {
    const { groups } = await bridge.history.groupList();
    renderStarPanel(host, { page, groups });
  } catch (e) {
    err(e);
  }
}

/** Выбор папки: добавление делает UI-webview (star.ts) — событие то же, что
 *  у прежнего нативного меню, с адресом страницы, для которой панель
 *  открылась (вкладка могла смениться, пока панель была открыта). */
function pick(groupId: number, page: StarPanelPage): void {
  void emitTo("main", "menu-action", {
    menu: "star",
    groupId,
    url: page.url,
    title: page.title,
  }).catch(err);
  closePanel();
}

function wire(host: HTMLElement, page: StarPanelPage): void {
  const list = host.querySelector<HTMLElement>("#starPanelList");
  const newBtn = host.querySelector<HTMLButtonElement>("#starPanelNew");
  const form = host.querySelector<HTMLFormElement>("#starPanelForm");
  const input = host.querySelector<HTMLInputElement>("#starPanelName");
  const cancel = host.querySelector<HTMLButtonElement>("#starPanelCancel");
  const submit = host.querySelector<HTMLButtonElement>("#starPanelForm button[type=submit]");
  const errorEl = host.querySelector<HTMLElement>("#starPanelError");
  if (!list || !newBtn || !form || !input || !cancel || !submit || !errorEl) return;

  list.addEventListener("click", (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>(".star-panel-row");
    if (row?.dataset.groupId) pick(Number(row.dataset.groupId), page);
  });

  // Клавиатура — как в нативном меню: стрелки ходят по строкам дерева
  // (по кругу), Home/End — края; Enter выбирает — кнопка строки срабатывает
  // сама. Ввод имени группы — своя клавиатура. Слушатель — на window: при
  // открытии панели фокуса в документе нет, клавиша уходит в body, а хост —
  // не его предок (поймано стендом e2e/bookmarks/star-panel.mjs).
  window.addEventListener("keydown", (e) => {
    if (e.target === input) return;
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const rows = [...list.querySelectorAll<HTMLButtonElement>(".star-panel-row")];
    if (!rows.length) return;
    e.preventDefault();
    const cur = rows.indexOf(document.activeElement as HTMLButtonElement);
    const at =
      cur < 0
        ? e.key === "ArrowUp"
          ? rows.length - 1
          : 0
        : e.key === "Home"
          ? 0
          : e.key === "End"
            ? rows.length - 1
            : (cur + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
    rows[at].focus({ preventScroll: true });
    rows[at].scrollIntoView({ block: "nearest" });
  });

  /** Форма нового раздела занимает ровно строку «Новой группы…» — высота
   *  панели задана при открытии (замер в UI-webview), меню не прыгает. */
  const closeForm = (): void => {
    form.hidden = true;
    errorEl.hidden = true;
    newBtn.hidden = false;
    newBtn.focus({ preventScroll: true });
  };
  newBtn.addEventListener("click", () => {
    newBtn.hidden = true;
    form.hidden = false;
    errorEl.hidden = true;
    input.focus();
  });
  cancel.addEventListener("click", closeForm);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = input.value.trim();
    if (!name) return;
    submit.disabled = true;
    // группа создаётся здесь (ошибка — строкой в панели: дубль имени и
    // т.п.), закладка в неё — тем же событием, что и выбор готовой строки
    void bridge.history
      .groupAdd({ name })
      .then((g) => pick(g.id, page))
      .catch((e2: unknown) => {
        errorEl.textContent = t("Не сохранено: {error}", { error: String(e2) });
        errorEl.hidden = false;
        submit.disabled = false;
        input.focus();
      });
  });
}

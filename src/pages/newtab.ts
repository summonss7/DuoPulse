// DuoPulse — страница «Новая вкладка» (задача 1.5, гайд 06 §7, docs/05 §1
// src/pages/NewTab). Открывается вкладкой duopulse://newtab — как стартовая
// страница и новые вкладки (кнопка «+», tabs.open без url — Core).
//
// Статическая, без фоновых сетевых запросов: шрифты локальные (src/theme/),
// «топ-сайты» — агрегат локальной истории (history.list, SQLite в профиле),
// при нехватке — локальный список по умолчанию. Переходы — только по действию
// пользователя: omnibox-подсказка (Enter — nav.resolve_omnibox + nav.navigate,
// разбор ввода делает Core, src-tauri/src/omnibox.rs) и плитки (клик — в этой
// вкладке, Ctrl/средняя кнопка — новая, как на странице истории).
//
// duopulse-269: плитки редактируемые — «✕» на плитке прячет её (ручная
// вычёркивается, авто-топ-сайт уходит в hidden), «+» в конце сетки открывает
// форму добавления (адрес — как omnibox, подпись необязательна). Состав
// сетки — newtab-grid.ts (чистая логика), хранение — раздел "newtab"
// settings.json (newtab.get_tiles / newtab.set_tiles).
import { bridge } from "../bridge";
import type { HistoryEntry, NewtabTile } from "../bridge";
import { t } from "../i18n";
import {
  addedTile,
  gridTiles,
  hostOf,
  removedConfig,
  siteUrlFromInput,
  type GridTile,
} from "./newtab-grid";

const err = (e: unknown): void => console.error("newtab-page:", e);

const SEARCH_ICON =
  '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/></svg>';

const X_ICON =
  '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 4l8 8M12 4l-8 8"/></svg>';

/** Раздел "newtab": ручные плитки + скрытые хосты. Живёт между загрузкой
 * (getTiles) и каждой правкой (setTiles) — страница перерисовывает сетку
 * сразу, Core подтверждает записью в settings.json. */
let tilesConfig: { tiles: NewtabTile[]; hidden: string[] } = { tiles: [], hidden: [] };

/** История для авто-подборки: null — ещё не читана; [] — ошибка чтения
 * (gridTiles с пустой историей показывает дефолтные плитки, как прежде). */
let historyEntries: HistoryEntry[] | null = null;

function tileEl(site: GridTile): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "ntp-tile";
  el.dataset.url = site.url;
  el.dataset.custom = site.custom ? "1" : "0";
  el.title = site.url;
  const letter = document.createElement("span");
  letter.className = "ntp-letter";
  letter.textContent = (site.host || site.url).charAt(0);
  const host = document.createElement("span");
  host.className = "ntp-host";
  host.textContent = site.title;
  // ✕ поверх плитки: ручная — вычёркивается, авто — хост прячется (269)
  const x = document.createElement("span");
  x.className = "ntp-x";
  x.role = "button";
  x.tabIndex = -1;
  x.ariaLabel = t("Удалить плитку");
  x.innerHTML = X_ICON;
  el.append(letter, host, x);
  return el;
}

/** Кнопка «+»: последняя ячейка сетки, открывает форму добавления. */
function addTileEl(): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "ntp-tile ntp-add";
  el.ariaLabel = t("Добавить сайт");
  el.title = t("Добавить сайт");
  const plus = document.createElement("span");
  plus.className = "ntp-letter";
  plus.textContent = "+";
  const label = document.createElement("span");
  label.className = "ntp-host";
  label.textContent = t("Добавить");
  el.append(plus, label);
  el.addEventListener("click", openAddForm);
  return el;
}

function openUrl(url: string, newTab: boolean): void {
  if (newTab) {
    void bridge.tabs.open({ url }).catch(err);
  } else {
    // страница заменяется сайтом (Core: webview уходит с app-origin — tabs/)
    void bridge.nav.navigate({ url }).catch(err);
  }
}

/** Omnibox-подсказка: Enter разбирает ввод как адресную строку (Core) и идёт. */
async function goSearch(input: HTMLInputElement): Promise<void> {
  const q = input.value.trim();
  if (!q) return;
  try {
    const { url } = await bridge.nav.resolveOmnibox({ input: q });
    await bridge.nav.navigate({ url });
  } catch (e) {
    err(e);
  }
}

// --- правка сетки (duopulse-269) ----------------------------------------------

/** Сохранить раздел и перерисовать сетку; ошибка записи — в консоль,
 * страница показывает оптимистичный результат (Core — единственный писатель,
 * конфликтов нет). */
function saveConfig(next: { tiles: NewtabTile[]; hidden: string[] }): void {
  tilesConfig = next;
  renderGrid();
  bridge.newtab.setTiles(next).catch(err);
}

function removeTile(tile: GridTile): void {
  saveConfig(removedConfig(tilesConfig.tiles, tilesConfig.hidden, tile));
}

async function submitAddForm(): Promise<void> {
  const rawUrl = urlInput.value;
  const title = titleInput.value;
  let url = siteUrlFromInput(rawUrl);
  if (!url) {
    showFormError(t("Не похоже на адрес сайта"));
    return;
  }
  // как omnibox: Core нормализует ввод (IDN, слэш-хвосты) — до добавления
  try {
    const resolved = await bridge.nav.resolveOmnibox({ input: url });
    if (resolved.url.startsWith("http://") || resolved.url.startsWith("https://")) {
      url = resolved.url;
    }
  } catch (e) {
    err(e); // разбор Core не удался — добавляем клиентскую нормализацию
  }
  const next = addedTile(tilesConfig.tiles, url, title);
  if (next.error === "duplicate") {
    showFormError(t("Такая плитка уже есть"));
    return;
  }
  if (next.error === "overflow") {
    showFormError(t("Слишком много плиток"));
    return;
  }
  hideAddForm();
  saveConfig({ tiles: next.tiles, hidden: tilesConfig.hidden });
}

// --- сборка страницы ---------------------------------------------------------

document.title = t("Новая вкладка");
document.body.classList.add("internal-page");
document.getElementById("app")?.remove(); // разметка хрома странице не нужна

const root = document.createElement("div");
root.className = "ntp";

const logo = document.createElement("div");
logo.className = "ntp-logo";
logo.textContent = "Duo";
const pulse = document.createElement("span");
pulse.textContent = "Pulse";
logo.append(pulse);

const search = document.createElement("div");
search.className = "ntp-search";
const searchIco = document.createElement("span");
searchIco.className = "ico";
searchIco.innerHTML = SEARCH_ICON;
const input = document.createElement("input");
input.type = "text";
input.placeholder = t("Введите адрес или поисковый запрос");
input.spellcheck = false;
input.autocomplete = "off";
input.setAttribute("aria-label", t("Адресная строка"));
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter") void goSearch(input);
});
search.append(searchIco, input);

const grid = document.createElement("div");
grid.className = "ntp-grid";

// Подсказка первых запусков (карточка duopulse-057): входы в субтитры и
// избранное неочевидны с первого взгляда — одна приглушённая строка.
const hint = document.createElement("div");
hint.className = "ntp-hint";
hint.textContent = t(
  "На видео появится кнопка «duo» — субтитры до 3 строк, выбор языков и вид плашки (Alt+D — вкл/выкл). " +
    "Звёздочка рядом с адресом добавляет страницу в избранное (Ctrl+D).",
);

// форма добавления плитки: карточка-диалог поверх затемнения, Esc/фон — отмена
const addModal = document.createElement("div");
addModal.className = "ntp-modal";
addModal.hidden = true;
const addForm = document.createElement("div");
addForm.className = "ntp-form";
addForm.role = "dialog";
addForm.ariaModal = "true";
addForm.ariaLabel = t("Добавить сайт");
const formTitle = document.createElement("div");
formTitle.className = "ntp-form-title";
formTitle.textContent = t("Добавить сайт");
const urlInput = document.createElement("input");
urlInput.type = "text";
urlInput.placeholder = t("Адрес (например, youtube.com)");
urlInput.spellcheck = false;
urlInput.autocomplete = "off";
urlInput.setAttribute("aria-label", t("Адрес сайта"));
const titleInput = document.createElement("input");
titleInput.type = "text";
titleInput.placeholder = t("Подпись (необязательно)");
titleInput.spellcheck = false;
titleInput.autocomplete = "off";
titleInput.setAttribute("aria-label", t("Подпись плитки"));
const formError = document.createElement("div");
formError.className = "ntp-form-error";
formError.hidden = true;
const formRow = document.createElement("div");
formRow.className = "ntp-form-row";
const submitBtn = document.createElement("button");
submitBtn.type = "button";
submitBtn.className = "ntp-btn";
submitBtn.textContent = t("Добавить");
const cancelBtn = document.createElement("button");
cancelBtn.type = "button";
cancelBtn.className = "ntp-btn ntp-btn-ghost";
cancelBtn.textContent = t("Отмена");
formRow.append(submitBtn, cancelBtn);
addForm.append(formTitle, urlInput, titleInput, formError, formRow);
addModal.append(addForm);
addModal.addEventListener("click", (e) => {
  if (e.target === addModal) hideAddForm(); // фон — отмена
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !addModal.hidden) hideAddForm();
});
submitBtn.addEventListener("click", () => void submitAddForm());
urlInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") void submitAddForm();
});
titleInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") void submitAddForm();
});
cancelBtn.addEventListener("click", hideAddForm);

function showFormError(msg: string): void {
  formError.textContent = msg;
  formError.hidden = false;
}

function openAddForm(): void {
  urlInput.value = "";
  titleInput.value = "";
  formError.hidden = true;
  addModal.hidden = false;
  urlInput.focus();
}

function hideAddForm(): void {
  addModal.hidden = true;
}

root.append(logo, search, hint, grid, addModal);
document.body.append(root);

grid.addEventListener("click", (e) => {
  const target = e.target as HTMLElement;
  if (target.closest(".ntp-add")) return; // своя очередь (openAddForm)
  const x = target.closest<HTMLElement>(".ntp-x");
  const tile = target.closest<HTMLElement>(".ntp-tile");
  if (!tile?.dataset.url) return;
  const site: GridTile = {
    url: tile.dataset.url,
    host: hostOf(tile.dataset.url),
    title: "",
    custom: tile.dataset.custom === "1",
  };
  if (x) {
    removeTile(site); // ✕ — не навигация
    return;
  }
  openUrl(site.url, e.ctrlKey || e.metaKey);
});
grid.addEventListener("auxclick", (e) => {
  if (e.button !== 1) return; // средняя кнопка — новая вкладка
  if ((e.target as HTMLElement).closest(".ntp-add")) return;
  const tile = (e.target as HTMLElement).closest<HTMLElement>(".ntp-tile");
  if (tile?.dataset.url) openUrl(tile.dataset.url, true);
});

function renderGrid(): void {
  const tiles = gridTiles(
    tilesConfig.tiles,
    tilesConfig.hidden,
    historyEntries ?? [],
  );
  grid.replaceChildren(...tiles.map(tileEl), addTileEl());
}

// ручные плитки + скрытые хосты; ошибка чтения — пустой раздел (только авто)
bridge.newtab
  .getTiles()
  .then((cfg) => {
    tilesConfig = { tiles: cfg.tiles ?? [], hidden: cfg.hidden ?? [] };
    renderGrid();
  })
  .catch(err);

// топ-сайты из локальной истории; ошибка чтения — [] (gridTiles подставит
// дефолтные плитки, как раньше)
bridge.history
  .list({ limit: 500, offset: 0 })
  .then(({ entries }) => {
    historyEntries = entries;
    renderGrid();
  })
  .catch((e) => {
    err(e);
    historyEntries = [];
    renderGrid();
  });

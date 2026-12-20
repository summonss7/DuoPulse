// DuoPulse — внутренняя страница «Код страницы» (duopulse://viewsource,
// карточка duopulse-301): просмотрщик HTML, собранного пунктом «Просмотреть
// код страницы» контекстного меню (как в Chrome). Сбор — скрипт Core в самой
// странице (viewsource::COLLECT_JS): исходный ответ сервера, при сбое — снимок
// DOM; Core кладёт исходник в хранилище слотов и открывает эту вкладку с id
// слота в адресе (duopulse://viewsource?id=<N> — перезагрузка читает тот же
// исходник, паттерн duopulse://docs). Исходник — моноширинный <pre> как
// view-source Chrome: без переносов, с горизонтальной прокруткой; кнопки
// «Копировать всё» и «Переносить строки» — в шапке.
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { bridge } from "../bridge";
import { t } from "../i18n";

/** Снапшот для e2e-стендов (window.__duopulseViewsource). */
export interface ViewsourceSnapshot {
  status: "empty" | "loading" | "shown" | "error";
  url: string | null;
  mode: string | null;
  bytes: number;
  wrap: boolean;
  error: string | null;
}

/** Размер в читаемом виде: 743 Б / 12.4 КБ / 1.8 МБ (technical dot). */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb * 10) / 10} КБ`;
  return `${Math.round((kb / 1024) * 10) / 10} МБ`;
}

/** Подпись механики сбора для шапки. */
export function modeNote(mode: string | null): string {
  return mode === "dom" ? t("снимок DOM страницы") : t("исходный ответ сервера");
}

export async function initViewsourcePage(): Promise<void> {
  document.title = t("Код страницы — DuoPulse");
  document.body.classList.add("internal-page");
  document.getElementById("app")?.remove();

  const root = document.createElement("div");
  root.className = "mgr viewsource";
  const head = document.createElement("header");
  head.className = "docs-head";
  const nameEl = document.createElement("h1");
  nameEl.className = "docs-name";
  nameEl.textContent = t("Код страницы");
  const noteEl = document.createElement("div");
  noteEl.className = "docs-note";
  noteEl.textContent = "…";
  const toolsEl = document.createElement("div");
  toolsEl.className = "docs-tools";
  // кнопки появляются вместе с исходником (как ✎ у docs)
  const copyBtn = document.createElement("button");
  copyBtn.className = "viewsource-copy";
  copyBtn.textContent = t("Копировать всё");
  copyBtn.hidden = true;
  const wrapBtn = document.createElement("button");
  wrapBtn.className = "viewsource-wrap";
  wrapBtn.textContent = t("Переносить строки");
  wrapBtn.setAttribute("aria-pressed", "false");
  wrapBtn.hidden = true;
  toolsEl.append(copyBtn, wrapBtn);
  head.append(nameEl, noteEl, toolsEl);
  const scroll = document.createElement("div");
  scroll.className = "docs-scroll";
  const pre = document.createElement("pre");
  pre.className = "viewsource-pre";
  scroll.append(pre);
  root.append(head, scroll);
  document.body.append(root);

  let snap: ViewsourceSnapshot = {
    status: "loading", url: null, mode: null, bytes: 0, wrap: false, error: null,
  };
  (window as { __duopulseViewsource?: () => ViewsourceSnapshot }).__duopulseViewsource =
    () => snap;
  const setSnap = (patch: Partial<ViewsourceSnapshot>): void => {
    snap = { ...snap, ...patch };
  };
  const hintPage = (text: string, status: ViewsourceSnapshot["status"]): void => {
    const box = document.createElement("div");
    box.className = "docs-hint";
    const icon = document.createElement("div");
    icon.className = "docs-hint-icon";
    icon.textContent = "⌥";
    const p = document.createElement("p");
    p.textContent = text;
    box.append(icon, p);
    scroll.append(box);
    setSnap({ status });
  };

  let src: Awaited<ReturnType<typeof bridge.viewsource.get>>;
  try {
    src = await bridge.viewsource.get({ label: getCurrentWebview().label });
  } catch (e) {
    setSnap({ status: "error", error: String(e) });
    hintPage(t("Код страницы не получен: {error}", { error: String(e) }), "error");
    return;
  }
  if (!src) {
    // адрес набран руками / слот выметен — как «Документ не выбран» у docs
    hintPage(
      t("Исходник не найден: откройте страницу и кликните правой кнопкой → «Просмотреть код страницы»."),
      "empty",
    );
    return;
  }

  setSnap({ status: "shown", url: src.url, mode: src.mode, bytes: src.html.length });
  nameEl.textContent = src.url;
  noteEl.textContent = `${formatBytes(src.html.length)} · ${modeNote(src.mode)}`;
  pre.textContent = src.html;
  copyBtn.hidden = false;
  wrapBtn.hidden = false;

  copyBtn.addEventListener("click", () => {
    void (async () => {
      try {
        await navigator.clipboard.writeText(src.html);
        noteEl.textContent = t("Скопировано");
        setTimeout(() => {
          noteEl.textContent = `${formatBytes(src.html.length)} · ${modeNote(src.mode)}`;
        }, 1500);
      } catch {
        noteEl.textContent = t("Не удалось скопировать");
      }
    })();
  });
  wrapBtn.addEventListener("click", () => {
    const wrap = pre.classList.toggle("wrap");
    wrapBtn.setAttribute("aria-pressed", String(wrap));
    setSnap({ wrap });
  });
}

// модуль импортируется роутером src/main.ts — стартуем сразу
void initViewsourcePage().catch((e) => console.error("viewsource page:", e));

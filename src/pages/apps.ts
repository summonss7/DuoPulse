// DuoPulse — внутренняя страница «Приложения» (этап 1 duopulse-243): список
// сайтов, установленных как приложения (web apps), — менеджер в духе
// chrome://apps. Открывается вкладкой duopulse://apps (webview page-apps-N,
// роутер src/main.ts) из пункта «⋮»-меню «Приложения». Данные — команды
// контракта webapps.* (стор web_apps в duopulse.db; иконки — профиль/webapps,
// отдаются data-URL). «Открыть» (этап 2, карточка 249) поднимает окно
// приложения без хрома (webapps.open → webapps/window.rs); здесь же адрес,
// дата установки и удаление (ярлыки «Рабочий стол»/«Пуск» + иконка + строка
// БД сносит Core).
import { bridge } from "../bridge";
import type { WebappsEntry } from "../bridge/gen/types";
import { t } from "../i18n";

/** Иконка-заглушка: бейдж-буква (как у закладок, duopulse-235). */
function badge(name: string): HTMLDivElement {
  const b = document.createElement("div");
  b.className = "apps-badge";
  b.textContent = (name.trim()[0] ?? "?").toUpperCase();
  return b;
}

function iconFor(app: WebappsEntry): HTMLElement {
  if (app.icon) {
    const img = document.createElement("img");
    img.className = "apps-icon";
    img.src = app.icon;
    img.alt = "";
    img.addEventListener("error", () => img.replaceWith(badge(app.name)));
    return img;
  }
  return badge(app.name);
}

function formatDate(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function initAppsPage(): void {
  document.title = t("Приложения — DuoPulse");
  document.body.classList.add("internal-page");
  document.getElementById("app")?.remove();

  const root = document.createElement("div");
  root.className = "mgr apps";

  const head = document.createElement("header");
  head.className = "mgr-head";
  const logo = document.createElement("div");
  logo.className = "mgr-logo";
  logo.textContent = "Duo";
  const pulse = document.createElement("span");
  pulse.textContent = "Pulse";
  logo.append(pulse);
  const title = document.createElement("h1");
  title.className = "mgr-title";
  title.textContent = t("Приложения");
  const hint = document.createElement("div");
  hint.className = "apps-hint";
  hint.textContent = t(
    "Сайты, установленные как приложения: «⋮» → «Установить как приложение…» на странице сайта",
  );
  head.append(logo, title, hint);

  const listEl = document.createElement("main");
  listEl.className = "mgr-list apps-list";

  const errEl = document.createElement("div");
  errEl.className = "mgr-error";
  errEl.hidden = true;

  async function reload(): Promise<void> {
    let apps: WebappsEntry[];
    try {
      apps = (await bridge.webapps.list()).apps;
    } catch (e) {
      errEl.textContent = String(e);
      errEl.hidden = false;
      return;
    }
    errEl.hidden = true;
    listEl.textContent = "";
    if (apps.length === 0) {
      const empty = document.createElement("div");
      empty.className = "apps-empty";
      empty.textContent = t("Пока ничего не установлено");
      listEl.append(empty);
      return;
    }
    for (const app of apps) {
      const row = document.createElement("div");
      row.className = "apps-row";
      const iconWrap = document.createElement("div");
      iconWrap.className = "apps-iconwrap";
      iconWrap.append(iconFor(app));
      const name = document.createElement("div");
      name.className = "apps-name";
      name.textContent = app.name;
      const url = document.createElement("div");
      url.className = "apps-url";
      url.textContent = app.url;
      const meta = document.createElement("div");
      meta.className = "apps-meta";
      meta.textContent = `${t("установлено")} ${formatDate(app.createdAt)}`;
      const info = document.createElement("div");
      info.className = "apps-info";
      info.append(name, url, meta);
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "apps-open";
      openBtn.textContent = t("Открыть");
      openBtn.addEventListener("click", () => {
        openBtn.disabled = true;
        void bridge.webapps
          .open({ id: app.id })
          .catch((e: unknown) => {
            errEl.textContent = String(e);
            errEl.hidden = false;
          })
          .finally(() => {
            openBtn.disabled = false;
          });
      });
      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "apps-remove";
      removeBtn.textContent = t("Удалить");
      removeBtn.addEventListener("click", () => {
        removeBtn.disabled = true;
        removeBtn.textContent = t("Удаляю…");
        void bridge.webapps
          .remove({ id: app.id })
          .then(() => reload())
          .catch((e: unknown) => {
            removeBtn.disabled = false;
            removeBtn.textContent = t("Удалить");
            errEl.textContent = String(e);
            errEl.hidden = false;
          });
      });
      row.append(iconWrap, info, openBtn, removeBtn);
      listEl.append(row);
    }
  }

  root.append(head, errEl, listEl);
  document.body.append(root);
  void reload();
}

// модуль импортируется роутером src/main.ts — стартуем сразу
initAppsPage();

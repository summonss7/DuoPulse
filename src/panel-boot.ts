// DuoPulse — панельный режим UI-бандла (карточка duopulse-090).
// Панели хрома — child-webview «chrome-panel» в окне main (Core —
// src-tauri/src/chrome_panel.rs), грузит index.html?panel=<kind>: хром скрыт
// (html[data-panel]), показана только запрошенная панель, логика — теми же
// модулями, что в хроме (экспорт openXxxPanel()). Окно создаётся точного
// размера и НЕ ресайзится (ловушка спайка 086, подтверждена 090: ресайз гасит
// презентацию child-webview); изменчивый контент скроллится внутри панели.
//
// Закрытие: Escape (здесь), клик по хрому вне якоря (chrome.ts), клик по
// контенту страницы (content/panel-close.js → Core), выбор пункта (модули).
import { closePanel, panelKind, PANEL_HOST, type PanelKind } from "./chrome/panel-window";
import { applyStaticI18n } from "./i18n";

/** Загрузка модуля панели с самоспасением. Vite-dev изредка теряет ответ на
 *  один из параллельных запросов модулей свежесозданного webview НАВСЕГДА
 *  (без ошибки — import висит вечность; поймано style-стендом 090: слушатели
 *  меню не вешались, клики молча пропадали). Гонка с таймаутом + повтор
 *  кэш-бастером = НОВЫЙ запрос/запись модуля — единственный эмпирически
 *  рабочий выход. Прод-бандл грузится с локальных ассетов — там довольно
 *  первой попытки (повторы не выполняются). */
const importPanel = async <T>(
  what: string,
  load: () => Promise<T>,
  retryUrl: string,
): Promise<T | null> => {
  for (let i = 0; i < 3; i++) {
    const url = i === 0 || !import.meta.env.DEV ? null : `${retryUrl}?dp-retry=${Date.now()}`;
    try {
      return await Promise.race([
        url === null ? load() : import(/* @vite-ignore */ url),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 15_000)),
      ]);
    } catch (e) {
      console.error(`panel-boot: «${what}» не загрузился (попытка ${i + 1})`, e);
    }
  }
  return null;
};

/** Загрузка панельного режима (вызов из main.ts; kind — ?panel=). */
export function bootPanel(kind: PanelKind): void {
  // Статика панелей/баров — на языке Core (duopulse-136): панельный webview
  // грузит тот же index.html с data-i18n-атрибутами.
  applyStaticI18n();
  document.documentElement.dataset.panel = kind;
  const el = document.getElementById(PANEL_HOST[kind]);
  if (el) el.hidden = false;

  // Escape — системная дверь панели (модули могли закрыться и сами)
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape") closePanel();
    },
    true,
  );

  // Логика панели — модулями хрома: их экспорт «открыть» refreshing данные.
  // Первая попытка — обычный импорт, повторы — кэш-бастер (см. importPanel).
  if (kind === "main")
    void importPanel("главное меню", () => import("./chrome/mainmenu"), "/src/chrome/mainmenu.ts").then(
      (m) => m?.openMainMenuPanel(),
    );
  if (kind === "webapp")
    void importPanel("установка приложения", () => import("./chrome/webapp-install"), "/src/chrome/webapp-install.ts").then(
      (m) => m?.openWebappInstallPanel(),
    );
  if (kind === "proxy")
    void importPanel("прокси", () => import("./proxy-menu"), "/src/proxy-menu.ts").then((m) =>
      m?.openProxyPanel(),
    );
  if (kind === "vpn")
    void importPanel("VPN", () => import("./vpn-panel/vpn-panel"), "/src/vpn-panel/vpn-panel.ts").then(
      (m) => m?.openVpnPanel(),
    );
  if (kind === "duo") {
    // initDuo вешает живые обработчики контролов (слайдеры/селекты/чипы),
    // openDuoPanelContent — показывает панель и освежает снапшот
    void importPanel("duo", () => import("./subtitles-panel/duo"), "/src/subtitles-panel/duo.ts").then(
      (m) => {
        if (!m) return;
        m.initDuo();
        m.openDuoPanelContent();
      },
    );
    // Секция «Перевод» duo-панели (провайдеры, ключ DPAPI) — как в хроме
    void importPanel(
      "перевод duo",
      () => import("./subtitles-panel/translate-settings"),
      "/src/subtitles-panel/translate-settings.ts",
    ).then((m) => m?.initTranslateSettings());
  }
  if (kind === "download")
    // Панель «Скачать» (карточка duopulse-118): видео/музыка/субтитры/
    // фрагмент с активной страницы; initDownloadButton в панельном окне не
    // нужен (кнопка — в хроме), только контент.
    void importPanel("загрузка", () => import("./download-panel/panel"), "/src/download-panel/panel.ts").then(
      (m) => m?.openDownloadPanelContent(),
    );
  if (kind === "suggest")
    void importPanel("подсказки", () => import("./chrome/omnibox"), "/src/chrome/omnibox.ts").then((m) =>
      m?.bootSuggestPanel(),
    );
  if (kind === "pwsave")
    // Бар «Сохранить пароль?» (этап 2 duopulse-108): кандидат — из Core
    // (пароль там же), кнопки решают passwords.resolve_candidate.
    void importPanel("бар паролей", () => import("./chrome/pw-save"), "/src/chrome/pw-save.ts").then(
      (m) => m?.openPwSavePanel(),
    );
  if (kind === "auth")
    // Диалог HTTP-авторизации (карточка duopulse-148): сайт (роутер) запросил
    // логин/пароль (401) — Core держит запрос на деферрале, форма решает
    // командой auth.respond (креды в WebView2 / null — отмена).
    void importPanel("диалог авторизации", () => import("./chrome/auth-dialog"), "/src/chrome/auth-dialog.ts").then(
      (m) => m?.openAuthPanel(),
    );
  if (kind === "bmfolder")
    // Меню папки строки закладок (duopulse-147): панель с бейджами-доменами
    // и drag&drop внутри папки; группа — из ?group= (открывший передал).
    void importPanel(
      "меню папки закладок",
      () => import("./chrome/bm-folder-panel"),
      "/src/chrome/bm-folder-panel.ts",
    ).then((m) => m?.openBmFolderPanel());
  if (kind === "bmsub")
    // Вылет подпапки по наведению (duopulse-313): тот же модуль в режиме
    // вылета — содержимое подпапки, группа из ?group=, дальше — событие
    // bm-sub-show (навели другую подпапку)
    void importPanel(
      "вылет подпапки закладок",
      () => import("./chrome/bm-folder-panel"),
      "/src/chrome/bm-folder-panel.ts",
    ).then((m) => m?.openBmFolderPanel());
  if (kind === "star")
    // Панель звёздочки «Добавить в избранное» (duopulse-328): дерево групп
    // как в мобильном шите; страница — из ?url=/?title= (передал star.ts),
    // группы — из Core, выбор — событием menu-action в UI-webview.
    void importPanel("звёздочка", () => import("./chrome/star-panel"), "/src/chrome/star-panel.ts").then(
      (m) => m?.openStarPanel(),
    );
}

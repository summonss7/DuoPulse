// DuoPulse — мобильная ветка UI (этап 1 карточки duopulse-081, вариант Б из
// duopulse-053; этап 2 — duopulse-082): стартовый экран «мобильная ветка»,
// YouTube-видео в iframe под omnibox. Мульти-webview с десктопа (таб-бар +
// дочерние webview вкладок) на Android не работает — child-webview API
// Tauri 2 десктоп-only; ВКЛАДКИ (duopulse-123) — несколько iframe
// src/mobile/tabs.ts: активная видна, фоновые на паузе, сессия в
// localStorage переживает перезапуск приложения.
// Duo-субтитры и перевод — этап 2 (duopulse-082): кнопка «duo» + панель
// настроек + плашка над плеером (src/mobile/duo/). Меню настроек «⋮» в
// шапке (поисковик, обновления, версия) — duopulse-102. Шапка двухрядная:
// адрес — второй строкой на всю ширину, адрес открытого видео виден в строке
// целиком (выделить/скопировать/заменить), звёздочка закладки — в строке
// адреса (duopulse-105).
//
// Команды bridge десктопа (tabs.*/nav.*/history.*) на мобильной обёртке не
// зарегистрированы (lib.rs — тонкий билдер + Duo-движок), ветка их не зовёт;
// разбор ввода — локальный resolveMobileInput (src/mobile/platform.ts).
//
// i18n (duopulse-138, этап 4): статика шаблона — data-i18n-атрибуты +
// applyStaticI18n, динамика — t() из src/i18n; язык выбирается селектором
// в меню «⋮» (setUiLang → mobile_ui_lang_set, Core мобильной ветки).
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { bridge } from "../bridge";
import { applyStaticI18n, setUiLang, t, UI_LANGS, uiLang } from "../i18n";
import "./mobile.css";
import {
  MOBILE_SEARCH_ENGINES,
  normalizeEngine,
  resolveMobileInput,
  videoIdOfEmbed,
  type MobileEngineId,
} from "./platform";
import { MobileDuo, type DuoStatus } from "./duo";
import { asrModelProgressText, subscribeAsrModelProgress, subscribeAsrProgress } from "./duo/asr";
import { titleOfPlayerResponse } from "./duo/session";
import { MobileBookmarks, bmBarEnabled } from "./bookmarks";
import type { HistoryFaviconChanged } from "../bridge";
import { applyFaviconChanged } from "../chrome/bmbar";
import { MobileTabs, parseSavedTabs, parseWebTabs, TABS_KEY, type MobileTab } from "./tabs";
import { MobileHistory } from "./history";
import { MobileDiagnostics } from "./diagnostics";
import { MobileVpn } from "./vpn";
import { watchHeaderState } from "./header-ping";
import { MobilePassSave } from "./pass-save";
import { installMobileAccount } from "./account";
import { createMobileUpdater, mb, readLastCheck, type UpdaterUi } from "./updater";
import { createMusicDownloader } from "./download";
import {
  createSelectionPorts,
  installMobileSelectionTranslate,
} from "./selection-translate";
import { createMobilePdf } from "./pdf";
import { createMobileDocs } from "./docs";
import { createMobileVideo } from "./video";
import { createMobileImage } from "./image";

const chromeRoot = document.getElementById("app");
// DOM десктоп-хрома не трогаем, просто прячем: не [hidden] — стили десктопа
// (#app { display: flex … }) перебивают UA-правило [hidden]{display:none}
if (chromeRoot) chromeRoot.style.display = "none";

const root = document.createElement("div");
root.id = "mobile";
document.body.appendChild(root);
root.innerHTML = `
  <header class="m-bar">
    <div class="m-bar-top">
      <button id="mHome" class="m-icon" title="На стартовый экран" data-i18n-title="На стартовый экран" aria-label="На стартовый экран" data-i18n-aria-label="На стартовый экран">
        <svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 7 8 2.5 13.5 7v6a.5.5 0 0 1-.5.5h-3.5v-4h-3v4H3a.5.5 0 0 1-.5-.5z"/></svg>
      </button>
      <span class="m-logo" aria-hidden="true">duo<b>Pulse</b></span>
      <button id="mPrivate" class="m-private-btn" title="Инкогнито" aria-label="Инкогнито" data-i18n-aria-label="Инкогнито" aria-pressed="false">
        <svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 6.5 5 4h6l1 2.5"/><path d="M3 6.5h10"/><circle cx="5.5" cy="10.5" r="2"/><circle cx="10.5" cy="10.5" r="2"/><path d="M7.5 10.5h1"/></svg>
      </button>
      <button id="mDuo" class="m-duo-btn" hidden title="Субтитры duo" data-i18n-title="Субтитры duo">duo</button>
      <button id="mMusic" class="m-music-btn" hidden title="Скачать: аудио, видео или субтитры" data-i18n-title="Скачать: аудио, видео или субтитры">⬇</button>
      <!-- duopulse-217: разворот видео на весь экран (в портрете — с доворотом
           экрана в ландшафт, как приложение YouTube); повторный тап сворачивает -->
      <button id="mExpand" class="m-music-btn" hidden title="На весь экран" data-i18n-title="На весь экран" aria-label="На весь экран" data-i18n-aria-label="На весь экран">
        <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3H3v3M10 3h3v3M6 13H3v-3M10 13h3v-3"/></svg>
      </button>
      <button id="mMenu" class="m-icon" title="Меню" data-i18n-title="Меню" aria-label="Меню" data-i18n-aria-label="Меню" aria-haspopup="menu" aria-expanded="false">
        <svg viewBox="0 0 16 16" width="18" height="18" fill="currentColor"><circle cx="8" cy="3" r="1.5"/><circle cx="8" cy="8" r="1.5"/><circle cx="8" cy="13" r="1.5"/></svg>
      </button>
    </div>
    <!-- Адрес — второй строкой на всю ширину (duopulse-105): видно весь
         адрес, выделяется/копируется долгим тапом, звёздочка закладки —
         рядом с адресом, а не среди кнопок первой строки -->
    <div class="m-urlrow" id="mUrlrow">
      <!-- duopulse-348: обёртка-label — зона касания поля 44 px высотой (само
           поле рисунком 36 px, padding обёртки наружу отрицательными полями —
           сетка ряда без изменений): инпут псевдоэлементов не имеет, тап по
           кромке фокусирует поле. Стиль — .m-omni-hit в mobile.css -->
      <label class="m-omni-hit">
        <input id="mOmnibox" type="text" placeholder="Адрес или поиск" data-i18n-placeholder="Адрес или поиск" spellcheck="false"
          autocomplete="off" enterkeyhint="go" dir="auto" /><!-- dir=auto: адрес — LTR и в арабском UI (RTL-аудит duopulse-138) -->
      </label>
      <button id="mGo" class="m-go" title="Перейти" data-i18n-title="Перейти" aria-label="Перейти" data-i18n-aria-label="Перейти">
        <svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8h9M9 4.5 12.5 8 9 11.5"/></svg>
      </button>
    </div>
  </header>
  <div id="mUpdate" class="m-update" hidden></div>
  <main class="m-content">
    <section id="mStart" class="m-start">
      <div class="m-mark" aria-hidden="true">duo<b>Pulse</b></div>
      <p class="m-branch" data-i18n="мобильная ветка · субтитры и перевод">мобильная ветка · субтитры и перевод</p>
      <p class="m-version" id="mVersion"></p>
      <p class="m-hint" data-i18n="Ссылки YouTube с видео открываются встроенным плеером — кнопка «duo» включает субтитры и перевод (готовые дорожки видео или Google). Поиск и прочие сайты открываются в приложении; на странице YouTube-видео появится кнопка «▶ duo» — открыть видео с субтитрами.">Ссылки YouTube с видео открываются встроенным плеером —
        кнопка «duo» включает субтитры и перевод (готовые дорожки видео или
        Google). Поиск и прочие сайты открываются в приложении; на странице
        YouTube-видео появится кнопка «▶ duo» — открыть видео с субтитрами.</p>
      <button class="m-quick" data-url="https://www.youtube.com/watch?v=iG9CE55wbtY" data-i18n="Открыть пример — TED с субтитрами">Открыть пример — TED с субтитрами</button>
    </section>
    <!-- duopulse-302: «⋮» показывает СПИСОК (закладки/история/…/настройки),
         а не лист настроек — «Настройки» стал пунктом списка (семантика Chrome
         и нативного меню web-оверлея duopulse-145). Жалоба Артёма: «нажимаю
         на три точки — сразу в настройках… не вижу верхнего списка». -->
    <div id="mMenuWrap" class="m-menu-wrap" hidden>
      <div class="m-menu-backdrop"></div>
      <div class="m-menu" role="menu" aria-label="Меню" data-i18n-aria-label="Меню">
        <button id="mMenuBookmarks" class="m-menu-item" data-i18n="Закладки">Закладки</button>
        <button id="mHistory" class="m-menu-item" data-i18n="История">История</button>
        <button id="mReopen" class="m-menu-item" data-i18n="Восстановить вкладку" hidden>Восстановить вкладку</button>
        <button id="mTranslate" class="m-menu-item" data-i18n="Перевести текст…">Перевести текст…</button>
        <button id="mVpn" class="m-menu-item" data-i18n="VPN">VPN</button>
        <button id="mDiag" class="m-menu-item" data-i18n="Диагностика">Диагностика</button>
        <button id="mSettingsOpen" class="m-menu-item" data-i18n="Настройки">Настройки</button>
      </div>
    </div>
    <!-- Лист настроек (duopulse-302): открывается пунктом «Настройки» списка
         «⋮» и хуком оверлея __duopulseOpenSettings — поисковик/язык/аккаунт/
         обновления; до этого был самим «⋮»-листом. -->
    <div id="mSettingsWrap" class="m-menu-wrap" hidden>
      <div class="m-menu-backdrop"></div>
      <div class="m-menu" role="dialog" aria-label="Настройки" data-i18n-aria-label="Настройки">
        <div class="m-menu-head">
          <b data-i18n="Настройки">Настройки</b>
          <button id="mSettingsClose" class="m-menu-close" title="Закрыть" data-i18n-title="Закрыть" aria-label="Закрыть" data-i18n-aria-label="Закрыть">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>
          </button>
        </div>
        <label class="m-engine"><span data-i18n="Поиск:">Поиск:</span> <select id="mEngine"></select></label>
        <label class="m-engine"><span data-i18n="Язык:">Язык:</span> <select id="mLang"></select></label>
        <label class="m-engine"><span data-i18n="Блокировщик рекламы:">Блокировщик рекламы:</span> <select id="mAdblock"></select></label>
        <!-- duopulse-219: строка закладок под адресом (как в Windows-версии),
             по умолчанию включена — переключатель здесь -->
        <label class="m-engine"><span data-i18n="Закладки под адресом:">Закладки под адресом:</span> <select id="mBmbar"></select></label>
        <div id="mAila"></div>
        <button id="mCheckUpdate" class="m-check-update" data-i18n="Проверить обновления">Проверить обновления</button>
        <p class="m-menu-version" id="mVersionMenu"></p>
      </div>
    </div>
  </main>
  <footer class="m-status" id="mStatus" hidden></footer>
`;
// Статика шаблона — на язык страницы (динамика ниже — t() по ходу дела)
applyStaticI18n(root);

const omnibox = root.querySelector<HTMLInputElement>("#mOmnibox")!;
const go = root.querySelector<HTMLButtonElement>("#mGo")!;
const home = root.querySelector<HTMLButtonElement>("#mHome")!;
const menuBtn = root.querySelector<HTMLButtonElement>("#mMenu")!;
const menuWrap = root.querySelector<HTMLElement>("#mMenuWrap")!;
const settingsWrap = root.querySelector<HTMLElement>("#mSettingsWrap")!;
const historyBtn = root.querySelector<HTMLButtonElement>("#mHistory")!;
const diagBtn = root.querySelector<HTMLButtonElement>("#mDiag")!;
const vpnBtn = root.querySelector<HTMLButtonElement>("#mVpn")!;
const reopenBtn = root.querySelector<HTMLButtonElement>("#mReopen")!;
const privateBtn = root.querySelector<HTMLButtonElement>("#mPrivate")!;
const duoBtn = root.querySelector<HTMLButtonElement>("#mDuo")!;
const musicBtn = root.querySelector<HTMLButtonElement>("#mMusic")!;
const expandBtn = root.querySelector<HTMLButtonElement>("#mExpand")!;
const start = root.querySelector<HTMLElement>("#mStart")!;
const status = root.querySelector<HTMLElement>("#mStatus")!;
const content = root.querySelector<HTMLElement>(".m-content")!;

/** Показ строки статуса: что открыто / почему могло не открыться. */
function note(text: string): void {
  status.textContent = text;
  status.hidden = !text;
}

/** Изолировать LTR-вставку (URL) в RTL-строке статуса: без FSI/PDI
 *  (U+2066/U+2069) bidi переупорядочивает «://» и «=» в арабском
 *  переводе — URL «разъезжается» (duopulse-138, RTL-аудит). */
function isoLtr(s: string): string {
  return `\u2066${s}\u2069`;
}

// ── Меню «⋮» (duopulse-102): список — закладки, история, VPN, диагностика,
// настройки. duopulse-302: прежде «⋮» открывал сам лист настроек (жалоба
// «нажимаю на три точки — сразу в настройках… не вижу верхнего списка») —
// теперь список с пунктом «Настройки», как нативное меню web-оверлея
// (duopulse-145) и «⋮» Chrome; лист настроек открывается пунктом.
function closeSiblingSheets(): void {
  // duopulse-299: «⋮» обязан показать список НАД всем — родственные листы
  // (тот же z-40, но позже в DOM) рисуются поверх меню, и нажатие «⋮» при
  // открытом листе VPN/истории/диагностики/вкладок выглядит как «списка
  // нет»; гасим их сами — одно окно на экран, как у панелей десктопа.
  history.setSheet(false);
  diagnostics.setSheet(false);
  vpn.setSheet(false);
  tabs.closeSwitcher();
}
function setMenu(open: boolean): void {
  menuWrap.hidden = !open;
  menuBtn.setAttribute("aria-expanded", String(open));
  if (!open) return;
  setSettings(false); // «⋮» — всегда список, не настройки (duopulse-302)
  closeSiblingSheets();
  // «Восстановить вкладку» — только когда стек закрытых не пуст (duopulse-156)
  reopenBtn.hidden = !tabs.canReopen;
}
// duopulse-302: лист настроек (поиск/язык/аккаунт/обновления) — пункт
// «Настройки» списка «⋮» и хук оверлея __duopulseOpenSettings; одно окно
// на экран (duopulse-299): родственные листы и сам список гасим.
function setSettings(open: boolean): void {
  settingsWrap.hidden = !open;
  if (!open) return;
  menuWrap.hidden = true;
  menuBtn.setAttribute("aria-expanded", "false");
  closeSiblingSheets();
  // статус аккаунта живой: воркер синка меняет его в фоне (duopulse-112)
  void account.refresh();
}
// duopulse-299 (жалоба «нажимаю на три точки — настройки сразу выходят из
// окна, и уже нету того списка»): «⋮» — НЕ тумблер, повторное нажатие при
// открытом листе молча закрывало настройки, ничего не показывая. Кнопка
// всегда показывает список; закрывают фон-тап и Esc.
menuBtn.addEventListener("click", () => setMenu(true));
menuWrap.querySelector(".m-menu-backdrop")!.addEventListener("click", () => setMenu(false));
settingsWrap.querySelector(".m-menu-backdrop")!.addEventListener("click", () => setSettings(false));
settingsWrap.querySelector<HTMLButtonElement>("#mSettingsClose")!.addEventListener("click", () => setSettings(false));
root.querySelector<HTMLButtonElement>("#mSettingsOpen")!.addEventListener("click", () => {
  setMenu(false);
  setSettings(true);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    setMenu(false);
    setSettings(false);
  }
});

// ── Инкогнито (карточка duopulse-096): история и вкладки мобильной ветки и
// так не пишутся (шапка файла); приватный режим чистит хранилища сайтов
// общего профиля WebView (следы iframe-плеера YouTube) при входе (чистый
// старт) и выходе (следов не остаётся). Куки общего профиля НЕ вытираем
// (duopulse-247, жалоба «постоянно нужно входить в аккаунт» — снос кук
// убивал и нормальные логины): на время инкогнито их приём гасит
// mobile_private_cookies — оверлей и так на изолированном профиле (211),
// iframe-плеер играет анонимно. После убийства процесса в инкогнито
// дочистит следующий запуск по флагу — сам флаг не является следом.
const DIRTY_KEY = "duopulse.mobile.dirtyIncognito";
let incognito = false;

/** Дочистка после kill в инкогнито: флаг остался — чистим хранилища,
 *  возвращаем приём кук (на всякий случай — настройка в рамках процесса,
 *  свежий старт и так с accept=true) и снимаем флаг. */
try {
  if (localStorage.getItem(DIRTY_KEY) === "1") {
    localStorage.removeItem(DIRTY_KEY);
    void invoke<string>("mobile_private_cookies", { on: true }).catch(() => {});
    void invoke<string>("mobile_private_cleanup").catch(() => {});
  }
} catch {
  /* localStorage недоступен — нечего дочищать */
}

function setIncognito(on: boolean): void {
  incognito = on;
  // web-оверлей — на системном профиле WebView: в инкогнито его закрываем
  void invoke<string>("mobile_web_close").catch(() => {});
  // duopulse-247: куки общего профиля на время инкогнито гасим — прежние
  // логины целы, новых следов нет (деграда без MULTI_PROFILE — оверлей на
  // общем профиле тоже без кук)
  void invoke<string>("mobile_private_cookies", { on: !on })
    .catch((e) => note(t("Инкогнито: не удалось ограничить куки ({error})", { error: e })));
  // захват паролей (duopulse-165): контент-слой оверлея о режиме не знает —
  // флаг ставит Core, кандидаты из форм не запоминаются и бар не выходит
  void invoke("mobile_password_incognito", { on }).catch(() => {});
  privateBtn.classList.toggle("on", on);
  privateBtn.setAttribute("aria-pressed", String(on));
  privateBtn.title = on
    ? t("Инкогнито включён — нажмите, чтобы выключить и удалить данные сайтов")
    : t("Инкогнито");
  document.body.classList.toggle("m-private", on);
  try {
    if (on) localStorage.setItem(DIRTY_KEY, "1");
    else localStorage.removeItem(DIRTY_KEY);
  } catch {
    /* приватный режим без localStorage — флаг живёт до перезапуска */
  }
  if (on) {
    tabs.clearPersisted(); // сессию вкладок не оставляем (096: без следов)
    tabs.setWebTabs([]); // duopulse-292: приватный лист — без страниц обычного режима
  } else {
    // выход из инкогнито: вкладки закрываем (onTabActive(null) вернёт старт),
    // хранилища сайтов чистятся ниже
    tabs.closeAll();
    // duopulse-292: зеркало web-вкладок заново — pushes гасились весь приватный
    // заход, а восстановленные сессией вкладки живут в Kotlin (сессия пережила
    // инкогнито: приватный оверлей её не пишет и не чистит)
    void invoke<string>("mobile_web_tabs")
      .then((raw) => tabs.setWebTabs(parseWebTabs(raw)))
      .catch(() => {});
    duo.close();
    duoPanel?.remove();
    duoPanel = null;
    omnibox.value = "";
    void bookmarks.syncVideo();
  }
  void invoke<string>("mobile_private_cleanup")
    .then(() =>
      note(
        on
          ? t("Инкогнито включён: история не ведётся, сайты открываются без ваших куки.")
          : t("Инкогнито выключен: данные сайтов удалены, ваши куки целы."),
      ),
    )
    .catch((e) => note(t("Инкогнито: очистка не удалась ({error})", { error: e })));
}

privateBtn.addEventListener("click", () => setIncognito(!incognito));

// ── OTA-обновления из центра Aila (этап 3, duopulse-083) ───────────────
const updateBanner = root.querySelector<HTMLElement>("#mUpdate")!;

// Последнее состояние контроллера обновлений — листу «Диагностика»
// (duopulse-164): строка «доступна версия» без новой проверки сети.
let lastUpdateUi: UpdaterUi = { kind: "idle" };

/** Перерисовка баннера обновления по состоянию контроллера (updater.ts). */
function renderUpdate(ui: UpdaterUi): void {
  lastUpdateUi = ui;
  updateBanner.innerHTML = "";
  updateBanner.hidden = ui.kind === "idle";
  if (ui.kind === "idle") return;
  if (ui.kind === "checking") {
    updateBanner.textContent = t("Проверяю обновления…");
    return;
  }
  if (ui.kind === "available") {
    const head = document.createElement("b");
    head.textContent = t("⬆ Доступна версия {version}", { version: ui.version });
    updateBanner.appendChild(head);
    if (ui.notes) {
      const notes = document.createElement("span");
      notes.className = "m-update-notes";
      notes.textContent = ui.notes;
      updateBanner.appendChild(notes);
    }
    const btn = document.createElement("button");
    btn.className = "m-update-btn";
    btn.textContent = t("Обновить");
    btn.addEventListener("click", () => void updater.install());
    updateBanner.appendChild(btn);
    return;
  }
  if (ui.kind === "downloading") {
    const pct = ui.total ? Math.min(100, Math.round((ui.downloaded / ui.total) * 100)) : 0;
    updateBanner.textContent =
      t("Скачиваю {version}: {pct}%", { version: ui.version, pct: String(pct) }) +
      (ui.total ? t(" ({a} из {b})", { a: mb(ui.downloaded), b: mb(ui.total) }) : "");
    return;
  }
  if (ui.kind === "installing") {
    updateBanner.textContent = t(
      "Открыт системный установщик — подтвердите установку, приложение обновится само. Если Play Protect предупреждает — «Подробнее» → «Всё равно установить»: приложение не из Play Store, идёт с нашего канала обновлений.",
    );
    return;
  }
  if (ui.kind === "needs-permission") {
    updateBanner.textContent = t("Разрешите установку из этого источника в открывшихся настройках.");
    const btn = document.createElement("button");
    btn.className = "m-update-btn";
    btn.textContent = t("Обновить");
    btn.addEventListener("click", () => void updater.install());
    updateBanner.appendChild(btn);
    return;
  }
  if (ui.kind === "latest") {
    updateBanner.textContent = t("✓ У вас последняя версия ({version})", { version: ui.version });
    return;
  }
  // error: причина + «Повторить», если есть чем повторять (duopulse-101 —
  // обрыв скачивания лечится повтором с докачкой, а не перезапуском приложения)
  updateBanner.textContent = t("Обновления: {message}", { message: ui.message });
  if (ui.retry) {
    const btn = document.createElement("button");
    btn.className = "m-update-btn";
    btn.textContent = t("Повторить");
    btn.addEventListener("click", () => void (ui.retry === "install" ? updater.install() : updater.check(true)));
    updateBanner.appendChild(btn);
  }
}

const updater = createMobileUpdater(renderUpdate);
void updater.init();
root.querySelector<HTMLButtonElement>("#mCheckUpdate")!.addEventListener("click", () => void updater.check(true));

// ── закладки (карточка duopulse-104): группы + перекладывание пальцем ────
// Хранилище — то же history.* (SQLite в профиле приложения, команды — тонкая
// мобильная либа lib.rs); здесь — экран со стартовой кнопки, звёздочка в
// шапке открытого видео и long-press-тяга закладки на чип группы.
const bookmarks = new MobileBookmarks({
  currentVideo: () => {
    const id = duo.currentVideoId;
    return id ? { url: `https://www.youtube.com/watch?v=${id}`, title: duo.currentTitle } : null;
  },
  // тап по закладке — новая вкладка (как в Chrome), а не замена текущей
  open: (url) => void navigate(url, true),
  note,
  // duopulse-268: открытие экрана закладок — тихий круг синка Aila
  // (переименования с десктопа не ждут фонового воркера, замороженного
  // Android в фоне; экран перечитает событие history:changed)
  pullSync: async () => {
    try {
      await invoke("aila_sync_now");
    } catch {
      /* входа нет / сети нет — тихо, экран остаётся при локальных данных */
    }
  },
});

// duopulse-271 (п.3, «с Windows переименования не синкронизируются»):
// возврат приложения из фона — тоже тихий круг синка. Android замораживает
// фонового воркера, «открыл» DuoPulse из недавних — это onResume, не рестарт:
// круг на старте не случился, экран закладок можно не открывать — старые
// названия висели, пока не поменяла сама мобильная. Kotlin дёргает хук из
// onResume; троттлинг — как у экрана закладок (45 с), чтобы частые
// переключения приложений не долбили облако кругами.
{
  let lastResumePullAt = 0;
  (window as { __duopulseMobileSyncNow?: () => void }).__duopulseMobileSyncNow = () => {
    const now = Date.now();
    if (now - lastResumePullAt < 45_000) return;
    lastResumePullAt = now;
    void invoke("aila_sync_now").catch(() => undefined);
  };
}

// ── История посещений (duopulse-156, паритет с десктопом): визиты видео-
// вкладок пишет onTabActive ниже, страницы web-оверлея — хук
// __duopulseVisit (Kotlin onPageFinished); лист «История» — из меню «⋮».
const history = new MobileHistory({
  content,
  note,
  isPrivate: () => incognito,
  // тап по записи — новая вкладка (видео) / web-оверлей, как у закладок
  open: (url) => void navigate(url, true),
});

// ── Вкладки (duopulse-123): каждая — своё видео в своём iframe; активная
// видна, фоновые на паузе; сессия в localStorage переживает перезапуск
// Плавающая «⛶»-выход поверх видео в полном экране (duopulse-217): свернуть
// без возврата телефона в портрет; в обычном виде спрятана. Якорь — .m-content
// (как плашка duo), в полном экране видео занимает его целиком.
const fsExit = document.createElement("button");
fsExit.type = "button";
fsExit.className = "m-fs-exit";
fsExit.title = t("Свернуть");
fsExit.setAttribute("aria-label", t("Свернуть"));
fsExit.innerHTML =
  '<svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6V3h3M13 6V3h-3M3 10v3h3M13 10v3h-3"/></svg>';
fsExit.hidden = true;
content.append(fsExit);
fsExit.addEventListener("click", () => exitFull());
expandBtn.addEventListener("click", () => (rotateFull ? exitFull() : enterFull(true)));

// ── Поворот телефона и кнопка «⛶»: видео на весь экран (duopulse-217, жалоба
// «переверну телефон — не разворачивается», «кнопка развернуть не
// разворачивает») ────────────────────────────────────────────────────────
// Ландшафт при открытом YouTube-видео — плеер разворачивается на весь экран:
// класс .m-rotate-full прячет шапку и строку статуса, Kotlin через
// window.DuopulseUi гасит системные панели и не даёт экрану гаснуть; портрет —
// прежний вид. Тот же режим поднимает кнопка «⛶» шапки (в портрете доворачивая
// экран в ландшафт, как приложение YouTube) и снимает плавающая «⛶» поверх
// видео. Fullscreen API не используем: современный WebView обрабатывает его
// ВНУТРЕННЕ (собственный тост «swipe down», свои панели и ориентация, системный
// «назад» убивает приложение), минуя onShowCustomView — потому кнопке плеера
// fullscreen запрещён вовсе (allow iframe в tabs.ts), разворачивает только
// наша «⛶». Событие поворота приходит хуком __duopulseRotate из
// onConfigurationChanged (ландшафт по факту ОС; web-оверлей поверх — не
// разворачиваем) и дублируется matchMedia (ресайз WebView).
let rotateFull = false;
const rotateMq = matchMedia("(orientation: landscape)");
const uiNative = () =>
  (window as {
    DuopulseUi?: { videoFullscreen(on: boolean): void; setLandscape(on: boolean): void };
  }).DuopulseUi;

function enterFull(viaButton: boolean): void {
  if (rotateFull) return;
  rotateFull = true;
  root.classList.add("m-rotate-full");
  fsExit.hidden = false;
  try {
    uiNative()?.videoFullscreen(true); // панели прочь, экран не гаснет
    if (viaButton && !rotateMq.matches) uiNative()?.setLandscape(true);
  } catch {
    /* мост недоступен — CSS-часть всё равно работает */
  }
}

function exitFull(): void {
  if (!rotateFull) return;
  rotateFull = false;
  root.classList.remove("m-rotate-full");
  fsExit.hidden = true;
  try {
    uiNative()?.videoFullscreen(false);
    uiNative()?.setLandscape(false); // после кнопочного доворота — датчику
  } catch {
    /* мост недоступен — CSS-часть всё равно работает */
  }
}

/** Реакция на поворот (хук Kotlin / matchMedia): ландшафт с открытым видео —
 *  полный экран, прочее — прежний вид. */
function applyRotate(on: boolean): void {
  if (on && start.hidden) enterFull(false);
  else exitFull();
}
(window as { __duopulseRotate?: (on: boolean) => void }).__duopulseRotate = (on: boolean) =>
  applyRotate(Boolean(on));
rotateMq.addEventListener?.("change", () => applyRotate(rotateMq.matches));

// (восстановление — в конце файла, когда все модули готовы).
const tabs = new MobileTabs({
  content,
  bar: root.querySelector<HTMLElement>(".m-bar-top")!,
  note,
  isPrivate: () => incognito,
  onActive: (t) => onTabActive(t),
  // duopulse-290: страницы web-оверлея — вкладки того же листа (WebView
  // держит Kotlin): показать/закрыть по id, «Закрыть все» — весь оверлей;
  // duopulse-292: «Закрыть все» вдогонку стирает сессию web-вкладок —
  // закрытое рукой не восстанавливается после перезапуска (выход из
  // инкогнито зовёт closeAll() без стирания)
  selectWeb: (id) => void invoke<string>("mobile_web_select", { id: String(id) }).catch(() => {}),
  closeWeb: (id) => void invoke<string>("mobile_web_close_tab", { id: String(id) }).catch(() => {}),
  closeWebAll: (clearSession?: boolean) => {
    void invoke<string>("mobile_web_close").catch(() => {});
    if (clearSession) void invoke<string>("mobile_web_session_clear").catch(() => {});
  },
});

/** Активная вкладка сменилась (открытие/переключение/восстановление): единая
 *  точка доводки хрома — duo-сессия, omnibox, кнопки, звёздочка, стартовый
 *  экран. null — вкладок нет (все закрыты / «новая вкладка» / старт). */
function onTabActive(tab: MobileTab | null): void {
  videoOpen = tab !== null;
  headerWatch.notify(); // duopulse-212: «⬇» шапки оверлея — живое зеркало
  start.hidden = tab !== null;
  // duopulse-217: вкладка закрыта/открыта — полный экран поворота пересчитать
  // (закрытое видео в ландшафте не должно держать спрятанные панели)
  applyRotate(rotateMq.matches);
  duoBtn.hidden = tab === null;
  musicBtn.hidden = tab === null;
  expandBtn.hidden = tab === null;
  duoPanel?.remove();
  duoPanel = null;
  if (!tab) {
    // закладки, открытые поверх видео из меню «⋮» (193), сворачиваем: старт
    // уже показан ниже, restore не нужен (состояние мира сменилось)
    bookmarks.closeView(false);
    duo.close();
    omnibox.value = "";
    void bookmarks.syncVideo();
    return;
  }
  // канонический watch-URL (как у закладки), не /embed (duopulse-105)
  omnibox.value = `https://www.youtube.com/watch?v=${tab.videoId}`;
  void duo
    .open(tab.videoId)
    .then(() => {
      tabs.setTitle(tab.videoId, duo.currentTitle);
      // визит в историю (duopulse-156): дедуп 60 с в сторе, повторное
      // открытие позже — честное «посещений: 2»; инкогнито молчит
      history.record(omnibox.value, duo.currentTitle);
    })
    .catch(() => {});
  void bookmarks.syncVideo();
  note(t("Плеер YouTube. Нажмите «duo» для субтитров и перевода."));
}

// ── Меню «⋮»: «Закладки» (duopulse-193 — прежде экран был доступен только
// со стартового экрана: при открытом видео/оверлее закладок было не
// достать), «История» и «Восстановить вкладку» (duopulse-156 — паритет
// с пунктами главного меню десктопа). Запись — видео-вкладки и страницы
// web-оверлея (хук __duopulseVisit ниже); восстановление — стек закрытых
// вкладок (tabs.reopenLast).
root.querySelector<HTMLButtonElement>("#mMenuBookmarks")!.addEventListener("click", () => {
  setMenu(false);
  void bookmarks.openView();
});
historyBtn.addEventListener("click", () => {
  setMenu(false);
  history.setSheet(true);
});
reopenBtn.addEventListener("click", () => {
  setMenu(false);
  const reopened = tabs.reopenLast();
  note(reopened ? t("Вкладка восстановлена") : "");
});

// ── Диагностика (duopulse-164, паритет 1/8): лист из меню «⋮» — лёгкий
// снимок состояния (версия/канал, сеанс, память, счётчики сторов и адблока,
// обновления); десктопные метрики P-01..P-08 не переносятся (бюджеты
// десктопа). Вкладки и метка последней проверки — состояние фронта.
const diagnostics = new MobileDiagnostics({
  content,
  note,
  tabsCount: () => tabs.count,
  lastUpdateCheckMs: () => readLastCheck(),
  updateAvailableVersion: () =>
    lastUpdateUi.kind === "available" ? lastUpdateUi.version : null,
});
diagBtn.addEventListener("click", () => {
  setMenu(false);
  diagnostics.setSheet(true);
});

// ── VPN (duopulse-171, паритет 8/8): лист из меню «⋮» — тумблер тоннеля
// WireGuard, живой статус (rx/tx/ping событиями vpn:stats), профили (импорт
// .conf системным пикером SAF, удаление с ключом Keystore), режимы
// off/global/split и редактор split-правил; индикатор-щит в шапке при
// активном тоннеле. Восстановление сохранённого тоннеля — на старте (режим
// из split-rules.json переживает рестарт).
const vpn = new MobileVpn({
  content,
  note,
  closeMenu: () => {
    setMenu(false);
    setSettings(false);
  },
  barTop: root.querySelector<HTMLElement>(".m-bar-top")!,
});
vpnBtn.addEventListener("click", () => {
  setMenu(false);
  vpn.setSheet(true);
});
vpn.restoreOnBoot();

// duopulse-212: шапка web-оверлея — живое зеркало старта. Бейдж вкладок и
// щит VPN уже в DOM (конструкторы выше), videoOpen — внешний флаг
// (onTabActive); изменение состава пингует Kotlin (mobile_web_header_ping),
// строка закладок под адресом — тоже (duopulse-290: шапка оверлея рисует
// свою строку закладок по этому пингу),
// тот переопросит __duopulseHeaderState у видимого оверлея — см.
// header-ping.ts.
const headerWatch = watchHeaderState(
  root.querySelector(".m-tabs-badge")!,
  root.querySelector(".m-vpn-shield")!,
  () => String(videoOpen),
  () => void invoke<string>("mobile_web_header_ping").catch(() => {}),
  root.querySelector("#mBmBar") ?? undefined,
);

// ── Аккаунт Aila (этап 6 duopulse-112): блок в меню «⋮», листы входа и
// паролей; синк паролей/закладок — общее ядро с десктопом (aila.rs). После
// круга синка обновляем закладки (открытый экран и звёздочку) — данные
// могли прийти из облака.
const account = installMobileAccount(
  {
    note,
    closeMenu: () => {
    setMenu(false);
    setSettings(false);
  },
    onSynced: () => {
      void bookmarks.refreshIfOpen();
    },
  },
  root.querySelector<HTMLElement>("#mAila")!,
);
// duopulse-258: фоновый синк (воркер: правка с дебаунсом или периодический
// круг) изменил закладки — экран и строка под адресом перечитываются сами,
// а не только после кнопки «Синхронизировать».
void listen(bridge.events.historyChanged, () => {
  void bookmarks.refreshIfOpen();
});

// duopulse-311 (паритет duopulse-310): кэш фавиконов хоста обновлён в Core —
// web-оверлей загрузил страницу, Core сверил кэш с <link rel=icon> живого
// документа (сайт сменил иконку — значки обновляются сразу, не через 30
// дней TTL). Сеансную копию заменяем (bmbar.faviconCached — её читают чипы
// строки и нативная шапка оверлея), строку/экран закладок и шапку
// оверлея перерисовываем (ping переопросит __duopulseBookmarkBar).
void listen<HistoryFaviconChanged>(bridge.events.historyFaviconChanged, (ev) => {
  applyFaviconChanged(ev.payload.host, ev.payload.icon);
  void bookmarks.refreshIfOpen();
  void invoke<string>("mobile_web_header_ping").catch(() => {});
});

// ── Бар «Сохранить пароль?» (duopulse-165, паритет 2/8): сабмит формы
// логина в web-оверлее → кандидат в памяти Core (пароль наружу не выходит)
// → событие passwords:save_prompt → нижний лист. Кнопки решают командой
// mobile_password_resolve (save/never/dismiss) — запись видна в листе
// паролей выше. Инкогнито: оверлей закрывается, Core-флаг ставит
// setIncognito — предложений нет. Лист одноразовый (reconcile десктопного
// бара duopulse-142 мобильной ветке не нужен).
new MobilePassSave({ content, note });

// ── duo: субтитры и перевод (этап 2) ───────────────────────────────────
let duoPanel: import("./duo/panel").DuoPanel | null = null;
let videoOpen = false;
const duo = new MobileDuo(content, () => tabs.activeFrame, (s: DuoStatus) => {
  duoPanel?.setStatus(s);
  duoPanel?.setAsrBusy(duo.isAsrBusy);
  // Панель закрыта — статус duo виден в общей строке (панель открыта — только в ней).
  if (!duoPanel) {
    note(s.text ?? (videoOpen ? t("Плеер YouTube. Нажмите «duo» для субтитров и перевода.") : ""));
  }
});
// ASR (duopulse-167): прогресс конвейера (событие Core) — в статус duo
subscribeAsrProgress((p) => duo.onAsrProgress(p));
// ASR (duopulse-168): менеджер моделей локального движка — прогресс в статус
// (панель/общая строка), «done» обновляет снапшот и блок настроек панели
subscribeAsrModelProgress((p) => {
  const text = asrModelProgressText(p);
  if (duoPanel) {
    if (text) duoPanel.setStatus({ text, busy: p.phase === "download", error: p.phase === "error" });
    duoPanel.onAsrModelProgress(p.phase, p.error);
    if (p.phase === "done" || p.phase === "error") {
      void duo.loadAsrSettings().then(() => duoPanel?.refreshAsr());
    }
  } else if (text) {
    note(text);
  }
});
duoBtn.addEventListener("click", () => {
  if (duoPanel) {
    duoPanel.remove();
    duoPanel = null;
    return;
  }
  void (async () => {
    const { DuoPanel } = await import("./duo/panel");
    // настройки ASR подтягиваем до панели: первый тап без ключа раскроет
    // настройки, а не молчаливый отказ конвейера
    await duo.loadAsrSettings();
    duoPanel = new DuoPanel(
      {
        isNarrowPlayer: () => duo.isNarrowPlayer,
        onUpdate: (patch) => {
          duo.update(patch);
          duoPanel?.sync();
        },
        onClose: () => {
          duoPanel?.remove();
          duoPanel = null;
        },
        onAsrRun: () => {
          void duo.recognizeSpeech().then(() => {
            duoPanel?.refreshList(duo.trackList);
            duoPanel?.sync();
          });
        },
        onAsrCancel: () => duo.cancelAsr(),
        onAsrSaveSettings: (patch) => duo.saveAsrSettings(patch),
        onAsrDownloadModel: (size) => duo.downloadModel(size),
        onAsrDeleteModel: (size) => duo.deleteModel(size),
      },
      () => duo.currentSettings,
      () => duo.trackList,
      () => duo.currentVideoId !== null,
      () => duo.asrSettingsView,
    );
    content.appendChild(duoPanel.root);
    duoPanel.refreshList(duo.trackList);
    // duopulse-210: последний статус duo — в панель при открытии: отказ
    // (429/сеть), случившийся ДО открытия панели, прежде был невидим и
    // выглядел «субтитры просто не работают»
    const last = duo.lastDuoStatus;
    if (last) duoPanel.setStatus(last);
  })();
});
// диагностика e2e-стендов (duopulse-210): снапшот duo-сессии
(window as { __duopulseMobileDuo?: () => unknown }).__duopulseMobileDuo = () =>
  duo.snapshot();

// ── Загрузки с YouTube (duopulse-121 → 122): «⬇» на экране видео открывает
// лист выбора — аудио (m4a/opus), видео (mp4, склейка со звуком) и субтитры
// (srt); медиа качает fetch внутри youtube-iframe (dl-fetcher.js), файл
// собирает Rust и сохраняет в медиатеку (подробности — src/mobile/download.ts).
const music = createMusicDownloader({
  getVideoId: () => duo.currentVideoId,
  host: content,
  getFrame: () => tabs.activeFrame,
  render: (text) => {
    if (text) note(text);
  },
});
musicBtn.addEventListener("click", () => music.start());
// диагностика e2e-стендов (как __duopulseMobileTranslate)
(window as { __duopulseMobileMusic?: () => unknown }).__duopulseMobileMusic = () =>
  music.stateSnapshot();

// ── Перевод выделенного текста (duopulse-103): мобильный вход в gtx-конвейер
// десктопного пункта «Перевести выделение». Вход два: long-press по тексту
// нашей страницы (omnibox; кросс-доменный iframe плеера недостижим) → чип
// «Перевести» у выделения → бабл; и «Перевести текст…» в этом меню — лист с
// полем ввода. Последний язык — как поисковик, в localStorage (инкогнито —
// до перезапуска).
const selectionTranslate = installMobileSelectionTranslate(
  document,
  createSelectionPorts(invoke, () => incognito),
);

// ── Просмотрщик PDF (карточка duopulse-119) и проигрыватель видео из
// системы (duopulse-179): DuoPulse — кандидат «Открыть с помощью» для
// application/pdf и video/* (intent-filter'ы); PDF рисуется pdf.js (WebView
// Android PDF не рендерит), видео играет сам <video> через протокол
// mobilevideo (Range/206 — перемотка). poll — на старте (холодный запуск с
// файлом) и по возврату фокуса (onNewIntent при живом приложении;
// visibilitychange срабатывает надёжнее focus-события WebView). Десктоп
// ветки не касается: там PDF показывает WebView2, видео открывает вкладкой
// file:// (duopulse-176).
let videoView: ReturnType<typeof createMobileVideo> | null = null;
// docx-просмотрщик объявлен до PDF: hideContent PDF гасит и его (два
// системных файла, открытых подряд, не живут в оверлеях одновременно)
let docsView: ReturnType<typeof createMobileDocs> | null = null;
const pdfView = createMobilePdf({
  note,
  host: content,
  hideContent: () => {
    start.hidden = true;
    tabs.setVisible(false);
    videoView?.close();
    docsView?.close();
  },
  restoreContent: () => {
    tabs.setVisible(true);
    start.hidden = tabs.active !== null;
  },
  showInOmnibox: (text) => {
    omnibox.value = text;
  },
  setVideoButtons: (visible) => {
    duoBtn.hidden = !visible;
    musicBtn.hidden = !visible;
  },
});
const video = createMobileVideo({
  note,
  host: content,
  closeOthers: () => {
    pdfView.close();
    docsView?.close();
  },
  hideContent: () => {
    start.hidden = true;
    tabs.setVisible(false);
  },
  restoreContent: () => {
    tabs.setVisible(true);
    start.hidden = tabs.active !== null;
  },
  showInOmnibox: (text) => {
    omnibox.value = text;
  },
  setVideoButtons: (visible) => {
    duoBtn.hidden = !visible;
    musicBtn.hidden = !visible;
  },
});
videoView = video;
// Просмотрщик .docx из «Открыть с помощью» (этап 1 duopulse-264): intent-
// filter docx-документов, хелпер копирует файл в cache/docx, документ
// рисуется docx-preview (общее ядро src/docs/viewer.ts) — как PDF, но
// оверлей без пагинации (документ скроллится целиком)
const docxView = createMobileDocs({
  note,
  host: content,
  hideContent: () => {
    start.hidden = true;
    tabs.setVisible(false);
    videoView?.close();
    pdfView.close();
  },
  restoreContent: () => {
    tabs.setVisible(true);
    start.hidden = tabs.active !== null;
  },
  showInOmnibox: (text) => {
    omnibox.value = text;
  },
  setVideoButtons: (visible) => {
    duoBtn.hidden = !visible;
    musicBtn.hidden = !visible;
  },
});
docsView = docxView;
// Просмотр изображений из «Открыть с помощью» (duopulse-286): intent-filter
// image/*, хелпер копирует файл в cache/image, показывает web-оверлей —
// страницу и байты отдаёт intercept оверлея (жесты зума — Chromium). Режим
// инкогнито — текущий, как у обычного openUrl
const imageView = createMobileImage({
  note,
  incognito: () => incognito,
});
const pollFiles = () => {
  void pdfView.poll();
  void video.poll();
  void docxView.poll();
  void imageView.poll();
};
pollFiles();
window.addEventListener("focus", pollFiles);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") pollFiles();
});
// диагностика стендов (как __duopulseMobileTranslate/__duopulseMobileMusic)
(window as { __duopulseMobilePdf?: () => unknown }).__duopulseMobilePdf = () =>
  pdfView.snapshot();
(window as { __duopulseMobileVideo?: () => unknown }).__duopulseMobileVideo = () =>
  video.snapshot();
(window as { __duopulseMobileDocs?: () => unknown }).__duopulseMobileDocs = () =>
  docxView.snapshot();
(window as { __duopulseMobileImage?: () => unknown }).__duopulseMobileImage = () =>
  imageView.snapshot();
// диагностика стендов (e2e/selection/mobile.mjs)
(window as { __duopulseMobileTranslate?: () => unknown }).__duopulseMobileTranslate = () =>
  selectionTranslate.stateSnapshot();
root.querySelector<HTMLButtonElement>("#mTranslate")!.addEventListener("click", () => {
  setMenu(false);
  selectionTranslate.openSheet(content);
});

// ── Поисковик по умолчанию (duopulse-085): Google, выбор — селектор
// стартового экрана, хранение — localStorage (у мобильной обёртки нет
// settings.json и команд Core — см. шапку).
const ENGINE_KEY = "duopulse.mobile.searchEngine";
let engine: MobileEngineId = normalizeEngine(
  (typeof localStorage !== "undefined" && localStorage.getItem(ENGINE_KEY)) || null,
);
const engineSel = root.querySelector<HTMLSelectElement>("#mEngine")!;
for (const e of MOBILE_SEARCH_ENGINES) {
  const opt = document.createElement("option");
  opt.value = e.id;
  opt.textContent = e.title;
  opt.selected = e.id === engine;
  engineSel.append(opt);
}
engineSel.addEventListener("change", () => {
  engine = normalizeEngine(engineSel.value);
  try {
    // инкогнито: выбор движка живёт в памяти до перезапуска (карточка 096)
    if (!incognito) localStorage.setItem(ENGINE_KEY, engine);
  } catch {
    // приватный режим без localStorage — выбор живёт до перезапуска
  }
});

// ── Язык интерфейса (duopulse-138, этап 4 i18n): селектор в меню «⋮», тот
// же набор, что на странице настроек десктопа (UI_LANGS). Выбор — setUiLang:
// пишет язык в Core (mobile_ui_lang_set — раздел "ui" мобильного settings.json)
// и перезагружает страницу; в инкогнито выбор тоже честный — язык не след
// активности (в отличие от движка), чистится только кэш localStorage.
const langSel = root.querySelector<HTMLSelectElement>("#mLang")!;
for (const l of UI_LANGS) {
  const opt = document.createElement("option");
  opt.value = l.id;
  opt.textContent = l.label;
  opt.selected = l.id === uiLang;
  langSel.append(opt);
}
langSel.addEventListener("change", () => {
  const next = UI_LANGS.find((l) => l.id === langSel.value)?.id;
  if (next && next !== uiLang) void setUiLang(next);
});

// ── Блокировщик рекламы (duopulse-144): тумблер полного движка (EasyList +
// uBO + quick-fixes — тот же Core, что на десктопе) для web-оверлея.
// Состояние — ключ "adblock" мобильного settings.json (переживает
// перезапуск); выкл — оверлей остаётся на лёгком хостовом списке
// (duopulse-139). Инкогнито не трогает: настройка и списки — не след
// активности.
const adblockSel = root.querySelector<HTMLSelectElement>("#mAdblock")!;
for (const [v, label] of [["on", t("Вкл")], ["off", t("Выкл")]] as const) {
  const opt = document.createElement("option");
  opt.value = v;
  opt.textContent = label;
  adblockSel.append(opt);
}
void invoke<{ enabled: boolean }>("mobile_adblock_status")
  .then((s) => {
    adblockSel.value = s.enabled ? "on" : "off";
  })
  .catch(() => {
    adblockSel.value = "on"; // команда недоступна — дефолт включён
  });
adblockSel.addEventListener("change", () => {
  void invoke("mobile_adblock_set_enabled", { on: adblockSel.value === "on" }).catch(() => {});
});

// ── Строка закладок под адресом (duopulse-219, пожелание «как в windows-
// версии, по умолчанию включено»): чипы закладок под строкой поиска, тап —
// переход. Настройка вида — localStorage (клавиша модуля bookmarks),
// дефолт «вкл»; применение — setBarEnabled модуля закладок.
const bmbarSel = root.querySelector<HTMLSelectElement>("#mBmbar")!;
for (const [v, label] of [["on", t("Вкл")], ["off", t("Выкл")]] as const) {
  const opt = document.createElement("option");
  opt.value = v;
  opt.textContent = label;
  bmbarSel.append(opt);
}
bmbarSel.value = bmBarEnabled() ? "on" : "off";
bmbarSel.addEventListener("change", () => {
  bookmarks.setBarEnabled(bmbarSel.value === "on");
});

/** Открыть адрес системным браузером (mobile.open_url → Intent ACTION_VIEW):
 * фолбэк web-оверлея — оверлей недоступен (старая сборка без команды,
 * ошибка хелпера) лучше внешним браузером, чем «ничего не открылось»
 * (duopulse-085). */
async function openExternal(url: string): Promise<void> {
  try {
    const r = await invoke<string>("mobile_open_url", { url });
    note(r === "opened" ? t("Открыл в браузере: {url}", { url: isoLtr(url) }) : r);
  } catch (e) {
    note(t("Не удалось открыть: {error}", { error: String(e) }));
  }
}

/** Открыть адрес в приложении (duopulse-126): YouTube-видео — вкладка
 *  /embed-плеера, поиск и прочие сайты — нативный web-оверлей поверх UI
 *  (MobileWebHelper: шапка как у мобильной ветки — назад/логотип/адрес-чип/
 *  «▶ duo»/меню «⋮», duopulse-145). Прежде всё
 *  не-видео уходило в системный браузер (Chrome) — страницы с
 *  X-Frame-Options в iframe не встраиваются; оверлей снимает ограничение.
 *  Инкогнито (duopulse-211) — оверлей на изолированном профиле WebView,
 *  внутри приложения, а не в системном браузере.
 *  Активное видео под оверлеем — на паузу (звучать за выдачей оно не
 *  должно, duopulse-139); вкладка остаётся в переключателе. */
async function openInApp(url: string): Promise<void> {
  if (tabs.active) tabs.newTab();
  try {
    // Инкогнито (duopulse-211): оверлей открывается на ИЗОЛИРОВАННОМ профиле
    // WebView (MobileWebHelper, MULTI_PROFILE) — прежде режим выкидывал все
    // запросы в системный браузер (жалоба «перенаправляет в хром»); системный
    // WebView без multi-profile — общий профиль, следы чистит выход из режима
    const r = await invoke<string>("mobile_web_open", { url, incognito });
    if (r === "opened") {
      note(t("Открыл в приложении: {url}", { url: isoLtr(url) }));
      return;
    }
    note(r);
  } catch {
    // команды нет (десктоп-сборка UI) или хелпер отказал — системный браузер
    await openExternal(url);
  }
}

/** Загрузить адрес: YouTube-видео — во вкладку (новую из закладок/линков
 *  стартового экрана, заменой текущей — из omnibox, как вкладка Chrome);
 *  поиск и прочие адреса — web-оверлей в приложении (duopulse-126). */
async function navigate(input: string, newTab = false): Promise<void> {
  const res = resolveMobileInput(input, engine);
  // YouTube-видео — встраиваемый /embed-плеер (единственный официальный
  // путь в iframe); поиск и прочие адреса — web-оверлей.
  const videoId = res.kind === "url" ? videoIdOfEmbed(res.url) : null;
  if (videoId) {
    pdfView.close();
    docxView?.close();
    video.close();
    tabs.open(videoId, "", newTab); // доводку хрома делает onTabActive
    return;
  }
  await openInApp(res.url);
}

/** Вход для кнопки «▶ duo» web-оверлея (duopulse-126): Kotlin-хелпер
 *  закрывает оверлей и дергает этот глобал в UI-webview Tauri — видео
 *  открывается во встроенном плеере, как из omnibox (новая вкладка).
 *  duopulse-139: и для автоперехода — ссылка YouTube-видео из выдачи
 *  открывается плеером (без страницы m.youtube с рекламой); оверлей не
 *  закрывается, а прячется — «назад» из плеера вернёт к выдаче. */
(window as { __duopulseOpenVideo?: (id: string) => void }).__duopulseOpenVideo = (id: string) => {
  if (!/^[\w-]{6,20}$/.test(id)) return; // id из evaluateJavascript — проверяем
  pdfView.close();
  docxView?.close();
  video.close();
  tabs.open(id, "", true);
};

/** duopulse-335 (пожелание «при открытии в новой вкладке видео открывалось
 *  в новой вкладке, но не переходило в неё — с главной YouTube набираю много
 *  и смотрю потом»): вход того же меню долгого нажатия web-оверлея, но плеер
 *  НЕ поднимается — вкладка видео фоновая (ленивая, как восстановленные),
 *  оверлей Kotlin не прячется, страница остаётся на экране; бейдж шапки
 *  растёт через watchHeaderState (мутация бейджа). Заголовок — из
 *  player-ответа (duo_yt_player; Core кэширует ответ на час — при первом
 *  просмотре список дорожек не переспрашивается); отказ сети — строка листа
 *  остаётся «видео <id>», при выборе вкладки заголовок уточнит onTabActive. */
(window as { __duopulseOpenVideoBackground?: (id: string) => void }).__duopulseOpenVideoBackground = (id: string) => {
  if (!/^[\w-]{6,20}$/.test(id)) return; // id из evaluateJavascript — проверяем
  tabs.openBackground(id);
  void invoke<unknown>("duo_yt_player", { videoId: id, hl: uiLang })
    .then((r) => tabs.setTitle(id, titleOfPlayerResponse(r)))
    .catch(() => {});
};

// duopulse-237: реплей после onPause-паузы при уходе приложения в фон (Kotlin
// MobileMediaHelper.onActivityPauseEnd) — только АКТИВНАЯ вкладка, та, что
// играла. Прежде Kotlin слал playVideo во все iframe разом, и в фоне звучали
// все вкладки (жалоба «играют все вкладки, а нужно чтобы играла только
// активная»). Хук вызывается, лишь когда зонд решил, что источник — вкладка.
(window as { __duopulseBgReplay?: () => boolean }).__duopulseBgReplay = () =>
  tabs.resumeActive();

/** Вход для «⬇» web-оверлея (duopulse-207): открыть YouTube-видео во
 *  встроенном плеере и поднять лист загрузок (аудио/видео/субтитры) — та же
 *  кнопка «⬇», что в шапке ветки. Лист ждёт готовности движка видео
 *  (duo.currentVideoId), потолок 15 с — видео не поднялось, лист не дёргаем. */
(window as { __duopulseOpenVideoDownload?: (id: string) => void }).__duopulseOpenVideoDownload = (
  id: string,
) => {
  if (!/^[\w-]{6,20}$/.test(id)) return; // id из evaluateJavascript — проверяем
  pdfView.close();
  docxView?.close();
  video.close();
  tabs.open(id, "", true);
  const started = Date.now();
  const poll = () => {
    if (duo.currentVideoId === id) {
      music.start();
      return;
    }
    if (Date.now() - started < 15000) window.setTimeout(poll, 400);
  };
  window.setTimeout(poll, 400);
};

/** Визит страницы web-оверлея в историю (duopulse-156): Kotlin-хелпер зовёт
 *  из onPageFinished с URL и заголовком страницы; запись валидируется и
 *  молчит в инкогнито (см. MobileHistory.record). */
(window as { __duopulseVisit?: (url: string, title: string) => void }).__duopulseVisit = (
  url: string,
  title: string,
) => history.record(String(url).slice(0, 2000), String(title ?? "").slice(0, 300));

/** Подсказка фавикона web-оверлея (duopulse-311, паритет duopulse-310):
 *  Kotlin onPageFinished прочёл адрес <link rel=icon> живой страницы
 *  (assets/duopulse/favicon-probe.js — тот же текст, что ExecuteScript
 *  десктопа) — Core сверяет кэш хоста с источником: смена адреса — новая
 *  иконка сразу (событие history:favicon_changed), тот же адрес старше 6 ч —
 *  условный GET. Инкогнито молчит: хосты не попадают в профиль (как визиты). */
(window as { __duopulseFaviconHint?: (url: string, hint: string) => void })
  .__duopulseFaviconHint = (url, hint) => {
  if (incognito) return;
  void bridge.history.faviconHint({ url, hint });
};

/** Оверлей веб-поиска вернулся на экран (Kotlin show() после системного
 *  «назад» из встроенного плеера, duopulse-139): активное видео под ним —
 *  на паузу (выдача снова перед пользователем, плеер не звучит в фоне). */
(window as { __duopulseOverlayShown?: () => void }).__duopulseOverlayShown = () => {
  if (tabs.active) tabs.newTab();
};

function goFromOmnibox(): void {
  const value = omnibox.value;
  void navigate(value);
  omnibox.blur();
}

/** «Домой» — стартовый экран: закрыть PDF, новая вкладка (открытые видео
 *  остаются в фоне — переключатель вкладок в шапке, до duopulse-123 «домой»
 *  убивал единственное видео), чистый omnibox в фокусе. Кроме кнопки «⌂»
 *  зовётся пунктом «Главная DuoPulse» меню «⋮» web-оверлея (хук
 *  __duopulseGoHome из MobileWebHelper, duopulse-145; оверлей к этому
 *  моменту уже спрятан). duopulse-290: страницы web-оверлея больше НЕ
 *  закрываем — они остались вкладками (прежде mobile_web_close здесь убивал
 *  единственную страницу: «домой» был выходом из браузера) и живут до
 *  закрытия в листе вкладок. */
function goHome(): void {
  setMenu(false);
  setSettings(false);
  pdfView.close();
  docxView?.close();
  video.close();
  tabs.newTab();
  note("");
  omnibox.value = "";
  omnibox.focus();
}

go.addEventListener("click", goFromOmnibox);
omnibox.addEventListener("keydown", (e) => {
  if (e.key === "Enter") goFromOmnibox();
});
home.addEventListener("click", goHome);
// Вход для пункта «Главная DuoPulse» меню «⋮» web-оверлея (duopulse-145):
// Kotlin-хелпер дергает глобал в UI-webview Tauri, предварительно спрятав
// оверлей (duopulse-290: страницы остаются вкладками, goHome их не закрывает).
(window as { __duopulseGoHome?: () => void }).__duopulseGoHome = () => goHome();
// Входы кнопки-очков «инкогнито» web-оверлея (duopulse-207): шапка оверлея —
// зеркало .m-bar, очки переключают режим той же логикой, что на старте
// (включение закрывает сам оверлей — он на системном профиле WebView);
// __duopulsePrivateOn — состояние для подсветки кнопки.
(window as { __duopulseTogglePrivate?: () => void }).__duopulseTogglePrivate = () =>
  setIncognito(!incognito);
(window as { __duopulsePrivateOn?: () => boolean }).__duopulsePrivateOn = () => incognito;
// Входы меню «⋮» web-оверлея (duopulse-193 — в оверлее не было ни закладок,
// ни настроек): «Закладки» — список в основной ветке (оверлей прячется,
// «назад» вернёт к странице); «Настройки» — лист настроек основной ветки
// (duopulse-302: именно лист настроек, не список «⋮» — пункт оверлея так и
// называется «Настройки DuoPulse»; поисковик/язык/аккаунт/VPN/обновления —
// прежде из оверлея были доступны только тумблеры YouTube и блокировщика).
(window as { __duopulseShowBookmarks?: () => void }).__duopulseShowBookmarks = () => {
  setMenu(false);
  setSettings(false);
  void bookmarks.openView();
};
(window as { __duopulseOpenSettings?: () => void }).__duopulseOpenSettings = () => {
  setSettings(true);
};
// Входы шапки web-оверлея (duopulse-210 — зеркало старта): кнопка вкладок
// открывает тот же лист, щит VPN — лист VPN, а хук __duopulseHeaderState
// отдаёт живой состав шапки старта (вкладки/видео/VPN) — ряд 1 оверлея
// повторяет старт, а не живёт своей жизнью.
(window as { __duopulseShowTabs?: () => void }).__duopulseShowTabs = () => {
  setSettings(false);
  tabs.openSwitcher();
};
(window as { __duopulseShowVpn?: () => void }).__duopulseShowVpn = () => {
  setMenu(false);
  setSettings(false);
  vpn.setSheet(true);
};
(window as { __duopulseHeaderState?: () => { tabs: number; video: boolean; vpn: boolean } })
  .__duopulseHeaderState = () => ({
  tabs: tabs.count,
  video: videoOpen,
  vpn: !root.querySelector<HTMLElement>(".m-vpn-shield")?.hidden,
});
// duopulse-290: web-вкладки оверлея (страницы) — зеркало листа. Kotlin шлёт
// состав хуком на каждое изменение (открытие/закрытие/переключение/заголовок
// страницы); на старте UI-webview список переспрашиваем — вкладки переживают
// его перезагрузку (смена языка). Тап по строке — показать вкладку, ✕ —
// закрыть (mobile_web_select / mobile_web_close_tab в MobileTabs).
// duopulse-292: восстановленные сессией вкладки приходят тем же каналом; в
// инкогнито зеркало web-вкладок пусто (setWebTabs([])) — сессия обычного
// режима приватному листу не показывается, как и не пишется в файл
(window as { __duopulseWebTabs?: (list: unknown) => void }).__duopulseWebTabs = (list) =>
  tabs.setWebTabs(incognito ? [] : parseWebTabs(list));
void invoke<string>("mobile_web_tabs")
  .then((raw) => tabs.setWebTabs(incognito ? [] : parseWebTabs(raw)))
  .catch(() => {});
// строка закладок шапки web-оверлея (duopulse-290: «зашёл на страницу —
// закладок сверху нет, только при старте»): та же модель, что под адресом
// старта; папка чипа — экран закладок в группе (оверлей уже спрятан)
(window as { __duopulseBookmarkBar?: () => unknown }).__duopulseBookmarkBar = () =>
  bookmarks.barItems();
// перечитать стор перед снимком: ☆ и меню оверлея пишут закладки прямо в Core
// (JNI), события history:changed нет — свежий список строка старта получает
// этим хуком, а её перерисовка пингует оверлей (дедуп по JSON гасит цикл)
(window as { __duopulseBookmarkBarRefresh?: () => void }).__duopulseBookmarkBarRefresh = () =>
  void bookmarks.refreshBar();
(window as { __duopulseOpenBookmarkGroup?: (id: number) => void }).__duopulseOpenBookmarkGroup = (
  id: number,
) => {
  setMenu(false);
  void bookmarks.openGroup(Number(id));
};
// duopulse-294 (жалоба «меню закладок на страницах не такое, как на старте —
// сделай одинаковым»): long-press чипа строки шапки оверлея — то же меню
// закладки, что у чипа старта (открыть в новой вкладке / переименовать /
// удалить); фавикон пришёл в кэш — перерисовать нативную строку оверлея
(window as { __duopulseBookmarkMenu?: (url: string) => boolean }).__duopulseBookmarkMenu = (url) =>
  bookmarks.openBarMenu(url);
(window as { __duopulseBookmarkBarPing?: () => void }).__duopulseBookmarkBarPing = () =>
  void invoke<string>("mobile_web_header_ping").catch(() => {});
// duopulse-210: только кнопки-ссылки стартового экрана (data-url); кнопка
// «Закладки» (bookmarks.ts) тоже носит класс .m-quick, но БЕЗ data-url —
// прежний цикл вешал на неё navigate("") и тап открывал пустой поиск
// Google поверх приложения (видео и закладки «исчезали»).
for (const b of root.querySelectorAll<HTMLButtonElement>(".m-quick[data-url]")) {
  b.addEventListener("click", () => {
    omnibox.value = b.dataset.url ?? "";
    void navigate(b.dataset.url ?? "");
  });
}

// Версия сборки — из контекста приложения (только чтение, доступ есть у
// любой webview с core:default): стартовый экран и меню настроек.
void getVersion()
  .then((v) => {
    root.querySelector("#mVersion")!.textContent = t("версия {version}", { version: v });
    root.querySelector("#mVersionMenu")!.textContent = t("DuoPulse {version} · мобильная ветка", { version: v });
  })
  .catch(() => {});

// ── Восстановление сессии (duopulse-123): после перезапуска приложения
// возвращаем вкладки прошлого запуска — активная грузится сразу (без
// autoplay — автозвук после рестарта был бы неожиданным), фоновые лениво
// при первом переключении. В инкогнито сессия не писалась — restore ничего
// не найдёт, чистый старт.
try {
  const saved = parseSavedTabs(localStorage.getItem(TABS_KEY));
  if (saved) tabs.restore(saved);
} catch {
  /* нет localStorage — чистый старт */
}

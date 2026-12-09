// Панель «Установить как приложение» (этап 1 duopulse-243): хост — child-webview
// панель kind=webapp (index.html #webappInstallForm, panel-window/panel-boot/
// chrome_panel.rs — 5 мест реестра duopulse-090). Вход: пункт «⋮»-меню
// (mainmenu.ts case "installApp") открывает панель у кнопки меню; здесь —
// probe меты активной вкладки (bridge webapps.meta → document-событие
// duopulse-webapp-probe → content/webapp.ts → WebMessage «webapp-meta» →
// событие webapps:meta с тем же reqId), форма (имя из манифеста/<title>,
// чекбоксы «Рабочий стол»/«Меню Пуск») и установка (bridge webapps.install:
// стор web_apps, иконка, ярлыки .lnk — запуск --duopulse-app=<id> оживит
// этап 2, карточка 249).
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { bridge } from "../bridge";
import type { TabInfo, WebAppMetaSnapshot, WebappsMeta } from "../bridge/gen/types";
import { t } from "../i18n";
import { closePanel } from "./panel-window";

const form = document.getElementById("webappInstallForm") as HTMLFormElement;
const siteEl = document.getElementById("webappInstallSite") as HTMLDivElement;
const nameEl = document.getElementById("webappInstallName") as HTMLInputElement;
const desktopEl = document.getElementById("webappInstallDesktop") as HTMLInputElement;
const startEl = document.getElementById("webappInstallStart") as HTMLInputElement;
const statusEl = document.getElementById("webappInstallStatus") as HTMLDivElement;
const okBtn = document.getElementById("webappInstallOk") as HTMLButtonElement;
const cancelBtn = document.getElementById("webappInstallCancel") as HTMLButtonElement;

/** Таймаут ответа probe: внутренние страницы (duopulse://) бандла не имеют —
 *  probe молчит; говорим прямо, а не «крутится» вечно. */
const PROBE_TIMEOUT_MS = 4000;

/** Живой подписчик события webapps:meta (снимается на закрытии панели). */
let unlisten: UnlistenFn | null = null;

/** Отключение кнопки на время установки (двойной клик — двойной install). */
let installing = false;

/** Внутренняя страница (duopulse://) или сайт-вкладка: до probe панель не
 *  знает, куда смотрит, — читаем состав вкладок сами (жалоба duopulse-257:
 *  вкладка duopulse://apps терпеливо ждала таймаут, вместо подсказки).
 *  Адрес тянем из Core: доверять location панели нельзя — это отдельный
 *  webview с собственным duopulse://-адресом. */
function activeTabIsInternal(url: string): boolean {
  return !/^https?:\/\//i.test(url.trim());
}

/** Предложенное имя из меты: манифест (name → short_name) → <title> → хост. */
function suggestedName(meta: WebAppMetaSnapshot): string {
  const fromManifest =
    meta.manifest.name?.trim() || meta.manifest.shortName?.trim() || "";
  if (fromManifest) return fromManifest;
  if (meta.title.trim()) return meta.title.trim();
  try {
    return new URL(meta.url).host;
  } catch {
    return meta.url;
  }
}

function setStatus(text: string, state: "info" | "ok" | "error"): void {
  statusEl.textContent = text;
  statusEl.dataset.state = state;
  statusEl.hidden = false;
  // Ошибка сворачивает панель до двух строк (жалоба duopulse-257: длинные
  // тексты не влезали в окно, обрезались молча); «Готово»/«Устанавливаю…»
  // лишь подсвечивают строку — панель не прыгает.
  siteEl.hidden = state === "error";
}

function clearStatus(): void {
  statusEl.hidden = true;
  statusEl.textContent = "";
  delete statusEl.dataset.state;
  siteEl.hidden = false;
}

/** Открытие панельного режима (panel-boot): мета ещё не известна — шлём
 *  probe и ждём webapps:meta. Внутренние страницы Core ловим сами (см.
 *  activeTabIsInternal) — подсказка без четырёхсекундного ожидания. */
export function openWebappInstallPanel(): void {
  form.addEventListener("submit", (e) => e.preventDefault());
  clearStatus();
  okBtn.disabled = true;
  nameEl.value = "";
  siteEl.textContent = t("Опрашиваю страницу…");
  desktopEl.checked = true;
  startEl.checked = true;
  void (async () => {
    const tabs = await bridge.tabs.list().then((r) => r.tabs).catch(() => [] as TabInfo[]);
    const active = tabs.find((tab) => tab.active);
    if (!active || activeTabIsInternal(active.url)) {
      // внутренняя страница (duopulse://…) — probe молчит всегда; показываем
      // подсказку сразу, кнопка остаётся выключенной
      siteEl.textContent = "";
      setStatus(t("Внутренняя страница — откройте сайт, «⋮» → «Установить как приложение…»"), "error");
      return;
    }
    if (!unlisten) void probeMeta();
  })();
}

/** Probe: webapps.meta → reqId → событие webapps:meta (или таймаут). */
async function probeMeta(): Promise<void> {
  let reqId: number;
  try {
    reqId = await bridge.webapps.meta();
  } catch (e) {
    siteEl.textContent = t("Активной вкладки нет");
    setStatus(String(e), "error");
    return;
  }
  const timer = setTimeout(() => {
    if (okBtn.disabled) {
      // короткий текст: адрес страницы невалиден (probe и так не ответил),
      // а длинная строка не влезала в окно панели (жалоба duopulse-257)
      siteEl.textContent = "";
      setStatus(t("Страница не ответила — откройте вкладку сайта"), "error");
    }
  }, PROBE_TIMEOUT_MS);
  unlisten?.();
  unlisten = await listen<WebappsMeta>("webapps:meta", (event) => {
    if (event.payload.reqId !== reqId) return;
    clearTimeout(timer);
    fillForm(event.payload.meta);
  });
}

/** Мета получена: адрес, имя, «уже установлено?» (список Core). */
function fillForm(meta: WebAppMetaSnapshot): void {
  siteEl.textContent = meta.url;
  nameEl.value = suggestedName(meta);
  okBtn.disabled = false;
  clearStatus();
  void (async () => {
    // тот же адрес уже в сторе — установка станет обновлением, скажем это
    // (сама установка идемпотентна: id = hex(sha256(url))[:16] в Core)
    try {
      const list = await bridge.webapps.list();
      if (list.apps.some((a) => a.url === meta.url)) {
        setStatus(t("Уже установлено — повторная установка обновит ярлыки"), "info");
      }
    } catch {
      /* список недоступен — не мешаем установке */
    }
  })();
}

okBtn.addEventListener("click", () => {
  if (installing) return;
  installing = true;
  okBtn.disabled = true;
  setStatus(t("Устанавливаю…"), "info");
  void bridge.webapps
    .install({
      name: nameEl.value,
      desktop: desktopEl.checked,
      startmenu: startEl.checked,
    })
    .then((res) => {
      installing = false;
      if (res.created.length > 0) {
        setStatus(t("Установлено: ") + res.created.join("\n"), "ok");
      } else {
        setStatus(t("Записано без ярлыков (корни не выбраны)"), "ok");
      }
      okBtn.textContent = t("Готово");
      okBtn.disabled = false;
    })
    .catch((e: unknown) => {
      installing = false;
      okBtn.disabled = false;
      setStatus(String(e), "error");
    });
});

cancelBtn.addEventListener("click", () => closePanel());

// Кнопка «⋮» меню управления приложением + Ctrl-зум app-окон
// (duopulse-255, жалоба «нет возможности управлять установленной
// программой»): app-окно лишено хрома браузера — кнопка-оверлей в духе
// Chrome (справа сверху) открывает НАТИВНОЕ меню Core (WebMessage
// «app-menu» → webapps/menu.rs: масштаб/ссылка/пароли/удаление);
// HTML-меню физически ушло бы под контентный webview (спайк 086).
// Маркер window.__DUOPULSE_APP__ ставит init-скрипт окна приложения
// (webapps/window.rs) — в обычных вкладках кнопки нет.
// Клавиши масштаба (Ctrl+= / Ctrl+- / Ctrl+0) ловим ДО страницы:
// WebView2 собственных аксселераторов не даёт, сайт не должен
// перехватить стандартное поведение (YouTube вешает свои +/-).
export interface AppMenuPorts {
  post(message: Record<string, unknown>): void;
}

/** Кнопка и слушатель клавиш; снимается stop()-ом (тесты). */
export class AppMenuButton {
  private readonly doc: Document;
  private readonly win: Window;
  private readonly ports: AppMenuPorts;
  private readonly button: HTMLButtonElement;
  private readonly onKey: (e: KeyboardEvent) => void;
  /** Монтирование отложено, пока нет documentElement (document-start до
   * <html>: WebView2 исполняет init-скрипты в пустом документе). */
  private mounted = false;

  constructor(doc: Document, win: Window, ports: AppMenuPorts) {
    this.doc = doc;
    this.win = win;
    this.ports = ports;
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "dp-appmenu-btn";
    button.title = "Меню приложения";
    button.setAttribute("aria-label", "Меню приложения");
    button.innerHTML =
      '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">' +
      '<circle cx="8" cy="3" r="1.6"/><circle cx="8" cy="8" r="1.6"/>' +
      '<circle cx="8" cy="13" r="1.6"/></svg>';
    button.addEventListener("click", () => this.reportMenu(), { passive: true });
    this.button = button;
    this.mount();
    // Ctrl+масштаб — до слушателей страницы (capture), с гашением:
    // поведение стандартное, сайту его не показываем (окно живо сразу —
    // слушатель вешаем без ожидания DOM)
    this.onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.metaKey) return;
      const act =
        e.key === "=" || e.key === "+" ? "in" : e.key === "-" || e.key === "_" ? "out" : e.key === "0" ? "reset" : null;
      if (!act) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.ports.post({ duopulse: "app-zoom", act });
    };
    win.addEventListener("keydown", this.onKey, { capture: true });
  }

  /** Стили+кнопка в DOM: document-start может быть РАНЬШЕ <html> — тогда
   * ждем первого DOM-события (WebView2 исполняет init-скрипты в пустом
   * документе; прямой appendChild к null гасил весь бандл app-окна). */
  private mount(): void {
    if (this.doc.documentElement) {
      this.doMount();
      return;
    }
    this.doc.addEventListener("readystatechange", this.onMountState);
    this.doc.addEventListener("DOMContentLoaded", this.onMountState);
  }

  private readonly onMountState = (): void => this.doMount();

  private doMount(): void {
    this.doc.removeEventListener("readystatechange", this.onMountState);
    this.doc.removeEventListener("DOMContentLoaded", this.onMountState);
    if (this.mounted) return;
    this.mounted = true;
    injectStyles(this.doc);
    this.doc.documentElement.appendChild(this.button);
  }

  /** Клик «⋮»: точка под кнопкой (меню раскрывается вниз, как у Chrome). */
  private reportMenu(): void {
    const rect = this.button.getBoundingClientRect();
    this.ports.post({
      duopulse: "app-menu",
      x: Math.round(rect.left),
      y: Math.round(rect.bottom),
    });
  }

  /** Тестам и снапшотам: кнопка «⋮» в документе. */
  state(): { visible: boolean } {
    return { visible: this.doc.contains(this.button) };
  }

  /** Снять слушатели и кнопку (навигация документа — тесты). */
  stop(): void {
    this.win.removeEventListener("keydown", this.onKey, { capture: true });
    this.doc.removeEventListener("readystatechange", this.onMountState);
    this.doc.removeEventListener("DOMContentLoaded", this.onMountState);
    this.button.remove();
  }
}

/** Стили кнопки: полупрозрачная капсула поверх контента, hover — плотнее. */
function injectStyles(doc: Document): void {
  if (doc.getElementById("dp-appmenu-style")) return;
  const style = doc.createElement("style");
  style.id = "dp-appmenu-style";
  style.textContent = `
.dp-appmenu-btn {
  position: fixed;
  top: 10px;
  right: 12px;
  z-index: 2147483647;
  width: 30px;
  height: 30px;
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 50%;
  background: rgba(28, 28, 30, 0.55);
  color: rgba(255, 255, 255, 0.85);
  opacity: 0.6;
  cursor: pointer;
  transition: opacity 0.15s ease, background 0.15s ease;
}
.dp-appmenu-btn:hover, .dp-appmenu-btn:focus-visible {
  opacity: 1;
  background: rgba(28, 28, 30, 0.8);
}
.dp-appmenu-btn:active { transform: scale(0.94); }`;
  doc.documentElement.appendChild(style);
}

/** Установка в документ app-окна (вызов — content/duopulse-content.ts). */
export function installAppMenu(
  doc: Document,
  win: Window,
  ports: AppMenuPorts,
): AppMenuButton {
  return new AppMenuButton(doc, win, ports);
}

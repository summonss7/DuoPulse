// Мобильный просмотрщик документов Word (.docx, этап 1 duopulse-264):
// intent-filter application/vnd.openxmlformats-officedocument.wordprocessingml.
// document делает DuoPulse кандидатом «Открыть с помощью» у файловых
// менеджеров — Kotlin-хелпер MobileDocxHelper копирует контентный URI в
// cache/docx, команды mobile_docx_take/mobile_docx_chunk (lib.rs) отдают его
// фронтенду, документ собирается из base64-кусков и рисуется docx-preview
// (общее ядро src/docs/viewer.ts с десктопной страницей duopulse://docs).
// Контроллер — как у PDF (pdf.ts): poll на старте/фокусе, close из «домой»;
// правка и сохранение — этап 2 (карточка duopulse-265).
import { invoke } from "@tauri-apps/api/core";
import { t } from "../i18n";
import type { DocsChunkResult } from "../bridge/gen/types";
import { isBusyError, isNoPermError, BUSY_RETRY_MS, BUSY_RETRIES } from "./pdf";
import { fitDocWidth, readDocBytes, renderDocx } from "../docs/viewer";

interface DocxPendingFile {
  path: string;
  name: string;
}

/** Параметры контроллера от мобильного UI (mobile.ts) — как у PDF. */
export interface MobileDocsDeps {
  note: (text: string) => void;
  host: HTMLElement;
  hideContent: () => void;
  restoreContent: () => void;
  showInOmnibox: (text: string) => void;
  setVideoButtons: (visible: boolean) => void;
}

/** Состояние для e2e-стендов (window.__duopulseMobileDocs). */
export interface DocsSnapshot {
  open: boolean;
  name: string | null;
  sections: number;
  error: string | null;
}

/** Контроллер просмотрщика: poll() зовётся мобильным UI на старте и по
 *  возврату фокуса (onNewIntent при живом приложении). */
export function createMobileDocs(deps: MobileDocsDeps) {
  let open = false;
  let name: string | null = null;
  let error: string | null = null;
  let sections = 0;
  let overlay: HTMLElement | null = null;
  let body: HTMLElement | null = null;
  let scroll: HTMLElement | null = null;
  let fit: (() => void) | null = null;

  const snapshot = (): DocsSnapshot => ({ open, name, sections, error });

  /** Притянуть pending-файл из системы («Открыть с помощью»). Пока хелпер
   *  копирует файл в фоне, take отвечает «busy» (duopulse-124) — ждём. */
  async function poll(): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      let pending: DocxPendingFile | null = null;
      try {
        pending = await invoke<DocxPendingFile | null>("mobile_docx_take");
      } catch (e) {
        if (isBusyError(e) && attempt < BUSY_RETRIES) {
          await new Promise((r) => setTimeout(r, BUSY_RETRY_MS));
          continue;
        }
        if (isNoPermError(e)) {
          deps.note(t("Документ не открыт: нет доступа к файлу. Откройте файл ещё раз из проводника."));
          return;
        }
        deps.note(`DOCX: ${e}`);
        return;
      }
      if (pending) await openFile(pending);
      return;
    }
  }

  /** Выгрузить документ и показать прежний экран (кнопка «домой»/закрыть). */
  function close(): void {
    if (fit) {
      window.removeEventListener("resize", fit);
      fit = null;
    }
    overlay?.remove();
    overlay = null;
    body = null;
    scroll = null;
    if (open) {
      open = false;
      deps.restoreContent();
      deps.setVideoButtons(false);
      deps.showInOmnibox("");
    }
  }

  async function openFile(file: DocxPendingFile): Promise<void> {
    close();
    open = true;
    name = file.name;
    error = null;
    sections = 0;
    deps.hideContent();
    deps.setVideoButtons(false);
    deps.showInOmnibox(name);
    overlay = document.createElement("div");
    overlay.className = "m-docs";
    overlay.innerHTML = `
      <div class="m-docs-bar">
        <button class="m-docs-close" title="${t("Закрыть")}" aria-label="${t("Закрыть")}">✕</button>
        <span class="m-docs-name"></span>
      </div>
      <div class="m-docs-scroll"><div class="m-docs-body"></div></div>
    `;
    deps.host.appendChild(overlay);
    overlay.querySelector<HTMLElement>(".m-docs-name")!.textContent = name;
    overlay.querySelector<HTMLElement>(".m-docs-close")!.addEventListener("click", close);
    body = overlay.querySelector(".m-docs-body");
    scroll = overlay.querySelector(".m-docs-scroll");
    try {
      const bytes = await readDocBytes((offset) =>
        invoke<DocsChunkResult>("mobile_docx_chunk", { path: file.path, offset }),
      );
      const rendered = await renderDocx(bytes, body!);
      sections = rendered.sections;
      const applyFit = () => fitDocWidth(body!, scroll!.clientWidth);
      applyFit();
      window.addEventListener("resize", applyFit);
      fit = applyFit;
      deps.note(t("Документ «{name}»: страниц {n}.", { name, n: sections }));
    } catch (e) {
      error = String(e);
      deps.note(t("Документ не открылся: {error}", { error: String(e) }));
      close();
    }
  }

  return { poll, close, snapshot };
}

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
  editing: boolean;
  edited: boolean;
  savedAs: string | null;
}

/** Контроллер просмотрщика: poll() зовётся мобильным UI на старте и по
 *  возврату фокуса (onNewIntent при живом приложении). Этап 2
 *  (duopulse-265): «✎» — режим правки (mammoth → contentEditable),
 *  «💾» — сохранение в исходный URI (content-URI VIEW даёт только READ —
 *  честная деградация «Сохранить как…» через SAF CreateDocument), итог
 *  SAF — поллом mobile_docx_take_save_result. */
export function createMobileDocs(deps: MobileDocsDeps) {
  let open = false;
  let name: string | null = null;
  let error: string | null = null;
  let sections = 0;
  let editing = false;
  let edited = false;
  let savedAs: string | null = null;
  let overlay: HTMLElement | null = null;
  let body: HTMLElement | null = null;
  let editor: HTMLElement | null = null;
  let scroll: HTMLElement | null = null;
  let fit: (() => void) | null = null;
  let currentPath = "";

  const snapshot = (): DocsSnapshot => ({ open, name, sections, error, editing, edited, savedAs });

  /** Байты → base64 одним куском (правленый документ небольшой). */
  const b64Of = (bytes: Uint8Array): string => {
    let binary = "";
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode(...bytes.subarray(i, i + step));
    }
    return btoa(binary);
  };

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
    currentPath = file.path;
    error = null;
    sections = 0;
    editing = false;
    edited = false;
    savedAs = null;
    deps.hideContent();
    deps.setVideoButtons(false);
    deps.showInOmnibox(name);
    overlay = document.createElement("div");
    overlay.className = "m-docs";
    overlay.innerHTML = `
      <div class="m-docs-bar">
        <button class="m-docs-close" title="${t("Закрыть")}" aria-label="${t("Закрыть")}">✕</button>
        <span class="m-docs-name"></span>
        <button class="m-docs-edit" title="${t("Изменить")}" aria-label="${t("Изменить")}">✎</button>
        <button class="m-docs-save" title="${t("Сохранить")}" aria-label="${t("Сохранить")}" hidden>💾</button>
        <button class="m-docs-cancel" title="${t("Отменить правку")}" aria-label="${t("Отменить правку")}" hidden>↩</button>
      </div>
      <div class="m-docs-scroll">
        <div class="m-docs-body"></div>
        <div class="m-docs-editor" contenteditable="false" hidden></div>
      </div>
    `;
    deps.host.appendChild(overlay);
    overlay.querySelector<HTMLElement>(".m-docs-name")!.textContent = name;
    overlay.querySelector<HTMLElement>(".m-docs-close")!.addEventListener("click", close);
    body = overlay.querySelector(".m-docs-body");
    editor = overlay.querySelector(".m-docs-editor");
    scroll = overlay.querySelector(".m-docs-scroll");
    try {
      const bytes = await readDocBytes((offset) =>
        invoke<DocsChunkResult>("mobile_docx_chunk", { path: file.path, offset }),
      );
      await renderView(bytes);
      deps.note(t("Документ «{name}»: страниц {n}.", { name, n: sections }));
      wireEditing(bytes);
    } catch (e) {
      error = String(e);
      deps.note(t("Документ не открылся: {error}", { error: String(e) }));
      close();
    }
  }

  /** Показать байты в режиме просмотра (первый показ и перечитка после
   *  сохранения — свои же байты). */
  async function renderView(bytes: Uint8Array): Promise<void> {
    if (!body) return;
    body.textContent = "";
    const rendered = await renderDocx(bytes, body);
    sections = rendered.sections;
    body.hidden = false;
    editor!.hidden = true;
    const applyFit = () => fitDocWidth(editor!.hidden ? body! : editor!, scroll!.clientWidth);
    applyFit();
    window.addEventListener("resize", applyFit);
    fit = applyFit;
  }

  /** Кнопки правки (этап 2): ✎ → редактор, 💾 → сохранение, ↩ — отмена. */
  function wireEditing(sourceBytes: Uint8Array): void {
    if (!overlay || !editor) return;
    const editBtn = overlay.querySelector<HTMLButtonElement>(".m-docs-edit")!;
    const saveBtn = overlay.querySelector<HTMLButtonElement>(".m-docs-save")!;
    const cancelBtn = overlay.querySelector<HTMLButtonElement>(".m-docs-cancel")!;
    let lastBytes = sourceBytes;

    editBtn.addEventListener("click", () => {
      void (async () => {
        try {
          const { docxToHtml } = await import("../docs/editor");
          lastBytes = await readDocBytes((offset) =>
            invoke<DocsChunkResult>("mobile_docx_chunk", { path: currentPath, offset }),
          );
          editor!.innerHTML = await docxToHtml(lastBytes);
          editor!.contentEditable = "true";
          body!.hidden = true;
          editor!.hidden = false;
          editBtn.hidden = true;
          saveBtn.hidden = false;
          cancelBtn.hidden = false;
          editing = true;
          edited = false;
          deps.note(t("Правка: редактор упрощает форматирование. «💾» — сохранить."));
        } catch (e) {
          deps.note(t("Редактор не открылся: {error}", { error: String(e) }));
        }
      })();
    });

    cancelBtn.addEventListener("click", () => {
      editor!.contentEditable = "false";
      editor!.innerHTML = "";
      cancelBtn.hidden = true;
      saveBtn.hidden = true;
      editBtn.hidden = false;
      editing = false;
      void renderView(lastBytes);
    });

    saveBtn.addEventListener("click", () => {
      void (async () => {
        const { htmlToDocx } = await import("../docs/editor");
        const bytes = await htmlToDocx(editor!.innerHTML);
        const data = b64Of(bytes);
        let res: string;
        try {
          res = await invoke<string>("mobile_docx_save", { data });
        } catch (e) {
          res = `error: ${String(e)}`;
        }
        if (res === "saved") {
          editing = false;
          edited = true;
          cancelBtn.hidden = true;
          saveBtn.hidden = true;
          editBtn.hidden = false;
          editor!.contentEditable = "false";
          editor!.innerHTML = "";
          deps.note(t("Сохранено в «{name}».", { name: name ?? "" }));
          await renderView(bytes);
          return;
        }
        if (res.startsWith("noperm")) {
          // content-URI VIEW даёт только READ — честная деградация SAF
          deps.note(t("Прямая запись запрещена — сохраните копию: «Сохранить как…»"));
          await pickSaveAs(data);
          return;
        }
        error = res.replace(/^error:\s*/, "");
        deps.note(t("Не удалось сохранить: {error}", { error: error! }));
      })();
    });

    /** SAF «Сохранить как…»: CreateDocument с байтами на борту, итог —
     *  поллом mobile_docx_take_save_result. */
    const pickSaveAs = async (data: string): Promise<void> => {
      let started: string;
      try {
        started = await invoke<string>("mobile_docx_pick_save", { data });
      } catch (e) {
        started = `error: ${String(e)}`;
      }
      if (started !== "started") {
        error = started.replace(/^error:\s*/, "");
        deps.note(t("Не удалось сохранить: {error}", { error: error! }));
        return;
      }
      for (let a = 0; a < 90; a++) {
        await new Promise((r) => setTimeout(r, 1000));
        let res = "";
        try {
          res = await invoke<string>("mobile_docx_take_save_result");
        } catch {
          continue; // JNI-занятость — повторим
        }
        if (!res) continue; // пикер ещё открыт
        if (res.startsWith("saved")) {
          savedAs = res.split("\t")[1] ?? name;
          editing = false;
          edited = true;
          cancelBtn.hidden = true;
          saveBtn.hidden = true;
          editBtn.hidden = false;
          editor!.contentEditable = "false";
          editor!.innerHTML = "";
          deps.note(t("Сохранено как «{name}».", { name: savedAs }));
          return;
        }
        if (res === "cancel") {
          deps.note(t("Сохранение отменено."));
          return;
        }
        error = res.replace(/^error:\s*/, "");
        deps.note(t("Не удалось сохранить: {error}", { error: error! }));
        return;
      }
    };
  }

  return { poll, close, snapshot };
}

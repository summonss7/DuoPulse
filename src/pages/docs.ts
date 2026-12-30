// DuoPulse — внутренняя страница «Документ» (duopulse://docs, этап 1
// duopulse-264): просмотрщик файлов Word (.docx) и таблиц Excel (.xlsx,
// duopulse-359), открытых из проводника («Открыть с помощью»/двойной клик —
// main.rs shell-open открывает вкладку duopulse://docs?src=<путь>). Байты —
// командами docs.* (Core читает .docx/.doc/.xlsx/.xls кусками base64),
// рендер — docx-preview для Word (общее ядро src/docs/viewer.ts с мобильным
// оверлеем; WebView2 сам docx не показывает) и таблицей из src/docs/xlsx.ts
// для Excel. Word/Excel различаются ПО СОДЕРЖИМОМУ (zip-маркеры внутри),
// не по расширению: «Звірка *.xls» — это xlsx-контейнер с чужим расширением.
// Старые бинарные .doc/.xls (OLE) — подсказка «пересохраните» (ассоциации
// .doc/.xls у Word/Excel не отбираем, сюда файлы попадают ручным
// «Открыть с помощью»). Этап 2 (duopulse-265): «✎ Изменить» — режим правки
// Word (docx → HTML mammoth → contentEditable, редактор УПРОЩАЕТ
// форматирование), «💾 Сохранить» — HTML → .docx (src/docs/editor.ts) и
// docs.write_file в исходный файл, страница перечитывает документ без
// перезапуска.
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { bridge } from "../bridge";
import { t } from "../i18n";
import { fitDocWidth, isLegacyDoc, readDocBytes, renderDocx } from "../docs/viewer";
import { docxToHtml, htmlToDocx } from "../docs/editor";
import { isOleBytes, isZipBytes, renderXlsx, zipContentKind } from "../docs/xlsx";

/** Снапшот для e2e-стендов (window.__duopulseDocs). */
export interface DocsSnapshot {
  status: "no-file" | "legacy" | "loading" | "shown" | "error";
  /** Разновидность документа: word — docx-preview, sheet — таблица xlsx. */
  kind: "word" | "sheet";
  name: string | null;
  sections: number;
  /** Книга Excel: имена листов (пусто у Word) и отрисованный лист. */
  sheets: string[];
  sheet: string | null;
  error: string | null;
  editing: boolean;
  edited: boolean;
  blocks: number;
}

function hintPage(root: HTMLElement, text: string, status: DocsSnapshot["status"]): DocsSnapshot {
  const box = document.createElement("div");
  box.className = "docs-hint";
  const icon = document.createElement("div");
  icon.className = "docs-hint-icon";
  icon.textContent = "📄";
  const p = document.createElement("p");
  p.textContent = text;
  box.append(icon, p);
  root.append(box);
  return {
    status, kind: "word", name: null, sections: 0, sheets: [], sheet: null,
    error: null, editing: false, edited: false, blocks: 0,
  };
}

export async function initDocsPage(): Promise<void> {
  document.title = t("Документ — DuoPulse");
  document.body.classList.add("internal-page");
  document.getElementById("app")?.remove();

  const root = document.createElement("div");
  root.className = "mgr docs";
  const head = document.createElement("header");
  head.className = "docs-head";
  const nameEl = document.createElement("h1");
  nameEl.className = "docs-name";
  const noteEl = document.createElement("div");
  noteEl.className = "docs-note";
  // кнопки правки (этап 2): ✎ редактор / 💾 сохранить / ✕ отменить правку
  const toolsEl = document.createElement("div");
  toolsEl.className = "docs-tools";
  // переключатель листов книги (duopulse-359): появляется только у .xlsx
  const sheetsSel = document.createElement("select");
  sheetsSel.className = "docs-sheets";
  sheetsSel.hidden = true;
  sheetsSel.setAttribute("aria-label", t("Лист"));
  const editBtn = document.createElement("button");
  editBtn.className = "docs-edit";
  editBtn.textContent = "✎";
  editBtn.title = t("Изменить");
  editBtn.setAttribute("aria-label", t("Изменить"));
  editBtn.hidden = true;
  const saveBtn = document.createElement("button");
  saveBtn.className = "docs-save";
  saveBtn.textContent = "💾";
  saveBtn.title = t("Сохранить");
  saveBtn.setAttribute("aria-label", t("Сохранить"));
  saveBtn.hidden = true;
  const cancelBtn = document.createElement("button");
  cancelBtn.className = "docs-cancel";
  cancelBtn.textContent = "✕";
  cancelBtn.title = t("Отменить правку");
  cancelBtn.setAttribute("aria-label", t("Отменить правку"));
  cancelBtn.hidden = true;
  toolsEl.append(sheetsSel, editBtn, saveBtn, cancelBtn);
  head.append(nameEl, noteEl, toolsEl);
  const scroll = document.createElement("div");
  scroll.className = "docs-scroll";
  const body = document.createElement("div");
  body.className = "docs-body";
  // редактор — отдельный контейнер (docx-preview не даёт contentEditable)
  const editor = document.createElement("div");
  editor.className = "docs-editor";
  editor.contentEditable = "false";
  editor.hidden = true;
  scroll.append(body, editor);
  root.append(head, scroll);
  document.body.append(root);

  let snap: DocsSnapshot = {
    status: "no-file", kind: "word", name: null, sections: 0, sheets: [], sheet: null,
    error: null, editing: false, edited: false, blocks: 0,
  };
  (window as { __duopulseDocs?: () => DocsSnapshot }).__duopulseDocs = () => snap;
  const setSnap = (patch: Partial<DocsSnapshot>): void => {
    snap = { ...snap, ...patch };
  };

  const ctx = await bridge.docs.context({ label: getCurrentWebview().label });
  if (!ctx) {
    hintPage(
      root,
      t("Документ не выбран: откройте файл .docx из проводника — «Открыть с помощью → DuoPulse» или двойным кликом."),
      "no-file",
    );
    return;
  }
  snap = hintPage(root, "", "loading"); // переиспользуем поля через setSnap ниже
  document.body.querySelector(".docs-hint")?.remove();
  setSnap({ status: "loading", name: ctx.name });
  nameEl.textContent = ctx.name;
  document.title = `${ctx.name} — DuoPulse`;

  // Таблицы? (расширение — только для подсказки о старом формате: Word/Excel
  // различаются по содержимому, duopulse-359)
  const isSheetPath = /\.(xlsx|xlsm|xls)$/i.test(ctx.path);

  /** Подсказка «старый формат» (OLE-снифф по байтам или .doc по расширению —
   *  раньше чтения: двоичный .doc/.xls парсинга нет, ассоциации у Word/Excel
   *  не отбираем). */
  const showLegacyHint = (kind: "word" | "sheet"): void => {
    snap = hintPage(
      root,
      kind === "sheet"
        ? t("«{name}» — в старом формате Excel (.xls 97-2003). DuoPulse показывает таблицы .xlsx: откройте файл в Excel или Google Sheets и пересохраните как .xlsx.", { name: ctx.name })
        : t("«{name}» — в старом формате Word (.doc). DuoPulse показывает только .docx: откройте документ в Word или Google Docs и пересохраните как .docx.", { name: ctx.name }),
      "legacy",
    );
  };

  const fit = () => fitDocWidth(editor.hidden ? body : editor, scroll.clientWidth);
  const showDoc = (): void => {
    body.hidden = false;
    editor.hidden = true;
    fit();
  };
  const showEditor = (): void => {
    body.hidden = true;
    editor.hidden = false;
  };

  /** Показать документ Word (байты уже прочитаны/перечитаны). */
  const renderDoc = async (bytes: Uint8Array): Promise<void> => {
    body.textContent = "";
    const rendered = await renderDocx(bytes, body);
    sheetsSel.hidden = true;
    sheetsSel.textContent = "";
    sheetsSel.dataset.book = "";
    setSnap({ status: "shown", kind: "word", sheets: [], sheet: null, sections: rendered.sections, error: null });
    noteEl.textContent = t("страниц: {n}", { n: rendered.sections });
    editBtn.hidden = false;
    showDoc();
  };

  /** Показать таблицу Excel (duopulse-359): рендер листа + переключатель
   *  листов в шапке. Правки (✎/💾) у таблиц нет — редактор упрощает
   *  форматирование Word, таблицы он портит. */
  const renderSheet = async (bytes: Uint8Array, sheetName?: string): Promise<void> => {
    body.textContent = "";
    body.hidden = false;
    editor.hidden = true;
    const rendered = await renderXlsx(bytes, body, sheetName);
    sheetsSel.hidden = rendered.sheets.length <= 1;
    if (sheetsSel.dataset.book !== ctx.path || sheetsSel.options.length !== rendered.sheets.length) {
      sheetsSel.textContent = "";
      for (const name of rendered.sheets) {
        const opt = document.createElement("option");
        opt.value = name;
        opt.textContent = name;
        sheetsSel.append(opt);
      }
      sheetsSel.dataset.book = ctx.path;
    }
    sheetsSel.value = rendered.sheet;
    setSnap({
      status: "shown", kind: "sheet", sheets: rendered.sheets, sheet: rendered.sheet,
      sections: 0, error: null,
    });
    noteEl.textContent = rendered.truncated
      ? t("лист «{sheet}»: показаны первые {n} строк (лист больше)", { sheet: rendered.sheet, n: rendered.rows })
      : t("лист «{sheet}»: строк: {n}", { sheet: rendered.sheet, n: rendered.rows });
    editBtn.hidden = true;
  };

  /** Прочитать файл с диска и отрисовать (первая загрузка и перечитка после
   *  сохранения — свои же байты, без перезапуска). Маршрут — ПО СОДЕРЖИМОМУ
   *  (duopulse-359): ZIP-маркеры Word/Excel, OLE старых .doc/.xls; «Звірка
   *  *.xls» с xlsx-начинкой открывается таблицей, чужое расширение не
   *  помеха. */
  const reloadDoc = async (): Promise<void> => {
    noteEl.textContent = t("Загружаю документ…");
    const bytes = await readDocBytes((offset) =>
      bridge.docs.readChunk({ path: ctx.path, offset }),
    );
    if (isOleBytes(bytes)) {
      showLegacyHint(isSheetPath ? "sheet" : "word");
      return;
    }
    // .doc по расширению — прежний путь (duopulse-264): OLE-снифф требует
    // полные 8 байт сигнатуры, а повреждённый/кастрированный .doc не zip —
    // всё равно подсказка, не попытка рендера
    if (isLegacyDoc(ctx.path) && !isZipBytes(bytes)) {
      showLegacyHint("word");
      return;
    }
    if (isZipBytes(bytes)) {
      const kind = await zipContentKind(bytes);
      if (kind === "sheet") {
        await renderSheet(bytes);
        return;
      }
      if (kind === "word") {
        await renderDoc(bytes);
        return;
      }
      throw new Error(t("ZIP-контейнер без содержимого Word (.docx) или Excel (.xlsx)"));
    }
    await renderDoc(bytes); // не-zip — прежний путь: docx-preview ругнётся внятно
  };

  try {
    await reloadDoc();
    window.addEventListener("resize", fit);
  } catch (e) {
    setSnap({ status: "error", error: String(e) });
    noteEl.textContent = t("Документ не открылся: {error}", { error: String(e) });
    return;
  }

  // ── режим правки (этап 2 duopulse-265) ----------------------------------
  let savedBytes: Uint8Array | null = null; // последний показанный документ
  const originalHtml = { value: "" };
  const bytesOfCurrent = async (): Promise<Uint8Array> =>
    readDocBytes((offset) => bridge.docs.readChunk({ path: ctx.path, offset }));

  // переключение листа книги (duopulse-359): перечитываем файл — маленькие
  // таблицы, повторное чтение дешевле держать состояние
  sheetsSel.addEventListener("change", () => {
    void (async () => {
      try {
        await renderSheet(await bytesOfCurrent(), sheetsSel.value);
      } catch (e) {
        noteEl.textContent = t("Лист не открылся: {error}", { error: String(e) });
      }
    })();
  });

  editBtn.addEventListener("click", () => {
    void (async () => {
      try {
        const bytes = await bytesOfCurrent();
        savedBytes = bytes;
        originalHtml.value = await docxToHtml(bytes);
        editor.innerHTML = originalHtml.value;
        editor.contentEditable = "true";
        showEditor();
        editBtn.hidden = true;
        saveBtn.hidden = false;
        cancelBtn.hidden = false;
        setSnap({ editing: true, edited: false, blocks: editor.querySelectorAll("p,h1,h2,h3,h4,h5,h6,li,table").length });
        noteEl.textContent = t("Правка: редактор упрощает форматирование (текст, списки, таблицы). «💾» — сохранить в этот файл.");
        fit();
      } catch (e) {
        noteEl.textContent = t("Редактор не открылся: {error}", { error: String(e) });
      }
    })();
  });

  cancelBtn.addEventListener("click", () => {
    editor.contentEditable = "false";
    editor.innerHTML = "";
    saveBtn.hidden = true;
    cancelBtn.hidden = true;
    editBtn.hidden = false;
    setSnap({ editing: false, edited: false, blocks: 0 });
    void reloadDoc();
  });

  saveBtn.addEventListener("click", () => {
    void (async () => {
      try {
        const bytes = await htmlToDocx(editor.innerHTML);
        await bridge.docs.writeFile({ path: ctx.path, data: b64Of(bytes) });
        setSnap({ editing: false, edited: true });
        saveBtn.hidden = true;
        cancelBtn.hidden = true;
        editBtn.hidden = false;
        editor.contentEditable = "false";
        editor.innerHTML = "";
        noteEl.textContent = t("Сохранено в «{name}».", { name: ctx.name });
        await reloadDoc(); // перечитка — документ показывает новые байты
      } catch (e) {
        setSnap({ error: String(e) });
        noteEl.textContent = t("Не удалось сохранить: {error}", { error: String(e) });
      }
    })();
  });
}

/** Байты → base64 (одним куском: правленый документ небольшой). */
function b64Of(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

// модуль импортируется роутером src/main.ts — стартуем сразу
void initDocsPage().catch((e) => console.error("docs page:", e));

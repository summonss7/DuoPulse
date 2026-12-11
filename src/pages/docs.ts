// DuoPulse — внутренняя страница «Документ» (duopulse://docs, этап 1
// duopulse-264): просмотрщик файлов Word (.docx), открытых из проводника
// ассоциацией DuoPulse («Открыть с помощью»/двойной клик — main.rs shell-open
// открывает вкладку duopulse://docs?src=<путь>). Байты — командами docs.*
// (Core читает .docx/.doc кусками base64), рендер — docx-preview (общее ядро
// src/docs/viewer.ts с мобильным оверлеем; WebView2 сам docx не показывает).
// Старый бинарный формат .doc — подсказка «пересохраните в .docx»
// (ассоциацию .doc у Word не отбираем, сюда файл попадает только ручным
// «Открыть с помощью»). Правка и сохранение — этап 2 (карточка duopulse-265).
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { bridge } from "../bridge";
import { t } from "../i18n";
import { fitDocWidth, isLegacyDoc, readDocBytes, renderDocx } from "../docs/viewer";

/** Снапшот для e2e-стендов (window.__duopulseDocs). */
export interface DocsSnapshot {
  status: "no-file" | "legacy" | "loading" | "shown" | "error";
  name: string | null;
  sections: number;
  error: string | null;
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
  return { status, name: null, sections: 0, error: null };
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
  head.append(nameEl, noteEl);
  const scroll = document.createElement("div");
  scroll.className = "docs-scroll";
  const body = document.createElement("div");
  body.className = "docs-body";
  scroll.append(body);
  root.append(head, scroll);
  document.body.append(root);

  let snap: DocsSnapshot = { status: "no-file", name: null, sections: 0, error: null };
  (window as { __duopulseDocs?: () => DocsSnapshot }).__duopulseDocs = () => snap;

  const ctx = await bridge.docs.context({ label: getCurrentWebview().label });
  if (!ctx) {
    snap = hintPage(
      root,
      t("Документ не выбран: откройте файл .docx из проводника — «Открыть с помощью → DuoPulse» или двойным кликом."),
      "no-file",
    );
    return;
  }
  snap.name = ctx.name;
  nameEl.textContent = ctx.name;
  document.title = `${ctx.name} — DuoPulse`;

  if (isLegacyDoc(ctx.path)) {
    snap = hintPage(
      root,
      t("«{name}» — в старом формате Word (.doc). DuoPulse показывает только .docx: откройте документ в Word или Google Docs и пересохраните как .docx.", { name: ctx.name }),
      "legacy",
    );
    return;
  }

  snap = { ...snap, status: "loading" };
  noteEl.textContent = t("Загружаю документ…");
  try {
    const bytes = await readDocBytes((offset) =>
      bridge.docs.readChunk({ path: ctx.path, offset }),
    );
    const rendered = await renderDocx(bytes, body);
    snap = { status: "shown", name: ctx.name, sections: rendered.sections, error: null };
    noteEl.textContent = t("страниц: {n}", { n: rendered.sections });
    // вписать страницы в ширину окна; пересчёт при ресайзе (zoom — CSS,
    // геометрия пересчитывается и прокрутка не рвётся)
    const fit = () => fitDocWidth(body, scroll.clientWidth);
    fit();
    window.addEventListener("resize", fit);
  } catch (e) {
    snap = {
      status: "error",
      name: ctx.name,
      sections: 0,
      error: String(e),
    };
    noteEl.textContent = t("Документ не открылся: {error}", { error: String(e) });
  }
}

// модуль импортируется роутером src/main.ts — стартуем сразу
void initDocsPage().catch((e) => console.error("docs page:", e));

// Юнит-тесты пейлоада холста страницы по умолчанию (карточка duopulse-323,
// жалоба «на некоторых сайтах дизайн открывается не так, как предусмотрен: цвета
// такие, что ничего не видно, шрифт сливается с фоном; в Chrome эти же сайты
// нормальные», пример notino.ua): источник — assets/duopulse/canvas-default.js
// (тот же текст, что MobileWebHelper регистрирует document-start'ом), логика
// решений гоняется в честном happy-dom Window на каждый случай: computed-стиль
// <html>/<body> задаёт сценарий (прозрачен / фон / background-image / схема
// корня), кадры rAF и мутации — руками. CSS-парсер happy-dom не нужен: таблица —
// фейк, читаем ТЕКСТЫ replaceSync (какое правило встало / снялось). Живые
// пиксели и подложку до первой отрисовки гоняет смоук
// e2e/mobile/canvas-default-smoke.mjs.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Window } from "happy-dom";
import type { Document as HappyDocument, Element as HappyElement, HTMLElement as HappyHTMLElement } from "happy-dom";
import { describe, expect, it } from "vitest";

const payload = readFileSync(
  resolve(process.cwd(), "src-tauri/gen/android/app/src/main/assets/duopulse/canvas-default.js"),
  "utf8",
);

type Style = { backgroundColor: string; backgroundImage: string; colorScheme: string };
const CLEAR: Style = { backgroundColor: "rgba(0, 0, 0, 0)", backgroundImage: "none", colorScheme: "normal" };
const LIGHT_RULE = "@layer duopulse-canvas-default { html { background-color: #ffffff } }";
const DARK_RULE = "@layer duopulse-canvas-default { html { background-color: #121212 } }";

type Diag = { painted: boolean; color: string; checks: number };
type Hooks = { __dpCanvasDefault?: Diag };

/** constructed-таблица без CSS-парсера: запоминает, чем её заменили. */
class FakeSheet {
  static all: FakeSheet[] = [];
  texts: string[] = [];
  text = "";
  replaceSync(text: string): void {
    this.texts.push(text);
    this.text = text;
  }
  constructor() {
    FakeSheet.all.push(this);
  }
}

type Boot = {
  url?: string;
  top?: unknown;
  /** false — рантайм без constructed style sheets (Chrome < 85) */
  replaceSync?: boolean;
  html?: Partial<Style>;
  body?: Partial<Style>;
  /** темная ли системная схема (для color-scheme: light dark) */
  systemDark?: boolean;
  /** лист, который страница успела adoptedStyleSheets до нас (поздний фолбэк) */
  preAdopted?: unknown[];
  /** <meta name="color-scheme" content="…"> страницы (до пейлоада) */
  meta?: string;
};

type Harness = {
  win: Window;
  doc: HappyDocument;
  html: HappyHTMLElement;
  body: HappyHTMLElement;
  styles: Map<HappyElement, Style>;
  sheet: FakeSheet;
  adopted: unknown[];
  logs: string[];
  timers: Array<[() => void, number | undefined]>;
  diag: () => Diag | undefined;
  /** прогнать кадры rAF (до остановки очереди) */
  flush: () => void;
  /** DOMContentLoaded пришёл: пер-кадровый цикл останавливается */
  dcl: () => void;
  /** система сменила prefers-color-scheme */
  systemFlip: () => void;
  setSystem: (dark: boolean) => void;
  /** исполнить пейлоад повторно в том же документе (поздний фолбэк) */
  rerun: () => void;
};

const tick = () => new Promise<void>((r) => setTimeout(r, 0)); // доставка MutationObserver

function boot(opts: Boot = {}): Harness {
  const win = new Window({ url: opts.url ?? "https://site.test/page" });
  const doc = win.document;
  const html = doc.documentElement;
  const body = doc.body;
  const styles = new Map<HappyElement, Style>();
  if (opts.html) styles.set(html, { ...CLEAR, ...opts.html });
  if (opts.body) styles.set(body, { ...CLEAR, ...opts.body });
  if (opts.meta) {
    const meta = doc.createElement("meta");
    meta.setAttribute("name", "color-scheme");
    meta.setAttribute("content", opts.meta);
    doc.head.appendChild(meta);
  }
  const gcs = (el: HappyElement): Style => ({ ...CLEAR, ...styles.get(el) });

  let adopted: unknown[] = opts.preAdopted ? [...opts.preAdopted] : [];
  Object.defineProperty(doc, "adoptedStyleSheets", {
    configurable: true,
    get: () => adopted,
    set: (v: unknown[]) => {
      adopted = Array.from(v);
    },
  });

  const frames: Array<() => void> = [];
  const raf = (fn: () => void): number => {
    frames.push(fn);
    return frames.length;
  };
  const timers: Array<[() => void, number | undefined]> = [];
  const logs: string[] = [];
  let mqListener: (() => void) | null = null;
  const mq = {
    matches: !!opts.systemDark,
    addEventListener: (_type: string, fn: () => void) => {
      mqListener = fn;
    },
  };
  Object.defineProperty(win, "matchMedia", { configurable: true, value: () => mq });
  Object.defineProperty(win, "top", { configurable: true, value: opts.top ?? win });

  const CSS = opts.replaceSync === false ? class {} : FakeSheet;
  const run = new Function(
    "window", "document", "location", "CSSStyleSheet", "MutationObserver",
    "requestAnimationFrame", "setTimeout", "getComputedStyle", "console",
    payload,
  );
  const before = FakeSheet.all.length;
  const args = (): unknown[] => [
    win, doc, win.location, CSS, win.MutationObserver, raf,
    (fn: () => void, ms?: number) => {
      timers.push([fn, ms]);
    },
    gcs,
    { log: (s: string) => logs.push(String(s)) },
  ];
  run(...args());
  const sheet = (FakeSheet.all.length > before ? FakeSheet.all[FakeSheet.all.length - 1] : null) as unknown as FakeSheet;

  return {
    win,
    doc,
    html,
    body,
    styles,
    sheet,
    get adopted() {
      return adopted;
    },
    logs,
    timers,
    diag: () => (win as unknown as Hooks).__dpCanvasDefault,
    flush: () => {
      for (let guard = 0; frames.length && guard < 50; guard++) {
        frames.splice(0).forEach((fn) => fn());
      }
    },
    dcl: () => {
      doc.dispatchEvent(new win.Event("DOMContentLoaded"));
      for (let guard = 0; frames.length && guard < 50; guard++) {
        frames.splice(0).forEach((fn) => fn());
      }
    },
    systemFlip: () => {
      if (mqListener) mqListener();
    },
    setSystem: (dark: boolean) => {
      mq.matches = dark;
    },
    rerun: () => {
      run(...args());
    },
  };
}

describe("canvas-default: холст страницы по умолчанию (duopulse-323)", () => {
  it("сайт без фона — холст белым, как Chromium в светлой схеме; лист принят первым", () => {
    const h = boot();
    expect(h.sheet.text).toBe(LIGHT_RULE);
    expect(h.diag()).toMatchObject({ painted: true, color: "#ffffff" });
    expect(h.adopted).toEqual([h.sheet]);
    expect(h.logs).toEqual(["DPCANVAS:#ffffff"]);
  });

  it("сайт задаёт фон <html> — не мешаем (ни правила, ни перезаписи таблицы)", () => {
    const h = boot({ html: { backgroundColor: "rgb(245, 245, 245)" } });
    expect(h.sheet.texts).toEqual([]);
    expect(h.diag()).toMatchObject({ painted: false, color: "" });
    expect(h.logs).toEqual([]);
  });

  it("фон задан только <body> — сайт рисует холст сам (правило распространения UA)", () => {
    const h = boot({ body: { backgroundColor: "rgb(240, 240, 240)" } });
    expect(h.sheet.texts).toEqual([]);
    expect(h.diag()?.painted).toBe(false);
  });

  it("у <html> есть background-image (без цвета) — сайт рисует холст сам", () => {
    const h = boot({ html: { backgroundImage: 'url("bg.png")' } });
    expect(h.sheet.texts).toEqual([]);
    expect(h.diag()?.painted).toBe(false);
  });

  it("тёмная схема корня — холст #121212 (ColorAdjustBackgroundColor Chromium)", () => {
    expect(boot({ html: { colorScheme: "dark" } }).sheet.text).toBe(DARK_RULE);
    expect(boot({ html: { colorScheme: "light dark" }, systemDark: true }).sheet.text).toBe(DARK_RULE);
  });

  it("светлая схема корня — холст #fff: normal, light, only light, light dark при светлой системе", () => {
    expect(boot({ html: { colorScheme: "normal" }, systemDark: true }).sheet.text).toBe(LIGHT_RULE);
    expect(boot({ html: { colorScheme: "light" }, systemDark: true }).sheet.text).toBe(LIGHT_RULE);
    expect(boot({ html: { colorScheme: "only light" }, systemDark: true }).sheet.text).toBe(LIGHT_RULE);
    expect(boot({ html: { colorScheme: "light dark" }, systemDark: false }).sheet.text).toBe(LIGHT_RULE);
  });

  it("<meta name=\"color-scheme\" content=\"dark\"> без фона — начальное значение корня: холст #121212", () => {
    expect(boot({ meta: "dark" }).sheet.text).toBe(DARK_RULE);
    expect(boot({ meta: " DARK " }).sheet.text).toBe(DARK_RULE); // Blink: StripWhiteSpace, имя без регистра
    expect(boot({ meta: "light dark", systemDark: true }).sheet.text).toBe(DARK_RULE);
    expect(boot({ meta: "light dark", systemDark: false }).sheet.text).toBe(LIGHT_RULE);
    expect(boot({ meta: "only light" }).sheet.text).toBe(LIGHT_RULE);
    expect(boot({ meta: "foo" }).sheet.text).toBe(LIGHT_RULE); // не разбирается — normal
  });

  it("color-scheme корня из CSS сайта сильнее meta", () => {
    expect(boot({ meta: "dark", html: { colorScheme: "light" } }).sheet.text).toBe(LIGHT_RULE);
  });

  it("поздний <meta name=\"color-scheme\" content=\"dark\"> — холст перекрашивается по мутации head", async () => {
    const h = boot();
    expect(h.sheet.text).toBe(LIGHT_RULE);
    h.dcl();
    const meta = h.doc.createElement("meta");
    meta.setAttribute("name", "color-scheme");
    meta.setAttribute("content", "dark");
    h.doc.head.appendChild(meta);
    await tick();
    h.flush();
    expect(h.sheet.text).toBe(DARK_RULE);
    expect(h.diag()?.color).toBe("#121212");
  });

  it("поздний фон <html> снимает подложку в том же кадре (пер-кадровый цикл до DOMContentLoaded)", () => {
    const h = boot();
    expect(h.diag()?.painted).toBe(true);
    h.styles.set(h.html, { ...CLEAR, backgroundColor: "rgb(18, 18, 18)" });
    h.flush();
    expect(h.sheet.text).toBe("");
    expect(h.diag()).toMatchObject({ painted: false, color: "#ffffff" });
  });

  it("идемпотентен: повторная регистрация не добавляет второй лист", () => {
    const h = boot();
    const sheets = FakeSheet.all.length;
    h.rerun();
    expect(FakeSheet.all.length).toBe(sheets);
    expect(h.adopted).toEqual([h.sheet]);
  });

  it("поздний фолбэк: лист страницы остаётся, наш встаёт первым", () => {
    const foreign = { foreign: true };
    const h = boot({ preAdopted: [foreign] });
    expect(h.adopted).toEqual([h.sheet, foreign]);
  });

  it("iframe (window.top !== window) — не трогаем: фрейм без фона прозрачен, как в браузере", () => {
    const sheets = FakeSheet.all.length;
    const h = boot({ top: {} });
    expect(h.diag()).toBeUndefined();
    expect(FakeSheet.all.length).toBe(sheets);
  });

  it("about:-документ (пустая вкладка) — подложка приложения, без холста", () => {
    const sheets = FakeSheet.all.length;
    const h = boot({ url: "about:blank" });
    expect(h.diag()).toBeUndefined();
    expect(h.adopted).toEqual([]);
    expect(FakeSheet.all.length).toBe(sheets);
  });

  it("рантайм без constructed style sheets — как прежде", () => {
    const sheets = FakeSheet.all.length;
    const h = boot({ replaceSync: false });
    expect(h.diag()).toBeUndefined();
    expect(FakeSheet.all.length).toBe(sheets);
  });

  it("после DOMContentLoaded: фон <body> появился — подложка снята по мутации атрибута <body>", async () => {
    const h = boot();
    expect(h.diag()?.painted).toBe(true);
    h.dcl();
    const checks = h.diag()?.checks ?? 0;
    h.styles.set(h.body, { ...CLEAR, backgroundColor: "rgb(18, 18, 18)" });
    h.body.setAttribute("class", "theme-dark");
    await tick();
    h.flush();
    expect(h.sheet.text).toBe("");
    expect(h.diag()).toMatchObject({ painted: false, checks: checks + 1 });
  });

  it("после DOMContentLoaded: сайт снял фон — холст возвращается по мутации", async () => {
    const h = boot({ html: { backgroundColor: "rgb(255, 255, 255)" } });
    expect(h.diag()?.painted).toBe(false);
    h.dcl();
    h.styles.set(h.html, { ...CLEAR });
    h.html.setAttribute("data-theme", "bare");
    await tick();
    h.flush();
    expect(h.sheet.text).toBe(LIGHT_RULE);
    expect(h.diag()?.painted).toBe(true);
  });

  it("посторонняя мутация DOM — без перепроверки; <style> в head — перепроверка", async () => {
    const h = boot();
    h.dcl();
    await tick(); // события жизни самого happy-dom (load) — за рамкой замера
    h.flush();
    const checks = h.diag()?.checks ?? 0;
    h.body.appendChild(h.doc.createElement("div"));
    await tick();
    h.flush();
    expect(h.diag()?.checks).toBe(checks);
    h.styles.set(h.html, { ...CLEAR, backgroundColor: "rgb(0, 0, 0)" });
    const style = h.doc.createElement("style");
    style.textContent = "html{background:#000}";
    h.doc.head.appendChild(style);
    await tick();
    h.flush();
    expect(h.diag()).toMatchObject({ painted: false, checks: checks + 1 });
  });

  it("система сменила prefers-color-scheme при color-scheme: light dark — цвет холста следует", () => {
    const h = boot({ html: { colorScheme: "light dark" }, systemDark: false });
    expect(h.sheet.text).toBe(LIGHT_RULE);
    h.setSystem(true);
    h.systemFlip();
    h.flush();
    expect(h.sheet.text).toBe(DARK_RULE);
    h.setSystem(false);
    h.systemFlip();
    h.flush();
    expect(h.sheet.text).toBe(LIGHT_RULE);
  });

  it("DOMContentLoaded не пришёл — через 30 с цикл останавливается, наблюдатели стоят", async () => {
    const h = boot();
    const settle = h.timers.find(([fn, ms]) => ms === 30000);
    expect(settle).toBeTruthy();
    const checks = h.diag()?.checks ?? 0;
    settle?.[0]();
    h.flush();
    h.styles.set(h.html, { ...CLEAR, backgroundColor: "rgb(1, 2, 3)" });
    h.flush(); // пер-кадровый цикл уже не смотрит
    expect(h.diag()?.checks).toBe(checks + 1); // один кадр от settle()
    h.html.setAttribute("class", "late");
    await tick();
    h.flush();
    expect(h.diag()?.painted).toBe(false);
  });
});

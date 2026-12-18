// Тесты sandbox-патча загрузок (duopulse-284): недостающие токены
// (allow-downloads + allow-popups/escape — «Скачать» Gmail уходит в новую
// вкладку) дописываются одноимённым sandbox-кадрам, кадр перезапускается
// (снапшот песочницы движок снимает при старте навигации — без перезапуска
// токен не действует), сторонние кадры и кадровый выбор сайта не трогаются,
// повторные вставки/атрибуты подхватываются наблюдателем.
// DOM — happy-dom (паттерн appmenu.test.ts).
// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { installSandboxDownloads, rearmFrame } from "./sandbox-downloads";

const flushMutations = () => new Promise((r) => setTimeout(r, 0));
const TOKENS = "allow-downloads allow-popups allow-popups-to-escape-sandbox";

describe("installSandboxDownloads (duopulse-284)", () => {
  // глобальный документ happy-dom (baseURI http://localhost): раньше
  // createHTMLDocument — его about:blank-baseURI ломал same-origin проверку.
  // Чистим тело и гвард между тестами (наблюдатели прошлых тестов живут,
  // но их патчи идемпотентны — hasAllowDownloads коротит)
  let doc: Document;
  beforeEach(() => {
    document.body.innerHTML = "";
    (window as unknown as { __DUOPULSE_SANDBOX_DL__?: boolean }).__DUOPULSE_SANDBOX_DL__ = false;
    doc = document;
    vi.stubGlobal("top", window);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("дописывает токены одноимённому sandbox-кадру без allow-downloads", () => {
    const f = doc.createElement("iframe");
    // как у Gmail: src того же origin, что и страница предпросмотра
    f.setAttribute("src", new URL("/att?view=att", doc.baseURI).href);
    f.setAttribute("sandbox", "allow-same-origin allow-scripts");
    doc.body.appendChild(f);
    installSandboxDownloads(doc);
    expect(f.getAttribute("sandbox")).toBe(`allow-same-origin allow-scripts ${TOKENS}`);
  });

  it("не трогает кадр с уже имеющимся allow-downloads (выбор сайта)", () => {
    const f = doc.createElement("iframe");
    f.setAttribute("src", "/about-blank-page");
    f.setAttribute("sandbox", "allow-scripts allow-downloads");
    doc.body.appendChild(f);
    const setSpy = vi.spyOn(f, "setAttribute");
    installSandboxDownloads(doc);
    expect(f.getAttribute("sandbox")).toBe("allow-scripts allow-downloads");
    expect(setSpy).not.toHaveBeenCalled();
  });

  it("не трогает ЧУЖОЙ origin (реклама/плееры кино-сайтов)", () => {
    const f = doc.createElement("iframe");
    f.setAttribute("src", "https://ads.example/frame");
    f.setAttribute("sandbox", "allow-scripts");
    doc.body.appendChild(f);
    installSandboxDownloads(doc);
    expect(f.getAttribute("sandbox")).toBe("allow-scripts");
  });

  it("пустой src (about:blank/srcdoc) считается своим", () => {
    const f = doc.createElement("iframe");
    f.setAttribute("src", "about:blank");
    f.setAttribute("sandbox", "allow-scripts");
    doc.body.appendChild(f);
    installSandboxDownloads(doc);
    expect(f.getAttribute("sandbox")).toBe(`allow-scripts ${TOKENS}`);
  });

  it("ловит кадр, вставленный ПОСЛЕ установки (проектор Gmail)", async () => {
    installSandboxDownloads(doc);
    const f = doc.createElement("iframe");
    f.setAttribute("src", "/projector?messagePartId=0.1");
    f.setAttribute("sandbox", "allow-same-origin allow-scripts");
    doc.body.appendChild(f);
    await flushMutations();
    expect(f.getAttribute("sandbox")).toBe(`allow-same-origin allow-scripts ${TOKENS}`);
  });

  it("ловит переопределение атрибута sandbox после вставки", async () => {
    const f = doc.createElement("iframe");
    f.setAttribute("src", "/preview");
    doc.body.appendChild(f);
    installSandboxDownloads(doc);
    f.setAttribute("sandbox", "allow-scripts"); // сайт догрузил sandbox после вставки
    await flushMutations();
    expect(f.getAttribute("sandbox")).toBe(`allow-scripts ${TOKENS}`);
  });

  it("iframe без атрибута sandbox не получает его (обычные кадры)", async () => {
    const f = doc.createElement("iframe");
    f.setAttribute("src", "/player");
    doc.body.appendChild(f);
    installSandboxDownloads(doc);
    await flushMutations();
    expect(f.hasAttribute("sandbox")).toBe(false);
  });

  it("повторная установка — без дублирования токенов", async () => {
    const f = doc.createElement("iframe");
    f.setAttribute("src", "/x");
    f.setAttribute("sandbox", "allow-scripts");
    doc.body.appendChild(f);
    installSandboxDownloads(doc);
    installSandboxDownloads(doc);
    await flushMutations();
    expect(f.getAttribute("sandbox")).toBe(`allow-scripts ${TOKENS}`);
  });

  const withDoc = (f: HTMLIFrameElement, d: object | null) =>
    Object.defineProperty(f, "contentDocument", { get: () => d, configurable: true });

  it("загруженный кадр перезапускается тогглом сразу (become about:blank)", () => {
    const f = doc.createElement("iframe");
    f.setAttribute("src", "/att?view=att");
    f.setAttribute("sandbox", "allow-same-origin allow-scripts");
    doc.body.appendChild(f);
    withDoc(f, { readyState: "complete", URL: "http://localhost/x" });
    const setSpy = vi.spyOn(f, "setAttribute");
    const removeSpy = vi.spyOn(f, "removeAttribute");
    installSandboxDownloads(doc);
    // грабля стенда: src=<то же> — не изменение, навигации нет; тоггл: снять → вернуть
    expect(removeSpy).toHaveBeenCalledWith("src");
    expect(setSpy).toHaveBeenCalledWith("src", "/att?view=att");
    expect(f.getAttribute("src")).toBe("/att?view=att");
  });

  it("кадр БЕЗ документа не тогглится сразу — перезапуск по первому load", () => {
    const f = doc.createElement("iframe");
    f.setAttribute("src", "/att?view=att");
    f.setAttribute("sandbox", "allow-same-origin allow-scripts");
    doc.body.appendChild(f);
    withDoc(f, null); // порожний кадр (навигация лишь запланирована)
    const setSpy = vi.spyOn(f, "setAttribute");
    installSandboxDownloads(doc);
    expect(setSpy).not.toHaveBeenCalledWith("src", expect.anything()); // сейчас — no-op
    expect(f.getAttribute("sandbox")).toBe(`allow-same-origin allow-scripts ${TOKENS}`);
    f.dispatchEvent(new Event("load")); // кадр доехал (холостым, без токенов)
    expect(f.getAttribute("src")).toBe("/att?view=att");
    expect(setSpy).toHaveBeenCalledWith("src", "/att?view=att");
  });

  it("после перезапуска повторный load цикла не даёт (WeakSet)", () => {
    const f = doc.createElement("iframe");
    f.setAttribute("src", "/att?view=att");
    f.setAttribute("sandbox", "allow-same-origin allow-scripts");
    doc.body.appendChild(f);
    withDoc(f, null);
    const setSpy = vi.spyOn(f, "setAttribute");
    installSandboxDownloads(doc);
    f.dispatchEvent(new Event("load"));
    f.dispatchEvent(new Event("load")); // перезапущенный кадр загрузился снова
    const srcRestores = setSpy.mock.calls.filter((c) => c[0] === "src");
    expect(srcRestores.length).toBe(1); // ровно один перезапуск
  });

  it("динамический кадр после установки тоже перезапускается по load", async () => {
    installSandboxDownloads(doc);
    const f = doc.createElement("iframe");
    f.setAttribute("src", "/dyn");
    f.setAttribute("sandbox", "allow-same-origin allow-scripts");
    withDoc(f, null);
    const setSpy = vi.spyOn(f, "setAttribute");
    doc.body.appendChild(f);
    await flushMutations();
    expect(f.getAttribute("sandbox")).toBe(`allow-same-origin allow-scripts ${TOKENS}`);
    expect(setSpy).not.toHaveBeenCalledWith("src", expect.anything()); // кадр ещё без документа
    f.dispatchEvent(new Event("load"));
    expect(setSpy).toHaveBeenCalledWith("src", "/dyn");
  });
});

describe("rearmFrame (duopulse-284: перезапуск кадра)", () => {
  const stub = (attrs: Record<string, string>) => {
    const map = new Map(Object.entries(attrs));
    const calls: Array<[string, string | null]> = [];
    const f = {
      getAttribute: (n: string) => (map.has(n) ? map.get(n)! : null),
      setAttribute: (n: string, v: string) => {
        map.set(n, v);
        calls.push([n, v]);
      },
      removeAttribute: (n: string) => {
        map.delete(n);
        calls.push([n, null]);
      },
      calls,
    };
    return f as unknown as typeof f & HTMLIFrameElement;
  };

  it("src-кадр перезапускается тогглом: снять src → вернуть", () => {
    const f = stub({ src: "/preview" });
    rearmFrame(f);
    expect(f.calls).toEqual([
      ["src", null],
      ["src", "/preview"],
    ]);
  });

  it("about:blank-src не перезапускается (будущая навигация сама читает патч)", () => {
    const f = stub({ src: "about:blank" });
    rearmFrame(f);
    expect(f.calls).toEqual([]);
  });

  it("srcdoc-кадр перезапускается тогглом через пустую строку", () => {
    const f = stub({ srcdoc: "<p>x</p>" });
    rearmFrame(f);
    expect(f.calls).toEqual([
      ["srcdoc", ""],
      ["srcdoc", "<p>x</p>"],
    ]);
  });

  it("кадр без src/srcdoc не трогается", () => {
    const f = stub({});
    rearmFrame(f);
    expect(f.calls).toEqual([]);
  });
});

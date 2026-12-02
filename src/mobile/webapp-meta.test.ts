// Юнит-тесты пейлоада меты «установить сайт как приложение» web-оверлея
// (карточка duopulse-250, этап 3/3 duopulse-243): источник —
// assets/duopulse/webapp-meta.js (тот же текст, что MobileWebHelper
// регистрирует document-start'ом), исполняем честно в happy-dom на скелете
// страницы с манифестом и иконками; probe диспатчим документ-событием
// (как пункт «⋮»-меню через evaluateJavascript) и ждём снапшот
// window.__duopulseWebappMeta. Состав меты — зеркало content/webapp.ts
// этапа 1 (манифест по спеке W3C: start_url/иконки против адреса манифеста,
// apple-touch приоритетнее декларативных), см. content/webapp.test.ts.
// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const payload = readFileSync(
  resolve(
    process.cwd(),
    "src-tauri/gen/android/app/src/main/assets/duopulse/webapp-meta.js",
  ),
  "utf8",
);

const PAGE = "https://app.example.com/start?x=1";
const MANIFEST_URL = "https://app.example.com/manifest.json";

/** Манифест стенда: start_url и иконки ОТНОСИТЕЛЬНЫЕ — разрешение против
 * адреса манифеста (спека W3C), а не страницы. */
const MANIFEST = {
  name: "Пример Стенда",
  short_name: "Стенд",
  start_url: "/home?source=pwa",
  display: "standalone",
  theme_color: "#0a0e17",
  icons: [
    { src: "icons/small.png", sizes: "192x192" },
    { src: "/icons/big.png", sizes: "512x512" },
    { src: "vector.svg", sizes: "any" },
  ],
};

type IconLink = { url: string; sizes: string; apple: boolean };
type Manifest = {
  manifestUrl: string | null;
  fetched: boolean;
  name: string | null;
  shortName: string | null;
  startUrl: string | null;
  display: string | null;
  themeColor: string | null;
  icons: { url: string; sizes: string }[];
};
type Snapshot = {
  url: string;
  title: string;
  manifest: Manifest;
  iconLinks: IconLink[];
};

const happyDOM = (window as unknown as { happyDOM: { setURL: (url: string) => void } })
  .happyDOM;
type Added = [
  string,
  EventListenerOrEventListenerObject,
  boolean | AddEventListenerOptions | undefined,
];
let added: Added[];
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  added = [];
  const orig = document.addEventListener.bind(document);
  vi.spyOn(document, "addEventListener").mockImplementation((type, fn, opts) => {
    added.push([type, fn, opts]);
    orig(type, fn, opts);
  });
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  happyDOM.setURL(PAGE);
  document.head.innerHTML = "";
  document.title = "";
});

afterEach(() => {
  for (const [type, fn, opts] of added) document.removeEventListener(type, fn, opts);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (window as unknown as { __dpWebappMeta?: boolean }).__dpWebappMeta;
  delete (window as unknown as { __duopulseWebappMeta?: Snapshot | null })
    .__duopulseWebappMeta;
});

/** Исполнить пейлоад на текущем документе (снять маркер — как новая
 * навигация; в тестах одного документа слушатели снимает afterEach). */
function boot(): void {
  delete (window as unknown as { __dpWebappMeta?: boolean }).__dpWebappMeta;
  new Function(payload)();
}

/** Поздний фолбэк на ТОМ ЖЕ документе (onPageFinished после document-start):
 *  маркер жив — повторная инъекция должна молчать. */
function bootLate(): void {
  new Function(payload)();
}

/** Skeleton страницы: <title> + набор <link> в <head>. */
function page(links: string[], title: string): void {
  document.title = title;
  for (const html of links) document.head.insertAdjacentHTML("beforeend", html);
}

/** Диспатч probe (пункт «⋮» оверлея) и ожидание снапшота (манифест —
 * асинхронный фетч; поллинг — как в Kotlin-обработчике пункта меню). */
async function probe(): Promise<Snapshot | null> {
  document.dispatchEvent(
    new CustomEvent("duopulse-webapp-probe", { detail: { reqId: "t" } }),
  );
  const w = window as unknown as { __duopulseWebappMeta?: Snapshot | null };
  for (let i = 0; i < 200 && !w.__duopulseWebappMeta; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  return w.__duopulseWebappMeta ?? null;
}

describe("webapp-meta payload (duopulse-250)", () => {
  it("манифест+иконки документа: спека W3C — против адреса манифеста", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(MANIFEST),
    });
    page(
      [
        '<link rel="manifest" href="/manifest.json">',
        '<link rel="icon" type="image/png" href="/i32.png" sizes="32x32">',
        '<link rel="shortcut icon" href="i16.png">',
        '<link rel="apple-touch-icon" href="/touch.png" sizes="180x180">',
        '<link rel="stylesheet" href="/site.css">',
      ],
      "Заголовок страницы",
    );
    boot();
    const snap = await probe();
    expect(snap).not.toBeNull();
    expect(snap!.url).toBe(PAGE);
    expect(snap!.title).toBe("Заголовок страницы");
    // манифест: фетч с адреса манифеста, поля — из JSON, start_url/иконки
    // разрешены против адреса манифеста, иконки по убыванию размера
    expect(fetchMock).toHaveBeenCalledWith(MANIFEST_URL, expect.anything());
    expect(snap!.manifest.fetched).toBe(true);
    expect(snap!.manifest.name).toBe("Пример Стенда");
    expect(snap!.manifest.shortName).toBe("Стенд");
    expect(snap!.manifest.startUrl).toBe("https://app.example.com/home?source=pwa");
    expect(snap!.manifest.display).toBe("standalone");
    expect(snap!.manifest.icons.map((i) => i.url)).toEqual([
      "https://app.example.com/icons/big.png", // 512 первый
      "https://app.example.com/vector.svg", // «any» — вес 512, порядок ниже
      "https://app.example.com/icons/small.png",
    ]);
    // иконки документа: apple-touch крупнее 32/16 — первым; stylesheet мимо
    expect(snap!.iconLinks.map((i) => i.url)).toEqual([
      "https://app.example.com/touch.png",
      "https://app.example.com/i32.png",
      "https://app.example.com/i16.png",
    ]);
    expect(snap!.iconLinks[0].apple).toBe(true);
  });

  it("манифест не фетчится/битый: fetched:false — мета всё равно уходит", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    page(['<link rel="manifest" href="/manifest.json">'], "Только тайтл");
    boot();
    const snap = await probe();
    expect(snap).not.toBeNull();
    expect(snap!.manifest.fetched).toBe(false);
    expect(snap!.manifest.name).toBeNull();
    expect(snap!.title).toBe("Только тайтл"); // имя возьмётся из <title>
  });

  it("без манифеста: DOM-фолбэки, фетча нет вовсе", async () => {
    page(['<link rel="icon" href="/favicon.ico">'], "");
    boot();
    const snap = await probe();
    expect(snap).not.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(snap!.manifest.fetched).toBe(false);
    expect(snap!.manifest.manifestUrl).toBeNull();
    expect(snap!.iconLinks[0].url).toBe("https://app.example.com/favicon.ico");
  });

  it("повторный probe того же документа: снапшот пересобирается заново", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(MANIFEST),
    });
    page(['<link rel="manifest" href="/manifest.json">'], "Стр.");
    boot();
    await probe();
    document.title = "Новый тайтл после SPA";
    const snap2 = await probe();
    expect(snap2!.title).toBe("Новый тайтл после SPA");
  });

  it("идемпотентен: повторная инъекция не плодит слушатели", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(MANIFEST),
    });
    page(['<link rel="manifest" href="/manifest.json">'], "Стр.");
    boot();
    bootLate(); // document-start + поздний фолбэк того же документа
    expect(added.length).toBe(1);
    await probe();
    expect(added.length).toBe(1);
  });

  it("во вложенном фрейме пейлоад пассивен (мета — про топ-документ)", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(MANIFEST),
    });
    page(['<link rel="manifest" href="/manifest.json">'], "Стр.");
    const desc = Object.getOwnPropertyDescriptor(window, "top");
    Object.defineProperty(window, "top", { value: {}, configurable: true });
    try {
      boot();
      expect(added.length).toBe(0);
      document.dispatchEvent(
        new CustomEvent("duopulse-webapp-probe", { detail: {} }),
      );
      const w = window as unknown as { __duopulseWebappMeta?: Snapshot | null };
      expect(w.__duopulseWebappMeta).toBeUndefined();
    } finally {
      if (desc) Object.defineProperty(window, "top", desc);
    }
  });
});

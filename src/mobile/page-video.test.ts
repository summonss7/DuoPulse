// Юнит-тесты пейлоада адреса видео страницы Instagram (карточка duopulse-294,
// жалоба «ввожу строку instagram.com/share/… — кроме просмотреть хочу и
// скачать, сейчас даже просмотреть не могу, хочет чтоб я залогинился»):
// источник — assets/duopulse/page-video.js (тот же текст, что
// MobileWebHelper регистрирует document-start'ом), исполняем честно в
// happy-dom на скелете эмбеда и смотрим, что отдаёт хук
// window.__duopulsePageVideo (JSON {url,name,…} для «⬇ Скачать видео») и что
// улетает консолью — 'DPVID:<json>' ловит onConsole (⬇ шапки). Живой показ
// ролика и загрузку файла в Movies/DuoPulse гоняет смоук
// e2e/mobile/instagram-smoke.mjs.
// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const payload = readFileSync(
  resolve(process.cwd(), "src-tauri/gen/android/app/src/main/assets/duopulse/page-video.js"),
  "utf8",
);

const happyDOM = (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM;
type Hooks = {
  __dpPageVideo?: boolean;
  __duopulsePageVideo?: () => string;
};
const win = window as unknown as Hooks;
const EMBED = "https://www.instagram.com/reel/DhCYLmWhSjk/embed/captioned/";
const cdn = (id: string): string => `https://scontent-iev1-1.cdninstagram.com/o1/v/t2/f2/m86/${id}.mp4?_nc_cat=109`;
const A = cdn("aaaa");
const B = cdn("bbbb");
const C = cdn("cccc");
let logs: string[];

/** Исполнить пейлоад на текущем документе (снять маркеры — новая навигация). */
function boot(): void {
  delete win.__dpPageVideo;
  delete win.__duopulsePageVideo;
  new Function(payload)();
}

function addVideo(src: string, poster = ""): HTMLVideoElement {
  const v = document.createElement("video");
  v.setAttribute("src", src);
  if (poster) v.setAttribute("poster", poster);
  v.playsInline = true;
  document.body.append(v);
  return v;
}

/** Resource timing страницы: имена запрошенных ресурсов (модули MSE). */
function resources(names: string[]): void {
  Object.defineProperty(performance, "getEntriesByType", {
    configurable: true,
    writable: true,
    value: (type: string) => (type === "resource" ? names.map((name) => ({ name })) : []),
  });
}

const ask = (): Record<string, unknown> => JSON.parse(win.__duopulsePageVideo!());

beforeEach(() => {
  logs = [];
  vi.spyOn(console, "log").mockImplementation((m: unknown) => {
    logs.push(String(m));
  });
  vi.useFakeTimers();
  document.body.innerHTML = "";
  resources([]);
  happyDOM.setURL(EMBED);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("page-video: где живёт и что считает адресом файла", () => {
  it("не Instagram — пейлоад молчит (хука нет)", () => {
    happyDOM.setURL("https://example.com/reel/abc/");
    boot();
    expect(typeof win.__duopulsePageVideo).toBe("undefined");
  });

  it("повторное исполнение на том же документе — один раз (маркер)", () => {
    boot();
    const first = win.__duopulsePageVideo;
    new Function(payload)(); // повторная инжекция в тот же документ (фолбэк onPageFinished)
    expect(win.__duopulsePageVideo).toBe(first);
  });

  it("видео нет — пустая строка; blob: (MediaSource) адресом не считается", () => {
    boot();
    expect(win.__duopulsePageVideo!()).toBe("");
    addVideo("blob:https://www.instagram.com/31988172-9912-4c79-b9ec-361f3ce540f8");
    expect(win.__duopulsePageVideo!()).toBe("");
  });

  it("чужие хосты и файлы не видео — не адрес (CDN Instagram только)", () => {
    boot();
    addVideo("https://example.com/movie.mp4");
    addVideo("https://scontent-iev1-1.cdninstagram.com/v/t51.82787-15/poster.jpg?x=1");
    expect(win.__duopulsePageVideo!()).toBe("");
  });

  it("прямой src <video> эмбеда → адрес, постер и имя «автор код»", () => {
    happyDOM.setURL(EMBED);
    boot();
    // разметка эмбеда (живой дамп 19.12.2026): профиль автора — абсолютная
    // ссылка с utm-хвостом, «View profile» и лайки ходят туда же
    const a = document.createElement("a");
    a.setAttribute("href", "https://www.instagram.com/darianabelle/?utm_source=ig_embed&ig_rid=AGsa");
    a.textContent = "darianabelle";
    const rel = document.createElement("a");
    rel.setAttribute("href", "/darianabelle/?utm_source=ig_embed");
    rel.textContent = "@darianabelle";
    document.body.append(a, rel);
    addVideo(A, "https://scontent-iev1-1.cdninstagram.com/v/t51.82787-15/p.jpg");
    expect(ask()).toMatchObject({ url: A, name: "darianabelle DhCYLmWhSjk", poster: expect.stringContaining("/p.jpg") });
  });

  it("имя без автора — только код публикации; <source src> тоже адрес", () => {
    happyDOM.setURL("https://www.instagram.com/p/AbC-12x_/embed/captioned/");
    boot();
    const v = document.createElement("video");
    const s = document.createElement("source");
    s.setAttribute("src", B);
    v.append(s);
    document.body.append(v);
    expect(ask()).toMatchObject({ url: B, name: "AbC-12x_" });
  });

  it("обычная страница (MSE): адрес из resource timing, лучший — у кого больше запросов", () => {
    happyDOM.setURL("https://www.instagram.com/reel/DhCYLmWhSjk/?l=1");
    boot();
    addVideo("blob:https://www.instagram.com/1");
    resources([C, B, A, B, B]);
    expect(ask()).toMatchObject({ url: B });
  });

  it("прямой src важнее resource timing", () => {
    boot();
    addVideo(C);
    resources([B, B, B, A]);
    expect(ask()).toMatchObject({ url: C });
  });
});

describe("page-video: консоль-репорт DPVID для «⬇» шапки", () => {
  it("новый адрес репортится один раз, повторы (тики, мутации) — молчком", async () => {
    boot();
    addVideo(A);
    await vi.advanceTimersByTimeAsync(1600); // тики 500 мс + debounce наблюдателя
    const reports = logs.filter((l) => l.startsWith("DPVID:"));
    expect(reports).toHaveLength(1);
    expect(JSON.parse(reports[0].slice(6))).toMatchObject({ url: A, direct: true });
    addVideo(B);
    await vi.advanceTimersByTimeAsync(1600);
    const urls = logs.filter((l) => l.startsWith("DPVID:")).map((l) => JSON.parse(l.slice(6)).url);
    expect(urls).toEqual([A, B]);
  });
});

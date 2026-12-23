// Юнит-тесты пейлоада преролл-детектора самообучения адблока web-оверлея
// (карточка duopulse-315, паритет десктопа duopulse-314): источник —
// assets/duopulse/ad-learn.js (тот же текст, что MobileWebHelper регистрирует
// document-start'ом), исполняем честно в happy-dom — скелет страницы с
// <video> и рекламным маркером, тики таймера фейковые, доклад ловим консолью:
// 'DPADLEARN:{json}' — ровно это читает onConsole MobileWebHelper ( канал
// вместо десктопного WebMessage «ad-learn»). Сценарии — зеркало
// content/ad-learn.test.ts (общая логика детектора) + мобильные гварды:
// идемпотентность маркером __dpAdLearn (фолбэк onPageFinished), top-документ,
// протокол, семья YouTube.
// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const payload = readFileSync(
  resolve(
    process.cwd(),
    "src-tauri/gen/android/app/src/main/assets/duopulse/ad-learn.js",
  ),
  "utf8",
);

/** happy-dom API окна: типов пакета в tsconfig проекта нет (types — node,
 *  vite/client) — узкая локальная подпись вместо any. */
const happyDOM = (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM;

/** Свойства видео-двойника: в happy-dom это геттеры прототипа — переопределяем
 *  на самом инстансе (конфигурируемо — соседние тесты не задеваем). */
type VidProps = {
  currentSrc?: string;
  src?: string;
  paused?: boolean;
  ended?: boolean;
  currentTime?: number;
  duration?: number;
};
function vid(p: VidProps): HTMLVideoElement {
  const v = document.createElement("video");
  const defs: Record<string, unknown> = {
    currentSrc: p.currentSrc ?? "",
    src: p.src ?? "",
    paused: p.paused ?? false,
    ended: p.ended ?? false,
    currentTime: p.currentTime ?? 1.2, // > PLAYING_T_MIN — «играет»
    duration: p.duration ?? 20, // < AD_VIDEO_MAX_DUR — «креатив»
  };
  for (const [k, val] of Object.entries(defs)) {
    Object.defineProperty(v, k, { value: val, configurable: true });
  }
  return v;
}

/** Доклад пейлоада (парсер канала DPADLEARN — как onConsole Kotlin). */
interface Report {
  page: string;
  media: string[];
  vast: string[];
  content: string[];
}
let logs: string[];
const reports = (): Report[] =>
  logs
    .filter((l) => l.startsWith("DPADLEARN:"))
    .map((l) => JSON.parse(l.slice("DPADLEARN:".length)) as Report);

/** Исполнить пейлоад на текущем документе (снять маркер — как новая
 *  навигация: фолбэк onPageFinished на уже заряжённом документе). */
function boot(): void {
  delete (window as unknown as { __dpAdLearn?: boolean }).__dpAdLearn;
  new Function(payload)();
}

/** Фолбэк onPageFinished БЕЗ снятия маркера: document-start уже исполнился —
 *  повторная инъекция обязана пройти мимо (идемпотентность). */
function bootLate(): void {
  new Function(payload)();
}

let topDescriptor: PropertyDescriptor | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  logs = [];
  vi.spyOn(console, "log").mockImplementation((m: unknown) => {
    logs.push(String(m));
  });
  happyDOM.setURL("https://kino.example/watch");
  document.body.innerHTML = "";
});

afterEach(() => {
  vi.clearAllTimers(); // интервалы пейлоада не должны переживать тест
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete (window as unknown as { __dpAdLearn?: boolean }).__dpAdLearn;
  if (topDescriptor) Object.defineProperty(window, "top", topDescriptor);
  topDescriptor = undefined;
});

/** Тик детектора (интервал 1500 мс). */
const tick = (): void => {
  vi.advanceTimersByTime(1600);
};

describe("ad-learn: преролл", () => {
  it("играющий креатив + маркер рекламы → доклад media хоста", () => {
    document.body.innerHTML = '<div>Реклама · Пропустить через 5</div>';
    document.body.append(vid({ currentSrc: "https://hg.fake-ad.net/cover.png" }));
    boot();
    tick();
    const r = reports();
    expect(r).toHaveLength(1);
    expect(r[0].page).toBe("kino.example");
    expect(r[0].media).toEqual(["hg.fake-ad.net"]);
    expect(r[0].vast).toEqual([]);
    expect(r[0].content).toEqual([]);
  });

  it("повторный тик — дедуп на документ (один доклад)", () => {
    document.body.innerHTML = "<div>Реклама</div>";
    document.body.append(vid({ currentSrc: "https://a.fake-ad.net/v.mp4" }));
    boot();
    tick();
    tick();
    expect(reports()).toHaveLength(1);
  });

  it("без маркера рекламы креатив не докладывается", () => {
    document.body.innerHTML = "<div>Смотреть онлайн</div>";
    document.body.append(vid({ currentSrc: "https://a.fake-ad.net/v.mp4" }));
    boot();
    tick();
    expect(reports()).toHaveLength(0);
  });

  it("пауза — детектор молчит", () => {
    document.body.innerHTML = "<div>Реклама</div>";
    document.body.append(vid({ currentSrc: "https://a.fake-ad.net/v.mp4", paused: true }));
    boot();
    tick();
    expect(reports()).toHaveLength(0);
  });

  it("dur=0 (метаданные не готовы) + маркер — кандидат остаётся", () => {
    document.body.innerHTML = "<div>Реклама</div>";
    document.body.append(vid({ currentSrc: "https://a.fake-ad.net/v.mp4", duration: 0 }));
    boot();
    tick();
    expect(reports()[0]?.media).toEqual(["a.fake-ad.net"]);
  });

  it("текст «Skip Ad»/«Пропустить рекламу» — тоже маркер", () => {
    for (const marker of ["Skip Ad in 5", "Пропустить рекламу"]) {
      logs = [];
      document.body.innerHTML = `<div>${marker}</div>`;
      document.body.append(vid({ currentSrc: "https://a.fake-ad.net/v.mp4" }));
      boot();
      tick();
      expect(reports()).toHaveLength(1);
    }
  });

  it("хост страницы не докладывается (сломали бы сайт)", () => {
    document.body.innerHTML = "<div>Реклама</div>";
    document.body.append(vid({ currentSrc: "https://kino.example/ad-host.mp4" }));
    boot();
    tick();
    expect(reports()).toHaveLength(0);
  });

  it("порт в хосте креатива — URL.host честный, решение за Core", () => {
    document.body.innerHTML = "<div>Реклама</div>";
    document.body.append(vid({ currentSrc: "https://kino.example:8080/ad.mp4" }));
    boot();
    tick();
    expect(reports()[0]?.media).toEqual(["kino.example:8080"]);
  });
});

describe("ad-learn: контент и VAST", () => {
  it("длинное видео — негативный кэш content, и без рекламы", () => {
    document.body.innerHTML = "<div>Плеер</div>";
    document.body.append(vid({ currentSrc: "https://cdn.kino.example/long.mp4", duration: 400 }));
    boot();
    tick();
    const r = reports();
    expect(r).toHaveLength(1);
    expect(r[0].content).toEqual(["cdn.kino.example"]);
    expect(r[0].media).toEqual([]);
  });

  it("VAST-хосты из resource-timing (токен в хосте+пути, не в query)", () => {
    document.body.innerHTML = "<div>Реклама</div>";
    document.body.append(vid({ currentSrc: "https://a.fake-ad.net/v.mp4" }));
    const entries = [
      { name: "https://rotator.adtag.example/vast/chain" }, // хост+путь — наш
      { name: "https://kino.example/?next=https://b.vast.example/x" }, // vast только в query — мимо
      { name: "https://kino.example/img.png" }, // хост страницы — мимо
    ] as unknown as PerformanceEntry[];
    vi.spyOn(window.performance, "getEntriesByType").mockReturnValue(entries);
    boot();
    tick();
    const r = reports();
    expect(r).toHaveLength(1);
    expect(r[0].vast).toEqual(["rotator.adtag.example"]);
    expect(r[0].media).toEqual(["a.fake-ad.net"]);
  });

  it("преролл + контент на одной странице: media и content одним докладом", () => {
    document.body.innerHTML = "<div>Реклама</div>";
    document.body.append(vid({ currentSrc: "https://a.fake-ad.net/v.mp4", duration: 30 }));
    document.body.append(vid({ currentSrc: "https://cdn.kino.example/long.mp4", duration: 400 }));
    boot();
    tick();
    const r = reports();
    expect(r).toHaveLength(1);
    expect(r[0].media).toEqual(["a.fake-ad.net"]);
    expect(r[0].content).toEqual(["cdn.kino.example"]);
  });
});

describe("ad-learn: гварды", () => {
  it("семья YouTube — детектор не ставится вовсе", () => {
    happyDOM.setURL("https://m.youtube.com/watch?v=x");
    document.body.innerHTML = "<div>Реклама</div>";
    document.body.append(vid({ currentSrc: "https://a.fake-ad.net/v.mp4" }));
    boot();
    tick();
    expect(reports()).toHaveLength(0);
  });

  it("фрейм — не наше (детектор про страницу)", () => {
    topDescriptor = Object.getOwnPropertyDescriptor(window, "top");
    Object.defineProperty(window, "top", { value: {}, configurable: true });
    document.body.innerHTML = "<div>Реклама</div>";
    document.body.append(vid({ currentSrc: "https://a.fake-ad.net/v.mp4" }));
    boot();
    tick();
    expect(reports()).toHaveLength(0);
  });

  it("двойной boot идемпотентен (фолбэк onPageFinished поверх document-start)", () => {
    document.body.innerHTML = "<div>Реклама</div>";
    document.body.append(vid({ currentSrc: "https://a.fake-ad.net/v.mp4" }));
    boot();
    bootLate(); // фолбэк: маркер __dpAdLearn — интервала-дубля нет
    tick();
    expect(reports()).toHaveLength(1);
  });

  it("не-http протокол — детектор не ставится", () => {
    happyDOM.setURL("about:blank");
    document.body.append(vid({ currentSrc: "https://a.fake-ad.net/v.mp4" }));
    boot();
    tick();
    expect(reports()).toHaveLength(0);
  });
});

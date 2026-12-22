// duopulse-314: преролл-детектор самообучения адблока — чистая логика снапшота
// (кандидаты «креатив»/негативный кэш контента/маркеры), гигиена VAST-хостов и
// жизненный цикл установки (доклады Core, дедуп, YouTube/канал-гварды).
// DOM — happy-dom; канал Core отсутствует — транспорт подменён post-аргументом.
// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  adHostOf,
  adLearnSkipHost,
  adLearnSnapshot,
  adVastHosts,
  installAdLearn,
  type VideoLike,
} from "./ad-learn";

const vid = (props: Partial<VideoLike>): VideoLike => ({
  paused: false,
  ended: false,
  currentTime: 5,
  duration: 30,
  ...props,
});

describe("adHostOf", () => {
  it("берёт хост http(s) и отвергает прочее", () => {
    expect(adHostOf("https://hg.korotinushka.org/cover.png?pn=8")).toBe("hg.korotinushka.org");
    expect(adHostOf("http://ads.adsvelio.com/vast?p=39")).toBe("ads.adsvelio.com");
    expect(adHostOf("blob:https://mentalist-hdrezka.net/uuid")).toBeNull();
    expect(adHostOf("data:video/mp4;base64,xxx")).toBeNull();
    expect(adHostOf("/relative/x.mp4")).toBeNull();
    expect(adHostOf(undefined)).toBeNull();
  });
});

describe("adLearnSnapshot", () => {
  it("играющее короткое видео + маркер «Реклама» → кандидат-креатив", () => {
    const s = adLearnSnapshot(
      [vid({ currentSrc: "https://hg.korotinushka.org/cover.png" })],
      "Плеер … Реклама Пропустить через 13",
    );
    expect(s.adText).toBe(true);
    expect(s.playingAds).toEqual(["hg.korotinushka.org"]);
    expect(s.contentHosts).toEqual([]);
  });

  it("длинное видео — контент-хост, НЕ кандидат (даже при живом маркере)", () => {
    const s = adLearnSnapshot(
      [vid({ currentSrc: "https://prx.ukrtelcdn.net/seg", duration: 2698 })],
      "… Реклама Пропустить …", // маркер пережил конец преролла в DOM
    );
    expect(s.contentHosts).toEqual(["prx.ukrtelcdn.net"]);
    expect(s.playingAds).toEqual([]);
  });

  it("на паузе/неизвестной длительности без маркера — не кандидат", () => {
    expect(adLearnSnapshot([vid({ paused: true })], "Реклама").playingAds).toEqual([]);
    expect(adLearnSnapshot([vid({ duration: Number.NaN })], "текст").playingAds).toEqual([]);
    // dur=0 (метаданных нет) при живом маркере — кандидат, решает Core
    expect(
      adLearnSnapshot([vid({ currentSrc: "https://x.ad.net/v", duration: 0 })], "Реклама").playingAds,
    ).toEqual(["x.ad.net"]);
  });

  it("маркеры: «Skip ad»/«Пропустить рекламу» да, «Пропустить вступление» нет", () => {
    expect(adLearnSnapshot([vid({ src: "https://a.ad.net/v" })], "Skip Ad").adText).toBe(true);
    expect(adLearnSnapshot([vid({ src: "https://a.ad.net/v" })], "Пропустить рекламу").adText).toBe(
      true,
    );
    expect(
      adLearnSnapshot([vid({ src: "https://a.ad.net/v" })], "Пропустить вступление").adText,
    ).toBe(false);
    expect(adLearnSnapshot([vid({ src: "https://a.ad.net/v" })], "Пропустить").adText).toBe(false);
  });

  it("дубль хоста не плодит", () => {
    const s = adLearnSnapshot(
      [vid({ src: "https://a.ad.net/1" }), vid({ src: "https://a.ad.net/2" })],
      "Реклама",
    );
    expect(s.playingAds).toEqual(["a.ad.net"]);
  });
});

describe("adVastHosts", () => {
  it("токены в хосте+пути; query не матчится; хост страницы исключён", () => {
    const urls = [
      "https://ads.adsvelio.com/vast?p=39&subid=x", // /vast
      "https://track.adpod.in/r6kffi2t68yh1", // хост adpod
      "https://rotator.link/ad-rotator/dsp/cookie-match", // путь ad-rotator
      "https://x.net/e?vast=1", // токен только в query — НЕ кандидат
      "https://dsp.example.net/match?cb=https%3A%2F%2Flegit.net%2Fad-rotator", // то же
      "https://page.com/vast/x", // хост страницы
      "https://cdn.net/video/seg.ts", // контент
    ];
    expect(adVastHosts(urls, "page.com")).toEqual([
      "ads.adsvelio.com",
      "track.adpod.in",
      "rotator.link",
    ]);
  });
});

describe("installAdLearn", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  type DocWithVideo = { d: Document; v: HTMLVideoElement & VideoLike };
  const doc = (
    src = "https://adcdn.net/x.mp4",
    text = "Реклама Пропустить через 13",
  ): DocWithVideo => {
    const d = document.implementation.createHTMLDocument("x");
    const v = d.createElement("video") as HTMLVideoElement & VideoLike;
    Object.defineProperty(v, "currentSrc", { value: src, configurable: true });
    Object.defineProperty(v, "duration", { value: 30, configurable: true });
    Object.defineProperty(v, "currentTime", { value: 5, configurable: true });
    Object.defineProperty(v, "paused", { value: false, configurable: true });
    // сначала текст, потом видео: textContent-присвоение стирает детей body
    d.body.textContent = text;
    d.body.appendChild(v);
    return { d, v };
  };

  it("докладывает креатив+VAST один раз на документ, шлёт негативный кэш контента", () => {
    const { d, v } = doc();
    const posts: Record<string, unknown>[] = [];
    const h = installAdLearn(d, {
      host: "mentalist-hdrezka.net",
      perfUrls: () => ["https://ads.adsvelio.com/vast?p=39", "https://static.voidboost.com/v"],
      post: (m) => posts.push(m),
      tickMs: 10,
    });
    vi.advanceTimersByTime(11);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toEqual({
      duopulse: "ad-learn",
      page: "mentalist-hdrezka.net",
      media: ["adcdn.net"],
      vast: ["ads.adsvelio.com"],
      content: [],
    });
    vi.advanceTimersByTime(50); // дедуп: повторов нет
    expect(posts).toHaveLength(1);
    // контент поехал: ролик стал длинным, маркер ушёл
    Object.defineProperty(v, "duration", { value: 2698, configurable: true });
    Object.defineProperty(v, "currentSrc", { value: "https://prx.ukrtelcdn.net/s", configurable: true });
    // правим текстовый узел, а не body.textContent — присвоение стирает
    // детей body (в т.ч. видео, грабля первого прогона)
    (d.body.firstChild as Text).textContent = "серия 1";
    vi.advanceTimersByTime(11);
    expect(posts).toHaveLength(2);
    expect(posts[1]).toEqual({
      duopulse: "ad-learn",
      page: "mentalist-hdrezka.net",
      media: [],
      vast: [],
      content: ["prx.ukrtelcdn.net"],
    });
    vi.advanceTimersByTime(50);
    expect(posts).toHaveLength(2); // контент тоже один раз
    h.stop();
  });

  it("хост страницы не докладывается как креатив", () => {
    const { d } = doc("https://mentalist-hdrezka.net/ad.mp4");
    const posts: Record<string, unknown>[] = [];
    installAdLearn(d, { host: "mentalist-hdrezka.net", post: (m) => posts.push(m), tickMs: 10 });
    vi.advanceTimersByTime(30);
    expect(posts).toHaveLength(0);
  });

  it("YouTube-семья не детектируется вовсе", () => {
    const { d } = doc();
    const posts: Record<string, unknown>[] = [];
    installAdLearn(d, { host: "www.youtube.com", post: (m) => posts.push(m), tickMs: 10 });
    expect(adLearnSkipHost("m.youtube.com")).toBe(true);
    vi.advanceTimersByTime(30);
    expect(posts).toHaveLength(0);
  });

  it("без канала до Core (и без post в тестах) — молчаливый no-op", () => {
    const { d } = doc();
    // happy-dom: window.chrome.webview нет → hasCoreChannel() false
    const h = installAdLearn(d, { host: "some.site", tickMs: 10 });
    vi.advanceTimersByTime(30);
    h.stop();
  });
});

// Преролл-детектор самообучения адблока (карточка duopulse-314, жалоба
// «hdrezka опять начала выскакивать реклама в начале — они поменяли алгоритм»):
// кино-сайты регулярно меняют сети прероллов (hdrezka: traffer → servetraff →
// beloboka/adsvelio — следующие за блокировкой предыдущей), статические списки
// всегда догоняют с опозданием. Детектор распознаёт рекламу ПЕРЕД контентом по
// единственному надёжному признаку — ИГРАЕТ короткое (<3 мин) видео, а в DOM
// висит рекламный маркер («Реклама», «Пропустить через N», «Skip ad») — и
// докладывает хосты Core (WebMessage «ad-learn», main.rs → AdblockService::
// learn_ad_hosts_report): Core сверяет сайт доклада с адресом САМОЙ вкладки и
// дописывает правило `||host^$domain=сайт` в duopulse-learned.txt (duopulse-342:
// доклад пишет недоверенная страница — выученное действует только на самом
// сайте-докладчике и с потолками) — следующие навигации на нём режут сеть.
//
// Хосты доклада:
//  - media — хосты играющего рекламного видео (креатив: video/mp4 с разовых
//    хостов, у hdrezka замаскирован под «cover.png») — самый сильный сигнал;
//  - vast — хосты VAST/ротаторов из resource-timing страницы (url-токены
//    vast/preroll/adtag/adstag/ad-rotator/adpod//ads/) — корень цепочки;
//  - content — хосты ДЛИННОГО (>5 мин) видео страницы: негативный кэш Core,
//    их учить нельзя (маркер «Реклама» переживает конец преролла в DOM, а
//    длительность — единственная защита от заучивания CDN контента).
//
// Гварды: YouTube не детектируем (SSAI-механика 089 + код-исключение
// googlevideo — доклады лишь шум), свой хост страницы не докладываем,
// каждый хост — один раз на жизнь документа. Пассивен без WebMessage-канала
// (обычный браузер/тесты) и без играющего видео (текст страницы не читаем).

import { hasCoreChannel, postToCore } from "./messaging";

/** Маркер рекламы в видимом тексте страницы (Реклама/Advertisement/Skip ad). */
const AD_TEXT_RE = /Реклам[ауы]|Advertisement|Пропустить (рекламу|через)|Skip ads?\b/i;
/** Токены VAST/ротаторов в URL ресурса (хост+путь, без query — не ловить параметры-ссылки). */
const VAST_URL_RE = /vast|preroll|adtag|adstag|ad-rotator|adpod|\/ads?\//i;
/** Преролл длиннее — это уже не реклама перед контентом (щедрый потолок: у hdrezka до ~90 с). */
const AD_VIDEO_MAX_DUR = 180;
/** Длинное видео = основной контент страницы. */
const CONTENT_MIN_DUR = 300;
/** Период опроса: только пока на странице есть играющее видео. */
const TICK_MS = 1500;

/** Минимальное окно проигрывания (с): играет = время уже идёт. */
const PLAYING_T_MIN = 0.3;

export interface VideoLike {
  currentSrc?: string;
  src?: string;
  paused?: boolean;
  ended?: boolean;
  currentTime?: number;
  /** NaN/Infinity (стримы без метаданных) трактуем как 0. */
  duration?: number;
}

/** Хост http(s)-URL или null (blob:/data:/относительные — не кандидаты). */
export function adHostOf(url: string | undefined): string | null {
  if (!url || !/^https?:/i.test(url)) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

/** YouTube-семья: преролл-механика своя (SSAI-ансамбль uBO + прожиг 089). */
export function adLearnSkipHost(host: string): boolean {
  return /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i.test(host);
}

export interface AdLearnSnapshot {
  /** Рекламный маркер в тексте страницы (только при играющем видео имеет смысл). */
  adText: boolean;
  /** Хосты ИГРАЮЩЕГО видео короче AD_VIDEO_MAX_DUR — кандидаты «креатив». */
  playingAds: string[];
  /** Хосты видео длиннее CONTENT_MIN_DUR — негативный кэш контента. */
  contentHosts: string[];
}

/** Чистая логика опроса: видео + текст страницы → кандидаты (без DOM-обвязки). */
export function adLearnSnapshot(videos: VideoLike[], bodyText: string): AdLearnSnapshot {
  const snapshot: AdLearnSnapshot = { adText: false, playingAds: [], contentHosts: [] };
  let anyPlaying = false;
  for (const v of videos) {
    const src = v.currentSrc || v.src || "";
    const host = adHostOf(src);
    const playing = !v.paused && !v.ended && (v.currentTime ?? 0) > PLAYING_T_MIN;
    if (!playing) continue;
    anyPlaying = true;
    const dur = Number.isFinite(v.duration) ? (v.duration ?? 0) : 0;
    if (dur >= CONTENT_MIN_DUR) {
      if (host && !snapshot.contentHosts.includes(host)) snapshot.contentHosts.push(host);
    } else if (host && (dur === 0 || dur <= AD_VIDEO_MAX_DUR)) {
      // dur=0 — метаданные не готовы; кандидат только при рекламном маркере
      // (окончательное решение за Core, свой хост он всё равно не выучит).
      if (!snapshot.playingAds.includes(host)) snapshot.playingAds.push(host);
    }
  }
  // innerText дорог (reflow): читаем только когда что-то играет.
  snapshot.adText = anyPlaying && AD_TEXT_RE.test(bodyText);
  if (!snapshot.adText) snapshot.playingAds = [];
  return snapshot;
}

/** Хосты VAST/ротаторов из resource-timing (токены в хосте+пути, без query). */
export function adVastHosts(perfUrls: string[], pageHost: string, limit = 5): string[] {
  const out: string[] = [];
  for (const raw of perfUrls) {
    const host = adHostOf(raw);
    if (!host || host === pageHost) continue;
    let path = "";
    try {
      path = new URL(raw).pathname;
    } catch {
      continue;
    }
    if (VAST_URL_RE.test(host + path) && !out.includes(host)) out.push(host);
    if (out.length >= limit) break;
  }
  return out;
}

export interface AdLearnHandle {
  stop(): void;
}

/**
 * Запуск детектора в top-документе: опрос каждые TICK_MS, доклады Core
 * WebMessage'ом «ad-learn». Каждый хост докладывается один раз на жизнь
 * документа; YouTube-хосты не детектируются вовсе; без канала до Core
 * (обычный браузер, тесты без post) — молчаливый no-op.
 */
export function installAdLearn(
  doc: Document,
  opts: {
    host: string;
    perfUrls?: () => string[];
    post?: (message: Record<string, unknown>) => void;
    tickMs?: number;
  },
): AdLearnHandle {
  const pageHost = opts.host;
  if (adLearnSkipHost(pageHost)) return { stop: () => undefined };
  const post = opts.post ?? (hasCoreChannel() ? postToCore : null);
  if (!post) return { stop: () => undefined };

  const reported = new Set<string>(); // media+vast: один раз на документ
  const contentSent = new Set<string>(); // content: один раз на документ

  const tick = (): void => {
    try {
      const videos = [...doc.querySelectorAll("video")] as unknown as (VideoLike &
        HTMLVideoElement)[];
      if (!videos.length) return;
      // innerText дорог (reflow) и в невыданном документе пуст —
      // textContent-фолбэк покрывает тестовое окружение и старые движки.
      const snap = adLearnSnapshot(videos, doc.body?.innerText || doc.body?.textContent || "");
      const newContent = snap.contentHosts.filter((h) => !contentSent.has(h));
      const adNow = snap.adText && snap.playingAds.length > 0;
      if (!adNow) {
        // Контент-хосты шлём и без рекламы: негативный кэш Core должен
        // наполниться ДО первого преролла на этой странице.
        if (newContent.length) {
          newContent.forEach((h) => contentSent.add(h));
          post({ duopulse: "ad-learn", page: pageHost, media: [], vast: [], content: newContent });
        }
        return;
      }
      const vast = adVastHosts(opts.perfUrls ? opts.perfUrls() : [], pageHost).filter(
        (h) => !reported.has(h),
      );
      const media = snap.playingAds.filter((h) => h !== pageHost && !reported.has(h));
      if (!media.length && !vast.length) return;
      media.forEach((h) => reported.add(h));
      vast.forEach((h) => reported.add(h));
      newContent.forEach((h) => contentSent.add(h));
      // Диагностика живого прогона (e2e/logcat читают консоль вкладки).
      console.log(`DPADLEARN: страница ${pageHost}, креатив=${media.join(",") || "-"}, vast=${vast.join(",") || "-"}`);
      post({ duopulse: "ad-learn", page: pageHost, media, vast, content: newContent });
    } catch {
      /* страница не виновата — детектор не должен мешать */
    }
  };

  const timer = setInterval(tick, opts.tickMs ?? TICK_MS);
  return {
    stop: () => clearInterval(timer),
  };
}

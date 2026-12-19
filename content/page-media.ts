// DuoPulse — медиа САМОЙ страницы для прямого скачивания (карточка duopulse-297,
// жалоба «попытался скачать фильм — пишет ошибку»: yt-dlp отвечал «Unsupported
// URL» на mentalist-hdrezka.net — сайт он не знает, а видео на странице есть).
// Панель загрузки (download.begin video/audio) → Core спрашивает ЖИВУЮ вкладку
// тем же каналом, что и дорожки вшивания (duopulse-download-subs
// {detail:{reqId, media:true}}) — здесь разбирается инлайн-конфиг плеера
// (ступени качества PlayerJS/CDN-плеера hdrezka-семейства) и прямые адреса
// <video>/<source>; ответ WebMessage'ом «download-subs» (поле media) уходит в
// Core, который качает ffmpeg'ом (src-tauri/src/download/direct.rs).
// Спрашиваем вкладку, а не грузим HTML из Core: cookies/Cloudflare уже пройдены,
// подписи URL короткоживущие — читаются в момент запроса.
import { directMediaSources, parsePlayerjsStreams, type PageStreamInfo } from "./adapters/embed";

/** Медиа страницы в ответе Core (duopulse:download-subs, поле media). */
export interface PageMediaInfo {
  /** Заголовок для имени файла: <h1> без хвоста «смотреть онлайн», иначе title. */
  title: string;
  /** Адрес страницы — Referer запросов к CDN. */
  pageUrl: string;
  /** User-Agent вкладки — CDN сверяет его с подписью ссылки. */
  ua: string;
  /** Ступени качества конфига плеера (метка + зеркала), пусто — конфига нет. */
  streams: PageStreamInfo[];
  /** Прямые адреса <video src>/<source src> без меток качества. */
  sources: string[];
}

/** Хвосты-заглушки сайтов-кинотеатров в заголовке («смотреть онлайн»,
 * «онлайн бесплатно в хорошем качестве») и такая же шапка («Смотреть сериал …»).
 * Границы слов — явные (JS \b не знает кириллицу: для него «с» — не слово). */
const LETTER = "A-Za-zА-Яа-яЁё";
const FILLER_TAIL = new RegExp(
  `\\s*(?:[-–—:|]\\s*)?(?<![${LETTER}])(?:смотреть(?:\\s+(?:онлайн|сериал|фильм|видео|бесплатно|в\\s+хорошем\\s+качестве))*|онлайн(?:\\s+(?:бесплатно|в\\s+хорошем\\s+качестве))*|в\\s+хорошем\\s+качестве|бесплатно|watch\\s+(?:online|now|free)|online\\s+free)(?![${LETTER}])[\\s.,;!]*$`,
  "i",
);
const FILLER_HEAD = /^(?:(?:смотреть|watch)\s+(?:(?:сериал|фильм|видео|online|free)\s+)*|онлайн\s+)/i;

/** Заголовок для имени файла: первый <h1> страницы (у кино-сайтов — «Сериал
 * «Менталист», 3 сезон 16 серия … — «Червонная дама» смотреть онлайн»), без
 * хвостов/шапки-заглушек; нет h1 — title документа. */
export function mediaTitle(doc: Document, fallback: string): string {
  const h1 = doc.querySelector?.("h1")?.textContent?.replace(/\s+/g, " ").trim() ?? "";
  let title = h1 || fallback.replace(/\s+/g, " ").trim();
  for (let pass = 0; pass < 3; pass++) {
    const next = title
      .replace(FILLER_TAIL, "")
      .replace(FILLER_HEAD, "")
      .replace(/\s+[-–—:|]\s*$/, "")
      .trim();
    if (next === title) break;
    title = next;
  }
  return title;
}

/** Снимок медиа страницы (duopulse-297): конфиг плеера + прямые адреса, с
 * заголовком и сетевыми реквизитами вкладки. Чистое чтение DOM — сеть не трогает. */
export function collectPageMedia(doc: Document, fallbackTitle: string): PageMediaInfo {
  const href = doc.location?.href ?? "";
  return {
    title: mediaTitle(doc, fallbackTitle),
    pageUrl: /^https?:\/\//i.test(href) ? href : "",
    ua: typeof navigator !== "undefined" ? navigator.userAgent : "",
    streams: parsePlayerjsStreams(doc),
    sources: directMediaSources(doc),
  };
}

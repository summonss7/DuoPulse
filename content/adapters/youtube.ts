// YouTube-адаптер дорожек субтитров (задача 3.3, docs/03 §3.1 + §9, docs/05 §1).
// ВСЕ знания о YouTube живут здесь; остальные модули работают с абстракцией
// Track (docs/03 §9).
//
// Добыча данных (октябрь 2026, проверено пробами на живом YouTube):
// - Список дорожек — из player-ответа: путь «player-api»
//   (плеер страницы: movie_player на watch, shorts-player на Shorts —
//   выбирает findPlayerElement, duopulse-220) → путь «initial»
//   (window.ytInitialPlayerResponse) → «texttrack» (native TextTrack;
//   у текущего плеера YouTube пуст — последний resort по docs/03 §3.1).
// - Прямой fetch baseUrl из captionTracks возвращает 200 с пустым телом:
//   timedtext требует PO-токен (pot), которого в player-ответе нет.
// - Рабочий путь: content-бандл исполняется до скриптов страницы
//   (initialization_script) и подменяет fetch/XHR, снимая ТЕЛА ответов
//   timedtext, которые запрашивает сам плеер; адаптер программирует плеер
//   (captions.setOption track) на нужные языки — плеер грузит дорожку со
//   своим pot, хук отдаёт тело. Подпись URL не покрывает tlang, поэтому
//   переводы получаются параллельным fetch живого URL дорожки + &tlang=
//   (работает и после unloadModule). Смена lang= чужим кодом → 404, поэтому
//   базовые дорожки — только через программирование плеера (последовательно).
// - Язык оригинала — originalLangsOf: audioTracks[].original (TV/ANDROID-
//   клиенты) → renderer.audioTracks[].originalLanguage → asr-дорожка
//   (web-клиент, duopulse-070) → язык метаданных видео (duopulse-221:
//   название/канал/описание — стоп-слова+диакритика, детект обязан совпасть
//   с языком имеющейся ручной дорожки) → defaultCaptionTrackIndex при
//   известном языке UI страницы (duopulse-184: индекс ≠ язык UI = контентный
//   фолбэк YouTube; равенство — неразличимая рекомендация под зрителя,
//   пропускаем; пробы 23.11.2026: анонимным сессиям фолбэк-индекс больше не
//   выдаётся вовсе — шаг глубже некуда, метаданные надёжнее).
// - Фолбэк ядра (duopulse-228, из диагностики duopulse-226): YouTube изредка
//   отдаёт деградированной анонимной сессии watch-ответ БЕЗ секции captions
//   (перезагрузка не помогает — куки сессии живы, лечит только рестарт
//   браузера). Если страницевой ответ жив (videoId совпал — не Shorts-
//   заглушка), а captions пуст, адаптер просит ядро переспросить player
//   innertube-клиентом ANDROID (свежая анонимная сессия; baseUrl его
//   captionTracks открывают timedtext БЕЗ PO-токена): тела дорожек качаются
//   прямым fetch (same-origin), переводы tlang подписью baseUrl не покрыты —
//   вторая строка дуо поднимается бесплатным gtx в ядре (пачками, как
//   мобильная ветка). Панели статус: «сессия без captions» ≠ «у видео нет
//   субтитров» (note списка).
// - Переводы (duopulse-175): наш собственный fetch tlang рейт-лимитится
//   быстро (429, квота ~45–60 мин), а программирование плеера на перевод
//   невозможно (setOption track {languageCode:'ru'} игнорируется — плеер
//   валидирует только базовые captionTracks; пробы 16.11.2026). Спасают два
//   пути: (1) плеер сам качает переведённые CC (нативное меню пользователя)
//   и качает дорожки видео очереди mix-плейлиста — тела уже в буфере
//   перехвата, переиспользуем (findTranslationFor); (2) прогрессивная выдача
//   onTrack — готовый оригинал показывается, не дожидаясь ретраев перевода.

import type {
  Adapter,
  AdapterTrackList,
  BaseTrackInfo,
  LoadPorts,
  LoadedTracks,
  TrackRef,
  TranslationLangInfo,
} from "./types";
import { detectMetaLanguage, type MetaLangTexts } from "./meta-lang";
import type { Cue, Track } from "../types";
import { videoKeyFor } from "../detector/videoKey";
import { pickOriginal, primaryLang } from "../set-defaults";

export const YOUTUBE_ADAPTER_VERSION = "2026.11";

/** Цепочка путей добычи по приоритету (docs/03 §9). */
export const YOUTUBE_PATHS = ["player-api", "initial", "texttrack"] as const;

// --- чистые функции над player-ответом ---------------------------------------

interface RawCaptionTrack {
  baseUrl?: unknown;
  name?: unknown;
  vssId?: unknown;
  languageCode?: unknown;
  kind?: unknown;
  isTranslatable?: unknown;
}
interface RawTranslationLang {
  languageCode?: unknown;
  languageName?: unknown;
}
export interface RawCaptionList {
  captionTracks: RawCaptionTrack[];
  translationLanguages: RawTranslationLang[];
  /** audioTracks рендерера без интерпретации (web-клиент: captionTrackIndices/
   *  defaultCaptionTrackIndex/hasDefaultTrack; язык оригинала — см.
   *  originalLangsOf). */
  audioTracks: unknown[];
}

/** Имя дорожки: {simpleText} | {runs:[{text}]} — иначе пусто. */
function textOfName(name: unknown): string {
  if (!name || typeof name !== "object") return "";
  const simple = (name as { simpleText?: unknown }).simpleText;
  if (typeof simple === "string") return simple;
  const runs = (name as { runs?: unknown }).runs;
  if (Array.isArray(runs)) {
    return runs
      .map((r) => (r && typeof r === "object" ? String((r as { text?: unknown }).text ?? "") : ""))
      .join("");
  }
  return "";
}

/** captions.playerCaptionsTracklistRenderer из player-ответа (или null). */
export function extractCaptionList(response: unknown): RawCaptionList | null {
  if (!response || typeof response !== "object") return null;
  const captions = (response as { captions?: unknown }).captions;
  if (!captions || typeof captions !== "object") return null;
  const renderer = (captions as { playerCaptionsTracklistRenderer?: unknown }).playerCaptionsTracklistRenderer;
  if (!renderer || typeof renderer !== "object") return null;
  const r = renderer as { captionTracks?: unknown; translationLanguages?: unknown; audioTracks?: unknown };
  const captionTracks = Array.isArray(r.captionTracks) ? (r.captionTracks as RawCaptionTrack[]) : [];
  const translationLanguages = Array.isArray(r.translationLanguages)
    ? (r.translationLanguages as RawTranslationLang[])
    : [];
  const audioTracks = Array.isArray(r.audioTracks) ? (r.audioTracks as unknown[]) : [];
  if (captionTracks.length === 0 && translationLanguages.length === 0) return null;
  return { captionTracks, translationLanguages, audioTracks };
}

/** videoDetails.videoId ответа — защита от устаревшего ответа при SPA. */
export function videoIdOfResponse(response: unknown): string | null {
  if (!response || typeof response !== "object") return null;
  const id = (response as { videoDetails?: { videoId?: unknown } }).videoDetails?.videoId;
  return typeof id === "string" && id ? id : null;
}

/** Языки оригинала видео: выбор базы перевода по умолчанию и пометка в
 * списке; определить не удалось — пусто. Источники по приоритету (живые
 * пробы web-клиента, карточки duopulse-070/159):
 * 1. верхнеуровневые audioTracks[].original — формы ANDROID/TV-клиентов
 *    (web-клиент их не отдаёт);
 * 2. renderer.audioTracks: originalLanguage (web-клиент не отдаёт, задел)
 *    или audioTrackId вида «ru.4» — язык первого трека: на мульти-даб
 *    видео оригинальная озвучка идёт первой (проба Rc-AVTv5nMI 16.11.2026:
 *    ru.4 первый при hl=en и hl=ro, канал RU; en-US.10 — дуб). audioTrackId
 *    есть только у мульти-даб — одиночные видео (пробы Gangnam/TED) несут
 *    лишь captionTrackIndices и проходят мимо;
 * 3. фолбэк — asr-дорожка: авто-субтитры генерятся из оригинального звука
 *    (TED iG9CE55wbtY: en-asr → en; Gangnam 9bZkp7q19f0: ko-asr → ko);
 *    НЕ применяется при данных п.2 — на мульти-даб видео asr-дорожка есть
 *    у каждого дубля (en-asr Милана — распознанный ДУБ), «оригиналами» все
 *    быть не могут (duopulse-159: дефолт-набор брал en-asr дуба вместо ru).
 * П.4 (duopulse-221, после asr): язык метаданных videoDetails — автор
 * пишет название и описание на языке контента. Класс жалобы: музыка с
 * ручными дорожками без asr и одиночным звуком — платформа языка оригинала
 * НЕ ОТДАЁТ ВООБЩЕ ни одним клиентом (пробы 23.11.2026, Mylène Farmer
 * Uhi00MoqpNg: en+fr manual, оригинал fr; ни audioTracks[].original у
 * web/ANDROID/IOS/TV, ни originalLanguage, ни языка у аудио-форматов/DASH),
 * и дефолт молча брал en. Детект (meta-lang.ts) обязан уверенно победить
 * второй язык и совпасть с языком ИМЕЮЩЕЙСЯ ручной дорожки — иначе неясен.
 * П.5 (duopulse-184, последний резерв): defaultCaptionTrackIndex
 * при известном языке UI страницы. Сам по себе индекс — рекомендация под язык
 * ИНТЕРФЕЙСА зрителя (проба: UI ro → индекс дорожки ro) и в общем случае
 * оригиналом не является; НО когда дорожки языка UI нет, YouTube кладёт в
 * индекс фолбэк — язык контента (пробы 18.11.2026, vk_xq1P7vIU: UI ru/ro →
 * индекс en при отсутствии ru/ro-дорожек; UI en при en-дорожке → тоже en,
 * неразличимо — поэтому совпадение с UI отбрасываем). Пробы 23.11.2026:
 * анонимным сессиям фолбэк-индекс больше не выдаётся (есть дорожка языка
 * зрителя → индекс её и указывает, нет — индекса нет), шаг почти мёртв и
 * потому идёт ПОСЛЕ метаданных: его «en-фолбэк» неотличим от дефолтного en
 * и врал бы на fr/es-оригиналах. */
export function originalLangsOf(response: unknown, uiLang?: string): Set<string> {
  const out = new Set<string>();
  if (!response || typeof response !== "object") return out;
  const add = (lang: unknown): void => {
    if (typeof lang === "string" && lang) out.add(lang);
  };
  const top = (response as { audioTracks?: unknown }).audioTracks;
  if (Array.isArray(top)) {
    for (const t of top) {
      if (!t || typeof t !== "object") continue;
      const track = t as { languageCode?: unknown; original?: unknown };
      if (track.original === true) add(track.languageCode);
    }
  }
  const raw = extractCaptionList(response);
  if (!raw) return out;
  // П.2: языки аудиотреков рендерера. originalLanguage — явная помеченная;
  // иначе язык audioTrackId первого трека (первичный подтег: «en-US.10» → en).
  const marked: string[] = [];
  for (const t of raw.audioTracks) {
    if (!t || typeof t !== "object") continue;
    const olang = (t as { originalLanguage?: unknown }).originalLanguage;
    if (typeof olang === "string" && olang) marked.push(olang);
  }
  if (marked.length === 0) {
    for (const t of raw.audioTracks) {
      if (!t || typeof t !== "object") continue;
      const id = (t as { audioTrackId?: unknown }).audioTrackId;
      if (typeof id === "string" && id) {
        const lang = id.split(".")[0]?.split("-")[0] ?? "";
        if (/^[a-z]{2,3}$/i.test(lang)) marked.push(lang.toLowerCase());
        break; // язык первого трека с audioTrackId — оригинальная озвучка
      }
    }
  }
  if (marked.length > 0) {
    for (const lang of marked) add(lang);
    return out; // asr-дорожки дублируют дубли — фолбэк не нужен
  }
  for (const t of raw.captionTracks) {
    if (t.kind === "asr") add(t.languageCode);
  }
  // П.4: см. докблок выше — детект метаданных, совпадающий с языком
  // имеющейся ручной дорожки (все совпадающие коды: «es» и «es-ES»).
  if (out.size === 0) {
    const lang = detectMetaLanguage((response as { videoDetails?: MetaLangTexts }).videoDetails);
    if (lang) {
      for (const t of raw.captionTracks) {
        const code = typeof t.languageCode === "string" ? t.languageCode : "";
        if (t.kind !== "asr" && code.split("-")[0]?.toLowerCase() === lang) add(code);
      }
    }
  }
  // П.5: см. докблок выше — индекс ≠ язык UI означает контентный фолбэк.
  if (out.size === 0 && uiLang) {
    const ui = uiLang.split("-")[0]?.toLowerCase() ?? "";
    if (/^[a-z]{2,3}$/.test(ui)) {
      const idx = raw.audioTracks.reduce<number | null>((acc, t) => {
        if (acc !== null || !t || typeof t !== "object") return acc;
        const track = t as { hasDefaultTrack?: unknown; defaultCaptionTrackIndex?: unknown };
        const isDefault = track.hasDefaultTrack !== false;
        if (typeof track.defaultCaptionTrackIndex === "number" && isDefault) return track.defaultCaptionTrackIndex;
        return acc;
      }, null);
      if (idx !== null && Number.isInteger(idx) && idx >= 0 && idx < raw.captionTracks.length) {
        const lang = raw.captionTracks[idx]?.languageCode;
        const primary = typeof lang === "string" ? lang.split("-")[0]?.toLowerCase() ?? "" : "";
        if (primary && primary !== ui) out.add(lang as string);
      }
    }
  }
  return out;
}

/** Язык дорожки — язык оригинала? Точный код (п.4 originalLangsOf собирает все
 *  совпадающие коды ручных дорожек) либо тот же первичный подтег (duopulse-288):
 *  сигнал asr/аудио называет базовый код «en», а ручная дорожка автора часто
 *  идёт региональным «en-US» — по точному коду она оставалась без флага, хотя
 *  это субтитры языка оригинала (панель показывала «· оригинал» лишь у авто). */
export function isOriginalLang(originalLangs: ReadonlySet<string>, lang: string): boolean {
  if (originalLangs.has(lang)) return true;
  const primary = lang.toLowerCase().split("-")[0] ?? "";
  if (!primary) return false;
  for (const known of originalLangs) {
    if (known.toLowerCase().split("-")[0] === primary) return true;
  }
  return false;
}

/** Идентификаторы базовых дорожек: yt:<lang> / yt:<lang>:asr; дубликаты — :2, :3…
 * (несколько дорожек одного языка бывают manual+asr и региональные варианты). */
export function normalizeBaseTracks(
  raw: RawCaptionList,
  originalLangs: Set<string> = new Set(),
): { base: BaseTrackInfo[]; warnings: string[] } {
  const warnings: string[] = [];
  const base: BaseTrackInfo[] = [];
  const seen = new Map<string, number>();
  for (const t of raw.captionTracks) {
    const lang = typeof t.languageCode === "string" ? t.languageCode : "";
    if (!lang) {
      warnings.push("дорожка без languageCode — пропущена");
      continue;
    }
    const kind = t.kind === "asr" ? "asr" : "manual";
    const stem = kind === "asr" ? `yt:${lang}:asr` : `yt:${lang}`;
    const n = (seen.get(stem) ?? 0) + 1;
    seen.set(stem, n);
    base.push({
      id: n === 1 ? stem : `${stem}:${n}`,
      lang,
      name: textOfName(t.name),
      kind,
      vssId: typeof t.vssId === "string" ? t.vssId : "",
      translatable: t.isTranslatable === true,
      original: isOriginalLang(originalLangs, lang),
      baseUrl: typeof t.baseUrl === "string" && t.baseUrl ? t.baseUrl : undefined,
    });
  }
  return { base, warnings };
}

export function normalizeTranslations(raw: RawCaptionList): TranslationLangInfo[] {
  const out: TranslationLangInfo[] = [];
  for (const l of raw.translationLanguages) {
    if (typeof l.languageCode === "string" && l.languageCode) {
      out.push({ lang: l.languageCode, name: textOfName(l.languageName) });
    }
  }
  return out;
}

/** YouTube id из URL: watch?v=, /shorts/, youtu.be (та же логика, что
 * videoKeyFor — единый источник детекта YouTube). */
export function videoIdFromHref(href: string): string | null {
  const key = videoKeyFor(href, undefined);
  return key.startsWith("yt:") ? key.slice(3) : null;
}

/** Страница YouTube с видео (для установки перехвата до скриптов страницы). */
export function isYouTubeHref(href: string): boolean {
  return videoIdFromHref(href) !== null;
}

// --- гашение нативных субтитров плеера (docs/03 §2) ---------------------------

/** Класс на <html> страницы: пока активен наш показ, нативная панель
 * субтитров плеера скрыта CSS-правилом ниже; снимается при выключении. */
export const YT_NATIVE_CAPTIONS_CLASS = "duopulse-yt-captions-off";
const YT_NATIVE_CAPTIONS_STYLE_ID = "duopulse-yt-captions-off-style";
/** DOM-слой, в котором плеер рисует свои субтитры (знание YouTube — здесь). */
const YT_NATIVE_CAPTIONS_CSS =
  `.${YT_NATIVE_CAPTIONS_CLASS} .ytp-caption-window-container{display:none!important}`;

/** Минимальный document для гашения (структурная типизация — тесты без DOM). */
export interface DocumentLike {
  documentElement: {
    classList: { add(cls: string): void; remove(cls: string): void; contains(cls: string): boolean };
    appendChild(node: unknown): unknown;
  };
  getElementById(id: string): unknown;
  createElement(tag: string): { textContent: string; id: string };
}

/** Скрыть/показать нативные субтитры плеера, пока активен наш показ (docs/03
 * §2: рендерим сами, нативные гасим). CSS, а не unloadModule(captions):
 * переживает перезагрузку модуля плеером и не мешает добыче дорожек
 * (программирование captions.setOption продолжает работать). */
export function blankYouTubeCaptions(doc: DocumentLike, blank: boolean): void {
  const list = doc.documentElement.classList;
  if (blank) {
    if (!doc.getElementById(YT_NATIVE_CAPTIONS_STYLE_ID)) {
      const style = doc.createElement("style");
      style.id = YT_NATIVE_CAPTIONS_STYLE_ID;
      style.textContent = YT_NATIVE_CAPTIONS_CSS;
      doc.documentElement.appendChild(style);
    }
    list.add(YT_NATIVE_CAPTIONS_CLASS);
  } else {
    list.remove(YT_NATIVE_CAPTIONS_CLASS); // правило остаётся — класс снят, CSS не активен
  }
}

// --- URL-утилиты --------------------------------------------------------------

/** Параметры query точным сравнением (lang=en не совпадает с lang=en-GB). */
export function paramsOf(url: string): Map<string, string> {
  const query = url.split("?")[1];
  const out = new Map<string, string>();
  if (!query) return out;
  for (const part of query.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    if (eq < 0) out.set(part, "");
    else out.set(part.slice(0, eq), part.slice(eq + 1));
  }
  return out;
}

/** URL перевода: живой URL дорожки + tlang (fmt дорожки не трогаем — игрок
 * запрашивает json3; повторный tlang заменяем). */
export function buildTranslationUrl(liveUrl: string, tlang: string): string {
  const [head, query = ""] = liveUrl.split("?");
  const kept: string[] = [];
  for (const part of query.split("&")) {
    if (part.startsWith("tlang=")) continue;
    if (part) kept.push(part);
  }
  kept.push(`tlang=${encodeURIComponent(tlang)}`);
  return `${head}?${kept.join("&")}`;
}

/** URL дорожки с fmt=json3 (duopulse-228, зеркала cue_url_json3 ядра):
 * baseUrl ANDROID-клиента подписан с fmt=srv3, у автодорожек каждый <p> там —
 * целое пословное окно; json3 + пословный разбор показывают реплику одной
 * строкой. Подпись fmt не покрывает — та же свобода, что у tlang/vtt. */
export function trackUrlJson3(raw: string): string {
  const hasFmt = /[?&]fmt=/.test(raw);
  if (!hasFmt) return raw.includes("?") ? `${raw}&fmt=json3` : `${raw}?fmt=json3`;
  return raw.replace(/([?&]fmt=)[^&]*/, `$1json3`);
}

// --- перехват timedtext (ставится до скриптов страницы) -----------------------

export interface TimedtextCapture {
  url: string;
  body: string;
  at: number;
}

export interface TimedtextCaptureSource {
  /** Снятые ответы (для диагностики/повторного использования). */
  all(): TimedtextCapture[];
  /** Ждать ответ своей дорожки: v=<videoId>&lang=<languageCode> без tlang
   (реклама отфильтровывается по v=). null — таймаут. */
  waitFor(videoId: string, languageCode: string, timeoutMs: number): Promise<TimedtextCapture | null>;
  /** Уже снятый ответ дорожки (без ожидания). */
  findFor(videoId: string, languageCode: string): TimedtextCapture | null;
  /** Уже снятый ответ перевода: v=<videoId>&lang=<baseLang>&tlang=<tlang>
   * (плеер сам показывал переведённые CC / качал дорожки очереди — duopulse
   * -175: тело бесплатно, без запроса и tlang-квоты). null — нет в буфере. */
  findTranslationFor(videoId: string, baseLang: string, tlang: string): TimedtextCapture | null;
}

const CAPTURE_LIMIT = 16;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function matchesTrack(c: TimedtextCapture, videoId: string, languageCode: string): boolean {
  if (!c.body) return false; // пустое тело (диагностика: нет PO-токена) не годится
  const p = paramsOf(c.url);
  return p.get("v") === videoId && p.get("lang") === languageCode && !p.has("tlang");
}

/** Перевод в буфере: точные v/lang/tlang (переводы чужих видео и базовые
 * ответы с тем же lang — мимо). */
function matchesTranslation(
  c: TimedtextCapture,
  videoId: string,
  baseLang: string,
  tlang: string,
): boolean {
  if (!c.body) return false;
  const p = paramsOf(c.url);
  // duopulse-296: база набора может нести региональный код («en-US» — ручная
  // дорожка по duopulse-288), а плеер качает свои переведённые CC с базовым
  // («lang=en») — бесплатные тела буфера матчатся в оба направления.
  return (
    p.get("v") === videoId &&
    p.get("tlang") === tlang &&
    (p.get("lang") === baseLang || p.get("lang") === primaryLang(baseLang))
  );
}

/** Подмена fetch/XHR страницы: тела timedtext-ответов — в кольцевой буфер.
 * Оригинальные вызовы не меняются (clone/readystatechange только читают);
 * идемпотентна (повторная установка возвращает действующий источник). */
export function installTimedtextCapture(win: PageWindow): TimedtextCaptureSource {
  const marked = win as { __duopulseTimedtextSource?: TimedtextCaptureSource };
  if (marked.__duopulseTimedtextSource) return marked.__duopulseTimedtextSource;
  const buffer: TimedtextCapture[] = [];
  const note = (url: string, body: string): void => {
    // Пустые тела тоже пишем (len 0): диагностика «запрос был, тела нет» —
    // матчинг дорожек их отбрасывает (matchesTrack требует тело).
    if (!url.includes("timedtext")) return;
    buffer.push({ url, body, at: Date.now() });
    if (buffer.length > CAPTURE_LIMIT) buffer.shift();
  };
  const originalFetch = win.fetch.bind(win);
  win.fetch = ((input: RequestInfo | URL | string, init?: RequestInit) => {
    const url = typeof input === "string" ? input : String((input as Request).url ?? input);
    const p = originalFetch(input as RequestInfo, init);
    if (url.includes("timedtext")) {
      void p
        .then((r) => r.clone().text().then((b) => note(url, b)))
        .catch(() => undefined);
    }
    return p;
  }) as typeof fetch;
  const XHR = win.XMLHttpRequest;
  if (XHR) {
    const open = XHR.prototype.open;
    const send = XHR.prototype.send;
    XHR.prototype.open = function (this: XMLHttpRequest & { __dpUrl?: string }, ...args: unknown[]) {
      this.__dpUrl = String(args[1] ?? "");
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (open as any).apply(this, args as never);
    };
    XHR.prototype.send = function (this: XMLHttpRequest & { __dpUrl?: string }, ...args: unknown[]) {
      if (this.__dpUrl?.includes("timedtext")) {
        this.addEventListener("load", () => {
          try {
            note(this.__dpUrl ?? "", this.responseText);
          } catch {
            /* доступ к телу закрыт — пропускаем */
          }
        });
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (send as any).apply(this, args as never);
    };
  }
  const source: TimedtextCaptureSource = {
    all: () => buffer.slice(),
    findFor: (videoId, languageCode) => buffer.find((c) => matchesTrack(c, videoId, languageCode)) ?? null,
    findTranslationFor: (videoId, baseLang, tlang) =>
      buffer.find((c) => matchesTranslation(c, videoId, baseLang, tlang)) ?? null,
    async waitFor(videoId, languageCode, timeoutMs) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const hit = this.findFor(videoId, languageCode);
        if (hit) return hit;
        if (Date.now() >= deadline) return null;
        await sleep(200);
      }
    },
  };
  marked.__duopulseTimedtextSource = source;
  return source;
}

// --- транспорт: программирование плеера ---------------------------------------

/** Минимальный window (структурная типизация — тестируется без DOM). */
export interface PageWindow {
  location: { href: string };
  document: {
    getElementById(id: string): unknown;
    documentElement?: { lang?: unknown };
    /** document.hidden — скрытая вкладка (Core спрятал webview). */
    hidden?: boolean;
  };
  fetch: typeof fetch;
  XMLHttpRequest?: {
    prototype: {
      open: (...args: unknown[]) => unknown;
      send: (...args: unknown[]) => unknown;
    };
  };
}

/** Минимальный <video> для транспорта: достаточно знать, стоит ли на паузе
 * (запускать видео ради добычи дорожек транспорт не вправе — duopulse-195). */
export interface VideoForPlayer {
  paused: boolean;
}

/** movie_player (страницы watch): публичные внутренности плеера YouTube. */
export interface PlayerElement {
  getPlayerResponse?(): unknown;
  getPlayerState?(): number;
  loadModule?(name: string): void;
  unloadModule?(name: string): void;
  setOption?(module: string, option: string, value: unknown): void;
  getOption?(module: string, option: string): unknown;
  classList?: { contains(cls: string): boolean };
}

/** Найти плеер YouTube в документе. Кандидаты: #shorts-player (страницы
 * Shorts) и #movie_player (watch). На странице Shorts в DOM живут ОБА:
 * видимый shorts-player и скрытый (0×0, [hidden]) movie_player, чей
 * getPlayerResponse — пустая заглушка без videoDetails/captions; слепой
 * приоритет movie_player оставлял адаптер без дорожек — субтитры на Shorts
 * не включались ни сами, ни вручную (duopulse-220). Несколько кандидатов:
 * предпочтение — ответу, чей videoDetails.videoId совпадает с id из URL;
 * если такого нет (SPA-переход/инициализация), пустая заглушка (без
 * videoId) лучше чужого устаревшего ответа — список дождётся свежего,
 * а не залипнет на прошлом видео. */
export function findPlayerElement(
  doc: { getElementById(id: string): unknown },
  expectedVideoId?: string | null,
): PlayerElement | null {
  const candidates: PlayerElement[] = [];
  for (const id of ["shorts-player", "movie_player"]) {
    const el = doc.getElementById(id) as PlayerElement | null;
    if (el && !candidates.includes(el) && typeof el.getPlayerResponse === "function") {
      candidates.push(el);
    }
  }
  if (candidates.length <= 1) return candidates[0] ?? null;
  const responseOf = (el: PlayerElement): unknown => {
    try {
      return el.getPlayerResponse!();
    } catch {
      return null;
    }
  };
  if (expectedVideoId) {
    const match = candidates.find((el) => videoIdOfResponse(responseOf(el)) === expectedVideoId);
    if (match) return match;
  }
  return candidates.find((el) => videoIdOfResponse(responseOf(el)) === null) ?? candidates[0];
}

export interface YouTubeTransport {
  readonly usedPath: string;
  begin(): Promise<boolean>;
  loadBaseTrack(videoId: string, languageCode: string): Promise<{ url: string; body: string } | null>;
  end(): Promise<void>;
}

/** Добыча через плеер: loadModule(captions) + setOption(track) → плеер сам
 * запрашивает timedtext (со своим pot), хук отдаёт тело. begin/end восстанав-
 * ливают состояние плеера (модуль captions). Видео НЕ запускается (duopulse-
 * 195: принудительный muted-старт паузы самовольно включал видео — пользователь
 * не просил; дорожки грузятся, когда воспроизведение реально идёт — повторную
 * попытку на событие play поднимает duopulse-content). */
export class PlayerApiTransport implements YouTubeTransport {
  readonly usedPath = "player-api+capture";
  private readonly win: PageWindow;
  private readonly getVideo: () => VideoForPlayer | null;
  private readonly capture: TimedtextCaptureSource;
  private wasTrack: unknown = null;

  constructor(opts: { win: PageWindow; getVideo: () => VideoForPlayer | null; capture: TimedtextCaptureSource }) {
    this.win = opts.win;
    this.getVideo = opts.getVideo;
    this.capture = opts.capture;
  }

  private player(): PlayerElement | null {
    // Shorts: программировать нужно shorts-player (duopulse-220, см.
    // findPlayerElement — скрытый movie_player-заглушка на Shorts пуст).
    return findPlayerElement(this.win.document, videoIdFromHref(this.win.location.href));
  }

  /** Скрытый документ (Core спрятал webview неактивной вкладки): ленивая
   * загрузка дорожек у стоящего на паузе видео там невозможна (а беззвучное
   * фоновое видео ещё и ставится на паузу media-watch) — честный отказ без
   * минутных ожиданий и суеты play/pause (duopulse-195). */
  private hidden(): boolean {
    return this.win.document.hidden === true;
  }

  async begin(): Promise<boolean> {
    const el = this.player();
    if (!el) return false;
    // Стоящее на паузе видео транспорт не трогает вовсе (duopulse-195):
    // YouTube-плеер сам запускает воспроизведение от программирования на
    // паузе — живой бисект показал, что даже один loadModule("captions")
    // играет паузу. Программировать плеер можно только у играющего видео;
    // повторную попытку поднимает событие play (duopulse-content), скрытая
    // вкладка с паузой — тем более отказ без ожиданий.
    const v = this.getVideo();
    if (v?.paused) return false;
    try {
      el.loadModule?.("captions");
    } catch {
      /* модуль мог быть уже загружен */
    }
    // Две причины «плеер не отдал дорожку» (e2e-телеметрия): преролл — команды
    // captions уходят рекламному плееру (его timedtext фильтруется по v=);
    // незапущенный плеер (буферизация/-1) — дорожки лениво грузятся только у
    // играющего. Ждём конца рекламы, затем фактического воспроизведения;
    // по таймауту пробуем программировать всё равно (ретрай в loadBaseTrack).
    await this.waitForContent(el, 45_000);
    if (this.getVideo()?.paused) return false; // поставили на паузу, пока ждали
    try {
      this.wasTrack = el.getOption?.("captions", "track") ?? null;
    } catch {
      this.wasTrack = null;
    }
    await this.waitForPlaying(el, 15_000);
    return true;
  }

  /** Кадр рекламы закончился (класс ad-showing с movie_player снят). */
  private async waitForContent(el: PlayerElement, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (el.classList?.contains("ad-showing") && Date.now() < deadline) {
      await sleep(500);
    }
  }

  /** Плеер фактически играет (getPlayerState() === 1): в буферизации (3) и
   * до старта (-1) ленивая загрузка дорожек не срабатывает. Скрытая вкладка
   * со стоящим видео — быстрый выход: реклама/старт в ней не играют (duopulse-195). */
  private async waitForPlaying(el: PlayerElement, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (el.getPlayerState?.() === 1) return;
      if (this.hidden() && this.getVideo()?.paused) return;
      await sleep(400);
    }
  }

  async loadBaseTrack(videoId: string, languageCode: string): Promise<{ url: string; body: string } | null> {
    const el = this.player();
    if (!el || !el.setOption) return null;
    const existing = this.capture.findFor(videoId, languageCode);
    if (existing) return existing;
    // Три попытки; перед каждой — дождаться программируемого состояния:
    // преролл может начаться ВНУТРИ цикла (гонка «чистая телеметрия → реклама
    // при загрузке»). Пустое тело ответа (200/0 Б — у страницы ещё нет
    // PO-токена, BotGuard решается в фоне) плеер сам не ретраит, а повторный
    // setOption той же дорожки — ноун-оп: между попытками перезапускаем
    // captions-модуль и даём странице время на токен.
    for (let attempt = 0; attempt < 3; attempt++) {
      // Пауза (поставили, пока шла загрузка): плеер не программируем —
      // YouTube играет паузу от setOption (duopulse-195, см. begin).
      if (this.getVideo()?.paused) return null;
      await this.waitForContent(el, 45_000);
      await this.waitForPlaying(el, 15_000);
      if (attempt > 0) {
        try {
          el.unloadModule?.("captions");
          el.loadModule?.("captions");
        } catch {
          /* перезапуск модуля — best-effort */
        }
        await sleep(attempt * 3000);
      }
      try {
        el.setOption("captions", "track", { languageCode });
      } catch {
        return null;
      }
      const hit = await this.capture.waitFor(videoId, languageCode, attempt < 2 ? 8_000 : 12_000);
      if (hit) return { url: hit.url, body: hit.body };
    }
    return null;
  }

  async end(): Promise<void> {
    const el = this.player();
    if (el) {
      try {
        if (this.wasTrack && typeof this.wasTrack === "object") {
          el.setOption?.("captions", "track", this.wasTrack);
        } else {
          el.unloadModule?.("captions");
        }
      } catch {
        /* восстановление best-effort */
      }
    }
  }
}

// --- адаптер -------------------------------------------------------------------

export interface YouTubeAdapterOptions {
  win: PageWindow;
  getVideo?: () => VideoForPlayer | null;
  /** Транспорт добычи (тесты подменяют); по умолччанию — PlayerApiTransport. */
  transport?: YouTubeTransport;
  /** Буфер перехвата (installTimedtextCapture); для транспорта по умолчанию. */
  capture?: TimedtextCaptureSource;
  /** Ожидание player-ответа при listTracks, мс (SPA-навигация). */
  listTimeoutMs?: number;
  /** Фолбэк ядра (duopulse-228): секции player-ответа innertube для видео,
   *  чей страницевой ответ без captions. null — ядра/ответа нет. */
  corePlayerFallback?: (videoId: string) => Promise<unknown | null>;
  /** Перевод пачки cue-текстов бесплатным gtx в ядре (duopulse-228) —
   *  переводы фолбэк-дорожек (tlang подписью baseUrl не покрыт).
   *  null — ответа нет; throw — отказ сети/квоты. */
  gtxTranslate?: (texts: string[], from: string, to: string) => Promise<string[]>;
}

const LIST_POLL_MS = 300;

export class YouTubeAdapter implements Adapter {
  readonly id = "youtube" as const;
  readonly version = YOUTUBE_ADAPTER_VERSION;
  readonly paths = YOUTUBE_PATHS;
  private readonly opts: YouTubeAdapterOptions;
  private lastList: AdapterTrackList | null = null;
  /** baseUrl дорожек фолбэк-ответа по id (duopulse-228): прямая загрузка тел
   *  без программирования плеера. Живёт вместе с lastList — страничный список
   *  его очищает, фолбэк-список наполняет. */
  private fallbackUrls = new Map<string, string>();

  constructor(opts: YouTubeAdapterOptions) {
    this.opts = opts;
  }

  matches(href: string): boolean {
    return videoKeyFor(href, undefined).startsWith("yt:");
  }

  /** Аудио-поток для ASR (карточка duopulse-060): audio-only формат
   *  player-ответа (streamingData.adaptiveFormats). Предпочтение m4a/AAC
   *  (декодер Core — symphonia, opus не умеет), из них — максимальный битрейт
   *  с прямым url; URL зашифрованы (signatureCipher) или отсутствуют — null
   *  (Core их не добудет, панель предложит ручной путь). Язык — оригинал
   *  аудио (originalLangsOf), иначе пусто (whisper определит сам). */
  audioSource(): { url: string; lang: string } | null {
    const found = this.playerResponse();
    if (!found) return null;
    const formats = (found.response as { streamingData?: { adaptiveFormats?: unknown } })
      ?.streamingData?.adaptiveFormats;
    if (!Array.isArray(formats)) return null;
    interface AudioFormat {
      mimeType?: unknown;
      url?: unknown;
      bitrate?: unknown;
    }
    const audios = formats.filter((f): f is AudioFormat => {
      if (!f || typeof f !== "object") return false;
      const mime = (f as AudioFormat).mimeType;
      const url = (f as AudioFormat).url;
      return (
        typeof mime === "string" &&
        mime.startsWith("audio/") &&
        typeof url === "string" &&
        url.length > 0
      );
    });
    if (audios.length === 0) return null;
    const score = (f: AudioFormat): number =>
      (typeof f.mimeType === "string" && f.mimeType.startsWith("audio/mp4") ? 1_000_000_000 : 0) +
      (typeof f.bitrate === "number" ? f.bitrate : 0);
    const best = audios.reduce((a, b) => (score(b) > score(a) ? b : a));
    const langs = originalLangsOf(found.response, this.uiLang());
    return { url: best.url as string, lang: langs.values().next().value ?? "" };
  }

  /** Язык UI страницы YouTube (<html lang>) — база рекомендации
   * defaultCaptionTrackIndex (duopulse-184, п.4 originalLangsOf): страница
   * без атрибута/нечитаемая → undefined, правило не применяется. */
  private uiLang(): string | undefined {
    const lang = this.opts.win.document.documentElement?.lang;
    return typeof lang === "string" && lang ? lang : undefined;
  }

  private playerResponse(): { response: unknown; path: string } | null {
    const el = findPlayerElement(
      this.opts.win.document,
      videoIdFromHref(this.opts.win.location.href),
    );
    if (el) {
      try {
        const response = el.getPlayerResponse?.();
        if (response && typeof response === "object") return { response, path: "player-api" };
      } catch {
        /* плеер недоступен — следующий путь */
      }
    }
    const initial = (this.opts.win as { ytInitialPlayerResponse?: unknown }).ytInitialPlayerResponse;
    if (initial && typeof initial === "object") return { response: initial, path: "initial" };
    return null;
  }

  async listTracks(): Promise<AdapterTrackList | null> {
    const expectedId = videoIdFromHref(this.opts.win.location.href);
    const deadline = Date.now() + (this.opts.listTimeoutMs ?? 6_000);
    let stale: { list: AdapterTrackList; path: string } | null = null;
    // duopulse-228: фолбэк ядром пробуем ОДИН раз за список — только когда
    // страницевой ответ этого видео жив (videoId совпал: не Shorts-заглушка,
    // не чужой SPA-ответ), а секции captions в нём нет.
    let fallbackDone = false;
    for (;;) {
      const found = this.playerResponse();
      if (found) {
        const raw = extractCaptionList(found.response);
        if (raw) {
          const list = this.buildList(raw, found.path, found.response);
          const responseId = videoIdOfResponse(found.response);
          if (!expectedId || responseId === expectedId) {
            this.fallbackUrls.clear(); // страничный список — прямой путь добычи
            this.lastList = list;
            return list;
          }
          stale = { list, path: found.path }; // ответ прошлого видео (SPA) — ждём свежий
        } else if (
          expectedId &&
          videoIdOfResponse(found.response) === expectedId &&
          this.opts.corePlayerFallback &&
          !fallbackDone
        ) {
          fallbackDone = true;
          const list = await this.coreFallbackList(expectedId);
          if (list) {
            this.lastList = list;
            return list;
          }
        }
      }
      if (Date.now() >= deadline) break;
      await sleep(LIST_POLL_MS);
    }
    if (stale) {
      stale.list.warnings.push(`player-ответ видео ${expectedId ?? "?"} не дождались — список устаревшего видео`);
      this.lastList = stale.list;
      return stale.list;
    }
    // Последний resort (docs/03 §3.1): native TextTrack — у текущего плеера
    // YouTube пуст (субтитры рендерит своим DOM-слоем), путь остаётся на случай
    // изменения платформы.
    const video = this.opts.getVideo?.();
    const tracks = (video as unknown as { textTracks?: { language?: string; kind?: string; label?: string }[] } | null)
      ?.textTracks ?? [];
    const base: BaseTrackInfo[] = [];
    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      if (!t.language || (t.kind !== "captions" && t.kind !== "subtitles")) continue;
      base.push({
        id: `yt:tt:${t.language}:${i}`,
        lang: t.language,
        name: t.label ?? t.language,
        kind: "manual",
        vssId: "",
        translatable: false,
        original: false,
      });
    }
    const list: AdapterTrackList = {
      adapter: "youtube",
      version: this.version,
      usedPath: "texttrack",
      base,
      translations: [],
      warnings: base.length ? [] : ["player-ответ недоступен, native TextTrack пуст"],
    };
    this.lastList = list;
    return list;
  }

  private buildList(raw: RawCaptionList, usedPath: string, response: unknown): AdapterTrackList {
    const { base, warnings } = normalizeBaseTracks(raw, originalLangsOf(response, this.uiLang()));
    return {
      adapter: "youtube",
      version: this.version,
      usedPath,
      base,
      translations: normalizeTranslations(raw),
      warnings,
    };
  }

  /** Список дорожек фолбэком ядра (duopulse-228): секции innertube-ответа
   *  (videoDetails/audioTracks/captions — ANDROID-клиент) прогоняются тем же
   *  конвейером нормализации (originalLangsOf видит audioTracks[].original,
   *  которых web-клиент страницы не отдаёт); baseUrl дорожек запоминаются для
   *  прямой загрузки тел. Ответ без дорожек/отказ ядра — список с note для
   *  панели («у видео нет субтитров» ≠ «сессия без captions»); null — ядро не
   *  ответило (нет канала/таймаут) — вызывающий продолжает прежний путь. */
  private async coreFallbackList(videoId: string): Promise<AdapterTrackList | null> {
    type FallbackReply = { ok?: boolean; player?: unknown; error?: string } | null;
    let reply: FallbackReply = null;
    try {
      reply = (await this.opts.corePlayerFallback?.(videoId)) as FallbackReply;
    } catch {
      reply = null;
    }
    if (!reply) return null;
    if (reply.ok !== true) {
      return {
        adapter: "youtube",
        version: this.version,
        usedPath: "core-innertube",
        base: [],
        translations: [],
        warnings: [],
        note: `YouTube не отдал субтитры сессии; фолбэк не удался: ${reply.error ?? "без причины"}`,
      };
    }
    const player = reply.player;
    const raw = extractCaptionList(player);
    if (!raw) {
      // Фолбэк (свежая анонимная сессия) дорожек тоже не видит — их у видео нет.
      return {
        adapter: "youtube",
        version: this.version,
        usedPath: "core-innertube",
        base: [],
        translations: [],
        warnings: [],
        note: "У видео нет субтитров",
      };
    }
    const list = this.buildList(raw, "core-innertube", player);
    if (list.base.length === 0) {
      return { ...list, note: "У видео нет субтитров" };
    }
    this.fallbackUrls.clear();
    for (const b of list.base) if (b.baseUrl) this.fallbackUrls.set(b.id, b.baseUrl);
    return {
      ...list,
      note: "YouTube не отдал субтитры сессии — дорожки добыты фолбэком (перевод gtx)",
    };
  }

  /** Базовая дорожка по умолчанию для голого кода перевода («ru» → yt:en+ru):
   * язык оригинала (ручная прежде asr, в том числе региональный код —
   * pickOriginal, duopulse-288), иначе при неизвестном оригинале —
   * en-ручная прежде первой (duopulse-184: порядок дорожек нестабилен, без
   * сигнала en — самый вероятный язык контента), иначе первая ручная/любая. */
  private defaultBase(): BaseTrackInfo | null {
    const base = this.lastList?.base ?? [];
    return (
      pickOriginal(base) ??
      base.find((t) => t.kind === "manual" && t.lang.split("-")[0] === "en") ??
      base.find((t) => t.kind === "manual") ??
      base[0] ??
      null
    );
  }

  /** Выбранные id (из listTracks/диагностики) → дорожки к загрузке.
   * Формы: «yt:en» (база), «yt:en+ru» (перевод базы), «ru» (перевод базы
   * по умолчанию), «yt:en:asr» — конкретная asr-дорожка языка. */
  resolveIds(ids: string[]): { refs: TrackRef[]; unknown: string[] } {
    const refs: TrackRef[] = [];
    const unknown: string[] = [];
    for (const id of ids) {
      const baseInfo = this.lastList?.base.find((b) => b.id === id);
      if (baseInfo) {
        refs.push({ id: baseInfo.id, lang: baseInfo.lang, role: "original", source: "youtube", languageCode: baseInfo.lang });
        continue;
      }
      const plus = id.split("+");
      if (plus.length === 2) {
        const [baseId, tlang] = plus;
        const host = this.lastList?.base.find((b) => b.id === baseId);
        if (host) {
          refs.push({ id, lang: tlang, role: "translation", source: "youtube", baseId: host.id });
          continue;
        }
      }
      if (this.lastList?.translations.some((t) => t.lang === id)) {
        // duopulse-278: панель строки «Языки» и дефолт-набор шлют состав
        // [база, перевод] одним вызовом — голый код клеится к выбранной
        // базе ИЗ ЭТОГО ЖЕ набора (прежде всегда к defaultBase(): смена
        // оригинала не меняла источник перевода — «перевод жёстко
        // прописан» на дефолтную дорожку). Базы в наборе нет — прежний
        // фолбэк к базе по умолчанию.
        const fromThisSet = this.lastList?.base.find((b) => ids.includes(b.id)) ?? null;
        const host = fromThisSet ?? this.defaultBase();
        if (host) {
          refs.push({ id: `${host.id}+${id}`, lang: id, role: "translation", source: "youtube", baseId: host.id });
          continue;
        }
      }
      unknown.push(id);
    }
    return { refs, unknown };
  }

  private refForBaseId(baseId: string): TrackRef | null {
    const info = this.lastList?.base.find((b) => b.id === baseId);
    if (!info) return null;
    return { id: info.id, lang: info.lang, role: "original", source: "youtube", languageCode: info.lang };
  }

  async loadTracks(refs: TrackRef[], ports: LoadPorts): Promise<LoadedTracks> {
    const failures: LoadedTracks["failures"] = [];
    const parsedById = new Map<string, Track>();
    // fetch адаптера — через окно страницы (в проде обёрнут перехватом, в
    // тестах подменяется фейком)
    const fetchImpl: typeof fetch =
      ports.fetchImpl ??
      ((input, init) => this.opts.win.fetch(input as RequestInfo | URL, init));
    // duopulse-228: фолбэк-дорожки (сессия без captions) — тела качаются
    // напрямую по baseUrl фолбэк-ответа (same-origin, подпись без PO-токена),
    // переводы — gtx в ядре (tlang подписью baseUrl не покрыт). Плеер страницы
    // не программируем вовсе; страничные дорожки идут прежним путём ниже.
    const fallbackBase = (id: string | undefined): string | undefined =>
      id ? this.fallbackUrls.get(id) : undefined;
    const isFallbackRef = (r: TrackRef): boolean =>
      r.role === "original"
        ? fallbackBase(r.id) !== undefined
        : fallbackBase(r.baseId) !== undefined;
    const fallbackRefs = refs.filter(isFallbackRef);
    const pageRefs = refs.filter((r) => !isFallbackRef(r));
    const parseStore = async (
      ref: TrackRef,
      payload: string,
      announce: boolean,
    ): Promise<Track | null> => {
      try {
        const { cues } = await ports.parser.parse(payload);
        if (!cues.length) {
          if (announce) failures.push({ ref, reason: "дорожка без cue" });
          return null;
        }
        const track: Track = { id: ref.id, source: "youtube", lang: ref.lang, role: ref.role, cues };
        parsedById.set(ref.id, track);
        if (announce) ports.onTrack?.(track); // прогрессивная выдача (duopulse-175)
        return track;
      } catch (e) {
        if (announce) failures.push({ ref, reason: `разбор не удался: ${errorMessage(e)}` });
        return null;
      }
    };
    const fetchFallbackBody = async (baseUrl: string): Promise<string | null> => {
      // fmt=json3 первым (пословный показ автодорожек одной строкой), затем
      // исходный URL (ручные дорожки и srv1/srv3), пустое тело — отказ.
      for (const url of [trackUrlJson3(baseUrl), baseUrl]) {
        try {
          const res = await fetchImpl(url, {
            credentials: "omit",
            signal: AbortSignal.timeout(20_000),
          });
          if (!res.ok) continue;
          const body = await res.text();
          if (body) return body;
        } catch {
          /* пробуем следующий вариант URL */
        }
      }
      return null;
    };
    const loadFallbackBase = async (baseId: string, collect: boolean): Promise<Track | null> => {
      const ref = this.refForBaseId(baseId);
      const url = fallbackBase(baseId);
      if (!ref || !url) return null;
      const body = await fetchFallbackBody(url);
      if (body === null) {
        if (collect) failures.push({ ref, reason: "тело дорожки не получено (фолбэк)" });
        return null;
      }
      return parseStore(ref, body, collect);
    };
    const translateFallback = async (ref: TrackRef): Promise<void> => {
      const baseId = ref.baseId ?? "";
      const base = parsedById.get(baseId) ?? (await loadFallbackBase(baseId, false));
      if (!base) {
        failures.push({ ref, reason: "базовая дорожка не получена (фолбэк)" });
        return;
      }
      const gtx = this.opts.gtxTranslate;
      if (!gtx) {
        failures.push({ ref, reason: "перевод gtx недоступен" });
        return;
      }
      try {
        // duopulse-288: источник — первичный подтег (основа «en-US» → sl=en):
        // gtx ждёт базовый код языка, региональный не гарантирован.
        const cues = await translateCuesGtx(base.cues, primaryLang(base.lang), ref.lang, gtx);
        const track: Track = { id: ref.id, source: "youtube", lang: ref.lang, role: "translation", cues };
        parsedById.set(ref.id, track);
        ports.onTrack?.(track); // прогрессивная выдача (duopulse-175)
      } catch (e) {
        failures.push({ ref, reason: `gtx: ${errorMessage(e)}` });
      }
    };
    for (const ref of fallbackRefs) {
      if (ref.role === "original") await loadFallbackBase(ref.id, true);
    }
    const hiddenFallbackBases = Array.from(
      new Set(
        fallbackRefs
          .filter((r) => r.role === "translation" && r.baseId)
          .map((r) => r.baseId as string),
      ),
    ).filter((id) => !fallbackRefs.some((r) => r.role === "original" && r.id === id));
    for (const id of hiddenFallbackBases) {
      if (!parsedById.has(id)) await loadFallbackBase(id, false);
    }
    for (const ref of fallbackRefs) {
      if (ref.role === "translation") await translateFallback(ref);
    }

    const basesWanted = pageRefs.filter((r) => r.role === "original");
    const translations = pageRefs.filter((r) => r.role === "translation");

    const transport =
      this.opts.transport ??
      new PlayerApiTransport({
        win: this.opts.win,
        getVideo: () => this.opts.getVideo?.() ?? null,
        capture: this.opts.capture ?? installTimedtextCapture(this.opts.win),
      });
    // Буфер перехвата и для переводов (duopulse-175): тело, скачанное самим
    // плеером, переиспользуем без запроса. Идемпотентная установка — тот же
    // источник, что у транспорта.
    const capture = this.opts.capture ?? installTimedtextCapture(this.opts.win);
    const videoId = videoIdFromHref(this.opts.win.location.href) ?? "";
    const liveUrls = new Map<string, string>();
    // cue скрыто снятых баз (duopulse-296): топливо gtx-фолбэка переводов,
    // чья база в набор не входит.
    const hiddenCues = new Map<string, Cue[]>();

    const parseInto = async (ref: TrackRef, payload: string): Promise<void> => {
      try {
        const { cues } = await ports.parser.parse(payload);
        if (!cues.length) {
          failures.push({ ref, reason: "дорожка без cue" });
          return;
        }
        const track: Track = { id: ref.id, source: "youtube", lang: ref.lang, role: ref.role, cues };
        parsedById.set(ref.id, track);
        ports.onTrack?.(track); // прогрессивная выдача (duopulse-175)
      } catch (e) {
        failures.push({ ref, reason: `разбор не удался: ${errorMessage(e)}` });
      }
    };

    // Транспорт плеера страницы нужен только страничным дорожкам; чистый
    // фолбэк-набор (сессия без captions) плеер не программирует вовсе.
    let began = false;
    if (pageRefs.length > 0) {
      try {
        began = await transport.begin();
      } catch {
        began = false;
      }
    }
    // Переводы, покрытые буфером перехвата (duopulse-175) — применяются
    // первыми и выпадают из fetch-фазы ниже.
    const fetchedByCache = new Set<string>();
    if (began) {
      // Переводы из буфера перехвата — ПЕРВЫМИ (duopulse-175): плеер сам
      // качает переведённые CC зрителя и дорожки видео очереди mix-плейлиста;
      // готовое тело бесплатно (без tlang-квоты) и не требует ни своей базы,
      // ни её живой URL — применяется до всех загрузок transports.
      await Promise.all(
        translations.map(async (ref) => {
          const baseLang = ref.baseId
            ? this.lastList?.base.find((b) => b.id === ref.baseId)?.lang
            : undefined;
          const cached = baseLang ? capture.findTranslationFor(videoId, baseLang, ref.lang) : null;
          if (cached) {
            fetchedByCache.add(ref.id);
            await parseInto(ref, cached.body);
          }
        }),
      );
      // Переводу без кэша нужна живая URL его базы: скрыто снимаем и те базы,
      // которых нет в наборе (их cue в набор не попадают).
      const hiddenBaseIds = Array.from(
        new Set(
          translations
            .filter((t) => !fetchedByCache.has(t.id))
            .map((t) => t.baseId)
            .filter((id): id is string => !!id),
        ),
      ).filter((id) => !basesWanted.some((b) => b.id === id));
      const loadBase = async (ref: TrackRef, collect: boolean): Promise<void> => {
        const cap = await transport.loadBaseTrack(videoId, ref.languageCode ?? ref.lang);
        if (!cap) {
          failures.push({ ref, reason: "плеер не отдал дорожку (таймаут)" });
          return;
        }
        liveUrls.set(ref.id, cap.url);
        if (collect) await parseInto(ref, cap.body);
        else {
          // cue скрытой базы — топливо gtx-фолбэка перевода (duopulse-296);
          // в набор база не идёт, onTrack не зовётся.
          try {
            const { cues } = await ports.parser.parse(cap.body);
            if (cues.length) hiddenCues.set(ref.id, cues);
          } catch {
            /* тело скрытой базы не разобрано — фолбэк без него */
          }
        }
      };
      for (const ref of basesWanted) await loadBase(ref, true);
      for (const id of hiddenBaseIds) {
        const ref = this.refForBaseId(id);
        if (ref) await loadBase(ref, false);
      }
      await transport.end();
    } else {
      for (const ref of pageRefs) failures.push({ ref, reason: "плеер страницы недоступен" });
    }

    // Переводы, не покрытые буфером: параллельный fetch поверх живых URL
    // (подпись не покрывает tlang). 429/5xx — платформа рейт-лимитит: максимум
    // 2 попытки с короткой паузой (длинные повторы — лестницей enableSubs, а
    // не здесь: пока перевод ретраится, оригинал уже показан прогрессивно).
    // Таймаут на попытку (duopulse-092): зависший запрос не резолвился
    // никогда — честный отказ.
    const TRANSLATION_TIMEOUT_MS = 20_000;
    const fetchTranslation = async (url: string): Promise<{ ok: boolean; status: number; body: string }> => {
      let res: Awaited<ReturnType<typeof fetchImpl>> | null = null;
      for (let i = 0; i < 2; i++) {
        res = await fetchImpl(url, {
          credentials: "include",
          signal: AbortSignal.timeout(TRANSLATION_TIMEOUT_MS),
        });
        if (res.status !== 429 && res.status < 500) break;
        if (i < 1) await sleep(2_500); // пауза только между попытками
      }
      const body = res ? await res.text().catch(() => "") : "";
      return { ok: res?.ok ?? false, status: res?.status ?? 0, body };
    };
    if (began) {
      await Promise.all(
        translations
          .filter((ref) => !fetchedByCache.has(ref.id))
          .map(async (ref) => {
            const live = ref.baseId ? liveUrls.get(ref.baseId) : undefined;
            if (!live) {
              failures.push({ ref, reason: "базовая дорожка не получена" });
              return;
            }
            try {
              const res = await fetchTranslation(buildTranslationUrl(live, ref.lang));
              if (!res.ok) {
                failures.push({ ref, reason: `HTTP ${res.status}` });
                return;
              }
              if (!res.body) {
              failures.push({ ref, reason: "пустой ответ перевода" });
              return;
            }
            await parseInto(ref, res.body);
          } catch (e) {
            failures.push({ ref, reason: errorMessage(e) });
          }
        }),
      );
    }
    // duopulse-296: tlang-перевод не вытянул (квота 429/200-пустышка без cue —
    // на ручной базе с региональным кодом «en-US» стабильно; жалоба Артёма:
    // «не удалось подключить дорожку ru она без cue») — догоняем переводом cue
    // базы бесплатным gtx в ядре (тот же конвейер, что фолбэк-режим duopulse-
    // 228 и мобильная ветка). Оригинал уже показан прогрессивно; отказ gtx
    // оставляет прежний failure с причиной tlang.
    const gtx = this.opts.gtxTranslate;
    if (gtx) {
      for (const ref of translations) {
        if (parsedById.has(ref.id)) continue;
        const baseId = ref.baseId ?? "";
        const base = parsedById.get(baseId);
        // cue базы: явной из набора, иначе тихо снятой скрытой (duopulse-296)
        const baseCues = base?.cues ?? hiddenCues.get(baseId);
        const baseLang =
          base?.lang ?? this.lastList?.base.find((b) => b.id === baseId)?.lang;
        if (!baseCues || !baseLang) continue; // без cue базы переводить нечего
        try {
          const cues = await translateCuesGtx(baseCues, primaryLang(baseLang), ref.lang, gtx);
          const track: Track = { id: ref.id, source: "youtube", lang: ref.lang, role: "translation", cues };
          parsedById.set(ref.id, track);
          ports.onTrack?.(track); // прогрессивная выдача (duopulse-175)
        } catch {
          /* отказ gtx — failure перевода остаётся */
        }
      }
      for (let i = failures.length - 1; i >= 0; i--) {
        if (parsedById.has(failures[i].ref.id)) failures.splice(i, 1);
      }
    }
    const tracks = refs.map((r) => parsedById.get(r.id)).filter((t): t is Track => !!t);
    const usedPath = began
      ? transport.usedPath
      : pageRefs.length > 0
        ? "недоступен"
        : "core-innertube+direct";
    return { tracks, failures, usedPath };
  }
}

/** Перевод cue-таблицы gtx в ядре (duopulse-228): пачки ~1,2 КБ и ≤ 50 строк
 *  (лимит пачки ядра — 60), переносы внутри cue → пробел (пачки соединяют
 *  строки \n), вежливая пауза между пачками (у gtx рейт-лимит). Временные
 *  метки и порядок базы сохраняются; пустой перевод строки оставляет оригинал. */
export async function translateCuesGtx(
  cues: readonly Cue[],
  from: string,
  to: string,
  gtx: (texts: string[], from: string, to: string) => Promise<string[]>,
): Promise<Cue[]> {
  const texts = cues.map((c) => c.text.replace(/\n+/g, " ").trim());
  const batches: Array<{ from: number; to: number }> = [];
  let start = 0;
  for (let i = 0; i < texts.length; i++) {
    const size = texts.slice(start, i + 1).reduce((n, t) => n + t.length + 1, 0);
    if ((size > 1200 || i - start >= 50) && i > start) {
      batches.push({ from: start, to: i });
      start = i;
    }
  }
  if (start < texts.length) batches.push({ from: start, to: texts.length });
  const out = new Array<string>(texts.length);
  for (let b = 0; b < batches.length; b++) {
    const { from: f, to: t } = batches[b];
    const lines = await gtx(texts.slice(f, t), from, to);
    if (!Array.isArray(lines) || lines.length !== t - f) {
      throw new Error("перевод вернул не все строки");
    }
    for (let i = 0; i < lines.length; i++) out[f + i] = lines[i];
    if (b < batches.length - 1) await sleep(400);
  }
  return cues.map((c, i) => ({ ...c, text: out[i] || c.text }));
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

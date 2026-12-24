// DuoPulse — выгрузка дорожки субтитров в файл (карточка duopulse-118).
// Панель загрузки (download.begin subs) → Core эвалит в активную вкладку
// document-событие duopulse-download-subs {detail:{reqId,trackId}} — здесь
// дорожка выбранного языка загружается ТЕМ ЖЕ путём, что и для показа плашки
// (адаптер YouTube: PO-токен плеера + перехват timedtext; набор показа
// НЕ трогается — loadTracks без applySet), cues уходят WebMessage'ом
// «download-subs» обратно в Core, который соберёт .srt.
// Формы trackId — как у выбора набора: «yt:en» (база), «yt:en+ru» (перевод
// базы), «ru» (перевод базы по умолчанию), «yt:en:asr» (конкретная asr).
import type { YouTubeAdapter } from "./adapters/youtube";
import type { AdapterTrackList, SubtitlesParser, TrackRef } from "./adapters/types";
import { collectPageMedia, type PageMediaInfo } from "./page-media";
import type { Track } from "./types";
import type { SubtitleStyle } from "./overlay/style";
import { effectiveScalePct, plateFontHeightPct } from "./overlay/style";
import type { PlateMetrics } from "./overlay/overlay";

/** Геометрия живой плашки для вшивания (duopulse-327): кегль плашки в %
 *  высоты бокса видео (ручной масштаб — с множителем Shorts, без
 *  преходящего авто-подгона) и пропорции самого кадра. */
export interface SubsDownloadPlate {
  fontHeightPct: number;
  /** videoWidth/videoHeight медиа; null — неизвестны (ещё не готовы). */
  aspect: number | null;
  narrow: boolean;
}

/** Минимальный транспорт WebMessage (content/messaging). */
export interface SubsDownloadPorts {
  /** Отправить сообщение в Core (main.rs install_content_messaging). */
  post(message: Record<string, unknown>): void;
}

export interface SubsDownloadDeps {
  adapter: Pick<YouTubeAdapter, "resolveIds" | "loadTracks">;
  /** Свежий список дорожек (null — ещё не получен/не YouTube). */
  getTrackList(): AdapterTrackList | null;
  /** Разбор тел дорожек — тот же Core-парсер, что у показа. */
  parser: SubtitlesParser;
  /** Заголовок документа для имени файла. */
  title(): string;
  /** Дорожки ЖИВОГО набора плашки (вшивание в видео, duopulse-289):
   *  оригинал + перевод как видит их движок показа. */
  getDuoTracks(): Track[];
  /** Сдвиг показа пользователя, мс (вшить с тем же сдвигом, что плашка). */
  getOffsetMs(): number;
  /** Настройки отображения ЖИВОЙ плашки (duopulse-316: вшитые субтитры —
   *  тот же вид, что при просмотре: рамка/цвета/позиция/масштаб). */
  getStyle(): SubtitleStyle;
  /** Геометрия живой плашки (duopulse-327: вшитый кегль — тот же, что при
   *  просмотре; null — плашку не позиционировали, Core — прежняя формула). */
  getPlateMetrics(): PlateMetrics | null;
}

/** Ответ в Core (duopulse:download-subs). */
export interface SubsDownloadReply {
  duopulse: "download-subs";
  reqId: number;
  ok: boolean;
  error?: string;
  lang?: string;
  name?: string;
  title?: string;
  cues?: { startMs: number; endMs: number; text: string }[];
  /** Ответ набора плашки (duoSet): дорожки живого набора со сдвигом показа. */
  duo?: { role: "original" | "translation"; cues: { startMs: number; endMs: number; text: string }[]; topStarts: number[] }[];
  offsetMs?: number;
  /** Настройки отображения плашки (duopulse-316): вид вшитых субтитров —
   *  как при просмотре (рамка, цвета строк, позиция, отступ, масштаб). */
  style?: SubtitleStyle;
  /** Кегль и пропорции живой плашки (duopulse-327): вшитые строки — та же
   *  доля высоты кадра, что при просмотре; канва .ass — пропорции кадра. */
  plate?: SubsDownloadPlate;
  /** Медиа страницы для прямого пути (duopulse-297): запрос {reqId, media: true}. */
  media?: PageMediaInfo;
}

const FAILURE_TEXT = "язык недоступен (список сменился?)";

/** Снимок геометрии плашки для вшивания (duopulse-327) или null — бокс
 *  видео неизвестен (плашка не позиционирована: свёрнутое окно, скрытая
 *  вкладка): Core остаётся на прежней формуле кегля (5% канвы). */
export function plateReply(m: PlateMetrics | null, style: SubtitleStyle): SubsDownloadPlate | undefined {
  if (!m) return undefined;
  const fontHeightPct = plateFontHeightPct(m.boxW, m.boxH, effectiveScalePct(style, m.narrow));
  if (fontHeightPct === undefined) return undefined;
  return {
    fontHeightPct,
    aspect: m.videoW > 0 && m.videoH > 0 ? m.videoW / m.videoH : null,
    narrow: m.narrow,
  };
}

/** Снимок набора ЖИВОЙ плашки для вшивания в видео (duopulse-289): дорожки
 *  движка показа — оригинал + перевод как видит их страница, со сдвигом
 *  пользователя и верхними репликами. Плашка пуста — честная ошибка
 *  «включите субтитры» (вшить нечего). */
export function duoSetReply(deps: SubsDownloadDeps, reqId: number): SubsDownloadReply {
  const base = { duopulse: "download-subs" as const, reqId };
  const tracks = deps.getDuoTracks().filter((t) => t.cues.length > 0);
  if (tracks.length === 0) {
    return {
      ...base,
      ok: false,
      error: "на плашке нет дорожек — включите субтитры на странице и повторите",
    };
  }
  const style = deps.getStyle();
  return {
    ...base,
    ok: true,
    duo: tracks.map((t) => ({
      role: t.role,
      cues: t.cues.map((c) => ({ startMs: c.startMs, endMs: c.endMs, text: c.text })),
      topStarts: t.topStarts ?? [],
    })),
    offsetMs: deps.getOffsetMs(),
    // duopulse-316: вшивание повторяет вид просмотра — стиль живой плашки
    style,
    // duopulse-327: кегль — та же доля высоты кадра, что при просмотре
    plate: plateReply(deps.getPlateMetrics(), style),
  };
}

/** Загрузить дорожку по trackId и вернуть ответ для Core (без отправки). */
export async function subsDownloadReply(
  deps: SubsDownloadDeps,
  reqId: number,
  trackId: string,
): Promise<SubsDownloadReply> {
  const base = {
    duopulse: "download-subs" as const,
    reqId,
  };
  if (!trackId) {
    return { ...base, ok: false, error: "язык не выбран" };
  }
  const list = deps.getTrackList();
  if (!list) {
    return { ...base, ok: false, error: "список дорожек ещё не получен (видео сменилось?)" };
  }
  const resolved = deps.adapter.resolveIds([trackId]);
  if (resolved.refs.length === 0) {
    return { ...base, ok: false, error: FAILURE_TEXT };
  }
  let loaded: { tracks: Track[]; failures: { ref: TrackRef; reason: string }[] };
  try {
    loaded = await deps.adapter.loadTracks(resolved.refs, { parser: deps.parser });
  } catch (e) {
    return { ...base, ok: false, error: `загрузка дорожки: ${e instanceof Error ? e.message : String(e)}` };
  }
  const track = loaded.tracks[0];
  if (!track) {
    return {
      ...base,
      ok: false,
      error: loaded.failures[0]?.reason ?? "дорожка не загрузилась",
    };
  }
  return {
    ...base,
    ok: true,
    lang: track.lang,
    title: deps.title().replace(/\s*-\s*YouTube\s*$/i, ""),
    cues: track.cues.map((c) => ({ startMs: c.startMs, endMs: c.endMs, text: c.text })),
  };
}

/** Установить слушатель duopulse-download-subs (идемпотентен). Detail — либо
 *  {reqId, trackId} (выгрузка дорожки), либо {reqId, duoSet: true} — снимок
 *  живого набора плашки для вшивания (duopulse-289); {reqId, media: true} —
 *  медиа страницы для прямого скачивания (duopulse-297), совмещается с duoSet
 *  одним запросом задания. */
export function installSubsDownload(
  doc: Document,
  ports: SubsDownloadPorts,
  deps: SubsDownloadDeps,
): void {
  doc.addEventListener("duopulse-download-subs", (e) => {
    const detail = (e as CustomEvent<{ reqId?: unknown; trackId?: unknown; duoSet?: unknown; media?: unknown }>)
      .detail;
    const reqId = typeof detail?.reqId === "number" ? detail.reqId : 0;
    if (!reqId) return;
    const wantMedia = detail?.media === true;
    const reply: SubsDownloadReply | Promise<SubsDownloadReply> =
      detail?.duoSet === true
        ? duoSetReply(deps, reqId)
        : wantMedia
          ? { duopulse: "download-subs", reqId, ok: true }
          : subsDownloadReply(deps, reqId, typeof detail?.trackId === "string" ? detail.trackId : "");
    void Promise.resolve(reply).then((r) => {
      // медиа читаем в момент ответа: подписи URL короткоживущие
      if (wantMedia) r.media = collectPageMedia(doc, deps.title());
      ports.post(r as unknown as Record<string, unknown>);
    });
  });
}

// Движок показа субтитров (задача 3.2, docs/03 §4). Часы — только
// video.currentTime (единственный источник правды: смена качества/скорости
// не рассинхронизируют показ, собственного таймера нет). Подписки — timeupdate
// (непрерывное воспроизведение, ~4 Гц) и seeked (скачок по таймлайну);
// покадровая точность — requestVideoFrameCallback, если доступен (задача 3.5,
// docs/03 §4 п.1: кадр отрисован — время пересчитано в том же тике).
//
// Скачок отличается от непрерывного показа (docs/03 §4): cue, в котором при
// скачке осталось < 150 мс показа, не показывается («пропущенные» реплики
// не мигают); при непрерывном показе реплика висит до конца (активный cue
// не срывается).
//
// duopulse-281 — «липкие» фразовые реплики (пожелание хозяина: «фраза уже
// закончилась, а субтитры ещё висят и те и те, а когда следующий начинаются —
// они меняются; можно по центру времени, чтобы успеть и те и те прочитать»):
//  - cue держится на плашке и после своего конца — до начала следующей реплики
//    (плашка не проваливается в паузах между репликами; в длинных тишинах —
//    не дольше STICKY_HOLD_MS после конца, чтобы фраза не висела минуту);
//  - границы фраз дорожек набора (у hdrezka EN- и RU-дорожки рассинхронизированы
//    по таймингу — строки «скачут» поодиночке, между нашими строками в паузах
//    просвечивает одиночная русская) в пределах PHRASE_ALIGN_MS считаются ОДНОЙ
//    сменой фразы: обе строки пары переключаются одновременно, в центре окна
//    рассинхрона («по центру времени» — старую пару успевают дочитать, новая
//    появляется без перекоса). Границы одной дорожки в кластер не сливаются —
//    быстрые реплики не проглатываются.
//
// offsetMs — сдвиг пользователя: положительный = субтитры позже, применяется
// одинаково ко всем дорожкам набора (±10 с, docs/03 §4; слайдер/клавиши — 3.5).

import type { Cue, Track } from "../types";
import { CueTimeline } from "./timeline";

/** Cue, в котором при скачке осталось меньше этого, не показывается. */
export const MIN_REMAINING_AFTER_SEEK_MS = 150;
/** Скачок времени: |Δt| больше этого между выборками = seek (даже если событие
 * seeked не пришло — например, страница перевела currentTime программно). */
export const SEEK_JUMP_MS = 250;
/** Предел сдвига пользователя (docs/03 §4: ±10 с). */
export const OFFSET_LIMIT_MS = 10_000;
/** duopulse-281: сколько фраза держится после конца cue, если следующая не
 * началась (длинная тишина — плашка уходит, «висеть вечно» не должна). */
export const STICKY_HOLD_MS = 2500;
/** duopulse-281: границы фраз двух дорожек ближе этого — одна смена фразы,
 * строки пары переключаются в центре окна рассинхрона. */
export const PHRASE_ALIGN_MS = 1000;

/** Строка плашки = активный cue дорожки; порядок = порядок дорожек набора.
 * top — реплика верхнего расположения (.ass \an7/8/9, duopulse-178): оверлей
 * рисует такие строки в плашке-верх, обычные — в основной. lang — язык
 * дорожки; role — её роль (duopulse-206: перевод — всегда верхняя строка
 * плашки, оригинал — нижняя; optional только для тест-конструкций, движок
 * ставит всегда). */
export interface ActiveRow {
  trackId: string;
  text: string;
  lang?: string;
  role?: "original" | "translation";
  top?: boolean;
}

export interface SubtitlesEngineEvents {
  /** Активный набор строк изменился (перерисовка только по смене набора,
   * docs/03 §5 — не на каждый кадр). rows = [] — плашка скрыта. */
  onRowsChange(rows: ActiveRow[]): void;
}

interface BoundTrack {
  track: Track;
  timeline: CueTimeline;
  /** Раскладка липких фраз (duopulse-281): границы cue дорожки, слитые в
   * кластеры с границами остальных дорожек; момент at — центр кластера. */
  schedule: { at: number; cueIdx: number }[];
  /** Cue, скрытый правилом 150 мс при последнем скачке: непрерывный показ не
   * «вспыхивает» его обратно на оставшиеся миллисекунды (docs/03 §4). */
  suppressed: Cue | null;
  /** startMs верхних реплик (.ass \an7/8/9, duopulse-178) — сет для O(1). */
  topStarts: Set<number>;
}

/** Минимальный видео-интерфейс движка (упрощает тесты без DOM). */
export interface VideoLike {
  currentTime: number;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
  /** Покадровый колбэк (docs/03 §4 п.1); отсутствует — движок живёт на timeupdate. */
  requestVideoFrameCallback?(callback: () => void): number;
  cancelVideoFrameCallback?(handle: number): void;
}

/** Липкая фраза дорожки в момент t (duopulse-281): последняя граница
 * раскладки ≤ t; cue держится до следующей границы (межрепличные паузы плашка
 * не проваливает) или до конца cue + STICKY_HOLD_MS (длинная тишина — плашка
 * уходит). null — до первой границы/после истечения держания. */
function stickyPhraseAt(
  bound: BoundTrack,
  t: number,
): { cue: Cue; until: number } | null {
  const sched = bound.schedule;
  let lo = 0;
  let hi = sched.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sched[mid].at <= t) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (idx < 0) return null;
  const cue = bound.timeline.cueAt(sched[idx].cueIdx);
  if (!cue) return null;
  const until = Math.min(
    idx + 1 < sched.length ? sched[idx + 1].at : Number.POSITIVE_INFINITY,
    cue.endMs + STICKY_HOLD_MS,
  );
  return t < until ? { cue, until } : null;
}

/** Раскладка липких фраз (duopulse-281): границы cue всех дорожек сливаются
 * в кластеры — времена в пределах PHRASE_ALIGN_MS друг от друга (и без двух
 * границ одной дорожки подряд) считаются ОДНОЙ сменой фразы, момент смены —
 * центр кластера («по центру времени»: обе строки пары переключаются
 * одновременно, старую пару успевают дочитать). Одна дорожка в кластере —
 * максимум одна граница, быстрые реплики одной дорожки не проглатываются.
 * Раскладка каждой дорожки — её границы, переписанные на моменты кластеров. */
function alignSchedules(tracks: BoundTrack[]): void {
  const points: { t: number; track: number; cue: number }[] = [];
  tracks.forEach((bound, ti) =>
    bound.timeline.starts().forEach((t, ci) => points.push({ t, track: ti, cue: ci })),
  );
  points.sort((a, b) => a.t - b.t);
  const clusters: { t: number; track: number; cue: number }[][] = [];
  let cur: typeof points = [];
  let curTracks = new Set<number>();
  for (const p of points) {
    const last = cur[cur.length - 1];
    if (last && (p.t - last.t > PHRASE_ALIGN_MS || curTracks.has(p.track))) {
      clusters.push(cur);
      cur = [];
      curTracks = new Set();
    }
    cur.push(p);
    curTracks.add(p.track);
  }
  if (cur.length > 0) clusters.push(cur);
  for (const members of clusters) {
    const at = Math.round(members.reduce((s, m) => s + m.t, 0) / members.length);
    for (const m of members) tracks[m.track].schedule.push({ at, cueIdx: m.cue });
  }
}

export class SubtitlesEngine {
  private readonly events: SubtitlesEngineEvents;
  private tracks: BoundTrack[] = [];
  private video: VideoLike | null = null;
  private offsetMs = 0;
  private rows: ActiveRow[] = [];
  private lastTimeMs: number | null = null;
  /** Поколение кадровой подписки: detach инвалидирует запланированные кадры. */
  private frameGen = 0;
  /** Хендл запланированного кадра (снимается при detach). */
  private frameHandle: number | null = null;

  constructor(events: SubtitlesEngineEvents) {
    this.events = events;
  }

  /** Набор дорожек (1–3 в v1, порядок = порядок строк на плашке). */
  setTracks(tracks: Track[]): void {
    this.tracks = tracks.map((track) => ({
      track,
      timeline: CueTimeline.build(track.cues),
      schedule: [],
      suppressed: null,
      topStarts: new Set(track.topStarts ?? []),
    }));
    alignSchedules(this.tracks);
    this.tick(true);
  }

  /** Сдвиг пользователя, мс: положительный — показывать позже. */
  setOffset(offsetMs: number): void {
    this.offsetMs = Math.max(-OFFSET_LIMIT_MS, Math.min(OFFSET_LIMIT_MS, Math.round(offsetMs)));
    this.tick(true);
  }

  getOffset(): number {
    return this.offsetMs;
  }

  /** Дорожки текущего набора показа как есть (вшивание в видео duopulse-289):
   *  копия cue/ролей/верхних реплик живой плашки — снять набор для .ass. */
  displayTracks(): Track[] {
    return this.tracks.map((b) => b.track);
  }

  /** Привязать часы: подписки на timeupdate/seeked + покадровый цикл rVFC
   *  (если доступен) + немедленный пересчёт. */
  attach(video: VideoLike): void {
    if (this.video === video) return;
    this.detach();
    this.video = video;
    this.lastTimeMs = null;
    video.addEventListener("timeupdate", this.onTimeUpdate);
    video.addEventListener("seeked", this.onSeeked);
    this.startFrameLoop();
    this.tick(true);
  }

  detach(): void {
    if (!this.video) return;
    this.frameGen++; // запланированные кадры прошлого видео не тикают
    if (this.frameHandle !== null) {
      this.video.cancelVideoFrameCallback?.(this.frameHandle);
      this.frameHandle = null;
    }
    this.video.removeEventListener("timeupdate", this.onTimeUpdate);
    this.video.removeEventListener("seeked", this.onSeeked);
    this.video = null;
    this.lastTimeMs = null;
    this.setRows([]);
  }

  /** Покадровый цикл (docs/03 §4 п.1): каждый отрисованный кадр → пересчёт
   * активных строк. Колбэк разовый — перепланируем сам себя, пока видео
   * привязано; время читается из video.currentTime (не из меты кадра). */
  private startFrameLoop(): void {
    const video = this.video;
    if (!video?.requestVideoFrameCallback) return;
    const gen = ++this.frameGen;
    const onFrame = (): void => {
      if (gen !== this.frameGen || this.video !== video) return;
      this.frameHandle = null;
      this.tick();
      if (video.requestVideoFrameCallback) {
        this.frameHandle = video.requestVideoFrameCallback(onFrame);
      }
    };
    this.frameHandle = video.requestVideoFrameCallback(onFrame);
  }

  private readonly onTimeUpdate = (): void => {
    this.tick();
  };

  private readonly onSeeked = (): void => {
    this.tick(true);
  };

  /** Пересчёт активных строк; jumped — правило 150 мс для скачков. */
  private tick(jumped = false): void {
    if (!this.video || this.tracks.length === 0) {
      this.setRows([]);
      return;
    }
    const t = this.video.currentTime * 1000;
    if (!jumped && this.lastTimeMs !== null && Math.abs(t - this.lastTimeMs) > SEEK_JUMP_MS) {
      jumped = true; // программный перевод currentTime без события seeked
    }
    this.lastTimeMs = t;
    const shifted = t - this.offsetMs;
    const rows: ActiveRow[] = [];
    for (const bound of this.tracks) {
      const sticky = stickyPhraseAt(bound, shifted);
      if (!sticky) continue;
      if (jumped) {
        // Скачок: хвост показа короче порога не показываем и запоминаем,
        // чтобы непрерывный показ не вспыхнул его на остаток (docs/03 §4).
        bound.suppressed = sticky.until - shifted < MIN_REMAINING_AFTER_SEEK_MS ? sticky.cue : null;
      }
      if (sticky.cue === bound.suppressed || !sticky.cue.text) continue;
      rows.push({
        trackId: bound.track.id,
        text: sticky.cue.text,
        lang: bound.track.lang || undefined,
        role: bound.track.role,
        top: bound.topStarts.has(sticky.cue.startMs) || undefined,
      });
    }
    this.setRows(rows);
  }

  private setRows(rows: ActiveRow[]): void {
    const same =
      rows.length === this.rows.length &&
      rows.every((r, i) => r.trackId === this.rows[i].trackId && r.text === this.rows[i].text);
    if (same) return;
    this.rows = rows;
    this.events.onRowsChange(rows);
  }

  /** Диагностика (e2e-стенд, окно page): состояние движка. */
  state(): {
    trackCount: number;
    offsetMs: number;
    activeRows: ActiveRow[];
    attached: boolean;
    /** Покадровая подписка активна (rVFC доступен и видео привязано). */
    frameCallback: boolean;
    tracks: { id: string; lang: string; cues: number }[];
  } {
    return {
      trackCount: this.tracks.length,
      offsetMs: this.offsetMs,
      activeRows: this.rows,
      attached: this.video !== null,
      frameCallback: this.video?.requestVideoFrameCallback !== undefined,
      tracks: this.tracks.map((b) => ({
        id: b.track.id,
        lang: b.track.lang,
        cues: b.track.cues.length,
      })),
    };
  }
}

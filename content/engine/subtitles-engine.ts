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
// duopulse-305 — «субтитры всё равно немножко не совпадают русские с
// английскими» (hdrezka, после 281). Замер по настоящим .vtt сайта: EN
// (SDH-рип) и RU (фан-перевод) делали независимо — границы одних и тех же
// фраз расходятся на медиану 170–440 мс с хвостом до 1,5 с («He blew on
// it.» ↔ «Он дунул на нее.» — 1150 мс), дальше 1,8 с идут уже чужие фразы.
//  - окно PHRASE_ALIGN_MS 1000 → 1500: рассинхрон 1–1,5 с переключал строки
//    ПООДИНОЧКЕ, каждая по своему времени, — теперь одна смена в центре;
//  - партнёр границы — БЛИЖАЙШАЯ граница другой дорожки (монотонное
//    попарное сопоставление, matchBoundaries), а не сосед по общему списку
//    границ: цепочка кластеров склеивала границу с предыдущей репликой
//    другой дорожки, хотя ближе была следующая;
//  - просроченная строка (cue закончился, держится запасом липкости) не
//    висит рядом с ЧУЖОЙ новой фразой другой дорожки: пока показанные строки
//    перекрываются по таймингам дорожек — пара держится (281), сосед ушёл на
//    неперекрывающуюся фразу — старая строка уходит (40–48 с чужих пар за
//    серию: «Stand back here, please» + «Разыскивается Мерси Толливер»).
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
 * строки пары переключаются в центре окна рассинхрона. duopulse-305: 1000 →
 * 1500 — по .vtt hdrezka рассинхрон 1–1,5 с у одних и тех же фраз част
 * (хвост распределения), дальше 1,8 с начинаются чужие фразы. */
export const PHRASE_ALIGN_MS = 1500;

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
   * группы с границами остальных дорожек (duopulse-305: попарно с ближайшими,
   * в пределах PHRASE_ALIGN_MS); момент at — центр группы, group — номер
   * группы (строки, включённые одной группой, — одна фраза). */
  schedule: { at: number; cueIdx: number; group: number }[];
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

/** Липкая фраза дорожки: показанный cue, конец его держания и группа границ,
 * которой он включён (duopulse-305: одна группа — одна фраза). */
interface Sticky {
  cue: Cue;
  until: number;
  group: number;
}

/** Перекрытие cue по таймингам дорожек (полуинтервалы). */
function cuesOverlap(a: Cue, b: Cue): boolean {
  return a.startMs < b.endMs && b.startMs < a.endMs;
}

/** Липкая фраза дорожки в момент t (duopulse-281): последняя граница
 * раскладки ≤ t; cue держится до следующей границы (межрепличные паузы плашка
 * не проваливает) или до конца cue + STICKY_HOLD_MS (длинная тишина — плашка
 * уходит). null — до первой границы/после истечения держания. */
function stickyPhraseAt(
  bound: BoundTrack,
  t: number,
): Sticky | null {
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
  return t < until ? { cue, until, group: sched[idx].group } : null;
}

/** Граница фразы набора: начало cue (track, cue) в общем списке границ. */
interface Boundary {
  t: number;
  track: number;
  cue: number;
}

/** Попарное сопоставление границ двух дорожек (duopulse-305) — монотонное
 * (порядок границ каждой дорожки сохраняется), взаимно однозначное, пара
 * только в пределах PHRASE_ALIGN_MS. Динамическое программирование ищет
 * набор пар с минимальной суммой cost = |Δ| − PHRASE_ALIGN_MS (< 0 у всякой
 * пары в окне): чем ближе границы, тем выгоднее пара — граница получает
 * БЛИЖАЙШУЮ границу другой дорожки. a/b — времена границ, ответ — индексы
 * пар [i, j]. */
function matchBoundaries(a: number[], b: number[]): Array<[number, number]> {
  const m = a.length;
  const n = b.length;
  const W = PHRASE_ALIGN_MS;
  const stride = n + 1;
  // f[i][j] — минимум cost по первым i границам a и первым j границам b;
  // непарная граница ничего не стоит → нулевые строка/столбец.
  const f = new Float64Array((m + 1) * stride);
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const d = Math.abs(a[i - 1] - b[j - 1]);
      f[i * stride + j] = Math.min(
        f[(i - 1) * stride + j],
        f[i * stride + j - 1],
        d < W ? f[(i - 1) * stride + j - 1] + d - W : Infinity,
      );
    }
  }
  const pairs: Array<[number, number]> = [];
  let i = m;
  let j = n;
  while (i > 0 && j > 0) {
    const cur = f[i * stride + j];
    const d = Math.abs(a[i - 1] - b[j - 1]);
    if (d < W && f[(i - 1) * stride + j - 1] + d - W === cur) {
      pairs.push([i - 1, j - 1]);
      i--;
      j--;
    } else if (f[(i - 1) * stride + j] === cur) i--;
    else j--;
  }
  return pairs.reverse();
}

/** Раскладка липких фраз (duopulse-281): границы cue дорожек сливаются в
 * группы — одна смена фразы, момент смены — центр группы («по центру
 * времени»: обе строки пары переключаются одновременно, старую пару успевают
 * дочитать). В группе — не более одной границы каждой дорожки: быстрые
 * реплики одной дорожки не сливаются (каждая показывается своим окном).
 * duopulse-305: состав групп — попарное сопоставление ближайших границ
 * (matchBoundaries) вместо цепочки соседей по общему списку. Раскладка
 * каждой дорожки — её границы, переписанные на моменты групп. */
function alignSchedules(tracks: BoundTrack[]): void {
  const points: Boundary[] = [];
  tracks.forEach((bound, ti) =>
    bound.timeline.starts().forEach((t, ci) => points.push({ t, track: ti, cue: ci })),
  );
  points.sort((x, y) => x.t - y.t);
  // Группы границ — union-find; members — границы группы по корню.
  const parent = points.map((_, i) => i);
  const members: number[][] = points.map((_, i) => [i]);
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i];
    return i;
  };
  const join = (p: number, q: number): void => {
    const rp = root(p);
    const rq = root(q);
    if (rp === rq) return;
    const [from, to] = members[rp].length <= members[rq].length ? [rp, rq] : [rq, rp];
    const taken = new Set(members[to].map((i) => points[i].track));
    if (members[from].some((i) => taken.has(points[i].track))) return; // две границы одной дорожки
    parent[from] = to;
    members[to].push(...members[from]);
  };
  // Цепочки границ с промежутком ≤ окна: пара возможна только внутри цепочки
  for (let lo = 0; lo < points.length; ) {
    let hi = lo + 1;
    while (hi < points.length && points[hi].t - points[hi - 1].t <= PHRASE_ALIGN_MS) hi++;
    for (let ta = 0; ta < tracks.length; ta++) {
      for (let tb = ta + 1; tb < tracks.length; tb++) {
        const ia: number[] = [];
        const ib: number[] = [];
        for (let k = lo; k < hi; k++) {
          if (points[k].track === ta) ia.push(k);
          else if (points[k].track === tb) ib.push(k);
        }
        const pairs = matchBoundaries(ia.map((k) => points[k].t), ib.map((k) => points[k].t));
        for (const [i, j] of pairs) join(ia[i], ib[j]);
      }
    }
    lo = hi;
  }
  const at = new Map<number, number>();
  for (let i = 0; i < points.length; i++) {
    const r = root(i);
    if (!at.has(r)) {
      at.set(r, Math.round(members[r].reduce((sum, k) => sum + points[k].t, 0) / members[r].length));
    }
  }
  for (let i = 0; i < points.length; i++) {
    tracks[points[i].track].schedule.push({ at: at.get(root(i)) ?? points[i].t, cueIdx: points[i].cue, group: root(i) });
  }
  // Страховка порядка (бинарный поиск раскладки): моменты смены дорожки
  // растут вместе с её репликами.
  for (const bound of tracks) {
    bound.schedule.sort((x, y) => x.cueIdx - y.cueIdx);
    for (let k = 1; k < bound.schedule.length; k++) {
      if (bound.schedule[k].at <= bound.schedule[k - 1].at) bound.schedule[k].at = bound.schedule[k - 1].at + 1;
    }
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
    // Показанные строки: липкий cue дорожки минус подавленный скачком
    // (docs/03 §4) и пустой.
    const shown: Array<{ bound: BoundTrack; sticky: Sticky }> = [];
    for (const bound of this.tracks) {
      const sticky = stickyPhraseAt(bound, shifted);
      if (!sticky) continue;
      if (jumped) {
        // Скачок: хвост показа короче порога не показываем и запоминаем,
        // чтобы непрерывный показ не вспыхнул его на остаток (docs/03 §4).
        bound.suppressed = sticky.until - shifted < MIN_REMAINING_AFTER_SEEK_MS ? sticky.cue : null;
      }
      if (sticky.cue !== bound.suppressed && sticky.cue.text) shown.push({ bound, sticky });
    }
    const rows: ActiveRow[] = [];
    shown.forEach(({ bound, sticky }, i) => {
      // duopulse-305: строка своего cue уже лишилась (держится запасом
      // липкости) — рядом с ЧУЖОЙ фразой она не висит. Своя фраза другой
      // строки — перекрытие по таймингам дорожек или общая группа границ
      // (пара в центре окна: короткий cue мог закончиться до начала партнёра).
      if (
        shifted >= sticky.cue.endMs &&
        shown.some((o, j) => j !== i && !cuesOverlap(sticky.cue, o.sticky.cue) && sticky.group !== o.sticky.group)
      ) {
        return;
      }
      rows.push({
        trackId: bound.track.id,
        text: sticky.cue.text,
        lang: bound.track.lang || undefined,
        role: bound.track.role,
        top: bound.topStarts.has(sticky.cue.startMs) || undefined,
      });
    });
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

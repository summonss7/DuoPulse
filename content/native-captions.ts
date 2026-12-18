// Гашение нативных субтитров платформы, пока активен наш показ (docs/03 §2:
// рендерим сами, нативные гасим — только на время показа, состояние страницы
// возвращается при выключении). Три механизма:
// - generic: <video>.textTracks в режиме showing переводятся в hidden —
//   браузер перестаёт рендерить <track>-субтитры, cue-события для страницы
//   живы; исходные режимы восстанавливаются при возврате;
// - duopulse-281: пока показ активен, гашение ПРОДОЛЖАЕТСЯ — плеер может
//   включить свои сабы уже после применения набора (PlayerJS hdrezka
//   восстанавливает выбор из своей памяти, клик по CC-меню плеера), и тогда
//   «оригинальные русские» плеера шли бы между нашими репликами; события
//   addtrack/change textTracks возвращают showing в hidden;
// - YouTube: CSS-класс на <html> скрывает DOM-слой субтитров плеера
//   (blankYouTubeCaptions — селектор знает только адаптер, docs/03 §9);
//   CSS переживёт перезагрузку captions-модуля плеером и не мешает добыче
//   дорожек программированием плеера.

import { blankYouTubeCaptions, isYouTubeHref, type DocumentLike } from "./adapters/youtube";

/** Минимальный список textTracks (структурная типизация — тесты без DOM). */
export interface TextTracksLike {
  length: number;
  [index: number]: { mode: string };
  /** Живой TextTrackList: события смены режимов (duopulse-281). */
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}

/** Видео с textTracks (реальный HTMLVideoElement подходит структурно). */
export interface VideoWithTextTracks {
  textTracks: TextTracksLike;
}

export interface NativeCaptionsOptions {
  /** Документ страницы (CSS-гашение YouTube-слоя плеера). */
  doc: DocumentLike;
  /** href страницы на момент операции: YouTube-страницы гасятся классом. */
  href(): string;
}

export class NativeCaptionsBlanker {
  private readonly opts: NativeCaptionsOptions;
  /** Скрытые нами режимы showing (восстанавливаются при возврате). */
  private hidden: { track: { mode: string }; wasMode: string }[] = [];
  /** Подписка «гасить показывающиеся заново» (duopulse-281). */
  private watched: { list: TextTracksLike; listener: () => void } | null = null;
  /** Наш показ активен — продолжающееся гашение включено. */
  private on = false;
  private ytClassOn = false;

  constructor(opts: NativeCaptionsOptions) {
    this.opts = opts;
  }

  get blanked(): boolean {
    return this.hidden.length > 0 || this.ytClassOn;
  }

  /** Скрыть нативные субтитры (наш показ стал активен). Повторный вызов с
   * другим видео пере применяет generic-часть к нему. */
  blank(video: VideoWithTextTracks | null): void {
    this.restoreGeneric();
    this.unwatch();
    this.on = true;
    if (video) {
      this.hideShowing(video.textTracks);
      this.watch(video.textTracks);
    }
    if (isYouTubeHref(this.opts.href())) {
      blankYouTubeCaptions(this.opts.doc, true);
      this.ytClassOn = true;
    }
  }

  /** Вернуть нативный показ (наш показ выключен — docs/03 §2). */
  restore(): void {
    this.on = false;
    this.unwatch();
    this.restoreGeneric();
    if (this.ytClassOn) {
      blankYouTubeCaptions(this.opts.doc, false);
      this.ytClassOn = false;
    }
  }

  /** duopulse-281: переопрос при живом показе — зовётся из onRowsChange
   * (смена фраз на плашке): textTracks не стреляют событием о смене mode
   * (TextTrackList шлёт только addtrack/removetrack), поэтому дорожка,
   * поднятая плеером между сменами фраз, ловится здесь — показывающиеся
   * снова уходят в hidden. Показ выключен (restore) — игнор. */
  refresh(video: VideoWithTextTracks | null): void {
    if (!this.on || !video) return;
    this.hideShowing(video.textTracks);
  }

  /** Все showing-режимы списка — в hidden (с памятью для возврата). */
  private hideShowing(list: TextTracksLike): void {
    for (let i = 0; i < list.length; i++) {
      const track = list[i];
      if (track.mode === "showing") {
        this.hidden.push({ track, wasMode: track.mode });
        track.mode = "hidden";
      }
    }
  }

  /** duopulse-281: следить за textTracks, пока наш показ активен, —
   * вернувшиеся showing гасим снова (события addtrack/change). */
  private watch(list: TextTracksLike): void {
    if (!list.addEventListener) return;
    const listener = (): void => {
      if (this.on) this.hideShowing(list);
    };
    list.addEventListener("addtrack", listener);
    list.addEventListener("change", listener);
    this.watched = { list, listener };
  }

  private unwatch(): void {
    if (!this.watched) return;
    const { list, listener } = this.watched;
    list.removeEventListener?.("addtrack", listener);
    list.removeEventListener?.("change", listener);
    this.watched = null;
  }

  private restoreGeneric(): void {
    for (const { track, wasMode } of this.hidden) track.mode = wasMode;
    this.hidden = [];
  }
}

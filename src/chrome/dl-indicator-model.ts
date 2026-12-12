// DuoPulse — модель индикатора загрузок кнопки «⬇» навбара (карточка
// duopulse-158; слияние индикатора с кнопкой панели «Скачать» — duopulse-222:
// две кнопки с одной и той же панелью путали): чистые счётчики и правила
// показа/подсказки, DOM не знают — применение к кнопке в
// src/download-panel/panel.ts (initDownloadButton), юнит-тесты
// dl-indicator-model.test.ts (паттерн update-badge).
// duopulse-266: индикатор стал ЖИВЫМ — кольцо-прогресс вокруг кнопки и
// чип с байтами/процентом/скоростью (в Chrome стрелка «летит» по тулбару
// и кольцо показывает процент; прежняя 6-пиксельная пульс-точка была
// легка к пропуску — жалоба «во время скачивания ничего не заметно»).
// Процент файловых загрузок неизвестен (WebView2 не отдаёт Content-Length
// в DownloadEvent) — файлы дают спин-режим кольца + байты/скорость в чипе;
// детерминированное кольцо — только единственное медиа-задание с процентом.
import { t } from "../i18n";

/** Состояние индикатора (счётчики и живой прогресс активных загрузок). */
export interface DlIndicatorState {
  /** Качающиеся файловые загрузки. */
  activeFiles: number;
  /** Качающиеся медиа-задания (yt-dlp). */
  activeMedia: number;
  /** Сумма принятых байт активных файловых загрузок (duopulse-266). */
  bytes: number;
  /** Суммарная скорость активных файловых загрузок, байт/с. */
  speed: number;
  /** Процент единственного активного медиа-задания (последнее событие
   *  download:progress), null — нет / фаза без процентов. */
  percent: number | null;
}

export const emptyDlIndicatorState = (): DlIndicatorState => ({
  activeFiles: 0,
  activeMedia: 0,
  bytes: 0,
  speed: 0,
  percent: null,
});

/** Сколько загрузок качается сейчас (файлы страниц + медиа-задания). */
export function indicatorActive(s: DlIndicatorState): number {
  return s.activeFiles + s.activeMedia;
}

/** Кнопку «⬇» показывать: http(s)-вкладка (есть что скачать со страницы)
 *  или что-то качается (пульс даже на внутренней вкладке) — иначе скрыта;
 *  одна кнопка вместо двух с одной панелью (duopulse-222). */
export function dlButtonVisible(httpTab: boolean, s: DlIndicatorState): boolean {
  return httpTab || indicatorActive(s) > 0;
}

/** Подсказка кнопки: базовая + счётчик активных («скачивается: N»). */
export function indicatorTitle(base: string, s: DlIndicatorState): string {
  const active = indicatorActive(s);
  return active > 0 ? `${base} — ${t("скачивается: {n}", { n: String(active) })}` : base;
}

/** Режим кольца-прогресса вокруг кнопки «⬇» (duopulse-266):
 *  - "off" — ничего не качается, кольца нет;
 *  - "percent" — детерминированное кольцо: единственное активное медиа-
 *    задание с известным процентом (yt-dlp), файлы не качаются;
 *  - "spin" — качается, но процента нет (файлы — WebView2 не отдаёт
 *    Content-Length; медиа в фазах инструментов/конверта) — неоновая дуга
 *    вращается, прогресс виден байтами/скоростью в чипе. */
export function ringMode(s: DlIndicatorState): "off" | "percent" | "spin" {
  if (indicatorActive(s) === 0) return "off";
  if (s.activeFiles === 0 && s.activeMedia === 1 && s.percent !== null && s.percent > 0) {
    return "percent";
  }
  return "spin";
}

/** Значение детерминированного кольца, 0–100 (для ringMode=percent). */
export function ringPercent(s: DlIndicatorState): number {
  return Math.max(0, Math.min(100, Math.round(s.percent ?? 0)));
}

/** Части живой подписи чипа у кнопки «⬇» (duopulse-266); форматирование —
 *  в панели (fmtBytes/fmtSpeed/t), модель только решает что показать:
 *  count > 1 — несколько закачек (префикс «2×»); percent — кольцо в
 *  процентах; bytes/speed — файловая сводка; всё нулевое при активных
 *  медиа-фазах — «preparing» (готовность yt-dlp), чип показывает подготовку. */
export interface DlChipParts {
  count: number;
  percent: number | null;
  bytes: number;
  /** Скорость файловых, байт/с (панель форматирует fmtSpeed). */
  speed: number;
  /** Фазы без байтов и процентов — показать «подготовка…». */
  preparing: boolean;
}

export function chipParts(s: DlIndicatorState): DlChipParts {
  const active = indicatorActive(s);
  const percent = ringMode(s) === "percent" ? ringPercent(s) : null;
  return {
    count: active,
    percent,
    bytes: s.activeFiles > 0 ? s.bytes : 0,
    speed: s.activeFiles > 0 ? s.speed : 0,
    preparing: active > 0 && percent === null && s.bytes === 0,
  };
}

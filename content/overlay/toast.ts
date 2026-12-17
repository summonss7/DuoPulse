// Тост ошибок набора субтитров (карточка duopulse-278: «не могу переключить
// перевод субтитров на другой язык и выбрать оригинальные — жёстко
// прописано, что бы я ни выбрал, ничего не меняется»). Смена языка шлёт
// subtitles.set_tracks → selectTracks; отказы загрузки (tlang-квота YouTube
// 429 ~45–60 мин, «плеер не отдал дорожку», пустой ответ) прежде уходили
// только в консоль — панель молча не менялась. Тост — честный ответ
// пользователю поверх видео: виден и при выборе из нативного меню duo,
// когда HTML-панель закрыта.
//
// Неинтерактивен: pointer-events none — HUD сдвига остаётся единственным
// кликабельным элементом content-слоя (инвариант задачи 3.5). Полноэкранный
// режим — тот же top-layer приём, что у плашки и HUD (duopulse-232).

import { syncTopLayerOnFullscreen } from "./top-layer";

/** Автоскрытие тоста, мс: достаточно прочитать, не мешает просмотру. */
export const TOAST_AUTO_HIDE_MS = 6000;

/** Отказ загрузки дорожки (контракт selectTracks). */
export interface SelectFailure {
  id: string;
  reason: string;
}

/** Язык из id дорожки набора: «yt:en+es» → es (перевод), «yt:fr» → fr,
 * «yt:en:asr» → en (хвост :asr — не язык), «embed:ru:1» → ru, «ru» → сам. */
export function langOfTrackId(id: string): string {
  const rest = id.includes("+") ? id.slice(id.indexOf("+") + 1) : id;
  const noScheme = rest.includes(":") ? rest.slice(rest.indexOf(":") + 1) : rest;
  return noScheme.split(":")[0] || id;
}

/** Текст тоста по отказам загрузки: до двух дорожек с причиной; 429 —
 * подсказка про квоту переводов YouTube и облачный вариант языка в панели
 * (квота держится ~45–60 мин, повтор в ту же минуту бессмыслен). */
export function formatSelectFailures(failures: readonly SelectFailure[]): string {
  if (failures.length === 0) return "";
  const shown = failures.slice(0, 2).map((f) => `${langOfTrackId(f.id)} — ${f.reason}`);
  const parts = [`Не загрузились дорожки: ${shown.join("; ")}${failures.length > 2 ? " …" : ""}.`];
  if (failures.some((f) => f.reason.includes("429"))) {
    parts.push(
      "YouTube ограничивает частоту переводов (квота ~45–60 мин) — выберите вариант «— облако» в списке перевода или повторите позже.",
    );
  }
  return parts.join(" ");
}

/** Тост поверх видео: одна плашка, повторный flash заменяет текст и
 * освежает автоскрытие (лестница повторов дефолт-набора не копит тосты). */
export class SubtitlesToast {
  private root: HTMLDivElement | null = null;
  private hideTimer: number | null = null;

  flash(message: string, video: HTMLVideoElement | null): void {
    if (!message) return;
    this.ensureDom();
    if (!this.root) return;
    const r = video?.getBoundingClientRect();
    const s = this.root.style;
    if (r && r.width > 0 && r.height > 0) {
      // Верх видео: низ занят плашкой субтитров, HUD сдвига — у края
      s.left = `${Math.round(r.left + r.width / 2)}px`;
      s.top = `${Math.round(r.top + r.height * 0.08)}px`;
      s.bottom = "";
    } else {
      // геометрии нет (видео скрыто/ушло) — верхняя треть вьюпорта
      s.left = `${Math.round(window.innerWidth / 2)}px`;
      s.top = `${Math.round(window.innerHeight * 0.12)}px`;
      s.bottom = "";
    }
    this.root.textContent = message;
    s.opacity = "1";
    if (this.hideTimer !== null) window.clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => {
      this.hideTimer = null;
      this.hide();
    }, TOAST_AUTO_HIDE_MS);
  }

  hide(): void {
    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    if (this.root) this.root.style.opacity = "0";
  }

  private ensureDom(): void {
    if (this.root?.isConnected) return;
    const root = document.createElement("div");
    root.setAttribute("data-duopulse-toast", "1");
    const s = root.style;
    s.position = "fixed";
    s.transform = "translateX(-50%)";
    s.zIndex = "2147483647";
    s.maxWidth = "70vw";
    s.padding = "10px 16px";
    s.borderRadius = "6px"; // гайд 06 §6 — как HUD сдвига
    s.background = "rgba(10,14,23,0.92)";
    s.backdropFilter = "blur(2px)";
    s.color = "#E8EDF2";
    s.fontFamily = "Inter, 'Segoe UI', system-ui, sans-serif";
    s.fontSize = "13px";
    s.lineHeight = "1.45";
    s.whiteSpace = "pre-line";
    s.textAlign = "left";
    s.pointerEvents = "none"; // HUD — единственный кликабельный элемент слоя
    s.opacity = "0";
    s.transition = "opacity 200ms";
    document.documentElement.appendChild(root);
    // Полноэкранный режим (duopulse-232): fixed-элемент прячется за top
    // layer — поднимаем popover'ом, как плашку и HUD.
    document.addEventListener(
      "fullscreenchange",
      () => {
        if (!this.root?.isConnected) return;
        syncTopLayerOnFullscreen(this.root);
      },
      { passive: true },
    );
    this.root = root;
  }
}

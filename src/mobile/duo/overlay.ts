// Плашка duo мобильной ветки (этап 2, duopulse-082): строки активных реплик
// ПОВЕРХ embed-iframe (контент страницы кросс-доменный — оверлей в ней
// невозможен, рендерим у себя; источник времени — YtClock). Вид — тот же
// гайд 06 §6, что у десктопа: переиспользуем style.ts (подложка — рамка
// duopulse-312 вокруг строк, строки оригинал/перевод, cqw-кегль от
// контейнера = ширины «видео»).

import type { ActiveRow } from "../../../content/engine/subtitles-engine";
import { defaultDuoSettings, mobilePlateStyle, type DuoMobileSettings } from "./state";
import {
  cssFontFamily,
  effectiveScalePct,
  isNarrowBox,
  plateCss,
  plateFontSizeCss,
  rowDisplayOrder,
  rowStyleFor,
  type SubtitleStyle,
  type PlateLegacyLook,
} from "../../../content/overlay/style";

/** Прежний вид мобильной плашки — как класс .m-duo-plate (радиус в em);
 * размытие кадра не включаем: над embed-iframe с видео это перерисовка
 * каждого кадра на телефоне. Поля — platePaddingCss стиля (duopulse-318:
 * прежде 0.5em 1em, теперь настройка platePaddingPct, дефолт 50%). */
const PLATE_LOOK: PlateLegacyLook = {
  borderRadius: "0.5em",
  backdropFilter: "none",
  frameBackdropFilter: "none",
};

/** Оверлей над iframe: контейнер-плашка + строки набора. */
export class DuoOverlay {
  readonly root: HTMLDivElement;
  private readonly plate: HTMLDivElement;
  private style: SubtitleStyle = mobilePlateStyle(defaultDuoSettings());
  /** Контейнер узкий (Shorts, duopulse-327): кегль — × shortsScalePct. */
  private narrow = false;
  private lastTexts: string[] = [];

  constructor(container: HTMLElement) {
    this.root = document.createElement("div");
    this.root.className = "m-duo-overlay";
    this.plate = document.createElement("div");
    this.plate.className = "m-duo-plate";
    this.root.appendChild(this.plate);
    this.root.hidden = true;
    container.appendChild(this.root);
  }

  /** Применить настройки (кегль/позиция; цвета — фиксированные гайдом 06). */
  applySettings(s: DuoMobileSettings): void {
    this.style = mobilePlateStyle(s);
    this.root.dataset.position = this.style.position;
    // Вид подложки (duopulse-312, паритет десктопа): мобильный вид фиксирован
    // дефолтом стиля — градиент подложки (рамка по умолчанию выкл, duopulse-318).
    const look = plateCss(this.style, PLATE_LOOK);
    const ps = this.plate.style;
    ps.background = look.background;
    ps.padding = look.padding;
    ps.borderRadius = look.borderRadius;
    ps.boxShadow = look.boxShadow;
    ps.backdropFilter = look.backdropFilter;
    this.applyFontSize();
    this.plate.style.fontFamily = cssFontFamily(this.style.fontFamily);
    this.lastTexts = []; // перекраска строк новым стилем
    this.plate.textContent = "";
  }

  /** Кегль плашки (duopulse-327): ручной масштаб, в узком контейнере
   *  (бокс выше своей ширины — вертикальный ролик/Shorts) — × shortsScalePct.
   *  Геометрию контейнера читаем в момент применения и показа строк. */
  private applyFontSize(): void {
    const box = this.root.parentElement;
    this.narrow = !!box && isNarrowBox(box.clientWidth, box.clientHeight);
    this.plate.style.fontSize = plateFontSizeCss(effectiveScalePct(this.style, this.narrow));
  }

  /** Контейнер узкий (Shorts): кнопки «−/+» панели крутят множитель Shorts. */
  get isNarrow(): boolean {
    return this.narrow;
  }

  /** Строки активного набора ([] — скрыть). */
  setRows(rows: ActiveRow[]): void {
    this.applyFontSize(); // ориентация/размер контейнера могли измениться
    this.root.hidden = rows.length === 0;
    // duopulse-216 (паритет десктопу duopulse-206): ПЕРЕВОД — верхняя
    // строка при любом языке видео (русское/украинское видео — английская
    // строка сверху, иностранное — русская), оригинал — нижней. Порядок —
    // по РОЛИ дорожки (rowDisplayOrder), цвет/кегль строки — тоже по роли
    // (перевод остаётся вторым стилем гайда), отступ-класс — по месту
    // (нижняя строка); ручной swapRows на мобильной ветке нет.
    const order = rowDisplayOrder(rows.map((r) => r.role), false);
    const texts = order.map((i) => rows[i].text);
    if (texts.join("\u{1}") === this.lastTexts.join("\u{1}")) return;
    this.lastTexts = texts;
    this.plate.textContent = "";
    order.forEach((roleIdx, i) => {
      const div = document.createElement("div");
      const rowStyle = rowStyleFor(roleIdx, this.style);
      div.className = "m-duo-row" + (i > 0 ? " m-duo-row-trans" : "");
      div.textContent = rows[roleIdx].text;
      div.style.color = rowStyle.color;
      this.plate.appendChild(div);
    });
  }

  remove(): void {
    this.root.remove();
  }
}

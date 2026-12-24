// Оверлей субтитров (задача 3.4, docs/03 §5; фирменный вид — гайд 06 §6).
// DOM-слой поверх видео: pointer-events:none, z-index выше контролов плеера,
// строки набора — по строке на дорожку (1–3 в v1), порядок = порядок дорожек.
//
// Без миганий при коротких cue: контейнер и плашка создаются один раз и
// переиспользуются — смена cue обновляет текст строк на месте (без
// пересоздания контейнера fade не перезапускается); fade 80 мс — только на
// появление/исчезание плашки (docs/03 §5). Текст только через textContent.
//
// Размер колесом мыши (docs/03 §5, §8): колесо над плашкой — кегль ±10%
// (10–300%, общий для всех строк — duopulse-318 расширил вниз с 75), Shift+колесо — сдвиг синхронизации
// (колбэк в движок). Плашка не перехватывает события мыши (pointer-events:
// none): попадание колесом считается геометрически, клики по плееру проходят.
//
// Авто-уменьшение кегля при переполнении (карточка 046, M5): плашка сверх
// PLATE_MAX_SHARE высоты видео (docs/03 §5) — кегль плавно уменьшается под
// потолок итерациями с замером (fit), не ниже 75%; ручное колесо работает
// поверх — его масштаб база, авто только ограничивает долей видео.

import type { ActiveRow } from "../engine/subtitles-engine";
import { baseStyle } from "../defaults";
import { ensureFontFamilyLoaded } from "../fonts";
import { syncTopLayerOnFullscreen } from "./top-layer";
import {
  MARGIN_MAX_PCT,
  PLATE_MAX_SHARE,
  cssFontFamily,
  effectiveScalePct,
  isNarrowBox,
  rowDisplayOrder,
  fitStepPct,
  plateCss,
  plateFontSizeCss,
  rowStyleFor,
  stepScale,
  stepShortsScale,
  mergeStyle,
  visibleRowText,
  type SubtitleStyle,
  type PlateLegacyLook,
} from "./style";

/** Геометрия живой плашки для вшивания (duopulse-327): бокс видео (кегль
 *  плашки в % его высоты — как при просмотре), узкий ли плеер (Shorts —
 *  множитель shortsScalePct уже в кегле) и пропорции САМОГО кадра. */
export interface PlateMetrics {
  boxW: number;
  boxH: number;
  narrow: boolean;
  /** Внутренние размеры медиа (videoWidth/videoHeight), 0 — неизвестны. */
  videoW: number;
  videoH: number;
}

const OVERLAY_ATTR = "data-duopulse-subtitles";
/** Тёмная обводка строк для читаемости на светлом видео (гайд 06 §6: 2px);
 * вкл/выкл — настройка стиля textStroke (карточка 059), цвет неизменен. */
const TEXT_STROKE = "2px rgba(5,8,12,0.85)";
/** Прежний вид подложки десктопа (гайд 06 §6) и размытие кадра под плашкой:
 * градиент — blur(2px), рамка (duopulse-312) — blur(6px): вшитые в видео
 * титры и надписи под строками размываются в пятно. Поля — platePaddingCss
 * стиля (duopulse-318; прежде пиксельные 8×16px — не следовали кеглю). */
const PLATE_LOOK: PlateLegacyLook = {
  borderRadius: "6px",
  backdropFilter: "blur(2px)",
  frameBackdropFilter: "blur(6px)",
};

export interface SubtitlesOverlayOptions {
  /** Shift+колесо над плашкой: шаг сдвига синхронизации (±1) в движок. */
  onOffsetStep?: (direction: number) => void;
  /** Стиль изменился (колесо-размер, панель настроек 3.7) — итоговый стиль
   * наружу (set-state в Core: панель показывает актуальные значения). */
  onStyleChange?: (style: SubtitleStyle) => void;
}

export class SubtitlesOverlay {
  private readonly opts: SubtitlesOverlayOptions;
  private container: HTMLDivElement | null = null;
  private plate: HTMLDivElement | null = null;
  private rowsEl: HTMLDivElement | null = null;
  /** Плашка-верх (duopulse-178): реплики верхнего расположения .ass
   * (\an7/8/9 — знаки/заголовки) отдельной плашкой у верхнего края видео;
   * обычный набор её не занимает (display:none). */
  private topPlate: HTMLDivElement | null = null;
  private topRowsEl: HTMLDivElement | null = null;
  private video: HTMLVideoElement | null = null;
  /** Базовый стиль — дефолты content-слоя + настройки профиля задачи 5.1
   *  (window.__DUOPULSE_DEFAULTS__ от Core; клампы — в baseStyle). */
  private style: SubtitleStyle = baseStyle();
  /** Строки последнего рендера: дифф-обновление текста на месте. */
  private rows: ActiveRow[] = [];
  /** Роль каждой строки основной плашки: индекс дорожки в порядке движка
   *  (стиль строки привязан к роли — оригинал/перевод, а не к месту на
   *  плашке; при swapRows строки меняются местами, цвета остаются своими,
   *  duopulse-181). Параллельно детям rowsEl. */
  private rowRoleIdx: number[] = [];
  /** Прошлый отображаемый список основной плашки (диф текста; при swapRows
   *  отличается от порядка движка — duopulse-181). */
  private bottomDisplay: ActiveRow[] = [];
  /** Эффективный кегль: ручной масштаб, при переполнении авто-уменьшенный
   *  под потолок доли видео (карточка 046); всегда ≤ style.fontScalePct.
   *  В styleInfo наружу отдаётся только ручной — авто-подгон преходящ,
   *  от cue к cue, и не персистится. */
  private autoPct = baseStyle().fontScalePct;
  /** Пересчитать авто-подгон: строки/стиль изменились (геометрия видео —
   * в fit по факту); репозиция без изменений не дёргает layout. */
  private fitDirty = true;
  private lastFitW = 0;
  private lastFitH = 0;
  /** Бокс видео последнего позиционирования и признак узкого плеера
   *  (Shorts, duopulse-327): в узком кегль — fontScalePct × shortsScalePct,
   *  колесо над плашкой крутит множитель Shorts, а не общий кегль. */
  private boxW = 0;
  private boxH = 0;
  private narrow = false;
  private wheelBound = false;
  private repositionBound = false;
  private resizeObserver: ResizeObserver | null = null;

  constructor(opts: SubtitlesOverlayOptions = {}) {
    this.opts = opts;
  }

  /** Показать набор строк поверх видео (или обновить, если уже показан). */
  show(rows: ActiveRow[], video: HTMLVideoElement): void {
    if (rows.length === 0) {
      this.hide();
      return;
    }
    this.ensureDom();
    if (!this.container || !this.rowsEl) return;
    this.observeVideo(video);
    // Перерисовка только при смене набора строк — движок зовёт show/hide по
    // смене активного cue, не на каждый кадр (docs/03 §5 «экономия»).
    this.renderRows(rows);
    this.positionOver(video);
    this.container.style.opacity = "1";
  }

  hide(): void {
    if (this.container) this.container.style.opacity = "0";
  }

  get visible(): boolean {
    return this.container !== null && this.container.style.opacity === "1";
  }

  /** Текущие настройки отображения (диагностика стендов, панель — 3.7). */
  styleInfo(): SubtitleStyle {
    return { ...this.style };
  }

  /** Геометрия живой плашки (вшивание, duopulse-327); null — видео нет или
   *  бокс нулевой (свёрнутое окно). Бокс читается ЖИВЫМ прямоугольником видео,
   *  а не кэшем последнего позиционирования: в скрытой вкладке ResizeObserver
   *  не тикает (рендер-шаги стоят) — ответ download-subs уходил бы с прежней
   *  геометрией после смены размера плеера; кэш — только пока видео отсоединено. */
  metrics(video?: HTMLVideoElement | null): PlateMetrics | null {
    const v = video ?? this.video;
    let boxW = this.boxW;
    let boxH = this.boxH;
    if (v?.isConnected) {
      const r = v.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        boxW = r.width;
        boxH = r.height;
      }
    }
    if (!(boxW > 0) || !(boxH > 0)) return null;
    return {
      boxW,
      boxH,
      narrow: isNarrowBox(boxW, boxH),
      videoW: v?.videoWidth ?? 0,
      videoH: v?.videoHeight ?? 0,
    };
  }

  /** Итоговый ручной кегль, % (duopulse-327): с множителем Shorts в узком
   *  плеере; база авто-подгона и кегль плашки. */
  private get manualPct(): number {
    return effectiveScalePct(this.style, this.narrow);
  }

  /** Изменить настройки отображения (клампы — mergeStyle); применяется к
   * уже созданной плашке немедленно: цвета/обводка перекрашивают строки
   * на месте (карточка 059), без пересоздания узлов. */
  setStyle(patch: Partial<SubtitleStyle>): void {
    const lookChanged =
      patch.originalColor !== undefined ||
      patch.translationColor !== undefined ||
      patch.mutedColor !== undefined ||
      patch.textStroke !== undefined;
    this.style = mergeStyle(this.style, patch);
    // Ручной масштаб — база авто-подгона: стартуем с него, fit при показе
    // уменьшит под потолок (колесо/панель работают поверх, карточка 046).
    this.autoPct = this.manualPct;
    this.fitDirty = true;
    if (this.plate) this.applyPlateStyle();
    // Перестановка строк (duopulse-181): порядок на плашке меняется —
    // пересобираем список (цвета строк при этом остаются ролевыми).
    const orderChanged = patch.swapRows !== undefined;
    if (orderChanged) this.renderRows(this.rows);
    else if (lookChanged) this.applyRowStyles();
    if (this.container && this.video && this.visible) this.positionOver(this.video);
    this.opts.onStyleChange?.(this.styleInfo());
  }

  /** Дифф-обновление строк: при том же составе дорожек (порядок = положение)
   * обновляется только текст — элементы строк живут, пока набор не сменился;
   * контейнер не пересоздаётся никогда (без миганий, docs/03 §5). Строки
   * верхнего расположения (duopulse-178) рендерятся в плашку-верх тем же
   * диффом, отдельным списком. Основная плашка при swapRows (duopulse-181)
   * показывает строки в обратном порядке: стиль каждой строки — по её роли
   * (индексу в порядке движка), а не по месту на плашке. */
  private renderRows(rows: ActiveRow[]): void {
    if (!this.rowsEl) return;
    const bottom = rows.filter((r) => !r.top);
    // Порядок показа (duopulse-181 + duopulse-206): rowDisplayOrder даёт
    // индексы ролей — цвет/вес строки берутся по роли дорожки, а не по месту
    // на плашке; правило — перевод сверху, оригинал снизу; swapRows переворачивает.
    const order = rowDisplayOrder(bottom.map((r) => r.role), this.style.swapRows);
    const display = order.map((i) => bottom[i]);
    this.rowRoleIdx = order;
    this.renderRowsInto(display, this.rowRoleIdx, this.rowsEl, this.bottomDisplay);
    this.bottomDisplay = display;
    if (this.topRowsEl) {
      const topRows = rows.filter((r) => r.top);
      this.renderRowsInto(
        topRows,
        topRows.map((_, i) => i),
        this.topRowsEl,
        this.rows.filter((r) => r.top),
      );
      if (this.topPlate) this.topPlate.style.display = topRows.length > 0 ? "" : "none";
    }
    this.rows = rows;
    this.fitDirty = true; // текст сменился — высота могла измениться
  }

  /** Дифф одного списка строк (плашка = любая): sameShape — те же дорожки в
   * том же порядке, обновляется только текст. roleIdx — ролевой индекс каждой
   * строки (для основной плашки — до перестановки swapRows). */
  private renderRowsInto(
    rows: ActiveRow[],
    roleIdx: number[],
    rowsEl: HTMLDivElement,
    prev: ActiveRow[],
  ): void {
    const sameShape =
      rows.length === prev.length && rows.every((r, i) => r.trackId === prev[i].trackId);
    if (sameShape) {
      rows.forEach((row, i) => {
        const el = rowsEl.children[i] as HTMLElement | undefined;
        const shown = visibleRowText(row.text); // потолок строки, duopulse-200
        if (el && el.textContent !== shown) el.textContent = shown;
      });
    } else {
      rowsEl.replaceChildren(
        ...rows.map((row, i) => {
          const el = document.createElement("div");
          el.className = "duopulse-subtitles-row";
          el.dataset.trackId = row.trackId;
          el.textContent = visibleRowText(row.text); // потолок строки, duopulse-200
          this.applyRowStyle(el, roleIdx[i] ?? i);
          return el;
        }),
      );
    }
  }

  /** Стиль одного элемента строки по номеру дорожки (цвета — из this.style,
   * карточка 059; кегль/вес — словарь гайда 06 §6). */
  private applyRowStyle(el: HTMLElement, index: number): void {
    const rs = rowStyleFor(index, this.style);
    const s = el.style;
    s.color = rs.color;
    s.fontSize = `${rs.fontScale}em`; // относительный кегль (docs/03 §5)
    s.fontWeight = String(rs.weight);
    s.webkitTextStroke = this.style.textStroke ? TEXT_STROKE : "";
    s.paintOrder = "stroke fill"; // обводка за заливкой — глифы не съедает
  }

  /** Перекрасить живые строки после смены вида (карточка 059): без
   * пересоздания узлов — контейнер/строки живут, fade не перезапускается.
   * Ролевой индекс каждой строки — rowRoleIdx (swapRows не меняет цвета). */
  private applyRowStyles(): void {
    if (!this.rowsEl) return;
    for (let i = 0; i < this.rowsEl.children.length; i++) {
      this.applyRowStyle(this.rowsEl.children[i] as HTMLElement, this.rowRoleIdx[i] ?? i);
    }
    this.fitDirty = true; // обводка меняет метрики строк слабо, но честно
  }

  /** Плашка по прямоугольнику видео (fixed): низ/верх по центру, отступ
   * marginPct % высоты видео; максимум 80% ширины видео (гайд 06 §6).
   * Плашка-верх (duopulse-178) всегда у верхнего края с тем же отступом —
   * независим от настройки position основной. */
  private positionOver(video: HTMLVideoElement): void {
    if (!this.container || !this.plate) return;
    const r = video.getBoundingClientRect();
    // Узкий плеер (duopulse-327) узнаём до раннего выхода: скрытый бокс
    // (0×0 — свёрнутое окно) считаем не узким, кегль не меняем.
    this.boxW = r.width;
    this.boxH = r.height;
    this.narrow = isNarrowBox(r.width, r.height);
    if (r.width <= 0 || r.height <= 0) {
      this.hide();
      return;
    }
    const s = this.container.style;
    s.left = `${r.left}px`;
    s.top = `${r.top}px`;
    s.width = `${r.width}px`;
    s.height = `${r.height}px`;
    // Низ/верх — флекс-выравниванием контейнера (top/bottom на flex-элементе
    // не работают), отступ — полем плашки к соответствующему краю.
    const margin = (Math.min(this.style.marginPct, MARGIN_MAX_PCT) / 100) * r.height;
    s.alignItems = this.style.position === "top" ? "flex-start" : "flex-end";
    this.plate.style.marginTop = this.style.position === "top" ? `${margin}px` : "";
    this.plate.style.marginBottom = this.style.position === "bottom" ? `${margin}px` : "";
    if (this.topPlate) this.topPlate.style.top = `${margin}px`;
    this.fit(r.width, r.height);
  }

  /** Авто-уменьшение кегля при переполнении (карточка 046, M5): плашка
   * сверх PLATE_MAX_SHARE высоты видео — кегль уменьшается пропорционально
   * переполнению, итерациями с замером (перенос строк при уменьшении меняет
   * высоту нелинейно), не ниже клампа читаемости 75%. Ручной масштаб — база
   * подгона: колесо/панель задают стартовое значение, авто только ограничивает
   * сверху долей видео. Пересчёт — по смене строк/стиля или геометрии видео. */
  private fit(videoW: number, videoH: number): void {
    if (!this.plate) return;
    if (!this.fitDirty && Math.abs(videoW - this.lastFitW) < 1 && Math.abs(videoH - this.lastFitH) < 1) return;
    this.lastFitW = videoW;
    this.lastFitH = videoH;
    this.fitDirty = false;
    const maxH = videoH * PLATE_MAX_SHARE;
    this.autoPct = this.manualPct;
    this.applyPlateStyle();
    for (let i = 0; i < 4; i++) {
      // Потолок — для каждой плашки своя (общий кегль): верхняя и основная
      // не обязаны переполняться одновременно (duopulse-178).
      const plateH = Math.max(
        this.plate.getBoundingClientRect().height,
        this.topPlate && this.topPlate.style.display !== "none"
          ? this.topPlate.getBoundingClientRect().height
          : 0,
      );
      const next = fitStepPct(plateH, maxH, this.autoPct);
      if (next >= this.autoPct - 0.05) break; // влезает или достигнут кламп читаемости
      this.autoPct = next;
      this.applyPlateStyle();
    }
  }

  private applyPlateStyle(): void {
    if (!this.plate) return;
    // Вид подложки по режиму фона (duopulse-312) и включателю plateEnabled
    // (duopulse-318): градиент гайда 06 §6 по умолчанию, рамка — plateFrame=true.
    const look = plateCss(this.style, PLATE_LOOK);
    for (const p of [this.plate, this.topPlate]) {
      if (!p) continue;
      const st = p.style;
      st.fontSize = plateFontSizeCss(this.autoPct);
      st.fontFamily = cssFontFamily(this.style.fontFamily);
      st.background = look.background;
      st.padding = look.padding;
      st.borderRadius = look.borderRadius;
      st.boxShadow = look.boxShadow;
      st.backdropFilter = look.backdropFilter;
    }
    // Гарнитура (карточка 068): именные сабсеты в контексте страницы не
    // загружены — попросить Core (один запрос на гарнитуру, дальше Set).
    ensureFontFamilyLoaded(this.style.fontFamily);
  }

  private ensureDom(): void {
    if (this.container?.isConnected) return;
    const container = document.createElement("div");
    container.setAttribute(OVERLAY_ATTR, "1");
    const s = container.style;
    s.position = "fixed";
    s.pointerEvents = "none";
    s.zIndex = "2147483647"; // выше контролов плеера, ниже панелей DuoPulse (docs/03 §5)
    s.opacity = "0";
    s.transition = "opacity 80ms"; // docs/03 §5: fade 80 мс, без мигания
    s.display = "flex";
    s.alignItems = "flex-end"; // низ по умолчанию; верх — positionOver
    s.justifyContent = "center";
    s.containerType = "size"; // кегль в cqw: плашка масштабируется с плеером
    const plate = document.createElement("div");
    const p = plate.style;
    // Базовая геометрия плашки — общая с плашкой-верх (duopulse-178).
    const base = (st: CSSStyleDeclaration): void => {
      st.maxWidth = "80%"; // гайд 06 §6
      // Фон/поля/радиус/обводка/размытие — applyPlateStyle: режим фона (duopulse-312)
      st.textAlign = "center";
      st.whiteSpace = "pre-wrap"; // многострочные cue
      st.lineHeight = "1.3";
    };
    base(p);
    const rows = document.createElement("div");
    const r = rows.style;
    r.display = "flex";
    r.flexDirection = "column";
    r.gap = "0.22em"; // разделитель строк набора (гайд 06 §6 разделителей не задаёт)
    plate.appendChild(rows);
    container.appendChild(plate);
    // Плашка-верх (duopulse-178): та же геометрия/стиль, абсолютное
    // позиционирование у верхнего края контейнера (скрыта до первых строк).
    const topPlate = document.createElement("div");
    base(topPlate.style);
    const tp = topPlate.style;
    tp.position = "absolute";
    tp.left = "50%";
    tp.transform = "translateX(-50%)";
    tp.top = "0px"; // позицию обновляет positionOver (отступ marginPct)
    tp.display = "none";
    const topRows = document.createElement("div");
    const tr = topRows.style;
    tr.display = "flex";
    tr.flexDirection = "column";
    tr.gap = "0.22em";
    topPlate.appendChild(topRows);
    container.appendChild(topPlate);
    document.documentElement.appendChild(container);
    this.container = container;
    this.plate = plate;
    this.rowsEl = rows;
    this.topPlate = topPlate;
    this.topRowsEl = topRows;
    this.applyPlateStyle();
    this.bindReposition();
    this.bindWheel();
  }

  /** Геометрия плашки следует за видео: ресайз окна, скролл страницы,
   * полноэкранный/театральный режимы (docs/03 §10) — без пересчёта строк. */
  private bindReposition(): void {
    if (this.repositionBound) return;
    this.repositionBound = true;
    const reposition = (): void => {
      if (this.video && this.container?.isConnected) this.positionOver(this.video);
    };
    window.addEventListener("resize", reposition, { passive: true });
    window.addEventListener("scroll", reposition, { passive: true, capture: true });
    // Полноэкранный режим (duopulse-232): сначала top layer (popover поверх
    // фулскрин-элемента — без него плашка за ::backdrop), затем геометрия —
    // дважды: layout фулскрина устаканивается асинхронно, ранний замер даёт
    // прежний прямоугольник.
    document.addEventListener(
      "fullscreenchange",
      () => {
        if (this.container?.isConnected) syncTopLayerOnFullscreen(this.container);
        reposition();
        requestAnimationFrame(() => reposition());
      },
      { passive: true },
    );
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(reposition);
    }
  }

  /** Колесо над плашкой: размер (Shift — сдвиг, docs/03 §8). Плашка
   * pointer-events:none, поэтому попадание считается по её прямоугольнику;
   * событие гасится, чтобы страница под плашкой не скроллилась. */
  private bindWheel(): void {
    if (this.wheelBound) return;
    this.wheelBound = true;
    window.addEventListener(
      "wheel",
      (e) => {
        if (!this.plate || !this.visible || this.rows.length === 0) return;
        if (e.ctrlKey || e.metaKey || e.altKey) return; // зум браузера не трогаем
        const r = this.plate.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        const direction = e.deltaY < 0 ? 1 : -1;
        if (e.shiftKey) this.opts.onOffsetStep?.(direction);
        else this.stepFontSize(direction);
      },
      { capture: true, passive: false },
    );
  }

  /** Шаг кегля колесом над плашкой (docs/03 §5): ±10%. В узком плеере
   *  (Shorts, duopulse-327) крутит отдельный множитель shortsScalePct —
   *  общий кегль обычных видео не трогает. */
  stepFontSize(direction: number): void {
    if (this.narrow) {
      this.setStyle({ shortsScalePct: stepShortsScale(this.style.shortsScalePct, direction) });
    } else {
      this.setStyle({ fontScalePct: stepScale(this.style.fontScalePct, direction) });
    }
  }

  /** Отслеживание CSS-бокса видео (fullscreen/театр/миниплеер) — после
   * первого показа; наблюдатель переживает смены видео без подписок. */
  observeVideo(video: HTMLVideoElement): void {
    if (this.resizeObserver && this.video === video) return;
    this.video = video;
    this.resizeObserver?.disconnect();
    this.resizeObserver?.observe(video);
  }
}

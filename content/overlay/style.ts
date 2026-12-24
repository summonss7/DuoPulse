// Стиль плашки субтитров (задача 3.4): настройки + чистые функции для тестов.
// Фирменный вид — гайд 06 §6 (плашка-градиент, строки оригинал/перевод/
// приглушённые), поведение (позиция, колесо-размер 10–300% шаг 10 — duopulse-318 расширил вниз, прежде 75–300) — docs/03 §5.
// Модель SubtitleStyle входит в SubtitlesState (docs/03 §6); панель настроек и
// персистентность (subtitles.set_style IPC) — задачи 3.5–3.7, здесь — дефолты,
// клампы и словарь стилей строк.
//
// Карточка duopulse-059: цвета строк (оригинал/перевод/третьи) и подложки,
// обводка вкл/выкл — настраиваются панелью «duo» (пресеты вида — в chrome-слое
// src/subtitles-panel/look-presets.ts, применяются патчем сюда), дефолты —
// настройки профиля (settings::content_defaults_script). Все цвета — hex
// #rrggbb (канонизация в clampColor: #RGB и uppercase допустимы на входе).

/** Настройки отображения субтитров (docs/03 §6: размер, позиция, прозрачность,
 * цвета строк и подложки, обводка — duopulse-059; гарнитура — duopulse-068). */
export interface SubtitleStyle {
  /** Масштаб кегля, %: 10–300, шаг 10 (колесо мыши, docs/03 §5). Диапазон
   * от 10% и дефолт 75% — duopulse-318 (пожелание «не только от 75 — сделай
   * от 10 до 300, по умолчанию 75%»; прежде 75–300, дефолт 100). */
  fontScalePct: number;
  /** Гарнитура плашки: значение FONT_FAMILY_VALUES (карточка 068; сабсеты
   * доставляет Core по запросу fonts.ts — font-request/font-data). */
  fontFamily: string;
  /** Позиция плашки: низ (по умолчанию) или верх (docs/03 §5). */
  position: "bottom" | "top";
  /** Отступ от края видео, % его высоты (docs/03 §5 «отступ»). */
  marginPct: number;
  /** Непрозрачность подложки, 0–1: диапазон от нуля, дефолт 0,55
   * (duopulse-318; гайд 06 §6: 0,78, прежде пол 0,2). */
  plateOpacity: number;
  /** Цвет строки оригинала, hex #rrggbb (гайд 06 §6: белый). */
  originalColor: string;
  /** Цвет строки перевода, hex #rrggbb (гайд 06 §6: фирменный лайм). */
  translationColor: string;
  /** Цвет третьей и далее строк, hex #rrggbb (прозрачность 0.75 — здесь же). */
  mutedColor: string;
  /** Цвет подложки-плашки, hex #rrggbb (база градиента, гайд 06 §6). */
  plateColor: string;
  /** Тёмная обводка строк для читаемости на светлом видео (гайд 06 §6). */
  textStroke: boolean;
  /** Перевернуть порядок строк: перевод выше оригинала (duopulse-181 —
   * быстрый обмен местами; цвета/веса остаются привязаны к ролям дорожек). */
  swapRows: boolean;
  /** Замкнутая рамка вокруг строк (duopulse-312, жалоба «пишут роли и
   * служебную информацию в фильмах — плохо видно субтитры и перевод»):
   * сплошной плотный фон по всему периметру + обводка по кругу + сильнее
   * размытие кадра под плашкой — строки заметны на фоне титров и надписей
   * в самом видео. Выкл — прежний градиент подложки (гайд 06 §6),
   * растворяющийся к нижнему краю. Дефолт — выкл (duopulse-318: хозяин
   * просил плотную рамку по умолчанию выключенной; с 312 по 317 была вкл). */
  plateFrame: boolean;
  /** Подложка включена (duopulse-318, «возможность отключить подложку»):
   * выкл — прозрачный фон без обводки, тени и размытия кадра, строки с
   * их собственной обводкой textStroke. Дефолт — вкл. */
  plateEnabled: boolean;
  /** Поля подложки — насколько рамка выходит за буквы, % от прежних полей
   * (duopulse-318): 0–200, дефолт 50 — «в два раза ближе к буквам, чем
   * сейчас»; 100 — как было (0.28em 0.65em, duopulse-316). */
  platePaddingPct: number;
  /** Кегль в Shorts, % от обычного кегля (duopulse-327: «в шортсах масштаб
   * субтитров отдельно регулировать от обычных видео; на 50% больше, чем
   * сейчас»): множитель поверх fontScalePct — действует только в УЗКОМ
   * плеере (бокс видео выше своей ширины: колонка Shorts, вертикальный
   * ролик), где кегль держится по ширине и без него втрое мельче обычного
   * видео. 50–300, шаг 10, дефолт 150. */
  shortsScalePct: number;
}

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = {
  fontScalePct: 75,
  fontFamily: "Inter",
  position: "bottom",
  marginPct: 6,
  plateOpacity: 0.55,
  originalColor: "#ffffff",
  translationColor: "#bdfe4f",
  mutedColor: "#ffffff",
  plateColor: "#0a0e17",
  textStroke: true,
  swapRows: false,
  plateFrame: false,
  plateEnabled: true,
  platePaddingPct: 50,
  shortsScalePct: 150,
};

/** Нижняя граница кегля — 10% (duopulse-318: прежде 75 — «читаемость»; хозяин просил от 10). */
export const SCALE_MIN_PCT = 10;
export const SCALE_MAX_PCT = 300;
export const SCALE_STEP_PCT = 10;
/** Границы множителя Shorts (duopulse-327): 50–300%, шаг — кегля (10). */
export const SHORTS_SCALE_MIN_PCT = 50;
export const SHORTS_SCALE_MAX_PCT = 300;
export const MARGIN_MAX_PCT = 25;
/** Потолок полей подложки, % от прежних (duopulse-318): 200 — вдвое шире бывшей. */
export const PLATE_PADDING_MAX_PCT = 200;

/** Гарнитуры плашки (карточка 068): только фирменные с кириллическими
 * сабсетами (src/theme/fonts: Inter, JetBrains Mono — cyrillic+latin,
 * Space Grotesk кириллицы не имеет) плюс системная без доставки. */
export const FONT_FAMILY_VALUES = ["Inter", "JetBrains Mono", "system"] as const;

/** CSS-строка font-family для значения стиля: именная гарнитура с системным
 * фолбэком (пока сабсет не дошёл / глиф вне диапазонов), «system» — чисто
 * системный стек. */
export function cssFontFamily(family: string): string {
  if (family === "JetBrains Mono") return `'JetBrains Mono', Consolas, 'Courier New', monospace`;
  if (family === "system") return `system-ui, 'Segoe UI', sans-serif`;
  return `Inter, 'Segoe UI', system-ui, sans-serif`; // Inter — дефолт
}

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

/** Число из патча (NaN/строки/прочий мусор тест-хука и IPC — не число). */
const numOf = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;

/** Цвет из патча: #RGB/#RRGGBB → канонический #rrggbb; прочий мусор —
 * fallback (тест-хук/IPC/старые settings.json без новых полей). */
export function clampColor(v: unknown, fallback: string): string {
  if (typeof v !== "string") return fallback;
  const s = v.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  }
  return fallback;
}

/** hex #rrggbb → rgba(...): прозрачность строк-«приглушённых» и градиента. */
export function hexToRgba(hex: string, alpha: number): string {
  const h = clampColor(hex, "#000000");
  const r = parseInt(h.slice(1, 3), 16);
  const g = parseInt(h.slice(3, 5), 16);
  const b = parseInt(h.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${clamp(alpha, 0, 1).toFixed(3)})`;
}

/** Применить патч настроек с клампами (чужие типы и поля игнорируются). */
export function mergeStyle(base: SubtitleStyle, patch: Partial<SubtitleStyle>): SubtitleStyle {
  return {
    fontScalePct: clamp(Math.round(numOf(patch.fontScalePct, base.fontScalePct)), SCALE_MIN_PCT, SCALE_MAX_PCT),
    fontFamily: (FONT_FAMILY_VALUES as readonly string[]).includes(patch.fontFamily as string)
      ? (patch.fontFamily as string)
      : base.fontFamily,
    position: patch.position === "top" || patch.position === "bottom" ? patch.position : base.position,
    marginPct: clamp(Math.round(numOf(patch.marginPct, base.marginPct)), 0, MARGIN_MAX_PCT),
    plateOpacity: clamp(numOf(patch.plateOpacity, base.plateOpacity), 0, 1),
    originalColor: clampColor(patch.originalColor, base.originalColor),
    translationColor: clampColor(patch.translationColor, base.translationColor),
    mutedColor: clampColor(patch.mutedColor, base.mutedColor),
    plateColor: clampColor(patch.plateColor, base.plateColor),
    textStroke: typeof patch.textStroke === "boolean" ? patch.textStroke : base.textStroke,
    swapRows: typeof patch.swapRows === "boolean" ? patch.swapRows : base.swapRows,
    plateFrame: typeof patch.plateFrame === "boolean" ? patch.plateFrame : base.plateFrame,
    plateEnabled: typeof patch.plateEnabled === "boolean" ? patch.plateEnabled : base.plateEnabled,
    platePaddingPct: clamp(
      Math.round(numOf(patch.platePaddingPct, base.platePaddingPct)),
      0,
      PLATE_PADDING_MAX_PCT,
    ),
    shortsScalePct: clamp(
      Math.round(numOf(patch.shortsScalePct, base.shortsScalePct)),
      SHORTS_SCALE_MIN_PCT,
      SHORTS_SCALE_MAX_PCT,
    ),
  };
}

/** Порядок показа строк основной плашки (duopulse-181 + duopulse-206).
 * Правило хозяина duopulse-206: ПЕРЕВОД — всегда верхняя строка (русское
 * видео — английский сверху, иностранное — русский сверху), оригинал —
 * нижней. Роль строки — role дорожки (original/translation), не язык:
 * ASR и файловые дорожки — оригиналы, tlang/облачные — переводы; внутри
 * групп порядок движка сохраняется (устойчивая сортировка). swapRows
 * (duopulse-181) переворачивает ИТОГОВЫЙ порядок — ручная перестановка
 * поверх правила. Возвращает индексы исходного массива строк: стиль строки
 * берётся по её роли — map-элемент параллелен отображаемому списку. */
export function rowDisplayOrder(
  roles: readonly ("original" | "translation" | undefined)[],
  swap: boolean,
): number[] {
  const idx = Array.from({ length: roles.length }, (_, i) => i);
  const ordered = idx.sort((a, b) => Number(roles[b] === "translation") - Number(roles[a] === "translation"));
  return swap ? ordered.reverse() : ordered;
}

/** Шаг масштаба колесом: direction > 0 — крупнее; границы 10–300 (docs/03 §5;
 * duopulse-318 расширил вниз с 75). */
export function stepScale(currentPct: number, direction: number): number {
  const stepped = Math.round((currentPct + (direction > 0 ? SCALE_STEP_PCT : -SCALE_STEP_PCT)) / SCALE_STEP_PCT) * SCALE_STEP_PCT;
  return clamp(stepped, SCALE_MIN_PCT, SCALE_MAX_PCT);
}

/** Шаг множителя Shorts колесом в узком плеере (duopulse-327): тот же шаг
 * кегля 10, границы 50–300. */
export function stepShortsScale(currentPct: number, direction: number): number {
  const stepped = Math.round((currentPct + (direction > 0 ? SCALE_STEP_PCT : -SCALE_STEP_PCT)) / SCALE_STEP_PCT) * SCALE_STEP_PCT;
  return clamp(stepped, SHORTS_SCALE_MIN_PCT, SHORTS_SCALE_MAX_PCT);
}

/** Узкий плеер (Shorts, duopulse-327): бокс видео выше своей ширины. Кегль
 * плашки держится по ШИРИНЕ бокса (2.6cqw < 4.6cqh) — колонка Shorts даёт
 * втрое меньший кегль, чем обычное видео во весь плеер; вертикальный ролик
 * на обычной странице (плеер широкий, кадр в pillarbox) узким не считается —
 * там кегль обычный. Нулевая/мусорная геометрия — не узкий. */
export function isNarrowBox(boxW: number, boxH: number): boolean {
  return boxW > 0 && boxH > 0 && boxH > boxW;
}

/** Итоговый масштаб кегля плашки, % (duopulse-327): ручной fontScalePct, в
 * узком плеере — × shortsScalePct/100, в границах кегля 10–300 (как
 * plateFontSizeCss). База авто-подгона плашки и кегль вшивания. */
export function effectiveScalePct(
  style: Pick<SubtitleStyle, "fontScalePct" | "shortsScalePct">,
  narrow: boolean,
): number {
  const base = clamp(Math.round(numOf(style.fontScalePct, DEFAULT_SUBTITLE_STYLE.fontScalePct)), SCALE_MIN_PCT, SCALE_MAX_PCT);
  const multiplier = narrow
    ? clamp(numOf(style.shortsScalePct, DEFAULT_SUBTITLE_STYLE.shortsScalePct), SHORTS_SCALE_MIN_PCT, SHORTS_SCALE_MAX_PCT) / 100
    : 1;
  return clamp(base * multiplier, SCALE_MIN_PCT, SCALE_MAX_PCT);
}

/** Базовый кегль плашки до ручного масштаба, px (формула plateFontSizeCss):
 * clamp(9px, min(2.6cqw, 4.6cqh), 34px) от бокса видео. */
export const PLATE_FONT_MIN_PX = 9;
export const PLATE_FONT_MAX_PX = 34;
export function plateBaseFontPx(boxW: number, boxH: number): number {
  return Math.max(
    PLATE_FONT_MIN_PX,
    Math.min(Math.min(0.026 * boxW, 0.046 * boxH), PLATE_FONT_MAX_PX),
  );
}

/** Кегль плашки в процентах ВЫСОТЫ бокса видео (вшивание, duopulse-327):
 * ручной кегль (без преходящего авто-подгона) относительно кадра — вшитые
 * строки занимают в файле ту же долю высоты, что плашка при просмотре.
 * Нулевая высота — undefined (вызывающий — прежняя формула 5% канвы). */
export function plateFontHeightPct(boxW: number, boxH: number, scalePct: number): number | undefined {
  if (!(boxW > 0) || !(boxH > 0)) return undefined;
  return (plateBaseFontPx(boxW, boxH) * (clamp(scalePct, SCALE_MIN_PCT, SCALE_MAX_PCT) / 100) * 100) / boxH;
}

/** Потолок плашки — доля высоты видео (карточка 046, docs/03 §5): при
 * превышении кегль строк плавно уменьшается (перенос длинных cue остаётся). */
export const PLATE_MAX_SHARE = 0.5;

/** Потолок ОДНОЙ строки набора (duopulse-200, «субтитры на весь экран»):
 * переводы tlang дорожек-ASR и лирика приходят «окнами» — cue по много строк
 * на десятки секунд; pre-wrap рендерил их целиком, плашка росла до потолка
 * доли видео и выше. Показ — хвост cue (речь всегда вперёд): последние
 * MAX_ROW_LINES строк / MAX_ROW_CHARS символов, обрезка помечается «…».
 * Двухстрочные диалоги и обычные реплики проходят без изменений. */
export const MAX_ROW_LINES = 3;
export const MAX_ROW_CHARS = 240;

/** Видимый текст строки плашки: cue длиннее потолка обрезается с хвоста
 * (последние строки/символы, обрез по границе слова) с меткой «…» спереди. */
export function visibleRowText(text: string): string {
  const norm = text.replace(/\r\n?/g, "\n");
  if (norm.length <= MAX_ROW_CHARS) {
    const lines = norm.split("\n");
    if (lines.length <= MAX_ROW_LINES) return norm;
    return `…${lines.slice(-MAX_ROW_LINES).join("\n").trimStart()}`;
  }
  let tail = norm.slice(-MAX_ROW_CHARS).replace(/^\S+\s/, ""); // без полуслова
  const nl = tail.split("\n");
  if (nl.length > MAX_ROW_LINES) tail = nl.slice(-MAX_ROW_LINES).join("\n");
  const out = `…${tail.trimStart()}`;
  return out.trim() === "…" ? "" : out;
}

/** Шаг авто-подгона кегля под потолок плашки (карточка 046): текущий кегль
 * pct даёт высоту plateH при потолке maxH — вернуть кегль в пропорции
 * maxH/plateH. Геометрия плашки em-линейна (поля — в em, duopulse-318),
 * поэтому итерации с замером сходятся за 2–3 шага; ниже клампа диапазона
 * (SCALE_MIN_PCT) не идём — пол 10% не выше любого допустимого запрошенного
 * кегля, подгон никогда не укрупняет плашку (duopulse-318 расширил диапазон
 * вниз: прежний пол 75% мог оказаться ВЫШЕ запрошенного кегля). Без
 * переполнения кегль не меняется; некорректная геометрия (≤0) — тоже. */
export function fitStepPct(plateH: number, maxH: number, pct: number): number {
  if (!(plateH > 0) || !(maxH > 0) || plateH <= maxH) return pct;
  return clamp((pct * maxH) / plateH, SCALE_MIN_PCT, SCALE_MAX_PCT);
}

/** Стиль строки набора по её номеру (гайд 06 §6): оригинал — 100% кегля и
 * вес 500, перевод — 85%/400, третья и далее — 75% кегля с прозрачностью 75%.
 * Цвета — из настроек стиля (карточка 059); веса/кегли фиксированы. */
export interface RowStyle {
  color: string;
  fontScale: number;
  weight: number;
}

export function rowStyleFor(index: number, style: Pick<SubtitleStyle,
  "originalColor" | "translationColor" | "mutedColor">): RowStyle {
  if (index <= 0) return { color: clampColor(style.originalColor, "#ffffff"), fontScale: 1, weight: 500 };
  if (index === 1) return { color: clampColor(style.translationColor, "#bdfe4f"), fontScale: 0.85, weight: 400 };
  return { color: hexToRgba(clampColor(style.mutedColor, "#ffffff"), 0.75), fontScale: 0.75, weight: 400 };
}

/** Подложка-плашка: полупрозрачный градиент цвета подложки → прозрачный по
 * вертикали (гайд 06 §6, два стопа сверху вниз; база — настраиваемая, 059). */
export function plateBackground(opacity: number, plateColor: string): string {
  return `linear-gradient(${hexToRgba(plateColor, opacity)}, ${hexToRgba(plateColor, 0)})`;
}

/** Прежний вид подложки конкретной платформы (геометрия гайда 06 §6 и
 * размытие кадра под плашкой): десктоп — радиус 6px, blur(2px); мобильная
 * ветка — радиус в em, без blur (над iframe с видео это перерисовка каждого
 * кадра). Поля — не здесь: общие для платформ и режимов, platePaddingCss
 * (duopulse-318; прежде десктоп держал в градиенте пиксельные 8×16px — они
 * не следовали ни кеглю плашки, ни настройке полей). */
export interface PlateLegacyLook {
  borderRadius: string;
  backdropFilter: string;
  /** Размытие в режиме рамки: сильнее прежнего — вшитые в видео титры под
   * строками размываются в пятно и не конкурируют с текстом плашки. */
  frameBackdropFilter: string;
}

/** Стили подложки плашки по режиму фона (duopulse-312) — всё, что задаёт
 * вид рамки, одним объектом: plateFrame — сплошной цвет подложки без
 * растворения к краю, обводка им же по кругу (кольцо box-shadow без
 * сдвига: 0.1em кегля, растёт с плашкой, геометрию не меняет), мягкая
 * тень наружу, размытие кадра frameBackdropFilter; выкл — градиент гайда
 * 06 §6 с геометрией legacy, без обводки и тени; plateEnabled=false (duopulse-318)
 * — подложки нет вовсе: прозрачный фон без обводки, тени и размытия.
 * Поля — общие для режимов: platePaddingCss. */
export interface PlateCss {
  background: string;
  padding: string;
  borderRadius: string;
  boxShadow: string;
  backdropFilter: string;
}

/** Прозрачность рамки (duopulse-316, жалоба «перекрывает много
 * пространства»): сплошной фон рамки на 15% прозрачнее градиента при том
 * же значении plateOpacity — сплошная заливка без растворения к краю
 * визуально плотнее градиента, «чуть больше прозрачности +15%» держим
 * здесь одним коэффициентом (вшивание в видео повторяет его в ass.rs). */
export const FRAME_OPACITY_FACTOR = 0.85;

/** Поля подложки «как было» до duopulse-318, em кегля плашки (рамка с
 * duopulse-316: вертикаль 0.28em, горизонталь 0.65em): 100% настройки
 * platePaddingPct. */
const PLATE_PAD_V_EM = 0.28;
const PLATE_PAD_H_EM = 0.65;

/** Поля подложки (duopulse-318, «на сколько рамка выходит за буквы»):
 * platePaddingPct — процент от прежних полей (50 — дефолт, «в два раза
 * ближе к буквам»), в em кегля плашки — следуют размеру и в градиенте, и
 * в рамке. Три знака после точки без хвостовых нулей (0.14em 0.325em);
 * клампы и мусор — как mergeStyle (не число — дефолт 50). */
export function platePaddingCss(platePaddingPct: number): string {
  const factor =
    clamp(numOf(platePaddingPct, DEFAULT_SUBTITLE_STYLE.platePaddingPct), 0, PLATE_PADDING_MAX_PCT) / 100;
  const em = (base: number): string => String(Number((base * factor).toFixed(3)));
  return `${em(PLATE_PAD_V_EM)}em ${em(PLATE_PAD_H_EM)}em`;
}

export function plateCss(
  style: Pick<
    SubtitleStyle,
    "plateOpacity" | "plateColor" | "plateFrame" | "plateEnabled" | "platePaddingPct"
  >,
  legacy: PlateLegacyLook,
): PlateCss {
  const color = clampColor(style.plateColor, "#0a0e17");
  const padding = platePaddingCss(style.platePaddingPct);
  const borderRadius = style.plateFrame ? "0.6em" : legacy.borderRadius;
  // Подложка выкл (duopulse-318): нет ни фона, ни обводки с тенью, ни размытия
  // кадра — в любом режиме; поля держим (текст не сдвигается при переключении).
  // Нет поля (старый бандл) — как вкл.
  if (style.plateEnabled === false) {
    return { background: "none", padding, borderRadius, boxShadow: "", backdropFilter: "none" };
  }
  if (!style.plateFrame) {
    return {
      background: plateBackground(style.plateOpacity, color),
      padding,
      borderRadius,
      boxShadow: "",
      backdropFilter: legacy.backdropFilter,
    };
  }
  // Непрозрачность 0 (duopulse-318: диапазон от нуля) — подложки нет: кольцо
  // обводки и тень гаснут вместе с фоном, иначе «0%» оставлял контур.
  const ring = style.plateOpacity > 0;
  return {
    background: hexToRgba(color, style.plateOpacity * FRAME_OPACITY_FACTOR),
    padding,
    borderRadius,
    boxShadow: ring
      ? `0 0 0 0.1em ${hexToRgba(color, 1)}, 0 0.12em 0.45em ${hexToRgba(color, 0.55)}`
      : "",
    backdropFilter: legacy.frameBackdropFilter,
  };
}

/** Базовый кегль плашки: от ширины И высоты видео (container query units —
 * плашка масштабируется вместе с плеером) × эффективный масштаб (ручной
 * колесо/панель, при переполнении — авто-уменьшенный, карточка 046;
 * docs/03 §5: относительные размеры строк сохраняются, кегль общий).
 * duopulse-316 (жалоба «в маленьком окне субтитры на пол экрана»): кегль
 * следует и высоте кадра — прежний clamp брался только от ширины и не
 * ужимался ниже 14px, в свёрнутом окне плашка съедала пол экрана; пол 9px
 * даёт плашке ужаться вместе с окном. */
export function plateFontSizeCss(fontScalePct: number): string {
  const scale = (clamp(fontScalePct, SCALE_MIN_PCT, SCALE_MAX_PCT) / 100).toFixed(2);
  return `calc(clamp(${PLATE_FONT_MIN_PX}px, min(2.6cqw, 4.6cqh), ${PLATE_FONT_MAX_PX}px) * ${scale})`;
}

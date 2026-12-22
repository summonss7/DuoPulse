// Стиль плашки субтитров (задача 3.4): настройки + чистые функции для тестов.
// Фирменный вид — гайд 06 §6 (плашка-градиент, строки оригинал/перевод/
// приглушённые), поведение (позиция, колесо-размер 75–300% шаг 10) — docs/03 §5.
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
  /** Масштаб кегля, %: 75–300, шаг 10 (колесо мыши, docs/03 §5). */
  fontScalePct: number;
  /** Гарнитура плашки: значение FONT_FAMILY_VALUES (карточка 068; сабсеты
   * доставляет Core по запросу fonts.ts — font-request/font-data). */
  fontFamily: string;
  /** Позиция плашки: низ (по умолчанию) или верх (docs/03 §5). */
  position: "bottom" | "top";
  /** Отступ от края видео, % его высоты (docs/03 §5 «отступ»). */
  marginPct: number;
  /** Непрозрачность подложки-градиента, 0–1 (гайд 06 §6: 0,78). */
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
   * растворяющийся к нижнему краю. */
  plateFrame: boolean;
}

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = {
  fontScalePct: 100,
  fontFamily: "Inter",
  position: "bottom",
  marginPct: 6,
  plateOpacity: 0.78,
  originalColor: "#ffffff",
  translationColor: "#bdfe4f",
  mutedColor: "#ffffff",
  plateColor: "#0a0e17",
  textStroke: true,
  swapRows: false,
  plateFrame: true,
};

export const SCALE_MIN_PCT = 75;
export const SCALE_MAX_PCT = 300;
export const SCALE_STEP_PCT = 10;
export const MARGIN_MAX_PCT = 25;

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
    plateOpacity: clamp(numOf(patch.plateOpacity, base.plateOpacity), 0.2, 1),
    originalColor: clampColor(patch.originalColor, base.originalColor),
    translationColor: clampColor(patch.translationColor, base.translationColor),
    mutedColor: clampColor(patch.mutedColor, base.mutedColor),
    plateColor: clampColor(patch.plateColor, base.plateColor),
    textStroke: typeof patch.textStroke === "boolean" ? patch.textStroke : base.textStroke,
    swapRows: typeof patch.swapRows === "boolean" ? patch.swapRows : base.swapRows,
    plateFrame: typeof patch.plateFrame === "boolean" ? patch.plateFrame : base.plateFrame,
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

/** Шаг масштаба колесом: direction > 0 — крупнее; границы 75–300 (docs/03 §5). */
export function stepScale(currentPct: number, direction: number): number {
  const stepped = Math.round((currentPct + (direction > 0 ? SCALE_STEP_PCT : -SCALE_STEP_PCT)) / SCALE_STEP_PCT) * SCALE_STEP_PCT;
  return clamp(stepped, SCALE_MIN_PCT, SCALE_MAX_PCT);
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
 * maxH/plateH. Геометрия плашки em-линейна (паддинг 16px — малая нелинейность),
 * поэтому итерации с замером сходятся за 2–3 шага; ниже клампа читаемости 75%
 * не идём — лучше выйти за долю, чем потерять читаемость. Без переполнения
 * кегль не меняется; некорректная геометрия (≤0) — тоже. */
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
 * размытие кадра под плашкой): десктоп — паддинг 8×16px, радиус 6px,
 * blur(2px); мобильная ветка — те же в em, без blur (над iframe с видео
 * это перерисовка каждого кадра). */
export interface PlateLegacyLook {
  padding: string;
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
 * тень наружу, поля в em (текст не липнет к краю), размытие кадра
 * frameBackdropFilter; выкл — градиент гайда 06 §6 с геометрией legacy,
 * без обводки и тени. */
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

export function plateCss(
  style: Pick<SubtitleStyle, "plateOpacity" | "plateColor" | "plateFrame">,
  legacy: PlateLegacyLook,
): PlateCss {
  const color = clampColor(style.plateColor, "#0a0e17");
  if (!style.plateFrame) {
    return {
      background: plateBackground(style.plateOpacity, color),
      padding: legacy.padding,
      borderRadius: legacy.borderRadius,
      boxShadow: "",
      backdropFilter: legacy.backdropFilter,
    };
  }
  return {
    background: hexToRgba(color, style.plateOpacity * FRAME_OPACITY_FACTOR),
    padding: "0.28em 0.65em",
    borderRadius: "0.6em",
    boxShadow: `0 0 0 0.1em ${hexToRgba(color, 1)}, 0 0.12em 0.45em ${hexToRgba(color, 0.55)}`,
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
  return `calc(clamp(9px, min(2.6cqw, 4.6cqh), 34px) * ${scale})`;
}

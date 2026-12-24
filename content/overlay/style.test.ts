// Юнит-тесты стиля плашки (задача 3.4): клампы настроек, шаг колесом,
// стили строк по гайду 06 §6, градиент подложки, кегль от масштаба,
// авто-подгон кегля при переполнении (карточка 046); цвета строк/плашки
// и обводка (карточка duopulse-059).
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SUBTITLE_STYLE,
  FONT_FAMILY_VALUES,
  MARGIN_MAX_PCT,
  PLATE_MAX_SHARE,
  PLATE_PADDING_MAX_PCT,
  SCALE_MAX_PCT,
  SCALE_MIN_PCT,
  clampColor,
  cssFontFamily,
  fitStepPct,
  hexToRgba,
  mergeStyle,
  plateBackground,
  plateCss,
  plateFontSizeCss,
  platePaddingCss,
  rowDisplayOrder,
  rowStyleFor,
  stepScale,
  stepShortsScale,
  effectiveScalePct,
  isNarrowBox,
  plateBaseFontPx,
  plateFontHeightPct,
  visibleRowText,
  type PlateLegacyLook,
  type SubtitleStyle,
} from "./style";

describe("Shorts: отдельный множитель кегля (duopulse-327)", () => {
  it("дефолт 150% — в узком плеере кегль в полтора раза больше прежнего, обычное видео не тронуто", () => {
    expect(DEFAULT_SUBTITLE_STYLE.shortsScalePct).toBe(150);
    expect(effectiveScalePct(DEFAULT_SUBTITLE_STYLE, false)).toBe(75);
    expect(effectiveScalePct(DEFAULT_SUBTITLE_STYLE, true)).toBe(112.5);
    // 100% — как было до карточки; множитель = ровно отношение кеглей
    const before = mergeStyle(DEFAULT_SUBTITLE_STYLE, { shortsScalePct: 100 });
    expect(effectiveScalePct(before, true)).toBe(75);
    // верхняя граница кегля — как plateFontSizeCss (300)
    expect(effectiveScalePct(mergeStyle(DEFAULT_SUBTITLE_STYLE, { fontScalePct: 250 }), true)).toBe(300);
  });

  it("mergeStyle клампит 50–300, мусор — дефолт; старый settings.json без поля — 150", () => {
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { shortsScalePct: 9999 }).shortsScalePct).toBe(300);
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { shortsScalePct: 1 }).shortsScalePct).toBe(50);
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { shortsScalePct: "x" as unknown as number }).shortsScalePct).toBe(150);
    const legacy = { fontScalePct: 100 } as Partial<SubtitleStyle>;
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, legacy).shortsScalePct).toBe(150);
  });

  it("stepShortsScale — шаг 10, границы 50–300 (колесо в Shorts)", () => {
    expect(stepShortsScale(150, 1)).toBe(160);
    expect(stepShortsScale(150, -1)).toBe(140);
    expect(stepShortsScale(300, 1)).toBe(300);
    expect(stepShortsScale(50, -1)).toBe(50);
  });

  it("узкий бокс — выше своей ширины (колонка Shorts); обычный плеер и pillarbox — нет", () => {
    expect(isNarrowBox(480, 850)).toBe(true);
    expect(isNarrowBox(400, 400)).toBe(false);
    expect(isNarrowBox(1280, 720)).toBe(false);
    expect(isNarrowBox(0, 0)).toBe(false);
    expect(isNarrowBox(-1, 500)).toBe(false);
  });

  it("базовый кегль бокса = формула plateFontSizeCss: по ширине в узком, по высоте в обычном", () => {
    expect(plateBaseFontPx(480, 850)).toBeCloseTo(12.48, 5); // 2.6cqw < 4.6cqh
    expect(plateBaseFontPx(1280, 720)).toBeCloseTo(33.12, 5); // 4.6cqh
    expect(plateBaseFontPx(3000, 2000)).toBe(34); // потолок
    expect(plateBaseFontPx(300, 150)).toBe(9); // пол
    expect(plateFontSizeCss(112.5)).toBe("calc(clamp(9px, min(2.6cqw, 4.6cqh), 34px) * 1.13)");
  });

  it("кегль в % высоты бокса (вшивание): та же доля кадра, что при просмотре", () => {
    expect(plateFontHeightPct(1280, 720, 75)).toBeCloseTo((33.12 * 0.75 * 100) / 720, 5);
    expect(plateFontHeightPct(480, 850, 112.5)).toBeCloseTo((12.48 * 1.125 * 100) / 850, 5);
    expect(plateFontHeightPct(0, 0, 75)).toBeUndefined();
    expect(plateFontHeightPct(480, 0, 75)).toBeUndefined();
  });
});

describe("mergeStyle — настройки отображения с клампами", () => {
  it("дефолт: Inter, низ, масштаб 75%, отступ 6%, подложка 0,55, фирменные цвета, обводка; рамка выкл, подложка вкл, поля 50% (duopulse-318)", () => {
    expect(DEFAULT_SUBTITLE_STYLE).toEqual({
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
      plateFrame: false, // плотная рамка — выкл по умолчанию (duopulse-318; с 312 была вкл)
      plateEnabled: true,
      platePaddingPct: 50, // в два раза ближе к буквам, чем было (0.28em 0.65em)
      shortsScalePct: 150, // в Shorts на 50% крупнее (duopulse-327)
    });
  });

  it("патч применяется, прочие поля сохраняются", () => {
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { position: "top" })).toEqual({
      ...DEFAULT_SUBTITLE_STYLE,
      position: "top",
    });
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { fontScalePct: 160 })).toEqual({
      ...DEFAULT_SUBTITLE_STYLE,
      fontScalePct: 160,
    });
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { fontFamily: "JetBrains Mono" })).toEqual({
      ...DEFAULT_SUBTITLE_STYLE,
      fontFamily: "JetBrains Mono",
    });
  });

  it("масштаб клампится 10–300, отступ 0–25, подложка 0–1, поля 0–200 (docs/03 §5; duopulse-318)", () => {
    expect(SCALE_MIN_PCT).toBe(10);
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { fontScalePct: 10 }).fontScalePct).toBe(10);
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { fontScalePct: 3 }).fontScalePct).toBe(SCALE_MIN_PCT);
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { fontScalePct: 9999 }).fontScalePct).toBe(SCALE_MAX_PCT);
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { marginPct: -5 }).marginPct).toBe(0);
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { marginPct: 90 }).marginPct).toBe(MARGIN_MAX_PCT);
    // непрозрачность от нуля (duopulse-318): 0 проходит, прежний пол 0,2 снят
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { plateOpacity: 0 }).plateOpacity).toBe(0);
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { plateOpacity: 0.07 }).plateOpacity).toBe(0.07);
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { plateOpacity: 2 }).plateOpacity).toBe(1);
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { platePaddingPct: -5 }).platePaddingPct).toBe(0);
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { platePaddingPct: 9999 }).platePaddingPct).toBe(PLATE_PADDING_MAX_PCT);
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { platePaddingPct: 120.4 }).platePaddingPct).toBe(120);
    // старый settings.json без новых полей — дефолты (подложка вкл, поля 50%)
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, {})).toEqual(DEFAULT_SUBTITLE_STYLE);
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { plateEnabled: "нет" as unknown as boolean }).plateEnabled).toBe(true);
    expect(mergeStyle({ ...DEFAULT_SUBTITLE_STYLE, plateEnabled: false }, {}).plateEnabled).toBe(false);
  });

  it("неизвестные значения игнорируются (безопасный тест-хук/IPC)", () => {
    const patched = mergeStyle(DEFAULT_SUBTITLE_STYLE, {
      position: "middle" as unknown as "bottom",
      fontScalePct: "200" as unknown as number,
    });
    expect(patched.position).toBe("bottom");
    expect(patched.fontScalePct).toBe(DEFAULT_SUBTITLE_STYLE.fontScalePct);
  });
});

describe("fontFamily — гарнитура плашки (карточка duopulse-068)", () => {
  it("список: только фирменные с кириллическими сабсетами + системная", () => {
    expect(FONT_FAMILY_VALUES).toEqual(["Inter", "JetBrains Mono", "system"]);
  });

  it("mergeStyle принимает значения из списка, мусор игнорирует", () => {
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { fontFamily: "system" }).fontFamily).toBe("system");
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { fontFamily: "Comic Sans" }).fontFamily).toBe("Inter");
    expect(
      mergeStyle({ ...DEFAULT_SUBTITLE_STYLE, fontFamily: "system" }, { position: "top" }).fontFamily,
    ).toBe("system");
  });

  it("cssFontFamily: именная гарнитура с фолбэком, system — системный стек", () => {
    expect(cssFontFamily("Inter")).toBe("Inter, 'Segoe UI', system-ui, sans-serif");
    expect(cssFontFamily("JetBrains Mono")).toBe("'JetBrains Mono', Consolas, 'Courier New', monospace");
    expect(cssFontFamily("system")).toBe("system-ui, 'Segoe UI', sans-serif");
    // неизвестное значение — стек дефолта Inter (снисходительно)
    expect(cssFontFamily("Comic Sans")).toBe("Inter, 'Segoe UI', system-ui, sans-serif");
  });
});

describe("clampColor/hexToRgba — цвета строк и подложки (карточка 059)", () => {
  it("#RGB и #RRGGBB канонизируются к #rrggbb", () => {
    expect(clampColor("#FFDD33", "#000000")).toBe("#ffdd33");
    expect(clampColor("#fC3", "#000000")).toBe("#ffcc33");
    expect(clampColor(" #BdFe4F ", "#000000")).toBe("#bdfe4f");
  });

  it("мусор игнорируется — fallback (старые settings.json, тест-хуки)", () => {
    expect(clampColor("red", "#0a0e17")).toBe("#0a0e17");
    expect(clampColor("rgb(1,2,3)", "#0a0e17")).toBe("#0a0e17");
    expect(clampColor("#12345", "#0a0e17")).toBe("#0a0e17");
    expect(clampColor(42, "#0a0e17")).toBe("#0a0e17");
    expect(clampColor(undefined, "#0a0e17")).toBe("#0a0e17");
  });

  it("hex → rgba: прозрачность строк и градиента", () => {
    expect(hexToRgba("#0a0e17", 0.78)).toBe("rgba(10,14,23,0.780)");
    expect(hexToRgba("#ffffff", 0.75)).toBe("rgba(255,255,255,0.750)");
  });

  it("патч цветов применяется с клампами, чужие типы — базовые значения", () => {
    const brand = mergeStyle(DEFAULT_SUBTITLE_STYLE, {
      originalColor: "#FFDD33",
      plateColor: "#000000",
      textStroke: false,
    });
    expect(brand.originalColor).toBe("#ffdd33");
    expect(brand.plateColor).toBe("#000000");
    expect(brand.textStroke).toBe(false);
    const junk = mergeStyle(brand, {
      originalColor: 42 as unknown as string,
      plateColor: "жёлтый",
      textStroke: "да" as unknown as boolean,
    });
    expect(junk.originalColor).toBe("#ffdd33");
    expect(junk.plateColor).toBe("#000000");
    expect(junk.textStroke).toBe(false);
  });
});

describe("stepScale — колесо мыши (шаг 10%, границы 10–300 — duopulse-318)", () => {
  it("вверх/вниз на шаг", () => {
    expect(stepScale(100, 1)).toBe(110);
    expect(stepScale(100, -1)).toBe(90);
  });

  it("на границах не выходит за диапазон", () => {
    expect(stepScale(SCALE_MAX_PCT, 1)).toBe(SCALE_MAX_PCT);
    expect(stepScale(SCALE_MIN_PCT, -1)).toBe(SCALE_MIN_PCT);
  });

  it("дробный масштаб выравнивается к шагу", () => {
    expect(stepScale(103, 1)).toBe(110);
  });

  it("от дефолта 75% колесо ходит шагом 10 (85→90, 65→70) и доходит до 10% (duopulse-318)", () => {
    expect(stepScale(75, 1)).toBe(90);
    expect(stepScale(75, -1)).toBe(70);
    expect(stepScale(20, -1)).toBe(10);
    expect(stepScale(15, -1)).toBe(SCALE_MIN_PCT);
  });
});

describe("rowStyleFor — строки набора по гайду 06 §6, цвета из стиля (059)", () => {
  it("фирменный вид: белый 500 / лайм #BDFE4F / приглушённый белый с alpha 0.75", () => {
    expect(rowStyleFor(0, DEFAULT_SUBTITLE_STYLE)).toEqual({
      color: "#ffffff",
      fontScale: 1,
      weight: 500,
    });
    expect(rowStyleFor(1, DEFAULT_SUBTITLE_STYLE)).toEqual({
      color: "#bdfe4f",
      fontScale: 0.85,
      weight: 400,
    });
    expect(rowStyleFor(2, DEFAULT_SUBTITLE_STYLE)).toEqual({
      color: "rgba(255,255,255,0.750)",
      fontScale: 0.75,
      weight: 400,
    });
    expect(rowStyleFor(5, DEFAULT_SUBTITLE_STYLE)).toEqual(rowStyleFor(2, DEFAULT_SUBTITLE_STYLE));
  });

  it("пресет «жёлтый TV»: цвета строк берутся из стиля", () => {
    const tv = {
      ...DEFAULT_SUBTITLE_STYLE,
      originalColor: "#ffdd33",
      translationColor: "#ffffff",
      mutedColor: "#ffdd33",
    };
    expect(rowStyleFor(0, tv).color).toBe("#ffdd33");
    expect(rowStyleFor(1, tv).color).toBe("#ffffff");
    expect(rowStyleFor(2, tv).color).toBe("rgba(255,221,51,0.750)");
  });
});

describe("fitStepPct — авто-уменьшение кегля при переполнении (карточка 046)", () => {
  it("потолок плашки — половина высоты видео (PLATE_MAX_SHARE)", () => {
    expect(PLATE_MAX_SHARE).toBe(0.5);
  });

  it("без переполнения кегль не меняется (влезает или впритык)", () => {
    expect(fitStepPct(100, 180, 100)).toBe(100);
    expect(fitStepPct(180, 180, 100)).toBe(100);
    expect(fitStepPct(120, 180, 250)).toBe(250);
  });

  it("переполнение: кегль уменьшается пропорционально maxH/plateH", () => {
    expect(fitStepPct(200, 180, 100)).toBe(90);
    expect(fitStepPct(240, 180, 300)).toBe(225);
  });

  it("сильное переполнение: опускается ниже прежних 75% (диапазон от 10%, duopulse-318), но не ниже клампа", () => {
    expect(fitStepPct(400, 100, 100)).toBe(25); // «хотел» 25% — прежде упирался в пол 75
    expect(fitStepPct(200, 50, 90)).toBe(22.5);
    expect(fitStepPct(4000, 100, 100)).toBe(SCALE_MIN_PCT); // «хотел» 2,5% — пол 10
    // запрошенный кегль ниже прежнего пола — подгон не укрупняет плашку
    expect(fitStepPct(400, 100, 40)).toBe(10);
  });

  it("некорректная геометрия (0/отрицательная) — кегль не трогаем", () => {
    expect(fitStepPct(0, 180, 100)).toBe(100);
    expect(fitStepPct(-10, 180, 100)).toBe(100);
    expect(fitStepPct(200, 0, 100)).toBe(100);
  });

  it("итерации сходятся: шаги с замером монотонно приближают высоту к потолку", () => {
    // Модель высоты: 199em-часть × кегль/100 + 16px паддинга (геометрия плашки)
    const heightOf = (pct: number) => 1.99 * pct + 16;
    let pct = 100;
    for (let i = 0; i < 4; i++) {
      const next = fitStepPct(heightOf(pct), 180, pct);
      if (next >= pct - 0.05) break;
      pct = next;
    }
    expect(pct).toBeGreaterThan(SCALE_MIN_PCT);
    expect(pct).toBeLessThan(90);
    expect(heightOf(pct)).toBeLessThanOrEqual(180 + 1);
  });
});

describe("подложка и кегль", () => {
  it("градиент: сине-чёрный rgba(10,14,23,.78) → прозрачный (гайд 06 §6)", () => {
    expect(plateBackground(0.78, "#0a0e17")).toBe(
      "linear-gradient(rgba(10,14,23,0.780), rgba(10,14,23,0.000))",
    );
  });

  it("цвет подложки настраивается: чёрный пресет — rgba(0,0,0,…)", () => {
    expect(plateBackground(0.9, "#000000")).toBe(
      "linear-gradient(rgba(0,0,0,0.900), rgba(0,0,0,0.000))",
    );
  });

  it("базовый кегль = clamp от ширины видео × масштаб пользователя", () => {
    expect(plateFontSizeCss(100)).toBe("calc(clamp(9px, min(2.6cqw, 4.6cqh), 34px) * 1.00)");
    expect(plateFontSizeCss(175)).toBe("calc(clamp(9px, min(2.6cqw, 4.6cqh), 34px) * 1.75)");
  });
});

// duopulse-181: перестановка строк — патч и порядок показа; duopulse-206:
// правило хозяина — ПЕРЕВОД всегда верхней строкой (роль дорожки, не язык).
describe("swapRows (duopulse-181) + правило перевода сверху (duopulse-206)", () => {
  it("дефолт false, патч bool, мусор игнорируется", () => {
    expect(DEFAULT_SUBTITLE_STYLE.swapRows).toBe(false);
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { swapRows: true }).swapRows).toBe(true);
    expect(mergeStyle({ ...DEFAULT_SUBTITLE_STYLE, swapRows: true }, {}).swapRows).toBe(true);
    expect(
      mergeStyle(DEFAULT_SUBTITLE_STYLE, { swapRows: "yes" as unknown as boolean }).swapRows,
    ).toBe(false);
  });

  it("rowDisplayOrder: перевод сверху при любом языке оригинала (duopulse-206)", () => {
    // Русский клип (ru-оригинал + en-перевод) → en сверху; иностранный
    // (en-оригинал + ru-перевод) → ru сверху: правило ЗАВИСИТ ОТ РОЛИ, не от
    // языка — duopulse-206 меняет прежнее поведение 203 (en оставался сверху).
    expect(rowDisplayOrder(["original", "translation"], false)).toEqual([1, 0]);
    // Три строки: оригинал + два перевода — переводы сверху в порядке движка,
    // оригинал — нижней.
    expect(rowDisplayOrder(["original", "translation", "translation"], false)).toEqual([1, 2, 0]);
    // Два оригинала (файл + файл): порядок движка, лишней перестановки нет.
    expect(rowDisplayOrder(["original", "original"], false)).toEqual([0, 1]);
    // Роль неизвестна (тест-конструкция без role) — трактуется как оригинал:
    // уходит вниз относительно известного перевода.
    expect(rowDisplayOrder([undefined, "translation"], false)).toEqual([1, 0]);
    // Одна строка и пустой набор — порядок не меняется.
    expect(rowDisplayOrder(["original"], true)).toEqual([0]);
    expect(rowDisplayOrder([], true)).toEqual([]);
  });

  it("rowDisplayOrder: swapRows переворачивает ИТОГОВЫЙ порядок (duopulse-181)", () => {
    // Русский клип: правило → [en, ru], swap → оригинал ru сверху.
    expect(rowDisplayOrder(["original", "translation"], true)).toEqual([0, 1]);
    // Три строки: правило → [tr1, tr2, orig], swap — разворот итога [orig, tr2, tr1].
    expect(rowDisplayOrder(["original", "translation", "translation"], true)).toEqual([0, 2, 1]);
  });
});

// duopulse-200: потолок строки плашки — «субтитры на весь экран» (tlang-окна
// ASR-переводов и лирика: cue по много строк/символов) не рендерятся целиком.
describe("visibleRowText — потолок строки (duopulse-200)", () => {
  it("обычные реплики и двухстрочные диалоги проходят без изменений", () => {
    expect(visibleRowText("Привет")).toBe("Привет");
    expect(visibleRowText("")).toBe("");
    expect(visibleRowText("— Сколько?\n— Пять")).toBe("— Сколько?\n— Пять");
    expect(visibleRowText("а".repeat(240))).toBe("а".repeat(240));
  });

  it("трёхстрочный потолок: показан хвост cue с меткой «…»", () => {
    expect(visibleRowText("один\nдва\nтри\nчетыре\nпять")).toBe("…три\nчетыре\nпять");
  });

  it("символьный потолок: хвост до 240 знаков, рез по границе слова, метка «…»", () => {
    const words = Array.from({ length: 60 }, (_, i) => `слово${i}`).join(" ");
    const out = visibleRowText(words);
    expect(out.startsWith("…")).toBe(true);
    expect(out.length).toBeLessThanOrEqual(241); // «…» + ≤240
    expect(out.slice(1)).toMatch(/^слово\d+ /); // без полуслова в начале
    expect(out).toMatch(/слово59$/); // хвост, а не голова
  });

  it("потолок строк в длинном тексте: последние 3 строки даже после реза символов", () => {
    const lines = Array.from({ length: 40 }, (_, i) => `строка номер ${i} с текстом`).join("\n");
    const out = visibleRowText(lines);
    expect(out.startsWith("…")).toBe(true);
    expect(out.split("\n").length).toBe(3);
    expect(out).toContain("строка номер 39");
  });

  it("CRLF нормализуется до LF (cue Windows-вида)", () => {
    expect(visibleRowText("раз\r\nдва\r\nтри\r\nчетыре")).toBe("…два\nтри\nчетыре");
  });
});

// duopulse-312: рамка вокруг строк — жалоба «пишут роли и служебную
// информацию в фильмах, плохо видно субтитры и перевод»: замкнутая рамка
// (сплошной фон + обводка по кругу) включателем plateFrame, прежний
// градиент — иначе. duopulse-318: рамка по умолчанию ВЫКЛ (дефолт вида —
// градиент), подложка отключается (plateEnabled), поля — настройка
// platePaddingPct (дефолт 50% — «в два раза ближе к буквам»).
describe("plateFrame — замкнутая рамка вокруг строк (duopulse-312; дефолт выкл — duopulse-318)", () => {
  const LEGACY: PlateLegacyLook = {
    borderRadius: "6px",
    backdropFilter: "blur(2px)",
    frameBackdropFilter: "blur(6px)",
  };

  it("в дефолте выключена (duopulse-318); патч-булев проходит, мусор не меняет значение", () => {
    expect(DEFAULT_SUBTITLE_STYLE.plateFrame).toBe(false);
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { plateFrame: true }).plateFrame).toBe(true);
    expect(mergeStyle(DEFAULT_SUBTITLE_STYLE, { plateFrame: "нет" as unknown as boolean }).plateFrame).toBe(false);
    expect(mergeStyle({ ...DEFAULT_SUBTITLE_STYLE, plateFrame: true }, {}).plateFrame).toBe(true);
  });

  it("рамка: сплошной цвет подложки без растворения к краю, обводка им же по кругу, тень наружу, поля в em", () => {
    const look = plateCss(
      { ...DEFAULT_SUBTITLE_STYLE, plateOpacity: 0.78, plateColor: "#0a0e17", plateFrame: true, platePaddingPct: 100 },
      LEGACY,
    );
    // duopulse-316: фон рамки на 15% прозрачнее градиента (0.78×0.85=0.663)
    expect(look.background).toBe("rgba(10,14,23,0.663)");
    // кольцо обводки — box-shadow без сдвига (0.1em кегля), затем мягкая тень
    expect(look.boxShadow).toBe(
      "0 0 0 0.1em rgba(10,14,23,1.000), 0 0.12em 0.45em rgba(10,14,23,0.550)",
    );
    expect(look.padding).toBe("0.28em 0.65em");
    expect(look.borderRadius).toBe("0.6em");
    expect(look.backdropFilter).toBe("blur(6px)");
  });

  it("рамка следует цвету и прозрачности подложки (чёрный пресет, 100%)", () => {
    const look = plateCss({ ...DEFAULT_SUBTITLE_STYLE, plateOpacity: 1, plateColor: "#000000", plateFrame: true }, LEGACY);
    expect(look.background).toBe("rgba(0,0,0,0.850)");
    expect(look.boxShadow).toBe(
      "0 0 0 0.1em rgba(0,0,0,1.000), 0 0.12em 0.45em rgba(0,0,0,0.550)",
    );
  });

  it("рамка выкл — прежний градиент гайда 06 §6 с радиусом платформы, без обводки и тени; поля — настройка", () => {
    const look = plateCss(
      { ...DEFAULT_SUBTITLE_STYLE, plateOpacity: 0.78, plateColor: "#0a0e17", plateFrame: false },
      LEGACY,
    );
    expect(look.background).toBe(plateBackground(0.78, "#0a0e17"));
    // duopulse-318: дефолт полей 50% — в два раза ближе к буквам (0.14em 0.325em);
    // 100% — прежние поля рамки; пиксельные 8×16px градиента ушли (не следовали кеглю)
    expect(look.padding).toBe("0.14em 0.325em");
    expect(plateCss({ ...DEFAULT_SUBTITLE_STYLE, plateFrame: false, platePaddingPct: 100 }, LEGACY).padding).toBe(
      "0.28em 0.65em",
    );
    expect(look.borderRadius).toBe(LEGACY.borderRadius);
    expect(look.boxShadow).toBe("");
    expect(look.backdropFilter).toBe(LEGACY.backdropFilter);
  });
});

// duopulse-318: подложка отключается, поля регулируются, непрозрачность от 0.
describe("plateEnabled / platePaddingPct / непрозрачность от 0 (duopulse-318)", () => {
  const LEGACY: PlateLegacyLook = {
    borderRadius: "6px",
    backdropFilter: "blur(2px)",
    frameBackdropFilter: "blur(6px)",
  };

  it("подложка выкл: прозрачный фон без обводки, тени и размытия — в градиенте и в рамке; поля те же (текст не двигается)", () => {
    const off = plateCss({ ...DEFAULT_SUBTITLE_STYLE, plateEnabled: false }, LEGACY);
    expect(off).toEqual({
      background: "none",
      padding: "0.14em 0.325em",
      borderRadius: "6px",
      boxShadow: "",
      backdropFilter: "none",
    });
    const offFrame = plateCss({ ...DEFAULT_SUBTITLE_STYLE, plateEnabled: false, plateFrame: true }, LEGACY);
    expect(offFrame.background).toBe("none");
    expect(offFrame.boxShadow).toBe("");
    expect(offFrame.backdropFilter).toBe("none");
    expect(offFrame.borderRadius).toBe("0.6em");
    expect(offFrame.padding).toBe(off.padding);
  });

  it("непрозрачность 0: градиент невидим; в рамке гаснет и кольцо обводки с тенью (иначе «0%» оставлял контур)", () => {
    const gradient = plateCss({ ...DEFAULT_SUBTITLE_STYLE, plateOpacity: 0 }, LEGACY);
    expect(gradient.background).toBe(plateBackground(0, "#0a0e17"));
    const frame = plateCss({ ...DEFAULT_SUBTITLE_STYLE, plateOpacity: 0, plateFrame: true }, LEGACY);
    expect(frame.background).toBe("rgba(10,14,23,0.000)");
    expect(frame.boxShadow).toBe("");
    // любой положительный процент возвращает кольцо
    expect(plateCss({ ...DEFAULT_SUBTITLE_STYLE, plateOpacity: 0.05, plateFrame: true }, LEGACY).boxShadow).toContain(
      "0 0 0 0.1em",
    );
  });

  it("старый бандл без поля plateEnabled — подложка как включённая", () => {
    const { plateEnabled: _omit, ...oldStyle } = DEFAULT_SUBTITLE_STYLE;
    expect(plateCss(oldStyle as unknown as Parameters<typeof plateCss>[0], LEGACY).background).toContain(
      "linear-gradient",
    );
  });

  it("platePaddingCss: процент от прежних полей (0.28em 0.65em), в em кегля, без хвостовых нулей", () => {
    expect(platePaddingCss(100)).toBe("0.28em 0.65em");
    expect(platePaddingCss(50)).toBe("0.14em 0.325em");
    expect(platePaddingCss(0)).toBe("0em 0em");
    expect(platePaddingCss(200)).toBe("0.56em 1.3em");
    expect(platePaddingCss(150)).toBe("0.42em 0.975em");
    // клампы и мусор — как mergeStyle: за диапазоном — граница, не число — дефолт 50%
    expect(platePaddingCss(999)).toBe("0.56em 1.3em");
    expect(platePaddingCss(-5)).toBe("0em 0em");
    expect(platePaddingCss(Number.NaN)).toBe("0.14em 0.325em");
  });
});

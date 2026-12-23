// Пресеты внешнего вида плашки (карточка duopulse-059): быстрые наборы
// цветов строк/подложки + обводка, переключаются чипами в duo-панели и
// заполняют форму дефолтов на странице настроек. Применяются обычным патчем
// subtitles.set_style — content-оверлей знает только значения (модель в
// content/overlay/style.ts), сами пресеты живут в chrome-слое.
//
// Пресеты обязаны читаться на светлом видео (задача): у всех включена
// обводка, заметная непрозрачность подложки и сама подложка; «Ч/б контраст»
// и «Жёлтый TV» — с рамкой вокруг строк (duopulse-312), «фирменный» — дефолт
// DEFAULT_SUBTITLE_STYLE: градиент гайда 06 §6, непрозрачность 0,55, рамка
// выкл (duopulse-318). Метки — через t() (i18n, карточка duopulse-137): в ru
// исходник, тесты остаются зелёными.

import { t } from "../i18n";


/** Поля стиля, задаваемые пресетом вида (геометрию — размер/позицию/отступ —
 *  пресет не трогает: это отдельные настройки). */
export interface LookPatch {
  originalColor: string;
  translationColor: string;
  mutedColor: string;
  plateColor: string;
  textStroke: boolean;
  plateOpacity: number;
  plateFrame: boolean;
  /** Подложка (duopulse-318): пресет всегда с подложкой; поля подложки
   *  (platePaddingPct) пресет не задаёт — это отдельная настройка. */
  plateEnabled: boolean;
}

export interface LookPreset {
  id: string;
  label: string;
  patch: LookPatch;
}

export const LOOK_PRESETS: readonly LookPreset[] = [
  {
    id: "brand",
    label: t("Фирменный"),
    patch: {
      originalColor: "#ffffff",
      translationColor: "#bdfe4f",
      mutedColor: "#ffffff",
      plateColor: "#0a0e17",
      textStroke: true,
      plateOpacity: 0.55,
      plateFrame: false,
      plateEnabled: true,
    },
  },
  {
    id: "mono",
    label: t("Ч/б контраст"),
    patch: {
      originalColor: "#ffffff",
      translationColor: "#e6e6e6",
      mutedColor: "#b3b3b3",
      plateColor: "#000000",
      textStroke: true,
      plateOpacity: 0.9,
      plateFrame: true,
      plateEnabled: true,
    },
  },
  {
    id: "tv",
    label: t("Жёлтый TV"),
    patch: {
      originalColor: "#ffdd33",
      translationColor: "#ffffff",
      mutedColor: "#ffdd33",
      plateColor: "#000000",
      textStroke: true,
      plateOpacity: 0.85,
      plateFrame: true,
      plateEnabled: true,
    },
  },
];

/** Стиль панели (SubtitlesStyleInfo контракта): поля вида для сравнения. */
export interface LookSource {
  originalColor: string;
  translationColor: string;
  mutedColor: string;
  plateColor: string;
  textStroke: boolean;
  plateOpacity: number;
  /** Рамка вокруг строк (duopulse-312); нет поля (старый бандл) — как выкл
   *  (дефолт duopulse-318). */
  plateFrame?: boolean;
  /** Подложка (duopulse-318); нет поля (старый бандл) — как вкл. */
  plateEnabled?: boolean;
}

/** Пресет, чьи значения вид совпадает со стилем (все 8 полей патча); null —
 *  пользовательские цвета («Свои»). Прозрачность входит в сравнение: крутили
 *  её отдельно — пресет честно слетает. Поля подложки (platePaddingPct)
 *  пресет не задаёт — в сравнении не участвуют. */
export function matchLookPreset(style: LookSource): LookPreset | null {
  for (const p of LOOK_PRESETS) {
    const q = p.patch;
    if (
      style.originalColor === q.originalColor &&
      style.translationColor === q.translationColor &&
      style.mutedColor === q.mutedColor &&
      style.plateColor === q.plateColor &&
      style.textStroke === q.textStroke &&
      Math.abs(style.plateOpacity - q.plateOpacity) < 0.001 &&
      (style.plateFrame ?? false) === q.plateFrame &&
      (style.plateEnabled ?? true) === q.plateEnabled
    ) {
      return p;
    }
  }
  return null;
}

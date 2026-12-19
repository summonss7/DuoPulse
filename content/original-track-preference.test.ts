// Тесты предпочтения РУЧНОЙ дорожки языка оригинала (duopulse-288: «если в
// языке, на который попал алгоритм, есть написанные автором субтитры — брать
// их основой, перевод отталкивается от них»). Тест-видео ErlMXIe8R3I (живой
// ответ ANDROID-клиента 19.12.2026): captionTracks = [«English (auto-
// generated)» en asr, «English (United States)» en-US manual] — asr первой, а
// ручная несёт региональный код и по точному коду флаг «оригинал» не получала;
// дефолт включал авто. Здесь — чистые функции выбора на всех потребителях
// (контент, панель, мобильная сессия); цепочка адаптера целиком — в
// adapters/youtube.test.ts, контроллер мобильной ветки — src/mobile/duo/index.test.ts.
import { describe, expect, it } from "vitest";
import { defaultSetIds, pickOriginal, primaryLang } from "./set-defaults";
import { isOriginalLang, normalizeBaseTracks } from "./adapters/youtube";
import type { AdapterTrackList, BaseTrackInfo } from "./adapters/types";
import { presetSets } from "../src/subtitles-panel/presets";
import { toChange } from "../src/subtitles-panel/langs-row";
import { defaultOriginal, parsePlayerResponse } from "../src/mobile/duo/session";

const track = (over: Partial<BaseTrackInfo> & Pick<BaseTrackInfo, "id" | "lang" | "kind">): BaseTrackInfo => ({
  name: over.id,
  vssId: "",
  translatable: true,
  original: false,
  ...over,
});

/** ErlMXIe8R3I как есть в ответе: авто-английская первой (помечена оригиналом
 *  по сигналу asr), ручная — «en-US» без флага (прежний точный код). */
const ANTIDOTE_BASE = (): BaseTrackInfo[] => [
  track({ id: "yt:en:asr", lang: "en", kind: "asr", original: true }),
  track({ id: "yt:en-US", lang: "en-US", kind: "manual", original: false }),
];

const list = (base: BaseTrackInfo[], translations: string[]): AdapterTrackList => ({
  adapter: "youtube",
  version: "test",
  usedPath: "player-api",
  base,
  translations: translations.map((lang) => ({ lang, name: `T:${lang}` })),
  warnings: [],
});

describe("pickOriginal: ручная дорожка языка оригинала прежде авто (duopulse-288)", () => {
  it("ErlMXIe8R3I: asr первой, ручная en-US без флага — основой РУЧНАЯ", () => {
    expect(pickOriginal(ANTIDOTE_BASE())?.id).toBe("yt:en-US");
  });

  it("тот же код языка: ручная прежде asr независимо от порядка дорожек", () => {
    const asr = track({ id: "yt:en:asr", lang: "en", kind: "asr", original: true });
    const manual = track({ id: "yt:en", lang: "en", kind: "manual", original: true });
    expect(pickOriginal([asr, manual])?.id).toBe("yt:en");
    expect(pickOriginal([manual, asr])?.id).toBe("yt:en");
  });

  it("ручной в языке оригинала нет — остаётся авто (Gangnam: только ko-asr)", () => {
    expect(
      pickOriginal([
        track({ id: "yt:ko:asr", lang: "ko", kind: "asr", original: true }),
        track({ id: "yt:en", lang: "en", kind: "manual", original: false }),
      ])?.id,
    ).toBe("yt:ko:asr");
  });

  it("ручная ДРУГОГО языка не подменяет основу (переводы автора при asr-оригинале)", () => {
    expect(
      pickOriginal([
        track({ id: "yt:en:asr", lang: "en", kind: "asr", original: true }),
        track({ id: "yt:es", lang: "es", kind: "manual", original: false }),
        track({ id: "yt:es-419", lang: "es-419", kind: "manual", original: false }),
      ])?.id,
    ).toBe("yt:en:asr");
  });

  it("точный код языка сигнала прежде регионального варианта; иначе — первый ручной в языке", () => {
    expect(
      pickOriginal([
        track({ id: "yt:ru:asr", lang: "ru", kind: "asr", original: true }),
        track({ id: "yt:ru-UA", lang: "ru-UA", kind: "manual", original: false }),
        track({ id: "yt:ru", lang: "ru", kind: "manual", original: true }),
      ])?.id,
    ).toBe("yt:ru");
    expect(
      pickOriginal([
        track({ id: "yt:pt:asr", lang: "pt", kind: "asr", original: true }),
        track({ id: "yt:pt-BR", lang: "pt-BR", kind: "manual", original: false }),
      ])?.id,
    ).toBe("yt:pt-BR");
  });

  it("оригинала в списке нет — null (фолбэки применяет вызывающий)", () => {
    expect(pickOriginal([track({ id: "yt:en", lang: "en", kind: "manual" })])).toBeNull();
    expect(pickOriginal([])).toBeNull();
  });

  it("primaryLang: первичный подтег, регистр и подтег не мешают", () => {
    expect(primaryLang("en-US")).toBe("en");
    expect(primaryLang(" zh-Hans ")).toBe("zh");
    expect(primaryLang("ru")).toBe("ru");
    expect(primaryLang("")).toBe("");
  });
});

describe("isOriginalLang: язык оригинала по первичному подтегу", () => {
  it("сигнал «en» помечает и ручную «en-US» (ErlMXIe8R3I), чужой язык — нет", () => {
    const langs = new Set(["en"]);
    expect(isOriginalLang(langs, "en")).toBe(true);
    expect(isOriginalLang(langs, "en-US")).toBe(true);
    expect(isOriginalLang(langs, "EN-gb")).toBe(true);
    expect(isOriginalLang(langs, "es")).toBe(false);
    expect(isOriginalLang(langs, "es-419")).toBe(false);
    expect(isOriginalLang(langs, "")).toBe(false);
  });

  it("сигнал региональным кодом (п.4/п.5 детекта) помечает базовый код", () => {
    expect(isOriginalLang(new Set(["zh-Hans"]), "zh")).toBe(true);
    expect(isOriginalLang(new Set(["pt-BR"]), "pt-PT")).toBe(true);
    expect(isOriginalLang(new Set(), "en")).toBe(false);
  });

  it("normalizeBaseTracks: у тест-видео обе английские — «· оригинал» (панель не врёт лишь об авто)", () => {
    const { base } = normalizeBaseTracks(
      {
        captionTracks: [
          { languageCode: "en", kind: "asr" },
          { languageCode: "en-US" },
        ],
        translationLanguages: [],
        audioTracks: [],
      },
      new Set(["en"]),
    );
    expect(base.map((b) => [b.id, b.kind, b.original])).toEqual([
      ["yt:en:asr", "asr", true],
      ["yt:en-US", "manual", true],
    ]);
  });
});

describe("defaultSetIds: дефолт-набор и перевод отталкиваются от ручной дорожки", () => {
  it("ErlMXIe8R3I: [yt:en-US, ru], а не авто-английская", () => {
    expect(defaultSetIds(list(ANTIDOTE_BASE(), ["ru", "ro"]))).toEqual(["yt:en-US", "ru"]);
  });

  it("региональная основа: перевод «en» в пару не берётся (тот же язык по подтегу)", () => {
    expect(defaultSetIds(list(ANTIDOTE_BASE(), ["en", "ro"]))).toEqual(["yt:en-US", "ro"]);
  });

  it("только авто — набор прежний (регрессия asr-фолбэка)", () => {
    expect(
      defaultSetIds(list([track({ id: "yt:ko:asr", lang: "ko", kind: "asr", original: true })], ["ru", "en"])),
    ).toEqual(["yt:ko:asr", "ru"]);
  });
});

describe("панель: пресеты и строка языков — та же основа, что дефолт-набор", () => {
  it("пресеты Оригинал/Дуо строятся на ручной en-US", () => {
    const sets = presetSets(ANTIDOTE_BASE(), [{ lang: "ru", name: "T:ru" }, { lang: "ro", name: "T:ro" }]);
    expect(sets.map((s) => s.ids)).toEqual([["yt:en-US"], ["yt:en-US", "ru"], ["yt:en-US", "ru", "ro"]]);
  });

  it("смена перевода без применённого оригинала — дуо от ручной дорожки", () => {
    expect(toChange([], ANTIDOTE_BASE(), "ru")).toEqual([{ type: "set", ids: ["yt:en-US", "ru"] }]);
  });

  it("явно выбранный авто-оригинал строка не перебивает", () => {
    const applied = {
      id: "yt:en:asr",
      lang: "en",
      name: "English (auto-generated)",
      role: "original" as const,
      source: "youtube",
    };
    expect(toChange([applied], ANTIDOTE_BASE(), "ru")).toEqual([{ type: "set", ids: ["yt:en:asr", "ru"] }]);
  });
});

describe("мобильная сессия: defaultOriginal на player-ответе", () => {
  it("ErlMXIe8R3I — основа ручная en-US, baseUrl сшит с ней", () => {
    const mobile = parsePlayerResponse("ErlMXIe8R3I", {
      videoDetails: { videoId: "ErlMXIe8R3I", title: "Anne Bloom - Antidote" },
      captions: {
        playerCaptionsTracklistRenderer: {
          captionTracks: [
            { languageCode: "en", kind: "asr", baseUrl: "https://x/tt?lang=en", isTranslatable: true },
            { languageCode: "en-US", baseUrl: "https://x/tt?lang=en-US", isTranslatable: true },
          ],
          translationLanguages: [{ languageCode: "ru" }],
          audioTracks: [],
        },
      },
    })!;
    expect(defaultOriginal(mobile)?.id).toBe("yt:en-US");
    expect(mobile.urls.get("yt:en-US")).toBe("https://x/tt?lang=en-US");
  });

  it("только авто-дорожка — прежний дефолт yt:ko:asr", () => {
    const mobile = parsePlayerResponse("9bZkp7q19f0", {
      captions: {
        playerCaptionsTracklistRenderer: {
          captionTracks: [{ languageCode: "ko", kind: "asr", baseUrl: "https://x/tt?lang=ko" }],
          translationLanguages: [],
          audioTracks: [],
        },
      },
    })!;
    expect(defaultOriginal(mobile)?.id).toBe("yt:ko:asr");
  });
});

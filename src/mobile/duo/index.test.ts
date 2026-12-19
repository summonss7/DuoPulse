// @vitest-environment happy-dom
// Тесты контроллера duo мобильной ветки по карточке duopulse-182: «Отмена»
// освобождает конвейер в ЛЮБОЙ фазе (включая зависший офлайн-перевод — кнопка
// возвращается немедленно, а не по таймауту), сбой перевода — честная
// ошибка статуса (error), конвейер не остаётся «занят».
// duopulse-201: цель авто-перевода — правило дуо duopulse-196 (русский
// оригинал → gtx:en, прочие → gtx:ru), явный выбор панели не перетирается.
import { describe, expect, it, vi } from "vitest";
import { MobileDuo, type DuoStatus } from "./index";
import type { DuoInvoke } from "./session";

// duopulse-217 (найдено при прогоне тестов): translateCueTable сперва пробует
// веб-фетч gtx (duopulse-208) — в happy-dom это живая сеть хоста, и конвейер
// зависит от её достижимости: на машине с рабочим gtx фетч отвечает, мок
// invoke («duo_translate_texts») не зовётся и 6 тестов падают; на машине в
// 429-квоте (прогон 216) фетч падал и всё было зелёным. Гасим fetch — путь
// Core детерминирован, как и задумано моками.
vi.stubGlobal("fetch", () => Promise.reject(new Error("тест: сети нет")));

function makeDuo(invoke: DuoInvoke) {
  const statuses: DuoStatus[] = [];
  const el = document.createElement("div");
  document.body.append(el);
  const duo = new MobileDuo(el, () => null, (s) => statuses.push({ ...s }), invoke);
  return { duo, statuses };
}

/** Кэш-хит ASR (сеть не нужна) + lang=en: сразу после распознавания applySet
 *  уходит в авто-перевод gtx:ru — фаза, на которой офлайн и вешал конвейер. */
const startDone = { status: "done", cues: [{ startMs: 0, endMs: 900, text: "hello world" }], lang: "en", fromCache: true, engine: "local:whisper" };

describe("MobileDuo: конвейер ASR не виснет на переводе (duopulse-182)", () => {
  it("«Отмена» в фазе перевода возвращает кнопку сразу (invoke завис)", async () => {
    const invoke: DuoInvoke = (cmd) => {
      if (cmd === "subtitles_asr_start") return Promise.resolve(startDone);
      if (cmd === "duo_translate_texts") return new Promise(() => {}); // офлайн-зависание
      return Promise.resolve({});
    };
    const { duo, statuses } = makeDuo(invoke);
    (duo as unknown as { videoId: string }).videoId = "abc12345678";
    const running = duo.recognizeSpeech();
    await vi.waitFor(() =>
      expect(statuses.some((s) => /перевожу|перевод \d/.test(s.text ?? ""))).toBe(true));
    expect(duo.isAsrBusy).toBe(true);
    duo.cancelAsr();
    expect(duo.isAsrBusy).toBe(false); // кнопка «Распознать речь» вернулась немедленно
    expect(statuses[statuses.length - 1]?.text).toContain("распознавание отменено");
    await running; // зависший перевод погашен абортом (не таймаутом)
    expect(duo.isAsrBusy).toBe(false);
  });

  it("отказ перевода — статус-ошибка, конвейер свободен", async () => {
    const invoke: DuoInvoke = (cmd) => {
      if (cmd === "subtitles_asr_start") return Promise.resolve(startDone);
      if (cmd === "duo_translate_texts") return Promise.reject(new Error("сеть: Network is unreachable"));
      return Promise.resolve({});
    };
    const { duo, statuses } = makeDuo(invoke);
    (duo as unknown as { videoId: string }).videoId = "abc12345678";
    await duo.recognizeSpeech();
    const fail = statuses.find((s) => (s.text ?? "").includes("перевод недоступен"));
    expect(fail).toBeTruthy();
    expect(fail?.error).toBe(true); // панель красит строку, «занято» больше нет
    expect(fail?.busy).toBe(false);
    expect(duo.isAsrBusy).toBe(false);
  });

  it("успешный прогон возвращает кнопку детерминированно (finally переэмулирует статус)", async () => {
    const invoke: DuoInvoke = (cmd, args) => {
      if (cmd === "subtitles_asr_start") return Promise.resolve(startDone);
      if (cmd === "duo_translate_texts") {
        const texts = (args as { texts: string[] }).texts;
        return Promise.resolve(texts.map((t) => `✓${t}`));
      }
      return Promise.resolve({});
    };
    const { duo, statuses } = makeDuo(invoke);
    (duo as unknown as { videoId: string }).videoId = "abc12345678";
    await duo.recognizeSpeech();
    expect(duo.isAsrBusy).toBe(false);
    // последний статус — повторная эмуляция после finally: панель перечитала
    // занятость (раньше событие done Core могло прийти раньше конца цепочки)
    expect(statuses[statuses.length - 1]?.busy).toBe(false);
  });

  it("позднее событие done Core не затирает ошибку перевода", async () => {
    const invoke: DuoInvoke = (cmd) => {
      if (cmd === "subtitles_asr_start") return Promise.resolve(startDone);
      if (cmd === "duo_translate_texts") return Promise.reject(new Error("сеть: Dns Failed"));
      return Promise.resolve({});
    };
    const { duo, statuses } = makeDuo(invoke);
    (duo as unknown as { videoId: string }).videoId = "abc12345678";
    await duo.recognizeSpeech();
    expect(statuses.some((s) => (s.text ?? "").includes("перевод недоступен"))).toBe(true);
    // событие done приходит ПОСЛЕ ошибки applySet (офлайн-отказ быстрее доставки)
    duo.onAsrProgress({ tabId: "abc12345678", videoKey: "k", engine: "local:whisper", phase: "done", done: 5, total: 5, fromCache: true });
    expect(statuses[statuses.length - 1]?.text).toContain("перевод недоступен");
  });
});

describe("MobileDuo: цель авто-перевода — правило дуо duopulse-196 (duopulse-201)", () => {
  /** ASR-кэш-хит с lang из аргумента: applySet уходит в авто-перевод —
   *  язык оригинала управляем без живого YouTube. */
  const startDoneLang = (lang: string) => ({
    status: "done",
    cues: [{ startMs: 0, endMs: 900, text: `привет мир ${lang}` }],
    lang,
    fromCache: true,
    engine: "local:whisper",
  });

  it("русский оригинал + дефолт «авто» → вторая строка gtx:en (не соло)", async () => {
    localStorage.clear();
    const gtxCalls: Array<{ from: string; to: string }> = [];
    const invoke: DuoInvoke = (cmd, args) => {
      if (cmd === "subtitles_asr_start") return Promise.resolve(startDoneLang("ru"));
      if (cmd === "duo_translate_texts") {
        const a = args as { texts: string[]; from: string; to: string };
        gtxCalls.push({ from: a.from, to: a.to });
        return Promise.resolve(a.texts.map((t) => `✓${t}`));
      }
      return Promise.resolve({});
    };
    const { duo, statuses } = makeDuo(invoke);
    (duo as unknown as { videoId: string }).videoId = "abc12345678";
    await duo.recognizeSpeech();
    expect(gtxCalls.length).toBeGreaterThan(0); // перевод ПОДНЯЛСЯ (раньше — соло)
    expect(gtxCalls[0]).toEqual({ from: "ru", to: "en" }); // правило 196: ru → en
    expect(statuses.some((s) => (s.text ?? "").includes("ru → en"))).toBe(true);
    const tracks = ((window as unknown as { __duoDebug: () => { engine: { tracks: Array<{ id: string }> } } }).__duoDebug().engine.tracks ?? []);
    expect(tracks.map((t) => t.id)).toContain("asr:ru+gtx:en");
    // лог статусов (duopulse-201): короткие статусы видны смоукам без панели
    const dbg = (window as unknown as { __duoDebug: () => { statusLog: string[] } }).__duoDebug();
    expect((dbg.statusLog ?? []).join("\n")).toContain("ru → en");
  });

  it("нерусский оригинал + дефолт «авто» → gtx:ru (паритет прежнего поведения)", async () => {
    localStorage.clear();
    const gtxCalls: Array<{ to: string }> = [];
    const invoke: DuoInvoke = (cmd, args) => {
      if (cmd === "subtitles_asr_start") return Promise.resolve(startDoneLang("ko"));
      if (cmd === "duo_translate_texts") {
        const a = args as { texts: string[]; to: string };
        gtxCalls.push({ to: a.to });
        return Promise.resolve(a.texts.map((t) => `✓${t}`));
      }
      return Promise.resolve({});
    };
    const { duo } = makeDuo(invoke);
    (duo as unknown as { videoId: string }).videoId = "abc12345678";
    await duo.recognizeSpeech();
    expect(gtxCalls.length).toBeGreaterThan(0);
    expect(gtxCalls.every((c) => c.to === "ru")).toBe(true);
  });

  it("явный выбор gtx:uk в панели не перетирается правилом", async () => {
    localStorage.clear();
    const gtxCalls: Array<{ to: string }> = [];
    const invoke: DuoInvoke = (cmd, args) => {
      if (cmd === "subtitles_asr_start") return Promise.resolve(startDoneLang("ru"));
      if (cmd === "duo_translate_texts") {
        const a = args as { texts: string[]; to: string };
        gtxCalls.push({ to: a.to });
        return Promise.resolve(a.texts.map((t) => `✓${t}`));
      }
      return Promise.resolve({});
    };
    const { duo } = makeDuo(invoke);
    (duo as unknown as { videoId: string }).videoId = "abc12345678";
    await duo.recognizeSpeech(); // ru → en (правило)
    duo.update({ translation: "gtx:uk" }); // явный выбор пользователя
    await vi.waitFor(() => expect(gtxCalls.some((c) => c.to === "uk")).toBe(true));
    // последнее слово — за пользователем, не за правилом
    expect(gtxCalls[gtxCalls.length - 1]?.to).toBe("uk");
  });

  it("выбор «перевод — готовая дорожка» (track:) не заменяется правилом на gtx", async () => {
    localStorage.clear();
    const gtxCalls: Array<{ to: string }> = [];
    const invoke: DuoInvoke = (cmd, args) => {
      if (cmd === "subtitles_asr_start") return Promise.resolve(startDoneLang("ru"));
      if (cmd === "duo_translate_texts") {
        const a = args as { texts: string[]; to: string };
        gtxCalls.push({ to: a.to });
        return Promise.resolve(a.texts.map((t) => `✓${t}`));
      }
      return Promise.resolve({});
    };
    const { duo } = makeDuo(invoke);
    (duo as unknown as { videoId: string }).videoId = "abc12345678";
    await duo.recognizeSpeech();
    const before = gtxCalls.length;
    duo.update({ translation: "track:yt:en" }); // дорожка видео, не gtx
    await new Promise((r) => setTimeout(r, 300));
    expect(gtxCalls.length).toBe(before); // правило не втянуло обратно в gtx
  });
});

describe("MobileDuo: субтитры всегда включены + правило ru/uk → en (duopulse-216)", () => {
  it("open() нового видео поднимает выключенный показ и переводит украинский на en", async () => {
    localStorage.clear();
    // показ выключали на прошлом видео — персист «выкл» (перевод — авто)
    localStorage.setItem("duopulse.duo.mobile.v1", JSON.stringify({ enabled: false, translation: "auto" }));
    const gtxTo: string[] = [];
    const invoke: DuoInvoke = (cmd, args) => {
      if (cmd === "duo_yt_player")
        return Promise.resolve({
          videoDetails: { videoId: "abc12345678", title: "UA video" },
          playabilityStatus: { status: "OK" },
          captions: {
            playerCaptionsTracklistRenderer: {
              captionTracks: [
                { languageCode: "uk", kind: "asr", baseUrl: "https://x/tt?lang=uk", name: { simpleText: "Ukrainian (auto)" }, isTranslatable: true },
              ],
              translationLanguages: [],
              audioTracks: [],
            },
          },
        });
      if (cmd === "duo_fetch_cues")
        return Promise.resolve({ status: 200, cues: [{ startMs: 0, endMs: 900, text: "привіт" }] });
      if (cmd === "duo_translate_texts") {
        gtxTo.push((args as { to: string }).to);
        return Promise.resolve(["hello"]);
      }
      return Promise.resolve({});
    };
    const { duo, statuses } = makeDuo(invoke);
    expect(duo.currentSettings.enabled).toBe(false); // до видео — как выключили
    await duo.open("abc12345678");
    // плеер-iframe в happy-dom недоступен — движок тикает от фейковых часов
    (duo as unknown as { engine: { attach(v: unknown): void } }).engine.attach({
      currentTime: 0,
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    // новое видео стартует с дуо (паритет десктопу duopulse-203) и персистит «вкл»
    expect(duo.currentSettings.enabled).toBe(true);
    expect(JSON.parse(localStorage.getItem("duopulse.duo.mobile.v1")!).enabled).toBe(true);
    // украинский оригинал — авто-перевод на английский (duopulse-216)
    await vi.waitFor(() =>
      expect(statuses.some((s) => /перевожу|перевод \d/.test(s.text ?? ""))).toBe(true), 1500);
    expect(gtxTo[0]).toBe("en");
    // порядок строк плашки (паритет duopulse-206): ПЕРЕВОД — верхней строкой,
    // оригинал — нижней (duopulse-216)
    await vi.waitFor(() => {
      const rowsEls = [...document.querySelectorAll(".m-duo-overlay .m-duo-row")];
      expect(rowsEls.map((r) => r.textContent)).toEqual(["hello", "привіт"]);
    }, 1500);
  });
});

describe("MobileDuo: ручная дорожка прежде авто (duopulse-288)", () => {
  /** ErlMXIe8R3I: авто-английская первой, ручная — «en-US» (живой ответ 19.12.2026). */
  const antidotePlayer = {
    videoDetails: { videoId: "ErlMXIe8R3I", title: "Anne Bloom - Antidote" },
    playabilityStatus: { status: "OK" },
    captions: {
      playerCaptionsTracklistRenderer: {
        captionTracks: [
          { languageCode: "en", kind: "asr", baseUrl: "https://x/tt?lang=en", name: { simpleText: "English (auto-generated)" }, isTranslatable: true },
          { languageCode: "en-US", baseUrl: "https://x/tt?lang=en-US", name: { simpleText: "English (United States)" }, isTranslatable: true },
        ],
        translationLanguages: [{ languageCode: "ru" }],
        audioTracks: [],
      },
    },
  };

  const makeAntidoteDuo = () => {
    const fetched: string[] = [];
    const gtx: Array<{ from: string; to: string }> = [];
    const invoke: DuoInvoke = (cmd, args) => {
      if (cmd === "duo_yt_player") return Promise.resolve(antidotePlayer);
      if (cmd === "duo_fetch_cues") {
        fetched.push(String((args as { url: string }).url));
        return Promise.resolve({ status: 200, cues: [{ startMs: 0, endMs: 900, text: "antidote" }] });
      }
      if (cmd === "duo_translate_texts") {
        const a = args as { from: string; to: string; texts: string[] };
        gtx.push({ from: a.from, to: a.to });
        return Promise.resolve(a.texts.map((t) => `✓${t}`));
      }
      return Promise.resolve({});
    };
    return { ...makeDuo(invoke), fetched, gtx };
  };

  it("свежий профиль: основа — ручная en-US, тело качается у неё, перевод gtx идёт с первичного подтега en", async () => {
    localStorage.clear();
    const { duo, fetched, gtx } = makeAntidoteDuo();
    await duo.open("ErlMXIe8R3I");
    expect(duo.currentSettings.originalId).toBe("yt:en-US"); // не yt:en:asr первой дорожкой
    await vi.waitFor(() => expect(gtx.length).toBe(1), 1500);
    expect(fetched[0]).toContain("lang=en-US"); // cue — ручной дорожки
    expect(gtx[0]).toEqual({ from: "en", to: "ru" }); // источник «en-US» → gtx ждёт базовый код
  });

  it("сохранённый АВТО-оригинал прошлого видео не залипает: заменяется ручной того же языка", async () => {
    localStorage.clear();
    // прежний дефолт оставил в профиле авто-английскую — без правки id «жив»
    localStorage.setItem(
      "duopulse.duo.mobile.v1",
      JSON.stringify({ enabled: true, originalId: "yt:en:asr", translation: "auto" }),
    );
    const { duo, fetched } = makeAntidoteDuo();
    await duo.open("ErlMXIe8R3I");
    expect(duo.currentSettings.originalId).toBe("yt:en-US");
    await vi.waitFor(() => expect(fetched.length).toBeGreaterThan(0), 1500);
    expect(fetched[0]).toContain("lang=en-US");
  });

  it("сохранённый РУЧНОЙ выбор не трогается: ручная иного/этого языка живёт как выбрал пользователь", async () => {
    localStorage.clear();
    localStorage.setItem(
      "duopulse.duo.mobile.v1",
      JSON.stringify({ enabled: true, originalId: "yt:en-US", translation: "none" }),
    );
    const { duo } = makeAntidoteDuo();
    await duo.open("ErlMXIe8R3I");
    expect(duo.currentSettings.originalId).toBe("yt:en-US");
  });
});

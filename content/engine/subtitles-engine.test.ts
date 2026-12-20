// Движок показа (задача 3.2): часы video.currentTime, подписки
// timeupdate/seeked, offset, правило 150 мс для скачков (docs/03 §4).
// Видео подменено фейком — движку нужен только currentTime/подписки.
import { describe, expect, it, vi } from "vitest";
import {
  SubtitlesEngine,
  MIN_REMAINING_AFTER_SEEK_MS,
  OFFSET_LIMIT_MS,
  type ActiveRow,
  type VideoLike,
} from "./subtitles-engine";
import type { Track } from "../types";

function fakeVideo(): VideoLike & { fire(type: string): void } {
  const listeners = new Map<string, Array<() => void>>();
  return {
    currentTime: 0,
    addEventListener(type, listener) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    removeEventListener(type, listener) {
      listeners.set(type, (listeners.get(type) ?? []).filter((l) => l !== listener));
    },
    fire(type) {
      for (const l of listeners.get(type) ?? []) l();
    },
  };
}

/** Видео с покадровым колбэком (docs/03 §4 п.1): runFrames(n) исполняет n
 * запланированных кадров (движок перепланирует следующий в каждом). */
function frameVideo(): VideoLike & {
  canceled: number;
  framesWaiting(): number;
  runFrames(count: number): void;
} {
  const listeners = new Map<string, Array<() => void>>();
  let scheduled: Array<() => void> = [];
  let canceled = 0;
  return {
    currentTime: 0,
    addEventListener(type: string, listener: () => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    removeEventListener(type: string, listener: () => void) {
      listeners.set(type, (listeners.get(type) ?? []).filter((l) => l !== listener));
    },
    requestVideoFrameCallback(cb: () => void): number {
      scheduled.push(cb);
      return scheduled.length;
    },
    cancelVideoFrameCallback(): void {
      canceled += scheduled.length;
      scheduled = [];
    },
    get canceled() {
      return canceled;
    },
    framesWaiting: () => scheduled.length,
    runFrames(count: number): void {
      for (let i = 0; i < count && scheduled.length > 0; i++) {
        const cb = scheduled.shift()!;
        cb(); // движок тикает и перепланирует следующий кадр
      }
    },
  };
}

const track = (cues: Array<[number, number, string]>): Track => ({
  id: "test:ru",
  source: "test",
  lang: "ru",
  role: "original",
  cues: cues.map(([startMs, endMs, text]) => ({ startMs, endMs, text })),
});

/** Движок + запись всех эмитов строк (снимки по смене набора). */
function harness(cues: Array<[number, number, string]>) {
  const emits: ActiveRow[][] = [];
  const onRowsChange = vi.fn((rows: ActiveRow[]) => emits.push(rows));
  const engine = new SubtitlesEngine({ onRowsChange });
  engine.setTracks([track(cues)]);
  /** Текущие строки движка (устойчивее эмитов: пустой набор не переэмитится). */
  const shown = (): ActiveRow[] => engine.state().activeRows;
  return { engine, emits, onRowsChange, shown };
}

describe("SubtitlesEngine — выбор cue по времени", () => {
  it("липкая реплика: cue держится в паузе между репликами и после конца (duopulse-281)", () => {
    const { engine, emits } = harness([
      [1000, 3000, "Первая"],
      [4000, 6000, "Вторая"],
    ]);
    const video = fakeVideo();
    engine.attach(video);

    video.currentTime = 2.0;
    video.fire("timeupdate");
    expect(emits[emits.length - 1]).toEqual([{ trackId: "test:ru", lang: "ru", role: "original", text: "Первая" }]);

    video.currentTime = 3.5; // пауза между репликами — держится до начала второй
    video.fire("timeupdate");
    expect(emits[emits.length - 1]).toEqual([{ trackId: "test:ru", lang: "ru", role: "original", text: "Первая" }]);

    video.currentTime = 5.0;
    video.fire("timeupdate");
    expect(emits[emits.length - 1]).toEqual([{ trackId: "test:ru", lang: "ru", role: "original", text: "Вторая" }]);

    video.currentTime = 6.5; // после конца — держится запас STICKY_HOLD_MS
    video.fire("timeupdate");
    expect(emits[emits.length - 1]).toEqual([{ trackId: "test:ru", lang: "ru", role: "original", text: "Вторая" }]);

    video.currentTime = 9.0; // 6000 + 2500 истекли — плашка ушла
    video.fire("timeupdate");
    expect(emits[emits.length - 1]).toEqual([]);
  });

  it("перерисовка только при смене набора строк (не на каждый кадр)", () => {
    const { engine, onRowsChange } = harness([[1000, 30000, "Длинная"]]);
    const video = fakeVideo();
    engine.attach(video);
    onRowsChange.mockClear();

    for (let t = 1.0; t <= 5.0; t += 0.25) {
      video.currentTime = t;
      video.fire("timeupdate");
    }
    // единственный эмит — активация реплики на t=1.0, дальше набор не менялся
    expect(onRowsChange).toHaveBeenCalledTimes(1);
  });

  it("строки набора идут в порядке дорожек, неся свой язык и роль (duopulse-203/206)", () => {
    const first: Track = { id: "a:orig", source: "test", lang: "en", role: "original", cues: [{ startMs: 0, endMs: 5000, text: "orig" }] };
    const second: Track = { id: "a:ru", source: "test", lang: "ru", role: "translation", cues: [{ startMs: 0, endMs: 5000, text: "перевод" }] };
    const emits: ActiveRow[][] = [];
    const engine = new SubtitlesEngine({ onRowsChange: (rows) => emits.push(rows) });
    engine.setTracks([first, second]);
    const video = fakeVideo();
    engine.attach(video);
    video.currentTime = 2.0;
    video.fire("timeupdate");
    expect(emits[emits.length - 1]).toEqual([
      { trackId: "a:orig", lang: "en", role: "original", text: "orig" },
      { trackId: "a:ru", lang: "ru", role: "translation", text: "перевод" },
    ]);
  });
});

describe("SubtitlesEngine — липкие фразы и парная синхронизация (duopulse-281)", () => {
  const mkTrack = (id: string, lang: string, role: "original" | "translation", cues: Array<[number, number, string]>): Track => ({
    id,
    source: "test",
    lang,
    role,
    cues: cues.map(([startMs, endMs, text]) => ({ startMs, endMs, text })),
  });

  /** Движок на двух дорожках + тексты строк одной строкой «en+ru». */
  const duo = (enCues: Array<[number, number, string]>, ruCues: Array<[number, number, string]>) => {
    const engine = new SubtitlesEngine({ onRowsChange: () => {} });
    engine.setTracks([mkTrack("e", "en", "original", enCues), mkTrack("r", "ru", "translation", ruCues)]);
    const video = fakeVideo();
    engine.attach(video);
    const texts = () => engine.state().activeRows.map((r) => r.text).join("+");
    return { engine, video, texts };
  };

  it("длинная тишина: плашка уходит после STICKY_HOLD_MS и возвращается со следующей репликой", () => {
    const { engine, shown } = harness([
      [1000, 3000, "A"],
      [12000, 14000, "B"],
    ]);
    const video = fakeVideo();
    engine.attach(video);

    video.currentTime = 3.2; // после конца A — липкое окно до 5500
    video.fire("timeupdate");
    expect(shown().map((r) => r.text)).toEqual(["A"]);

    video.currentTime = 8.0; // тишина глубже запаса держания — плашки нет
    video.fire("timeupdate");
    expect(shown()).toEqual([]);

    video.currentTime = 13.0;
    video.fire("timeupdate");
    expect(shown().map((r) => r.text)).toEqual(["B"]);

    video.currentTime = 16.6; // 14000 + 2500 истекли
    video.fire("timeupdate");
    expect(shown()).toEqual([]);
  });

  it("пара дорожек переключается одновременно, в центре окна рассинхрона границ", () => {
    // Границы фраз: EN — 10500, RU — 11200 (окно 700 мс): смена — одна, в
    // центре (10850). До неё пара держит СТАРЫЕ строки, после — сразу ОБЕ
    // новые; смешанной пары (новый EN + старая RU) не бывает.
    const { video, texts } = duo(
      [
        [1000, 10000, "E1"],
        [10500, 13000, "E2"],
      ],
      [
        [1000, 11000, "R1"],
        [11200, 14000, "R2"],
      ],
    );

    video.currentTime = 10.4;
    video.fire("timeupdate"); // до обеих границ
    expect(texts()).toBe("E1+R1");

    // непрерывный показ шагами ≤ 250 мс (крупнее — движок считает seek'ом)
    video.currentTime = 10.5;
    video.fire("timeupdate");
    video.currentTime = 10.6;
    video.fire("timeupdate");
    video.currentTime = 10.7;
    video.fire("timeupdate"); // граница EN прошла, RU нет — центр 10850 держит старую пару
    expect(texts()).toBe("E1+R1");

    video.currentTime = 10.9;
    video.fire("timeupdate"); // центр окна пройден — обе строки сменились разом
    expect(texts()).toBe("E2+R2");
  });

  it("быстрые реплики одной дорожки не проглатываются кластером границ", () => {
    // Две реплики EN с началами 10000/10700 и RU на 10000/11600: вторая
    // граница EN обязана стать ОТДЕЛЬНОЙ сменой (повтор дорожки закрывает
    // кластер) — первая реплика EN показывается своим окном [10000, 11150),
    // а не проглатывается перескоком сразу ко второй. Близкая граница RU
    // (11600) сливается с ней в одну смену в центре 11150.
    const { video, texts } = duo(
      [
        [10000, 10500, "E1"],
        [10700, 11000, "E2"],
      ],
      [
        [10000, 10500, "R1"],
        [11600, 12000, "R2"],
      ],
    );

    video.currentTime = 10.3;
    video.fire("timeupdate");
    expect(texts()).toBe("E1+R1");

    video.currentTime = 10.5;
    video.fire("timeupdate");
    video.currentTime = 10.7;
    video.fire("timeupdate");
    video.currentTime = 10.9;
    video.fire("timeupdate");
    video.currentTime = 11.1;
    video.fire("timeupdate"); // всё ещё старая пара: смена одна, в центре 11150
    expect(texts()).toBe("E1+R1");

    video.currentTime = 11.2;
    video.fire("timeupdate"); // центр пройден — обе строки сменились разом
    expect(texts()).toBe("E2+R2");
  });

  it("пауза между репликами одной пары не проваливает плашку поодиночке", () => {
    // RU-дорожка заканчивается позже EN (рассинхрон переводов hdrezka):
    // в паузе пара держится ЦЕЛИКОМ — одиночной русской строки не остаётся.
    const { video, texts } = duo(
      [
        [1000, 3000, "E1"],
        [5000, 7000, "E2"],
      ],
      [
        [1000, 3600, "R1"],
        [5500, 7200, "R2"],
      ],
    );

    video.currentTime = 3.2; // обе реплики закончились, следующая на 5000
    video.fire("timeupdate");
    expect(texts()).toBe("E1+R1");

    video.currentTime = 4.4; // EN-граница близко (5000), RU-граница 5500: кластер, центр 5250
    video.fire("timeupdate");
    expect(texts()).toBe("E1+R1");

    video.currentTime = 5.3;
    video.fire("timeupdate");
    expect(texts()).toBe("E2+R2");
  });
  it("duopulse-305: рассинхрон границ 1–1,5 с — по-прежнему одна смена в центре", () => {
    // hdrezka, «He blew on it.» ↔ «Он дунул на нее.»: границы в 1150 мс —
    // при окне 1000 мс строки менялись поодиночке (английская в 13490,
    // русская в 14640); теперь смена одна, в центре (14065).
    const { video, texts } = duo(
      [
        [1000, 12880, "E1"],
        [13490, 15000, "E2"],
      ],
      [
        [1000, 13510, "R1"],
        [14640, 16000, "R2"],
      ],
    );

    video.currentTime = 13.6;
    video.fire("timeupdate"); // граница EN прошла, RU нет — центр держит старую пару
    expect(texts()).toBe("E1+R1");

    video.currentTime = 13.9;
    video.fire("timeupdate");
    expect(texts()).toBe("E1+R1");

    video.currentTime = 14.2;
    video.fire("timeupdate"); // центр 14065 пройден — обе строки сменились разом
    expect(texts()).toBe("E2+R2");
  });

  it("duopulse-305: дальше окна (1,8 с) строки переключаются каждая своим временем", () => {
    // Рассинхрон больше окна — границы не склеиваем (по .vtt дальше 1,8 с —
    // чужие фразы): EN уходит на новую фразу своим временем, RU держит свою.
    const { video, texts } = duo(
      [
        [1000, 12800, "E1"],
        [13000, 14000, "E2"],
      ],
      [
        [1000, 12800, "R1"],
        [14800, 16000, "R2"],
      ],
    );

    video.currentTime = 12.6;
    video.fire("timeupdate"); // до обеих границ
    expect(texts()).toBe("E1+R1");

    video.currentTime = 13.2;
    video.fire("timeupdate"); // EN один на новой фразе (13000)
    expect(texts()).toBe("E2");

    video.currentTime = 14.9;
    video.fire("timeupdate"); // RU один на своей (14800): просроченный EN не висит рядом
    expect(texts()).toBe("R2");
  });

  it("duopulse-305: просроченная строка не висит рядом с чужой новой фразой другой дорожки", () => {
    // hdrezka: «Stand back here, please» рядом с залипшим «Разыскивается Мерси
    // Толливер» — RU-cue давно закончился, EN ушёл на неперекрывающуюся фразу:
    // пара рассыпается, показывается живая строка. Просроченные строки ОДНОЙ
    // пары (пауза между репликами) держатся вместе, как прежде (281).
    const { video, texts } = duo(
      [
        [1000, 3000, "E1"],
        [4500, 6500, "E2"],
      ],
      [
        [1000, 2400, "R1"],
        [9000, 11000, "R2"],
      ],
    );

    video.currentTime = 4.2;
    video.fire("timeupdate"); // обе просрочены, но перекрываются — пара держится
    expect(texts()).toBe("E1+R1");

    video.currentTime = 4.6;
    video.fire("timeupdate"); // EN на новой фразе, старая RU ей чужая
    expect(texts()).toBe("E2");
  });

  it("duopulse-305: граница склеивается с БЛИЖАЙШЕЙ границей другой дорожки, а не с соседней", () => {
    // EN 10000 / 10600, RU 10500: русской границе ближе ВТОРАЯ английская
    // (100 мс), чем первая (500 мс). Цепочка кластеров склеивала её с первой:
    // «R2» вставала рядом с «E2» на 300 мс. Теперь смена пары одна, в центре
    // 10550, реплика E2 показывается своим полным окном.
    const { video, texts } = duo(
      [
        [8000, 10000, "E1"],
        [10000, 10600, "E2"],
        [10600, 12000, "E3"],
      ],
      [
        [8000, 10400, "R1"],
        [10500, 12000, "R2"],
      ],
    );

    video.currentTime = 10.3;
    video.fire("timeupdate"); // EN один на E2, RU ещё на R1 (E2 и R1 перекрываются)
    expect(texts()).toBe("E2+R1");

    video.currentTime = 10.5;
    video.fire("timeupdate"); // до центра 10550 — RU не убежала
    expect(texts()).toBe("E2+R1");

    video.currentTime = 10.7;
    video.fire("timeupdate");
    expect(texts()).toBe("E3+R2");
  });

  it("duopulse-305: три дорожки — границы переключаются одной группой с ближайшими", () => {
    // EN 10500, DE 10500, RU 11700: все три — одна смена в центре группы (10900).
    const engine = new SubtitlesEngine({ onRowsChange: () => {} });
    engine.setTracks([
      mkTrack("e", "en", "original", [[1000, 10000, "E1"], [10500, 13000, "E2"]]),
      mkTrack("r", "ru", "translation", [[1000, 11000, "R1"], [11700, 14000, "R2"]]),
      mkTrack("d", "de", "translation", [[1000, 10000, "D1"], [10500, 13000, "D2"]]),
    ]);
    const video = fakeVideo();
    engine.attach(video);
    const texts = () => engine.state().activeRows.map((r) => r.text).join("+");

    video.currentTime = 10.6;
    video.fire("timeupdate");
    expect(texts()).toBe("E1+R1+D1");

    video.currentTime = 11.0;
    video.fire("timeupdate");
    expect(texts()).toBe("E2+R2+D2");
  });
});

describe("SubtitlesEngine — seek (docs/03 §4: правило 150 мс)", () => {
  it("скачок в хвост липкого окна с остатком < 150 мс — cue не показывается", () => {
    const { engine, shown } = harness([[1000, 3000, "Первая"]]);
    const video = fakeVideo();
    engine.attach(video);

    // показ реплики — липкое окно до 3000+2500=5500; остаток 110 мс
    video.currentTime = 5.5 - (MIN_REMAINING_AFTER_SEEK_MS - 40) / 1000;
    video.fire("seeked");
    expect(shown()).toEqual([]);
  });

  it("скачок с остатком ≥ 150 мс — cue показывается", () => {
    const { engine, shown } = harness([[1000, 3000, "Первая"]]);
    const video = fakeVideo();
    engine.attach(video);

    video.currentTime = 5.3; // до конца липкого окна 200 мс
    video.fire("seeked");
    expect(shown()).toEqual([{ trackId: "test:ru", lang: "ru", role: "original", text: "Первая" }]);
  });

  it("подавленный скачком cue не «вспыхивает» на остатке при продолжении показа", () => {
    const { engine, shown } = harness([
      [1000, 3000, "Первая"],
      [4000, 6000, "Вторая"],
      [7000, 9000, "Третья"],
    ]);
    const video = fakeVideo();
    engine.attach(video);

    video.currentTime = 6.9; // липкое окно «Вторая» кончается на границе «Третья» (7000) — остаток 100 мс, подавлена
    video.fire("seeked");
    expect(shown()).toEqual([]);

    video.currentTime = 6.95; // продолжение: до конца 50 мс — не вспыхивает
    video.fire("timeupdate");
    expect(shown()).toEqual([]);

    video.currentTime = 6.99; // всё ещё та же реплика в последних мс
    video.fire("timeupdate");
    expect(shown()).toEqual([]);

    video.currentTime = 7.5; // следующая реплика — показывается
    video.fire("timeupdate");
    expect(shown()).toEqual([{ trackId: "test:ru", lang: "ru", role: "original", text: "Третья" }]);
  });

  it("программный скачок без seeked распознаётся по |Δt| > 250 мс", () => {
    const { engine, shown } = harness([
      [1000, 3000, "Первая"],
      [10000, 13000, "Дальняя"],
    ]);
    const video = fakeVideo();
    engine.attach(video);

    video.currentTime = 2.5;
    video.fire("timeupdate");
    expect(shown()).toEqual([{ trackId: "test:ru", lang: "ru", role: "original", text: "Первая" }]);

    // Реплика [1000,3000] «осталась» в прошлом при t=12 — активна «Дальняя»;
    // назад по таймлайну призраков нет:
    video.currentTime = 5.4; // Δ ≈ 6,6 c назад, до конца липкого окна «Первая» (5500) — 100 мс, подавлена
    video.fire("timeupdate");
    expect(shown()).toEqual([]);
  });

  it("скачок назад по таймлайну не оставляет призраков предыдущего cue", () => {
    const { engine, shown } = harness([[1000, 3000, "A"], [12000, 15000, "D"]]);
    const video = fakeVideo();
    engine.attach(video);

    video.currentTime = 13.0;
    video.fire("seeked");
    expect(shown()).toEqual([{ trackId: "test:ru", lang: "ru", role: "original", text: "D" }]);

    video.currentTime = 2.0;
    video.fire("seeked");
    expect(shown()).toEqual([{ trackId: "test:ru", lang: "ru", role: "original", text: "A" }]);
  });
});

describe("SubtitlesEngine — offset (docs/03 §4: применяется к набору)", () => {
  it("положительный offset показывает субтитры позже", () => {
    const { engine, shown } = harness([[1000, 3000, "Первая"]]);
    const video = fakeVideo();
    engine.attach(video);

    engine.setOffset(500);
    video.currentTime = 1.4; // без сдвига реплика уже идёт (1400 > 1000)
    video.fire("timeupdate");
    expect(shown()).toEqual([]); // со сдвигом +500 начало на 1500 — ещё рано

    video.currentTime = 1.6;
    video.fire("timeupdate");
    expect(shown()).toEqual([{ trackId: "test:ru", lang: "ru", role: "original", text: "Первая" }]);
  });

  it("отрицательный offset показывает субтитры раньше", () => {
    const { engine, emits } = harness([[2000, 4000, "Реплика"]]);
    const video = fakeVideo();
    engine.attach(video);

    engine.setOffset(-1000);
    video.currentTime = 1.2; // реплика начнётся на 2000-1000=1000 — уже идёт
    video.fire("timeupdate");
    expect(emits[emits.length - 1]).toEqual([{ trackId: "test:ru", lang: "ru", role: "original", text: "Реплика" }]);
  });

  it("offset зажимается пределом ±10 c", () => {
    const { engine } = harness([[0, 1000, "x"]]);
    engine.setOffset(999_999);
    expect(engine.getOffset()).toBe(OFFSET_LIMIT_MS);
    engine.setOffset(-999_999);
    expect(engine.getOffset()).toBe(-OFFSET_LIMIT_MS);
  });

  it("смена offset мгновенно пересчитывает строку (без ожидания timeupdate)", () => {
    const { engine, shown } = harness([[1000, 3000, "Первая"]]);
    const video = fakeVideo();
    engine.attach(video);

    video.currentTime = 1.2;
    video.fire("timeupdate");
    expect(shown()).toEqual([{ trackId: "test:ru", lang: "ru", role: "original", text: "Первая" }]);

    engine.setOffset(2000); // теперь эффективное время -0.8 с — реплика ещё не началась
    expect(shown()).toEqual([]);
  });
});

describe("SubtitlesEngine — покадровая точность rVFC (задача 3.5, docs/03 §4 п.1)", () => {
  it("кадры видео тикают движком: cue появляется по rVFC без timeupdate", () => {
    const { engine, shown } = harness([[1000, 3000, "Первая"]]);
    const video = frameVideo();
    engine.attach(video);

    video.currentTime = 2.0;
    video.runFrames(1); // кадр отрисован — timeupdate не приходит
    expect(shown()).toEqual([{ trackId: "test:ru", lang: "ru", role: "original", text: "Первая" }]);

    video.currentTime = 3.5;
    video.runFrames(1);
    // duopulse-281: реплика липкая — после конца держится (окно до 3000+2500)
    expect(shown()).toEqual([{ trackId: "test:ru", lang: "ru", role: "original", text: "Первая" }]);

    video.currentTime = 6.0;
    video.runFrames(1);
    expect(shown()).toEqual([]);
  });

  it("перерисовка только при смене набора: поток кадров не спамит эмитами", () => {
    const { engine, onRowsChange } = harness([[1000, 30000, "Длинная"]]);
    const video = frameVideo();
    engine.attach(video);
    onRowsChange.mockClear();

    for (let t = 1.0; t <= 3.0; t += 0.1) {
      video.currentTime = t;
      video.runFrames(1);
    }
    expect(onRowsChange).toHaveBeenCalledTimes(1); // только активация реплики
  });

  it("detach останавливает кадровой цикл: кадры прошлого видео не тикают", () => {
    const { engine, shown } = harness([[1000, 30000, "Длинная"]]);
    const video = frameVideo();
    engine.attach(video);
    video.currentTime = 2.0;
    video.runFrames(1);
    expect(shown()).toEqual([{ trackId: "test:ru", lang: "ru", role: "original", text: "Длинная" }]);

    engine.detach();
    expect(video.canceled).toBe(1); // ожидающий кадр снят с планирования
    const waiting = video.framesWaiting();
    video.currentTime = 4.0;
    video.runFrames(10);
    expect(video.framesWaiting()).toBe(waiting);
    expect(shown()).toEqual([]);
  });

  it("резкий seek между кадрами распознаётся по |Δt| > 250 мс — призраков нет", () => {
    const { engine, shown } = harness([[1000, 3000, "A"], [12000, 15000, "D"]]);
    const video = frameVideo();
    engine.attach(video);

    video.currentTime = 13.0;
    video.runFrames(1);
    expect(shown()).toEqual([{ trackId: "test:ru", lang: "ru", role: "original", text: "D" }]);

    video.currentTime = 2.9; // Δ ≈ 10 с назад — липкое окно реплики A (до 5,5 с) живо
    video.runFrames(1);
    expect(shown()).toEqual([{ trackId: "test:ru", lang: "ru", role: "original", text: "A" }]);

    video.currentTime = 5.4; // Δ ≈ 2,5 с: хвост липкого окна 100 мс < 150 — подавлено
    video.runFrames(1);
    expect(shown()).toEqual([]); // без вспышки
  });

  it("state().frameCallback — есть ли покадровая подписка (диагностика)", () => {
    const { engine } = harness([[0, 1000, "x"]]);
    expect(engine.state().frameCallback).toBe(false); // видео ещё не привязано
    const video = frameVideo();
    engine.attach(video);
    expect(engine.state().frameCallback).toBe(true);
    engine.detach();
    expect(engine.state().frameCallback).toBe(false);
  });
});

describe("SubtitlesEngine — привязка видео", () => {
  it("detach гасит показ и снимает подписки", () => {
    const { engine, shown } = harness([[1000, 30000, "Длинная"]]);
    const video = fakeVideo();
    engine.attach(video);
    video.currentTime = 2.0;
    video.fire("timeupdate");
    expect(shown()).toEqual([{ trackId: "test:ru", lang: "ru", role: "original", text: "Длинная" }]);

    engine.detach();
    expect(shown()).toEqual([]);
    video.currentTime = 3.0;
    video.fire("timeupdate");
    expect(shown()).toEqual([]); // подписки сняты — новых эмитов нет
  });

  it("повторная attach к тому же видео не дублирует подписки", () => {
    const { engine, onRowsChange } = harness([[1000, 30000, "Длинная"]]);
    const video = fakeVideo();
    engine.attach(video);
    engine.attach(video);
    onRowsChange.mockClear();
    video.currentTime = 2.0;
    video.fire("timeupdate");
    expect(onRowsChange).toHaveBeenCalledTimes(1); // не два эмита
  });

  it("state() отражает набор, offset и привязку (диагностика стендов)", () => {
    const { engine } = harness([[1000, 3000, "x"]]);
    const video = fakeVideo();
    engine.attach(video);
    video.currentTime = 2.0;
    video.fire("timeupdate");
    const s = engine.state();
    expect(s.attached).toBe(true);
    expect(s.trackCount).toBe(1);
    expect(s.offsetMs).toBe(0);
    expect(s.activeRows).toEqual([{ trackId: "test:ru", lang: "ru", role: "original", text: "x" }]);
  });
});

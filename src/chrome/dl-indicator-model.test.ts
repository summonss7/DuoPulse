// DuoPulse — модель индикатора загрузок кнопки «⬇» навбара (карточки
// 158/222): показ/скрытие и подсказка по счётчикам активных загрузок и типу
// вкладки. Файлы и медиа считаются вместе; на внутренней вкладке кнопка
// живёт только пока что-то качается — постоянного дубля двух кнопок с одной
// панелью «Скачать» больше нет (дуопульс-222).
// duopulse-266: кольцо-прогресс (ringMode/ringPercent) и части чипа
// (chipParts) — живой индикатор вместо 6-пиксельной пульс-точки.
import { describe, expect, it } from "vitest";
import {
  chipParts,
  dlButtonVisible,
  emptyDlIndicatorState,
  indicatorActive,
  indicatorTitle,
  ringMode,
  ringPercent,
} from "./dl-indicator-model";

const st = (over: Partial<ReturnType<typeof emptyDlIndicatorState>>) => ({
  ...emptyDlIndicatorState(),
  ...over,
});

describe("dlButtonVisible — показ кнопки «⬇»", () => {
  it("покой на внутренней вкладке — кнопки нет", () => {
    expect(dlButtonVisible(false, emptyDlIndicatorState())).toBe(false);
  });

  it("http(s)-вкладка — кнопка видна и без загрузок", () => {
    expect(dlButtonVisible(true, emptyDlIndicatorState())).toBe(true);
  });

  it("качается файл или медиа — видна и на внутренней вкладке", () => {
    expect(dlButtonVisible(false, st({ activeFiles: 1 }))).toBe(true);
    expect(dlButtonVisible(false, st({ activeMedia: 2 }))).toBe(true);
  });

  it("всё закончилось на внутренней вкладке — кнопка гаснет (нет дубля, 222)", () => {
    expect(dlButtonVisible(false, st({}))).toBe(false);
  });
});

describe("indicatorActive / indicatorTitle — счётчик и подсказка", () => {
  it("активные суммируются: файлы + медиа", () => {
    expect(indicatorActive(st({ activeFiles: 1, activeMedia: 1 }))).toBe(2);
    expect(indicatorActive(emptyDlIndicatorState())).toBe(0);
  });

  it("покой — базовый текст", () => {
    expect(indicatorTitle("Загрузки", emptyDlIndicatorState())).toBe("Загрузки");
  });

  it("активные — счётчик в подсказке", () => {
    expect(indicatorTitle("Загрузки", st({ activeFiles: 1, activeMedia: 1 }))).toContain("2");
  });
});

describe("ringMode — кольцо-прогресс кнопки (duopulse-266)", () => {
  it("покой — кольца нет", () => {
    expect(ringMode(emptyDlIndicatorState())).toBe("off");
  });

  it("файловая загрузка — спин: процента нет (WebView2 без Content-Length)", () => {
    expect(ringMode(st({ activeFiles: 1, bytes: 1024 }))).toBe("spin");
  });

  it("единственное медиа-задание с процентом — детерминированное кольцо", () => {
    expect(ringMode(st({ activeMedia: 1, percent: 42 }))).toBe("percent");
    expect(ringPercent(st({ activeMedia: 1, percent: 42.6 }))).toBe(43);
  });

  it("медиа с нулевым процентом (фаза инструментов/конверта) — спин", () => {
    expect(ringMode(st({ activeMedia: 1, percent: 0 }))).toBe("spin");
    expect(ringMode(st({ activeMedia: 1, percent: null }))).toBe("spin");
  });

  it("медиа + файлы одновременно — спин (сводный процент нечестен)", () => {
    expect(ringMode(st({ activeMedia: 1, percent: 80, activeFiles: 1 }))).toBe("spin");
  });

  it("два медиа-задания — спин (проценты не складываются)", () => {
    expect(ringMode(st({ activeMedia: 2, percent: 50 }))).toBe("spin");
  });

  it("ringPercent клампится в 0–100", () => {
    expect(ringPercent(st({ percent: 140 }))).toBe(100);
    expect(ringPercent(st({ percent: -5 }))).toBe(0);
  });
});

describe("chipParts — живая подпись чипа (duopulse-266)", () => {
  it("покой — пусто (чип скрыт)", () => {
    const p = chipParts(emptyDlIndicatorState());
    expect(p.count).toBe(0);
    expect(p.percent).toBeNull();
    expect(p.preparing).toBe(false);
  });

  it("файловая: байты и скорость, процента нет", () => {
    const p = chipParts(st({ activeFiles: 1, bytes: 15_000_000, speed: 3_200_000 }));
    expect(p.count).toBe(1);
    expect(p.percent).toBeNull();
    expect(p.bytes).toBe(15_000_000);
    expect(p.speed).toBe(3_200_000);
    expect(p.preparing).toBe(false);
  });

  it("медиа с процентом: percent заполнен, файловые байты не мешают 0", () => {
    const p = chipParts(st({ activeMedia: 1, percent: 73 }));
    expect(p.percent).toBe(73);
    expect(p.bytes).toBe(0);
  });

  it("медиа-фаза без байтов и процентов — preparing", () => {
    expect(chipParts(st({ activeMedia: 1, percent: 0 })).preparing).toBe(true);
  });

  it("файл стартовал, байтов ещё нет — тоже preparing (первая секунда)", () => {
    expect(chipParts(st({ activeFiles: 1, bytes: 0 })).preparing).toBe(true);
  });

  it("несколько закачек — счётчик в чипе", () => {
    expect(chipParts(st({ activeFiles: 2, bytes: 100, speed: 50 })).count).toBe(2);
    expect(chipParts(st({ activeFiles: 1, activeMedia: 1, bytes: 100 })).count).toBe(2);
  });
});

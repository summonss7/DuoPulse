// Тесты чистых помощников панели загрузки (карточка duopulse-118;
// форматирование файловых загрузок — duopulse-158; живой список заданий при
// параллельной работе — duopulse-319).
import { describe, expect, it } from "vitest";
import {
  AUDIO_FORMAT_OPTIONS,
  QUALITY_OPTIONS,
  fileDlStatusText,
  fmtBytes,
  fmtSec,
  fmtSpeed,
  focusJobId,
  isJobActive,
  jobHasPercent,
  jobRowText,
  modeLabel,
  newestActiveJob,
  parseRangeStart,
  parseTimeInput,
  phaseLabel,
  rangeValid,
  subsLangOptions,
} from "./options";
import type { FileDlInfo } from "../bridge/gen/types";
import type { BaseTrackInfo, DownloadJobInfo, TranslationLangInfo } from "../bridge/gen/types";

const job = (over: Partial<DownloadJobInfo>): DownloadJobInfo => ({
  jobId: 1,
  mode: "video",
  phase: "download",
  percent: 0,
  speed: "",
  eta: "",
  ...over,
});

const base = (id: string, name: string, kind: "manual" | "asr", original: boolean): BaseTrackInfo => ({
  id,
  lang: id.replace(/^yt:/, "").split("+")[0],
  kind,
  name,
  original,
  translatable: true,
});

describe("parseTimeInput", () => {
  it("разбирает мм:сс, чч:мм:сс и голые секунды", () => {
    expect(parseTimeInput("1:23")).toBe(83);
    expect(parseTimeInput("1:23:45")).toBe(5025);
    expect(parseTimeInput("12")).toBe(12);
    expect(parseTimeInput(" 0:30 ")).toBe(30);
  });
  it("мусор и нули — null", () => {
    expect(parseTimeInput("")).toBeNull();
    expect(parseTimeInput("1:99")).toBeNull();
    expect(parseTimeInput("0:00")).toBeNull();
    expect(parseTimeInput("abc")).toBeNull();
    expect(parseTimeInput("1:2:3:4")).toBeNull();
    expect(parseTimeInput("-5")).toBeNull();
  });
});

describe("fmtSec", () => {
  it("минуты и часы", () => {
    expect(fmtSec(83)).toBe("1:23");
    expect(fmtSec(5025)).toBe("1:23:45");
    expect(fmtSec(5)).toBe("0:05");
  });
});

describe("rangeValid", () => {
  it("старт обязателен, конец опционален и позже старта", () => {
    expect(rangeValid("1:23", "2:00")).toBe(true);
    expect(rangeValid("1:23", "")).toBe(true);
    // duopulse-338: пустое начало — с самого начала (жалоба «хочет хотя бы одну секунду»)
    expect(rangeValid("", "2:00")).toBe(true);
    expect(rangeValid("0", "2:00")).toBe(true);
    expect(rangeValid("0:00", "2:00")).toBe(true);
    // оба пустых — весь ролик, диапазона нет
    expect(rangeValid("", "")).toBe(false);
    expect(rangeValid("0:00", "")).toBe(false);
    expect(rangeValid("2:00", "1:23")).toBe(false);
    expect(rangeValid("2:00", "2:00")).toBe(false);
    expect(rangeValid("x", "y")).toBe(false);
  });
});

describe("parseRangeStart", () => {
  it("пустое поле и нули — 0 (с самого начала), мусор — null", () => {
    expect(parseRangeStart("")).toBe(0);
    expect(parseRangeStart("  ")).toBe(0);
    expect(parseRangeStart("0")).toBe(0);
    expect(parseRangeStart("0:00")).toBe(0);
    expect(parseRangeStart("00:00:00")).toBe(0);
    expect(parseRangeStart("1:23")).toBe(83);
    expect(parseRangeStart("abc")).toBeNull();
    expect(parseRangeStart("-5")).toBeNull();
  });
});

describe("subsLangOptions", () => {
  it("базовые дорожки с пометками + переводы", () => {
    const b = [
      base("yt:en", "English", "manual", true),
      base("yt:en:asr", "English (auto)", "asr", false),
    ];
    const t: TranslationLangInfo[] = [{ lang: "ru", name: "Русский" }];
    const opts = subsLangOptions(b, t);
    expect(opts.map((o) => o.value)).toEqual(["yt:en", "yt:en:asr", "ru"]);
    expect(opts[0].label).toBe("English •");
    expect(opts[1].label).toBe("English (auto) (авто)");
    expect(opts[2].label).toBe("Русский (перевод)");
  });
  it("пустой список — пустые опции", () => {
    expect(subsLangOptions([], [])).toEqual([]);
  });
});

describe("подписи", () => {
  it("фазы и режимы по-русски, неизвестное — как есть", () => {
    expect(phaseLabel("download")).toBe("загрузка");
    expect(phaseLabel("tools")).toBe("докачка инструментов (один раз)");
    expect(phaseLabel("weird")).toBe("weird");
    expect(modeLabel("audio")).toBe("музыка");
    expect(modeLabel("subs")).toBe("субтитры");
    expect(modeLabel("x")).toBe("x");
  });
  it("качества и форматы не пусты", () => {
    expect(QUALITY_OPTIONS[0]).toEqual({ value: "best", label: "лучшее" });
    expect(AUDIO_FORMAT_OPTIONS.map((o) => o.value)).toEqual(["m4a", "mp3"]);
  });
});

// файловые загрузки (карточка duopulse-158)
const file = (over: Partial<FileDlInfo>): FileDlInfo => ({
  id: 1,
  url: "https://example.com/a.mp3",
  fileName: "a.mp3",
  path: "D:\\Downloads\\a.mp3",
  state: "active",
  received: 0,
  speed: 0,
  error: null,
  ...over,
});

describe("fmtBytes / fmtSpeed (duopulse-158)", () => {
  it("байты → компактные подписи", () => {
    expect(fmtBytes(0)).toBe("0 Б");
    expect(fmtBytes(843)).toBe("843 Б");
    expect(fmtBytes(1024 * 900)).toBe("900 КБ");
    expect(fmtBytes(13 * 1024 * 1024)).toBe("13.0 МБ");
    expect(fmtBytes(2.5 * 1024 * 1024 * 1024)).toContain("ГБ");
  });
  it("скорость: 0/мусор — пусто, живая — «…/с»", () => {
    expect(fmtSpeed(0)).toBe("");
    expect(fmtSpeed(-5)).toBe("");
    expect(fmtSpeed(1024 * 1024)).toContain("МБ/с");
  });
});

describe("fileDlStatusText (duopulse-158)", () => {
  it("активная — скачивается с байтами и скоростью", () => {
    const text = fileDlStatusText(file({ received: 12.4 * 1024 * 1024, speed: 1.2 * 1024 * 1024 }));
    expect(text).toContain("скачивается");
    expect(text).toContain("12.4 МБ");
    expect(text).toContain("1.2 МБ/с");
  });
  it("без скорости — только байты", () => {
    expect(fileDlStatusText(file({ received: 500 }))).toBe("скачивается · 500 Б");
  });
  it("готовая — «готово», прерванная — причина", () => {
    expect(fileDlStatusText(file({ state: "done" }))).toBe("готово");
    expect(fileDlStatusText(file({ state: "error", error: "загрузка прервана" }))).toBe(
      "загрузка прервана",
    );
  });
  it("заблокированная вердиктом безопасности — «Заблокировано как опасное» (duopulse-287)", () => {
    expect(
      fileDlStatusText(
        file({ state: "blocked", error: "файл признан опасным (проверка безопасности)" }),
      ),
    ).toBe("Заблокировано как опасное");
  });
});

describe("живой список заданий при параллельной работе (duopulse-319)", () => {
  it("isJobActive / jobHasPercent: живые фазы; конверт и подготовка — без процента", () => {
    for (const phase of ["prepare", "tools", "download", "convert", "subs", "hardsub"]) {
      expect(isJobActive(job({ phase }))).toBe(true);
    }
    for (const phase of ["done", "error", "canceled"]) {
      expect(isJobActive(job({ phase }))).toBe(false);
    }
    expect(jobHasPercent(job({ phase: "hardsub", percent: 37 }))).toBe(true);
    expect(jobHasPercent(job({ phase: "convert", percent: 100 }))).toBe(false);
    expect(jobHasPercent(job({ phase: "download", percent: 0 }))).toBe(false);
  });
  it("jobRowText: живое задание — процент, скорость, остаток (жалоба «проценты сшивания стоят»)", () => {
    expect(jobRowText(job({ jobId: 7, phase: "hardsub", percent: 37.4 }))).toBe(
      "#7 видео — вшивание субтитров (ffmpeg) · 37%",
    );
    expect(
      jobRowText(job({ jobId: 8, phase: "download", percent: 12.2, speed: "3.1MiB/s", eta: "00:12" })),
    ).toBe("#8 видео — загрузка · 12% · 3.1MiB/s · осталось 00:12");
    expect(jobRowText(job({ mode: "audio", phase: "subs" }))).toBe("#1 музыка — получение дорожки");
    expect(jobRowText(job({ phase: "convert", percent: 100 }))).toBe("#1 видео — обработка (ffmpeg)");
  });
  it("jobRowText: готовое — путь, отменённое/ошибка — причина", () => {
    expect(jobRowText(job({ phase: "done", percent: 100, outPath: "C:/d/x.mp4" }), "…x.mp4")).toBe(
      "#1 видео — готово · …x.mp4",
    );
    expect(jobRowText(job({ phase: "canceled", error: "отменено" }))).toBe("#1 видео — отменено · отменено");
    expect(jobRowText(job({ phase: "error", error: "сайт не поддерживается" }))).toBe(
      "#1 видео — ошибка · сайт не поддерживается",
    );
  });
  it("focusJobId: держит живой фокус; финал фокусного — полоса к свежему из живых", () => {
    // жалоба: первое вшивается, качает второе — второе закончилось, полоса
    // обязана вернуться к вшиванию первого, а не погаснуть
    const burning = job({ jobId: 1, phase: "hardsub", percent: 37 });
    const fetching = job({ jobId: 2, phase: "download", percent: 10 });
    expect(focusJobId([fetching, burning], 2)).toBe(2);
    expect(focusJobId([job({ jobId: 2, phase: "done", percent: 100 }), burning], 2)).toBe(1);
    expect(focusJobId([job({ jobId: 1, phase: "done" }), job({ jobId: 2, phase: "done" })], 1)).toBeNull();
    expect(focusJobId([], null)).toBeNull();
    // панель открыта при идущем задании — полоса его
    expect(focusJobId([fetching, burning], null)).toBe(2);
  });
  it("focusJobId: фокусного нет в снапшоте (гонка старта) — держим, а не гасим", () => {
    expect(focusJobId([job({ jobId: 1, phase: "download" })], 5)).toBe(5);
    expect(focusJobId([], 5)).toBe(5);
  });
  it("newestActiveJob: свежее живое независимо от порядка списка", () => {
    expect(newestActiveJob([job({ jobId: 1, phase: "done" }), job({ jobId: 3, phase: "download" }), job({ jobId: 2, phase: "tools" })])?.jobId).toBe(3);
    expect(newestActiveJob([job({ jobId: 1, phase: "done" })])).toBeNull();
  });
});

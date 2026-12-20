// DuoPulse — тесты плашки «чиню звук» локального видео (duopulse-304):
// тексты фаз события duopulse-audio-fix (Core — video_sound.rs) и гейт
// установки (только file://-документы, обычные сайты не трогаем).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { audioFixText, installVideoSoundFix } from "./video-sound";

describe("audioFixText", () => {
  it("tools/converting объясняют, done молчит", () => {
    expect(audioFixText({ phase: "tools", name: "фильм.mkv" })).toContain("ffmpeg");
    const converting = audioFixText({ phase: "converting", name: "фильм.mkv", codec: "ac3" });
    expect(converting).toContain("ac3");
    expect(converting).toContain("AAC");
    expect(audioFixText({ phase: "done", name: "фильм.mkv" })).toBe("");
  });
  it("failed несёт причину, без причины — не пустая заглушка", () => {
    expect(audioFixText({ phase: "failed", name: "x", error: "ffmpeg: выход 1" })).toContain(
      "ffmpeg: выход 1",
    );
    expect(audioFixText({ phase: "failed", name: "x" })).not.toBe("");
  });
});

describe("installVideoSoundFix", () => {
  const listeners: Record<string, EventListener> = {};
  const doc = {
    addEventListener: (name: string, fn: EventListener) => {
      listeners[name] = fn;
    },
    getElementById: vi.fn(() => null),
    createElement: vi.fn(() => ({ style: {}, id: "" })),
    body: { appendChild: vi.fn() },
  } as unknown as Document;
  const win = { location: { protocol: "file:" } } as unknown as Window & {
    __duopulseVideoSound?: unknown;
  };
  const setProtocol = (p: string) => {
    (win as unknown as { location: { protocol: string } }).location = { protocol: p };
  };

  beforeEach(() => {
    for (const k of Object.keys(listeners)) delete listeners[k];
    vi.mocked(doc.createElement).mockClear();
  });

  it("ставится только на file://-документы (обыные сайты — no-op)", () => {
    setProtocol("https:");
    installVideoSoundFix(doc, win);
    expect(Object.keys(listeners)).toEqual([]);
    setProtocol("file:");
    installVideoSoundFix(doc, win);
    expect(listeners["duopulse-audio-fix"]).toBeTruthy();
    expect(win.__duopulseVideoSound).toEqual({ phase: "", text: "" });
  });

  it("событие converting — плашка с текстом, done — снята", () => {
    setProtocol("file:");
    installVideoSoundFix(doc, win);
    const dispatch = (detail: unknown) =>
      listeners["duopulse-audio-fix"]({ detail } as CustomEvent);
    dispatch({ phase: "converting", name: "фильм.mkv", codec: "ac3" });
    expect(win.__duopulseVideoSound).toEqual({
      phase: "converting",
      text: audioFixText({ phase: "converting", name: "фильм.mkv", codec: "ac3" }),
    });
    expect(doc.createElement).toHaveBeenCalled();
    dispatch({ phase: "done", name: "фильм.mkv" });
    expect(win.__duopulseVideoSound).toEqual({ phase: "done", text: "" });
  });

  it("мусорный detail не валит слушателя и не заводит пустую плашку", () => {
    setProtocol("file:");
    installVideoSoundFix(doc, win);
    const before = win.__duopulseVideoSound;
    expect(() => listeners["duopulse-audio-fix"]({} as CustomEvent)).not.toThrow();
    expect(() =>
      listeners["duopulse-audio-fix"]({ detail: { phase: "junk" } } as CustomEvent),
    ).not.toThrow();
    // объект-снапшот тот же (не пересоздан), плашки для мусорной фазы нет
    expect(win.__duopulseVideoSound).toBe(before);
    expect(doc.createElement).not.toHaveBeenCalled();
  });
});

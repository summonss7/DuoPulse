// DuoPulse — выгрузка дорожек в файл (duopulse-118) и снимок набора плашки
// для вшивания в видео (duopulse-289): формы ответов Core'у без сети —
// deps-заглушки, проверяется контракт (duoSet/trackId/пустая плашка).
import { describe, expect, it } from "vitest";
import { duoSetReply, installSubsDownload, type SubsDownloadDeps } from "./download-subs";
import type { Track } from "./types";
import { DEFAULT_SUBTITLE_STYLE, type SubtitleStyle } from "./overlay/style";

const track = (role: "original" | "translation", cues: [number, number, string][]): Track => ({
  id: `yt:en${role === "translation" ? "+ru" : ""}`,
  source: "youtube",
  lang: role === "translation" ? "ru" : "en",
  role,
  cues: cues.map(([startMs, endMs, text]) => ({ startMs, endMs, text })),
  topStarts: role === "original" ? [100] : undefined,
});

const deps = (duo: Track[], offsetMs = 0, style: SubtitleStyle = DEFAULT_SUBTITLE_STYLE): SubsDownloadDeps => ({
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  adapter: {} as any,
  getTrackList: () => null,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  parser: {} as any,
  title: () => "Песня - YouTube",
  getDuoTracks: () => duo,
  getOffsetMs: () => offsetMs,
  getStyle: () => style,
});

describe("duoSetReply — снимок набора для вшивания (duopulse-289)", () => {
  it("пустая плашка — честная ошибка «включите субтитры»", () => {
    const r = duoSetReply(deps([]), 7);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("включите субтитры");
  });

  it("набор оригинал+перевод — роли, cue, верхние реплики, сдвиг", () => {
    const r = duoSetReply(
      deps(
        [
          track("original", [[100, 900, "Hello"], [1_000, 2_000, "World"]]),
          track("translation", [[100, 900, "Привет"]]),
        ],
        -250,
      ),
      7,
    );
    expect(r.ok).toBe(true);
    expect(r.offsetMs).toBe(-250);
    expect(r.duo).toHaveLength(2);
    expect(r.duo?.[0]).toEqual({
      role: "original",
      cues: [
        { startMs: 100, endMs: 900, text: "Hello" },
        { startMs: 1000, endMs: 2000, text: "World" },
      ],
      topStarts: [100],
    });
    expect(r.duo?.[1]?.role).toBe("translation");
    expect(r.duo?.[1]?.topStarts).toEqual([]);
  });

  it("дорожки без cue в снимок не идут", () => {
    const r = duoSetReply(deps([track("original", []), track("translation", [[0, 1, "x"]])]), 1);
    expect(r.duo).toHaveLength(1);
    expect(r.duo?.[0]?.role).toBe("translation");
  });

  it("duopulse-316: стиль живой плашки уезжает с ответом — вшитые субтитры тем же видом", () => {
    const style: SubtitleStyle = { ...DEFAULT_SUBTITLE_STYLE, plateFrame: true, position: "top", marginPct: 12 };
    const r = duoSetReply(deps([track("translation", [[0, 1_000, "x"]])], 0, style), 3);
    expect(r.style).toEqual(style);
    // ошибки/пустая плашка — поля стиля нет
    expect(duoSetReply(deps([]), 3).style).toBeUndefined();
  });
});

describe("installSubsDownload — развилка duoSet/trackId (duopulse-289)", () => {
  it("duoSet: true — снимок набора, без загрузки дорожек адаптером", async () => {
    const posted: Record<string, unknown>[] = [];
    const doc = {
      addEventListener: (_: string, fn: (e: { detail: unknown }) => void) => {
        fn({ detail: { reqId: 3, duoSet: true } });
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
    installSubsDownload(doc, { post: (m) => posted.push(m) }, deps([track("original", [[0, 500, "a"]])], 400));
    await Promise.resolve();
    expect(posted).toHaveLength(1);
    const r = posted[0] as { duo: unknown[]; offsetMs: number; reqId: number };
    expect(r.reqId).toBe(3);
    expect(r.duo).toHaveLength(1);
    expect(r.offsetMs).toBe(400);
  });

  it("старый путь trackId остаётся прежним (язык не выбран)", async () => {
    const posted: Record<string, unknown>[] = [];
    const doc = {
      addEventListener: (_: string, fn: (e: { detail: unknown }) => void) => {
        fn({ detail: { reqId: 4, trackId: "" } });
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
    installSubsDownload(
      doc,
      { post: (m) => posted.push(m) },
      // getTrackList() = null — список не получен, ошибка ответа прежняя
      { ...deps([]), getTrackList: () => null },
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(posted).toHaveLength(1);
    expect((posted[0] as { error: string }).error).toContain("язык не выбран");
  });

  it("без reqId — ответ не уходит", () => {
    const posted: unknown[] = [];
    const doc = {
      addEventListener: (_: string, fn: (e: { detail: unknown }) => void) => {
        fn({ detail: { trackId: "yt:en" } });
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
    installSubsDownload(doc, { post: (m) => posted.push(m) }, deps([]));
    expect(posted).toHaveLength(0);
  });
});

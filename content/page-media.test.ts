// DuoPulse — медиа страницы для прямого скачивания (duopulse-297): разбор
// ступеней качества конфига PlayerJS (живая фикстура mentalist-hdrezka.net,
// подписи вырезаны), прямые адреса <video>/<source>, заголовок без
// «смотреть онлайн» и ответ на duopulse-download-subs {media:true} — без сети.
// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { collectPageMedia, mediaTitle } from "./page-media";
import { directMediaSources, parsePlayerjsStreams } from "./adapters/embed";
import { installSubsDownload, type SubsDownloadDeps } from "./download-subs";
import type { Track } from "./types";
import { DEFAULT_SUBTITLE_STYLE } from "./overlay/style";

function fakeDoc(html: string): Document {
  const doc = document.implementation.createHTMLDocument("page-media");
  doc.write(html);
  return doc;
}

/** Живой фрагмент mentalist-hdrezka.net (19.12.2026): initPlayer с потоками
 * «[качество]url or зеркало,…» (эскейпы \/ внутри строк), дорожки рядом. */
const HDREZKA_HTML = `
<html><body><h1>Сериал «Менталист», 3 сезон 16 серия в оригинале с субтитрами — «Червонная дама» смотреть онлайн</h1>
<div id="cdnplayer"></div>
<script>var grid = 0;var project_id = "1741";var streams = 0;
landing.main.initPlayer(1741,238,3,16,{"id":"cdnplayer","streams":"[360p]https:\\/\\/prx.ukrtelcdn.net\\/a:2026122016:T\\/1\\/4\\/3\\/8\\/5\\/7\\/2\\/t3wqb.mp4:hls:manifest.m3u8 or https:\\/\\/stream.voidboost.one\\/a:2026122016:T\\/1\\/4\\/3\\/8\\/5\\/7\\/2\\/t3wqb.mp4:hls:manifest.m3u8,[1080p]https:\\/\\/prx.ukrtelcdn.net\\/d:2026122016:T\\/qit8o.mp4:hls:manifest.m3u8 or https:\\/\\/stream.voidboost.one\\/d:2026122016:T\\/qit8o.mp4:hls:manifest.m3u8 or https:\\/\\/mirror.example\\/x.mp4:hls:manifest.m3u8,[480p]https:\\/\\/prx.ukrtelcdn.net\\/b:2026122016:T\\/v.mp4:hls:manifest.m3u8,https:\\/\\/stream.voidboost.one\\/b:2026122016:T\\/v.mp4:hls:manifest.m3u8 or https:\\/\\/mirror.example\\/v.mp4:hls:manifest.m3u8","default_quality":"480p","subtitle":"[\\u0420\\u0443\\u0441\\u0441\\u043a\\u0438\\u0439]https:\\/\\/static.voidboost.com\\/view\\/a.vtt,[English]https:\\/\\/static.voidboost.com\\/view\\/b.vtt","subtitle_lns":{"\\u043e\\u0442\\u043a\\u043b.":"","\\u0420\\u0443\\u0441\\u0441\\u043a\\u0438\\u0439":"ru","English":"en"},"subtitle_def":"ru"});
</script>
<script>var other = { streams: "[720p]https://trailer.example/t.m3u8" };</script>
</body></html>`;

describe("parsePlayerjsStreams — ступени качества конфига плеера (duopulse-297)", () => {
  it("hdrezka: метки по порядку, зеркала по списку, \/ внутри строк, чужой streams и второй скрипт — мимо", () => {
    const streams = parsePlayerjsStreams(fakeDoc(HDREZKA_HTML));
    expect(streams.map((s) => s.label)).toEqual(["360p", "1080p", "480p"]);
    expect(streams[0]?.urls).toEqual([
      "https://prx.ukrtelcdn.net/a:2026122016:T/1/4/3/8/5/7/2/t3wqb.mp4:hls:manifest.m3u8",
      "https://stream.voidboost.one/a:2026122016:T/1/4/3/8/5/7/2/t3wqb.mp4:hls:manifest.m3u8",
    ]);
    expect(streams[1]?.urls).toHaveLength(3);
    // запятая между зеркалами одного качества — тоже разделитель зеркал
    expect(streams[2]?.urls).toEqual([
      "https://prx.ukrtelcdn.net/b:2026122016:T/v.mp4:hls:manifest.m3u8",
      "https://stream.voidboost.one/b:2026122016:T/v.mp4:hls:manifest.m3u8",
      "https://mirror.example/v.mp4:hls:manifest.m3u8",
    ]);
  });

  it("без конфига (YouTube-подобная страница) — пусто, без ложных срабатываний", () => {
    expect(
      parsePlayerjsStreams(
        fakeDoc(`<script>var yt = {"streams": 7, "atv": "[1,2]"}; f({ streams: "x.mp4" });</script>`),
      ),
    ).toEqual([]);
    expect(parsePlayerjsStreams(fakeDoc("<script>var a = 1;</script>"))).toEqual([]);
  });

  it("голый ключ streams: и одиночное качество без зеркал", () => {
    const streams = parsePlayerjsStreams(
      fakeDoc(`<script>new Playerjs({file:"x", streams: "[HD]https://cdn.example/hls/index.m3u8?token=1"});</script>`),
    );
    expect(streams).toEqual([{ label: "HD", urls: ["https://cdn.example/hls/index.m3u8?token=1"] }]);
  });
});

describe("directMediaSources — прямые адреса <video>/<source> (duopulse-297)", () => {
  it("src видео/аудио и вложенные source; blob: MSE-плееров и повторения — мимо", () => {
    const urls = directMediaSources(
      fakeDoc(`<video src="https://cdn.example/clip.mp4"></video>
<video src="blob:https://site.example/1234"></video>
<video><source src="https://cdn.example/other.webm" type="video/webm"></video>
<audio src="https://cdn.example/song.mp3"></audio>
<video src="https://cdn.example/clip.mp4"></video>`),
    );
    expect(urls).toEqual([
      "https://cdn.example/clip.mp4",
      "https://cdn.example/other.webm",
      "https://cdn.example/song.mp3",
    ]);
  });
});

describe("mediaTitle — заголовок без заглушек кино-сайтов", () => {
  it("h1: хвост «смотреть онлайн» срезан, серия и имя эпизода целы", () => {
    const t = mediaTitle(fakeDoc(HDREZKA_HTML), "игнор");
    expect(t).toBe("Сериал «Менталист», 3 сезон 16 серия в оригинале с субтитрами — «Червонная дама»");
  });

  it("без h1: title документа — шапка «Смотреть сериал» и хвост «онлайн бесплатно в хорошем качестве» срезаны", () => {
    const doc = fakeDoc("<html><head><title>Сериал без h1</title></head><body></body></html>");
    expect(
      mediaTitle(doc, "Смотреть сериал Менталист 3 сезон 16 серия онлайн бесплатно в хорошем качестве"),
    ).toBe("Менталист 3 сезон 16 серия");
  });

  it("обычный заголовок не трогается; разделитель перед срезанным хвостом уходит", () => {
    const doc = fakeDoc("<body><h1>Клип — смотреть онлайн</h1></body>");
    expect(mediaTitle(doc, "")).toBe("Клип");
    expect(mediaTitle(fakeDoc("<body></body>"), "Песня - YouTube")).toBe("Песня - YouTube");
    // слово «онлайн» внутри названия (не хвост) живёт
    expect(mediaTitle(fakeDoc("<body><h1>Ще не вмерла України і слава, і воля, або Ще не вмерла України Online</h1></body>"), "")).toBe(
      "Ще не вмерла України і слава, і воля, або Ще не вмерла України Online",
    );
  });
});

describe("collectPageMedia — ответ страницы на {media:true}", () => {
  it("конфиг + прямые адреса + заголовок одним снимком", () => {
    const m = collectPageMedia(
      fakeDoc(`${HDREZKA_HTML}<video src="https://cdn.example/trailer.mp4"></video>`),
      "запасной title",
    );
    expect(m.title).toContain("Менталист");
    expect(m.streams).toHaveLength(3);
    expect(m.sources).toEqual(["https://cdn.example/trailer.mp4"]);
    expect(typeof m.ua).toBe("string");
  });

  it("installSubsDownload: {reqId, media:true} — ok и медиа; в паре с duoSet — и то и то; trackId-путь медиа не несёт", async () => {
    const posted: Record<string, unknown>[] = [];
    const listeners: Array<(e: { detail: unknown }) => void> = [];
    const doc = {
      addEventListener: (_: string, fn: (e: { detail: unknown }) => void) => listeners.push(fn),
    };
    const track = (role: "original" | "translation"): Track => ({
      id: `x:${role}`,
      source: "youtube",
      lang: role === "translation" ? "ru" : "en",
      role,
      cues: [{ startMs: 0, endMs: 500, text: "a" }],
    });
    const deps: SubsDownloadDeps = {
      adapter: {} as SubsDownloadDeps["adapter"],
      getTrackList: () => null,
      parser: {} as SubsDownloadDeps["parser"],
      title: () => "title запасной",
      getDuoTracks: () => [track("original")],
      getOffsetMs: () => 0,
      getStyle: () => DEFAULT_SUBTITLE_STYLE,
      getPlateMetrics: () => null, // duopulse-327: плашку не позиционировали
    };
    const realDoc = fakeDoc(`${HDREZKA_HTML}<video src="https://cdn.example/trailer.mp4"></video>`);
    installSubsDownload(
      // слушатель реального документа (медиа читается из него), ответ — в массив
      Object.assign(realDoc, { addEventListener: (_: string, fn: (e: { detail: unknown }) => void) => listeners.push(fn) }),
      { post: (m) => posted.push(m) },
      deps,
    );
    listeners[0]?.({ detail: { reqId: 11, media: true } });
    listeners[0]?.({ detail: { reqId: 12, media: true, duoSet: true } });
    listeners[0]?.({ detail: { reqId: 13, trackId: "yt:en" } });
    await new Promise((r) => setTimeout(r, 0));
    expect(posted).toHaveLength(3);
    const only = posted[0] as { ok: boolean; media?: { streams: unknown[] }; duo?: unknown };
    expect(only.ok).toBe(true);
    expect(only.media?.streams).toHaveLength(3);
    expect(only.duo).toBeUndefined();
    const both = posted[1] as { ok: boolean; media?: { sources: string[] }; duo?: unknown[]; offsetMs: number };
    expect(both.ok).toBe(true);
    expect(both.duo).toHaveLength(1);
    expect(both.offsetMs).toBe(0);
    expect(both.media?.sources).toEqual(["https://cdn.example/trailer.mp4"]);
    const subs = posted[2] as { ok: boolean; media?: unknown };
    expect(subs.media).toBeUndefined();
    void doc;
  });
});

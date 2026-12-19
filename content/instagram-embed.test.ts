// Юнит-тесты заворота публикаций Instagram в страницу-эмбед (карточка
// duopulse-294, жалоба «ввожу строку instagram.com/share/… — даже просмотреть
// не могу, хочет чтоб я залогинился»): чистое ядро content/instagram-embed.ts
// — какие адреса уходят в эмбед, откуда (referrer) и что делает share-ссылка
// (oEmbed-фантом в fetch). Живой показ ролика и загрузку файла гоняет смоук
// e2e/mobile/instagram-smoke.mjs.
import { describe, expect, it, vi } from "vitest";
import {
  embedUrlFor,
  instagramHost,
  isShareUrl,
  permalinkFromOembed,
  redirectInstagram,
} from "./instagram-embed";

const REEL = "https://www.instagram.com/reel/DhCYLmWhSjk/";
const EMBED = "https://www.instagram.com/reel/DhCYLmWhSjk/embed/captioned/";
const SHARE = "https://www.instagram.com/share/Jpp_Q6tm8";
const oembedOk = (html: string): typeof fetch =>
  vi.fn(async () => new Response(JSON.stringify({ html }), { status: 200 })) as unknown as typeof fetch;
const OEMBED_HTML =
  '<blockquote class="instagram-media" data-instgrm-permalink="https://www.instagram.com/reel/DhCYLmWhSjk/?utm_source=ig_embed">';

describe("instagramHost / embedUrlFor — какие адреса заворачиваем", () => {
  it("хосты Instagram: с www и без; чужие (в т.ч. cdninstagram, похожие) — нет", () => {
    expect(instagramHost("www.instagram.com")).toBe(true);
    expect(instagramHost("instagram.com")).toBe(true);
    expect(instagramHost("scontent-iev1-1.cdninstagram.com")).toBe(false);
    expect(instagramHost("notinstagram.com")).toBe(false);
  });

  it("публикации p/reel/reels/tv → эмбед (reels → reel), query не мешает", () => {
    expect(embedUrlFor(REEL)).toBe(EMBED);
    expect(embedUrlFor("https://www.instagram.com/p/ABC_-12/?utm_source=x")).toBe(
      "https://www.instagram.com/p/ABC_-12/embed/captioned/",
    );
    expect(embedUrlFor("https://www.instagram.com/reels/ABC_-12/")).toBe(
      "https://www.instagram.com/reel/ABC_-12/embed/captioned/",
    );
    expect(embedUrlFor("https://www.instagram.com/tv/ABC_-12/")).toBe(
      "https://www.instagram.com/tv/ABC_-12/embed/captioned/",
    );
  });

  it("не публикации не трогаем: эмбед, профиль, главная, share, чужой сайт, мусор", () => {
    expect(embedUrlFor(EMBED)).toBeNull(); // иначе цикл
    expect(embedUrlFor("https://www.instagram.com/darianabelle/")).toBeNull();
    expect(embedUrlFor("https://www.instagram.com/")).toBeNull();
    expect(embedUrlFor(SHARE)).toBeNull(); // код публикации знает только oEmbed
    expect(embedUrlFor("https://example.com/reel/ABC/")).toBeNull();
    expect(embedUrlFor("about:blank")).toBeNull();
    expect(embedUrlFor("")).toBeNull();
  });

  it("share-ссылка узнаётся по пути, прочее — нет", () => {
    expect(isShareUrl(SHARE)).toBe(true);
    expect(isShareUrl("https://www.instagram.com/share/Jpp_Q6tm8/")).toBe(true);
    expect(isShareUrl(REEL)).toBe(false);
    expect(isShareUrl("https://example.com/share/x")).toBe(false);
  });

  it("permalink из html oEmbed; без него — null", () => {
    expect(permalinkFromOembed(OEMBED_HTML)).toBe(EMBED);
    expect(permalinkFromOembed("<blockquote>")).toBeNull();
  });
});

describe("redirectInstagram — решение по адресу и referrer", () => {
  it("публикация извне (без referrer — набрали в омнибоксе) → эмбед", async () => {
    const replace = vi.fn();
    expect(await redirectInstagram({ href: REEL, referrer: "", replace })).toBe(true);
    expect(replace).toHaveBeenCalledWith(EMBED);
  });

  it("публикация по ссылке другого сайта → эмбед", async () => {
    const replace = vi.fn();
    const ok = await redirectInstagram({
      href: REEL,
      referrer: "https://www.google.com/search?q=x",
      replace,
    });
    expect(ok).toBe(true);
    expect(replace).toHaveBeenCalledWith(EMBED);
  });

  it("переход изнутри Instagram («View more on Instagram» из эмбеда) — не заворачиваем (цикл)", async () => {
    const replace = vi.fn();
    const ok = await redirectInstagram({ href: REEL, referrer: EMBED, replace });
    expect(ok).toBe(false);
    expect(replace).not.toHaveBeenCalled();
  });

  it("share-ссылка: oEmbed разворачивает в эмбед, с любым referrer", async () => {
    const replace = vi.fn();
    const fetchMock = oembedOk(OEMBED_HTML);
    const ok = await redirectInstagram({
      href: SHARE,
      referrer: "https://t.me/somechat",
      replace,
      fetch: fetchMock,
    });
    expect(ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(fetchMock).mock.calls[0]?.[0])).toBe(
      "https://www.instagram.com/api/v1/oembed/?url=https%3A%2F%2Fwww.instagram.com%2Fshare%2FJpp_Q6tm8",
    );
    expect(replace).toHaveBeenCalledWith(EMBED);
  });

  it("referrer — сама share-страница: публикация всё равно уходит в эмбед (её скрипт ушёл раньше oEmbed)", async () => {
    const replace = vi.fn();
    const ok = await redirectInstagram({
      href: REEL,
      referrer: "https://www.instagram.com/share/Jpp_Q6tm8",
      replace,
    });
    expect(ok).toBe(true);
    expect(replace).toHaveBeenCalledWith(EMBED);
  });

  it("oEmbed промолчал (сеть/не JSON/без permalink) — страницу не трогаем", async () => {
    const cases: typeof fetch[] = [
      vi.fn(async () => {
        throw new Error("offline");
      }) as unknown as typeof fetch,
      vi.fn(async () => new Response("<html>", { status: 500 })) as unknown as typeof fetch,
      oembedOk("<blockquote>"),
    ];
    for (const f of cases) {
      const replace = vi.fn();
      expect(await redirectInstagram({ href: SHARE, referrer: "", replace, fetch: f })).toBe(false);
      expect(replace).not.toHaveBeenCalled();
    }
  });

  it("не-Instagram и уже эмбед — без fetch и замен", async () => {
    const replace = vi.fn();
    const fetchMock = vi.fn();
    expect(await redirectInstagram({ href: "https://example.com/", referrer: "", replace, fetch: fetchMock })).toBe(false);
    expect(await redirectInstagram({ href: EMBED, referrer: "", replace, fetch: fetchMock })).toBe(false);
    expect(replace).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

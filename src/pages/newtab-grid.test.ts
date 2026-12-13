// duopulse-269: состав сетки «Новой вкладки» — ручные плитки вперёд, авто-
// подборка добирает до 8 минус скрытые хосты; ✕ прячет авто-хост / вычёркивает
// ручную; форма добавления валидирует адрес и режет дубликаты. Чистая логика
// newtab-grid.ts без DOM — страницу (newtab.ts) гоняет e2e, не vitest.
import { describe, expect, it } from "vitest";
import type { HistoryEntry, NewtabTile } from "../bridge";
import {
  DEFAULT_SITES,
  NEWTAB_TILES_MAX,
  addedTile,
  gridTiles,
  hostOf,
  removedConfig,
  siteUrlFromInput,
  topSites,
} from "./newtab-grid";

const visit = (url: string, visitCount: number): HistoryEntry => ({
  url,
  visitCount,
  title: "",
  lastVisitedAt: 0,
});

const tile = (url: string, title = ""): NewtabTile => ({ url, title });

describe("topSites — авто-подборка (прежнее поведение)", () => {
  it("пустая история — дефолтные плитки, хосты www-срезаны", () => {
    const sites = topSites([]);
    expect(sites).toHaveLength(DEFAULT_SITES.length);
    expect(sites[0]).toEqual({ url: "https://www.youtube.com/", host: "youtube.com" });
  });

  it("вес хоста = сумма визитов, дефолты добирают, не дублируя", () => {
    const sites = topSites([visit("https://www.youtube.com/watch?v=1", 5), visit("https://github.com/x", 2)]);
    expect(sites[0]).toEqual({ url: "https://www.youtube.com/watch?v=1", host: "youtube.com" });
    expect(sites[1]).toEqual({ url: "https://github.com/x", host: "github.com" });
    expect(sites.filter((s) => s.host === "youtube.com")).toHaveLength(1);
  });
});

describe("gridTiles — ручные плитки + скрытые хосты (duopulse-269)", () => {
  it("ручные вперёд в порядке добавления, авто добирает до 8", () => {
    const tiles = gridTiles([tile("https://example.org/a", "Пример")], [], []);
    expect(tiles[0]).toEqual({ url: "https://example.org/a", host: "example.org", title: "Пример", custom: true });
    expect(tiles).toHaveLength(8);
    expect(tiles[1].custom).toBe(false);
  });

  it("подпись пустая — хост; url-сломанный — сам url, host пуст", () => {
    const [a, b] = gridTiles([tile("https://example.org/a"), tile("not a url", "Имя")], [], []);
    expect(a.title).toBe("example.org");
    expect(b.host).toBe("");
    expect(b.title).toBe("Имя");
  });

  it("hidden прячет авто-плитку, но не ручную", () => {
    const tiles = gridTiles([tile("https://www.youtube.com/", "Ютуб")], ["github.com"], []);
    expect(tiles.some((t) => t.host === "github.com")).toBe(false);
    expect(tiles[0].host).toBe("youtube.com");
    // 8 − github (hidden) − youtube-дефолт (хост занят ручной) + сама ручная = 7
    expect(tiles).toHaveLength(7);
  });

  it("авто не дублирует хост ручной плитки", () => {
    const tiles = gridTiles([tile("https://github.com/my", "Мой репозиторий")], [], []);
    expect(tiles.filter((t) => t.host === "github.com")).toHaveLength(1);
  });

  it("8+ ручных — авто не добавляется вовсе", () => {
    const mine = Array.from({ length: 9 }, (_, i) => tile(`https://s${i}.example/`));
    const tiles = gridTiles(mine, [], []);
    expect(tiles).toHaveLength(9);
    expect(tiles.every((t) => t.custom)).toBe(true);
  });

  it("hidden хост дефолтной плитки добирается следующей дефолтной", () => {
    const hidden8 = DEFAULT_SITES.map(([, host]) => host);
    const tiles = gridTiles([], hidden8, []);
    expect(tiles).toHaveLength(0);
  });
});

describe("removedConfig — ✕ на плитке", () => {
  it("ручная — вычёркивается из tiles по url", () => {
    const { tiles, hidden } = removedConfig(
      [tile("https://a.example/"), tile("https://b.example/")],
      [],
      { url: "https://a.example/", host: "a.example", title: "", custom: true },
    );
    expect(tiles.map((t) => t.url)).toEqual(["https://b.example/"]);
    expect(hidden).toEqual([]);
  });

  it("авто — хост уходит в hidden (маленькие буквы, без дубля)", () => {
    const { tiles, hidden } = removedConfig(
      [],
      ["youtube.com"],
      { url: "https://github.com/x", host: "github.com", title: "github.com", custom: false },
    );
    expect(tiles).toEqual([]);
    expect(hidden).toEqual(["youtube.com", "github.com"]);
    const again = removedConfig([], hidden, {
      url: "https://github.com/y",
      host: "github.com",
      title: "",
      custom: false,
    });
    expect(again.hidden).toEqual(hidden);
  });
});

describe("addedTile — форма добавления", () => {
  it("дописывает плитку с тримитой подписью", () => {
    const { tiles, error } = addedTile([tile("https://a.example/")], "https://b.example/x", "  Имя  ");
    expect(error).toBeNull();
    expect(tiles).toEqual([tile("https://a.example/"), tile("https://b.example/x", "Имя")]);
  });

  it("дубль по url (без учёта регистра) — ошибка, конфиг нетронут", () => {
    const { tiles, error } = addedTile([tile("https://a.example/")], "HTTPS://A.EXAMPLE/", "");
    expect(error).toBe("duplicate");
    expect(tiles).toHaveLength(1);
  });

  it("потолок NEWTAB_TILES_MAX — overflow", () => {
    const mine = Array.from({ length: NEWTAB_TILES_MAX }, (_, i) => tile(`https://s${i}.example/`));
    const { error } = addedTile(mine, "https://more.example/", "");
    expect(error).toBe("overflow");
  });
});

describe("siteUrlFromInput — адрес формы", () => {
  it("дополняет схему и хвост-слэш", () => {
    expect(siteUrlFromInput("youtube.com")).toBe("https://youtube.com/");
    expect(siteUrlFromInput("https://a.org/x?y=1")).toBe("https://a.org/x?y=1");
    expect(siteUrlFromInput("http://localhost:8080/p")).toBe("http://localhost:8080/p");
  });

  it("localhost и IP — адреса; поисковый запрос и чужие схемы — нет", () => {
    expect(siteUrlFromInput("localhost:3000")).toBe("https://localhost:3000/");
    expect(siteUrlFromInput("192.168.1.5:8899")).toBe("https://192.168.1.5:8899/");
    expect(siteUrlFromInput("котики")).toBeNull();
    expect(siteUrlFromInput("ftp://x/")).toBeNull();
    expect(siteUrlFromInput("   ")).toBeNull();
  });
});

describe("hostOf", () => {
  it("www-срез, нижний регистр, мусор — пусто", () => {
    expect(hostOf("https://WWW.Example.ORG/x")).toBe("example.org");
    expect(hostOf("no url")).toBe("");
  });
});

// Юнит-тесты меты «установить как приложение» (этап 1 duopulse-243):
// сбор DOM-меты (манифест-ссылка, иконки с сортировкой и абсолютными
// адресами), разбор манифеста (имена, start_url против адреса манифеста,
// иконки по убыванию веса), probe → WebMessage «webapp-meta» с reqId,
// отказ фетча — fetched:false без потери ответа, снапшот state().
// DOM — happy-dom; канал Core — мок (паттерн page-translate.test.ts).
// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  WebAppMetaProbe,
  collectDomMeta,
  fetchManifestInfo,
  iconSizeWeight,
  type WebAppMetaPorts,
} from "./webapp";

vi.mock("./messaging", () => ({
  postToCore: (): void => {},
  onCoreMessage: (): (() => void) => () => {},
}));

/** Принимает всё, что пейлоад постил в Core. */
function recordingPorts(): WebAppMetaPorts & { posted: Record<string, unknown>[] } {
  const posted: Record<string, unknown>[] = [];
  return { posted, post: (m) => posted.push(m) };
}

let probe: WebAppMetaProbe | null = null;

beforeEach(() => {
  document.head.innerHTML = "";
  document.title = "";
});

afterEach(() => {
  probe?.stop();
  probe = null;
  vi.unstubAllGlobals();
});

describe("iconSizeWeight", () => {
  it("берёт максимум из заявленных сторон", () => {
    expect(iconSizeWeight("192x192 512x512")).toBe(512);
    expect(iconSizeWeight("16x16")).toBe(16);
  });
  it("«any» — векторная, вес крупной", () => {
    expect(iconSizeWeight("any")).toBe(512);
    expect(iconSizeWeight("any 32x32")).toBe(512);
  });
  it("мусор и пустота — нулевой вес", () => {
    expect(iconSizeWeight("")).toBe(0);
    expect(iconSizeWeight("abc")).toBe(0);
  });
});

describe("collectDomMeta", () => {
  it("собирает манифест и иконки абсолютными адресами", () => {
    document.head.innerHTML = `
      <link rel="manifest" href="/app.webmanifest">
      <link rel="icon" href="/fav.ico" sizes="32x32">
      <link rel="shortcut icon" href="/fav.ico" sizes="16x16">
      <link rel="apple-touch-icon" href="/touch.png" sizes="180x180">
      <link rel="stylesheet" href="/site.css">
    `;
    document.title = "Мой сайт";
    const meta = collectDomMeta();
    expect(meta.url).toBe(location.href);
    expect(meta.title).toBe("Мой сайт");
    expect(meta.manifestUrl).toContain("/app.webmanifest");
    // stylesheet не иконка; дедупа нет, но порядок: apple (180) выше 32×32
    expect(meta.iconLinks.map((i) => i.sizes)).toEqual(["180x180", "32x32", "16x16"]);
    expect(meta.iconLinks[0]).toMatchObject({ apple: true });
    expect(meta.iconLinks[0].url).toContain("/touch.png");
  });
  it("без ссылок — пустая мета без паники", () => {
    const meta = collectDomMeta();
    expect(meta.manifestUrl).toBeNull();
    expect(meta.iconLinks).toEqual([]);
    expect(meta.title).toBe("");
  });
  it("мусорный href иконки пропускается", () => {
    document.head.innerHTML = `<link rel="icon" href="http://[">`;
    const meta = collectDomMeta();
    expect(meta.iconLinks).toEqual([]);
  });
});

describe("fetchManifestInfo", () => {
  it("разбирает имена, start_url и иконки против адреса манифеста", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          name: "Пример",
          short_name: "ПР",
          start_url: "/start?x=1",
          display: "standalone",
          theme_color: "#123456",
          icons: [
            { src: "icons/small.png", sizes: "64x64" },
            { src: "/icons/big.png", sizes: "512x512 any" },
            { src: "", sizes: "1x1" },
            "мусор",
          ],
        }),
      })),
    );
    const info = await fetchManifestInfo("https://site.example/app.webmanifest");
    expect(info.fetched).toBe(true);
    expect(info.name).toBe("Пример");
    expect(info.shortName).toBe("ПР");
    expect(info.startUrl).toBe("https://site.example/start?x=1");
    expect(info.display).toBe("standalone");
    expect(info.icons[0].url).toBe("https://site.example/icons/big.png");
    expect(info.icons).toHaveLength(2); // пустой src и не-объект отсеяны
  });
  it("без манифеста — fetched:false, поля null", async () => {
    const info = await fetchManifestInfo(null);
    expect(info).toMatchObject({ manifestUrl: null, fetched: false, icons: [] });
  });
  it("отказ фетча — fetched:false", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false })));
    const info = await fetchManifestInfo("https://site.example/app.webmanifest");
    expect(info.fetched).toBe(false);
  });
});

describe("WebAppMetaProbe", () => {
  it("probe → WebMessage «webapp-meta» с reqId и метой", async () => {
    document.head.innerHTML = `<link rel="manifest" href="/app.webmanifest">`;
    document.title = "Живой сайт";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ name: "Из манифеста", icons: [] }),
      })),
    );
    const ports = recordingPorts();
    probe = new WebAppMetaProbe(document, ports);
    document.dispatchEvent(
      new CustomEvent("duopulse-webapp-probe", { detail: { reqId: 7 } }),
    );
    await vi.waitFor(() => expect(ports.posted).toHaveLength(1));
    const msg = ports.posted[0];
    expect(msg["duopulse"]).toBe("webapp-meta");
    expect(msg["reqId"]).toBe(7);
    const manifest = msg["manifest"] as Record<string, unknown>;
    expect(manifest["name"]).toBe("Из манифеста");
    expect(manifest["fetched"]).toBe(true);
    // снапшот для смоуков/мобильного Kotlin (этап 3)
    expect(probe.state()?.title).toBe("Живой сайт");
    expect(probe.state()?.manifest.fetched).toBe(true);
  });
  it("упавший фетч — ответ всё равно уходит (fetched:false)", async () => {
    document.title = "Сайт без манифеста-доступа";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network");
      }),
    );
    const ports = recordingPorts();
    probe = new WebAppMetaProbe(document, ports);
    document.dispatchEvent(
      new CustomEvent("duopulse-webapp-probe", { detail: { reqId: 3 } }),
    );
    await vi.waitFor(() => expect(ports.posted).toHaveLength(1));
    const manifest = ports.posted[0]["manifest"] as Record<string, unknown>;
    expect(manifest["fetched"]).toBe(false);
    expect(ports.posted[0]["title"]).toBe("Сайт без манифеста-доступа");
    // снапшот жив и при отказе манифеста — мобильный пиннинг берёт имя из <title>
    expect(probe.state()?.title).toBe("Сайт без манифеста-доступа");
    expect(probe.state()?.manifest.fetched).toBe(false);
  });
  it("stop() снимает слушатель", async () => {
    const ports = recordingPorts();
    const p = new WebAppMetaProbe(document, ports);
    p.stop();
    document.dispatchEvent(
      new CustomEvent("duopulse-webapp-probe", { detail: { reqId: 1 } }),
    );
    await new Promise((r) => setTimeout(r, 5));
    expect(ports.posted).toHaveLength(0);
  });
});

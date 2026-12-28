// Тесты init-скрипта транспорта сообщений popup-окон (content/popup-ipc-shim.js,
// duopulse-326). Скрипт — IIFE без зависимостей: исполняем его source (тот же
// файл кладёт в Core include_str!, адрес подставляет popup::ipc_shim) в
// фейковом окружении — window.chrome.webview и fetch.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const source = readFileSync(new URL("./popup-ipc-shim.js", import.meta.url), "utf8");
const PLACEHOLDER = "__DUOPULSE_POPUP_IPC_ENDPOINT__";
const ENDPOINT = "https://duopulse-ipc.invalid/__duopulse_message";

type Webview = { postMessage: (message: string) => void; addEventListener: () => void };

/** Окно с фейковым chrome.webview после исполнения шима. */
function run(native: Webview, fetchImpl: (url: string, init: RequestInit) => Promise<unknown>) {
  const window: { chrome?: { webview?: Webview } } = { chrome: { webview: native } };
  const script = new Function("window", "fetch", '"use strict";\n' + source.replace(PLACEHOLDER, ENDPOINT));
  script(window, fetchImpl);
  return window.chrome?.webview;
}

const bundleMessage = JSON.stringify({ duopulse: "m0-badge" });

describe("popup-ipc-shim: транспорт сообщений контента popup-окон", () => {
  const fetchMock = vi.fn((_url: string, _init: RequestInit) => Promise.resolve({ ok: true }));
  const addEventListener = vi.fn();

  beforeEach(() => {
    fetchMock.mockClear();
    addEventListener.mockClear();
  });

  it("source несёт адрес-маркер ровно один раз — Core подставляет его однозначно", () => {
    expect(source.split(PLACEHOLDER).length - 1).toBe(1);
  });

  it("postMessage подменён, остальная поверхность chrome.webview не тронута", () => {
    const native: Webview = { postMessage: vi.fn(), addEventListener };
    const original = native.postMessage;
    const wv = run(native, fetchMock);
    expect(wv).toBe(native);
    expect(wv?.postMessage).not.toBe(original);
    expect(typeof wv?.postMessage).toBe("function");
    expect(wv?.addEventListener).toBe(addEventListener);
  });

  it("сообщение бандла уходит POST-ом тела на адрес Core, нативный канал не зовётся", () => {
    const nativePost = vi.fn();
    run({ postMessage: nativePost, addEventListener }, fetchMock)?.postMessage(bundleMessage);
    expect(nativePost).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(ENDPOINT, {
      method: "POST",
      body: bundleMessage,
      cache: "no-store",
    });
  });

  it("любое сообщение с полем duopulse идёт запасным путём (порядок ключей не важен)", () => {
    const nativePost = vi.fn();
    const wv = run({ postMessage: nativePost, addEventListener }, fetchMock);
    wv?.postMessage(JSON.stringify({ reqId: 7, payload: "x".repeat(200_000), duopulse: "parse-subtitles" }));
    expect(nativePost).not.toHaveBeenCalled();
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(String(init.body)).duopulse).toBe("parse-subtitles");
  });

  it("чужие сообщения идут нативному postMessage с теми же аргументами (шина Tauri/wry — не наше)", () => {
    const nativePost = vi.fn();
    const wv = run({ postMessage: nativePost, addEventListener }, fetchMock);
    for (const foreign of ['{"cmd":"plugin:event|emit"}', "plain text", "[1,2]", '{"duopulseX":1}']) {
      wv?.postMessage(foreign);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(nativePost.mock.calls.map((c) => c[0])).toEqual([
      '{"cmd":"plugin:event|emit"}',
      "plain text",
      "[1,2]",
      '{"duopulseX":1}',
    ]);
  });

  it("сбой транспорта не роняет страницу: fetch rejects и бросает — вызов молчит", async () => {
    const rejecting = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));
    const throwing = vi.fn(() => {
      throw new Error("no fetch");
    });
    expect(() => run({ postMessage: vi.fn(), addEventListener }, rejecting)?.postMessage(bundleMessage)).not.toThrow();
    expect(() => run({ postMessage: vi.fn(), addEventListener }, throwing)?.postMessage(bundleMessage)).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
  });

  it("без window.chrome.webview (не WebView2) скрипт ничего не делает", () => {
    const window: { chrome?: unknown } = {};
    const script = new Function("window", "fetch", '"use strict";\n' + source.replace(PLACEHOLDER, ENDPOINT));
    expect(() => script(window, fetchMock)).not.toThrow();
    expect(window.chrome).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

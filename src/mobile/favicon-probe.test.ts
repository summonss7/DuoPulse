// Юнит-тесты пробы адреса <link rel=icon> web-оверлея (duopulse-311, паритет
// десктопа duopulse-310): источник — assets/duopulse/favicon-probe.js — тот
// же текст, что десктоп исполняет ExecuteScript (favicon::PROBE_JS включает
// файл include_str!), мобильная ветка — Kotlin evaluateJavascript
// (MobileWebHelper.probeFavicon). Исполняем честно в happy-dom и проверяем
// выбор тега по приоритетам фетчера Core (apple-touch-icon 180 › sizes any
// 512 › sizes N › без sizes 32) и разворот относительного href в абсолютный.
// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

const payload = readFileSync(
  resolve(
    process.cwd(),
    "src-tauri/gen/android/app/src/main/assets/duopulse/favicon-probe.js",
  ),
  "utf8",
);

/** happy-dom API окна: типов пакета в tsconfig проекта нет — узкая подпись. */
const happyDOM = (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM;

/** Исполнить пробу в документе теста (eval — глобальный контекст happy-dom). */
function probe(): string | null {
  return (0, eval)(payload) as string | null;
}

/** Разметить страницу с иконками; каждый аргумент — <link> целиком. */
function icons(...tags: string[]): void {
  document.head.innerHTML = tags.map((t) => `<link ${t}>`).join("");
}

describe("favicon-probe (duopulse-311)", () => {
  beforeEach(() => {
    happyDOM.setURL("https://example.test/dir/page?x=1");
    document.head.innerHTML = "";
  });

  it("без иконок — null", () => {
    icons(`rel="stylesheet" href="/a.css"`);
    expect(probe()).toBeNull();
  });

  it("href развёрнут в абсолютный (относительный и корневой)", () => {
    icons(`rel="icon" href="sub.svg"`);
    expect(probe()).toBe("https://example.test/dir/sub.svg");
    icons(`rel="icon" href="/i.png"`);
    expect(probe()).toBe("https://example.test/i.png");
  });

  it("составной rel «shortcut icon» — тоже иконка", () => {
    icons(`rel="shortcut icon" href="/legacy.ico"`);
    expect(probe()).toBe("https://example.test/legacy.ico");
  });

  it("apple-touch-icon (180) бьёт иконку без sizes (32)", () => {
    icons(`rel="icon" href="/plain.png"`, `rel="apple-touch-icon" href="/touch.png"`);
    expect(probe()).toBe("https://example.test/touch.png");
  });

  it("sizes any (512) бьёт apple-touch-icon (180)", () => {
    icons(
      `rel="apple-touch-icon" href="/touch.png"`,
      `rel="icon" sizes="any" href="/vector.svg"`,
    );
    expect(probe()).toBe("https://example.test/vector.svg");
  });

  it("sizes N — по ширине (192 › 32, но ‹ any)", () => {
    icons(`rel="icon" href="/small.png"`, `rel="icon" sizes="192x192" href="/big.png"`);
    expect(probe()).toBe("https://example.test/big.png");
    icons(
      `rel="icon" sizes="192x192" href="/big.png"`,
      `rel="icon" sizes="any" href="/vector.svg"`,
    );
    expect(probe()).toBe("https://example.test/vector.svg");
  });

  it("мусорные sizes не поднимают вес тега (0 → пропущен)", () => {
    icons(`rel="icon" sizes="xx" href="/broken.png"`, `rel="icon" href="/ok.png"`);
    expect(probe()).toBe("https://example.test/ok.png");
  });
});

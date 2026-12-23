// Контраст текст/фон фирменного стиля (duopulse-320 — «проверь весь проект: где
// цвет сливается с фоном»). Источники: токены src/theme/tokens.css; пары
// «color + непрозрачный фон» в одном правиле — src/style.css и мобильный
// src/mobile/mobile.css; деструктивные ховеры (красный --err) — только на тёмной
// подложке --bg-base: на тёплом ховере --bg-warm-2 красный давал 2,7:1.
// Порог — WCAG AA для обычного текста: 4,5:1. Выключенные контролы (:disabled)
// не проверяются — приглушение неактивного элемента намеренное.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const strip = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");

type RGB = [number, number, number];

const tokens = new Map<string, RGB>();
for (const m of strip(read("tokens.css")).matchAll(/^\s*(--[a-z0-9-]+):\s*(#[0-9a-f]{6})\s*;/gm)) {
  const n = parseInt(m[2].slice(1), 16);
  tokens.set(m[1], [(n >> 16) & 255, (n >> 8) & 255, n & 255]);
}

/** Непрозрачный цвет объявления: var(--токен), #rrggbb, rgb()/rgba(…, 1);
 *  прочее (color-mix, полупрозрачный, картинка) — null, пару не сверяем. */
function color(value: string): RGB | null {
  const v = value.trim();
  const varRef = /^var\((--[a-z0-9-]+)\)$/.exec(v);
  if (varRef) return tokens.get(varRef[1]) ?? null;
  const hexRef = /^#([0-9a-f]{6})$/i.exec(v);
  if (hexRef) {
    const n = parseInt(hexRef[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const fn = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+))?\s*\)$/.exec(v);
  if (fn && (fn[4] === undefined || Number(fn[4]) === 1)) {
    return [Number(fn[1]), Number(fn[2]), Number(fn[3])];
  }
  return null;
}

function luminance([r, g, b]: RGB): number {
  const f = (v: number): number => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** Контраст WCAG: 1 — слились, 21 — максимум. */
export function contrast(a: RGB, b: RGB): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function rules(css: string): { selector: string; body: string }[] {
  return [...strip(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1].trim(),
    body: m[2],
  }));
}

function decl(body: string, prop: string): string | null {
  const m = new RegExp(`(^|;)\\s*${prop}\\s*:\\s*([^;]+);`).exec(body);
  return m ? m[2] : null;
}

const AA = 4.5;

describe("контраст текста на поверхностях (duopulse-320)", () => {
  // --bg-warm-2 — заливка ховера: под ней читаются только основной текст,
  // неон и статусы ok/warn; приглушённый (3,0) и красный (2,7) на нём теряются.
  const surfaces = ["--bg-base", "--bg-surface", "--bg-elevated", "--bg-warm"];
  const texts: [string, string[]][] = [
    ["--text-primary", surfaces],
    ["--text-muted", surfaces],
    ["--accent-neon", surfaces],
    ["--ok", surfaces],
    ["--warn", surfaces],
    // красный на тёплой полке --bg-warm даёт 4,3 — на неё его не ставят
    ["--err", surfaces.slice(0, 3)],
  ];

  it("токены текста на тёмных поверхностях — не ниже WCAG AA", () => {
    for (const [text, bgs] of texts) {
      for (const bg of bgs) {
        expect(contrast(tokens.get(text)!, tokens.get(bg)!), `${text} на ${bg}`).toBeGreaterThanOrEqual(AA);
      }
    }
  });

  it("в правилах style.css и mobile.css цвет и непрозрачный фон не сливаются", () => {
    const low: string[] = [];
    let checked = 0;
    for (const [file, css] of [
      ["src/style.css", read("../style.css")],
      ["src/mobile/mobile.css", read("../mobile/mobile.css")],
    ] as const) {
      for (const { selector, body } of rules(css)) {
        if (/disabled/.test(selector)) continue;
        const fgDecl = decl(body, "color");
        const bgDecl = decl(body, "background") ?? decl(body, "background-color");
        if (!fgDecl || !bgDecl) continue;
        const fg = color(fgDecl);
        const bg = color(bgDecl);
        if (!fg || !bg) continue;
        checked++;
        const ratio = contrast(fg, bg);
        if (ratio < AA) low.push(`${file} ${selector} — ${ratio.toFixed(2)}:1`);
      }
    }
    expect(checked, "парсер нашёл пары для сверки").toBeGreaterThan(60);
    expect(low).toEqual([]);
  });

  it("деструктивные ховеры — красный только на тёмной подложке --bg-base", () => {
    const targets: [string, string[]][] = [
      [
        read("../style.css"),
        [".duo-x:hover", ".mgr-entry .act-del:hover", ".mgr-groupbar .act-del:not(:disabled):hover"],
      ],
      [read("../mobile/mobile.css"), [".m-vpn-profile-del:active"]],
    ];
    for (const [css, selectors] of targets) {
      for (const sel of selectors) {
        const rule = rules(css).find((r) => r.selector.split(",").map((s) => s.trim()).includes(sel));
        expect(rule, sel).toBeDefined();
        expect(rule!.body, sel).toMatch(/background:\s*var\(--bg-base\)/);
        expect(rule!.body, sel).toMatch(/(^|;)\s*color:\s*var\(--err\)/);
      }
    }
  });

  it("нативные <select> открываются тёмным списком: color-scheme и явные цвета пунктов", () => {
    const ui = rules(read("../style.css"));
    const root = ui.find((r) => r.selector === ":root");
    expect(root?.body).toMatch(/color-scheme:\s*dark/);
    const option = ui.find((r) => r.selector === "select option");
    expect(option?.body).toMatch(/background-color:\s*var\(--bg-elevated\)/);
    expect(option?.body).toMatch(/(^|;)\s*color:\s*var\(--text-primary\)/);
  });
});

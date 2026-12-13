// DuoPulse — состав сетки плиток «Новой вкладки» (duopulse-269): чистые
// функции без DOM — объединяют ручные плитки (раздел "newtab" settings.json,
// команды newtab.get_tiles/set_tiles) с авто-подборкой топ-сайтов истории;
// страница (newtab.ts) держит только DOM-обвязку. Тесты — newtab-grid.test.ts.
import type { HistoryEntry, NewtabTile } from "../bridge";

/** Локальные плитки по умолчанию: добирают сетку до 8 при пустой истории. */
export const DEFAULT_SITES: [url: string, host: string][] = [
  ["https://www.youtube.com/", "youtube.com"],
  ["https://ru.wikipedia.org/", "ru.wikipedia.org"],
  ["https://github.com/", "github.com"],
  ["https://habr.com/ru/all/", "habr.com"],
  ["https://stackoverflow.com/", "stackoverflow.com"],
  ["https://news.ycombinator.com/", "news.ycombinator.com"],
  ["https://mail.google.com/", "mail.google.com"],
  ["https://web.telegram.org/", "web.telegram.org"],
];

/** Потолок ручных плиток (зеркало NewtabConfig в src-tauri/src/settings/mod.rs):
 * защита от «+»-спама, сетка остаётся обозримой. */
export const NEWTAB_TILES_MAX = 24;

/** Плитка сетки как её рисует страница. custom=true — добавлена руками
 * (✕ убирает из tiles), false — авто-подборка топ-сайтов (✕ прячет хост). */
export interface GridTile {
  url: string;
  host: string;
  title: string;
  custom: boolean;
}

/** Хост адреса для плитки: www-префикс срезан, нижний регистр; не парсится —
 * пустая строка (буква плитки тогда «?»). */
export function hostOf(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "";
  }
  return parsed.hostname.replace(/^www\./, "").toLowerCase();
}

/** Топ-8 сайтов: записи истории группируются по хосту, вес = сумма визитов,
 *  представитель — самая посещаемая страница хоста. */
export function topSites(entries: HistoryEntry[]): { url: string; host: string }[] {
  const weight = new Map<string, { url: string; urlVisits: number; count: number }>();
  for (const e of entries) {
    let parsed: URL;
    try {
      parsed = new URL(e.url);
    } catch {
      continue;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
    const host = parsed.hostname.replace(/^www\./, "");
    if (!host) continue;
    const prev = weight.get(host);
    if (prev) {
      prev.count += e.visitCount;
      if (e.visitCount > prev.urlVisits) {
        prev.url = e.url;
        prev.urlVisits = e.visitCount;
      }
    } else {
      weight.set(host, { url: e.url, urlVisits: e.visitCount, count: e.visitCount });
    }
  }
  const byHistory = [...weight.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .map(([host, { url }]) => ({ url, host }));
  const defaults = DEFAULT_SITES.filter((d) => !weight.has(d[1]));
  return [...byHistory, ...defaults.map(([url, host]) => ({ url, host }))].slice(0, 8);
}

/** Состав сетки (duopulse-269): ручные плитки вперёд — все, в порядке
 * добавления; авто-подборка добирает свободные места до max, минус скрытые
 * хосты и хосты ручных плиток (дубль-хост от истории не подсовывается).
 * hidden не трогает ручные плитки — они добавлены явно и рисуются всегда. */
export function gridTiles(
  userTiles: NewtabTile[],
  hidden: string[],
  entries: HistoryEntry[],
  max = 8,
): GridTile[] {
  const hiddenSet = new Set(hidden.map((h) => h.trim().toLowerCase()));
  const custom: GridTile[] = [];
  const customHosts = new Set<string>();
  for (const tile of userTiles) {
    const host = hostOf(tile.url);
    const title = tile.title.trim() || host || tile.url;
    custom.push({ url: tile.url, host, title, custom: true });
    if (host) customHosts.add(host);
  }
  const slots = Math.max(0, max - custom.length);
  const auto: GridTile[] =
    slots > 0
      ? topSites(entries)
          .filter((s) => !hiddenSet.has(s.host.toLowerCase()) && !customHosts.has(s.host))
          .slice(0, slots)
          .map((s) => ({ url: s.url, host: s.host, title: s.host, custom: false }))
      : [];
  return [...custom, ...auto];
}

/** Удаление плитки (✕): ручная — вычёркивается из tiles; авто — её хост
 * прячется в hidden (топ-сайты истории и дефолты больше не подставляют его;
 * руками добавить заново можно — ручные hidden не подчиняются). */
export function removedConfig(
  tiles: NewtabTile[],
  hidden: string[],
  tile: GridTile,
): { tiles: NewtabTile[]; hidden: string[] } {
  if (tile.custom) {
    return { tiles: tiles.filter((t) => t.url !== tile.url), hidden };
  }
  const host = tile.host || hostOf(tile.url);
  if (!host) return { tiles, hidden };
  const set = new Set(hidden.map((h) => h.trim().toLowerCase()));
  set.add(host);
  return { tiles, hidden: [...set] };
}

/** Добавление плитки: дубль по url и переполнение NEWTAB_TILES_MAX — error
 * (страница показывает его в форме, конфиг не меняется); Core перед записью
 * нормализует ещё раз — последний бастион валидации. */
export function addedTile(
  tiles: NewtabTile[],
  url: string,
  title: string,
): { tiles: NewtabTile[]; error: "duplicate" | "overflow" | null } {
  const norm = url.trim();
  const seen = new Set(tiles.map((t) => t.url.trim().toLowerCase()));
  if (seen.has(norm.toLowerCase())) return { tiles, error: "duplicate" };
  if (tiles.length >= NEWTAB_TILES_MAX) return { tiles, error: "overflow" };
  return { tiles: [...tiles, { url: norm, title: title.trim() }], error: null };
}

/** Ввод формы «Добавить сайт» → полноценный http(s)-адрес (схема дополнена,
 * host обязан существовать: домен с зоной / localhost / IP); «котики» и
 * прочие поисковые запросы — null (плитка = сайт, не страница выдачи).
 * Дальше страница прогоняет адрес через nav.resolve_omnibox — как omnibox. */
export function siteUrlFromInput(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;
  // явная схема (scheme://…): валидны только http(s)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)) {
    try {
      const p = new URL(raw);
      return p.protocol === "http:" || p.protocol === "https:" ? p.href : null;
    } catch {
      return null;
    }
  }
  // без «//» — host[:port][/path]: «localhost:3000» URL-парсер принял бы за
  // схему, потому сразу дополняем https:// и проверяем host
  try {
    const p = new URL(`https://${raw}`);
    const host = p.hostname.toLowerCase();
    const hostish =
      host === "localhost" ||
      /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
      /^[^./]+\.[^./]+/.test(host);
    return hostish ? p.href : null;
  } catch {
    return null;
  }
}

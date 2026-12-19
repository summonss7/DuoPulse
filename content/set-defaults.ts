// Дефолтный набор дорожек для Alt+D «включить субтитры» (задача 3.7,
// docs/03 §8 п.2 «последний набор»; сценарий docs/01 §5.1: лекция на
// английском → Alt+D → дуо «оригинал + ru»). На свежем видео прошлого набора
// нет — собираем из списка адаптера: оригинал + первый перевод из
// предпочитаемых языков пользователя; переводов нет — один оригинал.
// Здесь только чистые функции (тесты без DOM), применение — duopulse-content.

import type { AdapterTrackList } from "./adapters/types";

/** Первичный подтег языка: «en-US» → «en», «zh-Hans» → «zh». */
export function primaryLang(lang: string): string {
  return lang.trim().toLowerCase().split("-")[0] ?? "";
}

/** Дорожка-основа по умолчанию из списка баз (duopulse-288: «если в языке, на
 * который попал алгоритм, есть написанные автором субтитры — брать их основой,
 * перевод отталкивается от них»). Язык определяет ПЕРВАЯ дорожка с
 * original=true (сигнал языка аудио — originalLangsOf адаптера), а основой в
 * этом языке — ручная дорожка, если она есть: YouTube держит у одного видео
 * авто-генерированную (asr) и ручную дорожки одного языка, оригиналом помечены
 * обе, а порядок captionTracks нестабилен — asr часто первой (ErlMXIe8R3I:
 * «English (auto-generated)» en + «English (United States)» en-US), и дефолт
 * включал авто, хотя ручная была. Совпадение языка — по первичному подтегу:
 * сигнал asr/аудио называет «en», ручная дорожка автора может идти
 * региональным кодом «en-US». Точный код прежде вариантов («ru» → «ru», не
 * «ru-UA»). Ручной в языке оригинала нет — остаётся первая (asr основой: авто
 * лучше ничего). Оригинала в списке нет — null, фолбэки (en-ручная
 * duopulse-184, первая) применяет вызывающий. */
export function pickOriginal<T extends { original: boolean; kind: string; lang: string }>(
  base: readonly T[],
): T | null {
  const first = base.find((b) => b.original) ?? null;
  if (!first) return null;
  const lang = primaryLang(first.lang);
  return (
    base.find((b) => b.kind === "manual" && b.lang === first.lang) ??
    base.find((b) => b.kind === "manual" && primaryLang(b.lang) === lang) ??
    first
  );
}

/** Предпочитаемые языки перевода по порядку (порядок хозяина, карточка
 * duopulse-094: en → ro → ru → ar): первый доступный из списка и станет
 * второй строкой; язык из настроек (defaults.preferredLangs) — ещё раньше. */
export const PREFERRED_TRANSLATION_LANGS: readonly string[] = ["en", "ro", "ru", "ar"];

/** Целевой язык перевода дефолт-набора (duopulse-196, правило хозяина;
 * duopulse-216: украинский — как русский): оригинал на русском ИЛИ
 * украинском → всегда английский, прочие языки (en/ro/ar/fr/de/…)
 * → всегда русский; подтег не мешает («ru-RU»/«uk-UA» — те же языки). Правило
 * первично, порядок preferred — фолбэк, когда цель правила в списке
 * переводов платформы нет. */
export function defaultTranslationTarget(originalLang: string): string {
  const base = originalLang.trim().toLowerCase().split("-")[0];
  return base === "ru" || base === "uk" ? "en" : "ru";
}

/** Дефолтный набор: [оригинал] или [оригинал, перевод]. Оригинал — язык
 * аудио, основой — ручная дорожка этого языка, иначе asr (pickOriginal,
 * duopulse-288); нет оригинала — первая базовая. Перевод — цель
 * правила duopulse-196 (defaultTranslationTarget), затем tlang из
 * preferred по порядку, затем первый доступный; базой перевода служит
 * оригинал (голый код перевода в resolveIds). Пустой список адаптера → []
 * (включать нечего, Alt+D просто поднимет флаг enabled).
 * duopulse-184: при неизвестном оригинале (все дорожки ручные — языка аудио
 * в player-ответе нет; с duopulse-221 сначала пробует детект метаданных в
 * originalLangsOf) прежде первой берётся en-ручная: порядок captionTracks
 * нестабилен (зависит от hl/гео сессии — у vk_xq1P7vIU первым шёл zh-Hans и
 * дефолт включал китайскую дорожку), en — самый вероятный язык контента без
 * другого сигнала. */
export function defaultSetIds(
  list: AdapterTrackList | null,
  preferred: readonly string[] = PREFERRED_TRANSLATION_LANGS,
): string[] {
  if (!list || list.base.length === 0) return [];
  const original =
    pickOriginal(list.base) ??
    list.base.find((b) => b.kind === "manual" && b.lang.split("-")[0] === "en") ??
    list.base[0];
  const ids = [original.id];
  // Перевод языка оригинала бессмыслен — исключаем (по первичному подтегу:
  // основа «en-US» — перевод «en» тоже не пара); цель правила duopulse-196
  // прежде порядка preferred, затем первый доступный из оставшихся.
  const from = primaryLang(original.lang);
  const candidates = list.translations.filter((t) => primaryLang(t.lang) !== from);
  const rule = defaultTranslationTarget(original.lang);
  const order = [rule, ...preferred.filter((lang) => lang !== rule)];
  const translation =
    order.map((lang) => candidates.find((t) => t.lang === lang)).find(Boolean) ??
    candidates[0];
  // оригинал переводим только если платформа разрешает (translatable)
  if (translation && original.translatable) ids.push(translation.lang);
  return ids;
}

/** Решение Alt+D (docs/03 §8 п.2; дефект duopulse-066): «выключить» — только
 * когда показ реально активен: флаг поднят И набор непуст. Состояние «флаг
 * поднят, набор пуст» для пользователя — «субтитров нет» (оверлея нет):
 * решаем «включить», собирая дефолт из списка адаптера, а не снимаем флаг.
 * ids пуст — включить как есть: восстановить прошлый набор либо (дорожек
 * нет) просто поднять флаг — включать нечего. */
export type ToggleDecision = { on: false } | { on: true; ids: string[] };

export function decideToggle(
  enabled: boolean,
  hasSetTracks: boolean,
  list: AdapterTrackList | null,
  preferred: readonly string[] = PREFERRED_TRANSLATION_LANGS,
): ToggleDecision {
  if (enabled && hasSetTracks) return { on: false };
  if (!hasSetTracks) {
    const ids = defaultSetIds(list, preferred);
    if (ids.length > 0) return { on: true, ids };
  }
  return { on: true, ids: [] };
}

/** Те же участники в другом порядке? (multiset-сравнение) — fast-path
 * перестановки набора панелью (задача 3.7): без повторной загрузки дорожек. */
export function sameMembers(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const count = new Map<string, number>();
  for (const id of a) count.set(id, (count.get(id) ?? 0) + 1);
  for (const id of b) {
    const left = count.get(id) ?? 0;
    if (left === 0) return false;
    count.set(id, left - 1);
  }
  return true;
}

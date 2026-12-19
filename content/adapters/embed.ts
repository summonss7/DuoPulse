// Дорожки субтитров из плеер-фреймов кино-сайтов (карточка duopulse-199,
// техзадание из разбора duopulse-198): uakinogo.io крутит фильмы в кросс-
// доменном OOPIF-фрейме (api.embf.net/embed/…), где инлайн-конфиг
// makePlayer({... source.cc:[{url:"….vtt",name:"Eng. full - 1"},…] })
// держит подписанные .vtt (оригинальный английский + укр/рус дорожки).
// duopulse-276: сюда же — PlayerJS/CDN-плеер hdrezka-семьи в ТОП-документе
// (parsePlayerjsSubtitles): тот же список «[метка]url» в инлайн-конфиге
// страницы, но видео — обычный <video> без фрейма, .vtt грузит сам топ.
//
// Контентный WebMessage-канал WebView2 во фреймы не достаёт (ответ
// PostWebMessage доставляется только top-level документу — тот же пробел,
// что у адблока до duopulse-188), но init-script бандла исполняется во ВСЕХ
// фреймах (AddScriptToExecuteOnDocumentCreated — top-level + child frames),
// а стандартный window.postMessage работает через origin-границу всегда.
// Поэтому мост — двухсторонний relay «фрейм ↔ top-документ»:
//
//   фрейм (FrameAgent):                    top (EmbedHost):
//   • VideoDetector своего документа       • «video» → виртуальное видео
//     + парсер инлайн-конфига плеера         (iframe-элемент = геометрия
//     (embf makePlayer + generic <track>)    плашки, FrameVideoProxy = часы
//   • часы: timeupdate → parent             движка с интерполяцией)
//   • fetch .vtt своим origin (CDN отдаёт   • «cues» → канонический парсер
//     ACAO только origin фрейма — топу CORS   Core (parse-subtitles), дальше
//     запрещён)                                общий конвейер набора/панели
//   • drag&drop .srt/.vtt внутри фрейма    • «file» → buildFileTracks — тот
//     (дроп над плеером раньше терялся)       же путь, что дроп по странице
//
// Всё клиентское: Rust/Core не меняется — top-бандл остаётся единственным
// голосом вкладки (состояние, панель «duo», перевод, кэш — прежние пути).

import { VideoDetector, type DetectedVideo } from "../detector";
import { pickSubtitleFiles } from "./file";
import type { VideoLike } from "../engine/subtitles-engine";
import type { Cue, Track } from "../types";

/** Маркер протокола: window.postMessage(JSON) между фреймом и top-документом.
 * Чужие postMessage страницы его не содержат — игнорируются. */
const FRAME_MSG_FIELD = "duopulseFrame";

// --- гашение нативных субтитров фрейма (duopulse-254) --------------------------

/** textTracks видео фрейма (структурная типизация — тесты без DOM). */
export interface FrameTextTracksLike {
  length: number;
  [index: number]: { mode: string };
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

/** Гашение нативных субтитров плеер-фрейма, пока активен наш показ
 * (duopulse-254: «на фильме uakinogo в английском дубляже сабы плеера шли
 * русским и английским ОТДЕЛЬНЫМИ строками + две наши»). Кино-плееры семьи
 * venom/embf/datavex держат дорожки <track>-элементами на video и
 * восстанавливают выбранную из localStorage («player.cc») на каждом старте —
 * нативный рендер Chromium рисует её рядом с нашей плашкой; из top-документа
 * textTracks за origin-границей недоступны, поэтому гасит АГЕНТ во фрейме.
 * Механика — та же, что у NativeCaptionsBlanker на обычных страницах
 * (docs/03 §2: рендерим сами — нативные гасим; showing → hidden, cue-события
 * для страницы живы). Сторож на «change» — плеер возвращает showing
 * пере-инициализацией/восстановлением из localStorage: на время гашения
 * снова прячем; restore возвращает показанные режимы. */
export class FrameNativeCaptions {
  private want = false;
  private tracks: FrameTextTracksLike | null = null;
  private saved: { track: { mode: string } }[] = [];
  private readonly onTrackChange = (): void => this.enforce();

  get blanked(): boolean {
    return this.want;
  }

  /** Скрыть нативные дорожки: привязка к textTracks видео фрейма, hidden +
   * сторож на повторное включение. Повторный вызов с другим видео (смена
   * элемента плеером) перепривязывается, спасённые прежнего — сбрасываются. */
  blank(tracks: FrameTextTracksLike | null): void {
    this.want = true;
    if (this.tracks && this.tracks !== tracks) {
      this.tracks.removeEventListener("change", this.onTrackChange);
      this.saved = []; // прежнее видео ушло — возвращать нечего
    }
    this.tracks = tracks;
    if (tracks) tracks.addEventListener("change", this.onTrackChange);
    this.enforce();
  }

  /** Вернуть нативный показ (наш показ выключен — docs/03 §2). */
  restore(): void {
    this.want = false;
    if (this.tracks) this.tracks.removeEventListener("change", this.onTrackChange);
    this.tracks = null;
    for (const { track } of this.saved) track.mode = "showing";
    this.saved = [];
  }

  /** Все showing → hidden (пока гасим); запоминаем для возврата. */
  private enforce(): void {
    if (!this.want || !this.tracks) return;
    for (let i = 0; i < this.tracks.length; i++) {
      const track = this.tracks[i];
      if (track.mode !== "showing") continue;
      if (!this.saved.some((s) => s.track === track)) this.saved.push({ track });
      track.mode = "hidden";
    }
  }
}

// --- разбор инлайн-конфигов плееров ------------------------------------------

/** Дорожка субтитров из конфига плеера (подписанный URL живёт недолго —
 * читается рантаймом из фрейма, грузится тоже из фрейма). */
export interface EmbedTrackInfo {
  /** id набора: `embed:<lang>:<index>` — стабилен внутри одной загрузки. */
  id: string;
  lang: string;
  name: string;
  url: string;
  /** Дорожка языка оригинала фильма (по сигналам аудио-дубляжей плеера). */
  original: boolean;
}

/** Язык по имени дорожки плеера («Eng. full - 1» → en, «Укр. повні» → uk):
 * кино-плееры маркируют дорожки короткими префиксами; нераспознанное — und
 * (дорожка всё равно выбираема, имя видно в панели). */
export function langOfTrackName(name: string): string {
  const rules: readonly [RegExp, string][] = [
    [/^(eng|english|англ)/i, "en"],
    [/^(укр)/i, "uk"],
    [/^(рус|рос)/i, "ru"],
    [/^(pol|пол(ськ|ск)?\b|польс)/i, "pl"],
    [/^(нім|нем|ger|deutsch)/i, "de"],
    [/^(фран|fra|fre)/i, "fr"],
    [/^(ісп|исп|spa|esp)/i, "es"],
    [/^(італ|итал|ita)/i, "it"],
  ];
  for (const [re, lang] of rules) if (re.test(name)) return lang;
  return "und";
}

/** Базовый код языка без подтега и регистра — сравнение с целью перевода. */
export function embedBaseLang(lang: string): string {
  return lang.trim().toLowerCase().split("-")[0] ?? "";
}

/** Кандидаты «перевода» из ДОРОЖЕК САМОГО ПЛЕЕРА (duopulse-232: «не могу
 * включить русский и английский двумя строками, как на Ютубе»): кино-плееры
 * часто держат готовые .vtt на нескольких языках (Eng. full / Рус. / Укр.),
 * но список translations у embed-адаптера был пуст — панель не предлагала
 * вторую строку дуо из дорожек плеера, дефолт включал одну дорожку, а «Перевод»
 * вёл только в облако. Оригинал — та же эвристика, что выбирает дефолт-набор
 * (сигнал плеера original → en-предпочтение duopulse-184 → первая); переводы —
 * прочие дорожки другим базовым языком, по одной на язык ( голый код — как
 * tlang у YouTube, резолв — resolveEmbedIds). */
export function embedTranslationsOf(tracks: readonly EmbedTrackInfo[]): { lang: string; name: string }[] {
  if (tracks.length === 0) return [];
  const original =
    tracks.find((t) => t.original) ??
    tracks.find((t) => embedBaseLang(t.lang) === "en") ??
    tracks[0];
  const out: { lang: string; name: string }[] = [];
  const seen = new Set([embedBaseLang(original.lang)]);
  for (const t of tracks) {
    if (t === original) continue;
    const lang = embedBaseLang(t.lang);
    if (lang === "" || lang === "und" || seen.has(lang)) continue;
    seen.add(lang);
    out.push({ lang, name: t.name });
  }
  return out;
}

/** Разрешение id выбора в дорожки фрейма (duopulse-232): панель/дефолт шлют
 * перевод ГОЛЫМ кодом языка (контракт tlang, «yt:en» + «ru»); для embed он
 * резолвится в дорожку плеера этого языка, не занятую явным id. Неизвестное —
 * в unknown (пофактовый отказ, как у resolveIds YouTube). */
export function resolveEmbedIds(
  tracks: readonly EmbedTrackInfo[],
  ids: readonly string[],
): { wanted: EmbedTrackInfo[]; unknown: string[] } {
  const byId = new Map(tracks.map((t) => [t.id, t]));
  const unknown: string[] = [];
  const wanted: EmbedTrackInfo[] = [];
  const taken = new Set<string>();
  for (const id of ids) {
    const direct = byId.get(id);
    if (direct) {
      if (!taken.has(direct.id)) {
        taken.add(direct.id);
        wanted.push(direct);
      }
      continue;
    }
    // Голый код языка («ru», «zh-Hans»): дорожка этого языка, ещё не занятая
    // (сравнение по базовому коду — подтег не мешает, как у tlang).
    if (!id.startsWith("embed:") && /^[a-z]{2,3}(-[a-z0-9-]+)?$/i.test(id)) {
      const hit = tracks.find(
        (t) => embedBaseLang(t.lang) === embedBaseLang(id) && !taken.has(t.id),
      );
      if (hit) {
        taken.add(hit.id);
        wanted.push(hit);
        continue;
      }
    }
    unknown.push(id);
  }
  return { wanted, unknown };
}

/** Решение об автопереводе дорожки плеер-фрейма (duopulse-196: дуо на
 * «других видеохостингах» — кино-плееры отдают только оригинал без tlang,
 * вторую строку-перевод поднимает облако; цель — правило дуо
 * defaultTranslationTarget: русский/украинский → en, прочие → ru,
 * duopulse-216). Чистая функция —
 * применение и телеметрия в duopulse-content; согласие и отказ — тот же
 * паттерн, что у файлового автоперевода (duopulse-177). */
export interface AutoTranslateEmbedArgs {
  platformTracks: readonly Track[];
  translateTracks: readonly Track[];
  fileTracks: readonly Track[];
  /** Целевой язык — defaultTranslationTarget(языка оригинала). */
  targetLang: string;
  /** lastDuoEnabled() === true — согласие (показ включён/был включён). */
  consent: boolean;
  /** Автоперевод за это видео уже снимали — не навязываемся. */
  declined: boolean;
}

export interface AutoTranslateEmbedDecision {
  run: boolean;
  /** Дорожка-источник (run=true). */
  source: Track | null;
}

export function autoTranslateEmbedDecision(args: AutoTranslateEmbedArgs): AutoTranslateEmbedDecision {
  // Сценарий «дефолт-набор»: ровно одна платформенная дорожка — оригинал
  // плеер-фрейма (пользователь ещё не собирал свой состав), файлов нет.
  // Роль original уверена только при сигнале плеера (embf помечает
  // «Eng.Original» в audio.names); cinemar (duopulse-225) языка аудио не
  // даёт — solo-дорожка дефолт-набора (en-предпочтение duopulse-184) и есть
  // строка-оригинал, перевод поднимаем и без роли.
  const solo =
    args.platformTracks.length === 1
      ? args.platformTracks[0]
      : null;
  const source =
    solo && solo.source === "embed" && (solo.role === "original" || solo.role === "translation")
      ? solo
      : null;
  const target = embedBaseLang(args.targetLang);
  const run =
    args.consent &&
    !args.declined &&
    source !== null &&
    source.cues.length > 0 &&
    embedBaseLang(source.lang) !== "" &&
    embedBaseLang(source.lang) !== "und" &&
    target !== "" &&
    embedBaseLang(source.lang) !== target &&
    args.fileTracks.length === 0 &&
    !args.translateTracks.some((t) => embedBaseLang(t.lang) === target);
  return { run, source: run ? source : null };
}

/** Выдержка строкового литерала JS (`"…"`/`'…'`) с JSON-эскейпами; null —
 * литерал не на позиции (или не строка). */
function jsStringAt(src: string, pos: number): string | null {
  const q = src[pos];
  if (q !== '"' && q !== "'") return null;
  let out = "";
  for (let i = pos + 1; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\") {
      const next = src[i + 1];
      if (next === undefined) return null;
      // Стандартные эскейпы литералов; \uXXXX понимает и JSON.parse кавычки.
      if (next === "u") {
        const hex = src.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 5;
          continue;
        }
        return null;
      }
      const map: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" };
      out += map[next] ?? next;
      i++;
      continue;
    }
    if (ch === q) return out;
    out += ch;
  }
  return null;
}

/** Позиция ДВОЕТОЧИЯ ключа в JS-объектном литерале: ключ бывает закавычен
 * (JSON-стиль `"url":`) или голым (`url:`); -1 — ключ не найден. Конфиг
 * плеера — невалидный JSON (функции внутри), разбор точечный, по ключу. */
export function keyColonPos(src: string, key: string, from = 0): number {
  const quoted = src.indexOf(`"${key}":`, from);
  const bare = src.indexOf(`${key}:`, from);
  if (quoted >= 0 && (bare < 0 || quoted < bare)) return quoted + key.length + 2; // "…":
  if (bare >= 0) return bare + key.length; // …:
  return -1;
}

/** Значение ключа `key` (строка или число) от позиции from. */
export function jsFieldValue(src: string, key: string, from = 0): string | null {
  const colon = keyColonPos(src, key, from);
  if (colon < 0) return null;
  let i = colon + 1;
  while (i < src.length && /\s/.test(src[i])) i++;
  if (src[i] === '"' || src[i] === "'") return jsStringAt(src, i);
  const num = /^\d+(\.\d+)?/.exec(src.slice(i, i + 24));
  return num ? num[0] : null;
}

/** Сбалансированный скан от открывающей `[`: тело массива до парной `]`
 * (учитывая строковые литералы — скобки внутри строк не считаются). */
function bracketBody(src: string, open: number): string | null {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === '"' || ch === "'") {
      const s = jsStringAt(src, i);
      if (s === null) return null;
      i += s.length + 1; // перескакиваем литерал целиком (+ кавычки)
      continue;
    }
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) return src.slice(open + 1, i);
    }
  }
  return null;
}

/** Текст инлайн-<script>ов документа, содержащий вызов плеера (embf:
 * makePlayer({...})). Конфиг исполняется при загрузке, но его литерал
 * остаётся в DOM — читаем после DCL, когда плеер уже строится. */
function playerConfigText(doc: Document): string {
  let out = "";
  for (const s of Array.from(doc.querySelectorAll("script"))) {
    const text = s.textContent ?? "";
    if (text.includes("makePlayer(")) out += `\n${text}`;
  }
  return out;
}

/** Дорожки .vtt из конфига embf-плеера: массив `cc:[{url,name},…]` внутри
 * аргумента makePlayer плюс аудио-дубляжи `source.audio.names` (сигнал
 * «Eng.Original» помечает язык оригинала). Карточка duopulse-198 §2:
 * подписанные URL краткоживущие — использовать сразу после чтения. */
export function parseMakePlayerCc(doc: Document): EmbedTrackInfo[] {
  const src = playerConfigText(doc);
  const tracks: EmbedTrackInfo[] = [];
  const seen = new Set<string>();
  // cc:[ — первый массив после ключа (внутри source:{…}).
  const ccAt = src.indexOf("cc:");
  let originalLang = "";
  if (src && ccAt >= 0) {
    // Аудио-дубляжи рядом (source.audio.names — массив): «Eng.Original» в
    // списке — сигнал языка оригинала фильма. Берём names только между
    // audio: и cc:, чтобы не поймать чужой ключ из другого места скрипта.
    const audioAt = src.lastIndexOf("audio:", ccAt);
    let audioNames: string | null = null;
    if (audioAt >= 0) {
      const region = src.slice(audioAt, ccAt);
      const colon = keyColonPos(region, "names");
      const open = colon >= 0 ? region.indexOf("[", colon) : -1;
      audioNames = open >= 0 ? bracketBody(region, open) : null;
    }
    if (audioNames && /(eng|english|англ)[.\s]*original/i.test(audioNames)) originalLang = "en";
    const open = src.indexOf("[", ccAt);
    const body = open >= 0 ? bracketBody(src, open) : null;
    if (body !== null) {
      for (let i = 0; i < body.length; i++) {
        if (body[i] !== "{") continue;
        // Объект {url,name} мал — разбираем ключами по позиции объекта.
        const end = findObjectEnd(body, i);
        if (end === null) break;
        const chunk = body.slice(i, end);
        i = end;
        const url = jsFieldValue(chunk, "url");
        if (!url || !/^https?:\/\//i.test(url)) continue;
        if (seen.has(url)) continue;
        seen.add(url);
        const rawName = jsFieldValue(chunk, "name") ?? `track ${seen.size}`;
        const name = rawName.replace(/\s*-\s*\d+\s*$/, ""); // «Eng. full - 1» → «Eng. full»
        const lang = langOfTrackName(rawName);
        tracks.push({
          id: `embed:${lang}:${seen.size - 1}`,
          lang,
          name,
          url,
          original: originalLang !== "" && lang === originalLang,
        });
      }
    }
  }
  // Generic-путь: <track> в DOM (плееры, вкладывающие субтитры элементом).
  for (const t of Array.from(doc.querySelectorAll("track"))) {
    const el = t as HTMLTrackElement;
    const url = el.src;
    if (!url || !/^https?:/i.test(url) || seen.has(url)) continue;
    const kind = (el.kind || "").toLowerCase();
    if (kind && kind !== "captions" && kind !== "subtitles") continue;
    seen.add(url);
    const name = el.label || el.getAttribute("srclang") || `track ${seen.size}`;
    const lang = el.srclang || langOfTrackName(name);
    tracks.push({ id: `embed:${lang}:${seen.size - 1}`, lang, name, url, original: false });
  }
  return tracks;
}

/** Конец объектного литерала `{…}` от pos (баланс скобок со строками). */
function findObjectEnd(src: string, pos: number): number | null {
  let depth = 0;
  for (let i = pos; i < src.length; i++) {
    const ch = src[i];
    if (ch === '"' || ch === "'") {
      const s = jsStringAt(src, i);
      if (s === null) return null;
      i += s.length + 1;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return null;
}

/** Дорожки из ответа POST /api/playlist/load плеера cinemar (duopulse-225):
 * поле subtitle — список «[Название]url» через запятую, URL относительны
 * origin плеера (https://cinemar.cc/static/subtitle/…/eng.vtt); конфиг в
 * разметке субтитров не несёт — список приходит только этим API-ответом.
 * resolve — абсолютный URL (в агенте new URL(url, location.origin));
 * чистая функция — тесты без DOM. id — префикс «cinemar»: не пересекается
 * с нумерацией parseMakePlayerCc и стабилен при позднем приходе. */
export function parseCinemarSubtitles(
  payload: string,
  resolve: (url: string) => string,
): EmbedTrackInfo[] {
  let data: { subtitle?: unknown };
  try {
    data = JSON.parse(payload) as { subtitle?: unknown };
  } catch {
    return [];
  }
  const sub = typeof data.subtitle === "string" ? data.subtitle : "";
  const out: EmbedTrackInfo[] = [];
  const seen = new Set<string>();
  for (const m of sub.matchAll(/\[([^\]]*)\]\s*(https?:\/\/[^,\s]+|[^,\s]+)/g)) {
    const name = m[1].trim();
    if (!name || !m[2]) continue;
    let url: string;
    try {
      url = resolve(m[2]);
    } catch {
      continue;
    }
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({
      id: `embed:cinemar:${out.length}`,
      lang: langOfTrackName(name),
      name,
      url,
      original: false, // язык аудио плеер не сообщает — en-предпочтение duopulse-184
    });
  }
  return out;
}

/** Разбор списка «[Метка]url,…» (значение поля subtitle конфига плеера):
 * hdrezka и cinemar кодируют дорожки одинаково — метка в квадратных
 * скобках перед URL. Чистая функция — используется обоими парсерами. */
function collectLabelledUrls(
  sub: string,
  langs: Map<string, string>,
  seen: Set<string>,
  out: EmbedTrackInfo[],
): void {
  for (const m of sub.matchAll(/\[([^\]]*)\]\s*(https?:\/\/[^\s,]+)/g)) {
    const label = m[1].trim();
    if (!label || seen.has(m[2])) continue;
    seen.add(m[2]);
    out.push({
      id: `embed:pjs:${out.length}`,
      lang: langs.get(label) || langOfTrackName(label),
      name: label,
      url: m[2],
      original: false, // язык аудио конфиг не сообщает — en-предпочтение duopulse-184
    });
  }
}

/** Дорожки конфига PlayerJS/CDN-плеера hdrezka-семьи в ТОП-документе
 * (duopulse-276, mentalist-hdrezka.net: «чтоб работала наша система
 * субтитров — на сайте есть всё необходимое»): плеер — обычный <video>
 * в топ-документе (НЕ OOPIF), дорожки субтитров лежат в инлайн-конфиге
 * страницы строками
 *   "subtitle":"[Русский]https://…/x.vtt,[English]https://…/y.vtt",
 *   "subtitle_lns":{"откл.":"","Русский":"ru","English":"en"}
 * (эскейпы \uXXXX \/ внутри строк — jsStringAt; подписи URL короткоживущие
 * — читаем на детекте видео, грузим сразу). CDN voidboost отдаёт ACAO:*
 * — топ грузит .vtt прямым fetch, relay агента фрейма (embf/cinemar) не
 * нужен. Маркер конфига — ключ «subtitle_lns» рядом с «subtitle»
 * (CDN-плеер hdrezka всегда несёт их парой, даже с одной дорожкой);
 * запасной проход — скрипт с «Playerjs» и списком [метка]url (плееры
 * без subtitle_lns). Оригинал не помечен: язык аудио конфиг не
 * сообщает, en-предпочтение дуо-дефолта выбирает English. */
export function parsePlayerjsSubtitles(doc: Document): EmbedTrackInfo[] {
  const out: EmbedTrackInfo[] = [];
  const seen = new Set<string>();
  const langs = new Map<string, string>();
  let lnsSeen = false;
  for (const s of Array.from(doc.querySelectorAll("script"))) {
    const src = s.textContent ?? "";
    if (!src.includes('"subtitle_lns"')) continue;
    lnsSeen = true;
    // Метка → код языка (subtitle_lns): объектный литерал — валидный JSON
    // (ключи/значения в кавычках, \uXXXX внутри); пустые коды («откл.») — мимо.
    const lnsColon = keyColonPos(src, "subtitle_lns");
    const lnsOpen = lnsColon >= 0 ? src.indexOf("{", lnsColon) : -1;
    if (lnsOpen >= 0) {
      const end = findObjectEnd(src, lnsOpen);
      if (end !== null) {
        try {
          const parsed = JSON.parse(src.slice(lnsOpen, end)) as Record<string, unknown>;
          for (const [label, code] of Object.entries(parsed)) {
            if (typeof code === "string" && code !== "") langs.set(label, code);
          }
        } catch {
          /* не-JSON объект — коды по меткам дорожек (langOfTrackName) */
        }
      }
    }
    const sub = jsFieldValue(src, "subtitle");
    if (typeof sub === "string") collectLabelledUrls(sub, langs, seen, out);
  }
  if (!lnsSeen) {
    // Запасной проход: конфиг PlayerJS без subtitle_lns (прочие сайты
    // той же семьи плееров — new Playerjs({…})/cdnplayer).
    for (const s of Array.from(doc.querySelectorAll("script"))) {
      const src = s.textContent ?? "";
      if (!/Playerjs|cdnplayer/i.test(src)) continue;
      const sub = jsFieldValue(src, "subtitle");
      if (typeof sub === "string") collectLabelledUrls(sub, langs, seen, out);
    }
  }
  return out;
}

/** Ступень качества конфига плеера (PlayerJS `streams`, duopulse-297). */
export interface PageStreamInfo {
  /** Метка списка: «360p», «720p», «HD»… */
  label: string;
  /** Зеркала одного качества в порядке списка. */
  urls: string[];
}

/** Ступени качества видео из инлайн-конфига плееров PlayerJS/CDN-плеера
 * hdrezka-семейства (duopulse-297, жалоба «скачаю фильм — Unsupported URL»:
 * yt-dlp сайт не знает, а страница несёт всё сама):
 *   "streams":"[360p]https://a/…/x.mp4:hls:manifest.m3u8 or https://b/…,[480p]https://…"
 * (эскейпы \/ и \uXXXX внутри строк — jsFieldValue; подписи URL короткоживущие —
 * использовать сразу после чтения). Берём первый скрипт со списком «[…]…»:
 * чужой ключ streams (число/объект) пропускаем, второй скрипт — трейлеры и
 * пр. — не смешиваем. Разбор страницы — content/page-media.ts. */
export function parsePlayerjsStreams(doc: Document): PageStreamInfo[] {
  for (const s of Array.from(doc.querySelectorAll("script"))) {
    const src = s.textContent ?? "";
    if (!/streams["']?\s*:/.test(src)) continue;
    let from = 0;
    for (;;) {
      const colon = keyColonPos(src, "streams", from);
      if (colon < 0) break;
      const value = jsFieldValue(src, "streams", from);
      from = colon + 1;
      if (value === null || !value.startsWith("[")) continue;
      const out: PageStreamInfo[] = [];
      const seen = new Set<string>();
      // [метка]зеркало or зеркало,[метка]…: запятая перед «[» либо « or »
      // между зеркалами; тело ступени — до следующей метки
      for (const m of value.matchAll(/\[([^\]\s]*)\]\s*([^\[]*)/g)) {
        const urls: string[] = [];
        for (const part of m[2].split(/\s+or\s+|,(?=\s*https?:)/i)) {
          const url = part.trim().replace(/[\s,]+$/, ""); // хвостовая запятая перед следующей меткой
          if (/^https?:\/\//i.test(url) && !seen.has(url)) {
            seen.add(url);
            urls.push(url);
          }
        }
        if (urls.length) out.push({ label: m[1].trim(), urls });
      }
      if (out.length) return out;
      break;
    }
  }
  return [];
}

/** Прямые медиа документа (duopulse-297, запасной путь «yt-dlp сайт не взял,
 *  а <video src> есть»): src видео/аудио и вложенных <source> — только http(s):
 *  blob: MSE-плееров (hls.js и ко) не скачиваем — за ним нет файла. */
export function directMediaSources(doc: Document): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string | null | undefined): void => {
    const url = (raw ?? "").trim();
    if (!/^https?:\/\//i.test(url) || seen.has(url)) return;
    seen.add(url);
    out.push(url);
  };
  for (const el of Array.from(doc.querySelectorAll("video, audio"))) {
    const media = el as HTMLMediaElement;
    add(media.currentSrc || media.src);
  }
  for (const el of Array.from(doc.querySelectorAll("video > source, audio > source"))) {
    add((el as HTMLSourceElement).src);
  }
  return out;
}

/** Наблюдение XHR плеер-фрейма: ответы POST /api/playlist/load (cinemar)
 * выносят дорожки субтитров. Init-скрипт бандла исполняется ДО скриптов
 * страницы — обёртка успевает до первого запроса плеера. Поле-маркер
 * __duopulse страхует от двойной обёртки (агент + чужой патч). */
export function observePlayerApiXhr(apply: (payload: string) => void): void {
  const orig = window.XMLHttpRequest;
  if ((orig as unknown as { __duopulse?: boolean }).__duopulse) return;
  class ObservedXHR extends orig {
    private dpUrl = "";
    open(method: string, url: string | URL, async?: boolean, username?: string | null, password?: string | null): void {
      this.dpUrl = String(url);
      // lib.dom: async обязательный только во второй перегрузке — пробрасываем
      // как пришло (плееры зовут оба варианта).
      if (async === undefined) super.open(method, url);
      else super.open(method, url, async, username, password);
    }
    send(body?: Document | XMLHttpRequestBodyInit | null): void {
      if (this.dpUrl.includes("/api/playlist/load")) {
        this.addEventListener("load", () => {
          try {
            apply(String(this.responseText));
          } catch {
            /* чужой ответ — мимо */
          }
        });
      }
      super.send(body);
    }
  }
  (ObservedXHR as unknown as { __duopulse?: boolean }).__duopulse = true;
  window.XMLHttpRequest = ObservedXHR;
}

// --- агент во фрейме ----------------------------------------------------------

/** Документ — фрейм (не top-level): сюда контент-канал Core не достаёт,
 * полноценный бандл не нужен — работает агент-ретранслятор. */
export function isFrameContext(): boolean {
  try {
    return window.parent !== window;
  } catch {
    return false;
  }
}

interface FrameAgentClock {
  t: number;
  paused: boolean;
  rate: number;
}

/** Агент плеер-фрейма: детект <video> своего документа + дорожки конфига
 * плеера + часы воспроизведения + загрузка .vtt своим origin + ретрансляция
 * drag&drop. Живёт до навигации фрейма (новый документ — новый агент). */
export function startFrameAgent(): void {
  const w = window as unknown as { __duopulseFrameAgent?: unknown };
  if (w.__duopulseFrameAgent) return;
  w.__duopulseFrameAgent = true;

  const post = (msg: Record<string, unknown>): void => {
    try {
      window.parent.postMessage({ [FRAME_MSG_FIELD]: true, ...msg }, "*");
    } catch {
      /* фрейм выгружается — тихо */
    }
  };

  let currentKey: string | null = null;
  let currentUrl: string | null = null;
  let reportedTracks = 0;
  let videoEl: HTMLVideoElement | null = null;
  let lastClockSent = 0;
  // Нативные субтитры САМОГО плеера (duopulse-254): гасим, пока в top-документе
  // активен наш дуо-показ (команда «native» от EmbedHost), возвращаем при
  // выключении — textTracks этого документа видимы только агенту.
  const nativeBlank = new FrameNativeCaptions();

  // Дорожки из API плеера (cinemar, duopulse-225): приходят ответом
  // playlist/load независимо от инлайн-конфига; анонс объединяет списки.
  let cinemarTracks: EmbedTrackInfo[] = [];
  let cinemarSig = "";
  // duopulse-230: валидный ответ playlist/load БЕЗ дорожек («subtitle:""») —
  // признак «этот дубляж идёт без субтитров»; уходит с анонсом наверх для
  // note в панели (дорожки есть у ДРУГИХ дубляжей — пользователь об этом
  // не догадывается, список в плеере показывает только названия).
  let cinemarNoSubs = false;
  const applyCinemarPayload = (payload: string): void => {
    // Ответ playlist/load узнаём по полю subtitle (у части дубляжей он пуст —
    // это тоже валидный ответ и он сносит дорожки прежнего дубляжа); мусор
    // (не-JSON, чужие ответы) — мимо.
    let data: { subtitle?: unknown };
    try {
      data = JSON.parse(payload) as { subtitle?: unknown };
    } catch {
      return;
    }
    if (typeof data.subtitle !== "string") return;
    const tracks = parseCinemarSubtitles(payload, (u) => new URL(u, location.origin).href);
    cinemarNoSubs = tracks.length === 0;
    const sig = tracks.map((t) => t.url).join("|");
    if (sig === cinemarSig) return; // тот же состав (ретрай/смена качества)
    cinemarSig = sig;
    cinemarTracks = tracks;
    if (currentKey) announce(); // видео уже анонсировано — пере-анонс с дорожками
  };

  /** Полный список дорожек фрейма: инлайн-конфиг + API-ответ (дедуп по URL). */
  const collectTracks = (): EmbedTrackInfo[] => {
    const tracks = parseMakePlayerCc(document);
    if (cinemarTracks.length === 0) return tracks;
    const seen = new Set(tracks.map((t) => t.url));
    for (const t of cinemarTracks) if (!seen.has(t.url)) tracks.push(t);
    return tracks;
  };

  const sendClock = (force = false): void => {
    if (!videoEl || !currentKey) return;
    const now = Date.now();
    if (!force && now - lastClockSent < 100) return; // ~10 Гц потолок
    lastClockSent = now;
    const clock: FrameAgentClock = {
      t: videoEl.currentTime,
      paused: videoEl.paused,
      rate: videoEl.playbackRate,
    };
    post({ type: "clock", videoKey: currentKey, ...clock });
  };

  const announce = (): void => {
    if (!currentKey) return;
    // Треки перечитываем на каждый анонс: конфиг статичен, но детект видео
    // приходит и позже DCL (плеер строит DOM скриптом), а <track> плеер может
    // добавить со задержкой; дорожки API (cinemar) приплюсовываются приходом
    // ответа playlist/load.
    const tracks = collectTracks();
    reportedTracks = tracks.length;
    post({
      type: "video",
      videoKey: currentKey,
      url: currentUrl ?? location.href,
      tracks: tracks.map((t) => ({ ...t })),
      noSubs: cinemarNoSubs, // duopulse-230: «дубляж без субтитров» для note
    });
  };

  const attachClock = (el: HTMLVideoElement): void => {
    if (videoEl === el) return;
    if (videoEl) {
      videoEl.removeEventListener("timeupdate", onClockEvent);
      videoEl.removeEventListener("pause", onClockEvent);
      videoEl.removeEventListener("play", onClockEvent);
      videoEl.removeEventListener("seeked", onClockEvent);
      videoEl.removeEventListener("ratechange", onClockEvent);
    }
    videoEl = el;
    el.addEventListener("timeupdate", onClockEvent);
    el.addEventListener("pause", onClockEvent);
    el.addEventListener("play", onClockEvent);
    el.addEventListener("seeked", onClockEvent);
    el.addEventListener("ratechange", onClockEvent);
    // Плеер пересоздал элемент (смена качества/дубляжа) — новый документ
    // текстовых дорожек: гашение, если наш показ активен (duopulse-254).
    if (nativeBlank.blanked) nativeBlank.blank(el.textTracks);
  };
  const onClockEvent = (): void => sendClock();

  const detector = new VideoDetector({
    onVideo(video: DetectedVideo): void {
      currentKey = video.videoKey;
      currentUrl = video.url;
      attachClock(video.el);
      announce();      // Поздние <track>/конфиг (плеер достраивает DOM): один пере-анонс.
      window.setTimeout(() => {
        if (currentKey === video.videoKey && collectTracks().length !== reportedTracks) {
          announce();
        }
      }, 2000);
    },
    onVideoLost(): void {
      post({ type: "bye", videoKey: currentKey });
      currentKey = null;
      videoEl = null;
    },
  });
  detector.start();

  // Дорожки из API плеера (cinemar, duopulse-225): обёртка XHR ставится до
  // скриптов страницы (init-скрипт), ответ playlist/load несёт список .vtt.
  observePlayerApiXhr(applyCinemarPayload);

  // Сердцебиение: events зависли (плеер глушит timeupdate в фоне) —
  // top-прокси держит свежие часы раз в секунду.
  window.setInterval(() => sendClock(true), 1000);

  // Загрузка дорожки: URL подписан под origin фрейма — fetch отсюда
  // (CDN отдаёт ACAO только api.embf.net, топу CORS запрещён).
  window.addEventListener("message", (e: MessageEvent) => {
    const data = e.data as Record<string, unknown> | null;
    if (!data || !(FRAME_MSG_FIELD in data)) return;
    // Гашение/возврат нативных субтитров плеера (duopulse-254): команда от
    // top-бандла — наш показ включился/выключился; видео может прийти позже
    // команды — гашение переприменится в attachClock.
    if (data["type"] === "native") {
      if (data["blank"] === true) nativeBlank.blank(videoEl?.textTracks ?? null);
      else if (data["blank"] === false) nativeBlank.restore();
      return;
    }
    if (data["type"] !== "load" || typeof data["reqId"] !== "number" || typeof data["url"] !== "string") return;
    const reqId = data["reqId"];
    const url = data["url"] as string;
    fetch(url)
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const payload = await r.text();
        post({ type: "cues", reqId, ok: true, payload });
      })
      .catch((err: unknown) => {
        post({ type: "cues", reqId, ok: false, error: String((err as Error)?.message ?? err) });
      });
  });

  // Drag&drop внутри фрейма: дроп над областью плеера адресуется документу
  // ФРЕЙМА — top-бандл его не видел вовсе (duopulse-198: «ручной .srt на
  // странице фильма не заводился»). Файлы читаем здесь, разбор — в топе.
  const dropped = (e: DragEvent): void => {
    const dt = e.dataTransfer;
    if (!dt || !Array.from(dt.types ?? []).includes("Files")) return;
    const files = pickSubtitleFiles(Array.from(dt.files ?? []));
    if (files.length === 0) return; // не наш дроп — сайту/плееру
    e.preventDefault();
    e.stopPropagation();
    // File.text() читает файл целиком (реальные File из dataTransfer);
    // разбор — в топе (агент не имеет канала до парсеров Core).
    void Promise.all(
      files.slice(0, 3).map(async (f) => ({ name: f.name, text: await f.text() })),
    )
      .then((list) => {
        for (const f of list) if (f.text) post({ type: "file", name: f.name, text: f.text });
      })
      .catch(() => {
        /* чтение упало — файл молча пропускаем */
      });
  };
  const allowDrop = (e: DragEvent): void => {
    const dt = e.dataTransfer;
    if (!dt || !Array.from(dt.types ?? []).includes("Files")) return;
    e.preventDefault(); // разрешить дроп (иначе браузер откроет файл)
    dt.dropEffect = "copy";
  };
  window.addEventListener("dragover", allowDrop, { capture: true, passive: false });
  window.addEventListener("drop", dropped, { capture: true });

  window.addEventListener("pagehide", () => {
    if (currentKey) post({ type: "bye", videoKey: currentKey });
  });

  w.__duopulseFrameAgent = {
    state(): { videoKey: string | null; tracks: number; url: string; nativeBlank: boolean } {
      return {
        videoKey: currentKey,
        tracks: reportedTracks,
        url: currentUrl ?? location.href,
        nativeBlank: nativeBlank.blanked,
      };
    },
  };
}

// --- часы топ-документа -------------------------------------------------------

/** Часы кадра фрейма в топ-документе: VideoLike для движка — время
 * интерполируется между сообщениями фрейма (timeupdate ~4 Гц + сердцебиение
 * 1 Гц), подписки timeupdate тикают своим интервалом (нативных событий нет). */
export class FrameVideoProxy implements VideoLike {
  private t = 0;
  private wall = 0;
  private paused = true;
  private rate = 1;
  private listeners = new Map<string, Set<() => void>>();
  private timer: number | null = null;

  get currentTime(): number {
    if (this.paused) return this.t;
    const elapsed = (performance.now() - this.wall) / 1000;
    return this.t + elapsed * this.rate;
  }

  addEventListener(type: string, listener: () => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
    if (type === "timeupdate" && this.timer === null) {
      // Частота нативного timeupdate (~4 Гц): движок живёт как на обычном
      // видео, покадровой точности rVFC через границу фрейма нет.
      this.timer = window.setInterval(() => this.fire("timeupdate"), 250);
    }
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  /** Новое состояние часов от агента фрейма. */
  update(t: number, paused: boolean, rate: number): void {
    this.t = t;
    this.wall = performance.now();
    this.paused = paused;
    this.rate = rate;
    this.fire("timeupdate");
  }

  /** Остановить интервал (видео фрейма ушло). */
  dispose(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.listeners.clear();
  }

  private fire(type: string): void {
    for (const l of this.listeners.get(type) ?? []) l();
  }
}

// --- хост в top-документе -----------------------------------------------------

/** Виртуальное видео из фрейма: iframe — геометрия плашки/скриншотов,
 * proxy — часы движка. el приводится к HTMLVideoElement только ради
 * существующих сигнатур оверлея/HUD (используют rect и ResizeObserver). */
export interface FrameVideo {
  videoKey: string;
  url: string;
  el: HTMLVideoElement;
  proxy: FrameVideoProxy;
  tracks: EmbedTrackInfo[];
  /** Ответ playlist/load без дорожек — «дубляж без субтитров» (duopulse-230). */
  noSubs: boolean;
}

export interface EmbedHostHandlers {
  /** Фрейм сообщил видео (первично или обновило дорожки того же ключа). */
  onVideo(video: FrameVideo): void;
  /** Видео фрейма ушло (навигация/удаление iframe). */
  onGone(videoKey: string): void;
  /** Ручной файл, брошенный внутри фрейма (текст уже прочитан агентом). */
  onFile(name: string, text: string): void;
}

/** Состояние хоста (диагностика e2e: __duopulseContent.state().embed). */
export interface EmbedHostState {
  frames: number;
  videoKey: string | null;
  tracks: { id: string; lang: string; name: string }[];
  /** Ответ playlist/load без дорожек (duopulse-230). */
  noSubs: boolean;
  /** Требуется гашение нативных сабов фрейма — наш показ активен (duopulse-254). */
  nativeBlank: boolean;
}

/** Приём сообщений агентов фреймов в top-документе: событие «message»,
 * источник матчится с iframe страницы (их contentWindow уникален). */
export class EmbedHost {
  private readonly handlers: EmbedHostHandlers;
  private frame: { el: HTMLIFrameElement; key: string; proxy: FrameVideoProxy; tracks: EmbedTrackInfo[]; noSubs: boolean } | null = null;
  private pending = new Map<number, (r: { ok: boolean; payload?: string; error?: string }) => void>();
  private reqSeq = 0;
  private watchdog: number | null = null;
  /** Гасить нативные сабы фрейма (duopulse-254): наш показ активен. Живёт
   * между анонсами видео — новый документ фрейма (перезагрузка плеера
   * пользователем/самим плеером) получает гашение заново при первом же
   * анонсе, пока top-набор показа не снят. */
  private wantNativeBlank = false;

  constructor(handlers: EmbedHostHandlers) {
    this.handlers = handlers;
  }

  start(): void {
    window.addEventListener("message", (e: MessageEvent) => this.onMessage(e));
    // Сторож: iframe удалён из DOM (переключение плееров/SPA) — сообщение
    // «bye» не придёт, но и часов больше нет.
    this.watchdog = window.setInterval(() => this.checkAlive(), 1000);
  }

  private onMessage(e: MessageEvent): void {
    const data = e.data as Record<string, unknown> | null;
    if (!data || typeof data !== "object" || !(FRAME_MSG_FIELD in data)) return;
    const type = data["type"];
    if (type === "clock") {
      const key = data["videoKey"];
      if (typeof key === "string" && this.frame?.key === key) {
        this.frame.proxy.update(
          Number(data["t"]) || 0,
          data["paused"] === true,
          Number(data["rate"]) || 1,
        );
      }
      return;
    }
    if (type === "cues") {
      const reqId = Number(data["reqId"]);
      const resolve = this.pending.get(reqId);
      if (resolve) {
        this.pending.delete(reqId);
        resolve({ ok: data["ok"] === true, payload: typeof data["payload"] === "string" ? data["payload"] : undefined, error: typeof data["error"] === "string" ? data["error"] : undefined });
      }
      return;
    }
    if (type === "file") {
      const name = typeof data["name"] === "string" ? data["name"] : "";
      const text = typeof data["text"] === "string" ? data["text"] : "";
      if (name && text) this.handlers.onFile(name, text);
      return;
    }
    if (type === "bye") {
      const key = data["videoKey"];
      if (typeof key === "string") this.dropFrame(key);
      return;
    }
    if (type !== "video") return;
    // «video»: найти iframe отправителя по contentWindow.
    const el = this.iframeBySource(e.source);
    if (!el) return; // фрейм без элемента (уже удалён) — мимо
    const key = typeof data["videoKey"] === "string" ? data["videoKey"] : "";
    if (!key) return;
    const url = typeof data["url"] === "string" ? data["url"] : "";
    const tracks = Array.isArray(data["tracks"])
      ? (data["tracks"] as EmbedTrackInfo[]).filter(
          (t) => t && typeof t.url === "string" && typeof t.id === "string",
        )
      : [];
    if (this.frame && this.frame.key !== key) this.frame.proxy.dispose();
    const proxy = this.frame && this.frame.key === key ? this.frame.proxy : new FrameVideoProxy();
    const noSubs = data["noSubs"] === true;
    this.frame = { el, key, proxy, tracks, noSubs };
    // duopulse-254: новый документ фрейма/пере-анонс — гашение нативных сабов
    // заново, пока наш показ активен (applyTracks в onVideo продублирует —
    // команда агента идемпотентна).
    if (this.wantNativeBlank) this.postToFrame({ type: "native", blank: true });
    this.handlers.onVideo({ videoKey: key, url, el: el as unknown as HTMLVideoElement, proxy, tracks, noSubs });
  }

  /** iframe по source окна сообщения (protected — подмена в тестах). */
  protected iframeBySource(source: MessageEvent["source"]): HTMLIFrameElement | null {
    if (!source || source === window) return null;
    for (const f of Array.from(document.querySelectorAll("iframe"))) {
      const el = f as HTMLIFrameElement;
      if (el.contentWindow === source) return el;
    }
    return null;
  }

  private dropFrame(key: string): void {
    if (this.frame?.key !== key) return;
    this.frame.proxy.dispose();
    this.frame = null;
    this.handlers.onGone(key);
  }

  /** Сообщение агенту активного фрейма (фрейма нет — молча: новый анонс
   * переотправит по wantNativeBlank). */
  private postToFrame(msg: Record<string, unknown>): void {
    try {
      this.frame?.el.contentWindow?.postMessage({ [FRAME_MSG_FIELD]: true, ...msg }, "*");
    } catch {
      /* фрейм выгружается — тихо */
    }
  }

  /** Гашение нативных субтитров плеер-фрейма (duopulse-254): наш показ
   * активен — агент фрейма прячет textTracks самого плеера (venom: <track> +
   * восстановление из localStorage «player.cc»), наш выключен — возвращает.
   * Фрейма может ещё не быть — желание запоминается, анонс доиграет. */
  setNativeBlank(on: boolean): void {
    this.wantNativeBlank = on;
    this.postToFrame({ type: "native", blank: on });
  }

  private checkAlive(): void {
    if (this.frame && !this.frame.el.isConnected) this.dropFrame(this.frame.key);
  }

  /** Загрузить .vtt дорожку через агента фрейма и разобрать парсером Core.
   * Возвращает cues; сбой сети/протухшая подпись — исключение (дорожка
   * получит пофактовый отказ, как у yt-загрузчика). */
  loadTrack(url: string, parse: (payload: string) => Promise<{ cues: Cue[]; warnings: string[] }>): Promise<Cue[]> {
    const frame = this.frame;
    if (!frame) return Promise.reject(new Error("плеер-фрейм недоступен"));
    const reqId = ++this.reqSeq;
    return new Promise<{ payload: string }>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error("таймаут загрузки дорожки из фрейма"));
      }, 15000);
      this.pending.set(reqId, (r) => {
        window.clearTimeout(timer);
        if (r.ok && r.payload !== undefined) resolve({ payload: r.payload });
        else reject(new Error(r.error || "фрейм не смог загрузить дорожку"));
      });
      frame.el.contentWindow?.postMessage({ [FRAME_MSG_FIELD]: true, type: "load", reqId, url }, "*");
    }).then((r) => parse(r.payload).then((parsed) => parsed.cues));
  }

  state(): EmbedHostState {
    return {
      frames: this.frame ? 1 : 0,
      videoKey: this.frame?.key ?? null,
      tracks: (this.frame?.tracks ?? []).map((t) => ({ id: t.id, lang: t.lang, name: t.name })),
      noSubs: this.frame?.noSubs ?? false,
      nativeBlank: this.wantNativeBlank,
    };
  }
}

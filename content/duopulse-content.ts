// DuoPulse content-бандл — вход (задача 3.2, docs/05 §1: content/duopulse-content.ts).
// Собирается в один IIFE без зависимостей (scripts/build-content.mjs → esbuild →
// content/gen/duopulse-content.js) и инжектируется initialization_script'ом в
// каждый документ контентной вкладки (до скриптов страницы, docs/02 §4).
//
// M3: детектор <video> → событие page:video_detected в Core (WebMessage →
// bridge, docs/05 §2) → движок cue-таймлайна (часы video.currentTime) → оверлей.
// Задача 3.3: YouTube-адаптер — полный список дорожек из player-ответа (пути
// player-api → initial → texttrack, docs/03 §9) + загрузка выбранного набора
// 2–3 дорожек (оригинал + переводы tlang) в движок. На YouTube-страницах до
// скриптов страницы ставится перехват fetch/XHR: тела timedtext-ответов плеера
// (с PO-токеном) — источник данных адаптера; разбор тел — канонический в Core
// (WebMessage parse-subtitles, парсеры задачи 3.1).
//
// Выбор дорожек (до панели настроек 3.7): custom-событие
// duopulse-select-tracks {detail:{ids:[…]}} или окно
// __duopulseContent.selectTracks(ids) — id из tracksInfo() («yt:en»,
// «yt:en+ru», голый код перевода — база по умолчанию). Тест-хуки 3.2
// (duopulse-test-track/-offset) остаются для e2e-стенда не-YouTube страниц;
// оверлей 3.4 добавляет duopulse-test-style {detail:{position|fontScalePct|
// marginPct|plateOpacity}} и Shift+колесо (сдвиг).
//
// Синхронизация (задача 3.5, docs/03 §4 п.3, §8): сдвиг ±10 с шагом 100 мс —
// Shift+колесо по плашке, горячие клавиши Alt+[ (раньше) / Alt+] (позже),
// команда Core subtitles.set_offset (eval активной вкладки диспатчит
// duopulse-set-offset {detail:{offsetMs}}); каждое изменение применяет
// движок без перезагрузки дорожек и показывает HUD со слайдером. Набор
// дорожек привязан к videoKey: пересоздание <video> с тем же ключом (смена
// качества у ряда плееров) набор не теряет — реплика не пропадает.
//
// Ручные файлы (задача 3.6, docs/03 §3.2): drag&drop 1–3 файлов .srt/.vtt на
// страницу с <video> (content/adapters/file.ts; разбор — канонический в Core)
// и панельный путь subtitles.load_file (Core читает файл с диска и доставляет
// cue событием duopulse-file-track). Файловые дорожки — в общем наборе с
// дорожками платформы (docs/01 F-06): платформенные + файловые, до 3 строк.
//
// Панель настроек набора (задача 3.7, docs/03 §8): Core доставляет команды
// eval'ом активной вкладки (паттерн subtitles.set_offset) — duopulse-toggle
// {enabled} (без detail — переключение, Alt+D; на пустом наборе включение
// собирает дефолт «оригинал + предпочитаемый перевод», content/set-defaults),
// duopulse-set-style (частичный SubtitleStyle), duopulse-remove-track {id}
// (снять дорожку из любой части набора без перезагрузки остальных);
// duopulse-select-tracks получил fast-path: тот же состав в другом порядке —
// перестановка без повторной загрузки. Обратно в Core шлётся «set-state»
// (состав набора + enabled + offset + стиль, поле via — источник изменения):
// сервис состояния Core (subtitles.list_tracks) и события subtitles:* для
// кнопки «duo» и панели — Core-обвязка задачи 3.7. Alt+D в странице (e.code
// KeyD) переключает показ, поглощая клавишу, как Alt+[ / Alt+].
//
// Облачный перевод (задача 4.2, docs/03 §7): панель → subtitles.translate_track
// → Core eval'ит duopulse-translate-request {trackId, targetLang}; cues —
// здесь, конвейер (кэш SQLite, пачки ≤ 2 КБ с контекстом) — в Core
// (content/adapters/cloud.ts), переведённая дорожка (source "translate")
// входит в набор после платформенных строк; повторный просмотр отдаётся
// кэшем — сети нет (DoD 4.2).
//
// Перевод файловой дорожки (карточка duopulse-177: «фильм + .srt = сразу
// перевод»): файл — полноценный источник перевода (startTrackTranslation,
// кэш-ключ — с хешем контента файла); автозапуск на предпочитаемый язык —
// при помненном согласии (lastDuoEnabled, как на YouTube), замена файла
// снимает файловый cloud-перевод, снятие строки — отказ за это видео.

import { VideoDetector, isRefinedVideoKey, type DetectedVideo } from "./detector";
import { SubtitlesEngine, type ActiveRow } from "./engine/subtitles-engine";
import { SubtitlesOverlay } from "./overlay/overlay";
import type { SubtitleStyle } from "./overlay/style";
import { OffsetHud, stepOffset } from "./overlay/hud";
import { SubtitlesToast, formatSelectFailures } from "./overlay/toast";
import { NativeCaptionsBlanker } from "./native-captions";
import { postToCore } from "./messaging";
import { createCoreParser } from "./messaging/parse";
import {
  YouTubeAdapter,
  installTimedtextCapture,
  isYouTubeHref,
  type PageWindow,
} from "./adapters/youtube";
import type { AdapterTrackList } from "./adapters/types";
import {
  FileDropZone,
  autoTranslateFileDecision,
  buildFileTracks,
  combinedTracks,
  fileCacheId,
  fileTrackFrom,
  langOfFileName,
  type FileLoadResult,
} from "./adapters/file";
import { cloudTrackFrom, cloudTranslateStatus, requestCloudTranslation } from "./adapters/cloud";
import { requestGtxTranslate, requestYtFallback } from "./adapters/core-bridge";
import { asrStatus, asrTrackFrom, requestAsrTrack } from "./adapters/asr";
import {
  EmbedHost,
  parsePlayerjsSubtitles,
  autoTranslateEmbedDecision,
  embedBaseLang,
  embedTranslationsOf,
  isFrameContext,
  resolveEmbedIds,
  startFrameAgent,
  type EmbedTrackInfo,
  type FrameVideoProxy,
} from "./adapters/embed";
import { installSelectionTranslate } from "./translate-select";
import { installPageTranslate } from "./page-translate";
import { installWebappMeta } from "./webapp";
import { installAppMenu } from "./appmenu";
import { installAudioBalance } from "./audio-balance";
import { installVideoSoundFix } from "./video-sound";
import { installPopupShim } from "./popup-shim";
import { installSandboxDownloads } from "./sandbox-downloads";
import { installAdLearn } from "./ad-learn";
import { instagramHost, redirectInstagram } from "./instagram-embed";
import { installPasswordFill } from "./passwords-fill";
import { installSubsDownload } from "./download-subs";
import { lastDuoEnabled, preferredLangs } from "./defaults";
import type { Cue, Track } from "./types";
import { defaultSetIds, defaultTranslationTarget, decideToggle, primaryLang, sameMembers } from "./set-defaults";

/** Видео страницы: DOM-детектор даёт элемент документа, EmbedHost плеер-фрейма
 * (duopulse-199) — ещё и прокси-часы (frameProxy) вместо video-элемента
 * (сам элемент недоступен из-за origin-границы фрейма). */
type ContentVideo = DetectedVideo & { frameProxy?: FrameVideoProxy };

(function (): void {
  "use strict";
  const w = window as unknown as { __DUOPULSE_SUBTITLES__?: boolean };
  if (w.__DUOPULSE_SUBTITLES__) return; // бандл исполняется один раз на документ
  w.__DUOPULSE_SUBTITLES__ = true;

  const pageWindow = window as unknown as PageWindow;
  // Внутренние страницы (app-origin: прод tauri.localhost, dev localhost:5173)
  // — не контент: видео там нет, а запросы шрифтов/состояния шумят в консоль
  // (карточка duopulse-076). Webview живёт с бандлом всю жизнь — внешний
  // документ в нём получит всё как раньше.
  if (
    location.hostname === "tauri.localhost" ||
    location.protocol === "duopulse:" ||
    (location.hostname === "localhost" && location.port === "5173")
  )
    return;
  // Instagram без входа (duopulse-294): публикация, открытая извне, и
  // share-ссылки — страница-эмбед (показывает ролик без login-стены, адрес
  // файла берёт прямой путь загрузки). Самый ранний момент — до установок
  // бандла; не-Instagram модуль отсекает одним сравнением хоста.
  if (instagramHost(location.hostname)) {
    void redirectInstagram({
      href: location.href,
      referrer: document.referrer,
      replace: (url) => location.replace(url),
    });
  }
  // Поканальный баланс 5.1/7.1 (duopulse-204): включается настройкой «Звук»;
  // до включения пассивен (звук страниц не трогаем). Ставится и в топ, и во
  // фреймы плееров (embed-агент ниже — только пересылка субтитров).
  installAudioBalance(document, window);
  // Плашка «чиню звук» локального видео (duopulse-304): file://-медиа-
  // документ, событие duopulse-audio-fix шлёт Core (video_sound.rs). На
  // обычных страницах модуль ставит один no-op-слушатель и молчит.
  installVideoSoundFix(document, window);
  // Компенсация window.open-попапов (duopulse-227): WebView2 гасит не-http
  // попапы, window.open даёт null — кликундеры кино-сайтов падают на
  // document.write и съедают клики пользователей целиком. Ставится и в топ,
  // и во фреймы (до ветки frame-агента), не зависит от адблока.
  installPopupShim(window);
  // Плеер-фреймы кино-сайтов (duopulse-199, техзад из duopulse-198):
  // контентный WebMessage-канал во фреймы не достаёт (ответы PostWebMessage —
  // только top-level), поэтому в кадре фрейма работает агент-ретранслятор
  // (видео/дорожки/часы/загрузка .vtt/drag&drop → window.parent), а
  // полноценный бандл не стартует. Приёмная сторона — EmbedHost ниже.
  if (isFrameContext()) {
    startFrameAgent();
    return;
  }
  // Загрузки из одноимённых sandbox-фреймов (duopulse-284, жалоба «в Gmail
  // не качаются вложения»): Chromium гасит загрузку из кадра без токена
  // allow-downloads ДО создания — молча, без вкладки/навигации/загрузки.
  // Предпросмотр вложений Gmail (projector) — такой кадр; добавляем токены
  // сами и перезапускаем кадр (снапшот sandbox движок снимает при старте
  // навигации кадра — ловушка в sandbox-downloads.ts): файловые загрузки
  // DuoPulse всё равно идут через filedl (каталог «Загрузки» + индикатор),
  // окно подтверждения не нужно. Только top-документ и только same-origin
  // кадры (сторонние — реклама, плееры — не трогаем).
  installSandboxDownloads(document);
  // Самообучение адблока (duopulse-314, жалоба «hdrezka опять начала
  // выскакивать реклама в начале — они поменяли алгоритм»): преролл-детектор
  // content/ad-learn.ts — играющее КОРОТКОЕ видео + рекламный маркер в DOM →
  // хосты креатива/VAST докладом «ad-learn» → Core дописывает правила в
  // duopulse-learned.txt и режет сеть без пересборки списков (на всех
  // сайтах). Top-документ (плееры кино-сайтов в кадрах — frame-агент выше,
  // ранний return); YouTube-семья исключена внутри модуля (SSAI-механика).
  installAdLearn(document, {
    host: location.host,
    perfUrls: () => performance.getEntriesByType("resource").map((e) => e.name),
  });
  // Перевод выделенного текста (карточка duopulse-098): слушатели contextmenu
  // и WebMessage begin/result; пункт контекстного меню — нативный (Core).
  const selectionTranslate = installSelectionTranslate({ post: postToCore });
  // Перевод всей страницы (карточка duopulse-244, «как в Chrome»): входы —
  // пункт контекстного меню (WebMessage «translate-page») и пункт «⋮»-меню
  // (document-событие duopulse-translate-page); пачки — бесплатный gtx
  // (WebMessage «gtx-translate», конвейер фолбэк-дорожек), бар с целью/
  // оригиналом и дочиткой динамики — content/page-translate.ts.
  const pageTranslate = installPageTranslate({ post: postToCore });
  // Мета «установить сайт как приложение» (этап 1 duopulse-243): probe по
  // document-событию duopulse-webapp-probe (bridge webapps.meta), ответ —
  // WebMessage «webapp-meta»; снапшот state().webapp — для смоуков и
  // мобильного пиннинга (этап 3). Пассивен до probe, DOM не трогает.
  const webappMeta = installWebappMeta(document, { post: postToCore });
  // Кнопка «⋮» меню управления приложением (duopulse-255): только в app-
  // окнах — маркер ставит init-скрипт webapps/window.rs. Обычные вкладки
  // и внутренние страницы кнопки не видят.
  if ((window as unknown as { __DUOPULSE_APP__?: boolean }).__DUOPULSE_APP__) {
    // Защита бандла (duopulse-255): кнопка меню не должна ронять субтитры —
    // её падение (на найдено documentElement на document-start и пр.)
    // гасило ВЕСЬ бандл app-окна до экспортирования __duopulseContent
    try {
      installAppMenu(document, window, { post: postToCore });
    } catch (e) {
      console.error("dp-appmenu:", e);
    }
  }
  // Пароли (этап 2 duopulse-108): формы логина → кандидат «Сохранить пароль?»
  // по сабмиту и автозаполнение по клику; инкогнито — модуль пассивен.
  const passwordFill = installPasswordFill({ post: postToCore });

  let currentVideo: ContentVideo | null = null;
  // Перехват тел timedtext: только на YouTube (initialization script до
  // скриптов страницы; кросс-доменная навигация = новый документ = новый бандл).
  const capture = isYouTubeHref(location.href) ? installTimedtextCapture(pageWindow) : undefined;
  const adapter = new YouTubeAdapter({
    win: pageWindow,
    getVideo: () => currentVideo?.el ?? null,
    capture,
    // duopulse-228: фолбэк-добыча дорожек ядром для деградированных сессий
    // YouTube (ответ страницы без captions при живом videoDetails) + перевод
    // пачек cue бесплатным gtx для фолбэк-дорожек (tlang подписью не покрыт).
    corePlayerFallback: (videoId) => requestYtFallback(document, { post: postToCore }, videoId),
    gtxTranslate: async (texts, from, to) => {
      const reply = await requestGtxTranslate(document, { post: postToCore }, texts, from, to);
      if (!reply) throw new Error("ядро не ответило");
      if (reply.ok !== true) throw new Error(reply.error ?? "отказ gtx");
      return reply.lines ?? [];
    },
  });

  const engine = new SubtitlesEngine({
    onRowsChange(rows: ActiveRow[]): void {
      if (rows.length > 0 && currentVideo) {
        overlay.show(rows, currentVideo.el);
        // duopulse-281: смена фраз — переопрос textTracks (плеер мог
        // поднять свои сабы поверх нашего показа: mode-изменения textTracks
        // событием не стреляют, ловим на смене строк плашки).
        if (!currentVideo.frameProxy) blanker.refresh(currentVideo.el);
      } else {
        overlay.hide();
      }
    },
  });

  const overlay = new SubtitlesOverlay({
    // Shift+колесо над плашкой — шаг сдвига синхронизации (docs/03 §8, 100 мс).
    onOffsetStep: (direction) => stepOffsetBy(direction),
    // Стиль изменился (колесо-размер, панель 3.7) — сообщить в Core (set-state),
    // чтобы панель показывала актуальные значения.
    onStyleChange: () => reportSetState("style"),
  });

  /** HUD синхронизации (задача 3.5): слайдер ±10 с/шаг 100 + индикация. */
  // duopulse-278: тост отказов загрузки дорожек поверх видео — смена языка
  // больше не «молча ничего не меняется» (квота tlang 429, «плеер не отдал
  // дорожку»); виден и при выборе из нативного меню duo без открытой панели.
  const subsToast = new SubtitlesToast();
  const hud = new OffsetHud({
    onSet: (offsetMs) => setOffset(offsetMs),
  });

  /** Единая точка применения сдвига (docs/03 §4: ко всему набору, без
   * перезагрузки дорожек): любой источник — клавиши, колесо, слайдер, IPC. */
  const setOffset = (offsetMs: number): void => {
    engine.setOffset(offsetMs);
    if (currentVideo) {
      // HUD — на свободном краю видео (противоположном плашке субтитров).
      const side = overlay.styleInfo().position === "top" ? "bottom" : "top";
      hud.show(engine.getOffset(), currentVideo.el, side);
    }
    reportSetState("offset");
  };

  const stepOffsetBy = (direction: number): void => {
    if (engine.state().trackCount === 0) return;
    setOffset(stepOffset(engine.getOffset(), direction));
  };

  // Гашение нативных субтитров платформы, пока активен наш показ (docs/03 §2).
  const blanker = new NativeCaptionsBlanker({ doc: document, href: () => location.href });

  /** Набор текущего видео из трёх частей (задачи 3.6+4.2): платформенная
   * (адаптер/тест-хук), облачные переводы (после платформенных), файловая
   * (drag&drop/subtitles.load_file). Итог — до 3 строк (docs/03 §1); дроп
   * замещает файловую часть целиком, перевод — свою. Переживает пересоздание
   * <video> с тем же ключом — смена качества: таймлайн тот же, дорожки те же,
   * docs/03 §4. Память — последние ключи (LRU): возврат к видео восстанавливает
   * все части. */
  let platformTracks: Track[] = [];
  let asrTracks: Track[] = [];
  let translateTracks: Track[] = [];
  let fileTracks: Track[] = [];
  // Облачные дорожки, чей источник — файловая часть набора (duopulse-177):
  // замена файла снимает их — перевод прежней версии .srt больше не
  // соответствует показываемому файлу.
  let fileSourcedCloudIds = new Set<string>();
  // Облачные строки, поднятые автопереводом плеер-фрейма (duopulse-196):
  // снятие такой строки — отказ от автоперевода за это видео (как у файлов).
  // Живёт до смены видео: набор-память хранит сами дорожки, метка нужна
  // только решению «снимать = отказаться».
  let embedSourcedCloudIds = new Set<string>();
  // Видео, где пользователь снял автоперевод файловой дорожки (duopulse-177):
  // согласие не навязываем — повторный дроп того же файла не запустит перевод
  // заново; новое видео (другой videoKey) — снова предложит.
  const declinedAutoTranslate = new Set<string>();
  const setMemory = new Map<
    string,
    {
      platform: Track[];
      asr: Track[];
      translate: Track[];
      files: Track[];
      fileCloudIds: string[];
      enabled: boolean;
    }
  >();
  const SET_MEMORY_LIMIT = 8;

  /** Запомнить текущее разбиение набора и состояние показа за текущим
   * видео (LRU): возврат к видео восстановит и состав, и «вкл/выкл» —
   * docs/03 §8 п.2 «последний набор». */
  const rememberSetState = (): void => {
    if (!currentVideo) return;
    const key = currentVideo.videoKey;
    setMemory.delete(key); // LRU: освежить порядок
    setMemory.set(key, {
      platform: platformTracks,
      asr: asrTracks,
      translate: translateTracks,
      files: fileTracks,
      fileCloudIds: [...fileSourcedCloudIds],
      enabled,
    });
    while (setMemory.size > SET_MEMORY_LIMIT) {
      setMemory.delete(setMemory.keys().next().value as string);
    }
  };

  /** Показ включён (задача 3.7, docs/03 §8 п.2: Alt+D — «выключить, помня
   * последний набор»): при false движок получает пустой набор, состав и
   * набор-память живут — включение восстанавливает показ без перезагрузки.
   * Инвариант duopulse-066: в покое true только при непустом наборе —
   * «вкл — 0 дорожек» не возникает, кнопка duo не врёт. */
  let enabled = true;

  /** Ждущее включение (duopulse-079): via включения, пришедшего до списка
   * дорожек; потребит onYouTubeVideo, снимает disableSubs/смена видео. */
  let pendingEnable: string | null = null;

  /** Пользователь держит дуо включённым в этом документе (duopulse-195):
   * любое enableSubs (Alt+D/панель/video-auto) поднимает, disableSubs
   * снимает. Знак для повторной попытки по событию play: включение могло
   * прийтись на паузу (транспорт дорожек не трогает стоящее видео), а
   * boot-флаг lastDuoEnabled в этом же документе не обновится. */
  let duoWanted = false;

  /** В наборе есть хоть одна дорожка (любой части)? Видимое пользователю
   * «показано» = enabled && hasSetTracks() — решение Alt+D по нему
   * (duopulse-066), а не по флагу одному. */
  const hasSetTracks = (): boolean =>
    platformTracks.length > 0 || asrTracks.length > 0 || translateTracks.length > 0 || fileTracks.length > 0;

  /** Единая точка смены набора: движок + гашение нативного показа. Видео из
   * фрейма (duopulse-199) гасим АГЕНТОМ фрейма (duopulse-254: «на фильме
   * uakinogo в английском дубляже сабы плеера шли отдельными строками + наши
   * две» — textTracks плеера за origin-границей, из топа их не достать);
   * generic-часть blanker'а на пустом видео отрабатывает restore прежнего
   * (смена DOM-видео → фрейм). */
  const applyTracks = (tracks: Track[]): void => {
    engine.setTracks(tracks);
    if (tracks.length > 0) {
      if (currentVideo?.frameProxy) {
        blanker.blank(null);
        embedHost.setNativeBlank(true);
      } else {
        blanker.blank(currentVideo?.el ?? null);
        embedHost.setNativeBlank(false);
      }
    } else {
      blanker.restore();
      embedHost.setNativeBlank(false);
    }
  };

  /** Состав набора как он ляжет на плашку (до 3 строк: платформа, облачные
   * переводы, файлы); при выключенном показе панели показывается тот же
   * «последний набор» — гашенность передаёт флаг enabled. */
  const lastSetTracks = (): Track[] =>
    combinedTracks([...platformTracks, ...asrTracks, ...translateTracks], fileTracks).tracks;

  /** Отчёт состояния в Core (задача 3.7): сервис состояния (subtitles.*
   * IPC) и события subtitles:set_applied для кнопки «duo» и панели.
   * via — источник изменения (alt-d/panel/select/drop/video/…, телеметрия). */
  const reportSetState = (via: string): void => {
    postToCore({
      duopulse: "set-state",
      videoKey: currentVideo?.videoKey ?? null,
      enabled,
      via,
      tracks: lastSetTracks().map((t) => ({
        id: t.id,
        lang: t.lang,
        source: t.source,
        role: t.role,
        name: displayNameOf(t),
      })),
      offsetMs: engine.getOffset(),
      style: overlay.styleInfo(),
    });
  };

  /** Отображаемое имя дорожки для панели: облачный перевод знает своё имя
   * («DeepL → ru», задача 4.2); базовые/переводы — из списка адаптера,
   * файловые — слаг из id (file:movie_ru → movie_ru). */
  const displayNameOf = (t: Track): string => {
    if (t.name) return t.name;
    if (t.source === "file") return t.id.replace(/^file:/, "");
    if (t.source === "youtube" && trackList) {
      const base = trackList.base.find((b) => b.id === t.id);
      if (base) return base.name;
      const pair = t.id.split("+");
      const translation = trackList.translations.find((x) => x.lang === pair[1]);
      if (translation) return translation.name;
    }
    return t.lang;
  };

  /** Применить и запомнить текущее разбиение набора за текущим видео. */
  const applySet = (via: string): void => {
    const { tracks, droppedFiles } = combinedTracks(
      [...platformTracks, ...asrTracks, ...translateTracks],
      fileTracks,
    );
    if (droppedFiles > 0) {
      // Файлы сверх лимита набора отброшены — телеметрия для диагностики.
      postToCore({
        duopulse: "file-tracks",
        videoKey: currentVideo?.videoKey ?? "",
        applied: fileTracks.length,
        dropped: droppedFiles,
      });
    }
    // Честность флага (duopulse-066): явное изменение состава (панель, дефолт
    // Alt+D, файлы, перевод, ASR) включает показ, опустошение набора (сняли
    // последнюю дорожку) выключает — состояния «вкл — 0 дорожек» не возникает.
    enabled = tracks.length > 0;
    if (tracks.length > 0) pendingEnable = null; // набор применился — ждущее включение сыграло (duopulse-079)
    applyTracks(enabled ? tracks : []);
    rememberSetState();
    reportSetState(via);
  };

  /** Запустить облачный перевод дорожки (общий путь панели и автозапуска,
   * задача 4.2 + карточка duopulse-177): cues — здесь, конвейер — в Core
   * (кэш → пачки → провайдер → кэш), ответ — событием duopulse-translate-track.
   * Файловая дорожка идёт с trackId-хешем контента (fileCacheId) — кэш
   * различает версии .srt; fromFile — помнит происхождение cloud-строки
   * (снимается заменой файла). Смена видео за время перевода — результат
   * не применяем (набор привязан к videoKey, docs/03 §6). */
  const startTrackTranslation = (source: Track, targetLang: string, fromFile: boolean): void => {
    if (source.cues.length === 0) return;
    // duopulse-288: источник — первичный подтег (оригинал «en-US» → «en»):
    // провайдеры облака ждут базовый код языка (DeepL EN, LibreTranslate en),
    // региональный код ручной дорожки они отклоняют.
    const sourceLang = source.lang && source.lang !== "und" ? primaryLang(source.lang) : "";
    const trackId = fromFile ? fileCacheId(source) : source.id;
    const videoKeyAtRequest = currentVideo?.videoKey ?? "";
    void requestCloudTranslation(document, { post: postToCore }, {
      videoKey: videoKeyAtRequest,
      trackId,
      sourceLang,
      targetLang,
      cues: source.cues,
    }).then((reply) => {
      if (!reply.ok) return;
      const track = cloudTrackFrom(targetLang, typeof reply.name === "string" ? reply.name : "", reply.cues ?? []);
      if (!track) return;
      if (currentVideo?.videoKey !== videoKeyAtRequest) return; // видео сменилось
      if (fromFile) fileSourcedCloudIds.add(track.id);
      // Повтор того же языка — замена, разные языки — разные строки набора.
      translateTracks = [...translateTracks.filter((t) => t.id !== track.id), track];
      applySet("translate");
    });
  };

  /** Автоперевод файловой дорожки (карточка duopulse-177: «фильм + .srt =
   * сразу перевод»): после применения файловой части — решение чистой
   * autoTranslateFileDecision (согласие lastDuoEnabled — та же логика, что
   * на YouTube, автоперевод не молча: прогресс и строка набора видны в
   * панели; снял строку — за это видео больше не предлагаем). Цель —
   * правило дуо duopulse-196 (defaultTranslationTarget: русский/украинский
   * файл → en, прочие → ru; duopulse-216), прежде — язык интерфейса из
   * настроек. */
  const maybeAutoTranslateFileTrack = (): void => {
    const target = defaultTranslationTarget(fileTracks[0]?.lang ?? "und");
    const decision = autoTranslateFileDecision({
      fileTracks,
      platformTracks,
      translateTracks,
      targetLang: target,
      consent: lastDuoEnabled(),
      declined: currentVideo ? declinedAutoTranslate.has(currentVideo.videoKey) : false,
    });
    if (decision.run && decision.source) {
      const source = decision.source;
      const videoKey = currentVideo?.videoKey ?? "";
      postToCore({
        duopulse: "auto-translate-file",
        videoKey,
        sourceLang: source.lang,
        targetLang: target,
        cues: source.cues.length,
      });
      startTrackTranslation(source, target, true);
    }
  };

  /** Автоперевод дорожки плеер-фрейма (duopulse-196: «другие видеохостинги» —
   * кино-плееры отдают только оригинал, вторую строку-перевод поднимает
   * облако; цель — то же правило дуо). Согласие/отказ — паттерн duopulse-177:
   * снял строку — за это видео больше не предлагаем. embedAutoAsked страхует
   * от двойного запуска (прогрессивные applySet в selectEmbedTracks). */
  const embedAutoAsked = new Set<string>();
  const maybeAutoTranslateEmbedTrack = (): void => {
    const videoKey = currentVideo?.videoKey;
    if (!videoKey || embedAutoAsked.has(videoKey)) return;
    const source = platformTracks[0];
    const target = defaultTranslationTarget(source?.lang ?? "und");
    const decision = autoTranslateEmbedDecision({
      platformTracks,
      translateTracks,
      fileTracks,
      targetLang: target,
      consent: lastDuoEnabled(),
      declined: declinedAutoTranslate.has(videoKey),
    });
    if (!decision.run || !decision.source) return;
    embedAutoAsked.add(videoKey);
    embedSourcedCloudIds.add(`cloud:${target}`); // будущая строка набора — снятие = отказ
    postToCore({
      duopulse: "auto-translate-embed",
      videoKey,
      sourceLang: decision.source.lang,
      targetLang: target,
      cues: decision.source.cues.length,
    });
    startTrackTranslation(decision.source, target, false);
  };

  /** Применить новую файловую часть набора (дроп или subtitles.load_file,
   * карточка duopulse-177): замещает прежнюю целиком; облачные переводы
   * файлового происхождения снимаются (перевод прежней версии .srt не
   * соответствует новому файлу), затем — решение об автопереводе. */
  const replaceFileTracks = (tracks: Track[], via: string): void => {
    if (fileSourcedCloudIds.size > 0) {
      translateTracks = translateTracks.filter((t) => !fileSourcedCloudIds.has(t.id));
      fileSourcedCloudIds = new Set();
    }
    fileTracks = tracks;
    applySet(via);
    maybeAutoTranslateFileTrack();
  };

  /** Выключить показ (docs/03 §8 п.2): погасить, состав набора помним —
   * включение восстановит его без перезагрузки. Состояние «выкл» уходит в
   * набор-память: возврат к видео не включит показ сам. Гасит и идущую
   * загрузку (duopulse-175): прогресс-применение её дорожек отменено. */
  const disableSubs = (via: string): void => {
    enabled = false;
    duoWanted = false; // дуо выключили — повтор по play не поднимать (duopulse-195)
    pendingEnable = null; // ждущее включение отменили (duopulse-079)
    selectSeq++; // идущий selectTracks не должен вернуть показ (duopulse-175)
    applyTracks([]);
    rememberSetState();
    reportSetState(via);
  };

  /** Включить показ: восстановить набор, на пустом собрать дефолт
   * «оригинал + предпочитаемый перевод» (сценарий docs/01 §5.1: Alt+D на
   * свежей лекции даёт дуо en+ru; предпочитаемый язык — из настроек профиля,
   * задача 5.1, window.__DUOPULSE_DEFAULTS__ от Core).
   * Гонка duopulse-079: включение в окне «видео детектировано, списка
   * дорожек ещё нет» (пере-детект/SPA) раньше терялось — флаг честно гасил
   * applySet по пустому набору. Теперь такое включение подвешиваем (via
   * помним) и собираем дефолт по приходу списка (onYouTubeVideo). */
  const enableSubs = (via: string): void => {
    enabled = true;
    duoWanted = true; // намерение дуо живёт в документе (duopulse-195, см. выше)
    if (!hasSetTracks()) {
      const ids = defaultSetIds(trackList, preferredLangs());
      if (ids.length > 0) {
        // Транзиентный отказ загрузки (timedtext при троттлинге) не должен
        // молча раздевать дефолт до оригинала: повторы с нарастающей паузой
        // (duopulse-079; duopulse-092 — 429 перевода живёт дольше секунды,
        // один повтор не вытягивал), пока показ включён и видео то же.
        const keyAtEnable = currentVideo?.videoKey ?? null;
        const RETRY_DELAYS_MS = [1500, 7000, 20000, 45000];
        const attempt = (delayIx: number): void => {
          void selectTracks(ids, via).then((r) => {
            if (r.failures.length === 0 || delayIx >= RETRY_DELAYS_MS.length) return;
            console.error(
              "[duopulse] дефолт-набор: не загрузились " +
                r.failures.map((f) => `${f.id} (${f.reason})`).join(", ") +
                ` — повтор через ${Math.round(RETRY_DELAYS_MS[delayIx] / 1000)} с`,
            );
            window.setTimeout(() => {
              if (!enabled || currentVideo?.videoKey !== keyAtEnable || pendingEnable !== null) return;
              attempt(delayIx + 1);
            }, RETRY_DELAYS_MS[delayIx]);
          });
        };
        attempt(0);
        return;
      }
      if (trackList === null) pendingEnable = via;
    }
    applySet(via);
  };

  /** Переключение показа (Alt+D, docs/03 §8 п.2): решение decideToggle —
   * «выключить» только при активном показе (флаг + непустой набор);
   * «флаг поднят, набор пуст» — это «не показано» (duopulse-066): включаем,
   * собирая дефолт, а не снимаем флаг. Работает только при детектированном
   * видео. */
  const toggleSubs = (via: string): void => {
    if (!currentVideo) return;
    if (decideToggle(enabled, hasSetTracks(), trackList, preferredLangs()).on) enableSubs(via);
    else disableSubs(via);
  };

  /** Явное включение/выключение (панель subtitles.set_enabled, e2e): «выкл»
   * гасит всегда; «вкл» на пустом наборе собирает дефолт даже при уже
   * поднятом флаге (duopulse-066). */
  const setSubsEnabled = (on: boolean, via: string): void => {
    if (on) {
      if (!enabled || !hasSetTracks()) enableSubs(via);
    } else if (enabled) {
      disableSubs(via);
    }
  };

  const parser = createCoreParser();
  let trackList: AdapterTrackList | null = null;
  let listSeq = 0;

  const reportDetected = (video: DetectedVideo, canTracks: boolean): void => {
    // Событие контракта page:video_detected (docs/05 §2): Core эмитит его в UI
    // (main.rs → bridge::emit). canTracks — по факту списка адаптера (3.3).
    postToCore({ duopulse: "video", videoKey: video.videoKey, canTracks });
  };

  /** Список дорожек YouTube-видео: после детекта (player-ответ может отставать
   * на SPA — listTracks ждёт); переотчёт при смене видео отбрасывается. */
  const onYouTubeVideo = (video: DetectedVideo): void => {
    const seq = ++listSeq;
    void adapter.listTracks().then((list) => {
      if (seq !== listSeq || currentVideo?.videoKey !== video.videoKey) return;
      trackList = list;
      const canTracks = (list?.base.length ?? 0) > 0;
      reportDetected(video, canTracks);
      // Ждущее включение (duopulse-079): список пришёл — собираем дефолт;
      // список без дорожек (base пуст) гасит ожидание честным applySet.
      if (pendingEnable !== null && !hasSetTracks()) {
        const via = pendingEnable;
        pendingEnable = null;
        enableSubs(via); // trackList уже на месте — повторного подвешивания нет
      }
      if (list) {
        // Полный список — в Core (сервис состояния + событие subtitles:
        // tracks_ready для панели, задача 3.7); журнал — путь добычи.
        postToCore({
          duopulse: "tracks",
          videoKey: video.videoKey,
          path: list.usedPath,
          base: list.base.map((b) => ({
            id: b.id,
            lang: b.lang,
            kind: b.kind,
            name: b.name,
            original: b.original,
            translatable: b.translatable,
          })),
          translations: list.translations.map((t) => ({ lang: t.lang, name: t.name })),
          // duopulse-228: статус добычи для панели («сессия без captions»
          // с исходом фолбэка ≠ «у видео нет субтитров»)
          note: list.note ?? "",
        });
      }
    });
  };

  /** Загрузка выбранного набора (id из tracksInfo()) в движок. Смена видео
   * во время загрузки — результат не применяется (дорожки прошлого видео);
   * файловая часть набора не трогается (смешивание, docs/01 F-06).
   * Fast-path задачи 3.7: тот же состав в другом порядке (панель ↑/↓) —
   * перестановка без повторной загрузки (tlang-запросы рейт-лимитятся).
   * Прогрессивное применение (duopulse-175): каждая готовая дорожка
   * показывается сразу — перевод с 429-ретраями (tlang-квота) не держит
   * показ уже загруженного оригинала; финальный состав — по концу загрузки. */
  let selectSeq = 0;

  /** duopulse-278: отказы загрузки пользовательского выбора (панель/меню duo,
   * Alt+D) должны быть видны пользователю — прежде набор молча не менялся
   * (квота tlang 429 держится ~45–60 мин — «перевод не переключается»).
   * Автовключения video-auto молчат: у них своя лестница повторов enableSubs
   * и повтор по play (duopulse-195), тостом не спамим. */
  const reportSelectFailures = (via: string, failures: readonly { id: string; reason: string }[]): void => {
    if (via === "video-auto" || failures.length === 0) return;
    subsToast.flash(formatSelectFailures(failures), currentVideo?.el ?? null);
  };

  /** Загрузка выбранных дорожек плеер-фрейма (duopulse-199): .vtt грузит
   * агент фрейма (CDN подписывает ссылки под origin плеера — топу CORS
   * запрещён), разбор тел — канонический парсер Core тем же путём, что у
   * YouTube; прогрессивное применение — каждая готовая дорожка сразу в
   * показ, финальный состав — в порядке выбора. */
  const selectEmbedTracks = async (
    ids: string[],
    via: string,
  ): Promise<{ loaded: number; failures: { id: string; reason: string }[]; unknown: string[] }> => {
    // duopulse-232: перевод может идти голым кодом языка (панель/дефолт —
    // контракт tlang): резолвим в дорожку плеера этого языка.
    const { wanted, unknown } = resolveEmbedIds(embedTracks, ids);
    const failures = unknown.map((id) => ({ id, reason: "неизвестный id дорожки" }));
    if (wanted.length === 0) {
      reportSelectFailures(via, failures);
      return { loaded: 0, failures, unknown };
    }
    const keyAtStart = currentVideo?.videoKey ?? null;
    // Уточнение длительности (isRefinedVideoKey) — то же видео: загрузка,
    // начатая по короткому ключу, применяется и к уточнённому.
    const sameVideo = (): boolean => {
      const k = currentVideo?.videoKey ?? null;
      return k === keyAtStart || (k !== null && keyAtStart !== null && isRefinedVideoKey(keyAtStart, k));
    };
    const loadSeq = ++selectSeq; // параллельный selectTracks гасит прогресс прошлого
    // Роль дорожки (duopulse-232): оригинал — сигнал плеера или та же
    // en-предпочтение, что выбирает дефолт-набор (duopulse-184) — правило
    // показа «перевод сверху, оригинал снизу» (duopulse-206) работает и для
    // пары дорожек плеера без сигнала языка аудио (cinemar).
    const originalCandidate =
      embedTracks.find((t) => t.original) ??
      embedTracks.find((t) => embedBaseLang(t.lang) === "en") ??
      embedTracks[0];
    const out: Track[] = [];
    for (const info of wanted) {
      try {
        // duopulse-276: кино-фрейм — .vtt грузит агент фрейма (CDN подписан
        // под origin плеера, топу CORS запрещён); PlayerJS в топ-документе —
        // прямой fetch (voidboost отдаёт ACAO:*); разбор — канонический
        // парсер Core тем же путём.
        const cues = currentVideo?.frameProxy
          ? await embedHost.loadTrack(info.url, (payload) => parser.parse(payload))
          : await fetch(info.url, { signal: AbortSignal.timeout(15000) }).then(async (r) => {
              if (!r.ok) throw new Error(`HTTP ${r.status}`);
              return (await parser.parse(await r.text())).cues;
            });
        if (!sameVideo() || loadSeq !== selectSeq) {
          return { loaded: 0, failures, unknown };
        }
        const track: Track = {
          id: info.id,
          source: "embed",
          lang: info.lang,
          role: info === originalCandidate ? "original" : "translation",
          cues,
          name: info.name,
        };
        out.push(track);
        platformTracks = [...platformTracks.filter((t) => t.id !== track.id), track];
        applySet(via);
      } catch (err) {
        failures.push({ id: info.id, reason: (err as Error)?.message ?? String(err) });
      }
    }
    if (!sameVideo() || loadSeq !== selectSeq) {
      return { loaded: 0, failures, unknown };
    }
    platformTracks = out;
    applySet(via);
    // duopulse-196: автоматические включения (video-auto/Alt+D) на дорожках
    // плеер-фрейма поднимают и перевод облаком; явный выбор состава панелью
    // («Оригинал» и пр.) — не трогаем, пользователь собрал набор сам.
    if (via === "video-auto" || via === "alt-d") maybeAutoTranslateEmbedTrack();
    reportSelectFailures(via, failures);
    return { loaded: out.length, failures, unknown };
  };

  const selectTracks = async (
    ids: string[],
    via = "select",
  ): Promise<{ loaded: number; failures: { id: string; reason: string }[]; unknown: string[] }> => {
    const unique = [...new Set(ids)];
    // Дорожки плеер-фрейма (duopulse-199): свой загрузчик; смешанных наборов
    // с yt не бывает (один источник на видео), файловая часть — как обычно.
    if (unique.some((id) => id.startsWith("embed:"))) return selectEmbedTracks(unique, via);
    if (sameMembers(platformTracks.map((t) => t.id), unique)) {
      const byId = new Map(platformTracks.map((t) => [t.id, t]));
      platformTracks = unique
        .map((id) => byId.get(id))
        .filter((t): t is Track => t !== undefined);
      applySet(via);
      return { loaded: platformTracks.length, failures: [], unknown: [] };
    }
    const resolved = adapter.resolveIds(unique);
    const failures = resolved.unknown.map((id) => ({ id, reason: "неизвестный id дорожки" }));
    if (resolved.refs.length === 0) {
      reportSelectFailures(via, failures);
      return { loaded: 0, failures, unknown: resolved.unknown };
    }
    const keyAtStart = currentVideo?.videoKey ?? null;
    const loadSeq = ++selectSeq; // параллельный selectTracks гасит прогресс прошлого
    const loaded = await adapter.loadTracks(resolved.refs, {
      parser,
      onTrack: (track) => {
        if (currentVideo?.videoKey !== keyAtStart || loadSeq !== selectSeq) return;
        platformTracks = [...platformTracks.filter((t) => t.id !== track.id), track];
        applySet(via);
      },
    });
    if (currentVideo?.videoKey !== keyAtStart || loadSeq !== selectSeq) {
      return { loaded: 0, failures, unknown: resolved.unknown };
    }
    platformTracks = loaded.tracks;
    applySet(via);
    for (const f of loaded.failures) failures.push({ id: f.ref.id, reason: f.reason });
    reportSelectFailures(via, failures);
    return { loaded: loaded.tracks.length, failures, unknown: resolved.unknown };
  };

  /** Дорожки плеер-фрейма текущего видео (пусто — видео не из фрейма или
   * плеер дорожек не отдал). Обновляется EmbedHost до onVideoDetected. */
  let embedTracks: EmbedTrackInfo[] = [];
  /** duopulse-230: агент фрейма видел ответ playlist/load без дорожек —
   * «этот дубляж плеера идёт без субтитров» (дорожки есть у других). */
  let embedNoSubs = false;
  /** Сигнатура последнего анонса embed-дорожек в Core (дедуп повторных
   * onVideo одного ключа: уточнение длительности/пере-анонс агента). */
  let embedAnnounced = "";

  /** Список embed-дорожек в каркасе AdapterTrackList — потребление то же,
   * что у YouTube (дефолт-набор Alt+D, панель). duopulse-232: переводы —
   * ДОРОЖКИ САМОГО ПЛЕЕРА другими языками (embedTranslationsOf, голый код —
   * контракт tlang): панель предлагает дуо «Eng + Рус» без облака, дефолт
   * video-auto собирает две строки сразу; облачный перевод остаётся для
   * соло-дорожек (duopulse-196) и ручного выбора.
   * duopulse-230: дубляж без дорожек даёт ПУСТОЙ список с note — панель
   * объяснит, что субтитры есть у других дубляжей плеера. */
  const embedAdapterList = (usedPath: "embed-frame" | "playerjs-site" = "embed-frame"): AdapterTrackList | null =>
    embedTracks.length === 0 && !embedNoSubs
      ? null
      : ({
          adapter: "embed",
          version: "embed-1",
          usedPath,
          base: embedTracks.map((t) => ({
            id: t.id,
            lang: t.lang,
            kind: "manual" as const,
            name: t.name,
            vssId: "",
            translatable: true,
            original: t.original,
          })),
          translations: embedTranslationsOf(embedTracks),
          warnings: [],
          note: embedTracks.length === 0
            ? "У этого дубляжа плеера нет субтитров — попробуйте другой дубляж в списке плеера"
            : undefined,
        });

  /** Полный список дорожек — в Core (тот же контракт, что у YouTube-ветки). */
  const postTracksToCore = (videoKey: string, list: AdapterTrackList): void => {
    postToCore({
      duopulse: "tracks",
      videoKey,
      path: list.usedPath,
      base: list.base.map((b) => ({
        id: b.id,
        lang: b.lang,
        kind: b.kind,
        name: b.name,
        original: b.original,
        translatable: b.translatable,
      })),
      // duopulse-232: переводы-дорожки плеера доходят и до панели (селект
      // «Перевод»/пресет «Дуо»), не только до дефолт-набора в content-слое.
      translations: list.translations.map((t) => ({ lang: t.lang, name: t.name })),
      // duopulse-230: note и эмбед-пути («дубляж без субтитров»), контракт
      // тот же, что у YouTube-фолбэка (duopulse-228)
      note: list.note ?? "",
    });
  };

  let lastAppliedVideoKey: string | null = null;
  /** Единая точка «видео найдено/сменено» (DOM-детектор и EmbedHost
   * плеер-фрейма, duopulse-199): восстановление набора по памяти, привязка
   * часов движка (элемент или прокси фрейма), список дорожек в Core. */
  const onVideoDetected = (video: ContentVideo): void => {
    // Детектор уточняет ключ того же объекта (loadedmetadata/SPA) и
    // переэмитит его — сравнение currentVideo.videoKey с video.videoKey
    // здесь всегда «равно» (одна ссылка), поэтому помним ключ последней
    // обработки сами: смена ключа = смена видео (docs/03 §6).
    const prevKey = currentVideo?.videoKey ?? null;
    const changed = currentVideo?.el !== video.el || lastAppliedVideoKey !== video.videoKey;
    lastAppliedVideoKey = video.videoKey;
    currentVideo = video;
    if (changed) {
      // duopulse-276: дорожки PlayerJS/CDN-плеера hdrezka-семьи в ТОП-
      // документе (mentalist-hdrezka.net): инлайн-конфиг страницы несёт
      // подписанные .vtt («subtitle":"[Русский]…,[English]…" + subtitle_lns).
      // Видео — обычный <video> без фрейма: список живёт в embedTracks (тот
      // же контракт панели/дефолта, что у кино-фреймов), но грузит .vtt сам
      // топ прямым fetch. Фрейм-видео не трогаем — embedTracks ведёт EmbedHost.
      const siteTracks =
        video.frameProxy === undefined && !adapter.matches(video.url)
          ? parsePlayerjsSubtitles(document)
          : [];
      if (video.frameProxy === undefined) {
        embedTracks = siteTracks;
        embedNoSubs = false;
        embedAnnounced = "";
      }
      // duopulse-199: уточнение длительности меняет ключ того же видео
      // («…movie/90039» → «…movie/90039:8701»). У плеер-фреймов дорожки
      // выбирают сразу — набор, применённый по короткому ключу, переносим
      // на уточнённый, иначе смена ключа раздевала показ (гонка duopulse-180
      // с всегда открытым окном).
      if (prevKey !== null && isRefinedVideoKey(prevKey, video.videoKey)) {
        const m = setMemory.get(prevKey);
        if (m) {
          setMemory.delete(prevKey);
          setMemory.set(video.videoKey, m);
        }
      }
      // Набор привязан к videoKey (docs/03 §6). Новый <video> с тем же
      // ключом (смена качества у плееров, пересоздающих элемент; ключ
      // уточняется по loadedmetadata) — применяем запомненный набор без
      // перезагрузки (3.5); чужой ключ — чистим показ, набор-память живёт
      // для возврата к тому же видео. Детект до loadedmetadata приходит с
      // ключом без длительности — память по уточнённому ключу не стёрта,
      // уточнённый детект следом её поднимет.
      // ?? null обязателен: Map.get от отсутствующего ключа — undefined, и
      // проверка mem === null ниже (ветка video-auto duopulse-128) оставалась
      // мёртвой — новые видео не включались сами (duopulse-180).
      const mem = setMemory.get(video.videoKey) ?? null;
      platformTracks = mem ? mem.platform : [];
      asrTracks = mem ? mem.asr : [];
      translateTracks = mem ? mem.translate : [];
      fileTracks = mem ? mem.files : [];
      fileSourcedCloudIds = new Set(mem ? mem.fileCloudIds : []);
      embedSourcedCloudIds = new Set(); // метка автоперевода фрейма — в этом документе
      // Список дорожек принадлежит прошлому видео — сброс до свежего
      // (придёт с onYouTubeVideo/embed-анонсом; дефолт-набор Alt+D не
      // соберётся по чужому).
      trackList = null;
      pendingEnable = null; // ждущее включение — тоже прошлого видео
      // Запомненное видео восстанавливает и набор, и состояние показа
      // («последний набор», docs/03 §8 п.2). Новое видео без набора —
      // показ честно выключен (duopulse-066): флаг не поднимаем «впустую»
      // (иначе кнопка duo выглядит включённой без оверлея, а первый Alt+D
      // приходилось тратить на «выключение»); Alt+D соберёт дефолт
      // «оригинал + ru» с первого нажатия. Переходный детект (ключ ещё
      // без длительности) в память промахивается — уточнённый детект
      // следом восстановит показ запомненного видео.
      enabled = mem ? mem.enabled : false;
      if (
        mem === null &&
        // duopulse-276: embedTracks теперь и у ТОП-видео (конфиг PlayerJS
        // hdrezka) — ветка video-auto собирает дефолт-дуо и для них.
        (adapter.matches(video.url) || embedTracks.length > 0)
      ) {
        // duopulse-203 (пожелание хозяина, поверх duopulse-128): показ
        // субтитров включён ПО УМОЛЧАНИЮ на каждом новом видео — память
        // lastEnabled больше не решает (в профиле она могла стать false
        // мимоходом, и радио-миксы жили без субтитров вовсе). Выключение
        // действует на текущее видео (набор-память), новые стартуют с дуо.
        // Кино-фреймы (duopulse-199) — тот же паттерн: дорожки плеера
        // приходят вместе с видео, ждущее включение гасится ниже сразу.
        enabled = true;
        pendingEnable = "video-auto";
      }
      applyTracks(enabled ? lastSetTracks() : []);
      engine.attach(video.frameProxy ?? video.el);
      reportSetState("video");
    }
    if (video.frameProxy) {
      // Плеер-фрейм (duopulse-199): дорожки пришли вместе с видео — список
      // в Core тем же контрактом; повторные анонсы того же ключа (уточнение
      // длительности/поздние <track>) дедуплицируются сигнатурой; noSubs в
      // сигнатуре различает «дубляж сменился на без-субтитровый» (230).
      trackList = embedAdapterList();
      const sig = `${video.videoKey}#${embedTracks.length}#${embedNoSubs ? 1 : 0}`;
      if (sig !== embedAnnounced) {
        embedAnnounced = sig;
        reportDetected(video, (trackList?.base.length ?? 0) > 0);
        if (trackList) postTracksToCore(video.videoKey, trackList);
        // Дорожки пришли ПОЗЖЕ детекта видео (duopulse-225: cinemar отдаёт
        // список только у части дубляжей — смена дубляжа приносит ответ
        // playlist/load): у видео без пользовательского набора показ
        // поднимается сам, как у нового видео (duopulse-203). Пользователь
        // уже выключал/собирал набор — setMemory не пуст, не навязываемся.
        if (
          (trackList?.base.length ?? 0) > 0 &&
          !enabled &&
          !hasSetTracks() &&
          pendingEnable === null &&
          setMemory.get(video.videoKey) === undefined
        ) {
          enableSubs("video-auto");
        }
      }
      // Ждущее включение (video-auto/Alt+D до списка — паттерн duopulse-079).
      if (pendingEnable !== null && !hasSetTracks()) {
        const via = pendingEnable;
        pendingEnable = null;
        enableSubs(via); // trackList уже на месте — повторного подвешивания нет
      }
    } else if (changed) {
      if (adapter.matches(video.url)) onYouTubeVideo(video);
      else if (embedTracks.length > 0) {
        // duopulse-276: конфиг PlayerJS в топ-документе — список дорожек тем
        // же контрактом, что у кино-фреймов (embedAdapterList); ждущее
        // включение video-auto гасится здесь же (паттерн duopulse-079).
        trackList = embedAdapterList("playerjs-site");
        reportDetected(video, (trackList?.base.length ?? 0) > 0);
        if (trackList) postTracksToCore(video.videoKey, trackList);
        if (pendingEnable !== null && !hasSetTracks()) {
          const via = pendingEnable;
          pendingEnable = null;
          enableSubs(via);
        }
      } else {
        trackList = null;
        reportDetected(video, false);
      }
    }
  };

  /** Видео ушло (DOM-детектор или плеер-фрейм закрылся). */
  const onVideoGone = (): void => {
    currentVideo = null;
    engine.detach(); // плашка гасится (rows = [])
    blanker.restore(); // нативный показ платформы возвращается (docs/03 §2)
    hud.hide();
    reportSetState("lost"); // панель/кнопка «duo»: видео ушло (videoKey null)
  };

  const detector = new VideoDetector({
    onVideo: onVideoDetected,
    onVideoLost: onVideoGone,
  });

  // Плеер-фреймы кино-сайтов (duopulse-199): приём сообщений агентов —
  // видео с дорожками (парсер конфига плеера во фрейме), часы, ответы на
  // загрузку .vtt и ручные файлы, брошенные над областью плеера.
  const embedHost = new EmbedHost({
    onVideo(frame): void {
      embedTracks = frame.tracks;
      embedNoSubs = frame.noSubs;
      onVideoDetected({
        el: frame.el,
        videoKey: frame.videoKey,
        url: frame.url,
        frameProxy: frame.proxy,
      });
    },
    onGone(videoKey): void {
      embedTracks = [];
      embedNoSubs = false;
      embedAnnounced = "";
      if (currentVideo?.videoKey === videoKey) onVideoGone();
    },
    onFile(name, text): void {
      // Дроп над фреймом: агент прочитал файл — дальше путь общего дропа
      // (разбор Core-парсером, файловая часть набора, автоперевод 177).
      void buildFileTracks([{ name, text: () => Promise.resolve(text) }], { parser }).then((result) => {
        if (result.tracks.length === 0) return; // нераспознанный файл — мимо
        replaceFileTracks(result.tracks, "drop");
        postToCore({
          duopulse: "file-tracks",
          videoKey: currentVideo?.videoKey ?? "",
          applied: result.tracks.length,
          failures: result.failures.length,
          via: "drop",
        });
      });
    },
  });
  embedHost.start();

  // Тест-хуки e2e-стенда (задача 3.2): тест-страница/CDP задаёт дорожку и сдвиг
  // напрямую — сервис-обвязка Core subtitles.* появится в задачах 3.5–3.7.
  // __DUOPULSE_TEST_TRACK__ — дорожка, массив дорожек (набор 3.4) или {clear:true};
  // до 3.6 хук задавал весь набор, теперь — платформенную часть (файловые
  // дорожки дропа живут своей частью — смешивание проверяется стендом 3.6).
  document.addEventListener("duopulse-test-track", () => {
    const payload = (window as unknown as Record<string, unknown>).__DUOPULSE_TEST_TRACK__;
    if (payload === null || typeof payload !== "object") return;
    if ("clear" in payload && (payload as { clear: unknown }).clear === true) {
      platformTracks = [];
      asrTracks = [];
      translateTracks = [];
      fileTracks = [];
      fileSourcedCloudIds = new Set();
      applySet("test");
      return;
    }
    if (Array.isArray(payload) || Array.isArray((payload as { cues?: unknown }).cues)) {
      const tracks = (Array.isArray(payload) ? payload : [payload]) as Track[];
      if (tracks.every((t) => Array.isArray(t.cues))) {
        platformTracks = tracks;
        applySet("test");
      }
    }
  });
  document.addEventListener("duopulse-test-offset", (e) => {
    const detail = (e as CustomEvent<{ offsetMs?: number }>).detail;
    if (detail && typeof detail.offsetMs === "number") setOffset(detail.offsetMs);
  });
  // Команда Core subtitles.set_offset (задача 3.5): bridge-хендлер исполняет
  // этот диспатч в активной вкладке (eval) — применение без перезагрузки
  // дорожек, кламп ±10 с в движке.
  document.addEventListener("duopulse-set-offset", (e) => {
    const detail = (e as CustomEvent<{ offsetMs?: number }>).detail;
    if (detail && typeof detail.offsetMs === "number") setOffset(detail.offsetMs);
  });

  // Горячие клавиши сдвига (задача 3.5, docs/03 §8): Alt+[ — раньше,
  // Alt+] — позже, шаг 100 мс (docs/03 §4). Действуют при активном наборе
  // субтитров; странице событие не отдаём. e.code — независимо от раскладки.
  document.addEventListener(
    "keydown",
    (e) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.code !== "BracketLeft" && e.code !== "BracketRight") return;
      if (engine.state().trackCount === 0) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      stepOffsetBy(e.code === "BracketRight" ? 1 : -1);
    },
    true,
  );
  // Alt+D — включить/выключить субтитры (задача 3.7, docs/03 §8 п.2):
  // выключить, помня последний набор; включить — восстановить его, на пустом
  // наборе собрать дефолт «оригинал + предпочитаемый перевод» (сценарий
  // docs/01 §5.1). Клавишу поглощаем, странице не отдаём; e.code KeyD —
  // независимо от раскладки.
  document.addEventListener(
    "keydown",
    (e) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.code !== "KeyD") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      toggleSubs("alt-d");
    },
    true,
  );

  // Повторная попытка дуо по факту воспроизведения (duopulse-195): транспорт
  // дорожек больше не запускает видео сам — если включение (video-auto/Alt+D)
  // пришлось на паузу и набор не собрался, старт воспроизведения поднимает
  // дефолт-набор заново: YouTube грузит CC лениво у играющего плеера, теперь
  // он играет. Работаем только при живом намерении документа (duoWanted —
  // Alt+D/панель/video-auto), пустом наборе и ждущем включении без списка.
  document.addEventListener(
    "play",
    () => {
      if (!currentVideo || enabled || hasSetTracks() || pendingEnable !== null) return;
      if (!duoWanted) return;
      // duopulse-276: embedTracks и у топ-видео (конфиг PlayerJS hdrezka)
      // — ретрай дефолт-дуо по старту воспроизведения им законен.
      if (!(adapter.matches(currentVideo.url) || embedTracks.length > 0))
        return;
      enableSubs("video-auto");
    },
    true,
  );
  // Стиль плашки: тест-хук 3.4 и панель 3.7 (subtitles.set_style → Core eval).
  document.addEventListener("duopulse-test-style", (e) => {
    const detail = (e as CustomEvent<Partial<SubtitleStyle>>).detail;
    if (detail && typeof detail === "object") overlay.setStyle(detail);
  });
  document.addEventListener("duopulse-set-style", (e) => {
    const detail = (e as CustomEvent<{ style?: Partial<SubtitleStyle> }>).detail;
    if (detail && detail.style && typeof detail.style === "object") overlay.setStyle(detail.style);
  });

  // Переключение показа (панель 3.7: subtitles.set_enabled/toggle → Core eval;
  // без detail — «переключить», путь Alt+D из хрома — там свой keydown).
  // Явный запрос идёт через setSubsEnabled: «вкл» на пустом наборе собирает
  // дефолт даже при поднятом флаге (duopulse-066).
  document.addEventListener("duopulse-toggle", (e) => {
    const detail = (e as CustomEvent<{ enabled?: unknown; via?: unknown }>).detail;
    if (detail && typeof detail.enabled === "boolean") {
      setSubsEnabled(detail.enabled, typeof detail.via === "string" ? detail.via : "panel");
    } else {
      toggleSubs("alt-d");
    }
  });

  // Снять дорожку из набора (панель 3.7: subtitles.remove_track → Core eval):
  // файловую, облачный перевод или платформенную — остальные без перезагрузки.
  // Снятие автоперевода файловой дорожки — отказ за это видео (duopulse-177:
  // не навязываемся повторным дропом того же файла).
  document.addEventListener("duopulse-remove-track", (e) => {
    const id = (e as CustomEvent<{ id?: unknown }>).detail?.id;
    if (typeof id !== "string" || !id) return;
    if (id.startsWith("file:")) {
      fileTracks = fileTracks.filter((t) => t.id !== id);
      applySet("remove");
    } else if (id.startsWith("cloud:")) {
      if (fileSourcedCloudIds.has(id) && currentVideo) {
        declinedAutoTranslate.add(currentVideo.videoKey);
        fileSourcedCloudIds.delete(id);
      }
      // Автоперевод фрейма (duopulse-196): снятие поднятой им строки —
      // отказ за это видео (тот же паттерн, что у файлов 177).
      if (embedSourcedCloudIds.has(id) && currentVideo) {
        declinedAutoTranslate.add(currentVideo.videoKey);
        embedSourcedCloudIds.delete(id);
      }
      translateTracks = translateTracks.filter((t) => t.id !== id);
      applySet("remove");
    } else if (id.startsWith("asr:")) {
      asrTracks = asrTracks.filter((t) => t.id !== id);
      applySet("remove");
    } else {
      platformTracks = platformTracks.filter((t) => t.id !== id);
      applySet("remove");
    }
  });

  // Облачный перевод дорожки (задача 4.2: панель → subtitles.translate_track
  // → Core eval). Cues — здесь, конвейер — в Core (кэш → пачки → провайдер →
  // кэш); ответ придёт событием duopulse-translate-track (content/adapters/
  // cloud.ts). Общий путь — startTrackTranslation (карточка duopulse-177:
  // файловая дорожка — полноценный источник, с кэш-хешем контента).
  document.addEventListener("duopulse-translate-request", (e) => {
    const detail = (e as CustomEvent<{ trackId?: unknown; targetLang?: unknown }>).detail;
    const targetLang = typeof detail?.targetLang === "string" ? detail.targetLang.trim() : "";
    if (!targetLang) return;
    const trackId = typeof detail.trackId === "string" ? detail.trackId : "";
    const source =
      [...platformTracks, ...fileTracks].find((t) => t.id === trackId) ??
      platformTracks.find((t) => t.role === "original") ??
      platformTracks[0] ??
      fileTracks[0] ??
      null;
    if (!source || source.cues.length === 0) return; // устаревший снапшот — Core валидировал состав
    startTrackTranslation(source, targetLang, source.source === "file");
  });

  // Распознать речь видео (карточка duopulse-060: панель → subtitles.asr_start
  // → Core eval). URL аудио — из контекста страницы: адаптер платформы
  // (player-ответ YouTube), иначе src «голого» <video> (http(s), не blob —
  // MSE-плееры вне YouTube в v1 не поддержаны). Конвейер — в Core
  // (content/adapters/asr.ts); ответ — событием duopulse-asr-track.
  document.addEventListener("duopulse-asr-request", () => {
    if (!currentVideo) return;
    const platform = adapter.audioSource();
    const el = currentVideo.el as HTMLVideoElement;
    const naked = [el.currentSrc, el.src].find(
      (s) => typeof s === "string" && /^https?:/i.test(s),
    );
    const source = platform ?? (naked ? { url: naked, lang: "" } : null);
    if (!source) {
      postToCore({ duopulse: "asr-begin", reqId: 0, videoKey: currentVideo.videoKey, url: "", lang: "" });
      return; // Core ответит внятной ошибкой «аудио недоступно»
    }
    const videoKeyAtRequest = currentVideo.videoKey;
    void requestAsrTrack(document, { post: postToCore }, {
      videoKey: videoKeyAtRequest,
      url: source.url,
      lang: source.lang,
    }).then((reply) => {
      if (!reply.ok) return;
      const lang = typeof reply.lang === "string" && reply.lang ? reply.lang : "auto";
      const track = asrTrackFrom(lang, typeof reply.engine === "string" ? reply.engine : "", reply.cues ?? []);
      if (!track) return;
      if (currentVideo?.videoKey !== videoKeyAtRequest) return; // видео сменилось
      asrTracks = [...asrTracks.filter((t) => t.id !== track.id), track];
      applySet("asr");
    });
  });

  // Выбор дорожек YouTube-адаптера (панель 3.7 / e2e): событие или окно ниже.
  document.addEventListener("duopulse-select-tracks", (e) => {
    const detail = (e as CustomEvent<{ ids?: string[] }>).detail;
    if (Array.isArray(detail?.ids)) void selectTracks(detail.ids);
  });

  // Выгрузка дорожки в файл (карточка duopulse-118): панель загрузки → Core
  // eval'ит duopulse-download-subs {reqId, trackId}; дорожка грузится тем же
  // адаптером (набор показа не трогается), cues — WebMessage'ом в Core,
  // который пишет .srt в каталог загрузок.
  installSubsDownload(
    document,
    { post: postToCore },
    {
      adapter,
      getTrackList: () => trackList,
      parser,
      title: () => document.title,
      // вшивание в видео (duopulse-289): снимок ЖИВОГО набора плашки
      getDuoTracks: () => engine.displayTracks(),
      getOffsetMs: () => engine.getOffset(),
      // duopulse-316: вид вшитых субтитров — как при просмотре
      getStyle: () => overlay.styleInfo(),
      // duopulse-327: кегль живой плашки относительно кадра и пропорции видео
      getPlateMetrics: () => overlay.metrics(),
    },
  );

  // Панельный путь задачи 3.6: Core прочитал файл с диска (subtitles.load_file)
  // и доставил cue этим событием (eval активной вкладки — паттерн
  // subtitles.set_offset). Дорожка строится тем же fileTrackFrom, что и после
  // drop; дроп/панель замещают файловую часть набора целиком (replaceFileTracks
  // — карточка duopulse-177: снимает файловый cloud-перевод, решает автоперевод).
  document.addEventListener("duopulse-file-track", (e) => {
    const detail = (e as CustomEvent<{ name?: unknown; cues?: unknown; topStarts?: unknown }>).detail;
    if (!detail || typeof detail !== "object" || !Array.isArray(detail.cues)) return;
    const cues: Cue[] = [];
    for (const c of detail.cues) {
      if (!c || typeof c !== "object") continue;
      const cue = c as Record<string, unknown>;
      if (typeof cue["startMs"] !== "number" || typeof cue["endMs"] !== "number") continue;
      cues.push({ startMs: cue["startMs"], endMs: cue["endMs"], text: String(cue["text"] ?? "") });
    }
    if (cues.length === 0) return;
    // Верхние реплики .ass (duopulse-178): Core прикладывает список startMs.
    const topStarts = Array.isArray(detail.topStarts)
      ? detail.topStarts.filter((n): n is number => typeof n === "number")
      : undefined;
    const name = typeof detail.name === "string" && detail.name ? detail.name : "субтитры.srt";
    replaceFileTracks([fileTrackFrom(name, langOfFileName(name), cues, undefined, topStarts)], "load_file");
    postToCore({
      duopulse: "file-tracks",
      videoKey: currentVideo?.videoKey ?? "",
      applied: 1,
      via: "load_file",
    });
  });

  // Drag&drop ручных файлов (задача 3.6): приём на window (capture), поглощение
  // только своих дропов; разбор тел — в Core (WebMessage parse-subtitles).
  const dropzone = new FileDropZone({
    win: window,
    doc: document,
    parser,
    hasVideo: () => currentVideo !== null,
    onApply(result: FileLoadResult): void {
      replaceFileTracks(result.tracks, "drop");
      postToCore({
        duopulse: "file-tracks",
        videoKey: currentVideo?.videoKey ?? "",
        applied: result.tracks.length,
        failures: result.failures.length,
        via: "drop",
      });
    },
  });
  dropzone.start();

  detector.start();

  // Диагностика стендов: состояние content-слоя в контексте страницы.
  (window as unknown as Record<string, unknown>).__duopulseContent = {
    state(): {
      videoKey: string | null;
      canTracks: boolean;
      enabled: boolean;
      engine: ReturnType<typeof engine.state>;
      overlayVisible: boolean;
      style: SubtitleStyle;
      nativeBlanked: boolean;
      offsetHudVisible: boolean;
      dropHintVisible: boolean;
      asrTracks: { id: string; lang: string; cues: number }[];
      translateTracks: { id: string; lang: string; cues: number }[];
      fileTracks: { id: string; lang: string; cues: number; topStarts?: number[] }[];
      setMemory: { key: string; enabled: boolean; tracks: number }[];
      embed: ReturnType<EmbedHost["state"]>;
      cloud: ReturnType<typeof cloudTranslateStatus>;
      asr: ReturnType<typeof asrStatus>;
      translateSelection: ReturnType<typeof selectionTranslate.state>;
      pageTranslate: ReturnType<typeof pageTranslate.state>;
      webapp: ReturnType<typeof webappMeta.state>;
      passwords: ReturnType<typeof passwordFill.state>;
    } {
      return {
        videoKey: currentVideo?.videoKey ?? null,
        canTracks: (trackList?.base.length ?? 0) > 0,
        enabled,
        engine: engine.state(),
        overlayVisible: overlay.visible,
        style: overlay.styleInfo(),
        nativeBlanked: blanker.blanked,
        offsetHudVisible: hud.visible,
        dropHintVisible: dropzone.hintVisible(),
        asrTracks: asrTracks.map((t) => ({ id: t.id, lang: t.lang, cues: t.cues.length })),
        translateTracks: translateTracks.map((t) => ({ id: t.id, lang: t.lang, cues: t.cues.length })),
        fileTracks: fileTracks.map((t) => ({ id: t.id, lang: t.lang, cues: t.cues.length, topStarts: t.topStarts })),
        setMemory: [...setMemory.entries()].map(([key, m]) => ({
          key,
          enabled: m.enabled,
          tracks: m.platform.length + m.asr.length + m.translate.length + m.files.length,
        })),
        embed: embedHost.state(),
        cloud: cloudTranslateStatus(),
        asr: asrStatus(),
        translateSelection: selectionTranslate.state(),
        pageTranslate: pageTranslate.state(),
        webapp: webappMeta.state(),
        passwords: passwordFill.state(),
      };
    },
    /** Список дорожек текущего видео (null — ещё не получен/не YouTube). */
    tracksInfo(): {
      path: string;
      version: string;
      base: { id: string; lang: string; kind: string; name: string; original: boolean; translatable: boolean }[];
      translationsCount: number;
      warnings: string[];
    } | null {
      if (!trackList) return null;
      return {
        path: trackList.usedPath,
        version: trackList.version,
        base: trackList.base.map((b) => ({
          id: b.id,
          lang: b.lang,
          kind: b.kind,
          name: b.name,
          original: b.original,
          translatable: b.translatable,
        })),
        translationsCount: trackList.translations.length,
        warnings: trackList.warnings.slice(),
      };
    },
    selectTracks,
    /** Переключить показ (диагностика/e2e пути панели). */
    setEnabled(on: boolean): void {
      setSubsEnabled(on, "test");
    },
    /** Убрать файловые дорожки набора (панель/e2e): платформенные остаются. */
    clearFiles(): void {
      fileTracks = [];
      fileSourcedCloudIds = new Set();
      applySet("clear");
    },
    /** Применить файловые дорожки как после дропа (диагностика стенда 3.6):
     * чтение+разбор — тем же путём, что и реальный drop. */
    async addFiles(files: readonly { name: string; text: () => Promise<string> }[]): Promise<FileLoadResult> {
      const result = await buildFileTracks(files, { parser });
      replaceFileTracks(result.tracks, "test");
      return result;
    },
  };
})();

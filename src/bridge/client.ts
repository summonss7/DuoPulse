// Типизированный IPC-клиент bridge (задача 1.1, docs/05 §2).
// Единственный способ UI-слоя звать Core: словарь контракта «домен.действие»
// здесь отображается на snake_case-хендлеры tauri (поле "handler" в
// bridge/contract.json). Типы параметров/результатов — генерённые
// (./gen/types.ts), соответствие клиент ↔ контракт проверяет vitest.
import { invoke } from "@tauri-apps/api/core";
import type {
  AdblockSetEnabledParams,
  AilaLoginParams,
  AilaStatusResult,
  AilaSyncResult,
  AuthChallengeView,
  AuthRespondParams,
  AdblockStatusResult,
  AppBuildInfoResult,
  AdblockUpdateListsParams,
  AsrClearCacheResult,
  AsrPrepareResult,
  AsrSetSettingsParams,
  AsrSettings,
  AsrTestResult,
  BookmarkGroupInfo,
  BridgeVersionResult,
  DownloadBeginParams,
  DownloadBeginResult,
  DownloadCancelParams,
  DownloadStatusResult,
  DocsChunkResult,
  DocsContextParams,
  DocsReadChunkParams,
  DocsWriteFileParams,
  DocsContextResult,
  DlPermAsked,
  DlPermResolveParams,
  FileDlDismissParams,
  FileDlForceParams,
  FileDlRevealParams,
  FileDlStatusResult,
  Nullable_DlPermAsked,
  HistoryBmbarReorderParams,
  HistoryBookmarkAddParams,
  HistoryBookmarkListParams,
  HistoryBookmarkListResult,
  HistoryBookmarkMoveParams,
  HistoryBookmarkRemoveParams,
  HistoryBookmarkUpdateParams,
  HistoryDeleteRangeParams,
  HistoryDeleteUrlsParams,
  HistoryFaviconParams,
  HistoryFaviconHintParams,
  HistoryFaviconResult,
  HistoryGroupAddParams,
  HistoryGroupListResult,
  HistoryGroupMoveParams,
  HistoryGroupRemoveParams,
  HistoryGroupRenameParams,
  HistoryGroupReorderParams,
  HistoryGroupSetSortParams,
  HistoryGroupToggleBookmarkParams,
  HistoryListParams,
  HistoryListResult,
  HistorySearchParams,
  HistorySearchResult,
  HistoryVisitParams,
  ImportOutcome,
  NavNavigateParams,
  NavResolveOmniboxParams,
  NewtabConfig,
  NewtabSetTilesParams,
  NavResolveOmniboxResult,
  PasswordAddParams,
  PasswordImportChromeParams,
  PasswordImportChromeResult,
  PasswordListParams,
  PasswordListResult,
  PasswordRevealParams,
  PasswordRevealResult,
  PasswordRemoveParams,
  PasswordSaveResult,
  PasswordUpdateParams,
  PasswordsCandidateView,
  PasswordsResolveParams,
  PerfRunListResult,
  PerfSaveRunParams,
  PerfSnapshotResult,
  ProfileCounts,
  ProxySettings,
  SettingsAll,
  SettingsExportParams,
  SettingsExportResult,
  SettingsGetParams,
  SettingsImportParams,
  SettingsPatch,
  SettingsSetParams,
  SubtitlesLoadFileParams,
  SubtitlesLoadFileResult,
  SubtitlesRemoveTrackParams,
  SubtitlesSetEnabledParams,
  SubtitlesSetOffsetParams,
  SubtitlesSetStyleParams,
  SubtitlesSetTracksParams,
  SubtitlesTranslateTrackParams,
  TabSubtitles,
  TabsActivateParams,
  TabsSetChromeHeightParams,
  TabsCloseParams,
  TabsListResult,
  TabsMoveParams,
  TabsOpenParams,
  TabsSleepParams,
  TabsWakeParams,
  TranslateSetSettingsParams,
  TranslateSettings,
  TranslateTestParams,
  TranslateTestResult,
  TranslateClearCacheResult,
  TranslatePageBeginParams,
  WebappsInstallParams,
  WebappsInstallResult,
  WebappsListResult,
  WebappsOpenEphemeralParams,
  WebappsOpenParams,
  WebappsRemoveParams,
  UpdaterCheckResult,
  UpdaterStatusResult,
  VpnAddRuleParams,
  VpnImportProfileParams,
  VpnProfileInfo,
  VpnRemoveProfileParams,
  VpnRemoveRuleParams,
  VpnRulesResult,
  VpnSetEnabledParams,
  VpnSetModeParams,
  VpnStatusResult,
  VpnUseProfileParams,
  ViewsourceGetParams,
  ViewsourceResult,
} from "./gen/types";

export const bridge = {
  bridge: {
    /** bridge.version: версия контракта живого приложения. */
    version: () => invoke<BridgeVersionResult>("bridge_version"),
  },
  tabs: {
    /** tabs.list: вкладки окна в порядке таб-бара. */
    list: () => invoke<TabsListResult>("tabs_list"),
    /** tabs.open: новая вкладка (без url — стартовая), становится активной. */
    open: (params: TabsOpenParams) => invoke<TabsListResult>("tabs_open", { params }),
    /** tabs.set_chrome_height: фактическая высота полосы хрома (#app) — под
     *  ней Core кладёт webview вкладок (строка закладок, duopulse-143). */
    setChromeHeight: (params: TabsSetChromeHeightParams) =>
      invoke<void>("tabs_set_chrome_height", { params }),
    /** tabs.close: закрыть вкладку; активной станет соседняя. */
    close: (params: TabsCloseParams) => invoke<TabsListResult>("tabs_close", { params }),
    /** tabs.reopen: вернуть последнюю закрытую (Ctrl+Shift+T). */
    reopen: () => invoke<TabsListResult>("tabs_reopen"),
    /** tabs.activate: сделать вкладку активной (клик по вкладке). */
    activate: (params: TabsActivateParams) => invoke<TabsListResult>("tabs_activate", { params }),
    /** tabs.move: переставить вкладку drag&drop'ом (карточка duopulse-205):
     *  beforeId — вкладка, перед которой поставить (null — в конец). */
    move: (params: TabsMoveParams) => invoke<TabsListResult>("tabs_move", { params }),
    /** tabs.sleep: усыпить вкладку (авто-усыпление простаивающих — Core). */
    sleep: (params: TabsSleepParams) => invoke<TabsListResult>("tabs_sleep", { params }),
    /** tabs.wake: разбудить вкладку (активация и так будит — диагностика). */
    wake: (params: TabsWakeParams) => invoke<TabsListResult>("tabs_wake", { params }),
  },
  nav: {
    /** nav.navigate: переход активной вкладки по URL. */
    navigate: (params: NavNavigateParams) => invoke<void>("nav_navigate", { params }),
    /** nav.resolve_omnibox: разобрать ввод адресной строки (URL vs поиск). */
    resolveOmnibox: (params: NavResolveOmniboxParams) =>
      invoke<NavResolveOmniboxResult>("nav_resolve_omnibox", { params }),
    /** nav.focus_page: вернуть фокус контенту активной вкладки (Esc из omnibox). */
    focusPage: () => invoke<void>("nav_focus_page"),
    goBack: () => invoke<void>("nav_go_back"),
    goForward: () => invoke<void>("nav_go_forward"),
    reload: () => invoke<void>("nav_reload"),
  },
  history: {
    /** history.search: подсказки omnibox — FTS-поиск по истории и закладкам. */
    search: (params: HistorySearchParams) => invoke<HistorySearchResult>("history_search", { params }),
    /** history.visit: записать посещение (Core пишет визиты и сам). */
    visit: (params: HistoryVisitParams) => invoke<void>("history_visit", { params }),
    /** history.list: история для страницы управления (агрегат по URL). */
    list: (params: HistoryListParams) => invoke<HistoryListResult>("history_list", { params }),
    /** history.delete_urls: удалить записи истории по адресам. */
    deleteUrls: (params: HistoryDeleteUrlsParams) => invoke<void>("history_delete_urls", { params }),
    /** history.delete_range: удалить историю за диапазон времени (unix-ms). */
    deleteRange: (params: HistoryDeleteRangeParams) => invoke<void>("history_delete_range", { params }),
    /** history.bookmark_add: добавить закладку (upsert по url); groupId —
     *  группа (null — «Избранное» по умолчанию), карточка duopulse-058. */
    bookmarkAdd: (params: HistoryBookmarkAddParams) => invoke<void>("history_bookmark_add", { params }),
    /** history.bookmark_remove: удалить закладку (идемпотентна). */
    bookmarkRemove: (params: HistoryBookmarkRemoveParams) => invoke<void>("history_bookmark_remove", { params }),
    /** history.bookmark_update: переименовать закладку. */
    bookmarkUpdate: (params: HistoryBookmarkUpdateParams) => invoke<void>("history_bookmark_update", { params }),
    /** history.bookmark_list: закладки (groupId: null — все, -1 — без группы,
     *  id — члены группы в её порядке сортировки; карточка duopulse-058). */
    bookmarkList: (params: HistoryBookmarkListParams) => invoke<HistoryBookmarkListResult>("history_bookmark_list", { params }),
    /** history.group_list (duopulse-058): группы избранного с числом закладок. */
    groupList: () => invoke<HistoryGroupListResult>("history_group_list"),
    /** history.group_add (duopulse-058): создать группу (имя уникально;
     *  duopulse-151: parentId — подгруппа этого родителя). */
    groupAdd: (params: HistoryGroupAddParams) => invoke<BookmarkGroupInfo>("history_group_add", { params }),
    /** history.group_move (duopulse-151): переложить группу в другого
     *  родителя (null — корень); глубина дерева ≤ 3, циклы — ошибка. */
    groupMove: (params: HistoryGroupMoveParams) => invoke<void>("history_group_move", { params }),
    /** history.group_rename (duopulse-058): переименовать группу. */
    groupRename: (params: HistoryGroupRenameParams) => invoke<void>("history_group_rename", { params }),
    /** history.group_remove (duopulse-058): удалить группу (закладки остаются;
     *  группа по умолчанию не удаляется). */
    groupRemove: (params: HistoryGroupRemoveParams) => invoke<void>("history_group_remove", { params }),
    /** history.group_set_sort (duopulse-058): сортировка группы —
     *  manual (drag&drop) | title | added. */
    groupSetSort: (params: HistoryGroupSetSortParams) => invoke<void>("history_group_set_sort", { params }),
    /** history.group_toggle_bookmark (duopulse-058): членство закладки в
     *  группе вкл/выкл (закладка может быть в нескольких группах или ни в одной). */
    groupToggleBookmark: (params: HistoryGroupToggleBookmarkParams) =>
      invoke<void>("history_group_toggle_bookmark", { params }),
    /** history.bookmark_move (duopulse-058): переставить закладку внутри
     *  группы (drag&drop; позиция 0 = верх). */
    bookmarkMove: (params: HistoryBookmarkMoveParams) => invoke<void>("history_bookmark_move", { params }),
    /** history.group_reorder (duopulse-147): переставить группу среди
     *  сестринских (beforeId — перед кем, null — в конец). */
    groupReorder: (params: HistoryGroupReorderParams) => invoke<void>("history_group_reorder", { params }),
    /** history.bmbar_reorder (duopulse-147): записать порядок чипов строки
     *  закладок (безгрупповые усыновляются «Избранным»). */
    bmbarReorder: (params: HistoryBmbarReorderParams) => invoke<void>("history_bmbar_reorder", { params }),
    /** history.favicon (duopulse-161): фавикон сайта — Core разбирает
     *  `<link rel=icon>` в HTML (фолбэки /favicon.ico, /apple-touch-icon.png)
     *  и отдаёт data-URL; кэш по хосту в профиле. */
    favicon: (params: HistoryFaviconParams) => invoke<HistoryFaviconResult>("history_favicon", { params }),
    /** history.favicon_hint (duopulse-311): web-оверлей мобильной ветки
     *  сообщил адрес `<link rel=icon>` живой страницы — Core сверяет кэш
     *  фавиконов хоста с источником: смена адреса иконки — запись и событие
     *  history:favicon_changed (значки обновляются сразу), тот же адрес
     *  старше 6 ч — условный GET (304 → только время записи). */
    faviconHint: (params: HistoryFaviconHintParams) => invoke<void>("history_favicon_hint", { params }),
  },
  passwords: {
    /** passwords.list (duopulse-107): записи менеджера паролей без самих
     *  паролей; фильтр по сайту/логину/названию. */
    list: (params: PasswordListParams) => invoke<PasswordListResult>("passwords_list", { params }),
    /** passwords.add (duopulse-107): сохранить логин (upsert по
     *  origin+username — повторное сохранение обновляет пароль). */
    add: (params: PasswordAddParams) => invoke<PasswordSaveResult>("passwords_add", { params }),
    /** passwords.update (duopulse-107): правка записи (переданные поля). */
    update: (params: PasswordUpdateParams) => invoke<void>("passwords_update", { params }),
    /** passwords.remove (duopulse-107): удалить запись (идемпотентна). */
    remove: (params: PasswordRemoveParams) => invoke<void>("passwords_remove", { params }),
    /** passwords.reveal (duopulse-107): расшифровать пароль записи. */
    reveal: (params: PasswordRevealParams) => invoke<PasswordRevealResult>("passwords_reveal", { params }),
    /** passwords.candidate (duopulse-108): ожидающий кандидат бара
     *  «Сохранить пароль?» — без пароля (null — бара нет). */
    candidate: () => invoke<PasswordsCandidateView | null>("passwords_candidate"),
    /** passwords.resolve_candidate (duopulse-108): решение по бару —
     *  save (upsert в хранилище) | never (denylist) | dismiss. */
    resolveCandidate: (params: PasswordsResolveParams) =>
      invoke<void>("passwords_resolve_candidate", { params }),
    /** passwords.import_chrome (duopulse-183): импорт логинов из Google
     *  Chrome (кнопка «Импорт из Chrome» на экране «Пароли»); существующие
     *  записи не перезаписываются — сводка в PasswordImportChromeResult. */
    importChrome: (params: PasswordImportChromeParams) =>
      invoke<PasswordImportChromeResult>("passwords_import_chrome", { params }),
  },
  auth: {
    /** auth.pending (duopulse-148): ожидающий запрос HTTP-авторизации сайта
     *  (401, роутер; панель auth при загрузке; null — запроса нет). */
    pending: () => invoke<AuthChallengeView | null>("auth_pending"),
    /** auth.respond (duopulse-148): решение диалога авторизации — креды
     *  уходят в WebView2 (страница грузится), null — отмена (навигация
     *  падает на страницу ошибки «сервер требует авторизацию»). */
    respond: (params: AuthRespondParams) => invoke<void>("auth_respond", { params }),
  },
  aila: {
    /** aila.status (duopulse-110): вход в аккаунт Aila / сервер / итог
     *  последней синхронизации паролей. */
    status: () => invoke<AilaStatusResult>("aila_status"),
    /** aila.login (duopulse-110): вход (PBKDF2 на клиенте — серверу уходит
     *  только auth_hash); после входа — первый синк локальных паролей. */
    login: (params: AilaLoginParams) => invoke<AilaStatusResult>("aila_login", { params }),
    /** aila.logout (duopulse-110): выход — локальные пароли остаются. */
    logout: () => invoke<void>("aila_logout"),
    /** aila.sync_now (duopulse-110): синхронизировать сейчас (pull → merge
     *  → push; конфликты — записями-дублями, не молча). */
    syncNow: () => invoke<AilaSyncResult>("aila_sync_now"),
  },
  settings: {
    /** settings.get: значение ключа профиля. */
    get: (params: SettingsGetParams) => invoke<ProxySettings>("settings_get", { params }),
    /** settings.set: сохранить ключ; secret — секрет ключа в DPAPI. */
    set: (params: SettingsSetParams) => invoke<void>("settings_set", { params }),
    /** settings.get_all (задача 5.1): снапшот всех разделов для страницы
     * «Настройки» (внешний вид, поиск, субтитры, приватность, прокси,
     * блокировщик, перевод). */
    getAll: () => invoke<SettingsAll>("settings_get_all"),
    /** settings.apply (задача 5.1): записать названные разделы (search/
     * subtitles/privacy); неназванные не меняются. */
    apply: (params: SettingsPatch) => invoke<void>("settings_apply", { params }),
    /** settings.export (задача 5.1): профиль одним файлом — настройки,
     * закладки, история, кэш переводов; includeSecrets — секреты открытым
     * текстом (UI предупреждает). path — нативный диалог сохранения. */
    export: (params: SettingsExportParams) =>
      invoke<SettingsExportResult>("settings_export", { params }),
    /** settings.import (задача 5.1): применить файл профиля (идемпотентен;
     * переехавший прокси применяется роутером сразу — задача 6.1). */
    import: (params: SettingsImportParams) => invoke<ImportOutcome>("settings_import", { params }),
  },
  newtab: {
    /** newtab.get_tiles (duopulse-269): ручные плитки стартовой страницы и
     * скрытые хосты (раздел "newtab" settings.json). */
    getTiles: () => invoke<NewtabConfig>("newtab_get_tiles"),
    /** newtab.set_tiles (duopulse-269): записать ручные плитки и скрытые
     * хосты после удаления/добавления плитки (Core нормализует). */
    setTiles: (params: NewtabSetTilesParams) => invoke<void>("newtab_set_tiles", { params }),
  },
  vpn: {
    /** vpn.set_enabled: включить/выключить маршрутизацию (внешний прокси). */
    setEnabled: (params: VpnSetEnabledParams) => invoke<void>("vpn_set_enabled", { params }),
    /** vpn.status: состояние маршрутизации (mode off/proxy/wg + снапшот туннеля). */
    status: () => invoke<VpnStatusResult>("vpn_status"),
    /** vpn.test_connection: явная проверка соединения (кнопка «Проверить»);
     * wg-режим — живая проба через туннель. */
    testConnection: () => invoke<VpnStatusResult>("vpn_test_connection"),
    /** vpn.import_profile (задача 6.2): `.conf` с диска → профиль (ключи в DPAPI). */
    importProfile: (params: VpnImportProfileParams) => invoke<VpnProfileInfo>("vpn_import_profile", { params }),
    /** vpn.list_profiles (задача 6.2): профили WireGuard (секретов нет). */
    listProfiles: () => invoke<VpnProfileInfo[]>("vpn_list_profiles"),
    /** vpn.remove_profile (задача 6.2): удалить профиль и секрет. */
    removeProfile: (params: VpnRemoveProfileParams) => invoke<void>("vpn_remove_profile", { params }),
    /** vpn.use_profile (задача 6.2): включить туннель (id) или выключить (null). */
    useProfile: (params: VpnUseProfileParams) => invoke<VpnStatusResult>("vpn_use_profile", { params }),
    /** vpn.set_mode (задача 6.3): режим VPN — off | global | split; действует
     *  сразу, на новые соединения (split — правила «tunnel» через туннель,
     *  остальное напрямую). */
    setMode: (params: VpnSetModeParams) => invoke<VpnStatusResult>("vpn_set_mode", { params }),
    /** vpn.get_rules (задача 6.3): режим + список split-правил. */
    getRules: () => invoke<VpnRulesResult>("vpn_get_rules"),
    /** vpn.add_rule (задача 6.3): добавить/обновить правило домен → tunnel|direct
     *  (upsert; в split действует на новые соединения сразу). */
    addRule: (params: VpnAddRuleParams) => invoke<VpnRulesResult>("vpn_add_rule", { params }),
    /** vpn.remove_rule (задача 6.3): удалить правило по домену. */
    removeRule: (params: VpnRemoveRuleParams) => invoke<VpnRulesResult>("vpn_remove_rule", { params }),
  },
  adblock: {
    /** adblock.set_enabled: глобальный тумблер (site=null) или исключение сайта. */
    setEnabled: (params: AdblockSetEnabledParams) =>
      invoke<AdblockStatusResult>("adblock_set_enabled", { params }),
    /** adblock.status: снапшот состояния блокировщика (счётчик, списки). */
    status: () => invoke<AdblockStatusResult>("adblock_status"),
    /** adblock.update_lists: фоновое обновление списков (force — даже свежих). */
    updateLists: (params: AdblockUpdateListsParams) =>
      invoke<AdblockStatusResult>("adblock_update_lists", { params }),
    /** adblock.clear_learned: убрать все выученные правила самообучения
     *  (duopulse-342; кнопка «Очистить» на странице «Диагностика»). */
    clearLearned: () => invoke<AdblockStatusResult>("adblock_clear_learned"),
  },
  perf: {
    /** perf.snapshot: живой срез сеанса — старт, вкладки, RAM, блокировщик. */
    snapshot: () => invoke<PerfSnapshotResult>("perf_snapshot"),
    /** perf.save_run: сохранить прогон в историю (последние 10). */
    saveRun: (params: PerfSaveRunParams) => invoke<void>("perf_save_run", { params }),
    /** perf.list_runs: прогоны истории для графика, новые → старые. */
    listRuns: () => invoke<PerfRunListResult>("perf_list_runs"),
  },
  subtitles: {
    /** subtitles.set_offset: сдвиг субтитров активной вкладки (±10 с, шаг 100 мс,
     *  docs/03 §4) — применяется без перезагрузки дорожек. */
    setOffset: (params: SubtitlesSetOffsetParams) => invoke<void>("subtitles_set_offset", { params }),
    /** subtitles.load_file: ручной файл .srt/.vtt с диска (задача 3.6):
     *  чтение и разбор в Core, cue доставляются в активную вкладку. */
    loadFile: (params: SubtitlesLoadFileParams) =>
      invoke<SubtitlesLoadFileResult>("subtitles_load_file", { params }),
    /** subtitles.list_tracks: снапшот субтитров активной вкладки (задача 3.7):
     *  видео, показ, применённый набор, список дорожек адаптера, сдвиг, стиль. */
    listTracks: () => invoke<TabSubtitles>("subtitles_list_tracks"),
    /** subtitles.set_tracks: применить платформенную часть набора (порядок id =
     *  порядок строк; тот же состав в другом порядке — перестановка). */
    setTracks: (params: SubtitlesSetTracksParams) =>
      invoke<void>("subtitles_set_tracks", { params }),
    /** subtitles.set_enabled: включить/выключить показ набора (состав помнят
     *  обе стороны — docs/03 §8 п.2). */
    setEnabled: (params: SubtitlesSetEnabledParams) =>
      invoke<void>("subtitles_set_enabled", { params }),
    /** subtitles.toggle: переключить показ (Alt+D из хрома; на пустом наборе
     *  включение собирает дефолт «оригинал + ru» в content-слое). */
    toggle: () => invoke<void>("subtitles_toggle"),
    /** subtitles.set_style: стиль плашки активной вкладки (патч, клампы в оверлее). */
    setStyle: (params: SubtitlesSetStyleParams) => invoke<void>("subtitles_set_style", { params }),
    /** subtitles.remove_track: снять дорожку из набора (остальные без перезагрузки). */
    removeTrack: (params: SubtitlesRemoveTrackParams) =>
      invoke<void>("subtitles_remove_track", { params }),
    /** subtitles.translate_track (задача 4.2): запустить облачный перевод
     *  дорожки набора (источник — trackId или первая непереводная строка);
     *  прогресс/итог — событие subtitles:translate_progress. */
    translateTrack: (params: SubtitlesTranslateTrackParams) =>
      invoke<void>("subtitles_translate_track", { params }),
    /** subtitles.asr_start (карточка duopulse-060): распознать речь видео
     *  активной вкладки — дорожка asr:<lang> для видео без дорожек платформы;
     *  прогресс/итог — событие subtitles:asr_progress. */
    asrStart: () => invoke<void>("subtitles_asr_start"),
    /** subtitles.asr_cancel: отменить распознавание активной вкладки. */
    asrCancel: () => invoke<void>("subtitles_asr_cancel"),
  },
  asr: {
    /** asr.get_settings: конфиг ASR + наличие ключа/движка/модели. */
    getSettings: () => invoke<AsrSettings>("asr_get_settings"),
    /** asr.set_settings: сохранить конфиг; secret — ключ облака в DPAPI
     *  (undefined — не менять, "" — удалить). */
    setSettings: (params: AsrSetSettingsParams) => invoke<void>("asr_set_settings", { params }),
    /** asr.test: живая проверка выбранного движка (кнопка «Проверить»). */
    test: () => invoke<AsrTestResult>("asr_test"),
    /** asr.prepare: скачать движок whisper-server и модель в профиль. */
    prepare: () => invoke<AsrPrepareResult>("asr_prepare"),
    /** asr.clear_cache (приватность): очистить кэш ASR-дорожек. */
    clearCache: () => invoke<AsrClearCacheResult>("asr_clear_cache"),
  },
  translate: {
    /** translate.get_settings: конфиг перевода + наличие ключей в DPAPI (4.1). */
    getSettings: () => invoke<TranslateSettings>("translate_get_settings"),
    /** translate.set_settings: сохранить конфиг; secret — ключ выбранного
     *  провайдера в DPAPI (undefined — не менять, "" — удалить). */
    setSettings: (params: TranslateSetSettingsParams) =>
      invoke<void>("translate_set_settings", { params }),
    /** translate.test: живая проверка выбранного провайдера — перевод
     *  короткой фразы (кнопка «Проверить» панели «Перевод»). */
    test: (params: TranslateTestParams) => invoke<TranslateTestResult>("translate_test", { params }),
    /** translate.clear_cache (задача 5.1, приватность): очистить кэш
     *  переведённых дорожек — повторные просмотры снова в провайдер. */
    clearCache: () => invoke<TranslateClearCacheResult>("translate_clear_cache"),
    /** translate.page_begin (карточка duopulse-244): перевод всей страницы
     *  активной вкладки («Перевести страницу…» в «⋮»-меню) — document-
     *  событие в активную вкладку, бар и пачки gtx — контент-слой.
     *  target=null — последний выбор бара (память Core, дефолт ru). */
    pageBegin: (params: TranslatePageBeginParams) =>
      invoke<void>("translate_page_begin", { params }),
  },
  webapps: {
    /** webapps.meta (этап 1 duopulse-243): probe меты активной вкладки
     *  (document-событие duopulse-webapp-probe в content/webapp.ts);
     *  ответ — асинхронным событием webapps:meta с тем же reqId. */
    meta: () => invoke<number>("webapps_meta"),
    /** webapps.install: установить активный сайт приложением (ярлыки .lnk
     *  «Рабочий стол»/«Пуск», запуск — --duopulse-app=<id>, этап 2 249). */
    install: (params: WebappsInstallParams) =>
      invoke<WebappsInstallResult>("webapps_install", { params }),
    /** webapps.list: приложения для страницы duopulse://apps. */
    list: () => invoke<WebappsListResult>("webapps_list"),
    /** webapps.remove: снос приложения — ярлыки, иконка, строка БД. */
    remove: (params: WebappsRemoveParams) =>
      invoke<void>("webapps_remove", { params }),
    /** webapps.open (этап 2 duopulse-249): открыть окно приложения без хрома
     *  (окно того же id уже открыто — фокус). */
    open: (params: WebappsOpenParams) => invoke<void>("webapps_open", { params }),
    /** webapps.open_ephemeral (duopulse-268): «открыть в новом окне» из
     *  контекстного меню закладки — окно приложения по адресу закладки без
     *  установки webapp (установленный сайт — его окно, повтор — фокус). */
    openEphemeral: (params: WebappsOpenEphemeralParams) =>
      invoke<void>("webapps_open_ephemeral", { params }),
  },
  docs: {
    /** docs.context (duopulse-264): контекст вкладки-просмотрщика
     *  duopulse://docs по метке webview — путь/имя файла из канонического
     *  URL вкладки (документ переживает рестарт сессии). */
    context: (params: DocsContextParams) =>
      invoke<DocsContextResult | null>("docs_context", { params }),
    /** docs.read_chunk (duopulse-264): кусок файла .docx/.doc base64 —
     *  страница собирает байты для docx-preview до next == total. */
    readChunk: (params: DocsReadChunkParams) =>
      invoke<DocsChunkResult>("docs_read_chunk", { params }),
    /** docs.write_file (duopulse-265): «💾 Сохранить» — записать
     *  отредактированный .docx в исходный файл (байты одним base64). */
    writeFile: (params: DocsWriteFileParams) =>
      invoke<void>("docs_write_file", { params }),
  },
  viewsource: {
    /** viewsource.begin (duopulse-301): «Просмотреть код страницы» —
     *  собрать исходник активной вкладки (скрипт Core в странице:
     *  исходный ответ сервера, при сбое — снимок DOM) и открыть вкладку
     *  duopulse://viewsource. Основной вход — пункт контекстного меню
     *  страницы (правый клик, как в Chrome); команда — запасной вход
     *  и путь e2e-стендов. */
    begin: () => invoke<void>("viewsource_begin"),
    /** viewsource.get: исходник вкладки-просмотрщика duopulse://viewsource?
     *  id=<N> по метке webview — id слота в каноническом URL вкладки,
     *  просмотрщик переживает перезагрузку. None — вкладка без исходника. */
    get: (params: ViewsourceGetParams) =>
      invoke<ViewsourceResult | null>("viewsource_get", { params }),
  },
  updater: {
    /** updater.status (задача 5.2): текущая версия, канал/автопроверка,
     *  последняя проверка и ожидающее обновление. */
    status: () => invoke<UpdaterStatusResult>("updater_status"),
    /** updater.check (задача 5.2): проверить фид канала из настроек;
     *  отказ — в поле error результата. */
    check: () => invoke<UpdaterCheckResult>("updater_check"),
    /** updater.install (задача 5.2): скачать подписанный пакет последней
     *  проверки и установить; Windows: приложение перезапускает установщик —
     *  обещание команды при успехе не разрешается. */
    install: () => invoke<void>("updater_install"),
  },
  download: {
    /** download.begin (карточка duopulse-118): запустить загрузку — видео/
     *  музыка с текущей страницы (yt-dlp) или субтитры выбранным языком
     *  (контент-адаптер активной вкладки); прогресс — события download:*. */
    begin: (params: DownloadBeginParams) => invoke<DownloadBeginResult>("download_begin", { params }),
    /** download.cancel: отменить задание (убить yt-dlp / снять ожидание). */
    cancel: (params: DownloadCancelParams) => invoke<void>("download_cancel", { params }),
    /** download.status: инструменты (yt-dlp/ffmpeg), каталог и задания. */
    status: () => invoke<DownloadStatusResult>("download_status"),
  },
  filedl: {
    /** filedl.status (карточка duopulse-158): живые и последние файловые
     *  загрузки страниц (клики по ссылкам на файлы) — секция «Файлы» панели. */
    status: () => invoke<FileDlStatusResult>("filedl_status"),
    /** filedl.reveal: показать файл загрузки в Проводнике. */
    reveal: (params: FileDlRevealParams) => invoke<void>("filedl_reveal", { params }),
    /** filedl.force (duopulse-287): «скачать всё равно» — повтор адреса
     *  заблокированной движком загрузки МИМО движка (прямым ureq-потоком
     *  Core в тот же целевой путь; API «всё равно» у WebView2 нет). */
    force: (params: FileDlForceParams) => invoke<void>("filedl_force", { params }),
    /** filedl.dismiss (duopulse-287): убрать запись о заблокированной
     *  загрузке (кнопка «Убрать»). */
    dismiss: (params: FileDlDismissParams) => invoke<void>("filedl_dismiss", { params }),
    /** filedl.permissionStatus (duopulse-287): висящий запрос пермишена
     *  авто-загрузок (бар панели при открытии). */
    permissionStatus: () => invoke<Nullable_DlPermAsked>("filedl_permission_status"),
    /** filedl.permissionResolve (duopulse-287): решение бара
     *  «{сайт} хочет скачивать несколько файлов» («Разрешить/Отказать»). */
    permissionResolve: (params: DlPermResolveParams) =>
      invoke<void>("filedl_permission_resolve", { params }),
  },
  app: {
    /** app.restart: перезапуск (применение аргументов прокси WebView2). */
    restart: () => invoke<void>("app_restart"),
    /** app.build_info (duopulse-074): версия + unix-момент сборки — бейдж
     *  «vX.Y.Z · дата» в шапке и строка версии в настройках. */
    buildInfo: () => invoke<AppBuildInfoResult>("app_build_info"),
  },
  /** Имена событий контракта (Core → UI) для @tauri-apps/api/event.listen. */
  events: {
    /** tabs.updated: снапшот списка вкладок после любого изменения. */
    tabsUpdated: "tabs:updated",
    /** page.loaded: документ загружен (эмит — с M3, каркас с 1.1). */
    pageLoaded: "page:loaded",
    /** page.video_detected: на странице найден <video> (M3; каркас с 1.1). */
    pageVideoDetected: "page:video_detected",
    /** vpn.state_changed: состояние маршрутизации изменилось (M6; переходы
     *  туннеля несут снапшот wg — задача 6.5). */
    vpnStateChanged: "vpn:state_changed",
    /** vpn.stats (задача 6.5): живая статистика туннеля — rx/tx и ICMP-RTT;
     *  эмит не чаще раза в секунду и только при изменении. */
    vpnStats: "vpn:stats",
    /** vpn.route_changed (задача 6.5): роутер решил маршрут домена
     *  (tunnel|direct|proxy) — первый раз и при смене; off-режим молчит. */
    vpnRouteChanged: "vpn:route_changed",
    /** adblock.blocked_count: прирост блокировок (батчинг ~400 мс, задача 2.1). */
    adblockBlockedCount: "adblock:blocked_count",
    /** webapps:meta (этап 1 duopulse-243): мета активной вкладки — ответ
     *  content/webapp.ts на probe (bridge webapps.meta, связка reqId);
     *  слушает панель установки. */
    webappsMeta: "webapps:meta",
    /** adblock.site_exception_changed: исключение сайта включено/снято (2.1). */
    adblockSiteExceptionChanged: "adblock:site_exception_changed",
    /** perf.startup_ms: итог старта main → Ready (задача 2.5). */
    perfStartupMs: "perf:startup_ms",
    /** perf.tab_switch_ms: переключение активной вкладки (задача 2.5). */
    perfTabSwitchMs: "perf:tab_switch_ms",
    /** subtitles.tracks_ready: адаптер вкладки выдал список дорожек (3.7). */
    subtitlesTracksReady: "subtitles:tracks_ready",
    /** subtitles.set_applied: состояние показа вкладки изменилось (3.7):
     *  кнопка «duo» и панель обновляются событием. */
    subtitlesSetApplied: "subtitles:set_applied",
    /** subtitles.translate_progress: конвейер облачного перевода дорожки
     *  (4.2): «Перевод… 12/40», итог (кэш/сеть) и ошибки. */
    subtitlesTranslateProgress: "subtitles:translate_progress",
    /** subtitles.translate_unavailable: бейдж «перевод недоступен» (4.3,
     *  docs/01 §5.4): офлайн или нет провайдера; willRetry — Core повторит
     *  сам при появлении сети. */
    subtitlesTranslateUnavailable: "subtitles:translate_unavailable",
    /** subtitles.asr_progress (карточка duopulse-060): конвейер
     *  распознавания речи — фазы model/audio/decode/transcribe/done/error. */
    subtitlesAsrProgress: "subtitles:asr_progress",
    /** updater.check_done (duopulse-067): итог проверки фида (автопроверка
     *  старта и ручные) — бейдж найденного обновления на «⋮» зажигается/
     *  гаснет по нему (available=false — «последняя версия» или отказ). */
    updaterCheckDone: "updater:check_done",
    /** passwords.save_prompt (duopulse-108): сабмит формы логина в активной
     *  вкладке заслужил бар «Сохранить пароль?» (payload без пароля). */
    passwordsSavePrompt: "passwords:save_prompt",
    /** auth.challenge (duopulse-148): сайт запросил HTTP-авторизацию (401,
     *  роутер) — Core держит запрос, UI открывает диалог логин/пароль. */
    authChallenge: "auth:challenge",
    /** download.progress (карточка duopulse-118): живой прогресс задания
     *  загрузки — докачка инструментов / загрузка / обработка ffmpeg. */
    downloadProgress: "download:progress",
    /** download.finished (карточка duopulse-118): задание завершилось
     *  (успех с путём файла / отмена / ошибка). */
    downloadFinished: "download:finished",
    /** filedl.started (карточка duopulse-158): началась файловая загрузка
     *  страницы (клик по ссылке на файл) — зажигает индикатор загрузок. */
    filedlStarted: "filedl:started",
    /** filedl.progress (карточка duopulse-158): байты на диске и скорость
     *  файловой загрузки (поллинг ~500 мс, только при изменении размера). */
    filedlProgress: "filedl:progress",
    /** filedl.finished (карточка duopulse-158): файловая загрузка завершилась
     *  (успех с путём / прерывание). */
    filedlFinished: "filedl:finished",
    /** filedl.blocked (duopulse-287): движок прервал загрузку вердиктом
     *  безопасности (молчаливый гаситель «опасных» файлов) — предупреждение
     *  уровня Chrome и решение пользователя в панели «Скачать». */
    filedlBlocked: "filedl:blocked",
    /** dlperm.asked (duopulse-287): сайт хочет качать файлы без жеста
     *  после первой на страницу — бар «Разрешить/Отказать», как Chrome. */
    dlpermAsked: "dlperm:asked",
    /** dlperm.resolved (duopulse-287): решение по бару (или таймаут). */
    dlpermResolved: "dlperm:resolved",
    /** settings.ui_lang_changed (duopulse-136): язык интерфейса сменился в
     *  Core — слушатель src/main.ts кэширует язык и перезагружает страницу. */
    settingsUiLangChanged: "settings:ui_lang_changed",
    /** history.changed (duopulse-258): фоновое слияние закладок аккаунта
     *  Aila изменило локальное хранилище — строка закладок, страница
     *  управления, панель папки и экран телефона перечитывают данные. */
    historyChanged: "history:changed",
    /** history.favicon_changed (duopulse-310): кэш фавиконов хоста обновлён —
     *  сайт сменил иконку (живая страница объявила другой адрес либо файл по
     *  тому же адресу заменили); строка закладок, панель папки и таб-бар
     *  перерисовывают значок сразу, не дожидаясь 30-дневного TTL. */
    historyFaviconChanged: "history:favicon_changed",
  } as const,
};

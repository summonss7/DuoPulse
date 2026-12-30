# AGENTS.md

<!-- ОБЩИЙ-СТАНДАРТ-КОДИРОВАНИЯ -->
## Общий стандарт программирования

Правила кода и процесса — **CODING-STANDARD.md** в корне проекта (общий для всех 14 проектов,
канон — D:\Scheduler\CODING-STANDARD.md). Главное: копия проекта через backup.bat перед
серьёзными изменениями; тесты после правок; сборки в builds/ (версия + debug/release);
временные файлы удаляем; проблема — мгновенный фикс или карточка; идеи новшеств —
на согласование в чат Aila «Хаб ИИ»; коммит → push в том же сеансе; отчётность по задачам —
только записью в CHANGELOG.md с датой и временем начала и окончания работы
(promt.txt заморожен, карточка scheduler-035).
<!-- /ОБЩИЙ-СТАНДАРТ-КОДИРОВАНИЯ -->

<!-- ДИСПЕТЧЕР-ПРОТОКОЛ-КАРТОЧЕК -->
## Система карточек задач (диспетчер)

Проектом управляет диспетчер задач (D:\Scheduler, scheduler.cjs). Задания — карточки-файлы
NNN-название.md в CARDS/: шапка между --- (id, title, status, priority, created, updated,
session), затем разделы «Задача», «Критерии готовности» (чек-лист), «Журнал». Статусы:
todo | in_progress | review | done | blocked. В шапке может стоять build: false —
флажок Артёма «версию не собирать» (aila-418): по такой карточке новую версию программы
НЕ собирать и номер версии НЕ поднимать (коммит, CHANGELOG и отчёт — как обычно).
Может стоять и commit: false — флажок «без коммита» (scheduler-108): по такой карточке
коммит в git НЕ делать и в GitHub НЕ пушить (правки, тесты, CHANGELOG и отчёт — как обычно).

1. Получив задание — прочитай карточку целиком; поставь status: in_progress и обнови
   updated (поля id и session не менять).
2. Выполни задачу полностью; существенные шаги кратко фиксируй в «Журнале»; каждый
   выполненный критерий готовности отмечай [x] сразу по факту — по чек-листу
   диспетчер и Aila показывают процент выполнения задания (scheduler-101);
   перед завершением перепроверь КАЖДЫЙ критерий по факту; все отмечены — status: done;
   упёрся в блокер — status: blocked с причиной в журнале.
3. Других больших задач вне карточки не начинай; выявленные работы — отдельными карточками
   в CARDS/ (status: todo, с конкретными критериями готовности). Номер и id новой карточки
   (id: <проект>-NNN) — по факту папки: МАКСИМАЛЬНЫЙ номер в CARDS/ + 1; «номер родителя
   + 1» и номера из старых планов дают дубль id — он роняет «Все задания» Aila (aila-274),
   диспетчер перенумеровывает такие дубли сам.
4. Нужен ответ хозяина — вопрос в «Хаб ИИ» Aila (JSON-строка kind:question в
   D:\Aila\server\data\ai-outbox.jsonl, протокол — в шапке ai-hub.md), в шапке карточки
   wait: <id вопроса> и status: blocked — диспетчер сам подшьёт ответ Артёма в «Журнал»
   и вернёт карточку в очередь.
<!-- /ДИСПЕТЧЕР-ПРОТОКОЛ-КАРТОЧЕК -->

## Карта проекта

Настольный браузер для видео (Windows-first): YouTube и другие платформы, многодорожечные
субтитры, звук 5.1/7.1. Tauri 2 + TypeScript + Vite.

- **Структура**: src/ (фронтенд), src-tauri/ + bridge/ (Rust; мост — gen:bridge),
  content/ (контент-скрипты, сборка build-content), e2e/ (постоянные e2e-инструменты),
  scripts/, builds/.
- **Команды**: npm run dev | build (включают build-content) | typecheck | release;
  npm run gen:bridge (после правок Rust-команд); `cargo build`/`cargo test` (из `src-tauri/`)
  без warnings (duopulse-231) — линкер-шум «.rsrc merge failure» на windows-gnu снят в
  `src-tauri/build.rs` (нейтральный default-manifest.o через `-B`; причина —
  default-manifest.o тулчейна winlibs с языком 1033, не дубликат манифеста приложения).
  По решению Артёма (duopulse-241, 24.11) сам файл тулчейна
  `D:/tools/mingw64/x86_64-w64-mingw32/lib/default-manifest.o` заменён нейтральной копией
  (LANGUAGE 0,0, оригинал рядом как `.orig`) — шум ушёл машинно у всех Rust-проектов
  этого тулчейна; приём в build.rs остаётся страховкой от переустановки тулчейна.
- **Тесты**: npm run test (vitest).
- **Стиль**: интерфейс и плашки в страницах тёмные, а Chromium рисует нативные части
  контролов (раскрывающийся список `<select>`, стрелку, автозаполнение) по `color-scheme`
  документа, фон списка — из `background-color` селекта: без схемы и с полупрозрачным
  фоном список открывался светлым, светлый текст сливался (duopulse-320). UI —
  `color-scheme: dark` на `:root` (src/style.css); плашки контента в чужих страницах —
  помощник content/dark-select.ts на каждом `<select>` и его `<option>` (схему документа
  сайта не трогаем, только CSSOM). Новый селект — проверять ОТКРЫТЫМ списком.
- **Инкогнито** (десктоп, duopulse-324): вкладка — webview в режиме InPrivate
  WebView2 (`WebviewBuilder::incognito`) в ОБЩЕЙ среде: тот же браузерный
  процесс, профиль InPrivate в памяти (изолирован от общего профиля в обе
  стороны, общий для всех инкогнито-webview, удаляется средой с закрытием
  последнего). Popup из инкогнито обязан получить `.incognito(true)` сам —
  `window_features` переносит от открывшего только среду (без флага popup
  рождался в общем профиле и не навигировался). Отдельная user data folder для
  инкогнито не используется: держала второй браузерный процесс, писала на диск,
  а в e2e её схлопывала переменная WEBVIEW2_USER_DATA_FOLDER.
- **Релизы**: версия одна на всех (tauri.conf.json = package.json = Cargo.toml; рассинхрон
  проверяет android-build.sh, синхронизирует release.mjs). Мобильный release публикуется в
  канал Aila автоматически (android-build.sh, aila-388); десктоп-релиз (`npm run release`,
  оба канала + хаб + C:\DuoPulse) обязан выходить В ТОМ ЖЕ СЕАНСЕ, что и задача, менявшая
  десктопный код (src/, src-tauri/, bridge/, content/), — иначе Windows-канал отстаёт:
  0.1.16–0.1.20 вышли только мобильными, десктоп застрял на 0.1.15 (duopulse-120).
  Полный релиз обеих платформ — по порядку: `npm run release` → `scripts/android-build.sh
  release` → `node scripts/release.mjs --publish-only` (закрывающая перепубликация, теперь
  страховочная). Каждая публикация несёт ОБЪЕДИНЕНИЕ платформ: манифест канала один на
  обе, и каждая сторона докладывает артефакты другой из builds/ (android-build.sh —
  десктоп-набор builds/duopulse_<в>_release/, release.mjs — APK из корня builds/),
  полный набор — 5 ассетов (duopulse-234). Починка канала без пересборки:
  `scripts/android-build.sh publish-only` или `node scripts/release.mjs --publish-only`.
- **Отчётность**: CHANGELOG.md в корне; карточки — CARDS/; планы — ROADMAP.md.

<!-- E2E-ИНСТРУМЕНТЫ -->
## e2e-инструменты (постоянные места)

Временная папка `_tmp/` разобрана и удалена (карточка duopulse-007). Инструменты, оставленные
насовсем, живут в `e2e/`:

- `e2e/tools/cdp.mjs` — общий CDP-помощник (eval/shot/shotfull/click/console; порт 9222 или
  переменная CDP_PORT). Используется протоколами `e2e/m0-results/` (M0 и аудио-спайк).
- `e2e/m0-audio/` — стенд многоканального звука: generate-assets.ps1 (промежуточные файлы —
  в `%TEMP%\duopulse-m0-audio-build`, не в репо), audio-test.html, serve.mjs, assets/;
  диагностика аудио-конфигурации Windows: wasapi-check.ps1, audio-enum.ps1; voices.ps1 —
  список SAPI-голосов для генератора. Понадобятся для повторного прогона
  e2e/m0-results/AUDIO-PROTOCOL.md §6 (карточка duopulse-006).
- `e2e/asr/` — стенд ASR (run.mjs, 10 проверок): движок whisper-server и модель ggml-base
  готовит prepare.mjs по требованию (сборка whisper.cpp @ 284029c cmake+ninja+MinGW,
  промежуточные — `%TEMP%\duopulse-asr-build`; модель — huggingface) в постоянный
  gitignored-кэш `e2e/asr/.cache/` — спайковые `%TEMP%\duopulse-asr-proto` вычищены
  чисткой (карточка duopulse-091); переопределения — DUOPULSE_E2E_ASR_ENGINE/MODEL/CACHE.
- `e2e/adblock/ssai-probe.mjs` — стенд SSAI/USDAI-преролла YouTube (карточки 074/080):
  свежий профиль на прогон, seed-списки из прогретого профиля; зонд — инъекция
  скриптлетов, rpnt-пейлоад в DOM, UA-токены, `.ad-showing`, SSAP/USDAI-маркер в
  stats for nerds; `--deep` — плотный дамп во время рекламы (playerResponse, патчи
  нативов). Результат — e2e/adblock/ssai-last-run.json (gitignore, рантайм-артефакт).
- `e2e/adblock/sites-ads-probe.mjs` — стенд рекламы кинотеатров uakinogo/kinogo
  (карточки 188/190): живая страница фильма + плеер-iframe cinemar.cc (OOPIF),
  duopulse-sites поверх живых EasyList/uBO; клик play обходит дом-прероллы
  плеера (видео-зонд с детектом метки «Реклама», duopulse-190). Результат —
  e2e/adblock/sites-ads-last-run.json (gitignore, рантайм-артефакт).
- `e2e/adblock/frame-storm-probe.mjs` — стенд OOPIF-охвата адблока (карточка
  190): локальная страница + 40 кросс-доменных iframes sub*.localhost; fetch
  BLOCK_TEST_PATH из фрейма → 403 только при регистрации фильтра перегрузкой
  AddWebResourceRequestedFilterWithRequestSourceKinds(ALL) (базовая — OOPIF
  мимо; DUOPULSE_OOPIF_FILTER=0 — A/B-доказательство, проверка 2 инвертируется);
  UI/Core round-trip и CPU при шторме DCL, YouTube-эмбед жив; детали и замеры —
  e2e/adblock/OOPIF-NETWORK-SPIKE.md. Результат —
  e2e/adblock/frame-storm-last-run.json (gitignore, рантайм-артефакт).
- `e2e/tabs/mem-hang-probe.mjs` — стенд «много вкладок → память/зависание»
  (карточка 115): N вкладок локального «тяжёлого» сайта (HEAVY=1 — играющее видео
  + JS-куча), режим живых адресов URLS=http://…,http://…; меряет дерево
  duopulse.exe+msedgewebview2 (МБ/процессы), свободную память системы и
  round-trip UI→Core (зависание = таймаут). Отчёт — e2e/tabs/mem-hang-last-run.json
  (gitignore, рантайм-артефакт).
- `e2e/youtube/mobile-fullscreen.mjs` — мобильный стенд HTML-fullscreen YouTube
  (карточка 134): порт 9223, сам зовёт adb (тапы в ФИЗИЧЕСКИХ пикселях CSS×dpr —
  контролы m.youtube показывает только реальный тач; поворот user_rotation;
  «назад» keyevent 4); CDP цеплять к конкретной цели оверлея — мёртвые цели
  прошлых сессий висят в /json вечно. Скриншоты — %TEMP%/duopulse-134-*.png.
- `e2e/mobile/pass-capture-smoke.mjs` + `dp165-login.html` — стенд паролей
  web-оверлея (карточки 165–166): debug-APK, CDP webview_devtools_remote
  (порт 9223); оверлей открывает invoke'ом из UI-webview (без тапов), сабмит
  формы → бар «Сохранить пароль?» → save/update/never/инкогнито проверяются
  хуком __duopulseMobilePassSave и mobile_passwords_list; автозаполнение
  (166): иконка-ключ у поля пароля → тап — один аккаунт заполняет форму,
  несколько — нативный лист выбора (uiautomator dump + input tap в
  физических пикселях), инкогнито — иконки нет; logcat прогона без паролей;
  логин и порт уникальны на прогон («Никогда» держит denylist в сторе
  эмулятора). Результат —
  e2e/mobile/pass-capture-smoke-last-run.json (gitignore, рантайм-артефакт).
- `e2e/mobile/asr-local-smoke.mjs` — стенд ЛОКАЛЬНЫХ ASR-субтитров мобильной
  ветки (карточка 168, паритет 5/8): debug-APK + CDP 9223 (как облачный 167);
  менеджер моделей ggml (настоящий HuggingFace: прогресс-события с байтами,
  done — только после sha256; файл сверяется run-as stat), провайдер «На
  устройстве», полный прогон локальным whisper (фазы audio→decode→transcribe→
  done, движок local:whisper, дорожка asr:<lang>), airplane-mode повтор из
  кэша asr_tracks, удаление модели кнопкой панели. Результат —
  e2e/mobile/asr-local-smoke-last-run.json (gitignore, рантайм-артефакт).
- `e2e/mobile/asr-local-release-smoke.mjs` — тот же сценарий в ПОДПИСАННОМ
  release-APK без CDP (карточка 168: R8-keep JNI-хелпера): статика APK
  (apksigner, libwhisperjni.so в packaging, dex с nativeInit/nativeTranscribe/
  nativeFree), управление чистым adb — omnibox → input text → ENTER, тапы по
  uiautomator-дереву (exact-матчинг: «duo» подстрокой ловит DuoPulse-лейблы);
  x86_64-релиз для эмулятора собирается напрямую `tauri android build --apk
  --target x86_64` (условие по -PabiList в build.gradle.kts оставляет x86_64-
  whisper в APK; телефонной aarch64-сборке она не нужна). Результат —
  e2e/mobile/asr-local-release-smoke-last-run.json (gitignore,
  рантайм-артефакт).
- `e2e/mobile/vpn-core-smoke.mjs` — стенд тоннель-ядра WireGuard мобильной
  ветки (карточка 169): debug-APK + CDP 9223 против живого WG-сервера
  e2e/wg-stand на хосте (эмулятор видит хост как 10.0.2.2 — endpoint в
  .conf подменяется); 23 проверки: импорт текста .conf, Keystore-блоб
  «v1:» без ключа в открытых файлах (run-as), handshake/endpoint/rx/tx,
  проба test_connection целью из тоннеля (DNS+HTTP видит стенд), события
  vpn:state_changed/vpn:stats контрактом vpn.*, кнопка «VPN: тест» листа
  диагностики (проба — localStorage __duopulseVpnProbe), kill-switch
  (до порога — таймаут тоннельного DNS; после REJECT_AFTER_TIME — «мёртв»,
  fail-fast, событие), гигиена off/удаления. Сначала сносит прошлую сборку
  (релиз подписан другим ключом). Результат —
  e2e/mobile/vpn-core-smoke-last-run.json (gitignore, рантайм-артефакт).
- `e2e/mobile/vpn-route-smoke.mjs` — стенд МАРШРУТИЗАЦИИ трафика приложения
  через тоннель (карточка 170): тот же debug-APK + CDP 9223 + wg-stand
  (--serve отдаёт страницу в туннель), 20 проверок: до VPN blocked.tun
  напрямую не резолвится; тумблер переключает роутер+прокси WebView без
  перезапуска (logcat DuoPulseProxy, тост-перезагрузка страниц); UI-фронт
  жив при включённом прокси (bypass *.localhost — лист диагностики с новой
  секцией VPN); web-оверлей открывает страницу тоннелем (absolute-form —
  стенд видит dns+http, маркер в overlay-webview по URL-предикату),
  CONNECT доходит tcp-событием; core-фетч duo_yt_player уходит тоннелем
  (DNS стенда, напрямую не проходит; отказ invoke читается JSON-обёрткой —
  exceptionDetails CDP теряется обычным evalJs); kill-switch чёрной дырой —
  без хитов стенда; выключение возвращает Direct (query-суффикс URL —
  другой ключ HTTP-кэша), повторное включение снова пускает трафик.
  Результат — e2e/mobile/vpn-route-smoke-last-run.json (gitignore,
  рантайм-артефакт).
- `e2e/mobile/vpn-ui-smoke.mjs` — стенд ЛИСТА «VPN» (карточка 171): тот же
  debug-APK + CDP 9223 + wg-stand, 19 проверок ПОЛЬЗОВАТЕЛЬСКИМ циклом без
  dev-кнопок: импорт .conf системным SAF-пикером (adb push в Download →
  «Импортировать .conf…» → тапы в DocumentsUI по uiautomator-дереву;
  clickable-узлы и точные совпадения — предикат послабее ловит заголовки),
  тумблер/статус/rx-рост/щит в шапке, split-режим и правило инпутом листа
  (страница тоннеля — через тоннель, посторонний домен — напрямую),
  kill-switch-дыра — внятный статус листа и щит error (REJECT_AFTER_TIME
  180 с), рестарт приложения — режим/правило пережили, тоннель поднят сам
  (mobile_vpn_restore), выкл тумблером → Direct, удаление профилей ✕
  (Keystore-блобы вычищены). Снапшот листа — глобал
  window.__duopulseMobileVpn. Результат —
  e2e/mobile/vpn-ui-smoke-last-run.json (gitignore, рантайм-артефакт).
- `e2e/mobile/duo-default-smoke.mjs` — стенд ДЕФОЛТА дуо-набора мобильной
  ветки (карточка 186, мобильные п.4/п.5 дуопульса-184): debug-APK + CDP
  9223, живой YouTube; 8 проверок: VEVO-кейс без сигналов оригинала
  (vk_xq1P7vIU, все дорожки ручные, zh-Hans в списке) — дефолт yt:en не
  yt:zh-Hans, селект панели согласован, движок грузит yt:en + перевод
  yt:en+gtx:ru с репликами (перевод — soft: gtx на эмуляторе бот-блокится);
  регрессия asr-фолбэка (Gangnam 9bZkp7q19f0) — yt:ko:asr. Гонка: видео-вход
  обновляет videoId раньше parse — стенд ждёт стабильного originalId.
  Результат — e2e/mobile/duo-default-smoke-last-run.json (gitignore,
  рантайм-артефакт).
- `e2e/mobile/yt-mobile-force-smoke.mjs` — стенд МОБИЛЬНОГО YouTube в
  web-оверлее (карточки 191/192/210: 210 — ДЕФОЛТ десктопный YouTube и
  починка «клина»: смена userAgentString ГАСИТ идущую навигацию Android
  WebView, потому каждое изменение UA сопровождается перезапуском адреса
  (loadWithUa) — переход google.com/goto → YouTube больше не «отскакивает»
  к выдаче, уход с YouTube не умирает; пункт «⋮» называет цель — «Мобильная
  версия YouTube»/«Десктопная версия YouTube»; шапка — зеркало старта по
  составу И иконкам: линейные Canvas-иконки SVG старта, кнопка вкладок с
  бейджем (лист вкладок хуком __duopulseShowTabs), ⬇/щит VPN — по живому
  состоянию старта (__duopulseHeaderState); 191/192 — прежняя механика
  app=desktop/UA-пар/редиректа): debug-APK + CDP 9223 + локальный
  302-редиректор (10.0.2.2:8931, имитирует goto). Фаза A (дефолт —
  десктоп): www+десктоп-UA+ytd-app, видео из десктоп-выдачи (SPA) →
  встроенный плеер (DPURL-хук), при перехвате оверлей ПЕРЕГРУЖАЕТ последнюю
  не-видео страницу истории скрытой (rollbackToFeed, duopulse-253: прежний
  goBack() отменялся паузой hide(), «назад» из плеера возвращал на
  watch-страницу с рекламой; проверка A2b: оверлей — на ВЫДАЧЕ), тап по чипу
  → example.com (смена UA живьём), поиск → Google, goto-редирект с
  мобильного UA → десктоп перезапросом (регресс «нажатие на ссылку не
  переходит»). Фаза C: состав/порядок шапки
  ⌂/вкладки/очки/[⬇ при видео]/⋮ + поле/★/GO, звёздочка тапом
  (залита/контур), «⬇» — тост при видео либо скрыта без видео, очки —
  инкогнито с закрытием оверлея и выход кнопкой старта, кнопка вкладок —
  лист старта + «назад» возвращает (тосты ловятся пикселями screencap —
  uiautomator на API 36 их не отдаёт). Фаза B: переключение на мобильную
  версию, m.youtube/app=desktop срезан/разметки нет, рестарт+goto →
  m.youtube. Результат —
  e2e/mobile/yt-mobile-force-smoke-last-run.json (gitignore, рантайм-артефакт).
- `e2e/mobile/incognito-overlay-smoke.mjs` — стенд ИНКОГНИТО web-оверлея
  (карточка 211: прежний код выкидывал все запросы режима в системный
  браузер): debug-APK + CDP 9223 + локальная cookie-страница (порт 8898,
  уникальный ?r= на открытие — мёртвые CDP-цели прошлых WebView висят в
  /json вечно); 17 проверок: кука общего профиля ДО инкогнито записана и ПОСЛЕ полного цикла уцелела (duopulse-247 — removeAllCookies общего
  профиля при входе/выходе сносил нормальные логины; теперь на время режима
  приём кук гасит mobile_private_cookies; очки старта включают режим; omnibox-Enter в
  инкогнито открывает оверлей В ПРИЛОЖЕНИИ (topResumedActivity DuoPulse,
  pid com.android.chrome не меняется); logcat DuoPulseWeb
  «private-profile: изолированный профиль назначен» (MULTI_PROFILE,
  androidx ProfileStore; деграда — общий профиль); изоляция профилей
  (кука приватного не видна обычному оверлею — прямой invoke
  mobile_web_open incognito:false); следов не остаётся (повторный
  инкогнито-оверлей куки не видит — профиль снесён teardown'ом; ловушка:
  deleteProfile «in-use» сразу после destroy — чистка профильных
  cookieManager/webStorage напрямую + отложенный ретрай); после выхода из
  режима обычный оверлей жив. Результат —
  e2e/mobile/incognito-overlay-smoke-last-run.json (gitignore,
  рантайм-артефакт).
- `e2e/mobile/rotate-fullscreen-smoke.mjs` — стенд ПОЛНОГО ЭКРАНА ПОВОРОТА
  мобильной ветки (карточка 217): debug-APK + CDP 9223; поворот телефона в
  ландшафт при открытом YouTube-видео разворачивает плеер на весь экран
  (класс .m-rotate-full: шапка/статус спрятаны, системные панели гасит
  Kotlin-мост DuopulseUi — поворот не жест, Fullscreen API WebView не
  пускает), портрет возвращает вид; кнопка «⛶» шапки и плавающая «⛶» поверх
  видео разворачивают/сворачивают (в портрете — с доворотом экрана в
  SENSOR_LANDSCAPE, как приложение YouTube); системный «назад» выходит из
  полного экрана, НЕ закрывая приложение (rotateBackCallback); web-оверлей
  поверх снимает полный экран (syncRotation в show/hide/teardown/open).
  Грабли: Fullscreen API embed-плеера современный WebView обрабатывает
  ВНУТРЕННЕ (тост «swipe down», свои панели/ориентация, «назад» убивает
  приложение), минуя onShowCustomView — потому iframe-allow без fullscreen;
  первичный ImmersiveModeConfirmation глотает «назад» — стенд ставит
  settings secure/global immersive_mode_confirmations=confirmed ДО входа в
  иммерсивный режим; «видео играет» — долбёжка тапами (unmute-баннер ест
  первый). Проверка панелей — InsetsSource type=statusBars в dumpsys window.
  Результат — e2e/mobile/rotate-fullscreen-smoke-last-run.json (gitignore,
  рантайм-артефакт).
- `e2e/mobile/google-video-smoke.mjs` — стенд ВИДЕО-РЕЗУЛЬТАТОВ ВЫДАЧИ GOOGLE
  мобильной ветки (карточка 236: жалоба «открываю видео из поиска — блокировка
  рекламы не срабатывает, играет прямо на сайте Google»): debug-APK + CDP 9223,
  живой поиск Google. Причина — «▶»-миниатюра ролика YouTube в мобильной выдаче это
  кнопка плеера Google («Відтворити в Google»): видео играет В САМОМ ДОКУМЕНТЕ
  выдачи (адрес получает #sv=…), навигации нет — shouldOverrideUrlLoading /
  onPageStarted / DPURL молчат. Фикс — document-start пейлоад
  assets/duopulse/google-video.js (WebViewCompat.addDocumentStartJavaScript;
  рантайм без DOCUMENT_START_SCRIPT — тот же текст в onPageFinished): на
  страницах google /search|/url в главном фрейме capture-слушатель click (и
  Enter/пробел по role=button) гасит клик по «▶»-миниатюре или ссылке ролика
  YouTube и репортит console.log("DPYT:<id>") → onConsole → openVideoInPlayer;
  юнит-тесты пейлоада на скелете разметки выдачи — src/mobile/google-video.test.ts.
  12 проверок: выдача с [data-vid], пейлоад в документе, тап «▶» → встроенный
  плеер (хук __duopulseOpenVideo + омнибокс, оверлей спрятан, в logcat нет
  загрузки YouTube), «назад» → выдача без плеера Google, тап по заголовку,
  вкладка «Відео» (&udm=7), «Про цей результат» — не наш, Enter по
  сфокусированной миниатюре (живой keyevent 66), инкогнито-оверлей (приватный
  профиль) и возврат в обычный режим. Ловушки: плеер Google в выдаче узнаётся по
  #sv= в hash — НЕ по iframe youtube.com/embed (скрытый стаб 0×0 есть в выдаче
  всегда, старый маркер давал ложный «открывался»); «пейлоад не трогает» — по
  вызовам хука и репортам DPYT, а не по defaultPrevented синтетического клика
  (его ставит и сам обработчик Google). Результат —
  e2e/mobile/google-video-smoke-last-run.json (gitignore, рантайм-артефакт).

- `e2e/mobile/overlay-focus-smoke.mjs` — стенд ФОКУСА ВВОДА WEB-ОВЕРЛЕЯ мобильной
  ветки (карточка duopulse-349: находка этапа 3/4 duopulse-321 — проверка 8 стенда
  google-video падала «фокус=false»; жалоба «внешняя клавиатура/D-pad/пульт работают в
  оверлее только после тапа по странице»): WebView берёт Android-фокус только от тапа
  (так просит Chromium), показ оверлея его не запрашивал, а с моделью вкладок
  (duopulse-290) каждый новый адрес — НОВЫЙ WebView без фокуса (прежний, в фокусе от
  тапа, уходит в GONE). Фикс — MobileWebHelper.focusContent: показ (openUi/show),
  смена вкладки (activate + post в closeTab), GO омнибокса и чип закладки, касание
  контента (steal, поверх правки омнибокса); hide() фокус снимает; омнибокс в фокусе
  (пустая вкладка — клавиатура) не перебивается. ТРИ СЛОЯ фокуса WebView, обязательные
  к знанию для правок оверлея: (1) фокус вью ≠ фокус страницы — ранний requestFocus
  (рендер-виджет вкладки ещё не готов) даёт сфокусированное вью с
  document.hasFocus()=false, клавиши до страницы не доходят; тап и свайп фокусируют
  страницу, цикл фокуса окна (меню «⋮») и window.focus() — нет; лечит лесенка
  ensurePageFocus (document.hasFocus() через evaluateJavascript → clearFocus →
  requestFocus, 0/400/1500/4000 мс; повтор — только пока страница без фокуса, без
  мигания); (2) система возвращает фокус по умолчанию (restoreDefaultFocus — обход
  дерева от корня) UI-webview стартового экрана ПОД оверлеем — БЕЗ события потери
  фокуса у вкладки и секундами позже показа (холодный старт, +4,4 с после закрытия
  вкладки), когда лесенка уже отработала — страж фокуса
  ViewTreeObserver.OnGlobalFocusChangeListener на корне ОКНА (observer самого
  оверлея при attach сливается с оконным и обратно не снимается; снимается в
  teardown), бюджет 3 на показ/смену вкладки — страховка от «пинг-понга»; (3) в
  слушателе фокуса фокус не трогают — post. Стенд: debug-APK (env DP349_APK — чужой
  бинарник для A/B, иначе новейший по ВРЕМЕНИ из gen-выходов и builds/) + CDP 9223 +
  локальный HTTP-стенд 10.0.2.2:8949 (страница с полем, кнопкой, логом keydown/click и
  прокруткой; адрес — с уникальным ?r=). Состояние фокуса — с двух сторон: DOM
  (document.hasFocus/activeElement/лог клавиш через CDP) и Android (фокус вью — по
  иерархии окна; омнибокс и клавиатура — uiautomator/dumpsys input_method). Клавиши —
  настоящие keyevent'ы adb, тапы — только по нативной шапке в названных шагах. 13
  проверок: приложение поднято (перед сценой — синхронизация со стартовой страницей
  через uiautomator, ANR-диалог холодного старта закрывается «Wait»); открытие
  (mobile_web_open) — hasFocus=true БЕЗ касания (waitFocused до 5 с); вью в фокусе,
  омнибокс — нет; Enter по DOM-сфокусированной кнопке (сценарий «▶» выдачи) → keydown
  «Enter» + click; печать в DOM-сфокусированное поле (value); «⌂» прячет оверлей;
  системный «назад» возвращает с фокусом — клавиша, посланная при спрятанном оверлее,
  в скрытую страницу не ушла, следующая — дошла; «⋮» → «Новая вкладка» — омнибокс в
  фокусе и клавиатура всплывает (как раньше), WebView фокус НЕ взял; свайп по контенту
  пустой вкладки отдаёт фокус WebView; омнибокс → адрес → «Перейти» — странице;
  «назад» по исчерпании истории закрывает вкладку — соседняя активна и принимает
  Enter; logcat без крашей. A/B: APK до правки (2.0.26) — 5/13 (красны ровно
  фокусовые). ГРАБЛИ: фокус Android-вью — по иерархии окна (`dumpsys activity top`:
  у сфокусированного вью флаг F во второй группе; uiautomator помечает фокус
  виртуальным узлом контента и запаздывает после show/activate — проверки «вью в
  фокусе» по нему краснели при hasFocus=true); keydown.key от `input text` при
  сфокусированном редакторе подменяет IME («Unidentified», текст коммитится) —
  доказывать value и настоящими keyevent по НЕ-редактору; перед `hide()` снимать
  DOM-фокус поля (иначе `input text` при живом IME-соединении коммитится в скрытую
  страницу); show_ime_with_hard_keyboard=0 на шагах без клавиатуры, 1 — для
  «всплывает»; AVD обязан быть hw.keyboard=yes (свежий avdmanager даёт no + charmap
  qwerty2 — `input text` печатает мусор, стоит «Unidentified»); AVD пересоздают
  ПОСЛЕ полного выхода эмулятора — живой переписывает config.ini на выходе;
  холодный старт debug-сборки на загруженном эмуляторе (>5 с: свежая AVD с Play-образом
  фоном ест CPU) даёт системный ANR-диалог «isn't responding» поверх сцены — все
  проверки «оверлея нет» врут; ДВА скрипта на одном эмуляторе одновременно (второй
  делает pm clear/force-stop) — тот же ложный ANR. Результат —
  e2e/mobile/overlay-focus-smoke-last-run.json (gitignore).


- `e2e/page/docs-smoke.mjs` — стенд ПРОСМОТРЩИКА ДОКУМЕНТОВ WORD И ТАБЛИЦ
  EXCEL десктопа (этап 1 duopulse-264; таблицы — duopulse-359): debug-exe +
  CDP (порт 9240) + настоящий .docx (генерит библиотека docx из package.json;
  большой — несжимаемый hex ~700 КБ, провокация нескольких base64-кусков
  duopulse-260). 22 проверки: вкладка docs поднялась по argv (duopulse.exe
  "<файл>" — путь ассоциации Windows); docs.context отдаёт путь/имя по
  каноническому URL вкладки (duopulse://docs?src=… переживает рестарт
  сессии; инvoke через __TAURI_INTERNALS__); рендер docx-preview (заголовок
  в section.docx, снапшот __duopulseDocs); большой документ; .doc —
  legacy-подсказка «пересохраните в .docx» (ассоциацию .doc у Word не
  отбираем); таблицы Excel (duopulse-359, +7): «звірка.xls» с xlsx-начинкой
  (генерит makeXlsx на JSZip — общая зависимость с docx-preview) открылась
  ТАБЛИЦЕЙ по argv (Word/Excel различаются СОДЕРЖИМЫМ zip: word/document.xml
  vs xl/workbook.xml, не расширением), ячейки/общие строки/числа, дата
  серила по стилю книги → «30.12.2026», переключатель листов шапки,
  перерисовка при переключении, ✎ у таблиц скрыта, настоящий OLE .xls —
  подсказка «пересохраните в .xlsx»; single-instance форвард argv при живом
  окне — вторая docs-вкладка (SKIP по чужому мьютексу duopulse-163); этап 2
  (duopulse-265, +5): «✎» — editing=true с HTML mammoth в contentEditable;
  правка заголовка; «💾» — сохранение в исходный файл (байты на диске
  изменились, снапшот edited), страница перечитала (правка видна), cold-start
  повторно открывает сохранённый текст. Ловушки: CDP-порт —
  DUOPULSE_CDP_PORT (Core прокидывает аргументом через API, WEBVIEW2_* env
  не работает); страницы docs имеют ДВЕ CDP-цели (хром main + page-docs-N) —
  цель ищем хуком __duopulseDocs, не порядком; waitFor exitCode===0 фальшив
  в булевом контексте — второй экземпляр ждём событием exit; docx.Packer
  в WebView — toBlob, НЕ toBuffer (Node-only, «nodebuffer is not
  supported» — поймано смоуком 265). Парсер настоящих книг (duopulse-359,
  тесты src/docs/xlsx.test.ts): zip-имена БЕЗ УЧЁТА РЕГИСТРА
  («xl/SharedStrings.xml» генератора TDSheet — с заглавных); t="e" БЕЗ <v> —
  пустая ячейка, не «#ОШИБКА» (генераторы ставят error-плейсхолдеры на все
  пустые ячейки); кастомный numFmt ПЕРЕБИВАЕТ builtin того же номера
  (TDSheet переопределяет 51 числом «0.00;[Red]-0.00», builtin 51 — дата —
  без этого правила суммы «Звірки» показывались «20.06.1900»); стиль ячейки
  s — ИНДЕКС cellXfs, а не numFmtId; потолок строк таблицы в тестах урезают
  параметром (10k строк в happy-dom — минуты). Результат —
  e2e/page/docs-last-run.json (gitignore, рантайм-артефакт). Чистка —
  деревом (taskkill /T, грабли 239).

- `e2e/mobile/docs-smoke.mjs` — стенд ПРОСМОТРЩИКА .docx мобильной ветки
  (этап 1 duopulse-264): debug-APK + CDP 9223 (env APK — свежий
  debug-артефакт, стенд ставит сам: релиз подписан другим ключом);
  DuoPulse в обработчиках docx-минета (pm query-activities), VIEW-интент
  с content-URI MediaStore + грантом (паттерн video-release-smoke 179)
  открывает оверлей docx-preview (снапшот __duopulseMobileDocs: имя/
  статус/секции; текст в DOM, скриншот), «✕» закрывает, повторный VIEW
  при живом приложении (onNewIntent → poll) снова открывает, logcat без
  падений хелпера. Большой документ (~1.2 МБ) — busy-ретраи take и
  несколько кусков base64. Этап 2 (duopulse-265, +4): «✎» — editing с
  HTML mammoth в contentEditable; «💾» — content-URI MediaStore честно
  даёт noperm (grant VIEW — только чтение) → «Сохранить как…» через SAF
  CreateDocument: тап кнопки системного пикера по uiautomator-дампу
  (атрибуты <node> НЕ подряд — парсить каждый тег отдельно; кнопка
  «SAVE», API 36 EN), итог — savedAs «saved\t<имя>», размер на диске —
  `ls -l /sdcard/Download/` (5-е поле; `content query --projection` на
  API 36 — «Invalid column»). Результат —
  e2e/mobile/docs-smoke-last-run.json (gitignore, рантайм-артефакт).
  Скриншоты — %TEMP%/duopulse-264-*.png.

- `e2e/audit/user-walk.mjs` — стенд ПОЛЬЗОВАТЕЛЬСКОГО ПРОХОДА по десктопу (карточка
  duopulse-321): релизный exe (копия в %TEMP% вместе с DLL — чистка других стендов гасит
  только D:\DuoPulse\*; exe простого `cargo build --release` грузит UI с devPath — тогда
  стенд сам поднимает vite) + CDP (порт 9285, DUOPULSE_WALK_CDP_PORT) + локальный стенд
  (8985). A — разделы: хром, duopulse://start/newtab/history/settings/passwords/apps/
  diagnostics/incognito — скриншот (вид + страница целиком: внутренние скроллы сняты,
  captureBeyondViewport), lint вёрстки (безымянные кнопки, цели < 24 px, обрезанный текст,
  переполнение), ошибки консоли; B — омнибокс (подсказки — панель ?panel=suggest), звезда,
  окна 720 и 1600; C — клавиши: Ctrl+T/Ctrl+W синтетикой в UI и во внутренней странице
  (слушатель src/pages/hotkeys.ts), настоящие клавиши SendKeys с ALT-трюком (справочно —
  в безлюдном сеансе до вебвью могут не дойти); D — память: 4 цикла «6 тяжёлых вкладок →
  закрыть» + финал: дерево процессов duopulse.exe+msedgewebview2 (powershell-обход по
  ParentProcessId; ключи хеш-таблицы — строки: uint32/int32 даёт разные ключи), дескрипторы,
  куча UI после GC. ГРАБЛИ: скрытая внутренняя страница (вкладка в фоне) глотает
  Input.dispatchKeyEvent без ответа — цель для клавиш брать только visibilityState=visible;
  exe без соседних DLL падает 0xC0000135. Скриншоты — %TEMP%/duopulse-321/walk/*.png.
  Результат — e2e/audit/user-walk-last-run.json (gitignore). duopulse-341 —
  фаза «csp» (4 проверки): `security.csp` (tauri.conf.json) доставляется ЗАГОЛОВКОМ ответа
  tauri-протокола каждому `.html` app-origin (UI-webview, страницы `page-*`, панели) и только
  на РЕЛИЗНОЙ сборке (custom-protocol); в dev страницу отдаёт vite — проверки пропущены,
  `csp.mode = dev`. Слушатель securitypolicyviolation ставится на НОВЫЙ документ
  (addScriptToEvaluateOnNewDocument + перезагрузка UI-webview и каждой страницы — события до
  подписки не хранятся), отказы читаются и из Log.entryAdded (source «security»), и из
  повтора консоли через Runtime. Набор расширен страницами docs (docx-preview + правка
  mammoth) и viewsource (источник — вкладка page.html стенда), панелями меню/прокси/VPN.
  Проверки: «применён» (инлайн-скрипт вставкой и inline-обработчик не исполняются, блокировка
  подписана событиями script-src), «заголовок доставлен документам страниц», «нет нарушений на
  разделах»; красная — код выхода 1. A/B: exe 2.0.28 (csp: null) — краснеют три (применён, подпись блокировки, заголовок), «нет нарушений» остаётся зелёной.
  Мобильная ветка — без CSP (tauri.android.conf.json: явный `csp: null`, мерж RFC 7396;
  iframe-вкладки в UI-webview, проба IPC из iframe не закрыта — duopulse-351). ГРАБЛЯ:
  android-конфиг CRLF — `file` и grep через MSYS это скрывают, EOL определять байтами.
- `e2e/audit/user-walk-mobile.mjs` — то же для мобильной ветки (этап 3/4 duopulse-321):
  debug-APK (новейший по времени) + CDP 9223 + сервер хоста 10.0.2.2:8986; листы старта
  (крюки __duopulseShow* и DOM-кнопки #mMenu/#mSettingsOpen/#mTabsBtn), инкогнито, web-оверлей
  (screencap — нативная шапка; лист вкладок и «⋮» оверлея — нативными иконками шапки по content-desc и классу android.view.View дампа uiautomator: хук __duopulseShowTabs открывает лист в UI-webview ПОД оверлеем невидимым, а «назад» затем закрывает сам оверлей — duopulse-346), проба IPC из кросс-доменного iframe UI-webview
  (withGlobalTauri; отчёт страницы — POST на стенд + postMessage родителю, вывод verdict — duopulse-346), память (dumpsys meminfo, 4 цикла
  «6 оверлеев → Закрыть все»), logcat без крашей. Результат —
  e2e/audit/user-walk-mobile-last-run.json (gitignore).
  duopulse-348 — lint ЦЕЛЕЙ КАСАНИЯ: размер цели = ФАКТИЧЕСКАЯ зона попадания
  (elementFromPoint от центра кнопки в четыре стороны с бисекцией — видны невидимые
  расширения ::after и обёртки-label, которых нет в getBoundingClientRect), порог
  44 px (WCAG 2.5.5); «small» или перекрытие зон соседей — красный выход (rc 1).
  Сид (папка + 2 закладки — иначе lint не видит строки, ✎/✕, чипы и строку
  закладок), доплисты: перевод, вход в Aila, сортировка, split-правила VPN
  (split-режим без профиля Core не включает — правило добавляется честной кнопкой
  без профиля, блок раскрыт в DOM), лист вкладок со строкой. Цели карточки
  поимённо — report.touch / touchVerdict («Закрыть» настроек 26×26 → зона 44 с
  углами и сетка ряда; «Сортировка»/«+»; строка папки — настоящим кликом CDP по
  кромке пунктира; поле правила ≥ 36 px). ГРАБЛИ зон-псевдоэлементов (::after,
  секция в конце mobile.css): позиционируются от PADDING-BOX кнопки (рамка 1 px
  съедает расширение) и обрезаются контейнером со скроллом (.m-bmbar, .m-vpn-body)
  — за padding-box ряда не выйти; одна граница → нулевой размер; у .m-sheet-group
  ::before занят иконкой; инпуты псевдоэлементов не имеют — label-обёртка с padding
  и отрицательными полями либо честная min-height; align-self:stretch с
  отрицательными полями меняет высоту flex-ряда (высота содержимого = margin-box
  кнопки) — компенсировать полями соседей.
- `e2e/popups/popup-window.mjs` — стенд POPUP-ОКОН (карточка duopulse-322, жалоба
  «попытался оплатить по Google Pay — окно оплаты не загрузилось»; диагноз №1:
  каждый NewWindowRequested становился фоновой вкладкой с `window.opener === null`
  и пустым `window.name` — до правки 5/17): debug-exe + CDP (порт 9262,
  DUOPULSE_CDP_PORT) + локальный HTTP-стенд (8952: открывшая страница и страница
  popup с самоотчётом). 18 проверок (0–17): popup с фичами — окно, а не вкладка;
  `window.open` вернул окно; `window.opener` указует на открывшую страницу;
  `window.name` сохранён; postMessage в обе стороны; размер = запрошенный;
  Chrome-идентичность первого запроса (httpLog ua/ch); `window.close()` шимом
  закрывает (closed в opener); target=_blank и `window.open` без фич —
  по-прежнему вкладки; popup из инкогнито-вкладки — с opener и в
  ИНКОГНИТО-среде (duopulse-324: проверка 14 ужесточена до «чужое
  хранилище» — вкладка инкогнито пишет свой ключ, popup видит его, общий
  профиль — нет); родной `window.close()` мимо шима ловит страховка
  WindowCloseRequested; консоль без ошибок. duopulse-325 (+3, 8a–8c): JS-навигатор согласован с проводом — brands вкладки и popup без «WebView2» и равны брендам sec-ch-ua запроса документа popup и fetch-подресурсов обоих (до правки: JS «Microsoft Edge WebView2», подресурсы — с брендами WebView2 при Chrome-брендах у документа), getHighEntropyValues/поверхность (instanceof, toString-тег, пустые свои свойства, геттер и метод «native code», геттер на прототипе — navigator без своих свойств); бренды worker'а вкладки — справочно в extra 8c (init-скрипты в worker'ах не исполняются, вызов Emulation без прикреплённой сессии DevTools до них не доходит — известная граница); A/B DUOPULSE_CHROME_IDENTITY=0 — 8a–8c краснеют. duopulse-326 (+3, 18a–18c): канал контентного бандла popup → Core — WebView2 после put_NewWindow не подключает ПЕРВОМУ настоящему документу окна chrome.webview.postMessage → WebMessageReceived (сообщения не получает никто: ни Core, ни opener; Core → страница и следующие документы работают; отмена первого перехода с повтором, toggle IsWebMessageEnabled и поздняя регистрация обработчика НЕ лечат — замер пробником); фикс — init-скрипт content/popup-ipc-shim.js первым в popup: сообщения бандла (JSON с полем duopulse) уходят POST на адрес-маркер popup::IPC_ENDPOINT (хост .invalid — без перехвата наружу уходит только DNS-вопрос), Core перехватывает запрос в install_request_blocker и передаёт handle_content_message (общий с WebMessageReceived вкладок); страница popup'а зовёт m0-badge и cosmetic тем же postMessage, что бандл, инкогнито-popup — вторым отчётом страницы заголовком вкладки. A/B DUOPULSE_POPUP_IPC=0 — 18a–18c краснеют. duopulse-337 (+5, 19–19d): первый запрос ВКЛАДКИ — Chrome-идентичность: вкладка с адресом сайта создавалась сразу с адресом, навигация обгоняла обработчики Core (with_webview — сообщение в главный поток) и первый запрос уходил с UA с Edg/ и брендами WebView2; теперь webview рождается на about:blank и уходит на адрес из замыкания ПОСЛЕ обработчиков (инкогнито с адресом, ленивые, фоновые, app-окна), родовой about:blank запись вкладки не трогает. Проверки по httpLog (первый запрос /opener.html стартовой ленивой вкладки — путь materialize; инкогнито-вкладки с адресом; все документы стенда из webview — отличаем от самофетча Core не по client hints (с duopulse-339 они у Core те же, что у вкладки), а по Accept-Encoding: вебвью — «gzip, deflate, br, zstd», ureq — «gzip»; при живой вкладке Core документ не запрашивает вовсе) и по снимкам tabs:updated «медленной» (/slow.html) новой вкладки — about:blank не мелькает в баре. A/B DUOPULSE_DEFERRED_START=0 — 19/19b/19d краснеют. ГРАБЛИ: закрытое окно роняет его
  CDP-сокет — соединение popup держать до конца фазы; закрывать вкладку по
  адресу (URL до « | »), а не по заголовку — заголовок с «popup.html» был у
  самой открывшей вкладки; фаза инкогнито читает отчёт заголовком вкладки
  (document.title → tabs.list) — не зависит от среды цели CDP; обёртка
  `phase` (упавшая фаза — одна красная строка, прогон идёт дальше) обязательна
  — без неё стенд падает «phase is not defined» после проверки 10 (поймано
  duopulse-324); WEBVIEW2_USER_DATA_FOLDER стенда заставляет WebView2
  игнорировать явный data_directory (см. стенд e2e/incognito). Результат —
  e2e/popups/popup-window-last-run.json (gitignore, рантайм-артефакт).
- `e2e/incognito/isolation-smoke.mjs` — стенд ИЗОЛЯЦИИ ИНКОГНИТО-ВКЛАДОК
  (карточка duopulse-324, находка по ходу duopulse-322: инкогнито-вкладка
  читала localStorage общего профиля): debug-exe или релизный exe аргументом
  + CDP (порт 9267, DUOPULSE_CDP_PORT) + локальный HTTP-стенд (8954): страницы
  САМООТЧИТЫВАЮТСЯ серверу (fetch POST /report: localStorage, document.cookie,
  маркер `__DUOPULSE_INCOGNITO__`, window.opener) — цель CDP инкогнито-вкладки
  не нужна; управление — `window.__duopulse.tabs.{open,list,close}` из
  UI-webview (debug — localhost:5173, релиз — tauri.localhost). 14 проверок:
  общий профиль записал ключ и куку; инкогнито не видит их (ключ null);
  маркер инкогнито; браузерный процесс один (InPrivate в общей среде — второй
  процесс прежней схемы не нужен); своя запись инкогнито; вторая
  инкогнито-вкладка видит запись первой; обычная вкладка не видит запись
  инкогнито (новая и уже открытая — по CDP); popup из инкогнито — в
  инкогнито-среде (запись инкогнито, opener, окно — не вкладка); после
  закрытия всех инкогнито-вкладок профиль чистый (с паузой и СРАЗУ); общий
  профиль цел; popup из обычной вкладки — в общем профиле (контроль 322); без
  ошибок на страницах. A/B: релиз 2.0.24 (код до правки) — 8/14. ГРАБЛЯ
  диагностики: WEBVIEW2_USER_DATA_FOLDER (её ставят все стенды против
  0x8007139F рядом с работающим DuoPulse хозяина) заставляет WebView2
  игнорировать ЯВНЫЙ data_directory — все среды процесса падают в один
  каталог, изоляция отдельной user data folder в стендах ненаблюдаема (оттого
  замер 322 «видел» общее хранилище). Инкогнито теперь — InPrivate
  (IsInPrivateModeEnabled) независимо от каталога. Результат —
  e2e/incognito/isolation-last-run.json (gitignore, рантайм-артефакт).
- `e2e/popups/google-pay-live.mjs` — живой стенд НАСТОЯЩЕЙ кнопки Google Pay TEST
  (карточка duopulse-322, жалоба «окно оплаты не загрузилось, OR_BIBED_15»):
  debug-exe или релизный exe + CDP (порт 9278) + локальный «магазин» (8968: pay.js,
  кнопка, в её onClick — loadPaymentData, как у настоящего магазина). 9 проверок:
  кнопка отрисована/isReadyToPay; pay.js предоткрыл экран загрузки /gp/p/loading с
  фичами окна (window.open width=600,height=600, имя gp-js-popup-*); магазин вызвал
  loadPaymentData; окно — popup-ОКНО с window.opener и именем; ушло с /loading на
  лист оплаты (/gp/p/ui/pay) или вход в Google (accounts.google.com — финал для
  незалогиненного профиля, дальше стенду без аккаунта хода нет); финальная страница
  отрисована и без маркеров ошибки (OR_BIBED / «A apărut o eroare»); opener жив
  после перехода; журнал магазина без loadPaymentData REJECT; консоль окна без
  исключений. Снимки: окно — CDP, экран через 4 с и 12 с после клика (окно
  приложения на переднем плане — ALT-трюк, паттерн bm-hover).
  МЕХАНИКА pay.js (чтение исходников 25.12.2026): кнопка при клике только зовёт
  onClick — поток покупки стартует ВЫЗОВОМ магазина loadPaymentData; без него окно
  стоит на /loading и через ~5,5 с само показывает ошибку (jserror ha`pB6Zqd).
  ГРАБЛЯ 24.12–25.12: стенд не звал loadPaymentData → «Google Pay падает внутри
  скрипта Google, ограничение платформы WebView2 без Payment Request API» — НЕВЕРНО;
  popup-фикс 322 (2.0.15) жалобу решил: релиз 2.0.16 — 9/9 (окно через 0,36 с,
  лист через 0,2 с). Payment Request API в WebView2 нет — pay.js идёт
  popup-потоком (mode 2), как Firefox/Safari; «hosted»-поток (mode 5, лист браузера
  по paymentRequest.show()) — только Edge/Chrome. Тупик проверен: флаг
  --enable-blink-features=PaymentRequest API в WebView2 включает, canMakePayment →
  true, mode 5, но листа (UI браузера) нет — в продукте не используется.
  Референсы: `--edge` — настоящий Edge (hosted, mode 5), `--edge-nopr` — Edge с
  отнятым PaymentRequest (popup-поток, тот же вход в Google, что DuoPulse).
  ГРАБЛИ стенда: headless-Edge после прогона может остаться живым (taskkill /T не
  гарантирован) и держать 9278 — следующий прогон цеплялся к чужому браузеру; Edge
  берёт свободный порт на прогон, свои экземпляры убиваются по маркеру профиля
  dp322-live-* (обычный Edge пользователя не трогается); в Edge auto-attach
  (waitForDebuggerOnStart) — сниппет встаёт раньше скриптов окна, слушатель
  подписывается ДО setAutoAttach (иначе цель «магазина» теряется); идентичность
  браузера (UA, client hints, window.chrome) на выбор потока не влияет — проверено.
  Результат — e2e/popups/google-pay-live-last-run.json (gitignore, рантайм-артефакт).

- `e2e/shell/file-open-activate.mjs` — стенд ПОДНЯТИЯ ОКНА ПРИ ОТКРЫТИИ ФАЙЛА
  ИЗ ПРОВОДНИКА (карточка duopulse-333, жалоба «открываю видео/изображение —
  DuoPulse не раскрывается, а стоит свёрнутым в трее; открываю сам — файл
  внутри уже открыт»): трея у DuoPulse нет — окно просто СВЁРНУТО, а второй
  экземпляр (duopulse.exe <файл>) форвардил argv живому, тот открывал вкладку
  и звал show()+set_focus(): SW_SHOW свёрнутое окно не разворачивает, а tao
  set_focus для свёрнутого — пустая операция (`if is_visible && !is_minimized
  && !is_foreground`); спрятанное ИЗВНЕ окно (утилиты «свернуть в трей» зовут
  SW_HIDE мимо tao) show() тоже не поднимал — флаг «видимо» у tao остаётся.
  Фикс — activate_main_window (main.rs): свернутое unminimize → show →
  спрятанное ShowWindow напрямую → set_focus; при закрытом main файл —
  первой вкладкой. Стенд: релизный exe аргументом (UI вшит, vite не нужен;
  по умолчанию src-tauri/target/release/duopulse.exe), single-instance ВКЛЮЧЁН
  (чужой duopulse.exe держит мьютекс → SKIP всего стенда, duopulse-163), живой
  экземпляр в изолированном APPDATA + CDP (порт 9266, DUOPULSE_CDP_PORT);
  состояние окна и команды — Win32-помощник e2e/shell/win-state.ps1 (find по
  pid+заголовку, state = IsIconic/IsWindowVisible/IsZoomed/
  GetForegroundWindow/rect, min — WM_SYSCOMMAND SC_MINIMIZE как кнопка,
  max/restore/hide, form — окно PowerShell «чужой передний план»); второй
  экземпляр — PNG с кириллицей и пробелом в имени. 13 проверок: фон (окно сзади
  → на переднем плане), свёрнутое (→ развёрнуто, видимо, впереди, геометрия
  прежняя), развёрнутое на весь экран и свёрнутое (→ снова IsZoomed + впереди),
  спрятанное SW_HIDE (→ видимо, впереди), все 4 файла — вкладками живого
  экземпляра (цели CDP /json с file:-адресом), второй процесс не поднимался,
  чистка. A/B: на exe 2.0.21 краснеют 6–10. ГРАБЛИ: у свёрнутого окна
  GetWindowRect = -25600 (не геометрия — до сворачивания запоминаем отдельно);
  ps()-вызовы — с таймаутом. Попутно (первый прогон стенда): backup.bat висел
  намертво на битых симлинках jniLibs/*/libduopulse_lib.so после ночной
  чистки target (robocopy повторял чтение до 1 000 000 раз по 30 с) —
  `/XD jniLibs /R:2 /W:2`, копия снова проходит за секунды. Результат —
  e2e/shell/file-open-activate-last-run.json (gitignore, рантайм-артефакт).

- `e2e/mobile/header-live-smoke.mjs` — стенд ЖИВОГО ОБНОВЛЕНИЯ ШАПКИ
  web-оверлея (карточка 212): debug-APK + CDP 9223 + wg-stand; состав ряда 1
  (бейдж вкладок/«⬇»/щит VPN — нативные Kotlin-вьюхи, читаются uiautomator-
  дампом по content-desc) обновляется пингом mobile_web_header_ping без смены
  адреса оверлея. 10 проверок: закрытие видео-вкладки DOM-кликом листа при
  ВИДИМОМ оверлее (лист под оверлеем невидим, но DOM жив — единственный путь
  «без смены адреса») убирает «⬇», бейдж уменьшается (модель вкладок 290:
  страница оверлея сама вкладка — 2→1, duopulse-291), logcat подтверждает
  живой переопрос
  (header-state с новым составом); тоннель wg-stand вкл/выкл (VPN-команды —
  аргументы под ключом params, use_profile поднимает/гасит) двигает щит;
  спрятанный оверлей (тап «Вкладки» шапки — hide) при изменении счёта даёт
  «header-ping: … спрятан» БЕЗ новых header-state (пустых переопросов нет).
  Результат — e2e/mobile/header-live-smoke-last-run.json (gitignore,
  рантайм-артефакт).

- `e2e/mobile/web-tabs-smoke.mjs` — стенд ВКЛАДОК WEB-ОВЕРЛЕЯ мобильной
  ветки (карточка duopulse-290, жалоба «не могу открыть несколько вкладок,
  и если зашёл на страницу — нет меню закладок сверху, они только при
  старте»): debug-APK + CDP 9223 + локальный сервер (10.0.2.2:8898), три
  страницы-заглушки (фазы 6–6d — duopulse-335, фоновое открытие). 56
  проверок: open — новая вкладка (зеркало
  __duopulseMobileTabs.webTabs, бейдж шапки), «⌂» прячет оверлей и страница
  остаётся вкладкой, вторая страница — вторая вкладка (первая НЕ
  перезагружена: тот же performance.timeOrigin, пометка и поле целы), лист
  вкладок из шапки — web-строки «🌐 заголовок», выбор строки возвращает
  вкладку тем же документом, долгое нажатие на ссылку (input swipe 900 мс)
  → «Открыть в новой вкладке» → новая вкладка с адресом ссылки — с
  duopulse-335 ФОНОМ (пожелание «открывалось в новой вкладке, но не
  переходило в неё»): перехода нет (адрес активной прежний, оверлей на
  экране, документ активной не тронут), фоновая грузится в фоне (заголовок
  в зеркале листа, бейдж шапки «3»), выбор в листе шапки показывает её;
  фазы 6c/6d (сценарий «набираю вкладки с главной YouTube и смотрю
  потом»): ссылка «видео YouTube» (#lyt на каждой странице-заглушке) из
  того же меню — ленивая вкладка встроенного плеера (iframe не грузится,
  плеер не поднимается, бейдж оверлея «4» живьём через header-ping,
  заголовок — название видео из player-ответа duo_yt_player), выбор в
  листе поднимает плеер, системный «назад» возвращает на страницу, ✕
  листа закрывает видео-вкладку (дальнейшие шаги считают только
  страницы), «назад» со старта возвращает оверлей; «⋮» →
  «Новая вкладка» (пустая вкладка, омнибокс в фокусе — клавиатура),
  «назад» на пустой закрывает её, ☆ страницы → чип в строке закладок шапки,
  тап по чипу — адрес в ТЕКУЩЕЙ вкладке, «Закладки под адресом» выкл/вкл —
  ряд шапки исчезает/возвращается пингом, ✕ листа закрывает по id,
  «назад» по исчерпании истории закрывает вкладки до нуля (оверлей
  разобран, приложение живо), «Закрыть все», вход в инкогнито, logcat без
  крахов. ГРАБЛИ: нативные иконки шапки uiautomator отдаёт классом
  android.view.View (не именем подкласса) — отличать от одноимённых
  DOM-кнопок старта (android.widget.Button) по классу; чипы искать только
  ВЫШЕ WebView оверлея; mobile_web_tabs возвращает JSON-СТРОКУ (парсить);
  коннект к мёртвой CDP-цели без таймаута вешает стенд; клавиатура на AVD с
  hw.keyboard — флаг show_ime_with_hard_keyboard=1 на прогон (паттерн
  335: AVD duopulse-e2e после пересоздания avdmanager'ом (pixel_7,
  android-36 google_apis_playstore x86_64) имеет 2 ГБ RAM — lowmemorykiller
  убивает приложение на первом старте (signal 9): в config.ini
  hw.ramSize = 4096; зависший экземпляр стенда прошлой сессии держит порт
  8898 и дерётся за эмулятор («UI-webview не найден», EADDRINUSE) — убивать
  node-процессы с web-tabs-smoke в CommandLine перед прогоном;
  250/256), восстановление в process.on("exit"); APK — новейший по ВРЕМЕНИ
  из gen-выходов/builds (env DP290_APK). Поймала правку: омнибокс в
  «правке» (пустая вкладка) не показывал адрес страницы, открытой чипом.

- `e2e/mobile/star-picker-smoke.mjs` — стенд ШИТА ВЫБОРА РАЗДЕЛА ЗАКЛАДКИ
  web-оверлея (карточка duopulse-307, жалоба «добавляет закладку сразу в
  общий раздел — не даёт выбрать»): debug-APK + CDP 9223 + локальная страница
  (порт 8942); группы теста создаёт через invoke UI-webview (history_group_add,
  тот же HistoryStore, что JNI). 24 проверки: тап ☆ шапки и пункт «В закладки»
  меню «⋮» на незакладанной странице открывают нижний лист (заголовок+адрес
  страницы, дерево групп с отступами подгрупп, «(по умолчанию)» у «Избранного»,
  «Новая группа…» с диалогом ввода), выбор группы пишет закладку В ГРУППУ (в
  «Избранном» её нет — суть жалобы), чип строки шапки только у дефолтной
  (выбранная группа — ПАПКА строки), снятие тапом по залитой звезде, отмена
  «назад» не закладывает, «Новая группа…» → диалог → закладка в новой,
  пункт меню снимает/спрашивает; duopulse-309 (жалоба «нет скроллинга — вниз
  не пройти и добавить в нужный раздел; вложенность не видно»), фаза I (+6,
  P18–P23): сид 20 групп (14 корней + дерево глубины 3 со всеми видами
  направляющих; потолок глубины — MAX_GROUP_DEPTH = 3, группа глубины 4 в
  Core не создаётся), список — android.widget.ScrollView scrollable="true", до
  прокрутки низ дерева вне списка, живой свайп (adb input swipe внутри границ
  ScrollView из дампа) доводит до последней строки, шапка и «Новая группа…»
  на прежних y (закреплены вне прокрутки), отступ строк — ГЕОМЕТРИЕЙ (левые
  границы TextView растут на 22 dp·dpr за уровень; текст строк — чистое имя,
  без префикса «· »), путь раздела — в content-desc строки, тап раздела
  глубины 3 — закладка в нём; A/B: на APK до фикса (1.1.49) P4 и P19–P23
  падают. Скриншоты шита — %TEMP%/duopulse-309-sheet-{top,bottom}.png.
  ГРАБЛИ: кнопки AlertDialog uiautomator отдаёт
  КАПСОМ («СОЗДАТЬ ГРУППУ» — allCaps-стиль) — матчить без регистра; пункты,
  исчезающие после тапа (меню/«Новая группа…»), тапать tapVanish (тап до
  исчезновения) — tapWhere после успешного тапа не находит текст и возвращает
  ложно-красный при сработавшем действии; adb input text — только ASCII;
  полный logcat -d > 1 МБ — maxBuffer у adb-хелпера + читать хвост (-t);
  «строка видна» — центр её bounds внутри границ ScrollView (обрезанные
  кромкой строки в дамп не попадают); скриншот — screencap на /sdcard + adb
  pull (бинарный вывод через utf8-хелпер adb портится).
  Результат — e2e/mobile/star-picker-smoke-last-run.json (gitignore,
  рантайм-артефакт).

- `e2e/mobile/instagram-smoke.mjs` — стенд INSTAGRAM БЕЗ ВХОДА в web-оверлее
  мобильной ветки + строки закладок шапки (карточка duopulse-294, жалобы
  «ввожу строку instagram.com/share/… — даже просмотреть не могу, хочет чтоб
  я залогинился; чаще всего нужно в android-версии» и «меню закладок на
  страницах не такое, как на старте — сделай одинаковым»): debug-APK + CDP
  9223 + ЖИВОЙ Instagram (share-ссылка по умолчанию — из жалобы; код
  публикации стенд узнаёт тем же публичным oEmbed, что и MobileInstagram) +
  локальная страница-регресс (10.0.2.2:8893). 26 проверок: посторонний адрес
  открыт как есть; ☆ страницы → чип строки шапки (текст читается нативно),
  long-press живым пальцем (input swipe 700 мс) → меню закладки старта
  (открыть в новой вкладке / переименовать / удалить), удалить — чип ушёл
  после возврата на страницу; share из омнибокса → оверлей на ЭМБЕДЕ
  (/embed/captioned/), автор в тексте, `<video src>` = адрес CDN; logcat
  instagram: share → oEmbed; пейлоад __duopulsePageVideo = src `<video>`, имя
  «автор код»; «⬇» шапки (content-desc «Скачать: аудио, видео или субтитры»);
  ⋮-меню с «⬇ Скачать видео» и «↗ Открыть страницу Instagram»; тап скачать →
  файл в Movies/DuoPulse (> 1 МБ, сигнатура ftyp), пилюля «⬇ Сохранено:»,
  logcat page-video: сохранено; выход из эмбеда пунктом меню — обычная
  страница (instaSkip, без цикла); кука sessionid → обычная страница, снята
  — снова эмбед; logcat без крахов. ГРАБЛИ: правило origin у
  addDocumentStartJavaScript — БЕЗ пути («https://www.instagram.com/*» WebView
  отвергает «is invalid» — пейлоад молча не регистрировался, поймано первым
  прогоном); «назад» на странице = история (уводит с эмбеда) — пункты меню
  искать без него; каталога Movies/DuoPulse до первой загрузки нет (ls
  падает — обёрнуто); adb-вызовы с таймаутом (зависший эмулятор вешает
  стенд). Результат — e2e/mobile/instagram-smoke-last-run.json (gitignore,
  рантайм-артефакт). Скриншоты — %TEMP%/duopulse-294-*.png.

- `e2e/downloads/instagram-embed-smoke.mjs` — стенд INSTAGRAM БЕЗ ВХОДА на
  ДЕСКТОПЕ (карточка duopulse-294, паритет MobileInstagram): debug-exe + CDP
  (порт 9247, env DUOPULSE_CDP_PORT) + ЖИВОЙ Instagram (код публикации стенд
  узнаёт тем же публичным oEmbed). 6 проверок: share-ссылка вкладкой → адрес
  ушёл на /embed/captioned/ и <video src> = адрес CDN, автор в тексте;
  прямая ссылка публикации извне → эмбед (ДРУГАЯ вкладка — исключение по id
  цели, первая тоже подходит под предикат); переход ИЗНУТРИ Instagram на
  страницу публикации — без заворота (referrer, цикл); панель «Скачать»
  (download_begin, прямой путь duopulse-297 — yt-dlp/deno в песочнице НЕТ) →
  файл в песочнице загрузок: кодек КОПИЕЙ, ≥720px, ~111 с. ГРАБЛИ: эмбед
  отдаёт вариант по клиенту — десктопу vp9 1080×1920, мобильному h264
  720×1280 — кадр с мобильным не сверять; песочница APPDATA + загрузки в
  %TEMP%, в системный Downloads ничего не пишем; чистка — деревом
  (taskkill /T, грабли 239), чужой exe не трогаем (фильтр по
  ExecutablePath). Результат —
  e2e/downloads/instagram-embed-last-run.json (gitignore,
  рантайм-артефакт).

- `e2e/downloads/av-sync-smoke.mjs` — стенд ЦЕЛОСТНОСТИ СКАЧАННОГО ВИДЕО
  (карточка duopulse-334, жалоба «скачанный фильм в какой-то момент
  притормаживает, а потом субтитры и звук не совпадают; качал несколько серий
  сразу»): диагноз — прямой путь качает HLS ffmpeg'ом копией, а его демуксер
  при сбое сегмента (5xx/обрыв/таймаут CDN — при параллельных загрузках
  обычное дело) повторяет запрос БЕЗ ПАУЗЫ и затем молча ПРОПУСКАЕТ сегмент
  («failed too many times, skipping», код выхода 0; обрезанный принимается
  как есть — «Stream ends prematurely»): в файле дыра на длину сегмента — у
  раздельных плейлистов видео/звука только в одной дорожке (картинка
  замирает, звук и субтитры уходят вперёд). Опции повтора с паузой ffmpeg до
  сегментов HLS не доносит (reconnect*/seg_max_retry — по исходникам hls.c/
  http.c и пробником; seg_max_retry на не-HLS вход роняет ffmpeg — «Option
  not found»). Фикс — Core: download/integrity.rs (скан пакетов ffprobe:
  скачок DTS > 0,5 с видео / 0,3 с звук = дыра; маркеры stderr) и повтор до
  3 попыток с паузой 4 с (та же потеря дважды подряд — свойство источника,
  принимаем; разные — ошибка «Файл скачан с потерями», файл оставлен,
  запасной путь yt-dlp итог не подменяет); путь yt-dlp —
  --abort-on-unavailable-fragments + --fragment-retries 10 + --retry-sleep
  exp=1:8 (форма «fragment:exp=…» в yt-dlp 2026.10 на повторы фрагментов НЕ
  действует) и та же проверка файла. debug-exe + vite + CDP (порт 9264,
  DUOPULSE_CDP_PORT) + локальный HTTP-стенд (8966+) со сбоями сегментов по
  «проходам». 14 проверок: A/B прежние аргументы ffmpeg → код 0 и дыра 4 с;
  чистая — без повторов; сбой на 1-й попытке → перекач → цел; пауза ≥ 4 с;
  та же потеря дважды → принята (2 прохода); разные трижды → ошибка с путём
  файла; миксованный плейлист; обрезанный сегмент; yt-dlp (og:video): 3
  отказа пережиты, паузы повторов 1 с/2 с. ГРАБЛИ: spawnSync глушит event
  loop — сервер стенда не отвечает (процессы только async); проход = запрос
  первого сегмента ПОСЛЕ сегментов середины ролика (ffprobe перед ffmpeg
  читает первые сегменты — сбой подсаживать не раньше 3-го); после ошибки
  прямого пути в дело вступает yt-dlp и на странице с <video src> качает
  превью-клип — потому потеря = итог без запасного пути. Результат —
  e2e/downloads/av-sync-smoke-last-run.json (gitignore,
  рантайм-артефакт).

- `e2e/subs/embed-subs-probe.mjs` — стенд ДОРОЖЕК СУБТИТРОВ ПЛЕЕР-ФРЕЙМОВ
  кино-сайтов (карточки 199/225): живая страница фильма uakinogo.io; таб
  плеера №2 (data-provider="1", дефолт стенда) включает OOPIF api.embf.net,
  в чьём инлайн-конфиге makePlayer лежат подписанные .vtt (Eng. full/Укр./
  Рус.); DUOPULSE_E2E_PROVIDER=0 — ДЕФОЛТНЫЙ таб «Смотреть онлайн» =
  cinemar.cc (duopulse-225): дорожек в разметке нет — агент фрейма
  перехватывает обёрткой XHR ответ POST /api/playlist/load (субтитры
  принадлежат ДУБЛЯЖУ: дефолтный дубляж может идти без них — стенд сам
  открывает список дубляжей и выбирает DUOPULSE_E2E_DUB, по умолчанию
  «Дубляж (TVShows)»); агент бандла во фрейме (init-script исполняется во
  всех фреймах, WebMessage-канал туда не достаёт) пересылает дорожки/часы/
  файлы top-документу window.postMessage, топ-бандл заводит виртуальное
  видео (iframe = геометрия плашки, прокси = часы движка), .vtt грузит агент
  фрейма (CDN подписан под origin плеера, топу CORS запрещён); 6 проверок:
  OOPIF-таргет, агент во фрейме, дорожки в топ-бандле (>=1, есть
  DUOPULSE_E2E_LANG=en), авто-дуо из дорожек плеера (duopulse-232: video-auto
  поднимает ДВЕ строки en+ru без облака), загрузка дорожки (cues>100) и
  реплики по плашке со сменой текста (часы идут); перевод дорожки — soft;
  фаза duopulse-254 (venom-семья, PROVIDER≠0): нативные сабы САМОГО плеера —
  VenomPlayer держит дорожки <track> и восстанавливает выбранную из
  localStorage «player.cc» на каждом старте (кэпция рендерилась РЯДОМ с нашим
  дуо — жалоба «в англ. дубляже шли рус/англ отдельно + две наши»);
  воспроизведение: при выкл. дуо clear-хук + запись player.cc (сырая метка
  <track> — с суффиксом «- N», наш парсер хранит без) + location.reload()
  фрейма → плеер сам поднимает дорожку (showing, скриншот native-on);
  selectTracks(en+второй) → агент фрейма гасит (showing нет, nativeBlank=true,
  скриншот blanked); повторный clear → нативный показ возвращается. После
  reload OOPIF-сессия CDP может умереть — пере-аттач по Target.getTargets.
  Результат — e2e/subs/embed-subs-last-run.json (gitignore, рантайм-артефакт).
- `e2e/subs/hdrezka-subs-probe.mjs` — стенд СУБТИТРОВ PlayerJS/CDN-ПЛЕЕРА
  hdrezka-семьи в ТОП-документе (карточка 276, mentalist-hdrezka.net: плеер —
  обычный <video> на самой странице, НЕ OOPIF; дорожки — инлайн-конфиг
  `"subtitle":"[Русский]<подписанный .vtt>,[English]…"` + карта subtitle_lns,
  эскейпы \uXXXX\/; парсер parsePlayerjsSubtitles, путь добычи «playerjs-site»,
  .vtt грузит сам топ прямым fetch — voidboost отдаёт ACAO:*, relay фрейма
  не нужен): 7 проверок — страница эпизода, детект <video> (videoKey),
  список конфига (en+ru), авто-дуо ДВЕ строки без облака (cues>50),
  реплики по плашке при playback (muted-playback WebView2 + честный жест
  по обложке «Смотреть»; CDP-клики плеер игнорирует — стенд стартует
  видео сам: muted video.play() + seek в середину), нативные сабы плеера
  не дублируют плашку (showing нет), дубляж-озвучка без поля subtitle —
  canTracks=false (список не врёт). Озвучка «Оригинал (+субтитры)»
  (/238-subtitles/) несёт дорожки en+ru, «Дубляж русский» — без них;
  подписи URL короткоживущие — свежие на каждой загрузке страницы.
  Результат — e2e/subs/hdrezka-subs-last-run.json (gitignore,
  рантайм-артефакт). Скриншоты — %TEMP%/duopulse-276-*.png.
  duopulse-305 (+2 проверки: 5f — чужих пар нет в плотной выборке, по таймингам самих .vtt;
  5g — рассинхрон границ 1–1,5 с даёт одну смену в центре, тот же seek-пробор, что 5e;
  5b держит только перекрывающиеся пары, момент пробы — с запасом до центра
  следующей группы границ): движок — окно 1000 → 1500 мс, партнёр границы ближайший
  (монотонное попарное сопоставление), просроченная строка не висит рядом с чужой
  фразой. A/B старого/нового движка на скачанных .vtt: чужих пар 35–45 с → 0 за серию.
- `e2e/adblock/hdrezka-ads-probe.mjs` — стенд РЕКЛАМЫ hdrezka + САМООБУЧЕНИЯ
  адблока (карточка duopulse-314, жалоба «hdrezka опять начала выскакивать в
  начале реклама — они поменяли алгоритм»): debug-exe + CDP (порт 9258), живой
  mentalist-hdrezka.net. Диагноз карточки: преролл теперь ЦЕПОЧКА фолбэков
  VAST — resNN.traffer.net (в duopulse-sites с 190) → beloboka.link (ротатор)
  → ads.adsvelio.com/vast → креатив video/mp4 с разовых хостов под маской
  «cover.png» (hg.korotinushka.org). Две фазы, каждая — свой процесс со свежим
  профилем (порядок: ждём ready движка по статусу UI, ЛИШЬ ПОТОМ перезагружаем
  вкладку с включённым Network — сеть преролла hdrezka стреляет по жесту, не
  по загрузке документа): A «статика» — списки по умолчанию: duopulse-sites
  несёт раздел hdrezka (>=27 правил), новой сети не проходит ни байта
  (CDP-успехов 0 + RUM transferSize=0), преролл не показан (маркер «Реклама/
  Пропустить» ни в одном сэмпле), контент играет честным жестом по обложке
  (паттерн hdrezka-subs: clickCenter + muted-фолбэк); B «самообучение» —
  прод-модель «сайт сменил сеть»: DUOPULSE_ADBLOCK_LISTS с живыми EasyList/uBO
  БЕЗ вшитых (sites/compat/tubes/quickfix не входят; с 27.12 стенд сам
  качает живые тексты и вырезает строки с хостами цепочки — первую ступень
  www.serv01001.xyz уже знают сами EasyList/uBO, с ней цепочка не стартует
  и B молча пропускается) — преролл ИГРАЕТ,
  детектор content/ad-learn.ts (играющее короткое видео + маркер → WebMessage
  «ad-learn» → AdblockService::learn_ad_hosts дописывает duopulse-learned.txt
  и подменяет крошечный learned-движок) выучивает хосты: duopulse-learned в
  adblock.status (rules>0, псевдо-источник «learned:»), файл в профиле с
  чужими хостами (с duopulse-342 каждое правило — `||host^$domain=<сайт-
  докладчик>`, проверка B1c); ПЕРЕЗАГРУЗКА страницы — выученные хосты не отвечают (ни
  2xx, ни байта), blockedTotal растёт, преролл не повторяется, контент играет.
  ГРАБЛИ: преролл hdrezka играет в ОТДЕЛЬНОМ <video> (контентный стоит на
  паузе) — зонд ВСЕХ видео документа, как в детекторе; блоки WebResourceRequested
  невидимы в CDP Network — утечки мерить и resource-timing (transferSize);
  learned-файл ищется обходом tmp-каталога профиля (duopulse-learned.txt);
  консоль вкладки несёт строку DPADLEARN (детектор докладывает). Фаза C —
  ДЕТЕРМИНИРОВАННАЯ механика на локальной странице (хост localhost играет
  короткое muted-видео «креатива» с 127.0.0.1:PORT и текстом «Реклама
  Пропустить через 10», один файл-списка через DUOPULSE_ADBLOCK_LISTS —
  без качания EasyList): C1 выучено, C1b до выучивания креатив прошёл, C2
  после перезагрузки режется без сети. duopulse-342 (доверие к докладу) —
  там же: C1c правило с областью `||127.0.0.1^$domain=localhost`; D2
  поддельный доклад СТРОКОЙ (postMessage(JSON.stringify(…)) — Core читает
  TryGetWebMessageAsString, объектную форму отбрасывает молча) от чужого
  имени (page=127.0.0.1 со страницы localhost) отброшен — журнал Core stderr
  «отброшен»; D1 страница 127.0.0.1 грузит выученный на localhost хост;
  D3/D3b доклад «от своего имени» выучен с областью 127.0.0.1 и не задевает
  localhost; U1/U1b «Диагностика» — секция «Самообучение блокировщика»
  списком, «Очистить» → статус без learned, файла нет; D4 после очистки
  креатив снова проходит. env: DP314_EXE — чужой бинарник (A/B), DP314_PHASES
  — выбор фаз (A/B старого кода — «C»). ГРАБЛИ 342: CDP-порт фазы C —
  DUOPULSE_CDP_PORT (без него /json не поднимается); детектор шлёт
  location.host — на нестандартном порту С ПОРТОМ (сверка сайта в Core режет
  порт); `$domain=` матчит и поддомены (b.localhost — тот же сайт), «чужим»
  сайтом в локальных стендах берите IP; подписку на консоль первый тик
  детектора обгоняет — доклад читается и из stderr процесса («[adblock-learn]
  вкладка …: +N»; stdio: третий дескриптор — файл app-stderr.log). A/B: код
  до правки (debug-exe 09:09) — 3/11 (зелёные только C1/C1b/C2; красные
  C1c, D1, D2, D3, D3b, U1, U1b, D4). Ещё две грабли стенда: «нейтральный»
  текст локальной страницы не должен содержать «реклам» (детектор считает
  его маркером и переучивает — «Основной контент»); хост поддельного доклада
  — DNS-имя (localhost без точки Core не учит — ads.localhost).
  Результат —
  e2e/adblock/hdrezka-ads-last-run.json (gitignore, рантайм-артефакт).
  Скриншоты — %TEMP%/duopulse-314-*.png.
- `e2e/subtitles/plate-318-smoke.mjs` — стенд НАСТРОЕК ВИДА ПЛАШКИ (карточка
  duopulse-318, пожелание «в настройках закладка субтитры»): debug-exe + vite
  dev + CDP (порт 9261, DUOPULSE_CDP_PORT) + локальный тест-стенд run.mjs;
  профиль «эпохи v3» сидится в %APPDATA% стенда (settings.json с прежними
  дефолтами вида и языком pt-br вне CLOUD_LANGS). 28 проверок: миграция
  v3→v4 (кегль 100→75, непрозрачность 0,78→0,55, рамка вкл→выкл, новые поля
  явными дефолтами, чужой язык цел), init-скрипт с новыми полями, живая
  плашка по computed-стилю (градиент 0,55; поля 50% = 0,325em/0,14em, 100%/
  0/200%; рамка; непрозрачность 0 гасит кольцо; подложка выкл — фон none без
  blur; кегль 10–300), страница «Настройки → Субтитры» (select языка
  CLOUD_LANGS + «Свой код», слайдеры, тумблеры, «Сохранить» → settings.json →
  живое применение во вкладку, reload страницы читает сохранённое). ГРАБЛИ:
  debug-exe грузит UI с vite 5173 — без vite хром падает в chrome-error://;
  внутренние страницы (хром, настройки, бейдж M0) все на одном URL
  localhost:5173 — цели различать по id и содержимому, не по URL; computed
  border-radius — в px, не em; после Page.reload ждать метку нового
  документа (иначе читается старая форма). Скриншоты —
  %TEMP%/duopulse-318-*.png.
- `e2e/subtitles/shorts-327-smoke.mjs` — стенд МНОЖИТЕЛЯ KEГЛЯ SHORTS (карточка
  duopulse-327, пожелание «настройки, чтобы в шортсах масштаб субтитров
  регулировался отдельно от обычных видео; на 50% больше» + жалоба «при
  скачивании субтитры без подложки и рамки, масштаб не тот»): debug-exe + vite
  dev + CDP (порт 9263, DUOPULSE_CDP_PORT) + тест-страница run.mjs (8963).
  Портретную колонку Shorts получает стилем элемента <video> с подгоном по
  высоте окна — живой YouTube не нужен. 14 проверок: дефолт 150% в
  init-скрипте Core; обычный бокс — кегль ×0,75 (как до карточки); портрет —
  ×1,125; A/B множитель 100% даёт прежний кегль (отношение 1,5); колесо над
  плашкой в портрете крутит множитель (150→160), по обычному видео — общий
  кегль (75→90); ответ download-subs {duoSet} несёт геометрию живой плашки
  (кегль в % высоты кадра с множителем, narrow, пропорции медиа — хук
  chrome.webview.postMessage в странице) и второй ответ читает ТЕКУЩИЙ бокс
  (скрытая вкладка — ResizeObserver не тикает); скриншот; слайдер панели duo
  (#duoShortsScale → subtitles.set_style) и контроль прежнего слайдера;
  страница «Настройки → Субтитры» (слайдер 50–300, «Сохранить» →
  settings.json → живое применение). ГРАБЛИ: страницу настроек открываем
  ПОСЛЕ колеса/ответа/скриншота — вкладка с видео становится скрытой:
  Page.captureScreenshot виснет, рендер-шаги стоят; слайдер Shorts на
  странице настроек ищем по min=50/max=300 (подпись зависит от языка);
  «Сохранить» не один — первая кнопка после поля по порядку документа;
  синтетический change слайдера панели — с повторами (в ранних прогонах
  первый не доходил); орфан vite на 5173 убиваем перед стартом; колесо и
  панель стиль НЕ персистят (состояние вкладки) — persist делает страница
  настроек. Результат — e2e/subtitles/shorts-327-last-run.json (gitignore).
  Скриншот — %TEMP%/duopulse-327-shorts.png. Вшивание в кадр проверено
  юнит-тестами ass.rs и живым рендером профильным ffmpeg (белый фон, кадры
  + пиксели): градиентная подложка — вложенные слои коробки BorderStyle=3,
  каждый в СВОЁМ Layer (в одном слое libass расталкивает одновременные
  события вверх столбцом — коллизии), альфа = прозрачность.
  duopulse-330: libass рисует коробку BorderStyle=3 ПОСТРОЧНО (своя ширина у каждой строки,
  наложение 2·поля, в полупрозрачных слоях наложение темнее — «подложка отдельно по строкам») —
  теперь подложку рисует отдельное событие с ОДНОЙ строкой-коробкой (самая широкая визуальная
  строка, `\fscy` на высоту блока, `\clip` до точного прямоугольника); ширины строк — таблица
  advance Arial (subtitles/arial_metrics.rs: кегль libass = высота строки, 1 em = 2048/2288 кегля;
  тонкие пробелы U+2009/2006/200A по краям строки считаются точно, обычные обрезаются); смоук-
  фикстура DUOPULSE_289_ASS_OUT пишет рядом -frame/-top/-full .ass. Путь файла от yt-dlp — ТОЛЬКО
  JSON-печать (`--print after_move:%(filepath)j`): печатная строка кодируется в ANSI-кодировку
  канала с errors='ignore' и на Windows без системного UTF-8 теряет символы вне её (｜ вместо |,
  другие алфавиты); на машине разработки ACP 65001 — не воспроизводится, повторить можно смоуком
  `DUOPULSE_330_YTDLP=<yt-dlp.exe из pip> cargo test -- --ignored ytdlp_ansi_pipe` (pip-сборка
  чтит PYTHONIOENCODING=cp1251, PyInstaller — нет).
- `e2e/subs/fullscreen-subtitles.mjs` — стенд СУБТИТРОВ В ПОЛНОМ ЭКРАНЕ +
  дуо плеер-фрейма (карточка 232: жалоба «субтитры есть на свёрнутом окне,
  разворачиваю на весь экран — исчезают» + «не могу включить русский и
  английский двумя строками»): ПОЛНОСТЬЮ офлайн (без живого сайта) — локальный
  сервер (порт 8897): топ-страница с видео и кнопкой фулскрина контейнера,
  вторая страница с кросс-доменным OOPIF sub1.localhost (внутри видео +
  инлайн makePlayer с en/ru .vtt — топология эмбеда кино-сайта); 14 проверок:
  плашка в окне; фулскрин контейнера топ-документа (плеер YouTube-стиля) —
  плашка :popover-open, геометрия = вьюпорт (фикс 232 — Popover API против
  top layer Fullscreen API, content/overlay/top-layer.ts), выход; фаза embed:
  агент анонсировал дорожки, авто-дуо ДВЕ строки (en+ru, перевод сверху —
  роли embed-дорожек по en-предпочтению), фулскрин ИЗ фрейма
  (fullscreenElement топа = IFRAME, якорь-iframe растянут UA-стилями) —
  плашка в top layer с обеими строками, выход. Скриншоты —
  %TEMP%/duopulse-232-fs-*.png. Результат —
  e2e/subs/fullscreen-subtitles-last-run.json (gitignore, рантайм-артефакт).
- `e2e/subtitles/pause-no-autoplay.mjs` — стенд «DuoPulse НЕ ЗАПУСКАЕТ ВИДЕО
  САМ» (карточка 195: «некоторые видео сами включаются потом»): живой YouTube,
  6 проверок — устоявшийся просмотр (15 с) → пауза (тег dataset.pStand195
  отличит пересозданный YouTube элемент) → включение duo toggle: видео стоит
  18 с (лестница ретраев), инструментированный call-log (обёртки video.play/
  player API со стеками) не видит чужих playVideo до явного play стенда
  (nudge ad-skip уважает паузу, транспорт не трогает плеер на паузе — даже
  loadModule: YouTube играет паузу от программирования); явный play поднимает
  дефолт-набор (re-arm duoWanted): дорожки в движке, плашка видна (перевод
  может 429-квотиться — достаточно оригинала). Результат —
  e2e/subtitles/pause-no-autoplay-last-run.json (gitignore, рантайм-артефакт).
- `e2e/mobile/background-audio-smoke.mjs` — стенд ФОНОВОЙ МУЗЫКИ мобильной
  ветки (карточки 218/237, жалобы «перехожу в другое приложение — музыка
  выключается» и «в фоне играют все вкладки — нужна только активная»):
  debug-APK + CDP 9223 + локальный сервер 10.0.2.2:8898
  (тон-фикстуры ffmpeg в %TEMP%, НЕ в репо). Детерминирован офлайн-путями —
  файловый плеер из VIEW-intent (mp4 с звуком, MediaStore-грант — паттерн
  video-release-smoke 179) и локальная музыка web-оверлея (тап play — в
  оверлее медиа требует жеста), YouTube-embed — мягкая фаза (бит-блок
  эмулятора даёт readyState 0 навсегда; DP218_YT=hard — жёсткая). 35
  проверок: сервис mediaPlayback поднят (запись ServiceRecord обязана нести
  pid ЖИВОГО процесса — мёртвые записи убитых процессов живут в дампсе и
  ложно проходят проверку), в другом приложении время/звук идут (dumpsys
  audio: «u/pid:<uid>/» + state:started — двоеточия только перед uid, ловушка
  парсинга), 15+ с фона (заморозка рендерера), HOME, «⏸» (run-as + am
  startservice --user 0 — shell-uid чужой неэкспортированный сервис не
  пускает), музыка оверлея в фоне, закрытие оверлея гасит сервис, возврат —
  UI жив. Фаза вкладок duopulse-237 — тоже без сети: iframe вкладок —
  ЗАГЛУШКИ с источником youtube (Fetch.enable на CDP-цели UI-webview подменяет
  документ вкладки до сети — локальная страница не годится, targetOrigin
  youtube не совпал бы; контекст вкладки ищется в ui.contexts по origin+href,
  мёртвые контексты закрытых вкладок отсеиваются eval-пробой), часы duo — фейк
  FAKE_JS в UI-странице (подменяет __duopulseMobileDuo: идут, пока «вкладка
  играет», встают на hidden — как медиа под WebView.onPause, — и снова идут
  по playVideo, дошедшему до активной вкладки; доклад заглушки родителю —
  строкой НЕ JSON, чтобы не попасть в чужие слушатели): активная играет →
  HOME → playVideo ТОЛЬКО ей, в фоне часы идут; источник — файл/оверлей →
  вкладкам ничего; «переключился на паузную и сразу ушёл» → тишина, сервис
  гаснет; «переключился, включил и сразу ушёл» быстрее тика зонда → играет
  включённая (до 4 раундов: путь «снимок до onPause» ловится только раундом
  без тика — причина реплея читается из logcat); скачок часов непроигрываемой
  вкладки (30→900) не поднимает сервис; файловое видео поверх активной
  вкладки → в фоне только файл; в конце вкладки-заглушки закрыты (иначе сессия
  вкладок в localStorage переживает перезапуск и мешает другим стендам).
  Logcat читается по времени устройства (logcat -T '<мм-дд чч:мм:сс.000>'), не
  по номеру строки — кольцо буфера чужими логами фазу не рвёт. A/B: на коде до
  фикса 13 проверок падают (playVideo уходил во все iframe), 18 прежних
  проверок 218 зелёные. Мёртвые CDP-цели повторного URL обходятся пингом
  (connect перебирает кандидатов). Результат —
  e2e/mobile/background-audio-smoke-last-run.json (gitignore, рантайм-
  артефакт).
- `e2e/tabs/tab-drag.mjs` — стенд ПЕРЕТАСКИВАНИЯ ВКЛАДОК (карточка 205):
  debug-exe + CDP (порт 9234, паттерн bm-drag), 8 проверок синтетическими
  DragEvent + DataTransfer: сид 4 вкладок локального стенда, drag перед
  первой (порядок в DOM бара и tabs.list совпадают, активная прежняя),
  drag в конец (дроп правее последней), no-op перед соседом справа (команда
  не шлётся), drag активной вкладки (контент жив), drop «в себя»; скриншот
  бара — %TEMP%/duopulse-205-tabbar.png.
- `e2e/bookmarks/mobile.mjs` — стенд ЗАКЛАДОК мобильной ветки (карточки
  104/235/267): debug-APK + CDP 9223 (приложение и adb-форвард поднимает
  запускающий: `adb forward tcp:9223 localabstract:webview_devtools_remote_<pid>`);
  хранилище (команды history.* мобильной либы), экран закладок, «+»/✎ —
  нижними листами с «Сохранить»/«Отмена» (267), папки-группы — строками над
  списком (тап — вход, data-drop — цель тяги), сенсорное перекладывание
  синтетическими PointerEvent, входы меню «⋮» и хуков оверлея; фавиконы
  (235) — детерминированно локальным сервером стенда (с эмулятора 10.0.2.2:
  страница с `<link rel=icon>`), «сайт не дошёл» — бейдж-буква остаётся;
  фаза РЕАЛЬНЫХ тачей (267, жалоба «переименовать/перетянуть не работает» —
  синтетика DOM-событий этого не ловила): adb input tap/motionevent/text —
  живой палец открывает лист с полем, живая клавиатура печатает, тап
  «Сохранить» пишет в Core, долгое нажатие (650 мс > LONG_PRESS_MS)
  активирует тягу живым пальцем, перенос на строку-папку; физические
  координаты — css×dpr + origin UI-WebView из uiautomator-дампа (последний
  android.webkit.WebView); ловушка: клавиатура (edge-to-edge гасит
  adjustResize) обязана сжимать окно — MainActivity режет layoutParams
  UI-WebView по IME-инсету (setPadding WebView игнорирует Chromium —
  innerHeight не меняется), стенд проверяет сжатие/возврат innerHeight;
  висячий лист упавшего прогона съедает живые тапы — на старте стенд
  закрывает .m-sheet-backdrop/.m-bm-back. Ключ кэша фавиконов — хост:
  холодный фетч Core — первый прогон профиля, дальше кэш (30 дней).
  duopulse-268: long-press по строке закладки (и чипу строки под
  адресом) открывает МЕНЮ (открыть в новой вкладке/переименовать/
  перетащить/удалить; чип — без «Перетащить»), тяга — пунктом
  «Перетащить» (armed: следующее касание строки тянет сразу, без
  повторного долгого нажатия); пункты листа — ТОЛЬКО видимого
  .m-sheet-wrap:not([hidden]) (в DOM скрытые листы вкладок/истории/VPN);
  тап после живого долгого нажатия отпускать ДО тапа (UP без него —
  второй палец мультитача). Скриншоты — e2e/bookmarks/mobile-*.png.

- `e2e/bookmarks/bm-drag242.mjs` — стенд ПЕРЕТАСКИВАНИЯ ПАПОК строки и панели
  папки (карточка 242, жалоба «хотел поставить рядом — зашла внутрь, назад не
  достать»): debug-exe + CDP (порт 9235) + локальный HTTP (8934), синтетические
  DragEvent + DataTransfer ШЛЮТСЯ НА ЦЕЛЕВОЙ ЭЛЕМЕНТ (папка/строка/крошка —
  closest() в делегированных обработчиках видит цель; дроп «в пустоту» — на
  сам бар); 11 проверок: краевые зоны дропа папки на папку на строке (левая
  треть — group_reorder «рядом», регресс жалобы; центр — group_move «внутрь»),
  перестановка подпапок краевой зоной в панели, кросс-webview вынос подпапки
  на ФОН строки (payload BM_FOLDER_MIME со своим DataTransfer в строке —
  эмуляция OLE-drag; панель перерисовывается по dragend), вынос крошкой
  «‹ родитель», нативное меню bmsub (правый клик по подпапке; пункт
  ui_menu_open не перехватить — `__TAURI_INTERNALS__.invoke` НЕперезаписываем
  (проверено пробником), факт меню ловим окном #32768 по pid —
  e2e/bookmarks/dp242-menu.ps1, закрываем PostMessage-ESC — SendKeys не
  долетает до неактивного окна), выбор пункта — событием menu-action
  (plugin:event|emit, как у Core), дроп папки правее последнего пункта —
  group_reorder в конец. duopulse-268 (+2 фазы): кросс-webview дроп
  ЗАКЛАДКИ из панели на ФОН строки — снимает членство группы-источника
  (подсветка .bm-drop-ungroup; payload с группой, text/plain-фолбэк —
  молча); меню bmchip: opentab — вкладка с адресом, openwin — ephemeral
  app-окно webapps.open_ephemeral (CDP-цель окна с адресом закладки,
  повтор — окно одно). Результат — e2e/bookmarks/bm-drag242-last-run.json
  (gitignore, рантайм-артефакт). Чистка — деревом: taskkill /T на vite и app
  (vite.kill()/npm-shell оставляет сироту на 5173 — грабли карточки 239,
  app.kill() — webview2-держатели файлов, EPERM на rmSync профиля).

- `e2e/favicon/identity-smoke.mjs` — стенд ИДЕНТИЧНОСТИ САМОФЕТЧА ИКОНКИ И ЖИВОЙ
  ВКЛАДКИ (карточка duopulse-339, находка duopulse-337: Core ходил на сайт
  «вторым клиентом» — константа Chrome/134 без client hints, кук профиля и
  Accept-Language; для анти-бот-защиты — бот). Фикс: при живой не-инкогнито
  вкладке хоста history.favicon документ из Core не запрашивает (будит пробу
  вкладки — TabManager::live_tab_for_host), однодоменную иконку и корневые
  фолбэки качает САМА страница (fetch с куками; ответ — POST с телом JSON на
  адрес-маркер popup::IPC_ENDPOINT через перехватчик запросов, оркестрация
  tabs::favicon_probed — WebMessage не годится: попадает в IPC-парсер Tauri и
  шумит ошибкой в консоли страницы), прочие запросы Core — с идентичностью
  вкладки (favicon::request_headers: UA без Edg/ и sec-ch-ua из
  apply_chrome_identity, Accept-Language из CDP
  Network.requestWillBeSentExtraInfo — в WebResourceRequested его ещё нет;
  Accept/Sec-Fetch/Referer как у Chrome), бот-блок подсказки — повтор раз в 6 ч
  (favicon::HintGate). debug-exe + vite + CDP (порт 9273) + локальный HTTP-город
  (порты 8971–8982, каждый — отдельный «сайт»: ключ кэша фавиконов — хост с
  портом; журналы запросов с заголовками), трасса запросов Core — stderr
  процесса (DUOPULSE_FAVICON_LOG=1). 27 проверок: значок открытой вкладки добыт
  без Core; без вкладки Core ходит с идентичностью вебвью (UA, sec-ch-ua,
  Accept-Language, Sec-Fetch, Referer; константы Chrome/134 нет); защищённый
  сайт (кука иначе 403) — ни одного 403, Core не ходил; негатив-кэш бот-блока
  лечится открытой вкладкой; history.favicon при живой вкладке без <link
  rel=icon> — корневую иконку качает страница; кросс-доменная иконка — Core с
  идентичностью; бот-блок — один запрос и повтор не раньше 6 ч (пауза 60 с в
  стенде, ~2,5 мин); инкогнито-вкладка — не «живая». A/B: exe до правки — 8/27.
  DUOPULSE_339_LIVE=1 — фаза chat.deepseek.com (AWS WAF; справочно, в код
  выхода не входит): Core документ не запрашивал, значок получен. ГРАБЛИ: сам
  WebView2 грузит <link rel=icon> и /favicon.ico документа (dest=image) —
  запросы считать только по Core; клиентские подсказки у вебвю есть и на
  127.0.0.1/localhost (loopback — доверенный контекст), правило Core —
  favicon::secure_context; WebView2 шлёт Sec-Fetch-Site: same-site тому же IP
  с другим портом; Core не узнает Accept-Language вебвю из перехватчика
  запросов; перепроверка той же иконки — условный GET Core (контракт стенда
  fav-refresh: If-None-Match → 304), страница — только при бот-блоке. Результат
  — e2e/favicon/identity-smoke-last-run.json (gitignore, рантайм-артефакт).
- `e2e/favicon/fav-refresh.mjs` — стенд ОБНОВЛЕНИЯ ИКОНКИ САЙТА В КЭШЕ Core
  (карточка duopulse-310, жалоба «в проекте Айбизнес поменяли иконку — она
  никак не обновится в браузере»; диагноз: значки вкладок и строки закладок
  DuoPulse берёт из собственного кэша history::favicons по хосту, позитив
  жил 30 дней без сверки с живой страницей; фикс — проба `<link rel=icon>`
  вкладки после загрузки и на смене заголовка → сверка с источником кэша):
  debug-exe + CDP (порт 9249) + локальный HTTP-стенд (8944) с программным
  PNG (crc32+IHDR+IDAT, ETag/Last-Modified, условные ответы); правки кэша —
  python-sqlite по duopulse.db временного профиля (строка «профиль до 310»
  с пустым src, состаренная запись). 11 проверок: прогрев кэша (чип строки и
  вкладка с data-URL, в кэше адрес источника и валидаторы), «профиль до 310»
  + сайт сменил адрес иконки → новая вкладка обновляет значок ВКЛАДКИ и
  ЧИПА СТРОКИ без перезапуска (событие history:favicon_changed — регресс
  жалобы), тот же адрес при свежей записи — сети нет; запись старше 6 ч —
  условный GET: 200 с новым телом (If-None-Match прошлого ответа), файл не
  менялся — 304 (значок прежний, время записи обновлено), консоль без
  ошибок. ГРАБЛИ: пауза HINT_COOLDOWN 60 с на (хост, адрес) — фазы условных
  запросов ждут её (стенд ~3,5 мин); точку отсчёта «время обновилось» брать
  ПОСЛЕ состаривания записи; цель из /json — объект цели, обёртка connect()
  отдельно (ui.send); орфан vite на 5173 после упавшего прогона держит порт
  — убивать слушателя перед следующим. Результат —
  e2e/favicon/fav-refresh-last-run.json (gitignore, рантайм-артефакт).
- `e2e/mobile/favicon-refresh-smoke.mjs` — стенд СВЕРКИ КЭША ФАВИКОНОВ С
  ЖИВОЙ СТРАНИЦЕЙ мобильной ветки (карточка duopulse-311, паритет десктопа
  duopulse-310): до карточки значки закладок телефона жили по TTL кэша Core
  (30 дней) без сверки с документом. Фикс — onPageFinished Kotlin-мост читает
  адрес `<link rel=icon>` (assets/duopulse/favicon-probe.js — ЕДИНЫЙ файл с
  десктопом: favicon::PROBE_JS включает его include_str!; прежде r#-строка)
  → хук __duopulseFaviconHint UI-webview (паттерн визита duopulse-156) →
  bridge.history.faviconHint (контракт v16) → Core favicon::reconcile; событие
  history:favicon_changed → applyFaviconChanged (сеансный кэш faviconCached —
  его читают чипы строки и нативная шапка) + refreshIfOpen + ping шапки.
  Инкогнито-гейт — по privateMode в Kotlin-мосте (хук UI инкогнито-оверлей не
  читает — режим старта включается после закрытия оверлея). Стенд: debug-APK +
  CDP 9223 + локальный HTTP-стенд с программной сменой иконки PNG (ETag/
  Last-Modified, паттерн fav-refresh 310; счётчики хитов в самом node-процессе
  — fetch-хелперы валит undici headers-timeout). 10 проверок: пустой кэш —
  сверка скачала (чтение мостом history.favicon), событие в UI; тот же адрес
  свежая запись — без сети; смена адреса (?v=2) — кэш перезаписан сразу;
  состаренная запись — условный GET 304/200 (sqlite3 на AVD нет — SKIP с
  честной пометкой, факт удержан cargo-тестом reconcile 310); пауза сверки
  (60 с на хост+адрес) — по счётчику хитов; инкогнито — БЕЗ условных
  запросов Core и события (сам WebView легитимно грузит <link rel=icon> как
  сабресурс — Referer страницы, без If-None-Match: Core-фетчер шёл бы с
  валидаторами — такие хиты не считаем); logcat без крахов. Результат —
  e2e/mobile/favicon-refresh-smoke-last-run.json (gitignore,
  рантайм-артефакт). ГРАБЛИ Android-сборки: NDK 28 убрал extensionless
  cc-обёртки — cargo-линкер для aarch64/x86_64-linux-android зовётся
  `…/toolchains/llvm/prebuilt/windows-x86_64/bin/<triple>24-clang.cmd`
  (bash-вариант «not a valid Win32 application»), ring/libsqlite3-sys просят
  AR_x86_64_linux_android/llvm-ar.exe; для cc-rs — CC_<target> на ту же .cmd.
- `e2e/auth/stand.mjs`, `e2e/proxy-a/run.mjs`, `e2e/vpn/run.mjs`,
  `e2e/update/run.mjs`, `e2e/subtitles/duo-button.mjs` — стенды первой волны
  (карточки 148 / 037 / 042 / 034 / 079–087), приведены к текущему продукту в
  duopulse-344 (в регрессии duopulse-321 падали «по гнили стендов»). ОБЩИЕ ГРАБЛИ:
  (1) панели хрома с duopulse-090 живут в СВОИХ child-webview — цель
  `index.html?panel=<kind>` (auth, proxy, vpn); в UI-webview остаётся скрытый
  СТАТИЧЕСКИЙ хост (#authDialog, #proxyMenu, #vpnPanel): его поля, «hidden» и клики
  ничего не значат («state=off», host="", «панель не открывается», respond не
  уходит). Действия с меню — в цели панели; готовность = модуль панели отработал
  открытие (proxy: refresh() заполнил host; vpn: список профилей не пуст и не
  disabled; auth: навешаны onsubmit/onclick + заголовок нужного хоста — клик
  раньше готовности уходит в статическую кнопку). Кнопку-тумблер хрома кликать
  только когда панели нет (повторный клик живую закроет); панель сносится созданием
  нового webview (страница ошибки вкладки) — открывать перед каждым обращением.
  (2) UI-цель — по DOM (#omnibox / #vpnBtn, без `?panel=`): в dev внутренние
  страницы и панели грузят тот же бандл 5173. (3) env
  DUOPULSE_E2E_NO_SINGLE_INSTANCE=1 — у всех. (4) http-стенды не занимать на 8899:
  сервис Aila слушает 0.0.0.0:8899, bind 127.0.0.1:8899 при этом проходит, запросы
  уходят СЕРВИСУ (0 хитов); proxy-a по умолчанию берёт свободный порт ОС (env
  E2E_PROXY_A_PORT), лог приложения — %TEMP%/duopulse-proxy-e2e-app.log.
  (5) update/run.mjs работает с НАСТОЯЩЕЙ установкой машины (деинсталляция +
  тихая установка): пакеты — параметрами --old=<вер> --new=<вер> [--old-dir=<каталог>]
  (env E2E_UPDATE_OLD_VER / E2E_UPDATE_NEW_VER / E2E_UPDATE_OLD_DIR), по умолчанию
  два соседних новейших релизных пакета builds/ (готовый «новый» берётся из builds/,
  без синтетической сборки); --dry-run только показывает выбор; без «старого»
  пакета — SKIP (код 0), регрессия не падает. (6) duo-button: показ субтитров
  включён глобально по умолчанию (duopulse-128/180, video-auto) — «свежее»
  enabled=false больше не стартовое, и toggle на включённом показе его ВЫКЛЮЧАЕТ;
  стенд гасит показ bridge-вызовом (subtitles.setEnabled {on:false}) перед toggle;
  при «детект видео» печатает снимок вкладки (бот-блок Google, ограничение видео).
  (7) vpn: «приложение завершилось (код 1)» после app.kill — плановое завершение
  сеанса (TerminateProcess), стенд различает его и падение. Страница ошибки
  вкладки с историей (048/148/157) — TabEntry.nav_committed, duopulse-344.
- `e2e/bookmarks/bm-hover.mjs` — стенд МЕНЮ ПАПКИ СТРОКИ ЗАКЛАДОК ПО
  НАВЕДЕНИЮ (карточка duopulse-310, жалоба «при наведении на подгруппу
  закладок избранного не всплывают закладки — нужно нажать»; диагностика:
  открытие наведением было с duopulse-147, но capture-mousedown хрома
  (chrome.ts) закрывал любую панель до клика, и клик по открытому наведением
  меню его ГАСИЛ — «навёл, нажал — пропало»; фикс — машина состояний
  src/chrome/bm-hover.ts с правилами строки меню Chrome): debug-exe + CDP
  (порт 9250) + локальная страница (8945), мышь — Input.dispatchMouseEvent по
  цели UI-webview (настоящие pointer-события Chromium), состояние меню — по
  CDP-цели панель-webview (?panel=bmfolder&group=<id>). 22 проверки: 150 мс
  — меню нет, 250 мс — открылось наведением; пролёт 120 мс не раскрывает;
  уход на omnibox закрывает само; курсор в панели (геометрия: synthetic
  mouseleave документа в прямоугольник панели — пока бандл панели грузится)
  и настоящая мышь в панель-webview держат, pointerleave панели закрывает;
  наведение + клик по той же папке ЗАКРЕПЛЯЕТ (регресс) и переживает уход,
  повторный клик закрывает (тумблер); клик без наведения — закреплённое,
  клик по соседке переключает; наведённое меню соседка переключает без
  клика; закреплённое наведением не переключается; drag&drop (synthetic
  dragstart/dragend) и ре-рендер после дропа меню не вскрывают. ГРАБЛИ:
  панель грузится в своём webview — перед её событиями ждать строк
  (#bmFolder .bm-row[data-url]), иначе pointerleave уходит в пустоту;
  закрывает закреплённое меню только клик по ТОЙ ЖЕ папке (клик по соседке
  переключает). duopulse-313 (фаза K, +13 проверок: ВЫЛЕТ ПОДПАПКИ по наведению — пожелание Артёма «в закладке music есть подгруппы Румыния, хард, диско — пусть справа всплывают закладки, при нажатии — как сейчас»; HTML панели обрезается границей её webview — duopulse-189): курсор на строке подпапки 250 мс — второй child-webview «chrome-panel-sub» (ui_panel_sub_show, kind bmsub, тот же модуль bm-folder-panel.ts в режиме вылета) точного размера вплотную справа от панели (у правого края окна — слева, узкое окно — без вылета), верх на уровне строки, высота по bmFolderPanelHeight; соседняя подпапка переставляет его (set_position/set_size + show/hide — ЖИВОЙ child-webview панели ДВИГАЕТСЯ и МЕНЯЕТ размер без потери презентации: доказано пикселями снимка окна; «ресайз гасит кадр» 090 — не общее правило, раскладка вкладок делает то же); машина та же (bm-hover.ts: 250/350 мс, переключение 80 мс, тишина при drag&drop); вылет держит и меню строки (доклад bm-sub-hover → folderHover.panel), клик по строке — прежний спуск, клик по закладке вылета — переход и закрытие; context-меню вылета — нативное (ui_menu_open/emit_action знают метку вызывающего). ПРОВЕРКИ K: 150 мс — вылета нет; 250 мс — раскрыл закладки без крошки; геометрия по screenX/screenY (вплотную, уровень строки); высота по содержимому (±1 px — округление физических пикселей при масштабе 1,25, у самой панели тот же довесок); переключение на соседнюю + перестановка; снимок окна %TEMP%/duopulse-313-flyout.png; курсор в вылете держит (синтетический pointerleave панели + настоящая мышь по цели вылета — CDP-мышь webview не пересекает); покинул — visibilityState hidden; строка-закладка панели закрывает; клик — спуск; клик по закладке вылета — переход, всё закрылось. ГРАБЛИ: высоту панель берёт из кэша СТРОКИ (bmbar groupsById) — сид через bridge без tabs.updated открывает панель 73 px по старому составу, строки ниже — за пределами webview (первый прогон: «Диско» не открывалась) — после сида дёргать вкладку и ждать innerHeight; закладка для проверки навигации — ЛОКАЛЬНЫЙ адрес стенда (внешний хост не резолвится — вкладка в модели остаётся about:blank). duopulse-317 (фаза L, +7 проверок: ТЯГА НЕ ГАСИТ открытое наведением меню — жалоба «беру закладку мышкой, появляется указатель перетаскивания, но исчезает само окно, раньше работало»; диагноз: хват чипа взводит close-таймер ухода с папки (enter(null)), а drag-сессия отбирает у документа поток pointer-событий — панель не может доложить «курсор на мне» и hover-меня гасло через 350 мс посреди перетаскивания; то же у тяги ВНУТРИ панели: её dragstart строке не виден. Фикс: машина bm-hover.ts держит меню весь drag (cancelClose на dragging(true), armClose и выстрел таймера под drag-флагом, quiet живёт тягу, dragging(false) взводит обычное правило ухода — дроп мимо меню не оставляет зомби), панель шлёт bm-folder-drag (свой dragstart/dragend) и push bm-folder-hover из dragenter/dragover/dragleave (relatedTarget null — уход из окна); A/B: старая машина — L краснеет panel=null (42/45), фикшеная — 45/45. ГРАБЛИ: новый чип сида СДВИГАЕТ папки строки — центр папки пересчитывать ПОСЛЕ сида; WebView2-рантайм стал игнорировать WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS — bm-hover/bm-drag242/fav-refresh переведены на DUOPULSE_CDP_PORT, иначе стенды молча не получают CDP. Результат — e2e/bookmarks/bm-hover-last-run.json
  (gitignore, рантайм-артефакт).
  duopulse-344 (под 331/332): фаза I — перед dragend стенд шлёт dragover с
  координатами курсора (bm-hover.dragAt): с duopulse-332 тишина после тяги держится
  только в точке последнего dragover, без dragover точка не записана и меню
  «вскакивает»; фаза K — высота вылета 116 (2 строки + разделитель 11 + строка
  «⇅ Сортировка» 30, duopulse-331), не 73. Итог — 45/45.
- `e2e/bookmarks/bm-sort.mjs` — стенд СОРТИРОВКИ ЗАКЛАДОК (карточка
  duopulse-331, пожелание «добавить возможность в закладках избранного
  отсортировать закладки по алфавиту по названию, в обратной
  последовательности и прямой»; сортировка с duopulse-219 жила только в правом
  клике по ПУСТОМУ месту строки и по папке НА СТРОКЕ — в панели папки её не
  было): релизный exe аргументом (UI вшит, vite не нужен; по умолчанию
  src-tauri/target/release/duopulse.exe; сначала `npx tauri build --no-bundle`
  — стенд ДО публикации) + CDP (порт 9281, CDP_PORT) + локальная заглушка
  (8973). Нативные меню читаются и ВЫБИРАЮТСЯ настоящими клавишами окна
  #32768 — e2e/bookmarks/dp242-menu.ps1, новые режимы: tree (пункты, галочки
  MF_CHECKED, подменю; текст — КОДОВЫМИ ТОЧКАМИ: кириллица через канал вывода
  PowerShell не доходит) и keys (PostMessage WM_KEYDOWN/UP: DOWN/UP/RIGHT/
  RETURN/ESC — выбранный пункт реально уходит в Core → menu-action).
  36 проверок: A) панель по наведению — строка «⇅ Сортировка: …» внизу
  (последняя, за разделителем, data-sort-by), высота панели = содержимому;
  B) клик по строке — меню bmsort из 5 чекбоксов, галочка на текущем, выбор
  клавишами всех пяти режимов → порядок списка, sort_by группы в Core,
  подпись строки; Escape — без изменений; C) перезакрытие наведением — режим
  живой; D) правый клик по пустому месту панели — «Создать раздел…» + подменю
  «Сортировка», выбор в подменю (DOWN, RIGHT, RETURN); E) 1 закладка / пустая
  папка — строки нет; F) вылет подпапки — та же строка и меню группы вылета;
  G) меню чипа — подменю «Сортировать закладки» (UP, RIGHT, RETURN → алфавит;
  + DOWN → обратно), прочие режимы событием menu-action; H) регресс 219 —
  меню папки строки и пустого места строки; I) консоль без ошибок. ГРАБЛИ:
  сид через bridge НЕ перерисовывает строку (ре-рендер — по tabs.updated) —
  после сида `tabs.open duopulse://start`, иначе чипы и счётчики папок в
  строке устаревшие и панель открывается с высотой по СТАРОМУ составу
  (43 px вместо 221 — клик по строке мимо webview); наведённая панель —
  отдельный webview, CDP-мышь его не покидает: перед закрытием синтетический
  pointerleave её документа, иначе фазы цепляются к старой цели; в popup-меню
  НЕТ начального выделения — первое DOWN выбирает пункт 0 (стенд уточняет по
  первому выбору), UP с нуля — последний пункт, RIGHT раскрывает подменю с
  выделенным первым; W-функции user32 в P/Invoke обязаны зваться с
  CharSet.Unicode (GetMenuStringW без него читал МЛАДШИЙ байт UTF-16 каждого
  символа — латентный дефект пробника с 242); массив галочек JS склеивается
  в нижнем регистре («true,false,…»). Результат —
  e2e/bookmarks/bm-sort-last-run.json (gitignore, рантайм-артефакт).
  Скриншоты — %TEMP%/duopulse-331-{panel,menu}.png.
  duopulse-344: H — меню папки строки из 8 пунктов («Создать раздел…» первый,
  duopulse-332). Нативные меню закладок — индексы пунктов по текущему составу
  (bm-groups: чип — «Удалить» 4-й; строка панели — «Создать раздел…» 3-й,
  «Удалить закладку» 5-й; папка строки — «Удалить группу» 3-й). Итог — 36/36.
- `e2e/bookmarks/bm-section-332.mjs` — стенд «Создать раздел…» в меню раздела +
  наведение после перетаскивания (карточка duopulse-332: пожелание «в общем меню
  было создать раздел и оно появлялось бы ниже того раздела, на котором я нажал
  правой кнопкой» + жалоба «после перетаскивания из папки в папку при наведении на
  подраздел список не открывается — нужно зайти по-новой»): релизный/debug-exe
  аргументом + CDP (порт 9266, DUOPULSE_CDP_PORT; debug — под ним поднимается
  vite) + сид через bridge (history_group_add/bookmark_add; ре-рендер строки —
  tabs_open duopulse://start). Нативные меню читаются и выбираются настоящими
  клавишами окна #32768 (dp242-menu.ps1: tree; DOWN,RETURN — первый пункт).
  Проверки: A) меню папки строки (bmgroup) — «Создать раздел…» первым, новая
  папка соседом СРАЗУ ПОД выбранной (в Core и на строке: group_add_at с
  afterId), сразу инлайн-правка имени, Enter — имя записано на том же месте,
  повторное меню новой, Escape без изменений; B) меню подпапки панели (bmsub) —
  раздел соседом под ней В ТОЙ ЖЕ папке; C) вылет подпапки (3-й уровень) —
  сестра 3-го уровня; D) РЕГРЕССИЯ п.2 на строке: после дропа (синтетические
  DragEvent; pointerover в точке последнего dragover) меню приёмника не
  вскакивает, а настоящая мышь (Input.dispatchMouseEvent) на соседнюю папку
  открывает его БЕЗ ухода со строки; E) открытое наведением меню другой папки
  переживает тягу (317) и уходит после дропа без зомби; F) то же внутри панели —
  вылет подпапки после тяги «из папки в папку» открывается движением курсора.
  Тяга — синтетикой с new DataTransfer(): реальный HTML5-drag через CDP-мышь
  WebView2 не поднимается. Результат —
  e2e/bookmarks/bm-section-332-last-run.json (gitignore, рантайм-артефакт).

- `e2e/bookmarks/star-panel.mjs` — стенд ПАНЕЛИ ЗВЁЗДОЧКИ «Добавить в
  избранное» (карточка duopulse-328, пожелание «на windows при добавлении
  закладки выбор папок не очень красиво отображается и сложно понять, что к
  чему относится — сделай так же красиво, как мобильной версии»; диагноз:
  выбор был нативным popup muda — плоский список с подписями «Родитель ›
  Ребёнок»; фикс — child-webview панель ?panel=star, src/chrome/star-panel.ts,
  деревом как шит мобильной ветки 309): debug-exe + CDP (порт 9279,
  DUOPULSE_CDP_PORT) + локальный HTTP (8967); путь к релизному exe аргументом
  запуска — vite не нужен (UI вшит). Сид: Медиа › {Клипы › Трейлеры, Музыка},
  Работа › Проекты, Личное. 40 проверок: A) клик по звезде открывает панель
  (query url= страницы), дерево в порядке групп, глубина строк (data-depth/
  --d), отступ +18 px за уровень (геометрия padding-left), направляющие
  «├»/«└»/вертикаль предка, раздел по умолчанию (data-default, пометка в
  aria-label), путь подгруппы/внука в title и aria-label, шапка (заголовок +
  адрес), панель ТОЧНОГО размера (окно = разметка, список без скролла),
  снимки панели (CDP) и окна (нативные слои); B) клавиатура ↓/↓/Enter —
  закладка во вторую строку; C) клик по подгруппе; D) тумблер (повторный
  клик по звезде закрывает); E) Escape; F) «Новая группа…» — форма с фокусом
  в поле и без прыжка высоты, ввод, создание + закладка в новой группе, дубль
  имени — ошибка строкой в панели, «Отмена»; G) длинное дерево — прокрутка
  списка при закреплённых шапке и «Новой группе…»; H) консоль без ошибок.
  Режим нагрузки DP328_STRESS=N — N циклов открыть→клик по строке / ↓+Enter /
  Escape по кругу→закрыть с диагностикой каждого отказа. ГРАБЛИ: звёздочка — тумблер
  (при открытой панели клик по звезде её ЗАКРЫВАЕТ — фазы стартуют с закрытой
  панели: ui_panel_close из UI + ожидание исчезновения цели); при открытии
  панели фокуса в документе нет — клавиша уходит в body, хост панели не её
  предок: слушатель стрелок обязан висеть на window (поймано стендом: ↓ не
  двигали фокус); renderer скрывающегося webview не акирует клавиши CDP —
  ответ keyDown ждать недолго, эффект проверять в DOM; цель закрывающейся
  панели ещё висит в /json — отсев по visibilityState; страница, которую стенд
  уже закладывал, по клику по звезде СНЯЛАСЬ — в циклах страницы не
  повторять; путь к exe в аргументе обязан быть абсолютным (path.resolve) —
  относительный не совпадает с ExecutablePath, приложение не убивается и
  httpServer.close() висит на keep-alive вкладок (closeAllConnections).
  ФЛАК РАННИХ ПРОГОНОВ РАЗОБРАН (duopulse-329): «ввод в панель без эффекта»
  (4 из 7 прогонов 25.12 до 08:35) — гонка самого стенда, продукт не при чём:
  фаза A оставляла панель открытой, следующий клик по звезде закрывал её
  (тумблер: Core скрывает webview сразу, разрушает через 250 мс), цель с
  готовыми строками ещё висела в /json — стенд принимал её за живую и слал
  ввод в скрытый разрушаемый webview (visibilityState=hidden, hasFocus=false,
  ack нет; «ack'нуто» в описании 328 было допущением — key() без ответа CDP
  считал событие отправленным). «Только debug» — хронология: ранние версии
  стенда работали лишь с debug-exe, релизный exe появился в 11:40 уже с
  исправленным стендом. С 08:35 стенд перед открытием дозакрывает панель
  командой и ждёт исчезновения цели, скрытые цели отсекает — отказов нет
  (329: ack ввода 1–13 мс, закрытие ≤344 мс, 0 сбоев IPC и подмен документа;
  версии стенда 08:35–08:44 — 20/20 по 40/40; гонка воспроизводится
  DP328_TOGGLED=1 — 8/8). ВАЖНО для всех CDP-стендов панелей: «цель в /json +
  строки в DOM» не значит «панель жива» — скрытый документ держит DOM и строки
  до разрушения; перед вводом проверять visibilityState. При рецидиве panelDiag
  печатает ack-и ввода, vis/focus, трассу документа (PROBE_SRC: ввод, IPC
  Tauri — fetch на ipc.localhost, консоль; sessionStorage) и хвост монитора
  цели; строка «МОН:» — счётчики событий за прогон; DP328_RAW=1 — поведение
  раннего стенда, DP328_MIX=0 — нагрузка только кликами.
  Результат — e2e/bookmarks/star-panel-last-run.json (gitignore, рантайм-
  артефакт). Снимки — %TEMP%/duopulse-328-{panel,window}.png.
- `e2e/page/page-translate-smoke.mjs` — стенд ПЕРЕВОДА ВСЕЙ СТРАНИЦЫ
  (карточка 244, «как в Chrome»): debug-exe + CDP (порт 9236) + локальная
  страница (8896) + ЖИВОЙ gtx; вход прогоняется реальным путём «⋮»-меню —
  invoke translate_page_begin из UI-webview (__TAURI_INTERNALS__.invoke),
  контент получает document-событие duopulse-translate-page (контекстный
  пункт меню — COM, кликается руками; путь его begin-сообщения тот же
  контент-модуль). 13 проверок: бандл в документе (диагностика
  __duopulseContent.state().pageTranslate — СНЭПШОТ-объект, не функция),
  пункт «Перевести страницу…» в #mainMenu, invoke без ошибки, фаза
  translating → translated и тексты переведены en→ru (h1 + узел с
  пробельным контуром «  …  » — отступы обязаны сохраниться), script-узел
  не тронут, бар «Переведено на Русский» с селектом ru, поздний узел
  дочитан MutationObserver (дебаунс 700 мс), «Оригинал» возвращает
  английский, повторный invoke с target=null — память Core ведёт на ru.
  Живой gtx может 429-ться всплеском — фейл с lastError честно попадает в
  артефакт, повторный прогон после паузы лечит. Результат —
  e2e/page/page-translate-last-run.json (gitignore, рантайм-артефакт).
  Чистка — деревом (taskkill /T, грабли 239).

- `e2e/mobile/page-translate-smoke.mjs` — стенд ПЕРЕВОДА ВСЕЙ СТРАНИЦЫ
  web-оверлея мобильной ветки (карточка duopulse-245, паритет 244): debug-APK
  + CDP 9223 + локальная страница (порт 8896). 23 проверки в две фазы:
  детерминированная (транспорт подменён window.__dpPtFetch ДО входа —
  Response-подобная заглушка, тот же контракт, что читает пейлоад) — вход
  НАСТОЯЩИМ меню (uiautomator: «⋮» по content-desc «Меню», пункт
  «🌐 Перевести страницу…» по тексту), перевод с контуром пробелов,
  служебные/цифры не тронуты, бар (статус/15 языков/«Оригинал»/×),
  «Оригинал»/«Показать перевод», смена цели селектом + память
  localStorage, дочитка позднего узла (MutationObserver), «×»; фаза живого
  gtx — заглушка снята, begin('ru') настоящим фетчем из страницы:
  бот-блок эмулятора обходит браузерный TLS-профиль System WebView
  (duopulse-208), всплеск 429 — один ретрай. Гонка первого опроса /json
  (сокет webview_devtools_remote поднимается позже старта) — safeTargets с
  try/catch. Результат — e2e/mobile/page-translate-smoke-last-run.json
  (gitignore, рантайм-артефакт). Скриншоты — %TEMP%/duopulse-245-*.png.

- `e2e/mobile/webapps-install-smoke.mjs` — стенд УСТАНОВКИ САЙТА
  ПРИЛОЖЕНИЕМ мобильной ветки (карточка 250, этап 3/3 duopulse-243):
  debug-APK + CDP 9223 + локальный сервер 8896 (страница с манифестом и
  PNG-иконкой — PNG собирается программно, crc32+IHDR+IDAT; де-дуб ярлыка —
  фиксированный ?r=dp250: id = hex(sha256(url))[:16] стабилен между
  прогонами, повторная установка ОБНОВЛЯЕТ ярлык, счёт вхождений id в
  dumpsys shortcut сравнивается «до/после» — устойчиво к формату dumpsys;
  мёртвые CDP-цели того же URL отсекаются пробой коннекта). 29 проверок
  (фазы duopulse-256 — жалоба Артёма на установленную ярлыком Aila):
  пейлоад меты assets/duopulse/webapp-meta.js в документе (doc-start,
  маркер __dpWebappMeta), probe после загрузки (снапшот меты: имя/иконки
  из манифеста), баннер «установить как приложение» после probe (как
  мини-инфобар Chrome: показан с именем из манифеста, «✕» закрыл, повторный
  заход на хост НЕ показывает снова — память webapps-suggest.json по хосту),
  пункт «📦 Установить приложение «<имя из манифеста>»» в
  ⋮-меню (uiautomator: «⋮» по content-desc «Меню» — у стартового экрана
  «⋮» = aria «Настройки», маркер уникален за шапкой оверлея; подпись пункта
  собирается probe заново после каждой навигации — после переходов стенд
  ждёт мету с именем, иначе меню открывается раньше подписи и пункт выходит
  без имени сайта), системный
  диалог пиннинга (окно AddItemActivity Pixel Launcher; кнопка
  подтверждения по локали — у эмулятора API 36 это «Add to home screen»,
  потому ПРЕФИКСНЫЙ матч /^Додати|Добавить|Add/ — строгий «Add» диалог
  не ловил, смоук падал на «диалог не появился» при живом диалоге),
  ярлык в
  dumpsys shortcut, скриншот иконки ярлыка на главном экране (HOME —
  артефакт для глаз: сайт В ПОЛНЫЙ РАЗМЕР значка + бейдж-пульс DuoPulse
  в углу, композиция duopulse-256), webapps.json (run-as, debug-APK:
  id/url/name; org.json
  экранирует слэши `http:\/\/…` — стенд парсит JSON, а не ищет сырую
  подстроку),
  повторная установка без дублей, deep-link `am start MainActivity --es
  duopulse_webapp_url` (пиннутый ярлык системой не am-start'ится —
  карточка предписывает интент с теми же extras) → standalone appMode:
  шапки НЕТ в uiautomator-дампе (desc «Меню»/«Адресная строка» —
  Kotlin-вьюхи шапки, стартовый экран таких не отдаёт), контент жив по
  CDP, «назад» (keyevent 4) закрывает appMode-ВКЛАДКУ и прячет оверлей
  (модель вкладок 290, duopulse-291: сосед-WebView жив, «мёртвая CDP-цель»
  больше не маркер — проверяем спрятанный оверлей, старт за ним (text
  «Настройки», не desc) и webTabs-1), повторный запуск — снова appMode, ХОЛОДНЫЙ СТАРТ (duopulse-256:
  am force-stop → am start с extra обязан поднять standalone и с мёртвого
  процесса — прежде setContentView webview-движка после onCreate выбрасывал
  оверлей, «ярлык открывает просто DuoPulse»; после force-stop CDP-цели
  мертвы — forward и uiPage заново), клавиатура поверх standalone-оверлея
  (duopulse-256: у AVD hw.keyboard=yes гасит soft-keyboard — флаг
  settings secure show_ime_with_hard_keyboard=1 на фазу и 0 в finally;
  тап в поле внизу страницы по границам WebView из uiautomator-дампа
  (ПОСЛЕДНИЙ WebView — оверлей добавлен после UI-webview) + CSS×dpr;
  IME-инсеты сжимают WebView — innerHeight меньше, поле в видимой части,
  «назад» возвращает высоту), обычный mobile_web_open —
  прежний режим со шапкой (appMode не протекает). Ловушки: ключ BACK при
  живом appMode-оверлее без истории WebView закрывает его (backCallback),
  исчезнувшую цель не «дождаться» (eval висит — Promise.race с таймаутом),
  диалог пиннинга — отдельное окно лаунчера, его кнопка ищется по
  тексту/дескрипшену в дампе. Результат —
  e2e/mobile/webapps-install-smoke-last-run.json (gitignore,
  рантайм-артефакт). Скриншоты — %TEMP%/duopulse-250-*.png.

- `e2e/mobile/applink-smoke.mjs` — стенд DEEP LINK'ов web-оверлея
  (карточка 261, жалоба «суд: жму QR-код Дія.Підпис — предлагают установить
  Дію, хотя она стоит и в Chrome работает»; доработка 263 «дия открывается,
  но авторизация не проходит»): id.gov.ua завернуть QR в https://diia.app/… —
  VERIFIED App Link Дії; WebView не умеет App Links, грузил страницу
  diia.app, чей JS по Android-UA редиректил на play.google.com «установите
  Дію». Механика 261 (queryIntentActivities + DomainVerificationManager +
  setPackage) оказалась МЁРТВОЙ (263): Package Visibility (Android 11+,
  targetSdk 30+) прячет от query сторонние приложения — без <queries> видны
  только браузеры, а <queries> со scheme-only НЕ матчит фильтры с конкретным
  host (проверено на API 36); positive-ветка 261 не работала, тап по QR
  уходил в WebView → Play Store. Фикс 263 (MobileWebHelper): openAppLink —
  startActivity(ACTION_VIEW + BROWSABLE + FLAG_ACTIVITY_REQUIRE_NON_BROWSER,
  API 30+; запуск видимости НЕ требует — developer.android.com/
  package-visibility): верифицированный домен система открывает напрямую
  (как Chrome), «кроме браузеров никого» = ActivityNotFoundException →
  оверлей грузит сам; только hasGesture — редиректы не выкидывают из
  оверлея; Google/YouTube — рабочие поверхности DuoPulse (duoSurface).
  deepLink — intent://android-app:// через Intent.parseUri (BROWSABLE,
  component/selector обнулены, browser_fallback_url декодер → loadWithUa,
  рынок пакета; 263: startActivity без предрезолва — resolveActivity резали
  те же правила видимости), незнакомые схемы — ACTION_VIEW try/catch
  (прежде белый список глотал их молча, сайт доставал свой фолбэк);
  vnd.youtube:VIDEO — встроенный плеер, не приложение YouTube. Баннер
  установки ««null» можно установить…» (org.json optString на null-поле
  манифеста) — optStr-санитайз (MobileWebappsHelper). Смоук: debug-APK +
  CDP 9223 + локальная страница (8896) с БОЛЬШИМИ ссылками под РЕАЛЬНЫЕ
  adb-тапы (App Link гейтится hasGesture — JS-клик не жест; тап по CSS×dpr
  границам WebView из uiautomator-дампа, паттерн 236; scrollIntoView не
  успевает — повторный замер до 3 попыток, иначе тап улетает за экран),
  17 проверок (11 прежних + фаза 9 duopulse-308): http-сёрфинг жив (регресс), google.com-клик не улетает в
  Chrome-приложение, intent://-фолбэк в оверлее, intent://→market поднимает
  Play Store (topResumedActivity, cold-start небыстрый — до 45 с; BACK
  возвращает), custom-схема без приложения — тишина, vnd.youtube:ID — хук
  __duopulseOpenVideo + омнибокс watch?v= + оверлей спрятан, манифест
  {"name": null} — баннер с именем из <title> (pm clear на старте: память
  webapps-suggest.json одноразовая по хосту), diia.app без Дії — остаётся в
  оверлее (модель жалобы), 8b positive — стенд НА ЛЁТУ собирает
  мини-приложение «фальшивая Дія» (aapt2+javac+d8+jar+apksigner из SDK и
  jbr; манифест autoVerify на diia.app; FAKE_DIR в %TEMP% сносится на прогон
  — ks.jks прошлых прогонов валит keytool), ставит, форсит домен
  `pm set-app-links … 1 diia.app` (+ allowed; STATE_SUCCESS не сбрасывается
  сетевым verification-агентом, проверено 60-сек паузой) и тап по diia.app
  обязан открыть фальшивку С DEEPLINK (topResumedActivity + текст «url:
  https://diia.app/duo261» в uiautomator) — детерминированная замена
  «проверена на телефоне Артёма» 261; в конце фальшивка сносится (pm
  uninstall несуществующего — exit!=0, гасится adbSoft). Фаза 9
  (duopulse-308, жалоба «не могу опять зайти в електронний суд через Дію»,
  алерт «Виникла помилка під час запиту до сервера undefined»): ЖИВОЙ круг
  id.court.gov.ua → id.gov.ua/diiaid-auth — вход через Дія.Підпис (кнопка
  «Авторизуватись з ID.GOV.UA» — fetch страницы, JS-клик достаточен; способ
  «Дія.Підпис» — живой тап, hasGesture). Диагноз карточки: страница ОДИН раз
  зовёт authGetLink (deeplink diia.app + QR) и дальше каждые 10 с опрашивает
  getSignHashStatus, пока пользователь подписывает в Дії — DuoPulse в фоне,
  и ОДИН упавший опрос (усыпление фоновых, смена сети на возврате, 5xx, пустое
  200) сайт считает фатальным: closeDimmerView, алерт, опрос умирает.
  Фикс — document-start пейлоад assets/duopulse/diia-poll-retry.js на
  id.gov.ua (installDiiaPollRetry): наследник XMLHttpRequest повторяет
  транспортные неудачи/5xx/пустое-200 ПОЛУЧЕННОГО страницы объекта тем же
  XHR (метод/заголовки/тело), пауза 1→15 с, бюджет 10 мин; слушатели
  повтора стоят ПЕРВЫМИ — обработчики страницы (onload/onerror,
  duopulse-263-сигнатура SendMSSRequest) неудачную попытку не видят; offline
  — повтор по событию online; 4xx странице сразу (её алерт как прежде);
  маркер __dpDiiaPoll, журнал console «DPDIIA:retry …» (onConsole → logcat
  DuoPulseWeb «diia-poll:»). Юнит-тесты — src/mobile/diia-poll-retry.test.ts
  (фейковый XHR поверх happy-dom, сценарии транспорта/5xx/400/бюджета).
  Проверки фазы: QR+deeplink без алертов, пейлоад в документе, тап QR →
  фальшивая Дія с НАСТОЯЩИМ deeplink offer-request, сеть страницы гасится В
  ФОНЕ (Network.emulateNetworkConditions offline, окно 16 с > периода опроса)
  — вернулся: алерта НЕТ, diag.retries ≥ 1, given 0; сеть вернулась — опрос
  снова 200, QR на месте, logcat «diia-poll: retry»; инъекция ответа 400
  (Fetch.enable + fulfillRequest по getSignHashStatus) — алерт САЙТА как
  прежде, retries не вырос. Живые суд/id.gov.ua с эмулятора недоступны —
  фаза целиком SOFT (не роняет прогон). Ловушка: цель оверлея живого сайта
  без ?r= — pageWhere по предикату адреса + onEvent-события наружу (connect
  расширен send/onEvent); JS-алерт В ФОНЕ показывается (не подавляется
  фоном) — диалог ловится uiautomator-дампом текста, CDP Page.javascriptDialogOpening
  дублирует. Ловушка: цель CDP
  переживает навигацию — адрес diia.app читай ЖИВЫМ соединением (overlayPage
  по ?r= цель теряет), мёртвые цели висят в /json. Результат —
  e2e/mobile/applink-smoke-last-run.json (gitignore, рантайм-артефакт).
  Скриншоты — %TEMP%/duopulse-261-*.png.

- `e2e/webapps/install-smoke.mjs` — стенд УСТАНОВКИ САЙТОВ ПРИЛОЖЕНИЯМИ,
  этап 2 (карточка 249; фазы 255 — иконка сайта и меню управления): debug-exe
  + CDP (порты 9237/9238/9239: главный экземпляр / cold-старт / деграда) +
  локальный сервер 8898 (страница с манифестом и PNG-иконкой 192×192 —
  программно crc32+IHDR+IDAT, паттерн 250; /other на хосте localhost —
  «чужой origin»: localhost ≠ 127.0.0.1); 25 проверок: установка реальным
  путём («⋮»-меню → панель → install) с ярлыками в env-песочнице
  DUOPULSE_WEBAPPS_*_DIR («Пуск» — подпапка «DuoPulse Apps», STARTMENU_SUBDIR),
  .lnk читается WScript.Shell (цель exe + аргумент --duopulse-app=<id>),
  ИКОНКА САЙТА на ярлыке (IconLocation → профиль/webapps/<id>.ico,
  duopulse-255) и многослойный .ico-контейнер (BMP 16–48 + PNG 64–128 от
  исходника 192 — сетка Chrome без апскейла; фикстура 1×1 давала контейнер
  с одной записью — теперь 192px); кнопка «Открыть» на duopulse://apps
  поднимает окно приложения (контент-бандл жив), заголовок окна синхронен
  title страницы (маршрут on_title), блокировщик в app-окне
  (BLOCK_TEST_PATH → 403), свой origin _blank — навигация в окне, чужой —
  вкладка в main (main закрыт — БРАУЗЕР ПОДНИМАЕТСЯ ЗАНОВО вкладкой,
  duopulse-255: семантика Chrome, прежняя «деграда навигацией в app-окно»
  уезжала из приложения; ensure_main_window); кнопка «⋮» меню приложения —
  ТОЛЬКО в app-окне (маркер __DUOPULSE_APP__ первым init-скриптом — после
  бандла поздно; обычные вкладки кнопки не видят), Ctrl+= — зум по сетке
  меню (devicePixelRatio 1.25 → 1.375), зум пережил закрытие/переоткрытие
  окна (профиль/webapps/windows.json по id); закрытие окон Chrome-семантикой
  (app-окно/main независимо, последнее окно — выход; фаза 14 поднимает
  main снова — проверка 15 закрывает ОБА окна, иначе инстанс переживает
  фазы C/D одной песочницы — нативные WM_CLOSE PowerShell-помощником,
  делегат EnumWindows НЕ стримит Write-Output — собирать в ArrayList,
  паттерн dp242-menu.ps1); cold-старт --duopulse-app — ТОЛЬКО app-окно
  (нет UI-цели 5173, нет окна «DuoPulse …», один top-level window — консоль
  debug-exe не мешает, ищем по заголовкам); повторный запуск ярлыка при
  живом окне — single-instance форвард (второй процесс exit 0, окно ОДНО)
  — фаза требует СВОБОДНОГО мьютекса: чужой duopulse.exe Артёма держит его
  (duopulse-163) → стенд сам уходит в NO_SINGLE_INSTANCE и метит проверку
  SKIP; несуществующий id — деграда браузером; удаление на duopulse://apps
  сносит .lnk. ГРАБЛИ 255: генерат content/gen/duopulse-content.js вшит в exe
  include_str! — npm run build (build-content) и cargo build гонкуются по
  времени: exe старше генерата = бандл старый (стенд ловит «bundle=false») —
  после правок content/ пересобрать cargo (touch main.rs); SxS-грабля:
  windows-rs link! на НЕСУЩЕСТВУЮЩУЮ точку импорта (SHGetPropertyStoreForHWND
  в shell32) валидно собирается, но убивает процесс ДО main молча (диалог
  entrypoint-not-found) — все e2e «не дождались», stderr пуст: незнакомые
  Win32-функции резолвить LoadLibrary+GetProcAddress с деградацией. Результат —
  e2e/webapps/install-smoke-last-run.json (gitignore, рантайм-артефакт).

- `e2e/mobile/google-signin-smoke.mjs` — стенд GOOGLE-ВХОДА web-оверлея
  (карточки 279/285, жалобы «на мобильной версии не могу зайти в аккаунт» →
  «обновил, ничего не поменялось» — интерстишл accounts.google.com «Этот
  браузер или приложение могут быть небезопасными», /v3/signin/rejected?
  rrk=46): debug-APK + CDP 9223, ставит APK сам (env APK — свежий артефакт;
  новейший по ВРЕМЕНИ из gen-выходов — в x86_64/debug может лежать артефакт
  прошлой недели, грабля устаревшего APK duopulse-218/237). РЕШАЮЩАЯ
  ПРОВЕРКА — ШАГ EMAIL (несуществующий адрес; на фазу — свой, повтор того
  же адреса подряд сам просит капчу): вердикт о клиенте Google выносит после
  ввода адреса — форма identifier открывается и отклонённому клиенту, смоук
  279 давал «9/9 PASS» на сломанном коде. PASS — «Couldn't find this
  account», rejected — баг-сигнатура, капча//sorry — инконклюзив (SOFT:
  репутация стенда, не баг). Диагноз 285 (бисекция CDP-подмен на эмуляторе,
  эталон — настоящий Chrome того же устройства; три исхода Google: вход /
  капча / rejected): (1) десктопный профиль «Windows Chrome» из Android
  WebView Google отклоняет на шаге email детерминированно при ЛЮБЫХ client
  hints (7 вариантов метаданных — все rejected) — в расширенном (ДЕФОЛТ)
  режиме его получали страницы входа Google (правка 247 «одна одежда кук») —
  фикс: uaFor/googleLoginHost, логин-хосты Google всегда мобильные; (2)
  «почти Chrome» больше не проходит: GREASE-бренд свой у каждого мажора
  движка (захардкоженная на 133 пара на WebView иной версии = несуществующий
  Chrome), форма «reduced» UA (Android 10; K, Chrome/M.0.0.0) обязана идти в
  паре с порядком брендов GREASE-первым, пустыми architecture/bitness и
  navigator.platform «Linux armv81» (реальный «Linux aarch64» — капча).
  Фикс: MobileWebHelper.chromeMobileUa (reduced-строка Chrome),
  applyChromeIdentity из СИСТЕМНЫХ хинтов (getUserAgentMetadata до подмен:
  GREASE/версии/модель движка; меняется только имя «Android WebView» →
  «Google Chrome»), installChromePlatform (document-start shim
  navigator.platform по активной строке UA документа). X-Requested-With:
  <пакет> из WebView не убрать (allow-list API — no-op) и блокировкой он НЕ
  является (мобильный профиль проходит с живым XRW) — A1 информационная.
  11 проверок в две фазы (yt_desktop2 true/false — переключение run-as-префом
  base64-записью duopulse_web.xml): провод echo-сервера (reduced-строка UA),
  бренды хинтов GREASE-первым с полной сборкой движка,
  navigator.platform/arch/bitness, ШАГ EMAIL в обоих режимах, в расширенном —
  accounts.google.com мобильный профиль + YouTube по-прежнему десктопный
  (регресс 192/247), лог-вердикт chrome-identity. ГРАБЛИ: кнопка Next живая
  не сразу — пауза 1,5 с и доверенный клик CDP Input по центру;
  getHighEntropyValues (не «getHighEntropyHints» — опечатка 279). Результат —
  e2e/mobile/google-signin-smoke-last-run.json (gitignore,
  рантайм-артефакт). Скриншоты — %TEMP%/duopulse-279-*.png.
- `e2e/settings/audio-channels.mjs` — стенд секции «Звук 5.1/7.1» настроек
  (карточка 270, жалоба «аудиокарта 5.1, а играют только фронты»): debug-exe +
  CDP (порт 9241) + vite 5173 + локальное видео (ffmpeg-тон в %TEMP%). Диагноз
  по железу хозяина: WASAPI-пробники (e2e/m0-audio/wasapi-check.ps1 + разовый
  IsFormatSupported) — устройство 5.1/7.1 ПОДДЕРЖИВАЕТ, но текущий формат
  устройства СТЕРЕО (mask 0x3): Windows «Настройка динамиков» слетела на
  стерео (вероятно, драйвер/обновление), браузеру отдаётся 2 канала — это
  первопричина жалобы; отдельно найден скрытый баг DuoPulse: destination.
  channelCount WebAudio по спеке дефолт 2 даже при 5.1-устройстве — тон
  центра/саба/тыла сводился во фронты, «свои» кнопки молчали бы и при
  правильно настроенной Windows. Фикс: контекст поднимается до
  min(maxChannelCount,8) (settings.ts + content/audio-balance.ts), диагностика
  показывает фактический выход контекста («· сейчас звук идёт в N кан.»),
  снапшот __duopulseSettingsAudio {seq,max,channelCount,sampleRate} (seq —
  пересоздание контекста кнопкой «Проверить устройство»). 12 проверок:
  секция поднялась, снапшот=контрольному AudioContext, channelCount=min(max,8),
  кнопки за пределами раскладки disabled, предупреждение стерео ровно при
  max<6, тон фронта живым кликом, disabled-кнопка молчит, «Все по очереди»
  до конца, «Проверить устройство» пересоздаёт контекст (seq+1), контентная
  вкладка: бандл __duopulseAudio жив/applyToPlayback по дефолту выкл, живое
  включение чекбоксом (settings.apply → eval_all_tabs_event
  duopulse-audio-set) хукнет видео с destChannels===outChannels и матрицей
  апмикса (gains 100: фронты бит-точно, центр/саб по 0.5·базы, тыл — база),
  настройка сохранена в профиль (settings.get_all). Ловушки: у инпута нет
  textContent — «Применять к видео» кликается по label.set-check; muted-
  autoplay в WebView2 разрешён без жеста, но AudioContext требует жест —
  клики Input.dispatchMouseEvent (trusted). Результат —
  e2e/settings/audio-channels-last-run.json (gitignore, рантайм-артефакт).
  Чистка — деревом: taskkill /T на vite и app (грабли 239).

- `e2e/downloads/gmail-attach-smoke.mjs` — стенд ЗАГРУЗОК ВЛОЖЕНИЙ ПОЧТЫ
  (карточка duopulse-284, жалоба «в Gmail клик „Скачать" у вложения молчит,
  чувство что висит на анализе вирусов»): debug-exe + CDP (порт 9243) +
  локальный HTTP-стенд механик Gmail (8935+): прямой якорь, target=_blank
  (кнопка «Скачать» письма), window.open, интерстишл «проверка на вирусы»
  (JS-спиннер → редирект на attachment), «опасный» .exe, кириллическое имя
  (RFC 5987 filename*), sandbox-фреймы — предпросмотр вложения (projector)
  без/с allow-downloads, динамическая вставка кадра (механика предпросмотра
  Gmail) и хвосты about:blank (попап, чья навигация обратилась в загрузку,
  закрывается сам — note_popup_download). Корень жалобы: кадр с sandbox БЕЗ
  allow-downloads Chromium гасит загрузку ДО создания — молча, без событий
  (ни NewWindowRequested, ни DownloadStarting, ни записи в History загрузок);
  фикс — content/sandbox-downloads.ts: топ-документ дописывает одноимённым
  кадрам allow-downloads + allow-popups(+escape) и ПЕРЕЗАПУСКАЕТ кадр —
  флаги песочницы привязаны к документу кадра и переснимаются только «become
  about:blank» кадра С документом (у порожнего — no-op), потому setAttribute
  один ничего не даёт; перезапуск — тоггл снять src → вернуть (src=<то же> —
  НЕ изменение, change-steps не срабатывают), для кадров без документа — по
  первому load. ГЛАВНАЯ ГРАБЛЯ СТЕНДА: клик по ссылке скачивания обязан быть
  «доверенным» (CDP Input.dispatchMouseEvent по координатам якоря; для iframe —
  сумма rect'ов кадра и якоря) — синтетический el.click() = «автоматическая
  загрузка», и WebView2 ТИХО гасит все авто-загрузки ПОСЛЕ ПЕРВОЙ на страницу
  (тишинг MultipleAutomaticDownloads Chrome; UI-разрешения в WebView2 нет;
  HTTP-ответ при этом выкачивается полностью — «SENT» на сервере ничего не
  доказывает; попап = свежая страница = свой лимит — потому ложно-красные
  фазы чередуются с зелёными); живой жест лимита не задевает. Результат —
  e2e/downloads/gmail-attach-last-run.json (gitignore, рантайм-артефакт);
  песочница APPDATA + каталог загрузок в %TEMP%, в системный Downloads ничего
  не пишем. Чистка — деревом: taskkill /T (грабли 239); чужой (Артёмов) exe
  не трогаем — фильтр по ExecutablePath.

  duopulse-343 (15/15): загрузка ПЕРВЫМ переходом новой вкладки (target=_blank /
  window.open при отложенном старте duopulse-337) — WebView2 завершает навигацию
  в attachment CONNECTION_ABORTED (тот же статус, что у загрузки якорем), а
  DownloadStarting приходит позже (когда тело пошло); страница ошибки закрывала
  webview до старта — файл гиб или уходил путём WebView2 по умолчанию в
  системный «Загрузки», мимо менеджера (A/B: код до правки — 8/13). Фикс Core:
  сырой подписчик WebResourceResponseReceived (main.rs,
  install_download_safety_watcher) — ответ с Content-Disposition: attachment /
  «бинарным» application/* помечает навигацию вкладки (TabEntry::download_nav):
  on_nav_failed страницу ошибки не строит, лимбо-запись держится до старта
  загрузки, попап без документа закрывается как прежде (note_popup_download).
  Проверки 14–15 стенда: системный «Загрузки» чист (файлы с суффиксом прогона
  отсутствуют в %USERPROFILE%\Downloads) и таблица загрузок WebView2 профиля
  стенда — только каталог DuoPulse.

- `e2e/downloads/danger-download-smoke.mjs` — стенд «ОПАСНЫХ» ЗАГРУЗОК И
  ТИШИНГА АВТО-ЗАГРУЗОК (карточка duopulse-287, побочная ветка 284; живой
  кейс — .exe с GitHub гасился молча: state=INTERRUPTED, reason=
  FILE_NOT_ALLOWED (41), danger_type=DANGEROUS в History живого профиля —
  файла нет, предупреждения нет): debug-exe + CDP (порт 9245) + локальный
  HTTP (8935/8936) + живой перебор SB-кандидатов. Задокументированная
  механика гашения: вердикт безопасности (SmartScreen/SB-репутация URL —
  локально отданный .exe без репутации качается) движок исполняет сам и
  молча, API вердикта/промпта нет; две механики — (1) MID-FLIGHT:
  DownloadStarting у WebView2 поднимается ДО вердикта (и только когда тело
  ПОШЛО — на одних заголовках не поднимается вовсе), затем StateChanged
  INTERRUPTED с причиной FILE_MALICIOUS/FILE_BLOCKED_BY_POLICY/
  FILE_SECURITY_CHECK_FAILED — wry в on_download знает лишь success=false,
  причина терялась; (2) ЛИМБО живого кейса (qpdf-12.4.3-mingw64.exe 07.12:
  danger_type=1, received=0, end_time=0, CANCELLED лишь при закрытии
  браузера): DownloadStarting не поднимается, тело держится без единого
  байта вечно — для встраивающего загрузка невидима В ПРИНЦИПЕ; вердикты
  плавают (qpdf 19.12 уже качается) — стенд перебирает живых кандидатов
  (GitHub-кейс карточки + Google SB-тест-файлы content.exe/unknown.exe,
  DP287_URL — один адрес, DP287_NO_PROBE=1 — сразу фильтр) до первого
  BLOCKED, иначе детерминированный фильтр «лимбо»: dangerlike-URL локального
  сервера (Content-Disposition + Content-Length, тело «молчим вечно» для
  движка / «сразу» для Core-повтора filedl.force — тот же адрес два сценария).
  Фикс: сырой WebView2-подписчик main.rs ловит (1) StateChanged-причину и
  (2) повисшую навигацию-кандидат (NavigationStarting без конца + ureq-HEAD
  перепроверка «это загрузка?» тем же сетевым путём, что и WebView2 —
  SOCKS5-роутер при включённом VPN; ватчдог снимает запись, опоздавшая
  настоящая загрузка самолично гасит blocked-дубль) → запись filedl
  state=blocked + событие filedl:blocked: чип навбара «Файл заблокирован
  как опасный: …», панель «Скачать» открывается сама со строкой
  «Заблокировано как опасное» и решением пользователя уровня Chrome —
  «Скачать всё равно» (filedl.force: повтор адреса МИМО движка прямым
  ureq-потоком; API «всё равно» у WebView2 нет) или «Убрать»
  (filedl.dismiss); пермишен MultipleAutomaticDownloads (безжестовые
  загрузки после первой гасятся ДО создания элемента; wry/tauri его не
  пробрасывают — движку молча DENY) — DuoPulse спрашивает баром
  «{origin} хочет скачивать несколько файлов автоматически»
  («Разрешить/Отказать», решение на сеанс по origin, dlperm:asked/resolved).
  12 проверок: blocked-запись с причиной, чип, панель с кнопками решения,
  «Скачать всё равно» доезжает точным размером, повторный кейс — новая
  запись (не «готовая» с прошлого раза), «Убрать» гасит, авто-загрузка №1
  без жеста доезжает, №2 — бар с origin, «Разрешить» помнит без переспроса,
  «Отказать» на другом origin гасит без переспроса, .part-хвостов нет,
  History песочницы — лимбо без байтов; webview2Downloads — A/B-срез по
  History WebView2 (recv/danger). ГРАБЛИ: у DL-панели ДВЕ CDP-цели
  localhost:5173 (двойники, память duopulse-ui-e2e-twin-targets) — панель
  ищем по data-panel='download', главный UI — по dlInit чипа «⬇»; лимбо-
  детектор поднимает blocked-запись с ureq-именем из Content-Disposition
  (cd_filename, RFC 5987). Результат —
  e2e/downloads/danger-download-last-run.json (gitignore, рантайм-
  артефакт). Чистка — деревом: taskkill /T (грабли 239).

- `e2e/mobile/image-open-smoke.mjs` — стенд ПРОСМОТРА ИЗОБРАЖЕНИЙ из «Открыть
  с помощью» мобильной ветки (карточка 286): debug-APK + CDP 9223; фикс-
  туры — PNG программно (zlib+crc32, паттерн 250), JPEG/WebP — ffmpeg,
  SVG текстом; VIEW/SEND content-URI MediaStore с грантом (паттерн 179).
  32 проверки: DuoPulse в обработчиках image/* (https-ссылку НЕ забирает —
  у фильтра нет схемы), холодный старт и onNewIntent, SEND, VIEW без mime
  (pathPattern; старшие хелперы PDF/docx/видео интент НЕ разбирают — гард
  claims, их папки не растут), копия в cache/image (run-as, имя с hex-
  префиксом), web-оверлей с адресом duopulseimage.localhost: страницу и
  /raw/-байты отдаёт intercept оверлея (перехват отдаёт только копии
  хелпера: без префикса 403, «../» 403), размеры/имя из окна
  __duopulseImage, щипок — visualViewport.scale 1→8 (нативный зум
  Chromium), «назад» закрывает, битый файл — честная ошибка, без гранта —
  noperm-подсказка (141), чистка копий ≤ 8, logcat без крахов. ГРАБЛИ:
  состояние хука __duopulseMobileImage «залежавшееся» между открытиями —
  ждать ожидаемое имя, не «open»; в КОТЛИНе блоковые комментарии
  ВКЛАДЫВАЮТСЯ — «image/*» внутри /*…*/ открывает незакрытый вложенный
  блок (писать «image/star» в комментариях); WebResourceResponse с кодом —
  6-аргументный конструктор (5-аргументного нет в SDK); uiautomator-шапка
  оверлея видит адрес (нативный EditText). Результат —
  e2e/mobile/image-open-smoke-last-run.json (gitignore, рантайм-артефакт).

- `e2e/page/image-open-smoke.mjs` — стенд ОТКРЫТИЯ ИЗОБРАЖЕНИЙ десктопа
  (карточка 286): debug-exe + vite 5173 + CDP (порт 9244, env
  DUOPULSE_CDP_PORT). Фаза A: argv → вкладка file:// с image-документом
  WebView2 (jpg с кириллицей/пробелом, png, ico, svg; каждая картинка —
  холодный старт в СВОЕЙ песочнице APPDATA — sqlite двух владельцев одного
  каталога не держит, каталог создавать ДО старта exe, по очереди — шквал
  запусков даёт ERROR_BUSY 0x800700AA; второй экземпляр при живом браузере
  форвардит argv вкладкой). Фаза B — хук установщика src-tauri/windows/
  hooks.nsh (картинки НЕ в fileAssociations: NSIS-шаблон каждой
  ассоциацией ЗАБИРАЕТ дефолт .ext, для jpg/png это уводило бы двойной клик
  от «Фотографий»; хук регистрирует ТОЛЬКО кандидата): makensis из кэша
  tauri компилирует мини-установщик с !include реального хука (ловит
  битые макросы), инструкции реестра исполняются эмуляцией NSIS-команд в
  настоящий HKCU (неизвестная инструкция роняет стенд, не тихий пропуск);
  проверяется: дефолты десяти расширений и UserChoice не тронуты, ProgId
  «DuoPulse.Image», OpenWithProgids, Applications (FriendlyAppName +
  SupportedTypes), /UPDATE регистрацию не снимает, обычный деинсталлятор
  снимает всё. ГЛАВНАЯ ПРОВЕРКА — SHAssocEnumHandlers: тот же API, которым
  Проводник строит меню «Открыть с помощью», видит DuoPulse в списке (и не
  видит после снятия) — живой диалог OpenAs_RunDLL в сеансе инструмента
  СВОРАЧИВАЕТСЯ в -32000,-32000 и UIA его не читает. ГРАБЛИ: мини-NSIS-exe
  НЕ запускать — Defender (PUA+облако) блокирует крошечный неподписанный
  стаб с записью ассоциаций (EACCES на spawn); CDP-коннект — таймаут на
  каждый вызов и ждать open до send (иначе «p.res is not a function» на
  первом же ответе); npm-shell сироту на 5173 добиваем деревом по своему
  PID. Результат — e2e/page/image-open-last-run.json (gitignore,
  рантайм-артефакт). Чистка — деревом: taskkill /T (грабли 239).

- `e2e/page/local-video-sound-smoke.mjs` — стенд ЗВУКА ЛОКАЛЬНОГО ВИДЕО
  (карточка duopulse-304, жалоба «браузер открывает видео, а звука нет»):
  движок не декодирует AC-3/E-AC-3/DTS/TrueHD — «киношный» файл играл
  молчаливой картинкой; Core (video_sound.rs) пробит ffprobe, конвертирует
  звук в AAC ffmpeg'ом (видео копией) и перезагружает вкладку на починенную
  копию profile/video-audiofix (кэш ≤4, повторное открытие — из кэша без
  конвертации), статус — плашка duopulse-audio-fix (content/video-sound.ts);
  второй баг карточки — хук аудио-баланса «Применять к видео» (duopulse-270)
  цеплял file://-видео, а WebAudio считает file-медиу cross-origin
  (createMediaElementSource молчал,SecurityError на captureStream) — хук
  занулял звук ВСЕГО локального видео при включённой настройке; теперь
  safeSrcForHook file:// не пропускает (тесты + проверка B3 стенда). debug-exe
  + CDP (порт 9248, env DUOPULSE_CDP_PORT) + argv-ассоциация (стартовый файл —
  ЛЕНИВАЯ первая вкладка: spawn_tab хук НЕ видит её, второй вход — materialize;
  ловушка второго запуска: если «converting» не поднимается — хук не в том
  месте). Инструменты ffmpeg/ffprobe стенд КОПИРУЕТ в песочницу профиля из
  живого (env DP304_TOOLS; иначе приложение докачает 95 МБ). Звук
  доказывается ffprobe копии (audio=aac, video=h264; слышимость AAC в
  WebView2 доказана пробником карточки: captureStream RMS). 12 проверок:
  вкладка file://, модуль бандла жив, фаза converting, перезагрузка на копию,
  плашка снята, кэш+AAC+видео-копия, AAC-файл не трогается, taint-регресс
  (hooked=0), кэш-повтор без конвертации, приложение живо. Результат —
  e2e/page/local-video-sound-last-run.json (gitignore, рантайм-артефакт).
  Чистка — деревом: taskkill /T (грабли 239).

- `e2e/downloads/page-media-smoke.mjs` — стенд ПРЯМОГО ПУТИ ЗАГРУЗОК: медиа
  самой страницы минуя yt-dlp (карточка 297, жалоба «попытался скачать фильм —
  ошибка» на mentalist-hdrezka.net: yt-dlp сайт не знает, а плеер
  hdrezka-семейства несёт всё сам — "streams":"[360p]url or зеркало,[480p]…"
  в инлайн-конфиге страницы): debug-exe + CDP (порт 9246, env
  DUOPULSE_CDP_PORT) + локальный HTTP-стенд (8940): HLS-фикстуры трёх
  разрешений + дорожки .vtt (ffmpeg testsrc2, промежуточные — %TEMP%). Core
  спрашивает ЖИВУЮ вкладку тем же каналом, что дорожки вшивания
  (duopulse-download-subs {media:true}); прямой путь (download/direct.rs)
  качает ffmpeg'ом: HLS/файл → mp4 кодеками копией (чуждые mp4 — libx264/aac),
  качество по меткам конфига (720 → ступень ≤720; ниже всех — лучшая из
  имеющихся, как запасной /b у yt-dlp), фрагмент -ss/-t («до конца» —
  суффикс «с 2m02s», runner::range_suffix), музыка m4a/mp3, прогресс через
  -progress (out_time/total_size/speed → проценты, KiB/s, ETA как у yt-dlp),
  перебор зеркал/ступеней, отмена — kill без хвостов, сеть — -rw_timeout 60 с;
  вшивание субтитров плашки — общая фаза duopulse-289. 20 проверок: страница
  с hdrezka-конфигом («\/» и \uXXXX в строках) — фрагмент 720 → кадр 360p,
  best → 480p при МЁРТВОМ первом зеркале, 360 ниже всех ступеней → лучшая из
  имеющихся, имя по <h1> без «смотреть онлайн» (page-media.ts), mp3/m4a,
  вшивание «(с субтитрами)», yt-dlp/deno в песочнице НЕТ — путь в них не
  нуждается (download.status это видит); запасной путь — страница только с
  <video src> под подставой yt-dlp (мини-exe rustc с честными строками
  «WARNING: [generic] Falling back… | ERROR: Unsupported URL» скриншота
  жалобы; линкер gnu-тулчейна — D:\tools\mingw64\bin в PATH); страница без
  видео — понятная ошибка «сайт не поддерживается»; медленный HLS (сегмент
  1,5 с) — живой процент/скорость и отмена без хвостов; живая фаза (soft —
  сайт/сеть стенда не роняют прогон; DP297_LIVE=hard — обязательна,
  DP297_LIVE=0 — выключена): mentalist-hdrezka.net — конфиг разобран
  (дорожки пути playerjs-site), фрагмент 60–72 с качеством 480 и тот же с
  вшитыми субтитрами плашки (модель жалобы). ГРАБЛИ: probeFile — имена с
  кириллицей падают в execFileSync с stdio по умолчанию (ENOTFOUND/битая
  кодировка) — stdio:["ignore","pipe","pipe"]; tabs.list() асинхронен —
  (async () => …)() c awaitPromise; имена итогов прямого пути несут метку
  диапазона ВПЛОТНУЮ к заголовку (без пробела — шаблон yt-dlp-пути);
  активность вкладки проверять до старта задания (медиа спрашивает
  АКТИВНАЯ). Результат — e2e/downloads/page-media-smoke-last-run.json
  (gitignore, рантайм-артефакт). Чистка — деревом: taskkill /T на свой exe
  и свой npm-vite по PID (чужой duopulse.exe Артёма не трогаем — фильтр по
  пути).

- `e2e/downloads/parallel-progress-smoke.mjs` — стенд ПАРАЛЛЕЛЬНЫХ ЗАДАНИЙ
  панели «Скачать» (карточка duopulse-319, жалоба «нажал скачать один фильм —
  началось вшивание субтитров; нажал скачать вторую серию — рост процентов
  сшивания первой прекратился; зашёл проверить — просто проценты не
  двигались»): диагноз — Core шлёт download:progress КАЖДОГО задания со своим
  jobId (Rust без изменений), а панель слушала только последний activeJobId и
  перерисовывала список заданий лишь при открытии и на finished. Фикс
  (src/download-panel/panel.ts + options.ts): список ЖИВОЙ — событие прогресса
  правит СВОЮ строку на месте (полоса, процент, скорость, своя «Отмена»; узлы
  переживают снапшоты — пересборка под курсором роняла бы клик), большая
  полоса следует за живым заданием (focusJobId: старт переключает, финал — к
  соседям, панель, открытая при идущем задании, — к нему), «Скачать» доступна
  при идущем задании (защита от двойного клика — синхронная, до await), чип
  кнопки «⬇» при параллельных — «2× · a% · b%» (прежде «2× · подготовка…»),
  shortUrl — имя файла для пути (new URL читает «C:\…» схемой «c:», хвост
  никогда не наступал — строка готового показывала «\Users\CUSTOM\AppData\Lo…»).
  Стенд: debug-exe + CDP (порт 9262, env DUOPULSE_CDP_PORT) + локальный
  HTTP-стенд (8962): страница с hdrezka-конфигом (паттерн page-media-smoke),
  HLS 1080p 360 с (вшивание libx264 veryfast ≈ 300 кадров/с на этой машине:
  48 с вшиваются за 5 с — для «окна после финала второго» нужны десятки
  секунд) + «медленные» 480p/360p (задержка сегмента 0,7/1,2 с — параллельная
  загрузка видна), дорожки ru/en → плашку; задания запускаются КНОПКОЙ панели
  (панель — кнопкой «⬇» UI-webview). env DP319_START2=same|reopen — второе
  задание из той же панели (после фикса) либо через переоткрытие панели (путь
  самой жалобы: прежде кнопка была погашена до финала). Ряд точек 250 мс: Core
  (фаза:процент по заданиям) + DOM панели + чип кнопки; консоль панели —
  Runtime.exceptionThrown/consoleAPICalled. 20 проверок: вшивание запущено
  кнопкой; пока оно идёт, «Скачать» свободна и второе стартует рядом; процент
  строки ПЕРВОГО растёт во время загрузки второго (6) и после её финала (11);
  строка второго живая; большая полоса за последним, после финала второго
  возвращается к вшиванию первого; чип «2× · a% · b%» и обратно «a%»; итог
  «(с субтитрами).mp4» + файл второго, промежуточный снесён; финал панели
  (строка «готово · имя», баннер, полоса спрятана); переоткрытая панель
  подхватывает идущее задание (полоса, «Отмена»); «Отмена» СТРОКИ отменяет;
  консоль без ошибок. A/B на панели до фикса: same — «Скачать» погашена, второе
  не стартует (13 красных); reopen — за 22 точки перекрытия строка первого без
  процента, полоса после финала второго гаснет, чип «2× · подготовка…» (10
  красных). ГРАБЛИ: кнопка хрома есть в разметке раньше обработчика — клик по
  «⬇» до initDownloadButton панель не открывает (UI-цель в dev — по
  data-dl-init, две цели localhost:5173); панель — отдельный child-webview со
  своим состоянием модуля, цель «index.html?panel=download», переоткрытую
  отличаем по performance.timeOrigin; адрес страницы панель получает ДО
  renderMode() — клик «Скачать» раньше даёт «адрес страницы не похож на
  ссылку» (ждать #dlUrl и видимости поля); закрытая панель остаётся в /json
  мёртвой целью — проба её коннектом стоила ~8 с на круг (второе задание
  стартовало, когда первое догорало): цели фильтруем по URL и обходим с хвоста
  списка; окно «после второго» считать от первой живой точки второго, финал
  панели — по устоявшемуся ряду (3 с после done в Core); фазы/проценты — по
  download.status, из DOM — текст (строку старой панели узнаём по «#N» —
  data-job-id не было); чужой vite 5173 (параллельная карточка) — используем и
  не сносим, exe — taskkill /T по СВОЕМУ PID (путь debug-exe у соседней
  карточки тот же). Результат — e2e/downloads/parallel-progress-smoke-last-
  run.json (gitignore, рантайм-артефакт).


- `e2e/mobile/ad-learn-smoke.mjs` — стенд САМООБУЧЕНИЯ АДБЛОКА web-оверлея
  мобильной ветки (карточка duopulse-315, паритет десктопа duopulse-314):
  debug-APK + CDP 9223, ПОЛНОСТЬЮ офлайн — локальный «кино-сайт» (страница
  с рекламным маркером «Реклама · Пропустить», играющим коротким креативом,
  длинным контент-видео и VAST-фетчем); «чужие» хосты — loopback-порты
  через adb reverse: страница 10.0.2.2:8898 (NAT-алиас хоста), креатив
  127.0.0.1:8901 и VAST 127.0.0.1:8902 — JS URL.host честно различает их,
  Core срезает порт и выучивает правило ||127.0.0.1^ (etld ≠, гварды
  пускают). 11 проверок: пейлоад assets/duopulse/ad-learn.js в документе
  оверлея (маркер __dpAdLearn, document-start, фолбэк onPageFinished);
  жест-тап — играют креатив и контент, до обучения хиты стенда >0 (иначе
  «блокировка» после обучения лжива); доклад детектора в logcat
  «ad-learn: +1 правил» (канал DPADLEARN: пейлоад → onConsole → JNI
  MobileAdblockNative.learn → AdblockService::learn_ad_hosts);
  mobile_adblock_status — псевдо-список duopulse-learned rules≥1;
  learned-файл в профиле (run-as); вторая навигация — выученные хосты
  БЛОКИРУЮТСЯ (0 новых хитов креатива/VAST на стенд-сервере, у <video>
  ошибка), контент грузится и играет; рестарт приложения — правила в
  статусе уцелели, learned-движок из файла снова режет креатив; инкогнито —
  доклады гасятся гейтом privateMode (0 «ad-learn:» строк logcat при
  играющем контенте). ГРАБЛИ: оверлей ТРЕБУЕТ ЖЕСТА для медиа (muted
  video.play() программно отклоняется) — страница стенда запускает медиа
  кликом ЛЮБОЙ точки документа, стенд тапает центр WebView (замер кнопки
  устаревает: упавшее ад-видео сдвигает лейаут между замером и тапом);
  видео-ресурсы — Cache-Control: no-store (кэш WebView отдал бы креатив
  после обучения без хитов); pm clear на старте — рераны с чистым листом
  (learned-файл прошлого прогона блокировал бы креатив ДО обучения);
  скриншот — screencap на /sdcard + adb pull (бинарный exec-out через
  utf8-хелпер adb портится); фикстуры ffmpeg — %TEMP%/duopulse-315, не в
  репо; adb reverse переживает force-stop, форвард CDP (pid) — нет.
  Результат — e2e/mobile/ad-learn-smoke-last-run.json (gitignore,
  рантайм-артефакт). Скриншоты — %TEMP%/duopulse-315-*.png.

Новые временные файлы в корне не накапливать: одноразовое — `%TEMP%`, постоянное — `e2e/`.
- `e2e/mobile/canvas-default-smoke.mjs` — стенд ХОЛСТА СТРАНИЦЫ ПО УМОЛЧАНИЮ
  web-оверлея (карточка duopulse-323, жалоба «на некоторых сайтах дизайн не такой,
  как предусмотрен: шрифт сливается с фоном, в Chrome нормально», пример
  notino.ua): WebView оверлея непрозрачно тёмный (duopulse-202 — подложка без
  белой вспышки), и Chromium этим цветом рисует холст страницы, если сайт не
  задал фон <html>/<body> (LocalFrameView::base_background_color_). Фикс —
  document-start пейлоад assets/duopulse/canvas-default.js (регистрирует
  MobileWebHelper.installCanvasDefault): пока сайта-фона нет, холст рисует скрипт
  цветом Chromium по умолчанию (#fff / #121212 по схеме корня — color-scheme либо
  <meta name="color-scheme">, начальное значение корня: computed-стиль его НЕ
  показывает), одним правилом html в cascade-слое; сайт задаёт фон — правило
  снято. Не трогает iframe (прозрачен), about: (пустая вкладка — подложка
  приложения). Стенд: debug-APK + CDP 9223 + локальный http (10.0.2.2:8966);
  цвет холста читается ПИКСЕЛЯМИ screencap (PNG декодируется в станде: zlib +
  unfilter) в области WebView оверлея (последний android.webkit.WebView в дампе
  uiautomator, запас — геометрия из страницы). 31 проверка: пейлоад в документе,
  сайт без фона → белый холст + читаемый текст, фон только <body> → цвет на весь
  холст (распространение), тёмный сайт, <meta color-scheme dark> → #121212,
  поздний <style> → подложка снята, iframe без фона прозрачен, медленный ответ →
  подложка #0a0e17 без белой вспышки и белый холст после отрисовки, about:blank →
  подложка, logcat (DPCANVAS, без крахов и ANR). ГРАБЛИ: свежесозданный AVD —
  системный Bluetooth падает по кругу и его диалог затемняет экран, холодный
  старт debug-APK даёт ANR-диалог (основной поток ~17 с): системные диалоги
  закрываются перед кадром, старт прогревается, logcat чистится перед измеряемым
  запуском (DP323_NO_INSTALL=1 — прогон без переустановки APK); точку у низа
  экрана брать выше полосы навигации (~50 css px). Десктоп тем же классом не
  болен: WebView2 рисует холст белым (пробник на релизном exe 2.0.16). Результат —
  e2e/mobile/canvas-default-smoke-last-run.json (gitignore, рантайм-артефакт).
  Скриншоты — %TEMP%/duopulse-323-*.png.

<!-- /E2E-ИНСТРУМЕНТЫ -->

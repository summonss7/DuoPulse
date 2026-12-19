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

- `e2e/page/docs-smoke.mjs` — стенд ПРОСМОТРЩИКА ДОКУМЕНТОВ WORD десктопа
  (этап 1 duopulse-264): debug-exe + CDP (порт 9240) + настоящий .docx
  (генерит библиотека docx из package.json; большой — несжимаемый hex
  ~700 КБ, провокация нескольких base64-кусков duopulse-260). 9 проверок:
  вкладка docs поднялась по argv (duopulse.exe "<файл>" — путь ассоциации
  Windows); docs.context отдаёт путь/имя по каноническому URL вкладки
  (duopulse://docs?src=… переживает рестарт сессии; инvoke через
  __TAURI_INTERNALS__); рендер docx-preview (заголовок в section.docx,
  снапшот __duopulseDocs); большой документ; .doc — legacy-подсказка
  «пересохраните в .docx» (ассоциацию .doc у Word не отбираем);
  single-instance форвард argv при живом окне — вторая docs-вкладка (SKIP
  по чужому мьютексу duopulse-163); этап 2 (duopulse-265, +5): «✎» —
  editing=true с HTML mammoth в contentEditable; правка заголовка;
  «💾» — сохранение в исходный файл (байты на диске изменились, снапшот
  edited), страница перечитала (правка видна), cold-start повторно
  открывает сохранённый текст. Ловушки: CDP-порт — DUOPULSE_CDP_PORT
  (Core прокидывает аргументом через API, WEBVIEW2_* env не работает);
  страницы docs имеют ДВЕ CDP-цели (хром main + page-docs-N) — цель ищем
  хуком __duopulseDocs, не порядком; waitFor exitCode===0 фальшив в
  булевом контексте — второй экземпляр ждём событием exit; docx.Packer
  в WebView — toBlob, НЕ toBuffer (Node-only, «nodebuffer is not
  supported» — поймано смоуком 265). Результат —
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

- `e2e/mobile/header-live-smoke.mjs` — стенд ЖИВОГО ОБНОВЛЕНИЯ ШАПКИ
  web-оверлея (карточка 212): debug-APK + CDP 9223 + wg-stand; состав ряда 1
  (бейдж вкладок/«⬇»/щит VPN — нативные Kotlin-вьюхи, читаются uiautomator-
  дампом по content-desc) обновляется пингом mobile_web_header_ping без смены
  адреса оверлея. 10 проверок: закрытие видео-вкладки DOM-кликом листа при
  ВИДИМОМ оверлее (лист под оверлеем невидим, но DOM жив — единственный путь
  «без смены адреса») убирает «⬇»/бейдж, logcat подтверждает живой переопрос
  (header-state с новым составом); тоннель wg-stand вкл/выкл (VPN-команды —
  аргументы под ключом params, use_profile поднимает/гасит) двигает щит;
  спрятанный оверлей (тап «Вкладки» шапки — hide) при изменении счёта даёт
  «header-ping: … спрятан» БЕЗ новых header-state (пустых переопросов нет).
  Результат — e2e/mobile/header-live-smoke-last-run.json (gitignore,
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
  CDP, «назад» (keyevent 4) закрывает оверлей (CDP-цель мертва, pidof
  жив), повторный запуск — снова appMode, ХОЛОДНЫЙ СТАРТ (duopulse-256:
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
  11 проверок: http-сёрфинг жив (регресс), google.com-клик не улетает в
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
  uninstall несуществующего — exit!=0, гасится adbSoft). Ловушка: цель CDP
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

Новые временные файлы в корне не накапливать: одноразовое — `%TEMP%`, постоянное — `e2e/`.
<!-- /E2E-ИНСТРУМЕНТЫ -->

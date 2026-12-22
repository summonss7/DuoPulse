---
id: duopulse-311
title: Мобильная ветка — иконка сайта обновляется сразу (паритет десктопа duopulse-310)
status: done
priority: 2
created: 2026-12-21
updated: 2026-12-22
session: ""
---
## Задача
На десктопе (duopulse-310) кэш фавиконов Core сверяется с живой страницей: после загрузки и на смене заголовка вкладка сообщает адрес `<link rel=icon>` (favicon::PROBE_JS через ExecuteScript), Core по favicon::reconcile перезаписывает кэш сразу при смене адреса и делает условный GET для того же адреса старше 6 часов, событие history:favicon_changed перерисовывает значки. В мобильной ветке того же нет: история фавиконов уже хранит адрес источника и валидаторы (src/etag/lm пишутся с duopulse-310), но пробу никто не делает — значки закладок и старта телефона живут по прежнему TTL 30 дней. Сделать паритет: web-оверлей при загрузке страницы (document-start пейлоад либо onPageFinished Kotlin-моста) сообщает адрес иконки документа в Core → та же сверка (favicon::hint_action/reconcile, пауза 60 с) → инвалидация сеансного кэша src/mobile/bookmarks.ts (warmFavicon/faviconCached). Жалобы не было — заведено по ходу duopulse-310.

## Критерии готовности
- [x] Открытие страницы в web-оверлее сверяет кэш фавиконов с `<link rel=icon>` документа: смена адреса иконки сайтом обновляет значок на старте/в закладках без переустановки и без ожидания 30 дней
- [x] Тот же адрес старше 6 часов — условный GET (304 → только время записи; файл заменили — новое тело); пауза 60 с на (хост, адрес)
- [x] Инкогнито-оверлей не оставляет хостов в кэше профиля
- [x] Юнит-тесты зелёные, стенд e2e/mobile (debug-APK + CDP 9223 + локальный сайт со сменой иконки) — запись в AGENTS.md
- [x] CHANGELOG.md, релиз мобильной ветки в builds/, коммит и push

## Журнал
- 21.12.2026, 21.12.2026, 20:15: карточка заведена по ходу duopulse-310 (десктопная часть закрыта там же; мобильная — TTL без сверки, приоритет ниже).


- 21.12.2026, 20:17:22: диспетчер взял задачу в работу (новый запуск).

- 21.12.2026, 20:17:22: диспетчер: модель ИИ для задания — GLM-5.3 (по умолчанию).
- 22.12.2026: реализован паритет. Проба <link rel=icon> — ЕДИНЫЙ файл
  assets/duopulse/favicon-probe.js (десктоп: favicon::PROBE_JS включает его
  include_str!, был r#-строкой; мобильная ветка: Kotlin evaluateJavascript в
  onPageFinished — MobileWebHelper.probeFavicon). Подсказка идёт хуком
  __duopulseFaviconHint в UI-webview (паттерн визита duopulse-156, инкогнито
  гейтится во фронте — хосты в профиль не попадают) → новая команда
  bridge.history.faviconHint (контракт v16) → Core: hint_action/реконсиляция
  те же favicon.rs (Revalidate/Download, пауза HINT_COOLDOWN 60 с), событие
  history:favicon_changed в UI (мобильная либа эмитит своей формой — mirror
  bridge::HistoryFaviconChanged). Слушатель mobile.ts: applyFaviconChanged
  (сеансный кэш faviconCached — его читают чипы строки и нативная шапка
  оверлея) + bookmarks.refreshIfOpen + ping mobile_web_header_ping.
  Тесты: vitest 1153/1153 (+7 favicon-probe.test.ts — приоритеты тегов и
  разворот href честным исполнением ассета в happy-dom), cargo 586+45
  warnings 0, typecheck чист, contract перегенерирован (v16).
- 22.12.2026: стенд e2e/mobile/favicon-refresh-smoke.mjs (debug-APK + CDP
- 22.12.2026, 01:10: стенд e2e/mobile/favicon-refresh-smoke.mjs — 10/10
  (два чистых прогона). Первый прогон поймал инкогнито-граблю: гейт
  «if (incognito)» во фронтовом хуке не работает — хук живёт в UI-webview,
  а инкогнито-оверлей открывается ДО входа старта в режим (mobile_web_open
  incognito:true строит оверлей на изолированном профиле сам); фикс — гейт
  по privateMode в Kotlin-мосте (probeFavicon молчит для инкогнито-оверлея).
  Вторая грабля: сам WebView легитимно грузит <link rel=icon> как сабресурс
  документа (Referer страницы, без If-None-Match) — проверка инкогнито
  считает только условные запросы Core-фетчера и событие, не сабресурсы.
  Условный GET 304/200 на устройстве — SKIP (sqlite3 на AVD нет, старение
  записи не сделать): факт удержан cargo-тестом reconcile_download_and_
  revalidate десктопа (310). Юнит-прогоны финальные: vitest 1153/1153
  (favicon-probe 7), cargo 586+45 warnings 0, typecheck чист. Версия
  2.0.5 поднята (package/tauri/Cargo). Грабли Android-сборки починены
  явным линкером: NDK 28 убрал extensionless cc — линкер
  <triple>24-clang.cmd (bash-обёртка = os error 193), ring/sqlite —
  llvm-ar + CC_<target> (ср. память duopulse-lib-build-traps); android-
  build.sh debug собран и прогнан на эмуляторе duopulse-e2e.
- 22.12.2026, 05:35: релизы 2.0.5 обеих платформ. Десктоп: npm run release —
  DuoPulse_2.0.5_x64-setup.exe (+sig, latest/canary) в
  builds/duopulse_2.0.5_release/, каналы Aila+GitHub Pages, хаб «Скачать»,
  локальная копия C:\DuoPulse. Мобильный: scripts/android-build.sh release —
  подписанный DuoPulse-2.0.5-android-release.apk (apksigner verify — cert
  DuoPulse Mobile) в builds/duopulse_2.0.5_android_release/ + корень builds/;
  канал Aila — манифест с 5 ассетами 2.0.5 (обе платформы), GitHub Pages —
  коммит 95be40e, версионные фиды перезаписаны (клиент 2.0.4 видит 2.0.5).
  CHANGELOG.md дополнен записью duopulse-311; README (паритет свежести
  иконки), AGENTS.md (секция стенда + грабли NDK-линкера), .gitignore
  (last-run стенда, gen/android/.kotlin). Карточка закрыта: 5/5 критериев.
  9223 + локальный HTTP-стенд с программной сменой иконки PNG и
  ETag/Last-Modified, паттерн fav-refresh 310): пустой кэш — сверка скачала
  (чтение мостом history.favicon), событие в UI; повторная загрузка того же
  адреса — без сети; смена адреса (?v=2) — кэш перезаписан сразу; состаренная
  запись — условный GET 304/200 (sqlite3 на AVD нет — SKIP с честной
  пометкой, факт удержан cargo-тестом reconcile 310); пауза сверки — по
  счётчику хитов; инкогнито-оверлей — без запросов; logcat без крахов.

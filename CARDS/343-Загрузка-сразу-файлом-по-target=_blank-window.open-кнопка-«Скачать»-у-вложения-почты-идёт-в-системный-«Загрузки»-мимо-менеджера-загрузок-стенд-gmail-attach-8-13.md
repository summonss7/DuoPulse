---
id: duopulse-343
title: Загрузка сразу файлом по target=_blank / window.open (кнопка «Скачать» у вложения почты) идёт в системный «Загрузки» мимо менеджера загрузок — стенд gmail-attach 8/13
status: done
priority: 1
created: 2026-12-27
updated: 2026-12-27
session: ""
wish: w_Dp321BlankDownloadLeak
---
## Задача
Находка регрессионного прогона duopulse-321 (этап 1/4): стенд e2e/downloads/gmail-attach-smoke.mjs
(карточка duopulse-284, жалоба «в Gmail не качаются вложения») — 8/13, красные 5:
- «target=_blank (кнопка Gmail): файл скачался в каталог загрузок — файл не появился»;
- «window.open: файл скачался — файл не появился»;
- «кириллическое имя (_blank): файл скачался — не появился»;
- «filedl.status: все 7 загрузок зарегистрированы (индикатор навбара)» — в списке только
  plain-, scan-, scanopen-, dp284-setup-;
- «sandbox-фрейм target=_blank: попап качает файл и закрывается сам — файл: нет, вкладок: 7→8»
  (вкладка остаётся).
Журнал стенда (WebView2 downloads): `blank-<run>.bin` скачан в
`C:\Users\<пользователь>\Downloads\` — то есть путём WebView2 по умолчанию (системный каталог,
без события filedl, без панели «Скачать», без проверок безопасности), хотя профиль стенда
настроен на песочницу `%TEMP%\duopulse-284-…\downloads\`.
Что проходит: прямой якорь; интерстишл «проверки на вирусы» в _blank (HTML-страница, затем
JS-переход на attachment); exe-файл; sandbox-кадры без target=_blank.
Различие: в красных случаях ответ «attachment» — ПЕРВЫЙ переход только что открытой вкладки
(после duopulse-322/337: NewWindowRequested без фич окна → Deny + open_background, webview
рождается на about:blank и уходит на адрес из with_webview ПОСЛЕ обработчиков); в зелёных —
вкладка сначала открывает документ.

Проверяемые гипотезы: (1) DownloadStarting первого перехода отложенного старта (about:blank →
core.Navigate) не доходит до on_download wry — обработчик файловых загрузок в машинерии
вкладки есть (content_machinery! → on_download), значит событие поднимается иначе/в другом
webview; (2) после закрытия модели «попап-вкладка» (флаг t.popup больше никем не ставится —
`popup: false` во всех constructors, note_popup_download не срабатывает) вкладка, чей первый
переход обратился в загрузку, не закрывается; (3) WebView2 выполняет загрузку «заблокированного
нового окна» от имени открывшей вкладки мимо подписчиков DownloadStarting (проверить живым
пробником: лог всех DownloadStarting core вкладки-источника и новой вкладки).

Что сделать: воспроизвести локальным пробником (стенд уже воспроизводит: `node
e2e/downloads/gmail-attach-smoke.mjs` после `cargo build`, debug-exe + vite), найти, где
теряется событие, починить маршрут (каталог «Загрузки» DuoPulse + filedl:* + проверки) и
самозакрытие вкладки/попапа, чья навигация обратилась в загрузку (как Chrome). A/B: на коде до
правки стенд даёт 8/13.

## Критерии готовности
- [x] Стенд e2e/downloads/gmail-attach-smoke.mjs — 13/13; в системный «Загрузки» ничего не пишется (проверка стенда: файл с суффиксом прогона отсутствует в %USERPROFILE%\Downloads)
- [x] Загрузка первым переходом новой вкладки/попапа зарегистрирована в панели «Скачать» (filedl.status), вкладка без документа закрылась сама
- [x] Причина описана в журнале (какое событие терялось и почему), юнит-тест/стенд на регрессию
- [x] CHANGELOG.md обновлён; десктоп-релиз в том же сеансе (правка src-tauri/)

## Журнал
- 27.12.2026, 03:50: карточка заведена по итогам регрессионного прогона (duopulse-321, этап 1/4): стенд gmail-attach-smoke 8/13, журнал указывает на путь WebView2 по умолчанию.


- 27.12.2026, 08:13:16: диспетчер взял задачу в работу (новый запуск).

- 27.12.2026, 08:13:16: диспетчер: модель ИИ для задания — GLM-5.4 (по умолчанию).

- 27.12.2026, 08:13–08:40: диагноз живым пробником (debug-exe + временная диагностика по env DUOPULSE_DL_PROBE, снята; четыре файла сверены с backup 08:24 байт-в-байт). Картина событий новой вкладки отложенного старта (duopulse-337) при первом переходе на attachment: NavigationStarting(/att) → NavigationStarting(/file, редирект) → WebResourceResponseReceived(/file, Content-Disposition: attachment) → NavigationCompleted IsSuccess=false, WebErrorStatus=9 (CONNECTION_ABORTED) → DownloadStarting приходит ТОЛЬКО ПОСЛЕ, когда тело пошло. Тот же статус 9 у обычной загрузки прямым якорем: WebView2 не отличает «навигация обратилась в загрузку» от обрыва соединения. До 337 запись свежей вкладки стояла на about:blank → страница ошибки не строилась (схема about:), загрузка доезжала, попап закрывался (note_popup_download). С 337 адрес записи = цель навигации и has_document=false → on_nav_failed строил страницу ошибки (should_show_error_page: http(s), без документа, статус ≠ 14): show_error_page закрывал webview (wv.close()) ДО старта загрузки. Итог зависел от тайминга: в моём прогоне загрузка гибла вместе с webview (файла нет, вкладка → page-error-N «Не удалось открыть сайт»), в прогоне этапа 1/4 она уходила путём WebView2 по умолчанию в C:\Users\…\Downloads (событие терялось вместе с закрытым core). Гипотезы карточки: (1) подтверждается с уточнением — подписчики исправны, событие терялось из-за закрытия webview; (2) флаг popup ставится (open_background → spawn_tab с popup=true), note_popup_download исправен — до него не доходило без DownloadStarting; (3) скрытого «заблокированного окна» нет: в /json одна новая цель, сервер видит одну цепочку запросов; A/B DUOPULSE_DEFERRED_START=0 — загрузка доезжает. Стенд на коде до правки в моей среде: 8/13 (те же 5 красных); в системном «Загрузки» остались blank-/opened-<прогон>.bin от прогона 03:32 (307200 байт, удалены).

- 27.12.2026, 08:40–08:57: фикс (коммит «HEAD + своё» 8735e15; чужой WIP 324–326 в main.rs/tabs/mod.rs в коммит не вошёл, в дереве остался): сырой подписчик WebResourceResponseReceived (main.rs, install_download_safety_watcher, п. c) — ответ документа с Content-Disposition: attachment или «бинарным» application/* (filedl::response_is_download) помечает навигацию вкладки (TabEntry::download_nav: note_download_response / clear_download_nav / has_download_nav); on_nav_failed по флагу страницу ошибки не строит (download_nav_hides_error — статусы 9 и 14), лимбо-запись NavigationCompleted держит до старта загрузки (has_download_nav), DownloadStarting снимает (limbo_resolve_tab + clear_download_nav); NavigationStarting снимает метку прошлой навигации. Попап без документа закрывается по старту загрузки, как прежде. Юнит-тесты регрессии: tabs::download_navigation_hides_error_page, filedl::response_is_download_matches_chromium. Проверки: cargo test — lib 47 passed / 0 failed / 1 ignored, bin 643 passed / 0 failed / 9 ignored (было 641); typecheck чистый; vitest 104 файла / 1323 теста; коммитное дерево собрано во временном worktree (8 предупреждений — прежние dead_code HEAD, рабочее дерево собирается без предупреждений). Стенд gmail-attach-smoke: +2 проверки (14 — системный «Загрузки» чист: файлов с суффиксом прогона нет в %USERPROFILE%\Downloads; 15 — таблица загрузок WebView2 профиля стенда только в каталоге DuoPulse) → 15/15 ALL OK; A/B: код до правки 8/13 → 15/15 (критерий «13/13» превышен: 13 прежних зелёные).

- 27.12.2026, 08:58: релиз 2.0.28 запущен полной цепочкой проекта: npm run release → scripts/android-build.sh release → node scripts/release.mjs --publish-only (лог %TEMP%\dp343\release.log).

- 27.12.2026, 08:58–09:05: релиз 2.0.28 вышел полной цепочкой: npm run release (Windows — 3 мин 47 с + NSIS, подпись обновления, публикация Aila stable+canary и GitHub Pages, локальная копия C:\DuoPulse обновлена) → scripts/android-build.sh release (подписанный APK, публикация объединением с десктоп-набором) → node scripts/release.mjs --publish-only с тем же --notes. Канал Aila: полный набор 5 ассетов 2.0.28 с примечанием «починена загрузка файлов по ссылкам target=_blank / window.open». Версия во всех файлах 2.0.28 (tauri.conf.json = package.json = Cargo.toml = Cargo.lock, коммит 6f067fb). Собран из рабочего дерева — включает незакоммиченный WIP карточек duopulse-324/325/326 (как 2.0.25–2.0.27). CHANGELOG.md дописан (начало 08:13, окончание 09:07). Все критерии перепроверены по факту: 4/4 — карточка done.

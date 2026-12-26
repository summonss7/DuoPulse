---
id: duopulse-337
title: Первый запрос новой вкладки уходит с идентичностью WebView2 (UA с Edg/, бренды WebView2) — обгоняет Chrome-идентичность
status: done
priority: 2
created: 2026-12-26
updated: 2026-12-27
session: ""
---
## Задача
Найдено в duopulse-325 (httpLog стенда e2e/popups/popup-window.mjs): первая же страница новой вкладки запрашивается с UA «…Edg/159.0.0.0» и sec-ch-ua с брендами «Microsoft Edge WebView2». Вкладка создаётся сразу с адресом (build_tab_webview → WebviewUrl::External(url)), навигация стартует раньше, чем в with_webview ставятся обработчики и apply_chrome_identity — известная граница duopulse-259 («первый запрос новой вкладки успевает уйти до применения»). Popup-окна этого не имеют: webview рождается на about:blank, обработчики ставятся до навигации (popup.rs), первый запрос popup несёт Chrome-идентичность. Для сайтов с анти-бот-защитой (хаб Дії, жалоба duopulse-259) первый запрос — решающий: открыть защищённый сайт сразу в новой вкладке → заглушка «DB ERROR», хотя переход внутри вкладки работает.

Сделать: вкладку с внешним адресом (http/https) создавать как popup — webview на about:blank → обработчики и Chrome-идентичность (with_webview) → навигация на адрес (core.Navigate). Внутренние страницы (App-бандл, duopulse://) не трогать. Учесть потоки: обычное и фоновое открытие (duopulse-088), инкогнито, восстановление сессии и ленивые вкладки (materialize), страница ошибки, app-окна (duopulse-249).

## Критерии готовности
- [x] httpLog стенда e2e/popups/popup-window.mjs: первый запрос стартовой вкладки (/opener.html) — UA без «Edg/» и sec-ch-ua с брендами «Google Chrome» (новая проверка стенда; A/B на коде до правки — красная)
- [x] Проверки 8–8c стенда (Chrome-идентичность popup, JS-навигатор и подресурсы) остаются зелёными
- [x] Нет регрессий потоков открытия вкладок: адрес/заголовок/история записываются как раньше, «about:blank» не мелькает в таб-баре и сессии (стенды вкладок/сессии по выбору исполнителя зелёные)
- [x] vitest и cargo test зелёные, cargo build без warnings
- [x] Изменение описано в CHANGELOG.md, документация (docs/02-architecture.md, строка chrome-identity) обновлена

## Журнал
- 26.12.2026, 13:12: карточка создана по ходу duopulse-325 — выявленная работа вне её критериев (там «по-прежнему», здесь — закрыть границу первого запроса).
- 26.12.2026, 21:59–22:10: разведка по исходникам tauri 2.12.5 / wry 0.57.2: `with_webview` и `navigate` с потока команды — сообщения в главный поток (исполняются позже создания webview), стартовое `about:blank` wry реально навигирует (`Navigate`) → родовые события загрузки придут; `install_request_blocker` берёт источник правил из `TabManager::url_of` — при старте с адреса первый запрос мог уйти и с «родовым» источником. Решение: webview на about:blank → `install_content_handlers` → `core.Navigate` в том же замыкании; флаг записи до создания webview. Копия проекта: backups/backup_2026-12-26_22-10-41 (backup.bat).
- 26.12.2026, 22:14: правка Core — src-tauri/src/tabs/mod.rs: `TabEntry::start_pending` + `skip_birth_blank` (родовой about:blank не трогает адрес/`has_document`/историю/сессию); `spawn_webview` — вкладка с http(s)-адресом (обычная, фоновая, ленивая `materialize`, инкогнито с адресом) рождается на about:blank и уходит на адрес `core.Navigate` из замыкания `with_webview` ПОСЛЕ обработчиков; предохранители `on_page_load`/`on_title`, сброс в `show_error_page`; `deferred_start` + выключатель A/B `DUOPULSE_DEFERRED_START=0`; юнит-тест `birth_blank_keeps_entry_until_first_document`. Та же схема для app-окон — src-tauri/src/webapps/window.rs (`AppWindows::note_url` пропускает about:). Внутренние страницы, file://, about: — как прежде. cargo build — без warnings (22:16).
- 26.12.2026, 22:19: стенд e2e/popups/popup-window.mjs — фаза G: 19 (первый запрос стартовой ленивой вкладки /opener.html), 19b (инкогнито-вкладка с адресом), 19c/19a (новая вкладка на «медленный» /slow.html: во всех снимках tabs:updated адрес целевой, about:blank не мелькает), 19d (все документы стенда из webview). e2e/session/run.mjs — проверка «about:blank в session.json не попадает» + switches DUOPULSE_CDP_PORT / DUOPULSE_E2E_NO_SINGLE_INSTANCE (без них стенд не живёт рядом с установленным DuoPulse: exe гаснет по мьютексу с code=0; порт 8899 — EACCES, запуск с E2E_SESSION_PORT=8971).
- 26.12.2026, 22:23–22:25: прогоны — норма 29/29; A/B (DUOPULSE_DEFERRED_START=0) 26/29, красные ровно 19/19b/19d (первый запрос: UA «…Edg/159.0.0.0», sec-ch-ua «Microsoft Edge WebView2»; Chromium; Not/A)Brand»); e2e/incognito/isolation-smoke 14/14; e2e/tabs/lazy-wake-smoke 14/14; e2e/bookmarks/bm-drag242 19/19 (ephemeral app-окно). Находка по httpLog: ту же страницу вслед за вкладкой запрашивает самофетч Core (проба иконки favicon.rs: UA Chrome/134 без client hints/кук) — карточка duopulse-339; в 19d запросы webview отличаем по наличию sec-ch-ua.
- 26.12.2026, 22:28: e2e/session/run.mjs — ALL PASS 12/12 (сессия: 10 вкладок, восстановление, ленивость, гейты старта; about:blank в session.json нет).
- 26.12.2026, 22:30: cargo test — lib 47 passed / 1 ignored, bin 641 passed / 0 failed / 8 ignored (+1 новый тест); vitest 102 файла / 1311 тестов — зелёные.
- 26.12.2026, 22:33: docs/02-architecture.md (строка `chrome-identity`: граница первого запроса снята отложенным стартом), AGENTS.md (описание стенда, +5 проверок 19–19d); версия 2.0.26 (tauri.conf.json), запущен релиз `npm run release`.


- 26.12.2026, 21:57:01: диспетчер взял задачу в работу (новый запуск).

- 26.12.2026, 21:57:01: диспетчер: модель ИИ для задания — GLM-5.4 (по умолчанию).
- 26.12.2026, 22:34–22:44: релиз 2.0.26 — десктоп `npm run release` (builds/duopulse_2.0.26_release/, GitHub Pages stable/canary, хаб «Скачать» Aila); Android `scripts/android-build.sh release` (DuoPulse-2.0.26-android-release.apk, 38,7 МБ, подписан); закрывающая перепубликация — канал Aila с полным набором 5 ассетов. Локальная копия C:\DuoPulse не обновлена (EBUSY — работает DuoPulse хозяина): закрыть DuoPulse и дать `npm run release -- --deploy-local`.
- 27.12.2026, 01:15: сессия возобновлена после обрыва (фоновая проверка worktree не завершилась — повторена); карточка перечитана — формулировка не менялась, ответов хозяина в журнале нет.
- 27.12.2026, 01:20: коммит без чужого WIP — в дереве лежат незакоммиченные правки карточек 324–326/329/336 (флажок commit: false); общие файлы (src-tauri/src/tabs/mod.rs, e2e/popups/popup-window.mjs, CHANGELOG.md) входят в коммит блоками «HEAD + правки 337». Коммитное дерево собрано во временном git-worktree: cargo build Finished 49,6 с, в файлах карточки предупреждений нет (8 dead_code в duo_mobile.rs — состояние самого HEAD). docs/02-architecture.md и AGENTS.md обновлены в рабочей копии, в коммит не вошли (их строки 337 — внутри того же WIP). Коммит 3aec93a.
- 27.12.2026, 01:30: CHANGELOG дописан; карточка duopulse-339 (самофетч Core пробы иконки с чужой идентичностью) заведена и зарегистрирована в «Хабе ИИ»; отчётный коммит docs + push. Все 5 критериев перепроверены по факту — status: done.

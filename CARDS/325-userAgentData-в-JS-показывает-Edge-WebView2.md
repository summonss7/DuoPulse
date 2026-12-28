---
id: duopulse-325
title: navigator.userAgentData в JS показывает «Microsoft Edge WebView2» — рассогласование с подменой Chrome-идентичности
status: done
priority: 2
created: 2026-12-24
updated: 2026-12-26
session: ""
build: false
commit: false
---
## Задача
Подмена Chrome-идентичности (duopulse-259, `apply_chrome_identity`) действует только на заголовки запросов: `User-Agent` без `Edg/`, `sec-ch-ua` с брендами «Google Chrome». В JS при этом `navigator.userAgentData.brands` отдаёт «Microsoft Edge WebView2, Chromium, Not/A)Brand, Microsoft Edge» — сайт видит рассогласованность (антибот-проверки, сервисы Google читают userAgentData в первую очередь). Найдено в ходе duopulse-322 на окне оплаты Google Pay.

Ожидаемое поведение: JS-поверхность (`navigator.userAgentData.brands` / `platform`) согласована с заголовками во вкладках и popup-окнах — init-скриптом на старте документа либо на уровне webview (Emulation.setUserAgentOverride с userAgentMetadata / настройки среды), без регрессий на YouTube и в сервисах Google.

## Критерии готовности
- [x] `navigator.userAgentData.brands` во вкладке и popup-окне не содержит «WebView2» и совпадает с брендами `sec-ch-ua` реальных запросов
- [x] Подмена по-прежнему действует на первый запрос вкладки и popup-окна (проверка Chrome-идентичности стендa e2e/popups/popup-window.mjs и его httpLog)
- [x] Нет регрессий на YouTube и в сервисах Google (прогон стендов duopulse-259 по выбору исполнителя), vitest и cargo test зелёные, cargo build без warnings
- [x] Изменение описано в CHANGELOG.md, документация (docs/02-architecture.md) обновлена

## Журнал
- 24.12.2026, 15:57: карточка создана — проблема выявлена по ходу duopulse-322 (снимок окна оплаты: ua без Edg/, brands «Microsoft Edge WebView2»).
- 26.12.2026, 07:02:51: флажок сборки версии ВЫКЛЮЧЕН Артёмом через Aila (aila-418): по завершении задания НОВУЮ ВЕРСИЮ программы НЕ собирать и номер версии НЕ поднимать — только правки, тесты, коммит, CHANGELOG и отчёт (для ЭТОЙ карточки это отменяет правило проекта о сборке).
- 26.12.2026, 07:02:57: флажок коммита ВЫКЛЮЧЕН Артёмом через Aila (scheduler-108): по завершении задания коммит в git НЕ делать и в GitHub НЕ пушить — только правки, тесты, CHANGELOG и отчёт (для ЭТОЙ карточки это отменяет правило проекта о коммите).


- 26.12.2026, 12:09:50: диспетчер взял задачу в работу (новый запуск).

- 26.12.2026, 12:09:50: диспетчер: модель ИИ для задания — GLM-5.4 (по умолчанию).
- 26.12.2026, 12:12: работа начата (сеанс диспетчера прервался, продолжен в 12:50). Копия проекта перед правками: backups/backup_2026-12-26_12-24-18 (backup.bat).
- 26.12.2026, 12:40: диагноз уточнён одноразовым CDP-пробником на debug-exe (код до правки): JS-бренды «Microsoft Edge WebView2» и во вкладке, и в popup; на проводе бренды Chrome нёс только запрос документа popup, а подресурсы страницы (fetch) из вкладки и popup уходили с брендами WebView2 при чистом UA; worker — тоже WebView2. Причина: Emulation.setUserAgentOverride через CallDevToolsProtocolMethod (без сессии DevTools) меняет заголовки навигаций, но до метаданных навигатора нового документа не доходит.
- 26.12.2026, 13:01: реализация. (1) content/chrome-identity.js — init-скрипт через content_machinery! (вкладки, popup-окна, app-окна, все фреймы, с старта документа): navigator.userAgentData — Proxy настоящего объекта (brands/getHighEntropyValues/toJSON отдают бренды и версии sec-ch-ua, прототип NavigatorUAData не тронут), геттер Navigator.prototype — bound-нативная функция; не-брендовые подсказки (platformVersion, architecture, bitness, model, wow64) нативные. (2) install_request_blocker переписывает брендовые sec-ch-ua / sec-ch-ua-full-version-list подресурсов (ChromeIdentityHeaders). (3) Метаданные вынесены в chrome_identity_metadata — один источник для Emulation, заголовков и JS (cargo-тест chrome_identity_js_constants сверяет константы скрипта). Выключатель DUOPULSE_CHROME_IDENTITY=0 — общий.
- 26.12.2026, 13:09: слой «переигрывание override по NavigationCompleted» опробован и снят: worker'ы остаются с брендами WebView2 — вызов без прикреплённой сессии DevTools до движка не доходит, а прикреплённая сессия в Chromium отключает BFCache. Граница worker'ов — справочно в extra проверки 8c; вопрос Артёму в «Хаб ИИ» (id dp325q_1798283553408).
- 26.12.2026, 13:12: стенд e2e/popups/popup-window.mjs: +3 проверки (8a–8c: brands без WebView2 во вкладке и popup; равенство брендам sec-ch-ua запроса документа popup и fetch-подресурсов обоих; getHighEntropyValues и целостность поверхности) — 21/21; A/B DUOPULSE_CHROME_IDENTITY=0 — 16/21 (краснеют 8, 8a–8c, 15). vitest 1301/1301 (+10 content/chrome-identity.test.ts), tsc чисто, cargo build без warnings. Первый запрос новой вкладки по-прежнему обгоняет установку обработчиков (известная граница duopulse-259) — карточка duopulse-337.
- 26.12.2026, 13:20:cargo test — 629 passed (bin) + 47 passed (lib), 0 failed, без warnings; vitest — 1301/1301 (100 файлов). Регрессии: e2e/popups/google-pay-live.mjs — 9/9 (окно оплаты на accounts.google.com: brands «Chromium, Google Chrome, Not.A/Brand»); e2e/subtitles/pause-no-autoplay.mjs — все проверки (YouTube). Попутно починен запуск pause-no-autoplay (DUOPULSE_CDP_PORT + DUOPULSE_E2E_NO_SINGLE_INSTANCE в окружении стенда).
- 26.12.2026, 13:20: CHANGELOG.md — запись с временем начала/окончания; docs/02-architecture.md — строка chrome-identity; AGENTS.md — запись стенда. Версия не собиралась (build: false), коммит не делался (commit: false). Все критерии перепроверены по факту — карточка закрыта.

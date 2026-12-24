---
id: duopulse-325
title: navigator.userAgentData в JS показывает «Microsoft Edge WebView2» — рассогласование с подменой Chrome-идентичности
status: todo
priority: 2
created: 2026-12-24
updated: 2026-12-24
session: ""
---
## Задача
Подмена Chrome-идентичности (duopulse-259, `apply_chrome_identity`) действует только на заголовки запросов: `User-Agent` без `Edg/`, `sec-ch-ua` с брендами «Google Chrome». В JS при этом `navigator.userAgentData.brands` отдаёт «Microsoft Edge WebView2, Chromium, Not/A)Brand, Microsoft Edge» — сайт видит рассогласованность (антибот-проверки, сервисы Google читают userAgentData в первую очередь). Найдено в ходе duopulse-322 на окне оплаты Google Pay.

Ожидаемое поведение: JS-поверхность (`navigator.userAgentData.brands` / `platform`) согласована с заголовками во вкладках и popup-окнах — init-скриптом на старте документа либо на уровне webview (Emulation.setUserAgentOverride с userAgentMetadata / настройки среды), без регрессий на YouTube и в сервисах Google.

## Критерии готовности
- [ ] `navigator.userAgentData.brands` во вкладке и popup-окне не содержит «WebView2» и совпадает с брендами `sec-ch-ua` реальных запросов
- [ ] Подмена по-прежнему действует на первый запрос вкладки и popup-окна (проверка Chrome-идентичности стендa e2e/popups/popup-window.mjs и его httpLog)
- [ ] Нет регрессий на YouTube и в сервисах Google (прогон стендов duopulse-259 по выбору исполнителя), vitest и cargo test зелёные, cargo build без warnings
- [ ] Изменение описано в CHANGELOG.md, документация (docs/02-architecture.md) обновлена

## Журнал
- 24.12.2026, 15:57: карточка создана — проблема выявлена по ходу duopulse-322 (снимок окна оплаты: ua без Edg/, brands «Microsoft Edge WebView2»).

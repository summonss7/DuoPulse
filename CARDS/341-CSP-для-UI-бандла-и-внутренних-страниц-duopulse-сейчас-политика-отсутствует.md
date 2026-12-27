---
id: duopulse-341
title: CSP для UI-бандла и внутренних страниц duopulse:// — сейчас политика отсутствует (tauri.conf.json security.csp: null)
status: todo
priority: 2
created: 2026-12-27
updated: 2026-12-27
session: ""
wish: w_Dp321CspHarden
---
## Задача
Находка аудита безопасности duopulse-321 (этап 1/4): в src-tauri/tauri.conf.json `app.security.csp`
= null — внутренние страницы (history/settings/passwords/newtab/diagnostics/docs/viewsource), хром и
панели исполняются без Content-Security-Policy. Правки UI аккуратны (аудит: 65 innerHTML-синков,
интерполяция только статических i18n-строк; 538 использований textContent/escape), но любая будущая
интерполяция заголовка страницы/имени закладки в разметку станет исполняемым скриптом с доступом ко
всем командам приложения (capabilities default/pages). CSP — страховка глубокоэшелонированной защиты.

Что сделать:
1. Задать CSP в tauri.conf.json (только для app-origin — страницы сайтов в webview вкладок она не
   касается). Отправная точка: `default-src 'self'; script-src 'self'; style-src 'self'
   'unsafe-inline'; img-src 'self' data: blob: https: http:; font-src 'self' data:; media-src 'self'
   blob: data: https: http:; worker-src 'self' blob:; connect-src 'self' ipc: http://ipc.localhost;
   frame-src 'self' https: http: blob:` — уточнить по факту нарушений: слушать
   `securitypolicyviolation` + Log.entryAdded в стенде e2e/audit/user-walk.mjs на всех внутренних
   страницах и панелях (просмотрщик docs — mammoth/docx-preview, PDF — pdf.js worker/blob, загрузки
   blob:, изображения, view-source, диагностика, под-панель).
2. Стенд: проверка «CSP применён» (инлайн-скрипт тестовой вставки на app-origin не исполняется) +
   «нет нарушений на разделах» (0 securitypolicyviolation); A/B — с csp: null проверка «применён»
   краснеет.
3. Мобильная ветка (tauri.android.conf.json, withGlobalTauri: true) — отдельным шагом после
   десктопа: там UI-webview один и в нём же живут iframe-вкладки; согласовать с итогами пробы IPC
   из iframe (этап 3/4 цепочки duopulse-321).

## Критерии готовности
- [ ] CSP задан в конфиге десктопа; стенд user-walk на всех внутренних страницах и панелях не видит ни одного нарушения securitypolicyviolation, разделы работают (скриншоты + e2e-стенды по разделам зелёные)
- [ ] Проверка «CSP применён» добавлена в стенд (A/B: без CSP краснеет)
- [ ] Решение по мобильной ветке зафиксировано (задан/не задан + почему)
- [ ] CHANGELOG.md обновлён; документация (docs/02-architecture.md — безопасность) — по факту правки

## Журнал
- 27.12.2026, 03:25: карточка заведена по находке аудита безопасности (duopulse-321, этап 1/4).

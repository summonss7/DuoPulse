---
id: duopulse-351
title: CSP мобильной ветки Android (UI-webview с iframe-вкладками) — после пробы IPC из iframe (этап 3/4 duopulse-321)
status: todo
priority: 3
created: 2026-12-27
updated: 2026-12-27
session: ""
wish: w_Dp341MobileCsp
---
## Задача
Десктоп получил CSP (duopulse-341: `security.csp` tauri.conf.json — Tauri доставляет политику
заголовком ответа tauri-протокола каждому `.html` app-origin). Мобильная ветка его НЕ получила
сознательно: в tauri.android.conf.json стоит явный `"security": {"csp": null}` (платформенный конфиг
мержится поверх базового по RFC 7396 — `null` снимает политику). Причины:
1. На Android UI-webview один, и в нём же живут iframe-вкладки сайтов (src/mobile/tabs.ts,
   withGlobalTauri: true) — десктопная политика с `frame-src 'none'` закрыла бы все вкладки.
2. Проба IPC из постороннего iframe UI-webview (этап 3/4, duopulse-346) отчёта не дала — состав
   источников политики для мобильной ветки не с чем согласовать.

Что сделать:
1. Закрыть пробу IPC из iframe UI-webview (стенд e2e/audit/user-walk-mobile.mjs, наработки
   duopulse-346): может ли посторонний origin внутри iframe достучаться до Tauri API
   (`window.__TAURI_INTERNALS__` / invoke) и чем это ограничено (capabilities, remote-домены).
2. По итогам задать мобильную CSP в tauri.android.conf.json (вместо `null`): учесть iframe
   вкладок (frame-src только под источники вкладок), pdf.js (src/mobile/pdf.ts — worker из чанка
   `?url`, blob:), `http://mobilevideo.localhost`, эмбеды Instagram/YouTube, сетевые вызовы duo
   (src/mobile/duo/session.ts), VPN-прокси. Рабочий стол — не трогать (его политика — duopulse-341).
3. Стенд: проверки «CSP применён» и «нет нарушений» в e2e/audit/user-walk-mobile.mjs; учесть, что
   политика доставляется только сборке с custom-protocol (release x86_64 — паттерн
   e2e/mobile/asr-local-release-smoke.mjs), debug-APK с dev-сервером её не видит; A/B — APK 2.0.29.

## Критерии готовности
- [ ] Проба IPC из iframe закрыта выводом (может / не может + чем ограничено), записана в журнал карточки
- [ ] CSP задан в tauri.android.conf.json; стенд user-walk-mobile на release-сборке: CSP применён, 0 нарушений, вкладки / плеер / pdf / docs работают
- [ ] CHANGELOG.md обновлён; docs/02-architecture.md §9 — мобильная политика по факту

## Журнал
- 27.12.2026, 09:40: карточка заведена по ходу duopulse-341 (решение «мобильной ветке CSP пока не задан» + причины), критерий 3 карточки 341.

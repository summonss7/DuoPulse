---
id: duopulse-341
title: CSP для UI-бандла и внутренних страниц duopulse:// — сейчас политика отсутствует (tauri.conf.json security.csp: null)
status: done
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
- [x] CSP задан в конфиге десктопа; стенд user-walk на всех внутренних страницах и панелях не видит ни одного нарушения securitypolicyviolation, разделы работают (скриншоты + e2e-стенды по разделам зелёные)
- [x] Проверка «CSP применён» добавлена в стенд (A/B: без CSP краснеет)
- [x] Решение по мобильной ветке зафиксировано (задан/не задан + почему)
- [x] CHANGELOG.md обновлён; документация (docs/02-architecture.md — безопасность) — по факту правки

## Журнал
- 27.12.2026, 03:25: карточка заведена по находке аудита безопасности (duopulse-321, этап 1/4).


- 27.12.2026, 09:13:43: диспетчер взял задачу в работу (новый запуск).

- 27.12.2026, 09:13:43: диспетчер: модель ИИ для задания — GLM-5.4 (по умолчанию).

- 27.12.2026, 13:12: механика по исходникам tauri 2.12.5 — security.csp доставляется заголовком ответа tauri-протокола каждому .html app-origin (UI-webview, страницы page-*, панели) на релизной сборке; в dev страницу отдаёт vite — политики нет; платформенный конфиг мержится по RFC 7396. Политика задана в src-tauri/tauri.conf.json (ужата против отправной точки: frame-src 'none', media-src без удалённых источников, + object-src/base-uri/form-action/frame-ancestors).
- 27.12.2026, 13:12: стенд user-walk — фаза «csp» (4 проверки, код выхода 1 при красной), слушатель на новый документ + перезагрузка, набор + docs/viewsource, панели меню/прокси/VPN. Критерий 2: exe с CSP 4/4 (заголовок 9/9, нарушений 0), A/B exe 2.0.28 — 1/4 (inline=1 handler=1), rc=1.
- 27.12.2026, 13:12: мобильная ветка — решение «пока не задан»: tauri.android.conf.json — явный csp: null (iframe-вкладки в UI-webview; проба IPC из iframe по duopulse-346 без вывода), карточка duopulse-351. Критерий 3.
- 27.12.2026, 13:12: критерий 1 — разделы работают (скриншоты user-walk), нарушений 0; смежные стенды на релизном exe: file-open-activate 13/13, isolation-smoke 14/14, local-video-sound-smoke 12/12.
- 27.12.2026, 13:12: вне карточки — фаза keyboard-tabs стенда падает таймаутом Input.dispatchKeyEvent и на исходном стенде из HEAD с exe 2.0.28: карточка duopulse-352. Проверки: typecheck чист, vitest 104/1323, cargo test lib 47 / bin 643 — зелёные.
- 27.12.2026, 13:12: docs/02-architecture.md §9, AGENTS.md, CHANGELOG — запись внесена. Критерий 4.

- 27.12.2026, 13:36: коммит 2f80fac (политика + стенд + документация + карточки 351/352) запушен; релиз 2.0.29 по полной цепочке (13:12:55–13:19:48: Windows-сетап + подпись, Android-APK, каналы Aila stable+canary — полный набор 5 ассетов, GitHub Pages, хаб «Скачать», C:\DuoPulse); контрольный user-walk на релизном exe — CSP 4/4, rc=0 (заголовок 9/9, нарушений 0); мерж конфигов проверен самим read_from Tauri (Windows с политикой, Android — csp снят); cargo test на финальном дереве — lib 47 / bin 643 зелёные; карточка done — 4/4.

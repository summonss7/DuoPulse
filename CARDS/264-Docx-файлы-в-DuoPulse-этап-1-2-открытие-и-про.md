---
id: duopulse-264
title: Docx-файлы в DuoPulse — этап 1/2: открытие и просмотр (Windows + Android)
status: done
priority: 1
created: 2026-12-11
updated: 2026-12-11
session: ""
src: CARD
parent: duopulse-262
build: true
---
## Задача
Этап 1 цепочки duopulse-262 (пожелание Артёма: «проверь, открываются ли доковские файлы, нужно открыть и подкорректировать»). На ОБЕИХ платформах DuoPulse должен открываться и показываться файл .docx из системы:

- **Windows**: двойной клик / «Открыть с помощью → DuoPulse» по .docx (новая ассоциация в tauri.conf.json + SHELL_OPEN_EXTENSIONS) открывает внутреннюю страницу-просмотрщик `duopulse://docs` (как duopulse://history) с рендером документа (библиотека docx-preview, страницы как в Word); байты файла фронтенд читает командами Core кусками base64 (паттерн mobile_pdf_chunk). «Открыть с помощью» по старому формату .doc (без регистрации ассоциации, чтобы не перехватывать у Word) показывает в той же странице внятное сообщение «старый формат — пересохраните в .docx».
- **Android**: intent-filter application/vnd.openxmlformats-officedocument.wordprocessingml.document (генерит tauri-CLI из fileAssociations — не должно остаться мёртвых интентов: хелпер обязан принять файл), новый Kotlin-хелпер копирует контентный URI в cache/docx (паттерн MobilePdfHelper), команды mobile_docx_take/mobile_docx_chunk, мобильный оверлей-просмотрщик поверх UI (паттерн m-pdf из src/mobile/pdf.ts), poll на старте/возврате фокуса.
- Рендер-ядро (сборка байтов из кусков, границы, ошибки busy/noperm) — общее для платформ, чистые функции покрыты vitest.

Границы этапа: просмотр БЕЗ правки/сохранения (это этап 2/2, карточка duopulse-265); старый бинарный формат .doc не парсим (сообщение-подсказка); odt/rtf вне задачи.

## Критерии готовности
- [x] .docx, открытый из проводника Windows при живом и при закрытом DuoPulse, показывается во встроенном просмотрщике (текст/заголовки/таблицы читаются, есть имя файла)
- [x] «Открыть с помощью → DuoPulse» по .docx работает и со сменой окна (single-instance форвард)
- [x] «Открыть с помощью» по .doc показывает страницу-подсказку «старый формат — пересохраните в .docx», без ассоциации .doc в системе (Word остаётся владельцем)
- [x] Android: DuoPulse появился в «Открыть с помощью» для .docx, файл открывается оверлеем-просмотрщиком, «домой»/закрыть возвращает UI; повторное открытие при живом приложении (onNewIntent) тоже работает
- [x] Мобильный путь валидируется (только cache/docx) — как is_pdf_cache_path, тесты на хосте
- [x] Чистые функции (валидаторы путей, сборка кусков, ошибки) — vitest/cargo-тестами
- [x] Смоук e2e: десктоп (CDP: duopulse.exe с .docx в argv → контент страницы docs) и мобильный (эмулятор, VIEW-intent → оверлей) — зелёные, артефакты в .gitignore
- [x] npm run typecheck, npm run test, cargo test — без падений и warnings
- [x] Десктоп-релиз и мобильный релиз в том же сеансе (npm run release → android-build.sh release → publish-only), версия поднята
- [x] CHANGELOG.md — запись этапа (дата-время начала/окончания, как проверено, коммит)
- [x] Коммит и push в том же сеансе; в журнале duopulse-262 — отметка этапа 1/2

## Журнал
- 11.12.2026: карточка создана как этап 1/2 цепочки duopulse-262 (разбивка по aila-339).
- 11.12.2026, ~09:00–10:40: реализация этапа целиком.
  Ядро Rust: ассоциация .docx в tauri.conf.json (манифест Android генерит tauri-CLI); SHELL_OPEN_EXTENSIONS + docx/doc → shell-open ведёт на внутреннюю страницу duopulse://docs?src=… (docs.rs: docs_url/src_of_docs_url, куски read_chunk позиционно, base64; тесты на хосте; url::Url напрямую — tauri::Url в lib-таргете тянул десктопную машинерию в тест-бинар, 0xc0000139 грабли duopulse-085); команды контракта docs.context/docs.read_chunk в bridge.rs (+ tab_url в TabManager, реестр internal_page_name «docs»); mobile_docx.rs (take/chunk, валидатор is_docx_cache_path, тесты) + MobileDocxHelper.kt (паттерн MobilePdfHelper: busy/noperm, cache/docx) + intent-filter манифеста; base64-крейт перенесён в общие [dependencies] (мобильной либе нужен).
  Фронтенд: общее ядро src/docs/viewer.ts (assembleBytes/readDocBytes/isLegacyDoc/renderDocx/fitDocWidth; docx-preview + docx в package.json), страница duopulse://docs src/pages/docs.ts (роутер main.ts; .doc — подсказка «пересохраните в .docx»; снапшот __duopulseDocs для e2e; самозапуск как у apps.ts), мобильный оверлей src/mobile/docs.ts (паттерн m-pdf, poll/close, снапшот __duopulseMobileDocs), wiring в mobile.ts (pollFiles, закрытие оверлея во всех ветках), CSS style.css + mobile/mobile.css, словари i18n 5 языков (8 строк), bridge-клиент docs.context/readChunk + gen:bridge.
  Проверки: vitest 932/932 (+7 viewer.test.ts, +2 cases client.test.ts), cargo test 566/566 зелёные (lib 41 + bin 526, включая новые docs_url/read_chunk/tab_url/is_docx_cache_path), typecheck чист; контракт bridge v15 с docs.*.
- 11.12.2026, ~10:40–11:30: e2e-смоук десктопа e2e/page/docs-smoke.mjs — 9/9 ЗЕЛЁНЫЙ (сгенерированный библиотекой docx настоящий .docx через argv debug-exe; CDP-порт — DUOPULSE_CDP_PORT, не WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS; большой документ — несжимаемый hex 709 КБ = несколько base64-кусков duopulse-260; .doc — legacy-подсказка; single-instance форвард argv при живом окне — вторая docs-вкладка, SKIP по чужому мьютексу duopulse-163; ловушка waitFor: exitCode 0 фальшив — ждать событие exit). Грабли, найденные смоуком: init-скрипт страницы docs не самозапускался (добавлен вызов как у apps.ts) — 8/9 → 9/9.
- 11.12.2026, ~11:30: сборка debug-APK x86_64 (android-build.sh debug x86_64), мобильный смоук e2e/mobile/docs-smoke.mjs — в работе.
- 11.12.2026, ~12:30–13:20: мобильный смоук 10/10 ЗЕЛЁНЫЙ. Грабли по пути:
  (1) fileAssociations .docx добавлен и в tauri.android.conf.json — Android-сборка читает СВОЙ конфиг (видео-ассоциации 179 живут там же); intent-filter в манифесте gen/android — ручная правка между маркерами tauri-file-associations (init НЕ перегенерирует существующий манифест; pdf/video фильтры с pathPattern — такой же ручной_pattern прошлых карточек);
  (2) `tauri android init` печёт в BuildTask.kt машинный путь node→npm — откат git checkout (грабля duopulse-081 жива);
  (3) мобильный снапшот __duopulseMobileDocs без поля status (не как у страницы) — стенд ждёт open+sections+!error;
  (4) документ >512 КБ для провокации нескольких кусков — НЕ случайный текст в абзацах (deflate сжимает повторяющиеся строки), а случайный hex по 5 КБ на абзац.
  Смоук: pm query-activities docx → DuoPulse; VIEW content-URI MediaStore c грантом → оверлей (open=true, имя, секции); текст h1 в DOM; скриншот 1.2 МБ; «✕» закрыл; повторный VIEW при живом приложении (onNewIntent → poll) снова открыл; logcat чист. Оба стенда описаны в AGENTS.md, артефакты в .gitignore.


- 11.12.2026, 13:10: РЕЛИЗ 1.1.15 обеих платформ в том же сеансе: десктоп npm run release (GitHub Pages stable+canary push 884d574 «duopulse 1.1.15», канал Aila + хаб «Скачать» — DuoPulse-1.1.15-setup-release.exe, устаревший 1.1.14 убран), Android scripts/android-build.sh release (APK 38.3 МБ подписан duopulse-release.keystore, канал Aila) + закрывающий publish-only: канал — полный набор 5 ассетов (APK, setup, sig, latest, latest-canary), версия поднята 1.1.14 → 1.1.15 (package.json = tauri.conf.json = Cargo.toml). Локальная копия C:\DuoPulse не обновилась (EBUSY — живой установленный DuoPulse.exe pid 41700; тот же случай, что в 258/260): догонит апдейтером при следующем перезапуске приложения либо следующим релизом. Карточка закрыта (done); этап 2 — duopulse-265 в очереди.

---
id: duopulse-326
title: WebMessage из popup-окон не доходит до обработчиков Core (контентный бандл в popup без ответов)
status: todo
priority: 2
created: 2026-12-24
updated: 2026-12-24
session: ""
---
## Задача
После duopulse-322 popup-окна (`src-tauri/src/popup.rs`, `NewWindowResponse::Create`) получают контентные обработчики (`install_content_handlers` вызывается до навигации), но сообщения `WebMessageReceived` из документа popup-окна не доходят ни до COM-обработчиков Core, ни до Tauri IPC — проверялось ранней и поздней регистрацией. Навигация, заголовок документа и `WindowCloseRequested` при этом работают. Итог: в popup-окнах контентный бандл не получает ответов Core (субтитры, перевод, загрузки и прочие команды).

Ожидаемое поведение: команды контентного бандла из popup-окон доходяют до Core и отвечают так же, как во вкладках.

## Критерии готовности
- [ ] Причина найдена и описана в журнале (кто забирает WebMessage popup-окна: IPC wry/Tauri для WebviewWindow против ручных add_WebMessageReceived, порядок обработчиков, отдельный ICoreWebView2 окна)
- [ ] Вызов известной команды контентного бандла из popup-окна доходит до Core и возвращает ответ (проверка расширена в e2e/popups/popup-window.mjs)
- [ ] Прежние 18 проверок стенда e2e/popups/popup-window.mjs зелёные; vitest и cargo test без регрессий, cargo build без warnings
- [ ] Изменение описано в CHANGELOG.md, документация (docs/02-architecture.md — строка модуля `popup`) обновлена

## Журнал
- 24.12.2026, 15:57: карточка создана — проблема выявлена по ходу duopulse-322 (шина window.close через WebMessage не сработала; перехвачено адресом-маркером в on_navigation).

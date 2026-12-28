---
id: duopulse-356
title: Мобильный паритет: самофетч иконки Android-ветки ходит с чужой идентичностью (константа Chrome/134 Win64) — идентичность WebView и добыча иконки через оверлей
status: todo
priority: 3
created: 2026-12-28
updated: 2026-12-28
session: ""
wish: w_Dp356MobileFaviconIdentity
---
## Задача
В мобильной либе (mobile_history.rs: history.favicon / history.favicon_hint → favicon.rs) запросы Core идут с дежурной константой UA «Chrome/134.0.0.0, Windows NT 10.0; Win64; x64» и без client hints и Accept-Language — на телефоне это «второй клиент» рядом с WebView (Chrome/1xx Mobile, Linux; Android), та же проблема, что на десктопе закрыта в duopulse-339. Сделать паритет: (1) оверлей (MobileWebHelper.probeFavicon / хук __duopulseFaviconHint) передаёт вместе с подсказкой userAgent своего WebView → history_favicon_hint записывает Identity (favicon::note_tab_identity) и Core ходит с ней (favicon::request_headers уже общий); (2) однодоменную иконку и корневые фолбэки при живом оверлее качает сам оверлей (evaluateJavascript → fetch с куками → JNI-хук → favicon::page_resolve), документ из Core при живом оверлее не запрашивается (mobile_history::history_favicon); (3) бот-блок подсказки — уже общая логика (favicon::HintGate), проверить на смоуке. Объём и приоритет — согласовать с Артёмом вопросом в «Хабе ИИ».

## Критерии готовности
- [ ] Запросы Core мобильной ветки (history.favicon без оверлея) идут с UA и client hints вебвю устройства — журнал запросов локального стенда (e2e/mobile/favicon-refresh-smoke или новый смоук), константы Chrome/134 Win64 нет
- [ ] При живом оверлее однодоменную иконку качает сам оверлей (куки), Core документ не запрашивает
- [ ] cargo test (lib) и мобильный смоук зелёные, CHANGELOG.md и документация обновлены

## Журнал
- 28.12.2026: карточка заведена по ходу duopulse-339 (самофетч иконки Core: идентичность вкладки + живая вкладка — десктоп).

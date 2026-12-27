---
id: duopulse-353
title: cargo test либы DuoPulse — после пересборки с новым cfg(test)-модулем в lib.rs тестовый бинарник не стартует (0xC0000139 STATUS_ENTRYPOINT_NOT_FOUND: появляется импорт WebView2Loader.dll, common-controls резолвится в WinSxS 5.82)
status: todo
priority: 4
created: 2026-12-27
updated: 2026-12-27
session: ""
wish: w_Dp341LibTestLoader
---
## Задача
Найдено по ходу duopulse-341. Тестовый бинарник lib (target/debug/deps/duopulse_lib-*.exe) после
пересборки с новым тестовым модулем в lib.rs (тест звал `tauri::utils::config::parse::read_from`)
не запускается: «process didn't exit successfully … exit code: 0xc0000139,
STATUS_ENTRYPOINT_NOT_FOUND». Тот же бинарник, пересобранный без этого модуля (lib.rs = HEAD),
стартует и проходит (lib 47 passed / 1 ignored). Разница в импортах: у нерабочего появляется
`WebView2Loader.dll` (GetAvailableCoreWebView2BrowserVersionString), `ldd` показывает
`comctl32.dll` из WinSxS common-controls 5.82; подкладывание правильного WebView2Loader.dll рядом
с exe и в PATH не помогает. Точная причина не выяснялась (предположение — манифест/.rsrc-мерж
тестовых бинарников, область build.rs: нейтральный default-manifest.o через `-B`, duopulse-231).
Модуль убран, lib.rs = HEAD; наблюдение однократное.

Что сделать:
1. Воспроизвести минимально: пустой `#[cfg(test)] mod` в lib.rs → `cargo test --lib`; затем то же с
   тестом, зовущим tauri::utils, — отделить «любой новый модуль» от «объекты tauri в тесте».
2. Найти, какой импорт не резолвится (loader snaps / gflags + имя точки входота и DLL), объяснить
   роль common-controls 5.82 из WinSxS и флага `-Wl,--exclude-all-symbols` (.cargo/config.toml).
3. Починить (build.rs / манифест тестовых бинарников) либо задокументировать обход в AGENTS.md;
   если чинится — вернуть в lib.rs тест мержа платформенных конфигов (security.csp: Windows с
   политикой, Android — снят; сейчас мерж проверен только мини-крейтом с read_from, duopulse-341).

## Критерии готовности
- [ ] Причина 0xC0000139 названа (DLL и точка входа), воспроизведена минимально
- [ ] cargo test с тестовым модулем в lib.rs проходит (lib + bin) — проверено модулем-пробой
- [ ] CHANGELOG.md обновлён; AGENTS.md — запись по факту (чинено или обход)

## Журнал
- 27.12.2026, 13:30: карточка заведена по ходу duopulse-341 (наблюдение однократное: модуль убран, детального разбора не было).

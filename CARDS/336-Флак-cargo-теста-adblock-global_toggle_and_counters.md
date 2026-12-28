---
id: duopulse-336
title: Флак cargo-теста adblock::tests::global_toggle_and_counters (параллельный прогон)
status: done
priority: 2
created: 2026-12-26
updated: 2026-12-26
session: ""
wish: w_Dp335AdblockFlake
build: false
commit: false
---
## Задача
В полном прогоне `cargo test` (src-tauri, десктоп-бин) тест adblock::tests::global_toggle_and_counters (src-tauri/src/adblock/mod.rs — первый assert `should_block` после `set_engine`) изредка падает при параллельном исполнении с другими тестами модуля: найдено 26.12.2026 в карточке duopulse-335 — 1 провал на первом полном прогоне, в изоляции 3/3 и на повторе полного прогона зелёный; код adblock при этом не менялся.

Подозрение: хелпер tests::service() у всех тестов процесса использует ОДИН временный каталог `duopulse-adblock-test-<pid>` (remove_dir_all + create_dir_all на каждый вызов) и правит env DUOPULSE_ADBLOCK_LISTS под ENV_LOCK, который держится только внутри service().

Сделать тест детерминированным: уникальный каталог на вызов service() (счётчик) и/или держать ENV_LOCK на время теста, если сервис читает env/файлы после конструирования; добиться 5 подряд стабильных полных прогонов тестов adblock.

## Критерии готовности
- [x] Причина гонки найдена и описана в журнале (что именно делили тесты)
- [x] Тест global_toggle_and_counters (и хелпер service()) не зависит от параллельных тестов: уникальный временный каталог на вызов и/или блокировка env на время теста
- [x] `cargo test --bin duopulse adblock` — 5 прогонов подряд без падений (результаты в журнале); полный `cargo test` зелёный, без warnings
- [x] Запись в CHANGELOG.md (дата-время начала и окончания, что сделано, как проверено, коммит)
- [x] Коммит и push — не требовался (флажок commit: false)
## Журнал
- 26.12.2026, 09:00: карточка создана агентом (duopulse-335) по правилу «найденная проблема — отдельная карточка».
- 26.12.2026, 15:08:40: приоритет изменён Артёмом через Aila: 3 → 2 (0 — самый быстрый).
- 26.12.2026, 15:09:08: флажок сборки версии ВЫКЛЮЧЕН Артёмом через Aila (aila-418): по завершении задания НОВУЮ ВЕРСИЮ программы НЕ собирать и номер версии НЕ поднимать — только правки, тесты, коммит, CHANGELOG и отчёт (для ЭТОЙ карточки это отменяет правило проекта о сборке).
- 26.12.2026, 15:09:10: флажок коммита ВЫКЛЮЧЕН Артёмом через Aila (scheduler-108): по завершении задания коммит в git НЕ делать и в GitHub НЕ пушить — только правки, тесты, CHANGELOG и отчёт (для ЭТОЙ карточки это отменяет правило проекта о коммите).


- 26.12.2026, 21:29:04: диспетчер взял задачу в работу (новый запуск).

- 26.12.2026, 21:29:04: диспетчер: модель ИИ для задания — GLM-5.4 (по умолчанию).
- 26.12.2026, 21:32: backup.bat — копия backups/backup_2026-12-26_21-32-34 (правка кода = серьёзное изменение, §3 стандарта); src-tauri/src/adblock/mod.rs в git был чистым.
- 26.12.2026, 21:43: Диагноз гонки (по коду). Тесты делили НЕ env, а каталог профиля на диске: все 38 вызовов tests::service() строили сервис в одном `%TEMP%\duopulse-adblock-test-<pid>` (remove_dir_all + create_dir_all на каждый вызов), а ENV_LOCK держался только до конца конструирования. Единственный писатель в этот каталог — тест frame_script_plan_skips_without_engine_and_when_disabled: `s.set_enabled_inner(None, false)` пишет settings.json с adblock.enabled=false уже БЕЗ лока. Если его запись попадает между create_dir_all и load_persisted чужого service() (флаг enabled читается с диска при конструировании), чужой сервис собран выключенным — первый же should_block выходит по `if !guard.enabled` (то самое «первый assert после set_engine»). Жертва — любой тест с assert should_block=true; под нагрузкой (эмулятор / LTO-сборка — поток вытесняется ровно в этом окне) чаще прочих ловил global_toggle_and_counters. Обратная сторона той же гонки: remove_dir_all чужого service() между create_dir_all и записью выключателя дал бы ошибку записи в тесте-писателе. Env ни при чём: DUOPULSE_ADBLOCK_LISTS читается только в list_defs() → new()/refresh_lists()/updater_loop(); тесты на service() после конструирования env не читают (refresh_lists зовут тесты под ENV_LOCK с manually построенными сервисами). Проверка диагноза — регрессионный тест service_profile_is_private_per_call (две нити: читатель дёргает service() и требует enabled=true, сосед пишет выключатель), A/B на прежнем и новом хелпере — ниже.
- 26.12.2026, 21:45: Диагноз подтверждён A/B на ПРЕЖНЕМ хелпере (тест-бинарник собран до правки: cargo test --bin duopulse --no-run, 49 с, без warnings). Регрессионный тест service_profile_is_private_per_call (читатель: 1500× service() и требование enabled=true; соседняя нить: 1500× service().set_enabled_inner(None,false)) — 5/5 ПАДЕНИЙ за 0–1 с: 3 раза «service() собран выключенным (итерация 2)», 2 раза «запись выключателя упала: записать …\settings.json: The system cannot find the path specified» (обратная сторона той же гонки — каталог снесён чужим service()). Стресс adblock::tests прежнего бинарника (80 прогонов: 20 раундов × 4 процесса, --test-threads=64, у каждого процесса свой %TEMP%): 29/80 провалов; жертвы — frame_script_plan_skips_without_engine_and_when_disabled ×9 (тест-писатель, ошибка записи), global_toggle_and_counters ×4 (ровно «assertion failed: s.should_block(None, "https://a.test/blocked/x.js", "script", None)»), cosmetic_generichide_suppresses_generic ×3, youtube_media_never_blocked_even_by_trusted_expire_rules ×2, two_engine_scheme_keeps_trusted_rules_over_cache ×2, scriptlet_multihost_ubo_youtube_rule_injects ×2, tubes_rules_block_xhamster_ad_network_not_content ×1. Вывод: жертва — любой тест, ждущий от свежего service() блокировки/готового движка; global_toggle_and_counters просто самый заметный, а без нагрузки окно в считанные микросекунды и пролазит редко.
- 26.12.2026, 21:52: ПРАВКА (src-tauri/src/adblock/mod.rs — только тестовый код модуля tests): service() возвращает обёртку TestService (Deref → AdblockService, Drop удаляет каталог) с ЛИЧНЫМ профилем duopulse-adblock-test-<pid>-<счётчик> на каждый вызов; ENV_LOCK остаётся на конструирование — после него сервис env не читает (list_defs() зовут только new()/refresh_lists()/updater_loop(), а refresh_lists-тесты держат ENV_LOCK сами и строят сервис вручную; правило записано в комментарии хелпера). 38 мест вызовов service() не менялись (обёртка разыменовывается; &s в early_response_for — deref-коэрция). Добавлен регрессионный тест service_profile_is_private_per_call (+1 тест бина): две нити — читатель требует от свежего service() enabled=true, сосед пишет выключатель; на прежнем хелпере падает (запись 21:45), на новом — зелёный.
- 26.12.2026, 21:52: Проверка A/B на НОВОМ бинарнике (сборка тест-бинарника cargo test --bin duopulse --no-run — 32 с, без warnings (21:45:58)). Регрессионный тест service_profile_is_private_per_call — 10/10 зелёные (1–2 с на прогон), после каждого прогона во временном каталоге не остаётся ни одного каталога service(); стресс adblock::tests нового бинарника в тех же условиях (80 перегруженных прогонов: 20 раундов × 4 процесса, --test-threads=64) — 0 провалов (на прежнем было 29/80); каталоги service() после стресса во временном каталоге не остаются. `cargo test --bin duopulse adblock` — 5 прогонов подряд без падений: 74 passed / 0 failed / 1 ignored в каждом (4–14 с), warnings=0. полный cargo test — lib 47 passed / 1 ignored + bin 640 passed / 8 ignored (+1 — новый регрессионный тест; отдельный запуск unittests src/main.rs с 0 тестов), 0 failed, 27 с, без warnings. typecheck чист (tsc --noEmit); vitest — 102 файла / 1311 тестов, всё зелёное (15 с).
- 26.12.2026, 21:52: Запись в CHANGELOG.md (26.12.2026 21:55); коммит и push не требовались (флажок commit: false); версия не собиралась (build: false); ROADMAP и документация не затронуты (правка тестового кода одного модуля, правило зафиксировано комментарием в хелпере). Временные файлы прогонов (%TEMP%\dp336*) удалены. Карточка — done.

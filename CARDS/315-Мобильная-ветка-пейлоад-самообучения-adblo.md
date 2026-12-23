---
id: duopulse-315
title: Мобильная ветка: пейлоад самообучения адблока в web-оверлее (паритет десктопа duopulse-314)
status: done
priority: 0
created: 2026-12-22
updated: 2026-12-23
session: ""
src: SELF
---
## Задача
Самообучение адблока (duopulse-314) на десктопе живёт так: детектор контент-бандла
(content/ad-learn.ts) → WebMessage «ad-learn» → AdblockService::learn_ad_hosts (правила
дописываются в profile/filters/duopulse-learned.txt, крошечный learned-движок режет
выученные хосты). Мобильная ветка получает СТАТИКУ (sites.txt общий, компилируется в
либу) и Core-механику (learn_ad_hosts компилируется в мобильную либу), но в web-оверлее
полного контент-бандла НЕТ — докладывать хосты некому: в оверлее работает только
точечная инъекция assets/duopulse/*.js (google-video.js, diia-poll-retry.js, favicon-probe.js
— паттерн duopulse-156/311).

Нужно: мобильный пейлоад детектора преролла (assets/duopulse/ad-learn.js — та же логика,
что в content/ad-learn.ts: играющее короткое видео + маркер «Реклама/Пропустить»,
хосты креатива/VAST из resource-timing, дедуп на документ, гварды YouTube) + проводка
доклада: onConsole (MobileWebHelper.kt, паттерн DPYT из duopulse-236) строку «DPADLEARN:»
→ JNI-команда mobile_adblock.rs → AdblockService::learn_ad_hosts (уже в либе). Профиль —
filesDir/profile, learned-файл переживает рестарт. Смоук по паттерну e2e/mobile/
google-video-smoke (CDP 9223): страница с прероллом → выученные хосты в duopulse-learned
статуса (mobile_adblock_status), повторная загрузка — хосты не отвечают, контент жив.

Учтено Core-механикой duopulse-314 — нужен только пейлоад+JNI-мост+смоук.

## Критерии готовности
- [x] Пейлоад assets/duopulse/ad-learn.js (документ-start через WebViewCompat, фолбэк
      в onPageFinished — как favicon-probe.js) детектирует преролл и докладывает
      консолью DPADLEARN с хостами креатива/VAST
- [x] MobileWebHelper.onConsole разбирает DPADLEARN → JNI mobile_adblock_learn →
      AdblockService::learn_ad_hosts (гварды Core уже есть)
- [x] Правила переживают рестарт приложения (filesDir/profile/filters/duopulse-learned.txt)
- [x] Смоук e2e/mobile/ad-learn-smoke.mjs (debug-APK + CDP 9223): выучено >0 правил,
      вторая навигация — выученные хосты блокируются, контент не задет; last-run в .gitignore
- [x] AGENTS.md: секция стенда + грабли
## Журнал
- 22.12.2026, 17:05: карточка создана из duopulse-314 (Core-механика и статика уже
  доставлены мобильной ветке 314; здесь — детектор в оверлее).
- 23.12.2026, 06:36:10: приоритет изменён Артёмом через Aila: 3 → 0 (0 — самый быстрый).
- 23.12.2026, 06:37:33: задание взято в работу немедленно Артёмом через Aila (scheduler-098): диспетчер запустит карточку вне очереди — параллельно текущей работе (та встанет на авто-паузу и вернётся после), а при свободном диспетчере — сразу основным слотом.


- 23.12.2026, 06:37:40: диспетчер: принудительный запуск (кнопка «В работу» в Aila, scheduler-098) — карточка идёт параллельно текущей работе; та встаёт на авто-паузу и вернётся в очередь после завершения этой.


- 23.12.2026, 06:37:40: диспетчер взял задачу в работу (новый запуск).

- 23.12.2026, 06:37:40: диспетчер: модель ИИ для задания — GLM-5.3 (по умолчанию).
- 23.12.2026, 07:05 (сеанс ZCode, начало работы 06:38): реализация целиком.
  Пейлоад assets/duopulse/ad-learn.js — порт content/ad-learn.ts (та же логика:
  играющий короткое креатив + маркер «Реклама», vast-токены resource-timing,
  content-негативный кэш, дедуп на документ, гварды top/протокол/YouTube),
  канал доклада — консоль DPADLEARN:{json} (страница/медиа/vast/content),
  идемпотентность маркером __dpAdLearn; регистрация installAdLearn
  (WebViewCompat document-start на «*»), фолбэк injectAdLearnLate в
  onPageFinished (паттерн diia-poll). Проводка: onConsole MobileWebHelper
  «DPADLEARN:» → MobileAdblockNative.learnHosts (инкогнито-гейт privateMode —
  в профиль не пишем) → JNI Java_…_learn (mobile_adblock.rs, JSON теми же
  полями, что WebMessage десктопа) → AdblockService::learn_ad_hosts; в logcat
  «ad-learn: +N правил (json)». Юнит-тесты src/mobile/ad-learn.test.ts — 15
  сценариев happy-dom (зерка content/ad-learn.test.ts + гварды канала).
  Смоук e2e/mobile/ad-learn-smoke.mjs — 11 проверок, детерминирован офлайн:
  «чужие» хосты через adb reverse (креатив 127.0.0.1:8901/VAST 8902 vs
  страница 10.0.2.2:8898), фикстуры ffmpeg в %TEMP%; прогон 11/11 на
  свежем AVD lecards_test (android-36): +1 правило ||127.0.0.1^, вторая
  навигация — 0 новых хитов креатива/VAST при растущих content-хитах,
  рестарт — правила уцелели и режут, инкогнито — гейт. Грабли первых
  прогонов: оверлей требует ЖЕСТА для медиа (тап в центр WebView, клик
  любой точки страницы), no-store на видео-ресурсах, pm clear на рераны,
  бинарные скриншоты только через screencap+pull. Тесты: vitest 1204/1204
  (+15), typecheck чист, cargo test 595+45 без warnings. Версия 2.0.11,
  debug-APK x86_64 в builds/duopulse_2.0.11_android_debug/. AGENTS.md —
  секция стенда, README — мобильный паритет самообучения.
- 23.12.2026, 07:35: релизы 2.0.11 (обе платформы, та же сессия): npm run
  release — DuoPulse_2.0.11_x64-setup.exe в builds/duopulse_2.0.11_release/
  (каналы GitHub Pages stable+canary — duopulse-updates 5929bd8, хаб
  «Скачать» Aila, локальная копия C:\DuoPulse обновлена);
  scripts/android-build.sh release — DuoPulse-2.0.11-android-release.apk
  (aarch64, 40,6 МБ) в builds/duopulse_2.0.11_android_release/ + корень
  builds/, канал Aila; node scripts/release.mjs --publish-only — объединение
  платформ: манифест канала с 5 ассетами 2.0.11 (duopulse-234, проверен
  живым GET), duopulse-updates 882e9ee. Отладочная сборка —
  builds/duopulse_2.0.11_android_debug/ (x86_64, эмулятор).
- 23.12.2026, 07:40: перепроверка КАЖДОГО критерия по факту: пейлоад
  assets/duopulse/ad-learn.js существует, document-start + фолбэк
  onPageFinished, доклад DPADLEARN с хостами креатива/VAST — доказан
  смоуком (logcat «ad-learn: +1 правил», media 127.0.0.1:8901); onConsole →
  MobileAdblockNative.learnHosts → JNI learn → learn_ad_hosts — в коде и
  зелёном прогоне; правила переживают рестарт — смоук проверка 7 (rules=1
  после force-stop, learned-движок снова режет креатив); смоук 11/11,
  last-run в .gitignore; AGENTS.md — секция стенда с граблями. Все 5/5 —
  done.
- 23.12.2026, 07:45: коммит 3acf198 (feat(mobile): duopulse-315 — пейлоад
  ad-learn.js + JNI-мост + смоук; версия 2.0.11), push origin main
  (154e62d..3acf198).

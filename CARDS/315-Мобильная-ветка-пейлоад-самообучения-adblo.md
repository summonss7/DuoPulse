---
id: duopulse-315
title: Мобильная ветка: пейлоад самообучения адблока в web-оверлее (паритет десктопа duopulse-314)
status: todo
priority: 3
created: 2026-12-22
updated: 2026-12-22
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
- [ ] Пейлоад assets/duopulse/ad-learn.js (документ-start через WebViewCompat, фолбэк
      в onPageFinished — как favicon-probe.js) детектирует преролл и докладывает
      консолью DPADLEARN с хостами креатива/VAST
- [ ] MobileWebHelper.onConsole разбирает DPADLEARN → JNI mobile_adblock_learn →
      AdblockService::learn_ad_hosts (гварды Core уже есть)
- [ ] Правила переживают рестарт приложения (filesDir/profile/filters/duopulse-learned.txt)
- [ ] Смоук e2e/mobile/ad-learn-smoke.mjs (debug-APK + CDP 9223): выучено >0 правил,
      вторая навигация — выученные хосты блокируются, контент не задет; last-run в .gitignore
- [ ] AGENTS.md: секция стенда + грабли
## Журнал
- 22.12.2026, 17:05: карточка создана из duopulse-314 (Core-механика и статика уже
  доставлены мобильной ветке 314; здесь — детектор в оверлее).

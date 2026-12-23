// DuoPulse ad-learn (duopulse-315) — document-start скрипт ВСЕХ http(s)
// страниц web-оверлея: мобильный паритет преролл-детектора самообучения
// адблока (десктоп — content/ad-learn.ts, duopulse-314; логика — та же,
// правки — в обоих).
//
// Зачем (жалоба duopulse-314 «hdrezka опять начала выскакивать реклама в
// начале — они поменяли алгоритм»): кино-сайты регулярно меняют сети
// прероллов (hdrezka: traffer → beloboka/adsvelio — следующая за
// блокировкой предыдущей), статические списки всегда догоняют с опозданием.
// Детектор распознаёт рекламу ПЕРЕД контентом по единственному надёжному
// признаку — ИГРАЕТ короткое (<3 мин) видео, а в DOM висит рекламный маркер
// («Реклама», «Пропустить через N», «Skip ad») — и докладывает хосты Core.
//
// Чем отличается от десктопа: контент-бандла в web-оверлее нет — канал
// доклада КОНСОЛЬ: console.log("DPADLEARN:" + JSON) ловит onConsole
// MobileWebHelper (паттерн DPYT duopulse-236) → JNI mobile_adblock_learn →
// AdblockService::learn_ad_hosts (гварды Core: свой хост/eTLD+1 и семью
// YouTube не учим, длинное видео — негативный кэш). Правила дописываются в
// filesDir/profile/filters/duopulse-learned.txt (переживает рестарт) и
// режутся крошечным learned-движком на любой странице.
//
// Хосты доклада (как у десктопа):
//  - media — хосты ИГРАЮЩЕГО рекламного видео (креатив с разовых хостов,
//    у hdrezka замаскирован под «cover.png») — самый сильный сигнал;
//  - vast — хосты VAST/ротаторов из resource-timing (токены в хосте+пути
//    vast/preroll/adtag/adstag/ad-rotator/adpod//ads/) — корень цепочки;
//  - content — хосты ДЛИННОГО (>5 мин) видео страницы: негативный кэш
//    Core, их учить нельзя (маркер «Реклама» переживает конец преролла в
//    DOM, длительность — единственная защита от заучивания CDN контента).
//    Шлём и без рекламы — кэш должен наполниться ДО первого преролла.
//
// Гварды: только top-документ (плееры кино-сайтов в кадрах — не наши),
// протокол http(s) и не-YouTube (SSAI-механика 089 — доклады лишь шум),
// каждый хост — один раз на жизнь документа, пассивен без играющего видео.
//
// Регистрирует MobileWebHelper.installAdLearn
// (WebViewCompat.addDocumentStartJavaScript, «*» — хост проверяет сам
// скрипт; рантайм без DOCUMENT_START_SCRIPT — тот же пейлоад в
// onPageFinished, идемпотентность — маркер __dpAdLearn). Юнит-тесты —
// src/mobile/ad-learn.test.ts. Смоук — e2e/mobile/ad-learn-smoke.mjs.
(function () {
  "use strict";
  if (window.__dpAdLearn) return; // фолбэк после document-start — не дублируем
  window.__dpAdLearn = true;
  if (window.top !== window) return; // детектор — про страницу, не про фреймы
  if (!/^https?:$/.test(location.protocol)) return;
  var pageHost = location.host; // с портом, как URL.host — сравнения честные
  if (/(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i.test(pageHost)) return;

  // Маркер рекламы в видимом тексте страницы (Реклама/Advertisement/Skip ad).
  var AD_TEXT_RE = /Реклам[ауы]|Advertisement|Пропустить (рекламу|через)|Skip ads?\b/i;
  // Токены VAST/ротаторов в URL ресурса (хост+путь, без query — не ловить
  // параметры-ссылки).
  var VAST_URL_RE = /vast|preroll|adtag|adstag|ad-rotator|adpod|\/ads?\//i;
  // Преролл длиннее — это уже не реклама перед контентом (щедрый потолок:
  // у hdrezka до ~90 с).
  var AD_VIDEO_MAX_DUR = 180;
  // Длинное видео = основной контент страницы.
  var CONTENT_MIN_DUR = 300;
  // Период опроса: только пока на странице есть видео (querySelectorAll по
  // пустому списку — копейки; innerText читаем лишь при играющем).
  var TICK_MS = 1500;
  // Минимальное окно проигрывания (с): играет = время уже идёт.
  var PLAYING_T_MIN = 0.3;

  /** Хост http(s)-URL либо null (blob:/data:/относительные — не кандидаты). */
  function adHostOf(url) {
    if (!url || !/^https?:/i.test(url)) return null;
    try {
      return new URL(url).host;
    } catch (e) {
      return null;
    }
  }

  /** Чистая логика опроса: видео + текст страницы → кандидаты. */
  function snapshot(videos, bodyText) {
    var out = { adText: false, playingAds: [], contentHosts: [] };
    var anyPlaying = false;
    for (var i = 0; i < videos.length; i++) {
      var v = videos[i];
      var host = adHostOf(v.currentSrc || v.src || "");
      var playing = !v.paused && !v.ended && (v.currentTime || 0) > PLAYING_T_MIN;
      if (!playing) continue;
      anyPlaying = true;
      var dur = isFinite(v.duration) ? v.duration || 0 : 0;
      if (dur >= CONTENT_MIN_DUR) {
        if (host && out.contentHosts.indexOf(host) < 0) out.contentHosts.push(host);
      } else if (host && (dur === 0 || dur <= AD_VIDEO_MAX_DUR)) {
        // dur=0 — метаданные не готовы; кандидат только при рекламном
        // маркере (окончательное решение за Core, свой хост не выучит).
        if (out.playingAds.indexOf(host) < 0) out.playingAds.push(host);
      }
    }
    // innerText дорог (reflow) и в невыданном документе пуст — textContent-
    // фолбэк покрывает тестовое окружение и старые движки.
    out.adText = anyPlaying && AD_TEXT_RE.test(bodyText);
    if (!out.adText) out.playingAds = [];
    return out;
  }

  /** Хосты VAST/ротаторов из resource-timing (токены в хосте+пути). */
  function vastHosts(perfUrls, limit) {
    var out = [];
    for (var i = 0; i < perfUrls.length && out.length < limit; i++) {
      var host = adHostOf(perfUrls[i]);
      if (!host || host === pageHost) continue;
      var path = "";
      try {
        path = new URL(perfUrls[i]).pathname;
      } catch (e) {
        continue;
      }
      if (VAST_URL_RE.test(host + path) && out.indexOf(host) < 0) out.push(host);
    }
    return out;
  }

  var reported = {}; // media+vast: один раз на документ
  var contentSent = {}; // content: один раз на документ
  /** Доклад консолью — канал DPADLEARN ловит onConsole MobileWebHelper. */
  function report(media, vast, content) {
    try {
      console.log("DPADLEARN:" + JSON.stringify({ page: pageHost, media: media, vast: vast, content: content }));
    } catch (e) {
      /* страница не виновата — детектор не должен мешать */
    }
  }

  setInterval(function () {
    try {
      var videos = document.querySelectorAll("video");
      if (!videos.length) return;
      var body = document.body;
      var snap = snapshot(videos, (body && (body.innerText || body.textContent)) || "");
      var newContent = [];
      for (var i = 0; i < snap.contentHosts.length; i++) {
        var ch = snap.contentHosts[i];
        if (!contentSent[ch]) {
          contentSent[ch] = 1;
          newContent.push(ch);
        }
      }
      if (!(snap.adText && snap.playingAds.length > 0)) {
        // Контент-хосты шлём и без рекламы: негативный кэш Core должен
        // наполниться ДО первого преролла на этой странице.
        if (newContent.length) report([], [], newContent);
        return;
      }
      var vast = [];
      var urls = [];
      try {
        var entries = performance.getEntriesByType("resource");
        for (var j = 0; j < entries.length; j++) urls.push(entries[j].name);
      } catch (e) {
        /* без resource-timing — vast-цепочку не узнаем, креатива хватит */
      }
      var vastAll = vastHosts(urls, 5);
      for (var k = 0; k < vastAll.length; k++) {
        if (!reported[vastAll[k]]) {
          reported[vastAll[k]] = 1;
          vast.push(vastAll[k]);
        }
      }
      var media = [];
      for (var m = 0; m < snap.playingAds.length; m++) {
        var h = snap.playingAds[m];
        if (h !== pageHost && !reported[h]) {
          reported[h] = 1;
          media.push(h);
        }
      }
      if (!media.length && !vast.length) return;
      report(media, vast, newContent);
    } catch (e) {
      /* страница не виновата — детектор не должен мешать */
    }
  }, TICK_MS);
})();

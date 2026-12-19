// DuoPulse page-video (duopulse-294) — document-start скрипт документов
// Instagram в web-оверлее.
//
// Зачем (жалоба Артёма: «ввожу строку https://www.instagram.com/share/… — кроме
// просмотреть хочу и скачать, сейчас даже просмотреть не могу, хочет чтоб я
// залогинился»): без входа Instagram показывает login-стену (интерстишл «X
// поделился роликом» → «Открыть приложение / Регистрация»), а адрес файла
// сервер отдаёт только после своих запросов. Страница-эмбед
// (/reel/<код>/embed/captioned/, MobileInstagram) и в анонимном WebView
// показывает ролик, автора, подпись и лайки — и адрес видео лежит в ней
// прямо в <video src> (CDN Instagram, файл отдаётся любому клиенту с
// диапазонами). Обычная страница играет через blob: (MediaSource) — там адрес
// виден в resource timing (диапазоны MSE идут тем же URL, у играющего
// ролика запросов больше).
//
// Что делает: собирает адреса видео CDN (прямой src/currentSrc/<source> и
// resource timing), каждый новый репортит console.log("DPVID:<json>") — ловит
// onConsole MobileWebHelper (⬇ шапки появляется, когда видео найдено), и
// отдаёт лучший по требованию: window.__duopulsePageVideo() → JSON-строка
// {url,name,poster,w,h,dur} (пункт «⬇ Скачать видео» / тап «⬇») либо "".
// Лучший: прямой src <video> важнее resource timing, дальше — у кого больше
// запросов, дальше — кто встретился раньше.
//
// Регистрирует MobileWebHelper.installPageVideo (WebViewCompat.
// addDocumentStartJavaScript на https://www.instagram.com/*; рантайм без
// DOCUMENT_START_SCRIPT — тот же пейлоад в onPageFinished). Юнит-тесты —
// src/mobile/page-video.test.ts.
(function () {
  "use strict";
  if (window.__dpPageVideo) return;
  window.__dpPageVideo = true;
  if (window.top !== window) return;
  var host = (location.hostname || "").toLowerCase();
  if (host !== "instagram.com" && host.slice(-14) !== ".instagram.com") return;

  var CDN = /^https:\/\/[^/]*\.cdninstagram\.com\//i;
  var FILE = /\.(mp4|webm|m4a|mov)(\?|#|$)/i;
  var POST = /^\/(?:p|reel|reels|tv)\/([\w-]+)/;
  var seen = {}; // url → {url, direct, hits, order, poster, w, h, dur}
  var order = 0;
  var out = window.console;

  /** Запомнить адрес; true — впервые (нужно репортить). */
  function note(url, direct, v) {
    var rec = seen[url];
    var fresh = false;
    if (!rec) {
      rec = seen[url] = { url: url, direct: false, hits: 0, order: order++, poster: "", w: 0, h: 0, dur: 0 };
      fresh = true;
    }
    rec.hits++;
    if (direct) rec.direct = true;
    if (v) {
      var poster = v.poster || v.getAttribute("poster") || "";
      if (!rec.poster && poster) rec.poster = poster;
      if (v.videoWidth > rec.w) rec.w = v.videoWidth;
      if (v.videoHeight > rec.h) rec.h = v.videoHeight;
      if (isFinite(v.duration) && v.duration > rec.dur) rec.dur = v.duration;
    }
    return fresh;
  }

  function collect() {
    var fresh = [];
    var els = document.querySelectorAll("video");
    for (var i = 0; i < els.length; i++) {
      var v = els[i];
      // blob:/data: — MediaSource, адрес файла не даёт; годится прямой https
      var u = v.currentSrc || v.src || "";
      if (/^https?:\/\//i.test(u) && CDN.test(u) && FILE.test(u) && note(u, true, v)) fresh.push(seen[u]);
      var srcs = v.querySelectorAll("source[src]");
      for (var j = 0; j < srcs.length; j++) {
        var s = srcs[j].src || srcs[j].getAttribute("src") || "";
        if (/^https?:\/\//i.test(s) && CDN.test(s) && FILE.test(s) && note(s, true, v)) fresh.push(seen[s]);
      }
    }
    try {
      var res = performance.getEntriesByType ? performance.getEntriesByType("resource") : [];
      for (var k = 0; k < res.length; k++) {
        var n = res[k].name;
        if (CDN.test(n) && FILE.test(n) && note(n, false, null)) fresh.push(seen[n]);
      }
    } catch (e) {
      /* resource timing недоступен — прямой src выше уже собран */
    }
    for (var f = 0; f < fresh.length; f++) {
      try {
        out.log("DPVID:" + JSON.stringify(fresh[f]));
      } catch (e) {
        /* консоль закрыта — пункты меню возьмут адрес по требованию */
      }
    }
  }

  function best() {
    var pick = null;
    for (var k in seen) {
      var r = seen[k];
      if (!pick) {
        pick = r;
      } else if (r.direct !== pick.direct) {
        if (r.direct) pick = r;
      } else if (r.hits !== pick.hits) {
        if (r.hits > pick.hits) pick = r;
      } else if (r.order < pick.order) {
        pick = r;
      }
    }
    return pick;
  }

  /** Автор публикации: первая ссылка на профиль (/username/ — в эмбеде
   *  абсолютная https://www.instagram.com/<username>/?utm_source=ig_embed);
   *  нет — только код публикации. */
  function author() {
    var PROFILE = /^(?:https?:\/\/(?:www\.)?instagram\.com)?\/([A-Za-z0-9_.]+)\/(?:[?#]|$)/;
    var NOT_USER = /^(p|reel|reels|tv|explore|accounts|share|embed)$/;
    var links = document.querySelectorAll("a[href]");
    for (var i = 0; i < links.length; i++) {
      var m = PROFILE.exec(links[i].getAttribute("href") || "");
      if (m && !NOT_USER.test(m[1])) return m[1];
    }
    return "";
  }

  function fileName() {
    var code = (POST.exec(location.pathname) || [])[1] || "";
    var who = author();
    var base = (who ? who + " " : "") + (code || "video");
    return base.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  }

  /** Адрес лучшего видео страницы — JSON-строка; видео нет — "". */
  window.__duopulsePageVideo = function () {
    collect();
    var b = best();
    if (!b) return "";
    return JSON.stringify({
      url: b.url,
      name: fileName(),
      poster: b.poster,
      w: b.w,
      h: b.h,
      dur: Math.round(b.dur),
    });
  };

  // ── наблюдатели ───────────────────────────────────────────────────────────
  function scan() {
    try {
      collect();
    } catch (e) {
      /* разметка меняется — следующий тик досмотрит */
    }
  }
  var timer = 0;
  function schedule() {
    if (timer) return;
    timer = setTimeout(function () {
      timer = 0;
      scan();
    }, 120);
  }
  // document-start: <html> ещё нет — наблюдатель вешаем, когда появится
  function arm() {
    var root = document.documentElement;
    if (!root) {
      setTimeout(arm, 30);
      return;
    }
    try {
      new MutationObserver(schedule).observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["src"],
      });
    } catch (e) {
      /* останутся тики и события */
    }
  }
  arm();
  var events = ["load", "loadedmetadata", "canplay", "play"];
  for (var e = 0; e < events.length; e++) document.addEventListener(events[e], scan, true);
  // тики: эмбед создаёт <video> после своих запросов — первые ~20 с
  var ticks = 0;
  var iv = setInterval(function () {
    scan();
    if (++ticks > 40) clearInterval(iv);
  }, 500);
  scan();
})();

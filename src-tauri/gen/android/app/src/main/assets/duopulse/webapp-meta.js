// DuoPulse webapp-meta (duopulse-250, этап 3/3 цепочки duopulse-243) — мета
// «установить сайт как приложение» для web-оверлея Android, зеркало
// content/webapp.ts этапа 1 (десктоп: бандл до <html>, WebMessage «webapp-meta»
// в Core; мобильный оверлей — отдельный WebView без бандла и без каналов, его
// слой пейлоадов — assets/duopulse/, паттерн google-video.js duopulse-236).
//
// Что делает: слушает document-событие 'duopulse-webapp-probe' (диспатчит
// пункт «📦 Установить приложение» ⋮-меню оверлея — Kotlin), собирает мету
// активного документа и кладёт снапшот в window.__duopulseWebappMeta (Kotlin
// читает evaluateJavascript; до завершения probe — null: свежесть гарантирована
// самим сбросом в начале probe). Состав меты — как у content/webapp.ts:
//   - link rel=manifest + фетч JSON из контекста страницы (same-origin/CORS,
//     мобильный TLS-профиль System WebView — duopulse-208; таймаут 4 с);
//   - манифест: name/short_name/start_url/display/theme_color + icons
//     (адреса против адреса манифеста — спека W3C, порядок по убыванию
//     заявленного размера, «any» = вес вектора 512);
//   - фолбэки документа: <title> и <link rel~=icon> (apple-touch-icon
//     приоритетнее декларативных), адреса абсолютные;
//   - отказ манифеста — не отказ установки: fetched:false, поля null, мета
//     всё равно уходит (имя из <title>, иконка из фавикон-конвейера).
// DOM — только чтение; сетевой запрос — один (манифест, CSP connect_src не
// трогаем — сайт сам его объявил). Идемпотентность — маркер __dpWebappMeta
// (document-start + поздний фолбэк onPageFinished не дублируют слушатель).
// Юнит-тесты — src/mobile/webapp-meta.test.ts.
(function () {
  "use strict";
  if (window.__dpWebappMeta) return;
  window.__dpWebappMeta = true;
  if (window.top !== window) return; // мета — только про топ-документ

  var MANIFEST_FETCH_TIMEOUT_MS = 4000;
  var ANY_ICON_WEIGHT = 512;
  var MAX_ICONS = 8;

  /** Максимальная заявленная сторона из sizes («192x192 512x512» → 512;
   * «any» → вес вектора; мусор → 0). Порядок иконок — по ней, убывание. */
  function iconSizeWeight(sizes) {
    var best = 0;
    var tokens = String(sizes || "").trim().toLowerCase().split(/\s+/);
    for (var i = 0; i < tokens.length; i++) {
      if (tokens[i] === "any") return ANY_ICON_WEIGHT;
      var m = /^(\d+)x(\d+)$/.exec(tokens[i]);
      if (m) {
        var side = Math.max(Number(m[1]), Number(m[2]));
        if (side > best) best = side;
      }
    }
    return best;
  }

  /** Собрать мету DOM без сети: адрес, title, link rel=manifest, link
   * rel~=icon (rel составной — «shortcut icon»; stylesheet не трогаем). */
  function collectDomMeta() {
    var manifestEl = document.querySelector('link[rel~="manifest"]');
    var manifestUrl = (manifestEl && manifestEl.getAttribute("href") || "").trim();
    var iconLinks = [];
    var links = document.querySelectorAll("link");
    for (var i = 0; i < links.length; i++) {
      var el = links[i];
      var tokens = (el.getAttribute("rel") || "").toLowerCase().split(/\s+/);
      var isIcon = false;
      var skip = false;
      for (var t = 0; t < tokens.length; t++) {
        if (tokens[t] === "stylesheet") skip = true;
        if (tokens[t].indexOf("icon") !== -1) isIcon = true;
      }
      if (skip || !isIcon) continue;
      var href = (el.getAttribute("href") || "").trim();
      if (!href) continue;
      try {
        iconLinks.push({
          url: new URL(href, location.href).toString(),
          sizes: (el.getAttribute("sizes") || "").trim(),
          apple: tokens.indexOf("apple-touch-icon") !== -1,
        });
      } catch (e) { /* мусорный href — пропускаем */ }
    }
    // apple-touch-icon крупнее декларативных 32×32 — при равном весе он выше
    iconLinks.sort(function (a, b) {
      var wa = Math.max(iconSizeWeight(a.sizes), a.apple ? 180 : 0);
      var wb = Math.max(iconSizeWeight(b.sizes), b.apple ? 180 : 0);
      return wb - wa;
    });
    var meta = {
      url: location.href,
      title: document.title || "",
      iconLinks: iconLinks,
    };
    if (manifestUrl) {
      try {
        meta.manifestUrl = new URL(manifestUrl, location.href).toString();
      } catch (e) { /* битый адрес манифеста — живём без манифеста */ }
    }
    return meta;
  }

  /** Фетч и разбор манифеста из контекста страницы (same-origin/CORS).
   * Отказ — не ошибка установки: fetched:false, поля null; колбэк — ровно
   * один, всегда (таймаут/сбой сети идут пустой метой манифеста). */
  function fetchManifestInfo(manifestUrl, cb) {
    var empty = function (fetched) {
      return {
        manifestUrl: manifestUrl || null,
        fetched: fetched,
        name: null,
        shortName: null,
        startUrl: null,
        display: null,
        themeColor: null,
        icons: [],
      };
    };
    if (!manifestUrl) { cb(empty(false)); return; }
    var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = setTimeout(function () {
      if (ctrl) { try { ctrl.abort(); } catch (e) { /* уже закрыт */ } }
    }, MANIFEST_FETCH_TIMEOUT_MS);
    fetch(manifestUrl, { credentials: "omit", signal: ctrl ? ctrl.signal : undefined })
      .then(function (resp) {
        if (!resp.ok) return null;
        return resp.json();
      })
      .then(function (json) {
        clearTimeout(timer);
        if (!json || typeof json !== "object") { cb(empty(false)); return; }
        var icons = [];
        var arr = Array.isArray(json.icons) ? json.icons : [];
        for (var i = 0; i < arr.length && icons.length < MAX_ICONS; i++) {
          var icon = arr[i];
          if (!icon || typeof icon !== "object") continue;
          var src = typeof icon.src === "string" ? icon.src.trim() : "";
          if (!src) continue;
          try {
            icons.push({
              url: new URL(src, manifestUrl).toString(),
              sizes: typeof icon.sizes === "string" ? icon.sizes.trim() : "",
            });
          } catch (e) { /* мусорный src — пропускаем */ }
        }
        icons.sort(function (a, b) {
          return iconSizeWeight(b.sizes) - iconSizeWeight(a.sizes);
        });
        var startUrl = null;
        if (typeof json.start_url === "string" && json.start_url.trim()) {
          try {
            startUrl = new URL(json.start_url.trim(), manifestUrl).toString();
          } catch (e) { startUrl = null; }
        }
        cb({
          manifestUrl: manifestUrl,
          fetched: true,
          name: typeof json.name === "string" ? json.name : null,
          shortName: typeof json.short_name === "string" ? json.short_name : null,
          startUrl: startUrl,
          display: typeof json.display === "string" ? json.display : null,
          themeColor: typeof json.theme_color === "string" ? json.theme_color : null,
          icons: icons,
        });
      })
      .catch(function () {
        clearTimeout(timer);
        cb(empty(false));
      });
  }

  document.addEventListener("duopulse-webapp-probe", function (ev) {
    var dom = collectDomMeta();
    // сброс до свежего probe: поллинг Kotlin ждёт именно этот ответ, а не
    // снапшот прошлой попытки того же документа
    window.__duopulseWebappMeta = null;
    fetchManifestInfo(dom.manifestUrl, function (manifest) {
      window.__duopulseWebappMeta = {
        url: dom.url,
        title: dom.title,
        manifest: manifest,
        iconLinks: dom.iconLinks,
      };
    });
  });
})();

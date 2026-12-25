// DuoPulse canvas-default (duopulse-323) — document-start скрипт верхнего
// документа web-оверлея: холст страницы по умолчанию.
//
// Зачем (жалоба Артёма: «на некоторых сайтах дизайн открывается не так, как он
// реально предусмотрен: цвета такие, что ничего не видно, шрифт сливается с
// фоном; в Chrome эти же сайты нормальные», пример — notino.ua): WebView
// оверлея красит свой фон в тёмный (duopulse-202 — подложка без белой вспышки
// до первой отрисовки сайта, wv.setBackgroundColor("#0a0e17")), а Chromium этим
// цветом рисует и ХОЛСТ страницы — то, что под документом, — если сайт сам не
// задал фон ни <html>, ни <body> (LocalFrameView::base_background_color_,
// AwContents.mBaseBackgroundColor). Сайты, полагающиеся на холст браузера
// (в Chrome он белый), получают тёмный холст под своим тёмным текстом —
// нечитаемо. У большинства таких сайтов «фона нет» именно потому, что белый
// гарантирует браузер: страница проверки Cloudflare, notino.ua, …
//
// Что делает: пока сайт не задал фон <html>/<body> (computed-стиль обоих
// прозрачен и без background-image — правило распространения фона на холст
// то же, что в UA), скрипт рисует холст сам — цветом Chromium по умолчанию
// (StyleEngine::ColorAdjustBackgroundColor: #fff при светлой схеме корня,
// #121212 при тёмной — <meta name="color-scheme" content="dark"> либо
// color-scheme: dark / light dark + системная тёмная): constructed-таблица
// adoptedStyleSheets с одним правилом @layer { html { background-color } }.
// Правило включается ТОЛЬКО когда сайта-фона нет вовсе, а слой гарантирует:
// любое правило сайта вне слоёв его перебивает. Как только сайт задаёт фон
// (переключили тему, доехал поздний <link>) — правило снимается, холст снова
// считает сам браузер: фон <body> распространяется на холст как в Chrome.
//
// Когда смотрит: до DOMContentLoaded — каждый кадр (стили подгружаются БЕЗ
// мутаций DOM, а первая отрисовка обязана быть уже с верным холстом: rAF
// идёт до отрисовки кадра); дальше — по мутациям (<html>/<body>: любой
// атрибут — класс темы, style, bgcolor; <style>/<link rel=stylesheet> прямым
// ребёнком html/head/body), по load/pageshow/resize/смене
// prefers-color-scheme и подстраховочными таймерами после DOMContentLoaded
// (CSSOM-правки и async-<link> без мутаций DOM).
//
// Не трогает: iframe (window.top !== window — фрейм без фона прозрачен, как
// в браузере: виджеты поверх страницы), about:-документы (пустая вкладка —
// подложка приложения) и рантайм без constructed style sheets (Chrome < 85
// — как прежде, холстом остаётся подложка).
// Диагностика: window.__dpCanvasDefault {painted, color, checks}; первый
// холст — console.log("DPCANVAS:<цвет>") (logcat DuoPulseWeb, onConsole).
//
// Регистрирует MobileWebHelper.installCanvasDefault (WebViewCompat.
// addDocumentStartJavaScript на всех хостах; рантайм без
// DOCUMENT_START_SCRIPT — тот же пейлоад в onPageFinished, идемпотентен —
// маркер __dpCanvasDefault). Юнит-тесты — src/mobile/canvas-default.test.ts;
// живые пиксели — e2e/mobile/canvas-default-smoke.mjs.
(function () {
  // идемпотентен: повтор document-start'ом либо поздний фолбэк
  if (window.__dpCanvasDefault) return;
  // холст — только верхний документ: iframe без фона прозрачен, как в браузере
  if (window.top !== window) return;
  // пустая вкладка (about:blank) и прочие about: — подложка приложения
  if (location.protocol === "about:") return;
  try {
    if (typeof CSSStyleSheet !== "function" ||
        typeof CSSStyleSheet.prototype.replaceSync !== "function") return;
  } catch (e) {
    return;
  }

  var doc = document;
  var LIGHT = "#ffffff"; // ColorAdjustBackgroundColor Chromium, светлая схема корня
  var DARK = "#121212"; // … тёмная
  var LAYER = "duopulse-canvas-default";
  var sheet = new CSSStyleSheet();
  try {
    // наш лист — ПЕРВЫМ: ниже листов страницы и в порядке слоёв
    doc.adoptedStyleSheets = [sheet].concat(
      Array.prototype.slice.call(doc.adoptedStyleSheets || []));
  } catch (e) {
    return;
  }
  var diag = (window.__dpCanvasDefault = { painted: false, color: "", checks: 0 });
  var on = false; // правило сейчас в листе
  var color = ""; // цвет активного правила ("" — холст ещё не рисовали)

  /** Холст браузера по умолчанию: одно правило html в своём слое. */
  function paint(c) {
    sheet.replaceSync(
      "@layer " + LAYER + " { html { background-color: " + c + " } }");
    on = true;
    if (!color) {
      try { console.log("DPCANVAS:" + c); } catch (e) { /* консоль не обязательна */ }
    }
    color = c;
    diag.painted = true;
    diag.color = c;
  }

  function clearStyle(cs) {
    return cs.backgroundColor === "rgba(0, 0, 0, 0)" && cs.backgroundImage === "none";
  }

  /** Сайт рисует холст сам: фон есть у <html>, либо (если тот прозрачен) у
   *  <body> — так распространяет фон на холст UA. */
  function ownCanvas(de) {
    if (!clearStyle(getComputedStyle(de))) return true;
    var b = doc.body;
    return !!(b && !clearStyle(getComputedStyle(b)));
  }

  /** <meta name="color-scheme"> — начальное значение color-scheme корня
   *  (StyleEngine::SetPageColorSchemes): Blink берёт первый разбираемый. */
  function metaScheme() {
    var metas = doc.querySelectorAll("meta");
    for (var i = 0; i < metas.length; i++) {
      if (String(metas[i].getAttribute("name") || "").toLowerCase() !== "color-scheme") continue;
      var c = String(metas[i].getAttribute("content") || "").trim().toLowerCase();
      if (/^(normal|only light|(light|dark)([\s,]+(light|dark))*)$/.test(c)) return c;
    }
    return "";
  }

  /** Применённая схема корня — тёмная: только если сайт её объявил (свойством
   *  корня либо meta). */
  function dark(de) {
    var s = "";
    try { s = String(getComputedStyle(de).colorScheme || ""); } catch (e) { /* нет */ }
    if (!s || s === "normal") s = metaScheme();
    var d = /(^|\s)dark(\s|$)/.test(s);
    if (!d) return false;
    if (/(^|\s)light(\s|$)/.test(s)) {
      // light dark — избирает система
      try { return window.matchMedia("(prefers-color-scheme: dark)").matches; } catch (e) {
        return false;
      }
    }
    return true;
  }

  /** Решение кадра: фон сайта читается БЕЗ нашей подложки, затем подложка
   *  либо ставится (холст по умолчанию), либо остаётся снятой. */
  function check() {
    var de = doc.documentElement;
    if (!de) return;
    diag.checks++;
    if (on) sheet.replaceSync(""); // наша подложка снята — читаем только сайт
    on = false;
    diag.painted = false;
    var own = true;
    try {
      own = ownCanvas(de);
    } catch (e) { /* стилей нет — не мешаем */ }
    if (own) return;
    paint(dark(de) ? DARK : LIGHT);
  }

  var queued = false;
  function run() {
    queued = false;
    try { check(); } catch (e) { /* чужая страница не должна падать от нас */ }
  }
  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(run); // до отрисовки кадра — решение и кадр в одном кадре
  }

  // --- когда смотреть -----------------------------------------------------
  // до DOMContentLoaded — каждый кадр
  var parsed = false;
  function perFrame() {
    if (parsed) return;
    run();
    requestAnimationFrame(perFrame);
  }
  function settle() {
    if (parsed) return;
    parsed = true;
    watch();
    schedule();
    // подстраховка: поздние стили применяются без мутаций DOM
    [250, 750, 2000, 5000].forEach(function (ms) { setTimeout(schedule, ms); });
  }
  doc.addEventListener("DOMContentLoaded", settle);
  setTimeout(settle, 30000); // DOMContentLoaded не пришёл (страница не дошла)

  function isSheet(n) {
    if (!n || n.nodeType !== 1) return false;
    var t = String(n.tagName || "").toUpperCase();
    if (t === "STYLE") return true;
    if (t === "LINK") return /\bstylesheet\b/i.test(String(n.rel || ""));
    return t === "META" && /^color-scheme$/i.test(String(n.getAttribute("name") || ""));
  }
  var mo = new MutationObserver(function (records) {
    for (var i = 0; i < records.length; i++) {
      var r = records[i];
      if (r.type === "attributes") {
        schedule(); // <html>/<body>: класс темы, style, bgcolor
        return;
      }
      var nodes = r.addedNodes;
      for (var j = 0; j < nodes.length; j++) {
        if (isSheet(nodes[j])) { schedule(); return; }
      }
      nodes = r.removedNodes;
      for (var j = 0; j < nodes.length; j++) {
        if (isSheet(nodes[j])) { schedule(); return; }
      }
    }
  });
  function watch() {
    try {
      var de = doc.documentElement;
      if (de) mo.observe(de, { childList: true, attributes: true });
      if (doc.head) mo.observe(doc.head, { childList: true });
      if (doc.body) mo.observe(doc.body, { childList: true, attributes: true });
    } catch (e) { /* без наблюдателей остаются таймеры и события */ }
  }
  window.addEventListener("pageshow", schedule);
  window.addEventListener("resize", schedule);
  window.addEventListener("load", schedule);
  try {
    var mq = window.matchMedia("(prefers-color-scheme: dark)");
    if (mq.addEventListener) mq.addEventListener("change", schedule);
  } catch (e) { /* media query не обязателен */ }

  watch(); // head может успеть появиться до нас
  perFrame();
})();

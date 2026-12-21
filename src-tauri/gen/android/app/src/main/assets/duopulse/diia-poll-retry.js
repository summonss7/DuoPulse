// DuoPulse diia-poll-retry (duopulse-308) — document-start скрипт документов
// id.gov.ua в web-оверлее.
//
// Зачем (жалоба Артёма: «в мобильной версии не могу опять зайти в електронний
// суд через Дію, ошибка в скрине» — алерт «Виникла помилка під час запиту до
// сервера undefined»): вход через Дія.Підпис (id.court.gov.ua →
// id.gov.ua/diiaid-auth) — страница один раз зовёт POST /ajax-diia-request
// (authGetLink: deeplink https://diia.app/… + QR), а дальше каждые 10 с
// опрашивает тот же адрес (getSignHashStatus), пока пользователь подписывает
// в приложении Дії. Всё это время DuoPulse — В ФОНЕ: Android усыпляет
// фоновые приложения и их сокеты, на возврате сеть пересобирается — и первый
// же опрос падает на транспорте (status 0) либо сервер отвечает 5xx. Сайт
// считает ОДИН неудачный опрос фатальным: closeDimmerView (QR исчезает),
// alert «… undefined» и опрос прекращается — пользователь возвращается из
// Дії на мёртвую страницу («не могу зайти»). Воспроизведено на эмуляторе
// (e2e/mobile/applink-smoke.mjs, фаза «обрыв сети в фоне»): круг
// суд → Дія → назад проходит целиком, пока сеть жива.
//
// Что делает: на документах id.gov.ua подменяет window.XMLHttpRequest
// наследником — запросы POST к /ajax-diia-request (обе команды подписи; чужие
// URL идут как есть) при ТРАНСПОРТНОЙ неудаче (error/timeout), ответе 5xx или
// пустом теле с 200 молча повторяются тем же объектом XHR (метод, адрес,
// заголовки, тело) с нарастающей паузой 1→15 с, пока не исчерпан бюджет
// (10 минут — столько же живёт сам опрос сайта: 60 попыток по 10 с). Обработчики
// страницы (onload/onerror/readystatechange/loadend) стоят ПОЗЖЕ наших
// слушателей и неудачную попытку не видят: для сайта запрос просто «долго
// шёл» и завершился удачным ответом. При !navigator.onLine повтор стартует и
// по событию online. Ответ 4xx (400 — сессия/CSRF сайта) — не наша забота,
// проходит странице сразу: её алерт как прежде. Исчерпан бюджет — неудачу
// видит страница, тоже как прежде.
// Диагностика: window.__dpDiiaPoll {wrapped, retries, given}; каждый повтор —
// console.log("DPDIIA:retry <n> <status>") (logcat DuoPulseWeb, onConsole).
//
// Регистрирует MobileWebHelper.installDiiaPollRetry (WebViewCompat.
// addDocumentStartJavaScript на https://id.gov.ua; рантайм без
// DOCUMENT_START_SCRIPT — тот же пейлоад в onPageFinished, идемпотентен —
// маркер __dpDiiaPoll). Юнит-тесты — src/mobile/diia-poll-retry.test.ts.
(function () {
  if (window.__dpDiiaPoll) return;
  var host = String(location.hostname || "").toLowerCase();
  if (host !== "id.gov.ua" && host !== "www.id.gov.ua") return;
  var Real = window.XMLHttpRequest;
  if (typeof Real !== "function") return;

  var PATH = "/ajax-diia-request";
  var MAX_MS = 10 * 60 * 1000;
  var MAX_DELAY = 15000;
  var diag = (window.__dpDiiaPoll = { wrapped: 0, retries: 0, given: 0 });

  /** Неудача, которую стоит повторить: транспорта нет (status 0), сервер
   *  сломался (5xx) либо отдал пустое тело — сайт такое не разберёт
   *  (JSON.parse('') → его фатальный onError). Вызывается на readyState 4. */
  function transient(xhr) {
    var s = xhr.status;
    return s === 0 || s >= 500 || (s === 200 && !xhr.responseText);
  }

  /** Назначить повтор неудачной попытки (пауза по счётчику попыток). */
  function retry(xhr, st) {
    var wait = Math.min(MAX_DELAY, 1000 * Math.pow(2, st.tries - 1));
    var fired = false;
    var fire = function () {
      if (fired) return;
      fired = true;
      if (st.done) return;
      st.pending = false;
      try {
        // базовые open/send, минуя нашу обёртку — состояние повтора живёт
        Real.prototype.open.call(xhr, st.method, st.url, true);
        for (var i = 0; i < st.headers.length; i++) {
          Real.prototype.setRequestHeader.call(xhr, st.headers[i][0], st.headers[i][1]);
        }
        Real.prototype.send.call(xhr, st.body);
      } catch (e) {
        fail(xhr, null); // повторить с новой паузой (бюджет проверит fail)
      }
    };
    if (navigator.onLine === false) {
      // сети нет — пауза не поможет; ждём online (страховка — таймер ниже)
      var on = function () {
        window.removeEventListener("online", on);
        setTimeout(fire, 500);
      };
      window.addEventListener("online", on);
    }
    setTimeout(fire, wait);
  }

  /** Попытка завершилась неудачно: спрятать от страницы и повторить, либо
   *  (бюджет исчерпан) отпустить странице. e === null — исключение самого
   *  повтора (события нет, прятать нечего). */
  function fail(xhr, e) {
    var st = xhr.__dp;
    if (!st || st.done) return;
    if (Date.now() - st.started >= MAX_MS) {
      diag.given++;
      st.done = true;
      return; // страница увидит неудачу — её алерт, как прежде
    }
    if (e) e.stopImmediatePropagation();
    if (st.pending) return; // повтор уже назначен — гасим лишь хвост событий попытки
    st.pending = true;
    st.tries++;
    diag.retries = st.tries;
    try {
      console.log("DPDIIA:retry " + st.tries + " " + (xhr.status || "net"));
    } catch (err) { /* консоль не обязательна */ }
    retry(xhr, st);
  }

  function onState(e) {
    var st = this.__dp;
    if (!st || st.done || this.readyState !== 4) return;
    if (!transient(this)) {
      st.done = true; // удачный ответ — дальше страница разберётся сама
      return;
    }
    fail(this, e);
  }
  function onEnd(e) {
    var st = this.__dp;
    if (!st || st.done) return;
    if (e && e.type === "load" && !transient(this)) {
      st.done = true;
      return;
    }
    fail(this, e);
  }
  function onHide(e) {
    // loadend неудачной попытки: done ещё не стоит (удачная ставит его в
    // readystatechange) — гасим; удачной — проходит странице
    var st = this.__dp;
    if (st && !st.done) e.stopImmediatePropagation();
  }

  class RetryXHR extends Real {
    constructor() {
      super();
      this.__dp = null;
      // зарегистрированы ПЕРВЫМИ — обработчики страницы (onload/onerror или
      // addEventListener) встанут позже и при повторе не увидят неудачу
      this.addEventListener("readystatechange", onState);
      this.addEventListener("load", onEnd);
      this.addEventListener("error", onEnd);
      this.addEventListener("timeout", onEnd);
      this.addEventListener("loadend", onHide);
    }
    open(method, url) {
      var path = "";
      try {
        path = new URL(String(url), location.href).pathname;
      } catch (e) {
        path = String(url);
      }
      this.__dp =
        String(method).toUpperCase() === "POST" && path.slice(-PATH.length) === PATH
          ? {
              method: String(method),
              url: String(url),
              headers: [],
              body: null,
              started: 0,
              tries: 0,
              pending: false,
              done: false,
            }
          : null;
      if (this.__dp) diag.wrapped++;
      return super.open.apply(this, arguments);
    }
    setRequestHeader(k, v) {
      if (this.__dp) this.__dp.headers.push([String(k), String(v)]);
      return super.setRequestHeader.apply(this, arguments);
    }
    send(body) {
      var st = this.__dp;
      if (st) {
        st.body = body;
        if (!st.started) st.started = Date.now();
      }
      return super.send.apply(this, arguments);
    }
  }

  window.XMLHttpRequest = RetryXHR;
})();

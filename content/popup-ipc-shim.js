// Транспорт сообщений контента popup-окон window.open (duopulse-326).
//
// Диагноз. WebView2 после подстановки окна (NewWindowRequested →
// put_NewWindow, src-tauri/src/popup.rs) не подключает канал «страница →
// хозяин» (window.chrome.webview.postMessage → WebMessageReceived) в ПЕРВОМ
// настоящем документе popup'а — то есть в странице, которую запросил
// window.open(url): страница оплаты, окно входа. Сообщения из неё не доходят
// ни до Core, ни до открывшей вкладки — их не получает никто. Ответы Core
// (PostWebMessage) в этот документ приходят, и все следующие документы
// каналом владеют. Замер пробником карточки: about:blank окна — доходит,
// первый документ — нет, второй — да; отмена первого перехода с повтором
// своими силами, переключение IsWebMessageEnabled, поздняя регистрация
// обработчика — не помогают. Итог без шима: контентный бандл в popup-окнах
// работает без ответов Core (субтитры, перевод, загрузки, пароли).
//
// Лечение. В popup-окнах этот init-скрипт (первым, до бандла) направляет
// сообщения бандла запасным путём: POST с телом сообщения на адрес-маркер
// IPC_ENDPOINT — Core перехватывает запрос в WebResourceRequested
// (main.rs, install_request_blocker) и передаёт телу тот же обработчик, что
// у WebMessageReceived вкладок (handle_content_message). Ответы Core шлёт
// прежним PostWebMessage — window.chrome.webview «message» в документ
// приходит. Перехватываются только сообщения бандла (JSON-объект с полем
// "duopulse"); прочие уходят нативному postMessage.
//
// Скрипт — IIFE без зависимостей (source исполняется в vitest,
// popup-ipc-shim.test.ts). Адрес Core подставляет вместо маркера-заполнителя
// ниже popup::ipc_shim (маркер в файле ровно один).
(function () {
  'use strict';
  var wv = window.chrome && window.chrome.webview;
  if (!wv || typeof wv.postMessage !== 'function') return;
  var native = wv.postMessage;
  var endpoint = '__DUOPULSE_POPUP_IPC_ENDPOINT__';
  wv.postMessage = function (message) {
    var text;
    try {
      text = String(message);
    } catch (e) {
      return;
    }
    var ours = text.charCodeAt(0) === 123 && text.indexOf('"duopulse"') !== -1;
    if (!ours) {
      try {
        return native.call(wv, message);
      } catch (e) {
        return;
      }
    }
    try {
      // Best-effort, как нативный канал: страница не виновата в сбое
      // транспорта — молча.
      fetch(endpoint, { method: 'POST', body: text, cache: 'no-store' }).catch(
        function () {}
      );
    } catch (e) {
      /* канал недоступен — молча */
    }
  };
})();

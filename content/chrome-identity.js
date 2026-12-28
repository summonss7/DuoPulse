// Chrome-идентичность JS-навигатора (duopulse-325). Init-скрипт контентных
// webview (content_machinery! — вкладки, popup-окна, app-окна; исполняется в
// каждом документе, включая фреймы). Заголовки подменяет Core
// (apply_chrome_identity: User-Agent без «Edg/», sec-ch-ua с брендами Google
// Chrome), но до navigator.userAgentData нового документа override WebView2
// доносит не всегда — окно оплаты Google Pay показывало «Chrome в запросах,
// Microsoft Edge WebView2 в навигаторе». Здесь brands / getHighEntropyValues /
// toJSON отдают те же бренды и версии, что sec-ch-ua запросов: версии — из
// Chrome/<v> UA-строки (как chrome_identity_from_ua), GREASE — константой
// (cargo-тест chrome_identity_js_constants сверяет её с метаданными Emulation).
//
// Механика. navigator.userAgentData — Proxy настоящего объекта: прототип
// NavigatorUAData и его функции не тронуты (instanceof, toString-тег, пустой
// список своих свойств — как у Chromium), перехвачены только чтения brands и
// двух методов. Геттер Navigator.prototype.userAgentData — bound-нативная
// функция (Function#toString даёт «[native code]», name/length как у геттера).
// Низкоэнтропийные mobile/platform и не-брендовые подсказки (platformVersion,
// architecture, bitness, model, wow64) — нативные: подменяются только
// брендовые списки, прочее на проводе и в навигаторе совпадает само. Когда
// движок сам привёл навигатор к брендам без WebView/Edge (override дошёл до
// документа), бренды и результаты методов идут нативные. В worker'ах
// init-скрипты не исполняются — их навигатор остаётся брендами рантайма
// (известная граница, см. карточку duopulse-325).
(function () {
  'use strict';
  // Константы, общие с chrome_identity_metadata (Core): cargo-тест читает
  // этот JSON между маркерами и сверяет.
  var META = /* CHROME-IDENTITY-META */ {"brands":["Chromium","Google Chrome"],"grease":["Not.A/Brand","24"],"greaseFull":"24.0.0.0"} /* CHROME-IDENTITY-META-END */;
  try {
    var navDesc = Object.getOwnPropertyDescriptor(Navigator.prototype, 'userAgentData');
    // нет поверхности — не Chromium или не защищённый контекст (на http Chrome
    // не отдаёт userAgentData вовсе): не выдаём её там, где её нет
    if (!navDesc || typeof navDesc.get !== 'function') return;
    var real = navDesc.get.call(navigator);
    if (!real || typeof real.getHighEntropyValues !== 'function' || typeof real.toJSON !== 'function') return;
    var chrome = /Chrome\/(\d+(?:\.\d+)*)/.exec(String(navigator.userAgent));
    if (!chrome) return;
    var full = chrome[1];
    var major = full.split('.')[0];

    function frozen(pairs) {
      return Object.freeze(pairs.map(function (p) { return Object.freeze({ brand: p[0], version: p[1] }); }));
    }
    function brands() {
      return frozen([[META.brands[0], major], [META.brands[1], major], META.grease]);
    }
    function fullVersionList() {
      return frozen([[META.brands[0], full], [META.brands[1], full], [META.grease[0], META.greaseFull]]);
    }
    // нативные бренды ещё выдают WebView/Edge — навигатор надо подменять
    var leak = /WebView|Edge/;
    function stale() {
      try {
        var list = real.brands;
        for (var i = 0; i < list.length; i++) if (leak.test(list[i].brand)) return true;
      } catch (e) {}
      return false;
    }

    // Методы — Proxy нативных функций (Function#toString даёт «[native code]»,
    // name/length — как у прототипа): нативный код зовём с НАСТОЯЩИМ объектом
    // в this — с Proxy в this Blink отвечает «Illegal invocation».
    var nativeToJson = real.toJSON;
    var hev = new Proxy(real.getHighEntropyValues, {
      apply: function (target, thisArg, args) {
        var patch = stale();
        var call = Reflect.apply(target, real, args);
        if (!patch) return call;
        return call.then(function (v) {
          if (!v || typeof v !== 'object') return v;
          var out = {};
          for (var k in v) out[k] = v[k];
          if ('brands' in out) out.brands = brands();
          if ('fullVersionList' in out) out.fullVersionList = fullVersionList();
          if ('fullVersion' in out) out.fullVersion = full;
          if ('uaFullVersion' in out) out.uaFullVersion = full;
          return out;
        });
      },
    });
    var toJson = new Proxy(nativeToJson, {
      apply: function () {
        return stale()
          ? { brands: brands(), mobile: real.mobile, platform: real.platform }
          : Reflect.apply(nativeToJson, real, []);
      },
    });
    var data = new Proxy(real, {
      get: function (target, prop) {
        if (prop === 'brands') return stale() ? brands() : target.brands;
        if (prop === 'getHighEntropyValues') return hev;
        if (prop === 'toJSON') return toJson;
        return target[prop];
      },
    });
    var getter = Object.prototype.valueOf.bind(data);
    Object.defineProperty(getter, 'name', { value: 'get userAgentData' });
    Object.defineProperty(Navigator.prototype, 'userAgentData', { get: getter });
  } catch (e) {}
})();

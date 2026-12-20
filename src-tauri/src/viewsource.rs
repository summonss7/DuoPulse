//! «Просмотреть код страницы» (карточка duopulse-301, «как в Chrome»):
//! пункт контекстного меню страницы (translate_menu.rs, COM ContextMenu-
//! Requested) запускает в этой же странице скрипт сбора исходника
//! (COLLECT_JS ниже), страница шлёт HTML WebMessage «view-source-payload»
//! (обработчик — main.rs), Core кладёт его в хранилище слотов и открывает
//! вкладку-просмотрщик `duopulse://viewsource?id=<N>` (роутер src/main.ts →
//! src/pages/viewsource.ts — моноширинный <pre>, как view-source Chrome).
//! Второй вход — bridge viewsource.begin: тот же скрипт в активную вкладку
//! (детерминированный путь e2e-стендов; пункт меню зовёт его прямо в своём
//! webview).
//!
//! Сбор — в контексте самой страницы: WebView2 не умеет view-source:, а
//! исходный ответ документа наружу не отдаёт. Сначала fetch(location.href) с
//! куками — HTML ответа сервера, как view-source в Chrome; любой сбой (CSP
//! connect-src, POST-навигация, не-HTML ответ) — снимок DOM («<!DOCTYPE
//! html>» + outerHTML, сериализатор Chromium, как в DevTools). Режим сбора
//! хранится в слоте («response»/«dom») и подписывается на странице.
//!
//! Слоты живут по id (как src у duopulse://docs, duopulse-264): id — в
//! каноническом URL вкладки, перезагрузка/рестарт сессии читает тот же
//! исходник; хранятся последние KEEP слотов, переполнение выметает старейший.

use schemars::JsonSchema;
use serde::Serialize;
use url::Url;

/// Скрипт сбора исходника в контексте страницы (run из translate_menu.rs —
/// ExecuteScript пункта меню, и из bridge.rs viewsource.begin — eval в
/// активную вкладку). Результат шлётся WebMessage «view-source-payload» —
/// сам скрипт завершается сразу, ответ fetch не ждём.
pub(crate) const COLLECT_JS: &str = r#"(function () {
'use strict';
var send = function (html, mode) {
  try {
    window.chrome.webview.postMessage(JSON.stringify({
      duopulse: 'view-source-payload',
      url: location.href,
      title: document.title || '',
      mode: mode,
      html: html
    }));
  } catch (e) { /* без WebMessage-канала молчим — не наша страница */ }
};
var dom = function () {
  send('<!DOCTYPE html>\n' + document.documentElement.outerHTML, 'dom');
};
if (location.protocol !== 'http:' && location.protocol !== 'https:') { dom(); return; }
try {
  fetch(location.href, { credentials: 'same-origin' }).then(function (r) {
    if (!r.ok) return null;
    var ct = r.headers.get('content-type') || '';
    if (ct && ct.indexOf('html') === -1) return null;
    return r.text();
  }).then(function (t) { t ? send(t, 'response') : dom(); }).catch(function () { dom(); });
} catch (e) { dom(); }
})();"#;

/// Ответ viewsource.get: исходник и метаданные сбора.
#[derive(Debug, Clone, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ViewsourceResult {
    /// Адрес страницы-источника (location.href в момент сбора).
    pub url: String,
    /// Заголовок страницы-источника (подпись вкладки-просмотрщика).
    pub title: String,
    /// Механика сбора: «response» — исходный ответ сервера (fetch, как
    /// view-source Chrome), «dom» — снимок DOM (фолбэк сбоя fetch).
    pub mode: String,
    /// HTML исходника.
    pub html: String,
}

/// Сколько последних исходников храним: слот живёт в адресе вкладки, выметание
/// старого закрывает его перезагрузкой страницы-просмотрщика.
const KEEP: usize = 8;

static NEXT_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
static STORE: std::sync::Mutex<std::collections::BTreeMap<u64, ViewsourceResult>> =
    std::sync::Mutex::new(std::collections::BTreeMap::new());

/// Канонический адрес вкладки-просмотрщика: `duopulse://viewsource?id=<N>`.
pub fn viewsource_url(id: u64) -> String {
    let mut url = Url::parse("duopulse://viewsource").expect("статический URL валиден");
    url.query_pairs_mut().append_pair("id", &id.to_string());
    url.to_string()
}

/// id слота из канонического URL вкладки-просмотрщика (оборотная сторона
/// viewsource_url). None — не просмотрщик или без корректного id.
pub fn id_of_viewsource_url(url: &Url) -> Option<u64> {
    if url.host_str() != Some("viewsource") {
        return None;
    }
    url.query_pairs()
        .find(|(k, _)| k == "id")
        .and_then(|(_, v)| v.parse().ok())
}

/// Положить исходник, вернуть id слота (переполнение выметает старейший).
pub fn store(html: &str, url: &str, title: &str, mode: &str) -> u64 {
    let mut g = STORE.lock().expect("viewsource: лок не отравлен");
    let id = NEXT_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    g.insert(
        id,
        ViewsourceResult {
            url: url.to_string(),
            title: title.to_string(),
            mode: mode.to_string(),
            html: html.to_string(),
        },
    );
    while g.len() > KEEP {
        let oldest = *g.keys().next().expect("BTreeMap не пуст");
        g.remove(&oldest);
    }
    id
}

/// Исходник слота (None — выметен или не существовал).
pub fn get(id: u64) -> Option<ViewsourceResult> {
    STORE
        .lock()
        .expect("viewsource: лок не отравлен")
        .get(&id)
        .cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn viewsource_url_roundtrip() {
        let url = viewsource_url(42);
        assert!(url.starts_with("duopulse://viewsource?id=42"), "{url}");
        let parsed = Url::parse(&url).unwrap();
        assert_eq!(parsed.host_str(), Some("viewsource"));
        assert_eq!(id_of_viewsource_url(&parsed), Some(42));
        // «/»-хвост от сериализации Url внутренних адресов (карточка 048)
        let with_slash = Url::parse("duopulse://viewsource/?id=7").unwrap();
        assert_eq!(id_of_viewsource_url(&with_slash), Some(7));
        // чужие внутренние адреса и мусорный id — None
        assert_eq!(id_of_viewsource_url(&Url::parse("duopulse://docs?src=x").unwrap()), None);
        assert_eq!(
            id_of_viewsource_url(&Url::parse("duopulse://viewsource").unwrap()),
            None
        );
        assert_eq!(
            id_of_viewsource_url(&Url::parse("duopulse://viewsource?id=abc").unwrap()),
            None
        );
    }

    #[test]
    fn store_get_and_eviction() {
        // изолированный STORE нельзя — счётчик глобальный, тест проверяет
        // окно последних KEEP: кладём KEEP+3, первые 3 выметаются
        let first = store("<html>1</html>", "https://a/", "A", "dom");
        let _ = store("<html>2</html>", "https://b/", "B", "dom");
        let _ = store("<html>3</html>", "https://c/", "C", "dom");
        for i in 0..KEEP {
            store(&format!("<html>x{i}</html>"), "https://x/", "X", "response");
        }
        assert!(get(first).is_none(), "старейший выметен за окном KEEP");
        assert!(
            get(first + 2).is_none(),
            "третьи по старшинству тоже выметены"
        );
        let last = store("<html>последний</html>", "https://z/", "Z", "dom");
        assert_eq!(get(last).map(|s| s.url), Some("https://z/".into()));
        let got = get(last).expect("свежий слот жив");
        assert_eq!(got.html, "<html>последний</html>");
        assert_eq!(got.mode, "dom");
        assert_eq!(got.title, "Z");
        assert_eq!(viewsource_url(last), format!("duopulse://viewsource?id={last}"));
    }
}

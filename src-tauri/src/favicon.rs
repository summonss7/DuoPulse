//! Фетчер фавиконов сайтов (карточка duopulse-161) для строки закладок
//! десктопа и значков закладок мобильной ветки (duopulse-235).
//! Прежняя схема UI — `<img src="{origin}/favicon.ico">` — покрывала только
//! сайты с корневым .ico (YouTube, OLX); современные сайты часто объявляют
//! иконку только `<link rel="icon">` в HTML (SVG/PNG, произвольный путь) и
//! на корневом запросе рисуют бейдж-букву. Здесь — как в больших браузерах:
//!
//! 1. GET страницы (лимит [`HTML_LIMIT`], UA как у WebView2) → разбор
//!    `<link rel="icon|apple-touch-icon|shortcut icon" href sizes>`;
//! 2. кандидаты по убыванию заявленного размера (any = 512, без sizes = 32);
//!    duopulse-268: инлайн-иконка `href="data:image/…"` принимается как есть;
//! 3. иконки PWA-манифеста (duopulse-268: `<link rel="manifest">` → JSON
//!    icons[], крупнейшая первой) — многие современные сайты объявляют
//!    иконки только там;
//! 4. фолбэки `/favicon.ico` и `/apple-touch-icon.png` в корне, затем те же
//!    на регистрирующем домене хоста (duopulse-268: поддомены за WAF/SPA —
//!    chat.deepseek.com рисует корневой челлендж 202 на ВСЕ пути, а
//!    apex-домен отдаёт честный .ico);
//! 5. скачивание (лимит [`ICON_LIMIT`]), MIME — по магии байтов с опорой на
//!    Content-Type/расширение; HTML-ответ (бот-блок, редирект на страницу)
//!    иконкой не считается;
//! 6. результат — data-URL (`data:image/…;base64,…`), кэш — таблица
//!    favicons профиля (history::HistoryStore), там же негатив-кэш;
//! 7. «иконки нет» различается с «сайт не дошёл» (duopulse-235): команды
//!    history.favicon пишут негатив на 7 дней только когда сайт ответил
//!    ([`FetchedIcon::responded`]), офлайн — короткий негатив на повтор.
//!
//! Сеть — тем же путём, что и вебвью: через локальный SOCKS5-роутер
//! приложения, когда он поднят (прокси/VPN), иначе напрямую.
//!
//! duopulse-339 — идентичность и живая вкладка. Прежний самофетч ходил на сайт
//! «вторым клиентом»: константа Chrome/134 без client hints, без кук и языков
//! профиля — для анти-бот-защиты второй клиент с того же IP (chat.deepseek.com
//! отвечал челленджем 202 на любой заголовок — защита смотрит отпечаток
//! TLS-клиента). Теперь:
//! - пока хост открыт в живой не-инкогнито вкладке, Core документ не
//!   запрашивает: `history.favicon` будит пробу вкладки, однодоменную иконку
//!   (и корневые фолбэки) качает САМА страница (fetch с куками, настоящий
//!   отпечаток движка; ответ — POST на адрес-маркер «favicon-payload»,
//!   оркестрация —
//!   tabs::favicon_probed);
//! - оставшиеся запросы Core (закладки без вкладки, кросс-доменные иконки,
//!   манифест) идут с идентичностью вкладки ([`request_headers`]): UA без
//!   Edg/ и sec-ch-ua из того же источника, что Chrome-идентичность webview
//!   (main.rs `apply_chrome_identity` → [`note_tab_identity`]),
//!   Accept-Language — с настоящего запроса вебвью «как на проводе»
//!   (CDP Network.requestWillBeSentExtraInfo → [`note_tab_accept_language`]);
//! - бот-блок подсказки (сайт ответил, иконки не дал) — повтор не раньше 6 ч
//!   ([`hint_note_blocked`]), а не каждую минуту.

use std::collections::HashMap;
use std::io::Read;
use std::time::{Duration, Instant};

/// Дежурный UA (как у самофетча ASR): сайт отдаёт честную голову, а не
/// заглушку для ботов. duopulse-339: только запасной — пока ни один webview не
/// записал идентичность вкладки ([`Identity`]; на десктопе раньше первого
/// webview запросов не бывает) и в мобильной либе (паритет — отдельная
/// карточка).
const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
                  (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

/// Идентичность вкладки для самофетча (duopulse-339). `ua` — UA рантайма без
/// токенов «Edg/», `sec_ch_ua` — брендовые подсказки Chrome-идентичности (та
/// же строка, что у запросов вкладки), `accept_language` — с настоящего
/// запроса документа вебвью. Пустые поля — ещё не записаны: запрос уйдёт с
/// дежурной константой и без подсказок, как раньше.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Identity {
    pub ua: String,
    pub sec_ch_ua: String,
    pub accept_language: String,
}

static IDENTITY: std::sync::OnceLock<std::sync::RwLock<Identity>> = std::sync::OnceLock::new();

fn identity_store() -> &'static std::sync::RwLock<Identity> {
    IDENTITY.get_or_init(Default::default)
}

/// Записать UA и брендовые подсказки вкладки — зовёт main.rs
/// `apply_chrome_identity` для каждого webview: тот же источник, что
/// Chrome-идентичность запросов вкладки (UA без Edg/ и sec-ch-ua из
/// chrome_identity_metadata). Пустой UA не записываем.
#[allow(dead_code)]
pub(crate) fn note_tab_identity(ua: &str, sec_ch_ua: &str) {
    if ua.is_empty() {
        return;
    }
    if let Ok(mut id) = identity_store().write() {
        if id.ua != ua || id.sec_ch_ua != sec_ch_ua {
            id.ua = ua.to_string();
            id.sec_ch_ua = sec_ch_ua.to_string();
        }
    }
}

/// Записать Accept-Language вебвью — с настоящего запроса «как на проводе»
/// (main.rs `install_accept_language_probe`: CDP
/// Network.requestWillBeSentExtraInfo): список языков у всех webview среды
/// один, узнать его иначе нельзя (в WebResourceRequested заголовка ещё нет).
#[allow(dead_code)]
pub(crate) fn note_tab_accept_language(lang: &str) {
    if lang.is_empty() {
        return;
    }
    if let Ok(mut id) = identity_store().write() {
        if id.accept_language != lang {
            id.accept_language = lang.to_string();
        }
    }
}

/// Текущая идентичность самофетча: вкладки либо дежурная константа.
pub(crate) fn identity() -> Identity {
    let mut id = identity_store()
        .read()
        .map(|g| g.clone())
        .unwrap_or_default();
    if id.ua.is_empty() {
        id.ua = UA.to_string();
    }
    id
}

/// Род запроса самофетча — задаёт Accept и Sec-Fetch-заголовки, как их
/// собирает Chrome для того же ресурса (duopulse-339).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    /// Документ страницы (как по адресу из строки: без инициатора).
    Document,
    /// PWA-манифест страницы.
    Manifest,
    /// Иконка, объявленная страницей или корневая.
    Icon,
}

/// Заголовки запроса самофетча с идентичностью `id`: UA, брендовые подсказки
/// и Accept-Language — как у вкладки; Accept, Sec-Fetch-* и Referer — как у
/// Chrome для ресурса того же рода. `page` — страница, для которой значок:
/// Referer по strict-origin-when-cross-origin (чужому домену — только origin),
/// документ — без Referer. Подсказки — в доверенном контексте
/// ([`secure_context`]) и когда идентичность записана.
pub(crate) fn request_headers(
    kind: Kind,
    page: Option<&url::Url>,
    target: &str,
    id: &Identity,
) -> Vec<(&'static str, String)> {
    const DOC: &str = "text/html,application/xhtml+xml,application/xml;q=0.9,\
         image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7";
    const MANIFEST: &str = "application/manifest+json,*/*;q=0.8";
    const IMAGE: &str = "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8";
    let target_url = url::Url::parse(target).ok();
    let relation = match (&target_url, page) {
        (Some(t), Some(p)) => {
            if t.origin() == p.origin() {
                "same-origin"
            } else if same_site(t, p) {
                "same-site"
            } else {
                "cross-site"
            }
        }
        _ => "cross-site",
    };
    let same_origin = relation == "same-origin";
    let (accept, dest, mode) = match kind {
        Kind::Document => (DOC, "document", "navigate"),
        Kind::Manifest => (MANIFEST, "manifest", "cors"),
        Kind::Icon => (IMAGE, "image", "no-cors"),
    };
    // документ — как навигация из строки (без инициатора); прочее — по связи со страницей
    let site = if kind == Kind::Document { "none" } else { relation };
    let mut h: Vec<(&'static str, String)> = vec![
        (
            "User-Agent",
            if id.ua.is_empty() { UA.to_string() } else { id.ua.clone() },
        ),
        ("Accept", accept.to_string()),
    ];
    if !id.sec_ch_ua.is_empty() && target_url.as_ref().is_some_and(secure_context) {
        h.push(("sec-ch-ua", id.sec_ch_ua.clone()));
        h.push(("sec-ch-ua-mobile", "?0".to_string()));
        h.push(("sec-ch-ua-platform", "\"Windows\"".to_string()));
    }
    if !id.accept_language.is_empty() {
        h.push(("Accept-Language", id.accept_language.clone()));
    }
    if let Some(p) = page.filter(|_| kind != Kind::Document) {
        let referer = if same_origin {
            p.to_string()
        } else {
            format!("{}/", p.origin().ascii_serialization())
        };
        h.push(("Referer", referer));
    }
    h.push(("Sec-Fetch-Dest", dest.to_string()));
    h.push(("Sec-Fetch-Mode", mode.to_string()));
    h.push(("Sec-Fetch-Site", site.to_string()));
    if kind == Kind::Document {
        h.push(("Upgrade-Insecure-Requests", "1".to_string()));
    }
    h
}

/// Доверенный контекст адреса — где Chrome шлёт клиентские подсказки
/// (duopulse-339, замер стенда e2e/favicon/identity-smoke.mjs): https и
/// loopback (localhost, 127.0.0.0/8, ::1 — вебвью шлёт подсказки и на
/// `http://127.0.0.1:port`); простой http на буквенном домене и на прочих
/// IP-литералях — без подсказок.
fn secure_context(u: &url::Url) -> bool {
    if u.scheme() == "https" {
        return true;
    }
    if u.scheme() != "http" {
        return false;
    }
    match u.host() {
        Some(url::Host::Domain(d)) => d == "localhost" || d.ends_with(".localhost"),
        Some(url::Host::Ipv4(a)) => a.is_loopback(),
        Some(url::Host::Ipv6(a)) => a.is_loopback(),
        None => false,
    }
}

/// Тот же site (схема + регистрирующий домен, без порта — так Chrome считает
/// Sec-Fetch-Site): домены равны либо один — поддомен другого; IP-литерали —
/// только поровну. Многочастные TLD (co.uk) не различаем — погрешность в
/// сторону same-site.
fn same_site(a: &url::Url, b: &url::Url) -> bool {
    if a.scheme() != b.scheme() {
        return false;
    }
    let host = |u: &url::Url| u.host_str().unwrap_or("").to_ascii_lowercase();
    let (x, y) = (host(a), host(b));
    if x.is_empty() || y.is_empty() {
        return false;
    }
    if x == y {
        return true;
    }
    let ip = |h: &str| h.parse::<std::net::IpAddr>().is_ok();
    !ip(&x) && !ip(&y) && (x.ends_with(&format!(".{y}")) || y.ends_with(&format!(".{x}")))
}

/// Диагностика самофетча для стендов (duopulse-339): DUOPULSE_FAVICON_LOG=1 —
/// каждый запрос Core строкой в stderr.
fn trace_on() -> bool {
    std::env::var("DUOPULSE_FAVICON_LOG")
        .map(|v| v == "1")
        .unwrap_or(false)
}

/// Запрос самофетча: заголовки — [`request_headers`] с идентичностью на
/// момент вызова. Все обращения Core на чужие сайты идут через него.
fn get(agent: &ureq::Agent, url: &str, kind: Kind, page: Option<&url::Url>) -> ureq::Request {
    if trace_on() {
        eprintln!("[favicon] {kind:?} GET {url}");
    }
    let mut req = agent.get(url);
    for (name, value) in request_headers(kind, page, url, &identity()) {
        req = req.set(name, value.as_str());
    }
    req
}

/// Сколько HTML читать для поиска `<link>`: голова с иконками — первые
/// десятки килобайт, лимит страхует от бесконечных страниц.
const HTML_LIMIT: usize = 256 * 1024;
/// Потолок тела иконки: реальные значки ≤ 100 КБ, гиганты не нужны.
const ICON_LIMIT: usize = 256 * 1024;
/// Таймаут одного запроса: строка ждёт иконку асинхронно, но слишком
/// долгие хвосты не копим (кандидатов до восьми).
const TIMEOUT: Duration = Duration::from_secs(6);
/// Максимум кандидатов на скачивание (link-теги + манифест + корневые
/// фолбэки + apex-фолбэки; duopulse-268).
const MAX_CANDIDATES: usize = 8;

/// Регистрирующий домен хоста для apex-фолбэка (duopulse-268): последние
/// две метки, когда их минимум три (chat.deepseek.com → deepseek.com).
/// None — домен уже apex, IP-адрес или localhost-семейство (локальные
/// стенды e2e; вычисление псевдо-apex «соседнего» хоста дало бы ложные
/// запросы мимо стенда). Псевдо-eTLD (co.uk → «uk») не различаем: попытка
/// фолбэка безопасна — не иконка значит Miss.
fn apex_host(host: &str) -> Option<String> {
    let labels: Vec<&str> = host.split('.').collect();
    if labels.len() < 3
        || labels.iter().any(|l| l.is_empty())
        || labels.iter().all(|l| l.chars().all(|c| c.is_ascii_digit()))
        || host == "localhost"
        || host.ends_with(".localhost")
    {
        return None;
    }
    Some(labels[labels.len() - 2..].join("."))
}

/// Иконки PWA-манифеста (duopulse-268): JSON {icons:[{url,sizes}]} →
/// абсолютные адреса по базе манифеста, крупнейшие первыми (any = 512,
/// без sizes — 32). Мусорные поля пропускаем.
fn manifest_icon_urls(body: &[u8], base: &url::Url) -> Vec<String> {
    let Ok(json) = serde_json::from_slice::<serde_json::Value>(body) else {
        return Vec::new();
    };
    let Some(icons) = json.get("icons").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut found: Vec<(u32, String)> = Vec::new();
    for icon in icons {
        let Some(src) = icon.get("url").and_then(|v| v.as_str()) else {
            continue;
        };
        let src = src.trim();
        if src.is_empty() {
            continue;
        }
        let sizes = icon.get("sizes").and_then(|v| v.as_str()).unwrap_or("");
        let priority = parse_sizes(sizes).unwrap_or(32);
        if let Ok(u) = base.join(src) {
            if u.scheme() == "http" || u.scheme() == "https" {
                found.push((priority, u.to_string()));
            }
        }
    }
    found.sort_by(|a, b| b.0.cmp(&a.0));
    found.into_iter().map(|(_, u)| u).collect()
}

/// Иконка сайта: Some(data-URL) или None («иконки нет»). Только значок —
/// причине «нет» (сайт без иконки или сеть не дошла) нужен [`fetch_icon`].
// Зовёт только тест ниже — вне тестов не компилируется (duopulse-231).
#[cfg(test)]
pub fn fetch_data_url(page_url: &str, socks_port: Option<u16>) -> Option<String> {
    fetch_icon(page_url, socks_port).icon.map(|i| i.data)
}

/// Скачанная иконка с метаданными ответа (duopulse-310): `data` — data-URL,
/// `src` — абсолютный адрес, откуда пришла ('' — источник неизвестен: инлайн
/// `data:image/…` и записи профилей до 310), `etag`/`lm` — валидаторы ответа
/// (ETag / Last-Modified) для условной перепроверки «файл заменили по тому же
/// адресу».
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Icon {
    pub data: String,
    pub src: String,
    pub etag: String,
    pub lm: String,
}

/// Исход фетча для команд history.favicon (duopulse-235): `responded` — сайт
/// ответил хотя бы на один запрос кандидата-иконки (любой статус), то есть
/// «иконки нет» сказал сам сайт; false — ни один кандидат не дошёл (офлайн,
/// DNS, обрыв, таймаут коннекта), о причине судить рано.
#[derive(Debug, Default)]
pub struct FetchedIcon {
    pub icon: Option<Icon>,
    pub responded: bool,
}

/// Ключ кэша фавиконов (duopulse-257; общий для команд history.favicon и
/// подсказок вкладок duopulse-310): http/https хост С ПОРТОМ — localhost:8080
/// и localhost:8081 разные сайты. None — внутренние страницы (duopulse://) и
/// мусор: без иконки, бейдж-буква остаётся.
pub(crate) fn cache_key(page_url: &str) -> Option<String> {
    let u = url::Url::parse(page_url).ok()?;
    if !matches!(u.scheme(), "https" | "http") {
        return None;
    }
    let host = u.host_str()?.to_string();
    Some(match u.port() {
        // port() отдаёт только нестандартный порт
        Some(p) => format!("{host}:{p}"),
        None => host,
    })
}

/// Сетевой агент фетчера для страницы: тот же путь, что у вебвью — через
/// локальный SOCKS5-роутер приложения, когда он поднят (прокси/VPN), иначе
/// напрямую. None — не http/https либо роутер без валидного прокси.
pub(crate) fn agent_for(
    page_url: &str,
    socks_port: Option<u16>,
) -> Option<(ureq::Agent, url::Url)> {
    let base = url::Url::parse(page_url).ok()?;
    if !matches!(base.scheme(), "https" | "http") {
        return None; // внутренние страницы (duopulse://) и мусор
    }
    // Локальные хосты (localhost:8080 разработки) — мимо SOCKS5-роутера:
    // в туннельных режимах роутер их не доносит, а bypass-лист WebView2
    // такие адреса и так держит прямыми (duopulse-257).
    let socks_port =
        socks_port.filter(|_| !crate::proxy::is_local_host(base.host_str().unwrap_or("")));
    let mut builder = ureq::AgentBuilder::new()
        .timeout(TIMEOUT)
        .timeout_connect(Duration::from_secs(4));
    if let Some(port) = socks_port {
        let proxy = ureq::Proxy::new(format!("socks5://127.0.0.1:{port}")).ok()?;
        builder = builder.proxy(proxy);
    }
    Some((builder.build(), base))
}

/// Фетч иконки сайта с исходом «сайт отвечал / не дошло» (этапы — в шапке).
pub fn fetch_icon(page_url: &str, socks_port: Option<u16>) -> FetchedIcon {
    let no_icon = |responded| FetchedIcon {
        icon: None,
        responded,
    };
    let Some((agent, base)) = agent_for(page_url, socks_port) else {
        return no_icon(false);
    };

    // Кандидаты (duopulse-268): <link rel=icon> головы (крупнейшие первыми,
    // инлайн data:image/… — как есть) → иконки PWA-манифеста → корневые
    // фолбэки → те же на apex-домене. Дедуп — Set не нужен, дубликаты
    // отсекает проверка в цикле.
    let (mut links, manifest_url) = page_icon_links(&agent, &base);
    if let Some(m) = &manifest_url {
        if let Ok(mbase) = url::Url::parse(m) {
            if let Ok(resp) = get(&agent, m, Kind::Manifest, Some(&base)).call() {
                let mut body = Vec::new();
                let mut chunk = [0u8; 16 * 1024];
                let mut reader = resp.into_reader();
                loop {
                    match reader.read(&mut chunk) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            body.extend_from_slice(&chunk[..n]);
                            if body.len() >= HTML_LIMIT {
                                break;
                            }
                        }
                    }
                }
                links.extend(manifest_icon_urls(&body, &mbase));
            }
        }
    }
    links.extend(root_links(&base));
    let mut tried: Vec<String> = Vec::new();
    let mut responded = false;
    for link in links {
        if tried.iter().any(|t| t == &link) || tried.len() >= MAX_CANDIDATES {
            continue;
        }
        tried.push(link.clone());
        match download_for(&agent, &link, "", "", Some(&base)) {
            Candidate::Icon(icon) => {
                return FetchedIcon {
                    icon: Some(icon),
                    responded: true,
                };
            }
            Candidate::NotModified => {} // без валидаторов 304 не бывает
            Candidate::Miss => responded = true,
            Candidate::Unreached => {}
        }
    }
    no_icon(responded)
}

/// Корневые фолбэки (duopulse-268): /favicon.ico и /apple-touch-icon.png в
/// корне сайта, затем те же на регистрирующем домене хоста. Отдельно от
/// [`fetch_icon`] — при живой вкладке их качает сама страница (duopulse-339).
#[allow(dead_code)]
pub(crate) fn root_links(base: &url::Url) -> Vec<String> {
    let origin = base.origin().ascii_serialization();
    let mut links = vec![
        format!("{origin}/favicon.ico"),
        format!("{origin}/apple-touch-icon.png"),
    ];
    if let Some(apex) = apex_host(base.host_str().unwrap_or("")) {
        let scheme = base.scheme();
        links.push(format!("{scheme}://{apex}/favicon.ico"));
        links.push(format!("{scheme}://{apex}/apple-touch-icon.png"));
    }
    links
}

/// Адрес иконки ЖИВОЙ страницы (duopulse-310): JavaScript-проба вкладки
/// (ExecuteScript из Core — content-бандл не трогаем). Приоритет тегов — как
/// у фетчера [`page_icon_links`] (apple-touch-icon 180 › sizes any 512 ›
/// sizes N › без sizes 32), чтобы подсказка сравнивалась с тем кандидатом,
/// который фетчер взял бы первым; `href` браузер разворачивает в абсолютный
/// адрес. Итог — JSON-строка либо null (страница иконок не объявляет —
/// остались корневые фолбэки, сверка не о чём). Источник — один файл
/// gen/android/app/src/main/assets/duopulse/favicon-probe.js: мобильная
/// ветка читает его ассетом (MobileWebHelper.probeFavicon, duopulse-311),
/// юнит-тесты — src/mobile/favicon-probe.test.ts.
#[allow(dead_code)]
pub(crate) const PROBE_JS: &str = include_str!(
    "../gen/android/app/src/main/assets/duopulse/favicon-probe.js"
);

/// Как часто перепроверять НЕИЗМЕННУЮ иконку (duopulse-310): адрес тот же, а
/// запись старше — условный GET с валидаторами прошлого ответа (сайт, не
/// менявший файл, отвечает 304; заменивший — новым телом).
#[allow(dead_code)]
pub(crate) const RECHECK_AFTER_MS: i64 = 6 * 3600 * 1000;

/// Решение по подсказке страницы (duopulse-310) — чистая логика без сети.
#[allow(dead_code)]
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum HintAction {
    /// Страница объявляет ту же иконку, что в кэше, и перепроверка не пора.
    Keep,
    /// Адрес тот же, запись старше [`RECHECK_AFTER_MS`] — условный GET.
    Revalidate,
    /// Страница объявила ДРУГУЮ иконку (или источник кэша неизвестен —
    /// записи профилей до 310): скачать адрес подсказки, сверить байты.
    Download,
    /// Подсказки нет (иконки только в манифесте/корне) — кэш не трогаем,
    /// живёт по прежнему TTL.
    Ignore,
}

/// Что делать с кэшем по подсказке страницы: `cached` — (данные, адрес
/// источника, возраст записи мс) либо None (записи нет).
#[allow(dead_code)]
pub(crate) fn hint_action(hint: &str, cached: Option<(&str, &str, i64)>) -> HintAction {
    let hint = hint.trim();
    if hint.is_empty() {
        return HintAction::Ignore;
    }
    let Some((data, src, age)) = cached else {
        return HintAction::Download; // иконки в кэше нет, страница объявляет
    };
    if data.is_empty() {
        return HintAction::Download; // негатив-кэш: страница говорит — иконка есть
    }
    if hint.starts_with("data:image/") {
        // инлайн-иконка: адрес — сами данные
        return if data == hint { HintAction::Keep } else { HintAction::Download };
    }
    if src.is_empty() || src != hint {
        return HintAction::Download; // другой адрес либо источник неизвестен
    }
    if age < RECHECK_AFTER_MS {
        HintAction::Keep
    } else {
        HintAction::Revalidate
    }
}

/// Чем обновить кэш по подсказке (duopulse-310).
#[allow(dead_code)]
#[derive(Debug)]
pub(crate) enum HintUpdate {
    /// 304 на условный запрос: данные прежние — обновить только время.
    Touch,
    /// Записать иконку с адресом источника и валидаторами.
    Icon(Icon),
    /// Иконки не было — итог полного перебора (в т.ч. негатив «иконки нет»).
    Fetched(FetchedIcon),
}

/// Сверить кэш с живой страницей (duopulse-310): страница `page_url` объявила
/// иконку `hint` (адрес из [`PROBE_JS`]), `cached` — запись кэша хоста.
/// None — кэш менять не нужно: тот же адрес и не пора перепроверять, либо
/// сеть/сайт не ответил (старая иконка остаётся; повтор — не раньше паузы
/// [`HINT_COOLDOWN`], её держит вызывающий — [`hint_claim`]).
#[allow(dead_code)]
pub(crate) fn reconcile(
    page_url: &str,
    hint: &str,
    cached: Option<&crate::history::FaviconEntry>,
    socks_port: Option<u16>,
) -> Option<HintUpdate> {
    let hint = hint.trim().split('#').next().unwrap_or("").to_string();
    let view = cached.map(|c| (c.data.as_str(), c.src.as_str(), c.age_ms()));
    // сайт ответил не иконкой — этот адрес не трогаем 6 ч (duopulse-339)
    let block = |hint: &str| -> Option<HintUpdate> {
        if let Some(h) = cache_key(page_url) {
            hint_note_blocked(&h, hint);
        }
        None
    };
    match hint_action(&hint, view) {
        HintAction::Ignore | HintAction::Keep => None,
        HintAction::Revalidate => {
            let (agent, page) = agent_for(page_url, socks_port)?;
            let c = cached?;
            match download_for(&agent, &hint, &c.etag, &c.lm, Some(&page)) {
                Candidate::NotModified => Some(HintUpdate::Touch),
                // 200: файл по тому же адресу заменили (байты те же —
                // вызывающий равенство увидит и событие не шлёт)
                Candidate::Icon(icon) => Some(HintUpdate::Icon(icon)),
                Candidate::Miss => block(&hint),
                Candidate::Unreached => None,
            }
        }
        HintAction::Download => {
            let (agent, page) = agent_for(page_url, socks_port)?;
            match download_for(&agent, &hint, "", "", Some(&page)) {
                Candidate::Icon(icon) => Some(HintUpdate::Icon(icon)),
                // сайт объявил то, что нашему фетчеру не отдаёт (бот-блок):
                // иконка в кэше была — оставляем, не было — полный перебор;
                // по этому адресу — не раньше 6 ч (duopulse-339)
                Candidate::Miss if cached.map_or(true, |c| c.data.is_empty()) => {
                    block(&hint);
                    Some(HintUpdate::Fetched(fetch_icon(page_url, socks_port)))
                }
                Candidate::Miss => block(&hint),
                Candidate::Unreached | Candidate::NotModified => None,
            }
        }
    }
}

/// Пауза между сетевыми попытками по одной и той же подсказке (duopulse-310):
/// страница шлёт адрес на каждой загрузке и каждой смене заголовка — пока
/// адрес тот же, повторять запрос чаще нечего; неудачную попытку (бот-блок,
/// офлайн) тоже не долбим на каждом обновлении вкладки.
#[allow(dead_code)]
const HINT_COOLDOWN: Duration = Duration::from_secs(60);

/// Занять сетевую попытку по подсказке: false — этот адрес этого хоста уже
/// проверяли меньше [`HINT_COOLDOWN`] назад.
#[allow(dead_code)]
pub(crate) fn hint_claim(host: &str, hint: &str) -> bool {
    hint_gate()
        .lock()
        .expect("favicon: лок не отравлен")
        .claim(host, hint, Instant::now())
}

/// Очередь сетевых попыток по подсказкам (duopulse-310/339): пауза между
/// попытками по одному адресу ([`HINT_COOLDOWN`]) и бот-блок (сайт ответил не
/// иконкой — адрес не трогаем [`RECHECK_AFTER_MS`]). Логика чистая, время —
/// параметром: глобальный экземпляр — [`hint_claim`] / [`hint_note_blocked`],
/// тесты работают со своим (иначе «состаривание» времени одного теста
/// вычищало бы записи параллельного — флак hint_claim_cooldown).
#[derive(Default)]
pub(crate) struct HintGate {
    tries: HashMap<(String, String), Instant>,
    blocked: HashMap<(String, String), Instant>,
}

impl HintGate {
    /// Занять попытку: false — этот адрес этого хоста проверяли меньше
    /// [`HINT_COOLDOWN`] назад либо адрес заблокирован бот-блоком.
    pub(crate) fn claim(&mut self, host: &str, hint: &str, now: Instant) -> bool {
        let pause = Duration::from_millis(RECHECK_AFTER_MS as u64);
        self.tries.retain(|_, at| now.duration_since(*at) < HINT_COOLDOWN);
        self.blocked.retain(|_, at| now.duration_since(*at) < pause);
        let key = (host.to_string(), hint.trim().to_string());
        if self.tries.contains_key(&key) || self.blocked.contains_key(&key) {
            return false;
        }
        self.tries.insert(key, now);
        true
    }

    /// Сайт ответил на адрес не иконкой: следующая попытка по нему — не раньше
    /// чем через [`RECHECK_AFTER_MS`] с момента `at`.
    pub(crate) fn note_blocked(&mut self, host: &str, hint: &str, at: Instant) {
        if self.blocked.len() > 512 {
            self.blocked.clear(); // закрытые вкладки не копим
        }
        self.blocked.insert((host.to_string(), hint.trim().to_string()), at);
    }
}

static HINT_GATE: std::sync::OnceLock<std::sync::Mutex<HintGate>> = std::sync::OnceLock::new();

fn hint_gate() -> &'static std::sync::Mutex<HintGate> {
    HINT_GATE.get_or_init(Default::default)
}

/// Метка корневых фолбэков в очереди попыток (duopulse-339): у корней нет
/// адреса подсказки, пауза и бот-блок — те же, что у адреса.
#[allow(dead_code)]
pub(crate) const ROOTS_HINT: &str = "(корневые фолбэки)";

/// Сайт ответил на адрес подсказки не иконкой (бот-блок, 404): следующая
/// попытка по этому адресу — не раньше чем через [`RECHECK_AFTER_MS`]. Прежде
/// пауза была общей [`HINT_COOLDOWN`] 60 с — заблокированный запрос уходил
/// каждую минуту, пока вкладка открыта (весь перебор, до 9 запросов).
#[allow(dead_code)]
pub(crate) fn hint_note_blocked(host: &str, hint: &str) {
    hint_gate()
        .lock()
        .expect("favicon: лок не отравлен")
        .note_blocked(host, hint, Instant::now());
}

/// Минимальный интервал проб одной вкладки (duopulse-310): документ
/// опрашивается на загрузке и на каждой смене заголовка (SPA выставляет
/// иконку после головы) — но не чаще раза в полторы секунды.
#[allow(dead_code)]
const PROBE_INTERVAL: Duration = Duration::from_millis(1500);

static PROBE_AT: std::sync::OnceLock<std::sync::Mutex<HashMap<String, Instant>>> =
    std::sync::OnceLock::new();

/// Пора ли опрашивать вкладку (троттлинг [`PROBE_INTERVAL`]). Отметка
/// ставится ДО ExecuteScript: пока проба в полёте, повтор не шлётся.
#[allow(dead_code)]
pub(crate) fn probe_due(tab_id: &str) -> bool {
    let now = Instant::now();
    let mut at = PROBE_AT
        .get_or_init(Default::default)
        .lock()
        .expect("favicon: лок не отравлен");
    if at.get(tab_id).is_some_and(|t| now.duration_since(*t) < PROBE_INTERVAL) {
        return false;
    }
    if at.len() > 256 {
        at.clear(); // закрытые вкладки не копим
    }
    at.insert(tab_id.to_string(), now);
    true
}

/// Однодоменный ли адрес адресу страницы (duopulse-339): решает, кто качает
/// иконку — сама страница (fetch с куками) или Core.
#[allow(dead_code)]
pub(crate) fn same_origin(href: &str, page: &str) -> bool {
    match (url::Url::parse(href), url::Url::parse(page)) {
        (Ok(a), Ok(b)) => a.origin() == b.origin(),
        _ => false,
    }
}

/// Сколько фоновая нить ждёт ответа страницы (в скрипте свой таймаут короче).
#[allow(dead_code)]
pub(crate) const PAGE_FETCH_TIMEOUT: Duration = Duration::from_secs(6);

/// Иконку той же страницы качает САМА страница (duopulse-339): fetch в
/// контексте вкладки идёт с куками профиля и настоящим отпечатком движка —
/// анти-бот-защите нечего отличить от страницы. Ответ — POST с телом JSON на
/// адрес-маркер `ipc` (перехватчик запросов Core, канал popup::IPC_ENDPOINT
/// карточки duopulse-326; ExecuteScript ждать промис не умеет — паттерн
/// viewsource::COLLECT_JS, а WebMessage из страницы попадает и в IPC-парсер
/// Tauri — ошибка в консоли страницы, поймано регрессией popup-window):
/// `{b64,type,etag,lm,status}` либо `{error[,http]}`. `reload` — перепроверка
/// того же адреса: cache: reload, мимо HTTP-кэша.
#[allow(dead_code)]
pub(crate) fn page_fetch_js(href: &str, reload: bool, ipc: &str) -> String {
    format!(
        r#"(function () {{
  var href = {href};
  var done = false;
  var finish = function (p) {{
    if (done) return;
    done = true;
    try {{
      var msg = {{ duopulse: "favicon-payload", href: href }};
      for (var k in p) msg[k] = p[k];
      fetch({ipc}, {{ method: "POST", body: JSON.stringify(msg) }}).catch(function () {{}});
    }} catch (e) {{}}
  }};
  var timer = setTimeout(function () {{ finish({{ error: "timeout" }}); }}, 5000);
  fetch(href, {{ credentials: "include", cache: "{cache}" }})
    .then(function (r) {{
      if (r.status >= 400) throw new Error("http " + r.status);
      return r.arrayBuffer().then(function (buf) {{ return {{ r: r, buf: buf }}; }});
    }})
    .then(function (x) {{
      clearTimeout(timer);
      if (x.buf.byteLength > {limit}) {{ finish({{ error: "large", http: true }}); return; }}
      var bytes = new Uint8Array(x.buf), bin = "";
      for (var i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
      finish({{ b64: btoa(bin), type: x.r.headers.get("content-type") || "", etag: x.r.headers.get("etag") || "", lm: x.r.headers.get("last-modified") || "", status: x.r.status }});
    }})
    .catch(function (e) {{ clearTimeout(timer); finish({{ error: String((e && e.message) || e), http: /^http /.test(String((e && e.message) || e)) }}); }});
}})()"#,
        href = serde_json::to_string(href).unwrap_or_else(|_| "\"\"".to_string()),
        ipc = serde_json::to_string(ipc).unwrap_or_else(|_| "\"\"".to_string()),
        cache = if reload { "reload" } else { "default" },
        limit = ICON_LIMIT,
    )
}

/// Ожидающие ответа страницы (duopulse-339): ключ — вкладка + адрес, канал —
/// фоновой нити, которая решила качать иконку руками страницы. Ok(иконка) —
/// страница принесла, Err(true) — сайт ответил не иконкой (бот-блок, 404),
/// Err(false) — страница не смогла (CSP, сеть, таймаут): Core попробует сам.
type PageReply = std::sync::mpsc::Sender<Result<Icon, bool>>;

static PAGE_PENDING: std::sync::OnceLock<std::sync::Mutex<HashMap<String, PageReply>>> =
    std::sync::OnceLock::new();

/// Запомнить канал для ответа страницы.
#[allow(dead_code)]
pub(crate) fn page_expect(key: &str, tx: PageReply) {
    if let Ok(mut pending) = PAGE_PENDING.get_or_init(Default::default).lock() {
        pending.insert(key.to_string(), tx);
    }
}

/// Ответ страницы ждущей нити; false — никто не ждал (вкладка ушла, чужой
/// адрес) — сообщение выбрасывается.
#[allow(dead_code)]
pub(crate) fn page_resolve(key: &str, result: Result<Icon, bool>) -> bool {
    let waiting = PAGE_PENDING
        .get_or_init(Default::default)
        .lock()
        .ok()
        .and_then(|mut pending| pending.remove(key));
    waiting.map(|tx| tx.send(result).is_ok()).unwrap_or(false)
}

/// Снять ожидание (таймаут, webview не исполнил скрипт).
#[allow(dead_code)]
pub(crate) fn page_forget(key: &str) {
    if let Ok(mut pending) = PAGE_PENDING.get_or_init(Default::default).lock() {
        pending.remove(key);
    }
}

/// Ответ страницы → иконка (duopulse-339): байты — не больше [`ICON_LIMIT`] и
/// только картинка (та же магия байтов, что у ответов Core), валидаторы — из
/// видимых странице заголовков однодоменного ответа. Err(true) — сайт ответил
/// не иконкой; Err(false) — страница не смогла (её `error`).
#[allow(dead_code)]
pub(crate) fn payload_icon(msg: &serde_json::Value) -> Result<Icon, bool> {
    use base64::Engine as _;
    let Some(b64) = msg["b64"].as_str() else {
        return Err(msg["http"].as_bool().unwrap_or(false));
    };
    let field = |k: &str| msg[k].as_str().unwrap_or("").to_string();
    let Ok(body) = base64::engine::general_purpose::STANDARD.decode(b64) else {
        return Err(true);
    };
    if body.is_empty() || body.len() > ICON_LIMIT {
        return Err(true);
    }
    let href = field("href");
    let ctype = field("type").to_ascii_lowercase();
    if ctype.starts_with("text/html") || ctype.starts_with("application/xhtml+xml") {
        return Err(true);
    }
    match sniff_mime(&body, &ctype, &href) {
        Some(mime) => Ok(Icon {
            data: format!("data:{mime};base64,{}", base64(&body)),
            src: href,
            etag: field("etag"),
            lm: field("lm"),
        }),
        None => Err(true),
    }
}

/// Ожидание значка хоста при живой вкладке (duopulse-339): `history.favicon`
/// будит пробу, а без подсказки (`<link rel=icon>` нет) корневые фолбэки
/// качает страница — но только здесь, а не на каждой загрузке всякого сайта
/// без иконки. Запрос будит пробу не чаще раза в [`WANT_PROBE_INTERVAL`] —
/// строка переспрашивает на каждом рендере, пока значка нет; запись живёт
/// [`WANT_TTL`]. Логика чистая, время — параметром (как [`HintGate`]).
#[derive(Default)]
pub(crate) struct Wants {
    at: HashMap<String, Instant>,
}

#[allow(dead_code)]
const WANT_PROBE_INTERVAL: Duration = Duration::from_secs(3);
const WANT_TTL: Duration = Duration::from_secs(30);

impl Wants {
    /// Отметить ожидание значка; true — пробу надо разбудить (false —
    /// разбудили только что).
    pub(crate) fn want(&mut self, host: &str, now: Instant) -> bool {
        self.at.retain(|_, at| now.duration_since(*at) < WANT_TTL);
        if self
            .at
            .get(host)
            .is_some_and(|at| now.duration_since(*at) < WANT_PROBE_INTERVAL)
        {
            return false;
        }
        self.at.insert(host.to_string(), now);
        true
    }

    /// Прочитать и снять ожидание (фоновая нить пробы).
    pub(crate) fn take(&mut self, host: &str, now: Instant) -> bool {
        self.at
            .remove(host)
            .is_some_and(|at| now.duration_since(at) < WANT_TTL)
    }
}

static WANTS: std::sync::OnceLock<std::sync::Mutex<Wants>> = std::sync::OnceLock::new();

fn wants() -> &'static std::sync::Mutex<Wants> {
    WANTS.get_or_init(Default::default)
}

#[allow(dead_code)]
pub(crate) fn want_icon(host: &str) -> bool {
    wants()
        .lock()
        .expect("favicon: лок не отравлен")
        .want(host, Instant::now())
}

#[allow(dead_code)]
pub(crate) fn want_take(host: &str) -> bool {
    wants()
        .lock()
        .expect("favicon: лок не отравлен")
        .take(host, Instant::now())
}

/// `<link rel=…>` страницы по убыванию приоритета: заявленный размер (any —
/// вектор, считаем 512), apple-touch-icon — 180, без sizes — 32. Инлайн
/// `href="data:image/…"` (duopulse-268) — готовая иконка, без сети, приоритет
/// как у безразмерной ссылки. Пусто — страница не отдалась или иконок не
/// объявляет (остаются фолбэки). Вторая компонента — адрес манифеста
/// (`<link rel="manifest">`), если объявлен.
fn page_icon_links(agent: &ureq::Agent, base: &url::Url) -> (Vec<String>, Option<String>) {
    let resp = match get(agent, base.as_str(), Kind::Document, None).call() {
        Ok(r) => r,
        Err(_) => return (Vec::new(), None),
    };
    // база для относительных href — конечный адрес после редиректов
    let final_url = match url::Url::parse(resp.get_url()) {
        Ok(u) => u,
        Err(_) => base.clone(),
    };
    let mut html = Vec::new();
    let mut chunk = [0u8; 16 * 1024];
    let mut reader = resp.into_reader();
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                html.extend_from_slice(&chunk[..n]);
                if html.len() >= HTML_LIMIT {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    let html = String::from_utf8_lossy(&html);
    let mut found: Vec<(u32, String)> = Vec::new();
    let mut manifest: Option<String> = None;
    for tag in link_tags(&html) {
        let (rel, href, sizes) = tag_attrs(&tag);
        let rel = rel.to_ascii_lowercase();
        // rel может быть составным: "shortcut icon"; stylesheet отсекаем
        let tokens: Vec<&str> = rel.split_whitespace().collect();
        if tokens.iter().any(|t| *t == "manifest") {
            if let Ok(u) = final_url.join(&href) {
                if u.scheme() == "http" || u.scheme() == "https" {
                    manifest = Some(u.to_string());
                }
            }
            continue;
        }
        if tokens.iter().any(|t| *t == "stylesheet") || !tokens.iter().any(|t| t.contains("icon"))
        {
            continue;
        }
        let priority = if tokens.iter().any(|t| *t == "apple-touch-icon") {
            180
        } else {
            parse_sizes(&sizes).unwrap_or(32)
        };
        if let Some(u) = final_url.join(&href).ok() {
            if u.scheme() == "data" && u.path().starts_with("image/") {
                // инлайн-иконка: длина уже контролируется ниже (ICON_LIMIT),
                // сеть не нужна — кладём как есть
                found.push((priority.max(128), u.to_string()));
            } else if u.scheme() == "http" || u.scheme() == "https" {
                found.push((priority, u.to_string()));
            }
        }
    }
    found.sort_by(|a, b| b.0.cmp(&a.0));
    (
        found.into_iter().map(|(_, u)| u).collect(),
        manifest,
    )
}

/// Вырезать `<link …>`/`<LINK …>` из HTML (голова страницы; сканер без
/// HTML-парсера — атрибуты иконок однострочны, экранирования в них нет).
fn link_tags(html: &str) -> Vec<String> {
    let lower = html.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(start) = lower[from..].find("<link") {
        let start = from + start;
        // граница имени: за «<link» — пробел, слэш или '>', не «<linked…»
        let after = bytes.get(start + 5);
        let boundary = matches!(after, None | Some(b'/') | Some(b'>'))
            || after.is_some_and(|b| b.is_ascii_whitespace());
        // конец тега — первый '>' (самозакрытие / обычный)
        if let Some(end) = lower[start..].find('>') {
            if boundary {
                out.push(html[start..start + end].to_string());
            }
            from = start + end;
        } else {
            break;
        }
    }
    out
}

/// Значения атрибутов rel/href/sizes тега (без учёта порядка; кавычки
/// одинарные/двойные или без кавычек). Индексы lower и tag совпадают —
/// to_ascii_lowercase не меняет длину.
fn tag_attrs(tag: &str) -> (String, String, String) {
    let mut rel = String::new();
    let mut href = String::new();
    let mut sizes = String::new();
    let lower = tag.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    for name in ["rel", "href", "sizes"] {
        let mut from = 0;
        while let Some(pos) = lower[from..].find(name) {
            let pos = from + pos;
            from = pos + name.len();
            // граница имени: начало тега/пробел перед
            let before_ok = pos == 0 || bytes[pos - 1].is_ascii_whitespace();
            if !before_ok {
                continue;
            }
            let mut j = from;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j >= bytes.len() || bytes[j] != b'=' {
                continue;
            }
            j += 1;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            let rest = &tag[j..];
            let val = match rest.chars().next() {
                Some(q @ ('"' | '\'')) => rest[1..].find(q).map_or(
                    rest[1..].to_string(),
                    |e| rest[1..1 + e].to_string(),
                ),
                _ => rest.find(char::is_whitespace).map_or(
                    rest.to_string(),
                    |e| rest[..e].to_string(),
                ),
            };
            match name {
                "rel" => rel = val,
                "href" => href = val,
                _ => sizes = val,
            }
        }
    }
    (rel, href, sizes)
}

/// Ширина из sizes="32x32" / "any" / "180x180 …": any (вектор) — 512.
fn parse_sizes(sizes: &str) -> Option<u32> {
    let first = sizes.split_whitespace().next()?;
    if first.eq_ignore_ascii_case("any") {
        return Some(512);
    }
    let w = first.split(['x', 'X']).next()?.trim();
    w.parse::<u32>().ok()
}

/// Исход кандидата: иконка; условный запрос получил 304 (файл по адресу не
/// менялся — duopulse-310); сайт ответил, но не иконкой (HTML/мусор/404 —
/// перебор продолжается следующим кандидатом); запрос не дошёл (обрыв,
/// таймаут, DNS) — тоже следующий кандидат, но «сайт отвечал» не ставится.
pub(crate) enum Candidate {
    Icon(Icon),
    NotModified,
    Miss,
    Unreached,
}

/// Скачать кандидата и собрать data-URL; Miss — не иконка (HTML/мусор/404,
/// перебор продолжается следующим кандидатом). Инлайн data:image/… — уже
/// готовая иконка (duopulse-268): проверяем длину, сети не делаем.
#[cfg(test)]
fn download_icon(agent: &ureq::Agent, link: &str) -> Candidate {
    download_for(agent, link, "", "", None)
}

/// Кандидат с условными валидаторами (duopulse-310): `etag`/`lm` прошлого
/// ответа уходят заголовками If-None-Match / If-Modified-Since — сайт, не
/// менявший файл, отвечает 304 (Candidate::NotModified), менявший — новым
/// телом. Валидаторы ответа запоминаются в [`Icon`] — их повторит следующий
/// запрос. duopulse-339: запрос идёт с идентичностью вкладки ([`get`]);
/// `page` — страница, для которой значок (Referer).
#[allow(dead_code)]
pub(crate) fn download_for(
    agent: &ureq::Agent,
    link: &str,
    etag: &str,
    lm: &str,
    page: Option<&url::Url>,
) -> Candidate {
    if link.starts_with("data:image/") {
        if link.len() <= ICON_LIMIT {
            return Candidate::Icon(Icon {
                data: link.to_string(),
                ..Default::default()
            });
        }
        return Candidate::Miss; // гигантская инлайн-иконка — не тащим
    }
    let mut req = get(agent, link, Kind::Icon, page);
    if !etag.is_empty() {
        req = req.set("If-None-Match", etag);
    }
    if !lm.is_empty() {
        req = req.set("If-Modified-Since", lm);
    }
    let resp = match req.call() {
        Ok(r) => r,
        Err(ureq::Error::Status(_, _)) => return Candidate::Miss, // 4xx/5xx — сайт ответил
        Err(_) => return Candidate::Unreached,
    };
    // 304 приходит успешным статусом (ошибкой ureq отдаёт только ≥ 400)
    if resp.status() == 304 {
        return Candidate::NotModified;
    }
    // валидаторы — до into_reader (ответ читается один раз)
    let etag = resp.header("etag").unwrap_or("").to_string();
    let lm = resp.header("last-modified").unwrap_or("").to_string();
    let ctype = resp.content_type().to_ascii_lowercase();
    if ctype.starts_with("text/html") {
        return Candidate::Miss; // бот-блок/редирект на страницу — не иконка
    }
    let mut body = Vec::new();
    let mut chunk = [0u8; 16 * 1024];
    let mut reader = resp.into_reader();
    loop {
        let n = match reader.read(&mut chunk) {
            Ok(n) => n,
            // ответ оборвался посреди тела (слабая сеть) — «иконки нет»
            // сайт не говорил, повторим
            Err(_) => return Candidate::Unreached,
        };
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
        if body.len() > ICON_LIMIT {
            return Candidate::Miss;
        }
    }
    if body.is_empty() {
        return Candidate::Miss;
    }
    match sniff_mime(&body, &ctype, link) {
        Some(mime) => Candidate::Icon(Icon {
            data: format!("data:{mime};base64,{}", base64(&body)),
            src: link.to_string(),
            etag,
            lm,
        }),
        None => Candidate::Miss,
    }
}

/// MIME иконки: магия байтов → Content-Type → расширение адреса. None —
/// не похоже на картинку (текст, бинарник неизвестного формата).
fn sniff_mime(body: &[u8], ctype: &str, link: &str) -> Option<&'static str> {
    if body.starts_with(&[0x89, b'P', b'N', b'G']) {
        return Some("image/png");
    }
    if body.starts_with(b"GIF87a") || body.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if body.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if body.len() > 12 && &body[0..4] == b"RIFF" && &body[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if body.starts_with(&[0x00, 0x00, 0x01, 0x00]) {
        return Some("image/x-icon");
    }
    // SVG может начинаться с BOM/пробелов/<?xml/<svg
    let head = String::from_utf8_lossy(&body[..body.len().min(512)]).trim_start().to_string();
    if head.starts_with('<') && (head.contains("<svg") || head.contains("<?xml")) {
        return Some("image/svg+xml");
    }
    if ctype.starts_with("image/") {
        return leak_mime(ctype);
    }
    let path = link.split(['?', '#']).next().unwrap_or("");
    match path.rsplit('.').next().unwrap_or("") {
        "svg" => Some("image/svg+xml"),
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "ico" => Some("image/x-icon"),
        _ => None,
    }
}

/// Content-Type → статический MIME (без параметров вроде charset): чужие
/// lifetime не протекают в data-URL.
fn leak_mime(ctype: &str) -> Option<&'static str> {
    let base = ctype.split(';').next()?.trim();
    match base {
        "image/png" => Some("image/png"),
        "image/gif" => Some("image/gif"),
        "image/jpeg" | "image/jpg" => Some("image/jpeg"),
        "image/webp" => Some("image/webp"),
        "image/svg+xml" => Some("image/svg+xml"),
        "image/x-icon" | "image/vnd.microsoft.icon" => Some("image/x-icon"),
        "image/avif" => Some("image/avif"),
        "image/bmp" => Some("image/bmp"),
        _ => None,
    }
}

/// Стандартный base64 с паддингом (без внешнего крейта; проверено тестами
/// на векторе RFC 4648). pub(crate): кроме data-URL фавиконов — иконка
/// ярлыка «сайт как приложение» (mobile_webapps, duopulse-250).
pub(crate) fn base64(data: &[u8]) -> String {
    const TBL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        out.push(TBL[(n >> 18) as usize & 63] as char);
        out.push(TBL[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { TBL[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { TBL[n as usize & 63] as char } else { '=' });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_rfc4648_vectors() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foob"), "Zm9vYg==");
        assert_eq!(base64(b"fooba"), "Zm9vYmE=");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn link_tags_case_insensitive_and_attrs() {
        let html = r#"<head><LINK REL="shortcut icon" HREF='/a.ico'>
            <link rel='apple-touch-icon' sizes='180x180' href="touch.png">
            <link rel=stylesheet href='x.css'><link rel='icon' type='image/svg+xml' href=s.svg></head>"#;
        let tags = link_tags(html);
        assert_eq!(tags.len(), 4);
        let (_, href, _) = tag_attrs(&tags[0]);
        assert_eq!(href, "/a.ico");
        let (rel, href, sizes) = tag_attrs(&tags[1]);
        assert_eq!(rel, "apple-touch-icon");
        assert_eq!(href, "touch.png");
        assert_eq!(sizes, "180x180");
        // rel=stylesheet отсеивается уровнем выше; без-кавычный href читается
        let (_, href, _) = tag_attrs(&tags[3]);
        assert_eq!(href, "s.svg");
    }

    #[test]
    fn sizes_priority() {
        assert_eq!(parse_sizes("32x32"), Some(32));
        assert_eq!(parse_sizes("any"), Some(512));
        assert_eq!(parse_sizes("192x192 96x96"), Some(192));
        assert_eq!(parse_sizes(""), None);
    }

    /// duopulse-268: apex-фолбэк — последние две метки от трёх и более;
    /// apex-домен, IP, localhost — не расширяются.
    #[test]
    fn apex_hosts() {
        assert_eq!(apex_host("chat.deepseek.com").as_deref(), Some("deepseek.com"));
        assert_eq!(apex_host("a.b.example.co.uk").as_deref(), Some("co.uk"));
        assert_eq!(apex_host("deepseek.com"), None);
        assert_eq!(apex_host("localhost"), None);
        assert_eq!(apex_host("sub.localhost"), None);
        assert_eq!(apex_host("127.0.0.1"), None);
        assert_eq!(apex_host("10.0.2.2"), None);
        assert_eq!(apex_host(""), None);
    }

    /// duopulse-268: иконки манифеста — абсолютные адреса по базе, мусор
    /// пропускается, крупные первыми (any — как вектор, 512).
    #[test]
    fn manifest_icons_parse() {
        let base = url::Url::parse("https://x.example/app/manifest.json").unwrap();
        let body = br#"{"icons":[
            {"url":"icons/32.png","sizes":"32x32"},
            {"url":"https://cdn.example/vector.svg","sizes":"any"},
            {"url":"   ","sizes":"64x64"},
            {"url":"icons/512.png","sizes":"512x512"}
        ]}"#;
        let urls = manifest_icon_urls(body, &base);
        assert_eq!(urls.len(), 3);
        assert_eq!(urls[0], "https://cdn.example/vector.svg");
        assert_eq!(urls[1], "https://x.example/app/icons/512.png");
        assert_eq!(urls[2], "https://x.example/app/icons/32.png");
        // не-JSON — пусто, не паника
        assert!(manifest_icon_urls(b"<html>", &base).is_empty());
    }

    /// duopulse-268: инлайн data:image/… — готовая иконка без сети (сеть
    /// недоступна: адрес замкнут на отказавшегося клиента-агента мимо
    /// download_icon не идёт — кандидат обрабатывается до запроса).
    #[test]
    fn inline_data_icon_shortcircuits() {
        let agent = ureq::AgentBuilder::new().build();
        match download_icon(&agent, "data:image/svg+xml;base64,PHN2Zy8+") {
            Candidate::Icon(i) => {
                assert_eq!(i.data, "data:image/svg+xml;base64,PHN2Zy8+");
                assert!(i.src.is_empty(), "инлайн-иконка без адреса источника");
            }
            _ => panic!("инлайн-иконка обязана проходить без сети"),
        }
        // гигантский data-URL — Miss, не тащим
        let huge = format!("data:image/png;base64,{}", "A".repeat(ICON_LIMIT + 1));
        assert!(matches!(download_icon(&agent, &huge), Candidate::Miss));
    }

    #[test]
    fn mime_by_magic_and_fallbacks() {
        assert_eq!(sniff_mime(&[0x89, b'P', b'N', b'G', 1, 2, 3], "", ""), Some("image/png"));
        assert_eq!(
            sniff_mime(&[0x00, 0x00, 0x01, 0x00, 1, 2], "", "https://x/y"),
            Some("image/x-icon")
        );
        assert_eq!(
            sniff_mime(b"<?xml version='1.0'?><svg xmlns='u'></svg>", "", "u"),
            Some("image/svg+xml")
        );
        assert_eq!(sniff_mime(b"\x01\x02\x03", "", "https://a/img.png"), Some("image/png"));
        assert_eq!(sniff_mime(b"\x01\x02\x03", "text/html", "u"), None);
        assert_eq!(sniff_mime(b"\x01\x02\x03", "", "u"), None);
    }

    /// duopulse-235: сайт, до которого не дошли (закрытый порт — отказ
    /// соединения), — «иконки нет» не установлено: все кандидаты Unreached,
    /// иначе офлайн-показ закладок записал бы негатив на неделю. Без сети:
    /// 127.0.0.1:1 не слушает никто.
    #[test]
    fn unreachable_site_is_not_answered() {
        let fetched = fetch_icon("http://127.0.0.1:1/", None);
        assert!(fetched.icon.is_none());
        assert!(!fetched.responded, "отказ соединения — сайт не отвечал");
    }

    /// duopulse-310: ключ кэша — хост с портом; внутренние страницы и мусор
    /// без ключа.
    #[test]
    fn cache_key_host_with_port() {
        assert_eq!(
            cache_key("http://localhost:8081/orders").as_deref(),
            Some("localhost:8081")
        );
        assert_eq!(cache_key("https://example.com/a?b=1").as_deref(), Some("example.com"));
        assert_eq!(cache_key("https://example.com:443/").as_deref(), Some("example.com"));
        assert_eq!(cache_key("duopulse://history"), None);
        assert_eq!(cache_key("not a url"), None);
    }

    /// duopulse-310: решение по подсказке страницы — чужой адрес и запись
    /// без источника (профили до 310) качаются; тот же адрес живёт без сети
    /// до RECHECK_AFTER_MS (потом условный GET); негатив и «страница без
    /// подсказки» — по своим правилам; инлайн-иконка — адрес это сами данные.
    #[test]
    fn hint_action_decisions() {
        use HintAction::{Download, Ignore, Keep, Revalidate};
        assert_eq!(hint_action("", None), Ignore);
        assert_eq!(hint_action("  ", None), Ignore);
        // иконки в кэше нет — страница объявила
        assert_eq!(hint_action("https://a/i.png", None), Download);
        // негатив-кэш («иконки нет») — страница говорит, что есть
        assert_eq!(hint_action("https://a/i.png", Some(("", "", 0))), Download);
        // тот же адрес, свежая запись — без сети; старая — условный GET
        assert_eq!(
            hint_action("https://a/i.png", Some(("data:,x", "https://a/i.png", 60_000))),
            Keep
        );
        assert_eq!(
            hint_action("https://a/i.png", Some(("data:,x", "https://a/i.png", RECHECK_AFTER_MS))),
            Revalidate
        );
        // сайт сменил адрес иконки (кеш-бастер) — качать немедленно
        assert_eq!(
            hint_action("https://a/i.png?v=2", Some(("data:,x", "https://a/i.png", 60_000))),
            Download
        );
        // источник неизвестен (профиль до 310) — сверить байты новым фетчем
        assert_eq!(hint_action("https://a/i.png", Some(("data:,x", "", 60_000))), Download);
        // пробелы по краям не мешают
        assert_eq!(hint_action(" https://a/i.png ", Some(("data:,x", "https://a/i.png", 0))), Keep);
        // инлайн-иконка: адрес — сами данные
        assert_eq!(
            hint_action("data:image/png;base64,AAA", Some(("data:image/png;base64,AAA", "", 0))),
            Keep
        );
        assert_eq!(
            hint_action("data:image/png;base64,AAA", Some(("data:image/png;base64,BBB", "", 0))),
            Download
        );
    }

    /// duopulse-310: одна и та же подсказка хоста не долбит сеть чаще
    /// HINT_COOLDOWN; другой адрес или хост — сразу.
    #[test]
    fn hint_claim_cooldown() {
        let host = "claim.example";
        assert!(hint_claim(host, "https://claim.example/a.png"));
        assert!(!hint_claim(host, "https://claim.example/a.png"), "тот же адрес — пауза");
        assert!(hint_claim(host, "https://claim.example/b.png"), "другой адрес — без паузы");
        assert!(hint_claim("other.example", "https://claim.example/a.png"), "другой хост");
    }

    /// duopulse-310: сверка кэша с живой страницей по локальному серверу.
    /// Другой адрес иконки (кеш-бастер) и запись без источника качаются сразу
    /// и запоминаются с адресом и валидаторами; тот же адрес старше
    /// RECHECK_AFTER_MS — условный GET: 304 лишь освежает время (Touch),
    /// заменивший файл сайт даёт новое тело; свежая запись — без сети;
    /// «сайт объявил, но не отдаёт» не сбивает хорошую иконку.
    #[test]
    fn reconcile_download_and_revalidate() {
        use std::io::{Read, Write};
        let png = |r: u8| vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, r];
        let b64 = |b: &[u8]| format!("data:image/png;base64,{}", base64(b));
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let http = |status: &str, heads: &str, body: Vec<u8>| -> Vec<u8> {
            let mut r = format!(
                "HTTP/1.1 {status}\r\n{heads}Content-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            )
            .into_bytes();
            r.extend(body);
            r
        };
        let server = std::thread::spawn(move || {
            // запросы по порядку: адрес подсказки (новая иконка) → условный
            // «файл не менялся» (304) → условный «файл заменили» (200) →
            // объявленный, но не отдающийся адрес (404) → полный перебор
            // не-кэшированного хоста: страница без иконок + корневые фолбэки
            let replies = [
                http(
                    "200 OK",
                    "Content-Type: image/png\r\nETag: \"v2\"\r\n\
                     Last-Modified: Mon, 21 Dec 2026 00:00:00 GMT\r\n",
                    png(2),
                ),
                http("304 Not Modified", "", Vec::new()),
                http("200 OK", "Content-Type: image/png\r\nETag: \"v3\"\r\n", png(3)),
                http("404 Not Found", "", Vec::new()),
                http("200 OK", "Content-Type: text/html\r\n", b"<html><head></head><body>x</body></html>".to_vec()),
                http("404 Not Found", "", Vec::new()),
                http("404 Not Found", "", Vec::new()),
            ];
            for (step, reply) in replies.into_iter().enumerate() {
                let (mut sock, _) = listener.accept().unwrap();
                let mut buf = [0u8; 4096];
                let n = sock.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]).to_ascii_lowercase();
                match step {
                    0 => assert!(req.starts_with("get /i.png?v=2 "), "адрес подсказки: {req}"),
                    1 | 2 => {
                        assert!(req.contains("if-none-match: \"v2\""), "условный запрос: {req}");
                        assert!(req.contains("if-modified-since: mon, 21 dec 2026"), "{req}");
                    }
                    3 => assert!(req.starts_with("get /gone.png "), "{req}"),
                    _ => {}
                }
                let _ = sock.write_all(&reply);
            }
        });
        let page = format!("http://127.0.0.1:{port}/orders");
        let hint = format!("http://127.0.0.1:{port}/i.png?v=2");
        let old_ms = |d: i64| {
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|t| t.as_millis() as i64 - d)
                .unwrap_or(0)
        };
        let entry = |data: &str, src: &str, etag: &str, lm: &str, age: i64| {
            crate::history::FaviconEntry {
                data: data.to_string(),
                src: src.to_string(),
                etag: etag.to_string(),
                lm: lm.to_string(),
                updated_at: old_ms(age),
            }
        };

        // 1) запись профиля до 310 (источник неизвестен): сайт объявил иконку —
        //    качаем, байты другие → новая иконка с адресом и валидаторами
        let legacy = entry(&b64(&png(1)), "", "", "", 5 * 24 * 3600 * 1000);
        let up = reconcile(&page, &hint, Some(&legacy), None).expect("кэш меняется");
        match up {
            HintUpdate::Icon(icon) => {
                assert_eq!(icon.data, b64(&png(2)));
                assert_eq!(icon.src, hint);
                assert_eq!(icon.etag, "\"v2\"");
                assert_eq!(icon.lm, "Mon, 21 Dec 2026 00:00:00 GMT");
            }
            other => panic!("ожидалась иконка, вышло: {other:?}"),
        }

        // 2) тот же адрес, запись старше RECHECK_AFTER_MS → условный GET,
        //    сайт не менял файл (304) → только время
        let fresh = entry(&b64(&png(2)), &hint, "\"v2\"", "Mon, 21 Dec 2026 00:00:00 GMT", 0);
        let stale = crate::history::FaviconEntry {
            updated_at: old_ms(RECHECK_AFTER_MS + 60_000),
            ..fresh.clone()
        };
        assert!(matches!(reconcile(&page, &hint, Some(&stale), None), Some(HintUpdate::Touch)));

        // 3) файл заменили ПО ТОМУ ЖЕ адресу → условный GET дал новое тело
        match reconcile(&page, &hint, Some(&stale), None) {
            Some(HintUpdate::Icon(icon)) => {
                assert_eq!(icon.data, b64(&png(3)));
                assert_eq!(icon.etag, "\"v3\"");
                assert_eq!(icon.src, hint);
            }
            other => panic!("ожидалась новая иконка, вышло: {other:?}"),
        }

        // 4) тот же адрес, запись свежая — без сети
        assert!(reconcile(&page, &hint, Some(&fresh), None).is_none());

        // 5) сайт объявил то, что не отдаёт (404): хорошая иконка остаётся
        let gone = format!("http://127.0.0.1:{port}/gone.png");
        assert!(reconcile(&page, &gone, Some(&fresh), None).is_none());
        // без записи кэша — полный перебор (корневые фолбэки сервера нет → негатив)
        assert!(matches!(
            reconcile(&page, &gone, None, None),
            Some(HintUpdate::Fetched(FetchedIcon { icon: None, responded: true }))
        ));
        server.join().unwrap();
    }

    /// Внутренние страницы — без сети и без «ответа»: вызов не должен
    /// считаться достижением сайта.
    #[test]
    fn internal_page_is_not_answered() {
        let fetched = fetch_icon("duopulse://history", None);
        assert!(fetched.icon.is_none());
        assert!(!fetched.responded);
    }

    /// Живой прогон (не в CI): как в-duopulse-161 — реальные сайты, хост
    /// стенда за зарубежным выходом; `cargo test favicon_live -- --ignored`.
    /// chat.deepseek.com (duopulse-268): AWS WAF челленджит все пути поддомена
    /// (ureq получает 202/HTML на /favicon.ico) — иконку обязан дать
    /// apex-фолбэк www.deepseek.com/favicon.ico.
    #[test]
    #[ignore]
    fn favicon_live_modern_sites() {
        for url in [
            "https://github.com/",
            "https://ru.wikipedia.org/",
            "https://habr.com/",
            "https://www.youtube.com/",
            "https://chat.deepseek.com/",
        ] {
            let icon = fetch_data_url(url, None);
            let icon = icon.unwrap_or_else(|| panic!("{url}: иконка не найдена"));
            assert!(icon.starts_with("data:image/"), "{url}: {icon}");
            assert!(icon.len() < 300_000, "{url}: гигантская иконка");
        }
    }

    /// Заголовки самофетча (duopulse-339): UA и брендовые подсказки — те же,
    /// что у вкладки; Accept/Sec-Fetch — как у Chrome для того же ресурса;
    /// Referer по strict-origin-when-cross-origin; IP-литерали — без
    /// подсказок (Chrome их туда не шлёт); без записанной идентичности —
    /// дежурная константа и без подсказок, как раньше.
    #[test]
    fn request_headers_carry_tab_identity() {
        use std::collections::HashMap;
        let id = Identity {
            ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36".to_string(),
            sec_ch_ua: "\"Chromium\";v=\"159\", \"Google Chrome\";v=\"159\", \"Not.A/Brand\";v=\"24\"".to_string(),
            accept_language: "ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7".to_string(),
        };
        let map = |kind: Kind, page: Option<&url::Url>, target: &str| -> HashMap<String, String> {
            request_headers(kind, page, target, &id)
                .into_iter()
                .map(|(k, v)| (k.to_string(), v))
                .collect()
        };
        let page = url::Url::parse("https://example.com/orders/index.html").unwrap();
        let doc = map(Kind::Document, Some(&page), "https://example.com/orders/index.html");
        for (k, want) in [
            ("User-Agent", id.ua.as_str()),
            ("sec-ch-ua", id.sec_ch_ua.as_str()),
            ("sec-ch-ua-mobile", "?0"),
            ("sec-ch-ua-platform", "\"Windows\""),
            ("Accept-Language", id.accept_language.as_str()),
            ("Sec-Fetch-Dest", "document"),
            ("Sec-Fetch-Mode", "navigate"),
            ("Sec-Fetch-Site", "none"),
            ("Upgrade-Insecure-Requests", "1"),
        ] {
            assert_eq!(doc.get(k).map(String::as_str), Some(want), "документ: {k}");
        }
        assert!(!doc.contains_key("Referer"), "документ — без Referer");
        let own = map(Kind::Icon, Some(&page), "https://example.com/static/icon.png?v=2");
        assert_eq!(own["Referer"], page.to_string());
        assert_eq!(own["Sec-Fetch-Site"], "same-origin");
        assert_eq!(own["Sec-Fetch-Dest"], "image");
        assert_eq!(own["Sec-Fetch-Mode"], "no-cors");
        assert!(!own.contains_key("Upgrade-Insecure-Requests"));
        assert_eq!(own["sec-ch-ua"], id.sec_ch_ua);
        let cdn = map(Kind::Icon, Some(&page), "https://cdn.example.net/icon-180.png");
        assert_eq!(cdn["Referer"], "https://example.com/");
        assert_eq!(cdn["Sec-Fetch-Site"], "cross-site");
        // поддомен того же домена — same-site (Referer при этом — только origin)
        let sub = map(Kind::Icon, Some(&page), "https://static.example.com/a.png");
        assert_eq!(sub["Sec-Fetch-Site"], "same-site");
        assert_eq!(sub["Referer"], "https://example.com/");
        let erp = url::Url::parse("http://127.0.0.1:8081/orders").unwrap();
        let ports = map(Kind::Icon, Some(&erp), "http://127.0.0.1:8080/icon.png");
        assert_eq!(ports["Sec-Fetch-Site"], "same-site", "тот же IP, другой порт");
        assert_eq!(map(Kind::Manifest, Some(&erp), erp.as_str())["Sec-Fetch-Site"], "same-origin");
        assert_eq!(map(Kind::Manifest, Some(&page), "https://example.com/a.webmanifest")["Sec-Fetch-Dest"], "manifest");
        // доверенный контекст: loopback — с подсказками (вебвью шлёт их и на
        // 127.0.0.1), простой http домена и прочие IP-литерали — без
        let local = map(Kind::Document, None, "http://127.0.0.1:8080/");
        assert_eq!(local["sec-ch-ua"], id.sec_ch_ua);
        assert_eq!(local["Accept-Language"], id.accept_language);
        assert!(map(Kind::Document, None, "http://localhost:8080/").contains_key("sec-ch-ua"));
        assert!(!map(Kind::Document, None, "http://192.168.1.5:8080/").contains_key("sec-ch-ua"));
        assert!(!map(Kind::Icon, None, "http://example.com/icon.png").contains_key("sec-ch-ua"));
        assert!(map(Kind::Icon, None, "https://example.com/icon.png").contains_key("sec-ch-ua"));
        // идентичность не записана — дежурная константа без подсказок
        let bare = request_headers(Kind::Icon, None, "https://example.com/", &Identity::default());
        assert!(bare.iter().any(|(k, v)| *k == "User-Agent" && v == UA));
        assert!(
            !bare.iter().any(|(k, _)| k.starts_with("sec-ch-ua") || *k == "Accept-Language"),
            "без записанной идентичности подсказок нет"
        );
        assert_eq!(identity().ua, UA, "пока вкладок не было — дежурная константа");
    }

    /// Бот-блок подсказки (duopulse-339): сайт ответил не иконкой — по этому
    /// адресу не ходим 6 ч, а не минуту (прежде — заблокированный запрос
    /// каждую минуту, пока вкладка открыта).
    #[test]
    fn hint_blocked_pauses_for_six_hours() {
        let host = "blocked-339.example";
        let hint = "https://cdn.blocked-339.example/icon.png";
        let mut gate = HintGate::default();
        let t0 = Instant::now();
        assert!(gate.claim(host, hint, t0));
        assert!(!gate.claim(host, hint, t0 + HINT_COOLDOWN / 2), "пауза 60 с");
        gate.note_blocked(host, hint, t0 + HINT_COOLDOWN);
        let later = t0 + HINT_COOLDOWN + Duration::from_secs(5);
        assert!(!gate.claim(host, hint, later), "через минуту — не раньше 6 ч");
        let almost = t0 + HINT_COOLDOWN + Duration::from_millis(RECHECK_AFTER_MS as u64) - Duration::from_secs(1);
        assert!(!gate.claim(host, hint, almost));
        let done = almost + Duration::from_secs(2);
        assert!(gate.claim(host, hint, done), "через 6 ч — можно");
        // чужой адрес того же хоста пауза не задевает
        assert!(gate.claim(host, "https://cdn.blocked-339.example/other.png", t0));
    }

    /// Иконка руками страницы (duopulse-339): адрес входит в скрипт
    /// JSON-строкой (кавычки и слэши не ломают), перепроверка — мимо
    /// HTTP-кэша; ответ страницы становится иконкой той же магией байтов, что
    /// ответ Core, гигант и не-картинка — «сайт ответил не иконкой».
    #[test]
    fn page_fetch_script_and_payload() {
        const IPC: &str = "http://duopulse-ipc.invalid/favicon";
        let href = "https://example.com/i\"con.png?a=1&b=\\x";
        let js = page_fetch_js(href, true, IPC);
        assert!(
            js.contains(&format!("var href = {};", serde_json::to_string(href).unwrap())),
            "{js}"
        );
        assert!(js.contains("favicon-payload"));
        // ответ — POST на адрес-маркер, не WebMessage (IPC-парсер Tauri шумит в консоли страницы)
        assert!(js.contains(&format!(
            "fetch({}, {{ method: \"POST\"",
            serde_json::to_string(IPC).unwrap()
        )));
        assert!(!js.contains("chrome.webview"));
        assert!(js.contains("cache: \"reload\""));
        assert!(page_fetch_js("https://example.com/i.png", false, IPC).contains("cache: \"default\""));
        let png = [0x89u8, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3];
        let ok = serde_json::json!({
            "duopulse": "favicon-payload", "href": "https://example.com/i.png", "status": 200,
            "type": "image/png", "etag": "\"e1\"", "lm": "Mon, 01 Jan 2029 00:00:00 GMT",
            "b64": base64(&png),
        });
        let icon = payload_icon(&ok).expect("картинка");
        assert!(icon.data.starts_with("data:image/png;base64,"));
        assert_eq!(icon.src, "https://example.com/i.png");
        assert_eq!(
            (icon.etag.as_str(), icon.lm.as_str()),
            ("\"e1\"", "Mon, 01 Jan 2029 00:00:00 GMT")
        );
        // HTML-тело (бот-блок) — не иконка
        let html = serde_json::json!({
            "href": "https://example.com/i.png",
            "type": "text/html",
            "b64": base64(b"<html>challenge</html>"),
        });
        assert_eq!(payload_icon(&html), Err(true));
        // гигант
        let mut big = vec![0u8; ICON_LIMIT + 1];
        big[..8].copy_from_slice(&png[..8]);
        assert_eq!(
            payload_icon(&serde_json::json!({ "href": "x", "b64": base64(&big) })),
            Err(true)
        );
        // страница не смогла: сеть/CSP/таймаут — не бот-блок, 403 — бот-блок
        assert_eq!(payload_icon(&serde_json::json!({ "error": "Failed to fetch" })), Err(false));
        assert_eq!(payload_icon(&serde_json::json!({ "error": "timeout" })), Err(false));
        assert_eq!(payload_icon(&serde_json::json!({ "error": "http 403", "http": true })), Err(true));
        assert_eq!(payload_icon(&serde_json::json!({})), Err(false));
        // ответ без ожидающей нити выбрасывается
        assert!(!page_resolve("tab-x\nhttps://example.com/i.png", Ok(Icon::default())));
    }

    /// Живая вкладка (duopulse-339): однодоменность решает, кто качает иконку;
    /// корневые фолбэки — тот же список, что у полного перебора; ожидание
    /// значка будит пробу не чаще раза в 3 с.
    #[test]
    fn live_tab_helpers() {
        assert!(same_origin("http://127.0.0.1:8081/icon.png", "http://127.0.0.1:8081/orders"));
        assert!(!same_origin("http://127.0.0.1:8081/icon.png", "http://127.0.0.1:8080/"));
        assert!(!same_origin("https://example.com/", "http://example.com/"));
        assert!(!same_origin("data:image/png;base64,AAAA", "http://example.com/"));
        assert!(!same_origin("/", "http://example.com/"));
        assert_eq!(
            root_links(&url::Url::parse("http://127.0.0.1:8081/orders").unwrap()),
            vec![
                "http://127.0.0.1:8081/favicon.ico",
                "http://127.0.0.1:8081/apple-touch-icon.png",
            ]
        );
        assert_eq!(root_links(&url::Url::parse("https://chat.deepseek.com/").unwrap()).len(), 4);
        let mut wants = Wants::default();
        let now = Instant::now();
        assert!(wants.want("a.example", now));
        assert!(!wants.want("a.example", now + Duration::from_secs(1)), "только что разбудили");
        assert!(wants.want("a.example", now + Duration::from_secs(4)));
        assert!(wants.take("a.example", now + Duration::from_secs(5)));
        assert!(!wants.take("a.example", now + Duration::from_secs(6)), "ожидание снято");
        assert!(wants.want("b.example", now));
        assert!(!wants.take("b.example", now + Duration::from_secs(31)), "ожидание живёт 30 с");
    }

    /// Живой замер идентичности самофетча (duopulse-339, не в CI): как сайты
    /// отвечают запросам Core пробы иконки — документу и корневому
    /// /favicon.ico — с прежней идентичностью (константа Chrome/134 без
    /// client hints: `old`), с одним UA вкладки (`ua`) и с полной
    /// идентичностью вкладки (UA + sec-ch-ua брендов Google Chrome: `new`).
    /// Печать: статус, тип, размер, server / cf-mitigated / x-amzn-waf-action,
    /// title и маркер защиты в теле. Запуск:
    /// `DUOPULSE_339_LIVE=1 cargo test favicon_live_identity -- --ignored --nocapture`
    /// (UA вкладки — DUOPULSE_339_UA, по умолчанию Chrome/159 без Edg/;
    /// Accept-Language — DUOPULSE_339_LANG).
    #[test]
    #[ignore]
    fn favicon_live_identity() {
        if std::env::var("DUOPULSE_339_LIVE").is_err() {
            eprintln!("пропущено: живой замер — DUOPULSE_339_LIVE=1");
            return;
        }
        let tab_ua = std::env::var("DUOPULSE_339_UA").unwrap_or_else(|_| {
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
             (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36"
                .to_string()
        });
        let major: String = tab_ua
            .split_once("Chrome/")
            .map(|(_, r)| r.chars().take_while(|c| c.is_ascii_digit()).collect())
            .unwrap_or_default();
        let ch = format!(
            "\"Chromium\";v=\"{major}\", \"Google Chrome\";v=\"{major}\", \"Not.A/Brand\";v=\"24\""
        );
        let lang =
            std::env::var("DUOPULSE_339_LANG").unwrap_or_else(|_| "en-US,en;q=0.9".to_string());
        const NEW_DOC: &str = "text/html,application/xhtml+xml,application/xml;q=0.9,\
             image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7";
        const NEW_IMG: &str = "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8";
        for site in [
            "https://id.gov.ua/",
            "https://diia.gov.ua/",
            "https://chat.deepseek.com/",
            "https://habr.com/",
            "https://github.com/",
        ] {
            let Some((agent, base)) = agent_for(site, None) else {
                eprintln!("[{site}] агент не собрался");
                continue;
            };
            let origin = base.origin().ascii_serialization();
            for (kind, url) in
                [("doc", site.to_string()), ("ico", format!("{origin}/favicon.ico"))]
            {
                let doc = kind == "doc";
                let old: Vec<(&str, &str)> = vec![
                    ("User-Agent", UA),
                    (
                        "Accept",
                        if doc {
                            "text/html,application/xhtml+xml"
                        } else {
                            "image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8"
                        },
                    ),
                ];
                let ua_only: Vec<(&str, &str)> = vec![
                    ("User-Agent", tab_ua.as_str()),
                    ("Accept", if doc { NEW_DOC } else { NEW_IMG }),
                ];
                let owned = |v: Vec<(&str, &str)>| -> Vec<(String, String)> {
                    v.into_iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
                };
                let mut sets: Vec<(&str, Vec<(String, String)>)> =
                    vec![("old", owned(old)), ("ua", owned(ua_only))];
                // после правки: продакшн-набор — идентичность вкладки
                // (favicon::request_headers — те заголовки, что уйдут на сайт)
                let prod = request_headers(
                    if doc { Kind::Document } else { Kind::Icon },
                    None,
                    &url,
                    &Identity { ua: tab_ua.clone(), sec_ch_ua: ch.clone(), accept_language: lang.clone() },
                );
                sets.push((
                    "new",
                    prod.into_iter().map(|(k, v)| (k.to_string(), v)).collect(),
                ));
                for (label, headers) in sets {
                    let mut req = agent.get(&url);
                    for (k, v) in &headers {
                        req = req.set(k, v.as_str());
                    }
                    let verdict = match req.call() {
                        Ok(resp) => {
                            let status = resp.status();
                            let ctype = resp.content_type().to_ascii_lowercase();
                            let server = resp.header("server").unwrap_or("-").to_string();
                            let cf = resp.header("cf-mitigated").unwrap_or("-").to_string();
                            let waf = resp.header("x-amzn-waf-action").unwrap_or("-").to_string();
                            let mut body = Vec::new();
                            let mut reader = resp.into_reader();
                            let _ = reader.by_ref().take(64 * 1024).read_to_end(&mut body);
                            let text = String::from_utf8_lossy(&body).to_ascii_lowercase();
                            let title = text
                                .split_once("<title")
                                .and_then(|(_, r)| r.split_once('>'))
                                .and_then(|(_, r)| r.split_once("</title>"))
                                .map(|(l, _)| l.trim().chars().take(70).collect::<String>())
                                .unwrap_or_default();
                            let marker = [
                                "challenge",
                                "db error",
                                "just a moment",
                                "cf-chl",
                                "captcha",
                                "attention required",
                                "robot",
                                "access denied",
                                "blocked",
                                "verification",
                            ]
                            .into_iter()
                            .find(|m| text.contains(m))
                            .map(|m| format!(" МАРКЕР:{m}"))
                            .unwrap_or_default();
                            format!(
                                "{status} {} {}Б server={server} cf={cf} waf={waf} title={title:?}{marker}",
                                ctype.split(';').next().unwrap_or(""),
                                body.len()
                            )
                        }
                        Err(ureq::Error::Status(s, _)) => {
                            format!("{s} (статус ≥400 — ureq отдаёт ошибкой)")
                        }
                        Err(e) => format!("сеть: {e}"),
                    };
                    eprintln!("[{site}] {kind}/{label}: {verdict}");
                }
            }
        }
    }
}

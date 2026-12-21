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

use std::collections::HashMap;
use std::io::Read;
use std::time::{Duration, Instant};

/// Браузерный UA (как у самофетча ASR): сайт отдаёт честную голову, а не
/// заглушку для ботов.
const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
                  (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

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
fn agent_for(page_url: &str, socks_port: Option<u16>) -> Option<(ureq::Agent, url::Url)> {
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
    let origin = base.origin().ascii_serialization();
    if let Some(m) = &manifest_url {
        if let Ok(mbase) = url::Url::parse(m) {
            if let Ok(resp) = agent.get(m).set("User-Agent", UA).call() {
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
    links.push(format!("{origin}/favicon.ico"));
    links.push(format!("{origin}/apple-touch-icon.png"));
    if let Some(apex) = apex_host(base.host_str().unwrap_or("")) {
        let scheme = base.scheme();
        links.push(format!("{scheme}://{apex}/favicon.ico"));
        links.push(format!("{scheme}://{apex}/apple-touch-icon.png"));
    }
    let mut tried: Vec<String> = Vec::new();
    let mut responded = false;
    for link in links {
        if tried.iter().any(|t| t == &link) || tried.len() >= MAX_CANDIDATES {
            continue;
        }
        tried.push(link.clone());
        match download_icon(&agent, &link) {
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

/// Адрес иконки ЖИВОЙ страницы (duopulse-310): JavaScript-проба вкладки
/// (ExecuteScript из Core — content-бандл не трогаем). Приоритет тегов — как
/// у фетчера [`page_icon_links`] (apple-touch-icon 180 › sizes any 512 ›
/// sizes N › без sizes 32), чтобы подсказка сравнивалась с тем кандидатом,
/// который фетчер взял бы первым; `href` браузер разворачивает в абсолютный
/// адрес. Итог — JSON-строка либо null (страница иконок не объявляет —
/// остались корневые фолбэки, сверка не о чём).
#[allow(dead_code)]
pub(crate) const PROBE_JS: &str = r#"(()=>{
const score=(l)=>{
  const rel=l.relList;
  if([...rel].some(r=>r==='apple-touch-icon'))return 180;
  if(!rel.contains('icon'))return 0;
  const s=(l.getAttribute('sizes')||'').trim().toLowerCase();
  if(!s)return 32;
  if(s==='any')return 512;
  return Math.max(0,...s.split(/\s+/).map(x=>parseInt(x,10)||0));
}
let best=null,bs=0;
for(const l of document.querySelectorAll('link[rel][href]')){
  const sc=score(l);
  if(sc>bs){bs=sc;best=l;}
}
return best?best.href:null;
})()"#;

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
    match hint_action(&hint, view) {
        HintAction::Ignore | HintAction::Keep => None,
        HintAction::Revalidate => {
            let (agent, _) = agent_for(page_url, socks_port)?;
            let c = cached?;
            match download_icon_if(&agent, &hint, &c.etag, &c.lm) {
                Candidate::NotModified => Some(HintUpdate::Touch),
                // 200: файл по тому же адресу заменили (байты те же —
                // вызывающий равенство увидит и событие не шлёт)
                Candidate::Icon(icon) => Some(HintUpdate::Icon(icon)),
                _ => None,
            }
        }
        HintAction::Download => {
            let (agent, _) = agent_for(page_url, socks_port)?;
            match download_icon(&agent, &hint) {
                Candidate::Icon(icon) => Some(HintUpdate::Icon(icon)),
                // сайт объявил то, что нашему фетчеру не отдаёт (бот-блок):
                // иконка в кэше была — оставляем, не было — полный перебор
                Candidate::Miss if cached.map_or(true, |c| c.data.is_empty()) => {
                    Some(HintUpdate::Fetched(fetch_icon(page_url, socks_port)))
                }
                _ => None,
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

static HINT_TRIES: std::sync::OnceLock<std::sync::Mutex<HashMap<(String, String), Instant>>> =
    std::sync::OnceLock::new();

/// Занять сетевую попытку по подсказке: false — этот адрес этого хоста уже
/// проверяли меньше [`HINT_COOLDOWN`] назад.
#[allow(dead_code)]
pub(crate) fn hint_claim(host: &str, hint: &str) -> bool {
    let now = Instant::now();
    let mut tries = HINT_TRIES
        .get_or_init(Default::default)
        .lock()
        .expect("favicon: лок не отравлен");
    tries.retain(|_, at| now.duration_since(*at) < HINT_COOLDOWN);
    let key = (host.to_string(), hint.trim().to_string());
    if tries.contains_key(&key) {
        return false;
    }
    tries.insert(key, now);
    true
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

/// `<link rel=…>` страницы по убыванию приоритета: заявленный размер (any —
/// вектор, считаем 512), apple-touch-icon — 180, без sizes — 32. Инлайн
/// `href="data:image/…"` (duopulse-268) — готовая иконка, без сети, приоритет
/// как у безразмерной ссылки. Пусто — страница не отдалась или иконок не
/// объявляет (остаются фолбэки). Вторая компонента — адрес манифеста
/// (`<link rel="manifest">`), если объявлен.
fn page_icon_links(agent: &ureq::Agent, base: &url::Url) -> (Vec<String>, Option<String>) {
    let resp = match agent
        .get(base.as_str())
        .set("User-Agent", UA)
        .set("Accept", "text/html,application/xhtml+xml")
        .call()
    {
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
enum Candidate {
    Icon(Icon),
    NotModified,
    Miss,
    Unreached,
}

/// Скачать кандидата и собрать data-URL; Miss — не иконка (HTML/мусор/404,
/// перебор продолжается следующим кандидатом). Инлайн data:image/… — уже
/// готовая иконка (duopulse-268): проверяем длину, сети не делаем.
fn download_icon(agent: &ureq::Agent, link: &str) -> Candidate {
    download_icon_if(agent, link, "", "")
}

/// То же с условными валидаторами (duopulse-310): `etag`/`lm` прошлого ответа
/// уходят заголовками If-None-Match / If-Modified-Since — сайт, не менявший
/// файл, отвечает 304 (Candidate::NotModified), менявший — новым телом.
/// Валидаторы ответа запоминаются в [`Icon`] — их повторит следующий запрос.
fn download_icon_if(agent: &ureq::Agent, link: &str, etag: &str, lm: &str) -> Candidate {
    if link.starts_with("data:image/") {
        if link.len() <= ICON_LIMIT {
            return Candidate::Icon(Icon {
                data: link.to_string(),
                ..Default::default()
            });
        }
        return Candidate::Miss; // гигантская инлайн-иконка — не тащим
    }
    let mut req = agent
        .get(link)
        .set("User-Agent", UA)
        .set("Accept", "image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8");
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
}

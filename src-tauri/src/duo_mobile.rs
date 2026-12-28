//! Duo-движок мобильной ветки (этап 2 карточки duopulse-082, зонтичная
//! aila-370): HTTP-доступ к субтитрам YouTube и переводу Google для страницы
//! приложения — WebView мобильной ветки открывает видео в КРОСС-ДОМЕННОМ
//! iframe /embed/ID, fetch timedtext из него CORS'ом запрещён, поэтому сеть
//! ходит нативно через ureq (webpki-roots, без JNI — ср. граблю NovaGrid с
//! rustls-platform-verifier).
//!
//! Пути добычи (живые пробы 08.11.2026, журнал duopulse-082):
//! - запасной клиент IOS (duopulse-335): если ANDROID отказал или не принёс
//!   дорожек — переспрос им (INNERTUBE_FALLBACK_CLIENT), только для duo;
//! - список дорожек — innertube /youtubei/v1/player с клиентом ANDROID
//!   20.10.38: единственная опробованная конфигурация, чьи
//!   captions.playerCaptionsTracklistRenderer.captionTracks[].baseUrl
//!   открывают timedtext БЕЗ PO-токена (web-клиент отдаёт baseUrl, но тело
//!   приходит пустым; tvembed/mweb — бот-блок с этой машины; ключ API —
//!   публичный констант страниц YouTube). Ответ уходит фронтенду как есть:
//!   все знания о YouTube (parse списка, id-схема yt:<lang>) живут в
//!   content-адаптере TS, здесь их не дублируем.
//! - cue-тела — GET baseUrl (+&tlang= от фронтенда): статус и разобранные
//!   cue возвращает parse_auto (единый источник разбора с десктопом);
//! - перевод — Google gtx (translate_a/single, client=gtx, без ключа):
//!   мобильной ветке недоступны ни tlang (429 без PO-токена сессии плеера —
//!   десктоп ездит верхом на живом URL с pot), ни провайдеры десктопа
//!   (DeepL/Google v2/Libre — ключи в DPAPI, этап 2 их не тащит). Оффлайн/
//!   рейт-лимит — честная ошибка строкой, фронтенд деградирует сообщением.
//!
//! Сетевая часть (ureq, команды) — cfg(mobile): либа десктопа остаётся
//! тонкой (MinGW cdylib-экспорт rustls не тянет, рецепт NovaGrid); чистые
//! функции (allowlist, gtx-parse, кэш-ключи) компилируются и тестируются
//! везде. Хосты fetch — только YouTube/Google (allowlist): команда не
//! открытый прокси.

use std::time::Duration;

use serde::Serialize;

// --- константы -----------------------------------------------------------------

/// Публичный web-ключ innertube (константа каждой страницы YouTube; извлечение
/// из watch-страницы давало тот же ключ, проба duopulse-082).
pub const INNERTUBE_KEY: &str = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
/// Клиент innertube, чьи captionTracks открываемы без PO-токена (см. шапку).
pub const INNERTUBE_CLIENT: &str = "ANDROID";
pub const INNERTUBE_CLIENT_VERSION: &str = "20.10.38";
/// Запасной клиент (duopulse-335): IOS — та же анонимная схема без PO-токена
/// (проба 26.12.2026: список дорожек совпадает с ANDROID, его baseUrl
/// открывают timedtext), но СЕМЬЯ другая: бот-правила YouTube раскладывает
/// по клиентам раздельно, на «плохих» адресах (мобильные операторы, CGNAT)
/// клиент отказывает лишь на части видео. UA — родной клиент приложения
/// iOS (с Chrome-UA ответ тот же; родный надёжнее при ужесточениях).
#[cfg_attr(desktop, allow(dead_code))]
pub const INNERTUBE_FALLBACK_CLIENT: &str = "IOS";
#[cfg_attr(desktop, allow(dead_code))]
pub const INNERTUBE_FALLBACK_CLIENT_VERSION: &str = "20.10.4";
#[cfg_attr(desktop, allow(dead_code))]
pub const FALLBACK_USER_AGENT: &str =
    "com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_1_0 like Mac OS X;)";
/// UA браузера: пробы прошли и с python-requests, и с Chrome — берём Chrome
/// как «настоящий» клиент приложения.
pub const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
                             (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
// Константы/типы ниже обслуживают мобильную сетевую часть (mod net) и
// мобильные модули; десктопский bin компилирует duo_mobile ради чистых
// парсеров (yt_fallback, duopulse-228) — на нём они не строятся, но
// компилируются (проверка типов единая), мёртвость разрешена явно.
/// TTL кэша player-ответов: baseUrl подписаны с запасом (порядка часов),
/// час кэша безопасен и экономит запросы при переключениях набора.
#[cfg_attr(desktop, allow(dead_code))]
pub const PLAYER_TTL: Duration = Duration::from_secs(3600);
/// Ёмкость кэша player-ответов (видео за сеанс немного; вытеснение самой
/// старой записи).
#[cfg_attr(desktop, allow(dead_code))]
pub const PLAYER_CACHE_MAX: usize = 8;
/// Потолок тела ответа timedtext (как ручные файлы десктопа, 4 МБ).
#[cfg_attr(desktop, allow(dead_code))]
pub const BODY_MAX_BYTES: usize = 4 * 1024 * 1024;
/// Ёмкость кэша переводов gtx (пачки за сеанс; сверх — чистим целиком).
#[cfg_attr(desktop, allow(dead_code))]
pub const GTX_CACHE_MAX: usize = 4096;
/// Максимум строк пачки gtx (страховка от URL-переполнения; фронтенд режет
/// по ~1,5 КБ текста — это ≈ десятки строк).
pub const GTX_BATCH_MAX_LINES: usize = 60;

// --- состояние и типы (везде) ---------------------------------------------------

/// Cue для фронтенда (зеркало content Cue, camelCase).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(desktop, allow(dead_code))]
pub struct DuoCue {
    pub start_ms: i64,
    pub end_ms: i64,
    pub text: String,
}

/// Результат duo_fetch_cues: статус апстрима + разобранные cue (на не-200 cue
/// пусты — фронтенд решает, ретраить (429/5xx) или деградировать).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(desktop, allow(dead_code))]
pub struct DuoCuesResult {
    pub status: u16,
    pub cues: Vec<DuoCue>,
    pub warnings: Vec<String>,
}

// --- чистые проверки (везде, тесты на десктопе) ---------------------------------

/// videoId YouTube ([\w-]{6,20}) — защита от инъекций в путь/запрос.
pub fn valid_video_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 20
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Разрешённые хосты duo_fetch_cues/duo_yt_player: YouTube и его CDN контента
/// (timedtext отдаёт www.youtube.com; подписанные googlevideo — на будущее),
/// хосты gtx (см. GTX_HOSTS).
// Потребители — мобильная сетевая часть (mod net) и тесты; на десктопе мёртв.
#[cfg_attr(desktop, allow(dead_code))]
pub fn fetch_host_allowed(host: &str) -> bool {
    let h = host.to_ascii_lowercase();
    h == "youtube.com"
        || h == "www.youtube.com"
        || h.ends_with(".googlevideo.com")
        || GTX_HOSTS.contains(&h.as_str())
}

/// Хосты gtx в порядке проб (зонд duopulse-082: у Гугла несколько рёбер этого
/// эндпоинта, рейт-лимит у них независимый — clients5 (виджет-хост) живёт
/// охотнее персонального translate.googleapis).
pub const GTX_HOSTS: [&str; 2] = ["clients5.google.com", "translate.googleapis.com"];

/// Ошибка транспорта «сети нет» (duopulse-182): DNS/unreachable-семейство из
/// текста ureq-ошибки (get_status пакует транспорт как «сеть: {e}»). Такие
/// отказы не ретраим и хосты не перебираем — airplane-перевод обязан упасть
/// сразу, а не молотить таймауты/паузы минутами (кнопка ASR «занята» до
/// конца конвейера). Таймауты/429/чужие HTTP сюда НЕ входят — им ретраи
/// положены.
// Потребители — мобильная сетевая часть (mod net) и тесты; на десктопе мёртв.
#[cfg_attr(desktop, allow(dead_code))]
pub fn is_offline_error(msg: &str) -> bool {
    let m = msg.to_ascii_lowercase();
    [
        "unreachable",
        "no route",
        "network is down",
        "not connected",
        "network disabled",
        "name resolution",
        "name or service not known",
        "lookup address information",
        "temporary failure in name resolution",
        "dns",
    ]
    .iter()
    .any(|k| m.contains(k))
}

#[test]
fn offline_error_classifier() {
    // транспортные офлайн-семейства (ureq Display, Android/airplane)
    assert!(is_offline_error("сеть: Network is unreachable"));
    assert!(is_offline_error("сеть: dns error: failed to lookup address information: Temporary failure in name resolution"));
    assert!(is_offline_error("Network is down"));
    assert!(is_offline_error("No route to host"));
    // НЕ офлайн: таймауты, рейт-лимиты, разрыв середины запроса
    assert!(!is_offline_error("сеть: timed out reading response"));
    assert!(!is_offline_error("gtx HTTP 429 (clients5.google.com)"));
    assert!(!is_offline_error("сеть: connection closed prematurely"));
}

#[test]
fn fetch_host_allowlist() {
    assert!(fetch_host_allowed("www.youtube.com"));
    assert!(fetch_host_allowed("youtube.com"));
    assert!(fetch_host_allowed("rr3---sn-x.googlevideo.com"));
    assert!(fetch_host_allowed("translate.googleapis.com"));
    assert!(fetch_host_allowed("clients5.google.com"));
    assert!(!fetch_host_allowed("evil-youtube.com"));
    assert!(!fetch_host_allowed("youtube.com.evil.io"));
    assert!(!fetch_host_allowed("example.com"));
}

#[test]
fn video_id_guard() {
    assert!(valid_video_id("iG9CE55wbtY"));
    assert!(valid_video_id("9bZkp7q19f0"));
    assert!(!valid_video_id(""));
    assert!(!valid_video_id("../watch"));
    assert!(!valid_video_id("с кириллицей"));
    assert!(!valid_video_id("waytoolongidentifierover20"));
}

/// Проверка URL cue-запроса: https + домен из allowlist (url::Url — общая
/// зависимость; сам запрос строит команда через agent().get).
// Потребители — мобильная сетевая часть (mod net) и тесты; на десктопе мёртв.
#[cfg_attr(desktop, allow(dead_code))]
pub fn check_fetch_url(raw: &str) -> Result<url::Url, String> {
    let parsed = url::Url::parse(raw).map_err(|e| format!("некорректный URL: {e}"))?;
    if parsed.scheme() != "https" {
        return Err(format!("только https, получено {}", parsed.scheme()));
    }
    let host = parsed.host_str().unwrap_or_default();
    if !fetch_host_allowed(host) {
        return Err(format!("хост недоступен в мобильной ветке: {host}"));
    }
    Ok(parsed)
}

/// URL дорожки с fmt=json3 (duopulse-125): baseUrl ANDROID-клиента подписан
/// с fmt=srv3, у автодорожек каждый &lt;p&gt; там — целое пословное окно
/// (куча слов одним cue); json3 + parse_json3_rolling показывает пословно
/// одной строкой (фикс duopulse-113). Подпись fmt не покрывает — тот же
/// приём, что fmt=vtt в duo_download_subtitle.
// Потребители — мобильная сетевая часть (mod net) и тесты; на десктопе мёртв.
#[cfg_attr(desktop, allow(dead_code))]
pub fn cue_url_json3(raw: &str) -> String {
    if raw.contains("fmt=") {
        url::Url::parse(raw)
            .ok()
            .and_then(|mut u| {
                let pairs: Vec<(String, String)> = u
                    .query_pairs()
                    .map(|(k, v)| {
                        (k.to_string(), if k == "fmt" { "json3".to_string() } else { v.to_string() })
                    })
                    .collect();
                u.query_pairs_mut().clear().extend_pairs(pairs);
                Some(u.to_string())
            })
            .unwrap_or_else(|| raw.to_string())
    } else if raw.contains('?') {
        format!("{raw}&fmt=json3")
    } else {
        format!("{raw}?fmt=json3")
    }
}

#[test]
fn cue_url_json3_rewrites_fmt() {
    // srv3 (реальный вид baseUrl ANDROID-клиента) → json3, подпись не тронута
    let base = "https://www.youtube.com/api/timedtext?v=Q&signature=S&lang=en&fmt=srv3";
    assert_eq!(
        cue_url_json3(base),
        "https://www.youtube.com/api/timedtext?v=Q&signature=S&lang=en&fmt=json3"
    );
    // без fmt — дописываем; с Query без fmt; совсем без запроса
    assert_eq!(cue_url_json3("https://x/y?lang=en"), "https://x/y?lang=en&fmt=json3");
    assert_eq!(cue_url_json3("https://x/y"), "https://x/y?fmt=json3");
    // битый URL — как есть (ниже команда уйдёт на исходный URL)
    assert_eq!(cue_url_json3("не url?fmt=srv3"), "не url?fmt=srv3");
}

#[test]
fn fetch_url_guard() {
    assert!(check_fetch_url("https://www.youtube.com/api/timedtext?v=abc&lang=en").is_ok());
    let https_err = check_fetch_url("http://www.youtube.com/api/timedtext").unwrap_err();
    assert!(https_err.contains("https"), "{https_err}");
    let host_err = check_fetch_url("https://example.com/x").unwrap_err();
    assert!(host_err.contains("example.com"), "{host_err}");
    assert!(check_fetch_url("не url").is_err());
}

// --- gtx-перевод: чистые части (везде, тесты на десктопе) -----------------------

/// Тело gtx dj=1 → (соединённый перевод, детект языка "src"; None — структура
/// не сошлась). Сестра parse_gtx_joined для перевода выделения (duopulse-103):
/// баблу нужен детект «en → ru»; пустой src — сервис не сказал.
pub fn parse_gtx_dj(body: &str) -> Option<(String, String)> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    let sentences = v.get("sentences")?.as_array()?;
    let mut out = String::new();
    for s in sentences {
        let trans = s.get("trans")?.as_str()?;
        out.push_str(trans);
    }
    let src = v
        .get("src")
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .to_string();
    Some((out, src))
}

/// Тело gtx dj=1 → соединённый перевод (None — структура не сошлась).
pub fn parse_gtx_joined(body: &str) -> Option<String> {
    parse_gtx_dj(body).map(|(joined, _)| joined)
}

/// Соединённый перевод → построчно; длины не совпали (Google смёржил/разбил
/// строки) — None, вызывающий уходит в построчный запрос.
pub fn split_joined(joined: &str, expected: usize) -> Option<Vec<String>> {
    if expected == 0 {
        return Some(Vec::new());
    }
    let lines: Vec<String> = joined.split('\n').map(str::to_string).collect();
    if lines.len() == expected {
        Some(lines)
    } else {
        None
    }
}

/// Ключ кэша пачки gtx (from/to/тексты через \u{1}).
// Потребители — мобильная сетевая часть (mod net) и тесты; на десктопе мёртв.
#[cfg_attr(desktop, allow(dead_code))]
pub fn gtx_cache_key(from: &str, to: &str, texts: &[String]) -> String {
    format!("{from}\u{1}{to}\u{1}{}", texts.join("\u{1}"))
}

/// Потолок перевода выделения, символов — паритет с десктопным пунктом меню
/// (translate/selection.rs MAX_SELECTION_CHARS): текст идёт в GET-query.
// Потребитель — check_selection ниже (мобильная net и тесты); на десктопе мёртв.
#[cfg_attr(desktop, allow(dead_code))]
pub const MAX_SELECTION_CHARS: usize = 1500;

/// Проверка запроса перевода выделения (duopulse-103): trim текста/цели,
/// лимит длины; (текст, цель) или ошибка строкой (фронтенд покажет в бабле).
// Потребители — мобильная сетевая часть (mod net) и тесты; на десктопе мёртв.
#[cfg_attr(desktop, allow(dead_code))]
pub fn check_selection(text: &str, target: &str) -> Result<(String, String), String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("выделение пустое".into());
    }
    if text.chars().count() > MAX_SELECTION_CHARS {
        return Err(format!(
            "фрагмент длиннее {MAX_SELECTION_CHARS} символов — сократите выделение"
        ));
    }
    let target = target.trim().to_ascii_lowercase();
    if target.is_empty() {
        return Err("язык перевода не задан".into());
    }
    Ok((text.to_string(), target))
}

#[test]
fn gtx_parse_maps_lines() {
    let body = r#"{"sentences":[{"trans":"Доброе утро.\n","orig":"Good morning.\n"},
                   {"trans":"Опять будильник.","orig":"Alarm again."}],"src":"en"}"#;
    let joined = parse_gtx_joined(body).expect("тело разбирается");
    assert_eq!(
        split_joined(&joined, 2).expect("длины сошлись"),
        ["Доброе утро.", "Опять будильник."]
    );
    assert!(split_joined(&joined, 3).is_none(), "чужая длина — фолбэк");
    assert!(parse_gtx_joined("<html>Sorry</html>").is_none());
    assert!(split_joined(&"", 0).map(|v| v.is_empty()).unwrap_or(false));
    assert_eq!(
        gtx_cache_key("en", "ru", &["a".into(), "b".into()]),
        "en\u{1}ru\u{1}a\u{1}b"
    );
    let (joined, src) = parse_gtx_dj(body).expect("dj-тело разбирается");
    assert_eq!(joined, "Доброе утро.\nОпять будильник.");
    assert_eq!(src, "en");
    // src нет/не строка — детект пуст, перевод на месте
    let no_src = r#"{"sentences":[{"trans":"Привет."}]}"#;
    assert_eq!(
        parse_gtx_dj(no_src).expect("разобралось"),
        ("Привет.".into(), "".into())
    );
    assert!(parse_gtx_dj("<html>Sorry</html>").is_none());
}

#[test]
fn selection_request_checks() {
    assert_eq!(
        check_selection("  Hello world  ", " RU ").unwrap(),
        ("Hello world".into(), "ru".into())
    );
    assert!(check_selection("   ", "ru").unwrap_err().contains("пустое"));
    assert!(check_selection("hi", " ").unwrap_err().contains("язык"));
    let long = "x".repeat(MAX_SELECTION_CHARS + 1);
    let err = check_selection(&long, "ru").unwrap_err();
    assert!(err.contains("сократите"), "{err}");
}

// --- duopulse-335: запасной клиент и выбор тела дорожки (чистые, тесты везде) --

/// Тело POST /youtubei/v1/player запасным клиентом (INNERTUBE_FALLBACK_CLIENT).
#[cfg_attr(desktop, allow(dead_code))]
pub fn fallback_request_body(video_id: &str, hl: Option<&str>) -> serde_json::Value {
    let mut client = serde_json::json!({
        "clientName": INNERTUBE_FALLBACK_CLIENT,
        "clientVersion": INNERTUBE_FALLBACK_CLIENT_VERSION,
        "deviceMake": "Apple",
        "deviceModel": "iPhone16,2",
        "osName": "iPhone",
        "osVersion": "18.1.0.22B83",
    });
    if let Some(h) = hl {
        client["hl"] = serde_json::json!(h);
    }
    serde_json::json!({
        "context": { "client": client },
        "videoId": video_id,
        "contentCheckOk": true,
        "racyCheckOk": true,
    })
}

/// В player-ответе есть дорожки субтитров (видео без них — не отказ клиента,
/// запасной переспрос ничего не добавит).
#[cfg_attr(desktop, allow(dead_code))]
pub fn has_caption_tracks(player: &serde_json::Value) -> bool {
    player
        .pointer("/captions/playerCaptionsTracklistRenderer/captionTracks")
        .and_then(|v| v.as_array())
        .map(|a| !a.is_empty())
        .unwrap_or(false)
}

/// Одна попытка GET тела дорожки: Ok(Ok((статус, тело))) | Ok(Err(код не-2xx))
/// | Err(транспорт).
#[cfg_attr(desktop, allow(dead_code))]
pub type FetchAttempt = Result<Result<(u16, String), u16>, String>;

/// Попытка успешна: 200 с непустым телом.
#[cfg_attr(desktop, allow(dead_code))]
pub fn attempt_good(a: &FetchAttempt) -> bool {
    matches!(a, Ok(Ok((200, body))) if !body.trim().is_empty())
}

/// Какую из двух попыток вернуть (duopulse-335): json3, пока у неё 200 с телом;
/// иначе исходный URL — если он удался ИЛИ json3 вовсе не 200 (как прежде,
/// наружу идёт статус исходного для ретрая фронтенда). 200 с ПУСТЫМ телом у
/// json3 при неудачном исходном остаётся (фронтенд покажет «дорожка без
/// реплик»): именно так timedtext отвечает на запрос без PO-токена — вторая
/// попытка здесь уже была, повторять то же бессмысленно.
#[cfg_attr(desktop, allow(dead_code))]
pub fn pick_cue_attempt(json3: FetchAttempt, raw: FetchAttempt) -> FetchAttempt {
    if attempt_good(&json3) {
        return json3;
    }
    if attempt_good(&raw) || !matches!(&json3, Ok(Ok((200, _)))) {
        raw
    } else {
        json3
    }
}

#[test]
fn cue_attempt_pick() {
    let ok = |body: &str| Ok(Ok((200u16, body.to_string())));
    let code = |c: u16| Ok(Err(c));
    let err = || Err("сеть".to_string());
    // json3 с телом — исходный URL не нужен
    let j3 = ok("[1]");
    assert!(matches!(pick_cue_attempt(j3.clone(), ok("[2]")), Ok(Ok((200, ref b))) if b == "[1]"));
    // 200 с пустым телом (нет PO-токена) — спасает исходный URL
    let picked = pick_cue_attempt(ok("  \n"), ok("<timedtext/>"));
    assert!(matches!(&picked, Ok(Ok((200, ref b))) if b == "<timedtext/>"));
    // обе пустые / исходный с отказом — остаётся 200-пустышка json3
    assert!(matches!(pick_cue_attempt(ok(""), code(403)), Ok(Ok((200, ref b))) if b.is_empty()));
    assert!(matches!(pick_cue_attempt(ok(""), err()), Ok(Ok((200, _)))));
    // не-200 у json3 — как прежде, наружу идёт исходный (его статус/ошибка)
    assert!(matches!(pick_cue_attempt(code(429), ok("x")), Ok(Ok((200, ref b))) if b == "x"));
    assert!(matches!(pick_cue_attempt(code(429), code(500)), Ok(Err(500))));
    assert!(matches!(pick_cue_attempt(err(), code(403)), Ok(Err(403))));
    assert!(matches!(pick_cue_attempt(err(), ok("y")), Ok(Ok((200, ref b))) if b == "y"));
    assert!(attempt_good(&ok("q")) && !attempt_good(&ok(" ")) && !attempt_good(&code(200)));
}

#[test]
fn fallback_client_body_and_caption_check() {
    let body = fallback_request_body("iG9CE55wbtY", Some("ru"));
    let client = &body["context"]["client"];
    assert_eq!(client["clientName"], INNERTUBE_FALLBACK_CLIENT);
    assert_eq!(client["clientVersion"], INNERTUBE_FALLBACK_CLIENT_VERSION);
    assert_eq!(client["hl"], "ru");
    assert_eq!(body["videoId"], "iG9CE55wbtY");
    assert_eq!(body["contentCheckOk"], true);
    assert_eq!(fallback_request_body("x", None)["context"]["client"]["hl"], serde_json::Value::Null);
    assert_ne!(INNERTUBE_FALLBACK_CLIENT, INNERTUBE_CLIENT);
    let with = serde_json::json!({ "captions": { "playerCaptionsTracklistRenderer": {
        "captionTracks": [{ "baseUrl": "https://www.youtube.com/api/timedtext?v=x" }] } } });
    let empty = serde_json::json!({ "captions": { "playerCaptionsTracklistRenderer": {
        "captionTracks": [], "translationLanguages": [{ "languageCode": "ru" }] } } });
    assert!(has_caption_tracks(&with));
    assert!(!has_caption_tracks(&empty));
    assert!(!has_caption_tracks(&serde_json::json!({ "videoDetails": {} })));
}

// --- мобильная сетевая часть (cfg(mobile)) -------------------------------------

#[cfg(any(target_os = "android", target_os = "ios"))]
pub(crate) mod net {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Mutex;
    use std::time::Instant;

    use tauri::State;

    use crate::subtitles::parse_auto;

    /// Обёртка DuoState для managed state: внутренние кэши под локами (команды
    /// приходят из разных вызовов фронтенда).
    #[derive(Default)]
    pub struct DuoManaged {
        pub player_cache: Mutex<HashMap<String, (Instant, serde_json::Value)>>,
        pub gtx_cache: Mutex<HashMap<String, Vec<String>>>,
    }

    /// Агент фетчей: через SOCKS5-порт роутера процесса (duopulse-170), если
    /// роутер поднят — тем же сетевым путём, что WebView (ProxyController) и
    /// десктопные фетчи (favicon/ASR): режим Direct/Wg решает роутер, при
    /// тоннеле эти запросы идут в нём (fail-closed), без роутера — напрямую.
    fn agent() -> ureq::Agent {
        let mut builder = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(10))
            .timeout(Duration::from_secs(20));
        if let Some(port) = crate::vpn::router::socks_port() {
            if let Ok(proxy) = ureq::Proxy::new(format!("socks5://127.0.0.1:{port}")) {
                builder = builder.proxy(proxy);
            }
        }
        builder.build()
    }

    /// Вызов GET c расшифровкой статусов: ureq отдаёт не-2xx как
    /// Err(Status) — тело ответа сохраняем (причина рейт-лимита видна в
    /// ошибке, «Sorry page» YouTube/gtx не глотается).
    fn get_status(agent: &ureq::Agent, url: &str) -> Result<(u16, String), String> {
        match agent
            .get(url)
            .set("User-Agent", USER_AGENT)
            .set("Accept-Language", "en-US,en")
            .call()
        {
            Ok(resp) => {
                let status = resp.status();
                resp.into_string()
                    .map(|body| (status, body))
                    .map_err(|e| format!("чтение тела: {e}"))
            }
            Err(ureq::Error::Status(code, resp)) => {
                let body = resp.into_string().unwrap_or_default();
                Err(format!(
                    "HTTP {code}: {}",
                    body.chars().take(160).collect::<String>()
                ))
            }
            Err(e) => Err(format!("сеть: {e}")),
        }
    }

    /// Один GET gtx (текст в query) → тело ответа 200. Хосты пробуем по
    /// порядку (GTX_HOSTS — рейт-лимиты рёбер независимые), на отказе каждого —
    /// пауза и повтор (до 2 попыток на хост, 6 с).
    fn gtx_fetch(
        agent: &ureq::Agent,
        from: &str,
        to: &str,
        joined: &str,
    ) -> Result<String, String> {
        let mut query = format!("client=gtx&dj=1&sl={from}&tl={to}&dt=t&q=");
        // q кодируем вручную: ureq-кодировщик не экранирует \n (0x0A) — сервер
        // принимает сырой символ в query, но экранированный вид надёжнее.
        for b in joined.bytes() {
            match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                    query.push(b as char)
                }
                b' ' => query.push_str("%20"),
                b'\n' => query.push_str("%0A"),
                _ => query.push_str(&format!("%{b:02X}")),
            }
        }
        let mut last_err = String::from("gtx недоступен");
        for host in GTX_HOSTS {
            let url = format!("https://{host}/translate_a/single?{query}");
            for attempt in 0..2 {
                if attempt > 0 {
                    std::thread::sleep(Duration::from_secs(6));
                }
                match get_status(agent, &url) {
                    Ok((200, body)) => return Ok(body),
                    Ok((status, _)) => {
                        last_err = format!("gtx HTTP {status} ({host})");
                    }
                    Err(e) => {
                        // duopulse-182: сети нет (airplane/DNS) — ретраи и
                        // перебор хостов бессмысленны, отказ сразу
                        if is_offline_error(&e) {
                            return Err(e);
                        }
                        last_err = e;
                    }
                }
            }
        }
        Err(last_err)
    }

    /// GET gtx для пачки текстов (соединённых \n) → соединённый перевод.
    fn gtx_get(agent: &ureq::Agent, from: &str, to: &str, joined: &str) -> Result<String, String> {
        let body = gtx_fetch(agent, from, to, joined)?;
        parse_gtx_joined(&body).ok_or_else(|| "gtx ответ не разобран".to_string())
    }

    /// Перевод пачки: кэш → пакетный GET → построчный фолбэк при несовпадении
    /// длин (Google смёржил короткие строки).
    fn translate_batch(
        agent: &ureq::Agent,
        state: &DuoManaged,
        texts: &[String],
        from: &str,
        to: &str,
    ) -> Result<Vec<String>, String> {
        let cache_key = gtx_cache_key(from, to, texts);
        if let Some(hit) = state
            .gtx_cache
            .lock()
            .expect("duo: лок не отравлен")
            .get(&cache_key)
        {
            return Ok(hit.clone());
        }
        let joined = texts.join("\n");
        let out = match gtx_get(agent, from, to, &joined).and_then(|j| {
            split_joined(&j, texts.len()).ok_or_else(|| "несовпадение строк".to_string())
        }) {
            Ok(lines) => lines,
            // duopulse-182: офлайн — построчный фолбэк лишь повторит те же
            // сетевые отказы на каждой строке, отказываем сразу
            Err(e) if is_offline_error(&e) => return Err(e),
            Err(_) => {
                // Фолбэк: построчно (пачка смёржилась или профильный сбой).
                let mut lines = Vec::with_capacity(texts.len());
                for t in texts {
                    let one = gtx_get(agent, from, to, t)?;
                    lines.push(one.trim().to_string());
                }
                lines
            }
        };
        let mut cache = state.gtx_cache.lock().expect("duo: лок не отравлен");
        if cache.len() >= GTX_CACHE_MAX {
            cache.clear(); // сеансовые объёмы малы; простое сбрасывание достаточно
        }
        cache.insert(cache_key, out.clone());
        Ok(out)
    }

    /// Player-ответ YouTube (innertube, ANDROID-клиент) по videoId — сырым
    /// JSON: разбор списка дорожек делает фронтенд (content-адаптер). Кэш 1 ч.
    /// hl (duopulse-186) — язык UI приложения: YouTube кладёт в
    /// defaultCaptionTrackIndex дорожку языка запроса, а при её отсутствии —
    /// контентный фолбэк (язык оригинала); фронтенд сравнивает индекс с этим
    /// же языком (п.4 originalLangsOf дуопульса-184).
    #[tauri::command]
    pub fn duo_yt_player(
        video_id: String,
        hl: Option<String>,
        state: State<'_, DuoManaged>,
    ) -> Result<serde_json::Value, String> {
        if !valid_video_id(&video_id) {
            return Err("некорректный videoId".into());
        }
        let hl = normalize_hl(hl.as_deref());
        match player_response(&video_id, &state, hl) {
            // duopulse-335: дорожек нет либо YouTube отказал ANDROID-клиенту
            // (бот-чек на «плохом» адресе случается лишь на части видео —
            // жалоба «на некоторых видео субтитры не подтягиваются») —
            // переспрашиваем запасным клиентом. Его отказ первого ответа НЕ
            // подменяет: «у видео нет субтитров» остаётся честным.
            Ok(v) if has_caption_tracks(&v) => Ok(v),
            first => match player_response_client(&video_id, &state, hl, true) {
                Ok(v2) if has_caption_tracks(&v2) => Ok(v2),
                _ => first,
            },
        }
    }

    /// Нормализация hl запроса: трим, пустое/с посторонними символами — None
    /// (дефолт сервера, прежнее поведение вызовов без hl).
    fn normalize_hl(hl: Option<&str>) -> Option<&str> {
        hl.map(str::trim)
            .filter(|h| !h.is_empty() && h.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
    }

    /// Player-ответ по videoId с кэшем (общее для субтитров duo_yt_player и
    /// загрузки музыки mobile_download: один innertube-запрос на видео).
    /// Ключ кэша включает hl: рекомендация defaultCaptionTrackIndex зависит
    /// от языка запроса (duopulse-186), ответы разных hl не смешиваем.
    pub(crate) fn player_response(
        video_id: &str,
        state: &DuoManaged,
        hl: Option<&str>,
    ) -> Result<serde_json::Value, String> {
        player_response_client(video_id, state, hl, false)
    }

    /// Тот же запрос выбранным клиентом: false — ANDROID (ключ кэша без
    /// суффикса, как у mobile_download), true — запасной IOS (duopulse-335,
    /// свой ключ: ответы разных клиентов не смешиваются).
    fn player_response_client(
        video_id: &str,
        state: &DuoManaged,
        hl: Option<&str>,
        fallback: bool,
    ) -> Result<serde_json::Value, String> {
        let hl = normalize_hl(hl);
        let cache_key = if fallback {
            format!("{video_id}|{}|{INNERTUBE_FALLBACK_CLIENT}", hl.unwrap_or(""))
        } else {
            format!("{video_id}|{}", hl.unwrap_or(""))
        };
        {
            let cache = state.player_cache.lock().expect("duo: лок не отравлен");
            if let Some((at, v)) = cache.get(&cache_key) {
                if at.elapsed() < PLAYER_TTL {
                    return Ok(v.clone());
                }
            }
        }
        let (body, ua) = if fallback {
            (fallback_request_body(video_id, hl), FALLBACK_USER_AGENT)
        } else {
            let mut client = serde_json::json!({ "clientName": INNERTUBE_CLIENT, "clientVersion": INNERTUBE_CLIENT_VERSION });
            if let Some(h) = hl {
                client["hl"] = serde_json::json!(h);
            }
            (
                serde_json::json!({
                    "context": { "client": client },
                    "videoId": video_id,
                    "contentCheckOk": true,
                    "racyCheckOk": true,
                }),
                USER_AGENT,
            )
        };
        let url = format!("https://www.youtube.com/youtubei/v1/player?key={INNERTUBE_KEY}");
        let resp = agent()
            .post(&url)
            .set("Content-Type", "application/json")
            .set("User-Agent", ua)
            .set("Accept-Language", "en-US,en")
            .send_string(&body.to_string())
            .map_err(|e| format!("innertube сеть: {e}"))?;
        if resp.status() != 200 {
            return Err(format!("innertube HTTP {}", resp.status()));
        }
        let value: serde_json::Value = resp
            .into_string()
            .map_err(|e| format!("innertube тело: {e}"))?
            .trim()
            .parse()
            .map_err(|e| format!("innertube JSON: {e}"))?;
        // Бот-блок/приватность — сразу честная ошибка (фронтенд покажет текст).
        if let Some(status) = value
            .pointer("/playabilityStatus/status")
            .and_then(|s| s.as_str())
        {
            if status != "OK" {
                let reason = value
                    .pointer("/playabilityStatus/reason")
                    .and_then(|r| r.as_str())
                    .unwrap_or("видео недоступно");
                return Err(format!("YouTube: {reason}"));
            }
        }
        let mut cache = state.player_cache.lock().expect("duo: лок не отравлен");
        if cache.len() >= PLAYER_CACHE_MAX {
            if let Some(oldest) = cache
                .iter()
                .min_by_key(|(_, (at, _))| *at)
                .map(|(k, _)| k.clone())
            {
                cache.remove(&oldest);
            }
        }
        cache.insert(cache_key, (Instant::now(), value.clone()));
        Ok(value)
    }

    /// Cue-тело по URL дорожки (baseUrl/tlang с фронтенда): https + allowlist,
    /// статус и parse_auto (единый парсер с десктопом). Не-200 — cue пусты,
    /// статус наружу (429 у tlang — фронтенд деградирует сообщением).
    #[tauri::command]
    pub fn duo_fetch_cues(url: String) -> Result<DuoCuesResult, String> {
        check_fetch_url(&url)?;
        let fetch = |get_url: &str| -> Result<Result<(u16, String), u16>, String> {
            match agent()
                .get(get_url)
                .set("User-Agent", USER_AGENT)
                .set("Accept-Language", "en-US,en")
                .call()
            {
                Ok(resp) => {
                    let status = resp.status();
                    resp.into_string()
                        .map(|body| Ok((status, body)))
                        .map_err(|e| format!("timedtext чтение: {e}"))
                }
                // ureq не-2xx — Err(Status): статус наружу для ретрая фронтенда
                Err(ureq::Error::Status(code, resp)) => {
                    let _ = resp.into_reader();
                    Ok(Err(code))
                }
                Err(e) => Err(format!("timedtext сеть: {e}")),
            }
        };
        // duopulse-125: сначала fmt=json3 (пословный показ автодорожек одной
        // строкой, parse_json3_rolling); не-200/сеть — фолбэк на исходный URL
        // (ручные дорожки и srv1/srv3 работают как раньше).
        // duopulse-335: 200 с ПУСТЫМ телом у json3 — тоже повод пробовать исходный
        // URL (pick_cue_attempt), а не только не-200/сеть; json3 с телом —
        // второго запроса нет.
        let json3 = fetch(&cue_url_json3(&url));
        let attempt = if attempt_good(&json3) {
            json3
        } else {
            pick_cue_attempt(json3, fetch(&url))
        };
        let (status, text) = match attempt {
            Ok(Ok(pair)) => pair,
            Ok(Err(code)) => {
                return Ok(DuoCuesResult {
                    status: code, // ретрай-статус фронтенда (429/5xx)
                    cues: Vec::new(),
                    warnings: Vec::new(),
                })
            }
            Err(e) => return Err(e),
        };
        if status != 200 {
            return Ok(DuoCuesResult {
                status,
                cues: Vec::new(),
                warnings: Vec::new(),
            });
        }
        if text.len() > BODY_MAX_BYTES {
            return Err("тело дорожки больше 4 МБ".into());
        }
        let parsed = parse_auto(&text);
        let cues = parsed
            .cues
            .into_iter()
            .map(|c| DuoCue {
                start_ms: c.start_ms,
                end_ms: c.end_ms,
                text: c.text,
            })
            .collect();
        let warnings = parsed
            .warnings
            .into_iter()
            .map(|w| format!("строка {}: {}", w.line, w.message))
            .collect();
        Ok(DuoCuesResult {
            status,
            cues,
            warnings,
        })
    }

    /// Перевод пачек cue-текстов Google gtx (без ключа; мобильная ветка — см.
    /// шапку). Пачку режет фронтенд (~1,5 КБ), кэш сеансовый в памяти.
    #[tauri::command]
    pub fn duo_translate_texts(
        texts: Vec<String>,
        from: String,
        to: String,
        state: State<'_, DuoManaged>,
    ) -> Result<Vec<String>, String> {
        if texts.is_empty() {
            return Ok(Vec::new());
        }
        if texts.len() > GTX_BATCH_MAX_LINES {
            return Err(format!("пачка больше {GTX_BATCH_MAX_LINES} строк"));
        }
        let agent = agent();
        let mut out: Vec<String> = Vec::with_capacity(texts.len());
        let mut rest = texts.as_slice();
        while !rest.is_empty() {
            let take = rest.len().min(24);
            let (chunk, tail) = rest.split_at(take);
            out.extend(translate_batch(&agent, &state, chunk, &from, &to)?);
            rest = tail;
        }
        Ok(out)
    }

    /// Результат duo_translate_selection (бабл показывает «en → ru»).
    #[derive(Debug, Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct DuoSelectionTranslation {
        pub translation: String,
        pub detected: String,
    }

    /// Перевод выделенного текста (карточка duopulse-103, источник —
    /// duopulse-116): мобильный вход в тот же gtx-конвейер, что
    /// duo_translate_texts; источник — опционально (нет — авто, детект
    /// языка наружу, паритет десктопного бабла). Кэш не нужен: разовые
    /// фрагменты, пачки субтитров кэшует duo_translate_texts.
    #[tauri::command]
    pub fn duo_translate_selection(
        text: String,
        target: String,
        source: Option<String>,
    ) -> Result<DuoSelectionTranslation, String> {
        let (text, target) = check_selection(&text, &target)?;
        let source = source
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("auto")
            .to_ascii_lowercase();
        let body = gtx_fetch(&agent(), &source, &target, &text)?;
        let (translation, detected) =
            parse_gtx_dj(&body).ok_or_else(|| "gtx ответ не разобран".to_string())?;
        Ok(DuoSelectionTranslation {
            translation,
            detected,
        })
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
pub use net::DuoManaged;

// Хендлер команд собирает lib.rs (generate_handler! резолвит скрытые
// элементы команд по ПУТИ — net открыт как pub(crate), рядом же регистрируется
// и mobile_updater этапа 3).

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn player_cache_evicts_oldest() {
        let mut cache: HashMap<String, (std::time::Instant, serde_json::Value)> = HashMap::new();
        for (i, key) in ["aaa", "bbb", "ccc"].iter().enumerate() {
            std::thread::sleep(Duration::from_millis(5));
            cache.insert(
                key.to_string(),
                (std::time::Instant::now(), serde_json::json!({"n": i})),
            );
        }
        // зеркало логики команды: при переполнении уходит самая старая запись
        let oldest = cache
            .iter()
            .min_by_key(|(_, (at, _))| *at)
            .map(|(k, _)| k.clone())
            .unwrap();
        assert_eq!(oldest, "aaa");
        cache.remove(&oldest);
        assert_eq!(cache.len(), 2);
    }
}

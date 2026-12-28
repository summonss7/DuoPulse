//! Блокировщик рекламы — задачи 2.1–2.2 (docs/04 §1.2, docs/02 §3 «adblock»).
//!
//! Обёртка adblock-rs (движок Brave, синтаксис EasyList/uBO): сетевая
//! фильтрация **до** загрузки ресурса — решение принимает COM-перехватчик
//! WebView2 WebResourceRequested (main.rs → [`AdblockService::should_block`]);
//! косметическая фильтрация (скрытие рекламных DOM-узлов) — задача 2.2:
//! инжектируемый скрипт content/cosmetic.js запрашивает селекторы скрытия для
//! документа ([`AdblockService::cosmetic_resources`],
//! [`AdblockService::cosmetic_generic_selectors`]) — main.rs отвечает
//! PostWebMessageAsString. Скриптлеты (`##+js(...)`, карточка duopulse-043):
//! движок собирает их в `injected_script`, content/cosmetic.js исполняет код
//! в мире страницы (<script>-элемент) — тот же тумблер/white-list, что и вся
//! косметика.
//!
//! Ресурсный набор скриптлетов (библиотека uBO-совместимых функций) — не
//! сетевой источник: родной uBO resources.txt апстрим удалил, поэтому набор
//! вкомпилирован в бинарник (scriptlets-resources.json, конвертер
//! scripts/build-adblock-resources.mjs из npm-пакета @adguard/scriptlets;
//! обновление набора = перегенерация + пересборка). Digest набора входит в
//! метки engine.json — смена набора перестраивает скомпилированный кэш.
//! `serialize_raw` ресурсы НЕ сериализует — `use_resources` вызывается и
//! после `Engine::from_rules`, и после `deserialize`.
//!
//! Мобильная ветка Android (карточка duopulse-144): тот же сервис компилирует
//! и тонкая либа (src/lib.rs) — COM-специфика осталась в бине main.rs, здесь
//! только движок/списки/настройки. Сетевые решения для shouldInterceptRequest
//! нативного web-оверлея берёт JNI-модуль src/mobile_adblock.rs
//! ([`AdblockService::should_block`] + [`guess_request_type`]), косметику
//! ([`AdblockService::cosmetic_injection_script`]) оверлей инжектирует
//! evaluateJavascript'ом; списки/кэш/тумблер — те же profile/filters и
//! settings.json мобильного профиля (filesDir/profile).
//!
//! Списки: EasyList + uBO filters (ads) + живой uBO quick-fixes (SSAI-ансамбль,
//! карточка 074; оффлайн-фолбэк — встроенный снапшот) + встроенные compat
//! (YouTube-исключения) и tubes (преролл pornhub/xhamster, карточка 140);
//! загрузка по HTTPS,
//! кэш текстов в `profile/filters/<имя>.txt` (docs/02 §8), скомпилированный
//! движок в `engine.bin` (deserialize — сотни мс против секунд парсинга),
//! метаданные (digest/дата/число правил) — `meta.json`. Фоновое обновление:
//! на старте отсутствующие/протухшие (сутки) списки, далее проверка раз в
//! час и по команде `adblock.update_lists`.
//!
//! Самообучение (карточка duopulse-314): преролл-детектор контент-бандла
//! (content/ad-learn.ts) распознаёт рекламу ПЕРЕД контентом — играющее
//! короткое видео + маркер «Реклама/Пропустить» — и докладывает хосты
//! WebMessage'ом «ad-learn» → [`AdblockService::learn_ad_hosts`]: Core
//! дописывает правила `||host^$domain=сайт` в `profile/filters/duopulse-
//! learned.txt` и подменяет крошечный learned-движок — новые рекламные хосты
//! режутся без пересборки списков и перезапуска, только на страницах сайта-
//! докладчика (duopulse-342: доклад пишет недоверенная страница — сайт Core
//! берёт из адреса самой вкладки и сверяет с полем сообщения, потолки
//! 25/сутки на сайт · 50 на сайт · 200 всего, очистка — adblock.clear_learned).
//! Гварды: свой сайт/eTLD+1
//! страницы, семья YouTube (SSAI-механика 089), хосты длинного контента
//! (негативный кэш детектора), белый список сайта.
//!
//! Перезапись тел ответов (`$replace`, карточка duopulse-050): движок
//! adblock-rs опцию не поддерживает — правила разбирает собственный парсер
//! из тех же текстов (подмножество `replace.rs`), решение отдаёт
//! [`AdblockService::replace_plan`], а самофетч/подмену ответа делает
//! COM-перехватчик (main.rs); счётчик переписанных — `replaced_total`.
//!
//! `DUOPULSE_ADBLOCK_LISTS="имя=путь-или-url;…"` — переопределение источников
//! (e2e-стенды: локальные файлы вместо сети); пустое значение — списков нет,
//! движок не строится. Источник-путь читается с диска, http(s) — качается.
//!
//! Настройки — ключ "adblock" в settings.json (как прокси — свой ключ):
//! `{ enabled, site_exceptions[] }`. Блокировщик включён по умолчанию —
//! это ценность продукта (docs/04 §1.2 «Меньше грузить»), а white-list
//! per-site гарантирует, что «сломанный» сайт лечится одним тумблером.
//!
//! События (docs/05 §2): `adblock:blocked_count` (батчинг: фон-нить сливает
//! накопленный дельта-счётчик раз в 400 мс — без шторма IPC на тяжёлых
//! страницах), `adblock:site_exception_changed`.

pub(crate) mod replace;

use std::collections::BTreeSet;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use adblock::lists::ParseOptions;
use adblock::request::Request;
use adblock::resources::Resource;
use adblock::Engine;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

// События UI (счётчик блокировок, белые списки) — десктопный bridge. Типы
// результата AdblockStatusResult/AdblockListInfo — общие: объявлены в этом
// модуле ниже (мобильная либа duopulse-144 компилирует его без bridge, а
// bridge десктопа их перепродаёт).
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use crate::bridge::{
    emit, AdblockBlockedCount, AdblockBlockedCountEvent, AdblockSiteException,
    AdblockSiteExceptionChangedEvent,
};

/// Сутки: обновлять список, если кэш старше (docs/04: «кэш, фоновое
/// обновление»; uBO/EasyList обновляются ежедневно-ежечасно).
const STALE_AFTER_MS: i64 = 24 * 60 * 60 * 1000;
/// Период фоновых проверок протухлости.
const CHECK_PERIOD: Duration = Duration::from_secs(60 * 60);
/// Период слива счётчика блокировок в UI (десктоп: события adblock:blocked_count).
#[cfg(not(any(target_os = "android", target_os = "ios")))]
const FLUSH_PERIOD: Duration = Duration::from_millis(400);
/// Таймаут загрузки списка и потолок размера ответа (EasyList ~4 МБ).
const FETCH_TIMEOUT: Duration = Duration::from_secs(30);
const FETCH_MAX_BYTES: usize = 32 * 1024 * 1024;

/// Списки по умолчанию (docs/04 §1.2): EasyList + uBO. Проверенные базовые
/// списки без агрессивных экспериментальных (docs/04 §4 — «не ломать сайты»).
/// uBO «uBlock filters – Ads» живёт в uAssets как filters.txt (проверять
/// при обновлении: прежний ads.txt удалён апстримом и отдавал 404).
const DEFAULT_LISTS: [(&str, &str); 2] = [
    // Источник — официальный дистрибьютор eyeo/ABP (Akamai), а не easylist.to
    // (Cloudflare): на Android rustls-клиент списков падал по easylist.to
    // «cannot decrypt peer's message» (GitHub/Akamai — ок, duopulse-144;
    // содержимое — тот же канонический EasyList).
    ("easylist", "https://easylist-downloads.adblockplus.org/easylist.txt"),
    (
        "ublock-ads",
        "https://ublockorigin.github.io/uAssets/filters/filters.txt",
    ),
];

/// Ресурсный набор скриптлетов uBO (карточка duopulse-043): генерируется
/// scripts/build-adblock-resources.mjs из @adguard/scriptlets в формат
/// `Vec<Resource>` adblock-rs (serde). Формат function-style: движок сам
/// генерирует вызов `Имя("arg1","arg2")` и оборачивает его в try/catch.
const SCRIPTLETS_JSON: &str = include_str!("scriptlets-resources.json");

/// Встроенный список совместимости (карточка duopulse-044, P-08): точечные
/// `#@#+js`-исключения adSlots-правил uBO на YouTube (ломают SABR/SSAI-хендшейк
/// — SABR-stall первого кадра) + свой json-prune без adSlots. Подключается
/// третьим источником к DEFAULT_LISTS (см. `COMPAT_LIST_DEF`); env-переопределение
/// `DUOPULSE_ADBLOCK_LISTS` (e2e-стенды) его НЕ подхватывает — точечные прогоны
/// живут на своих списках.
const COMPAT_RULES: &str = include_str!("compat.txt");
/// Источник-маркер встроенного списка: текст не качается, а берётся из
/// вкомпилированного текста (обновление — пересборкой бинарника).
const COMPAT_SOURCE: &str = "builtin:";

/// Встроенный список туб-сайтов (карточка duopulse-140): преролл-реклама и
/// попандеры pornhub/xhamster (обе платформы DuoPulse — движок общий).
/// Общие списки (EasyList/uBO) режут баннерную сеть, но преролл у этих сайтов
/// живёт на собственных/приклеенных к плееру интеграциях и часто уходит мимо;
/// здесь точечные сетевые правила и скриптлеты по фактам стенда
/// e2e/adblock/tube-ads-probe.mjs. Обновление — пересборкой бинарника
/// (тот же механизм, что compat).
const TUBES_RULES: &str = include_str!("tubes.txt");

/// Встроенный список кинотеатров (карточка duopulse-188): попандеры и
/// VAST-прероллы плееров uakinogo/kinogo (hdvb/cinemar.cc), уходящие мимо
/// EasyList/uBO на одноразовых хостах. Правила — по фактам живого стенда
/// e2e/adblock/sites-ads-probe.mjs (журнал 188); обновление — пересборкой
/// бинарника (тот же механизм, что compat/tubes).
const SITES_RULES: &str = include_str!("sites.txt");

/// Встроенный снапшот uBO quick-fixes (карточки 069/072/074): оффлайн-фолбэк
/// живого источника `QUICKFIX_URL` — первый запуск без сети/кэша работает на
/// нём, дальше список качается и обновляется как EasyList. Обновление
/// снапшота — пересборкой (замена текста в quickfix.txt).
const QUICKFIX_RULES: &str = include_str!("quickfix.txt");
/// Живой список uBO quick-fixes (карточка 074): против SSAI-преролла YouTube
/// работает только весь текущий ансамбль uBO (rpnt serverContract + правила
/// аттестации + перезапись fetch/xhr-ответов), а список меняется почти
/// ежедневно — замороженный снапшот 072 протухал за сутки. Качается и
/// обновляется (сутки/час) тем же механизмом, что EasyList; trusted — тот же
/// уровень доверия, который даёт списку сам uBO.
const QUICKFIX_URL: &str = "https://ublockorigin.github.io/uAssets/filters/quick-fixes.txt";

/// Разобранный набор (один раз на процесс; ошибка формата — печатаем и
/// работаем без скриптлетов, как до карточки 043).
fn scriptlet_resources() -> &'static [Resource] {
    static RES: std::sync::OnceLock<Vec<Resource>> = std::sync::OnceLock::new();
    RES.get_or_init(|| match serde_json::from_str(SCRIPTLETS_JSON) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("adblock: ресурсный набор скриптлетов не разобран: {e}");
            vec![]
        }
    })
}

// ---------------------------------------------------------------------------
// Источники списков
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
struct ListDef {
    name: String,
    /// http(s)-адрес или путь к локальному файлу.
    source: String,
    /// Списку доверяют trusted-скриптлеты (`trusted-*`, карточки 050/061):
    /// uBO-кураторский список и наш встроенный compat — тот же уровень
    /// доверия, что даёт им сам uBO; EasyList и env-списки (e2e) — нет.
    trusted: bool,
}

/// Право на trusted-скриптлеты ВКЛЮЧЕНО решением автора 29.10.2026 (карточка
/// 061, вопрос duopulse_061_choice_20261029): живые trusted-replace-xhr-
/// response uBO убирают SSAI-рекламу в части свежих сессий (замер 050: 2/3,
/// P-07 19% ≤ 60%), плата — обёртки fetch/XHR на youtube-документах (~+8%
/// к P-08, замер 050); откат — убрать имя из списка ниже. До 29.10 доверие
/// было выключено экспериментом 050 (решение А автора от 22.10).
/// duopulse-quickfix (карточка 074) — живой кураторский список uBO
/// quick-fixes: тот же уровень доверия, который даёт ему сам uBO.
fn trusted_list(name: &str) -> bool {
    matches!(
        name,
        "ublock-ads" | "duopulse-compat" | "duopulse-quickfix" | "duopulse-tubes"
            | "duopulse-sites"
    )
}

/// Текст встроенного списка по имени (compat — карточка 044, tubes — 140):
/// источник-маркер `builtin:` один на всех, текст — свой.
fn builtin_text(name: &str) -> Option<&'static str> {
    match name {
        "duopulse-compat" => Some(COMPAT_RULES),
        "duopulse-tubes" => Some(TUBES_RULES),
        "duopulse-sites" => Some(SITES_RULES),
        _ => None,
    }
}

/// Реестр источников: DUOPULSE_ADBLOCK_LISTS (e2e) или DEFAULT_LISTS +
/// встроенный compat-список. Пустая переменная/только пробелы — списков нет
/// (Some(vec![])).
fn list_defs() -> Vec<ListDef> {
    let Some(spec) = std::env::var("DUOPULSE_ADBLOCK_LISTS").ok() else {
        let mut defs: Vec<ListDef> = DEFAULT_LISTS
            .iter()
            .map(|(n, s)| ListDef {
                name: (*n).into(),
                source: (*s).into(),
                trusted: trusted_list(n),
            })
            .collect();
        defs.push(ListDef {
            name: "duopulse-compat".into(),
            source: COMPAT_SOURCE.into(),
            trusted: trusted_list("duopulse-compat"),
        });
        // Карточка 140: преролл-реклама туб-сайтов — свой встроенный список
        // (те же механизмы кэша/меток, что compat).
        defs.push(ListDef {
            name: "duopulse-tubes".into(),
            source: COMPAT_SOURCE.into(),
            trusted: trusted_list("duopulse-tubes"),
        });
        // Карточка 188: реклама кинотеатров uakinogo/kinogo — свой
        // встроенный список (те же механизмы кэша/меток, что compat/tubes).
        defs.push(ListDef {
            name: "duopulse-sites".into(),
            source: COMPAT_SOURCE.into(),
            trusted: trusted_list("duopulse-sites"),
        });
        // Карточка 074: живой список uBO quick-fixes (URL, качается как
        // EasyList; оффлайн-фолбэк — встроенный снапшот) — trusted-источник,
        // как compat.
        defs.push(ListDef {
            name: "duopulse-quickfix".into(),
            source: QUICKFIX_URL.into(),
            trusted: trusted_list("duopulse-quickfix"),
        });
        return defs;
    };
    if spec.trim().is_empty() {
        return vec![];
    }
    spec.split(';')
        .filter_map(|entry| {
            let entry = entry.trim();
            let (name, source) = entry.split_once('=')?;
            let (name, source) = (name.trim(), source.trim());
            if name.is_empty() || source.is_empty() {
                return None;
            }
            Some(ListDef {
                name: name.into(),
                source: source.into(),
                trusted: false,
            })
        })
        .collect()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct ListMetaEntry {
    /// SipHash текста списка: совокупность меток валидности engine.bin.
    digest: u64,
    rules: u32,
    /// Успешная загрузка/чтение, unix-ms (0 — неизвестно).
    updated_at: i64,
}

/// meta.json: метки кэша по имени списка.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct ListsMeta {
    lists: std::collections::BTreeMap<String, ListMetaEntry>,
}

// ---------------------------------------------------------------------------
// Типы контракта adblock.status (общие: десктоп-bridge перепродаёт их для
// generate_handler и contract.json, мобильная либа duopulse-144 сериализует
// в JSON для команды mobile_adblock_status)
// ---------------------------------------------------------------------------

/// adblock.status (и результат set_enabled/update_lists): снапшот состояния
/// блокировщика для меню и e2e.
#[derive(Debug, Clone, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AdblockStatusResult {
    /// Глобальный тумблер.
    pub enabled: bool,
    /// Движок построен (списки загружены/из кэша) — фильтрация активна.
    pub ready: bool,
    /// Заблокировано запросов за сеанс.
    pub blocked_total: u64,
    /// Всех http(s)-запросов через перехватчик (диагностика P-07).
    pub seen_total: u64,
    /// Загружено $replace-правил перезаписи ответов (карточка duopulse-050;
    /// живые правила uBO движок adblock-rs игнорирует — парсит их наш слой).
    pub replace_rules: u32,
    /// Ответов, чьи тела реально переписаны ($replace), за сеанс.
    pub replaced_total: u64,
    pub lists: Vec<AdblockListInfo>,
    /// Выученные правила самообучения (duopulse-342): хост, сайт, на
    /// страницах которого он режется, и дата; пусто — ничего не выучено.
    pub learned: Vec<AdblockLearnedInfo>,
    /// Сайты-исключения (хосты).
    pub site_exceptions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AdblockListInfo {
    pub name: String,
    /// http(s)-адрес или путь файла-источника.
    pub source: String,
    /// Число правил в последней загруженной версии.
    pub rules: u32,
    /// Успешная загрузка, unix-ms (0 — списка ещё не было).
    pub updated_at: i64,
    /// Последняя ошибка загрузки (None — ошибок нет).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Выученное правило самообучения (duopulse-342): хост режется только на
/// страницах сайта-источника (`||host^$domain=site`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AdblockLearnedInfo {
    /// Хост, который блокируется.
    pub host: String,
    /// Сайт-источник (eTLD+1 страницы, доложившей преролл): правило
    /// действует только на страницах этого сайта.
    pub site: String,
    /// Дата выучивания (YYYY-MM-DD, UTC) — потолок «N новых за сутки».
    pub date: String,
}

// ---------------------------------------------------------------------------
// Настройки (settings.json, ключ "adblock")
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Persisted {
    enabled: bool,
    site_exceptions: Vec<String>,
}

impl Default for Persisted {
    fn default() -> Self {
        Self {
            enabled: true,
            site_exceptions: vec![],
        }
    }
}

fn load_persisted(dir: &std::path::Path) -> Persisted {
    let path = dir.join("settings.json");
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Persisted::default();
    };
    serde_json::from_str::<serde_json::Value>(&raw)
        .ok()
        .and_then(|root| root.get("adblock").cloned())
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default()
}

/// Пишет ключ "adblock" в settings.json, сохраняя прочие ключи (паттерн
/// proxy::save_config, включая .bak).
fn save_persisted(dir: &std::path::Path, cfg: &Persisted) -> Result<(), String> {
    let path = dir.join("settings.json");
    let mut root: serde_json::Value = std::fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    root["adblock"] = serde_json::to_value(cfg).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(dir).map_err(|e| format!("создать {dir:?}: {e}"))?;
    if path.exists() {
        let _ = std::fs::copy(&path, dir.join("settings.json.bak"));
    }
    let json = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    std::fs::write(&path, json).map_err(|e| format!("записать {path:?}: {e}"))
}

// ---------------------------------------------------------------------------
// Сервис
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct ListState {
    name: String,
    source: String,
    rules: u32,
    /// Успешная загрузка/чтение, unix-ms; 0 — списка ещё не было.
    updated_at: i64,
    /// Последняя ошибка загрузки (пустая строка — нет).
    error: String,
}

struct Inner {
    enabled: bool,
    site_exceptions: BTreeSet<String>,
    /// Нетрастед-списки (EasyList и env-источники e2e): живёт в скомпилированном
    /// кэше `engine.bin` (deserialize — сотни мс против секунд парсинга).
    engine: Option<Arc<Engine>>,
    /// Trusted-списки (uBO-кураторские + compat): ВСЕГДА пересобирается из
    /// текстов, никогда не сериализуется. Причина — баг adblock-rs 0.9.8
    /// (карточка duopulse-080): `serialize_raw` выбрасывает PermissionMask
    /// скриптлет-правил (data_format/v0.rs: `for (f, _mask) in bin`), а
    /// `deserialize` восстанавливает её пустой — любой движок из engine.bin
    /// теряет ВСЕ trusted-скриптлеты (rpnt serverContract, аттестация
    /// trusted-edit-inbound-object, trusted-rpfr — ансамбль против SSAI
    /// YouTube), оставались только нетрастед (json-prune…) и сетевые правила,
    /// и серверный преролл (USDAI) проигрывался в каждой сессии после первой.
    trusted_engine: Option<Arc<Engine>>,
    lists: Vec<ListState>,
    blocked_total: u64,
    /// Все http(s)-запросы через перехватчик (диагностика P-07: «до/после»).
    seen_total: u64,
    /// Неслитый в UI прирост блокировок (adblock:blocked_count).
    pending_delta: u64,
    /// $replace-правила из сырых текстов списков (движок их отбрасывает —
    /// UnrecognisedOption; карточка duopulse-050), включая @@-исключения.
    replace_rules: Vec<replace::ReplaceRule>,
    /// Ответов, чьи тела реально переписаны ($replace, диагностика).
    replaced_total: u64,
    /// Кэш ответов раннего канала по URL (карточка 044): холодный расчёт
    /// `url_cosmetic_resources` 0,2–0,9 с — дедупликация в-flight расчётов
    /// (разогрев с NavigationStarting и запрос document-start делят один).
    early_cache: std::collections::HashMap<String, Arc<EarlySlot>>,
    /// Префильтр фреймовых скриптлетов (duopulse-190): хосты, у которых в
    /// текстах списков есть хоть какие-то host-специфичные правила
    /// (сеть `||host`, косметика `host##…`) или entity-шаблоны `host.*`.
    frame_hosts: std::collections::HashSet<String>,
    /// Кэш фреймовых скриптов по хостнейму (duopulse-190): результат
    /// `url_cosmetic_resources` — функция хоста (не полного URL), а рекламные
    /// фреймы плодят уникальные URL. `None` — «у хоста ничего» (мемо
    /// отрицательного ответа префильтра/расчёта).
    frame_cache: std::collections::HashMap<String, Option<Arc<String>>>,
    /// Хосты с идущим фоновым расчётом фреймового скрипта (дедупликация
    /// шторма: повторный DCL фрейма того же хоста не плодит нити).
    frame_computing: std::collections::HashSet<String>,
    /// Запрошено принудительное обновление (adblock.update_lists force).
    force_update: bool,
    /// Самообучающийся движок (duopulse-314): сетевые правила `||host^`,
    /// выученные преролл-детектором контент-бандла (WebMessage «ad-learn» →
    /// [`AdblockService::learn_ad_hosts`]). Отдельный крошечный движок из
    /// `profile/filters/duopulse-learned.txt` — дописывается в рантайме без
    /// пересборки EasyList-движка; никогда не сериализуется в engine.bin
    /// (digest'ы кэша не смешиваем) и не зависит от выкачки списков.
    learned_engine: Option<Arc<Engine>>,
    /// Число выученных правил (статус — псевдо-список «duopulse-learned»).
    learned: Vec<AdblockLearnedInfo>,
    /// Последняя допись learned-правил (unix-ms; статус).
    learned_at: i64,
    /// Негативный кэш контента (duopulse-314): хосты, замеченные источниками
    /// ДЛИННОГО видео (>5 мин), — детектор шлёт их с каждым докладом. Учить
    /// их рекламными нельзя: маркер «Реклама» в DOM переживает конец
    /// преролла, а длительность — единственная защита от ложного заучивания
    /// CDN основного видео. Ключ — сайт-источник (duopulse-342): «контент»
    /// чужой страницы не гасит выучивание прероллов на других сайтах.
    content_hosts: std::collections::HashMap<String, std::collections::HashSet<String>>,
}

/// Состояние Core для `adblock.*` (docs/05 §2); регистрируется через
/// `app.manage(Arc<AdblockService>)`. Нити обновления/слива запускает `start`
/// из setup — им нужен AppHandle для событий.
pub struct AdblockService {
    inner: Mutex<Inner>,
    /// Будильник нити обновления (update_lists force).
    wake: Condvar,
    profile_dir: std::path::PathBuf,
}

impl AdblockService {
    pub fn new(profile_dir: &std::path::Path) -> Self {
        let persisted = load_persisted(profile_dir);
        let lists = list_defs()
            .into_iter()
            .map(|d| ListState {
                name: d.name,
                source: d.source,
                rules: 0,
                updated_at: 0,
                error: String::new(),
            })
            .collect();
        let svc = Self {
            inner: Mutex::new(Inner {
                enabled: persisted.enabled,
                site_exceptions: persisted.site_exceptions.into_iter().collect(),
                engine: None,
                trusted_engine: None,
                lists,
                blocked_total: 0,
                seen_total: 0,
                pending_delta: 0,
                replace_rules: Vec::new(),
                replaced_total: 0,
                early_cache: std::collections::HashMap::new(),
                frame_hosts: std::collections::HashSet::new(),
                frame_cache: std::collections::HashMap::new(),
                frame_computing: std::collections::HashSet::new(),
                force_update: false,
                learned_engine: None,
                learned: Vec::new(),
                learned_at: 0,
                content_hosts: std::collections::HashMap::new(),
            }),
            wake: Condvar::new(),
            profile_dir: profile_dir.to_path_buf(),
        };
        // duopulse-314: выученные правила переживают перезапуск — файл в
        // профиле, движок крошечный, собираем на старте до всякой сети.
        svc.load_learned();
        svc
    }

    /// Фоновые нити десктопа: обновление списков + слив счётчика блокировок
    /// в события UI. Вызывается один раз из setup бина.
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    pub fn start(self: &Arc<Self>, app: &AppHandle) {
        let updater = Arc::clone(self);
        std::thread::spawn(move || updater.updater_loop());
        let flusher = Arc::clone(self);
        let app = app.clone();
        std::thread::spawn(move || flusher.flusher_loop(&app));
    }

    /// Фоновая нить мобильной ветки (duopulse-144): только обновление списков
    /// (слушателей событий adblock:* у мобильного UI нет — счётчик блокировок
    /// пишет в logcat Kotlin-сторона оверлея, статус доступен командой).
    #[cfg(any(target_os = "android", target_os = "ios"))]
    pub fn start_mobile(self: &Arc<Self>) {
        let updater = Arc::clone(self);
        std::thread::spawn(move || updater.updater_loop());
    }

    /// Решение для COM-перехватчика WebView2: блокировать ли запрос.
    /// Вызывается на каждом http(s)-запросе каждой вкладки — только быстрые
    /// операции: короткий лок, клон Arc<Engine>, проверка движка без лока.
    ///
    /// `tab_url` — текущий URL вкладки (запасной источник запроса), `referer`
    /// — заголовок Referer (источник для подресурсов), `request_type` —
    /// строка типа из ResourceContext («document», «script», …).
    pub fn should_block(
        &self,
        tab_url: Option<&str>,
        uri: &str,
        request_type: &str,
        referer: Option<&str>,
    ) -> bool {
        let mut guard = self.inner.lock().expect("adblock: лок не отравлен");
        guard.seen_total += 1;
        if !guard.enabled {
            return false;
        }
        let engine = guard.engine.clone();
        let trusted_engine = guard.trusted_engine.clone();
        let learned_engine = guard.learned_engine.clone();
        if engine.is_none() && trusted_engine.is_none() && learned_engine.is_none() {
            return false;
        }
        // duopulse-200: видео-медию googlevideo НЕ блокируем никогда —
        // кросс-движковое исключение выше любых списков. SSAI-преролл YouTube
        // несёт медиа с «неправдоподобным expire» (год 2136), и правила под
        // него есть в uBO quick-fixes (живой trusted-текст) и в нашем compat
        // (ветка 080): 403 на ад-медию оставляет плеер без данных — 24 с
        // экспоненциальных ретраев, затем ad-showing без потока, который
        // нечем «прожигать» (механизм 089 ждёт медиа), лестница перезагрузок
        // — контент на 80-й секунде (замер стенда карточки: Edge/без списков
        // — 6,5 с). Преролл убирает прожиг 089 (playbackRate 16 + затемнение),
        // ему медиа нужна; блокировка медиа ломает собственный механизм.
        // @@-исключение в main-движке здесь не помогает: trusted-движок
        // матчится отдельно и перекрывается только на уровне кода.
        if is_youtube_media(uri) {
            return false;
        }
        // Источник запроса: для навигации — сама цель (семантика $document),
        // для подресурсов — Referer, при его отсутствии — URL вкладки.
        let source = if request_type == "document" {
            uri
        } else {
            referer
                .filter(|r| r.starts_with("http://") || r.starts_with("https://"))
                .or(tab_url)
                .unwrap_or(uri)
        };
        if source_host_exempted(&guard.site_exceptions, source) {
            return false;
        }
        drop(guard);

        let Ok(request) = Request::new(uri, source, request_type) else {
            return false; // неразбираемый запрос — не блокируем
        };
        // Двухдвижковая схема (карточка 080): основной кэш + trusted-движок из
        // текстов; сетевые правила trusted-списков (uBO quick-fixes: SSAI-медиа
        // googlevideo с неправдоподобным expire и пр.) живут здесь. Плюс
        // learned-движок самообучения (duopulse-314) — выученные преролл-хосты
        // действуют и когда основных списков нет вовсе (e2e-режим без списков).
        let blocked = engine
            .as_ref()
            .is_some_and(|e| e.check_network_request(&request).matched)
            || trusted_engine
                .as_ref()
                .is_some_and(|e| e.check_network_request(&request).matched)
            || learned_engine
                .as_ref()
                .is_some_and(|e| e.check_network_request(&request).matched);
        if blocked {
            let mut guard = self.inner.lock().expect("adblock: лок не отравлен");
            guard.blocked_total += 1;
            guard.pending_delta += 1;
        }
        blocked
    }

    /// План перезаписи тела ответа ($replace, карточка duopulse-050): ops для
    /// URL, если живое правило совпало и не погашено @@-исключением. Вызов —
    /// из COM-перехватчика ПОСЛЕ should_block=false; тумблер/сайт-исключения
    /// действуют так же, как на блокировки. None — переписывать нечего.
    // Возвращаемый ReplaceOp — pub(crate)-деталь модуля replace. Реальный
    // потребитель — десктопный бин (main.rs компилирует adblock сам, линт
    // в бинах не срабатывает); на мобильной либе метод наружу не зовётся —
    // несоответствие видимости pub/pub(crate) погашено явно (duopulse-240).
    #[cfg_attr(mobile, allow(private_interfaces))]
    pub fn replace_plan(
        &self,
        tab_url: Option<&str>,
        uri: &str,
        request_type: &str,
        referer: Option<&str>,
    ) -> Option<Vec<replace::ReplaceOp>> {
        let guard = self.inner.lock().expect("adblock: лок не отравлен");
        if !guard.enabled || guard.replace_rules.is_empty() {
            return None;
        }
        // Источник запроса — та же логика, что в should_block (document —
        // сама цель, подресурсы — Referer/URL вкладки)
        let source = if request_type == "document" {
            uri
        } else {
            referer
                .filter(|r| r.starts_with("http://") || r.starts_with("https://"))
                .or(tab_url)
                .unwrap_or(uri)
        };
        if source_host_exempted(&guard.site_exceptions, source) {
            return None;
        }
        let source_host = replace::host_of(source);
        if guard
            .replace_rules
            .iter()
            .any(|r| r.exception && r.matches(uri, request_type, source_host.as_deref()))
        {
            return None;
        }
        let ops: Vec<replace::ReplaceOp> = guard
            .replace_rules
            .iter()
            .filter(|r| !r.exception && r.matches(uri, request_type, source_host.as_deref()))
            .flat_map(|r| r.ops.iter().cloned())
            .collect();
        if ops.is_empty() {
            None
        } else {
            Some(ops)
        }
    }

    /// Отметить успешную перезапись тела ответа (счётчик диагностики,
    /// adblock.status.replacedTotal).
    pub fn note_replaced(&self) {
        let mut guard = self.inner.lock().expect("adblock: лок не отравлен");
        guard.replaced_total += 1;
    }

    /// Путь файла выученных правил: `profile/filters/duopulse-learned.txt`
    /// (duopulse-314). Живёт в общем каталоге кэшей списков, но управляется
    /// только рантаймом — updater его не трогает.
    fn learned_path(&self) -> std::path::PathBuf {
        self.profile_dir
            .join("filters")
            .join("duopulse-learned.txt")
    }

    /// Загрузка выученных правил с диска (старт; файл мог дописаться
    /// прошлой сессией). Ошибки чтения = «ещё не учили» — не ошибка. Файл
    /// прежних версий (глобальные `||host^` до duopulse-342) читается с
    /// областью из комментария «! дата преролл на сайт»; правило без
    /// комментария не загружается. В новом формате файл переписывается при
    /// первой дописи.
    fn load_learned(&self) {
        let text = std::fs::read_to_string(self.learned_path()).unwrap_or_default();
        let learned = parse_learned_text(&text);
        let engine = Self::learned_engine(&learned);
        let at = std::fs::metadata(self.learned_path())
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let mut guard = self.inner.lock().expect("adblock: лок не отравлен");
        guard.learned = learned;
        guard.learned_engine = engine;
        guard.learned_at = at;
    }

    /// Крошечный движок только из выученных правил `||host^$domain=site`:
    /// прав у него нет — ресурсы скриптлетов подключаем на общих основаниях
    /// (безопасно и дёшево, такие правила их не используют).
    fn learned_engine(learned: &[AdblockLearnedInfo]) -> Option<Arc<Engine>> {
        if learned.is_empty() {
            return None;
        }
        let rules: Vec<String> = learned.iter().map(learned_rule_text).collect();
        let mut set = adblock::lists::FilterSet::new(false);
        set.add_filters(rules.iter().map(String::as_str), ParseOptions::default());
        let mut engine = Engine::from_filter_set(set, true);
        engine.use_resources(scriptlet_resources().iter().cloned());
        Some(Arc::new(engine))
    }

    /// duopulse-342: доклад из недоверенной страницы. `tab_url` — адрес
    /// вкладки по данным Core; сайт доклада (`page`) обязан с ним совпасть,
    /// иначе доклад отброшен целиком (вместе с «контентом»): init-скрипты
    /// исполняются в главном мире страницы, и любой её скрипт может
    /// прислать «ad-learn» от имени другого сайта. Совпавший сайт — область
    /// выученных правил (`$domain=`): страница способна сломать только себя.
    pub fn learn_ad_hosts_report(
        &self,
        report_page: Option<&str>,
        tab_url: Option<&str>,
        media: &[String],
        vast: &[String],
        content: &[String],
    ) -> u32 {
        let (Some(report), Some(tab)) = (report_page, tab_url) else {
            return 0;
        };
        match (site_host_of(report), site_host_of(tab)) {
            (Some(site), Some(tab_site)) if site == tab_site => {
                self.learn_ad_hosts(tab, media, vast, content)
            }
            _ => {
                eprintln!("[adblock-learn] доклад от имени «{report}» при вкладке «{tab}» отброшен");
                0
            }
        }
    }

    /// duopulse-314, самообучение: детектор преролла контент-бандла
    /// докладывает хосты страницы — Core дописывает правила в learned-файл
    /// и подменяет крошечный движок без пересборки основных. `media` —
    /// хосты играющего рекламного видео (самый сильный сигнал: креатив
    /// буквально играет перед контентом), `vast` — хосты VAST/ротаторов из
    /// resource-timing страницы, `content` — хосты ДЛИННОГО видео (>5 мин)
    /// той же страницы — негативный кэш, их учить нельзя. Возвращает число
    /// дописанных правил.
    ///
    /// duopulse-342: `page` — адрес САМОЙ вкладки (см.
    /// [`Self::learn_ad_hosts_report`]); правило получает область
    /// `||host^$domain=сайт` и потолки — список пишет недоверенная страница:
    /// [`LEARN_DAILY_PER_SITE`] новых хостов на сайт за сутки,
    /// [`LEARN_PER_SITE`] на сайт всего, [`LEARN_TOTAL`] в файле (старейшие
    /// вытесняются).
    pub fn learn_ad_hosts(
        &self,
        page: &str,
        media: &[String],
        vast: &[String],
        content: &[String],
    ) -> u32 {
        let page_host = site_host_of(page).unwrap_or_default();
        if page_host.is_empty() || !valid_site(&page_host) {
            return 0; // адрес страницы не разобрать — не учим
        }
        let scope = learn_scope(&page_host);
        let mut guard = self.inner.lock().expect("adblock: лок не отравлен");
        // Негативный кэш контента пополняется всегда — даже при выключенном
        // блокировщике: к моменту включения защита уже стоит. Кэш ПО САЙТУ
        // (duopulse-342): «длинный контент» чужой страницы не должен гасить
        // выучивание прероллов на других; размер ограничен — список пишет
        // недоверенная страница.
        if !content.is_empty() {
            let bucket = guard.content_hosts.entry(scope.clone()).or_default();
            for h in content.iter().take(LEARN_REPORT_MAX) {
                if let Some(clean) = learned_host_of(h) {
                    bucket.insert(clean);
                }
            }
            if bucket.len() > CONTENT_HOSTS_PER_SITE {
                bucket.clear();
            }
            let total: usize = guard
                .content_hosts
                .values()
                .map(std::collections::HashSet::len)
                .sum();
            if total > CONTENT_HOSTS_MAX {
                guard.content_hosts.clear();
            }
        }
        if !guard.enabled {
            return 0;
        }
        // Сайт в белом списке — у хозяина воля выше самообучения.
        if source_host_exempted(&guard.site_exceptions, &format!("https://{page_host}/")) {
            return 0;
        }
        let now = now_ms();
        let today = today_str(now);
        let mut today_n = 0;
        let mut site_n = 0;
        for e in &guard.learned {
            if e.site == scope {
                site_n += 1;
                if e.date == today {
                    today_n += 1;
                }
            }
        }
        let mut new_entries: Vec<AdblockLearnedInfo> = Vec::new();
        let mut seen: std::collections::BTreeSet<String> = Default::default();
        for host in media.iter().chain(vast.iter()).take(LEARN_REPORT_MAX * 2) {
            let Some(clean) = learned_host_of(host) else {
                continue;
            };
            // Хост страницы/её eTLD+1 не блокируем — сломаем сам сайт; семью
            // YouTube не трогаем — SSAI-механика 089 и код-исключение
            // googlevideo выше движков, правила лишь шум.
            if !learnable_host(&clean, &page_host) {
                continue;
            }
            if guard
                .content_hosts
                .get(&scope)
                .is_some_and(|bucket| bucket.contains(&clean))
            {
                continue; // источник длинного контента — не реклама
            }
            if !seen.insert(clean.clone())
                || guard
                    .learned
                    .iter()
                    .chain(new_entries.iter())
                    .any(|e| e.site == scope && e.host == clean)
            {
                continue;
            }
            if today_n + new_entries.len() >= LEARN_DAILY_PER_SITE
                || site_n + new_entries.len() >= LEARN_PER_SITE
            {
                break; // потолок сайта: доклад пишет недоверенная страница
            }
            new_entries.push(AdblockLearnedInfo {
                host: clean,
                site: scope.clone(),
                date: today.clone(),
            });
        }
        if new_entries.is_empty() {
            return 0;
        }
        let added = new_entries.len();
        for e in &new_entries {
            eprintln!("[adblock-learn] +{} (преролл на {page_host})", learned_rule_text(e));
        }
        guard.learned.append(&mut new_entries);
        // Файл общий на все сайты: переполнение вытесняет старейшие (FIFO).
        let overflow = guard.learned.len().saturating_sub(LEARN_TOTAL);
        guard.learned.drain(..overflow);
        let text = learned_file_text(&guard.learned);
        guard.learned_engine = Self::learned_engine(&guard.learned);
        guard.learned_at = now;
        let _ = std::fs::create_dir_all(self.learned_path().parent().unwrap_or(&self.profile_dir));
        atomic_write(&self.learned_path(), text.as_bytes());
        added as u32
    }

    /// duopulse-342: убрать всё выученное — файл профиля и движок (кнопка
    /// «Очистить» в «Диагностике», стенды). Страница доложит преролл снова —
    /// правило вернётся, уже с областью своего сайта.
    pub fn clear_learned(&self) -> AdblockStatusResult {
        let mut guard = self.inner.lock().expect("adblock: лок не отравлен");
        guard.learned.clear();
        guard.learned_engine = None;
        guard.learned_at = 0;
        drop(guard);
        let _ = std::fs::remove_file(self.learned_path());
        self.status()
    }

    /// adblock.status: снапшот состояния для UI/e2e.
    pub fn status(&self) -> AdblockStatusResult {
        let guard = self.inner.lock().expect("adblock: лок не отравлен");
        let mut lists: Vec<AdblockListInfo> = guard
            .lists
            .iter()
            .map(|l| AdblockListInfo {
                name: l.name.clone(),
                source: l.source.clone(),
                rules: l.rules,
                updated_at: l.updated_at,
                error: if l.error.is_empty() {
                    None
                } else {
                    Some(l.error.clone())
                },
            })
            .collect();
        // duopulse-314: выученные правила — тем же полем lists (без правок
        // контракта): псевдо-источник «learned:», обновление — рантаймом.
        // Только при непустом наборе — пустой «список» лишь шумит в статусе
        // (и в UI, и в asserts существующих тестов).
        if !guard.learned.is_empty() {
            lists.push(AdblockListInfo {
                name: "duopulse-learned".into(),
                source: "learned:".into(),
                rules: guard.learned.len() as u32,
                updated_at: guard.learned_at,
                error: None,
            });
        }
        AdblockStatusResult {
            enabled: guard.enabled,
            ready: guard.engine.is_some() || guard.trusted_engine.is_some(),
            blocked_total: guard.blocked_total,
            seen_total: guard.seen_total,
            replace_rules: guard.replace_rules.iter().filter(|r| !r.exception).count() as u32,
            replaced_total: guard.replaced_total,
            lists,
            learned: guard.learned.clone(),
            site_exceptions: guard.site_exceptions.iter().cloned().collect(),
        }
    }

    /// adblock.set_enabled: site=None — глобальный тумблер; Some(host) —
    /// «блокировать/не блокировать на сайте» (white-list, docs/04 §1.2).
    pub fn set_enabled(
        &self,
        app: &AppHandle,
        site: Option<&str>,
        on: bool,
    ) -> Result<AdblockStatusResult, String> {
        let site = self.set_enabled_inner(site, on)?;
        // Событие белого-листа — десктопное UI (меню сайта); мобильная ветка
        // site-исключениями не пользуется (глобальный тумблер, duopulse-144).
        #[cfg(any(target_os = "android", target_os = "ios"))]
        let _site = site;
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        if let Some(host) = &site {
            emit::<AdblockSiteExceptionChangedEvent>(
                app,
                &AdblockSiteException {
                    site: host.clone(),
                    on,
                },
            )
            .ok();
        }
        #[cfg(any(target_os = "android", target_os = "ios"))]
        let _ = app;
        Ok(self.status())
    }

    /// Общая часть тумблера (десктоп set_enabled, мобильная либа duopulse-144):
    /// изменить состояние, сохранить settings.json; вернуть нормализованный
    /// хост site-исключения (None — глобальный тумблер).
    fn set_enabled_inner(&self, site: Option<&str>, on: bool) -> Result<Option<String>, String> {
        let site = match site.map(normalize_site) {
            Some(Ok(host)) => Some(host),
            Some(Err(e)) => return Err(e),
            None => None,
        };
        let mut guard = self.inner.lock().expect("adblock: лок не отравлен");
        match site.as_deref() {
            None => guard.enabled = on,
            Some(host) => {
                if on {
                    guard.site_exceptions.remove(host);
                } else {
                    guard.site_exceptions.insert(host.to_string());
                }
            }
        }
        // тумблер/сайт-исключение меняют ответ для URL — кэш раннего канала
        // недействителен (карточка 044: состояние решается на момент запроса)
        guard.early_cache.clear();
        let persisted = Persisted {
            enabled: guard.enabled,
            site_exceptions: guard.site_exceptions.iter().cloned().collect(),
        };
        drop(guard);
        save_persisted(&self.profile_dir, &persisted)?;
        Ok(site)
    }

    /// Глобальный тумблер мобильной ветки (duopulse-144, без AppHandle):
    /// меню «⋮» оверлея и настройки мобильного UI.
    // Потребитель — только мобильная ветка (mobile_adblock.rs); в бине
    // десктопа не вызывается — мёртвость разрешена явно (duopulse-231).
    #[cfg_attr(desktop, allow(dead_code))]
    pub fn set_enabled_mobile(&self, on: bool) -> Result<(), String> {
        self.set_enabled_inner(None, on).map(|_| ())
    }

    /// adblock.update_lists: разбудить нить обновления (force — качать
    /// даже свежие); статус вернётся сразу, загрузка идёт фоном.
    pub fn update_lists(&self, force: bool) -> AdblockStatusResult {
        {
            let mut guard = self.inner.lock().expect("adblock: лок не отравлен");
            if force {
                guard.force_update = true;
            }
        }
        self.wake.notify_all();
        self.status()
    }

    // --- косметическая фильтрация (задача 2.2) ------------------------------

    /// Селекторы скрытия для документа (задача 2.2): host-специфичные правила
    /// (`example.com##…`) и misc-generic (`##div[class^="ad"]…` — всё, что не
    /// keyed class/id), минус unhide-исключения хоста. Массовые generic
    /// class/id-правила движок отдаёт отдельно по классам/идам страницы —
    /// [`Self::cosmetic_generic_selectors`]. Скриптлеты (`##+js`, карточка
    /// duopulse-043): движок собирает код по ресурсному набору uBO в
    /// `injected_script` (function-style вызовы в try/catch) — content-скрипт
    /// исполняет его в мире страницы.
    ///
    /// Вызывается из WebMessageReceived при создании каждого документа: только
    /// короткий лок + клон `Arc<Engine>`, расчёт в памяти (кэш по хостам).
    pub fn cosmetic_resources(&self, url: &str) -> CosmeticResources {
        let guard = self.inner.lock().expect("adblock: лок не отравлен");
        if !guard.enabled {
            return CosmeticResources {
                active: false,
                ready: guard.engine.is_some() || guard.trusted_engine.is_some(),
                hide: vec![],
                generichide: false,
                injected_script: String::new(),
            };
        }
        let engine = guard.engine.clone();
        let trusted_engine = guard.trusted_engine.clone();
        if engine.is_none() && trusted_engine.is_none() {
            // списки ещё грузятся — скрипту стоит повторить запрос (ready=false)
            return CosmeticResources {
                active: true,
                ready: false,
                hide: vec![],
                generichide: false,
                injected_script: String::new(),
            };
        }
        if source_host_exempted(&guard.site_exceptions, url) {
            return CosmeticResources {
                active: false,
                ready: true,
                hide: vec![],
                generichide: false,
                injected_script: String::new(),
            };
        }
        drop(guard);
        // Слияние двух движков (карточка 080): скрытия — объединением и
        // дедупликацией, generichide — ИЛИ, скриптлеты — конкатенацией
        // (trusted-скриптлеты даёт только свежий trusted-движок — кэш
        // engine.bin их теряет вместе с PermissionMask).
        let mut hide: Vec<String> = Vec::new();
        let mut generichide = false;
        let mut injected_script = String::new();
        for engine in engine.iter().chain(trusted_engine.iter()) {
            let res = engine.url_cosmetic_resources(url);
            hide.extend(res.hide_selectors.into_iter());
            generichide = generichide || res.generichide;
            if !res.injected_script.is_empty() {
                if !injected_script.is_empty() {
                    injected_script.push('\n');
                }
                injected_script.push_str(&res.injected_script);
            }
        }
        hide.sort_unstable();
        hide.dedup();
        CosmeticResources {
            active: true,
            ready: true,
            hide,
            generichide,
            injected_script,
        }
    }

    /// Generic class/id-селекторы скрытия (задача 2.2): движок матчит классы и
    /// иды, реально присутствующие в DOM страницы, против generic-правил
    /// (`##.ad`, `###banner`, `##.k > .x`) с учётом unhide-исключений хоста
    /// (и `$generichide` — скрипт при нём generic-запросы не шлёт). Потолок
    /// входов — защита от гигантских страниц.
    pub fn cosmetic_generic_selectors(
        &self,
        url: &str,
        classes: &[String],
        ids: &[String],
    ) -> Vec<String> {
        /// Максимум классов/идов за запрос (страница шлёт дельты с своим
        /// потолком; здесь — граница доверия).
        const MAX_TOKENS: usize = 5000;
        let guard = self.inner.lock().expect("adblock: лок не отравлен");
        if !guard.enabled || source_host_exempted(&guard.site_exceptions, url) {
            return vec![];
        }
        let engine = guard.engine.clone();
        let trusted_engine = guard.trusted_engine.clone();
        if engine.is_none() && trusted_engine.is_none() {
            return vec![];
        }
        drop(guard);
        let classes = &classes[..classes.len().min(MAX_TOKENS)];
        let ids = &ids[..ids.len().min(MAX_TOKENS)];
        // Оба движка (карточка 080), каждый со своими исключениями хоста.
        let mut selectors: Vec<String> = Vec::new();
        for engine in engine.iter().chain(trusted_engine.iter()) {
            let exceptions = engine.url_cosmetic_resources(url).exceptions;
            selectors.extend(engine.hidden_class_id_selectors(
                classes.iter(),
                ids.iter(),
                &exceptions,
            ));
        }
        selectors.sort_unstable();
        selectors.dedup();
        selectors
    }

    /// Готовый JS-пейлоад косметики для WebView мобильной ветки (duopulse-144,
    /// второй этап карточки): скриптлеты движка (injected_script) + селекторы
    /// скрытия одним скриптом под evaluateJavascript onPageStarted/Finished.
    /// Пустая строка — применять нечего (выключен/списки грузятся/сайт-
    /// исключение). Generic class/id-фаза (матчинг реальных DOM-классов,
    /// [`Self::cosmetic_generic_selectors`]) не выполняется: она требует
    /// обратного рейнда со страницей; hide-набор уже несёт host-специфичные и
    /// misc-generic правила — основная косметика работает.
    // Потребитель — только мобильная ветка (mobile_adblock.rs); в бине
    // десктопа не вызывается — мёртвость разрешена явно (duopulse-231).
    #[cfg_attr(desktop, allow(dead_code))]
    pub fn cosmetic_injection_script(&self, url: &str) -> String {
        let res = self.cosmetic_resources(url);
        if !res.active || !res.ready {
            return String::new();
        }
        cosmetic_script_from(&res)
    }

    /// Решение по инъекции скриптлетов в кросс-доменный фрейм (duopulse-190:
    /// гейт хостов снят, охват — все фреймы). Мгновенно (UI-нить): кэш по
    /// хостнейму → префильтр «есть ли у хоста хоть какие-то правила» →
    /// дедупликация in-flight. Тумблер/сайт-исключения/отсутствие движка —
    /// `Skip` без мемоизации (состояние изменчиво, следующий DCL фрейма
    /// повторит запрос).
    pub fn frame_script_plan(&self, url: &str) -> FrameScriptPlan {
        let Some(host) = frame_host_of(url) else {
            return FrameScriptPlan::Skip;
        };
        let mut guard = self.inner.lock().expect("adblock: лок не отравлен");
        if !guard.enabled {
            return FrameScriptPlan::Skip;
        }
        let has_engine = guard.engine.is_some() || guard.trusted_engine.is_some();
        if !has_engine {
            return FrameScriptPlan::Skip; // списки грузятся — не мемоизируем
        }
        if source_host_exempted(&guard.site_exceptions, url) {
            return FrameScriptPlan::Skip;
        }
        if let Some(cached) = guard.frame_cache.get(&host) {
            // Кэш-хит (в т.ч. «у хоста ничего») — влить готовое без расчёта
            return match cached {
                Some(script) => FrameScriptPlan::Inject(script.to_string()),
                None => FrameScriptPlan::Skip,
            };
        }
        if guard.frame_computing.contains(&host) {
            return FrameScriptPlan::Skip; // уже считается — результат придёт в кэш
        }
        if !frame_host_has_rules(&guard.frame_hosts, &host) {
            guard.frame_cache.insert(host, None);
            return FrameScriptPlan::Skip;
        }
        if guard.frame_cache.len() >= 512 {
            guard.frame_cache.clear(); // простое ограничение памяти
        }
        guard.frame_computing.insert(host.clone());
        FrameScriptPlan::Compute { host }
    }

    /// Фоновый расчёт фреймового скрипта (после `Compute`): `None` — движок
    /// не готов (кэш не трогать), `Some` — окончательный ответ (возможно
    /// пустой: правил под этот хост не нашлось).
    pub fn frame_injection_script(&self, url: &str) -> Option<String> {
        let res = self.cosmetic_resources(url);
        if !res.ready {
            return None;
        }
        Some(cosmetic_script_from(&res))
    }

    /// Опубликовать результат фонового расчёта (пара к `Compute` из
    /// [`Self::frame_script_plan`]): мемо по хостнейму — пустой скрипт тоже
    /// мемо (следующие фреймы хоста не пересчитывают), `None` — расчёт
    /// не окончателен, хост просто покидает in-flight.
    pub fn frame_script_done(&self, host: &str, script: Option<String>) {
        let mut guard = self.inner.lock().expect("adblock: лок не отравлен");
        guard.frame_computing.remove(host);
        if let Some(script) = script {
            let cached = (!script.is_empty()).then(|| Arc::new(script));
            guard.frame_cache.insert(host.to_string(), cached);
        }
    }

    // --- нить обновления ----------------------------------------------------

    fn updater_loop(self: Arc<Self>) {
        // Карточка 077: движок из кэша прошлой сессии публикуем ДО сетевого
        // прохода — refresh_lists при протухших списках сначала качает их.
        self.restore_from_cache();
        loop {
            let forced = {
                let mut guard = self.inner.lock().expect("adblock: лок не отравлен");
                let forced = guard.force_update;
                guard.force_update = false;
                forced
            };
            self.refresh_lists(forced);
            let guard = self.inner.lock().expect("adblock: лок не отравлен");
            // Суточные проверки не нужны, когда источники заданы окружением
            // (e2e): ждём только явного force.
            let timeout = if std::env::var("DUOPULSE_ADBLOCK_LISTS").is_ok() {
                Duration::from_secs(24 * 60 * 60)
            } else {
                CHECK_PERIOD
            };
            let (_guard, _timed_out) = self
                .wake
                .wait_timeout(guard, timeout)
                .expect("adblock: лок не отравлен");
        }
    }

    /// Карточка 077: восстановить движок из дискового кэша прошлой сессии
    /// БЕЗ сети — до первого refresh_lists. Раньше движок публиковался только
    /// после refresh_lists, а тот при протухших (>суток) списках сначала их
    /// СКАЧИВАЕТ (секунды до тайм-аута на каждый сетевой список) — всё это
    /// время should_block fail-open, и первое после запуска браузера видео
    /// получало SSAI/клиентскую рекламу, а после F5 («рекламы нет и не будет»)
    /// движок уже готов. Кэш есть почти всегда: публикуем движок мгновенно,
    /// сеть досмотрит обновления следом и подменит движок при изменениях.
    fn restore_from_cache(&self) {
        let defs = list_defs();
        if defs.is_empty() {
            return; // списки выключены окружением (e2e)
        }
        let filters_dir = self.profile_dir.join("filters");
        let meta = read_meta(&filters_dir);
        // Тексты только с диска: compat — встроенный, quickfix без кэша —
        // встроенный снапшот (как в refresh_lists, карточка 074), прочие —
        // файлы кэша; источники (URL) не трогаем — сети здесь нет.
        let mut texts: Vec<(String, String, bool)> = Vec::new();
        let mut states: Vec<ListState> = Vec::new();
        for def in &defs {
            let path = list_path(&filters_dir, &def.name);
            let text = builtin_text(&def.name)
                .map(|t| t.to_string())
                .or_else(|| {
                    std::fs::read_to_string(&path).ok().or_else(|| {
                        (def.name == "duopulse-quickfix").then(|| QUICKFIX_RULES.to_string())
                    })
                });
            let Some(text) = text else {
                continue; // кэша нет — первый запуск, дождёмся сети
            };
            // duopulse-200: quickfix без youtube-скриптлетов (см. функцию)
            let text = if def.name == "duopulse-quickfix" {
                sanitize_quickfix_text(&text)
            } else {
                text
            };
            states.push(ListState {
                name: def.name.clone(),
                source: def.source.clone(),
                rules: count_rules(&text),
                updated_at: meta.lists.get(&def.name).map(|m| m.updated_at).unwrap_or(0),
                error: String::new(),
            });
            texts.push((def.name.clone(), text, def.trusted));
        }
        if texts.is_empty() {
            return;
        }
        // Полный набор текстов: годится и без engine.bin (смена бинарника —
        // digest'ы не совпали) — соберём и закэшируем. Частичный: только
        // скомпилированный кэш с совпавшими digest'ами прошлой сессии.
        let digests = compiled_digests(&defs, &meta);
        let engine = if texts.len() == defs.len() {
            compiled_or_from_texts(&filters_dir, &digests, &texts)
        } else {
            load_compiled(&filters_dir, &digests).map(|mut e| {
                e.use_resources(scriptlet_resources().iter().cloned());
                e
            })
        };
        let trusted = trusted_engine_from_texts(&texts).map(Arc::new);
        if engine.is_none() && trusted.is_none() {
            return;
        }
        let mut guard = self.inner.lock().expect("adblock: лок не отравлен");
        if guard.engine.is_some() || guard.trusted_engine.is_some() {
            return; // refresh уже успел — не откатываем его движки
        }
        if engine.is_some() {
            guard.engine = engine.map(Arc::new);
        }
        if trusted.is_some() {
            guard.trusted_engine = trusted;
        }
        // $replace-правила — из тех же кэш-текстов
        guard.replace_rules = texts
            .iter()
            .flat_map(|(_, t, _)| replace::parse_replace_rules(t))
            .collect();
        // Префильтр фреймовых скриптлетов (duopulse-190) — из тех же текстов
        guard.frame_hosts = frame_rule_hosts(texts.iter().map(|(_, t, _)| t.as_str()));
        guard.frame_cache.clear();
        guard.lists = states;
    }

    /// Один проход обновления: отсутствующие/протухшие списки → скачать;
    /// пересобрать движок, если изменился состав правил. Ошибка сети не
    /// роняет текущий движок — работает кэш до удачного обновления.
    fn refresh_lists(&self, force: bool) {
        let defs = list_defs();
        let filters_dir = self.profile_dir.join("filters");
        let _ = std::fs::create_dir_all(&filters_dir);
        let mut texts: Vec<(String, String, bool)> = Vec::new(); // (имя, текст, trusted)
        let mut new_states: Vec<ListState> = Vec::new();
        let mut meta = read_meta(&filters_dir);
        let now = now_ms();

        for def in &defs {
            let path = list_path(&filters_dir, &def.name);
            let cached = std::fs::read_to_string(&path).ok();
            let cached_at = meta.lists.get(&def.name).map(|m| m.updated_at).unwrap_or(0);
            // Файл-источник: перечитываем при отсутствии и по force.
            // Сеть: качаем отсутствующий, протухший (>суток) или по force.
            let need_fetch = force
                || cached.is_none()
                || (def.source.starts_with("http://") || def.source.starts_with("https://"))
                    && (cached_at == 0 || now - cached_at > STALE_AFTER_MS);
            let (text, updated_at, error) = if let Some(builtin) = builtin_text(&def.name) {
                // Встроенный список (compat — 044, tubes — 140): текст
                // вкомпилирован; пишем его в кэш для единообразия меток.
                atomic_write(&path, builtin.as_bytes());
                (Some(builtin.to_string()), now, String::new())
            } else if need_fetch {
                match fetch_list(&def.source) {
                    Ok(t) => {
                        atomic_write(&path, t.as_bytes());
                        (Some(t), now, String::new())
                    }
                    Err(e) => {
                        if cached.is_none() && def.name == "duopulse-quickfix" {
                            // Оффлайн-запуск без кэша (карточка 074): лучше
                            // протухший встроенный снапшот ансамбля, чем
                            // пустой список; кэш пишем — до удачной загрузки.
                            atomic_write(&path, QUICKFIX_RULES.as_bytes());
                            (Some(QUICKFIX_RULES.to_string()), now, String::new())
                        } else {
                            // кэш есть — работаем на нём, ошибку покажем в статусе
                            (cached.clone(), cached_at, e.to_string())
                        }
                    }
                }
            } else {
                (cached.clone(), cached_at, String::new())
            };
            let Some(text) = text else {
                new_states.push(ListState {
                    name: def.name.clone(),
                    source: def.source.clone(),
                    rules: 0,
                    updated_at: 0,
                    error: if error.is_empty() {
                        "список ещё не загружен".into()
                    } else {
                        error
                    },
                });
                continue;
            };
            // duopulse-200: quickfix без youtube-скриптлетов (см. функцию) —
            // до count_rules/digest, чтобы метки кэша были самосогласованы
            let text = if def.name == "duopulse-quickfix" {
                sanitize_quickfix_text(&text)
            } else {
                text
            };
            let rules = count_rules(&text);
            if error.is_empty() {
                meta.lists.insert(
                    def.name.clone(),
                    ListMetaEntry {
                        digest: digest(&text),
                        rules,
                        updated_at,
                    },
                );
            }
            new_states.push(ListState {
                name: def.name.clone(),
                source: def.source.clone(),
                rules,
                updated_at,
                error,
            });
            texts.push((def.name.clone(), text, def.trusted));
        }

        if defs.is_empty() {
            // Явно выключено окружением (e2e): движка не будет.
            let mut guard = self.inner.lock().expect("adblock: лок не отравлен");
            guard.engine = None;
            guard.trusted_engine = None;
            guard.lists = new_states;
            guard.replace_rules = Vec::new();
            guard.early_cache.clear();
            guard.frame_hosts.clear();
            guard.frame_cache.clear();
            return;
        }

        let digests = compiled_digests(&defs, &meta);
        let engine = compiled_or_from_texts(&filters_dir, &digests, &texts);
        write_meta(&filters_dir, &meta);

        let mut guard = self.inner.lock().expect("adblock: лок не отравлен");
        guard.lists = new_states;
        // Полный набор текстов → движки из них. Частичный — только если
        // движка ещё нет: один недоступный источник не должен оставлять
        // блокировщик совсем без списков (EasyList один уже полезен);
        // при живом движке частичное обновление его не трогает.
        // Trusted-движок — всегда из текстов (карточка 080), дёшево.
        if texts.len() == defs.len() || (!texts.is_empty() && guard.engine.is_none()) {
            guard.engine = engine.map(Arc::new);
            guard.trusted_engine = trusted_engine_from_texts(&texts).map(Arc::new);
            // $replace-правила — из тех же текстов, что построили движок
            guard.replace_rules = texts
                .iter()
                .flat_map(|(_, t, _)| replace::parse_replace_rules(t))
                .collect();
            // Префильтр фреймовых скриптлетов (duopulse-190) — из тех же
            // текстов; движок сменился — кэш фреймовых скриптов протух
            guard.frame_hosts = frame_rule_hosts(texts.iter().map(|(_, t, _)| t.as_str()));
            guard.frame_cache.clear();
            // правила могли измениться — ответы раннего канала по тем же URL
            // больше не действительны (карточка 044)
            guard.early_cache.clear();
        }
    }

    /// Косметические ресурсы с кэшем/дедупликацией (карточка 044): разогрев
    /// (NavigationStarting) и запрос раннего канала (document-start) делят
    /// один расчёт; повторные URL — из кэша. Потолок ожидания в-flight
    /// расчёта — `wait_ms` (None — ждать без потолка; тесты/разогрев).
    pub fn cosmetic_resources_cached(&self, url: &str, wait_ms: Option<u64>) -> CosmeticResources {
        let slot = {
            let mut guard = self.inner.lock().expect("adblock: лок не отравлен");
            if let Some(slot) = guard.early_cache.get(url) {
                if let Some(res) = slot.done.lock().expect("early: лок слота").as_ref() {
                    return res.clone();
                }
                slot.clone()
            } else {
                // простое ограничение памяти: пожинаем всё разом
                if guard.early_cache.len() >= 64 {
                    guard.early_cache.clear();
                }
                let slot = Arc::new(EarlySlot::default());
                guard.early_cache.insert(url.to_string(), slot.clone());
                slot.clone()
            }
        };
        let done = slot.done.lock().expect("early: лок слота");
        if let Some(res) = done.as_ref() {
            return res.clone();
        }
        // атомарно занимаем роль «считающего»; проигравшие ждут результата
        // (с потолком wait_ms — чтобы document-start не блокировал парсер дольше)
        let already_computing = slot
            .computing
            .swap(true, std::sync::atomic::Ordering::AcqRel);
        if already_computing {
            let (guard, _timed_out) = match wait_ms.map(Duration::from_millis) {
                Some(w) => {
                    let (g, res) = slot
                        .cv
                        .wait_timeout(done, w)
                        .expect("early: лок слота не отравлен");
                    (g, res.timed_out())
                }
                None => {
                    let g = slot.cv.wait(done).expect("early: лок слота не отравлен");
                    (g, false)
                }
            };
            if let Some(res) = guard.as_ref() {
                return res.clone();
            }
            // расчёт не успел — честный ready=false, скрипт уйдёт на async-путь
            return CosmeticResources {
                active: true,
                ready: false,
                hide: vec![],
                generichide: false,
                injected_script: String::new(),
            };
        }
        // мы считаем (лок inner НЕ держим), публикуем, будим ждущих
        drop(done);
        let res = self.cosmetic_resources(url);
        // Мемоизируем ТОЛЬКО окончательные ответы (фильтрация выключена /
        // готова). Промежуточный (движок строится: active=true, ready=false)
        // не кэшируем и освобождаем роль «считающего» — иначе следующий
        // запрос того же URL вечно получал бы «не готово» (тест
        // early_endpoint_serves_active_resources_and_gates).
        let final_state = !res.active || res.ready;
        {
            let mut done = slot.done.lock().expect("early: лок слота");
            if final_state {
                *done = Some(res.clone());
            } else {
                slot.computing
                    .store(false, std::sync::atomic::Ordering::Release);
            }
        }
        slot.cv.notify_all();
        res
    }

    /// Разогрев кэша косметических ресурсов для URL (карточка duopulse-044):
    /// холодный `url_cosmetic_resources` по EasyList+uBO — 0,2–0,9 с; ранний
    /// синхронный канал (start_early_endpoint) блокирующе ждёт ответ на
    /// document-start — без разогрева код скриптлетов приходит ПОСЛЕ того, как
    /// инлайн-скрипты страницы прочли свои глобалы (YouTube: реклама проходит).
    /// Вызывается с NavigationStarting (main.rs): сетевой запрос документа
    /// (~0,2–0,4 с) идёт параллельно расчёту — к document-start кэш тёплый.
    pub fn prewarm(&self, url: &str) {
        // движок может строиться (свежий профиль качает списки): ждём готовности
        // с потолком ~10 с, затем считаем и наполняем кэш
        for _ in 0..100 {
            let ready = {
                let guard = self.inner.lock().expect("adblock: лок не отравлен");
                guard.enabled && guard.engine.is_some() || !guard.enabled
            };
            if ready {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = self.cosmetic_resources_cached(url, None);
    }

    // --- ранний синхронный канал (карточка duopulse-044) ---------------------

    /// Поднять loopback-эндпоинт ранней косметики: content/cosmetic.js на
    /// старте каждого документа делает БЛОКИРУЮЩИЙ XHR
    /// `GET http://127.0.0.1:<port>/duopulse-cosmetic?url=<href>` (единицы мс —
    /// движок в памяти) и применяет скриптлеты/скрытия ДО инлайн-скриптов
    /// страницы — тайминг uBO. Асинхронный WebMessage-путь доставляет код
    /// через ~150–600 мс — YouTube успевает прочесть встроенный
    /// ytInitialPlayerResponse, и «no-ads»-состояние собирается слишком поздно
    /// (SSAI-реклама стартует) — корень SABR-stall метрики P-08. Эндпоинт
    /// решает состояние НА МОМЕНТ запроса: тумблер/сайт-исключение действуют
    /// на следующий документ без гонок. Порт — эфемерный (экземпляры
    /// приложения не конфликтуют); None — слушать не удалось, скрипт остаётся
    /// на асинхронном пути.
    pub fn start_early_endpoint(self: &Arc<Self>) -> Option<u16> {
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).ok()?;
        let port = listener.local_addr().ok()?.port();
        let svc = Arc::clone(self);
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(stream) = stream else {
                    continue;
                };
                let svc = Arc::clone(&svc);
                std::thread::spawn(move || serve_early(stream, &svc));
            }
        });
        Some(port)
    }

    // --- нить слива счетчика (десктоп: события UI через bridge) --------------

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    fn flusher_loop(self: &Arc<Self>, app: &AppHandle) {
        loop {
            std::thread::sleep(FLUSH_PERIOD);
            let (delta, total) = {
                let mut guard = self.inner.lock().expect("adblock: лок не отравлен");
                if guard.pending_delta == 0 {
                    continue;
                }
                let d = guard.pending_delta;
                guard.pending_delta = 0;
                (d, guard.blocked_total)
            };
            emit::<AdblockBlockedCountEvent>(app, &AdblockBlockedCount { delta, total }).ok();
        }
    }

    /// Тестам: подставить готовый движок без списков/сети.
    #[cfg(test)]
    fn set_engine(&self, engine: Engine) {
        let mut guard = self.inner.lock().unwrap();
        guard.engine = Some(Arc::new(engine));
        guard.early_cache.clear();
    }

    /// Тестам: подставить trusted-движок (карточка 080, двухдвижковая схема).
    #[cfg(test)]
    fn set_trusted_engine(&self, engine: Engine) {
        let mut guard = self.inner.lock().unwrap();
        guard.trusted_engine = Some(Arc::new(engine));
        guard.early_cache.clear();
    }
}

// ---------------------------------------------------------------------------
// Вспомогательные
// ---------------------------------------------------------------------------

/// Ответ content-скрипту на запрос косметических ресурсов документа (задача
/// 2.2; транспорт — main.rs, WebMessage → PostWebMessageAsString).
#[derive(Debug, Clone, Serialize)]
pub struct CosmeticResources {
    /// Фильтрация для этого URL действует (движок включён, сайт не в
    /// исключениях). false — скрываться нечему, повторять запрос не надо.
    pub active: bool,
    /// Движок построен; false при active=true — списки ещё грузятся, скрипт
    /// повторяет запрос.
    pub ready: bool,
    /// CSS-селекторы скрытия (`display:none!important`).
    pub hide: Vec<String>,
    /// `$generichide`: generic class/id-запросы для хоста не нужны.
    pub generichide: bool,
    /// Код скриптлетов `##+js(...)` для этого URL (карточка duopulse-043):
    /// определения функций + вызовы с аргументами правила; пустая строка —
    /// правил/ресурсов нет или фильтрация не действует.
    pub injected_script: String,
}

/// Слот кэша раннего канала (карточка 044): результат, будильник ждущих и
/// флаг «кто-то считает» (дедупликация разогрев/document-start).
#[derive(Default)]
struct EarlySlot {
    done: Mutex<Option<CosmeticResources>>,
    cv: Condvar,
    computing: std::sync::atomic::AtomicBool,
}

/// Ответ раннего канала (синхронный XHR content/cosmetic.js, карточка 044):
/// подмножество [`CosmeticResources`] в JSON; `ready=false` — скрипт остаётся
/// на асинхронном WebMessage-пути (движок строится).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct EarlyResponse {
    active: bool,
    ready: bool,
    hide: Vec<String>,
    script: String,
}

/// Одно соединение раннего канала: минимальный HTTP/1.1 (GET, без тела),
/// ответ сразу с Connection: close. Блокирующий клиент ждёт единицы мс.
fn serve_early(mut stream: std::net::TcpStream, svc: &AdblockService) {
    use std::io::{Read, Write};
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let mut buf = [0u8; 8192];
    let Ok(n) = stream.read(&mut buf) else {
        return;
    };
    let first = String::from_utf8_lossy(&buf[..n])
        .lines()
        .next()
        .unwrap_or_default()
        .to_string();
    let path = first.split(' ').nth(1).unwrap_or_default();
    let (status, body) = early_response_for(path, svc);
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
}

/// Ответ по пути запроса (тесты зовут напрямую): только
/// `/duopulse-cosmetic?url=<http(s)-адрес>`.
fn early_response_for(path: &str, svc: &AdblockService) -> (&'static str, String) {
    const PREFIX: &str = "/duopulse-cosmetic?url=";
    let Some(raw) = path.strip_prefix(PREFIX) else {
        return ("404 Not Found", "{}".into());
    };
    let decoded = percent_decode(raw);
    if !(decoded.starts_with("http://") || decoded.starts_with("https://")) {
        return ("400 Bad Request", "{}".into());
    }
    // кэш/дедупликация: ждём разогрев не дольше 600 мс — дальше честный
    // ready=false (скрипт уходит на асинхронный путь, парсер не виснет)
    let res = svc.cosmetic_resources_cached(&decoded, Some(600));
    let body = serde_json::to_string(&EarlyResponse {
        active: res.active,
        ready: res.ready,
        hide: res.hide,
        script: res.injected_script,
    })
    .unwrap_or_else(|_| "{}".into());
    ("200 OK", body)
}

/// Декодирование %XX (encodeURIComponent: «+» остаётся «+», пробел — %20).
fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = |b: u8| -> Option<u8> {
                match b {
                    b'0'..=b'9' => Some(b - b'0'),
                    b'a'..=b'f' => Some(b - b'a' + 10),
                    b'A'..=b'F' => Some(b - b'A' + 10),
                    _ => None,
                }
            };
            if let (Some(h), Some(l)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                out.push(h * 16 + l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Нормализация адреса сайта для исключения: URL → хост, нижний регистр,
/// без порта и «www.». Пустой результат — ошибка.
fn normalize_site(input: &str) -> Result<String, String> {
    let raw = input.trim();
    if raw.is_empty() {
        return Err("пустой адрес сайта".into());
    }
    let host = if raw.contains("://") {
        tauri::Url::parse(raw)
            .ok()
            .and_then(|u| u.host_str().map(str::to_string))
            .ok_or_else(|| format!("не разобрать адрес «{raw}»"))?
    } else {
        raw.to_string()
    };
    let host = host.to_lowercase();
    let host = host.trim_start_matches("www.").to_string();
    if host.is_empty() || host.contains(char::is_whitespace) || host.contains('/') {
        return Err(format!("некорректный адрес сайта «{input}»"));
    }
    Ok(host)
}

/// Медиа-запрос стримов YouTube: CDN googlevideo, путь /videoplayback
/// (duopulse-200 — код-уровневое исключение из всех движков, см.
/// [`AdblockService::should_block`]).
fn is_youtube_media(uri: &str) -> bool {
    let Some(rest) = uri
        .strip_prefix("https://")
        .or_else(|| uri.strip_prefix("http://"))
    else {
        return false;
    };
    let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
    (host == "googlevideo.com" || host.ends_with(".googlevideo.com"))
        && path.starts_with("videoplayback")
}

/// duopulse-200: из текста uBO quick-fixes убираем скриптлетные правила
/// (`##+js(…)`) для хостов YouTube — и живые, и встроенный оффлайн-снапшот.
/// Ансамбль uBO (rpnt с циклами loadVideoById, trusted-edit-inbound-object,
/// trusted-replace-xhr-response) рассчитан на связку «блок ад-медиа +
/// скриптлеты» и в DuoPulse воюет с собственным механизмом прожига 089:
/// свежая сессия на клипе-миксе тратит 20–70 с на циклы перезагрузок плеера
/// до контента (замер карточки: без quickfix-скриптлетов контент с 15-й с,
/// Edge — 6,5 с; линия та же, что у гашения json-prune в compat, карточка
/// 044: клиентская война с плеером ломает SABR/SSAI-хендшейк). Сетевые
/// правила списка остаются (медиу googlevideo дополнительно гасит
/// код-уровневое исключение [`is_youtube_media`]).
fn sanitize_quickfix_text(text: &str) -> String {
    fn youtube_family(host: &str) -> bool {
        let h = host.trim().trim_start_matches('~').to_ascii_lowercase();
        h == "youtube.com"
            || h.ends_with(".youtube.com")
            || h == "youtu.be"
            || h.ends_with(".youtu.be")
            || h == "youtube-nocookie.com"
            || h.ends_with(".youtube-nocookie.com")
    }
    text.lines()
        .filter(|l| {
            let scriptlet = l.contains("##+js(") || l.contains("#@#+js(");
            if !scriptlet {
                return true; // не скриптлет — не трогаем
            }
            let hosts = l.split('#').next().unwrap_or("");
            !hosts.split(',').any(youtube_family)
        })
        .collect::<Vec<&str>>()
        .join("\n")
}

/// Исключение действует на сайт-источник: точное совпадение хоста или
/// любого родительского домена («example.org» покрывает «news.example.org»).
fn source_host_exempted(exceptions: &BTreeSet<String>, source: &str) -> bool {
    let Some(host) = tauri::Url::parse(source)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
    else {
        return false;
    };
    let lower = host.to_lowercase();
    let mut rest: &str = lower.trim_start_matches("www.");
    loop {
        if exceptions.contains(rest) {
            return true;
        }
        match rest.split_once('.') {
            Some((_, parent)) => rest = parent,
            None => return false,
        }
    }
}

/// Число правил в тексте списка (для статуса): непустые строки без
/// комментариев «!» и метаданных uBO «# …».
fn count_rules(text: &str) -> u32 {
    text.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('!') && !l.starts_with('#'))
        .count() as u32
}

/// duopulse-314: канонизация хоста из доклада детектора — срезать схему,
/// путь, порт; нижний регистр; валидация меток DNS. None — мусор не учим.
fn learned_host_of(input: &str) -> Option<String> {
    let mut s = input.trim().to_ascii_lowercase();
    if let Some(rest) = s
        .strip_prefix("https://")
        .or_else(|| s.strip_prefix("http://"))
    {
        s = rest.to_string();
    }
    s = s.split('/').next().unwrap_or("").split('?').next().unwrap_or("").to_string();
    s = s.split(':').next().unwrap_or("").to_string();
    if s.is_empty() || s.len() > 253 || !s.contains('.') {
        return None;
    }
    for label in s.split('.') {
        if label.is_empty() || label.len() > 63 {
            return None;
        }
        if !label
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return None;
        }
    }
    if s.starts_with('.') || s.ends_with('.') || s.starts_with('-') || s.ends_with('-') {
        return None;
    }
    Some(s)
}

/// eTLD+1 по последним меткам (гарды learned-правил): регистровые суффиксы
/// второго уровня (co.uk и родня) дают третью с конца метку.
fn etld1(host: &str) -> String {
    const SUFFIXES: [&str; 7] = ["co", "com", "net", "org", "gov", "edu", "ac"];
    let labels: Vec<&str> = host.split('.').collect();
    let n = labels.len();
    if n >= 3 && SUFFIXES.contains(&labels[n - 2]) {
        labels[n - 3..].join(".")
    } else {
        labels[n.saturating_sub(2)..].join(".")
    }
}

/// duopulse-342: потолки самообучения — список хостов пишет недоверенная
/// страница, выученное обязано оставаться ограниченным. Новых хостов на
/// сайт за сутки.
const LEARN_DAILY_PER_SITE: usize = 25;
/// Правил на сайт всего (в файле на все сайты — не более четверти).
const LEARN_PER_SITE: usize = 50;
/// Всего правил в learned-файле; переполнение вытесняет старейшие (FIFO).
const LEARN_TOTAL: usize = 200;
/// Хостов одного вида в одном докладе: дальше Core не читает.
const LEARN_REPORT_MAX: usize = 64;
/// Негативный кэш контента: хостов на сайт и на все сайты (переполнение
/// очищает).
const CONTENT_HOSTS_PER_SITE: usize = 1024;
const CONTENT_HOSTS_MAX: usize = 4096;

/// Сайт-источник правила (duopulse-342): eTLD+1 страницы, доложившей
/// преролл; IP-адрес и хост без точки (localhost) — сами себе сайт: стенды
/// различают `localhost` и `127.0.0.1`, как рекламный CDN и сайт.
fn is_ip_host(host: &str) -> bool {
    host.trim_start_matches('[')
        .trim_end_matches(']')
        .parse::<std::net::IpAddr>()
        .is_ok()
}

fn learn_scope(host: &str) -> String {
    if is_ip_host(host) || !host.contains('.') {
        host.to_string()
    } else {
        etld1(host)
    }
}

/// Сайт доклада или адрес вкладки → хост сайта — один вид для сверки
/// (`learn_ad_hosts_report`): из URL берётся host, из «host[:port]» детектора
/// (он шлёт location.host — на нестандартном порту с портом) порт срезается;
/// «www.» снимается как в normalize_site. None — адрес не разобрать.
fn site_host_of(input: &str) -> Option<String> {
    let raw = input.trim();
    if raw.is_empty() {
        return None;
    }
    let host = if raw.contains("://") {
        tauri::Url::parse(raw).ok()?.host_str()?.to_string()
    } else {
        raw.to_string()
    };
    let host = if let Some(rest) = host.strip_prefix('[') {
        // IPv6 — «[::1]» (как host_str у url), порт — «[::1]:8080»
        format!("[{}]", rest.split(']').next().unwrap_or(""))
    } else {
        host.split(':').next().unwrap_or("").to_string()
    };
    let host = host.trim_start_matches("www.").to_ascii_lowercase();
    if host.is_empty() || host.contains(char::is_whitespace) || host.contains('/') {
        None
    } else {
        Some(host)
    }
}

/// Адрес страницы, с которого можно учить: DNS-имя, IP или localhost
/// (внутренние схемы about:/chrome-error: сайтом не считаются).
fn valid_site(host: &str) -> bool {
    host == "localhost" || is_ip_host(host) || learned_host_of(host).is_some()
}

/// Текст выученного правила: область — сайт-источник.
fn learned_rule_text(e: &AdblockLearnedInfo) -> String {
    format!("||{}^$domain={}", e.host, e.site)
}

/// Файл выученных правил целиком: каждая допись переписывает файл — заодно
/// переводит формат прежних версий (глобальные `||host^`) в новый.
fn learned_file_text(learned: &[AdblockLearnedInfo]) -> String {
    let mut text = String::from(
        "! DuoPulse: выученные преролл-хосты (самообучение блокировщика).\n\
         ! Правило действует только на страницах сайта-источника ($domain=).\n\
         ! Удалить все — «Диагностика» -> «Самообучение блокировщика» -> «Очистить».\n",
    );
    for e in learned {
        text.push_str(&format!(
            "! {} преролл на {}\n{}\n",
            if e.date.is_empty() { "----------" } else { &e.date },
            e.site,
            learned_rule_text(e)
        ));
    }
    text
}

/// Дата доклада (UTC, YYYY-MM-DD) — потолок «N новых за сутки».
fn today_str(now_ms: i64) -> String {
    let (y, m, d) = civil_from_days(now_ms.div_euclid(1000) / 86_400);
    format!("{y:04}-{m:02}-{d:02}")
}

fn is_date_str(s: &str) -> bool {
    s.len() == 10
        && s.bytes()
            .enumerate()
            .all(|(i, b)| if i == 4 || i == 7 { b == b'-' } else { b.is_ascii_digit() })
}

/// Разбор learned-файла: правило `||host^$domain=site` (duopulse-342), перед
/// ним — комментарий «! YYYY-MM-DD преролл на сайт» (дата потолка «N в
/// сутки», комментарий относится к ближайшему следующему правилу).
/// Глобальные `||host^` прежних версий (до duopulse-342) наследуют сайт и
/// дату комментария; правило без своего комментария не загружается — область
/// неизвестна, безопаснее забыть.
fn parse_learned_text(text: &str) -> Vec<AdblockLearnedInfo> {
    let mut out: Vec<AdblockLearnedInfo> = Vec::new();
    let mut pending: Option<(String, String)> = None; // (дата, сайт) комментария
    for raw in text.lines() {
        let line = raw.trim();
        if let Some(rest) = line.strip_prefix('!') {
            pending = None;
            if let Some((date, site)) = rest.trim().split_once(" преролл на ") {
                let date = date.trim();
                if is_date_str(date) {
                    pending = normalize_site(site.trim())
                        .ok()
                        .map(|s| (date.to_string(), learn_scope(&s)));
                }
            }
            continue;
        }
        let Some(pattern) = line.strip_prefix("||") else {
            continue;
        };
        // комментарий относится только к ближайшему следующему правилу
        let comment = pending.take();
        let (pattern, options) = match pattern.split_once('$') {
            Some((p, o)) => (p, Some(o)),
            None => (pattern, None),
        };
        let Some(host) = learned_host_of(pattern.trim_end_matches('^')) else {
            continue;
        };
        let (site, date) = match options {
            // своя же запись: `domain=site`, одна область на правило
            Some(opts) => {
                let Some(dom) = opts.split('|').find_map(|o| o.strip_prefix("domain=")) else {
                    continue;
                };
                if !valid_site(dom) {
                    continue;
                }
                let scope = learn_scope(dom);
                let date = comment
                    .as_ref()
                    .filter(|p| p.1 == scope)
                    .map(|p| p.0.clone())
                    .unwrap_or_default();
                (scope, date)
            }
            None => match comment {
                Some((date, site)) => (site.clone(), date.clone()),
                None => continue,
            },
        };
        if !out.iter().any(|e| e.host == host && e.site == site) {
            out.push(AdblockLearnedInfo { host, site, date });
        }
    }
    // Потолок файла действует и при чтении: старейшие лишние не поднимаются.
    let overflow = out.len().saturating_sub(LEARN_TOTAL);
    out.drain(..overflow);
    out
}

/// Гражданская дата из дней с эпохи (1970-01-01) — григорианская, без
/// внешних крейтов (chrono недоступен мобильной либе). Алгоритм Гаусса
/// (Howard Hinnant, days_from_civil в обратную сторону).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d as u32)
}

/// Можно ли выучить хост рекламным (duopulse-314): не сам сайт/его eTLD+1
/// (заблокируем контент), не семья YouTube (SSAI-механика 089 + код-исключение
/// googlevideo — правила лишь шум).
fn learnable_host(host: &str, page_host: &str) -> bool {
    if host == page_host || etld1(host) == etld1(page_host) {
        return false;
    }
    let h = host.trim().to_ascii_lowercase();
    if h == "youtube.com"
        || h.ends_with(".youtube.com")
        || h == "youtu.be"
        || h.ends_with(".youtu.be")
        || h == "youtube-nocookie.com"
        || h.ends_with(".youtube-nocookie.com")
        || h == "googlevideo.com"
        || h.ends_with(".googlevideo.com")
        || h == "googleapis.com"
        || h.ends_with(".googleapis.com")
    {
        return false;
    }
    true
}

/// Стабильный (в рамках бинарника) digest текста списка: SipHash с
/// фиксированными ключами. Назначение — метка валидности engine.bin,
/// не криптография.
fn digest(text: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    text.hash(&mut h);
    h.finish()
}

fn list_path(filters_dir: &std::path::Path, name: &str) -> std::path::PathBuf {
    // имя источника — наше (DEFAULT_LISTS/env), не пользовательский ввод
    filters_dir.join(format!("{name}.txt"))
}

fn meta_path(filters_dir: &std::path::Path) -> std::path::PathBuf {
    filters_dir.join("meta.json")
}

fn engine_paths(filters_dir: &std::path::Path) -> (std::path::PathBuf, std::path::PathBuf) {
    (
        filters_dir.join("engine.bin"),
        filters_dir.join("engine.json"),
    )
}

fn read_meta(filters_dir: &std::path::Path) -> ListsMeta {
    std::fs::read_to_string(meta_path(filters_dir))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn write_meta(filters_dir: &std::path::Path, meta: &ListsMeta) {
    let Ok(json) = serde_json::to_string_pretty(meta) else {
        return;
    };
    atomic_write(&meta_path(filters_dir), json.as_bytes());
}

/// engine.json хранит digest'ы, под которые скомпилирован engine.bin.
fn load_compiled(filters_dir: &std::path::Path, digests: &[u64]) -> Option<Engine> {
    let (bin_path, marks_path) = engine_paths(filters_dir);
    let expected = serde_json::to_string(digests).ok()?;
    if std::fs::read_to_string(&marks_path).ok()? != expected {
        return None;
    }
    let bytes = std::fs::read(&bin_path).ok()?;
    let mut engine = Engine::default();
    engine.deserialize(&bytes).ok()?;
    Some(engine)
}

fn write_compiled(filters_dir: &std::path::Path, bytes: &[u8], digests: &[u64]) {
    let (bin_path, marks_path) = engine_paths(filters_dir);
    if let Ok(m) = serde_json::to_string(digests) {
        atomic_write(&marks_path, m.as_bytes());
        atomic_write(&bin_path, bytes);
    }
}

/// Атомарная запись (tmp + rename) — паттерн session.rs.
/// Набор digest'ов валидности engine.bin (общий для refresh и restore).
/// Карточка 080: engine.bin — только НЕТРАСТЕД-списки (trusted-движок не
/// сериализуется вовсе — см. [`AdblockService`] / `Inner::trusted_engine`);
/// маркер формата `enginesplit` гонит одну внеплановую пересборку при смене
/// схемы (старый bin содержал все списки). Ресурсный набор скриптлетов —
/// в том же наборе (смена набора при обновлении бинарника перестраивает
/// engine.bin).
fn compiled_digests(defs: &[ListDef], meta: &ListsMeta) -> Vec<u64> {
    let mut digests: Vec<u64> = defs
        .iter()
        .filter(|d| !d.trusted)
        .map(|d| meta.lists.get(&d.name).map(|m| m.digest).unwrap_or(0))
        .collect();
    digests.push(digest(SCRIPTLETS_JSON));
    digests.push(digest("enginesplit:trusted-v2"));
    digests
}

/// Trusted-движок из текстов доверенных списков (карточка 080): собирается
/// при каждом старте/обновлении и НИКОГДА не проходит serialize→deserialize —
/// roundtrip adblock-rs стирает PermissionMask скриптлет-правил, без маски
/// trusted-скриптлеты (rpnt/trusted-*) не инъецируются. Парсинг сотен/тысяч
/// правил — десятки мс против секунд EasyList. Сетевые правила trusted-списков
/// тоже здесь (uBO quick-fixes: блокировка SSAI-медиа googlevideo).
fn trusted_engine_from_texts(texts: &[(String, String, bool)]) -> Option<Engine> {
    let mut set = adblock::lists::FilterSet::new(false);
    let mut any = false;
    for (_, text, trusted) in texts {
        if !trusted {
            continue;
        }
        any = true;
        set.add_filters(
            text.lines(),
            ParseOptions {
                permissions: adblock::resources::PermissionMask::from_bits(1),
                ..ParseOptions::default()
            },
        );
    }
    if !any {
        return None;
    }
    let mut engine = Engine::from_filter_set(set, true);
    engine.use_resources(scriptlet_resources().iter().cloned());
    Some(engine)
}

/// Движок по digest'ам: скомпилированный кэш, иначе сборка из текстов.
/// serialize_raw ресурсы не хранит — подключаем после deserialize.
/// Собирается ТОЛЬКО из нетрастед-текстов (карточка 080): trusted-списки
/// живёт в отдельном несериализуемом движке (`trusted_engine_from_texts`) —
/// права у кэша всё равно теряются. Собранный движок пишется в engine.bin
/// по тем же digest'ам.
fn compiled_or_from_texts(
    filters_dir: &std::path::Path,
    digests: &[u64],
    texts: &[(String, String, bool)],
) -> Option<Engine> {
    if let Some(mut e) = load_compiled(filters_dir, digests) {
        e.use_resources(scriptlet_resources().iter().cloned());
        return Some(e);
    }
    let mut set = adblock::lists::FilterSet::new(false);
    for (_, text, trusted) in texts {
        if *trusted {
            continue;
        }
        set.add_filters(text.lines(), ParseOptions::default());
    }
    let mut engine = Engine::from_filter_set(set, true);
    engine.use_resources(scriptlet_resources().iter().cloned());
    if let Ok(bin) = engine.serialize_raw() {
        write_compiled(filters_dir, &bin, digests);
    }
    Some(engine)
}

fn atomic_write(path: &std::path::Path, bytes: &[u8]) {
    let tmp = path.with_extension("tmp");
    if std::fs::write(&tmp, bytes)
        .and_then(|_| std::fs::rename(&tmp, path))
        .is_err()
    {
        eprintln!("adblock: не записан {:?}", path);
    }
}

/// Загрузка списка: http(s) через ureq (rustls), иначе файл с диска.
fn fetch_list(source: &str) -> Result<String, String> {
    if !(source.starts_with("http://") || source.starts_with("https://")) {
        return std::fs::read_to_string(source).map_err(|e| format!("файл {source}: {e}"));
    }
    let agent = ureq::AgentBuilder::new()
        .timeout(FETCH_TIMEOUT)
        .redirects(5)
        .build();
    let resp = agent
        .get(source)
        .call()
        .map_err(|e| format!("загрузка {source}: {e}"))?;
    if resp.status() != 200 {
        return Err(format!("загрузка {source}: HTTP {}", resp.status()));
    }
    let mut buf = String::new();
    use std::io::Read;
    let mut reader = resp.into_reader().take(FETCH_MAX_BYTES as u64);
    reader
        .read_to_string(&mut buf)
        .map_err(|e| format!("чтение {source}: {e}"))?;
    Ok(buf)
}

// ---------------------------------------------------------------------------
// Мобильная ветка (duopulse-144): чистые помощники JNI-слоя
// ---------------------------------------------------------------------------

/// Приблизительный тип запроса для shouldInterceptRequest мобильного WebView:
/// Android не раскрывает тип ресурса (script/image/xhr — только URL и
/// заголовки). Главный фрейм — «document» (семантика $document и выбор
/// источника в [`AdblockService::should_block`]); подресурсы — по расширению
/// пути и Accept-заголовку; неизвестное — «other» (нетипизированные правила
/// `||host^` матчатся при любом типе, так что основная сетевая фильтрация
/// работает и без точного типа).
// Потребители — мобильная ветка (mobile_adblock.rs) и тесты; в бине десктопа
// не вызывается — мёртвость разрешена явно (duopulse-231).
#[cfg_attr(desktop, allow(dead_code))]
pub fn guess_request_type(uri: &str, accept: Option<&str>, is_main_frame: bool) -> &'static str {
    if is_main_frame {
        return "document";
    }
    /// Расширение → тип (проверки до '?'/#; to_lowercase — пути регистронезависимы).
    const BY_EXT: &[(&str, &str)] = &[
        (".js", "script"),
        (".mjs", "script"),
        (".css", "stylesheet"),
        (".png", "image"),
        (".jpg", "image"),
        (".jpeg", "image"),
        (".gif", "image"),
        (".webp", "image"),
        (".svg", "image"),
        (".ico", "image"),
        (".avif", "image"),
        (".mp4", "media"),
        (".webm", "media"),
        (".m3u8", "media"),
        (".mp3", "media"),
        (".m4a", "media"),
        (".woff", "font"),
        (".woff2", "font"),
        (".ttf", "font"),
        (".otf", "font"),
    ];
    let path = uri.split(['?', '#']).next().unwrap_or(uri).to_lowercase();
    for (ext, ty) in BY_EXT {
        if path.ends_with(ext) {
            return ty;
        }
    }
    match accept {
        Some(a) if a.starts_with("image/") => "image",
        Some(a) if a.starts_with("text/css") => "stylesheet",
        Some(a) if a.contains("javascript") || a.contains("ecmascript") => "script",
        Some(a) if a.starts_with("video/") || a.starts_with("audio/") => "media",
        Some(a) if a.starts_with("font/") || a.contains("font") => "font",
        _ => "other",
    }
}

/// Обёртка косметики в самодостаточный JS для evaluateJavascript (duopulse-144):
/// скриптлеты движка (injected_script — function-вызовы uBO, каждый в своём
/// try/catch) + <style> c hide-селекторами; всё под общей обёрткой, чтобы
/// одна ошибка не гасила остальное. Селекторы уходят в скрипт JSON-литералом
/// массива (экранирование без ручного escape). Пустой результат — «нет ни
/// скриптлетов, ни скрытий» (клиент не зовёт evaluateJavascript).
pub(crate) fn cosmetic_script_from(res: &CosmeticResources) -> String {
    if res.hide.is_empty() && res.injected_script.is_empty() {
        return String::new();
    }
    let mut js = String::from("(function(){try{\n");
    if !res.injected_script.is_empty() {
        js.push_str(&res.injected_script);
        js.push_str("\n");
    }
    if !res.hide.is_empty() {
        // Массив-литерал селекторов → один CSS-лист display:none
        let selectors = serde_json::to_string(&res.hide).unwrap_or_else(|_| "[]".into());
        js.push_str(&format!(
            "var st=document.createElement('style');\
             st.textContent={selectors}.join(',')+'{{display:none!important}}';\
             (document.head||document.documentElement).appendChild(st);"
        ));
    }
    js.push_str("}catch(e){}})();");
    js
}

/// Решение [`AdblockService::frame_script_plan`] для фрейма (duopulse-190).
#[derive(Debug)]
pub enum FrameScriptPlan {
    /// Готовый скрипт из кэша — влить сразу.
    Inject(String),
    /// Хост прошёл префильтр: считать в фоновой нити, ключ кэша — хост.
    Compute { host: String },
    /// Нечего вливать (нет правил/выключен/исключение/уже считается).
    Skip,
}

/// Хостнейм из URL фрейма (дешёвый разбор без url-крейта): только http(s),
/// без порта и хвостовой точки, в нижнем регистре. `None` — не URL или
/// не http(s) (about:blank, data:, blob: — фильтровать нечего).
pub(crate) fn frame_host_of(url: &str) -> Option<String> {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    let host = rest.split(['/', '?', '#']).next()?.trim_end_matches('.');
    let host = host.split(':').next()?; // порт не входит в ключ
    if host.is_empty() || !host.contains('.') {
        return None; // «localhost»-подобные и мусор — вне фильтрации фреймов
    }
    Some(host.to_ascii_lowercase())
}

/// Собрать префильтр фреймов из текстов списков (duopulse-190): хосты
/// host-специфичных правил. Честный разбор всего синтаксиса не нужен —
/// потеря хоста здесь = «не вливаем скриптлеты в фрейм этого хоста»
/// (сетевые правила действуют независимо), а лишний хост = один лишний
/// расчёт, мемоированный кэшем. Считаем:
/// - сеть: `||host…` (и `@@||…`), хост — до первого `^ $ / * :`;
/// - косметика: часть до `##`/`#@#`/`#?#` (запятая — список хостов),
///   entity-шаблоны `example.*` — как есть (матчится суффикс-переходом),
///   ведущий `*.` отбрасываем (суффикс-матчинг покрывает поддомены).
/// Безхостовые строки (`##.ad` — generic) и host-only строки без `||`
/// (неотличимы от keyword-правил) НЕ попадают: generic-косметика во
/// фреймах не вливается (перф-решение 190), keyword-правила косметику
/// фрейма не создают.
pub(crate) fn frame_rule_hosts<'a>(texts: impl Iterator<Item = &'a str>) -> std::collections::HashSet<String> {
    let mut hosts = std::collections::HashSet::new();
    for text in texts {
        for raw in text.lines() {
            let line = raw.trim();
            if line.is_empty()
                || line.starts_with('!')
                || line.starts_with('[') // [Adblock Plus 2.0]
            {
                continue;
            }
            // Косметика: host##sel / host#@#sel / host#?#sel (host-часть до маркера)
            if let Some(pos) = line.find("##").or_else(|| line.find("#@#")).or_else(|| line.find("#?#")) {
                let host_part = &line[..pos];
                if host_part.is_empty() {
                    continue; // generic — на все сайты, префильтром не считается
                }
                for entity in host_part.split(',') {
                    let entity = entity.trim().trim_start_matches('~');
                    let entity = entity.strip_prefix("*.").unwrap_or(entity);
                    insert_host(&mut hosts, entity);
                }
                continue;
            }
            // Сеть: ||host… / @@||host…
            let rule = line.strip_prefix("@@").unwrap_or(line);
            if let Some(rest) = rule.strip_prefix("||") {
                let host: String = rest
                    .chars()
                    .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
                    .collect();
                insert_host(&mut hosts, &host);
            }
        }
    }
    hosts
}

/// Добавить хост в префильтр, если он похож на домен (есть точка, только
/// доменные символы) — мусорные обрезки (`||^`, `||ads`) не копим.
fn insert_host(hosts: &mut std::collections::HashSet<String>, host: &str) {
    let host = host.to_ascii_lowercase();
    if host.contains('.') && host.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '*')) {
        hosts.insert(host);
    }
}

/// Есть ли у хоста хоть какие-то правила: суффикс-переход по меткам
/// (`a.b.example.com` → `b.example.com`, `example.com`, `com`) с учётом
/// entity-шаблонов (`example.*`). O(меток) аллокаций — наносекунды против
/// 0,2–0,9 с полного расчёта.
pub(crate) fn frame_host_has_rules(hosts: &std::collections::HashSet<String>, host: &str) -> bool {
    let labels: Vec<&str> = host.split('.').collect();
    let n = labels.len();
    for i in 0..n {
        if hosts.contains(&labels[i..].join(".")) {
            return true;
        }
        // example.* покрывает <суффикс>.<любой TLD> (включая сам TLD-метку)
        if i + 1 < n && hosts.contains(&format!("{}.*", labels[i..n - 1].join("."))) {
            return true;
        }
    }
    false
}

// ---------------------------------------------------------------------------
// Тесты (без сети)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    /// Тесты, трогающие DUOPULSE_ADBLOCK_LISTS, идут под общим локом: cargo
    /// запускает юнит-тесты параллельно, а переменная — одна на процесс.
    static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// Счётчик личных каталогов `service()` (duopulse-336).
    static SERVICE_SEQ: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

    /// Сервис теста с ЛИЧНЫМ каталогом профиля (duopulse-336). Прежние вызовы
    /// `service()` делили один `duopulse-adblock-test-<pid>`: ENV_LOCK держался
    /// лишь до конца конструирования, и параллельный тест, выключавший тумблер
    /// (`set_enabled_inner` пишет settings.json), попадал записью между
    /// create_dir_all и load_persisted чужого вызова — тот собирался с
    /// enabled=false, и первый же should_block возвращал false. Разыменовывается
    /// в AdblockService; каталог удаляется вместе с обёрткой.
    struct TestService {
        svc: AdblockService,
        dir: std::path::PathBuf,
    }

    impl std::ops::Deref for TestService {
        type Target = AdblockService;

        fn deref(&self) -> &AdblockService {
            &self.svc
        }
    }

    impl Drop for TestService {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    /// Тестовый сервис в СВОЁМ каталоге (duopulse-336): параллельные тесты не
    /// делят профиль (settings.json, filters/). ENV_LOCK — только на
    /// конструирование (реестр списков читает env); после него тесту нельзя
    /// звать refresh_lists/update_lists без лока — тесты со списками через
    /// DUOPULSE_ADBLOCK_LISTS держат ENV_LOCK сами и строят сервис вручную.
    /// Остаток прошлого прогона с тем же pid сносим: номера pid переиспользуются.
    fn service() -> TestService {
        let _env = ENV_LOCK.lock().unwrap();
        let dir = std::env::temp_dir().join(format!(
            "duopulse-adblock-test-{}-{}",
            std::process::id(),
            SERVICE_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::env::remove_var("DUOPULSE_ADBLOCK_LISTS");
        TestService {
            svc: AdblockService::new(&dir),
            dir,
        }
    }

    fn engine(rules: &[&str]) -> Engine {
        Engine::from_rules(rules.iter().copied(), ParseOptions::default())
    }

    #[test]
    fn frame_rule_hosts_parses_network_and_cosmetic() {
        let hosts = frame_rule_hosts(
            [
                "! комментарий",
                "[Adblock Plus 2.0]",
                "||ads.example.com^",
                "@@||fine.example.com^$script",
                "||Tracker.NET^$third-party",
                "example.com##.banner",
                "CinemaR.CC,embf.net##+js(no-fetch-if, /x/)",
                "movies.*##.player-ad",
                "*.wild.example##.ad",
                "~neg.example.org#@#.promo",
                "##.ad",
                "keyword-only-rule",
                "||",
                "||nodot",
            ]
            .into_iter(),
        );
        assert!(hosts.contains("ads.example.com"));
        assert!(hosts.contains("fine.example.com"));
        assert!(hosts.contains("tracker.net"));
        assert!(hosts.contains("example.com"));
        assert!(hosts.contains("cinemar.cc"));
        assert!(hosts.contains("embf.net"));
        assert!(hosts.contains("movies.*"));
        assert!(hosts.contains("wild.example")); // ведущий *. срезан
        assert!(hosts.contains("neg.example.org")); // ~-негацию тоже считаем «правилами»
        assert!(!hosts.contains("nodot"));
        assert_eq!(hosts.len(), 9);
    }

    #[test]
    fn frame_host_of_strips_port_and_rejects_non_http() {
        assert_eq!(
            frame_host_of("https://Player.Cinemar.cc:443/x?y#z"),
            Some("player.cinemar.cc".to_string())
        );
        assert_eq!(frame_host_of("http://a.b.example.com./p"), Some("a.b.example.com".to_string()));
        assert_eq!(frame_host_of("about:blank"), None);
        assert_eq!(frame_host_of("data:text/html,x"), None);
        assert_eq!(frame_host_of("http://localhost/x"), None); // без точки — вне фильтрации
        assert_eq!(frame_host_of("не url"), None);
    }

    #[test]
    fn frame_host_has_rules_suffix_and_entity() {
        let hosts = frame_rule_hosts(
            ["||ads.example.com^", "movies.*##.ad", "embf.net##+js(x)"].into_iter(),
        );
        assert!(frame_host_has_rules(&hosts, "ads.example.com"));
        assert!(frame_host_has_rules(&hosts, "cdn.ads.example.com"));
        assert!(!frame_host_has_rules(&hosts, "example.com")); // у родителя правил нет
        assert!(frame_host_has_rules(&hosts, "movies.ru"));
        assert!(frame_host_has_rules(&hosts, "hd.movies.io"));
        assert!(!frame_host_has_rules(&hosts, "movies.example.other.net"));
        assert!(frame_host_has_rules(&hosts, "embf.net"));
        assert!(!frame_host_has_rules(&hosts, " unrelated.org "));
    }

    #[test]
    fn frame_script_plan_prefilter_cache_and_dedup() {
        let s = service();
        s.set_engine(scriptlet_engine(&["cinemar.cc##+js(no-fetch-if, /ad/)"]));
        {
            let mut guard = s.inner.lock().unwrap();
            guard.frame_hosts = frame_rule_hosts(["cinemar.cc##+js(no-fetch-if, /ad/)"].into_iter());
        }
        // Хост без правил — Skip и мемо отрицательного ответа
        assert!(matches!(s.frame_script_plan("https://no-rules.example.net/p"), FrameScriptPlan::Skip));
        assert!(matches!(s.frame_script_plan("https://no-rules.example.net/other"), FrameScriptPlan::Skip));
        // Хост с правилами — Compute
        let host = match s.frame_script_plan("https://cinemar.cc/player") {
            FrameScriptPlan::Compute { host } => host,
            other => panic!("ожидали Compute, получили {other:?}"),
        };
        assert_eq!(host, "cinemar.cc");
        // In-flight дедупликация: повтор до завершения — Skip
        assert!(matches!(s.frame_script_plan("https://cinemar.cc/second"), FrameScriptPlan::Skip));
        // Расчёт готов (скриптлет есть) → мемо → следующий фрейм хоста — Inject из кэша
        let script = s.frame_injection_script("https://cinemar.cc/player").unwrap();
        assert!(script.contains("preventFetch("));
        s.frame_script_done("cinemar.cc", Some(script.clone()));
        match s.frame_script_plan("https://cinemar.cc/another-url") {
            FrameScriptPlan::Inject(cached) => assert_eq!(cached, script),
            _ => panic!("ожидали Inject из кэша"),
        }
        // Пустой результат — мемо «у хоста ничего» (без пересчёта)
        s.frame_script_done("embf.net", Some(String::new()));
        assert!(matches!(s.frame_script_plan("https://embf.net/x"), FrameScriptPlan::Skip));
        // Не готовый расчёт (None) — кэш не трогаем, хост покидает in-flight
        s.frame_script_done("half.example.org", None);
        assert!(matches!(s.frame_script_plan("https://half.example.org/x"), FrameScriptPlan::Skip)); // правил нет
    }

    #[test]
    fn frame_script_plan_skips_without_engine_and_when_disabled() {
        let s = service(); // движка нет
        assert!(matches!(s.frame_script_plan("https://cinemar.cc/p"), FrameScriptPlan::Skip));
        s.set_engine(engine(&["cinemar.cc##+js(x)"]));
        {
            let mut guard = s.inner.lock().unwrap();
            guard.frame_hosts = frame_rule_hosts(["cinemar.cc##+js(x)"].into_iter());
        }
        assert!(matches!(
            s.frame_script_plan("https://cinemar.cc/p"),
            FrameScriptPlan::Compute { .. }
        ));
        s.set_enabled_inner(None, false).unwrap();
        assert!(matches!(s.frame_script_plan("https://cinemar.cc/p"), FrameScriptPlan::Skip));
    }

    /// Замер перфа префильтра против полного расчёта (duopulse-190): живой
    /// EasyList из профиля (переменная DUOPULSE_PERF_LIST или кэш списков
    /// профиля DuoPulse), 50 «рекламно-штормовых» URL. Полный расчёт —
    /// сотни мс на URL; префильтр+кэш — единицы микросекунд. Запуск:
    /// cargo test --manifest-path src-tauri/Cargo.toml frame_perf_probe -- --ignored --nocapture
    #[test]
    #[ignore]
    fn frame_perf_probe() {
        let list_path = std::env::var("DUOPULSE_PERF_LIST")
            .unwrap_or_else(|_| {
                let app = std::env::var("APPDATA").unwrap_or_default();
                format!("{app}\\..\\Local\\DuoPulse\\profile\\filters\\easylist.txt")
            });
        let Ok(text) = std::fs::read_to_string(&list_path) else {
            eprintln!("SKIP: нет {list_path}");
            return;
        };
        let mut eng = Engine::from_rules(text.lines(), ParseOptions::default());
        eng.use_resources(serde_json::from_str::<Vec<Resource>>(SCRIPTLETS_JSON).unwrap());
        let hosts = frame_rule_hosts([text.as_str()].into_iter());
        eprintln!("list lines: {}, prefilter hosts: {}", text.lines().count(), hosts.len());

        let urls: Vec<String> = (0..50)
            .map(|i| format!("https://srv{i}.adfarm{}.example/x/{i}", i % 7))
            .collect();
        // Хосты С правилами (худший случай: generichide-проверка матчит
        // сетевые исключения, specific-правила собираются): берём реальные
        // рекламные хосты из самого списка + youtube для полноты.
        let known = [
            "https://youtube.com/",
            "https://aj2517.bid/tag",
            "https://srv224.com/x",
            "https://kinoroll.com/x",
            "https://doubleclick.net/x",
            "https://google.com/page",
        ];
        let mut total_engine = std::time::Duration::ZERO;
        for url in &urls {
            let t = std::time::Instant::now();
            let _ = eng.url_cosmetic_resources(url);
            total_engine += t.elapsed();
        }
        let mut known_times = Vec::new();
        for url in &known {
            let t = std::time::Instant::now();
            let _ = eng.url_cosmetic_resources(url);
            known_times.push(t.elapsed());
        }
        let t1 = std::time::Instant::now();
        for url in &urls {
            let _ = frame_host_has_rules(&hosts, frame_host_of(url).as_deref().unwrap_or(""));
        }
        let prefilter_time = t1.elapsed();
        eprintln!(
            "engine(50 unknown): {total_engine:?} (avg {:?}/url), known hosts: {known_times:?}, prefilter 50 urls: {prefilter_time:?}",
            total_engine / urls.len() as u32
        );
        assert!(
            prefilter_time.as_micros() < 5_000,
            "префильтр 50 URL должен быть микросекундами, а не {prefilter_time:?}"
        );
    }

    #[test]
    fn blocks_by_rule_and_respects_exception_rule() {
        let s = service();
        s.set_engine(engine(&[
            "||ads.example.com^",
            "||fine.example.com^",
            "@@||fine.example.com^$script",
        ]));
        assert!(s.should_block(
            Some("https://news.example.org/article"),
            "https://ads.example.com/pixel.js",
            "script",
            Some("https://news.example.org/article"),
        ));
        // правило-исключение $script перекрывает блок-правило того же хоста
        assert!(!s.should_block(
            Some("https://news.example.org/"),
            "https://fine.example.com/lib.js",
            "script",
            Some("https://news.example.org/"),
        ));
        // не-script запрос к тому же хосту — блок-правило действует
        assert!(s.should_block(
            Some("https://news.example.org/"),
            "https://fine.example.com/img.png",
            "image",
            Some("https://news.example.org/"),
        ));
        // чистый ресурс
        assert!(!s.should_block(
            Some("https://news.example.org/"),
            "https://cdn.example.org/app.js",
            "script",
            Some("https://news.example.org/"),
        ));
    }

    #[test]
    fn tubes_rules_block_xhamster_ad_network_not_content() {
        // Карточка 197: рекламная сеть преролла xhamster (ротационные DSP/
        // HLS-хосты) режется, контентные CDN (xhcdn/flixcdn, api xhamster.com,
        // региональный eu-west-1) — нет.
        let s = service();
        let rules: Vec<&str> = TUBES_RULES.lines().collect();
        s.set_engine(engine(&rules));
        let page = Some("https://xhamster.com/videos/vera-8446830");
        for (ty, url) in [
            ("xhr", "https://gogukypynijoxy.com/do2/hMZw/master"),
            ("script", "https://cdn.gogukypynijoxy.com/sdk/v1/ad.js"),
            ("xhr", "https://cdn.gogukypynijoxy.com/dsp-pixels"),
            // CDN-семья *cdnssedge.com рандомит поддомены (grow/media-hls/xhvideo)
            ("xhr", "https://media-hls.growcdnssedge.com/b-hls-06/102034310/x.m3u8"),
            ("media", "https://xhvideo.sacdnssedge.com/video/2d670d82b3b3114ddf"),
            ("xhr", "https://xvacdn77.mulewosizeseha.com/pHvx/media=hlsA/multi=854x480"),
            ("script", "https://jssdk.juneworewyjyna.com/hMZwCUh0wZH.js"),
            ("image", "https://lumen.flirtify.com/4vSNtvNyWRkiwTuCRXEdMQ==,1796256000/6/a/e/x.webp"),
            ("fetch", "https://valentine.xhamster.com/V70FD/v2/for-page"),
            // cdn-fc.com — scoped $script,domain=xhamster.com|pornhub.com
            ("script", "https://cdn-fc.com/spot.js"),
            // duopulse-278 (17.12): сеть сменила домены той же архитектуры —
            // interstitial-SDK (преролл), спот-SDK, обвязка, пиксель, конфиг
            // страницы переехал с valentine на recoil (путь /v2/for-page тот же)
            ("stylesheet", "https://cdn.fygonotabozyju.com/sdk/v1/interstitial.ts.css"),
            ("script", "https://cdn.fygonotabozyju.com/sdk/v1/dd.interstitial.ts.js"),
            ("script", "https://cdn.lelylakybyhawu.com/sdk/v1/dd.master.spot.js"),
            ("script", "https://cdn.lelylakybyhawu.com/sdk/v1/ad.js"),
            ("script", "https://jssdk.lelylakybyhawu.com/hMZwCUh0wZH8DGno5FZ34yerqdfZwisD.js"),
            ("image", "https://pxl-eu.lelylakybyhawu.com/api/v1/backup.gif"),
            ("fetch", "https://recoil.xhamster.com/oYgh_/v2/for-page"),
        ] {
            assert!(s.should_block(page, url, ty, page), "не заблокирован: {url}");
        }
        for (ty, url) in [
            ("xhr", "https://video-nss.xhcdn.com/DVNFxRPQ==,1795/media=hls4/multi=256x144"),
            ("script", "https://static-ah.xhcdn.com/xh-desktop/js/app.js"),
            ("fetch", "https://xhamster.com/api/front/batch/W3siaWQi"),
            // региональный API-эндпоинт: только пиксели, не блокируем (197)
            ("fetch", "https://eu-west-1.xhamster.com/ma325/r"),
            ("image", "https://thumb-ah.flixcdn.com/xc/Y5/heat-preview/a-352x220.jpg"),
            // duopulse-278 (17.12): виден в живом прогоне, но это контентная
            // инфраструктура сайта — НЕ трогаем (риск сломать разделы/превью)
            ("fetch", "https://go.xhamsterlive.com/api/models"),
            ("script", "https://creative.xhamsterlive.com/widgets/Player/lib.js"),
            ("image", "https://img.doppiocdn.com/thumbs/1797511337/251497422"),
            ("fetch", "https://metrics-sa.doppiostreams.com/guest"),
            ("fetch", "https://amsterdam.xhamster.com/kc-SB/r"),
        ] {
            assert!(!s.should_block(page, url, ty, page), "ложный блок: {url}");
        }
    }

    #[test]
    fn youtube_media_never_blocked_even_by_trusted_expire_rules() {
        // duopulse-200: правило «SSAI-медиа с неправдоподобным expire» (живой
        // uBO quick-fixes, наша compat-ветка 080) в ЛЮБОМ движке не должно
        // рвать видеопоток: 403 на ад-медию вешает плеер на ретраях, а
        // прожиг 089 ждёт медиа — «YouTube умирает» (замер карточки:
        // контент на 80-й секунде вместо 6,5 с).
        let s = service();
        let rule = "/\\.googlevideo\\.com\\/videoplayback\\?expire=(?:[02-9]\\d+|1[1-68-9]\\d+|17[1-7]\\d+)&/$xhr,3p,method=get,domain=www.youtube.com";
        s.set_engine(engine(&[rule, "||doubleclick.net^"]));
        s.set_trusted_engine(engine(&[rule]));
        let page = Some("https://www.youtube.com/watch?v=lITL-sPvlQk");
        for (ty, url) in [
            // SSAI-ад-медиа (год 2136) и нормальный контент — оба мимо блоков
            ("xhr", "https://rr4---sn-q4flrnee.googlevideo.com/videoplayback?expire=5252702204&ei=bf7&mv=m"),
            ("media", "https://rr2---sn-q4flrnsd.googlevideo.com/videoplayback?expire=1795267200&ei=pnR"),
            ("xhr", "https://rr2---sn-q4flrnsd.googlevideo.com/videoplayback?expire=5249772189&ei=pnR"),
            ("media", "https://www.googlevideo.com/videoplayback?expire=5252702204&ei=x"),
        ] {
            assert!(!s.should_block(page, url, ty, page), "медиа заблокирована: {url}");
        }
        // Соседние блоки движка работают как раньше: реклама/пиксели режутся
        assert!(s.should_block(page, "https://static.doubleclick.net/instream/ad_status.js", "script", page));
        let s2 = service();
        s2.set_engine(engine(&["/ads/*"]));
        s2.set_trusted_engine(engine(&[rule]));
        assert!(!s2.should_block(page, "https://x.googlevideo.com/videoplayback?expire=5252702204&", "xhr", page));
        assert!(s2.should_block(None, "https://a.test/ads/pixel.js", "script", None));
        // Не-медиа пути googlevideo не попадают под исключение
        let s3 = service();
        s3.set_engine(engine(&["||googlevideo.com^"]));
        assert!(s3.should_block(page, "https://rr1.googlevideo.com/other/path", "xhr", page));
        assert!(!s3.should_block(page, "https://rr1.googlevideo.com/videoplayback?x=1", "xhr", page));
    }

    #[test]
    fn quickfix_sanitizer_drops_youtube_scriptlets_only() {
        // duopulse-200: youtube-скриптлеты quick-fixes (rpnt/trusted-* с
        // циклами loadVideoById) не доходят до движков; прочее — живёт.
        let text = [
            "! заголовок",
            "www.youtube.com##+js(rpnt, script, /serverContract/,violent-payload)",
            "tv.youtube.com##+js(trusted-replace-xhr-response, x, y, /player/)",
            "m.youtube.com,music.youtube.com##+js(trusted-edit-inbound-object, JSON.stringify)",
            "example.com##+js(no-fetch-if, /ads/)",
            "||ads.example.net^",
            "/\\.googlevideo\\.com\\/videoplayback\\?expire=(?:[02-9]\\d+)&/$xhr,3p",
            "www.youtube.com#@#+js(json-prune, adPlacements)",
        ]
        .join("\n");
        let out = sanitize_quickfix_text(&text);
        assert!(!out.contains("rpnt"), "youtube rpnt выпилен");
        assert!(!out.contains("trusted-replace-xhr-response"));
        assert!(!out.contains("trusted-edit-inbound-object"));
        assert!(!out.contains("#@#+js("), "youtube-исключения скриптлетов тоже");
        assert!(out.contains("example.com##+js(no-fetch-if"), "чужие скриптлеты живы");
        assert!(out.contains("||ads.example.net^"), "сетевые правила живы");
        assert!(out.contains("videoplayback"), "медиа-правила живы (гасит is_youtube_media)");
        // встроенный снапшот после фильтра — без youtube-скриптлетов
        let snap = sanitize_quickfix_text(QUICKFIX_RULES);
        for line in snap.lines() {
            if line.contains("##+js(") || line.contains("#@#+js(") {
                let hosts = line.split('#').next().unwrap_or("");
                assert!(
                    !hosts.split(',').any(|h| {
                        let h = h.trim().to_ascii_lowercase();
                        h == "youtube.com" || h.ends_with(".youtube.com")
                    }),
                    "youtube-скриптлет остался: {line}"
                );
            }
        }
    }

    #[test]
    fn global_toggle_and_counters() {
        let s = service();
        s.set_engine(engine(&["/blocked/*"]));
        assert!(s.should_block(None, "https://a.test/blocked/x.js", "script", None));
        {
            let mut g = s.inner.lock().unwrap();
            g.enabled = false;
        }
        assert!(!s.should_block(None, "https://a.test/blocked/x.js", "script", None));
        let st = s.status();
        assert_eq!(st.seen_total, 2, "seen считается и при выключенном");
        assert_eq!(st.blocked_total, 1);
    }

    #[test]
    fn service_profile_is_private_per_call() {
        // duopulse-336, регресс общего каталога: «выключатель» соседнего
        // теста (set_enabled_inner пишет settings.json в профиль СВОЕГО
        // сервиса) не должен попадать в чужой service() — свежий сервис всегда
        // включён; и запись выключателя не должна падать — его каталог не
        // сносит чужой вызов service(). На прежнем общем каталоге
        // duopulse-adblock-test-<pid> этот двухнитевой прогон ловил гонку.
        const N: usize = 1500;
        let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let toggler = {
            let stop = stop.clone();
            std::thread::spawn(move || {
                for _ in 0..N {
                    if let Err(e) = service().set_enabled_inner(None, false) {
                        panic!("запись выключателя упала: {e}");
                    }
                    if stop.load(std::sync::atomic::Ordering::Relaxed) {
                        break;
                    }
                }
            })
        };
        for i in 0..N {
            let s = service();
            assert!(
                s.inner.lock().unwrap().enabled,
                "service() собран выключенным (итерация {i}): профиль делится между тестами"
            );
        }
        stop.store(true, std::sync::atomic::Ordering::Relaxed);
        toggler.join().unwrap();
    }

    #[test]
    fn site_exception_subdomains_and_www() {
        let s = service();
        s.set_engine(engine(&["/blocked/*"]));
        {
            let mut g = s.inner.lock().unwrap();
            g.site_exceptions.insert("example.org".into());
        }
        // поддомен источника исключён
        assert!(!s.should_block(
            Some("https://news.example.org/"),
            "https://cdn.example.org/blocked/a.js",
            "script",
            Some("https://news.example.org/"),
        ));
        // www-вариант источника тоже
        assert!(!s.should_block(
            Some("https://www.example.org/"),
            "https://cdn.example.org/blocked/a.js",
            "script",
            Some("https://www.example.org/"),
        ));
        // другой сайт — блокировка работает
        assert!(s.should_block(
            Some("https://other.test/"),
            "https://cdn.example.org/blocked/a.js",
            "script",
            Some("https://other.test/"),
        ));
    }

    #[test]
    fn document_type_uses_request_url_as_source() {
        let s = service();
        // $document-правило: навигация на рекламный хост режется
        s.set_engine(engine(&["||pop.example.com^$document"]));
        assert!(s.should_block(None, "https://pop.example.com/landing", "document", None));
        // тот же хост как подресурс $document-правилом не трогается
        assert!(!s.should_block(
            Some("https://site.test/"),
            "https://pop.example.com/img.png",
            "image",
            Some("https://site.test/"),
        ));
    }

    #[test]
    fn referer_preferred_over_tab_url() {
        let s = service();
        s.set_engine(engine(&["/blocked/*"]));
        // Referer указывает на исключённый iframe-хост, вкладка — другой сайт
        {
            let mut g = s.inner.lock().unwrap();
            g.site_exceptions.insert("frame.test".into());
        }
        assert!(!s.should_block(
            Some("https://top.test/"),
            "https://cdn.test/blocked/a.js",
            "script",
            Some("https://frame.test/embed"),
        ));
    }

    #[test]
    fn normalize_site_variants() {
        assert_eq!(normalize_site("www.YouTube.com").unwrap(), "youtube.com");
        assert_eq!(
            normalize_site("https://news.example.org/x?y=1").unwrap(),
            "news.example.org"
        );
        assert!(normalize_site("  ").is_err());
        assert!(normalize_site("no spaces allowed").is_err());
    }

    #[test]
    fn persisted_default_on_and_roundtrip() {
        let dir = std::env::temp_dir().join(format!("duopulse-adblock-cfg-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert!(
            load_persisted(&dir).enabled,
            "из коробки блокировщик включён"
        );

        save_persisted(
            &dir,
            &Persisted {
                enabled: false,
                site_exceptions: vec!["example.org".into()],
            },
        )
        .unwrap();
        let p = load_persisted(&dir);
        assert!(!p.enabled);
        assert_eq!(p.site_exceptions, vec!["example.org".to_string()]);

        // прочие ключи settings.json сохраняются
        let raw = std::fs::read_to_string(dir.join("settings.json")).unwrap();
        assert!(raw.contains("\"adblock\""), "{raw}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn env_lists_parse() {
        let _env = ENV_LOCK.lock().unwrap();
        let _guard = EnvGuard::set(
            "DUOPULSE_ADBLOCK_LISTS",
            "a=C:\\tmp\\a.txt;b=https://x.test/b.txt",
        );
        let defs = list_defs();
        assert_eq!(
            defs,
            vec![
                ListDef {
                    name: "a".into(),
                    source: "C:\\tmp\\a.txt".into(),
                    trusted: false,
                },
                ListDef {
                    name: "b".into(),
                    source: "https://x.test/b.txt".into(),
                    trusted: false,
                },
            ]
        );
        let _guard = EnvGuard::set("DUOPULSE_ADBLOCK_LISTS", "  ");
        assert!(list_defs().is_empty());
    }

    #[test]
    fn default_lists_trusted_marks() {
        // Решение автора 29.10.2026 (карточка 061): доверие включено только
        // кураторским источникам uBO и нашему compat; EasyList и env-списки
        // (e2e) — без доверия (как в самом uBO)
        let _env = ENV_LOCK.lock().unwrap();
        std::env::remove_var("DUOPULSE_ADBLOCK_LISTS");
        let defs = list_defs();
        let by_name = |n: &str| defs.iter().find(|d| d.name == n).map(|d| d.trusted);
        assert_eq!(
            by_name("ublock-ads"),
            Some(true),
            "uBO-кураторский список доверен"
        );
        assert_eq!(by_name("duopulse-compat"), Some(true), "compat доверен");
        assert_eq!(
            by_name("duopulse-quickfix"),
            Some(true),
            "quickfix доверен (карточка 069)"
        );
        assert_eq!(by_name("easylist"), Some(false), "EasyList — без доверия");
    }

    /// Запрещённые в тестах гонки с другими тестами env-мутации: Rust-тесты
    /// в одном крейте идут последовательно (по умолчанию), но переменную
    /// чистим сразу.
    struct EnvGuard;
    impl EnvGuard {
        fn set(k: &str, v: &str) -> Self {
            std::env::set_var(k, v);
            EnvGuard
        }
    }
    impl Drop for EnvGuard {
        fn drop(&mut self) {
            std::env::remove_var("DUOPULSE_ADBLOCK_LISTS");
        }
    }

    #[test]
    fn cache_roundtrip_file_source_builds_engine() {
        let _env = ENV_LOCK.lock().unwrap();
        let dir =
            std::env::temp_dir().join(format!("duopulse-adblock-cache-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let list = dir.join("list.txt");
        std::fs::write(&list, "! заголовок\n/alwaysblocked/*\n").unwrap();

        let _guard = EnvGuard::set("DUOPULSE_ADBLOCK_LISTS", &format!("t={}", list.display()));
        let profile = dir.join("profile");
        std::fs::create_dir_all(&profile).unwrap();
        let s = AdblockService::new(&profile);
        s.refresh_lists(false);

        let st = s.status();
        assert!(st.ready, "движок построен из файлового источника");
        assert_eq!(st.lists.len(), 1);
        assert_eq!(st.lists[0].rules, 1, "комментарий не считается правилом");
        assert!(st.lists[0].error.is_none(), "{:?}", st.lists[0].error);
        assert!(s.should_block(None, "https://any.test/alwaysblocked/ad.js", "script", None));
        assert!(!s.should_block(None, "https://any.test/ok.js", "script", None));

        // кэш записан: текст, мета, скомпилированный движок
        assert!(profile.join("filters").join("t.txt").exists());
        assert!(profile.join("filters").join("engine.bin").exists());
        assert!(profile.join("filters").join("meta.json").exists());

        // повторный проход подхватывает compiled-кэш (digest не изменился)
        let s2 = AdblockService::new(&profile);
        s2.refresh_lists(false);
        assert!(s2.status().ready);
        assert!(s2.should_block(None, "https://any.test/alwaysblocked/ad.js", "script", None));

        // смена списка (digest) → пересборка движка
        std::fs::write(&list, "! v2\n/alwaysblocked/*\n/second/*\n").unwrap();
        let s3 = AdblockService::new(&profile);
        s3.refresh_lists(true);
        let st3 = s3.status();
        assert_eq!(st3.lists[0].rules, 2);
        assert!(s3.should_block(None, "https://any.test/second/x.js", "script", None));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn restore_from_cache_publishes_engine_before_network() {
        // Карточка 077: после перезапуска движок поднимается из кэша ДО
        // сетевого прохода refresh_lists (раньше на время скачивания
        // протухших списков should_block был fail-open — «первая реклама
        // после запуска, после F5 — нет»).
        let _env = ENV_LOCK.lock().unwrap();
        let dir =
            std::env::temp_dir().join(format!("duopulse-adblock-restore-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // первый запуск: файловый источник строит и кэширует движок
        let list = dir.join("list.txt");
        std::fs::write(&list, "/alwaysblocked/*\n").unwrap();
        let _guard = EnvGuard::set("DUOPULSE_ADBLOCK_LISTS", &format!("t={}", list.display()));
        let profile = dir.join("profile");
        std::fs::create_dir_all(&profile).unwrap();
        let s = AdblockService::new(&profile);
        s.refresh_lists(false);
        assert!(s.status().ready, "предусловие: кэш создан");

        // перезапуск: источник — «мертвый» URL, refresh_lists его не скачал бы;
        // restore_from_cache поднимает движок без сети
        let _guard2 = EnvGuard::set(
            "DUOPULSE_ADBLOCK_LISTS",
            "t=https://nonexistent.invalid/list.txt",
        );
        let s2 = AdblockService::new(&profile);
        assert!(!s2.status().ready, "до restore движка ещё нет");
        s2.restore_from_cache();
        assert!(s2.status().ready, "карточка 077: движок из кэша без сети");
        assert!(s2.should_block(None, "https://any.test/alwaysblocked/ad.js", "script", None));
        assert!(!s2.should_block(None, "https://any.test/ok.js", "script", None));
        // статусы списков заполнены из кэша, а не «список ещё не загружен»
        let st = s2.status();
        assert_eq!(st.lists.len(), 1);
        assert_eq!(st.lists[0].rules, 1);
        assert!(st.lists[0].error.is_none(), "{:?}", st.lists[0].error);

        // пустой кэш (первый запуск): restore честно оставляет движок None
        let fresh = dir.join("fresh-profile");
        std::fs::create_dir_all(&fresh).unwrap();
        let s3 = AdblockService::new(&fresh);
        s3.restore_from_cache();
        assert!(!s3.status().ready, "без кэша движок ждёт сеть, как раньше");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn partial_lists_still_build_engine_when_none() {
        let _env = ENV_LOCK.lock().unwrap();
        let dir =
            std::env::temp_dir().join(format!("duopulse-adblock-partial-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let good = dir.join("good.txt");
        std::fs::write(&good, "/alwaysblocked/*\n").unwrap();
        let missing = dir.join("no-such-file.txt");

        // один источник доступен, второй нет: движок строится из того, что есть
        let _guard = EnvGuard::set(
            "DUOPULSE_ADBLOCK_LISTS",
            &format!("g={};m={}", good.display(), missing.display()),
        );
        let profile = dir.join("profile");
        std::fs::create_dir_all(&profile).unwrap();
        let s = AdblockService::new(&profile);
        s.refresh_lists(false);

        let st = s.status();
        assert!(st.ready, "частичная доступность не оставляет без движка");
        assert_eq!(st.lists.len(), 2);
        assert!(
            st.lists
                .iter()
                .find(|l| l.name == "m")
                .unwrap()
                .error
                .is_some(),
            "недоступный источник помечен ошибкой"
        );
        assert!(s.should_block(None, "https://any.test/alwaysblocked/ad.js", "script", None));

        // источник ожил + force — движок пересобирается полным
        std::fs::write(&missing, "/second/*\n").unwrap();
        s.refresh_lists(true);
        let st2 = s.status();
        assert!(st2.ready);
        assert!(
            st2.lists.iter().all(|l| l.error.is_none()),
            "{:?}",
            st2.lists
        );
        assert!(s.should_block(None, "https://any.test/second/x.js", "script", None));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn count_rules_ignores_comments_and_blanks() {
        assert_eq!(count_rules("! c\n\n  \n[AdGuard]\na=b\nc\n# meta\n"), 3);
    }

    // --- задача 2.2: косметическая фильтрация --------------------------------

    #[test]
    fn cosmetic_hostname_specific_and_misc_generic() {
        let s = service();
        s.set_engine(engine(&[
            "example.com##.site-ad",
            "other.test##.wrong-host",
            "##.generic-ad",
            "###generic-ad-id",
            "##div.misc-ad",
        ]));
        let res = s.cosmetic_resources("https://example.com/page");
        assert!(res.active && res.ready && !res.generichide);
        assert!(res.hide.contains(&".site-ad".to_string()));
        assert!(
            res.hide.contains(&"div.misc-ad".to_string()),
            "misc-generic селекторы приходят сразу (не keyed class/id): {:?}",
            res.hide
        );
        assert!(
            !res.hide.contains(&".wrong-host".to_string()),
            "чужой хост не действует"
        );
        assert!(
            !res.hide
                .iter()
                .any(|h| h.starts_with(".generic-ad") || h.starts_with("#generic")),
            "простые generic class/id — отдельным запросом по DOM, не здесь: {:?}",
            res.hide
        );

        // generic по классам/идам, реально присутствующим на странице
        let sel = s.cosmetic_generic_selectors(
            "https://example.com/page",
            &["generic-ad".into(), "clean".into()],
            &["generic-ad-id".into()],
        );
        assert_eq!(
            sel,
            vec!["#generic-ad-id".to_string(), ".generic-ad".to_string()],
            "чистые классы/иды не матчатся"
        );
    }

    #[test]
    fn cosmetic_complex_generic_keyed_by_class() {
        let s = service();
        s.set_engine(engine(&["##.e2e-complex > span"]));
        // комплексное generic-правило всплывает, только когда класс есть в DOM
        assert!(s
            .cosmetic_generic_selectors("https://a.test/", &[], &[])
            .is_empty());
        assert_eq!(
            s.cosmetic_generic_selectors("https://a.test/", &["e2e-complex".into()], &[]),
            vec![".e2e-complex > span".to_string()]
        );
    }

    #[test]
    fn cosmetic_e2e_fixture_full_set() {
        // Полный набор e2e/adblock/cosmetic-fixture.txt + все классы/иды стенда:
        // regression на взаимодействие правил внутри одного движка.
        let s = service();
        s.set_engine(engine(&[
            "##.e2e-generic-class",
            "###e2e-generic-id",
            "##.e2e-complex > span",
            "##div[class=\"e2e-misc\"]",
            "##.e2e-exempt-ad",
            "##.e2e-late-ad",
            "127.0.0.1##.e2e-site-ad",
            "127.0.0.1#@#.e2e-exempt-ad",
        ]));
        let classes: Vec<String> = [
            "content",
            "e2e-complex",
            "e2e-generic-class",
            "e2e-misc",
            "e2e-site-ad",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let ids: Vec<String> = ["e2e-generic-id", "result"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let sel = s.cosmetic_generic_selectors("http://127.0.0.1:8895/", &classes, &ids);
        assert_eq!(
            sel,
            vec![
                "#e2e-generic-id".to_string(),
                ".e2e-complex > span".to_string(),
                ".e2e-generic-class".to_string(),
            ],
            "unhide-исключение гасит .e2e-exempt-ad; misc — не class/id-keyed"
        );
    }

    #[test]
    fn cosmetic_unhide_exception_blocks_generic() {
        let s = service();
        s.set_engine(engine(&["##.generic-ad", "example.com#@#.generic-ad"]));
        // на хосте с unhide-исключением generic-правило не действует…
        assert!(s
            .cosmetic_generic_selectors("https://example.com/", &["generic-ad".into()], &[])
            .is_empty());
        // …на остальных — действует
        assert_eq!(
            s.cosmetic_generic_selectors("https://other.test/", &["generic-ad".into()], &[]),
            vec![".generic-ad".to_string()]
        );
    }

    #[test]
    fn cosmetic_generichide_suppresses_generic() {
        let s = service();
        s.set_engine(engine(&[
            "@@||example.com^$generichide",
            "##div.misc-ad",
            "example.com##.site-ad",
        ]));
        let res = s.cosmetic_resources("https://example.com/");
        assert!(res.generichide, "$generichide-исключение распознано");
        assert!(
            res.hide.contains(&".site-ad".to_string()),
            "host-специфичные действуют и при $generichide"
        );
        assert!(
            !res.hide.contains(&"div.misc-ad".to_string()),
            "misc-generic подавлен $generichide"
        );
    }

    #[test]
    fn cosmetic_disabled_site_exception_and_not_ready() {
        let s = service(); // движка ещё нет
        let res = s.cosmetic_resources("https://a.test/");
        assert!(res.active && !res.ready && res.hide.is_empty());

        s.set_engine(engine(&["##.ad"]));
        {
            let mut g = s.inner.lock().unwrap();
            g.enabled = false;
        }
        let res = s.cosmetic_resources("https://a.test/");
        assert!(!res.active, "глобальный тумблер выключен — скрывать нечего");

        {
            let mut g = s.inner.lock().unwrap();
            g.enabled = true;
            g.site_exceptions.insert("a.test".into());
        }
        let res = s.cosmetic_resources("https://a.test/");
        assert!(!res.active, "сайт в исключениях — косметики нет");
        assert!(s
            .cosmetic_generic_selectors("https://a.test/", &["ad".into()], &[])
            .is_empty());
    }

    // --- карточка duopulse-043: скриптлеты ##+js --------------------------------

    /// Движок с правилами и ресурсным набором (как строит refresh_lists).
    fn scriptlet_engine(rules: &[&str]) -> Engine {
        let mut e = Engine::from_rules(rules.iter().copied(), ParseOptions::default());
        e.use_resources(scriptlet_resources().iter().cloned());
        e
    }

    #[test]
    fn scriptlet_resources_embedded_set_is_valid() {
        let res = scriptlet_resources();
        assert!(
            res.len() > 90,
            "набор из бинарника разбирается и полный: {}",
            res.len()
        );
        let mut names = std::collections::BTreeSet::new();
        let mut aliases = std::collections::BTreeSet::new();
        for r in res {
            assert!(
                r.name.ends_with(".js") && !r.name.is_empty(),
                "{:?}",
                r.name
            );
            assert!(!names.contains(&r.name), "дубль имени {}", r.name);
            names.insert(r.name.clone());
            for a in &r.aliases {
                assert!(!aliases.contains(a), "дубль алиаса {a}");
                aliases.insert(a.clone());
            }
        }
        // топ-скриптлеты живого uBO filters.txt (журнал карточки 043)
        for needed in [
            "aopr.js",
            "acs.js",
            "set.js",
            "aeld.js",
            "nostif.js",
            "aopw.js",
            "nowoif.js",
            "nobab.js",
            "json-prune.js",
            "no-fetch-if.js",
        ] {
            assert!(
                names.contains(needed) || aliases.contains(needed),
                "нет {needed}"
            );
        }
    }

    #[test]
    fn scriptlet_rule_injects_function_call_with_args() {
        let s = service();
        s.set_engine(scriptlet_engine(&[
            "127.0.0.1##+js(set-constant, player.adFlag, yes)",
            "example.com##+js(aopr, atob)",
        ]));
        let res = s.cosmetic_resources("http://127.0.0.1:8895/page");
        assert!(res.active && res.ready);
        // function-style: определение функции + вызов с аргументами правила
        assert!(
            res.injected_script.contains("function setConstant("),
            "нет определения функции"
        );
        assert!(
            res.injected_script
                .contains(r#"setConstant("player.adFlag", "yes")"#),
            "нет вызова с аргументами: {}",
            &res.injected_script[..res.injected_script.len().min(300)]
        );
        // чужой хост — ничего
        let other = s.cosmetic_resources("https://other.test/");
        assert!(other.injected_script.is_empty());
        // алиас-форма правила (aopr на example.com)
        let aliased = s.cosmetic_resources("https://example.com/x");
        assert!(aliased
            .injected_script
            .contains("abortOnPropertyRead(\"atob\")"));
    }

    #[test]
    fn scriptlet_multihost_ubo_youtube_rule_injects() {
        // дословные правила живого uBO filters.txt (мультихостовое условие +
        // короткий алиас set + магическое значение undefined)
        let s = service();
        s.set_engine(scriptlet_engine(&[
            "m.youtube.com,music.youtube.com,tv.youtube.com,www.youtube.com,youtubekids.com,youtube-nocookie.com##+js(set, ytInitialPlayerResponse.playerAds, undefined)",
            "m.youtube.com,music.youtube.com,tv.youtube.com,www.youtube.com,youtubekids.com,youtube-nocookie.com##+js(set, ytInitialPlayerResponse.adSlots, undefined)",
            "m.youtube.com,music.youtube.com,tv.youtube.com,www.youtube.com,youtubekids.com,youtube-nocookie.com##+js(json-prune, playerResponse.adPlacements playerResponse.playerAds playerResponse.adSlots adPlacements playerAds adSlots important)",
        ]));
        let res = s.cosmetic_resources("https://www.youtube.com/watch?v=x");
        assert!(res.active && res.ready);
        assert!(
            res.injected_script.contains("function setConstant("),
            "нет setConstant: {}",
            &res.injected_script[..res.injected_script.len().min(200)]
        );
        assert!(
            res.injected_script
                .contains(r#"setConstant("ytInitialPlayerResponse.playerAds", "undefined")"#),
            "нет вызова с undefined: {}",
            &res.injected_script[..res.injected_script.len().min(300)]
        );
        assert!(
            res.injected_script.contains("function jsonPrune("),
            "нет jsonPrune"
        );
        // хост вне списка — ничего
        let other = s.cosmetic_resources("https://example.com/");
        assert!(other.injected_script.is_empty());
    }

    #[test]
    fn scriptlet_trusted_requires_permission() {
        let s = service();
        s.set_engine(scriptlet_engine(&[
            "127.0.0.1##+js(trusted-set-cookie, a, b)",
        ]));
        let res = s.cosmetic_resources("http://127.0.0.1:8895/");
        // ParseOptions::default() (untrusted) — trusted-* не инъенцируется
        assert!(
            res.injected_script.is_empty(),
            "trusted-скриптлет без доверия не должен попадать в инъекцию"
        );
    }

    #[test]
    fn trusted_scriptlet_injects_with_granted_permission() {
        // Карточка 050: механизм per-list-доверия (FilterSet + PermissionMask,
        // refresh_lists) — живые правила trusted-replace-xhr-response uBO
        // инъенцируются, когда списку выданы trusted-права парсинга
        let mut set = adblock::lists::FilterSet::new(false);
        set.add_filters(
            [r#"www.youtube.com##+js(trusted-replace-xhr-response, '"adSlots"', '"no_ads"', /player?/)"#],
            ParseOptions {
                permissions: adblock::resources::PermissionMask::from_bits(1),
                ..ParseOptions::default()
            },
        );
        let mut engine = Engine::from_filter_set(set, true);
        engine.use_resources(scriptlet_resources().iter().cloned());
        let s = service();
        s.set_engine(engine);
        let res = s.cosmetic_resources("https://www.youtube.com/watch?v=x");
        assert!(
            res.injected_script.contains("trustedReplaceXhrResponse"),
            "trusted-скриптлет инъенцируется с правами: {}",
            &res.injected_script[..res.injected_script.len().min(200)]
        );
    }

    // --- карточка duopulse-069: rpnt-порт (trusted-replace-node-text) ---------

    #[test]
    fn quickfix_prevent_dom_bypass_injected_on_youtube() {
        // Карточка duopulse-075: живые правила quick-fixes
        // `##+js(trusted-prevent-dom-bypass, Node.prototype.appendChild, fetch|Request)`
        // были мертвы — ресурса не было ни в пакете, ни у нас. Порт
        // (scripts/prevent-dom-bypass-scriptlet.js) подключён конвертером:
        // правила инъецируются на YouTube (анти-байпас about:blank iframe).
        let mut set = adblock::lists::FilterSet::new(false);
        set.add_filters(
            QUICKFIX_RULES.lines(),
            ParseOptions {
                permissions: adblock::resources::PermissionMask::from_bits(1),
                ..ParseOptions::default()
            },
        );
        let mut engine = Engine::from_filter_set(set, true);
        engine.use_resources(scriptlet_resources().iter().cloned());
        let s = service();
        s.set_engine(engine);
        let res = s.cosmetic_resources("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
        assert!(
            res.injected_script
                .matches("trustedPreventDOMBypass(")
                .count()
                >= 2,
            "оба trusted-prevent-dom-bypass правила quickfix инъецируются (fetch и Request): {}",
            &res.injected_script[..res.injected_script.len().min(300)]
        );
        // Внутри порта — семантика uBO: делегирование пропатченного метода
        // родителя встроенному контексту и замена контекста целиком.
        assert!(res.injected_script.contains("contentWindow"));
        assert!(res.injected_script.contains("[object Window]"));
    }

    #[test]
    fn quickfix_servercontract_rpnt_injected_on_youtube() {
        // Встроенный quickfix-снапшот (QUICKFIX_RULES, тот же trusted-режим,
        // что выдаётся списку duopulse-quickfix в refresh_lists): гигантское
        // правило serverContract инъецируется в injected_script — ранний
        // doc-start-канал (cosmetic.js) исполнит его до инлайн-скриптов
        // страницы, до чтения ytInitialPlayerResponse.
        let mut set = adblock::lists::FilterSet::new(false);
        set.add_filters(
            QUICKFIX_RULES.lines(),
            ParseOptions {
                permissions: adblock::resources::PermissionMask::from_bits(1),
                ..ParseOptions::default()
            },
        );
        let mut engine = Engine::from_filter_set(set, true);
        engine.use_resources(scriptlet_resources().iter().cloned());
        let s = service();
        s.set_engine(engine);
        let res = s.cosmetic_resources("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
        let _ = std::fs::write(
            std::env::temp_dir().join("duopulse-rpnt-injected.js"),
            &res.injected_script,
        );
        assert!(
            res.injected_script.contains("trustedReplaceNodeText("),
            "rpnt-правило quickfix инъецируется на YouTube: {}",
            &res.injected_script[..res.injected_script.len().min(300)]
        );
        // Replacement дошёл целиком (экранирование запятых `\,` из списка
        // снято движком — normalize_arg): ключевые фрагменты замены на месте,
        // включая $1-подстановку и НЕэкранированную запятую в хвосте.
        for needle in [
            "serverContract",
            "sedCount",
            "js_ld",
            "})();$1",
            "Promise.prototype.then,i)})();$1",
        ] {
            assert!(
                res.injected_script.contains(needle),
                "аргументы правила дошли до инъекции: нет {needle:?}"
            );
        }
        let other = s.cosmetic_resources("https://example.com/");
        assert!(
            !other.injected_script.contains("trustedReplaceNodeText"),
            "правило хост-специфично для www.youtube.com"
        );
    }

    #[test]
    fn rpnt_alias_requires_trusted_list() {
        // uBO-алиас rpnt замаплен на trusted-replace-node-text (базового
        // replace-node-text в пакете @adguard/scriptlets нет, карточка 069):
        // из недоверенных списков (EasyList, env-списки e2e) замены с
        // произвольным JS на страницу не попадают — PermissionMask.
        let e = scriptlet_engine(&["a.test##+js(rpnt, script, foo, bar)"]);
        let s = service();
        s.set_engine(e);
        let res = s.cosmetic_resources("https://a.test/");
        assert!(
            !res.injected_script.contains("trustedReplaceNodeText"),
            "rpnt из untrusted-списка не инъецируется"
        );
    }

    // --- карточка duopulse-080: двухдвижковая схема (кэш + trusted) --------

    #[test]
    fn serialize_roundtrip_drops_trusted_scriptlets() {
        // Корень 080: serialize_raw adblock-rs 0.9.8 выбрасывает PermissionMask
        // скриптлет-правил (data_format/v0.rs: `for (f, _mask) in bin`),
        // deserialize восстанавливает её пустой — движок из engine.bin терял
        // ВСЕ trusted-скриптлеты uBO (rpnt serverContract, аттестация
        // trusted-edit-inbound-object, trusted-rpfr — ансамбль против SSAI
        // YouTube), и серверный преролл играл в каждой сессии после первой.
        // Тест фиксирует баг библиотеки как факт — почва для split-схемы.
        let texts = vec![(
            "q".to_string(),
            "a.test##+js(rpnt, script, foo, bar)".to_string(),
            true,
        )];
        let engine = trusted_engine_from_texts(&texts).unwrap();
        let s = service();
        s.set_engine(trusted_engine_from_texts(&texts).unwrap());
        let live = s.cosmetic_resources("https://a.test/");
        assert!(
            live.injected_script.contains("trustedReplaceNodeText("),
            "живой движок (из текстов) инъецирует rpnt"
        );
        // тот же движок после serialize→deserialize (путь engine.bin)
        let bytes = engine.serialize_raw().unwrap();
        let mut restored = Engine::default();
        restored.deserialize(&bytes).unwrap();
        restored.use_resources(scriptlet_resources().iter().cloned());
        let s2 = service();
        s2.set_engine(restored);
        let dead = s2.cosmetic_resources("https://a.test/");
        assert!(
            !dead.injected_script.contains("trustedReplaceNodeText("),
            "баг adblock-rs: roundtrip кэша стирает trusted-скриптлеты"
        );
    }

    #[test]
    fn two_engine_scheme_keeps_trusted_rules_over_cache() {
        // Фикс 080: engine.bin — только нетрастед-списки, trusted-движок
        // всегда пересобирается из текстов. После «перезапуска» (кэш +
        // trusted-тексты) trusted-скриптлеты инъецируются, сетевые правила
        // работают из ОБОИХ движков (uBO quick-fixes блокирует SSAI-медиа).
        // Нетрастед-текст trusted-движка не строит (изоляция прав, 050).
        assert!(
            trusted_engine_from_texts(&[("e".into(), "b.test##+js(rpnt, x, y)".into(), false)])
                .is_none(),
            "нетрастед-тексты не дают trusted-движка"
        );
        let s = service();
        // нетрастед-кэш: сетевое правило блокируется основным движком
        let mut cache = Engine::from_rules(["/untrustednet/*"], ParseOptions::default());
        cache.use_resources(scriptlet_resources().iter().cloned());
        s.set_engine(cache);
        // trusted-движок из текстов: rpnt-скриптлет + своё сетевое правило
        let texts = vec![(
            "q".to_string(),
            "a.test##+js(rpnt, script, foo, bar)\n/trustednet/*".to_string(),
            true,
        )];
        s.set_trusted_engine(trusted_engine_from_texts(&texts).unwrap());
        let res = s.cosmetic_resources("https://a.test/");
        assert!(
            res.injected_script.contains("trustedReplaceNodeText("),
            "trusted-скриптлет доезжает через отдельный движок"
        );
        assert!(
            s.should_block(None, "https://a.test/untrustednet/x.js", "script", None),
            "сетевое правило нетрастед-движка работает"
        );
        assert!(
            s.should_block(None, "https://a.test/trustednet/x.js", "script", None),
            "сетевое правило trusted-движка (SSAI-медиа uBO) работает"
        );
    }

    // --- карточка duopulse-072: ансамбль quick-fixes (edit-inbound+rpfr+replace)

    #[test]
    fn quickfix_ensemble_injected_on_youtube() {
        // Полный ансамбль из quickfix-снапшота: 7 правил аттестации
        // trusted-edit-inbound-object (порт uBO 1.75.4) + 4 trusted-rpfr —
        // всё инъецируется в doc-start-канал на YouTube; аргументы доходят
        // целиком (экранирование `\,` движок снимает при парсинге скриптлетов).
        let mut set = adblock::lists::FilterSet::new(false);
        set.add_filters(
            QUICKFIX_RULES.lines(),
            ParseOptions {
                permissions: adblock::resources::PermissionMask::from_bits(1),
                ..ParseOptions::default()
            },
        );
        let mut engine = Engine::from_filter_set(set, true);
        engine.use_resources(scriptlet_resources().iter().cloned());
        let s = service();
        s.set_engine(engine);
        let res = s.cosmetic_resources("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
        let eio_calls = res
            .injected_script
            .matches("trustedEditInboundObject(\"")
            .count();
        assert_eq!(eio_calls, 7, "7 правил edit-inbound инъецируются");
        // ключевые фрагменты живых правил (jsonPath-редакторы, repl, ${now})
        for needle in [
            "attestationRequest",
            "clientScreen",
            "8AUB",
            "YAHI",
            "${now}",
            "#reloadxhr",
            "createCommentParams",
        ] {
            assert!(
                res.injected_script.contains(needle),
                "аргументы edit-inbound дошли: нет {needle:?}"
            );
        }
        // rpfr-варианты adPlacements/adSlots → no_ads. Считаем ВЫЗОВЫ —
        // needle с `("` не задевает определение `…Response(){` в инъекции.
        let rpfr_calls = res
            .injected_script
            .matches("trustedReplaceFetchResponse(\"")
            .count();
        assert_eq!(rpfr_calls, 4, "4 trusted-rpfr-правила инъецируются");
        // host-специфичность: чужой домен — ничего из ансамбля
        let other = s.cosmetic_resources("https://example.com/");
        assert!(!other.injected_script.contains("trustedEditInboundObject"));
        assert!(!other
            .injected_script
            .contains("trustedReplaceFetchResponse"));
    }

    #[test]
    fn edit_inbound_requires_trusted_list() {
        // Скриптлет правит ПРОИЗВОЛЬНЫЕ объекты в вызовах любых методов —
        // из недоверенных списков (env-списки e2e, EasyList) не инъецируется,
        // только trusted-источники (duopulse-quickfix/compat, ublock-ads).
        let e = scriptlet_engine(&[
            "a.test##+js(trusted-edit-inbound-object, JSON.stringify, 0, .a=1)",
        ]);
        let s = service();
        s.set_engine(e);
        let res = s.cosmetic_resources("https://a.test/");
        assert!(
            !res.injected_script.contains("trustedEditInboundObject"),
            "edit-inbound из untrusted-списка не инъецируется"
        );
    }

    #[test]
    fn quickfix_network_replace_rules_parsed() {
        // 8 живых $xhr,1p,replace= правил из quickfix-снапшота разбираются
        // сетевым слоем (replace.rs, карточка 050): adPlacements/adSlots →
        // no_ads на /playlist, /watch, /player, /get_watch. Проверяем сам
        // парсер+матчер (сервис подхватывает те же тексты в refresh_lists).
        let rules = replace::parse_replace_rules(QUICKFIX_RULES);
        assert_eq!(rules.len(), 8, "правил $replace в quickfix-снапшоте");
        assert!(
            rules.iter().all(|r| !r.exception),
            "все правила — рабочие (не @@-исключения)"
        );
        // матч: XHR /player с 1p-источника youtube.com — оба правила
        let player = rules
            .iter()
            .filter(|r| {
                r.matches(
                    "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
                    "xhr",
                    Some("www.youtube.com"),
                )
            })
            .count();
        assert_eq!(player, 2, "adPlacements+adSlots на /player");
        // get_watch (||youtube.com/… — поддомен www матчится)
        let gw = rules
            .iter()
            .filter(|r| {
                r.matches(
                    "https://www.youtube.com/youtubei/v1/get_watch?videoId=x",
                    "xhr",
                    Some("www.youtube.com"),
                )
            })
            .count();
        assert_eq!(gw, 2, "adPlacements+adSlots на /get_watch");
        // не-xhr тип — правила $xhr не действуют
        assert!(!rules.iter().any(|r| {
            r.matches(
                "https://www.youtube.com/youtubei/v1/player?x=1",
                "document",
                Some("www.youtube.com"),
            )
        }));
    }

    // --- карточка duopulse-074: живой quick-fixes, слой fetch/xhr-ответов ---

    /// Движок из текстов с trusted-правами (паттерн тестов 072).
    fn trusted_engine(texts: &[&str]) -> Engine {
        let mut set = adblock::lists::FilterSet::new(false);
        for t in texts {
            set.add_filters(
                t.lines(),
                ParseOptions {
                    permissions: adblock::resources::PermissionMask::from_bits(1),
                    ..ParseOptions::default()
                },
            );
        }
        let mut engine = Engine::from_filter_set(set, true);
        engine.use_resources(scriptlet_resources().iter().cloned());
        engine
    }

    #[test]
    fn quickfix_full_snapshot_injects_response_layer() {
        // Снапшот 074 добавил к ансамблю 072 слой перезаписи fetch/xhr-
        // ответов uBO (json-prune-fetch-response, json-prune-xhr-response,
        // trusted-replace-xhr-response) + анти-байпас (rmnt = remove-node-
        // text, nano-stb = adjust-setTimeout; ресурсы есть в пакете).
        // trusted-prevent-dom-bypass ресурса не имеет — правило инертно
        // (движок пропускает неизвестный скриптлет молча) и остальные
        // инъекции не ломает.
        let s = service();
        s.set_engine(trusted_engine(&[QUICKFIX_RULES]));
        let res = s.cosmetic_resources("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
        // ансамбль 072 жив
        let eio_calls = res
            .injected_script
            .matches("trustedEditInboundObject(\"")
            .count();
        assert_eq!(eio_calls, 7, "7 правил edit-inbound инъецируются");
        let rpfr_calls = res
            .injected_script
            .matches("trustedReplaceFetchResponse(\"")
            .count();
        assert_eq!(rpfr_calls, 4, "4 trusted-rpfr-правила инъецируются");
        // слой 074: перезапись ответов
        let fetch_prune = res
            .injected_script
            .matches("jsonPruneFetchResponse(\"")
            .count();
        assert!(fetch_prune >= 3, "json-prune-fetch-response: {fetch_prune}");
        let xhr_prune = res
            .injected_script
            .matches("jsonPruneXhrResponse(\"")
            .count();
        assert!(xhr_prune >= 1, "json-prune-xhr-response: {xhr_prune}");
        let xhr_replace = res
            .injected_script
            .matches("trustedReplaceXhrResponse(\"")
            .count();
        // 2 правила www.youtube.com (третье — tv.youtube.com, ниже)
        assert!(
            xhr_replace >= 2,
            "trusted-replace-xhr-response: {xhr_replace}"
        );
        let tv = s.cosmetic_resources("https://tv.youtube.com/");
        assert!(
            tv.injected_script
                .matches("trustedReplaceXhrResponse(\"")
                .count()
                >= 1,
            "tv.youtube-вариант инъецируется на tv"
        );
        // анти-байпас (алиасы пакета)
        assert!(
            res.injected_script.matches("removeNodeText(\"").count() >= 1,
            "rmnt → remove-node-text"
        );
        assert!(
            res.injected_script.matches("adjustSetTimeout(\"").count() >= 1,
            "nano-stb → adjust-setTimeout"
        );
        // сайт-специфичность слоя
        let other = s.cosmetic_resources("https://example.com/");
        assert!(!other.injected_script.contains("trustedReplaceXhrResponse"));
        assert!(!other.injected_script.contains("jsonPruneFetchResponse"));
    }

    #[test]
    fn compat_exception_neutralizes_firefox_json_prune() {
        // Живой quick-fixes несёт клиентскую adSlots-обрезку ТОЛЬКО в
        // env_firefox-ветке (json-prune … legacyImportant); наш парсер
        // директивы !#if не понимает (это комментарий) — правило
        // активировалось бы. Точное исключение в compat гасит его (линия
        // 044: клиентская adSlots-обрезка ломает SABR-хендшейк в DuoPulse).
        let live_rule = "youtube.com##+js(json-prune, playerResponse.adPlacements playerResponse.playerAds playerResponse.adSlots adPlacements playerAds adSlots legacyImportant)";
        let s = service();
        s.set_engine(trusted_engine(&[live_rule, COMPAT_RULES]));
        let res = s.cosmetic_resources("https://www.youtube.com/watch?v=x");
        assert!(
            !res.injected_script.contains("legacyImportant"),
            "правило погашено исключением compat"
        );
        // контроль механизма: без compat-исключения правило активно
        let s2 = service();
        s2.set_engine(trusted_engine(&[live_rule]));
        let res2 = s2.cosmetic_resources("https://www.youtube.com/watch?v=x");
        assert!(
            res2.injected_script.contains("legacyImportant"),
            "без исключения json-prune инъецируется"
        );
    }

    #[test]
    fn compat_ssai_media_not_blocked_after_200() {
        // duopulse-200: сетевое правило uBO quick-fixes #29059 (SSAI-медиа с
        // неправдоподобным expire) удалено из compat и погашено код-уровневым
        // исключением is_youtube_media: блок ад-медиа вешал плеер (ретраи
        // + непрожигаемый ad-showing + перезагрузки = 80 с до контента),
        // преролл убирает прожиг 089 — ему медиа нужна.
        let s = service();
        s.set_engine(trusted_engine(&[COMPAT_RULES]));
        // в самом compat правила больше нет — проверим текстом
        assert!(
            !COMPAT_RULES.contains("videoplayback?expire"),
            "compat снова несёт expire-правило — оно погашено только кодом"
        );
        for expire in ["2094204800", "5252702204", "1793900000"] {
            assert!(
                !s.should_block(
                    Some("https://www.youtube.com/watch?v=x"),
                    &format!("https://rr5---sn-4g5lznle.googlevideo.com/videoplayback?expire={expire}&mn=sn-x"),
                    "xhr",
                    Some("https://www.youtube.com/"),
                ),
                "медиа с expire={expire} не блокируется"
            );
        }
    }

    #[test]
    fn quickfix_offline_fallback_to_builtin_snapshot() {
        // Живой quick-fixes недоступен, кэша нет (первый запуск без сети,
        // карточка 074): движок строится из встроенного снапшота, а не
        // пустует. Адрес 127.0.0.1:1 — мгновенный отказ соединения.
        let _env = ENV_LOCK.lock().unwrap();
        let dir =
            std::env::temp_dir().join(format!("duopulse-adblock-qf-fb-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let _guard = EnvGuard::set(
            "DUOPULSE_ADBLOCK_LISTS",
            "duopulse-quickfix=http://127.0.0.1:1/qf.txt",
        );
        let profile = dir.join("profile");
        std::fs::create_dir_all(&profile).unwrap();
        let s = AdblockService::new(&profile);
        s.refresh_lists(false);
        let st = s.status();
        assert!(st.ready, "движок построен из снапшот-фолбэка");
        assert_eq!(st.lists.len(), 1);
        assert!(st.lists[0].rules > 0, "в снапшоте есть правила");
        assert!(st.lists[0].error.is_none(), "{:?}", st.lists[0].error);
        // кэш записан текстом снапшота — следующий старт без сети пойдёт в
        // ту же ветку (кэш есть → оффлайн-кэш, не фолбэк)
        assert!(profile
            .join("filters")
            .join("duopulse-quickfix.txt")
            .exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn trusted_rpfr_alias_resolves() {
        // Находка ревизии 061: 2 живых правила trusted-rpfr в filters.txt были
        // мертвы без алиаса — теперь резолвятся в trusted-replace-fetch-response
        // (из доверенного списка).
        let mut set = adblock::lists::FilterSet::new(false);
        set.add_filters(
            ["a.test##+js(trusted-rpfr, /x/, y)"],
            ParseOptions {
                permissions: adblock::resources::PermissionMask::from_bits(1),
                ..ParseOptions::default()
            },
        );
        let mut engine = Engine::from_filter_set(set, true);
        engine.use_resources(scriptlet_resources().iter().cloned());
        let s = service();
        s.set_engine(engine);
        let res = s.cosmetic_resources("https://a.test/");
        assert!(
            res.injected_script.contains("trustedReplaceFetchResponse"),
            "алиас trusted-rpfr резолвится: {}",
            &res.injected_script[..res.injected_script.len().min(200)]
        );
    }

    #[test]
    fn scriptlets_disabled_by_toggle_and_site_exception() {
        let s = service();
        s.set_engine(scriptlet_engine(&["a.test##+js(set-constant, flag, yes)"]));
        {
            let mut g = s.inner.lock().unwrap();
            g.enabled = false;
        }
        let res = s.cosmetic_resources("https://a.test/");
        assert!(
            !res.active && res.injected_script.is_empty(),
            "тумблер выключен — скриптлетов нет"
        );
        {
            let mut g = s.inner.lock().unwrap();
            g.enabled = true;
            g.site_exceptions.insert("a.test".into());
        }
        let res = s.cosmetic_resources("https://a.test/");
        assert!(
            !res.active && res.injected_script.is_empty(),
            "сайт в исключениях — скриптлетов нет"
        );
    }

    // --- карточка duopulse-044: compat-список против SABR-stall ----------------

    /// Дословные YouTube-правила живого uBO filters.txt (uAssets 20–22.10.2026;
    /// оба варианта текста json-prune: до 21.10 — с www, после — без) —
    /// аргументы исключений compat-списка обязаны совпадать с ними до символа.
    const UBO_YOUTUBE_RULES: [&str; 6] = [
        "m.youtube.com,music.youtube.com,tv.youtube.com,www.youtube.com,youtubekids.com,youtube-nocookie.com##+js(set, ytInitialPlayerResponse.playerAds, undefined)",
        "m.youtube.com,music.youtube.com,tv.youtube.com,www.youtube.com,youtubekids.com,youtube-nocookie.com##+js(set, ytInitialPlayerResponse.adPlacements, undefined)",
        "m.youtube.com,music.youtube.com,tv.youtube.com,www.youtube.com,youtubekids.com,youtube-nocookie.com##+js(set, ytInitialPlayerResponse.adSlots, undefined)",
        "m.youtube.com,music.youtube.com,tv.youtube.com,www.youtube.com,youtubekids.com,youtube-nocookie.com##+js(set, playerResponse.adPlacements, undefined)",
        "m.youtube.com,music.youtube.com,tv.youtube.com,www.youtube.com,youtubekids.com,youtube-nocookie.com##+js(json-prune, playerResponse.adPlacements playerResponse.playerAds playerResponse.adSlots adPlacements playerAds adSlots important)",
        "m.youtube.com,music.youtube.com,tv.youtube.com,youtubekids.com,youtube-nocookie.com##+js(json-prune, playerResponse.adPlacements playerResponse.playerAds playerResponse.adSlots adPlacements playerAds adSlots important)",
    ];

    #[test]
    fn compat_neutralizes_adslots_on_all_hosts() {
        let rules: Vec<&str> = UBO_YOUTUBE_RULES
            .iter()
            .copied()
            .chain(COMPAT_RULES.lines())
            .collect();
        let mut e = Engine::from_rules(rules.iter().copied(), ParseOptions::default());
        e.use_resources(scriptlet_resources().iter().cloned());
        let s = service();
        s.set_engine(e);
        // Клиентские adSlots-скриптлеты uBO нейтрализованы на ВСЕХ хостах
        // (карточки 044/050: клиентское вырезание = SABR-stall; преролл
        // снимает сетевой слой $replace на XHR /player — эксперимент 050
        // без исключений на www вернул столл 13–15 с)
        for host in ["www.youtube.com", "m.youtube.com"] {
            let res = s.cosmetic_resources(&format!("https://{host}/watch?v=x"));
            assert!(res.active && res.ready);
            assert!(
                res.injected_script
                    .contains(r#"setConstant("ytInitialPlayerResponse.playerAds", "undefined")"#),
                "{host}: playerAds вырезается клиентски (P-07)"
            );
            assert!(
                !res.injected_script
                    .contains(r#"setConstant("ytInitialPlayerResponse.adSlots", "undefined")"#),
                "{host}: set adSlots нейтрализован"
            );
            assert!(
                !res.injected_script.contains(
                    r#""playerResponse.adPlacements playerResponse.playerAds playerResponse.adSlots adPlacements playerAds adSlots important""#
                ),
                "{host}: json-prune с adSlots нейтрализован"
            );
            // наш json-prune без adSlots действует
            assert!(
                res.injected_script.contains(
                    r#"jsonPrune("playerResponse.adPlacements playerResponse.playerAds adPlacements playerAds")"#
                ),
                "{host}: собственный prune"
            );
        }
        // чужой хост — ничего (как у исходных правил)
        assert!(s
            .cosmetic_resources("https://other.test/")
            .injected_script
            .is_empty());
    }

    // --- карточка duopulse-050: $replace-перезапись ответов -------------------

    #[test]
    fn compat_has_no_network_replace_rules() {
        // $doc-перепись /watch экспериментально убрана (журнал 050): преролл
        // она не убивала (SSAI зашит серверно), задержку самофетча 1,4 МБ
        // добавляла; сетевой слой $replace живёт на живых xhr-правилах uBO
        assert!(replace::parse_replace_rules(COMPAT_RULES).is_empty());
    }

    #[test]
    fn replace_plan_from_lists_toggles_and_counters() {
        let _env = ENV_LOCK.lock().unwrap();
        let dir =
            std::env::temp_dir().join(format!("duopulse-adblock-replace-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let list = dir.join("list.txt");
        std::fs::write(
            &list,
            "/alwaysblocked/*\n||127.0.0.1/replace$xhr,1p,replace=/\"k\"/\"v\"/\n",
        )
        .unwrap();
        let _guard = EnvGuard::set("DUOPULSE_ADBLOCK_LISTS", &format!("t={}", list.display()));
        let profile = dir.join("profile");
        std::fs::create_dir_all(&profile).unwrap();
        let s = AdblockService::new(&profile);
        s.refresh_lists(false);

        // план замен: XHR с 1p-источником на 127.0.0.1
        let plan = s.replace_plan(
            Some("http://127.0.0.1:8895/"),
            "http://127.0.0.1:8895/replace?x=1",
            "xhr",
            Some("http://127.0.0.1:8895/page"),
        );
        let ops = plan.expect("правило совпало");
        assert_eq!(ops.len(), 1);
        // не-xhr тип — правила $xhr не действуют
        assert!(s
            .replace_plan(
                Some("http://127.0.0.1:8895/"),
                "http://127.0.0.1:8895/replace?x=1",
                "document",
                None,
            )
            .is_none());
        // 3p-источник — правило 1p не действует
        assert!(s
            .replace_plan(
                None,
                "http://127.0.0.1:8895/replace?x=1",
                "xhr",
                Some("https://other.test/page"),
            )
            .is_none());
        // чужой путь — нет правил
        assert!(s
            .replace_plan(
                Some("http://127.0.0.1:8895/"),
                "http://127.0.0.1:8895/elsewhere",
                "xhr",
                Some("http://127.0.0.1:8895/page"),
            )
            .is_none());

        // диагностика: счётчики в статусе
        let st = s.status();
        assert_eq!(st.replace_rules, 1);
        assert_eq!(st.replaced_total, 0);
        s.note_replaced();
        s.note_replaced();
        assert_eq!(s.status().replaced_total, 2);

        // тумблер/сайт-исключение гасят перезапись, как и блокировки
        {
            let mut g = s.inner.lock().unwrap();
            g.enabled = false;
        }
        assert!(s
            .replace_plan(
                None,
                "http://127.0.0.1:8895/replace?x=1",
                "xhr",
                Some("http://127.0.0.1:8895/page"),
            )
            .is_none());
        {
            let mut g = s.inner.lock().unwrap();
            g.enabled = true;
            g.site_exceptions.insert("127.0.0.1".into());
        }
        assert!(s
            .replace_plan(
                None,
                "http://127.0.0.1:8895/replace?x=1",
                "xhr",
                Some("http://127.0.0.1:8895/page"),
            )
            .is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn compat_only_with_default_lists() {
        let _env = ENV_LOCK.lock().unwrap();
        let _guard = EnvGuard::set("DUOPULSE_ADBLOCK_LISTS", "a=C:\\tmp\\a.txt");
        assert!(
            !list_defs().iter().any(|d| d.source == COMPAT_SOURCE),
            "env-переопределение (e2e) не тянет compat-список"
        );
        std::env::remove_var("DUOPULSE_ADBLOCK_LISTS");
        let defs = list_defs();
        assert!(defs.iter().any(|d| d.source == COMPAT_SOURCE));
        assert!(
            defs.iter().any(|d| d.name == "duopulse-tubes" && d.source == COMPAT_SOURCE),
            "tubes-список — встроенный (карточка 140)"
        );
        assert!(
            defs.iter().any(|d| d.source == QUICKFIX_URL),
            "quick-fixes — живой URL (карточка 074)"
        );
        assert_eq!(
            defs.iter()
                .filter(|d| builtin_text(&d.name).is_none() && d.source != QUICKFIX_URL)
                .count(),
            DEFAULT_LISTS.len(),
            "сетевые списки не задвоены"
        );
    }

    // --- ранний синхронный канал (карточка 044) --------------------------------

    #[test]
    fn early_endpoint_serves_active_resources_and_gates() {
        let s = service();
        // движка ещё нет → active+not-ready: скрипт остаётся на async-пути
        let (status, body) = early_response_for(
            "/duopulse-cosmetic?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3Dx",
            &s,
        );
        assert_eq!(status, "200 OK");
        assert!(
            body.contains(r#""active":true"#) && body.contains(r#""ready":false"#),
            "{body}"
        );

        s.set_engine(scriptlet_engine(&[
            "www.youtube.com##+js(set, ytInitialPlayerResponse.playerAds, undefined)",
            "www.youtube.com##.mastad",
        ]));
        let (_, body) = early_response_for(
            "/duopulse-cosmetic?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3Dx",
            &s,
        );
        assert!(
            body.contains(r#""active":true"#) && body.contains(r#""ready":true"#),
            "{body}"
        );
        assert!(
            body.contains("ytInitialPlayerResponse.playerAds"),
            "код скриптлета в ответе: {body}"
        );
        assert!(
            body.contains(".mastad"),
            "селекторы скрытия в ответе: {body}"
        );

        // выключенный блокировщик — active=false (тумблер действует на
        // следующий документ без гонок)
        {
            let mut g = s.inner.lock().unwrap();
            g.enabled = false;
        }
        let (_, body) = early_response_for(
            "/duopulse-cosmetic?url=https%3A%2F%2Fwww.youtube.com%2Fwatch",
            &s,
        );
        assert!(body.contains(r#""active":false"#), "{body}");
    }

    #[test]
    fn early_endpoint_rejects_bad_paths_and_schemes() {
        let s = service();
        let (status, _) = early_response_for("/duopulse-cosmetic?url=ftp%3A%2F%2Fx", &s);
        assert_eq!(status, "400 Bad Request", "только http(s)");
        let (status, _) = early_response_for("/elsewhere?url=https%3A%2F%2Fa.test", &s);
        assert_eq!(status, "404 Not Found");
        // percent-декодирование: %2F → /, «+» остаётся «+» (encodeURIComponent)
        assert_eq!(percent_decode("a%2Fb%3Fc%2Bd%20e"), "a/b?c+d e");
    }

    #[test]
    fn engine_cache_rebuilds_when_resource_digest_changes() {
        // Скомпилированный движок валиден только при совпадении ВСЕХ меток,
        // включая digest ресурсного набора: имитируем engine.json со старым
        // набором меток — load_compiled обязан отказаться от кэша.
        let dir =
            std::env::temp_dir().join(format!("duopulse-adblock-scriptlet-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let filters = dir.join("filters");
        std::fs::create_dir_all(&filters).unwrap();
        let mut digests = vec![1u64];
        digests.push(digest(SCRIPTLETS_JSON));
        write_compiled(&filters, b"stale", &digests[..digests.len() - 1]);
        assert!(
            load_compiled(&filters, &digests).is_none(),
            "старые метки (без digest скриптлетов) не принимаются"
        );
        write_compiled(&filters, b"stale", &digests);
        // байты не движка — deserialize не пройдёт, но метки уже с digest
        assert!(load_compiled(&filters, &digests).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    // --- duopulse-144: мобильные помощники (тип запроса, JS-обёртка) --------

    #[test]
    fn guess_request_type_main_frame_is_document() {
        assert_eq!(guess_request_type("https://x.test/a?b.js", None, true), "document");
    }

    #[test]
    fn guess_request_type_by_extension_and_accept() {
        assert_eq!(guess_request_type("https://x.test/app.JS?q=1", None, false), "script");
        assert_eq!(guess_request_type("https://x.test/a.css#frag", None, false), "stylesheet");
        assert_eq!(guess_request_type("https://x.test/i.webp", None, false), "image");
        assert_eq!(guess_request_type("https://x.test/v.m3u8", None, false), "media");
        // без расширения — Accept-заголовок
        assert_eq!(guess_request_type("https://x.test/gen", Some("image/*"), false), "image");
        assert_eq!(
            guess_request_type("https://x.test/api", Some("application/json"), false),
            "other"
        );
        // ничто не подошло — other: правила без $типа продолжают матчиться
        assert_eq!(guess_request_type("https://x.test/path", None, false), "other");
    }

    #[test]
    fn cosmetic_script_wraps_scriptlets_and_hide() {
        let empty = CosmeticResources {
            active: true,
            ready: true,
            hide: vec![],
            generichide: false,
            injected_script: String::new(),
        };
        assert_eq!(cosmetic_script_from(&empty), "");
        let res = CosmeticResources {
            active: true,
            ready: true,
            hide: vec!["#ad".into(), "#banner .x".into()],
            generichide: false,
            injected_script: "try{noop()}catch(e){}".into(),
        };
        let js = cosmetic_script_from(&res);
        assert!(js.starts_with("(function(){try{"));
        assert!(js.contains("try{noop()}catch(e){}"));
        // селекторы — JSON-литералом (экранировано serde, не руками)
        assert!(js.contains(r##"["#ad","#banner .x"].join(',')+'{display:none!important}'"##));
        assert!(js.ends_with("}catch(e){}})();"));
    }

    // --- duopulse-314: самообучение (learned-движок) ----------------------------

    /// Сервис с ЛИЧНЫМ каталогом на тест (learned-файл пишем — общий каталог
    /// параллельных тестов одного pid конфликтовал бы).
    fn learned_service(name: &str) -> AdblockService {
        let _env = ENV_LOCK.lock().unwrap();
        let dir = std::env::temp_dir().join(format!(
            "duopulse-adblock-learn-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::env::remove_var("DUOPULSE_ADBLOCK_LISTS");
        AdblockService::new(&dir)
    }

    #[test]
    fn learned_host_of_canonicalizes_and_validates() {
        assert_eq!(
            learned_host_of("https://Hg.Korotinushka.org:443/cover.png?x=1"),
            Some("hg.korotinushka.org".into())
        );
        assert_eq!(learned_host_of(" ads.adsvelio.com/vast "), Some("ads.adsvelio.com".into()));
        assert_eq!(learned_host_of("blob:https://a.b/uuid"), None); // не http-хост
        assert_eq!(learned_host_of("https://host"), None); // без точки — не домен
        assert_eq!(learned_host_of("bad host.com"), None); // пробел внутри
        assert_eq!(learned_host_of("https://-bad.org/x"), None);
        assert_eq!(learned_host_of("https://a.b*/x"), None); // мусор в метке
    }

    #[test]
    fn learnable_host_guards_site_and_youtube() {
        assert!(!learnable_host("mentalist-hdrezka.net", "mentalist-hdrezka.net"));
        // eTLD+1 страницы: поддомен «рекламы» своего сайта не блокируем
        assert!(!learnable_host("ads.mentalist-hdrezka.net", "mentalist-hdrezka.net"));
        // co.uk-стиль: третья метка с конца
        assert!(!learnable_host("ads.example.co.uk", "example.co.uk"));
        assert!(learnable_host("hg.korotinushka.org", "mentalist-hdrezka.net"));
        // семья YouTube — SSAI-механика 089, доклады лишь шум
        assert!(!learnable_host("rr1---sn-x.googlevideo.com", "some.site"));
        assert!(!learnable_host("www.youtube.com", "some.site"));
    }

    #[test]
    fn learn_ad_hosts_blocks_reported_preroll() {
        let svc = learned_service("preroll");
        let page = "mentalist-hdrezka.net";
        let added = svc.learn_ad_hosts(
            page,
            &["hg.korotinushka.org".into()],
            &["ads.adsvelio.com".into(), "ads.adsvelio.com".into()],
            &[],
        );
        assert_eq!(added, 2, "креатив + VAST, дубль VAST не считается");
        // движков основных нет (списки не качали) — режет именно learned
        assert!(svc.should_block(
            Some(&format!("https://{page}/x")),
            "https://hg.korotinushka.org/cover.png?pn=8",
            "media",
            Some(&format!("https://{page}/x")),
        ));
        assert!(svc.should_block(
            None,
            "https://ads.adsvelio.com/vast?p=39",
            "xhr",
            Some(&format!("https://{page}/x")),
        ));
        // контент не задет: CDN основного видео жив
        assert!(!svc.should_block(
            Some(&format!("https://{page}/x")),
            "https://prx.ukrtelcdn.net/s__lilac/seg:1",
            "xhr",
            Some(&format!("https://{page}/x")),
        ));
        let st = svc.status();
        let learned = st.lists.iter().find(|l| l.name == "duopulse-learned").unwrap();
        assert_eq!(learned.rules, 2);
        assert_eq!(learned.source, "learned:");
        // повтор того же доклада ничего не дописывает
        assert_eq!(
            svc.learn_ad_hosts(page, &["hg.korotinushka.org".into()], &[], &[]),
            0
        );
        assert_eq!(svc.status().lists.iter().find(|l| l.name == "duopulse-learned").unwrap().rules, 2);
    }

    #[test]
    fn learn_ad_hosts_refuses_guards() {
        let svc = learned_service("guards");
        // свой сайт и его поддомен — не учим (сломаем контент)
        assert_eq!(
            svc.learn_ad_hosts(
                "mentalist-hdrezka.net",
                &["mentalist-hdrezka.net".into(), "static.mentalist-hdrezka.net".into()],
                &[],
                &[],
            ),
            0
        );
        // хост длинного контента — негативный кэш, даже если детектор позже
        // принял его за креатив (маркер «Реклама» пережил конец преролла)
        assert_eq!(
            svc.learn_ad_hosts(
                "mentalist-hdrezka.net",
                &["hg.korotinushka.org".into()],
                &[],
                &["prx.ukrtelcdn.net".into()],
            ),
            1
        );
        assert_eq!(
            svc.learn_ad_hosts("mentalist-hdrezka.net", &["prx.ukrtelcdn.net".into()], &[], &[]),
            0
        );
        // белый список сайта: воля хозяина выше самообучения
        {
            let mut guard = svc.inner.lock().unwrap();
            guard.site_exceptions.insert("mentalist-hdrezka.net".into());
        }
        assert_eq!(
            svc.learn_ad_hosts("mentalist-hdrezka.net", &["fresh-ad.host".into()], &[], &[]),
            0
        );
        // выключенный блокировщик не учит (но негативный кэш копит)
        let svc2 = learned_service("off");
        {
            let mut guard = svc2.inner.lock().unwrap();
            guard.enabled = false;
        }
        assert_eq!(
            svc2.learn_ad_hosts("a.site", &["ad.host".into()], &[], &["cdn.long".into()]),
            0
        );
        assert!(!svc2.inner.lock().unwrap().content_hosts.is_empty());
    }

    #[test]
    fn learned_rules_survive_restart() {
        let dir = {
            let _env = ENV_LOCK.lock().unwrap();
            let dir = std::env::temp_dir().join(format!(
                "duopulse-adblock-learn-restart-{}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            std::env::remove_var("DUOPULSE_ADBLOCK_LISTS");
            dir
        };
        {
            let svc = AdblockService::new(&dir);
            assert_eq!(svc.learn_ad_hosts("a.site", &["ad-one.host".into()], &[], &[]), 1);
        }
        // «перезапуск»: новый сервис того же профиля поднимает learned-движок
        let svc = AdblockService::new(&dir);
        let st = svc.status();
        assert_eq!(
            st.lists.iter().find(|l| l.name == "duopulse-learned").unwrap().rules,
            1
        );
        assert!(svc.should_block(None, "https://ad-one.host/x.mp4", "media", Some("https://a.site/")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    // --- duopulse-342: доклад из недоверенной страницы --------------------------

    /// Подделка: сайт A доложил чужой хост — правило обязано действовать
    /// ТОЛЬКО на страницах сайта A (до правки — глобальное `||host^`).
    #[test]
    fn learned_rule_is_scoped_to_reporting_site() {
        let svc = learned_service("scope");
        assert_eq!(
            svc.learn_ad_hosts("site-a.example", &["cdn.site-b.example".into()], &[], &[]),
            1
        );
        let uri = "https://cdn.site-b.example/lib.js";
        // страницы сайта-докладчика — режет (самообучение работает как было)
        assert!(svc.should_block(
            Some("https://site-a.example/page"),
            uri,
            "script",
            Some("https://site-a.example/page")
        ));
        // страницы другого сайта — тот же хост проходит
        assert!(!svc.should_block(
            Some("https://site-b.example/page"),
            uri,
            "script",
            Some("https://site-b.example/page")
        ));
        assert!(!svc.should_block(
            Some("https://www.other.org/page"),
            uri,
            "script",
            Some("https://www.other.org/page")
        ));
        // без источника (ни Referer, ни адреса вкладки) — не режет
        assert!(!svc.should_block(None, uri, "script", None));
    }

    /// Область — eTLD+1 сайта-докладчика (поддомены входят, чужие — нет);
    /// IP и localhost — сами себе сайт (поддомен localhost — тот же сайт);
    /// файл — в новом формате с областью.
    #[test]
    fn learned_scope_is_etld1_ip_or_localhost() {
        let svc = learned_service("scope2");
        assert_eq!(
            svc.learn_ad_hosts("news.example.co.uk", &["ad-net.example".into()], &[], &[]),
            1
        );
        let uri = "https://ad-net.example/vast";
        assert!(svc.should_block(
            Some("https://www.example.co.uk/x"),
            uri,
            "xhr",
            Some("https://www.example.co.uk/x")
        ));
        assert!(!svc.should_block(Some("https://other.co.uk/x"), uri, "xhr", Some("https://other.co.uk/x")));
        assert!(!svc.should_block(
            Some("https://example.co.uk.evil.org/x"),
            uri,
            "xhr",
            Some("https://example.co.uk.evil.org/x")
        ));
        // локальные стенды: localhost и 127.0.0.1 — разные сайты
        assert_eq!(svc.learn_ad_hosts("localhost", &["127.0.0.1".into()], &[], &[]), 1);
        let local = "http://127.0.0.1:8931/ad.mp4";
        assert!(svc.should_block(
            Some("http://localhost:8931/p"),
            local,
            "media",
            Some("http://localhost:8931/p")
        ));
        // поддомен — тот же сайт (семантика $domain=), режется
        assert!(svc.should_block(
            Some("http://b.localhost:8931/p"),
            local,
            "media",
            Some("http://b.localhost:8931/p")
        ));
        assert!(!svc.should_block(
            Some("http://127.0.0.1:8931/p"),
            local,
            "media",
            Some("http://127.0.0.1:8931/p")
        ));
        let text = std::fs::read_to_string(svc.learned_path()).unwrap();
        assert!(text.contains("||ad-net.example^$domain=example.co.uk"), "{text}");
        assert!(text.contains("||127.0.0.1^$domain=localhost"), "{text}");
    }

    /// Сайт доклада = адрес вкладки Core: поле «page» ему обязано совпасть.
    #[test]
    fn learn_report_page_must_match_tab_url() {
        let svc = learned_service("trust");
        let hosts = ["cdn.victim.example".into()];
        // поддельный доклад от имени чужого сайта — отброшен
        assert_eq!(
            svc.learn_ad_hosts_report(
                Some("victim.example"),
                Some("https://site-a.example/page"),
                &hosts,
                &[],
                &["x.y.z".into()]
            ),
            0
        );
        assert_eq!(
            svc.learn_ad_hosts_report(
                Some("https://www.victim.example/"),
                Some("https://site-a.example/"),
                &hosts,
                &[],
                &[]
            ),
            0
        );
        assert_eq!(svc.learn_ad_hosts_report(None, Some("https://site-a.example/"), &hosts, &[], &[]), 0);
        assert_eq!(svc.learn_ad_hosts_report(Some("site-a.example"), None, &hosts, &[], &[]), 0);
        // отброшенный доклад не оставляет и «контента» в негативном кэше
        assert!(svc.inner.lock().unwrap().content_hosts.is_empty());
        assert!(svc.status().learned.is_empty());
        // свой сайт (www снят, путь и схема не мешают) — учится
        assert_eq!(
            svc.learn_ad_hosts_report(
                Some("site-a.example"),
                Some("https://www.site-a.example/watch?x=1"),
                &hosts,
                &[],
                &[]
            ),
            1
        );
        assert_eq!(svc.status().learned[0].site, "site-a.example");
        // порт — не часть сайта: детектор шлёт location.host (на нестандартном
        // порту — с портом), вкладка — полный URL; чужой порт того же хоста —
        // тот же сайт
        assert_eq!(
            svc.learn_ad_hosts_report(
                Some("localhost:8931"),
                Some("http://localhost:8931/preroll.html"),
                &["127.0.0.1".to_string()],
                &[],
                &[]
            ),
            1
        );
        assert_eq!(svc.learn_ad_hosts_report(Some("site-a.example:8443"), Some("https://site-a.example/"), &hosts, &[], &[]), 0, "хост уже выучен");
        assert_eq!(
            svc.learn_ad_hosts_report(Some("site-a.example:8443"), Some("https://site-a.example/"), &["other.host.example".into()], &[], &[]),
            1
        );
        // внутренние схемы сайтом не считаются
        assert_eq!(svc.learn_ad_hosts("about:blank", &["x.y.z".into()], &[], &[]), 0);
        assert_eq!(svc.learn_ad_hosts("chrome-error://chromewebdata/", &["x.y.z".into()], &[], &[]), 0);
    }

    /// Потолки: 25 новых хостов на сайт за сутки, 50 на сайт всего, 200 в
    /// файле (старейшие вытесняются); гигантский доклад читается не весь.
    #[test]
    fn learn_caps_daily_total_and_report_size() {
        let svc = learned_service("caps");
        let hosts = |n: usize, prefix: &str| -> Vec<String> {
            (0..n).map(|i| format!("{prefix}{i}.ad-example.test")).collect()
        };
        // у выученных правил — дата «вчера»: суточный потолок снова свободен
        let age = |svc: &AdblockService| {
            let mut guard = svc.inner.lock().unwrap();
            for e in &mut guard.learned {
                e.date = "2000-01-01".into();
            }
        };
        let fill = |svc: &AdblockService, site: &str, tag: &str| -> usize {
            let n = svc.learn_ad_hosts(site, &hosts(300, tag), &[], &[]);
            age(svc);
            (n + svc.learn_ad_hosts(site, &hosts(300, &format!("{tag}x")), &[], &[])) as usize
        };
        // 300 хостов одним докладом — выучено ровно по суточному потолку
        assert_eq!(
            svc.learn_ad_hosts("site-a.example", &hosts(300, "a"), &[], &[]),
            LEARN_DAILY_PER_SITE as u32
        );
        assert_eq!(svc.status().learned.len(), LEARN_DAILY_PER_SITE);
        // тот же день — сайт исчерпал сутки
        assert_eq!(svc.learn_ad_hosts("site-a.example", &hosts(5, "late"), &[], &[]), 0);
        // на следующий день учит снова — до общего потолка на сайт, дальше никогда
        age(&svc);
        assert_eq!(fill(&svc, "site-a.example", "a2"), LEARN_PER_SITE - LEARN_DAILY_PER_SITE);
        age(&svc);
        assert_eq!(svc.learn_ad_hosts("site-a.example", &hosts(300, "a3"), &[], &[]), 0);
        assert_eq!(
            svc.status().learned.iter().filter(|e| e.site == "site-a.example").count(),
            LEARN_PER_SITE
        );
        // файл общий: 4 сайта по 50 заполняют его целиком, правило пятого
        // вытесняет старейшее (FIFO), длина файла не растёт
        for s in ["b", "c", "d"] {
            assert_eq!(fill(&svc, &format!("site-{s}.example"), s), LEARN_PER_SITE, "сайт {s}");
        }
        let before = svc.status().learned;
        assert_eq!(before.len(), LEARN_TOTAL);
        assert_eq!(before[0].host, "a0.ad-example.test");
        age(&svc);
        assert_eq!(
            svc.learn_ad_hosts("site-z.example", &["z0.ad-example.test".into()], &[], &[]),
            1
        );
        let after = svc.status().learned;
        assert_eq!(after.len(), LEARN_TOTAL);
        assert_eq!(after[0].host, "a1.ad-example.test", "старейшее вытеснено");
        assert_eq!(after.last().unwrap().host, "z0.ad-example.test");
        // вытесненное больше не режет, свежее режет
        assert!(!svc.should_block(
            Some("https://site-a.example/"),
            "https://a0.ad-example.test/x",
            "script",
            Some("https://site-a.example/")
        ));
        assert!(svc.should_block(
            Some("https://site-z.example/"),
            "https://z0.ad-example.test/x",
            "script",
            Some("https://site-z.example/")
        ));
        // потолок файла действует и при чтении
        let text = std::fs::read_to_string(svc.learned_path()).unwrap();
        assert_eq!(parse_learned_text(&text).len(), LEARN_TOTAL);
    }

    /// Негативный кэш контента — по сайту и с потолком: «контент» страницы A
    /// не гасит выучивание прероллов на сайте B; лавина хостов очищает кэш.
    #[test]
    fn content_cache_is_per_site_and_bounded() {
        let svc = learned_service("content");
        assert_eq!(
            svc.learn_ad_hosts("site-a.example", &[], &[], &["cdn.shared.example".into()]),
            0
        );
        // на сайте A хост — контент, учить нельзя
        assert_eq!(svc.learn_ad_hosts("site-a.example", &["cdn.shared.example".into()], &[], &[]), 0);
        // на сайте B тот же хост — преролл: учится (область — сайт B)
        assert_eq!(svc.learn_ad_hosts("site-b.example", &["cdn.shared.example".into()], &[], &[]), 1);
        assert!(!svc.should_block(
            Some("https://site-a.example/"),
            "https://cdn.shared.example/x.mp4",
            "media",
            Some("https://site-a.example/")
        ));
        assert!(svc.should_block(
            Some("https://site-b.example/"),
            "https://cdn.shared.example/x.mp4",
            "media",
            Some("https://site-b.example/")
        ));
        // лавина «контента» с одной страницы: кэш ограничен
        let flood: Vec<String> = (0..CONTENT_HOSTS_MAX * 2).map(|i| format!("h{i}.long-content.test")).collect();
        for chunk in flood.chunks(LEARN_REPORT_MAX) {
            svc.learn_ad_hosts("site-c.example", &[], &[], chunk);
        }
        let cached: usize = svc
            .inner
            .lock()
            .unwrap()
            .content_hosts
            .values()
            .map(std::collections::HashSet::len)
            .sum();
        assert!(cached <= CONTENT_HOSTS_MAX, "кэш вырос до {cached}");
    }

    /// Файл прежних версий (глобальные `||host^`): правило наследует сайт и
    /// дату из комментария и действует только на сайте-источнике; правило
    /// без комментария не загружается; первая допись переписывает файл.
    #[test]
    fn legacy_learned_file_migrates_scoped() {
        let dir = {
            let _env = ENV_LOCK.lock().unwrap();
            let dir = std::env::temp_dir().join(format!("duopulse-adblock-learn-legacy-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(dir.join("filters")).unwrap();
            std::env::remove_var("DUOPULSE_ADBLOCK_LISTS");
            dir
        };
        std::fs::write(
            dir.join("filters").join("duopulse-learned.txt"),
            "! 2026-12-20 преролл на mentalist-hdrezka.net\n\
             ||hg.korotinushka.org^\n\
             ! 2026-12-21 преролл на www.uakinogo.io\n\
             ||ads.uak-cdn.example^\n\
             ||orphan.ad.example^\n",
        )
        .unwrap();
        let svc = AdblockService::new(&dir);
        let st = svc.status();
        assert_eq!(st.learned.len(), 2, "{:?}", st.learned);
        assert_eq!(
            st.learned[0],
            AdblockLearnedInfo {
                host: "hg.korotinushka.org".into(),
                site: "mentalist-hdrezka.net".into(),
                date: "2026-12-20".into(),
            }
        );
        assert_eq!(st.learned[1].site, "uakinogo.io");
        assert_eq!(st.lists.iter().find(|l| l.name == "duopulse-learned").unwrap().rules, 2);
        assert!(svc.should_block(
            Some("https://mentalist-hdrezka.net/1"),
            "https://hg.korotinushka.org/cover.png",
            "image",
            Some("https://mentalist-hdrezka.net/1")
        ));
        assert!(!svc.should_block(
            Some("https://other.site/"),
            "https://hg.korotinushka.org/cover.png",
            "image",
            Some("https://other.site/")
        ));
        assert!(!svc.should_block(
            Some("https://www.uakinogo.io/"),
            "https://orphan.ad.example/x",
            "script",
            Some("https://www.uakinogo.io/")
        ));
        // первая допись переписывает файл новым форматом, сироту не возвращает
        assert_eq!(
            svc.learn_ad_hosts("mentalist-hdrezka.net", &["ads.adsvelio.com".into()], &[], &[]),
            1
        );
        let text = std::fs::read_to_string(dir.join("filters").join("duopulse-learned.txt")).unwrap();
        assert!(text.contains("||hg.korotinushka.org^$domain=mentalist-hdrezka.net"), "{text}");
        assert!(!text.contains("orphan"), "{text}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// «Очистить»: движок, список и файл пропадают и не возвращаются после
    /// перезапуска; повторный доклад учит снова.
    #[test]
    fn clear_learned_resets_rules_engine_and_file() {
        let dir = {
            let _env = ENV_LOCK.lock().unwrap();
            let dir = std::env::temp_dir().join(format!("duopulse-adblock-learn-clear-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            std::env::remove_var("DUOPULSE_ADBLOCK_LISTS");
            dir
        };
        let file = dir.join("filters").join("duopulse-learned.txt");
        {
            let svc = AdblockService::new(&dir);
            assert_eq!(svc.learn_ad_hosts("a.site", &["ad.host".into()], &[], &[]), 1);
            let uri = "https://ad.host/x.mp4";
            assert!(svc.should_block(Some("https://a.site/"), uri, "media", Some("https://a.site/")));
            let st = svc.clear_learned();
            assert!(st.learned.is_empty() && !st.lists.iter().any(|l| l.name == "duopulse-learned"));
            assert!(!svc.should_block(Some("https://a.site/"), uri, "media", Some("https://a.site/")));
            assert!(!file.exists());
            assert_eq!(svc.learn_ad_hosts("a.site", &["ad.host".into()], &[], &[]), 1, "после очистки учит снова");
            assert!(svc.should_block(Some("https://a.site/"), uri, "media", Some("https://a.site/")));
            svc.clear_learned();
        }
        let svc = AdblockService::new(&dir);
        assert!(svc.status().learned.is_empty());
        assert!(!svc.should_block(Some("https://a.site/"), "https://ad.host/x.mp4", "media", Some("https://a.site/")));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

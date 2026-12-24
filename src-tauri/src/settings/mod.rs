//! Полные настройки профиля (задача 5.1, docs/05 §1 src/settings/):
//! settings.json + миграции (docs/05 §1). Канонический доступ к корню файла —
//! здесь (прочие модули прежде держали свои копии чтения/записи ключа);
//! пароль прокси и ключи API в файле не живут — только DPAPI (docs/02 §9).
//!
//! Разделы задачи 5.1: внешний вид (тема; v1 — тёмная фирменная, F-10),
//! поиск (поисковик omnibox по умолчанию), субтитры по умолчанию (язык
//! перевода дефолт-набора Alt+D + стиль плашки для новых вкладок),
//! приватность (очистка истории при выходе). Прокси/VPN, перевод и
//! блокировщик — свои ключи файла (proxy/translate/adblock), страница
//! «Настройки» показывает их в снапшоте settings_all.
//!
//! Миграции: файл без `settingsVersion` — версия 1 (появился с задачей 1.8);
//! каждая миграция — чистая функция корня JSON, применяется цепочкой в
//! `migrate` на старте приложения (до открытия хранилищ). Новые разделы
//! сериализуются с `#[serde(default)]` — их отсутствие валидно и без
//! миграции; миграция нужна переименованиям/переносам значений.

// Профиль (экспорт/импорт всего) — только десктоп-бину: тянет bridge/asr/
// translate/proxy, которых в мобильной либе нет (duopulse-138 включил
// settings в lib.rs ради раздела "ui" — язык интерфейса).
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub mod profile;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::path::Path;

/// Версия схемы settings.json. Несовместимое изменение раздела (переименование
/// поля без умолчания, смена типа) — шаг миграции + bump здесь.
/// v3 (duopulse-085): поисковик по умолчанию YouTube → Google.
/// v4 (duopulse-318): новые дефолты вида плашки субтитров — кегль 100 → 75%,
/// непрозрачность подложки 0,78 → 0,55, плотная рамка вкл → выкл (меняются
/// только прежние дефолты — явно выбранные кегль/непрозрачность не трогаем).
pub const SETTINGS_SCHEMA_VERSION: u32 = 4;

// ---------------------------------------------------------------------------
// Корень файла: каноническое чтение/запись ключей
// ---------------------------------------------------------------------------

/// Прочитать корень settings.json (битый/отсутствующий — пустой объект).
pub fn load_root(dir: &Path) -> serde_json::Value {
    std::fs::read_to_string(dir.join("settings.json"))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_else(|| serde_json::json!({}))
}

/// Записать ключ в корень settings.json, сохранив прочие ключи; предыдущая
/// версия остаётся в settings.json.bak (docs/02 §8 — паттерн всех разделов).
pub fn write_key(dir: &Path, key: &str, value: &serde_json::Value) -> Result<(), String> {
    let path = dir.join("settings.json");
    let mut root = load_root(dir);
    root[key] = value.clone();
    std::fs::create_dir_all(dir).map_err(|e| format!("создать {dir:?}: {e}"))?;
    if path.exists() {
        let _ = std::fs::copy(&path, dir.join("settings.json.bak"));
    }
    let json = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    std::fs::write(&path, json).map_err(|e| format!("записать {path:?}: {e}"))
}

/// Прочитать раздел файла в тип (отсутствие/битый — дефолт типа).
fn load_section<T: for<'de> Deserialize<'de> + Default>(dir: &Path, key: &str) -> T {
    load_root(dir)
        .get(key)
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default()
}

/// Записать раздел (сериализация типа → ключ корня).
fn save_section<T: Serialize>(dir: &Path, key: &str, cfg: &T) -> Result<(), String> {
    let value = serde_json::to_value(cfg).map_err(|e| e.to_string())?;
    write_key(dir, key, &value)
}

// ---------------------------------------------------------------------------
// Миграции (docs/05 §1)
// ---------------------------------------------------------------------------

/// Применить миграции к файлу на старте: цепочка шагов от версии файла до
/// текущей. Идемпотентна (повторный запуск — no-op), пишет только когда
/// что-то изменилось. Возвращает версию до миграции (для журнала).
pub fn migrate(dir: &Path) -> u32 {
    let mut root = load_root(dir);
    let from = root
        .get("settingsVersion")
        .and_then(|v| v.as_u64())
        .unwrap_or(1) as u32;
    if from >= SETTINGS_SCHEMA_VERSION {
        return from;
    }
    let mut version = from;
    while version < SETTINGS_SCHEMA_VERSION {
        match version {
            // v1 → v2 (задача 5.1): появились разделы search/subtitles/
            // appearance/privacy — записываем дефолты, если их ещё нет
            // (serde-умолчания читали бы их и так; явная запись делает файл
            // самодокументированным на чистой машине).
            1 => {
                for (key, default) in [
                    ("search", serde_json::to_value(SearchConfig::default())),
                    (
                        "subtitles",
                        serde_json::to_value(SubtitlesConfig::default()),
                    ),
                    (
                        "appearance",
                        serde_json::to_value(AppearanceConfig::default()),
                    ),
                    ("privacy", serde_json::to_value(PrivacyConfig::default())),
                ] {
                    let default = default.unwrap_or_else(|_| serde_json::json!({}));
                    if root.get(key).is_none() {
                        root[key] = default;
                    }
                }
                version = 2;
            }
            // v2 → v3 (duopulse-085): поисковик по умолчанию — Google (был
            // YouTube). Смену делает только старому дефолту: явно выбранный
            // пользователем движок (bing/duckduckgo/youtube после v3) не
            // трогаем — «google по умолчанию, но сменить можно в настройках».
            2 => {
                if root
                    .get("search")
                    .and_then(|s| s.get("engine"))
                    .and_then(|e| e.as_str())
                    == Some("youtube")
                {
                    root["search"]["engine"] = serde_json::json!("google");
                }
                version = 3;
            }
            // v3 → v4 (duopulse-318): новые дефолты вида плашки субтитров.
            // Как v2 → v3: смену делают только прежним дефолтам — значения,
            // выбранные пользователем (кегль ≠ 100, непрозрачность ≠ 0,78),
            // не трогаем. Рамка: «вкл» была дефолтом с 312 и от явного выбора
            // неотличима — уходит в выкл у всех (хозяин просил рамку по
            // умолчанию выключенной; кто хочет — включит в настройках).
            3 => {
                if let Some(style) = root.get_mut("subtitles").and_then(|s| s.get_mut("style")) {
                    if style.get("fontScalePct").and_then(|v| v.as_u64()) == Some(100) {
                        style["fontScalePct"] = serde_json::json!(75);
                    }
                    if style.get("plateOpacity").and_then(|v| v.as_f64()) == Some(0.78) {
                        style["plateOpacity"] = serde_json::json!(0.55);
                    }
                    if style.get("plateFrame").and_then(|v| v.as_bool()) == Some(true) {
                        style["plateFrame"] = serde_json::json!(false);
                    }
                    // новых полей в старом файле нет — записываем дефолты явно
                    // (файл самодокументируем, как шаг v1 → v2 для разделов)
                    if style.get("plateEnabled").is_none() {
                        style["plateEnabled"] = serde_json::json!(true);
                    }
                    if style.get("platePaddingPct").is_none() {
                        style["platePaddingPct"] = serde_json::json!(50);
                    }
                }
                version = 4;
            }
            // Новые миграции — дописывать шаги сюда, поднимая константу выше.
            _ => unreachable!("миграция v{version} не описана"),
        }
    }
    root["settingsVersion"] = serde_json::json!(SETTINGS_SCHEMA_VERSION);
    let path = dir.join("settings.json");
    if std::fs::create_dir_all(dir).is_ok() {
        if path.exists() {
            let _ = std::fs::copy(&path, dir.join("settings.json.bak"));
        }
        if let Ok(json) = serde_json::to_string_pretty(&root) {
            let _ = std::fs::write(&path, json);
        }
    }
    from
}

// ---------------------------------------------------------------------------
// Поиск: поисковик omnibox по умолчанию (задача 5.1)
// ---------------------------------------------------------------------------

/// Поисковые системы omnibox (задача 5.1): выбор по умолчанию — настройка
/// «Поиск». Префикс — шаблон ссылки с encoded-запросом в конце (omnibox.rs).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum SearchEngine {
    /// Семантика продукта (M0): DuoPulse — браузер про YouTube-субтитры.
    Youtube,
    Google,
    Bing,
    Duckduckgo,
}

impl SearchEngine {
    pub const ALL: [SearchEngine; 4] = [
        SearchEngine::Youtube,
        SearchEngine::Google,
        SearchEngine::Bing,
        SearchEngine::Duckduckgo,
    ];

    pub fn title(self) -> &'static str {
        match self {
            SearchEngine::Youtube => "YouTube",
            SearchEngine::Google => "Google",
            SearchEngine::Bing => "Bing",
            SearchEngine::Duckduckgo => "DuckDuckGo",
        }
    }

    /// Шаблон поисковой ссылки: query (percent-encoded) дописывается в конец.
    pub fn url_prefix(self) -> &'static str {
        match self {
            SearchEngine::Youtube => "https://www.youtube.com/results?search_query=",
            SearchEngine::Google => "https://www.google.com/search?q=",
            SearchEngine::Bing => "https://www.bing.com/search?q=",
            SearchEngine::Duckduckgo => "https://duckduckgo.com/?q=",
        }
    }
}

/// Раздел "search" settings.json.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default, rename_all = "camelCase")]
pub struct SearchConfig {
    pub engine: SearchEngine,
}

impl Default for SearchConfig {
    fn default() -> Self {
        // duopulse-085: по умолчанию Google (прежде YouTube); выбор —
        // настройка «Поиск» на странице настроек.
        Self {
            engine: SearchEngine::Google,
        }
    }
}

pub fn load_search(dir: &Path) -> SearchConfig {
    load_section(dir, "search")
}

pub fn save_search(dir: &Path, cfg: &SearchConfig) -> Result<(), String> {
    save_section(dir, "search", cfg)
}

// ---------------------------------------------------------------------------
// Субтитры по умолчанию (задача 5.1)
// ---------------------------------------------------------------------------

/// Стиль плашки для новых вкладок: значения — та же модель, что в content-
/// оверлее (docs/03 §5); клампы при применении — в content-слое (mergeStyle).
/// Цвета строк/плашки и обводка — карточка duopulse-059; serde(default) на
/// контейнере: старые settings.json без новых полей читаются с дефолтами.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default, rename_all = "camelCase")]
pub struct SubtitlesStyleDefaults {
    /// Масштаб кегля, % (10–300; duopulse-318 — прежде 75–300, дефолт 100).
    pub font_scale_pct: u32,
    /// Гарнитура плашки: Inter | JetBrains Mono | system (карточка 068).
    pub font_family: String,
    /// Позиция плашки: bottom|top.
    pub position: String,
    /// Отступ от края видео, % высоты (0–25).
    pub margin_pct: u32,
    /// Непрозрачность подложки, 0–1 (duopulse-318: от нуля, дефолт 0,55;
    /// прежде 0.2–1, дефолт 0,78).
    pub plate_opacity: f64,
    /// Цвет строки оригинала, hex #rrggbb.
    pub original_color: String,
    /// Цвет строки перевода, hex #rrggbb.
    pub translation_color: String,
    /// Цвет третьей и далее строк, hex #rrggbb.
    pub muted_color: String,
    /// Цвет подложки-плашки, hex #rrggbb.
    pub plate_color: String,
    /// Тёмная обводка строк для читаемости на светлом видео.
    pub text_stroke: bool,
    /// Перевернуть порядок строк: перевод выше оригинала (duopulse-181).
    pub swap_rows: bool,
    /// Замкнутая рамка вокруг строк плашки (duopulse-312): сплошной фон и
    /// обводка по кругу — субтитры заметны на фоне титров в самом видео.
    /// Дефолт — выкл (duopulse-318).
    pub plate_frame: bool,
    /// Подложка включена (duopulse-318): выкл — строки без фона, обводки
    /// плашки и размытия кадра. Дефолт — вкл.
    pub plate_enabled: bool,
    /// Поля подложки — насколько рамка выходит за буквы, % прежних полей
    /// (0–200; duopulse-318, дефолт 50 — в два раза ближе к буквам).
    pub plate_padding_pct: u32,
    /// Множитель кегля в Shorts, % от обычного (50–300; duopulse-327, дефолт
    /// 150 — «на 50% больше, чем сейчас»). Действует только в узком плеере.
    pub shorts_scale_pct: u32,
}

/// hex #rgb/#rrggbb → канонический #rrggbb ( lowercase); прочее — None.
fn normalize_hex_color(value: &str) -> Option<String> {
    let s = value.trim().to_ascii_lowercase();
    let hex = s.strip_prefix('#')?;
    if hex.len() == 3 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        let b = hex.as_bytes();
        return Some(format!(
            "#{}{}{}{}{}{}",
            b[0] as char, b[0] as char, b[1] as char, b[1] as char, b[2] as char, b[2] as char
        ));
    }
    if hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Some(format!("#{hex}"));
    }
    None
}

impl Default for SubtitlesStyleDefaults {
    fn default() -> Self {
        Self {
            font_scale_pct: 75,
            font_family: "Inter".into(),
            position: "bottom".into(),
            margin_pct: 6,
            plate_opacity: 0.55,
            original_color: "#ffffff".into(),
            translation_color: "#bdfe4f".into(),
            muted_color: "#ffffff".into(),
            plate_color: "#0a0e17".into(),
            text_stroke: true,
            swap_rows: false,
            plate_frame: false,
            plate_enabled: true,
            plate_padding_pct: 50,
            shorts_scale_pct: 150,
        }
    }
}

/// Раздел "subtitles" settings.json — дефолты субтитров (задача 5.1):
/// язык перевода дефолт-набора Alt+D («оригинал + <язык>») и стиль плашки
/// для вкладок, где пользователь ещё не менял стиль вручную.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default, rename_all = "camelCase")]
pub struct SubtitlesConfig {
    /// Язык перевода дефолт-набора, код 2–3 буквы («ru»).
    pub default_translation_lang: String,
    pub style: SubtitlesStyleDefaults,
}

impl Default for SubtitlesConfig {
    fn default() -> Self {
        Self {
            default_translation_lang: "ru".into(),
            style: SubtitlesStyleDefaults::default(),
        }
    }
}

impl SubtitlesConfig {
    /// Нормализация перед сохранением: язык — нижний регистр, позиция —
    /// известное значение, кегль/отступ/непрозрачность — клампы content-слоя;
    /// цвета — канонический #rrggbb (мусор — дефолт, карточка 059).
    pub fn normalized(mut self) -> Self {
        self.default_translation_lang = self.default_translation_lang.trim().to_ascii_lowercase();
        if self.default_translation_lang.is_empty() {
            self.default_translation_lang = "ru".into();
        }
        if self.style.position != "top" {
            self.style.position = "bottom".into();
        }
        if !crate::subtitles::fonts::is_valid_family(&self.style.font_family) {
            self.style.font_family = "Inter".into();
        }
        self.style.font_scale_pct = self.style.font_scale_pct.clamp(10, 300);
        self.style.margin_pct = self.style.margin_pct.min(25);
        self.style.plate_opacity = self.style.plate_opacity.clamp(0.0, 1.0);
        self.style.plate_padding_pct = self.style.plate_padding_pct.min(200);
        self.style.shorts_scale_pct = self.style.shorts_scale_pct.clamp(50, 300);
        let defaults = SubtitlesStyleDefaults::default();
        let fix = |v: String, fallback: &str| {
            normalize_hex_color(&v).unwrap_or_else(|| fallback.to_string())
        };
        self.style.original_color = fix(self.style.original_color, &defaults.original_color);
        self.style.translation_color =
            fix(self.style.translation_color, &defaults.translation_color);
        self.style.muted_color = fix(self.style.muted_color, &defaults.muted_color);
        self.style.plate_color = fix(self.style.plate_color, &defaults.plate_color);
        self
    }
}

pub fn load_subtitles(dir: &Path) -> SubtitlesConfig {
    load_section(dir, "subtitles")
}

pub fn save_subtitles(dir: &Path, cfg: &SubtitlesConfig) -> Result<(), String> {
    save_section(dir, "subtitles", cfg)
}

// Звук 5.1/7.1 (duopulse-204, требование F-11 из docs/01 §4.1)
// ---------------------------------------------------------------------------

/// Поканальное усиление, % (0–200; 100 — без изменения). Индексы каналов —
/// порядок WebAudio (5.1: FL FR C LFE SL SR; 7.1 добавляет BL BR): тест-тоны
/// и матрица воспроизведения в content/audio-balance.ts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(default, rename_all = "camelCase")]
pub struct AudioChannelGains {
    pub front_left: u32,
    pub front_right: u32,
    pub center: u32,
    /// Сабвуфер (LFE).
    pub lfe: u32,
    /// Тыл/бок 5.1 (WebAudio SL/SR, индексы 4/5).
    pub side_left: u32,
    pub side_right: u32,
    /// Задние 7.1 (WebAudio BL/BR, индексы 6/7).
    pub back_left: u32,
    pub back_right: u32,
}

impl Default for AudioChannelGains {
    fn default() -> Self {
        Self {
            front_left: 100,
            front_right: 100,
            center: 100,
            lfe: 100,
            side_left: 100,
            side_right: 100,
            back_left: 100,
            back_right: 100,
        }
    }
}

impl AudioChannelGains {
    /// Клампы перед сохранением: усиление 0–200% на канал.
    pub fn normalized(mut self) -> Self {
        for g in [
            &mut self.front_left,
            &mut self.front_right,
            &mut self.center,
            &mut self.lfe,
            &mut self.side_left,
            &mut self.side_right,
            &mut self.back_left,
            &mut self.back_right,
        ] {
            *g = (*g).clamp(0, 200);
        }
        self
    }

    /// camelCase-объект для init-скрипта дефолтов и события duopulse-audio-set.
    pub fn to_json(&self) -> serde_json::Value {
        serde_json::json!({
            "frontLeft": self.front_left,
            "frontRight": self.front_right,
            "center": self.center,
            "lfe": self.lfe,
            "sideLeft": self.side_left,
            "sideRight": self.side_right,
            "backLeft": self.back_left,
            "backRight": self.back_right,
        })
    }
}

/// Раздел "audio" settings.json — колонки 5.1/7.1 (duopulse-204): усиление
/// каналов («передние мощнее задних») и тумблер применения к воспроизведению
/// видео (WebAudio-хук в контент-бандле: стерео распределяется на все
/// колонки, многоканальные дорожки идут с поканальным усилением; выкл —
/// звук страницы не трогаем вовсе, путь бит-точный). Диагностика устройства
/// и поканальный тест — клиентские (WebAudio на странице настроек), в
/// разделе не хранятся.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(default, rename_all = "camelCase")]
pub struct AudioConfig {
    /// Применять баланс и объёмное распределение к видео на страницах.
    pub apply_to_playback: bool,
    pub gains: AudioChannelGains,
}

impl Default for AudioConfig {
    fn default() -> Self {
        Self {
            apply_to_playback: false,
            gains: AudioChannelGains::default(),
        }
    }
}

impl AudioConfig {
    pub fn normalized(mut self) -> Self {
        self.gains = self.gains.normalized();
        self
    }

    /// camelCase-объект для init-скрипта дефолтов и события duopulse-audio-set.
    pub fn to_json(&self) -> serde_json::Value {
        serde_json::json!({
            "applyToPlayback": self.apply_to_playback,
            "gains": self.gains.to_json(),
        })
    }
}

pub fn load_audio(dir: &Path) -> AudioConfig {
    load_section(dir, "audio")
}

pub fn save_audio(dir: &Path, cfg: &AudioConfig) -> Result<(), String> {
    save_section(dir, "audio", cfg)
}

/// Последнее пользовательское состояние показа duo (карточка duopulse-128):
/// вкл/выкл, выбранные Alt+D/кнопкой/панелью. Отдельный ключ корня (не раздел
/// "subtitles"), чтобы settings.apply и синк профиля его не перетирали.
/// None — пользователь ещё не переключал: новые окна живут по-старому
/// (показ выключен до первого включения).
pub fn last_duo_enabled(dir: &Path) -> Option<bool> {
    load_root(dir)
        .get("subtitlesLastEnabled")
        .and_then(|v| v.as_bool())
}

/// Запомнить последнее пользовательское состояние показа duo (set-state с
/// «пользовательским» via — см. обработчик в main.rs). Ошибки записи молча
/// игнорируем: забылось — новые окна просто стартуют выключенными.
pub fn save_last_duo_enabled(dir: &Path, on: bool) {
    let _ = write_key(dir, "subtitlesLastEnabled", &serde_json::json!(on));
}

/// Initialization-script для контентных вкладок: дефолты субтитров до скриптов
/// страницы (content-бандл читает window.__DUOPULSE_DEFAULTS__). JSON —
/// валидный JS-объектный литерал; чтение файла — на каждую вкладку, чтобы
/// новые вкладки видели свежесохранённые настройки.
pub fn content_defaults_script(dir: &Path) -> String {
    let subs = load_subtitles(dir);
    let audio = load_audio(dir);
    let value = serde_json::json!({
        "audio": audio.to_json(),
        "subtitles": {
            "defaultTranslationLang": subs.default_translation_lang,
            // duopulse-128: последнее вкл/выкл duo — новые окна стартуют
            // в том же состоянии (null = пользователь ещё не переключал).
            "lastEnabled": last_duo_enabled(dir),
            "style": {
                "fontScalePct": subs.style.font_scale_pct,
                "fontFamily": subs.style.font_family,
                "position": subs.style.position,
                "marginPct": subs.style.margin_pct,
                "plateOpacity": subs.style.plate_opacity,
                "originalColor": subs.style.original_color,
                "translationColor": subs.style.translation_color,
                "mutedColor": subs.style.muted_color,
                "plateColor": subs.style.plate_color,
                "textStroke": subs.style.text_stroke,
                "swapRows": subs.style.swap_rows,
                "plateFrame": subs.style.plate_frame,
                "plateEnabled": subs.style.plate_enabled,
                "platePaddingPct": subs.style.plate_padding_pct,
                "shortsScalePct": subs.style.shorts_scale_pct,
            },
        },
    });
    let json = serde_json::to_string(&value).unwrap_or_else(|_| "{}".into());
    let mut js = String::from(";(window.__DUOPULSE_DEFAULTS__=");
    js.push_str(&json);
    js.push_str(");");
    js
}

// ---------------------------------------------------------------------------
// Внешний вид (F-10: тема тёмная v1) и приватность
// ---------------------------------------------------------------------------

/// Раздел "appearance" settings.json. v1 — только тёмная фирменная тема
/// (docs/01 F-10, ROADMAP M5): светлая — за пределами карточки 5.1, значение
/// фиксировано, селект страницы показывает её единственной активной опцией.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(default, rename_all = "lowercase")]
pub struct AppearanceConfig {
    pub theme: Theme,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    Dark,
}

impl Default for AppearanceConfig {
    fn default() -> Self {
        Self { theme: Theme::Dark }
    }
}

pub fn load_appearance(dir: &Path) -> AppearanceConfig {
    load_section(dir, "appearance")
}

/// Раздел "privacy" settings.json (задача 5.1).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct PrivacyConfig {
    /// Очищать историю посещений при выходе из браузера.
    pub clear_history_on_exit: bool,
}

pub fn load_privacy(dir: &Path) -> PrivacyConfig {
    load_section(dir, "privacy")
}

pub fn save_privacy(dir: &Path, cfg: &PrivacyConfig) -> Result<(), String> {
    save_section(dir, "privacy", cfg)
}

// ---------------------------------------------------------------------------
// Автообновление (задача 5.2): канал и автопроверка
// ---------------------------------------------------------------------------

/// Канал обновлений (задача 5.2): stable — релизы, canary — ранние сборки
/// для тестовых машин (DoD 5.2 — обновление канарейки). Канал — сегмент пути
/// фида: <база>/<канал>/{{target}}/{{arch}}/{{current_version}}.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum UpdateChannel {
    Stable,
    Canary,
}

impl UpdateChannel {
    /// Сегмент пути фида обновлений.
    pub fn path(self) -> &'static str {
        match self {
            UpdateChannel::Stable => "stable",
            UpdateChannel::Canary => "canary",
        }
    }
}

/// Источник фида обновлений (duopulse-049): GitHub Pages (по умолчанию) или
/// зеркало на семейном сервере Aila (updates/duopulse/, aila-163). При
/// недоступности выбранного проверка уходит ко второму (порядок попыток и
/// «кто ответил» — src/updater.rs); установка в любом случае идёт с
/// minisign-подписью, источник меняет только адрес фида и пакета.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum UpdateSource {
    Github,
    Aila,
}

/// Раздел "updater" settings.json (задача 5.2). Появился после v2 —
/// сериализуется с serde-умолчаниями, миграция не нужна (отсутствие валидно).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(default, rename_all = "camelCase")]
pub struct UpdaterConfig {
    /// Канал фида обновлений (stable/canary).
    pub channel: UpdateChannel,
    /// Источник фида: GitHub Pages или зеркало Aila (duopulse-049).
    pub source: UpdateSource,
    /// Тихая автопроверка на старте (установка — всегда руками, из настроек).
    pub auto_check: bool,
}

impl Default for UpdaterConfig {
    fn default() -> Self {
        Self {
            channel: UpdateChannel::Stable,
            source: UpdateSource::Github,
            auto_check: true,
        }
    }
}

pub fn load_updater(dir: &Path) -> UpdaterConfig {
    load_section(dir, "updater")
}

pub fn save_updater(dir: &Path, cfg: &UpdaterConfig) -> Result<(), String> {
    save_section(dir, "updater", cfg)
}

// ---------------------------------------------------------------------------
// Диагностика (карточка duopulse-129): бейдж M0 на страницах видео
// ---------------------------------------------------------------------------

/// Раздел "diagnostics" settings.json (карточка duopulse-129): видимость
/// диагностического бейджа M0 (content/m0-spike.js — слева внизу: инжекция,
/// сетевой перехват, fps/дропы кадров). По умолчанию ВЫКЛЮЧЕН — раньше бейдж
/// показывался всегда («окошко слева внизу при просмотре видео» — пожелание
/// Артёма). Раздел после v3 — serde-умолчания, миграция не нужна.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(default, rename_all = "camelCase")]
pub struct DiagnosticsConfig {
    /// Показывать диагностический бейдж M0 на страницах видео.
    pub m0_badge: bool,
}

impl Default for DiagnosticsConfig {
    fn default() -> Self {
        Self { m0_badge: false }
    }
}

pub fn load_diagnostics(dir: &Path) -> DiagnosticsConfig {
    load_section(dir, "diagnostics")
}

pub fn save_diagnostics(dir: &Path, cfg: &DiagnosticsConfig) -> Result<(), String> {
    save_section(dir, "diagnostics", cfg)
}

// ---------------------------------------------------------------------------
// Язык интерфейса (duopulse-136): общий для всех webview
// ---------------------------------------------------------------------------

/// Раздел "ui" settings.json. Язык интерфейса (карточка duopulse-136, этап 2
/// duopulse-131): прежде жил в localStorage origin'а внутренних страниц —
/// хром UI в других webview его не видел; теперь один источник в Core, Core
/// же раздаёт язык init-скриптом каждому webview и эмитит событие смены.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(default, rename_all = "camelCase")]
pub struct UiConfig {
    /// Язык интерфейса: ru | en | uk | ro | ar | sk (как src/i18n UI_LANGS).
    pub lang: String,
}

/// Допустимые языки интерфейса (канон — UI_LANGS src/i18n/index.ts).
pub const UI_LANGS: &[&str] = &["ru", "en", "uk", "ro", "ar", "sk"];

impl Default for UiConfig {
    fn default() -> Self {
        Self { lang: "ru".into() }
    }
}

impl UiConfig {
    /// Нормализация перед сохранением: неизвестный/пустой язык — «ru».
    pub fn normalized(mut self) -> Self {
        self.lang = self.lang.trim().to_ascii_lowercase();
        if !UI_LANGS.contains(&self.lang.as_str()) {
            self.lang = "ru".into();
        }
        self
    }
}

pub fn load_ui(dir: &Path) -> UiConfig {
    load_section(dir, "ui")
}

pub fn save_ui(dir: &Path, cfg: &UiConfig) -> Result<(), String> {
    save_section(dir, "ui", &cfg.clone().normalized())
}

/// Initialization-script языка для UI-webview (main, панели, внутренние
/// страницы): window.__DUOPULSE_UI_LANG__ читает src/i18n синхронно при
/// загрузке модуля. Значение «испечено» на момент создания webview — смену
/// языка UI доводит событие settings:ui_lang_changed (перезагрузка страницы).
pub fn ui_lang_script(dir: &Path) -> String {
    let lang = load_ui(dir).lang;
    format!(";window.__DUOPULSE_UI_LANG__={lang:?};")
}

// ---------------------------------------------------------------------------
// Загрузки (карточка duopulse-118): каталог видео/аудио/субтитров
// ---------------------------------------------------------------------------

/// Раздел "downloads" settings.json. Появился после v3 — сериализуется с
/// serde-умолчаниями, миграция не нужна (отсутствие валидно).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct DownloadConfig {
    /// Каталог загрузок (None — системный Downloads).
    pub dir: Option<String>,
}

pub fn load_downloads(dir: &Path) -> DownloadConfig {
    load_section(dir, "downloads")
}

pub fn save_downloads(dir: &Path, cfg: &DownloadConfig) -> Result<(), String> {
    save_section(dir, "downloads", cfg)
}

// ---------------------------------------------------------------------------
// Новая вкладка (duopulse-269): пользовательские плитки стартовой страницы
// ---------------------------------------------------------------------------

/// Плитка новой вкладки, добавленная пользователем вручную.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NewtabTile {
    /// Адрес плитки (нормализуется до записи — resolve_omnibox на UI-стороне).
    pub url: String,
    /// Подпись плитки (пустая — подпись из хоста).
    pub title: String,
}

/// Раздел "newtab" settings.json (duopulse-269): ручные плитки стартовой
/// страницы и хосты, чьи плитки пользователь удалил (топ-сайты истории
/// больше не подставляют их самовольно). Появился после v3 — сериализуется
/// с serde-умолчаниями, миграция не нужна (отсутствие валидно).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct NewtabConfig {
    /// Плитки, добавленные пользователем (порядок — как добавляли; рисуются
    /// впереди авто-подборки топ-сайтов).
    pub tiles: Vec<NewtabTile>,
    /// Хосты, удалённые с новой вкладки: и авто-топ-сайты, и дефолтные плитки
    /// с этими хостами больше не показываются (пока не добавят руками).
    pub hidden: Vec<String>,
}

/// Потолок ручных плиток: защита от «+»-спама, сетка остаётся обозримой.
pub const NEWTAB_TILES_MAX: usize = 24;

impl NewtabConfig {
    /// Нормализация перед сохранением: пустые url/подписи отсеяны, url без
    /// схемы отклонены, дубликаты по url схлопнуты, потолец — NEWTAB_TILES_MAX.
    pub fn normalized(mut self) -> Self {
        let mut seen = std::collections::BTreeSet::new();
        self.tiles.retain(|tile| {
            let url = tile.url.trim();
            let ok = url.starts_with("http://") || url.starts_with("https://");
            ok && seen.insert(url.to_ascii_lowercase())
        });
        self.tiles.truncate(NEWTAB_TILES_MAX);
        self.tiles = self
            .tiles
            .into_iter()
            .map(|mut t| {
                t.url = t.url.trim().to_string();
                t.title = t.title.trim().to_string();
                t
            })
            .collect();
        self.hidden = self
            .hidden
            .iter()
            .map(|h| h.trim().to_ascii_lowercase())
            .collect();
        self.hidden.retain(|h| !h.is_empty());
        self.hidden.dedup();
        self
    }
}

pub fn load_newtab(dir: &Path) -> NewtabConfig {
    load_section(dir, "newtab")
}

pub fn save_newtab(dir: &Path, cfg: &NewtabConfig) -> Result<(), String> {
    save_section(dir, "newtab", &cfg.clone().normalized())
}

// ---------------------------------------------------------------------------
// Тесты
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_dir(tag: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("duopulse-settings-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// duopulse-129: бейдж M0 по умолчанию выключен; сохранение/чтение
    /// раздела roundtrip, прочие ключи файла не трогает.
    #[test]
    fn diagnostics_m0_badge_default_off_roundtrip() {
        let dir = tmp_dir("diag");
        assert_eq!(load_diagnostics(&dir).m0_badge, false, "дефолт — выключен");
        save_diagnostics(&dir, &DiagnosticsConfig { m0_badge: true }).unwrap();
        assert_eq!(load_diagnostics(&dir).m0_badge, true);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_key_keeps_other_keys_and_bak() {
        let dir = tmp_dir("root");
        write_key(&dir, "proxy", &serde_json::json!({"enabled": true})).unwrap();
        write_key(&dir, "search", &serde_json::json!({"engine": "google"})).unwrap();
        let root = load_root(&dir);
        assert_eq!(root["proxy"]["enabled"], serde_json::json!(true));
        assert_eq!(root["search"]["engine"], serde_json::json!("google"));
        assert!(
            dir.join("settings.json.bak").is_file(),
            "предыдущая версия — в .bak"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrate_v1_adds_sections_and_version() {
        let dir = tmp_dir("migrate");
        // файл эпохи задач 1.8–4.3: только proxy, без версии схемы
        std::fs::write(
            dir.join("settings.json"),
            r#"{"proxy":{"enabled":false,"proto":"socks5","host":"","port":1080}}"#,
        )
        .unwrap();
        let from = migrate(&dir);
        assert_eq!(from, 1);
        let root = load_root(&dir);
        assert_eq!(root["settingsVersion"], serde_json::json!(4));
        assert_eq!(root["proxy"]["host"], serde_json::json!(""), "старое живо");
        for key in ["search", "subtitles", "appearance", "privacy"] {
            assert!(root.get(key).is_some(), "раздел {key} появился");
        }
        assert_eq!(load_search(&dir).engine, SearchEngine::Google);
        assert_eq!(
            load_subtitles(&dir).default_translation_lang,
            "ru",
            "дефолт языка перевода"
        );
        assert!(!load_privacy(&dir).clear_history_on_exit);
        // v1 → v4: раздел subtitles записан уже НОВЫМИ дефолтами (duopulse-318) —
        // шаг v4 узнаёт их как чужие прежним дефолтам и не трогает
        let subs = load_subtitles(&dir);
        assert_eq!((subs.style.font_scale_pct, subs.style.plate_frame), (75, false));
        // идемпотентность: повторный запуск — no-op (версия не меняется, .bak не растёт)
        assert_eq!(migrate(&dir), SETTINGS_SCHEMA_VERSION);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrate_fresh_file_creates_everything() {
        let dir = tmp_dir("fresh");
        assert_eq!(migrate(&dir), 1, "пустой профиль считается v1");
        assert_eq!(
            load_root(&dir)["settingsVersion"],
            serde_json::json!(SETTINGS_SCHEMA_VERSION)
        );
        assert_eq!(load_search(&dir), SearchConfig::default());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrate_v2_youtube_default_flips_to_google() {
        // duopulse-085: профиль эпохи v2 с материализованным дефолтом
        // «youtube» — миграция переводит на новый дефолт Google…
        let dir = tmp_dir("migrate-v2");
        std::fs::write(
            dir.join("settings.json"),
            r#"{"settingsVersion":2,"search":{"engine":"youtube"}}"#,
        )
        .unwrap();
        assert_eq!(migrate(&dir), 2);
        assert_eq!(load_search(&dir).engine, SearchEngine::Google);
        // идемпотентность: повторный прогон уже мигрированного — no-op
        assert_eq!(migrate(&dir), SETTINGS_SCHEMA_VERSION);
        assert_eq!(load_search(&dir).engine, SearchEngine::Google);
        // …а явно выбранный движок не трогает
        std::fs::write(
            dir.join("settings.json"),
            r#"{"settingsVersion":2,"search":{"engine":"duckduckgo"}}"#,
        )
        .unwrap();
        migrate(&dir);
        assert_eq!(load_search(&dir).engine, SearchEngine::Duckduckgo);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrate_v3_old_plate_defaults_flip_to_new() {
        // duopulse-318: новые дефолты вида плашки. Профиль эпохи v3 с
        // материализованными прежними дефолтами (кегль 100, непрозрачность
        // 0,78, рамка вкл) — миграция переводит их на новые дефолты (75,
        // 0,55, рамка выкл)…
        let dir = tmp_dir("migrate-v3");
        std::fs::write(
            dir.join("settings.json"),
            r#"{"settingsVersion":3,"subtitles":{"defaultTranslationLang":"ru","style":{"fontScalePct":100,"fontFamily":"Inter","position":"bottom","marginPct":6,"plateOpacity":0.78,"plateFrame":true}}}"#,
        )
        .unwrap();
        assert_eq!(migrate(&dir), 3);
        let subs = load_subtitles(&dir);
        assert_eq!(subs.style.font_scale_pct, 75, "кегль: прежний дефолт → новый");
        assert_eq!(subs.style.plate_opacity, 0.55, "непрозрачность: прежний дефолт → новый");
        assert!(!subs.style.plate_frame, "рамка: была вкл → выкл");
        assert!(subs.style.plate_enabled, "новое поле — дефолт (вкл)");
        assert_eq!(subs.style.plate_padding_pct, 50, "новое поле — дефолт (50%)");
        assert_eq!(load_root(&dir)["settingsVersion"], serde_json::json!(4));
        // новые поля — в файле явно (дефолты), как разделы шага v1 → v2
        let raw_style = &load_root(&dir)["subtitles"]["style"];
        assert_eq!(raw_style["plateEnabled"], serde_json::json!(true));
        assert_eq!(raw_style["platePaddingPct"], serde_json::json!(50));
        // идемпотентность: повторный прогон уже мигрированного — no-op
        assert_eq!(migrate(&dir), 4);
        assert_eq!(load_subtitles(&dir).style.font_scale_pct, 75);
        // …а явно выбранные кегль и непрозрачность не трогает (рамка — у всех в выкл)
        std::fs::write(
            dir.join("settings.json"),
            r#"{"settingsVersion":3,"subtitles":{"style":{"fontScalePct":120,"plateOpacity":0.9,"plateFrame":true}}}"#,
        )
        .unwrap();
        migrate(&dir);
        let style = load_subtitles(&dir).style;
        assert_eq!((style.font_scale_pct, style.plate_opacity, style.plate_frame), (120, 0.9, false));
        // профиль без раздела subtitles — шаг не падает, раздел не выдумывает
        std::fs::write(
            dir.join("settings.json"),
            r#"{"settingsVersion":3,"search":{"engine":"bing"}}"#,
        )
        .unwrap();
        migrate(&dir);
        assert!(load_root(&dir).get("subtitles").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn search_config_roundtrip_and_engines() {
        let dir = tmp_dir("search");
        save_search(
            &dir,
            &SearchConfig {
                engine: SearchEngine::Duckduckgo,
            },
        )
        .unwrap();
        assert_eq!(load_search(&dir).engine, SearchEngine::Duckduckgo);
        // битый раздел — дефолт, остальное живо
        write_key(&dir, "search", &serde_json::json!("мусор")).unwrap();
        assert_eq!(load_search(&dir), SearchConfig::default());
        let _ = std::fs::remove_dir_all(&dir);

        for engine in SearchEngine::ALL {
            assert!(engine.url_prefix().starts_with("https://"));
            assert!(!engine.title().is_empty());
        }
        assert_ne!(
            SearchEngine::Google.url_prefix(),
            SearchEngine::Bing.url_prefix()
        );
    }

    #[test]
    fn subtitles_config_normalizes_and_roundtrips() {
        let cfg = SubtitlesConfig {
            default_translation_lang: "  ES ".into(),
            style: SubtitlesStyleDefaults {
                font_scale_pct: 999,
                font_family: "Comic Sans".into(), // не из списка — дефолт Inter
                position: "top".into(),
                margin_pct: 90,
                plate_opacity: 5.0,
                original_color: "#FFDD33".into(),
                translation_color: "red".into(), // не hex — дефолт
                muted_color: "#fC3".into(),
                plate_color: "#000".into(),
                text_stroke: false,
                swap_rows: true,
                plate_frame: false,
                plate_enabled: false,
                plate_padding_pct: 999,
                shorts_scale_pct: 999,
            },
        }
        .normalized();
        assert_eq!(cfg.default_translation_lang, "es");
        assert_eq!(cfg.style.font_scale_pct, 300, "кламп кегля");
        assert_eq!(
            cfg.style.font_family, "Inter",
            "гарнитура не из списка — дефолт"
        );
        assert_eq!(cfg.style.position, "top");
        assert_eq!(cfg.style.margin_pct, 25, "кламп отступа");
        assert_eq!(cfg.style.plate_opacity, 1.0, "кламп непрозрачности");
        assert_eq!(cfg.style.original_color, "#ffdd33", "#RRGGBB → lower");
        assert_eq!(
            cfg.style.translation_color, "#bdfe4f",
            "мусор — фирменный дефолт"
        );
        assert_eq!(cfg.style.muted_color, "#ffcc33", "#RGB разворачивается");
        assert_eq!(cfg.style.plate_color, "#000000");
        assert!(!cfg.style.text_stroke);
        assert!(cfg.style.swap_rows, "перестановка строк (duopulse-181) проходит");
        assert!(!cfg.style.plate_frame, "рамка плашки (duopulse-312) проходит");
        assert!(!cfg.style.plate_enabled, "подложка (duopulse-318) проходит");
        assert_eq!(cfg.style.plate_padding_pct, 200, "кламп полей подложки (duopulse-318)");
        assert_eq!(cfg.style.shorts_scale_pct, 300, "кламп множителя Shorts (duopulse-327)");
        // неизвестная позиция и пустой язык — к дефолтам
        let cfg = SubtitlesConfig {
            default_translation_lang: String::new(),
            style: SubtitlesStyleDefaults {
                position: "диагонально".into(),
                ..SubtitlesStyleDefaults::default()
            },
        }
        .normalized();
        assert_eq!(cfg.default_translation_lang, "ru");
        assert_eq!(cfg.style.position, "bottom");
        // duopulse-318: нижние границы — кегль от 10%, непрозрачность от 0, поля от 0
        let low = SubtitlesConfig {
            style: SubtitlesStyleDefaults {
                font_scale_pct: 3,
                plate_opacity: -0.5,
                plate_padding_pct: 0,
                shorts_scale_pct: 0,
                ..SubtitlesStyleDefaults::default()
            },
            ..SubtitlesConfig::default()
        }
        .normalized();
        assert_eq!(low.style.font_scale_pct, 10, "кегль от 10% (прежде пол 75)");
        assert_eq!(low.style.plate_opacity, 0.0, "непрозрачность от 0 (прежде пол 0,2)");
        assert_eq!(low.style.plate_padding_pct, 0, "поля от 0");
        assert_eq!(low.style.shorts_scale_pct, 50, "множитель Shorts от 50% (duopulse-327)");
        // дефолт (duopulse-318): кегль 75%, непрозрачность 0,55, рамка выкл,
        // подложка вкл, поля 50%
        let d = SubtitlesStyleDefaults::default();
        assert_eq!(
            (d.font_scale_pct, d.plate_opacity, d.plate_frame, d.plate_enabled, d.plate_padding_pct),
            (75, 0.55, false, true, 50)
        );
        assert_eq!(d.shorts_scale_pct, 150, "в Shorts на 50% крупнее (duopulse-327)");

        let dir = tmp_dir("subs");
        save_subtitles(&dir, &cfg).unwrap();
        assert_eq!(load_subtitles(&dir), cfg);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn subtitles_config_old_file_without_colors_gets_defaults() {
        // settings.json до duopulse-059: раздел без полей цветов — дефолты,
        // serde(default) контейнера добирает их из Default::default().
        let dir = tmp_dir("subs-old");
        write_key(
            &dir,
            "subtitles",
            &serde_json::json!({"defaultTranslationLang": "de",
                                 "style": {"fontScalePct": 140, "position": "top",
                                           "marginPct": 8, "plateOpacity": 0.9}}),
        )
        .unwrap();
        let cfg = load_subtitles(&dir);
        assert_eq!(cfg.style.font_scale_pct, 140);
        assert_eq!(cfg.style.original_color, "#ffffff");
        assert_eq!(cfg.style.translation_color, "#bdfe4f");
        assert_eq!(cfg.style.plate_color, "#0a0e17");
        assert!(cfg.style.text_stroke);
        // duopulse-318: файл без полей подложки/рамки — новые дефолты
        assert!(cfg.style.plate_enabled, "подложка по умолчанию включена");
        assert_eq!(cfg.style.plate_padding_pct, 50, "поля по умолчанию 50%");
        assert!(!cfg.style.plate_frame, "рамка по умолчанию выключена");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn audio_config_defaults_and_clamps() {
        // duopulse-204: дефолт выключен и нейтрален (бит-точный путь звука),
        // клампы — 0–200% на канал, старый файл без полей добирает дефолты.
        assert_eq!(AudioConfig::default(), AudioConfig {
            apply_to_playback: false,
            gains: AudioChannelGains::default(),
        });
        let clamped = AudioConfig {
            apply_to_playback: true,
            gains: AudioChannelGains {
                front_left: 400,
                front_right: 0,
                center: 120,
                lfe: 80,
                side_left: 60,
                side_right: 100,
                back_left: 200,
                back_right: 5,
            },
        }
        .normalized();
        assert_eq!(clamped.gains.front_left, 200);
        assert_eq!(clamped.gains.front_right, 0);
        assert_eq!(clamped.gains.back_left, 200);
        assert_eq!(clamped.gains.back_right, 5);
        assert!(clamped.apply_to_playback);
        let dir = tmp_dir("audio");
        write_key(
            &dir,
            "audio",
            &serde_json::json!({"applyToPlayback": true, "gains": {"frontLeft": 150}}),
        )
        .unwrap();
        let cfg = load_audio(&dir);
        assert!(cfg.apply_to_playback);
        assert_eq!(cfg.gains.front_left, 150);
        assert_eq!(cfg.gains.center, 100, "старый файл добирает дефолты");
        save_audio(&dir, &clamped).unwrap();
        assert_eq!(load_audio(&dir), clamped);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn content_defaults_script_is_valid_json_literal() {
        let dir = tmp_dir("script");
        save_subtitles(
            &dir,
            &SubtitlesConfig {
                default_translation_lang: "uk".into(),
                style: SubtitlesStyleDefaults {
                    font_scale_pct: 120,
                    font_family: "JetBrains Mono".into(),
                    position: "top".into(),
                    margin_pct: 4,
                    plate_opacity: 0.9,
                    original_color: "#ffdd33".into(),
                    translation_color: "#ffffff".into(),
                    muted_color: "#ffdd33".into(),
                    plate_color: "#000000".into(),
                    text_stroke: false,
                    swap_rows: true,
                    plate_frame: false,
                    plate_enabled: false,
                    plate_padding_pct: 160,
                    shorts_scale_pct: 220,
                },
            },
        )
        .unwrap();
        let js = content_defaults_script(&dir);
        assert!(js.starts_with(";(window.__DUOPULSE_DEFAULTS__="));
        assert!(js.ends_with(");"));
        let json = &js[";(window.__DUOPULSE_DEFAULTS__=".len()..js.len() - 2];
        let parsed: serde_json::Value = serde_json::from_str(json).expect("JSON-литерал валиден");
        assert_eq!(parsed["subtitles"]["defaultTranslationLang"], "uk");
        // duopulse-204: дефолты баланса колонок — в init-скрипте контента.
        assert_eq!(parsed["audio"]["applyToPlayback"], false);
        assert_eq!(parsed["audio"]["gains"]["frontLeft"], 100);
        assert_eq!(parsed["audio"]["gains"]["backRight"], 100);
        assert_eq!(parsed["subtitles"]["style"]["swapRows"], true, "duopulse-181");
        assert_eq!(parsed["subtitles"]["style"]["plateFrame"], false, "duopulse-312");
        assert_eq!(parsed["subtitles"]["style"]["plateEnabled"], false, "duopulse-318");
        assert_eq!(parsed["subtitles"]["style"]["platePaddingPct"], 160, "duopulse-318");
        assert_eq!(parsed["subtitles"]["style"]["shortsScalePct"], 220, "duopulse-327");
        // duopulse-128: без переключений lastEnabled нет (null — прежнее
        // поведение новых окон); после сохранения — в литерале и чтении.
        assert!(parsed["subtitles"]["lastEnabled"].is_null());
        save_last_duo_enabled(&dir, true);
        assert_eq!(last_duo_enabled(&dir), Some(true));
        assert!(content_defaults_script(&dir).contains("\"lastEnabled\":true"));
        save_last_duo_enabled(&dir, false);
        assert_eq!(last_duo_enabled(&dir), Some(false));
        assert!(content_defaults_script(&dir).contains("\"lastEnabled\":false"));
        assert_eq!(parsed["subtitles"]["style"]["fontScalePct"], 120);
        assert_eq!(parsed["subtitles"]["style"]["fontFamily"], "JetBrains Mono");
        assert_eq!(parsed["subtitles"]["style"]["originalColor"], "#ffdd33");
        assert_eq!(parsed["subtitles"]["style"]["plateColor"], "#000000");
        assert_eq!(parsed["subtitles"]["style"]["textStroke"], false);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn privacy_config_roundtrip() {
        let dir = tmp_dir("privacy");
        save_privacy(
            &dir,
            &PrivacyConfig {
                clear_history_on_exit: true,
            },
        )
        .unwrap();
        assert!(load_privacy(&dir).clear_history_on_exit);
        let _ = std::fs::remove_dir(&dir);
    }

    #[test]
    fn updater_config_roundtrip_and_defaults() {
        // отсутствие/битый раздел — дефолт (stable, github, автопроверка вкл)
        let dir = tmp_dir("updater");
        assert_eq!(
            load_updater(&dir),
            UpdaterConfig {
                channel: UpdateChannel::Stable,
                source: UpdateSource::Github,
                auto_check: true,
            }
        );
        write_key(&dir, "updater", &serde_json::json!("мусор")).unwrap();
        assert_eq!(load_updater(&dir), UpdaterConfig::default());
        // старый файл без source (до duopulse-049) — source по умолчанию
        write_key(
            &dir,
            "updater",
            &serde_json::json!({"channel": "canary", "autoCheck": false}),
        )
        .unwrap();
        assert_eq!(
            load_updater(&dir),
            UpdaterConfig {
                channel: UpdateChannel::Canary,
                source: UpdateSource::Github,
                auto_check: false,
            }
        );

        save_updater(
            &dir,
            &UpdaterConfig {
                channel: UpdateChannel::Canary,
                source: UpdateSource::Aila,
                auto_check: false,
            },
        )
        .unwrap();
        assert_eq!(
            load_updater(&dir),
            UpdaterConfig {
                channel: UpdateChannel::Canary,
                source: UpdateSource::Aila,
                auto_check: false,
            }
        );
        // каналы знают сегмент пути фида (подписи селекта — в UI)
        assert_eq!(UpdateChannel::Canary.path(), "canary");
        assert_eq!(UpdateChannel::Stable.path(), "stable");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ui_config_roundtrip_and_defaults() {
        // duopulse-136: язык интерфейса в Core; отсутствие/битый — ru,
        // неизвестный язык нормализуется в ru, init-скрипт валиден.
        let dir = tmp_dir("ui");
        assert_eq!(load_ui(&dir), UiConfig { lang: "ru".into() });
        write_key(&dir, "ui", &serde_json::json!("мусор")).unwrap();
        assert_eq!(load_ui(&dir), UiConfig::default());
        write_key(&dir, "ui", &serde_json::json!({"lang": "EN"})).unwrap();
        assert_eq!(load_ui(&dir).lang, "EN", "серде-нормализация только при записи");
        save_ui(&dir, &UiConfig { lang: "EN".into() }).unwrap();
        assert_eq!(load_ui(&dir), UiConfig { lang: "en".into() });
        save_ui(&dir, &UiConfig { lang: "klingon".into() }).unwrap();
        assert_eq!(load_ui(&dir), UiConfig { lang: "ru".into() });
        assert_eq!(ui_lang_script(&dir), ";window.__DUOPULSE_UI_LANG__=\"ru\";");
        save_ui(&dir, &UiConfig { lang: "ar".into() }).unwrap();
        assert_eq!(ui_lang_script(&dir), ";window.__DUOPULSE_UI_LANG__=\"ar\";");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn downloads_config_roundtrip_and_defaults() {
        // duopulse-118: раздел загрузок — отсутствие/битый = дефолт (системный
        // Downloads, поле dir None)
        let dir = tmp_dir("downloads");
        assert_eq!(load_downloads(&dir), DownloadConfig { dir: None });
        write_key(&dir, "downloads", &serde_json::json!("мусор")).unwrap();
        assert_eq!(load_downloads(&dir), DownloadConfig::default());
        save_downloads(
            &dir,
            &DownloadConfig {
                dir: Some("D:/Музыка".into()),
            },
        )
        .unwrap();
        assert_eq!(
            load_downloads(&dir),
            DownloadConfig {
                dir: Some("D:/Музыка".into())
            }
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn newtab_config_roundtrip_and_normalization() {
        // duopulse-269: раздел ручных плиток — отсутствие/битый = дефолт,
        // normalized режет пустышки/дубликаты/чужие схемы и тримит
        let dir = tmp_dir("newtab");
        assert_eq!(load_newtab(&dir), NewtabConfig::default());
        write_key(&dir, "newtab", &serde_json::json!("мусор")).unwrap();
        assert_eq!(load_newtab(&dir), NewtabConfig::default());
        save_newtab(
            &dir,
            &NewtabConfig {
                tiles: vec![
                    NewtabTile {
                        url: " https://example.org/ ".into(),
                        title: "  ".into(),
                    },
                    NewtabTile {
                        url: "https://EXAMPLE.org/x".into(),
                        title: " дубль-хост, другой путь — тоже дубль ".into(),
                    },
                    NewtabTile { url: "ftp://x/".into(), title: "чужая схема".into() },
                    NewtabTile { url: "example.com".into(), title: "без схемы".into() },
                ],
                hidden: vec![" youtube.com ".into(), "".into(), "youtube.com".into()],
            },
        )
        .unwrap();
        let cfg = load_newtab(&dir);
        assert_eq!(
            cfg,
            NewtabConfig {
                tiles: vec![
                    NewtabTile { url: "https://example.org/".into(), title: "".into() },
                    NewtabTile {
                        url: "https://EXAMPLE.org/x".into(),
                        title: "дубль-хост, другой путь — тоже дубль".into(),
                    },
                ],
                hidden: vec!["youtube.com".into()],
            },
            "чужие схемы/без схемы срезаны, подписи и хосты тримиты; другой путь того же хоста — НЕ дубль"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}

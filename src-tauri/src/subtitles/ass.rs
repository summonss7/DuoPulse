//! Парсер Advanced SubStation Alpha .ass/.ssa (карточка duopulse-178,
//! продолжение задачи 3.6 — ручные файлы субтитров). Формат: секции
//! `[Script Info]` / `[V4+ Styles]` (`[V4 Styles]` у SSA) / `[Events]`,
//! реплики — строки `Dialogue:` с полями по заголовку `Format:` (порядок
//! полей берём из него — SSA `Marked` и вольности файлов не ломают разбор),
//! тайминг `H:MM:SS.cc` (сантисекунды; терпим и `HH:MM:SS,mmm`).
//!
//! Рендер v1 — упрощённый (решение в карточке duopulse-178): текст +
//! базовые теги. Override-блоки `{\…}` вырезаются; из них используется
//! только выравнивание `\an7/8/9` (легаси SSA `\a5/6/7`) — реплика верхнего
//! расположения, её startMs уходит боковым каналом `ParsedCues::
//! top_cue_starts` (Cue не меняется). `\N`/`\n` → перенос строки, `\h` →
//! nbsp; строки-рисунки (`{\p1}` … `{\p0}` — векторные команды тайпсета
//! опенингов) выбрасываются целиком, иначе команды окажутся текстом.
//! Стили `[V4+ Styles]` (гарнитура/цвет/кегль), `\pos`/`\t`/караоке `\k`
//! не рендерятся — плашка DuoPulse сохраняет фирменный вид (гайд 06 §6).
//!
//! Контракт устойчивости общий (карточка duopulse-022): битые строки
//! пропускаются с предупреждением (номер строки), разбор продолжается;
//! `Comment:` и прочие типы событий игнорируются.

use super::{finalize_cues, normalize, parse_timestamp, warn, Cue, ParseWarning, ParsedCues};

/// Разобрать .ass/.ssa целиком.
pub fn parse(input: &str) -> ParsedCues {
    let src = normalize(input);
    let mut cues: Vec<Cue> = Vec::new();
    let mut warnings: Vec<ParseWarning> = Vec::new();
    let mut top_cue_starts: Vec<i64> = Vec::new();
    let mut in_events = false;
    // Поля `Format:` секции [Events] нижним регистром; стандартный порядок
    // ASS — до первого Format (файлы без Format тоже встречаются).
    let mut event_fields: Vec<String> = DEFAULT_EVENT_FIELDS
        .iter()
        .map(|s| s.to_string())
        .collect();
    for (i, line) in src.lines().enumerate() {
        let line_no = i + 1;
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            let section = line[1..line.len() - 1].trim().to_ascii_lowercase();
            in_events = section == "events";
            continue;
        }
        let Some((key, rest)) = line.split_once(':') else {
            continue; // строки вне «Ключ: значение» (стили [Script Info] и пр.) не наши
        };
        let key = key.trim().to_ascii_lowercase();
        if !in_events {
            continue; // Style:/Fontname:/… — v1 не рендерим (решение duopulse-178)
        }
        if key == "format" {
            event_fields = rest.split(',').map(|f| f.trim().to_ascii_lowercase()).collect();
        } else if key == "dialogue" {
            parse_dialogue(
                rest.trim_start(),
                line_no,
                &event_fields,
                &mut cues,
                &mut top_cue_starts,
                &mut warnings,
            );
        }
        // Comment:/Picture:/Sound:/Command: — не реплики, игнорируем молча
    }
    // Ключи top_cue_starts могут ссылаться на cue, выброшенные finalize
    // (пустой текст/вырожденный тайминг) — чистим по факту.
    let cues = finalize_cues(cues, &mut warnings);
    top_cue_starts.retain(|start| cues.iter().any(|c| c.start_ms == *start));
    top_cue_starts.sort_unstable();
    top_cue_starts.dedup();
    ParsedCues {
        cues,
        warnings,
        top_cue_starts,
    }
}

/// Событие с невидимым текстом: первый override-блок гасит заливку строк
/// (\1a&HFF& / \alpha&HFF&) — слои подложки градиента DuoPulse (duopulse-327);
/// репликой не является. Караоке-переход \t из прозрачного старта — остаётся.
fn is_invisible_event(raw_text: &str) -> bool {
    let head = raw_text.split('}').next().unwrap_or("").to_ascii_lowercase();
    (head.contains("\\1a&hff&") || head.contains("\\alpha&hff&")) && !head.contains("\\t(")
}

/// Стандартный порядок полей Dialogue ASS v4+ (SSA v4 отличается только
/// первым полем Marked вместо Layer — индексы Start/End/Text те же).
const DEFAULT_EVENT_FIELDS: [&str; 10] = [
    "layer", "start", "end", "style", "name", "marginl", "marginr", "marginv", "effect",
    "text",
];

/// Одна строка `Dialogue:`: поля по event_fields (Text — последнее, запятые
/// внутри текста сохраняет splitn), тайминг → cue, текст — чистка тегов.
fn parse_dialogue(
    rest: &str,
    line_no: usize,
    event_fields: &[String],
    cues: &mut Vec<Cue>,
    top_cue_starts: &mut Vec<i64>,
    warnings: &mut Vec<ParseWarning>,
) {
    let count = event_fields.len().max(2);
    let parts: Vec<&str> = rest.splitn(count, ',').collect();
    let field = |name: &str| -> Option<&str> {
        event_fields
            .iter()
            .position(|f| f == name)
            .and_then(|i| parts.get(i).copied())
    };
    let Some(start) = field("start").and_then(parse_timestamp) else {
        warnings.push(warn(line_no, "Dialogue без валидного начала — пропущена"));
        return;
    };
    let Some(end) = field("end").and_then(parse_timestamp) else {
        warnings.push(warn(line_no, "Dialogue без валидного конца — пропущена"));
        return;
    };
    // Текст — последнее поле Format (в ASS/SSA всегда последнее); файлах без
    // поля Text берём хвост строки как есть.
    let raw_text = field("text").unwrap_or_else(|| parts.last().copied().unwrap_or(""));
    // Слои подложки градиента DuoPulse (duopulse-327): текст события
    // полностью прозрачен — это коробка под строками, не реплика.
    if is_invisible_event(raw_text) {
        return;
    }
    let (text, top) = clean_text(raw_text);
    if text.trim().is_empty() {
        return; // рисунок {\p} или пустая реплика — не cue (молча: в опенингах их сотни)
    }
    if top {
        top_cue_starts.push(start);
    }
    cues.push(Cue {
        start_ms: start,
        end_ms: end,
        text,
    });
}

/// Чистка текста реплики: override-блоки `{\…}` вырезаются (из них берём
/// только выравнивание `\an7/8/9`, легаси `\a5/6/7` → верх), `\N`/`\n` →
/// перенос, `\h` → nbsp; рисунки (`{\p1}`…`{\p0}`) — текст между ними
/// выбрасывается. Возврат — (текст, верхнее ли расположение).
fn clean_text(raw: &str) -> (String, bool) {
    let chars: Vec<char> = raw.chars().collect();
    let mut out = String::with_capacity(raw.len());
    let mut top = false;
    let mut drawing = false;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == '{' {
            // Блок до парной `}` (без переноса); непарная — литерал (как libass)
            let Some(rel) = chars[i + 1..].iter().position(|&x| x == '}') else {
                out.push(c);
                i += 1;
                continue;
            };
            let block: String = chars[i + 1..i + 1 + rel].iter().collect();
            // \an — нумпад: 7/8/9 верх (последний тег в строке выигрывает)
            if let Some(n) = tag_u32(&block, "\\an") {
                top = (7..=9).contains(&n);
            }
            // легаси SSA \a: 5/6/7 — верх (лево/центр/право)
            if let Some(n) = tag_u32(&block, "\\a") {
                if (5..=7).contains(&n) {
                    top = true;
                }
            }
            if let Some(n) = tag_u32(&block, "\\p") {
                drawing = n != 0;
            }
            i += rel + 2;
            continue;
        }
        if drawing {
            i += 1;
            continue; // команды рисунка — не текст
        }
        if c == '\\' {
            match chars.get(i + 1) {
                Some('N') | Some('n') => {
                    out.push('\n');
                    i += 2;
                    continue;
                }
                Some('h') => {
                    out.push('\u{A0}');
                    i += 2;
                    continue;
                }
                _ => {} // прочие внетеговые `\x` — литерал
            }
        }
        out.push(c);
        i += 1;
    }
    (out, top)
}

// ---------------------------------------------------------------------------
// Генерация .ass (duopulse-289): вшивание дуо-строк в видео (ffmpeg -vf ass).
// Пишется ДИАМЕТРАЛЬНО упрощённый, но честный файл: заголовок со стилем
// «как плашка» (гайд 06 §6: оригинал — белый 100% кегля, перевод — фирменный
// лайм #bdfe4f 85%, третья и далее — 75% с прозрачностью), строки набора
// мержатся в реплики сегментами — активные cue всех дорожек на склейке их
// границ, порядок показа — перевод сверху (rowDisplayOrder плашки). Реплики
// верхнего расположения (top_starts, duopulse-178) идут событиями {\an8}.
//
// duopulse-316 (жалоба «при скачивании видео с вшитыми субтитрами они без
// рамки — настройки отображения не смотрит»): вид в кадре повторяет НАСТРОЙКИ
// ПЛАШКИ — их присылает контент-слой с ответом duoSet (живой styleInfo
// вкладки): рамка (BorderStyle=3 — коробка цветом подложки, сплошная, без
// растворения к краю, прозрачность как у plateCss — на 15% прозрачнее
// градиента), цвета строк, позиция низ/верх, отступ края и масштаб кегля.
// ---------------------------------------------------------------------------

/// Потолок ОДНОЙ строки набора (duopulse-200, тот же смысл, что в плашке
/// content/overlay/style.ts MAX_ROW_LINES/MAX_ROW_CHARS): ASR-окна и лирика
/// приходят cue по много строк — в кадре показываем хвост, обрезка помечается.
pub const MAX_ROW_LINES: usize = 3;
pub const MAX_ROW_CHARS: usize = 240;

/// Настройки отображения плашки для вшивания (duopulse-316): снимок живого
/// styleInfo вкладки — вид в кадре тот же, что при просмотре. Дефолты —
/// DEFAULT_SUBTITLE_STYLE content-слоя; мусор в JSON — поле за полем.
#[derive(Debug, Clone, PartialEq)]
pub struct AssStyle {
    /// Замкнутая рамка вокруг строк (BorderStyle=3 — коробка цветом подложки).
    pub plate_frame: bool,
    /// Цвет подложки, "#rrggbb" (база рамки/коробки).
    pub plate_color: String,
    /// Непрозрачность подложки 0–1 (в рамке — на 15% прозрачнее, как плашка).
    pub plate_opacity: f64,
    /// Цвет строки оригинала, "#rrggbb".
    pub original_color: String,
    /// Цвет строки перевода, "#rrggbb".
    pub translation_color: String,
    /// Цвет третьей и далее строк, "#rrggbb".
    pub muted_color: String,
    /// Позиция: "bottom" | "top" (Alignment 2/8 канвы).
    pub position: String,
    /// Отступ от края видео, % его высоты (MarginV канвы PlayResY).
    pub margin_pct: f64,
    /// Тёмная обводка строк (без рамки — Outline; в рамке коробка заменяет).
    pub text_stroke: bool,
    /// Масштаб кегля, % (10–300, колесо/панель плашки; duopulse-318).
    pub font_scale_pct: f64,
    /// Подложка включена (duopulse-318): выкл — без коробки рамки, только
    /// обводка строк.
    pub plate_enabled: bool,
    /// Поля подложки, % прежних (0–200; duopulse-318, дефолт 50) —
    /// масштабирует Outline коробки рамки.
    pub plate_padding_pct: f64,
    /// Кегль живой плашки в % высоты кадра (duopulse-327): Some — вшитые
    /// строки занимают ту же долю высоты кадра, что плашка при просмотре;
    /// None — прежняя формула (54 px канвы 1080 = 5%) × font_scale_pct.
    pub font_height_pct: Option<f64>,
    /// Пропорции кадра (ширина/высота медиа, duopulse-327): канва .ass
    /// повторяет пропорции — вертикальный Shorts не сжимает кегль. None — 16:9.
    pub aspect: Option<f64>,
}

impl Default for AssStyle {
    fn default() -> Self {
        Self {
            plate_frame: false,
            plate_color: "#0a0e17".into(),
            plate_opacity: 0.55,
            original_color: "#ffffff".into(),
            translation_color: "#bdfe4f".into(),
            muted_color: "#ffffff".into(),
            position: "bottom".into(),
            margin_pct: 6.0,
            text_stroke: true,
            font_scale_pct: 75.0,
            plate_enabled: true,
            plate_padding_pct: 50.0,
            font_height_pct: None,
            aspect: None,
        }
    }
}

impl AssStyle {
    /// Стиль из ответа контент-слоя (duopulse-316): поля живой плашки,
    /// отсутствующие/битые — дефолты по-полевого. None — стиль не прислан
    /// (старый контент) — вызывающий берёт AssStyle::default().
    pub fn from_reply(v: Option<&serde_json::Value>) -> Self {
        let Some(v) = v.filter(|v| v.is_object()) else {
            return Self::default();
        };
        let d = Self::default();
        let str_field = |name: &str, fallback: &str| -> String {
            v.get(name).and_then(|x| x.as_str()).and_then(parse_hex).map(|(r, g, b)| rgb_hex(r, g, b)).unwrap_or_else(|| fallback.to_string())
        };
        Self {
            plate_frame: v.get("plateFrame").and_then(|x| x.as_bool()).unwrap_or(d.plate_frame),
            plate_color: str_field("plateColor", &d.plate_color),
            plate_opacity: v
                .get("plateOpacity")
                .and_then(|x| x.as_f64())
                .filter(|x| (0.0..=1.0).contains(x))
                .unwrap_or(d.plate_opacity),
            original_color: str_field("originalColor", &d.original_color),
            translation_color: str_field("translationColor", &d.translation_color),
            muted_color: str_field("mutedColor", &d.muted_color),
            position: match v.get("position").and_then(|x| x.as_str()) {
                Some("top") => "top".into(),
                Some("bottom") => "bottom".into(),
                _ => d.position,
            },
            margin_pct: v
                .get("marginPct")
                .and_then(|x| x.as_f64())
                .filter(|x| (0.0..=25.0).contains(x))
                .unwrap_or(d.margin_pct),
            text_stroke: v.get("textStroke").and_then(|x| x.as_bool()).unwrap_or(d.text_stroke),
            font_scale_pct: v
                .get("fontScalePct")
                .and_then(|x| x.as_f64())
                .filter(|x| (SCALE_MIN_PCT..=SCALE_MAX_PCT).contains(x))
                .unwrap_or(d.font_scale_pct),
            plate_enabled: v.get("plateEnabled").and_then(|x| x.as_bool()).unwrap_or(d.plate_enabled),
            plate_padding_pct: v
                .get("platePaddingPct")
                .and_then(|x| x.as_f64())
                .filter(|x| (0.0..=PLATE_PADDING_MAX_PCT).contains(x))
                .unwrap_or(d.plate_padding_pct),
            font_height_pct: d.font_height_pct,
            aspect: d.aspect,
        }
    }

    /// Геометрия живой плашки из ответа контент-слоя (duopulse-327, поле
    /// plate {fontHeightPct, aspect, narrow}): кегль в % высоты кадра и
    /// пропорции медиа. Нет поля/мусор — по-полевому прежние формулы (5%
    /// канвы, канва 16:9); кегль Shorts уже учтён контент-слоем в fontHeightPct.
    pub fn with_plate(mut self, v: Option<&serde_json::Value>) -> Self {
        if let Some(v) = v.filter(|v| v.is_object()) {
            if let Some(pct) = v.get("fontHeightPct").and_then(|x| x.as_f64()) {
                if (0.3..=20.0).contains(&pct) {
                    self.font_height_pct = Some(pct);
                }
            }
            if let Some(a) = v.get("aspect").and_then(|x| x.as_f64()) {
                if (0.2..=5.0).contains(&a) {
                    self.aspect = Some(a);
                }
            }
        }
        self
    }
}

/// "#rgb"/"#rrggbb" → (r, g, b); прочее — None (канонизация как clampColor).
fn parse_hex(s: &str) -> Option<(u8, u8, u8)> {
    let s = s.trim();
    let h = s.strip_prefix('#')?;
    if h.len() == 3 && h.chars().all(|c| c.is_ascii_hexdigit()) {
        let a = h.as_bytes();
        let v = |i: usize| digit(a[i]) * 17;
        return Some((v(0), v(1), v(2)));
    }
    if h.len() == 6 && h.chars().all(|c| c.is_ascii_hexdigit()) {
        let a = h.as_bytes();
        return Some((digit(a[0]) * 16 + digit(a[1]), digit(a[2]) * 16 + digit(a[3]), digit(a[4]) * 16 + digit(a[5])));
    }
    None
}

/// hex-цифра ASCII → значение; вызывающий уже проверил is_ascii_hexdigit.
fn digit(c: u8) -> u8 {
    match c {
        b'0'..=b'9' => c - b'0',
        b'a'..=b'f' => c - b'a' + 10,
        _ => c - b'A' + 10,
    }
}

/// (r, g, b) → "#rrggbb" (канонический вид, как в json-ответе плашки).
fn rgb_hex(r: u8, g: u8, b: u8) -> String {
    format!("#{r:02x}{g:02x}{b:02x}")
}

/// Цвет ASS `&HAABBGGRR` из hex + прозрачностью alpha (0 — непрозрачный).
fn ass_color(hex: &str, alpha: f64) -> String {
    let (r, g, b) = parse_hex(hex).unwrap_or((255, 255, 255));
    let a = ((alpha.clamp(0.0, 1.0)) * 255.0).round() as u8;
    format!("&H{a:02X}{b:02X}{g:02X}{r:02X}")
}

/// Прозрачность сплошного фона рамки (duopulse-316): та же поправка, что у
/// plateCss плашки (content/overlay/style.ts FRAME_OPACITY_FACTOR) —
/// сплошная коробка на 15% прозрачнее градиента при том же plateOpacity.
const FRAME_OPACITY_FACTOR: f64 = 0.85;

/// Границы кегля и полей подложки — как в content/overlay/style.ts
/// (SCALE_MIN_PCT/SCALE_MAX_PCT/PLATE_PADDING_MAX_PCT; duopulse-318: кегль
/// от 10%, поля 0–200%).
const SCALE_MIN_PCT: f64 = 10.0;
const SCALE_MAX_PCT: f64 = 300.0;
const PLATE_PADDING_MAX_PCT: f64 = 200.0;

/// Кегли строк канвы PlayResY=1080 (гайд 06 §6: оригинал 100%, перевод 85%,
/// далее 75%): 54 px ≈ кегль плашки в полный кадр, дальше — пропорции.
const FS_ORIGINAL: f64 = 54.0;
const FS_TRANSLATION: f64 = 46.0;
const FS_MUTED: f64 = 41.0;
/// Поля коробки рамки (BorderStyle=3, duopulse-316): Outline стиля — в
/// единицах кегля канвы, масштабируется ScaledBorderAndShadow.
const FRAME_BOX_PAD: f64 = 14.0;

/// Дорожка набора для рендера: индекс в наборе задаёт стиль строки (как
/// rowStyleFor плашки — индекс дорожки, а не позиция показа).
pub struct AssTrack<'a> {
    /// 0 — дорожка набора (стиль по индексу), роль нужна только для порядка
    /// показа: перевод сверху, оригинал снизу (rowDisplayOrder без swap).
    pub translation: bool,
    pub cues: &'a [Cue],
    /// startMs реплик верхнего расположения (\an7/8/9 исходного файла,
    /// duopulse-178): их границы уходят в события плашки-верха.
    pub top_starts: &'a [i64],
}

/// Таймстамп `H:MM:SS.cc` (сантисекунды, формат [Events]).
fn fmt_ass_time(ms: i64) -> String {
    let cs = (ms.max(0) / 10) as u64;
    let (h, rest) = (cs / 360_000, cs % 360_000);
    let (m, rest) = (rest / 6_000, rest % 6_000);
    let (s, c) = (rest / 100, rest % 100);
    format!("{h}:{m:02}:{s:02}.{c:02}")
}

/// Потолок строки плашки в Rust (дуо плашки, duopulse-200): cue длиннее
/// потолка обрезается с хвоста (последние MAX_ROW_LINES строк / последние
/// MAX_ROW_CHARS символов, обрез по границе слова) с меткой «…» спереди —
/// в кадре то же, что видит плашка.
fn visible_row_text(text: &str) -> String {
    let norm = text.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = norm.split('\n').collect();
    if norm.chars().count() <= MAX_ROW_CHARS {
        if lines.len() <= MAX_ROW_LINES {
            return norm;
        }
        let tail: Vec<&str> = lines[lines.len() - MAX_ROW_LINES..].to_vec();
        let joined = tail.join("\n").trim_start().to_string();
        return format!("…{joined}");
    }
    let chars: Vec<char> = norm.chars().collect();
    let from = chars.len() - MAX_ROW_CHARS;
    let mut tail: String = chars[from..].iter().collect();
    // без полуслова: до первого пробела
    if let Some(sp) = tail.find(char::is_whitespace) {
        tail = tail[sp..].trim_start().to_string();
    }
    let tl: Vec<&str> = tail.split('\n').collect();
    if tl.len() > MAX_ROW_LINES {
        tail = tl[tl.len() - MAX_ROW_LINES..].join("\n");
    }
    let out = format!("…{}", tail.trim_start());
    if out.trim() == "…" {
        String::new()
    } else {
        out
    }
}

/// Текст реплики для .ass: литеральные `{`/`}` уводятся в полноширинные
/// (libass считывает `{\…}` override-блоками — скобка в реплике съела бы
/// хвост строки), переносы cue → `\N`.
fn escape_ass_text(text: &str) -> String {
    text.replace('{', "｛").replace('}', "｝").replace('\n', "\\N")
}

/// Высота канвы .ass, px: кегли, поля и отступы — в её единицах.
const PLAY_RES_Y: f64 = 1080.0;

/// Градиентная подложка в кадре (duopulse-327, жалоба «при скачивании видео
/// субтитры без подложки и рамки — настройки не смотрит»): libass градиентов
/// не рисует, а вид плашки по умолчанию с duopulse-318 — градиент (рамка
/// выкл), который вшивание прежде не рисовало вовсе. Плашка-градиент
/// собирается ВЛОЖЕННЫМИ слоями коробки BorderStyle=3 с тем же текстом и
/// клипом «от верха канвы до границы слоя»: у верха плашки слои все (плотность
/// plateOpacity), к нижнему краю — всё меньше, как linear-gradient плашки.
/// Слои растут от ИЗВЕСТНОГО края коробки: при Alignment 2 это низ (канва −
/// MarginV + поля), при Alignment 8 — верх (MarginV − поля).
/// Полоса слоя, px канвы, и пределы числа слоёв: полоса 4 px (двустрочная
/// плашка ≈ 100 px — 24 слоя) даёт спад без заметных ступеней, и у нижнего
/// края коробки спад заканчивается на ~5% (у градиента плашки там ноль).
/// Каждый слой — СВОЙ Layer ASS: libass расталкивает одновременные события
/// одного слоя вверх столбцом (коллизии субтитров — поймано живым рендером),
/// события разных слоёв не сталкиваются и рисуются по номеру — строки плашки
/// идут слоем выше всех слоёв коробки.
const GRADIENT_STRIP_PX: f64 = 4.0;
const GRADIENT_LAYERS_MIN: usize = 6;
const GRADIENT_LAYERS_MAX: usize = 24;
/// Высота строки текста libass, доли кегля — оценка высоты коробки для
/// раскладки полос. Живым рендером Arial: две строки 35+41 px + поля 2×7 =
/// 90 px коробки → строка ≈ 1,0 кегля. Оценка скорее меньше реальной
/// коробки: верх плашки тогда просто насыщен (все слои), не недобран.
const LINE_HEIGHT: f64 = 1.0;
/// Стиль коробки градиента: тот же кегль/позиция, текст невидим.
const BOX_STYLE: &str = "DPBox";

/// Стиль строки по индексу дорожки в наборе (rowStyleFor плашки): 0 —
/// оригинал (цвет стиля, 100% кегля), 1 — перевод (свой цвет, 85%), далее —
/// 75% кегля с прозрачностью 25%. Цвета и масштаб — настройки плашки
/// (duopulse-316: в кадре то же, что при просмотре). Override-блок строки.
fn row_override(index: usize, style: &AssStyle) -> String {
    let fs = row_font_px(index, font_scale(style)) as i64;
    // ASS-цвета &HAABBGGRR: лайм #bdfe4f → B=4f G=fe R=bd → &H004FFEBD;
    // прозрачность 25% (приглушённые строки) → альфа 0x40.
    // ass_color уже несёт префикс &H — не дублируем
    match index {
        0 => format!("{{\\fs{}\\c{}&}}", fs, ass_color(&style.original_color, 0.0)),
        1 => format!("{{\\fs{}\\c{}&}}", fs, ass_color(&style.translation_color, 0.0)),
        _ => format!("{{\\fs{}\\c{}&}}", fs, ass_color(&style.muted_color, 0.25)),
    }
}

/// Кегль строки по индексу дорожки (100/85/75% базового кегля канвы —
/// rowStyleFor плашки) × масштаб, px.
fn row_font_px(index: usize, scale: f64) -> f64 {
    let base = match index {
        0 => FS_ORIGINAL,
        1 => FS_TRANSLATION,
        _ => FS_MUTED,
    };
    (base * scale).round()
}

/// Масштаб кегля канвы: живой кегль плашки (duopulse-327 — та же доля
/// высоты кадра, что при просмотре) либо прежний — font_scale_pct к 5%
/// канвы (54 px из 1080).
fn font_scale(style: &AssStyle) -> f64 {
    match style.font_height_pct {
        Some(pct) => pct / (FS_ORIGINAL / PLAY_RES_Y * 100.0),
        None => style.font_scale_pct.clamp(SCALE_MIN_PCT, SCALE_MAX_PCT) / 100.0,
    }
}

/// Ширина канвы .ass (duopulse-327): высота 1080, ширина — пропорции кадра
/// (16:9 — прежние 1920, вертикальный Shorts 9:16 — 608). Прежде широкая
/// канва вписывалась в узкий кадр с сохранением пропорций — кегль в
/// скачанном Shorts сжимался втрое против обычного видео.
fn canvas_w(style: &AssStyle) -> i64 {
    match style.aspect {
        Some(a) if (0.2..=5.0).contains(&a) => (PLAY_RES_Y * a).round() as i64,
        _ => 1920,
    }
}

/// Отступ края канвы, px: marginPct высоты (0–25).
fn margin_v_px(style: &AssStyle) -> i64 {
    (style.margin_pct.clamp(0.0, 25.0) / 100.0 * PLAY_RES_Y).round() as i64
}

/// Поля коробки рамки/градиента, px канвы: FRAME_BOX_PAD × platePaddingPct
/// (duopulse-318; ScaledBorderAndShadow масштабирует их вместе с кадром).
fn box_pad_px(style: &AssStyle) -> i64 {
    (FRAME_BOX_PAD * style.plate_padding_pct.clamp(0.0, PLATE_PADDING_MAX_PCT) / 100.0).round() as i64
}

/// Режим градиентной подложки: рамка выкл, подложка вкл, непрозрачность > 0
/// (вид плашки по умолчанию с duopulse-318). Рамка — сплошная коробка
/// BorderStyle=3 самого стиля DP; подложка выкл/0 — только строки.
fn gradient_on(style: &AssStyle) -> bool {
    style.plate_enabled && !style.plate_frame && style.plate_opacity > 0.0
}

/// Строки [V4+ Styles] по настройкам плашки (duopulse-316). DP — строки
/// набора: рамка вкл — BorderStyle=3, коробка цветом подложки
/// (OutlineColour с прозрачностью plateOpacity×0.85 — как plateCss), поля
/// коробки — Outline = FRAME_BOX_PAD × platePaddingPct (duopulse-318); иначе
/// — обводка строк Outline=2 (textStroke плашки). Позиция — Alignment 2/8,
/// отступ края — MarginV = marginPct % высоты канвы. Градиентная подложка
/// (duopulse-327) — второй стиль DPBox: та же коробка с невидимым текстом,
/// прозрачность каждого слоя задаёт событие.
fn style_lines(style: &AssStyle) -> String {
    let fs = (FS_ORIGINAL * font_scale(style)).round() as i64;
    let margin_v = margin_v_px(style);
    let alignment = if style.position == "top" { 8 } else { 2 };
    // duopulse-318: подложка выкл или непрозрачность 0 — без коробки (как
    // plateCss плашки), только обводка строк; поля коробки масштабируются
    // настройкой platePaddingPct (дефолт 50% — вдвое уже).
    let plate_on = style.plate_enabled && style.plate_opacity > 0.0;
    let (border, outline, outline_color, back) = if plate_on && style.plate_frame {
        let box_color = ass_color(&style.plate_color, 1.0 - style.plate_opacity * FRAME_OPACITY_FACTOR);
        (3, box_pad_px(style), box_color.clone(), box_color)
    } else {
        let stroke = if style.text_stroke { 2_i64 } else { 0 };
        (1, stroke, ass_color("#000000", 0.0), "&H96000000".to_string())
    };
    let primary = ass_color(&style.original_color, 0.0);
    let mut out = format!(
        "Style: DP,Arial,{fs},{primary},&H00FFFFFF,{outline_color},{back},0,0,0,0,100,100,0,0,{border},{outline},0,{alignment},120,120,{margin_v},1\n"
    );
    if gradient_on(style) {
        // текст невидим (&HFFFFFFFF: альфа FF), коробка — цветом подложки
        let plate = ass_color(&style.plate_color, 0.0);
        out.push_str(&format!(
            "Style: {BOX_STYLE},Arial,{fs},&HFFFFFFFF,&H00FFFFFF,{plate},{plate},0,0,0,0,100,100,0,0,3,{},0,{alignment},120,120,{margin_v},1\n",
            box_pad_px(style)
        ));
    }
    out
}

/// Строка реплики плашки: override-блок строки + текст (в градиенте текст
/// повторяется в каждом слое подложки), кегль и число визуальных строк —
/// оценка высоты коробки.
struct PlateLine {
    text: String,
    font_px: f64,
    rows: usize,
}

impl PlateLine {
    fn new(index: usize, raw: &str, style: &AssStyle) -> Self {
        Self {
            text: format!("{}{}", row_override(index, style), escape_ass_text(raw)),
            font_px: row_font_px(index, font_scale(style)),
            rows: 1 + raw.matches('\n').count(),
        }
    }
}

/// Реплика плашки в кадре: строки набора — событие стиля DP (перевод сверху,
/// \N между). В режиме градиента (duopulse-327) под строками — коробка
/// вложенными слоями DPBox: слой k покрывает канву от верха до своей
/// границы; непрозрачность слоёв подобрана так, что накопленная линейно
/// спадает от plateOpacity у верха плашки до нуля у низа (как градиент
/// плашки). Слои — слой 0, строки — слой 1 (поверх коробки).
fn push_plate_event(
    out: &mut String,
    t0: i64,
    t1: i64,
    align_top: bool,
    lines: &[PlateLine],
    style: &AssStyle,
) {
    let (t0s, t1s) = (fmt_ass_time(t0), fmt_ass_time(t1));
    let align = if align_top { "{\\an8}" } else { "" };
    let text = lines.iter().map(|l| l.text.as_str()).collect::<Vec<_>>().join("\\N");
    if !gradient_on(style) {
        out.push_str(&format!("Dialogue: 0,{t0s},{t1s},DP,,0,0,0,,{align}{text}\n"));
        return;
    }
    // Оценка высоты коробки: строки (кегль × высота строки) + поля.
    let height = lines.iter().map(|l| l.font_px * LINE_HEIGHT * l.rows as f64).sum::<f64>()
        + 2.0 * box_pad_px(style) as f64;
    let layers = (height / GRADIENT_STRIP_PX)
        .round()
        .clamp(GRADIENT_LAYERS_MIN as f64, GRADIENT_LAYERS_MAX as f64) as usize;
    let strip = height / layers as f64;
    // Известный край коробки: Alignment 2 — низ (канва − MarginV + поля),
    // Alignment 8 — верх (MarginV − поля).
    let (edge, dir) = if align_top {
        (margin_v_px(style) as f64 - box_pad_px(style) as f64, 1.0)
    } else {
        (PLAY_RES_Y - margin_v_px(style) as f64 + box_pad_px(style) as f64, -1.0)
    };
    let top = style.plate_opacity.clamp(0.0, 1.0);
    for k in 1..=layers {
        // Накопленная непрозрачность после k слоёв — C_k = top × k/layers
        // (линейный градиент плашки); непрозрачность слоя — из предыдущей
        // накопленной: (C_k − C_{k−1}) / (1 − C_{k−1}).
        let prev = top * (k - 1) as f64 / layers as f64;
        let cumulative = top * k as f64 / layers as f64;
        let opacity = ((cumulative - prev) / (1.0 - prev)).clamp(0.0, 1.0);
        if opacity <= 0.004 {
            continue; // rounds to a fully transparent byte
        }
        // Слой k доходит до известного края коробки (низ при Alignment 2,
        // верх при Alignment 8) — у края самый прозрачный.
        let offset = if align_top { k as f64 * strip } else { (layers - k) as f64 * strip };
        let y = (edge + dir * offset).clamp(0.0, PLAY_RES_Y).round() as i64;
        // ASS-альфа — прозрачность (00 непрозрачно, FF прозрачно).
        let transparency = ((1.0 - opacity) * 255.0).round() as u8;
        out.push_str(&format!(
            "Dialogue: {k},{t0s},{t1s},{BOX_STYLE},,0,0,0,,{{\\1a&HFF&\\3a&H{transparency:02X}&\\clip(0,0,{},{y})}}{align}{text}\n",
            canvas_w(style)
        ));
    }
    // строки — слоем выше всех слоёв коробки
    out.push_str(&format!("Dialogue: {},{t0s},{t1s},DP,,0,0,0,,{align}{text}\n", layers + 1));
}

/// Собрать .ass набора дорожек со сдвигом показа offset_ms и стилем плашки
/// (duopulse-316 — вид в кадре как при просмотре: рамка/градиент/цвета/
/// позиция/масштаб; AssStyle::default() — прежний вид гайда 06 §6). Канва —
/// пропорции кадра (duopulse-327). Сдвиг пользователя — в кадре то же, что
/// видит плашка; уехавшие до нуля реплики обрезаются/выбрасываются. Пустой
/// набор — файл с заголовком без реплик.
pub fn write_ass(tracks: &[AssTrack], offset_ms: i64, style: &AssStyle) -> String {
    // (start, end, text, top) со сдвигом; выброшенные cue сдвигом не участвуют
    let shifted: Vec<Vec<(i64, i64, String, bool)>> = tracks
        .iter()
        .map(|t| {
            let top: std::collections::HashSet<i64> =
                t.top_starts.iter().copied().collect();
            t.cues
                .iter()
                .filter_map(|c| {
                    let start = c.start_ms + offset_ms;
                    let end = c.end_ms + offset_ms;
                    if end <= 0 || start >= end {
                        return None;
                    }
                    let text = visible_row_text(&c.text);
                    if text.trim().is_empty() {
                        return None;
                    }
                    Some((start.max(0), end, text, top.contains(&c.start_ms)))
                })
                .collect()
        })
        .collect();
    // склейки сегментов — все границы всех дорожек
    let mut points: Vec<i64> = Vec::new();
    for tr in &shifted {
        for (s, e, _, _) in tr {
            points.push(*s);
            points.push(*e);
        }
    }
    points.sort_unstable();
    points.dedup();
    let mut out = String::from(
        "[Script Info]\n\
         ; DuoPulse — вшитые дуо-субтитры (duopulse-289), стиль как у плашки\n\
         ScriptType: v4.00+\n",
    );
    out.push_str(&format!("PlayResX: {}\nPlayResY: 1080\n", canvas_w(style)));
    out.push_str(
        "WrapStyle: 0\n\
         ScaledBorderAndShadow: yes\n\
         \n\
         [V4+ Styles]\n\
         Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n",
    );
    out.push_str(&style_lines(style));
    out.push_str("\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n");
    for w in points.windows(2) {
        let (t0, t1) = (w[0], w[1]);
        // порядок показа — как rowDisplayOrder плашки: переводы сверху,
        // внутри групп порядок набора стабилен
        let mut order: Vec<usize> = (0..tracks.len())
            .filter(|&i| !shifted[i].is_empty())
            .collect();
        order.sort_by_key(|&i| !tracks[i].translation);
        let mut lines: Vec<PlateLine> = Vec::new();
        let mut top_lines: Vec<PlateLine> = Vec::new();
        for &i in &order {
            // активный cue дорожки на t0: последний начавшийся и не закончившийся
            let cue = shifted[i]
                .iter()
                .filter(|(s, e, _, _)| *s <= t0 && *e > t0)
                .max_by_key(|(s, _, _, _)| *s);
            let Some((_, _, text, top)) = cue else { continue };
            let line = PlateLine::new(i, text, style);
            if *top {
                top_lines.push(line);
            } else {
                lines.push(line);
            }
        }
        if !lines.is_empty() {
            push_plate_event(&mut out, t0, t1, false, &lines, style);
        }
        if !top_lines.is_empty() {
            // верхняя плашка — своё событие на тот же сегмент
            push_plate_event(&mut out, t0, t1, true, &top_lines, style);
        }
    }
    out
}

/// Значение числового тега `\имя<цифры>` в блоке override (`\an8` → 8);
/// отрицательные/дробные значения тегов не бывает у интересующих нас тегов.
fn tag_u32(block: &str, name: &str) -> Option<u32> {
    let mut from = 0;
    while let Some(rel) = block[from..].find(name) {
        let digits_start = from + rel + name.len();
        let digits: String = block[digits_start..]
            .chars()
            .take_while(|c| c.is_ascii_digit())
            .collect();
        if let Ok(v) = digits.parse() {
            return Some(v);
        }
        from = digits_start;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "\u{FEFF}[Script Info]\r\nTitle: тест\r\nPlayResX: 1920\r\n\r\n[V4+ Styles]\r\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\r\nStyle: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,2,2,10,10,10,1\r\n\r\n[Events]\r\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\r\n";

    fn ass(events: &[&str]) -> String {
        let mut s = String::from(SAMPLE);
        for e in events {
            s.push_str("Dialogue: ");
            s.push_str(e);
            s.push_str("\r\n");
        }
        s
    }

    #[test]
    fn basic_dialogue_text_and_timing() {
        let out = parse(&ass(&["0,0:00:01.00,0:00:03.50,Default,,0,0,0,,Привет, мир{\\i1}!{\\i0}"]));
        assert_eq!(
            out.cues,
            vec![Cue {
                start_ms: 1_000,
                end_ms: 3_500,
                text: "Привет, мир!".into(),
            }]
        );
        assert!(out.warnings.is_empty());
        assert!(out.top_cue_starts.is_empty());
    }

    #[test]
    fn tags_newline_nbsp_and_strip() {
        let out = parse(&ass(&[
            "0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\fs28\\c&HFFFFFF&}первая строка\\Nвторая{\\r} строка",
            "0,0:00:03.00,0:00:04.00,Default,,0,0,0,,слово\\hврозянк5, \\nперенос",
            "0,0:00:05.00,0:00:06.00,Default,,0,0,0,,{\\pos(960,1000)}знак у позиции",
        ]));
        assert_eq!(out.cues[0].text, "первая строка\nвторая строка");
        assert_eq!(out.cues[1].text, "слово\u{A0}врозянк5, \nперенос");
        assert_eq!(out.cues[2].text, "знак у позиции"); // \pos не рендерим, текст жив
        assert!(out.top_cue_starts.is_empty());
    }

    #[test]
    fn top_alignment_an_and_legacy_ssa() {
        let out = parse(&ass(&[
            "0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\an8}Заголовок серии",
            "0,0:00:03.00,0:00:04.00,Default,,0,0,0,,{\\an2}диалог снизу",
            "0,0:00:05.00,0:00:06.00,Default,,0,0,0,,{\\a6}легаси-верх (SSA)",
            "0,0:00:07.00,0:00:08.00,Default,,0,0,0,,{\\an9}{\\an2}последний тег выигрывает",
        ]));
        assert_eq!(out.top_cue_starts, vec![1_000, 5_000]); // \an9→\an2 отменил верх
        assert_eq!(out.cues.len(), 4);
    }

    #[test]
    fn drawings_dropped_karaoke_stripped() {
        let out = parse(&ass(&[
            "{\\p1}m 0 0 l 100 0 100 100 0 100{\\p0}",
            "0,0:00:01.00,0:00:05.00,Default,,0,0,0,,{\\k20}ка{\\k30}ра{\\k50}оке",
            "0,0:00:06.00,0:00:07.00,Default,,0,0,0,,{\\p1\\an8}m 0 0 l 9 9{\\p0}текст после рисунка",
        ]));
        // строка-рисунок без тайминга полей не имеет — это Dialogue-поля: первый
        // элемент тут реально «0,0:00:…» отсутствует, пропустится как битый
        // (проверяется ниже отдельно); здесь — чистые случаи:
        assert_eq!(out.cues.len(), 2, "{:?}", out.cues);
        assert_eq!(out.cues[0].text, "караоке"); // \k вырезан, текст цел
        assert_eq!(out.cues[1].text, "текст после рисунка");
        // \an8 относится к строке целиком (у libass выравнивание — свойство
        // события): реплика с хвостом после рисунка — верхняя
        assert_eq!(out.top_cue_starts, vec![6_000]);
    }

    #[test]
    fn drawing_only_line_is_not_a_cue() {
        // Рисунок как полноценная Dialogue-строка (типовой опенинг): вся строка —
        // команды, после чистки пусто → cue нет, предупреждений-потопа нет.
        let out = parse(&ass(&[
            "0,0:00:01.00,0:00:05.00,Default,,0,0,0,,{\\p1}m 0 0 l 100 0 100 100 0 100{\\p0}",
        ]));
        assert!(out.cues.is_empty());
        assert!(out.warnings.is_empty());
    }

    #[test]
    fn comments_and_other_events_ignored() {
        let mut src = ass(&["0,0:00:01.00,0:00:02.00,Default,,0,0,0,,живая реплика"]);
        src.push_str("Comment: 0,0:00:09.00,0:00:10.00,Default,,0,0,0,,закомментированная\r\n");
        src.push_str("Picture: 0,0:00:09.00,0:00:10.00,Default,,0,0,0,,картинка\r\n");
        let out = parse(&src);
        assert_eq!(out.cues.len(), 1);
        assert_eq!(out.cues[0].text, "живая реплика");
    }

    #[test]
    fn ssa_v4_marked_format_and_missing_format() {
        // SSA v4: поле Marked вместо Layer — порядок полей по Format
        let ssa = "[Script Info]\n\
                   \n\
                   [V4 Styles]\n\
                   Format: Name, Fontname, Fontsize\n\
                   Style: Default,Arial,20\n\
                   \n\
                   [Events]\n\
                   Format: Marked, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n\
                   Dialogue: Marked=0,0:00:01.00,0:00:02.00,Default,,0,0,0,,диалог SSA";
        let out = parse(ssa);
        assert_eq!(
            out.cues,
            vec![Cue {
                start_ms: 1_000,
                end_ms: 2_000,
                text: "диалог SSA".into(),
            }]
        );
        // Файл без Format в [Events] — стандартный порядок ASS
        let noformat = "[Script Info]\n\n[Events]\n\
                        Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,без Format";
        assert_eq!(parse(noformat).cues.len(), 1);
    }

    #[test]
    fn timestamps_centiseconds_and_lenient() {
        let out = parse(&ass(&[
            "0,0:00:01.05,0:00:02.00,Default,,0,0,0,,сантисекунды", // .05 = 50 мс
            "0,1:02:03.400,1:02:04.000,Default,,0,0,0,,часы", // H:MM:SS.mmm тоже терпим
        ]));
        assert_eq!(out.cues[0].start_ms, 1_050);
        assert_eq!(out.cues[1].start_ms, 3_723_400);
    }

    #[test]
    fn broken_dialogues_warn_and_continue() {
        let out = parse(&ass(&[
            "0,не-время,0:00:02.00,Default,,0,0,0,,битое начало",
            "0,0:00:03.00,тоже-битое,Default,,0,0,0,,битый конец",
            "0,0:00:05.00,0:00:06.00,Default,,0,0,0,,живая",
        ]));
        assert_eq!(out.cues.len(), 1);
        assert_eq!(out.cues[0].text, "живая");
        assert_eq!(out.warnings.len(), 2);
        assert!(out.warnings.iter().all(|w| w.line > 0));
    }

    #[test]
    fn commas_inside_text_preserved() {
        let out = parse(&ass(&["0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Запятые, внутри, текста — целы"]));
        assert_eq!(out.cues[0].text, "Запятые, внутри, текста — целы");
    }

    #[test]
    fn top_start_dropped_when_cue_filtered() {
        // Верхняя реплика с вырожденным таймингом уходит из finalize — ключ
        // top_cue_starts на неё ссылаться не должен.
        let out = parse(&ass(&[
            "0,0:00:05.00,0:00:05.00,Default,,0,0,0,,{\\an8}нулевая длительность",
            "0,0:00:01.00,0:00:02.00,Default,,0,0,0,,обычная",
        ]));
        assert_eq!(out.cues.len(), 1);
        assert!(out.top_cue_starts.is_empty());
    }

    #[test]
    fn real_world_libass_samples() {
        // libass compare/test sub1: {\t(\frz+180)}A — анимация вырезается
        let sub1 = "\u{FEFF}[Script Info]\nPlayResX: 320\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Aileron,200,&H000000FF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,8,0,5,10,10,10,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:00.00,0:00:04.00,Default,,0,0,0,,{\\t(\\frz+180)}A\n";
        let out = parse(sub1);
        assert_eq!(
            out.cues,
            vec![Cue {
                start_ms: 0,
                end_ms: 4_000,
                text: "A".into(),
            }]
        );
    }

    #[test]
    fn fixture_sample_ass_light_anime_release() {
        // e2e/fixtures/subtitles/sample.ass — «лёгкий» аниме-релиз: знаки
        // \an8, \pos, караоке {\k}, fade, рисунок {\p}, Comment, стили.
        let out = parse(include_str!("../../../e2e/fixtures/subtitles/sample.ass"));
        assert_eq!(out.cues.len(), 6, "{:?}", out.cues);
        assert_eq!(out.cues[0].text, "ШКОЛА АРИСУ — эпизод 1"); // {\i} вырезаны
        assert_eq!(out.cues[1].text, "Табличка у входа"); // \pos вырезан
        assert_eq!(out.cues[2].text, "Привет! Давно не виделись.\nКак дела?");
        assert_eq!(out.cues[3].text, "Всё\u{A0}отлично, спасибо"); // \h → nbsp
        assert_eq!(out.cues[4].text, "опэнинг — караоке и fade не рендерим, текст цел");
        assert_eq!(out.cues[5].text, "Конец серии\nскоро продолжение");
        assert_eq!(out.top_cue_starts, vec![1_000, 16_000]); // {\an8}-знаки
        // Знак (1–3 с) и табличка (1,5–3,5 с) нарочно перекрываются — это
        // диагноз перекрытия (движок показа смёржит), не ошибка разбора.
        assert!(out.warnings.iter().all(|w| w.message.contains("перекрывает")), "{:?}", out.warnings);
    }

    #[test]
    fn parse_auto_routes_ass_by_script_info() {
        let parsed = super::super::parse_auto(&ass(&["0,0:00:01.00,0:00:02.00,Default,,0,0,0,,автодетект"]));
        assert_eq!(parsed.cues.len(), 1);
        assert_eq!(parsed.cues[0].text, "автодетект");
        // SRT-подобный вход по-прежнему идёт в SubRip (не в ass по «[»)
        let srt = "1\n00:00:01,000 --> 00:00:02,000\nhi\n";
        assert_eq!(super::super::parse_auto(srt).cues.len(), 1);
    }

    // --- генерация (duopulse-289): вшивание дуо в видео ----------------------

    fn cue(start: i64, end: i64, text: &str) -> Cue {
        Cue { start_ms: start, end_ms: end, text: text.into() }
    }

    fn dialogues(s: &str) -> Vec<&str> {
        s.lines().filter(|l| l.starts_with("Dialogue: ") && l.contains(",DP,,")).collect()
    }

    #[test]
    fn write_ass_duo_segment_translation_on_top() {
        // кегль 100% задан явно: проверяем раскладку строк, а не дефолт масштаба (duopulse-318 — 75%)
        // оригинал + перевод на общем окне — ОДНА реплика двумя строками,
        // перевод сверху (rowDisplayOrder плашки), стили по индексу дорожки
        let tracks = [
            AssTrack { translation: false, cues: &[cue(1_000, 3_000, "Hello world")], top_starts: &[] },
            AssTrack { translation: true, cues: &[cue(1_000, 3_000, "Привет мир")], top_starts: &[] },
        ];
        let out = write_ass(&tracks, 0, &AssStyle { font_scale_pct: 100.0, ..AssStyle::default() });
        let d = dialogues(&out);
        assert_eq!(d.len(), 1, "одна склейка на общее окно: {out}");
        assert!(
            d[0].starts_with("Dialogue: 25,0:00:01.00,0:00:03.00,DP,,0,0,0,,"),
            "{d:?}"
        );
        // перевод (индекс 1, лайм) — ПЕРВЫЙ, оригинал (белый) — вторым, \N между
        let text = d[0].rsplit("0,,").next().unwrap();
        assert_eq!(
            text,
            "{\\fs46\\c&H004FFEBD&}Привет мир\\N{\\fs54\\c&H00FFFFFF&}Hello world"
        );
        // заголовок — стиль плашки на 1080p-канве
        assert!(out.contains("PlayResX: 1920") && out.contains("PlayResY: 1080"));
        assert!(out.contains("Style: DP,Arial,54"));
    }

    #[test]
    fn write_ass_separate_windows_and_order_stable() {
        // кегль 100% задан явно: проверяем раскладку строк, а не дефолт масштаба (duopulse-318 — 75%)
        // непересекающиеся окна — реплики раздельно; два перевода сверху в
        // порядке набора, оригинал снизу
        let tracks = [
            AssTrack { translation: false, cues: &[cue(0, 1_000, "A"), cue(4_000, 5_000, "B")], top_starts: &[] },
            AssTrack { translation: true, cues: &[cue(4_000, 5_000, "А")], top_starts: &[] },
            AssTrack { translation: true, cues: &[cue(4_000, 5_000, "А2")], top_starts: &[] },
        ];
        let out = write_ass(&tracks, 0, &AssStyle { font_scale_pct: 100.0, ..AssStyle::default() });
        let d = dialogues(&out);
        assert_eq!(d.len(), 2, "{out}");
        assert_eq!(
            d[0].rsplit("0,,").next().unwrap(),
            "{\\fs54\\c&H00FFFFFF&}A"
        );
        assert_eq!(
            d[1].rsplit("0,,").next().unwrap(),
            "{\\fs46\\c&H004FFEBD&}А\\N{\\fs41\\c&H40FFFFFF&}А2\\N{\\fs54\\c&H00FFFFFF&}B"
        );
    }

    #[test]
    fn write_ass_offset_shifts_and_clamps() {
        let tracks = [AssTrack { translation: false, cues: &[cue(1_000, 3_000, "x"), cue(500, 900, "y")], top_starts: &[] }];
        // сдвиг пользователя +2 с: оба живы, времена уехали
        let out = write_ass(&tracks, 2_000, &AssStyle::default());
        assert!(out.contains("0:00:02.50,0:00:02.90"), "{out}");
        assert!(out.contains("0:00:03.00,0:00:05.00"), "{out}");
        // сдвиг −1,1 с: «y» уехал до нуля и выброшен, «x» подрезан стартом
        let out = write_ass(&tracks, -1_100, &AssStyle::default());
        let d = dialogues(&out);
        assert_eq!(d.len(), 1);
        assert!(d[0].contains("0:00:00.00,0:00:01.90"), "{d:?}");
    }

    #[test]
    fn write_ass_row_cap_takes_tail() {
        // ASR-окно гигантом (duopulse-200): хвост 3 строк, метка «…»
        let long = "l1\nl2\nl3\nl4\nl5";
        let tracks = [AssTrack { translation: false, cues: &[cue(0, 1_000, long)], top_starts: &[] }];
        let out = write_ass(&tracks, 0, &AssStyle::default());
        assert!(out.contains("…l3\\Nl4\\Nl5"), "{out}");
        // обычные двухстрочные реплики — без изменений
        let ok = [AssTrack { translation: false, cues: &[cue(0, 1_000, "a\nb")], top_starts: &[] }];
        assert!(write_ass(&ok, 0, &AssStyle::default()).contains("a\\Nb"));
    }

    #[test]
    fn write_ass_escapes_braces_and_top_cues() {
        // кегль 100% задан явно: проверяем раскладку строк, а не дефолт масштаба (duopulse-318 — 75%)
        // литеральные { } — полноширинные (libass иначе съест текст как блок)
        let tracks = [AssTrack {
            translation: false,
            cues: &[cue(0, 1_000, "{шутка}")],
            top_starts: &[0],
        }];
        let out = write_ass(&tracks, 0, &AssStyle { font_scale_pct: 100.0, ..AssStyle::default() });
        let d = dialogues(&out);
        assert_eq!(d.len(), 1);
        assert!(d[0].contains("{\\an8}{\\fs54\\c&H00FFFFFF&}｛шутка｝"), "{d:?}");
    }

    #[test]
    fn write_ass_empty_set_is_header_only() {
        let out = write_ass(&[], 0, &AssStyle::default());
        assert!(out.contains("[Events]"));
        assert!(dialogues(&out).is_empty());
        // пустой текст реплики — реплики нет
        let tracks = [AssTrack { translation: false, cues: &[cue(0, 1_000, "  ")], top_starts: &[] }];
        assert!(dialogues(&write_ass(&tracks, 0, &AssStyle::default())).is_empty());
    }

    // --- duopulse-316: вшитые субтитры — настройки отображения плашки ------

    #[test]
    fn ass_style_from_reply_fields_defaults_and_garbage() {
        // стиль не прислан/не объект — дефолты плашки
        assert_eq!(AssStyle::from_reply(None), AssStyle::default());
        assert_eq!(
            AssStyle::from_reply(Some(&serde_json::json!("мусор"))),
            AssStyle::default()
        );
        assert_eq!(AssStyle::from_reply(Some(&serde_json::json!({}))), AssStyle::default());
        // живые поля контент-слоя — по-полевое чтение
        let s = AssStyle::from_reply(Some(&serde_json::json!({
            "plateFrame": false, "plateColor": "#ABC", "plateOpacity": 0.5,
            "originalColor": "#ff0000", "translationColor": "#00ff00", "mutedColor": "#0000ff",
            "position": "top", "marginPct": 12, "textStroke": false, "fontScalePct": 200,
        })));
        assert_eq!(s.plate_frame, false);
        assert_eq!(s.plate_color, "#aabbcc"); // #RGB → канонический #rrggbb
        assert_eq!(s.plate_opacity, 0.5);
        assert_eq!(s.original_color, "#ff0000");
        assert_eq!(s.translation_color, "#00ff00");
        assert_eq!(s.muted_color, "#0000ff");
        assert_eq!(s.position, "top");
        assert_eq!(s.margin_pct, 12.0);
        assert_eq!(s.text_stroke, false);
        assert_eq!(s.font_scale_pct, 200.0);
        // мусор в полях — дефолты по-полевого (не весь стиль целиком)
        let g = AssStyle::from_reply(Some(&serde_json::json!({
            "plateColor": "не цвет", "plateOpacity": 5.0, "position": "middle",
            "marginPct": -3.0, "fontScalePct": 1000.0, "platePaddingPct": 9999.0,
        })));
        assert_eq!(g.plate_color, "#0a0e17");
        assert_eq!(g.plate_opacity, 0.55);
        assert_eq!(g.position, "bottom");
        assert_eq!(g.margin_pct, 6.0);
        assert_eq!(g.font_scale_pct, 75.0);
        assert_eq!(g.plate_padding_pct, 50.0);
        // duopulse-318: подложка выкл и поля — читаются; кегль от 10% проходит
        let p = AssStyle::from_reply(Some(&serde_json::json!({
            "plateEnabled": false, "platePaddingPct": 120, "fontScalePct": 20,
        })));
        assert!(!p.plate_enabled);
        assert_eq!(p.plate_padding_pct, 120.0);
        assert_eq!(p.font_scale_pct, 20.0);
    }

    #[test]
    fn write_ass_frame_style_matches_plaque() {
        // дефолт (duopulse-318: рамка выкл, кегль 75%): BorderStyle=1 с обводкой
        // строк Outline=2 (textStroke плашки), кегль 54×0,75 = 40,5 → 41,
        // Alignment 2, отступ MarginV = 6% канвы 1080 = 65
        let out = write_ass(&[], 0, &AssStyle::default());
        assert!(
            out.contains("Style: DP,Arial,41,&H00FFFFFF,&H00FFFFFF,&H00000000,&H96000000,0,0,0,0,100,100,0,0,1,2,0,2,120,120,65,1"),
            "{out}"
        );
        // рамка вкл (непрозрачность 0,78, поля 100% — вид до 318): коробка цветом
        // подложки (BorderStyle=3) с прозрачностью plateOpacity×0.85 — как
        // plateCss плашки (0.78×0.85=0.663 → альфа (1−0.663)·255 = 86 = 0x56),
        // поля 14, Alignment 2
        let frame = write_ass(
            &[],
            0,
            &AssStyle { plate_frame: true, plate_opacity: 0.78, plate_padding_pct: 100.0, ..AssStyle::default() },
        );
        assert!(
            frame.contains("Style: DP,Arial,41,&H00FFFFFF,&H00FFFFFF,&H56170E0A,&H56170E0A,0,0,0,0,100,100,0,0,3,14,0,2,120,120,65,1"),
            "{frame}"
        );
        // позиция верх — Alignment 8
        let top = write_ass(&[], 0, &AssStyle { position: "top".into(), ..AssStyle::default() });
        assert!(top.contains(",0,8,120,120,65,1"), "{top}");
        // обводка выкл (без рамки): BorderStyle=1 без Outline
        let plain = write_ass(&[], 0, &AssStyle { text_stroke: false, ..AssStyle::default() });
        assert!(
            plain.contains("Style: DP,Arial,41,&H00FFFFFF,&H00FFFFFF,&H00000000,&H96000000,0,0,0,0,100,100,0,0,1,0,0,2,120,120,65,1"),
            "{plain}"
        );
        // полная непрозрачность подложки — коробка с поправкой рамки (×0.85):
        // альфа (1−0.85)=0.15 → 0x26, как plateCss при plateOpacity=1
        let solid = write_ass(
            &[],
            0,
            &AssStyle { plate_frame: true, plate_opacity: 1.0, ..AssStyle::default() },
        );
        assert!(solid.contains("&H26170E0A,"), "{solid}");
    }

    #[test]
    fn write_ass_plate_enabled_and_padding_follow_style() {
        // duopulse-318: поля коробки — FRAME_BOX_PAD × platePaddingPct:
        // дефолт 50% → 7; 200% → 28
        let half = write_ass(&[], 0, &AssStyle { plate_frame: true, ..AssStyle::default() });
        assert!(half.contains(",0,0,3,7,0,2,120,120,65,1"), "{half}");
        let wide = write_ass(
            &[],
            0,
            &AssStyle { plate_frame: true, plate_padding_pct: 200.0, ..AssStyle::default() },
        );
        assert!(wide.contains(",0,0,3,28,0,2,120,120,65,1"), "{wide}");
        // подложка выкл — рамка не рисуется даже при plateFrame: BorderStyle=1,
        // обводка строк (как plateCss плашки — фон none)
        let off = write_ass(
            &[],
            0,
            &AssStyle { plate_frame: true, plate_enabled: false, ..AssStyle::default() },
        );
        assert!(off.contains(",&H00000000,&H96000000,0,0,0,0,100,100,0,0,1,2,0,2,"), "{off}");
        // непрозрачность 0 — тоже без коробки (как plateCss гасит кольцо)
        let zero = write_ass(
            &[],
            0,
            &AssStyle { plate_frame: true, plate_opacity: 0.0, ..AssStyle::default() },
        );
        assert!(zero.contains(",1,2,0,2,120,120,65,1"), "{zero}");
    }

    #[test]
    fn write_ass_row_colors_scale_and_margin_follow_style() {
        // цвета строк — настройки плашки (перевод красный, кегль 200%),
        // отступ края 12% канвы = 130
        let style = AssStyle {
            translation_color: "#ff0000".into(),
            margin_pct: 12.0,
            font_scale_pct: 200.0,
            ..AssStyle::default()
        };
        let tracks = [
            AssTrack { translation: false, cues: &[cue(0, 1_000, "orig")], top_starts: &[] },
            AssTrack { translation: true, cues: &[cue(0, 1_000, "перев")], top_starts: &[] },
        ];
        let out = write_ass(&tracks, 0, &style);
        // оригинал 54×2=108 белый; перевод 46×2=92 красный #ff0000 → &H000000FF
        assert!(out.contains("{\\fs108\\c&H00FFFFFF&}orig"), "{out}");
        assert!(out.contains("{\\fs92\\c&H000000FF&}перев"), "{out}");
        assert!(out.contains(",120,120,130,1"), "{out}");
    }

    #[test]
    #[ignore = "смоук duopulse-289: DUOPULSE_289_ASS_OUT=<файл> выгружает .ass дуо-набора для ручной проверки ffmpeg-вшивания (вшить кадр testsrc, сверить рендер libass)"]
    fn write_ass_smoke_fixture() {
        let out_path = std::env::var("DUOPULSE_289_ASS_OUT").unwrap();
        let tracks = [
            AssTrack { translation: false, cues: &[cue(500, 3_500, "Hello, DuoPulse friends")], top_starts: &[] },
            AssTrack { translation: true, cues: &[cue(500, 3_500, "Привет, друзья DuoPulse")], top_starts: &[] },
        ];
        std::fs::write(&out_path, write_ass(&tracks, 0, &AssStyle::default())).unwrap();
    }

    /// Слои коробки градиента: (граница клипа по Y, байт прозрачности \3a)
    /// в порядке следования.
    fn box_layers(s: &str) -> Vec<(i64, u8)> {
        s.lines()
            .filter(|l| l.contains(",DPBox,,"))
            .map(|l| {
                let clip = l.split("\\clip(0,0,").nth(1).unwrap();
                let y: i64 = clip.split(')').next().unwrap().rsplit(',').next().unwrap().parse().unwrap();
                let byte = l.split("\\3a&H").nth(1).unwrap();
                (y, u8::from_str_radix(&byte[..2], 16).unwrap())
            })
            .collect()
    }

    #[test]
    fn write_ass_gradient_plate_is_layered_box() {
        // вид плашки по умолчанию (рамка выкл, подложка вкл — duopulse-318/327):
        // под строками коробка вложенными слоями DPBox — непрозрачность копится
        // к верху плашки до plateOpacity, реплика — одна, слоем 1 поверх
        let tracks = [
            AssTrack { translation: false, cues: &[cue(1_000, 3_000, "Hello world")], top_starts: &[] },
            AssTrack { translation: true, cues: &[cue(1_000, 3_000, "Привет мир")], top_starts: &[] },
        ];
        let out = write_ass(&tracks, 0, &AssStyle::default());
        let d = dialogues(&out);
        assert_eq!(d.len(), 1, "реплика одна — строка поверх слоёв подложки: {out}");
        assert!(d[0].starts_with("Dialogue: 24,0:00:01.00,0:00:03.00,DP,,0,0,0,,"), "{d:?}");
        // коробка: (35 + 41)×1,0 + 2×7 = 90 px, полосы по 4 → 23 слоя
        let layers = box_layers(&out);
        assert_eq!(layers.len(), 23, "{out}");
        // известный край — низ плашки: 1080 − 65 (MarginV) + 7 (поля) = 1022;
        // границы растут к краю, последний слой — до края
        assert!(layers.windows(2).all(|w| w[0].0 < w[1].0), "границы растут к низу: {layers:?}");
        assert!(layers.iter().all(|(y, _)| *y >= 920 && *y <= 1022), "{layers:?}");
        assert_eq!(layers.last().unwrap().0, 1022, "последний слой доходит до края коробки");
        // накопленная непрозрачность всех слоёв — plateOpacity 0,55 (линейный
        // градиент от неё у верха плашки к нулю у низа); непрозрачность слоя
        // у края выше одиночного верхнего (та же доля спада на меньший остаток) —
        // байт ПРОЗРАЧНОСТИ (a/255 — непрозрачность слоя) убывает к краю
        let cum = 1.0 - layers.iter().map(|(_, a)| *a as f64 / 255.0).product::<f64>();
        assert!((cum - 0.55).abs() < 0.03, "{cum}");
        assert!(layers.windows(2).all(|w| w[0].1 >= w[1].1), "{layers:?}");
        // верхний слой — прозрачность 0xF9, нижний — 0xF2; каждый слой — свой
        // Layer (1..23), строки — слоем 24; стиль коробки — невидимый текст,
        // цвет подложки, BorderStyle=3, поля 7 (50% от 14)
        assert!(out.contains("Dialogue: 1,0:00:01.00,0:00:03.00,DPBox,,0,0,0,,{\\1a&HFF&\\3a&HF9&\\clip(0,0,1920,"), "{out}");
        assert!(out.contains("Dialogue: 23,0:00:01.00,0:00:03.00,DPBox,,0,0,0,,{\\1a&HFF&\\3a&HF2&\\clip("), "{out}");
        assert!(
            out.contains("Style: DPBox,Arial,41,&HFFFFFFFF,&H00FFFFFF,&H00170E0A,&H00170E0A,0,0,0,0,100,100,0,0,3,7,0,2,120,120,65,1"),
            "{out}"
        );
        // рамка вкл — сплошная коробка самого стиля DP, слоёв нет, реплика — слой 0;
        // подложка выкл — тоже без слоёв
        let frame = write_ass(&tracks, 0, &AssStyle { plate_frame: true, ..AssStyle::default() });
        assert!(box_layers(&frame).is_empty() && !frame.contains("DPBox"));
        assert!(dialogues(&frame)[0].starts_with("Dialogue: 0,"));
        let off = write_ass(&tracks, 0, &AssStyle { plate_enabled: false, ..AssStyle::default() });
        assert!(box_layers(&off).is_empty() && !off.contains("DPBox"));
        let zero = write_ass(&tracks, 0, &AssStyle { plate_opacity: 0.0, ..AssStyle::default() });
        assert!(box_layers(&zero).is_empty(), "{zero}");
    }

    #[test]
    fn write_ass_gradient_top_plate_anchors_at_margin() {
        // реплики верхнего расположения (\an8): известный край коробки — верх,
        // MarginV − поля = 65 − 7 = 58; слои — от верха канвы вниз до него
        let tracks = [AssTrack { translation: false, cues: &[cue(0, 1_000, "титр")], top_starts: &[0] }];
        let out = write_ass(&tracks, 0, &AssStyle::default());
        let layers = box_layers(&out);
        assert_eq!(layers.len(), 14, "{out}"); // 41 + 14 = 55 px, полосы по 4
        assert!(layers.iter().all(|(y, _)| *y > 58 && *y < 200), "{layers:?}");
        assert!(out.contains(",DPBox,,0,0,0,,{\\1a&HFF&\\3a&H"), "{out}");
        assert!(out.contains(")}{\\an8}{\\fs41\\c&H00FFFFFF&}титр"), "{out}");
        assert!(out.contains("Dialogue: 15,0:00:00.00,0:00:01.00,DP,,0,0,0,,{\\an8}"), "{out}");
    }

    #[test]
    fn write_ass_live_font_height_and_shorts_canvas() {
        // duopulse-327: кегль живой плашки — та же доля высоты кадра, что при
        // просмотре (3,45% → 54×3,45/5 = 37 px канвы), канва — пропорции кадра:
        // вертикальный Shorts 9:16 → 608×1080 (прежде широкая канва
        // вписывалась в узкий кадр и сжимала кегль втрое)
        let tracks = [AssTrack { translation: false, cues: &[cue(0, 1_000, "x")], top_starts: &[] }];
        let shorts = AssStyle::default().with_plate(Some(&serde_json::json!({
            "fontHeightPct": 3.45, "aspect": 0.5625, "narrow": true,
        })));
        let out = write_ass(&tracks, 0, &shorts);
        assert!(out.contains("PlayResX: 608"), "{out}");
        assert!(out.contains("\\clip(0,0,608,"), "{out}");
        assert!(out.contains("Style: DP,Arial,37,"), "{out}");
        assert!(out.contains("{\\fs37\\c&H00FFFFFF&}x"), "{out}");
        // 16:9 — прежняя канва; кегль больше не зависит от fontScalePct
        let wide = AssStyle::default().with_plate(Some(&serde_json::json!({
            "fontHeightPct": 3.9375, "aspect": 1.7778,
        })));
        let wide_out = write_ass(&tracks, 0, &wide);
        assert!(wide_out.contains("PlayResX: 1920") && wide_out.contains("Style: DP,Arial,43,"), "{wide_out}");
        // нет поля / не объект / мусор — прежние формулы (5% канвы × масштаб, 16:9)
        assert_eq!(AssStyle::default().with_plate(None), AssStyle::default());
        assert_eq!(AssStyle::default().with_plate(Some(&serde_json::json!("мусор"))), AssStyle::default());
        let g = AssStyle::default().with_plate(Some(&serde_json::json!({
            "fontHeightPct": 999.0, "aspect": -1.0,
        })));
        assert!(g.font_height_pct.is_none() && g.aspect.is_none());
        assert!(write_ass(&tracks, 0, &g).contains("PlayResX: 1920"));
        // разовый квадрат 1:1 — квадратная канва
        let square = AssStyle { aspect: Some(1.0), ..AssStyle::default() };
        assert!(write_ass(&tracks, 0, &square).contains("PlayResX: 1080"));
    }

    #[test]
    fn parse_skips_invisible_box_layers() {
        // слои подложки градиента (duopulse-327): текст события невидим —
        // репликой не является; караоке-переход \t с прозрачного старта — реплика
        let file = "[Script Info]\nScriptType: v4.00+\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n\
            Dialogue: 0,0:00:01.00,0:00:02.00,DPBox,,0,0,0,,{\\an2\\1a&HFF&\\3a&H0C&\\clip(0,0,1920,900)}Привет\n\
            Dialogue: 0,0:00:01.00,0:00:02.00,DPBox,,0,0,0,,{\\an2\\1a&HFF&\\3a&H0C&\\clip(0,0,1920,950)}Привет\n\
            Dialogue: 1,0:00:01.00,0:00:02.00,DP,,0,0,0,,{\\fs54\\c&H00FFFFFF&}Привет\n\
            Dialogue: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,{\\alpha&HFF&\\t(\\alpha&H00&)}караоке\n";
        let parsed = parse(file);
        assert_eq!(parsed.cues.len(), 2, "{:?}", parsed.cues);
        assert_eq!(parsed.cues[0].text, "Привет");
        assert_eq!(parsed.cues[1].text, "караоке");
        // round-trip файла с градиентом: слоёв в репликах нет
        let tracks = [
            AssTrack { translation: false, cues: &[cue(1_000, 3_000, "Hello world")], top_starts: &[] },
            AssTrack { translation: true, cues: &[cue(1_000, 3_000, "Привет мир")], top_starts: &[1_000] },
        ];
        assert_eq!(parse(&write_ass(&tracks, 0, &AssStyle::default())).cues.len(), 2);
    }


    #[test]
    fn write_ass_parses_back_roundtrip() {
        // файл, который пишет DuoPulse, обязан читаться собственным парсером
        // (round-trip: подхватят и drop, и переводчики)
        let tracks = [
            AssTrack { translation: false, cues: &[cue(1_000, 3_000, "Hello world")], top_starts: &[] },
            AssTrack { translation: true, cues: &[cue(1_000, 3_000, "Привет мир")], top_starts: &[1_000] },
        ];
        let out = write_ass(&tracks, -500, &AssStyle::default());
        let parsed = parse(&out);
        assert_eq!(parsed.cues.len(), 2, "{out}"); // плашка-низ + плашка-верх
        // override-блоки вырезаны парсером — тексты строк на месте
        assert!(parsed.cues[0].text.contains("Hello world"));
        assert!(parsed.cues[1].text.contains("Привет мир"));
        assert_eq!(parsed.top_cue_starts, vec![500]); // \an8 верх, старт после сдвига
    }
}

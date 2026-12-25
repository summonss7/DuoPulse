//! Метрики Arial для раскладки вшитой плашки (duopulse-330). libass рисует
//! коробку BorderStyle=3 ПОСТРОЧНО (своя ширина у каждой строки, наложение по
//! вертикали), поэтому цельную подложку собирает ass.rs — ему нужны ширины
//! строк. Правила libass (сняты кадрами рендера профильным ffmpeg): кегль =
//! высота строки (asc+desc Arial = 1854+434 единиц шрифта), ширина строки =
//! Σ advance × кегль / 2288 — совпадает с рендером в пределах пикселя.
//! Символы вне Arial (другие алфавиты через запасные шрифты) — оценки
//! классов с запасом вверх: подложка не должна оказаться уже строк.

/// asc + desc Arial в единицах шрифта (em = 2048): кегль libass — высота
/// строки, а не em; 1 em = 2048/2288 кегля.
const UNITS_PER_FONT_PX: f64 = 2288.0;

/// U+0020..=U+007E
const ASCII: [u16; 95] = [
    569, 569, 727, 1139, 1139, 1821, 1366, 391, 682, 682, 797, 1196, 569, 682, 569, 569, 1139,
    1139, 1139, 1139, 1139, 1139, 1139, 1139, 1139, 1139, 569, 569, 1196, 1196, 1196, 1139, 2079,
    1366, 1366, 1479, 1479, 1366, 1251, 1593, 1479, 569, 1024, 1366, 1139, 1706, 1479, 1593, 1366,
    1593, 1479, 1366, 1251, 1479, 1366, 1933, 1366, 1366, 1251, 569, 569, 569, 961, 1139, 682,
    1139, 1139, 1024, 1139, 1139, 569, 1139, 1139, 455, 455, 1024, 455, 1706, 1139, 1139, 1139,
    1139, 682, 1024, 569, 1139, 1024, 1479, 1024, 1024, 1024, 684, 532, 684, 1196,
];

/// U+00A0..=U+00FF
const LATIN1: [u16; 96] = [
    569, 682, 1139, 1139, 1139, 1139, 532, 1139, 682, 1509, 758, 1139, 1196, 682, 1509, 1131, 819,
    1124, 682, 682, 682, 1180, 1100, 682, 682, 682, 748, 1139, 1708, 1708, 1708, 1251, 1366, 1366,
    1366, 1366, 1366, 1366, 2048, 1479, 1366, 1366, 1366, 1366, 569, 569, 569, 569, 1479, 1479,
    1593, 1593, 1593, 1593, 1593, 1196, 1593, 1479, 1479, 1479, 1479, 1366, 1366, 1251, 1139, 1139,
    1139, 1139, 1139, 1139, 1821, 1024, 1139, 1139, 1139, 1139, 569, 569, 569, 569, 1139, 1139,
    1139, 1139, 1139, 1139, 1139, 1124, 1251, 1139, 1139, 1139, 1139, 1024, 1139, 1024,
];

/// U+0400..=U+045F (кириллица)
const CYRILLIC: [u16; 96] = [
    1366, 1367, 1771, 1109, 1472, 1366, 569, 569, 1024, 2165, 2069, 1749, 1193, 1472, 1301, 1472,
    1366, 1344, 1366, 1109, 1387, 1366, 1891, 1237, 1472, 1472, 1193, 1344, 1706, 1479, 1593, 1472,
    1366, 1479, 1251, 1301, 1557, 1366, 1515, 1365, 1877, 1920, 1621, 1813, 1344, 1472, 2069, 1479,
    1139, 1173, 1088, 747, 1195, 1139, 1370, 939, 1144, 1144, 896, 1195, 1408, 1131, 1139, 1109,
    1139, 1024, 938, 1024, 1685, 1024, 1173, 1067, 1643, 1685, 1280, 1472, 1067, 1045, 1536, 1109,
    1139, 1139, 1139, 747, 1045, 1024, 455, 569, 455, 1856, 1664, 1139, 896, 1144, 1024, 1131,
];

/// Разрозненные: кавычки-«ёлочки»-тире-многоточие, евро, тонкие пробелы
/// (что в Arial отсутствует — U+2010/2011 и пр. — в таблицу не входит: оценка).
const EXTRA: [(u32, u16); 32] = [
    (0x152, 2048),
    (0x153, 1933),
    (0x160, 1366),
    (0x161, 1024),
    (0x178, 1366),
    (0x17D, 1251),
    (0x17E, 1024),
    (0x192, 1139),
    (0x2C6, 682),
    (0x2DC, 682),
    (0x2013, 1139),
    (0x2014, 2048),
    (0x2018, 455),
    (0x2019, 455),
    (0x201A, 455),
    (0x201C, 682),
    (0x201D, 682),
    (0x201E, 682),
    (0x2020, 1139),
    (0x2021, 1139),
    (0x2022, 717),
    (0x2026, 2048),
    (0x2030, 2048),
    (0x2039, 682),
    (0x203A, 682),
    (0x20AC, 1139),
    (0x2122, 2048),
    (0x2006, 341),
    (0x2009, 410),
    (0x200A, 171),
    (0x490, 1001),
    (0x491, 842),
];

/// Advance символа в единицах шрифта (em = 2048), если символ есть в Arial.
pub fn advance_units(c: char) -> Option<u32> {
    let u = c as usize;
    let v = match c {
        '\u{20}'..='\u{7E}' => ASCII[u - 0x20],
        '\u{A0}'..='\u{FF}' => LATIN1[u - 0xA0],
        '\u{400}'..='\u{45F}' => CYRILLIC[u - 0x400],
        _ => {
            return EXTRA
                .iter()
                .find(|(k, _)| *k as usize == u)
                .map(|(_, v)| *v as u32)
        }
    };
    Some(v as u32)
}

/// Оценка advance СВЕРХУ для символа вне Arial (запасной шрифт): иероглифы и
/// полноширинные — em, эмодзи — 1,22 em, буквы прочих алфавитов — 0,6 em,
/// знаки/пробелы — 0,5 em; комбинирующие и нулевой ширины — 0.
fn estimate_units(c: char) -> f64 {
    const EM: f64 = 2048.0;
    match c as u32 {
        // комбинирующие, модификаторы, управляющие и нулевой ширины
        0x0000..=0x001F | 0x007F..=0x009F => 0.0,
        0x0300..=0x036F
        | 0x0483..=0x0489
        | 0x0591..=0x05BD
        | 0x05BF
        | 0x05C1..=0x05C2
        | 0x05C4..=0x05C5
        | 0x05C7
        | 0x0610..=0x061A
        | 0x064B..=0x065F
        | 0x0670
        | 0x06D6..=0x06DC
        | 0x06DF..=0x06E4
        | 0x06E7..=0x06E8
        | 0x06EA..=0x06ED
        | 0x0E31
        | 0x0E34..=0x0E3A
        | 0x0E47..=0x0E4E
        | 0x1AB0..=0x1AFF
        | 0x1DC0..=0x1DFF => 0.0,
        0x200B..=0x200F
        | 0x2028..=0x202E
        | 0x2060..=0x2064
        | 0xFE00..=0xFE0F
        | 0xFE20..=0xFE2F
        | 0xFEFF
        | 0xE0001
        | 0xE0020..=0xE007F => 0.0,
        // CJK/кана/полноширинные/хангыль — квадрат em
        0x1100..=0x11FF
        | 0x2E80..=0x303F
        | 0x3040..=0x33FF
        | 0x4E00..=0x9FFF
        | 0xA960..=0xA97F
        | 0xAC00..=0xD7FF
        | 0xF900..=0xFAFF
        | 0xFE30..=0xFE4F
        | 0xFF00..=0xFF60
        | 0x20000..=0x3FFFF => EM,
        0xFF61..=0xFFDC => EM / 2.0,
        // эмодзи и прочие символы
        0x2000..=0x200A => EM * 0.25,
        0x2600..=0x27BF | 0x2B00..=0x2BFF | 0x1F000..=0x1FAFF | 0x2190..=0x2B5F => EM * 1.22,
        // деванагари и прочие индийские шире
        0x0900..=0x0DFF => EM * 0.7,
        0x0E00..=0x0EFF | 0x0600..=0x06FF | 0x0590..=0x05FF => EM * 0.62,
        // прочие буквы и знаки (латиница расширенная, греческий, армянский, грузинский…)
        _ => EM * 0.6,
    }
}

/// Ширина строки, px канвы: `exact` — все символы есть в Arial (ширина
/// совпадает с рендером libass), иначе — оценка (строку мог положить
/// запасной шрифт).
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct LineWidth {
    pub px: f64,
    pub exact: bool,
}

impl LineWidth {
    /// Оценка СВЕРХУ — для выбора самой широкой строки и ширины подложки:
    /// неточная оценка берётся с запасом 15%.
    pub fn upper(&self) -> f64 {
        if self.exact {
            self.px
        } else {
            self.px * 1.15
        }
    }
}

/// Ширина одной визуальной строки при кегле `font_px` (высота строки libass).
pub fn line_width(text: &str, font_px: f64) -> LineWidth {
    let mut units = 0.0;
    let mut exact = true;
    for c in text.chars() {
        match advance_units(c) {
            Some(u) => units += u as f64,
            None => {
                units += estimate_units(c);
                exact = false;
            }
        }
    }
    LineWidth {
        px: units * font_px / UNITS_PER_FONT_PX,
        exact,
    }
}

/// Самая широкая визуальная строка текста дорожки и её ширина. Строку шире
/// доступной ширины (`avail_px` = канва − поля) libass переносит (WrapStyle 0 —
/// поровну): кандидатом берётся её начало по границе слова шириной в долю
/// переноса, оценка — неточная (с запасом).
pub fn widest_line(text: &str, font_px: f64, avail_px: f64) -> (String, LineWidth) {
    let mut best: Option<(String, LineWidth)> = None;
    for line in text.split('\n') {
        let w = line_width(line, font_px);
        let candidate = if w.px <= avail_px {
            (line.to_string(), w)
        } else {
            let share = (w.px / avail_px).ceil();
            wrapped_prefix(line, font_px, w.px / share)
        };
        if best
            .as_ref()
            .map(|(_, bw)| candidate.1.upper() > bw.upper())
            .unwrap_or(true)
        {
            best = Some(candidate);
        }
    }
    best.unwrap_or_default()
}

/// Начало переносимой строки по границе слова шириной ≈ `target_px`.
fn wrapped_prefix(line: &str, font_px: f64, target_px: f64) -> (String, LineWidth) {
    let mut units = 0.0;
    let mut cut = 0usize;
    let mut last_space = 0usize;
    for (i, c) in line.char_indices() {
        let u = match advance_units(c) {
            Some(u) => u as f64,
            None => estimate_units(c),
        };
        units += u;
        if units * font_px / UNITS_PER_FONT_PX >= target_px {
            cut = i;
            break;
        }
        if c == ' ' {
            last_space = i;
        }
        cut = i + c.len_utf8();
    }
    // без полуслова: до последнего пробела, если он не в самом начале
    if last_space > 0 {
        cut = last_space;
    }
    let prefix = line[..cut].trim_end().to_string();
    // оценка: libass переносит по своему алгоритму (WrapStyle 0), точной ширины нет
    let px = line_width(&prefix, font_px).px;
    (prefix, LineWidth { px, exact: false })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arial_widths_match_rendered_libass() {
        // кадры рендера (duopulse-330): коробка = текст + 2×7 → «Where» 156 px
        // при кегле 54, «Где-то между прошлым и настоящим» 728 при кегле 46
        let w = line_width("Where", 54.0);
        assert!(w.exact && (w.px - 142.4).abs() < 0.5, "{w:?}");
        let cy = line_width("Где-то между прошлым и настоящим", 46.0);
        assert!(cy.exact && (cy.px - 715.3).abs() < 1.5, "{cy:?}");
        // кегль libass — высота строки: 1 em = 2048/2288 кегля
        assert!((line_width("m", 2288.0).px - 1706.0).abs() < 0.01);
        // пустая строка
        assert_eq!(line_width("", 54.0).px, 0.0);
    }

    #[test]
    fn unknown_glyphs_estimate_with_margin() {
        // иероглиф — em, эмодзи — 1,22 em, комбинирующий — ноль; оценка неточная
        let cjk = line_width("字", 2288.0);
        assert!(!cjk.exact && (cjk.px - 2048.0).abs() < 0.01, "{cjk:?}");
        let emoji = line_width("😀", 2288.0);
        assert!(!emoji.exact && emoji.upper() > 2048.0 * 1.22, "{emoji:?}");
        assert_eq!(line_width("e\u{301}", 54.0).px, line_width("e", 54.0).px);
        assert!(!line_width("e\u{301}", 54.0).exact);
        // тонкие пробелы — в таблице (поля подложки)
        assert_eq!(advance_units('\u{2009}'), Some(410));
        assert_eq!(advance_units('\u{200A}'), Some(171));
        assert_eq!(advance_units('\u{2006}'), Some(341));
    }

    #[test]
    fn widest_line_picks_max_and_wraps() {
        let (text, w) = widest_line("short\nmuch longer line here", 54.0, 1680.0);
        assert_eq!(text, "much longer line here");
        assert!(w.exact && w.upper() > line_width("short", 54.0).px);
        // строка шире канвы: кандидат — начало по границе слова, оценка с запасом
        let long = "word ".repeat(200);
        let (text, w) = widest_line(&long, 54.0, 1680.0);
        assert!(w.px <= 1680.0 + 1.0, "{w:?}");
        assert!(!w.exact, "перенесённая строка — оценка: {w:?}");
        assert!(text.ends_with("word") && !text.ends_with(' '), "{text:?}");
        assert!(line_width(&text, 54.0).px <= 1680.0);
    }
}

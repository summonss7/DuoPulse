//! Сборка аргументов yt-dlp и разбор его stdout (карточка duopulse-118).
//! Чистые функции — покрываются юнит-тестами без сети и процессов.

/// Что скачиваем.
#[derive(Debug, Clone, PartialEq)]
pub enum MediaMode {
    /// Видео (при наличии ffmpeg — лучшее с склейкой дорожек, иначе прогрессив).
    Video,
    /// Только звук (m4a без перекодировки либо mp3 через ffmpeg).
    Audio,
}

/// Параметры одного запуска yt-dlp.
#[derive(Debug, Clone)]
pub struct RunSpec {
    pub url: String,
    pub mode: MediaMode,
    /// Максимум высоты: "best" | "1080" | "720" | "480" | "360" (для аудива — "").
    pub quality: String,
    /// mp3 требует ffmpeg; m4a — прямая дорожка без перекодировки.
    pub audio_mp3: bool,
    /// Диапазон сек (start, end) — «вырезать кусок» (--download-sections,
    /// нужен ffmpeg; рез идёт по ближайшему ключевому кадру до начала).
    pub range: Option<(f64, f64)>,
    /// Каталог назначения (существует).
    pub out_dir: String,
    /// Каталог ffmpeg для --ffmpeg-location (None — ffmpeg нет).
    pub ffmpeg_dir: Option<String>,
    /// SOCKS5-прокси приложения (роутер VPN/прокси активен).
    pub proxy: Option<String>,
    /// cookies.txt (Netscape) из профиля WebView2 — сессия YouTube приложения
    /// (без неё на «подмоченных» IP бот-чек; None — кук нет).
    pub cookies: Option<String>,
    /// Суффикс имени файла (метка диапазона, например "(1m12s-2m)").
    pub name_suffix: Option<String>,
}

/// Формат диапазона для --download-sections: `*12.5-95.0` (сек, точно).
pub fn range_arg(start: f64, end: f64) -> String {
    format!("*{start:.3}-{end:.3}")
}

/// Суффикс имени файла для диапазона: `(2m03s-5m40s)`; конец не задан («до
/// конца» — range_end_sec = null приходит как f64::MAX) — `(с 2m03s)`.
pub fn range_suffix(start: f64, end: f64) -> String {
    if !end.is_finite() || end >= 1.0e9 {
        return format!("с {}", fmt_range_part(start));
    }
    fmt_range_part(start) + "-" + &fmt_range_part(end)
}

/// `95.4 с` → `1m35s`; часы не нужны (концерты длятся часами, но компонент
/// прост: h только при ≥1 ч).
fn fmt_range_part(sec: f64) -> String {
    let total = sec.round() as u64;
    let (h, rest) = (total / 3600, total % 3600);
    let (m, s) = (rest / 60, rest % 60);
    if h > 0 {
        format!("{h}h{m:02}m{s:02}s")
    } else {
        format!("{m}m{s:02}s")
    }
}

/// Шаблон вывода: имя файла с суффиксом диапазона/без.
fn output_template(spec: &RunSpec) -> String {
    let suffix = spec.name_suffix.as_deref().unwrap_or("");
    // duopulse-150: имя — «исполнитель - трек» (метаданные музыки YouTube),
    // иначе очищенный title; без кода видео и служебных слов в скобках
    // («(Official Video)» и пр. — срезает clean_name_rules ДО шаблона).
    // Ограничиваем длину имени — Windows потолок пути 260 символов.
    format!("%(artist&{{}} - |)s%(track,title).120B{suffix}.%(ext)s")
}

/// Поля, которые чистим от «слов в скобках» (duopulse-150): title — источник
/// имени для обычных видео, track/artist — метаданные музыки YouTube.
const NAME_CLEAN_FIELDS: &str = "title,track,artist";
/// Скобочная группа целиком: (…) […] {…} （…） 【…】 《…》 〈…〉.
const RE_BRACKET_GROUP: &str = "[([{（【《〈][^(){}\\[\\]（）《》〈〉【】]*[)\\]}）】》〉]";

/// Правила --replace-in-metadata для чистки имени файла (duopulse-150):
/// (regex, замена) в порядке применения. Скобки срезаем дважды — на случай
/// вложенных («[Foo (Bar)]»); дальше — схлопнуть двойные пробелы, убрать
/// осиротевшие разделители по краям и подрезать концы.
pub fn clean_name_rules() -> [(&'static str, &'static str); 5] {
    [
        (RE_BRACKET_GROUP, ""),
        (RE_BRACKET_GROUP, ""), // второй проход — вложенные скобки
        ("\\s{2,}", " "),
        ("^\\s*[-–—:|]+\\s*|\\s*[-–—:|]+\\s*$", ""),
        ("^\\s+|\\s+$", ""),
    ]
}

/// Применить правила чистки имени (clean_name_rules, duopulse-150) в Rust —
/// для субтитров контент-пути, где yt-dlp не участвует и имя даёт страница:
/// срезаем служебные слова в скобках, схлопываем пробелы, подрезаем концы.
/// Паттерны — эквивалент clean_name_rules с экранированием [ и ] внутри
/// классов (regex-крейт требует, Python-регэкс yt-dlp — нет; семантика та же).
pub fn clean_media_name(title: &str) -> String {
    use regex::Regex;
    // скобочная группа целиком: (…) […] {…} （…） 【…】 《…》 〈…〉
    const RE_BRACKET_GROUP_RUST: &str = r"[\(\[\{（【《〈][^\(\)\{\}\[\]（）《》〈〉【】]*[\)\]\}）】》〉]";
    let rules: [(&str, &str); 5] = [
        (RE_BRACKET_GROUP_RUST, ""),
        (RE_BRACKET_GROUP_RUST, ""), // второй проход — вложенные скобки
        (r"\s{2,}", " "),
        (r"^\s*[-–—:|]+\s*|\s*[-–—:|]+\s*$", ""),
        (r"^\s+|\s+$", ""),
    ];
    let mut s = title.to_string();
    for (re, repl) in rules {
        if let Ok(r) = Regex::new(re) {
            s = r.replace_all(&s, repl).into_owned();
        }
    }
    s
}

/// Строка `--print` с длительностью ролика (duopulse-338): у диапазона без
/// конца она отличает «метки с начала диапазона» от «меток с начала ролика».
pub const DURATION_PRINT: &str = "dpdur:%(duration)j";

/// Аргументы командной строки yt-dlp для спецификации.
pub fn build_args(spec: &RunSpec) -> Vec<String> {
    let mut a: Vec<String> = Vec::new();
    a.push("--no-playlist".into());
    a.push("--newline".into());
    a.push("--no-colors".into());
    a.push("--progress".into());
    a.push("--progress-template".into());
    a.push("dl:@%(progress._percent_str)s@%(progress._speed_str)s@%(progress._eta_str)s".into());
    a.push("--print".into());
    a.push("after_move:filepath".into());
    // duopulse-330: тот же путь ASCII-безопасной JSON-строкой — печатная
    // строка выше сминается кодировкой канала (символы вне ANSI пропадают)
    a.push("--print".into());
    a.push(PATH_PRINT_JSON.into());
    a.push("--print".into());
    a.push(DURATION_PRINT.into());
    a.push("--no-mtime".into());
    // duopulse-334: недоступный фрагмент — ошибка, а не молчаливый пропуск
    // (дыра в файле = заморозка и рассинхрон звука); попытки — с нарастающей
    // паузой (CDN при параллельных загрузках режет на секунды, мгновенные
    // попытки по умолчанию сгорают за долю секунды). Тип у --retry-sleep
    // обязателен НЕ для всех: форма «fragment:exp=…» в yt-dlp 2026.10 на
    // повторы фрагментов не действует (стенд av-sync-smoke), «exp=…» — действует
    a.push("--abort-on-unavailable-fragments".into());
    a.push("--fragment-retries".into());
    a.push("10".into());
    a.push("--retry-sleep".into());
    a.push("exp=1:8".into());
    // duopulse-150: чистим поля имени до подстановки шаблона
    for (re, repl) in clean_name_rules() {
        a.push("--replace-in-metadata".into());
        a.push(NAME_CLEAN_FIELDS.into());
        a.push(re.into());
        a.push(repl.into());
    }
    a.push("-o".into());
    a.push(format!("{}/{}", spec.out_dir.trim_end_matches('/'), output_template(spec)));
    match spec.mode {
        MediaMode::Video => {
            let q = spec.quality.trim();
            let max_h: u32 = q.parse().unwrap_or(0);
            let fmt = if max_h > 0 {
                format!("bv*[height<={max_h}]+ba/b[height<={max_h}]/b")
            } else {
                "bv*+ba/b".to_string()
            };
            a.push("-f".into());
            a.push(fmt);
        }
        MediaMode::Audio => {
            a.push("-f".into());
            if spec.audio_mp3 {
                a.push("ba/b".into());
                a.push("-x".into());
                a.push("--audio-format".into());
                a.push("mp3".into());
                a.push("--audio-quality".into());
                a.push("0".into());
            } else {
                a.push("ba[ext=m4a]/ba/b".into());
            }
        }
    }
    if let Some((s, e)) = spec.range {
        a.push("--download-sections".into());
        a.push(range_arg(s, e));
    }
    if let Some(dir) = &spec.ffmpeg_dir {
        a.push("--ffmpeg-location".into());
        a.push(dir.clone());
    }
    if let Some(p) = &spec.proxy {
        a.push("--proxy".into());
        a.push(p.clone());
    }
    if let Some(c) = &spec.cookies {
        a.push("--cookies".into());
        a.push(c.clone());
    }
    a.push(spec.url.clone());
    a
}

/// Строка `dpdur:253.25` (--print dpdur:%(duration)j) → длительность ролика, сек.
pub fn parse_duration(line: &str) -> Option<f64> {
    line.trim().strip_prefix("dpdur:")?.trim().parse().ok()
}

/// Одна строка прогресса из stdout yt-dlp.
#[derive(Debug, Clone, PartialEq)]
pub struct ProgressLine {
    /// 0..100.
    pub percent: f64,
    /// Как отдал yt-dlp (« 12.5MiB/s»).
    pub speed: String,
    pub eta: String,
}

/// Прогресс-строки приходят шаблоном `dl:@ 42.1%@ 1.2MiB/s@ 00:31`.
pub fn parse_progress(line: &str) -> Option<ProgressLine> {
    let rest = line.trim().strip_prefix("dl:@")?;
    let mut it = rest.split('@');
    let pct = it.next()?.trim().trim_end_matches('%').trim();
    let percent: f64 = pct.parse().ok()?;
    let speed = it.next().unwrap_or("").trim().to_string();
    let eta = it.next().unwrap_or("").trim().to_string();
    Some(ProgressLine {
        percent: percent.clamp(0.0, 100.0),
        speed,
        eta,
    })
}

/// Фаза по служебной строке yt-dlp: ExtractAudio/Merger — конвертация,
/// Downloading — качание, прочее ([info] и т.п.) — None.
pub fn phase_of(line: &str) -> Option<&'static str> {
    if line.starts_with("[ExtractAudio]") || line.starts_with("[Merger]") {
        Some("convert")
    } else if line.starts_with("[download]") && !line.contains("%") {
        Some("download")
    } else {
        None
    }
}

/// Аргументы yt-dlp для скачивания ТОЛЬКО субтитров (fallback карточки
/// duopulse-118: браузерная сессия помечена ботом — плеер не играет и PO-токен
/// не выдаётся, а extraction у yt-dlp работает). --skip-download + дорожки
/// языка (ручная, иначе авто); ffmpeg готов — конвертация в srt.
/// Имя — по правилам media-загрузок (duopulse-150/224): «исполнитель - трек»
/// из метаданных музыки YouTube, иначе очищенный title; без кода видео и
/// служебных слов в скобках.
pub fn build_subs_args(url: &str, lang: &str, out_dir: &str, ffmpeg_dir: Option<&str>) -> Vec<String> {
    let mut a: Vec<String> = Vec::new();
    a.push("--no-playlist".into());
    a.push("--newline".into());
    a.push("--no-colors".into());
    a.push("--skip-download".into());
    a.push("--write-subs".into());
    a.push("--write-auto-subs".into());
    a.push("--sub-langs".into());
    a.push(lang.to_string());
    a.push("--sub-format".into());
    a.push("srt/vtt/best".into());
    if ffmpeg_dir.is_some() {
        a.push("--convert-subs".into());
        a.push("srt".into());
    }
    a.push("--print".into());
    a.push("after_move:filepath".into());
    // duopulse-330: тот же путь ASCII-безопасной JSON-строкой — печатная
    // строка выше сминается кодировкой канала (символы вне ANSI пропадают)
    a.push("--print".into());
    a.push(PATH_PRINT_JSON.into());
    a.push("--no-mtime".into());
    // duopulse-224: чистим поля имени до подстановки шаблона — как у media
    for (re, repl) in clean_name_rules() {
        a.push("--replace-in-metadata".into());
        a.push(NAME_CLEAN_FIELDS.into());
        a.push(re.into());
        a.push(repl.into());
    }
    a.push("-o".into());
    a.push(format!(
        "{}/%(artist&{{}} - |)s%(track,title).120B.%(ext)s",
        out_dir.trim_end_matches('/')
    ));
    if let Some(dir) = ffmpeg_dir {
        a.push("--ffmpeg-location".into());
        a.push(dir.to_string());
    }
    a.push(url.to_string());
    a
}

/// Язык из trackId адаптера: «yt:en» → en; «yt:uk:asr» → uk; «yt:en+ru» →
/// en (перевод — язык базы, tlang yt-dlp не умеет); «ru» → ru; прочее — None.
pub fn subs_lang_of(track_id: &str) -> Option<String> {
    let id = track_id.trim();
    let stem = id.strip_prefix("yt:").unwrap_or(id);
    let lang = stem.split([':', '+']).next().unwrap_or("");
    (!lang.is_empty()).then(|| lang.to_string())
}

/// Похоже ли на итоговый путь (строка после --print after_move:filepath).
pub fn is_filepath_line(line: &str) -> bool {
    let t = line.trim();
    t.len() > 3
        && !t.starts_with('[')
        && !t.starts_with("dl:@")
        && (t.starts_with(r"\\") || t.as_bytes()[1] == b':' || t.starts_with('/'))
}

/// Печать пути файла yt-dlp БЕЗ кодировки канала (duopulse-330): `--print
/// after_move:filepath` yt-dlp кодирует в кодировке канала (на Windows без
/// системного UTF-8 — ANSI, cp1251) с errors='ignore' — символы вне её МОЛЧА
/// пропадают: yt-dlp заменяет в имени `|` на полноширинную `｜`, она в cp1251
/// нет, и печать давала «Road  Darkwave.webm» вместо «Road ｜｜ Darkwave.webm»
/// — ffmpeg не находил файл («No such file or directory»). JSON-строка
/// (`\uXXXX`-эскейпы, ensure_ascii) — чистый ASCII при любой кодировке.
pub const PATH_PRINT_JSON: &str = "after_move:%(filepath)j";

/// Путь файла из JSON-строки `--print "…%(filepath)j"`: `"C:\\…\\\uff5c….webm"`
/// → путь. Не JSON-строка/мусор — None.
pub fn json_path_line(line: &str) -> Option<String> {
    let t = line.trim();
    if !t.starts_with('"') {
        return None;
    }
    serde_json::from_str::<String>(t).ok().filter(|p| !p.is_empty())
}

/// Строка stdout yt-dlp — кандидат в итоговый путь (duopulse-330): JSON-строка
/// — точный путь (заменяет прежний), печатная строка пути — только пока
/// точного нет (она может быть смята кодировкой канала).
pub fn take_path(line: &str, slot: &mut Option<String>) {
    if let Some(p) = json_path_line(line) {
        *slot = Some(p);
    } else if slot.is_none() && is_filepath_line(line) {
        *slot = Some(line.trim().to_string());
    }
}

/// Одна строка вывода дочернего процесса (duopulse-330): UTF-8, иначе —
/// системная ANSI-кодировка, иначе — lossy. yt-dlp пишет путь файла и
/// диагностику в кодировке канала: на Windows без системного UTF-8 это ANSI
/// (cp1251) — строгий `BufRead::lines` на первой такой строке обрывал чтение,
/// и итог процесса (путь файла, хвост ошибки) не доходил до панели.
pub fn next_line<R: std::io::BufRead>(r: &mut R) -> Option<String> {
    next_raw_line(r).map(|b| decode_output_line(&b))
}

/// Байты строки → текст: UTF-8 → ANSI (Windows) → lossy.
pub fn decode_output_line(bytes: &[u8]) -> String {
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }
    #[cfg(windows)]
    if let Some(s) = decode_ansi(bytes) {
        return s;
    }
    String::from_utf8_lossy(bytes).into_owned()
}

/// Системная ANSI-кодировка (MultiByteToWideChar, CP_ACP): cp1251 на
/// русской/украинской Windows, 1252 на западной.
#[cfg(windows)]
fn decode_ansi(bytes: &[u8]) -> Option<String> {
    use windows::Win32::Globalization::{MultiByteToWideChar, CP_ACP};
    if bytes.is_empty() {
        return None;
    }
    unsafe {
        let len = MultiByteToWideChar(CP_ACP, Default::default(), bytes, None);
        if len <= 0 {
            return None;
        }
        let mut buf = vec![0u16; len as usize];
        if MultiByteToWideChar(CP_ACP, Default::default(), bytes, Some(&mut buf)) != len {
            return None;
        }
        String::from_utf16(&buf).ok()
    }
}

/// Аргументы ffmpeg для вшивания субтитров (duopulse-289): кадр уходит на
/// перекодирование libx264 (без этого вшить в кадр физически нельзя), звук —
/// как есть; контейнер webm (opus/vorbis) в mp4 без строгих флагов не едет —
/// его звук конвертируется в aac. ass_name — ИМЯ файла .ass (не путь): ffmpeg
/// запускается с cwd в каталоге .ass (пути с «D:»/не-ASCII внутри значения
/// фильтра требуют экранирования — пустое имя каталога обходится целиком).
pub fn build_burn_args(input: &str, ass_name: &str, output: &str) -> Vec<String> {
    let webm = std::path::Path::new(input)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("webm"))
        .unwrap_or(false);
    let mut a: Vec<String> = vec![
        "-y".into(),
        "-nostdin".into(),
        "-hide_banner".into(),
        "-i".into(),
        input.into(),
        "-vf".into(),
        format!("ass={ass_name}"),
        "-c:v".into(),
        "libx264".into(),
        "-preset".into(),
        "veryfast".into(),
        "-crf".into(),
        "23".into(),
    ];
    if webm {
        a.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]);
    } else {
        a.extend(["-c:a".into(), "copy".into()]);
    }
    a.extend(["-movflags".into(), "+faststart".into(), output.into()]);
    a
}

/// Аргументы ffprobe: длительность входного видео (для процента вшивания).
pub fn build_probe_args(input: &str) -> Vec<String> {
    vec![
        "-v".into(),
        "error".into(),
        "-show_entries".into(),
        "format=duration".into(),
        "-of".into(),
        "csv=p=0".into(),
        input.into(),
    ]
}

/// `time=00:00:05.12` из -stats строки ffmpeg → секунды. Прочие строки — None.
pub fn parse_ffmpeg_time(line: &str) -> Option<f64> {
    let t = line.trim();
    let rest = t.split_once("time=").map(|(_, r)| r)?;
    let clock = rest.split_whitespace().next()?;
    let mut it = clock.split(':');
    let h: f64 = it.next()?.parse().ok()?;
    let m: f64 = it.next()?.parse().ok()?;
    let s: f64 = it.next()?.parse().ok()?;
    if !(h.is_finite() && m.is_finite() && s.is_finite()) {
        return None;
    }
    Some(h * 3600.0 + m * 60.0 + s)
}

/// Вывод ffprobe (`csv=p=0` — одно число) → длительность, сек.
pub fn parse_probe_duration(out: &str) -> Option<f64> {
    let v: f64 = out.trim().parse().ok()?;
    v.is_finite().then_some(v)
}

/// Одна строка вывода, разделённая `\r` ИЛИ `\n` (duopulse-316): прогресс
/// ffmpeg `-stats` пишется В ОДНУ строку с `\r` на конце (курсор в начало),
/// `BufRead::lines` режет только по `\n` — проценты вшивания не доходили
/// до панели, хотя Core их уже считал. Читает до первого разделителя (EOF
/// с начатой строкой — отдаёт её; пустой буфер на EOF — None).
pub fn next_crlf_line<R: std::io::BufRead>(r: &mut R) -> Option<String> {
    next_raw_line(r).map(|b| String::from_utf8_lossy(&b).into_owned())
}

/// Байты одной строки — той же нарезкой (`\r`, `\n` или `\r\n` — один
/// разделитель), без декодирования: как декодировать, решает вызывающий.
pub fn next_raw_line<R: std::io::BufRead>(r: &mut R) -> Option<Vec<u8>> {
    let mut out: Vec<u8> = Vec::new();
    loop {
        let buf = match r.fill_buf() {
            Ok(b) => b,
            Err(_) => return (!out.is_empty()).then_some(out),
        };
        if buf.is_empty() {
            return (!out.is_empty()).then_some(out);
        }
        match buf.iter().position(|&b| b == b'\r' || b == b'\n') {
            Some(i) => {
                out.extend_from_slice(&buf[..i]);
                let hit_cr = buf[i] == b'\r';
                r.consume(i + 1);
                // `\r\n` — ОДИН разделитель (обычные лог-строки Windows-ffmpeg
                // заканчиваются CRLF; одиночный `\r` — только прогресс -stats)
                if hit_cr {
                    let peek = r.fill_buf().ok().and_then(|b| b.first().copied());
                    if peek == Some(b'\n') {
                        r.consume(1);
                    }
                }
                return Some(out);
            }
            None => {
                let n = buf.len();
                out.extend_from_slice(buf);
                r.consume(n);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(mode: MediaMode) -> RunSpec {
        RunSpec {
            url: "https://www.youtube.com/watch?v=abc".into(),
            mode,
            quality: "720".into(),
            audio_mp3: false,
            range: None,
            out_dir: "D:/Загрузки".into(),
            ffmpeg_dir: Some("D:/P/dl/bin".into()),
            proxy: None,
            cookies: None,
            name_suffix: None,
        }
    }

    #[test]
    fn clean_media_name_rules() {
        // duopulse-224: служебные слова в скобках срезаются, пробелы схлопываются
        assert_eq!(clean_media_name("Song (Official Video)"), "Song");
        assert_eq!(clean_media_name("Song [MV] {Lyric Video}"), "Song");
        assert_eq!(clean_media_name("Song   (Live)  "), "Song");
        assert_eq!(clean_media_name("(Feat. X) Song"), "Song");
        // вложенные скобки — второй проход
        assert_eq!(clean_media_name("Song [Foo (Bar)]"), "Song");
        // осиротевший разделитель после среза — подрезается
        assert_eq!(clean_media_name("Song - (Official Video)"), "Song");
        assert_eq!(clean_media_name("Просто название"), "Просто название");
        assert_eq!(clean_media_name(""), "");
    }

    #[test]
    fn args_video_with_quality_and_ffmpeg() {
        let a = build_args(&spec(MediaMode::Video));
        assert!(a.contains(&"-f".into()) && a.contains(&"bv*[height<=720]+ba/b[height<=720]/b".into()));
        assert!(a.contains(&"--ffmpeg-location".into()));
        // duopulse-150: «исполнитель - трек»/очищенный title, без кода [id]
        assert!(a.windows(2).any(|w| w[0] == "-o"
            && w[1].starts_with("D:/Загрузки/%(artist&{} - |)s%(track,title).120B.%(ext)s")));
        assert!(!a.iter().any(|x| x.contains("[%(id)s]")));
        assert_eq!(a.last().unwrap(), "https://www.youtube.com/watch?v=abc");
        assert!(a.contains(&"--no-playlist".into()));
    }

    #[test]
    fn args_duration_print_and_parse() {
        // duopulse-338: длительность ролика едет строкой dpdur:
        let a = build_args(&spec(MediaMode::Video));
        assert!(a.windows(2).any(|w| w[0] == "--print" && w[1] == DURATION_PRINT));
        assert_eq!(parse_duration("dpdur:253.25"), Some(253.25));
        assert_eq!(parse_duration(" dpdur:253 "), Some(253.0));
        assert_eq!(parse_duration("dpdur:NA"), None);
        assert_eq!(parse_duration("dl:@ 42.1%@ 1.2MiB/s@ 00:31"), None);
    }

    #[test]
    fn args_best_video_without_ffmpeg() {
        let s = RunSpec {
            quality: "best".into(),
            ffmpeg_dir: None,
            ..spec(MediaMode::Video)
        };
        let a = build_args(&s);
        assert!(a.contains(&"bv*+ba/b".into()));
        assert!(!a.contains(&"--ffmpeg-location".into()));
    }

    #[test]
    fn args_name_cleaning_rules() {
        // duopulse-150: слова в скобках срезаются --replace-in-metadata
        // из title/track/artist до подстановки шаблона имени
        let a = build_args(&spec(MediaMode::Video));
        let rules = clean_name_rules();
        for (re, repl) in &rules {
            assert!(
                a.windows(4).any(|w| w[0] == "--replace-in-metadata"
                    && w[1] == "title,track,artist"
                    && w[2] == *re
                    && w[3] == *repl),
                "нет правила {re:?}"
            );
        }
        // скобочная группа — двумя проходами (вложенные скобки)
        assert_eq!(rules.iter().filter(|(r, _)| *r == rules[0].0).count(), 2);
    }

    #[test]
    fn args_audio_m4a_and_mp3() {
        let a = build_args(&spec(MediaMode::Audio));
        assert!(a.contains(&"ba[ext=m4a]/ba/b".into()));
        assert!(!a.contains(&"-x".into()));
        let mp3 = build_args(&RunSpec {
            audio_mp3: true,
            ..spec(MediaMode::Audio)
        });
        assert!(mp3.contains(&"-x".into()) && mp3.contains(&"mp3".into()));
    }

    #[test]
    fn args_range_and_suffix_and_proxy() {
        let s = RunSpec {
            range: Some((72.5, 340.0)),
            name_suffix: Some(format!("({})", range_suffix(72.5, 340.0))),
            proxy: Some("socks5://127.0.0.1:1080".into()),
            ..spec(MediaMode::Video)
        };
        let a = build_args(&s);
        assert!(a.contains(&"*72.500-340.000".into()));
        assert_eq!(range_suffix(72.5, 340.0), "1m13s-5m40s"); // 72.5 → 73 с
        assert!(a.windows(2).any(|w| w[0] == "-o"
            && w[1].contains("(1m13s-5m40s)")
            && !w[1].contains("[%(id)s]")));
        assert!(a.windows(2).any(|w| w[0] == "--proxy" && w[1] == "socks5://127.0.0.1:1080"));
        // часы в суффиксе
        assert_eq!(range_suffix(3725.0, 7325.0), "1h02m05s-2h02m05s");
        // «до конца» (duopulse-297): без числа-вываха вместо бесконечного конца
        assert_eq!(range_suffix(122.0, f64::MAX), "с 2m02s");
    }

    #[test]
    fn parse_progress_line() {
        let p = parse_progress("dl:@  42.1%@ 1.25MiB/s@ 00:31").unwrap();
        assert_eq!(p.percent, 42.1);
        assert_eq!(p.speed, "1.25MiB/s");
        assert_eq!(p.eta, "00:31");
        // Unknown по скорости/ета и мусор — не прогресс
        assert_eq!(parse_progress("dl:@ 100.0%").unwrap().percent, 100.0);
        assert!(parse_progress("[download] 42.1% of ~10.00MiB").is_none());
        assert!(parse_progress("dl:@ N/A@ Unknown@ Unknown").is_none());
        // кламп
        assert_eq!(parse_progress("dl:@ 150.0%@ @ ").unwrap().percent, 100.0);
    }

    #[test]
    fn subs_args_and_lang_of() {
        // duopulse-118: фолбэк субтитров — только дорожки, без видео
        let a = build_subs_args(
            "https://www.youtube.com/watch?v=abc",
            "en",
            "D:/Загрузки",
            Some("D:/P/dl/bin"),
        );
        assert!(a.contains(&"--skip-download".into()));
        assert!(a.contains(&"--write-subs".into()) && a.contains(&"--write-auto-subs".into()));
        assert!(a.windows(2).any(|w| w[0] == "--sub-langs" && w[1] == "en"));
        assert!(a.contains(&"--convert-subs".into()) && a.contains(&"srt".into()));
        // duopulse-224: имя — по правилам media (чистка полей, без [%(id)s])
        assert!(a.windows(2).any(|w| w[0] == "-o" && w[1].contains("%(track,title).120B.%(ext)s")
            && !w[1].contains("[%(id)s]")));
        assert!(a.windows(2).any(|w| w[0] == "--replace-in-metadata" && w[1] == "title,track,artist"));
        let no_ffmpeg = build_subs_args("u", "ru", "D:/x", None);
        assert!(!no_ffmpeg.contains(&"--convert-subs".into()));

        assert_eq!(subs_lang_of("yt:en"), Some("en".into()));
        assert_eq!(subs_lang_of("yt:uk:asr"), Some("uk".into()));
        assert_eq!(subs_lang_of("yt:en+ru"), Some("en".into())); // перевод — язык базы
        assert_eq!(subs_lang_of("ru"), Some("ru".into()));
        assert_eq!(subs_lang_of(""), None);
        assert_eq!(subs_lang_of("yt:en:asr:2"), Some("en".into()));
    }

    #[test]
    fn phase_and_filepath_detection() {
        assert_eq!(phase_of("[ExtractAudio] Destination: x.mp3"), Some("convert"));
        assert_eq!(phase_of("[Merger] Merging formats into \"x.mp4\""), Some("convert"));
        assert_eq!(phase_of("[download] Destination: x.f137.mp4"), Some("download"));
        assert_eq!(phase_of("[download]  42.1% of ~10.00MiB"), None);
        assert_eq!(phase_of("[info] abc: Downloading webpage"), None);
        assert!(is_filepath_line(r"D:\Загрузки\Песня [abc].mp4"));
        assert!(is_filepath_line("D:/x.mp4"));
        assert!(!is_filepath_line("dl:@ 42.1%@ @ "));
        assert!(!is_filepath_line("[download] Destination: x"));
        assert!(!is_filepath_line("Deleting original file"));
    }

    #[test]
    fn json_path_line_decodes_exact_unicode() {
        // duopulse-330: путь с «｜» (замена | в имени файла yt-dlp) и эмодзи
        // приходит JSON-эскейпами — survives любая кодировка канала
        let p = json_path_line(r#""C:\\Users\\A\\Downloads\\Anne Bloom - The Road \uff5c\uff5c Darkwave \u2603.webm""#).unwrap();
        assert_eq!(p, "C:\\Users\\A\\Downloads\\Anne Bloom - The Road \u{ff5c}\u{ff5c} Darkwave \u{2603}.webm");
        // печатная строка пути, прогресс и мусор — не JSON-путь
        assert!(json_path_line(r"C:\\x\\y.webm").is_none());
        assert!(json_path_line("dl:@ 42.1%@ 1.2MiB/s@ 00:31").is_none());
        assert!(json_path_line(r#""""#).is_none());
        assert!(json_path_line(r#"["a"]"#).is_none());
        assert!(json_path_line(r#""C:\\x\\y.webm""#).unwrap().contains("y.webm"));
        // и в аргументах — обе печати пути
        assert!(build_args(&spec(MediaMode::Video)).windows(2).any(|w| {
            w[0] == "--print" && w[1] == PATH_PRINT_JSON
        }));
        assert!(build_subs_args("u", "ru", "D:/x", None).windows(2).any(|w| {
            w[0] == "--print" && w[1] == PATH_PRINT_JSON
        }));
    }

    #[test]
    fn output_lines_decode_utf8_then_ansi() {
        // UTF-8 как есть; не-UTF-8 (кодировка канала yt-dlp на Windows без
        // системного UTF-8) — системной ANSI, а не обрыв чтения
        assert_eq!(decode_output_line("Привет".as_bytes()), "Привет");
        let cp1251 = b"Where \xa6\xa6 Darkwave";
        let decoded = decode_output_line(cp1251);
        assert!(decoded.starts_with("Where ") && decoded.ends_with(" Darkwave"), "{decoded:?}");
        assert!(!decode_output_line(&[0xff, 0xfe]).is_empty());
        // нарезка байтов: \r, \n и \r\n — по разделителю, хвост без него — строка
        use std::io::Cursor;
        let mut c = Cursor::new(b"a\r\nb\ncccd\r\ne".to_vec());
        let lines: Vec<String> = std::iter::from_fn(|| next_line(&mut c)).collect();
        assert_eq!(lines, ["a", "b", "cccd", "e"]);
    }

    // --- вшивание субтитров (duopulse-289) -------------------------------------

    #[test]
    fn burn_args_filter_codec_and_faststart() {
        // mp4: звук копией, кадр — libx264, фильтр ass= по ИМЕНИ файла
        let a = build_burn_args("D:/Загрузки/Песня.mp4", "duopulse_hardsub_7.ass", "D:/Загрузки/Песня (с субтитрами).mp4");
        assert!(a.windows(2).any(|w| w[0] == "-vf" && w[1] == "ass=duopulse_hardsub_7.ass"));
        assert!(a.windows(2).any(|w| w[0] == "-c:v" && w[1] == "libx264"));
        assert!(a.windows(2).any(|w| w[0] == "-c:a" && w[1] == "copy"));
        assert!(a.windows(2).any(|w| w[0] == "-movflags" && w[1] == "+faststart"));
        assert_eq!(a.last().unwrap(), "D:/Загрузки/Песня (с субтитрами).mp4");
        assert!(a.contains(&"-nostdin".into()) && a.contains(&"-hide_banner".into()));
        // webm-контейнер: opus/vorbis в mp4 не едет — звук конвертируется в aac
        let webm = build_burn_args("D:/Загрузки/Песня.webm", "b.ass", "D:/Загрузки/Песня (с субтитрами).mp4");
        assert!(webm.windows(2).any(|w| w[0] == "-c:a" && w[1] == "aac"));
        assert!(!webm.contains(&"copy".into()));
    }

    #[test]
    fn ffmpeg_time_and_probe_duration_parsing() {
        // -stats строка ffmpeg: time= среди frame=/bitrate=
        assert_eq!(
            parse_ffmpeg_time("frame=  123 fps= 45 q=28.0 size=    1234kB time=00:01:05.12 bitrate= 154.3kbits/s speed=1.2x"),
            Some(65.12)
        );
        assert_eq!(parse_ffmpeg_time("frame=    1 fps=0.0 time=00:00:00.00"), Some(0.0));
        assert_eq!(parse_ffmpeg_time("time=1:02:03.50"), Some(3723.5));
        assert_eq!(parse_ffmpeg_time("frame=  10 fps=2.0 q=0.0 size=       0kB time=N/A"), None);
        assert_eq!(parse_ffmpeg_time("Stream mapping:"), None);
        // ffprobe csv: одно число
        assert_eq!(parse_probe_duration("123.456\n"), Some(123.456));
        assert_eq!(parse_probe_duration("N/A"), None);
    }

    #[test]
    fn next_crlf_line_splits_carriage_returns() {
        // duopulse-316: -stats ffmpeg пишет прогресс `\r`, не `\n` — reader
        // обязан резать по обоим, иначе проценты вшивания не доходят до UI
        use std::io::Cursor;
        let mut c = Cursor::new(
            b"frame=  10 fps=2.0 time=00:00:01.00\rframe=  20 fps=2.0 time=00:00:02.00\r\n[log] line\n".to_vec(),
        );
        assert_eq!(next_crlf_line(&mut c).unwrap(), "frame=  10 fps=2.0 time=00:00:01.00");
        assert_eq!(next_crlf_line(&mut c).unwrap(), "frame=  20 fps=2.0 time=00:00:02.00");
        assert_eq!(next_crlf_line(&mut c).unwrap(), "[log] line");
        assert!(next_crlf_line(&mut c).is_none());
        // строка без хвостового разделителя — отдаётся на EOF
        let mut tail = Cursor::new(b"eof-line".to_vec());
        assert_eq!(next_crlf_line(&mut tail).unwrap(), "eof-line");
        assert!(next_crlf_line(&mut tail).is_none());
        // каждая stats-строка разбирается в секунды (процент вшивания)
        let mut st = Cursor::new(b"frame= 123 fps= 45 q=28.0 size= 1234kB time=00:01:05.12 bitrate=154.3kbits/s speed=1.2x   \r".to_vec());
        let line = next_crlf_line(&mut st).unwrap();
        assert_eq!(parse_ffmpeg_time(&line), Some(65.12));
    }
}

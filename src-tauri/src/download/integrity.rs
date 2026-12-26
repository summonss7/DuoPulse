//! Целостность скачанного медиа (карточка duopulse-334, жалоба «скачанный фильм
//! в какой-то момент притормаживает, а потом субтитры и звук не совпадают»).
//!
//! Диагноз (стенд e2e/downloads/av-sync-smoke.mjs): прямой путь качает HLS
//! ffmpeg'ом копией, а его демуксер при сбое сегмента (5xx/обрыв/таймаут CDN —
//! при нескольких параллельных загрузках обычное дело) повторяет запрос без
//! паузы и затем молча ПРОПУСКАЕТ сегмент («Segment N of playlist M failed too
//! many times, skipping») — код выхода 0; обрезанный сегмент принимается как
//! есть («Stream ends prematurely»). В файле остаётся дыра на длину потери: у
//! раздельных плейлистов видео/звука — только в одной дорожке (картинка
//! замирает, звук и субтитры уходят вперёд), у миксованных — в обеих (прыжок).
//! Опции повтора с паузой ffmpeg до сегментов HLS не доносит (проверено по
//! исходникам hls.c/http.c и живым пробником) — потому потерю ловим здесь:
//! скан пакетов ffprobe (дыра = скачок DTS дорожки) и маркеры stderr, а чинит
//! вызывающий повторной загрузкой (integrity::ATTEMPTS, пауза между ними).
//! Одна и та же потеря дважды подряд — свойство источника, не сети: принимаем.

use std::io::BufRead;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// Потолок скачка DTS между соседними пакетами, сек: больше — дыра. Кадр
/// фильма живёт ≤ 1/16 с, аудиокадр ≤ 40 мс; легитимная «заморозка» в кадре
/// кодируется повторными кадрами — пакеты идут сплошь.
pub const VIDEO_HOLE_SEC: f64 = 0.5;
pub const AUDIO_HOLE_SEC: f64 = 0.3;
/// Попыток на один адрес: первая + повторы после потери.
pub const ATTEMPTS: u32 = 3;
/// Пауза перед повтором (CDN отпускает), сек.
pub const RETRY_PAUSE: Duration = Duration::from_secs(4);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamKind {
    Video,
    Audio,
}

impl StreamKind {
    fn hole_limit(self) -> f64 {
        match self {
            StreamKind::Video => VIDEO_HOLE_SEC,
            StreamKind::Audio => AUDIO_HOLE_SEC,
        }
    }

    fn letter(self) -> char {
        match self {
            StreamKind::Video => 'v',
            StreamKind::Audio => 'a',
        }
    }

    fn label(self) -> &'static str {
        match self {
            StreamKind::Video => "видео",
            StreamKind::Audio => "звук",
        }
    }
}

/// Дыра одной дорожки: после пакета на `at_sec` следующий идёт с опозданием
/// `len_sec`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Hole {
    pub kind: StreamKind,
    pub at_sec: f64,
    pub len_sec: f64,
}

/// Итог проверки файла.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Report {
    pub holes: Vec<Hole>,
    /// Проверенных дорожек (0 — ffprobe не дал потока: проверить нельзя).
    pub streams: usize,
    /// Маркеры stderr ffmpeg, доказывающие потерю: skipping | premature.
    pub markers: Vec<&'static str>,
}

impl Report {
    /// Есть потеря (дыра или маркер stderr).
    pub fn is_defect(&self) -> bool {
        !self.holes.is_empty() || !self.markers.is_empty()
    }

    /// «потерян фрагмент 4,0 с (видео) на 20:15, фрагмент обрезан».
    pub fn describe(&self) -> String {
        let mut parts: Vec<String> = self
            .holes
            .iter()
            .take(2)
            .map(|h| format!("потерян фрагмент {} с ({}) на {}", decimal(h.len_sec), h.kind.label(), clock(h.at_sec)))
            .collect();
        if self.holes.len() > 2 {
            parts.push(format!("ещё {}", self.holes.len() - 2));
        }
        if self.markers.contains(&"skipping") {
            parts.push("сегмент пропущен".into());
        }
        if self.markers.contains(&"premature") {
            parts.push("фрагмент обрезан".into());
        }
        parts.join(", ")
    }

    /// Отпечаток потери: позиции и длины до 0,5 с + маркеры. Одинаковый у двух
    /// попыток подряд — у источника так и есть (сеть теряет в разных местах).
    pub fn signature(&self) -> String {
        let mut parts: Vec<String> = self
            .holes
            .iter()
            .map(|h| format!("{}:{:.1}+{:.1}", h.kind.letter(), half(h.at_sec), half(h.len_sec)))
            .collect();
        parts.extend(self.markers.iter().map(|m| m.to_string()));
        parts.join(";")
    }
}

fn half(v: f64) -> f64 {
    (v * 2.0).round() / 2.0
}

/// Число с запятой (4,0) — как в остальном интерфейсе.
fn decimal(v: f64) -> String {
    format!("{:.1}", v).replace('.', ",")
}

/// `125.4` → «2:05» (часы — при ≥ 1 ч).
fn clock(sec: f64) -> String {
    let t = sec.max(0.0).round() as u64;
    let (h, m, s) = (t / 3600, t % 3600 / 60, t % 60);
    if h > 0 {
        format!("{h}:{m:02}:{s:02}")
    } else {
        format!("{m}:{s:02}")
    }
}

/// Маркер потери в строке stderr ffmpeg: skipping — демуксер HLS пропустил
/// сегмент, premature — тело сегмента оборвалось раньше Content-Length.
pub fn loss_marker(line: &str) -> Option<&'static str> {
    if line.contains("failed too many times, skipping") {
        Some("skipping")
    } else if line.contains("Stream ends prematurely") {
        Some("premature")
    } else {
        None
    }
}

/// Сканер потока строк ffprobe `-show_entries packet=stream_index,dts_time -of
/// csv=p=0` по известным дорожкам.
#[derive(Debug, Default)]
pub struct DtsScan {
    streams: Vec<(usize, StreamKind, Option<f64>)>,
    pub holes: Vec<Hole>,
}

impl DtsScan {
    pub fn new(streams: impl IntoIterator<Item = (usize, StreamKind)>) -> Self {
        Self { streams: streams.into_iter().map(|(i, k)| (i, k, None)).collect(), holes: Vec::new() }
    }

    /// Одна строка csv (`0,0.021333`); чужое, `N/A` и прочие дорожки — мимо.
    pub fn push(&mut self, line: &str) {
        let Some((idx, dts)) = line.trim().split_once(',') else { return };
        let (Ok(idx), Ok(dts)) = (idx.parse::<usize>(), dts.parse::<f64>()) else { return };
        if !dts.is_finite() {
            return;
        }
        let Some(st) = self.streams.iter_mut().find(|s| s.0 == idx) else { return };
        if let Some(prev) = st.2 {
            let gap = dts - prev;
            if gap > st.1.hole_limit() {
                self.holes.push(Hole { kind: st.1, at_sec: prev, len_sec: gap });
            }
        }
        st.2 = Some(dts);
    }
}

/// Дорожки из ffprobe `-show_entries stream=index,codec_type:stream_disposition=
/// attached_pic -of json`: индекс → видео/звук (обложка аудиофайла видео не
/// считается). Пусто — ответ не разобрался.
pub fn parse_streams(json: &str) -> Vec<(usize, StreamKind)> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else { return Vec::new() };
    v.get("streams")
        .and_then(|s| s.as_array())
        .into_iter()
        .flatten()
        .filter_map(|s| {
            let attached = s.pointer("/disposition/attached_pic").and_then(|x| x.as_i64()) == Some(1);
            let kind = match (s.get("codec_type").and_then(|x| x.as_str()), attached) {
                (Some("video"), false) => StreamKind::Video,
                (Some("audio"), _) => StreamKind::Audio,
                _ => return None,
            };
            Some((s.get("index").and_then(|x| x.as_u64())? as usize, kind))
        })
        .collect()
}

#[cfg(windows)]
fn quiet(mut cmd: Command) -> Command {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    cmd
}

#[cfg(not(windows))]
fn quiet(cmd: Command) -> Command {
    cmd
}

/// Проверить файл ffprobe: типы дорожек по заголовку, затем все пакеты потоком
/// (у часа видео это секунды). `markers` — маркеры stderr скачивавшего ffmpeg.
/// Err — ffprobe не запустился (вызывающий такую попытку не карает).
pub fn verify(bin: &Path, file: &Path, markers: Vec<&'static str>) -> Result<Report, String> {
    let ffprobe = bin.join("ffprobe.exe");
    let head = quiet(Command::new(&ffprobe))
        .args(["-v", "error", "-show_entries", "stream=index,codec_type:stream_disposition=attached_pic", "-of", "json"])
        .arg(file)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|e| format!("запуск ffprobe: {e}"))?;
    if !head.status.success() {
        return Err("ffprobe: файл не читается".into());
    }
    let streams = parse_streams(&String::from_utf8_lossy(&head.stdout));
    let mut report = Report { streams: streams.len(), markers, ..Default::default() };
    if streams.is_empty() {
        return Ok(report);
    }
    let mut child = quiet(Command::new(&ffprobe))
        .args(["-v", "error", "-show_entries", "packet=stream_index,dts_time", "-of", "csv=p=0"])
        .arg(file)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("запуск ffprobe: {e}"))?;
    let Some(out) = child.stdout.take() else { return Err("ffprobe: нет канала".into()) };
    let mut scan = DtsScan::new(streams);
    for line in std::io::BufReader::new(out).lines().map_while(Result::ok) {
        scan.push(&line);
    }
    let _ = child.wait();
    report.holes = scan.holes;
    Ok(report)
}

/// Решение по попытке: Clean — потери нет; Broken — качать снова (вернул
/// отпечаток для сравнения со следующей попыткой); Accept — потеря та же, что
/// в прошлой попытке (`prev_signature`): источник, принимаем.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Clean,
    Accept,
    Broken,
}

/// (решение, отпечаток потери для следующего сравнения; чисто — пустой).
pub fn judge(report: &Report, prev_signature: Option<&str>) -> (Verdict, String) {
    if !report.is_defect() {
        return (Verdict::Clean, String::new());
    }
    let sig = report.signature();
    let same = prev_signature.is_some_and(|p| !p.is_empty() && p == sig);
    (if same { Verdict::Accept } else { Verdict::Broken }, sig)
}

/// Пауза перед повтором; false — задание отменено за время паузы.
pub fn pause_while(mut canceled: impl FnMut() -> bool) -> bool {
    let until = Instant::now() + RETRY_PAUSE;
    while Instant::now() < until {
        if canceled() {
            return false;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    !canceled()
}

/// Начало текста loss_error: по нему вызывающий узнаёт итог «файл с потерями».
pub const LOSS_PREFIX: &str = "Файл скачан с потерями";

pub fn is_loss_error(text: &str) -> bool {
    text.starts_with(LOSS_PREFIX)
}

/// Текст ошибки, когда и последние попытки с потерями: файл остаётся у
/// пользователя (не отбирать скачанное), ошибка честно называет дефект.
pub fn loss_error(describe: &str, path: &str) -> String {
    format!(
        "{LOSS_PREFIX}: {describe} — сервер рвал фрагменты, возможны заморозка и рассинхрон звука. \
         Файл оставлен: {path}. Скачайте ещё раз; если качаете несколько видео сразу — попробуйте по одному."
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(i: usize, dts: f64) -> String {
        format!("{i},{dts:.6}")
    }

    fn video_and_audio() -> DtsScan {
        DtsScan::new([(0, StreamKind::Video), (1, StreamKind::Audio)])
    }

    #[test]
    fn clean_stream_has_no_holes() {
        let mut s = video_and_audio();
        for n in 0..600 {
            let t = n as f64 / 30.0;
            s.push(&line(0, t));
            s.push(&line(1, t));
        }
        assert!(s.holes.is_empty());
    }

    #[test]
    fn skipped_segment_is_a_hole() {
        let mut s = DtsScan::new([(0, StreamKind::Video)]);
        // как в стенде: кадры до 19,99, следующий — 24,02 (сегмент 4 с пропущен)
        let mut holes_at = None;
        for n in 0..1800 {
            let mut t = n as f64 / 30.0 + 0.02;
            if t >= 19.99 {
                t += 4.03;
            }
            if holes_at.is_none() && !s.holes.is_empty() {
                holes_at = Some(n);
            }
            s.push(&line(0, t));
        }
        assert!(holes_at.unwrap() >= 590, "до 19,99 с — сплошной поток");
        assert_eq!(s.holes.len(), 1);
        assert_eq!(s.holes[0].kind, StreamKind::Video);
        assert!((s.holes[0].at_sec - 19.99).abs() < 0.05, "{:?}", s.holes[0]);
        assert!((s.holes[0].len_sec - 4.03).abs() < 0.05, "{:?}", s.holes[0]);
    }

    #[test]
    fn limits_noise_and_foreign_lines() {
        let mut s = video_and_audio();
        s.push("0,N/A");
        s.push("");
        s.push("x,y");
        s.push("7,1"); // дорожки нет (data-поток)
        s.push(&line(0, 0.0));
        s.push(&line(0, 0.45)); // видео: до потолка 0,5 — не дыра
        s.push(&line(0, 0.45 + 0.5));
        assert!(s.holes.is_empty(), "ровно потолок — не больше");
        s.push(&line(1, 0.0));
        s.push(&line(1, 0.35)); // звук: потолок 0,3 — дыра
        s.push(&line(0, 10.0));
        assert_eq!(s.holes.len(), 2);
        assert_eq!(s.holes[0].kind, StreamKind::Audio);
        assert_eq!(s.holes[1].kind, StreamKind::Video);
        assert!((s.holes[1].len_sec - 9.05).abs() < 1e-9);
    }

    #[test]
    fn streams_parse_skips_cover_art() {
        let json = r#"{"programs":[],"streams":[
            {"index":0,"codec_type":"video","disposition":{"attached_pic":0}},
            {"index":1,"codec_type":"audio","disposition":{"attached_pic":0}},
            {"index":2,"codec_type":"video","disposition":{"attached_pic":1}},
            {"index":3,"codec_type":"data","disposition":{"attached_pic":0}}]}"#;
        assert_eq!(
            parse_streams(json),
            vec![(0, StreamKind::Video), (1, StreamKind::Audio)]
        );
        assert!(parse_streams("не json").is_empty());
    }

    #[test]
    fn loss_markers_in_stderr() {
        assert_eq!(loss_marker("[in#0/hls @ 0] Segment 5 of playlist 0 failed too many times, skipping"), Some("skipping"));
        assert_eq!(loss_marker("[http @ 0] Stream ends prematurely at 602126, should be 1003544"), Some("premature"));
        assert_eq!(loss_marker("[http @ 0] HTTP error 503 Service Unavailable"), None);
        assert_eq!(loss_marker("[mpegts @ 0] Packet corrupt (stream = 0, dts = 1)"), None);
    }

    #[test]
    fn describe_reads_like_a_sentence() {
        let r = Report {
            holes: vec![
                Hole { kind: StreamKind::Video, at_sec: 1215.0, len_sec: 4.03 },
                Hole { kind: StreamKind::Audio, at_sec: 3700.0, len_sec: 1.6 },
                Hole { kind: StreamKind::Audio, at_sec: 4000.0, len_sec: 2.0 },
            ],
            streams: 2,
            markers: vec!["premature"],
        };
        assert_eq!(
            r.describe(),
            "потерян фрагмент 4,0 с (видео) на 20:15, потерян фрагмент 1,6 с (звук) на 1:01:40, ещё 1, фрагмент обрезан"
        );
        assert_eq!(Report::default().describe(), "");
    }

    #[test]
    fn signature_ignores_network_jitter() {
        let a = Report { holes: vec![Hole { kind: StreamKind::Video, at_sec: 1199.93, len_sec: 4.03 }], ..Default::default() };
        let b = Report { holes: vec![Hole { kind: StreamKind::Video, at_sec: 1200.11, len_sec: 4.06 }], ..Default::default() };
        let c = Report { holes: vec![Hole { kind: StreamKind::Audio, at_sec: 1200.0, len_sec: 4.0 }], ..Default::default() };
        let d = Report { markers: vec!["premature"], ..Default::default() };
        assert_eq!(a.signature(), "v:1200.0+4.0");
        assert_eq!(a.signature(), b.signature(), "та же дыра ±0,1 с — тот же отпечаток");
        assert_ne!(a.signature(), c.signature(), "другая дорожка — другая потеря");
        assert_eq!(d.signature(), "premature");
    }

    #[test]
    fn judge_clean_broken_then_accept() {
        let clean = Report { streams: 2, ..Default::default() };
        assert_eq!(judge(&clean, None), (Verdict::Clean, String::new()));
        assert_eq!(judge(&clean, Some("v:1.0+4.0")), (Verdict::Clean, String::new()));
        let hole = Report { holes: vec![Hole { kind: StreamKind::Video, at_sec: 1200.0, len_sec: 4.0 }], ..Default::default() };
        let (v, sig) = judge(&hole, Some(""));
        assert_eq!(v, Verdict::Broken);
        assert_eq!(judge(&hole, None).0, Verdict::Broken, "первая потеря — всегда качать снова");
        assert_eq!(judge(&hole, Some("v:600.0+4.0")).0, Verdict::Broken, "дыра в другом месте — сеть");
        assert_eq!(judge(&hole, Some(&sig)).0, Verdict::Accept, "та же дыра после повтора — источник");
        let unknown = Report::default();
        assert_eq!(judge(&unknown, None), (Verdict::Clean, String::new()), "ffprobe не дал потока — не мешаем");
    }

    #[test]
    fn loss_error_names_file() {
        let e = loss_error("потерян фрагмент 4,0 с (видео) на 20:15", "D:/Загрузки/Серия.mp4");
        assert!(e.starts_with("Файл скачан с потерями: потерян фрагмент 4,0 с (видео) на 20:15"));
        assert!(e.contains("D:/Загрузки/Серия.mp4"));
        assert!(is_loss_error(&e));
        assert!(!is_loss_error("ffmpeg завершился аварийно"));
    }
}

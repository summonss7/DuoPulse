//! Прямой путь загрузки — медиа САМОЙ страницы (карточка duopulse-297, жалоба
//! «попытался скачать фильм — ошибка Unsupported URL»): yt-dlp знает ~1800
//! сайтов, но не hdrezka-семейство (mentalist-hdrezka.net и зеркала), где плеер —
//! обычный <video> с инлайн-конфигом
//!   "streams":"[360p]https://…/x.mp4:hls:manifest.m3u8 or <зеркало>,[480p]…"
//! Разбор делает контент-бандл ЖИВОЙ вкладки (cookies/Cloudflare уже пройдены,
//! подписи URL короткоживущие — читаются в момент запроса): Core спрашивает
//! страницу тем же каналом, что и дорожки вшивания (duopulse-download-subs
//! {media:true}), получает ступени качества/прямые адреса и качает ffmpeg'ом
//! (он и так в наборе инструментов): HLS/файл → mp4, кодеки копией (чуждые mp4 —
//! перекодируются), качество по меткам списка, фрагмент (-ss/-t — рез по
//! ключевым кадрам, как --download-sections), музыка (m4a/mp3), прогресс
//! (-progress), отмена (kill); вшивание субтитров — общая фаза duopulse-289
//! после скачивания. Порядок путей и перебор кандидатов — run_media_job.
//! Чистые функции покрыты юнит-тестами без сети и процессов.

use std::io::BufRead;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::Manager;

use super::integrity::{self, Verdict};
use super::runner::{self, RunSpec};
use super::{emit_progress, free_path, note_diag, sanitize_filename, DownloadProgress, DownloadService};
use super::tools;

/// Таймаут одной сетевой операции ffmpeg/ffprobe, мкс: зависший CDN не вешает
/// задание навсегда — обрыв и следующий кандидат (у yt-dlp — 20 с).
const RW_TIMEOUT_US: u32 = 60_000_000;

/// Медиа страницы — ответ content-слоя на duopulse-download-subs {media:true}
/// (поле media; content/page-media.ts).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PageMedia {
    /// Заголовок для имени файла (content уже срезал «смотреть онлайн»).
    pub title: String,
    /// Адрес страницы — Referer запросов к CDN.
    pub page_url: String,
    /// User-Agent вкладки — CDN сверяет его с подписью ссылки.
    pub ua: String,
    /// Ступени качества конфига плеера (метка + зеркала); пусто — конфига нет.
    pub streams: Vec<PageStream>,
    /// Прямые адреса <video src>/<source src> без меток качества.
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PageStream {
    pub label: String,
    pub urls: Vec<String>,
}

impl PageMedia {
    /// Ответ content-слоя; None — страница медиа не сообщала (нет поля media).
    pub fn from_reply(v: &Value) -> Option<PageMedia> {
        let m = v.get("media")?;
        let strings = |key: &str| {
            m.get(key)
                .and_then(|x| x.as_array())
                .map(|a| a.iter().filter_map(|u| u.as_str()).map(str::to_string).collect())
                .unwrap_or_default()
        };
        let streams = m
            .get("streams")
            .and_then(|x| x.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|s| {
                        let urls = s
                            .get("urls")?
                            .as_array()?
                            .iter()
                            .filter_map(|u| u.as_str())
                            .map(str::to_string)
                            .collect::<Vec<_>>();
                        Some(PageStream {
                            label: s.get("label").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                            urls,
                        })
                    })
                    .filter(|s| !s.urls.is_empty())
                    .collect()
            })
            .unwrap_or_default();
        Some(PageMedia {
            title: m.get("title").and_then(|x| x.as_str()).unwrap_or("").to_string(),
            page_url: m.get("pageUrl").and_then(|x| x.as_str()).unwrap_or("").to_string(),
            ua: m.get("ua").and_then(|x| x.as_str()).unwrap_or("").to_string(),
            streams,
            sources: strings("sources"),
        })
    }

    /// Кандидаты прямого пути в порядке попыток. Видео: ступени не выше
    /// запрошенного максимума (0/best — любые) от лучшей к худшей, зеркала
    /// ступени — в порядке списка; ступеней ниже максимума нет — как yt-dlp с
    /// его запасным `/b` (шаблон build_args): лучшая из имеющихся, а не отказ.
    /// Музыка: видео-ступень не важна — наименьшая (сегменты легче). Без
    /// конфига — прямые адреса как есть; пусто — странице качать нечего.
    pub fn candidates(&self, max_height: u32, is_audio: bool) -> Vec<String> {
        if self.streams.is_empty() {
            return self.sources.clone();
        }
        let mut levels: Vec<(u32, PageStream)> = self
            .streams
            .iter()
            .map(|s| (label_height(&s.label), s.clone()))
            .collect();
        if is_audio {
            levels.sort_by_key(|(h, _)| *h);
            levels.truncate(1);
        } else {
            if max_height > 0 {
                let fitting: Vec<_> = levels.iter().filter(|(h, _)| *h <= max_height).cloned().collect();
                if !fitting.is_empty() {
                    levels = fitting;
                }
            }
            levels.sort_by_key(|(h, _)| std::cmp::Reverse(*h));
        }
        levels.into_iter().flat_map(|(_, s)| s.urls).collect()
    }
}

/// Высота метки ступени качества: «1080p»/«720» → 1080/720, «4k» → 2160,
/// «fhd» → 1080, «hd» → 720, «sd» → 480; нераспознанное — 0 (последняя).
pub fn label_height(label: &str) -> u32 {
    let l = label.trim().to_ascii_lowercase();
    // «4k»/«8k» — высота строки: 2160/4320
    if let Some(n) = l.strip_suffix('k').and_then(|n| n.parse::<u32>().ok()) {
        return n * 540;
    }
    let digits: String = l.chars().take_while(|c| c.is_ascii_digit()).collect();
    if !digits.is_empty() {
        return digits.parse().unwrap_or(0);
    }
    match l.as_str() {
        "8k" => 4320,
        "4k" | "uhd" => 2160,
        "fhd" | "fullhd" | "full hd" => 1080,
        "hd" | "hq" => 720,
        "sd" => 480,
        _ => 0,
    }
}

/// Понятная причина неудачи yt-dlp по хвосту его диагностики: «Unsupported
/// URL» — сайт не поддерживается (панель показывала сырой «WARNING: [generic]
/// Falling back… | ERROR: Unsupported URL»); прочее — хвост как есть (он и
/// есть диагноз).
pub fn explain_ytdlp_failure(tail: &str) -> String {
    if tail.contains("Unsupported URL") {
        "сайт не поддерживается для скачивания: на странице нет прямого видео, а yt-dlp этот адрес не знает".into()
    } else {
        tail.to_string()
    }
}

// --- ffprobe: длительность и кодеки ---------------------------------------------

/// Снимок ffprobe входа прямого пути.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct MediaProbe {
    /// Сек; None — неизвестна (трансляция, файл без метаданных) — без процента.
    pub duration: Option<f64>,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
}

impl MediaProbe {
    /// Разбор `-show_entries format=duration:stream=codec_type,codec_name -of
    /// json`. Обложка аудиофайла (attached_pic) видео не считается.
    pub fn parse(out: &str) -> MediaProbe {
        let mut p = MediaProbe::default();
        let Ok(v) = serde_json::from_str::<Value>(out) else {
            return p;
        };
        p.duration = v
            .pointer("/format/duration")
            .and_then(|d| d.as_str())
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|d| d.is_finite() && *d > 0.0);
        for s in v.get("streams").and_then(|x| x.as_array()).into_iter().flatten() {
            let kind = s.get("codec_type").and_then(|x| x.as_str()).unwrap_or("");
            let attached = s.pointer("/disposition/attached_pic").and_then(|x| x.as_i64()) == Some(1);
            let codec = || s.get("codec_name").and_then(|x| x.as_str()).map(str::to_string);
            match kind {
                "video" if !attached && p.video_codec.is_none() => p.video_codec = codec(),
                "audio" if p.audio_codec.is_none() => p.audio_codec = codec(),
                _ => {}
            }
        }
        p
    }
}

/// Длительность того, что качаем (для процента): целиком либо кусок диапазона,
/// урезанный по длительности файла.
pub fn target_duration(probe: &MediaProbe, range: Option<(f64, f64)>) -> Option<f64> {
    match (probe.duration, range) {
        (Some(d), Some((s, e))) => Some((e.min(d) - s).max(0.0)),
        (d, _) => d,
    }
}

// --- аргументы процессов --------------------------------------------------------

/// Сетевые реквизиты обеих утилит: HTTP-опции протокола уходят и в сегменты HLS.
fn http_args(referer: &str, ua: &str) -> Vec<String> {
    let mut a: Vec<String> = Vec::new();
    if !ua.is_empty() {
        a.extend(["-user_agent".into(), ua.into()]);
    }
    if !referer.is_empty() {
        a.extend(["-referer".into(), referer.into()]);
    }
    a.extend(["-rw_timeout".into(), RW_TIMEOUT_US.to_string()]);
    a
}

/// Аргументы ffprobe: длительность + кодеки входа.
pub fn build_media_probe_args(url: &str, referer: &str, ua: &str) -> Vec<String> {
    let mut a: Vec<String> = vec![
        "-v".into(),
        "error".into(),
        "-show_entries".into(),
        "format=duration:stream=codec_type,codec_name:stream_disposition=attached_pic".into(),
        "-of".into(),
        "json".into(),
    ];
    a.extend(http_args(referer, ua));
    a.push(url.into());
    a
}

/// Кодек видео ложится в mp4 копией?
pub fn copy_video(codec: Option<&str>) -> bool {
    matches!(codec, Some("h264" | "hevc" | "vp9" | "av1" | "mpeg4" | "vvc"))
}

/// Кодек звука — копией? want_aac: контейнер m4a — только AAC.
pub fn copy_audio(codec: Option<&str>, want_aac: bool) -> bool {
    if want_aac {
        return codec == Some("aac");
    }
    matches!(codec, Some("aac" | "mp3" | "ac3" | "eac3" | "opus"))
}

/// Параметры одного запуска ffmpeg прямого пути.
pub struct DirectSpec<'a> {
    pub url: &'a str,
    pub referer: &'a str,
    pub ua: &'a str,
    pub is_audio: bool,
    /// mp3 (libmp3lame, как -x у yt-dlp) — иначе m4a.
    pub mp3: bool,
    /// Диапазон сек (start, конец; f64::MAX — до конца) — фрагмент.
    pub range: Option<(f64, f64)>,
    pub probe: &'a MediaProbe,
    pub out: &'a str,
}

/// Аргументы ffmpeg: вход — HLS/файл, выход mp4 (музыка — m4a/mp3). Потоки
/// явные: 0:v:0 + звук (у HLS-сегментов Voidboost есть data-поток timed_id3 —
/// в mp4 его не берём). Кодекы копией, чужие mp4 — libx264/aac. Прогресс —
/// `-progress pipe:1` (ключ=значение, stdout), диагностика — stderr.
pub fn build_direct_args(s: &DirectSpec) -> Vec<String> {
    let mut a: Vec<String> = vec![
        "-y".into(),
        "-nostdin".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-nostats".into(),
        "-progress".into(),
        "pipe:1".into(),
        "-stats_period".into(),
        "0.5".into(),
    ];
    a.extend(http_args(s.referer, s.ua));
    if let Some((start, _)) = s.range {
        if start > 0.0 {
            a.extend(["-ss".into(), format!("{start:.3}")]);
        }
    }
    a.extend(["-i".into(), s.url.into()]);
    if let Some((start, end)) = s.range {
        // f64::MAX — «до конца»: порог, а не is_finite (MAX конечна)
        let len = end - start;
        if len > 0.0 && len < 1.0e9 {
            a.extend(["-t".into(), format!("{len:.3}")]);
        }
    }
    if s.is_audio {
        a.extend(["-vn".into(), "-map".into(), "0:a:0".into(), "-c:a".into()]);
        if s.mp3 {
            a.extend(["libmp3lame".into(), "-q:a".into(), "0".into(), "-f".into(), "mp3".into()]);
        } else if copy_audio(s.probe.audio_codec.as_deref(), true) {
            a.extend(["copy".into(), "-f".into(), "mp4".into()]);
        } else {
            a.extend(["aac".into(), "-b:a".into(), "192k".into(), "-f".into(), "mp4".into()]);
        }
    } else {
        a.extend(["-map".into(), "0:v:0".into(), "-map".into(), "0:a:0?".into(), "-dn".into(), "-c:v".into()]);
        if copy_video(s.probe.video_codec.as_deref()) {
            a.push("copy".into());
        } else {
            a.extend(["libx264".into(), "-preset".into(), "veryfast".into(), "-crf".into(), "23".into()]);
        }
        a.push("-c:a".into());
        if copy_audio(s.probe.audio_codec.as_deref(), false) {
            a.push("copy".into());
        } else {
            a.extend(["aac".into(), "-b:a".into(), "192k".into()]);
        }
        a.extend(["-f".into(), "mp4".into()]);
    }
    a.push(s.out.into());
    a
}

// --- прогресс ---------------------------------------------------------------------

/// Поле блока `-progress` ffmpeg (ключ=значение): время выхода, размер, скорость.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ProgressField {
    /// out_time — сек выхода (с `-ss` в начале бывает отрицательным).
    OutTime(f64),
    /// total_size — байты итога.
    TotalSize(u64),
    /// speed — «3.4x» (к реальному времени).
    Speed(f64),
    /// progress=end — ffmpeg дописал хвост.
    End,
}

/// `out_time=00:00:12.063411` → сек (часы:минуты:секунды, знак на часах:
/// «-00:00:04.07» — с `-ss` в начале; «N/A» — None).
pub fn clock_secs(value: &str) -> Option<f64> {
    let negative = value.trim().starts_with('-');
    let mut it = value.trim().trim_start_matches('-').split(':');
    let h = it.next()?.parse::<f64>().ok()?;
    let m = it.next()?.parse::<f64>().ok()?;
    let s = it.next()?.parse::<f64>().ok()?;
    if !(h.is_finite() && m.is_finite() && s.is_finite()) {
        return None;
    }
    let total = h * 3600.0 + m * 60.0 + s;
    Some(if negative { -total } else { total })
}

pub fn parse_progress_field(line: &str) -> Option<ProgressField> {
    let (key, value) = line.trim().split_once('=')?;
    match key {
        "out_time" => clock_secs(value).map(ProgressField::OutTime),
        "total_size" => value.trim().parse::<u64>().ok().map(ProgressField::TotalSize),
        "speed" => value
            .trim()
            .strip_suffix('x')
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|v| v.is_finite() && *v > 0.0)
            .map(ProgressField::Speed),
        "progress" if value.trim() == "end" => Some(ProgressField::End),
        _ => None,
    }
}

/// «mm:ss» / «h:mm:ss» — как ETA yt-dlp.
pub fn format_clock(secs: f64) -> String {
    let t = secs.max(0.0).round() as u64;
    let (h, m, s) = (t / 3600, t % 3600 / 60, t % 60);
    if h > 0 {
        format!("{h}:{m:02}:{s:02}")
    } else {
        format!("{m:02}:{s:02}")
    }
}

/// «12.3MiB/s» — как скорость yt-dlp.
pub fn format_rate(bytes_per_sec: f64) -> String {
    if bytes_per_sec >= 1_048_576.0 {
        format!("{:.1}MiB/s", bytes_per_sec / 1_048_576.0)
    } else {
        format!("{:.0}KiB/s", bytes_per_sec / 1024.0)
    }
}

// --- выполнение -------------------------------------------------------------------

/// Хост адреса страницы — имя файла, когда заголовка нет.
pub fn host_of(url: &str) -> String {
    let rest = url.split_once("://").map(|(_, r)| r).unwrap_or(url);
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = host.rsplit_once(':').map(|(h, _)| h).unwrap_or(host);
    if host.is_empty() {
        String::new()
    } else {
        sanitize_filename(host)
    }
}

/// Имя итога: очищенный заголовок страницы (правила media-загрузок duopulse-
/// 150), суффикс диапазона, расширение режима; занято — « (2)».
fn output_path(spec: &RunSpec, media: &PageMedia, is_audio: bool) -> PathBuf {
    let title = runner::clean_media_name(&media.title);
    let stem = if title.trim().is_empty() {
        let host = host_of(&spec.url);
        if host.is_empty() { "видео".to_string() } else { host }
    } else {
        sanitize_filename(&title)
    };
    let ext = match (is_audio, spec.audio_mp3) {
        (false, _) => "mp4",
        (true, false) => "m4a",
        (true, true) => "mp3",
    };
    let suffix = spec.name_suffix.as_deref().unwrap_or("");
    free_path(Path::new(&spec.out_dir), &format!("{stem}{suffix}"), ext)
}

fn tail_line(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes)
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .last()
        .unwrap_or("без диагностики")
        .to_string()
}

#[cfg(windows)]
fn no_window(cmd: &mut std::process::Command) {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
}

#[cfg(not(windows))]
fn no_window(_cmd: &mut std::process::Command) {}

/// Прямой путь: перебор кандидатов (ступени качества → зеркала → прямые
/// адреса), для каждого — ffprobe (длительность для процента, кодеки для
/// «копия/перекодировка»), затем ffmpeg с прогрессом. Ok(путь) — скачано; Err —
/// неудачны все кандидаты (последняя причина), незаконченные итоги снесены;
/// отмена — тоже Err (задание уже помечено, различает вызывающий).
pub fn run_direct_job(
    app: &tauri::AppHandle,
    id: u64,
    is_audio: bool,
    spec: &RunSpec,
    profile_dir: &Path,
    media: &PageMedia,
) -> Result<String, String> {
    let service = app.state::<DownloadService>();
    let bin = tools::bin_dir(profile_dir);
    let max_height: u32 = spec.quality.trim().parse().unwrap_or(0);
    let mut last_err = String::from("на странице нет адресов видео для скачивания");
    // duopulse-334: файл последних попыток с потерями — остаётся у
    // пользователя, итоговая ошибка называет его
    let mut lost: Option<String> = None;
    for url in media.candidates(max_height, is_audio) {
        if service.is_canceled(id) {
            break;
        }
        service.update(id, |i| i.phase = "prepare".into());
        // ffprobe обязан быть: ensure_ffmpeg отработал до входа сюда
        let mut probe_cmd = std::process::Command::new(bin.join("ffprobe.exe"));
        probe_cmd
            .args(build_media_probe_args(&url, &media.page_url, &media.ua))
            .stdin(std::process::Stdio::null());
        no_window(&mut probe_cmd);
        let probe = match probe_cmd.output() {
            Ok(o) if o.status.success() => MediaProbe::parse(&String::from_utf8_lossy(&o.stdout)),
            Ok(o) => {
                last_err = format!("ffprobe: {}", tail_line(&o.stderr));
                continue;
            }
            Err(e) => return Err(format!("запуск ffprobe: {e}")),
        };
        let out = output_path(spec, media, is_audio);
        let out_str = out.display().to_string();
        let args = build_direct_args(&DirectSpec {
            url: &url,
            referer: &media.page_url,
            ua: &media.ua,
            is_audio,
            mp3: spec.audio_mp3,
            range: spec.range,
            probe: &probe,
            out: &out_str,
        });
        // duopulse-334: до integrity::ATTEMPTS попыток на адрес. Сбой сегмента
        // ffmpeg пропускает молча (код 0, в файле дыра — integrity.rs), потому
        // после успеха файл проверяется и качается снова; та же потеря дважды
        // подряд — свойство источника, принимаем. Файл пишется по одному пути:
        // повтор перезаписывает брак, последняя потеря остаётся у пользователя.
        let mut signature = String::new();
        for attempt in 1..=integrity::ATTEMPTS {
            match run_ffmpeg(app, id, &bin, &args, target_duration(&probe, spec.range)) {
                Ok(markers) => {
                    if service.is_canceled(id) {
                        break;
                    }
                    let report = integrity::verify(&bin, &out, markers).unwrap_or_default();
                    let (verdict, sig) = integrity::judge(&report, Some(&signature));
                    signature = sig;
                    if verdict != Verdict::Broken {
                        return Ok(out_str);
                    }
                    if attempt >= integrity::ATTEMPTS {
                        lost = Some(integrity::loss_error(&report.describe(), &out_str));
                        break;
                    }
                    service.update(id, |i| {
                        i.percent = 0.0;
                        i.speed.clear();
                        i.eta.clear();
                    });
                    if !integrity::pause_while(|| service.is_canceled(id)) {
                        break;
                    }
                }
                Err(e) => {
                    let _ = std::fs::remove_file(&out); // незаконченный итог не оставляем
                    lost = None;
                    last_err = e;
                    break;
                }
            }
        }
    }
    match lost {
        Some(text) => Err(text),
        None => Err(format!("не удалось скачать видео страницы: {last_err}")),
    }
}

/// Один запуск ffmpeg: stdout — блоки -progress (процент по длительности,
/// скорость по размеру, ETA по speed), stderr — кольцо диагностики. Отмена —
/// kill через child-handle задания (download_cancel). Ok — код выхода 0 и
/// маркеры потери сегментов из stderr (duopulse-334, integrity::loss_marker).
fn run_ffmpeg(
    app: &tauri::AppHandle,
    id: u64,
    bin: &Path,
    args: &[String],
    duration: Option<f64>,
) -> Result<Vec<&'static str>, String> {
    let service = app.state::<DownloadService>();
    let mut cmd = std::process::Command::new(bin.join("ffmpeg.exe"));
    cmd.args(args)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .stdin(std::process::Stdio::null());
    no_window(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| format!("запуск ffmpeg: {e}"))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let child_ref = Arc::new(Mutex::new(Some(child)));
    service.set_child_handle(id, Arc::clone(&child_ref));

    let diag: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let markers: Arc<Mutex<Vec<&'static str>>> = Arc::new(Mutex::new(Vec::new()));
    let mut readers = Vec::new();
    if let Some(out) = stdout {
        let app2 = app.clone();
        readers.push(std::thread::spawn(move || {
            let reader = std::io::BufReader::new(out);
            let mut pos = 0.0f64;
            let mut size = 0u64;
            let mut speed_x = 0.0f64;
            let mut started: Option<Instant> = None;
            let mut last_emit = Instant::now() - Duration::from_secs(2);
            for line in reader.lines().map_while(|l| l.ok()) {
                match parse_progress_field(&line) {
                    Some(ProgressField::OutTime(t)) => pos = t.max(0.0),
                    Some(ProgressField::TotalSize(s)) => {
                        size = s;
                        if s > 0 {
                            started.get_or_insert_with(Instant::now);
                        }
                    }
                    Some(ProgressField::Speed(v)) => speed_x = v,
                    Some(ProgressField::End) => {}
                    None => continue,
                }
                if last_emit.elapsed() < Duration::from_millis(400) {
                    continue;
                }
                last_emit = Instant::now();
                let percent = duration
                    .filter(|d| *d > 0.0)
                    .map(|d| (pos / d * 100.0).clamp(0.0, 99.9))
                    .unwrap_or(0.0);
                let rate = started
                    .filter(|_| size > 0)
                    .map(|t0| size as f64 / t0.elapsed().as_secs_f64().max(0.001))
                    .filter(|r| r.is_finite() && *r > 0.0)
                    .map(format_rate)
                    .unwrap_or_default();
                let eta = match duration {
                    Some(d) if speed_x > 0.0 && d > pos => Some(format_clock((d - pos) / speed_x)),
                    _ => None,
                };
                let eta = eta.unwrap_or_default();
                app2.state::<DownloadService>().update(id, |i| {
                    i.phase = "download".into();
                    i.percent = percent;
                    i.speed.clone_from(&rate);
                    i.eta.clone_from(&eta);
                });
                emit_progress(
                    &app2,
                    DownloadProgress {
                        job_id: id,
                        phase: "download".into(),
                        percent,
                        speed: rate,
                        eta,
                    },
                );
            }
        }));
    }
    if let Some(err) = stderr {
        let diag2 = Arc::clone(&diag);
        let markers2 = Arc::clone(&markers);
        readers.push(std::thread::spawn(move || {
            for line in std::io::BufReader::new(err).lines().map_while(|l| l.ok()) {
                note_diag(&diag2, &line);
                // duopulse-334: маркеры потери — кольцо диагностики их
                // затирает, копим отдельно (повторы не нужны)
                if let Some(m) = integrity::loss_marker(&line) {
                    let mut ms = markers2.lock().expect("download: лок не отравлен");
                    if !ms.contains(&m) {
                        ms.push(m);
                    }
                }
            }
        }));
    }
    for r in readers {
        let _ = r.join();
    }
    let status = child_ref
        .lock()
        .expect("download: лок не отравлен")
        .as_mut()
        .map(std::process::Child::wait);
    match status {
        Some(Ok(st)) if st.success() => Ok(markers.lock().expect("download: лок не отравлен").clone()),
        Some(Ok(_)) => {
            let tail = diag_text(&diag);
            Err(if tail.is_empty() {
                "ffmpeg завершился с ошибкой (без диагностики)".to_string()
            } else {
                format!("ffmpeg: {tail}")
            })
        }
        _ => Err("ffmpeg завершился аварийно".into()),
    }
}

/// Хвост диагностики ffmpeg: кольцо строк через « | », пусто — пустая строка.
fn diag_text(diag: &Arc<Mutex<Vec<String>>>) -> String {
    diag.lock().expect("download: лок не отравлен").join(" | ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn media() -> PageMedia {
        PageMedia::from_reply(&json!({"media": {
            "title": "Сериал «Тест», 1 сезон 2 серия",
            "pageUrl": "https://site.example/1-season/2-episode",
            "ua": "UA/1",
            "streams": [
                {"label": "360p", "urls": ["https://a/360"]},
                {"label": "1080p", "urls": ["https://a/1080", "https://b/1080"]},
                {"label": "480p", "urls": ["https://a/480"]},
            ],
            "sources": ["https://a/plain.mp4"]
        }}))
        .unwrap()
    }

    #[test]
    fn page_media_reply_and_candidate_order() {
        let m = media();
        assert_eq!(m.title, "Сериал «Тест», 1 сезон 2 серия");
        assert_eq!(m.page_url, "https://site.example/1-season/2-episode");
        // best — все ступени от лучшей, зеркала по списку
        assert_eq!(
            m.candidates(0, false),
            vec!["https://a/1080", "https://b/1080", "https://a/480", "https://a/360"]
        );
        // потолок 720 — ступень 1080p не предлагается
        assert_eq!(m.candidates(720, false), vec!["https://a/480", "https://a/360"]);
        // ниже наименьшей ступени — как yt-dlp с запасным /b: лучшая из имеющихся
        assert_eq!(m.candidates(240, false), m.candidates(0, false));
        // музыка — наименьшая ступень: видео не нужно
        assert_eq!(m.candidates(0, true), vec!["https://a/360"]);
        // ответ без media — None
        assert_eq!(PageMedia::from_reply(&json!({"ok": true})), None);
    }

    #[test]
    fn candidates_fall_back_to_plain_sources() {
        let mut m = media();
        m.streams.clear();
        assert_eq!(m.candidates(0, false), vec!["https://a/plain.mp4"]);
        m.sources.clear();
        assert!(m.candidates(0, false).is_empty());
    }

    #[test]
    fn label_height_cases() {
        assert_eq!(label_height("1080p"), 1080);
        assert_eq!(label_height("720"), 720);
        assert_eq!(label_height("4K"), 2160);
        assert_eq!(label_height("8k"), 4320);
        assert_eq!(label_height("UHD"), 2160);
        assert_eq!(label_height("FHD"), 1080);
        assert_eq!(label_height("hd"), 720);
        assert_eq!(label_height("SD"), 480);
        assert_eq!(label_height("исходное"), 0);
        assert_eq!(label_height(""), 0);
    }

    #[test]
    fn probe_parse_skips_cover_art_and_bad_duration() {
        let p = MediaProbe::parse(
            r#"{"streams":[
                {"codec_type":"video","codec_name":"mjpeg","disposition":{"attached_pic":1}},
                {"codec_type":"audio","codec_name":"mp3"},
                {"codec_type":"video","codec_name":"h264"},
                {"codec_type":"data","codec_name":"timed_id3"}
            ],"format":{"duration":"2571.549000"}}"#,
        );
        assert_eq!(p.duration, Some(2571.549));
        assert_eq!(p.video_codec.as_deref(), Some("h264"));
        assert_eq!(p.audio_codec.as_deref(), Some("mp3"));
        assert_eq!(MediaProbe::parse("не json"), MediaProbe::default());
        // длительность «N/A»/0/NaN — неизвестна
        let bad = MediaProbe::parse(r#"{"format":{"duration":"N/A"},"streams":[]}"#);
        assert_eq!(bad.duration, None);
    }

    #[test]
    fn probe_args_carry_network_identity() {
        let a = build_media_probe_args("https://a/1080", "https://site.example/", "UA/1");
        assert_eq!(a.last().unwrap(), "https://a/1080");
        assert!(a.contains(&"-user_agent".into()) && a.contains(&"UA/1".into()));
        assert!(a.windows(2).any(|w| w[0] == "-referer" && w[1] == "https://site.example/"));
        assert!(a.windows(2).any(|w| w[0] == "-rw_timeout" && w[1] == "60000000"));
        assert!(a.contains(&"format=duration:stream=codec_type,codec_name:stream_disposition=attached_pic".into()));
    }

    fn probe() -> MediaProbe {
        MediaProbe { duration: Some(100.0), video_codec: Some("h264".into()), audio_codec: Some("aac".into()) }
    }

    #[test]
    fn direct_args_video_copy_with_range() {
        let p = probe();
        let a = build_direct_args(&DirectSpec {
            url: "https://a/1080",
            referer: "https://site.example/",
            ua: "UA/1",
            is_audio: false,
            mp3: false,
            range: Some((2.0, 10.0)),
            probe: &p,
            out: "D:/Загрузки/Серия (2s-10s).mp4",
        });
        assert_eq!(a.last().unwrap(), "D:/Загрузки/Серия (2s-10s).mp4");
        assert!(a.contains(&"-progress".into()));
        assert!(a.windows(2).any(|w| w[0] == "-ss" && w[1] == "2.000"));
        assert!(a.windows(2).any(|w| w[0] == "-t" && w[1] == "8.000"));
        // -ss ДО входа, -t после
        let i = a.iter().position(|x| x == "-i").unwrap();
        assert!(a[..i].contains(&"-ss".into()) && a[i..].contains(&"-t".into()));
        assert!(a.windows(2).any(|w| w[0] == "-map" && w[1] == "0:v:0"));
        assert!(a.windows(2).any(|w| w[0] == "-map" && w[1] == "0:a:0?"));
        assert!(a.windows(2).any(|w| w[0] == "-c:v" && w[1] == "copy"));
        assert!(a.windows(2).any(|w| w[0] == "-c:a" && w[1] == "copy"));
        assert!(a.windows(2).any(|w| w[0] == "-f" && w[1] == "mp4"));
        assert!(a.contains(&"-dn".into()));
        assert!(!a.contains(&"-movflags".into()));
    }

    #[test]
    fn direct_args_open_ended_range_and_to_end() {
        let p = probe();
        let a = build_direct_args(&DirectSpec {
            url: "https://a/1080",
            referer: "",
            ua: "",
            is_audio: false,
            mp3: false,
            range: Some((5.0, f64::MAX)),
            probe: &p,
            out: "x.mp4",
        });
        assert!(a.windows(2).any(|w| w[0] == "-ss" && w[1] == "5.000"));
        assert!(!a.contains(&"-t".into())); // «до конца»
        assert!(!a.contains(&"-referer".into()) && !a.contains(&"-user_agent".into()));
    }

    #[test]
    fn direct_args_reencode_codecs_foreign_to_mp4() {
        let p = MediaProbe { duration: None, video_codec: Some("mpeg2video".into()), audio_codec: Some("vorbis".into()) };
        let a = build_direct_args(&DirectSpec {
            url: "u",
            referer: "r",
            ua: "ua",
            is_audio: false,
            mp3: false,
            range: None,
            probe: &p,
            out: "o.mp4",
        });
        assert!(a.windows(2).any(|w| w[0] == "-c:v" && w[1] == "libx264"));
        assert!(a.windows(2).any(|w| w[0] == "-c:a" && w[1] == "aac"));
        // кодек неизвестен — тоже перекодировка (надёжнее неудачного copy)
        let unknown = build_direct_args(&DirectSpec { url: "u", referer: "", ua: "", is_audio: false, mp3: false, range: None, probe: &MediaProbe::default(), out: "o.mp4" });
        assert!(unknown.windows(2).any(|w| w[0] == "-c:v" && w[1] == "libx264"));
    }

    #[test]
    fn direct_args_audio_mp3_m4a() {
        let p = probe();
        let base = DirectSpec { url: "u", referer: "r", ua: "ua", is_audio: true, mp3: false, range: None, probe: &p, out: "o.m4a" };
        let m4a = build_direct_args(&base);
        assert!(m4a.windows(2).any(|w| w[0] == "-vn" && w[1] == "-map") || m4a.contains(&"-vn".into()));
        assert!(m4a.windows(2).any(|w| w[0] == "-c:a" && w[1] == "copy"));
        assert!(m4a.windows(2).any(|w| w[0] == "-f" && w[1] == "mp4"));
        let mp3 = build_direct_args(&DirectSpec { mp3: true, out: "o.mp3", ..base });
        assert!(mp3.windows(2).any(|w| w[0] == "-c:a" && w[1] == "libmp3lame"));
        assert!(mp3.windows(2).any(|w| w[0] == "-q:a" && w[1] == "0"));
        assert!(mp3.windows(2).any(|w| w[0] == "-f" && w[1] == "mp3"));
        // источник не AAC, просится m4a — звук в AAC
        let mp3src = MediaProbe { duration: None, video_codec: None, audio_codec: Some("mp3".into()) };
        let conv = build_direct_args(&DirectSpec { probe: &mp3src, ..base });
        assert!(conv.windows(2).any(|w| w[0] == "-c:a" && w[1] == "aac"));
    }

    #[test]
    fn progress_fields_and_formatting() {
        assert_eq!(parse_progress_field("out_time=00:00:12.063411"), Some(ProgressField::OutTime(12.063411)));
        assert_eq!(parse_progress_field("out_time=-00:00:04.077711"), Some(ProgressField::OutTime(-4.077711)));
        assert_eq!(parse_progress_field("out_time=01:02:03.5"), Some(ProgressField::OutTime(3723.5)));
        assert_eq!(parse_progress_field("total_size=524336"), Some(ProgressField::TotalSize(524336)));
        assert_eq!(parse_progress_field("speed=3.4x"), Some(ProgressField::Speed(3.4)));
        assert_eq!(parse_progress_field("progress=end"), Some(ProgressField::End));
        assert_eq!(parse_progress_field("speed=N/A"), None);
        assert_eq!(parse_progress_field("out_time=N/A"), None);
        assert_eq!(parse_progress_field("frame=47"), None);
        assert_eq!(parse_progress_field("прогресс без знака равенства"), None);
        assert_eq!(format_clock(31.4), "00:31");
        assert_eq!(format_clock(3725.0), "1:02:05");
        assert_eq!(format_rate(12.5 * 1_048_576.0), "12.5MiB/s");
        assert_eq!(format_rate(500.0 * 1024.0), "500KiB/s");
    }

    #[test]
    fn target_duration_cases() {
        let p = probe();
        assert_eq!(target_duration(&p, None), Some(100.0));
        assert_eq!(target_duration(&p, Some((10.0, 40.0))), Some(30.0));
        assert_eq!(target_duration(&p, Some((90.0, 400.0))), Some(10.0)); // урезано по файлу
        assert_eq!(target_duration(&p, Some((150.0, 200.0))), Some(0.0));
        assert_eq!(target_duration(&MediaProbe::default(), None), None);
        assert_eq!(target_duration(&MediaProbe::default(), Some((0.0, 10.0))), None);
    }

    #[test]
    fn unsupported_url_gets_human_text() {
        let tail = "WARNING: [generic] Falling back on generic information extractor | ERROR: Unsupported URL: https://mentalist-hdrezka.net/238";
        let e = explain_ytdlp_failure(tail);
        assert!(e.contains("не поддерживается") && !e.contains("WARNING"));
        assert_eq!(explain_ytdlp_failure("ERROR: Video unavailable"), "ERROR: Video unavailable");
    }

    #[test]
    fn host_of_page_url() {
        assert_eq!(host_of("https://mentalist-hdrezka.net/238-subtitles/3-season/16-episode"), "mentalist-hdrezka.net");
        assert_eq!(host_of("http://127.0.0.1:8942/page?x=1"), "127.0.0.1");
        assert_eq!(host_of(""), "");
    }

    #[test]
    fn copy_policies() {
        for c in ["h264", "hevc", "vp9", "av1", "mpeg4", "vvc"] {
            assert!(copy_video(Some(c)), "{c}");
        }
        assert!(!copy_video(Some("mpeg2video")));
        assert!(!copy_video(None));
        assert!(copy_audio(Some("aac"), false));
        assert!(copy_audio(Some("opus"), false));
        assert!(copy_audio(Some("aac"), true));
        assert!(!copy_audio(Some("opus"), true));
        assert!(!copy_audio(Some("vorbis"), false));
        assert!(!copy_audio(None, false));
    }
}

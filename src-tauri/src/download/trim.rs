//! Точный рез фрагмента на пути yt-dlp (карточка duopulse-338, жалоба «фрагмент
//! с 7 до 50 секунд качает сначала и до 50»).
//!
//! Диагноз (пробники на живом YouTube, yt-dlp 2026.10): `--download-sections
//! *7-50` начинает закачку с опорного кадра/фрагмента ДО начала диапазона, а
//! таймлайн итога зависит от контейнера. mp4 (sidx-фрагменты) несёт прикат с
//! отрицательными метками и edit list — плеер стартует точно с 7-й секунды,
//! длительность 43 с. webm (opus + vp9/av1 фрагментами) остаётся в исходном
//! времени ролика: звук с 0-й секунды, картинка с опорного кадра (~5 с),
//! длительность по концу диапазона — те самые «сначала и до 50».
//! `--force-keyframes-at-cuts` yt-dlp ведёт внешним ffmpeg'ом прямо на
//! googlevideo (403) и пережимает весь кусок.
//!
//! Лечение — рез СКАЧАННОГО копией: `ffmpeg -ss <начало> -i файл -c copy
//! -avoid_negative_ts disabled`: прикат остаётся в файле с отрицательными
//! метками и прячется edit list'ом (кадр 0 = кадр начала диапазона — сверен
//! PSNR по живому ролику), webm при этом переезжает в mp4 без перекодировки.
//! mp3 без edit list (только звук) пережимается. Прямой путь (direct.rs) и так
//! точен: его `-ss` перед входом держит прикат с отрицательными метками.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// Расхождение длительности (с), при котором таймлайн считается совпавшим:
/// конец диапазона у HLS-сайтов лежит на границе сегмента, длительность
/// контейнера у части экстракторов округлена до секунды.
const TOL: f64 = 0.5;

/// Метка первого пакета ниже этой — прикат с отрицательным временем, так
/// бывает только у файла, чей ноль уже стоит на начале диапазона.
const PREROLL_PTS: f64 = -0.25;

/// Меньше этого сдвига резать нечего.
const MIN_TRIM: f64 = 0.05;

/// Откуда отсчитываются метки пакетов скачанного файла.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Origin {
    /// С начала ролика: перед началом диапазона — прикат до опорного кадра
    /// (а у webm и звук с нуля), файл длиннее диапазона.
    VideoStart,
    /// С начала диапазона: прикат уже спрятан edit list'ом — резать нечего.
    SectionStart,
    /// Длительность не совпала ни с одним вариантом — файл не трогаем.
    Unknown,
}

/// Разбор таймлайна скачанной секции: `first_pts` — метка первого пакета
/// выбранной дорожки, `duration` — длительность контейнера, `end_sec` — конец
/// диапазона по времени ролика (для «до конца» — длительность ролика из yt-dlp).
pub fn classify_origin(
    first_pts: Option<f64>,
    duration: Option<f64>,
    start: f64,
    end_sec: Option<f64>,
) -> Origin {
    if let (Some(d), Some(e)) = (duration, end_sec) {
        let to_video_end = (d - e).abs() <= TOL;
        let to_section_end = start > MIN_TRIM && (d - (e - start)).abs() <= TOL;
        match (to_video_end, to_section_end) {
            (true, false) => return Origin::VideoStart,
            (false, true) => return Origin::SectionStart,
            // оба в допуске (сдвиг короче двух допусков) — решает метка пакета
            (true, true) => {}
            (false, false) => return Origin::Unknown,
        }
    }
    // длительности нет — судим по первому пакету
    match first_pts {
        Some(p) if p < PREROLL_PTS => Origin::SectionStart,
        Some(_) => Origin::VideoStart,
        // нет ни длительности, ни пакетов — не трогаем
        None => Origin::Unknown,
    }
}

/// Во что перепаковываем рез.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Target {
    /// mp4: видео (+звук) копией; webm-секция переезжает сюда.
    Mp4,
    /// m4a: звук копией.
    M4a,
    /// mp3 не держит edit list — пережим.
    Mp3,
}

impl Target {
    fn ext(self) -> &'static str {
        match self {
            Target::Mp4 => "mp4",
            Target::M4a => "m4a",
            Target::Mp3 => "mp3",
        }
    }
}

/// Формат итога по режиму и расширению исходника.
pub fn target_for(audio: bool, src_ext: &str) -> Target {
    let ext = src_ext.trim_start_matches('.').to_ascii_lowercase();
    match (audio, ext.as_str()) {
        (false, _) => Target::Mp4,
        (true, "mp3") => Target::Mp3,
        (true, _) => Target::M4a,
    }
}

fn os(items: &[&str]) -> Vec<OsString> {
    items.iter().map(OsString::from).collect()
}

/// Аргументы ffmpeg точного реза: входной поиск уходит на опорный кадр ДО
/// точки, при `-c copy` ffmpeg сохраняет прикат с отрицательными метками
/// (проверено на profile-ffmpeg: кадр 0 совпал с кадром точки), edit list его
/// прячет. `len` — длина диапазона; «до конца» — None.
pub fn build_trim_args(
    input: &Path,
    out: &Path,
    trim: f64,
    len: Option<f64>,
    target: Target,
) -> Vec<OsString> {
    let mut a = os(&[
        "-y",
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-avoid_negative_ts",
        "disabled",
        "-ss",
        &format!("{trim:.3}"),
        "-i",
    ]);
    a.push(input.as_os_str().to_os_string());
    if let Some(l) = len {
        a.extend(os(&["-t", &format!("{l:.3}")]));
    }
    match target {
        Target::Mp4 => a.extend(os(&[
            "-map", "0:v:0", "-map", "0:a:0?", "-dn", "-c", "copy", "-f", "mp4",
        ])),
        Target::M4a => a.extend(os(&["-vn", "-map", "0:a:0", "-c:a", "copy", "-f", "mp4"])),
        Target::Mp3 => a.extend(os(&[
            "-vn", "-map", "0:a:0", "-c:a", "libmp3lame", "-q:a", "0", "-f", "mp3",
        ])),
    }
    a.push(out.as_os_str().to_os_string());
    a
}

/// Звук пережимом (копией не легло в mp4 — vorbis и прочие): m4a/aac.
fn build_aac_args(input: &Path, out: &Path, trim: f64, len: Option<f64>) -> Vec<OsString> {
    let mut a = os(&[
        "-y",
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        &format!("{trim:.3}"),
        "-i",
    ]);
    a.push(input.as_os_str().to_os_string());
    if let Some(l) = len {
        a.extend(os(&["-t", &format!("{l:.3}")]));
    }
    a.extend(os(&[
        "-vn", "-map", "0:a:0", "-c:a", "aac", "-b:a", "192k", "-f", "mp4",
    ]));
    a.push(out.as_os_str().to_os_string());
    a
}

fn run(bin: &Path, args: &[OsString]) -> Result<Vec<u8>, String> {
    let mut cmd = std::process::Command::new(bin);
    cmd.args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let out = cmd.output().map_err(|e| format!("запуск {}: {e}", bin.display()))?;
    if out.status.success() {
        return Ok(out.stdout);
    }
    Err(super::runner::decode_output_line(&out.stderr).trim().to_string())
}

struct Timeline {
    first_pts: Option<f64>,
    duration: Option<f64>,
}

/// Первый пакет дорожки (v:0 либо a:0) и длительность контейнера.
fn probe(ffprobe: &Path, file: &Path, audio: bool) -> Result<Timeline, String> {
    let mut a = os(&[
        "-v",
        "error",
        "-show_entries",
        "format=duration:stream=codec_type,start_time,duration",
        "-of",
        "json",
    ]);
    a.push(file.as_os_str().to_os_string());
    let json = run(ffprobe, &a)?;
    let v: serde_json::Value = serde_json::from_slice(&json).map_err(|e| format!("ffprobe json: {e}"))?;
    let num = |x: &serde_json::Value| x.as_str().and_then(|s| s.parse::<f64>().ok());
    let mut duration = num(&v["format"]["duration"]);
    if duration.is_none() {
        let mut end: Option<f64> = None;
        if let Some(ss) = v["streams"].as_array() {
            for s in ss {
                if let (Some(st), Some(d)) = (num(&s["start_time"]), num(&s["duration"])) {
                    end = Some(end.map_or(st + d, |m: f64| m.max(st + d)));
                }
            }
        }
        duration = end;
    }
    let pick = if audio { "a:0" } else { "v:0" };
    let mut b = os(&[
        "-v",
        "error",
        "-select_streams",
        pick,
        "-show_entries",
        "packet=pts_time",
        "-read_intervals",
        "%+#1",
        "-of",
        "csv=p=0",
    ]);
    b.push(file.as_os_str().to_os_string());
    let first_pts = run(ffprobe, &b).ok().and_then(|out| {
        String::from_utf8_lossy(&out)
            .lines()
            .next()
            .and_then(|l| l.trim().parse::<f64>().ok())
    });
    Ok(Timeline { first_pts, duration })
}

/// Подрезать скачанный фрагмент точно по диапазону. `range.1` = f64::MAX —
/// «до конца»; `total` — длительность ролика из yt-dlp (для диапазона без
/// конца служит концом при разборе таймлайна). Ok — итоговый путь (исходник
/// заменён mp4/m4a/mp3); Err — рез невозможен либо не нужен, файл остаётся
/// как скачался (с начала опорного кадра).
pub fn trim_fragment(
    bin: &Path,
    file: &Path,
    range: (f64, f64),
    total: Option<f64>,
    audio: bool,
) -> Result<PathBuf, String> {
    let ffmpeg = bin.join("ffmpeg.exe");
    let ffprobe = bin.join("ffprobe.exe");
    if !ffmpeg.is_file() || !ffprobe.is_file() {
        return Err("ffmpeg не готов".into());
    }
    let (start, end) = range;
    let open_ended = end >= 1.0e9;
    let end_sec = if open_ended { total } else { Some(end) };
    let tl = probe(&ffprobe, file, audio)?;
    if classify_origin(tl.first_pts, tl.duration, start, end_sec) != Origin::VideoStart {
        return Err("прикат уже спрятан либо таймлайн не распознан".into());
    }
    if start <= MIN_TRIM {
        return Err("резать нечего".into());
    }
    let len = if open_ended { None } else { Some(end - start) };
    let target = target_for(audio, file.extension().and_then(|e| e.to_str()).unwrap_or(""));
    let out = file.with_extension(target.ext());
    let tmp = file.with_extension(format!("dp338tmp.{}", target.ext()));
    let mut args = build_trim_args(file, &tmp, start, len, target);
    match run(&ffmpeg, &args) {
        Ok(_) => {}
        // кодек не ложится в mp4 копией — звук пережимаем
        Err(e) if target == Target::M4a => {
            let _ = std::fs::remove_file(&tmp);
            args = build_aac_args(file, &tmp, start, len);
            run(&ffmpeg, &args).map_err(|_| e)?;
        }
        Err(e) => return Err(e),
    }
    let written = std::fs::metadata(&tmp).map(|m| m.len() > 0).unwrap_or(false);
    if !written {
        let _ = std::fs::remove_file(&tmp);
        return Err("ffmpeg не дал файла".into());
    }
    std::fs::rename(&tmp, &out).map_err(|e| format!("замена {}: {e}", out.display()))?;
    if out != file {
        let _ = std::fs::remove_file(file);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    // таймлайны живого пробника (YouTube, *7-50): webm — с начала ролика,
    // mp4 — с начала диапазона
    #[test]
    fn classify_origin_webm_vs_mp4_sections() {
        assert_eq!(classify_origin(Some(5.318), Some(50.0), 7.0, Some(50.0)), Origin::VideoStart);
        assert_eq!(classify_origin(Some(-1.668), Some(43.0), 7.0, Some(50.0)), Origin::SectionStart);
        // звук webm-секции идёт с нуля: чуть отрицательная метка — не прикат
        assert_eq!(classify_origin(Some(-0.007), Some(50.0), 7.0, Some(50.0)), Origin::VideoStart);
    }

    #[test]
    fn classify_origin_open_ended_and_unknown() {
        // «до конца»: концом служит длительность ролика из yt-dlp
        assert_eq!(classify_origin(Some(5.318), Some(253.25), 7.0, Some(253.25)), Origin::VideoStart);
        assert_eq!(classify_origin(Some(-1.668), Some(246.25), 7.0, Some(253.25)), Origin::SectionStart);
        // без длительности ролика — судим по метке первого пакета
        assert_eq!(classify_origin(Some(-1.668), None, 7.0, None), Origin::SectionStart);
        assert_eq!(classify_origin(Some(5.318), None, 7.0, None), Origin::VideoStart);
        assert_eq!(classify_origin(None, None, 7.0, None), Origin::Unknown);
        // длительность не совпала ни с одним вариантом
        assert_eq!(classify_origin(Some(3.0), Some(120.0), 7.0, Some(50.0)), Origin::Unknown);
        // короткий сдвиг: оба варианта в допуске — решает метка пакета
        assert_eq!(classify_origin(Some(-0.5), Some(0.5), 1.0, Some(1.0)), Origin::SectionStart);
        assert_eq!(classify_origin(Some(0.0), Some(0.5), 1.0, Some(1.0)), Origin::VideoStart);
    }

    #[test]
    fn target_and_args() {
        assert_eq!(target_for(false, "webm"), Target::Mp4);
        assert_eq!(target_for(false, "mp4"), Target::Mp4);
        assert_eq!(target_for(true, "webm"), Target::M4a);
        assert_eq!(target_for(true, "m4a"), Target::M4a);
        assert_eq!(target_for(true, ".MP3"), Target::Mp3);
        let strings = |a: Vec<OsString>| a.iter().map(|s| s.to_string_lossy().into_owned()).collect::<Vec<_>>();
        let v = strings(build_trim_args(Path::new("in.webm"), Path::new("out.dp338tmp.mp4"), 7.0, Some(43.0), Target::Mp4));
        assert_eq!(&v[..9], ["-y", "-nostdin", "-hide_banner", "-loglevel", "error", "-avoid_negative_ts", "disabled", "-ss", "7.000"]);
        assert!(v.windows(2).any(|w| w[0] == "-i" && w[1] == "in.webm"));
        assert!(v.windows(2).any(|w| w[0] == "-t" && w[1] == "43.000"));
        assert!(v.windows(2).any(|w| w[0] == "-c" && w[1] == "copy"));
        assert_eq!(v.last().unwrap(), "out.dp338tmp.mp4");
        // «до конца» — без -t
        let open = strings(build_trim_args(Path::new("in.webm"), Path::new("out.mp4"), 7.0, None, Target::Mp4));
        assert!(!open.iter().any(|s| s == "-t"));
        // звук: копией в m4a; mp3 — пережим (edit list не держит)
        let m4a = strings(build_trim_args(Path::new("in.webm"), Path::new("out.m4a"), 7.0, None, Target::M4a));
        assert!(m4a.windows(2).any(|w| w[0] == "-c:a" && w[1] == "copy"));
        let mp3 = strings(build_trim_args(Path::new("in.mp3"), Path::new("out.mp3"), 7.0, None, Target::Mp3));
        assert!(mp3.windows(2).any(|w| w[0] == "-c:a" && w[1] == "libmp3lame"));
    }

    // --- настоящий ffmpeg/ffmpeg профиля ----------------------------------------------

    fn text(out: &[u8]) -> String {
        String::from_utf8_lossy(out).trim().to_string()
    }

    fn frame_md5(bin: &Path, args: &[OsString]) -> String {
        text(&run(bin, args).expect("кадр"))
    }

    /// Секция «с начала ролика» (звук с нуля, картинка с опорного кадра — как
    /// webm-итог yt-dlp) режется точно; секция с edit list'ом не трогается.
    #[test]
    fn trims_real_section_with_preroll() {
        let bin = crate::download::tools::bin_dir(&crate::proxy::profile_dir());
        if !bin.join("ffmpeg.exe").is_file() || !bin.join("ffprobe.exe").is_file() {
            eprintln!("пропущено: ffmpeg профиля не готов");
            return;
        }
        let ff = bin.join("ffmpeg.exe");
        let dir = std::env::temp_dir().join(format!("duopulse-338-trim-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // 50 с, опорный кадр каждые 5 с; видео на 5 с позже звука
        let src = dir.join("кусок (0m07s-0m50s).mp4");
        let mut make = os(&[
            "-y", "-v", "error", "-itsoffset", "5", "-f", "lavfi", "-i",
            "testsrc=duration=45:size=160x120:rate=10", "-f", "lavfi", "-i",
            "sine=frequency=440:duration=50", "-c:v", "libx264", "-g", "50",
            "-pix_fmt", "yuv420p", "-c:a", "aac", "-t", "50",
        ]);
        make.push(src.as_os_str().to_os_string());
        run(&ff, &make).expect("сборка исходника");

        // эталон — нетронутая копия: исходник заменяется резом на месте
        let orig = dir.join("orig.mp4");
        std::fs::copy(&src, &orig).unwrap();
        let out = trim_fragment(&bin, &src, (7.0, 50.0), None, false).expect("точный рез");
        assert_eq!(out, src, "mp4 заменяется на месте");
        assert!(!dir.join("кусок (0m07s-0m50s).dp338tmp.mp4").exists(), "временный файл убран");
        let tl = probe(&bin.join("ffprobe.exe"), &out, false).unwrap();
        assert!((tl.duration.unwrap() - 43.0).abs() < 0.2, "длительность {:?} != 43 с", tl.duration);
        assert!(tl.first_pts.unwrap() < -1.5, "прикат с отрицательной меткой: {:?}", tl.first_pts);
        // кадр 0 реза = кадр на 7-й секунде исходника, а не первый кадр (5 с)
        let at = |seek: &str, file: &Path| {
            let mut a = os(&["-v", "error", "-ss", seek, "-i"]);
            a.push(file.as_os_str().to_os_string());
            a.extend(os(&["-frames:v", "1", "-f", "md5", "-"]));
            frame_md5(&ff, &a)
        };
        let mut first = os(&["-v", "error", "-i"]);
        first.push(out.as_os_str().to_os_string());
        first.extend(os(&["-frames:v", "1", "-f", "md5", "-"]));
        let got = frame_md5(&ff, &first);
        assert_eq!(got, at("7", &orig), "первый кадр реза — кадр начала диапазона");
        assert_ne!(got, at("5", &orig), "первый кадр реза — не опорный кадр приката");

        // секция, чей ноль уже на начале диапазона (edit list), остаётся как есть
        let done = dir.join("ready.mp4");
        let mut cut = os(&["-y", "-v", "error", "-ss", "7", "-i"]);
        cut.push(src.as_os_str().to_os_string());
        cut.extend(os(&["-t", "30", "-map", "0:v:0", "-map", "0:a:0", "-c", "copy"]));
        cut.push(done.as_os_str().to_os_string());
        run(&ff, &cut).expect("секция с edit list");
        let before = std::fs::metadata(&done).unwrap().len();
        assert!(trim_fragment(&bin, &done, (7.0, 37.0), None, false).is_err());
        assert_eq!(std::fs::metadata(&done).unwrap().len(), before, "файл не переписан");

        // «до конца»: концом служит длительность ролика из yt-dlp
        let tail = dir.join("хвост.webm");
        std::fs::copy(&orig, &tail).unwrap();
        let out = trim_fragment(&bin, &tail, (7.0, f64::MAX), Some(50.0), false).expect("точный рез до конца");
        assert_eq!(out.extension().unwrap(), "mp4", "webm переезжает в mp4");
        assert!(!tail.exists(), "исходник заменён");
        let tl = probe(&bin.join("ffprobe.exe"), &out, false).unwrap();
        assert!((tl.duration.unwrap() - 43.0).abs() < 0.2, "длительность {:?} != 43 с", tl.duration);

        // только звук: копией в m4a
        let aud = dir.join("звук.webm");
        std::fs::copy(&orig, &aud).unwrap();
        let out = trim_fragment(&bin, &aud, (7.0, 50.0), None, true).expect("рез звука");
        assert_eq!(out.extension().unwrap(), "m4a");
        let tl = probe(&bin.join("ffprobe.exe"), &out, true).unwrap();
        assert!((tl.duration.unwrap() - 43.0).abs() < 0.2, "длительность звука {:?}", tl.duration);

        let _ = std::fs::remove_dir_all(&dir);
    }
}

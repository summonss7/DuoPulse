//! Звук локального видео (duopulse-304, жалоба «видео открывается браузером —
//! а звука нет»): движок WebView2/WebView декодирует AAC/MP3/Opus/FLAC, но
//! НЕ AC-3/E-AC-3/DTS/TrueHD — типичные «киношные» дорожки. Такой файл
//! открывается честной картинкой, а звук тихо отсутствует (e2e-проба
//! duopulse-304: mkv/AC-3 — MediaStream «no audio track», кадры идут).
//!
//! Лечим тем же ffmpeg, что уже в проекте (загрузки, profile/dl/bin):
//! файл, открытый браузером (argv/ассоциация/«Открыть видео…»/дроп),
//! пробуем ffprobe; дорожка в списке неподдержанных кодеков — конвертируем
//! ЗВУК в AAC (видео копией, без перекодирования: минуты звука — секунды),
//! вкладка перезагружается на починенную копию в кэше профиля. Статус —
//! плашка поверх видео: document-событие duopulse-audio-fix, eval прямо
//! во вкладку (паттерн bridge::eval_all_tabs_event); принимает content-модуль
//! video-sound. Файл без звуковой дорожки вовсе и файлы с поддержанным кодеком
//! не трогаем (без ложных плашек).

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager, Url};

/// Кодеки звука, которые движок не декодирует (картинка играет, звука нет).
/// Список «плохих», а не «хороших»: неизвестный кодек не гоняем в конвертацию
/// зря — чиним по факту жалобы класса AC-3/DTS.
pub const UNSUPPORTED_AUDIO_CODECS: &[&str] = &["ac3", "eac3", "dts", "truehd", "mlp", "aac_latm"];

/// Фаза события duopulse-audio-fix в вкладку.
#[derive(Clone, Copy, PartialEq)]
enum Phase {
    /// качаем ffmpeg (первый запуск, ~95 МБ, один раз — как загрузки)
    Tools,
    /// конвертируем дорожку
    Converting,
    /// готово (вкладку перезагрузит Core)
    Done,
    /// не вышло — плашка с причиной
    Failed,
}

impl Phase {
    fn as_str(self) -> &'static str {
        match self {
            Phase::Tools => "tools",
            Phase::Converting => "converting",
            Phase::Done => "done",
            Phase::Failed => "failed",
        }
    }
}

/// Событие в вкладку: {phase, name, codec?, error?} (JSON в
/// duopulse-audio-fix; принимает content/duopulse-video-sound.ts).
fn eval_tab_event(app: &AppHandle, tab_id: &str, phase: Phase, name: &str, extra: &str) {
    let mut detail = format!(
        "{{\"phase\":\"{}\",\"name\":{}",
        phase.as_str(),
        serde_json::to_string(name).unwrap_or_else(|_| "\"\"".into())
    );
    match phase {
        Phase::Converting => detail.push_str(&format!(",\"codec\":{extra}")),
        Phase::Failed => detail.push_str(&format!(",\"error\":{extra}")),
        _ => {}
    }
    detail.push('}');
    let js = format!("document.dispatchEvent(new CustomEvent('duopulse-audio-fix',{{detail:{detail}}}))");
    if let Some(wv) = app.get_webview(tab_id) {
        let _ = wv.eval(&js);
    }
}

/// Расширения видео, которые браузер открывает (SHELL_OPEN_EXTENSIONS в
/// main.rs): только для них пробуем починку звука.
const VIDEO_EXTS: &[&str] = &["mp4", "m4v", "mkv", "webm"];

/// Вкладка открыла file://-адрес (spawn_tab — единая точка всех открытий:
/// argv/ассоциация, «Открыть видео…», дроп, второй экземпляр). Видео с
/// потенциально чинимым звуком уводим в фон: пробник+конвертация не стоят
/// на пути показа — картинка видна сразу, звук подъедет.
pub fn note_opened(app: &AppHandle, tab_id: &str, url: &Url, popup: bool) {
    if popup || url.scheme() != "file" {
        return;
    }
    let ext = url
        .path()
        .rsplit('.')
        .next()
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !VIDEO_EXTS.contains(&ext.as_str()) {
        return;
    }
    let Ok(path) = url.to_file_path() else {
        return;
    };
    if !path.is_file() {
        return;
    }
    let app = app.clone();
    let tab_id = tab_id.to_string();
    std::thread::spawn(move || {
        if let Err(e) = fix_sound(&app, &tab_id, &path) {
            eprintln!("[video-sound] {}: {e}", path.display());
        }
    });
}

/// Конвертации сериализуем (одна за раз): два фильма параллельно — только
/// шум дисками; пробник дешёвый, живёт до захвата лока.
static CONVERT_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn fix_sound(app: &AppHandle, tab_id: &str, path: &Path) -> Result<(), String> {
    let profile = crate::proxy::profile_dir();
    let bin = crate::download::tools::bin_dir(&profile);
    // Инструментов нет (свежий профиль) — качаем, как это делают загрузки:
    // плашка «tools» объясняет паузу; не вышло — честная ошибка на плашке.
    if !bin.join("ffprobe.exe").is_file() || !bin.join("ffmpeg.exe").is_file() {
        eval_tab_event(app, tab_id, Phase::Tools, &file_name(path), "");
        let mut no_progress = |_: u64, _: u64| {};
        crate::download::tools::ensure_ffmpeg(&profile, &mut no_progress)
            .map_err(|e| eval_failed(app, tab_id, path, e))?;
    }
    let codecs = probe_audio_codecs(&bin, path).map_err(|e| eval_failed(app, tab_id, path, e))?;
    let Some(codec) = sound_needs_fix(&codecs) else {
        return Ok(()); // без дорожки вовсе или кодек поддержан — не трогаем
    };
    let out = fixed_cache_path(&profile, path);
    let name = file_name(path);
    let codec_json = serde_json::to_string(&codec).unwrap_or_default();
    if out.is_file() {
        // починенная копия с прошлого открытия — без конвертации, сразу замена
        eval_tab_event(app, tab_id, Phase::Done, &name, "");
        navigate_to(app, tab_id, &out)?;
        return Ok(());
    }
    let _guard = CONVERT_LOCK.lock().expect("video-sound: лок не отравлен");
    if out.is_file() {
        // пока ждали лока, другой поток уже конвертировал этот же файл
        eval_tab_event(app, tab_id, Phase::Done, &name, "");
        navigate_to(app, tab_id, &out)?;
        return Ok(());
    }
    eval_tab_event(app, tab_id, Phase::Converting, &name, &codec_json);
    convert_audio(&bin, path, &out).map_err(|e| eval_failed(app, tab_id, path, e))?;
    eval_tab_event(app, tab_id, Phase::Done, &name, "");
    prune_cache(out.parent().expect("родитель кэша"), 4);
    navigate_to(app, tab_id, &out)
}

/// Ошибка конвертации/инструментов — плашка Failed (файл играет без звука,
/// пользователь обязан видеть причину, а не тишину).
fn eval_failed(app: &AppHandle, tab_id: &str, path: &Path, e: String) -> String {
    let n = e.chars().count();
    let mut shown: String = e.chars().skip(n.saturating_sub(300)).collect();
    shown = shown.replace(['\r', '\n'], " ");
    eval_tab_event(app, tab_id, Phase::Failed, &file_name(path), &serde_json::to_string(&shown).unwrap_or_default());
    e
}

/// Первая звуковая дорожка из списка ffprobe, которую движок не декодирует.
pub fn sound_needs_fix(codecs: &[String]) -> Option<String> {
    codecs
        .iter()
        .find(|c| UNSUPPORTED_AUDIO_CODECS.contains(&c.to_ascii_lowercase().as_str()))
        .cloned()
}

/// Кодеки звуковых потоков файла (ffprobe, по строке на поток; ошибка
/// исполнения — Err: пробник не отвечает — честная неудача, не «пусто»).
fn probe_audio_codecs(bin: &Path, file: &Path) -> Result<Vec<String>, String> {
    let out = std::process::Command::new(bin.join("ffprobe.exe"))
        .arg("-v").arg("error")
        .arg("-select_streams").arg("a")
        .arg("-show_entries").arg("stream=codec_name")
        .arg("-of").arg("csv=p=0")
        .arg(file)
        .output()
        .map_err(|e| format!("запуск ffprobe: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(format!("ffprobe: {err}"));
    }
    Ok(String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect())
}

/// Конвертация ЗВУКА (видео — копией, без перекодирования): все аудио-дорожки
/// файла в AAC (двуязычные.mkv не теряют дорожку выбора), контейнер mp4.
/// Субтитры контейнера не переносим (srt/ass в mp4 не живут, а обвал конвертации
/// из-за экзотической дорожки субтитров дороже: дуо-перевод DuoPulse поверх
/// файла работает и так). Пишем в .part → атомарное имя (паттерн tools.rs).
fn convert_audio(bin: &Path, src: &Path, out: &Path) -> Result<(), String> {
    if let Some(dir) = out.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("создать {}: {e}", dir.display()))?;
    }
    let part = out.with_extension("part");
    let status = std::process::Command::new(bin.join("ffmpeg.exe"))
        .arg("-y").arg("-hide_banner").arg("-loglevel").arg("error")
        .arg("-i").arg(src)
        .arg("-map").arg("0:v:0").arg("-map").arg("0:a")
        .arg("-c:v").arg("copy")
        .arg("-c:a").arg("aac").arg("-b:a").arg("256k")
        .arg("-movflags").arg("+faststart")
        .arg("-f").arg("mp4")
        .arg(&part)
        .output()
        .map_err(|e| format!("запуск ffmpeg: {e}"))?;
    if !status.status.success() {
        let err = String::from_utf8_lossy(&status.stderr).trim().to_string();
        let n = err.chars().count();
        let tail: String = err.chars().skip(n.saturating_sub(400)).collect();
        return Err(format!("ffmpeg: {tail}"));
    }
    std::fs::rename(&part, out).map_err(|e| format!("переименовать в {}: {e}", out.display()))
}

/// Каталог кэша починенных копий: profile/video-audiofix.
fn cache_dir(profile: &Path) -> PathBuf {
    profile.join("video-audiofix")
}

/// Имя кэш-копии: <fnv-16hex>-<имя файла>.mp4 — источник (путь+размер+mtime)
/// даёт стабильный ключ, повторное открытие не конвертирует заново.
pub fn fixed_cache_path(profile: &Path, src: &Path) -> PathBuf {
    let meta_size = std::fs::metadata(src).map(|m| m.len().to_string()).unwrap_or_default();
    let meta_mtime = std::fs::metadata(src)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs().to_string())
        .unwrap_or_default();
    let mut hasher = Fnv1a::default();
    hasher.update(src.to_string_lossy().as_bytes());
    hasher.update(b"|");
    hasher.update(meta_size.as_bytes());
    hasher.update(b"|");
    hasher.update(meta_mtime.as_bytes());
    let hex = format!("{:016x}", hasher.finalize());
    cache_dir(profile).join(format!("{hex}-{}.mp4", safe_file_name(&file_name(src))))
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Имя файла без символов, запрещённых Windows, и без затяжных хвостов
/// (в имени уже есть 16-ричный ключ — коллизии усечения не страшны).
fn safe_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*').then_some('_').unwrap_or(c))
        .collect();
    let stem = cleaned.strip_suffix(".mp4").or_else(|| cleaned.strip_suffix(".mkv")).unwrap_or(&cleaned);
    let cut: String = stem.chars().take(60).collect();
    if cut.is_empty() { "video".into() } else { cut }
}

/// Хвост-обрезка списка для хранения: свежие копии остаются, старейшие
/// уходят (чистая функция — тест без файловой системы).
pub fn prune_list(entries: &[(PathBuf, u64)], keep: usize) -> Vec<PathBuf> {
    let mut sorted: Vec<(PathBuf, u64)> = entries.to_vec();
    sorted.sort_by_key(|(_, mtime)| *mtime);
    sorted.reverse(); // свежие впереди
    sorted.into_iter().skip(keep).map(|(p, _)| p).collect()
}

/// Чистка кэша: держим последние `keep` копий (mtime-порядок), старейшие сносим.
fn prune_cache(dir: &Path, keep: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let list: Vec<(PathBuf, u64)> = entries
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("mp4")))
        .filter_map(|p| {
            let mtime = std::fs::metadata(&p)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            Some((p, mtime))
        })
        .collect();
    for old in prune_list(&list, keep) {
        let _ = std::fs::remove_file(old);
    }
}

/// Перезагрузить вкладку на починенную копию: webview создаётся фоновой
/// задачей (ленивые вкладки) — короткие ретраи; закрытая вкладка — тихий
/// отказ (событие done уже сказано, пользователь увидит звук при повторном
/// открытии из кэша).
fn navigate_to(app: &AppHandle, tab_id: &str, out: &Path) -> Result<(), String> {
    let Ok(url) = Url::from_file_path(out.canonicalize().unwrap_or_else(|_| out.to_path_buf())) else {
        return Err("URL починенной копии".into());
    };
    for _ in 0..10 {
        if let Some(wv) = app.get_webview(tab_id) {
            if let Err(e) = wv.navigate(url.clone()) {
                eprintln!("[video-sound] перезагрузка вкладки {tab_id}: {e}");
            }
            return Ok(());
        }
        std::thread::sleep(std::time::Duration::from_millis(400));
    }
    Ok(())
}

/// FNV-1a 64-бит: детерминированный хеш и между запусками, и между версиями
/// компилятора (std-хеши этой гарантии не дают — кэш-имена обязаны жить).
#[derive(Default)]
struct Fnv1a(u64);

impl Fnv1a {
    fn update(&mut self, bytes: &[u8]) {
        self.0 ^= 0xcbf29ce484222325;
        for &b in bytes {
            self.0 = (self.0 ^ b as u64).wrapping_mul(0x100000001b3);
        }
    }
    fn finalize(self) -> u64 {
        self.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn needs_fix_only_for_undecodable_codecs() {
        assert_eq!(sound_needs_fix(&[]), None, "файл без звука — не чиним");
        assert_eq!(
            sound_needs_fix(&["aac".into()]),
            None,
            "AAC движок декодирует"
        );
        assert_eq!(sound_needs_fix(&["flac".into(), "opus".into()]), None);
        assert_eq!(sound_needs_fix(&["ac3".into()]), Some("ac3".into()));
        assert_eq!(
            sound_needs_fix(&["aac".into(), "eac3".into()]),
            Some("eac3".into()),
            "первая плохая дорожка из списка"
        );
        assert_eq!(
            sound_needs_fix(&["DTS".into()]),
            Some("DTS".into()),
            "регистр не важен"
        );
    }

    #[test]
    fn cache_name_stable_and_sanitized() {
        let profile = Path::new("C:/Users/x/AppData/Roaming/DuoPulse/profile");
        let a = fixed_cache_path(profile, Path::new("D:/Фильмы/Матрица (1999).mkv"));
        let b = fixed_cache_path(profile, Path::new("D:/Фильмы/Матрица (1999).mkv"));
        assert_eq!(a, b, "тот же источник — то же имя кэша");
        let text = a.to_string_lossy().replace('\\', "/");
        assert!(
            text.starts_with("C:/Users/x/AppData/Roaming/DuoPulse/profile/video-audiofix/"),
            "кэш в профиле: {text}"
        );
        let name = a.file_name().unwrap().to_string_lossy().into_owned();
        assert!(name.ends_with(".mp4"), "контейнер копии — mp4");
        assert!(name.contains("Матрица"), "имя файла читается в кэш-имени");
        // другой источник — другое имя
        let c = fixed_cache_path(profile, Path::new("D:/Фильмы/Другой.mp4"));
        assert_ne!(a, c);
    }

    #[test]
    fn prune_keeps_newest() {
        let entries = vec![
            (PathBuf::from("old1.mp4"), 100u64),
            (PathBuf::from("newest.mp4"), 300),
            (PathBuf::from("old2.mp4"), 50),
            (PathBuf::from("mid.mp4"), 200),
            (PathBuf::from("note.txt"), 400), // не кэш — сюда не попадает
        ];
        // вызов через prune_list напрямую: 400 не mp4, фильтруется в prune_cache
        let list: Vec<(PathBuf, u64)> = entries.iter().take(4).cloned().collect();
        let drop = prune_list(&list, 2);
        assert_eq!(drop, vec![PathBuf::from("old1.mp4"), PathBuf::from("old2.mp4")]);
    }

    #[test]
    fn safe_name_folds_to_placeholder_and_limits_length() {
        assert_eq!(safe_file_name(""), "video");
        assert_eq!(safe_file_name("a<b>c.mkv"), "a_b_c");
        let long = "x".repeat(200) + ".mkv";
        assert_eq!(safe_file_name(&long).chars().count(), 60);
    }

    #[test]
    fn fnv_matches_reference_vectors() {
        let mut h = Fnv1a::default();
        h.update(b"a");
        assert_eq!(h.finalize(), 0xaf63dc4c8601ec8c);
        let mut h = Fnv1a::default();
        h.update(b"foobar");
        assert_eq!(h.finalize(), 0x85944171f73967e8);
    }
}

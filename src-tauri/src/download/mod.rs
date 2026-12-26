//! Загрузка видео/аудио/субтитров (карточка duopulse-118): кнопка «⬇» в хроме
//! открывает панель — что скачать с текущей страницы: видео (качество), только
//! музыку (m4a/mp3), субтитры выбранным языком; видео/музыку можно кусками —
//! диапазон «с … по …» (--download-sections yt-dlp).
//!
//! Движок — yt-dlp (+ffmpeg), докачивается по требованию в profile/dl/bin
//! (tools.rs, паттерн движка ASR). Субтитры идут БЕЗ yt-dlp: проверенным путём
//! контент-адаптера YouTube (PO-токен плеера, тот же, что у показа плашки) —
//! Core эвалит в активную вкладку duopulse-download-subs, content загружает
//! дорожку (loadTracks, набор показа не трогается) и отвечает WebMessage'ом
//! «download-subs»; Core собирает .srt (subtitles::srt::write_srt) в каталог
//! загрузок.
//!
//! Задания живут в DownloadService (manage в main.rs): поток задания читает
//! stdout yt-dlp (прогресс — шаблоном dl:@…@…@…), события download:progress /
//! download:finished идут в UI контрактом; отмена убивает процесс.

pub mod cookies;
pub mod direct;
pub mod filedl;
pub mod integrity;
pub mod runner;
pub mod tools;
pub mod trim;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use tauri::Manager;

use crate::bridge::{self, BridgeEvent};
use runner::{MediaMode, RunSpec};

// --- типы контракта -----------------------------------------------------------

/// download.begin: что и как скачать с активной/указанной страницы.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DownloadBeginParams {
    /// video | audio | subs.
    pub mode: String,
    /// URL страницы/видео (для video/audio; субтитры берутся активной вкладки).
    #[serde(default)]
    pub url: String,
    /// id дорожки из списка адаптера (subs): «yt:en», «yt:en+ru», «ru».
    #[serde(default)]
    pub track_id: String,
    /// best | 1080 | 720 | 480 | 360 (video).
    #[serde(default)]
    pub quality: String,
    /// Формат аудио: mp3 (конвертация, нужен ffmpeg) либо m4a без перекодировки.
    #[serde(default)]
    pub audio_mp3: bool,
    /// Субтитры без тайм-кодов (subs): чистый текст репликами, файл .txt.
    #[serde(default)]
    pub subs_plain: bool,
    /// Вшить субтитры в видео (duopulse-289, mode=video): строки ТЕКУЩЕГО
    /// набора плашки (оригинал + перевод, как видит их живая вкладка)
    /// рендерятся в стилизованный .ass и перекодируются в кадр ffmpeg'ом —
    /// итог один .mp4 «<имя> (с субтитрами)», промежуточный сносится.
    #[serde(default)]
    pub hardsub: bool,
    /// Диапазон куска, сек (video/audio): начало.
    pub range_start_sec: Option<f64>,
    /// Конец диапазона (None до конца видео).
    pub range_end_sec: Option<f64>,
    /// Каталог назначения (None — настройка «Загрузки», иначе системный Downloads).
    pub dir: Option<String>,
}

#[derive(Debug, Clone, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DownloadBeginResult {
    pub job_id: u64,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DownloadCancelParams {
    pub job_id: u64,
}

/// Одно задание в download.status (панель показывает живые и последние).
#[derive(Debug, Clone, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DownloadJobInfo {
    pub job_id: u64,
    /// video | audio | subs.
    pub mode: String,
    /// prepare | tools | download | convert | subs | hardsub | done | error | canceled.
    pub phase: String,
    /// 0–100 (фазы без процентов — 0).
    pub percent: f64,
    pub speed: String,
    pub eta: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub out_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DownloadStatusResult {
    /// yt-dlp.exe на месте (иначе докачается при первом video/audio).
    pub ytdlp_ready: bool,
    /// deno.exe на месте (JS-runtime экстрактора YouTube).
    pub deno_ready: bool,
    /// ffmpeg.exe на месте (нужен качеству >360p, mp3, диапазонам).
    pub ffmpeg_ready: bool,
    /// Эффективный каталог загрузок (настройка либо системный Downloads).
    pub default_dir: String,
    /// Живые и последние задания (свежие первыми).
    pub jobs: Vec<DownloadJobInfo>,
}

/// download:progress — живой прогресс задания.
#[derive(Debug, Clone, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub job_id: u64,
    /// tools | download | convert | subs | hardsub.
    pub phase: String,
    pub percent: f64,
    pub speed: String,
    pub eta: String,
}

pub struct DownloadProgressEvent;

impl BridgeEvent for DownloadProgressEvent {
    const NAME: &'static str = "download:progress";
    type Payload = DownloadProgress;
}

/// download:finished — задание завершилось (успех/отмена/ошибка).
#[derive(Debug, Clone, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DownloadFinished {
    pub job_id: u64,
    /// video | audio | subs.
    pub mode: String,
    pub ok: bool,
    pub canceled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub struct DownloadFinishedEvent;

impl BridgeEvent for DownloadFinishedEvent {
    const NAME: &'static str = "download:finished";
    type Payload = DownloadFinished;
}

// --- сервис заданий -----------------------------------------------------------

/// Живое задание: состояние для status + управление (убить процесс / доставить
/// ответ субтитров).
struct JobState {
    info: DownloadJobInfo,
    /// Процесс yt-dlp (reader-поток дочитывает до EOF и wait'ит; отмена убивает).
    child: Option<Arc<Mutex<Option<std::process::Child>>>>,
    /// Канал ответа content-слоя (subs).
    subs_tx: Option<mpsc::Sender<serde_json::Value>>,
}

#[derive(Default)]
pub struct DownloadService {
    jobs: Mutex<HashMap<u64, JobState>>,
    next_id: AtomicU64,
}

impl DownloadService {
    fn insert(&self, id: u64, mode: &str) -> DownloadJobInfo {
        let info = DownloadJobInfo {
            job_id: id,
            mode: mode.to_string(),
            phase: "prepare".into(),
            percent: 0.0,
            speed: String::new(),
            eta: String::new(),
            out_path: None,
            error: None,
        };
        let mut jobs = self.jobs.lock().expect("download: лок не отравлен");
        jobs.insert(id, JobState { info: info.clone(), child: None, subs_tx: None });
        // статус держит последние 12 заданий — панель показывает свежие
        if jobs.len() > 12 {
            let mut ids: Vec<u64> = jobs.keys().copied().collect();
            ids.sort_unstable();
            for id in ids.iter().take(jobs.len() - 12) {
                jobs.remove(id);
            }
        }
        info
    }

    /// Применить патч и вернуть свежий снапшот задания.
    fn update(&self, id: u64, patch: impl FnOnce(&mut DownloadJobInfo)) -> Option<DownloadJobInfo> {
        let mut jobs = self.jobs.lock().expect("download: лок не отравлен");
        jobs.get_mut(&id).map(|j| {
            patch(&mut j.info);
            j.info.clone()
        })
    }

    fn take_child_handle(&self, id: u64) -> Option<Arc<Mutex<Option<std::process::Child>>>> {
        self.jobs
            .lock()
            .expect("download: лок не отравлен")
            .get_mut(&id)
            .and_then(|j| j.child.clone())
    }

    fn set_child_handle(&self, id: u64, child: Arc<Mutex<Option<std::process::Child>>>) {
        if let Some(j) = self.jobs.lock().expect("download: лок не отравлен").get_mut(&id) {
            j.child = Some(child);
        }
    }

    fn set_subs_sender(&self, id: u64, tx: mpsc::Sender<serde_json::Value>) {
        if let Some(j) = self.jobs.lock().expect("download: лок не отравлен").get_mut(&id) {
            j.subs_tx = Some(tx);
        }
    }

    /// Ответ content-слоя на duopulse-download-subs (main.rs): заданию в канал.
    pub fn deliver_subs_reply(&self, req_id: u64, value: serde_json::Value) -> bool {
        let tx = self
            .jobs
            .lock()
            .expect("download: лок не отравлен")
            .get(&req_id)
            .and_then(|j| j.subs_tx.clone());
        match tx {
            Some(tx) => tx.send(value).is_ok(),
            None => false,
        }
    }

    fn is_canceled(&self, id: u64) -> bool {
        self.jobs
            .lock()
            .expect("download: лок не отравлен")
            .get(&id)
            .map(|j| j.info.phase == "canceled")
            .unwrap_or(false)
    }

    fn snapshot(&self) -> Vec<DownloadJobInfo> {
        let jobs = self.jobs.lock().expect("download: лок не отравлен");
        let mut list: Vec<DownloadJobInfo> = jobs.values().map(|j| j.info.clone()).collect();
        list.sort_by(|a, b| b.job_id.cmp(&a.job_id));
        list
    }
}

fn emit_progress(app: &tauri::AppHandle, p: DownloadProgress) {
    let _ = bridge::emit::<DownloadProgressEvent>(app, &p);
}

fn emit_finished(app: &tauri::AppHandle, f: DownloadFinished) {
    let _ = bridge::emit::<DownloadFinishedEvent>(app, &f);
}

/// Прокси для yt-dlp: сознательно БЕЗ локального SOCKS5-роутера приложения
/// (замер карточки duopulse-118: анонимный yt-dlp через роутер — в любом его
/// режиме — стабильно ловит «Sign in to confirm you're not a bot»/403, напрямую
/// тот же URL качается; urllib-SOCKS-клиент yt-dlp для YouTube заметно «ботнее»
/// браузерного). Сайтам, доступным только через прокси/VPN, — отдельная карточка.
fn router_port(_app: &tauri::AppHandle) -> Option<u16> {
    None
}

/// Эффективный каталог загрузок: параметр → настройка → системный Downloads →
/// профиль (создаётся при необходимости).
pub fn resolve_dir(param: Option<&str>) -> Result<std::path::PathBuf, String> {
    let profile = crate::proxy::profile_dir();
    let configured = crate::settings::load_downloads(&profile).dir;
    let dir = match param.filter(|s| !s.trim().is_empty()) {
        Some(p) => std::path::PathBuf::from(p),
        None => match configured.filter(|s| !s.trim().is_empty()) {
            Some(p) => std::path::PathBuf::from(p),
            None => std::env::var_os("USERPROFILE")
                .map(|p| std::path::PathBuf::from(p).join("Downloads"))
                .filter(|p| p.is_dir())
                .unwrap_or_else(|| profile.join("downloads")),
        },
    };
    std::fs::create_dir_all(&dir).map_err(|e| format!("каталог загрузок {}: {e}", dir.display()))?;
    Ok(dir)
}

/// Имя файла без запрещённых Windows символов, ≤120 символов, без точек в хвосте.
pub fn sanitize_filename(name: &str) -> String {
    let mapped: String = name
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if (c as u32) < 0x20 => '_',
            c => c,
        })
        .take(120)
        .collect();
    let trimmed = mapped.trim().trim_end_matches('.');
    if trimmed.is_empty() {
        "субтитры".into()
    } else {
        trimmed.to_string()
    }
}

/// Свободное имя файла: «база» занята — «база (2)», «база (3)»…
fn free_path(dir: &std::path::Path, stem: &str, ext: &str) -> std::path::PathBuf {
    let first = dir.join(format!("{stem}.{ext}"));
    if !first.exists() {
        return first;
    }
    for n in 2..1000 {
        let p = dir.join(format!("{stem} ({n}).{ext}"));
        if !p.exists() {
            return p;
        }
    }
    first
}

// --- команды -------------------------------------------------------------------

/// Эвал JS в активную вкладку — строго на главном потоке (eval из async-пула
/// тихо не исполняется, e2e 3.6). Общий путь duopulse-download-subs (subs и
/// hardsub duopulse-289): ответ придёт WebMessage'ом «download-subs» (main.rs
/// → deliver_subs_reply).
fn eval_in_active_tab(
    app: &tauri::AppHandle,
    manager: &crate::tabs::TabManager,
    js: &str,
) -> Result<(), String> {
    match manager.active_webview(app) {
        None if manager.active_is_lazy() => Err("вкладка спит — разбудите её и повторите".into()),
        None => Err("активной вкладки нет".into()),
        Some(wv) => {
            let js = js.to_string();
            let (ok_tx, ok_rx) = mpsc::channel::<Result<(), String>>();
            app.run_on_main_thread(move || {
                let _ = ok_tx.send(wv.eval(&js).map_err(|e| format!("eval: {e}")));
            })
            .map_err(|e| format!("планирование на главном потоке: {e}"))?;
            ok_rx.recv().map_err(|e| format!("eval-канал: {e}"))?
        }
    }
}

/// download.begin: запустить задание (video/audio — yt-dlp, subs — контент-адаптер
/// активной вкладки). Синхронно регистрирует задание и диспатчит запрос
/// субтитров (eval — строго главный поток, паттерн subtitles.load_file);
/// работу делает поток задания, прогресс — событиями download:*.
#[tauri::command]
pub async fn download_begin(
    app: tauri::AppHandle,
    manager: tauri::State<'_, crate::tabs::TabManager>,
    params: DownloadBeginParams,
) -> Result<DownloadBeginResult, String> {
    let service = app.state::<DownloadService>();
    let mode = params.mode.clone();
    if !matches!(mode.as_str(), "video" | "audio" | "subs") {
        return Err(format!("неизвестный режим: {mode}"));
    }
    let id = service.next_id.fetch_add(1, Ordering::SeqCst) + 1;
    service.insert(id, &mode);

    let dir = resolve_dir(params.dir.as_deref())?;

    match mode.as_str() {
        "subs" => {
            if params.track_id.trim().is_empty() {
                return Err("не выбран язык субтитров".into());
            }
            // Запрос в активную вкладку — на главном потоке (eval из async-пула
            // тихо не исполняется, e2e 3.6); ответ придёт WebMessage'ом
            // «download-subs» (main.rs → deliver_subs_reply).
            let detail = serde_json::json!({"reqId": id, "trackId": params.track_id});
            let detail_json =
                serde_json::to_string(&detail).map_err(|e| format!("сериализация detail: {e}"))?;
            let js = format!(
                "document.dispatchEvent(new CustomEvent('duopulse-download-subs',{{detail:{detail_json}}}))"
            );
            let (tx, rx) = mpsc::channel::<serde_json::Value>();
            service.set_subs_sender(id, tx);
            eval_in_active_tab(&app, &manager, &js)?;
            service.update(id, |i| i.phase = "subs".into());
            // Фолбэк (карточка duopulse-118): браузерная сессия YouTube может
            // быть помечена (плеер «видео недоступно», PO-токена нет) — тогда
            // субтитры того же языка докачает yt-dlp (--write-subs), чей
            // extraction работает с того же IP. Адрес — активная вкладка.
            let tab_url = manager
                .snapshot()
                .tabs
                .into_iter()
                .find(|t| t.active)
                .map(|t| t.url)
                .unwrap_or_default();
            let app2 = app.clone();
            std::thread::spawn(move || {
                run_subs_job(app2, id, rx, dir, tab_url, params.track_id, params.subs_plain)
            });
        }
        _ => {
            let url = params.url.trim().to_string();
            if !url.starts_with("http://") && !url.starts_with("https://") {
                return Err("адрес страницы не указан".into());
            }
            // Вопрос ЖИВОЙ вкладке — один на задание, тем же каналом, что и
            // дорожки вшивания (duopulse-download-subs → WebMessage
            // «download-subs» → deliver_subs_reply): {media:true} — медиа
            // страницы для прямого пути (duopulse-297), {duoSet:true} — строки
            // плашки для вшивания (duopulse-289; fail-fast до скачивания).
            let hardsub = params.hardsub && mode == "video";
            let mut page_rx: Option<mpsc::Receiver<serde_json::Value>> = None;
            {
                let detail = serde_json::json!({"reqId": id, "media": true, "duoSet": hardsub});
                let detail_json =
                    serde_json::to_string(&detail).map_err(|e| format!("сериализация detail: {e}"))?;
                let js = format!(
                    "document.dispatchEvent(new CustomEvent('duopulse-download-subs',{{detail:{detail_json}}}))"
                );
                let (tx, rx) = mpsc::channel::<serde_json::Value>();
                service.set_subs_sender(id, tx);
                match eval_in_active_tab(&app, &manager, &js) {
                    // вшивание без ответа плашки невозможно — ошибка сразу (как
                    // до duopulse-297); медиа страницы — необязательная добавка:
                    // вкладка не ответила — остаётся путь yt-dlp
                    Err(e) if hardsub => {
                        service.update(id, |i| {
                            i.phase = "error".into();
                            i.error = Some(e.clone());
                        });
                        return Err(e);
                    }
                    Err(_) => {}
                    Ok(()) => page_rx = Some(rx),
                }
            }
            let range = match (params.range_start_sec, params.range_end_sec) {
                (Some(s), e) if s >= 0.0 => Some((s, e.unwrap_or(f64::MAX))),
                _ => None,
            };
            let quality = if params.quality.is_empty() { "best".into() } else { params.quality };
            let spec = RunSpec {
                url,
                mode: if mode == "audio" { MediaMode::Audio } else { MediaMode::Video },
                quality,
                audio_mp3: params.audio_mp3,
                range,
                out_dir: dir.display().to_string(),
                ffmpeg_dir: None, // поток задания решит по факту докачки
                proxy: router_port(&app).map(|p| format!("socks5://127.0.0.1:{p}")),
                cookies: None, // поток задания обновит экспортом профиля
                name_suffix: range.map(|(s, e)| format!("({})", runner::range_suffix(s, e))),
            };
            let app2 = app.clone();
            // инструменты — в профиль (profile/dl/bin), не в каталог загрузок
            let profile = crate::proxy::profile_dir();
            std::thread::spawn(move || {
                run_media_job(app2, id, mode == "audio", spec, profile, page_rx, hardsub)
            });
        }
    }
    Ok(DownloadBeginResult { job_id: id })
}

/// download.cancel: отменить задание — пометить и убить yt-dlp; ждущему субтитры
/// потоку доставляется пустой ответ (канал одноразовый), финальный download:
/// finished эмитит сам поток задания.
#[tauri::command]
pub fn download_cancel(
    service: tauri::State<'_, DownloadService>,
    params: DownloadCancelParams,
) -> Result<(), String> {
    service
        .update(params.job_id, |i| {
            if !matches!(i.phase.as_str(), "done" | "error" | "canceled") {
                i.phase = "canceled".into();
                i.error = Some("отменено".into());
            }
        })
        .ok_or("задание не найдено")?;
    if let Some(child) = service.take_child_handle(params.job_id) {
        // процесс жив: reader-поток дочитает EOF и завершит задание отменой
        if let Some(c) = child.lock().expect("download: лок не отравлен").as_mut() {
            let _ = c.kill();
        }
    } else {
        // фаза tools/subs: разбудить ждущий поток (если есть) пустым ответом
        service.deliver_subs_reply(params.job_id, serde_json::json!({"canceledByUser": true}));
    }
    Ok(())
}

/// download.status: инструменты + каталог + задания (панель при открытии).
#[tauri::command]
pub fn download_status(app: tauri::AppHandle) -> DownloadStatusResult {
    let profile = crate::proxy::profile_dir();
    let service = app.state::<DownloadService>();
    DownloadStatusResult {
        ytdlp_ready: tools::ytdlp_ready(&profile),
        deno_ready: tools::deno_ready(&profile),
        ffmpeg_ready: tools::ffmpeg_ready(&profile),
        default_dir: resolve_dir(None).map(|d| d.display().to_string()).unwrap_or_default(),
        jobs: service.snapshot(),
    }
}

// --- поток задания: yt-dlp ------------------------------------------------------

/// Колбэк прогресса докачки инструментов (шаг 1% — разница на каждый вызов своя).
fn tools_progress_cb(app: &tauri::AppHandle, id: u64) -> impl FnMut(u64, u64) {
    let app = app.clone();
    let mut last = -1.0f64;
    move |done: u64, total: u64| {
        let pct = if total > 0 { done as f64 / total as f64 * 100.0 } else { 0.0 };
        if (pct - last).abs() >= 1.0 {
            last = pct;
            emit_progress(
                &app,
                DownloadProgress {
                    job_id: id,
                    phase: "tools".into(),
                    percent: pct,
                    speed: format!("{} МБ", done / 1_048_576),
                    eta: String::new(),
                },
            );
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn run_media_job(
    app: tauri::AppHandle,
    id: u64,
    is_audio: bool,
    mut spec: RunSpec,
    profile_dir: std::path::PathBuf,
    page: Option<mpsc::Receiver<serde_json::Value>>,
    hardsub: bool,
) {
    let service = app.state::<DownloadService>();
    let fail = |error: String| {
        service.update(id, |i| {
            i.phase = "error".into();
            i.error = Some(error.clone());
        });
        emit_finished(
            &app,
            DownloadFinished {
                job_id: id,
                mode: if is_audio { "audio".into() } else { "video".into() },
                ok: false,
                canceled: false,
                path: None,
                error: Some(error),
            },
        );
    };
    let finish_canceled = || {
        emit_finished(
            &app,
            DownloadFinished {
                job_id: id,
                mode: if is_audio { "audio".into() } else { "video".into() },
                ok: false,
                canceled: true,
                path: None,
                error: None,
            },
        );
    };
    // 0) ответ ЖИВОЙ вкладки на duopulse-download-subs {media, duoSet}: дорожки
    // плашки вшивания (duopulse-289) — ДО старта скачивания (fail-fast: плашки
    // нет — качать нечего вшивать); медиа страницы (duopulse-297) — основа
    // прямого пути (ffmpeg минуя yt-dlp). Копия набора уходит в память (.ass
    // пишется после скачивания — фейл инструментов не оставляет хвостов), сдвиг
    // показа пользователя учитывается как в плашке.
    let mut ass_content: Option<String> = None;
    let mut page_media: Option<direct::PageMedia> = None;
    if let Some(rx) = page {
        if hardsub {
            service.update(id, |i| i.phase = "subs".into());
        }
        // вшивание ждёт плашку как раньше (2 минуты); медиа — необязательная
        // добавка: без ответа (бандла на странице нет) остаётся путь yt-dlp
        let reply = rx.recv_timeout(std::time::Duration::from_secs(if hardsub { 120 } else { 15 }));
        if service.is_canceled(id) {
            return finish_canceled();
        }
        match reply {
            Err(_) if hardsub => return fail("плашка не ответила за 2 минуты (вкладка жива?)".into()),
            Err(_) => {}
            Ok(v) => {
                page_media = direct::PageMedia::from_reply(&v);
                if hardsub {
                    if v.get("canceledByUser").and_then(|x| x.as_bool()).unwrap_or(false) {
                        return finish_canceled();
                    }
                    if v.get("ok").and_then(|x| x.as_bool()) != Some(true) {
                        let msg = v
                            .get("error")
                            .and_then(|x| x.as_str())
                            .unwrap_or("дорожки плашки не получены");
                        return fail(msg.to_string());
                    }
                    let offset = v.get("offsetMs").and_then(|x| x.as_i64()).unwrap_or(0);
                    // duopulse-316: стиль ЖИВОЙ плашки (styleInfo вкладки) —
                    // вшитые субтитры тем же видом, что при просмотре:
                    // рамка/цвета/позиция/отступ/масштаб; нет поля — дефолты
                    // duopulse-327: геометрия живой плашки — тот же кегль (доля высоты кадра,
                    // с множителем Shorts) и канва по пропорциям кадра
                    let ass_style = crate::subtitles::ass::AssStyle::from_reply(v.get("style"))
                        .with_plate(v.get("plate"));
                    // duo: [{role, cues:[{startMs,endMs,text}], topStarts}]
                    let mut tracks: Vec<(bool, Vec<crate::subtitles::Cue>, Vec<i64>)> = Vec::new();
                    if let Some(arr) = v.get("duo").and_then(|x| x.as_array()) {
                        for t in arr {
                            let translation = t.get("role").and_then(|x| x.as_str()) == Some("translation");
                            let mut cues = Vec::new();
                            if let Some(cs) = t.get("cues").and_then(|x| x.as_array()) {
                                for c in cs {
                                    let (Some(start), Some(end), Some(text)) = (
                                        c.get("startMs").and_then(|x| x.as_i64()),
                                        c.get("endMs").and_then(|x| x.as_i64()),
                                        c.get("text").and_then(|x| x.as_str()),
                                    ) else {
                                        continue;
                                    };
                                    cues.push(crate::subtitles::Cue {
                                        start_ms: start,
                                        end_ms: end,
                                        text: text.to_string(),
                                    });
                                }
                            }
                            let top: Vec<i64> = t
                                .get("topStarts")
                                .and_then(|x| x.as_array())
                                .map(|a| a.iter().filter_map(|x| x.as_i64()).collect())
                                .unwrap_or_default();
                            if !cues.is_empty() {
                                tracks.push((translation, cues, top));
                            }
                        }
                    }
                    if tracks.is_empty() {
                        return fail(
                            "на плашке нет дорожек — включите субтитры на странице и повторите".into(),
                        );
                    }
                    let ass_tracks: Vec<crate::subtitles::ass::AssTrack> = tracks
                        .iter()
                        .map(|(tr, cues, top)| crate::subtitles::ass::AssTrack {
                            translation: *tr,
                            cues,
                            top_starts: top,
                        })
                        .collect();
                    ass_content = Some(crate::subtitles::ass::write_ass(&ass_tracks, offset, &ass_style));
                }
            }
        }
    }
    // 1) инструменты. Прямой путь страницы (duopulse-297: конфиг плеера несёт
    // ступени качества) обходится без yt-dlp и deno — нужен только ffmpeg;
    // путь yt-dlp: yt-dlp + deno (JS-runtime экстрактора YouTube — без него
    // форматы YouTube отдают 403) всегда, ffmpeg — видео (лучшие качества идут
    // отдельными дорожками), mp3 и диапазонам; m4a целиком обходится без него
    let mut got: Option<Option<String>> = None;
    let mut failure: Option<String> = None;
    // duopulse-334: файл отдан прямым путём — он уже проверен (direct.rs)
    let mut verified = false;
    if let Some(media) = page_media.as_ref().filter(|m| !m.streams.is_empty()) {
        if let Err(e) = tools::ensure_ffmpeg(&profile_dir, &mut tools_progress_cb(&app, id)) {
            return fail(format!("докачка ffmpeg: {e}"));
        }
        if service.is_canceled(id) {
            return finish_canceled();
        }
        match direct::run_direct_job(&app, id, is_audio, &spec, &profile_dir, media) {
            Ok(p) => {
                got = Some(Some(p));
                verified = true;
            }
            Err(e) => {
                // duopulse-334: потери исчерпали попытки — это итог: брак
                // оставлен, ошибка называет его; запасной путь yt-dlp скачал бы
                // не серию, а что найдёт на странице (превью, og:video)
                if integrity::is_loss_error(&e) {
                    return fail(e);
                }
                failure = Some(e);
            }
        }
        if service.is_canceled(id) {
            return finish_canceled();
        }
    }
    // duopulse-338: длительность ролика из yt-dlp — точный рез «до конца»
    let mut total_sec: Option<f64> = None;
    if got.is_none() {
        let need_ffmpeg = failure.is_some() || !is_audio || spec.audio_mp3 || spec.range.is_some();
        if let Err(e) = tools::ensure_ytdlp(&profile_dir, &mut tools_progress_cb(&app, id)) {
            return fail(format!("докачка yt-dlp: {e}"));
        }
        if service.is_canceled(id) {
            return finish_canceled();
        }
        if let Err(e) = tools::ensure_deno(&profile_dir, &mut tools_progress_cb(&app, id)) {
            return fail(format!("докачка deno: {e}"));
        }
        if service.is_canceled(id) {
            return finish_canceled();
        }
        if need_ffmpeg {
            if let Err(e) = tools::ensure_ffmpeg(&profile_dir, &mut tools_progress_cb(&app, id)) {
                return fail(format!("докачка ffmpeg: {e}"));
            }
        }
        if service.is_canceled(id) {
            return finish_canceled();
        }
        if tools::ffmpeg_ready(&profile_dir) {
            spec.ffmpeg_dir = Some(tools::bin_dir(&profile_dir).display().to_string());
        }
        match run_ytdlp_job(&app, id, &mut spec, &profile_dir, &mut total_sec) {
            Ok(p) => got = Some(p),
            Err(e) => {
                // запасной путь (duopulse-297): yt-dlp сайт не взял, а на
                // странице есть прямое видео (<video src>) — та же прямая дорога
                let plain = page_media
                    .as_ref()
                    .filter(|m| m.streams.is_empty() && !m.sources.is_empty());
                match plain {
                    Some(media) => {
                        if let Err(err) = tools::ensure_ffmpeg(&profile_dir, &mut tools_progress_cb(&app, id)) {
                            return fail(format!("докачка ffmpeg: {err}"));
                        }
                        if service.is_canceled(id) {
                            return finish_canceled();
                        }
                        match direct::run_direct_job(&app, id, is_audio, &spec, &profile_dir, media) {
                            Ok(p) => {
                                got = Some(Some(p));
                                verified = true;
                            }
                            Err(e2) => failure = Some(format!("{e2} (yt-dlp: {e})")),
                        }
                    }
                    None => {
                        failure = Some(match failure {
                            Some(direct_err) => format!("{direct_err} (yt-dlp: {e})"),
                            None => direct::explain_ytdlp_failure(&e),
                        });
                    }
                }
            }
        }
    }
    if service.is_canceled(id) {
        return finish_canceled();
    }
    let Some(path) = got else {
        return fail(failure.unwrap_or_else(|| "загрузка не удалась".into()));
    };
    // duopulse-334: путь yt-dlp — файл мог потерять фрагменты (integrity.rs);
    // прямой путь проверен внутри direct::run_direct_job
    let path = match path {
        Some(p) if !verified => match ensure_intact_ytdlp(&app, id, &mut spec, &profile_dir, p, &mut total_sec) {
            Ok(p) => Some(p),
            Err(e) => return fail(e),
        },
        other => other,
    };
    // duopulse-338: путь yt-dlp резал фрагмент по опорному кадру (webm —
    // «сначала и до конца диапазона») — подрезаем скачанное точно (trim.rs);
    // рез невозможен — файл остаётся как скачался
    let path = match (path, spec.range) {
        (Some(p), Some(range)) if !verified => {
            match trim::trim_fragment(
                &tools::bin_dir(&profile_dir),
                std::path::Path::new(&p),
                range,
                total_sec,
                is_audio,
            ) {
                Ok(out) => Some(out.display().to_string()),
                Err(_) => Some(p),
            }
        }
        (rest, _) => rest,
    };
    let mode: &'static str = if is_audio { "audio" } else { "video" };
    // 2) duopulse-289: вшивание — вместо «готово» перекодируем видео с .ass
    // (каждый кадр, минуты на длинных роликах — прогрев панели); .ass — в
    // bin-каталог профиля (ASCII-имя: ffmpeg пойдёт с cwd=bin — значение
    // фильтра ass= без экранирования путей с «D:»/не-ASCII)
    if let Some(content) = ass_content {
        let Some(input) = path else {
            return fail("скачанный файл не найден на диске".into());
        };
        if !std::path::Path::new(&input).is_file() {
            return fail(format!("скачанный файл не найден на диске: {input}"));
        }
        let name = format!("duopulse_hardsub_{id}.ass");
        let ass_path = tools::bin_dir(&profile_dir).join(&name);
        if let Err(e) = std::fs::write(&ass_path, content) {
            return fail(format!("запись {}: {e}", ass_path.display()));
        }
        service.update(id, |i| {
            i.phase = "hardsub".into();
            i.percent = 0.0;
            i.speed.clear();
            i.eta.clear();
        });
        let burn = run_burn(&app, id, &tools::bin_dir(&profile_dir), &name, &input, &spec.out_dir);
        let _ = std::fs::remove_file(&ass_path);
        match burn {
            Ok(out) => {
                service.update(id, |i| {
                    i.phase = "done".into();
                    i.percent = 100.0;
                    i.out_path = Some(out.clone());
                });
                emit_finished(
                    &app,
                    DownloadFinished {
                        job_id: id,
                        mode: mode.into(),
                        ok: true,
                        canceled: false,
                        path: Some(out),
                        error: None,
                    },
                );
            }
            Err(error) => {
                // видео без сабов остаётся у пользователя — честнее,
                // чем терять скачанное из-за фейла вшивания
                let canceled = service.is_canceled(id);
                service.update(id, |i| {
                    i.phase = if canceled { "canceled".into() } else { "error".into() };
                    if !canceled {
                        i.error = Some(error.clone());
                    }
                });
                emit_finished(
                    &app,
                    DownloadFinished {
                        job_id: id,
                        mode: mode.into(),
                        ok: false,
                        canceled,
                        path: None,
                        error: if canceled { None } else { Some(error) },
                    },
                );
            }
        }
        return;
    }
    service.update(id, |i| {
        i.phase = "done".into();
        i.percent = 100.0;
        i.out_path.clone_from(&path);
    });
    emit_finished(
        &app,
        DownloadFinished {
            job_id: id,
            mode: mode.into(),
            ok: true,
            canceled: false,
            path,
            error: None,
        },
    );
}

/// Путь yt-dlp (карточка duopulse-118): сессия YouTube из профиля приложения
/// (cookies.txt — нет кук, стартуем анонимно); deno — в PATH наследуемого
/// окружения (yt-dlp ищет JS-runtime по PATH; явных флагов с путём, содержащим
/// «D:», избегаем). Ok(путь) — скачано (печать пути не замечена — свежий файл
/// каталога); Err — неудача либо отмена (текст — хвост диагностики; отмена
/// различает вызывающий по is_canceled).
fn run_ytdlp_job(
    app: &tauri::AppHandle,
    id: u64,
    spec: &mut RunSpec,
    profile_dir: &std::path::Path,
    total: &mut Option<f64>,
) -> Result<Option<String>, String> {
    let service = app.state::<DownloadService>();
    if let Some(cookies) = cookies::export_for_ytdlp(&tools::bin_dir(profile_dir)) {
        spec.cookies = Some(cookies.display().to_string());
    }
    // запуск yt-dlp
    let exe = tools::ytdlp_path(profile_dir);
    let mut cmd = std::process::Command::new(&exe);
    let path_env = {
        let bin = tools::bin_dir(profile_dir).display().to_string();
        let base = std::env::var("PATH").unwrap_or_default();
        format!("{bin};{base}")
    };
    cmd.args(runner::build_args(spec))
        .env("PATH", path_env)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .stdin(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return Err(format!("запуск yt-dlp: {e}")),
    };
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let child_ref = Arc::new(Mutex::new(Some(child)));
    service.set_child_handle(id, Arc::clone(&child_ref));

    // хвост диагностики для ошибок (кольцо на 8 строк) + итоговый путь файла
    let diag: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let last_path: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    // duopulse-338: длительность ролика (строка dpdur: точного реза — trim.rs)
    let dur: Arc<Mutex<Option<f64>>> = Arc::new(Mutex::new(None));
    let dur2 = Arc::clone(&dur);
    let mut readers = Vec::new();
    if let Some(out) = stdout {
        let app2 = app.clone();
        let diag2 = Arc::clone(&diag);
        let path2 = Arc::clone(&last_path);
        readers.push(std::thread::spawn(move || {
            let mut reader = std::io::BufReader::new(out);
            let mut last_emit = std::time::Instant::now() - std::time::Duration::from_secs(2);
            // duopulse-330: вывод читается до конца при любой кодировке канала
            while let Some(line) = runner::next_line(&mut reader) {
                if let Some(p) = runner::parse_progress(&line) {
                    if last_emit.elapsed() >= std::time::Duration::from_millis(400) {
                        last_emit = std::time::Instant::now();
                        app2.state::<DownloadService>().update(id, |i| {
                            i.phase = "download".into();
                            i.percent = p.percent;
                            i.speed.clone_from(&p.speed);
                            i.eta.clone_from(&p.eta);
                        });
                        emit_progress(
                            &app2,
                            DownloadProgress {
                                job_id: id,
                                phase: "download".into(),
                                percent: p.percent,
                                speed: p.speed,
                                eta: p.eta,
                            },
                        );
                    }
                } else {
                    if let Some(d) = runner::parse_duration(&line) {
                        *dur2.lock().expect("download: лок не отравлен") = Some(d);
                        continue;
                    }
                    note_diag(&diag2, &line);
                    if let Some(phase) = runner::phase_of(&line) {
                        if phase == "convert" {
                            app2.state::<DownloadService>().update(id, |i| {
                                i.phase = "convert".into();
                                i.percent = 100.0;
                            });
                            emit_progress(
                                &app2,
                                DownloadProgress {
                                    job_id: id,
                                    phase: "convert".into(),
                                    percent: 100.0,
                                    speed: String::new(),
                                    eta: String::new(),
                                },
                            );
                        }
                    } else {
                        runner::take_path(&line, &mut path2.lock().expect("download: лок не отравлен"));
                    }
                }
            }
        }));
    }
    if let Some(err) = stderr {
        let diag2 = Arc::clone(&diag);
        readers.push(std::thread::spawn(move || {
            let mut err = std::io::BufReader::new(err);
            while let Some(line) = runner::next_line(&mut err) {
                note_diag(&diag2, &line);
            }
        }));
    }
    for r in readers {
        let _ = r.join();
    }
    *total = *dur.lock().expect("download: лок не отравлен");
    let status = child_ref
        .lock()
        .expect("download: лок не отравлен")
        .as_mut()
        .map(std::process::Child::wait);
    match status {
        Some(Ok(st)) if st.success() => {
            Ok(resolve_downloaded_file(
                last_path.lock().expect("download: лок не отравлен").clone(),
                &spec.out_dir,
            ))
        }
        Some(Ok(_)) => Err(diag_tail(&diag)),
        _ => Err("процесс yt-dlp завершился аварийно".into()),
    }
}

/// duopulse-334: путь yt-dlp — проверка скачанного файла (integrity.rs) и
/// повтор до integrity::ATTEMPTS раз, пока файл цел (битый перед повтором
/// сносим — иначе yt-dlp решит «уже скачано»); та же потеря дважды подряд —
/// свойство источника, принимаем. Ok(путь) — файл принят (в т.ч. у отменённого
/// задания — различает вызывающий); Err — потери пережили все попытки (файл
/// последней попытки оставлен) либо повтор упал.
fn ensure_intact_ytdlp(
    app: &tauri::AppHandle,
    id: u64,
    spec: &mut RunSpec,
    profile_dir: &std::path::Path,
    first: String,
    total: &mut Option<f64>,
) -> Result<String, String> {
    let service = app.state::<DownloadService>();
    let bin = tools::bin_dir(profile_dir);
    let mut file = first;
    let mut signature = String::new();
    for attempt in 1..=integrity::ATTEMPTS {
        if service.is_canceled(id) {
            return Ok(file);
        }
        let report = integrity::verify(&bin, std::path::Path::new(&file), Vec::new()).unwrap_or_default();
        let (verdict, sig) = integrity::judge(&report, Some(&signature));
        signature = sig;
        if verdict != integrity::Verdict::Broken {
            return Ok(file);
        }
        if attempt >= integrity::ATTEMPTS {
            return Err(integrity::loss_error(&report.describe(), &file));
        }
        service.update(id, |i| {
            i.percent = 0.0;
            i.speed.clear();
            i.eta.clear();
        });
        if !integrity::pause_while(|| service.is_canceled(id)) {
            return Ok(file);
        }
        let _ = std::fs::remove_file(&file);
        match run_ytdlp_job(app, id, spec, profile_dir, total) {
            Ok(Some(p)) => file = p,
            Ok(None) => return Err("повтор после потери фрагмента: файл не найден на диске".into()),
            Err(e) => return Err(e),
        }
    }
    Ok(file)
}

/// Вшивание .ass в скачанное видео (duopulse-289): ffmpeg -vf ass=NAME —
/// перекодирование каждого кадра (libx264), звук копией (webm-контейнер —
/// aac). Прогресс — time= из -stats против длительности ffprobe (не вышло —
/// без процента, не фейл). Итог — «<имя> (с субтитрами).mp4» в каталоге
/// загрузок; промежуточный (без сабов) сносится, ошибка/отмена чистит
/// незаконченный итог сами (ffmpeg пишет сразу в конечный файл).
fn run_burn(
    app: &tauri::AppHandle,
    id: u64,
    bin: &std::path::Path,
    ass_name: &str,
    input: &str,
    out_dir: &str,
) -> Result<String, String> {
    let service = app.state::<DownloadService>();
    let duration = std::process::Command::new(bin.join("ffprobe.exe"))
        .args(runner::build_probe_args(input))
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .stdin(std::process::Stdio::null())
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .and_then(|s| runner::parse_probe_duration(&s));
    let stem = std::path::Path::new(input)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "видео".into());
    let out = free_path(
        std::path::Path::new(out_dir),
        &format!("{} (с субтитрами)", sanitize_filename(&stem)),
        "mp4",
    );
    let out_str = out.display().to_string();
    let mut cmd = std::process::Command::new(bin.join("ffmpeg.exe"));
    cmd.args(runner::build_burn_args(input, ass_name, &out_str))
        .current_dir(bin)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .stdin(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return Err(format!("запуск ffmpeg: {e}")),
    };
    let stderr = child.stderr.take();
    let child_ref = Arc::new(Mutex::new(Some(child)));
    service.set_child_handle(id, Arc::clone(&child_ref));
    let diag: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let mut readers = Vec::new();
    if let Some(err) = stderr {
        let app2 = app.clone();
        let diag2 = Arc::clone(&diag);
        readers.push(std::thread::spawn(move || {
            let mut err = std::io::BufReader::new(err);
            let mut last_emit = std::time::Instant::now() - std::time::Duration::from_secs(2);
            // duopulse-316: -stats ffmpeg завершается `\r` — строки режем
            // и по нему (next_crlf_line), иначе прогресс живёт одним куском
            // до конца перекодирования и панель не видит проценты вшивания
            while let Some(line) = runner::next_crlf_line(&mut err) {
                if let Some(t) = runner::parse_ffmpeg_time(&line) {
                    if last_emit.elapsed() >= std::time::Duration::from_millis(400) {
                        last_emit = std::time::Instant::now();
                        let percent = duration
                            .filter(|d| *d > 0.0)
                            .map(|d| (t / d * 100.0).clamp(0.0, 99.9))
                            .unwrap_or(0.0);
                        app2.state::<DownloadService>().update(id, |i| i.percent = percent);
                        emit_progress(
                            &app2,
                            DownloadProgress {
                                job_id: id,
                                phase: "hardsub".into(),
                                percent,
                                speed: String::new(),
                                eta: String::new(),
                            },
                        );
                    }
                } else {
                    note_diag(&diag2, &line);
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
        Some(Ok(st)) if st.success() => {
            let _ = std::fs::remove_file(input); // промежуточный (без сабов) не нужен
            Ok(out_str)
        }
        _ => {
            let _ = std::fs::remove_file(&out);
            Err(format!("ffmpeg: {}", diag_tail(&diag)))
        }
    }
}

fn note_diag(diag: &Arc<Mutex<Vec<String>>>, line: &str) {
    let mut d = diag.lock().expect("download: лок не отравлен");
    d.push(line.trim().to_string());
    let len = d.len();
    if len > 8 {
        d.drain(0..len - 8);
    }
}

fn diag_tail(diag: &Arc<Mutex<Vec<String>>>) -> String {
    let d = diag.lock().expect("download: лок не отравлен");
    if d.is_empty() {
        "yt-dlp завершился с ошибкой (без диагностики)".into()
    } else {
        d.join(" | ")
    }
}

/// Самый свежий файл каталога, имя которого содержит маркер (например
/// «[jNQXAC9IVRw]» — videoId в шаблоне имени yt-dlp).
fn newest_file_with_marker(dir: &str, marker: &str) -> Option<String> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut best: Option<(std::time::SystemTime, String)> = None;
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if !name.contains(marker) {
            continue;
        }
        let Ok(meta) = e.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        if let Ok(t) = meta.modified() {
            if best.as_ref().map(|(bt, _)| t > *bt).unwrap_or(true) {
                best = Some((t, e.path().display().to_string()));
            }
        }
    }
    best.map(|(_, n)| n)
}

/// Итоговый файл задания по пути, напечатанному yt-dlp (duopulse-330):
/// путь существует — он и есть; нет — печатная строка смята кодировкой канала
/// (yt-dlp пишет её с errors='ignore': «Road  Darkwave.webm» вместо «Road ｜｜
/// Darkwave.webm»), ищем в каталоге файл с тем же именем без символов вне
/// ASCII; нет и его — самый свежий файл каталога (прежнее правило, для
/// параллельных заданий — без временных имён yt-dlp).
fn resolve_downloaded_file(printed: Option<String>, out_dir: &str) -> Option<String> {
    if let Some(p) = &printed {
        if std::path::Path::new(p).is_file() {
            return Some(p.clone());
        }
        if let Some(found) = match_by_normalized_name(out_dir, p) {
            return Some(found);
        }
    }
    newest_file(out_dir)
}

/// Ключ имени для сверки: только ASCII-символы, строчными — смятая кодировкой
/// печатная строка и настоящее имя с диска дают один ключ.
fn name_key(s: &str) -> String {
    s.chars().filter(|c| c.is_ascii()).flat_map(|c| c.to_lowercase()).collect()
}

/// Файл каталога с тем же ключом имени (самый свежий при нескольких).
fn match_by_normalized_name(dir: &str, printed: &str) -> Option<String> {
    let want = name_key(printed);
    if want.is_empty() {
        return None;
    }
    std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && name_key(&p.display().to_string()) == want)
        .max_by_key(|p| p.metadata().and_then(|m| m.modified()).ok())
        .map(|p| p.display().to_string())
}

/// Временное имя yt-dlp (незаконченная загрузка другого параллельного
/// задания): `.part`, `.ytdl`, `.temp.<ext>`.
fn is_temp_download_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".part")
        || lower.ends_with(".ytdl")
        || lower.rsplit_once(".temp.").is_some_and(|(_, tail)| !tail.contains('/'))
}

fn newest_file(dir: &str) -> Option<String> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut best: Option<(std::time::SystemTime, String)> = None;
    for e in entries.flatten() {
        if is_temp_download_name(&e.file_name().to_string_lossy()) {
            continue;
        }
        let Ok(meta) = e.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        if let Ok(t) = meta.modified() {
            let name = e.path().display().to_string();
            if best.as_ref().map(|(bt, _)| t > *bt).unwrap_or(true) {
                best = Some((t, name));
            }
        }
    }
    best.map(|(_, n)| n)
}

// --- поток задания: субтитры -----------------------------------------------------

/// Чистый текст субтитров (карточка duopulse-130; duopulse-224): реплики без
/// тайм-кодов и служебной разметки, построчно — каждая строка реплики на своей
/// строке, без пустых строк-разделителей; подряд идущие повторы строк
/// (рассинхрон автодорожек) схлопываются, опустевшие после чистки —
/// пропускаются.
fn write_plain_txt(cues: &[crate::subtitles::Cue]) -> String {
    let mut lines: Vec<String> = Vec::new();
    for c in cues {
        for ln in c.text.split('\n') {
            let cleaned = clean_plain_line(ln);
            if cleaned.is_empty() {
                continue;
            }
            if lines.last().is_some_and(|l| *l == cleaned) {
                continue;
            }
            lines.push(cleaned);
        }
    }
    let mut out = lines.join("\n");
    if !out.is_empty() {
        out.push('\n');
    }
    out
}

/// Одна строка реплики без служебной информации (duopulse-224): теги <…>,
/// звуковые пометки в квадратных скобках [Музыка]/[Аплодисменты], ноты ♪♫,
/// стрелочки смены диктора >> и одиночные <>, лишние пробелы — срезаются;
/// опустевшая строка — пустая (выкинет write_plain_txt).
fn clean_plain_line(line: &str) -> String {
    let no_tags = strip_plain_groups(line, |c| c == '<' || c == '>');
    let no_brackets = strip_plain_groups(&no_tags, |c| c == '[' || c == ']');
    let mut s = String::with_capacity(no_brackets.len());
    for c in no_brackets.chars() {
        // ноты и стрелочки-огрызки после среза групп
        if matches!(c, '♪' | '♫' | '♩' | '♬' | '>' | '<') {
            s.push(' ');
        } else {
            s.push(c);
        }
    }
    // схлопнуть пробельные разбежки (в т.ч. появившиеся после срезов) и подрезать
    let mut out = String::with_capacity(s.len());
    let mut in_space = false;
    for c in s.chars() {
        if c.is_whitespace() {
            in_space = true;
        } else {
            if in_space && !out.is_empty() {
                out.push(' ');
            }
            in_space = false;
            out.push(c);
        }
    }
    out
}

/// Срезать группы «открывающий…закрывающий» (без вложенности): теги <i>…</i>,
/// пометки [Музыка]; непарный закрывающий посреди текста закрывает группу,
/// открывающий без пары остаётся текстом (после — чистка одиночных <>).
fn strip_plain_groups(line: &str, is_open_close: impl Fn(char) -> bool + Copy) -> String {
    let chars: Vec<char> = line.chars().collect();
    let mut out = String::with_capacity(line.len());
    let mut i = 0;
    while i < chars.len() {
        if is_open_close(chars[i]) {
            // ищем ближайший такой же класс символа вперёд: <…>, [ …]
            if let Some(rel) = chars[i + 1..].iter().position(|&c| is_open_close(c)) {
                i += rel + 2;
                out.push(' ');
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

/// .srt/.vtt (снятые yt-dlp) → чистый текст: прочитать файл, выкинуть
/// заголовок WEBVTT и строки-идентификаторы, счётчики и тайм-коды
/// («00:00:01,000 --> …»); текст — правилами write_plain_txt.
fn srt_to_plain_txt(path: &str) -> std::io::Result<String> {
    let raw = std::fs::read_to_string(path)?;
    let mut cues = Vec::new();
    let mut cur: Vec<String> = Vec::new();
    // текст собираем только внутри cue — после строки тайм-кода до пустой:
    // заголовок WEBVTT, NOTE и идентификаторы cue (без ffmpeg yt-dlp оставляет
    // .vtt) в текст не попадают
    let mut in_cue = false;
    let flush = |cur: &mut Vec<String>, cues: &mut Vec<crate::subtitles::Cue>| {
        if !cur.is_empty() {
            cues.push(crate::subtitles::Cue {
                start_ms: 0,
                end_ms: 0,
                text: cur.join("\n"),
            });
            cur.clear();
        }
    };
    for line in raw.lines() {
        let l = line.trim_end_matches('\u{feff}').trim();
        if l.is_empty() {
            flush(&mut cur, &mut cues);
            in_cue = false;
            continue;
        }
        if l.contains("-->") {
            flush(&mut cur, &mut cues); // vtt: идентификатор мог накопиться — мимо
            in_cue = true;
            continue;
        }
        if in_cue {
            cur.push(l.to_string());
        }
    }
    flush(&mut cur, &mut cues);
    Ok(write_plain_txt(&cues))
}


/// Ожидание ответа content-слоя и запись .srt. Таймаут 5 минут — перевод
/// дорожки с ретраями 429 может идти долго (tlang-конвейер адаптера). Ошибка/
/// таймаут контент-пути на YouTube-адресе — фолбэк yt-dlp --write-subs.
#[allow(clippy::too_many_arguments)]
fn run_subs_job(
    app: tauri::AppHandle,
    id: u64,
    rx: mpsc::Receiver<serde_json::Value>,
    dir: std::path::PathBuf,
    tab_url: String,
    track_id: String,
    plain: bool,
) {
    let service = app.state::<DownloadService>();
    let finish = |ok: bool, canceled: bool, path: Option<String>, error: Option<String>| {
        service.update(id, |i| {
            i.phase = if ok {
                "done".into()
            } else if canceled {
                "canceled".into()
            } else {
                "error".into()
            };
            i.out_path.clone_from(&path);
            i.error.clone_from(&error);
        });
        emit_finished(
            &app,
            DownloadFinished {
                job_id: id,
                mode: "subs".into(),
                ok,
                canceled,
                path,
                error,
            },
        );
    };
    let reply = rx.recv_timeout(std::time::Duration::from_secs(300));
    if let Ok(v) = &reply {
        if v.get("canceledByUser").and_then(|x| x.as_bool()).unwrap_or(false) {
            return finish(false, true, None, None);
        }
        if v.get("ok").and_then(|x| x.as_bool()) == Some(true) {
            // cues: [{startMs,endMs,text}]
            let mut cues = Vec::new();
            if let Some(arr) = v.get("cues").and_then(|x| x.as_array()) {
                for c in arr {
                    let (Some(start), Some(end), Some(text)) = (
                        c.get("startMs").and_then(|x| x.as_i64()),
                        c.get("endMs").and_then(|x| x.as_i64()),
                        c.get("text").and_then(|x| x.as_str()),
                    ) else {
                        continue;
                    };
                    cues.push(crate::subtitles::Cue {
                        start_ms: start,
                        end_ms: end,
                        text: text.to_string(),
                    });
                }
            }
            if !cues.is_empty() {
                let title = v.get("title").and_then(|x| x.as_str()).unwrap_or("субтитры");
                let lang = v.get("lang").and_then(|x| x.as_str()).unwrap_or("");
                // duopulse-224: имя — по правилам media-загрузок: без служебных
                // слов в скобках («(Official Video)» и пр.), чистит clean_media_name
                let stem = sanitize_filename(&format!("{}.{}", runner::clean_media_name(title), lang));
                if plain {
                    // без тайм-кодов: чистый текст репликами (карточка duopulse-130)
                    let path = free_path(&dir, &stem, "txt");
                    let txt = write_plain_txt(&cues);
                    return match std::fs::write(&path, txt) {
                        Ok(()) => finish(true, false, Some(path.display().to_string()), None),
                        Err(e) => {
                            finish(false, false, None, Some(format!("запись {}: {e}", path.display())))
                        }
                    };
                }
                let path = free_path(&dir, &stem, "srt");
                let srt = crate::subtitles::srt::write_srt(&cues);
                return match std::fs::write(&path, srt) {
                    Ok(()) => finish(true, false, Some(path.display().to_string()), None),
                    Err(e) => finish(false, false, None, Some(format!("запись {}: {e}", path.display()))),
                };
            }
            return finish(false, false, None, Some("дорожка без реплик".into()));
        }
    }
    // Контент-путь не смог (таймаут/ошибка/пусто) — фолбэк yt-dlp, если это
    // сетевой адрес и язык из trackId понятен; сам путь остаётся «subs».
    let content_error = reply
        .ok()
        .and_then(|v| v.get("error").and_then(|x| x.as_str()).map(str::to_string))
        .unwrap_or_else(|| "контент страницы не ответил за 5 минут".into());
    let fallback_lang = runner::subs_lang_of(&track_id);
    if service.is_canceled(id) {
        return finish(false, true, None, None);
    }
    if !tab_url.starts_with("http") || fallback_lang.is_none() {
        return finish(false, false, None, Some(content_error));
    }
    eprintln!("[download] subs: контент-путь не смог ({content_error}) — фолбэк yt-dlp");
    service.update(id, |i| i.phase = "tools".into());
    let profile = crate::proxy::profile_dir();
    if let Err(e) = tools::ensure_ytdlp(&profile, &mut tools_progress_cb(&app, id)) {
        return finish(false, false, None, Some(format!("докачка yt-dlp: {e}")));
    }
    let _ = tools::ensure_ffmpeg(&profile, &mut tools_progress_cb(&app, id)); // для --convert-subs srt; не вышло — vtt
    service.update(id, |i| i.phase = "subs".into());
    let lang = fallback_lang.unwrap_or_default();
    let ffmpeg = tools::ffmpeg_ready(&profile)
        .then(|| tools::bin_dir(&profile).display().to_string());
    let args = runner::build_subs_args(&tab_url, &lang, &dir.display().to_string(), ffmpeg.as_deref());
    let mut cmd = std::process::Command::new(tools::ytdlp_path(&profile));
    let path_env = {
        let bin = tools::bin_dir(&profile).display().to_string();
        let base = std::env::var("PATH").unwrap_or_default();
        format!("{bin};{base}")
    };
    cmd.args(&args)
        .env("PATH", path_env)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .stdin(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    // куки профиля — как у media-заданий (сессия живее анонимной)
    if let Some(cookies) = cookies::export_for_ytdlp(&tools::bin_dir(&profile)) {
        cmd.arg("--cookies").arg(cookies);
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return finish(false, false, None, Some(format!("запуск yt-dlp: {e}"))),
    };
    let out = child.stdout.take();
    let err = child.stderr.take();
    let child_ref = Arc::new(Mutex::new(Some(child)));
    app.state::<DownloadService>().set_child_handle(id, Arc::clone(&child_ref));
    let diag: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let last_path: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let mut readers = Vec::new();
    if let Some(o) = out {
        let d2 = Arc::clone(&diag);
        let p2 = Arc::clone(&last_path);
        readers.push(std::thread::spawn(move || {
            let mut o = std::io::BufReader::new(o);
            // duopulse-330: чтение до конца при любой кодировке канала; точный
            // путь — JSON-строка, печатная — только пока её нет
            while let Some(line) = runner::next_line(&mut o) {
                note_diag(&d2, &line);
                runner::take_path(&line, &mut p2.lock().expect("download: лок не отравлен"));
            }
        }));
    }
    if let Some(e) = err {
        let d2 = Arc::clone(&diag);
        readers.push(std::thread::spawn(move || {
            let mut e = std::io::BufReader::new(e);
            while let Some(line) = runner::next_line(&mut e) {
                note_diag(&d2, &line);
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
        Some(Ok(st)) if st.success() => {
            // --skip-download не порождает after_move:filepath — итог ищем
            // печатной строкой «Writing video subtitles to:» либо свежим
            // файлом с меткой языка (шаблон -o — media-правила, без кода видео)
            let mut path = last_path.lock().expect("download: лок не отравлен").clone();
            if path.is_none() {
                path = diag
                    .lock()
                    .expect("download: лок не отравлен")
                    .iter()
                    .rev()
                    .find_map(|l| l.split_once(": ").and_then(|(_, p)| {
                        let p = p.trim().trim_matches('"');
                        p.ends_with(".srt").then(|| p.to_string())
                    }));
            }
            if path.is_none() {
                // duopulse-224: кода видео в имени больше нет (шаблон — как у
                // media) — ищем свежий файл субтитров по метке языка
                path = newest_file_with_marker(&dir.display().to_string(), &format!(".{lang}.")).and_then(
                    |p| {
                        let is_subs = p.ends_with(".srt") || p.ends_with(".vtt");
                        is_subs.then_some(p)
                    },
                );
            }
            // duopulse-330: напечатанный путь может быть смят кодировкой канала
            // (символы вне ANSI пропали) — сверяем с диском: нет файла — ищем в
            // каталоге файл с тем же именем без не-ASCII символов
            let path = match path {
                Some(p) if std::path::Path::new(&p).is_file() => Some(p),
                Some(p) => match_by_normalized_name(&dir.display().to_string(), &p),
                None => None,
            };
            match path {
                // plain-режим (duopulse-130): снятые yt-dlp .srt переписываем
                // в чистый текст — реплики без тайм-кодов и счётчиков
                Some(p) if plain => match srt_to_plain_txt(&p) {
                    Ok(txt) => {
                        let mut txt_path = std::path::PathBuf::from(&p);
                        txt_path.set_extension("txt");
                        match std::fs::write(&txt_path, txt) {
                            Ok(()) => {
                                let _ = std::fs::remove_file(&p);
                                finish(true, false, Some(txt_path.display().to_string()), None)
                            }
                            Err(e) => finish(
                                false,
                                false,
                                None,
                                Some(format!("запись {}: {e}", txt_path.display())),
                            ),
                        }
                    }
                    Err(e) => finish(false, false, None, Some(format!("чтение {p}: {e}"))),
                },
                Some(p) => finish(true, false, Some(p), None),
                None => finish(false, false, None, Some("yt-dlp не отдал путь файла субтитров".into())),
            }
        }
        Some(Ok(_)) => {
            if service.is_canceled(id) {
                finish(false, true, None, None)
            } else {
                finish(false, false, None, Some(format!("{content_error}; фолбэк yt-dlp: {}", diag_tail(&diag))))
            }
        }
        _ => finish(false, false, None, Some("процесс yt-dlp завершился аварийно".into())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_filename_windows_rules() {
        assert_eq!(sanitize_filename("Concert: Best <2026>?"), "Concert_ Best _2026__");
        assert_eq!(sanitize_filename("  имя с точкой... "), "имя с точкой");
        assert_eq!(sanitize_filename(""), "субтитры");
        assert_eq!(sanitize_filename("..."), "субтитры");
        let long = "x".repeat(300);
        assert_eq!(sanitize_filename(&long).chars().count(), 120);
    }

    #[test]
    fn free_path_avoids_overwrite() {
        let dir = std::env::temp_dir().join(format!("duopulse-dl-free-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let p1 = free_path(&dir, "трек", "srt");
        assert_eq!(p1, dir.join("трек.srt"));
        std::fs::write(&p1, "1").unwrap();
        let p2 = free_path(&dir, "трек", "srt");
        assert_eq!(p2, dir.join("трек (2).srt"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn deliver_subs_reply_unknown_job_is_false() {
        let svc = DownloadService::default();
        assert!(!svc.deliver_subs_reply(999, serde_json::json!({})));
    }

    #[test]
    fn plain_txt_dedupes_and_skips_empty() {
        let cue = |t: &str| crate::subtitles::Cue {
            start_ms: 0,
            end_ms: 0,
            text: t.into(),
        };
        // duopulse-224: построчно без пустых строк-разделителей
        let txt = write_plain_txt(&[cue("Привет"), cue("Привет"), cue(""), cue("Мир")]);
        assert_eq!(txt, "Привет\nМир\n");
    }

    #[test]
    fn plain_txt_strips_service_markup() {
        let cue = |t: &str| crate::subtitles::Cue {
            start_ms: 0,
            end_ms: 0,
            text: t.into(),
        };
        // duopulse-224: [Музыка], теги <i>, ноты ♪, стрелочки >>, лишние пробелы
        let txt = write_plain_txt(&[
            cue("[Музыка]"),
            cue("<i>Привет,</i>  мир"),
            cue("♪ ♪"),
            cue(">> Смена диктора"),
            cue("Песня [版本]"),
        ]);
        assert_eq!(txt, "Привет, мир\nСмена диктора\nПесня\n");
        // многострочная реплика — построчно, опустевшие строки выкинуты
        let multi = write_plain_txt(&[cue("первая\n[Музыка]\nвторая")]);
        assert_eq!(multi, "первая\nвторая\n");
    }

    #[test]
    fn srt_to_plain_strips_timecodes() {
        let dir = std::env::temp_dir();
        let p = dir.join(format!("duopulse-dl-plain-{}.srt", std::process::id()));
        std::fs::write(
            &p,
            "1\n00:00:01,000 --> 00:00:02,000\nПривет\n\n2\n00:00:02,000 --> 00:00:03,000\nМир\n",
        )
        .unwrap();
        let txt = srt_to_plain_txt(&p.display().to_string()).unwrap();
        let _ = std::fs::remove_file(&p);
        assert_eq!(txt, "Привет\nМир\n");
    }

    #[test]
    fn vtt_to_plain_skips_header_and_cue_ids() {
        let dir = std::env::temp_dir();
        let p = dir.join(format!("duopulse-dl-plain-vtt-{}.vtt", std::process::id()));
        std::fs::write(
            &p,
            "WEBVTT\n\nintro\n00:00:01.000 --> 00:00:02.000\nПривет\n\n00:00:02.000 --> 00:00:03.000\nМир\n",
        )
        .unwrap();
        let txt = srt_to_plain_txt(&p.display().to_string()).unwrap();
        let _ = std::fs::remove_file(&p);
        assert_eq!(txt, "Привет\nМир\n");
    }

    #[test]
    fn downloaded_file_resolves_by_ascii_name_key() {
        // duopulse-330: печатная строка пути смята кодировкой канала — «｜»
        // (замена | в имени файла yt-dlp) в cp1251 нет и она пропала; на диске
        // файл с ней
        let dir = std::env::temp_dir().join(format!("duopulse-330-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let dir_s = dir.display().to_string();
        let real = dir.join("Anne Bloom - The Road \u{ff5c}\u{ff5c} Darkwave.webm");
        std::fs::write(&real, b"x").unwrap();
        let mangled = dir.join("Anne Bloom - The Road  Darkwave.webm").display().to_string();
        assert!(!std::path::Path::new(&mangled).exists(), "смятая строка файла не находит");
        assert_eq!(name_key(&mangled), name_key(&real.display().to_string()));
        assert_eq!(resolve_downloaded_file(Some(mangled), &dir_s), Some(real.display().to_string()));
        // существующий путь — как есть
        let other = dir.join("Other.webm");
        std::fs::write(&other, b"x").unwrap();
        assert_eq!(
            resolve_downloaded_file(Some(other.display().to_string()), &dir_s),
            Some(other.display().to_string())
        );
        // ничему не соответствует / ничего не напечатано — самый свежий файл
        // каталога, временные имена yt-dlp (чье-то незаконченное) не в счёт
        std::fs::write(dir.join("In progress.webm.part"), b"x").unwrap();
        std::fs::write(dir.join("Merge.temp.m4a"), b"x").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        let fresh = dir.join("Fresh.webm");
        std::fs::write(&fresh, b"x").unwrap();
        assert_eq!(newest_file(&dir_s), Some(fresh.display().to_string()));
        assert_eq!(
            resolve_downloaded_file(Some(dir.join("Nowhere.webm").display().to_string()), &dir_s),
            Some(fresh.display().to_string())
        );
        assert_eq!(resolve_downloaded_file(None, &dir_s), Some(fresh.display().to_string()));
        assert!(is_temp_download_name("Clip.temp.m4a") && is_temp_download_name("a.webm.part"));
        assert!(is_temp_download_name("v.ytdl") && !is_temp_download_name("Clip.webm"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Микро-HTTP стенда: один файл, 200 целиком / 206 по Range — смоук
    /// yt-dlp без сети (duopulse-330).
    fn serve_file(listener: std::net::TcpListener, body: Vec<u8>) -> std::thread::JoinHandle<()> {
        use std::io::{Read, Write};
        std::thread::spawn(move || {
            listener.set_nonblocking(true).unwrap();
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
            while std::time::Instant::now() < deadline {
                let Ok((mut stream, _)) = listener.accept() else {
                    std::thread::sleep(std::time::Duration::from_millis(20));
                    continue;
                };
                stream.set_nonblocking(false).unwrap();
                let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(10)));
                let mut buf = Vec::new();
                let mut chunk = [0u8; 4096];
                loop {
                    match stream.read(&mut chunk) {
                        Ok(0) => break,
                        Ok(n) => {
                            buf.extend_from_slice(&chunk[..n]);
                            if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                                break;
                            }
                        }
                        Err(_) => break,
                    }
                }
                let req = String::from_utf8_lossy(&buf).to_ascii_lowercase();
                let range = req
                    .lines()
                    .find_map(|l| l.strip_prefix("range: bytes="))
                    .map(|r| r.trim().to_string());
                let (status, from, len) = match &range {
                    Some(r) => {
                        let (a, b) = r.split_once('-').unwrap_or(("0", ""));
                        let from: usize = a.trim().parse().unwrap_or(0);
                        let to: usize =
                            b.trim().parse().unwrap_or(usize::MAX).min(body.len().saturating_sub(1));
                        ("206 Partial Content", from, to.saturating_sub(from) + 1)
                    }
                    None => ("200 OK", 0, body.len()),
                };
                let mut head = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: video/webm\r\nAccept-Ranges: bytes\r\nContent-Length: {len}\r\nConnection: close\r\n"
                );
                if range.is_some() {
                    head.push_str(&format!("Content-Range: bytes {from}-{}/{}\r\n", from + len - 1, body.len()));
                }
                head.push_str("\r\n");
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&body[from..from + len]);
                let _ = stream.flush();
            }
        })
    }

    #[test]
    #[ignore = "смоук duopulse-330: DUOPULSE_330_YTDLP=<yt-dlp.exe из pip> (PyInstaller-сборка не читает PYTHONIOENCODING) — настоящий yt-dlp с каналом cp1251, как на Windows без системного UTF-8: печатная строка пути с «｜» сминается, а точный путь (JSON) находится; DUOPULSE_330_FFMPEG=<ffmpeg.exe> добавляет шаг открытия файла ffmpeg"]
    fn ytdlp_ansi_pipe_path_resolves_to_real_file() {
        let Ok(ytdlp) = std::env::var("DUOPULSE_330_YTDLP") else { return };
        let ffmpeg = std::env::var("DUOPULSE_330_FFMPEG").ok();
        let dir = std::env::temp_dir().join(format!("duopulse-330-ytdlp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let dir_s = dir.display().to_string();
        // клип: настоящий webm (ffmpeg из профиля) либо просто байты
        let clip = dir.join("clip.webm");
        match &ffmpeg {
            Some(ff) => {
                let st = std::process::Command::new(ff)
                    .args(["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:d=2", "-c:v", "libvpx", "-an"])
                    .arg(&clip)
                    .status()
                    .unwrap();
                assert!(st.success());
            }
            None => std::fs::write(&clip, vec![0u8; 64 * 1024]).unwrap(),
        }
        let body = std::fs::read(&clip).unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let _server = serve_file(listener, body);
        let url = format!("http://127.0.0.1:{port}/clip.webm");
        // аргументы — как у приложения, но заголовок видео — с «||» как в жалобе
        let spec = RunSpec {
            url: url.clone(),
            mode: MediaMode::Video,
            quality: "best".into(),
            audio_mp3: false,
            range: None,
            out_dir: dir_s.clone(),
            ffmpeg_dir: None,
            proxy: None,
            cookies: None,
            name_suffix: None,
        };
        let mut args = runner::build_args(&spec);
        args.pop();
        args.extend(["--replace-in-metadata".into(), "title".into(), "^.*$".into(), "Anne Bloom - The Road || Darkwave".into()]);
        args.push(url);
        let mut cmd = std::process::Command::new(&ytdlp);
        cmd.args(&args)
            // машина без системного UTF-8: канал yt-dlp в ANSI-кодировке
            .env("PYTHONUTF8", "0")
            .env("PYTHONIOENCODING", "cp1251")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        let mut child = cmd.spawn().unwrap();
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let err_reader = std::thread::spawn(move || {
            let mut e = std::io::BufReader::new(stderr);
            let mut n = 0usize;
            while let Some(_l) = runner::next_line(&mut e) {
                n += 1;
            }
            n
        });
        let mut slot: Option<String> = None;
        let mut plain: Option<String> = None;
        let mut reader = std::io::BufReader::new(stdout);
        while let Some(line) = runner::next_line(&mut reader) {
            if plain.is_none() && runner::is_filepath_line(&line) && !line.starts_with('"') {
                plain = Some(line.trim().to_string());
            }
            runner::take_path(&line, &mut slot);
        }
        let status = child.wait().unwrap();
        err_reader.join().unwrap();
        assert!(status.success(), "yt-dlp: {:?}", std::fs::read_dir(&dir).map(|d| d.count()));
        // ЖАЛОБА воспроизведена: печатная строка пути смята (｜ выпала) и файла
        // с таким именем нет — прежний код нёс её в ffmpeg («No such file»)
        let plain = plain.expect("печатная строка пути");
        assert!(plain.contains("Road  Darkwave") && !plain.contains('\u{ff5c}'), "{plain:?}");
        assert!(!std::path::Path::new(&plain).exists(), "смятая строка не должна находить файл");
        // ФИКС: JSON-строка дала точный путь — файл на диске, с «｜｜» в имени
        let slot = slot.expect("путь из JSON-строки");
        assert!(slot.contains("Road \u{ff5c}\u{ff5c} Darkwave.webm"), "{slot:?}");
        let resolved = resolve_downloaded_file(Some(plain.clone()), &dir_s).unwrap();
        assert_eq!(resolved, slot, "смятая строка разворачивается в файл каталога");
        assert!(std::path::Path::new(&slot).is_file());
        if let Some(ff) = ffmpeg {
            let out = dir.join("frame.png");
            let st = std::process::Command::new(ff)
                .args(["-y", "-v", "error", "-i"])
                .arg(&slot)
                .args(["-frames:v", "1"])
                .arg(&out)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::piped())
                .output()
                .unwrap();
            assert!(st.status.success(), "ffmpeg: {}", String::from_utf8_lossy(&st.stderr));
            assert!(out.is_file());
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}

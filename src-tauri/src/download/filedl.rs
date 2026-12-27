//! Файловые загрузки страниц (карточка duopulse-158): клик по ссылке на файл
//! (музыка, архив, документ) WebView2 раньше качал молча в системный Downloads
//! — файл рос в каталоге, но браузер не показывал ничего. Теперь каждая
//! контентная вкладка вешает on_download (build_tab_webview): старт загрузки
//! переносится в настроенный каталог «Загрузки» (тот же resolve_dir, что у
//! медиа-панели), регистрируется в FileDownloadService и эмитит filedl:started;
//! поток-поллинг меряет размер файла на диске (WebView2 пишет в целевой файл,
//! Chromium-вариант — рядом «.crdownload») и шлёт filedl:progress с байтами и
//! скоростью; итог — filedl:finished. UI зажигает индикатор загрузок в навбаре
//! и секцию «Файлы» панели «Скачать».
//!
//! Отмена файловой загрузки API wry не даёт (Requested умеет только запретить
//! старт) — кнопки отмены у файлов нет; итог прерывания приходит Finished
//! success=false («загрузка прервана»).
//!
//! Медиа-загрузки панели (yt-dlp) живут отдельно в DownloadService (модуль
//! выше) — у них свои события download:progress/finished.
//!
//! duopulse-287: «опасные» загрузки и тишина авто-загрузок WebView2.
//! Вердикт безопасности (SmartScreen) движок исполняет сам и молча (API
//! вердикта/промпта нет), двумя механиками: (1) жёсткое прерывание
//! MID-FLIGHT — INTERRUPTED с причиной FILE_MALICIOUS/FILE_BLOCKED_BY_
//! POLICY/FILE_SECURITY_CHECK_FAILED — wry в on_download знает лишь
//! success=false, причина терялась; (2) ЛИМБО живого кейса
//! (qpdf-12.4.3-mingw64.exe 07.12, History живого профиля: danger_type=1,
//! received=0, end_time=0, CANCELLED только при закрытии браузера) —
//! вердикт DANGEROUS держит тело без единого байта вечно, и, поскольку
//! DownloadStarting WebView2 поднимает только когда тело ПОШЛО (диагностика
//! 19.12 живым стендом), такая загрузка НЕВИДИМА встраивающему в принципе.
//! Сырой подписчик install_download_safety_watcher (main.rs) ловит обе:
//! StateChanged с причиной (1) и повисшую навигацию + ureq-HEAD-перепроверку
//! «это загрузка?» (2) — вердикт поднимается здесь как state=blocked +
//! filedl:blocked — UI показывает предупреждение уровня Chrome и решение
//! пользователя: «скачать всё равно» (filedl.force — повтор адреса МИМО
//! движка прямым ureq-потоком тем же сетевым путём, что и WebView2; API
//! «всё равно» у WebView2 нет) или «убрать» (filedl.dismiss). Авто-загрузки
//! без жеста после первой на страницу гасятся движком ДО создания элемента
//! (тишинг MultipleAutomaticDownloads), но движок спрашивает пермишен
//! MULTIPLE_AUTOMATIC_DOWNLOADS (wry/tauri не пробрасывают — потому молча
//! DENY): DuoPulse спрашивает пользователя, как Chrome (dlperm:asked —
//! бар в панели «Скачать», ответ — на сеанс по origin, см. main.rs).

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::Manager;

use crate::bridge::{self, BridgeEvent};

// --- типы контракта -----------------------------------------------------------

/// Одна файловая загрузка в filedl.status.
#[derive(Debug, Clone, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FileDlInfo {
    pub id: u64,
    /// Адрес, с которого качаем.
    pub url: String,
    /// Имя файла.
    pub file_name: String,
    /// Полный целевой путь.
    pub path: String,
    /// active | done | error | blocked (duopulse-287: вердикт безопасности).
    pub state: String,
    /// Принято байт (по факту на диске).
    pub received: u64,
    /// Скорость, байт/с (последний замер; 0 — не известно).
    pub speed: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FileDlStatusResult {
    /// Живые и последние файловые загрузки (свежие первыми).
    pub files: Vec<FileDlInfo>,
}

/// filedl:started — загрузка файла началась.
#[derive(Debug, Clone, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FileDlStarted {
    pub id: u64,
    pub url: String,
    pub file_name: String,
    pub path: String,
}

pub struct FileDlStartedEvent;

impl BridgeEvent for FileDlStartedEvent {
    const NAME: &'static str = "filedl:started";
    type Payload = FileDlStarted;
}

/// filedl:progress — живой прогресс (байты на диске и скорость).
#[derive(Debug, Clone, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FileDlProgress {
    pub id: u64,
    pub received: u64,
    pub speed: u64,
}

pub struct FileDlProgressEvent;

impl BridgeEvent for FileDlProgressEvent {
    const NAME: &'static str = "filedl:progress";
    type Payload = FileDlProgress;
}

/// filedl:finished — файловая загрузка завершилась (успех/прерывание).
#[derive(Debug, Clone, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FileDlFinished {
    pub id: u64,
    pub ok: bool,
    pub file_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

pub struct FileDlFinishedEvent;

impl BridgeEvent for FileDlFinishedEvent {
    const NAME: &'static str = "filedl:finished";
    type Payload = FileDlFinished;
}

/// filedl:blocked — движок прервал загрузку вердиктом безопасности
/// (duopulse-287): молчаливый гаситель WebView2 превращён в видимое
/// предупреждение + решение пользователя.
#[derive(Debug, Clone, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FileDlBlocked {
    pub id: u64,
    pub file_name: String,
    /// Короткая подпись вердикта (для панели/чипа).
    pub reason: String,
}

pub struct FileDlBlockedEvent;

impl BridgeEvent for FileDlBlockedEvent {
    const NAME: &'static str = "filedl:blocked";
    type Payload = FileDlBlocked;
}

/// dlperm:asked — сайт хочет качать файлы без жеста после первой на страницу
/// (duopulse-287): движок спрашивает пермишен MULTIPLE_AUTOMATIC_DOWNLOADS —
/// без обработчика авто-загрузки гасятся молча ДО создания элемента; DuoPulse
/// спрашивает пользователя, как Chrome (бар в панели «Скачать»).
#[derive(Debug, Clone, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DlPermAsked {
    /// Origin запрашивающей страницы (scheme://host[:port]).
    pub origin: String,
}

pub struct DlPermAskedEvent;

impl BridgeEvent for DlPermAskedEvent {
    const NAME: &'static str = "dlperm:asked";
    type Payload = DlPermAsked;
}

/// dlperm:resolved — решение бара (или таймаут): панель гасит строку.
#[derive(Debug, Clone, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DlPermResolved {
    pub origin: String,
    /// true — разрешено (запоминается на сеанс по origin), false — отказ.
    pub allowed: bool,
    /// true — решили таймаутом (не запоминаем: сайт переспросит, как Chrome).
    pub timed_out: bool,
}

pub struct DlPermResolvedEvent;

impl BridgeEvent for DlPermResolvedEvent {
    const NAME: &'static str = "dlperm:resolved";
    type Payload = DlPermResolved;
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DlPermResolveParams {
    /// true — «Разрешить», false — «Отказать».
    pub allow: bool,
}

// --- сервис ---------------------------------------------------------------------

/// Реестр файловых загрузок: живые и последние 12 (как задания DownloadService).
#[derive(Default)]
pub struct FileDownloadService {
    files: Mutex<HashMap<u64, FileDlInfo>>,
    next_id: AtomicU64,
}

impl FileDownloadService {
    /// Зарегистрировать загрузку; возвращает снапшот и держит реестр ≤12.
    fn begin(&self, url: &str, path: &std::path::Path) -> FileDlInfo {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst) + 1;
        let info = FileDlInfo {
            id,
            url: url.to_string(),
            file_name: path
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default(),
            path: path.display().to_string(),
            state: "active".into(),
            received: 0,
            speed: 0,
            error: None,
        };
        let mut files = self.files.lock().expect("filedl: лок не отравлен");
        files.insert(id, info.clone());
        trim(&mut files);
        info
    }

    /// Применить патч; снапшот None — задания нет (вытеснено тримом).
    fn update(&self, id: u64, patch: impl FnOnce(&mut FileDlInfo)) -> Option<FileDlInfo> {
        let mut files = self.files.lock().expect("filedl: лок не отравлен");
        files.get_mut(&id).map(|f| {
            patch(f);
            f.clone()
        })
    }

    /// Загрузка ещё жива?
    fn is_active(&self, id: u64) -> bool {
        self.files
            .lock()
            .expect("filedl: лок не отравлен")
            .get(&id)
            .map(|f| f.state == "active")
            .unwrap_or(false)
    }

    /// Итог по URL (wry отдаёт url, не id): первая активная с тем же адресом.
    fn finish(&self, url: &str, path: Option<&std::path::Path>, ok: bool) -> Option<FileDlInfo> {
        let mut files = self.files.lock().expect("filedl: лок не отравлен");
        let id = files
            .values()
            .find(|f| f.state == "active" && f.url == url)
            .map(|f| f.id)?;
        let f = files.get_mut(&id)?;
        f.state = if ok { "done".into() } else { "error".into() };
        f.speed = 0;
        if !ok {
            f.error = Some("загрузка прервана".into());
        }
        if let Some(p) = path {
            f.path = p.display().to_string();
            f.file_name = p
                .file_name()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| f.file_name.clone());
        }
        f.received = received_bytes(std::path::Path::new(&f.path)).max(f.received);
        Some(f.clone())
    }

    fn snapshot(&self) -> Vec<FileDlInfo> {
        let mut list: Vec<FileDlInfo> = self
            .files
            .lock()
            .expect("filedl: лок не отравлен")
            .values()
            .cloned()
            .collect();
        list.sort_by(|a, b| b.id.cmp(&a.id));
        list
    }

    fn path_of(&self, id: u64) -> Option<String> {
        self.files
            .lock()
            .expect("filedl: лок не отравлен")
            .get(&id)
            .map(|f| f.path.clone())
    }

    /// Патч по URL (id вердикт не несёт, сырой подписчик знает адрес):
    /// первая НЕ завершённая успешно загрузка с этим адресом (duopulse-287).
    fn update_by_url(&self, url: &str, patch: impl FnOnce(&mut FileDlInfo)) -> Option<FileDlInfo> {
        let mut files = self.files.lock().expect("filedl: лок не отравлен");
        let id = files
            .values()
            .find(|f| f.url == url && f.state != "done")
            .map(|f| f.id)?;
        files.get_mut(&id).map(|f| {
            patch(f);
            f.clone()
        })
    }

    /// Снапшот по id (filedl.force/dismiss).
    fn info_of(&self, id: u64) -> Option<FileDlInfo> {
        self.files
            .lock()
            .expect("filedl: лок не отравлен")
            .get(&id)
            .cloned()
    }

    /// Убрать запись (filedl.dismiss — «Убрать» у заблокированной/ошибки;
    /// файла на диске нет, гасим только строку панели и реестр).
    fn remove(&self, id: u64) -> Option<FileDlInfo> {
        self.files
            .lock()
            .expect("filedl: лок не отравлен")
            .remove(&id)
    }
}

/// Реестр держит последние 12 загрузок (панель показывает свежие).
fn trim(files: &mut HashMap<u64, FileDlInfo>) {
    if files.len() > 12 {
        let mut ids: Vec<u64> = files.keys().copied().collect();
        ids.sort_unstable();
        for id in ids.iter().take(files.len() - 12) {
            files.remove(id);
        }
    }
}

// --- hook вкладок ---------------------------------------------------------------

/// Ответ документа — загрузка (duopulse-343): критерий сырого подписчика
/// WebResourceResponseReceived (main.rs): навигация с таким ответом обратится
/// в загрузку, и её NavigationCompleted со сбоем — не ошибка сайта.
/// Content-Disposition: attachment; тип application/*, который Chromium не
/// отображает (PDF, JSON/XML-производные и скрипты открывает как текст;
/// остальное — zip, exe, docx, octet-stream — скачивает).
pub(crate) fn response_is_download(content_disposition: &str, content_type: &str) -> bool {
    let disposition = content_disposition.trim().to_ascii_lowercase();
    if disposition.starts_with("attachment") {
        return true;
    }
    let mime = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let Some((kind, subtype)) = mime.split_once('/') else {
        return false;
    };
    if kind != "application" {
        return false;
    }
    // Chromium открывает как документ/текст
    const SHOWN: [&str; 8] = [
        "pdf",
        "json",
        "xml",
        "xhtml+xml",
        "javascript",
        "x-javascript",
        "ecmascript",
        "x-www-form-urlencoded",
    ];
    !(SHOWN.contains(&subtype) || subtype.ends_with("+json") || subtype.ends_with("+xml"))
}

/// Обработчик on_download контентных вкладок (build_tab_webview): старт —
/// перенос в каталог «Загрузки» + регистрация + события; итог — снятие.
/// Всегда true (разрешить) — запрет файловых загрузок не предусмотрен.
/// tab — метка webview-источника: попап, чья навигация обратилась в загрузку,
/// закрывается сам (duopulse-284 — мёртвые about:blank после кнопок
/// «Скачать» из писем), у app-окон метки в реестре вкладок нет.
pub fn handle(
    app: &tauri::AppHandle,
    tab: Option<&str>,
    event: tauri::webview::DownloadEvent<'_>,
) -> bool {
    let service = app.state::<FileDownloadService>();
    match event {
        tauri::webview::DownloadEvent::Requested { url, destination } => {
            // каталог назначения — как у медиа-загрузок (настройка → Downloads);
            // не разрешился — качаем по умолчанию WebView2, но с индикатором
            let dir = crate::download::resolve_dir(None);
            let target = match &dir {
                Ok(dir) => {
                    let proposed = destination
                        .file_name()
                        .map(|s| s.to_string_lossy().into_owned())
                        .unwrap_or_default();
                    let name = file_name_of(&proposed);
                    unique_path(dir, &name)
                }
                Err(e) => {
                    eprintln!("[filedl] каталог загрузок не открыт ({e}) — путь WebView2");
                    destination.clone()
                }
            };
            *destination = target.clone();
            let info = service.begin(url.as_str(), &target);
            if let Some(tab) = tab {
                app.state::<crate::tabs::TabManager>()
                    .note_popup_download(app, tab);
            }
            let _ = bridge::emit::<FileDlStartedEvent>(
                app,
                &FileDlStarted {
                    id: info.id,
                    url: info.url.clone(),
                    file_name: info.file_name.clone(),
                    path: info.path.clone(),
                },
            );
            spawn_poller(app.clone(), info.id, target);
            true
        }
        tauri::webview::DownloadEvent::Finished { url, path, success } => {
            if let Some(info) = service.finish(url.as_str(), path.as_deref(), success) {
                let _ = bridge::emit::<FileDlFinishedEvent>(
                    app,
                    &FileDlFinished {
                        id: info.id,
                        ok: success,
                        file_name: info.file_name.clone(),
                        path: Some(info.path.clone()),
                    },
                );
            }
            true
        }
        _ => true,
    }
}

/// Поток-поллинг растущего файла: каждые 500 мс — размер на диске (целевой
/// файл либо «.crdownload»-сосед, максимум) и скорость по дельте; событие —
/// только при изменении размера. Выходит, когда загрузка перестала быть active.
fn spawn_poller(app: tauri::AppHandle, id: u64, path: std::path::PathBuf) {
    std::thread::spawn(move || {
        let service = app.state::<FileDownloadService>();
        let mut last_len = received_bytes(&path);
        let mut last_t = std::time::Instant::now();
        service.update(id, |f| f.received = last_len);
        loop {
            std::thread::sleep(std::time::Duration::from_millis(500));
            if !service.is_active(id) {
                return;
            }
            let len = received_bytes(&path);
            if len != last_len {
                let dt = last_t.elapsed().as_secs_f64();
                let speed = if dt > 0.05 {
                    ((len.saturating_sub(last_len)) as f64 / dt) as u64
                } else {
                    0
                };
                last_len = len;
                last_t = std::time::Instant::now();
                service.update(id, |f| {
                    f.received = len;
                    f.speed = speed;
                });
                let _ = bridge::emit::<FileDlProgressEvent>(
                    &app,
                    &FileDlProgress { id, received: len, speed },
                );
            }
        }
    });
}

/// Сколько байт уже на диске: WebView2 пишет в целевой файл; вариант
/// Chromium — рядом лежащий «<имя>.crdownload». Берём максимум по кандидатам.
fn received_bytes(path: &std::path::Path) -> u64 {
    let mut crdownload = path.as_os_str().to_os_string();
    crdownload.push(".crdownload");
    [path, std::path::Path::new(&crdownload)]
        .iter()
        .filter_map(|p| std::fs::metadata(p).ok())
        .map(|m| m.len())
        .max()
        .unwrap_or(0)
}

/// Имя файла для сохранения: чистое по правилам Windows; пустое/из точек —
/// «файл» (дефолт sanitize_filename «субтитры» тут не по смыслу).
fn file_name_of(proposed: &str) -> String {
    let clean = crate::download::sanitize_filename(proposed);
    let meaningful = !proposed.trim().trim_end_matches('.').is_empty();
    if meaningful {
        clean
    } else {
        "файл".into()
    }
}

/// Свободное имя: «база.расширение» занята → «база (2).расширение»…
fn unique_path(dir: &std::path::Path, name: &str) -> std::path::PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let stem = std::path::Path::new(name)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| name.to_string());
    let ext = std::path::Path::new(name)
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    for n in 2..1000 {
        let p = dir.join(format!("{stem} ({n}){ext}"));
        if !p.exists() {
            return p;
        }
    }
    first
}

// --- команды -------------------------------------------------------------------

/// filedl.status: живые и последние файловые загрузки (панель при открытии).
#[tauri::command]
pub fn filedl_status(app: tauri::AppHandle) -> FileDlStatusResult {
    FileDlStatusResult {
        files: app.state::<FileDownloadService>().snapshot(),
    }
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FileDlRevealParams {
    pub id: u64,
}

/// filedl.reveal: показать файл в Проводнике (/select).
#[tauri::command]
pub fn filedl_reveal(app: tauri::AppHandle, params: FileDlRevealParams) -> Result<(), String> {
    let path = app
        .state::<FileDownloadService>()
        .path_of(params.id)
        .ok_or("загрузка не найдена")?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer")
            .arg("/select,")
            .arg(&path)
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .spawn()
            .map_err(|e| format!("проводник: {e}"))?;
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        return Err("показ в проводнике — только Windows".into());
    }
    Ok(())
}

// --- вердикты безопасности и решение пользователя (duopulse-287) -----------------

/// Причины прерывания COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON, которыми движок
/// исполняет вердикт безопасности (значения — биндинги webview2-com):
/// остальное (сеть, диск, отмена пользователем) — не молчаливый гаситель,
/// его оформляет обычный путь wry («загрузка прервана»).
const SECURITY_INTERRUPTS: &[(i32, &str)] = &[
    (6, "файл признан опасным (проверка безопасности)"),
    (8, "загрузка запрещена политикой безопасности"),
    (9, "проверка безопасности не пройдена"),
];

/// Подпись вердикта безопасности по коду причины (None — не секьюрити).
pub fn security_interrupt_text(reason: i32) -> Option<&'static str> {
    SECURITY_INTERRUPTS
        .iter()
        .find(|(code, _)| *code == reason)
        .map(|(_, text)| *text)
}

/// Разрешён ли «скачать всё равно»: решение имеет смысл для заблокированной
/// или ошибочной записи (активную качает движок, готовая уже есть).
fn can_force(state: &str) -> bool {
    state == "blocked" || state == "error"
}

/// Вердикт безопасности из сырого подписчика StateChanged (main.rs): запись
/// переводится в state=blocked с подписью причины + filedl:blocked — UI
/// показывает предупреждение уровня Chrome и кнопки решения вместо
/// молчаливого гашения. Порядок с finish() wry не важен: подписчик гасит
/// активную запись раньше (тогда finish по URL её уже не найдёт — дубликата
/// filedl:finished не будет) либо поднимает error в blocked после.
pub fn note_interrupted(app: &tauri::AppHandle, url: &str, reason: i32) {
    let Some(text) = security_interrupt_text(reason) else { return };
    let Some(info) = app.state::<FileDownloadService>().update_by_url(url, |f| {
        f.state = "blocked".into();
        f.speed = 0;
        f.error = Some(text.into());
    }) else {
        return;
    };
    println!("[filedl] вердикт безопасности: {} — {}", info.file_name, text);
    let _ = bridge::emit::<FileDlBlockedEvent>(
        app,
        &FileDlBlocked {
            id: info.id,
            file_name: info.file_name.clone(),
            reason: text.into(),
        },
    );
}

/// Лимбо вердикта (duopulse-287, чекер повисшей навигации в main.rs):
/// SB-«опасная» загрузка невидима встраивающему (DownloadStarting не
/// поднимается без тела) — чекер HEAD-перепроверил адрес как загрузку и
/// поднимает ЗДЕСЬ запись с решением пользователя. Запись живёт обычной
/// жизнью filedl (панель «Скачать», чип, «скачать всё равно», «Убрать»);
/// опоздавшая настоящая загрузка самолечением её уберёт (remove_entry_if_
/// blocked). Возвращает id записи.
pub fn note_limbo(app: &tauri::AppHandle, url: &str, name_hint: Option<String>) -> u64 {
    let Ok(dir) = crate::download::resolve_dir(None) else {
        return 0;
    };
    let proposed = name_hint
        .filter(|n| !n.trim().is_empty())
        .or_else(|| {
            url::Url::parse(url)
                .ok()
                .and_then(|u| u.path_segments().and_then(|s| s.last().map(|s| s.to_string())))
        })
        .unwrap_or_default();
    let name = file_name_of(&proposed);
    let target = unique_path(&dir, &name);
    let service = app.state::<FileDownloadService>();
    let info = service.begin(url, &target);
    service.update(info.id, |f| {
        f.state = "blocked".into();
        f.error = Some("движок не отдал файл (обычно — вердикт безопасности)".into());
    });
    println!("[filedl] лимбо вердикта безопасности: {name} — {url}");
    let _ = bridge::emit::<FileDlStartedEvent>(
        app,
        &FileDlStarted {
            id: info.id,
            url: info.url.clone(),
            file_name: info.file_name.clone(),
            path: info.path.clone(),
        },
    );
    let _ = bridge::emit::<FileDlBlockedEvent>(
        app,
        &FileDlBlocked {
            id: info.id,
            file_name: info.file_name.clone(),
            reason: "движок не отдал файл (обычно — вердикт безопасности)".into(),
        },
    );
    info.id
}

/// Есть ли ИДУЩАЯ СЕЙЧАС загрузка с этим адресом (для чекера лимбо;
/// завершённые/blocked не считаем — повтор того же адреса это новая загрузка).
pub fn has_active_url(app: &tauri::AppHandle, url: &str) -> bool {
    app.state::<FileDownloadService>()
        .files
        .lock()
        .expect("filedl: лок не отравлен")
        .values()
        .any(|f| f.url == url && f.state == "active")
}

/// Самолечение ложного лимбо (медленный сервер опоздал настоящей загрузкой):
/// погасить blocked-запись чекера; форсированные (done) и настоящие
/// (active/error) записи не трогаем.
pub fn remove_entry_if_blocked(app: &tauri::AppHandle, id: u64) {
    let service = app.state::<FileDownloadService>();
    if let Some(info) = service.info_of(id) {
        if info.state == "blocked" {
            service.remove(id);
        }
    }
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FileDlForceParams {
    pub id: u64,
}

/// filedl.force — «скачать всё равно» (duopulse-287): API «всё равно» у
/// WebView2 нет, повтор адреса идёт МИМО движка прямым ureq-потоком тем же
/// сетевым путём, что и WebView2 (локальный SOCKS5-роутер, паттерн самофетча
/// $replace/favicon), в тот же целевой путь. Прогресс — filedl:progress,
/// итог — filedl:finished; осознанное решение обязан принять пользователь
/// явным кликом по кнопке в панели — само движение не поднимается.
#[tauri::command]
pub fn filedl_force(app: tauri::AppHandle, params: FileDlForceParams) -> Result<(), String> {
    let service = app.state::<FileDownloadService>();
    let info = service.info_of(params.id).ok_or("загрузка не найдена")?;
    if !can_force(&info.state) {
        return Err("скачать всё равно можно только для заблокированной загрузки".into());
    }
    service.update(params.id, |f| {
        f.state = "active".into();
        f.received = 0;
        f.speed = 0;
        f.error = None;
    });
    // старт-событие тем же id: панель переводит строку в «активную»,
    // чип/кольцо навбара — в живой прогресс (стрелка летит к кнопке)
    let _ = bridge::emit::<FileDlStartedEvent>(
        &app,
        &FileDlStarted {
            id: info.id,
            url: info.url.clone(),
            file_name: info.file_name.clone(),
            path: info.path.clone(),
        },
    );
    let url = info.url.clone();
    let path = std::path::PathBuf::from(&info.path);
    let id = info.id;
    std::thread::spawn(move || force_fetch(app, id, url, path));
    Ok(())
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FileDlDismissParams {
    pub id: u64,
}

/// filedl.dismiss — убрать запись о заблокированной/ошибочной загрузке
/// (кнопка «Убрать»): панель и реестр чистим, на диске файла нет.
#[tauri::command]
pub fn filedl_dismiss(app: tauri::AppHandle, params: FileDlDismissParams) -> Result<(), String> {
    app.state::<FileDownloadService>()
        .remove(params.id)
        .map(|_| ())
        .ok_or_else(|| "загрузка не найдена".into())
}

/// ureq-поток повтора (filedl.force): качает в «<путь>.part», по успеху
/// целевой файл заменяется (обрезков с окончательным именем не оставляем);
/// прогресс ~раз в 500 мс — filedl:progress, итог — filedl:finished.
fn force_fetch(app: tauri::AppHandle, id: u64, url: String, path: std::path::PathBuf) {
    use std::io::Read;
    let fail = |app: &tauri::AppHandle, id: u64, text: String| {
        let Some(info) = app.state::<FileDownloadService>().update(id, |f| {
            f.state = "error".into();
            f.speed = 0;
            f.error = Some(text.clone());
        }) else {
            return;
        };
        let _ = bridge::emit::<FileDlFinishedEvent>(
            app,
            &FileDlFinished {
                id,
                ok: false,
                file_name: info.file_name.clone(),
                path: Some(info.path.clone()),
            },
        );
    };
    // сетевой путь — как у WebView2: локальный SOCKS5-роутер, когда поднят и
    // адрес не локальный (паттерн самофетча $replace/favicon; yt-dlp-исключение
    // 118 сюда не относится — файловый повтор повторяет путь браузера)
    let socks_port = app
        .try_state::<Option<crate::vpn::router::Router>>()
        .and_then(|r| r.inner().as_ref().map(crate::vpn::router::Router::port))
        .filter(|_| {
            url::Url::parse(&url)
                .ok()
                .and_then(|u| u.host_str().map(|h| h.to_string()))
                .map(|h| !crate::proxy::is_local_host(&h))
                .unwrap_or(true)
        });
    let mut builder = ureq::AgentBuilder::new()
        .timeout_connect(std::time::Duration::from_secs(15))
        .timeout_read(std::time::Duration::from_secs(60));
    if let Some(port) = socks_port {
        if let Ok(proxy) = ureq::Proxy::new(format!("socks5://127.0.0.1:{port}")) {
            builder = builder.proxy(proxy);
        }
    }
    let resp = match builder
        .build()
        .get(&url)
        // повтор Core идентифицируем честно (UA с Mozilla-префиксом — не
        // блокируют CDN, хвост DuoPulse отличает повтор от движка)
        .set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) DuoPulse")
        .call()
    {
        Ok(r) => r,
        Err(e) => {
            fail(&app, id, format!("скачать всё равно: {e}"));
            return;
        }
    };
    let mut tmp = path.clone().into_os_string();
    tmp.push(".part");
    let tmp = std::path::PathBuf::from(tmp);
    let mut file = match std::fs::File::create(&tmp) {
        Ok(f) => f,
        Err(e) => {
            fail(&app, id, format!("создать {}: {e}", tmp.display()));
            return;
        }
    };
    let mut reader = resp.into_reader();
    let mut buf = vec![0u8; 64 * 1024];
    let mut done: u64 = 0;
    let mut last_t = std::time::Instant::now();
    let mut last_done: u64 = 0;
    loop {
        let n = match reader.read(&mut buf) {
            Ok(n) => n,
            Err(e) => {
                let _ = std::fs::remove_file(&tmp);
                fail(&app, id, format!("скачать всё равно: чтение: {e}"));
                return;
            }
        };
        if n == 0 {
            break;
        }
        if std::io::Write::write_all(&mut file, &buf[..n]).is_err() {
            let _ = std::fs::remove_file(&tmp);
            fail(&app, id, "скачать всё равно: запись на диск".into());
            return;
        }
        done += n as u64;
        let dt = last_t.elapsed();
        if dt.as_millis() >= 500 {
            let speed = if dt.as_secs_f64() > 0.05 {
                ((done - last_done) as f64 / dt.as_secs_f64()) as u64
            } else {
                0
            };
            app.state::<FileDownloadService>().update(id, |f| {
                f.received = done;
                f.speed = speed;
            });
            let _ = bridge::emit::<FileDlProgressEvent>(&app, &FileDlProgress { id, received: done, speed });
            last_t = std::time::Instant::now();
            last_done = done;
        }
    }
    // обрезок прерванной попытки движка (если был) заменяем итоговым файлом
    let _ = std::fs::remove_file(&path);
    if let Err(e) = std::fs::rename(&tmp, &path) {
        let _ = std::fs::remove_file(&tmp);
        fail(&app, id, format!("переименовать в {}: {e}", path.display()));
        return;
    }
    let Some(info) = app.state::<FileDownloadService>().update(id, |f| {
        f.state = "done".into();
        f.received = done;
        f.speed = 0;
        f.error = None;
    }) else {
        return;
    };
    let _ = bridge::emit::<FileDlFinishedEvent>(
        &app,
        &FileDlFinished {
            id,
            ok: true,
            file_name: info.file_name.clone(),
            path: Some(info.path.clone()),
        },
    );
}

// --- пермишен авто-загрузок MULTIPLE_AUTOMATIC_DOWNLOADS (duopulse-287) --------
// COM-подписка PermissionRequested и Deferral — install_download_safety_watcher
// (main.rs); здесь — состояние ожидания, решения по origin и команды панели.

/// Ожидающий пермишен (паттерн PendingAuth в auth.rs: COM-объекты не
/// агильные, решение — на главном потоке; доступ к полям — методами:
/// Rust-2021 точечно захватывает поле замыканием).
#[cfg(windows)]
pub(crate) struct PendingDlPerm {
    pub(crate) args: crate::auth::ComSend<
        webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2PermissionRequestedEventArgs,
    >,
    pub(crate) deferral:
        crate::auth::ComSend<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Deferral>,
    pub(crate) origin: String,
    pub(crate) asked_at: std::time::Instant,
}

#[cfg(windows)]
impl PendingDlPerm {
    pub(crate) fn args(
        &self,
    ) -> &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2PermissionRequestedEventArgs {
        &self.args.0
    }
    pub(crate) fn deferral(
        &self,
    ) -> &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Deferral {
        &self.deferral.0
    }
}

#[cfg(windows)]
pub(crate) fn dlperm_pending_lock() -> std::sync::MutexGuard<'static, Option<PendingDlPerm>> {
    static PENDING: std::sync::Mutex<Option<PendingDlPerm>> = std::sync::Mutex::new(None);
    PENDING.lock().unwrap_or_else(|p| p.into_inner())
}

/// Решения «Разрешить/Отказать» по origin на сеанс (Chrome спрашивает раз
/// на сайт; живёт до выхода из браузера). Vec — HashMap::new не const для
/// static.
#[cfg(windows)]
pub(crate) fn dlperm_decisions_lock() -> std::sync::MutexGuard<'static, Vec<(String, bool)>> {
    static DECISIONS: std::sync::Mutex<Vec<(String, bool)>> = std::sync::Mutex::new(Vec::new());
    DECISIONS.lock().unwrap_or_else(|p| p.into_inner())
}

/// Origin страницы по URI пермишена (scheme://host[:port]).
#[cfg(windows)]
pub(crate) fn dlperm_origin(uri: &str) -> String {
    url::Url::parse(uri)
        .map(|u| u.origin().ascii_serialization())
        .unwrap_or_else(|_| uri.to_string())
}

/// Применить решение: Some(allow) — клик пользователя (запоминается на
/// сеанс по origin), None — таймаут (отказ без запоминания, сайт
/// переспросит). COM-вызовы — на главном потоке (run_on_main_thread),
/// событие dlperm:resolved гасит бар панели.
#[cfg(windows)]
pub(crate) fn resolve_dlperm(app: &tauri::AppHandle, allow: Option<bool>) {
    let Some(pending) = dlperm_pending_lock().take() else {
        return;
    };
    let allow_state = allow.unwrap_or(false);
    let origin = pending.origin.clone();
    if let Some(a) = allow {
        let mut decisions = dlperm_decisions_lock();
        decisions.retain(|(o, _)| o != &origin);
        decisions.push((origin.clone(), a));
    }
    let res = app.run_on_main_thread(move || unsafe {
        let state = if allow_state {
            webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PERMISSION_STATE_ALLOW
        } else {
            webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PERMISSION_STATE_DENY
        };
        if let Err(e) = pending.args().SetState(state) {
            eprintln!("[filedl] SetState пермишена: {e}");
        }
        if let Err(e) = pending.deferral().Complete() {
            eprintln!("[filedl] Complete деферрала пермишена: {e}");
        }
    });
    if let Err(e) = res {
        eprintln!("[filedl] run_on_main_thread не встал в очередь: {e}");
    }
    let _ = bridge::emit::<DlPermResolvedEvent>(
        app,
        &DlPermResolved {
            origin,
            allowed: allow_state,
            timed_out: allow.is_none(),
        },
    );
}

/// filedl.permissionStatus: висящий запрос авто-загрузок (панель
/// перерисовывает бар при открытии и перезагрузке UI-webview).
#[cfg(windows)]
#[tauri::command]
pub fn filedl_permission_status() -> Option<DlPermAsked> {
    dlperm_pending_lock()
        .as_ref()
        .map(|p| DlPermAsked {
            origin: p.origin.clone(),
        })
}

/// filedl.permissionResolve: решение бара «{сайт} хочет скачивать
/// несколько файлов автоматически» («Разрешить»/«Отказать»).
#[cfg(windows)]
#[tauri::command]
pub fn filedl_permission_resolve(app: tauri::AppHandle, params: DlPermResolveParams) {
    resolve_dlperm(&app, Some(params.allow));
}

#[cfg(test)]
mod tests {
    use super::*;

    /// duopulse-343: ответ документа — загрузка (attachment / «бинарный»
    /// application/*); отображаемые Chromium типы (PDF, JSON, XML, скрипты,
    /// текст, картинки) загрузкой не считаются.
    #[test]
    fn response_is_download_matches_chromium() {
        assert!(response_is_download(
            "attachment; filename=\"a.bin\"",
            "application/octet-stream"
        ));
        assert!(
            response_is_download("ATTACHMENT; filename*=UTF-8''%D0%B2.bin", "application/pdf"),
            "attachment приоритетен над отображаемым типом"
        );
        assert!(response_is_download("", "application/octet-stream"));
        assert!(
            response_is_download("", "Application/ZIP; charset=binary"),
            "регистр и параметры типа не мешают"
        );
        assert!(response_is_download(
            "",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        ));
        assert!(response_is_download("", "application/wasm"));
        assert!(!response_is_download("inline; filename=a.pdf", "application/pdf"));
        assert!(
            !response_is_download("inline; filename=\"attachment.pdf\"", "application/pdf"),
            "attachment в параметре inline — не признак"
        );
        assert!(!response_is_download("", "application/json"));
        assert!(!response_is_download("", "application/manifest+json; charset=utf-8"));
        assert!(!response_is_download("", "application/rss+xml"));
        assert!(!response_is_download("", "application/javascript"));
        assert!(!response_is_download("", "text/html; charset=utf-8"));
        assert!(!response_is_download("", "image/png"));
        assert!(!response_is_download("", ""), "без типа решает движок (сниффинг) — не мешаем");
    }

    #[test]
    fn file_name_of_sanitizes_and_defaults() {
        assert_eq!(file_name_of("трек: лучший?"), "трек_ лучший_");
        assert_eq!(file_name_of("  ...  "), "файл");
        assert_eq!(file_name_of(""), "файл");
    }

    #[test]
    fn unique_path_avoids_collision_with_extension() {
        let dir = std::env::temp_dir().join(format!("duopulse-fdl-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let p1 = unique_path(&dir, "song.mp3");
        assert_eq!(p1, dir.join("song.mp3"));
        std::fs::write(&p1, "x").unwrap();
        let p2 = unique_path(&dir, "song.mp3");
        assert_eq!(p2, dir.join("song (2).mp3"));
        // без расширения — тоже работает
        std::fs::write(dir.join("README"), "x").unwrap();
        assert_eq!(unique_path(&dir, "README"), dir.join("README (2)"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn received_bytes_takes_max_of_candidates() {
        let dir = std::env::temp_dir();
        let base = dir.join(format!("duopulse-fdl-len-{}.bin", std::process::id()));
        let cr = dir.join(format!("duopulse-fdl-len-{}.bin.crdownload", std::process::id()));
        std::fs::write(&base, "12345").unwrap();
        std::fs::write(&cr, "1234567890").unwrap();
        assert_eq!(received_bytes(&base), 10);
        let _ = std::fs::remove_file(&base);
        let _ = std::fs::remove_file(&cr);
        assert_eq!(received_bytes(&base), 0);
    }

    #[test]
    fn service_lifecycle_and_trim() {
        let svc = FileDownloadService::default();
        let dir = std::path::Path::new("D:\\dl");
        let a = svc.begin("https://a.example/x.mp3", &dir.join("x.mp3"));
        assert_eq!(a.state, "active");
        svc.update(a.id, |f| {
            f.received = 100;
            f.speed = 50;
        });
        let done = svc.finish("https://a.example/x.mp3", None, true).expect("найдена");
        assert_eq!(done.state, "done");
        assert_eq!(done.received, 100);
        // повторный finish того же URL — уже не активен, None
        assert!(svc.finish("https://a.example/x.mp3", None, true).is_none());
        // прерывание: state=error с причиной
        let b = svc.begin("https://b.example/y.zip", &dir.join("y.zip"));
        let failed = svc.finish("https://b.example/y.zip", None, false).expect("найдена");
        assert_eq!(failed.state, "error");
        assert_eq!(failed.error.as_deref(), Some("загрузка прервана"));
        // трим до 12: 13-я загрузка вытесняет первую
        for i in 0..13 {
            svc.begin(&format!("https://c.example/{i}"), &dir.join(format!("c{i}")));
        }
        assert_eq!(svc.snapshot().len(), 12);
        assert!(svc.path_of(a.id).is_none());
        assert_eq!(svc.snapshot()[0].id, b.id + 13);
    }

    #[test]
    fn security_interrupt_text_maps_verdicts_only() {
        // коды из COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON (binдинги webview2-com)
        assert!(security_interrupt_text(6).is_some()); // FILE_MALICIOUS
        assert!(security_interrupt_text(8).is_some()); // FILE_BLOCKED_BY_POLICY
        assert!(security_interrupt_text(9).is_some()); // FILE_SECURITY_CHECK_FAILED
        // сеть/диск/отмена — НЕ секьюрити: обычный путь wry «загрузка прервана»
        assert!(security_interrupt_text(2).is_none()); // FILE_ACCESS_DENIED
        assert!(security_interrupt_text(12).is_none()); // NETWORK_FAILED
        assert!(security_interrupt_text(40).is_none()); // USER_CANCELED
    }

    #[test]
    fn update_by_url_marks_blocked_and_skips_done() {
        let svc = FileDownloadService::default();
        let dir = std::path::Path::new("D:\\dl");
        let a = svc.begin("https://x.example/tool.exe", &dir.join("tool.exe"));
        // вердикт по адресу: запись (может быть уже error от finish wry)
        let blocked = svc
            .update_by_url("https://x.example/tool.exe", |f| {
                f.state = "blocked".into();
                f.error = Some("файл признан опасным (проверка безопасности)".into());
            })
            .expect("найдена");
        assert_eq!(blocked.state, "blocked");
        assert!(blocked.error.is_some());
        // готовая запись с тем же адресом вердиктом не трогается
        svc.update(a.id, |f| f.state = "done".into());
        assert!(svc.update_by_url("https://x.example/tool.exe", |f| f.state = "blocked".into()).is_none());
        // чужой адрес — None
        assert!(svc.update_by_url("https://y.example/", |f| f.state = "blocked".into()).is_none());
    }

    #[test]
    fn force_and_dismiss_guards() {
        assert!(can_force("blocked"));
        assert!(can_force("error"));
        assert!(!can_force("active"));
        assert!(!can_force("done"));
        let svc = FileDownloadService::default();
        let dir = std::path::Path::new("D:\\dl");
        let a = svc.begin("https://x.example/a.bin", &dir.join("a.bin"));
        assert_eq!(svc.info_of(a.id).expect("снапшот").state, "active");
        // dismiss убирает запись полностью (снапшот/строку панели)
        let removed = svc.remove(a.id).expect("убрана");
        assert_eq!(removed.id, a.id);
        assert!(svc.info_of(a.id).is_none());
        assert!(svc.remove(a.id).is_none());
    }
}

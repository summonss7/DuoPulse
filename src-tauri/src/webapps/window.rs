//! Окно установленного приложения (этап 2 duopulse-243, карточка 249):
//! ярлык .lnk с аргументом `--duopulse-app=<id>` (этап 1) поднимает ОТДЕЛЬНОЕ
//! окно без хрома браузера — контент-вебview на всю площадь, но с полной
//! машинерией DuoPulse внутри (блокировщик, дуо-субтитры, загрузки, пароли):
//! тот же конструктор, что у вкладок (tabs::build_tab_webview +
//! install_content_handlers с меткой `app-<id>`), релэйаут на Resized.
//! Панелей хрома в окне приложения нет — правило порядка создания слоёв
//! (спайк 086) не применяется, композитору не с чем конфликтовать.
//!
//! Запуск: холодный старт с аргументом создаёт ТОЛЬКО app-окно (main-окно и
//! TabManager не поднимаются — main.rs); при живом экземпляре аргумент
//! приходит колбэком single-instance и открывает окно в живом процессе;
//! окно того же id уже открыто — просто фокус (как вкладка Chrome-приложения).
//! Закрытие окон — как у Chrome: app-окно не гасит браузер, main не гасит
//! app-окна, последнее закрытое окно завершает процесс (Tauri поднимает
//! ExitRequested, когда окон не осталось — стандартное поведение, зафиксировано
//! e2e-стендом e2e/webapps/install-smoke.mjs).
//!
//! Заголовок окна: стартовый — имя приложения из стора, дальше — заголовок
//! документа (TabManager::on_title маршрутизирует и на app-окна). Иконка
//! окна — WM_SETICON из .ico в профиле (см. load_window_icon) + свойства
//! AppUserModel окна (duopulse-255): AUMID + RelaunchIconResource/Command/
//! DisplayName — таскбар показывает кнопку приложения с иконкой сайта
//! (кнопка была с иконкой exe — MVP-ограничение этапа 249: Windows
//! группирует по процессу, WM_SETICON её не переопределяет; окно со своим
//! AUMID живёт своей группой, как у Chrome). Масштаб и геометрия окна —
//! webapps/appstate.rs (переживают перезапуск, «⋮»-меню — webapps/menu.rs).
//! MVP-решения: история/сессия app-окон не пишутся (TabManager метку не
//! знает), custom titlebar — не этот этап.

use std::collections::HashMap;
use std::sync::Mutex;

use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl, WindowEvent};

/// Метка окна/webview приложения: `app-<id>` — окно и его единственный
/// webview делят метку (как main), TabManager::on_title узнаёт свои по ней.
pub fn label_of(id: &str) -> String {
    format!("app-{id}")
}

/// Аргумент запуска приложения из argv: `--duopulse-app=<id>` (холодный
/// старт — std::env::args, второй экземпляр — argv колбэка single-instance).
/// Свой разбор: shell_arg_url (main.rs) смотрит только на файлы ассоциаций
/// (PDF/видео) и флаги пропускает. Пустой id — не аргумент приложения.
pub fn app_arg<I: IntoIterator<Item = String>>(args: I) -> Option<String> {
    const PREFIX: &str = "--duopulse-app=";
    args.into_iter()
        .skip(1) // argv[0] — путь к программе
        .find_map(|a| a.strip_prefix(PREFIX).map(str::to_string))
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty())
}

/// Полный размер окна в логических пикселях (как tabs::window_logical_size).
fn logical_size(window: &tauri::Window<tauri::Wry>) -> LogicalSize<f64> {
    let scale = window.scale_factor().unwrap_or(1.0);
    window
        .inner_size()
        .unwrap_or_default()
        .to_logical::<f64>(scale)
}

/// Контент app-окна растягивается на всю площадь (Resized). Свёрнутое окно
/// пропускаем (duopulse-195): минимизация даёт клиентский размер 0×0,
/// перестановка в нуль устранила бы геометрию зря — restore присылает живой
/// размер и растянет контент здесь же.
fn relayout(app: &AppHandle, label: &str) {
    let Some(window) = app.get_window(label) else {
        return;
    };
    let full = logical_size(&window);
    if full.width <= 0.0 || full.height <= 0.0 {
        return;
    }
    if let Some(webview) = app.get_webview(label) {
        webview.set_position(LogicalPosition::new(0.0, 0.0)).ok();
        webview.set_size(full).ok();
    }
}

/// Открытые окна приложений: (id, label) + текущий адрес каждого (для
/// «Скопировать ссылку»/«Открыть в DuoPulse» меню приложения duopulse-255).
/// Регистрируется через app.manage; запись вычеркивается по
/// WindowEvent::Destroyed (prune подчищает ошибку прошлого — окно,
/// закрытое мимо события).
#[derive(Default)]
pub struct AppWindows {
    windows: Mutex<Vec<(String, String)>>,
    urls: Mutex<HashMap<String, String>>,
}

impl AppWindows {
    /// Открыть окно приложения: существующее — фокус, нового — создание.
    /// Геометрия/масштаб — из webapps/appstate.rs (пережили прошлый запуск).
    /// Вызывать только вне потока цикла событий (add_child — блокирующий
    /// round-trip, см. tabs::open): async-команды bridge, таска
    /// single-instance, фоновый поток холодного старта.
    pub fn open(&self, app: &AppHandle, id: &str) -> Result<(), String> {
        let row = app
            .state::<std::sync::Arc<crate::webapps::WebAppsStore>>()
            .get(id)?
            .ok_or_else(|| "приложение не найдено в сторе".to_string())?;
        self.open_row(app, row, true)
    }

    /// «Открыть в новом окне» из контекстного меню закладки (duopulse-268,
    /// жалоба «в избранном где переименовать/удалить — сделай открыть в новом
    /// окне и в новой вкладке»): окно приложения по той же механике, но сайт
    /// НЕ установлен webapp'ом — строка роу существует только в памяти, без
    /// ярлыков/AUMID таскбара и сохранения геометрии. Сайт, уже установленный
    /// приложением (тот же app_id(url)), открывается его настоящим окном;
    /// повторное открытие той же закладки — фокус существующего окна.
    pub fn open_ephemeral(&self, app: &AppHandle, url: &str, title: &str) -> Result<(), String> {
        let parsed = tauri::Url::parse(url).map_err(|e| format!("адрес закладки: {e}"))?;
        if parsed.scheme() != "http" && parsed.scheme() != "https" {
            return Err(format!("«{url}» — не адрес сайта"));
        }
        let id = crate::webapps::app_id(&parsed.to_string());
        if let Some(row) = app
            .state::<std::sync::Arc<crate::webapps::WebAppsStore>>()
            .get(&id)
            .ok()
            .flatten()
        {
            return self.open_row(app, row, true);
        }
        let name = {
            let t = title.trim();
            if !t.is_empty() {
                t.to_string()
            } else {
                parsed
                    .host_str()
                    .unwrap_or_default()
                    .trim_start_matches("www.")
                    .to_string()
            }
        };
        self.open_row(
            app,
            crate::webapps::WebAppRow {
                id,
                url: parsed.to_string(),
                name,
                icon: String::new(),
                manifest: String::new(),
                created_at: crate::webapps::now_ms(),
            },
            false,
        )
    }

    /// Общее тело открытия окна: established — сайт установлен webapp'ом
    /// (иконка окна, AUMID/Relaunch таскбара, сохранение геометрии закрытия);
    /// false — ephemeral-окно закладки (duopulse-268): иконка процесса,
    /// обычная группа таскбара, геометрия не пишется.
    fn open_row(
        &self,
        app: &AppHandle,
        row: crate::webapps::WebAppRow,
        established: bool,
    ) -> Result<(), String> {
        let id = row.id.clone();
        let url = tauri::Url::parse(&row.url).map_err(|e| format!("адрес приложения: {e}"))?;
        let label = label_of(&id);
        if let Some(window) = app.get_window(&label) {
            // уже открыто — фокус (повторный запуск ярлыка при живом окне)
            window
                .set_focus()
                .map_err(|e| format!("фокус окна приложения: {e}"))?;
            return Ok(());
        }
        self.prune(app);
        let saved = app.state::<crate::webapps::appstate::AppStateStore>().get(&id);
        // Обычные нативные декорации (MVP): свой titlebar — не этот этап.
        // Прежние позиция/размер — LogicalPosition/LogicalSize (как у
        // Chrome: приложение открывается там, где его закрыли).
        let mut builder = tauri::WindowBuilder::new(app, &label)
            .title(row.name.clone())
            .min_inner_size(400.0, 300.0)
            .resizable(true);
        if let Some(g) = &saved {
            if g.width > 0.0 && g.height > 0.0 {
                builder = builder.position(g.x, g.y).inner_size(g.width, g.height);
            } else {
                builder = builder.inner_size(1280.0, 860.0);
            }
        } else {
            builder = builder.inner_size(1280.0, 860.0);
        }
        let window = builder
            .build()
            .map_err(|e| format!("создание окна приложения: {e}"))?;
        // Сохранённая позиция могла остаться за отключённым монитором —
        // окно, которого не видно ни на одном, возвращаем на основной
        if window.current_monitor().ok().flatten().is_none() {
            if let Ok(Some(primary)) = app.primary_monitor() {
                let pos = primary.position();
                let size = primary.size().to_logical::<f64>(window.scale_factor().unwrap_or(1.0));
                let _ = window.set_position(LogicalPosition::new(
                    pos.x as f64 + (size.width - 1280.0) / 2.0,
                    pos.y as f64 + (size.height - 860.0) / 2.0,
                ));
            }
        }
        {
            let mut windows = self.windows.lock().expect("webapps: лок не отравлен");
            windows.push((id.to_string(), label.clone()));
        }
        {
            let mut urls = self.urls.lock().expect("webapps: лок не отравлен");
            urls.insert(label.clone(), row.url.clone());
        }
        // Иконка окна — до подписки на события: Destroyed приберёт HICON'ы.
        // Title bar/Alt-Tab — WM_SETICON (load_window_icon), кнопка таскбара
        // — System.AppUserModel.RelaunchIconResource (set_window_app_props):
        // без AUMID Windows рисует в таскбаре иконку процесса (exe), WM_SETICON
        // её не переопределяет (находка этапа 249); окно со своим AUMID живёт
        // своей группой таскбара — как app-окна Chrome. Ephemeral (icon="")
        // — иконка процесса; AUMID/Relaunch не назначаем: ярлыка нет.
        let icons = load_window_icon(&window, &row);
        // AUMID + Relaunch-свойства окна (duopulse-255): кнопка таскбара —
        // иконка сайта, своя группа/превью-запуск (как app-окна Chrome).
        if established {
            let _ = set_window_app_props(&window, &id, &row);
        }
        // Контент на всю площадь; Destroyed вычеркивает запись менеджера,
        // CloseRequested запоминает геометрию закрытия (appstate; ephemeral
        // не пишет — стор не для одноразовых окон), Destroyed прибирает
        // HICON'ы.
        let app_ev = app.clone();
        let label_ev = label.clone();
        let id_ev = id.to_string();
        window.on_window_event(move |event| match event {
            WindowEvent::Resized(_) => relayout(&app_ev, &label_ev),
            WindowEvent::CloseRequested { .. } => {
                if established {
                    save_geometry_on_close(&app_ev, &id_ev, &label_ev);
                }
            }
            WindowEvent::Destroyed => {
                app_ev.state::<AppWindows>().unregister(&label_ev);
                // Popup-окна приложения (duopulse-322) закрываются вместе с ним.
                crate::popup::close_of(&app_ev, &label_ev);
                unsafe { destroy_icons(icons) };
            }
            _ => {},
        });
        // Тот же конструктор, что у вкладок: content-бандл (блокировщик,
        // субтитры, переводы, пароли, загрузки), трекинг URL/заголовка
        // (TabManager метку app-<id> не знает — on_title уходит маршрутом
        // AppWindows), аргументы окружения старта. app_mode=true — маркер
        // __DUOPULSE_APP__ первым скриптом: бандл поднимает кнопку «⋮»
        // меню приложения и Ctrl-зум (duopulse-255).
        // Отложенный старт (duopulse-337): webview рождается на about:blank, на
        // адрес приложения его ведёт замыкание with_webview ПОСЛЕ обработчиков —
        // первый запрос с Chrome-идентичностью (та же схема, что у вкладок
        // tabs::spawn_webview и popup::open). Родовой about:blank адрес окна
        // не подменяет (AppWindows::note_url).
        let deferred = crate::tabs::deferred_start(&url, false);
        let start = WebviewUrl::External(if deferred {
            Url::parse("about:blank").expect("about:blank — валидный URL")
        } else {
            url.clone()
        });
        let builder = crate::tabs::build_tab_webview(app, &label, start, false, true);
        let webview = window
            .add_child(builder, LogicalPosition::new(0.0, 0.0), logical_size(&window))
            .map_err(|e| format!("создание webview приложения: {e}"))?;
        let app_handlers = app.clone();
        let label_handlers = label.clone();
        let zoom_pct = app.state::<crate::webapps::appstate::AppStateStore>().zoom_pct(&id);
        let start_url = deferred.then(|| url.to_string());
        webview
            .with_webview(move |wv| unsafe {
                // Контроллер достаём до передачи wv дальше (install берёт
                // wv по значению): зум применяем после установки обработчиков
                let controller = wv.controller();
                crate::install_content_handlers(wv, &app_handlers, &label_handlers);
                // Масштаб приложения до загрузки контента (SetZoomFactor —
                // контроллер WebView2, вся площадь окна)
                let _ = controller.SetZoomFactor(zoom_pct as f64 / 100.0);
                if let Some(start) = start_url.as_deref() {
                    crate::tabs::navigate_core(&controller, start);
                }
            })
            .map_err(|e| format!("обработчики окна приложения: {e}"))?;
        Ok(())
    }

    /// Запись закрытого окна (WindowEvent::Destroyed).
    pub fn unregister(&self, label: &str) {
        let mut windows = self.windows.lock().expect("webapps: лок не отравлен");
        windows.retain(|(_, l)| l != label);
        let mut urls = self.urls.lock().expect("webapps: лок не отравлен");
        urls.remove(label);
    }

    /// id приложения по метке окна/webview, если это открытое app-окно.
    pub fn id_of(&self, label: &str) -> Option<String> {
        let windows = self.windows.lock().expect("webapps: лок не отравлен");
        windows
            .iter()
            .find(|(_, l)| l == label)
            .map(|(id, _)| id.clone())
    }

    /// Текущий адрес окна приложения (маршрут on_page_load/on_spa_url —
    /// симметрично set_title). true — метка наша, адрес записан.
    pub fn note_url(&self, label: &str, url: &str) -> bool {
        if self.id_of(label).is_none() {
            return false;
        }
        // Родовой about:blank отложенного старта (duopulse-337): адресом окна
        // остаётся цель навигации («Скопировать ссылку», «Открыть в DuoPulse»).
        if url.starts_with("about:") {
            return true;
        }
        self.urls
            .lock()
            .expect("webapps: лок не отравлен")
            .insert(label.to_string(), url.to_string());
        true
    }

    /// Последний известный адрес окна приложения (None — не app-окно;
    /// Some(«») — окно есть, адреса ещё не было).
    pub fn url_of(&self, label: &str) -> Option<String> {
        if self.id_of(label).is_none() {
            return None;
        }
        Some(
            self.urls
                .lock()
                .expect("webapps: лок не отравлен")
                .get(label)
                .cloned()
                .unwrap_or_default(),
        )
    }

    /// Заголовок документа app-окна → заголовок окна (маршрут on_title).
    /// true — метка наша, окно обновлено (TabManager дальше не идёт).
    pub fn set_title(&self, app: &AppHandle, label: &str, title: &str) -> bool {
        if self.id_of(label).is_none() {
            return false;
        }
        if let Some(window) = app.get_window(label) {
            let _ = window.set_title(title);
        }
        true
    }

    /// Вычистить записи, чьих окон больше нет (страховка от закрытия мимо
    /// Destroyed — например, после паники обработчика события).
    fn prune(&self, app: &AppHandle) {
        let mut windows = self.windows.lock().expect("webapps: лок не отравлен");
        windows.retain(|(_, label)| app.get_window(label).is_some());
    }
}

/// target=_blank/чужая навигация из app-окна (install_new_window_handler,
/// main.rs). Свой origin → навигация в самом app-окне (standalone-приложение
/// не выплёвывает свои страницы в браузер); чужой origin → вкладка в main
/// (+ фокус main, как у Chrome); main закрыт — деграда: навигация в том же
/// app-окне (новое окно без хрома поднимать нельзя — пользователь его не
/// звал). true — обработано, вызывающий не открывает вкладку.
pub fn handle_new_window(app: &AppHandle, tab_id: &str, uri: &str) -> bool {
    let Some(id) = app.state::<AppWindows>().id_of(tab_id) else {
        return false; // обычная вкладка — путь TabManager
    };
    let row = app
        .state::<std::sync::Arc<crate::webapps::WebAppsStore>>()
        .get(&id)
        .ok()
        .flatten();
    let same_origin = match (
        row.as_ref().and_then(|row| tauri::Url::parse(&row.url).ok()),
        tauri::Url::parse(uri).ok(),
    ) {
        (Some(app_url), Some(target)) => target.origin() == app_url.origin(),
        _ => false,
    };
    let main = app.get_window("main");
    if !same_origin && main.is_some() {
        let manager = app.state::<crate::tabs::TabManager>();
        if manager
            .open_background(app, uri.to_string(), false)
            .is_ok()
        {
            if let Some(main) = &main {
                let _ = main.set_focus();
            }
            return true;
        }
        // вкладка не открылась (например, менеджер ещё не инициализирован) —
        // деграда тем же путём, что и закрытый main
    }
    if !same_origin && main.is_none() {
        // main закрыт — поднимаем браузер заново вкладкой (duopulse-255:
        // прежде чужой origin навигацией оставался в app-окне — «уезжал»
        // из приложения; окно main создаётся по требованию)
        if crate::ensure_main_window(app, Some(uri.to_string())).is_ok() {
            return true;
        }
        // не поднялся — прежняя деграда: навигация в том же app-окне
    }
    if let Some(webview) = app.get_webview(tab_id) {
        if let Ok(url) = tauri::Url::parse(uri) {
            webview.navigate(url).ok();
        }
    }
    true
}

/// Свойства AppUserModel окна приложения (duopulse-255): ID — своя группа
/// таскбара (кнопки приложений не сливаются с кнопкой браузера, как у
/// Chrome), RelaunchCommand/DisplayName/IconResource — закрепление/запуск
/// из превью таскбара ведёт на это же приложение.
///
/// SHGetPropertyStoreForHWND — резолвим РАНТАЙМОМ LoadLibrary+GetProcAddress:
/// статический импорт (link!) выпустил зависимость от shell32.dll, где этой
/// точки входа НЕТ (экспорт переезжает между сборками Windows: windows.
/// storage/shell32) — процесс умирал до main с диалогом entrypoint-not-found
/// (репро 255: e2e-стенд и любые запуски нового exe падали молча). Функции
/// нет — деграда: окно живёт без AUMID-свойств, кнопка таскбара с иконкой
/// exe (ограничение этапа 249), ярлыки/заголовок/Alt-Tab иконку сайта несут
/// сами (.lnk IconLocation + WM_SETICON).
#[cfg(windows)]
fn set_window_app_props(
    window: &tauri::Window<tauri::Wry>,
    id: &str,
    row: &crate::webapps::WebAppRow,
) -> Result<(), String> {
    use windows::Win32::Foundation::{HMODULE, HWND};
    use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
    use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
    use windows::core::{Interface, PCWSTR};
    let hwnd = window
        .hwnd()
        .map_err(|e| format!("hwnd окна приложения: {e}"))?;
    let store: Option<IPropertyStore> = (|| unsafe {
        type GetStoreFn =
            unsafe extern "system" fn(HWND, *const windows::core::GUID, *mut *mut core::ffi::c_void) -> windows::core::HRESULT;
        for dll in ["windows.storage.dll", "shell32.dll"] {
            let mut wide: Vec<u16> = dll.encode_utf16().collect();
            wide.push(0);
            let Ok(lib) = LoadLibraryW(PCWSTR(wide.as_ptr())) else {
                continue;
            };
            let Some(proc) =
                GetProcAddress(HMODULE(lib.0), windows::core::s!("SHGetPropertyStoreForHWND"))
            else {
                continue;
            };
            let get_store: GetStoreFn = std::mem::transmute(proc);
            let mut raw: *mut core::ffi::c_void = std::ptr::null_mut();
            let hr = get_store(
                HWND(hwnd.0 as _),
                &<IPropertyStore as Interface>::IID,
                &mut raw,
            );
            if hr.is_ok() && !raw.is_null() {
                return Some(Interface::from_raw(raw));
            }
        }
        None
    })();
    let Some(store) = store else {
        eprintln!(
            "[webapps] SHGetPropertyStoreForHWND недоступен — окно без \
             AUMID-свойств (кнопка таскбара с иконкой exe)"
        );
        return Ok(());
    };
    unsafe {
        let set = |name: &str, value: &str| {
            if let (Ok(key), Ok(prop)) = (
                crate::webapps::shortcut::property_key(name),
                crate::webapps::shortcut::lpwstr_propvariant(value),
            ) {
                if let Err(e) = store.SetValue(&key, &prop) {
                    eprintln!("[webapps] свойство окна {name}: {e}");
                }
            }
        };
        set(
            "System.AppUserModel.ID",
            &crate::webapps::shortcut::app_aumid(id),
        );
        set("System.AppUserModel.RelaunchDisplayName", &row.name);
        if let Ok(exe) = std::env::current_exe() {
            set(
                "System.AppUserModel.RelaunchCommand",
                &format!("\"{}\" --duopulse-app={id}", exe.display()),
            );
        }
        if !row.icon.is_empty() {
            let ico = crate::webapps::icons_dir(&crate::proxy::profile_dir()).join(&row.icon);
            set(
                "System.AppUserModel.RelaunchIconResource",
                &format!("\"{}\",0", ico.display()),
            );
        }
        let _ = store.Commit();
    }
    Ok(())
}

#[cfg(not(windows))]
fn set_window_app_props(
    _window: &tauri::Window<tauri::Wry>,
    _id: &str,
    _row: &crate::webapps::WebAppRow,
) -> Result<(), String> {
    Ok(())
}

/// Геометрия закрытия окна (CloseRequested — окно ещё живо, Destroyed уже
/// нет): позиция/размер/разворот в webapps/appstate.rs — следующий запуск
/// открывает приложение там же (как у Chrome).
fn save_geometry_on_close(app: &AppHandle, id: &str, label: &str) {
    let Some(window) = app.get_window(label) else {
        return;
    };
    let (Ok(pos), Ok(size), Ok(maximized)) = (
        window.inner_position(),
        window.inner_size(),
        window.is_maximized(),
    ) else {
        return;
    };
    if size.width == 0 || size.height == 0 {
        return; // свёрнутое окно не портит сохранённую геометрию
    }
    let scale = window.scale_factor().unwrap_or(1.0);
    let logical = size.to_logical::<f64>(scale);
    let pos = pos.to_logical::<f64>(scale);
    app.state::<crate::webapps::appstate::AppStateStore>().set_geometry(
        id,
        pos.x,
        pos.y,
        logical.width,
        logical.height,
        maximized,
    );
}

/// Иконка окна приложения: WM_SETICON из .ico в профиле (title bar +
/// Alt-Tab; кнопку таскбара рисует RelaunchIconResource из AUMID-свойств
/// set_window_app_props — Windows без своего AUMID показывает в таскбаре
/// иконку процесса, WM_SETICON её не переопределяет, находка этапа 249).
/// Возвращает HICON'ы (big, small) сырыми значениями — destroy_icons по
/// WindowEvent::Destroyed. Размеры — системные метрики 96 DPI (перечитывать на смене DPI окно не
/// будет; SM_CYICON не нужен — крупную берёт LR_DEFAULTSIZE).
#[cfg(windows)]
fn load_window_icon(
    window: &tauri::Window<tauri::Wry>,
    row: &crate::webapps::WebAppRow,
) -> Option<(isize, isize)> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, ICON_BIG, ICON_SMALL, IMAGE_ICON, LR_DEFAULTSIZE, LR_LOADFROMFILE,
        LoadImageW, SendMessageW, SM_CXSMICON, SM_CYSMICON, WM_SETICON,
    };
    if row.icon.is_empty() {
        return None;
    }
    let ico = crate::webapps::icons_dir(&crate::proxy::profile_dir()).join(&row.icon);
    let hwnd = HWND(window.hwnd().ok()?.0);
    let mut wide: Vec<u16> = ico.as_os_str().to_string_lossy().encode_utf16().collect();
    wide.push(0);
    let load = |cx: i32, cy: i32, default_size: bool| unsafe {
        let mut flags = LR_LOADFROMFILE;
        if default_size {
            flags |= LR_DEFAULTSIZE; // cx=cy=0 → системный размер крупной иконки
        }
        LoadImageW(None, PCWSTR::from_raw(wide.as_ptr()), IMAGE_ICON, cx, cy, flags)
            .ok()
            .map(|handle| handle.0 as isize)
    };
    let big = load(0, 0, true)?;
    let small = unsafe {
        load(
            GetSystemMetrics(SM_CXSMICON),
            GetSystemMetrics(SM_CYSMICON),
            false,
        )
    }
    .unwrap_or(big);
    unsafe {
        SendMessageW(
            hwnd,
            WM_SETICON,
            Some(WPARAM(ICON_BIG as usize)),
            Some(LPARAM(big)),
        );
        SendMessageW(
            hwnd,
            WM_SETICON,
            Some(WPARAM(ICON_SMALL as usize)),
            Some(LPARAM(small)),
        );
    }
    Some((big, small))
}

/// Не-Windows: иконок нет (сборка проекта — Windows, см. Cargo.toml).
#[cfg(not(windows))]
fn load_window_icon(
    _window: &tauri::Window<tauri::Wry>,
    _row: &crate::webapps::WebAppRow,
) -> Option<(isize, isize)> {
    None
}

/// Прибрать HICON'ы окна (Destroyed). small == big бывает, когда мелкая
/// иконка не загрузилась — второй DestroyIcon по тому же дескриптору
/// отравил бы счётчик.
#[cfg(windows)]
unsafe fn destroy_icons(icons: Option<(isize, isize)>) {
    use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, HICON};
    if let Some((big, small)) = icons {
        let _ = DestroyIcon(HICON(big as *mut _));
        if small != big {
            let _ = DestroyIcon(HICON(small as *mut _));
        }
    }
}

#[cfg(not(windows))]
unsafe fn destroy_icons(_icons: Option<(isize, isize)>) {}

#[cfg(test)]
mod tests {
    use super::{app_arg, label_of};

    fn args(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn app_arg_parses_flag_and_ignores_rest() {
        // ярлык: duopulse.exe --duopulse-app=abc123
        let a = args(&["duopulse.exe", "--duopulse-app=abc123"]);
        assert_eq!(app_arg(a).as_deref(), Some("abc123"));
        // флаг в середине (порядок аргументов не важен)
        let b = args(&[
            "duopulse.exe",
            "--duopulse-e2e-flag",
            "--duopulse-app=ff00112233445566",
            "file.pdf",
        ]);
        assert_eq!(app_arg(b).as_deref(), Some("ff00112233445566"));
        // без флага — None (обычный старт/файл из проводника)
        assert_eq!(app_arg(args(&["duopulse.exe", "D:\\x.pdf"])), None);
        assert_eq!(app_arg(args(&["duopulse.exe"])), None);
        // пустой id — не аргумент приложения (мусорный ярлык не поднимает
        // окно с меткой «app-»)
        assert_eq!(app_arg(args(&["duopulse.exe", "--duopulse-app="])), None);
        assert_eq!(app_arg(args(&["duopulse.exe", "--duopulse-app=  "])), None);
        // пробелы вокруг id срезаются (id вычисляется, не пишется руками,
        // но ярлык мог быть собран вручную)
        assert_eq!(
            app_arg(args(&["duopulse.exe", "--duopulse-app= abc "])).as_deref(),
            Some("abc")
        );
    }

    #[test]
    fn label_of_is_app_prefixed() {
        assert_eq!(label_of("abc123"), "app-abc123");
        // метка окна == метка webview: on_title по ней узнаёт app-окно
        assert!(label_of("x").starts_with("app-"));
    }
}

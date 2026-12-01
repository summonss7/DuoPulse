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
//! окна — WM_SETICON из .ico в профиле (см. load_window_icon). MVP-решения:
//! история/сессия app-окон не пишутся (TabManager метку не знает), custom
//! titlebar — не этот этап.

use std::sync::Mutex;

use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewUrl, WindowEvent};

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

/// Открытые окна приложений: (id, label). Регистрируется через app.manage;
/// запись вычеркивается по WindowEvent::Destroyed (prune подчищает ошибку
/// прошлого — окно, закрытое мимо события).
#[derive(Default)]
pub struct AppWindows {
    windows: Mutex<Vec<(String, String)>>,
}

impl AppWindows {
    /// Открыть окно приложения: существующее — фокус, нового — создание.
    /// Вызывать только вне потока цикла событий (add_child — блокирующий
    /// round-trip, см. tabs::open): async-команды bridge, таска
    /// single-instance, фоновый поток холодного старта.
    pub fn open(&self, app: &AppHandle, id: &str) -> Result<(), String> {
        let row = app
            .state::<std::sync::Arc<crate::webapps::WebAppsStore>>()
            .get(id)?
            .ok_or_else(|| "приложение не найдено в сторе".to_string())?;
        let url = tauri::Url::parse(&row.url).map_err(|e| format!("адрес приложения: {e}"))?;
        let label = label_of(id);
        if let Some(window) = app.get_window(&label) {
            // уже открыто — фокус (повторный запуск ярлыка при живом окне)
            window
                .set_focus()
                .map_err(|e| format!("фокус окна приложения: {e}"))?;
            return Ok(());
        }
        self.prune(app);
        // Обычные нативные декорации (MVP): свой titlebar — не этот этап.
        let window = tauri::WindowBuilder::new(app, &label)
            .title(row.name.clone())
            .inner_size(1280.0, 860.0)
            .min_inner_size(400.0, 300.0)
            .resizable(true)
            .build()
            .map_err(|e| format!("создание окна приложения: {e}"))?;
        {
            let mut windows = self.windows.lock().expect("webapps: лок не отравлен");
            windows.push((id.to_string(), label.clone()));
        }
        // Иконка окна — до подписки на события: Destroyed приберёт HICON'ы.
        let icons = load_window_icon(&window, &row);
        // Контент на всю площадь; Destroyed вычеркивает запись менеджера.
        let app_ev = app.clone();
        let label_ev = label.clone();
        window.on_window_event(move |event| match event {
            WindowEvent::Resized(_) => relayout(&app_ev, &label_ev),
            WindowEvent::Destroyed => {
                app_ev.state::<AppWindows>().unregister(&label_ev);
                unsafe { destroy_icons(icons) };
            }
            _ => {},
        });
        // Тот же конструктор, что у вкладок: content-бандл (блокировщик,
        // субтитры, переводы, пароли, загрузки), трекинг URL/заголовка
        // (TabManager метку app-<id> не знает — on_title уходит маршрутом
        // AppWindows), аргументы окружения старта.
        let builder =
            crate::tabs::build_tab_webview(app, &label, WebviewUrl::External(url), false);
        let webview = window
            .add_child(builder, LogicalPosition::new(0.0, 0.0), logical_size(&window))
            .map_err(|e| format!("создание webview приложения: {e}"))?;
        let app_handlers = app.clone();
        let label_handlers = label.clone();
        webview
            .with_webview(move |wv| unsafe {
                crate::install_content_handlers(wv, &app_handlers, &label_handlers)
            })
            .map_err(|e| format!("обработчики окна приложения: {e}"))?;
        Ok(())
    }

    /// Запись закрытого окна (WindowEvent::Destroyed).
    pub fn unregister(&self, label: &str) {
        let mut windows = self.windows.lock().expect("webapps: лок не отравлен");
        windows.retain(|(_, l)| l != label);
    }

    /// id приложения по метке окна/webview, если это открытое app-окно.
    pub fn id_of(&self, label: &str) -> Option<String> {
        let windows = self.windows.lock().expect("webapps: лок не отравлен");
        windows
            .iter()
            .find(|(_, l)| l == label)
            .map(|(id, _)| id.clone())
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
    if let Some(webview) = app.get_webview(tab_id) {
        if let Ok(url) = tauri::Url::parse(uri) {
            webview.navigate(url).ok();
        }
    }
    true
}

/// Иконка окна приложения: WM_SETICON из .ico в профиле (title bar + Alt-Tab).
/// Возвращает HICON'ы (big, small) сырыми значениями — destroy_icons по
/// WindowEvent::Destroyed. Ограничение MVP: кнопка таскбара остаётся с
/// иконкой exe — Windows группирует кнопки таскбара по процессу и WM_SETICON
/// её не переопределяет (свой класс окна с иконкой — отдельный exe-трюк,
/// вне этапа). Размеры — системные метрики 96 DPI (перечитывать на смене
/// DPI окно не будет; SM_CYICON не нужен — крупную берёт LR_DEFAULTSIZE).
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

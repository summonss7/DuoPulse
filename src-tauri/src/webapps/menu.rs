//! Нативное меню управления установленным приложением (duopulse-255, жалоба
//! «нет возможности управлять установленной программой»): app-окна лишены
//! хрома браузера, управлять — как у Chrome из «⋮» справа вверху. Вход —
//! кнопка «⋮» оверлея content/appmenu.ts (WebMessage «app-menu» → Core),
//! меню — нативный popup muda поверх webview (шаблон chrome_menu.rs 086:
//! HTML-меню физически уходит под контентный webview).
//!
//! Состав (ядро Chrome-меню web app):
//! - имя приложения (заголовок, недоступный пункт);
//! - «Масштаб» — подменю шагов 50–300% (✓ текущий, дублируется в
//!   Ctrl+= / Ctrl+- / Ctrl+0 через WebView2 AcceleratorKeyPressed —
//!   appmenu.ts шлёт WebMessage «app-zoom»), сохраняется по id
//!   (webapps/appstate.rs), применяется ICoreWebView2Controller::
//!   SetZoomFactor — рендер масштабируется, как в Chrome;
//! - «Скопировать ссылку» — текущий адрес окна в буфер обмена
//!   (CF_UNICODETEXT);
//! - «Открыть в DuoPulse» — вкладка в окне браузера (окно закрыто —
//!   поднимается заново, ensure_main_window);
//! - «Сохранённые пароли…» — страница duopulse://passwords в браузере
//!   (пароли общие на профиль, приложения делят менеджер с браузером);
//! - «Удалить приложение…» — подтверждение (нативный MessageBox) и снос:
//!   ярлыки, иконка, строка стора, состояние окна; окно закрывается.
//!
//! Выбор пункта приходит on_menu_event (main.rs) → handle_app_action;
//! id пункта: «app:<id>:<act>[:<парам>]» (app id — 16 hex-символов).

use tauri::menu::{CheckMenuItem, ContextMenu, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, Position};

/// Шаги масштаба меню — сетка Chrome («Масштаб» app-меню).
pub const ZOOM_STEPS: &[i32] = &[50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300];

/// Ближайший шаг масштаба от текущего (Ctrl+= / Ctrl+-): вверх/вниз по
/// сетке меню; края сетки — потолок/пол (у Chrome то же поведение).
pub fn nearest_step(current: i32, up: bool) -> i32 {
    if up {
        ZOOM_STEPS
            .iter()
            .copied()
            .find(|&s| s > current)
            .unwrap_or(*ZOOM_STEPS.last().expect("сетка не пуста"))
    } else {
        ZOOM_STEPS
            .iter()
            .rev()
            .copied()
            .find(|&s| s < current)
            .unwrap_or(*ZOOM_STEPS.first().expect("сетка не пуста"))
    }
}

/// Построить меню приложения (показ — show_app_menu из WebMessage-руки).
fn build_app_menu(
    app: &AppHandle,
    id: &str,
    name: &str,
    zoom_pct: i32,
) -> Result<Menu<tauri::Wry>, String> {
    let menu = Menu::new(app).map_err(|e| format!("меню: {e}"))?;
    let item = |iid: &str, text: &str, enabled: bool| {
        MenuItem::with_id(app, iid, text, enabled, None::<&str>)
            .map_err(|e| format!("пункт меню: {e}"))
    };
    let sep = |v: &dyn tauri::menu::IsMenuItem<tauri::Wry>| -> Result<(), String> {
        menu.append(v).map_err(|e| format!("меню: {e}"))
    };
    // Заголовок — имя приложения (недоступен, как «страница» у звёздочки)
    sep(&item(&format!("app:{id}:title"), name, false)?)?;
    sep(&PredefinedMenuItem::separator(app).map_err(|e| format!("меню: {e}"))?)?;
    // Масштаб: сетка Chrome с ✓ текущего
    let mut zoom_items: Vec<CheckMenuItem<tauri::Wry>> = Vec::new();
    for &pct in ZOOM_STEPS {
        zoom_items.push(
            CheckMenuItem::with_id(
                app,
                &format!("app:{id}:zoom:{pct}"),
                &format!("{pct}%"),
                true,
                pct == zoom_pct,
                None::<&str>,
            )
            .map_err(|e| format!("пункт меню: {e}"))?,
        );
    }
    let zoom_refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> =
        zoom_items.iter().map(|i| i as _).collect();
    let zoom_menu =
        Submenu::with_id_and_items(app, "zoom", "Масштаб", true, &zoom_refs)
            .map_err(|e| format!("подменю: {e}"))?;
    sep(&zoom_menu)?;
    sep(&PredefinedMenuItem::separator(app).map_err(|e| format!("меню: {e}"))?)?;
    sep(&item(&format!("app:{id}:copylink"), "Скопировать ссылку", true)?)?;
    sep(&item(&format!("app:{id}:openbrowser"), "Открыть в DuoPulse", true)?)?;
    sep(&PredefinedMenuItem::separator(app).map_err(|e| format!("меню: {e}"))?)?;
    sep(&item(
        &format!("app:{id}:passwords"),
        "Сохранённые пароли…",
        true,
    )?)?;
    sep(&PredefinedMenuItem::separator(app).map_err(|e| format!("меню: {e}"))?)?;
    sep(&item(&format!("app:{id}:uninstall"), "Удалить приложение…", true)?)?;
    Ok(menu)
}

/// Показать меню приложения у точки клика «⋮» (x/y — клиентские
/// ЛОГИЧЕСКИЕ координаты webview приложения; физические — через
/// scale_factor окна, паттерн ui_menu_open). Модально — async (spawn_blocking).
pub async fn show_app_menu(
    app: &AppHandle,
    id: &str,
    x: f64,
    y: f64,
) -> Result<(), String> {
    let row = app
        .state::<std::sync::Arc<crate::webapps::WebAppsStore>>()
        .get(id)?
        .ok_or_else(|| "приложение не найдено в сторе".to_string())?;
    let zoom_pct = app.state::<crate::webapps::appstate::AppStateStore>().zoom_pct(id);
    let menu = build_app_menu(app, id, &row.name, zoom_pct)?;
    let label = crate::webapps::window::label_of(id);
    let window = app
        .get_window(&label)
        .ok_or_else(|| format!("окно {label} не найдено"))?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let px = tauri::PhysicalPosition::new((x * scale).round() as i32, (y * scale).round() as i32);
    tauri::async_runtime::spawn_blocking(move || menu.popup_at(window, Position::Physical(px)))
        .await
        .map_err(|e| format!("popup: {e}"))?
        .map_err(|e| format!("popup: {e}"))?;
    Ok(())
}

/// Применить масштаб webview app-окна (меню и Ctrl-шаги): SetZoomFactor
/// контентного контроллера. pct — проценты меню (50–300).
pub fn apply_zoom(app: &AppHandle, id: &str, pct: i32) {
    app.state::<crate::webapps::appstate::AppStateStore>().set_zoom(id, pct);
    let label = crate::webapps::window::label_of(id);
    let Some(webview) = app.get_webview(&label) else {
        return;
    };
    let factor = (pct as f64) / 100.0;
    let res = webview.with_webview(move |wv| unsafe {
        // Контроллер WebView2 — масштаб всего контента окна
        let _ = wv.controller().SetZoomFactor(factor);
    });
    if let Err(e) = res {
        eprintln!("[webapps] масштаб {label} не применён: {e}");
    }
}

/// Буфер обмена: CF_UNICODETEXT (клиентские утилиты без плагина).
#[cfg(windows)]
unsafe fn copy_to_clipboard(hwnd: isize, text: &str) -> Result<(), String> {
    use windows::Win32::Foundation::{HANDLE, HGLOBAL, HWND};
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
    };
    use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
    use windows::Win32::System::Ole::CF_UNICODETEXT;
    let mut wide: Vec<u16> = text.encode_utf16().collect();
    wide.push(0);
    OpenClipboard(Some(HWND(hwnd as _)))
        .map_err(|e| format!("буфер обмена занят: {e}"))?;
    // Закрыть обязан любой выход
    let result = (|| {
        EmptyClipboard().map_err(|e| format!("очистка: {e}"))?;
        let bytes = wide.len() * std::mem::size_of::<u16>();
        let mem: HGLOBAL = GlobalAlloc(GMEM_MOVEABLE, bytes).map_err(|e| format!("память: {e}"))?;
        let dst = GlobalLock(mem);
        if dst.is_null() {
            return Err("GlobalLock".into());
        }
        std::ptr::copy_nonoverlapping(wide.as_ptr(), dst as *mut u16, wide.len());
        let _ = GlobalUnlock(mem);
        SetClipboardData(CF_UNICODETEXT.0 as u32, Some(HANDLE(mem.0)))
            .map_err(|e| format!("запись: {e}"))
            .map(|_| ())
    })();
    let _ = CloseClipboard();
    result
}

#[cfg(not(windows))]
unsafe fn copy_to_clipboard(_hwnd: isize, _text: &str) -> Result<(), String> {
    Err("буфер обмена — только Windows".into())
}

/// Открыть окно браузера (если закрыто) и вкладку с адресом. main жив —
/// обычная вкладка + фокус; main нет (сессия только app-окон) — окно
/// поднимается заново (ensure_main_window, duopulse-255: раньше «Открыть
/// в DuoPulse»/пароли при закрытом браузере было некуда вести).
fn open_in_browser(app: &AppHandle, url: &str) -> Result<(), String> {
    let main = match app.get_webview_window("main") {
        Some(w) => w,
        None => crate::ensure_main_window(app, Some(url.to_string()))?,
    };
    let manager = app.state::<crate::tabs::TabManager>();
    // main только что создан с url первой вкладкой — дубль не нужен
    let active_url = manager
        .url_of(manager.active_id().unwrap_or_default().as_str());
    if main.label() == "main" && active_url.as_deref() == Some(url) {
        let _ = main.set_focus();
        return Ok(());
    }
    manager.open(app, Some(url.to_string()), None, false)?;
    let _ = main.set_focus();
    Ok(())
}

/// Действие пункта меню приложения («app:<id>:<act>…») — из on_menu_event.
/// true — id распознан (даже если действие деградировало с журналом).
pub fn handle_app_action(app: &AppHandle, menu_id: &str) -> bool {
    let Some(rest) = menu_id.strip_prefix("app:") else {
        return false;
    };
    // id приложения — 16 hex, дальше «:act[:парам]»
    let (id, action) = match rest.split_once(':') {
        Some((id, action)) => (id.to_string(), action.to_string()),
        None => return false,
    };
    let windows = app.state::<crate::webapps::window::AppWindows>();
    let label = crate::webapps::window::label_of(&id);
    let hwnd = app
        .get_window(&label)
        .and_then(|w| w.hwnd().ok())
        .map(|h| h.0 as isize);
    match action.as_str() {
        "zoom" => {
            // «app:<id>:zoom:<pct>»
            let Some(rest) = menu_id.strip_prefix(&format!("app:{id}:zoom:")) else {
                return true;
            };
            let Ok(pct) = rest.parse::<i32>() else {
                return true;
            };
            apply_zoom(app, &id, pct);
            true
        }
        "copylink" => {
            let url = windows.url_of(&label).unwrap_or_else(|| {
                app.state::<std::sync::Arc<crate::webapps::WebAppsStore>>()
                    .get(&id)
                    .ok()
                    .flatten()
                    .map(|r| r.url)
                    .unwrap_or_default()
            });
            if url.is_empty() {
                eprintln!("[webapps] копировать ссылку: адрес окна неизвестен");
                return true;
            }
            let res = hwnd
                .map(|h| unsafe { copy_to_clipboard(h, &url) })
                .unwrap_or_else(|| unsafe { copy_to_clipboard(0, &url) });
            if let Err(e) = res {
                eprintln!("[webapps] копировать ссылку: {e}");
            }
            true
        }
        "openbrowser" => {
            let url = windows.url_of(&label).unwrap_or_default();
            let url = if url.is_empty() {
                app.state::<std::sync::Arc<crate::webapps::WebAppsStore>>()
                    .get(&id)
                    .ok()
                    .flatten()
                    .map(|r| r.url)
                    .unwrap_or_default()
            } else {
                url
            };
            if url.is_empty() {
                eprintln!("[webapps] открыть в DuoPulse: адрес неизвестен");
                return true;
            }
            if let Err(e) = open_in_browser(app, &url) {
                eprintln!("[webapps] открыть в DuoPulse: {e}");
            }
            true
        }
        "passwords" => {
            if let Err(e) = open_in_browser(app, "duopulse://passwords") {
                eprintln!("[webapps] пароли: {e}");
            }
            true
        }
        "uninstall" => {
            if let Err(e) = uninstall_app(app, &id) {
                eprintln!("[webapps] удаление приложения: {e}");
            }
            true
        }
        _ => true, // заголовок/«отмена» — ничего
    }
}

/// Деинсталляция из меню приложения (duopulse-255): подтверждение —
/// нативный MessageBox (owner — окно приложения), затем полный снос
/// (ярлыки/иконка/стор/состояние) и закрытие окна. Браузер — как у Chrome:
/// не гасится; если app-окно было последним — процесс завершится сам
/// (ExitRequested без окон).
fn uninstall_app(app: &AppHandle, id: &str) -> Result<(), String> {
    let row = app
        .state::<std::sync::Arc<crate::webapps::WebAppsStore>>()
        .get(id)?
        .ok_or_else(|| "приложение не найдено".to_string())?;
    let label = crate::webapps::window::label_of(id);
    let hwnd = app
        .get_window(&label)
        .and_then(|w| w.hwnd().ok())
        .map(|h| h.0 as isize)
        .unwrap_or(0);
    let confirmed = confirm_uninstall(hwnd, &row.name);
    if !confirmed {
        return Ok(());
    }
    crate::webapps::remove_app_everywhere(app, id, &row.name, &row.icon)?;
    // окно приложения закрывается (Destroyed приберёт HICON'ы и запись)
    if let Some(window) = app.get_window(&label) {
        window.close().map_err(|e| format!("закрытие окна: {e}"))?;
    }
    // браузер жив — фокус; сессия только app-окон — процесс завершится сам
    if let Some(main) = app.get_window("main") {
        let _ = main.set_focus();
    }
    Ok(())
}

/// Нативный вопрос «удалить?» (MB_OKCANCEL). true — пользователь подтвердил.
#[cfg(windows)]
fn confirm_uninstall(hwnd: isize, name: &str) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{
        MessageBoxW, IDOK, MB_ICONQUESTION, MB_OKCANCEL, MB_SETFOREGROUND,
    };
    let text = format!(
        "Удалить приложение «{name}»?\n\nЯрлыки убираются с рабочего стола и из \
         меню «Пуск», иконка и данные DuoPulse о приложении — из профиля. \
         Окно приложения закроется."
    );
    let caption = "DuoPulse — удалить приложение";
    let mut text_w: Vec<u16> = text.encode_utf16().collect();
    text_w.push(0);
    let mut caption_w: Vec<u16> = caption.encode_utf16().collect();
    caption_w.push(0);
    let res = unsafe {
        MessageBoxW(
            Some(windows::Win32::Foundation::HWND(hwnd as _)),
            windows::core::PCWSTR(text_w.as_ptr()),
            windows::core::PCWSTR(caption_w.as_ptr()),
            MB_OKCANCEL | MB_ICONQUESTION | MB_SETFOREGROUND,
        )
    };
    res == IDOK
}

#[cfg(not(windows))]
fn confirm_uninstall(_hwnd: isize, _name: &str) -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zoom_steps_match_chrome_grid() {
        assert_eq!(ZOOM_STEPS.first(), Some(&50));
        assert_eq!(ZOOM_STEPS.last(), Some(&300));
        assert!(ZOOM_STEPS.contains(&100));
        assert!(ZOOM_STEPS.windows(2).all(|w| w[0] < w[1]), "строго по росту");
    }

    #[test]
    fn nearest_step_moves_along_grid_and_clamps() {
        // вверх от сеточных значений — следующий шаг
        assert_eq!(nearest_step(100, true), 110);
        assert_eq!(nearest_step(50, true), 67);
        // между шагами — ближайший сверху/снизу
        assert_eq!(nearest_step(105, true), 110);
        assert_eq!(nearest_step(105, false), 100);
        // края — потолок/пол
        assert_eq!(nearest_step(300, true), 300);
        assert_eq!(nearest_step(50, false), 50);
        // сохранённый мусор между шагами тоже нормализуется
        assert_eq!(nearest_step(40, true), 50);
        assert_eq!(nearest_step(400, false), 300);
    }
}

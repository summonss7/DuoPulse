//! Child-webview панелей хрома (карточка duopulse-090).
//!
//! Панели хрома (главное меню, прокси, VPN, duo, подсказки omnibox) содержат
//! интерактивные контролы — тумблеры, инпуты, слайдеры — нативное меню muda
//! (шаблон 086) их не размещает. Механизм — «составные нативным окном» в
//! варианте child-webview: панель — webview-инстанс В ОКНЕ main (как вкладки),
//! грузит тот же UI-бандл (index.html?panel=<kind>), панельный режим показывает
//! только нужную панель. Композитор WebView2 стыкует webview в порядке
//! создания (спайк 086): панель создаётся ПОСЛЕ вкладок и рисуется над ними;
//! созданный позже webview (новая вкладка) сносит панель — Core закрывает её
//! при любом новом webview (единое «одно окно»).
//!
//! Отдельное POPUP-ОКНО (WebviewWindow) не состоялось даже видимым с рождения:
//! webview не начинал загрузку страницы — 45+ с ни CDP-цели, ни title, белое
//! полотно (окно-оверлей спайка 086 вёл себя так же). Child-webview вкладок
//! рендерится, ресайзится и переключается — проверено всем браузером.
//!
//! Транспорт: ui_panel_open {kind, x, y, w, h} — x/y/w/h логические
//! координаты UI-webview (= клиентские окна main); закрытие — ui_panel_close
//! (Escape в панели, клик по хрому вне якоря, выбор пункта, blur omnibox);
//! подгонка размера под контент — ui_panel_fit. UI-webview узнаёт о закрытии
//! событием «chrome-panel-closed». Клик по КОНТЕНТУ страницы шлёт content-скрипт
//! сообщением dp-close-panel (обработчик в main.rs) — выпадающая панель
//! закрывается кликом мимо, как нативный дропдаун.

use std::sync::atomic::{AtomicU64, Ordering};
use tauri::webview::WebviewBuilder;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager};

/// Метка webview панелей (роутер UI-бандла различает через ?panel=<kind>;
/// capability default.json пускает её к IPC как окно хрома).
pub const PANEL_WEBVIEW: &str = "chrome-panel";

/// Метка ВЫЛЕТА подпапки панели папки закладок (duopulse-313): второй
/// child-webview точного размера рядом с панелью — справа, а у правого края
/// окна слева; тот же UI-бандл в режиме ?panel=bmsub (bm-folder-panel.ts),
/// живёт, пока жива панель, повторные наведения лишь переставляют его.
pub const SUB_WEBVIEW: &str = "chrome-panel-sub";

/// Ширина вылета — как у панели папки (bmbar.ts: panelRect.w).
pub const SUB_WIDTH: f64 = 340.0;

/// Фактический прямоугольник открытой панели (логические координаты окна
/// после клампа): вылет подпапки ставится относительно него.
static PANEL_RECT: std::sync::Mutex<Option<(f64, f64, f64, f64)>> =
    std::sync::Mutex::new(None);

/// Поколение панели: растёт на каждое закрытие/открытие — отложенное
/// разрушение срабатывает, только если за окно ожидания НЕ открыли новую.
/// Рост ДО разрушения/создания + сериализация главного потока дают
/// атомарность без мьютексов (блокирующий wv.close из побочного потока
/// замораживал spawn_tab — висячий tabs.open, поймано subtitles-стендом 090).
static PANEL_GEN: AtomicU64 = AtomicU64::new(0);
/// Число незавершённых отложенных разрушений: создателю нового webview
/// нужно дождаться их (wv.close() панельного webview конкурирует с
/// созданием и вешает add_child — висячий tabs.open, subtitles-стенд 090).
static PANEL_PENDING: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// Какая панель сейчас открыта (kind из ui_panel_open). Бар «Сохранить
/// пароль?» — не дропдаун: клик по странице не должен его убивать (как
/// бабл Chrome, duopulse-142), dp-close-panel его щадит.
static OPEN_KIND: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// Закрыть панель: скрыть webview и оповестить UI («кнопки-тумблеры»
/// сбрасывают состояние по событию «chrome-panel-closed»); разрушение —
/// ОТЛОЖЕННО (250 мс, в очереди главного потока — без блокировки вызывающего).
/// Синхронный close на глазах у вызывающей панели рвал гонку «выбор пункта →
/// closePanel() → tabs.open»: webview умирал до доставки invoke и вкладка не
/// открывалась (поймано style-стендом 090). Разрушение нужно отложить и
/// потому, что ответ уже ушедшего invoke не должен терять вебвью раньше, чем
/// команда исполнится (tabs.open создаёт новый webview и закрывает панель
/// сам — close_if_open).
pub fn close(app: &AppHandle) {
    let gen = PANEL_GEN.fetch_add(1, Ordering::SeqCst);
    // Диалог HTTP-авторизации (duopulse-148) умер без решения (Esc, клик по
    // хрому, ресайз) — гасим ожидающий деферрал пустым ответом, иначе запрос
    // сайта висит до таймаута. Успешный путь не задет: auth.respond забирает
    // запрос из реестра ДО закрытия панели.
    let closing_kind = OPEN_KIND.lock().unwrap().take();
    if closing_kind.as_deref() == Some("auth") {
        crate::auth::cancel_pending(app);
    }
    // панель и её вылет подпапки (duopulse-313) уходят вместе
    let labels: Vec<&'static str> = [PANEL_WEBVIEW, SUB_WEBVIEW]
        .into_iter()
        .filter(|label| app.get_webview(label).is_some())
        .collect();
    if !labels.is_empty() {
        for label in &labels {
            if let Some(wv) = app.get_webview(label) {
                let _ = wv.hide();
            }
        }
        let app2 = app.clone();
        PANEL_PENDING.fetch_add(1, Ordering::SeqCst);
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(250));
            let app3 = app2.clone();
            let _ = app2.run_on_main_thread(move || {
                // поколение сменилось — открыли/закрыли ещё раз: не трогаем
                if PANEL_GEN.load(Ordering::SeqCst) == gen + 1 {
                    for label in &labels {
                        if let Some(wv) = app3.get_webview(label) {
                            let _ = wv.close();
                        }
                    }
                }
                PANEL_PENDING.fetch_sub(1, Ordering::SeqCst);
            });
        });
    }
    let _ = tauri::Emitter::emit(app, "chrome-panel-closed", ());
}

/// Открыть панель-child-webview у якоря (x/y/w/h — логические координаты
/// UI-webview; контент уточнит размер через ui_panel_fit). query — доп.
/// строка параметров после ?panel=<kind> (bmfolder: «&group=<id>», duopulse-147).
/// focus=false — окно
/// подсказок omnibox: панель не держит фокус (создание child-webview
/// перехватывает фокус ОС — та же ловушка, что у фоновых вкладок
/// duopulse-088; фокус возвращаем UI-webview, иначе набор в адресной строке
/// умирает — duopulse-097).
#[tauri::command]
pub async fn ui_panel_open(
    app: AppHandle,
    kind: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    focus: Option<bool>,
    query: Option<String>,
) -> Result<(), String> {
    if !matches!(
        kind.as_str(),
        "main" | "proxy" | "vpn" | "duo" | "download" | "suggest" | "pwsave" | "auth" | "bmfolder" | "webapp" | "star"
    ) {
        return Err(format!("неизвестная панель: {kind}"));
    }
    // предыдущая панель уходит (единое «одно меню на экране»); поколение
    // растёт ДО разрушения — отложенные close() прошлых поколений новую
    // панель не тронут (проверка поколения в run_on_main_thread)
    PANEL_GEN.fetch_add(1, Ordering::SeqCst);
    wait_pending_destroy();
    let old_kind = OPEN_KIND.lock().unwrap().take();
    if let Some(old) = app.get_webview(PANEL_WEBVIEW) {
        let _ = old.close();
    }
    // вылет подпапки прошлой панели (duopulse-313) уходит вместе с ней
    if let Some(old) = app.get_webview(SUB_WEBVIEW) {
        let _ = old.close();
    }
    // старый диалог авторизации заместили другой панелью — его запрос
    // (если ждёт) гасим; новый челлендж → снова «auth» — не трогаем
    if old_kind.as_deref() == Some("auth") && kind != "auth" {
        crate::auth::cancel_pending(&app);
    }
    let window = app.get_window("main").ok_or("окно main не найдено")?;
    // в пределах окна main (кламп справа/снизу — панель у правого края кнопок)
    let (win_w, win_h) = {
        let s = window.inner_size().map_err(|e| e.to_string())?;
        let scale = window.scale_factor().map_err(|e| e.to_string())?;
        (s.width as f64 / scale, s.height as f64 / scale)
    };
    let w = w.min(win_w);
    let h = h.min(win_h - y);
    let x = x.clamp(0.0, (win_w - w).max(0.0));
    let y = y.clamp(0.0, (win_h - h).max(0.0));
    *PANEL_RECT.lock().unwrap() = Some((x, y, w, h));
    // query — доп. параметры панели после ?panel=<kind> (bmfolder: &group=<id>,
    // duopulse-147); панели без параметров передают None
    let url = tauri::WebviewUrl::App(
        format!(
            "index.html?panel={kind}{}",
            query.as_deref().unwrap_or("")
        )
        .into(),
    );
    let builder = WebviewBuilder::new(PANEL_WEBVIEW, url)
        // HTML5 drag&drop в панели (duopulse-155): в bmfolder закладки
        // перетаскиваются мышью (duopulse-147) — OLE-перехватчик wry глушил
        // drag курсором «нельзя» (тот же фикс, что у UI-окна и вкладок).
        .disable_drag_drop_handler()
        // Язык интерфейса (duopulse-136): до скриптов панели — src/i18n.
        .initialization_script(crate::settings::ui_lang_script(
            &crate::proxy::profile_dir(),
        ))
        // то же окружение WebView2, что у UI-вебконтента (устойчивость к
        // порядку создания — как у вкладок)
        .additional_browser_args(crate::startup_proxy_args());
    window
        .add_child(
            builder,
            LogicalPosition::new(x, y),
            LogicalSize::new(w, h.max(1.0)),
        )
        .map_err(|e| format!("панель-webview: {e}"))?;
    *OPEN_KIND.lock().unwrap() = Some(kind.clone());
    if !focus.unwrap_or(true) {
        // duopulse-097: окно подсказок без фокуса — создание webview только что
        // перехватило его у omnibox; вернём UI-webview, WebView2 восстановит
        // DOM-фокус последнего элемента (адресной строки), набор продолжается.
        if let Some(ui) = app.get_webview("main") {
            let _ = ui.set_focus();
        }
    }
    Ok(())
}

/// Закрыть панель (Escape в панели, клик по кнопке-тумблеру, выбор пункта,
/// blur omnibox, клик по контенту страницы).
#[tauri::command]
pub async fn ui_panel_close(app: AppHandle) -> Result<(), String> {
    close(&app);
    Ok(())
}

/// Показать ВЫЛЕТ подпапки панели папки закладок (duopulse-313: пожелание
/// Артёма — «при наведении на подпапку пусть справа всплывают её закладки, а
/// при нажатии — как сейчас»). HTML внутри панель-webview обрезается его
/// границей (duopulse-189), потому вылет — отдельный child-webview точного
/// размера. Зовёт панель (bm-folder-panel.ts, машина bm-hover.ts):
/// group_id — подпапка, row_top — верх её строки от верха панели, height —
/// высота содержимого (та же формула, что меряет саму панель). Сторону и кламп
/// решает Core по фактическому прямоугольнику панели: справа; у правого края
/// окна — слева; узкое окно, места нет ни там, ни там — вылета нет (клик по
/// строке работает как прежде). Webview один на жизнь панели: повторные
/// наведения переставляют его (тот же приём, что раскладка вкладок —
/// tabs/mod.rs) и шлют «bm-sub-show» с новой группой.
#[tauri::command]
pub async fn ui_panel_sub_show(
    app: AppHandle,
    group_id: i64,
    row_top: f64,
    height: f64,
) -> Result<bool, String> {
    if OPEN_KIND.lock().unwrap().as_deref() != Some("bmfolder") {
        return Ok(false);
    }
    let Some((px, py, pw, _ph)) = *PANEL_RECT.lock().unwrap() else {
        return Ok(false);
    };
    let window = app.get_window("main").ok_or("окно main не найдено")?;
    let (win_w, win_h) = {
        let s = window.inner_size().map_err(|e| e.to_string())?;
        let scale = window.scale_factor().map_err(|e| e.to_string())?;
        (s.width as f64 / scale, s.height as f64 / scale)
    };
    let x = if win_w - (px + pw) >= SUB_WIDTH {
        px + pw
    } else if px >= SUB_WIDTH {
        px - SUB_WIDTH
    } else {
        return Ok(false); // вылету некуда
    };
    // высота — по содержимому, но не ниже низа окна; под строкой не влезает —
    // поднимаем (как подменю Chrome), не выше верха панели
    let margin = 8.0;
    let h = height.max(1.0).min((win_h - py - margin).max(1.0));
    let mut y = py + row_top.max(0.0);
    if y + h > win_h - margin {
        y = (win_h - margin - h).max(py);
    }
    let side = if x > px { "right" } else { "left" };
    let shown = serde_json::json!({ "groupId": group_id, "side": side });
    if let Some(wv) = app.get_webview(SUB_WEBVIEW) {
        wv.set_position(LogicalPosition::new(x, y))
            .map_err(|e| format!("вылет подпапки: {e}"))?;
        wv.set_size(LogicalSize::new(SUB_WIDTH, h.max(1.0)))
            .map_err(|e| format!("вылет подпапки: {e}"))?;
        let _ = wv.show();
        let _ = tauri::Emitter::emit_to(&app, SUB_WEBVIEW, "bm-sub-show", shown);
        return Ok(true);
    }
    wait_pending_destroy();
    // первый вылет этой панели: группа — в адресе (тот же путь, что у панели)
    let url = tauri::WebviewUrl::App(
        format!("index.html?panel=bmsub&group={group_id}").into(),
    );
    let builder = WebviewBuilder::new(SUB_WEBVIEW, url)
        .disable_drag_drop_handler()
        // Язык интерфейса (duopulse-136): до скриптов панели — src/i18n.
        .initialization_script(crate::settings::ui_lang_script(
            &crate::proxy::profile_dir(),
        ))
        .additional_browser_args(crate::startup_proxy_args());
    window
        .add_child(
            builder,
            LogicalPosition::new(x, y),
            LogicalSize::new(SUB_WIDTH, h.max(1.0)),
        )
        .map_err(|e| format!("вылет подпапки: {e}"))?;
    // создание child-webview перехватывает фокус ОС (duopulse-097); меню папки
    // открывается без фокуса — возвращаем его UI-webview
    if let Some(ui) = app.get_webview("main") {
        let _ = ui.set_focus();
    }
    Ok(true)
}

/// Спрятать вылет подпапки (курсор ушёл и со строки, и с вылета; клик по
/// строке — спуск внутрь; перерисовка или прокрутка панели). Webview живёт до
/// закрытия панели — следующее наведение лишь переставляет его.
#[tauri::command]
pub async fn ui_panel_sub_hide(app: AppHandle) -> Result<(), String> {
    if let Some(wv) = app.get_webview(SUB_WEBVIEW) {
        let _ = wv.hide();
    }
    Ok(())
}

/// Дождаться отложенных разрушений (создание webview поверх конкурирующего
/// wv.close() подвисает — bounded-ожидание ≤600 мс, обычный случай 0 мс).
fn wait_pending_destroy() {
    for _ in 0..60 {
        if PANEL_PENDING.load(Ordering::SeqCst) == 0 {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
}

/// Закрыть панель, если открыт именно этот kind (диалог авторизации закрывается
/// по исходу навигации владельца, duopulse-148; другие панели не трогаем —
/// close() закрыл бы и главное меню).
pub fn close_if_kind(app: &AppHandle, kind: &str) {
    if OPEN_KIND.lock().unwrap().as_deref() == Some(kind) {
        close(app);
    }
}

/// Новый webview в окне main (вкладка/внутренняя страница) — панель больше не
/// верхняя по композитору: закрываем. Вызывается из TabManager::create.
pub fn close_if_open(app: &AppHandle) {
    if app.get_webview(PANEL_WEBVIEW).is_some() {
        wait_pending_destroy();
        close(app);
    }
}

/// Окно main сдвинуто/ресайзнуто/ушло в fullscreen — якорь панели устарел.
pub fn close_on_main_geometry_change(app: &AppHandle) {
    close_if_open(app);
}

/// Клик по контенту страницы (сообщение dp-close-panel из content-скрипта):
/// выпадающая панель закрывается кликом мимо, как нативный дропдаун.
/// Бар «Сохранить пароль?» и диалог авторизации — не дропдауны: клики по
/// странице их не трогают (бабл — duopulse-142; диалог 401 — модальный,
/// как в Chrome, duopulse-148).
pub fn on_content_close_message(app: &AppHandle) {
    let spare = matches!(
        OPEN_KIND.lock().unwrap().as_deref(),
        Some("pwsave") | Some("auth")
    );
    if !spare {
        close_if_open(app);
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn clamp_держит_в_границах() {
        let (pos, max) = (1200.0f64, 1000.0f64);
        assert_eq!(pos.min(max), 1000.0);
        assert_eq!((-50.0f64).clamp(0.0, max), 0.0);
    }
}

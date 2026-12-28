//! Popup-ОКНА window.open (карточка duopulse-322, жалоба «попытался оплатить
//! по Google Pay — окно оплаты не загрузилось, [OR_BIBED_15]»).
//!
//! Диагноз. Кнопка Google Pay открывает окно оплаты скриптовым window.open с
//! фичами окна и общается с ним через window.opener/postMessage. Прежний код
//! каждый NewWindowRequested превращал в фоновую вкладку (Handled=true без
//! put_NewWindow): у вкладки window.opener === null и window.name пуст — окно
//! оплаты решает «pop-up отключены» (OR_BIBED_15). Стенд e2e/popups/
//! popup-window.mjs на коде до фикса: opener=false, name="", postMessage в
//! обе стороны не ходит.
//!
//! Механика. Обработчик on_new_window (wry: NewWindowRequested → отложенный
//! вызов на цикле событий, Deferral держит скрипт открывшей страницы): запрос
//! с фичами окна (размер/позиция) → отдельное popup-окно (WebviewWindowBuilder),
//! чей webview создаётся в среде открывшего (window_features → окружение
//! opener'а: тот же профиль, инкогнито-вкладка → инкогнито-окно) и
//! подставляется ответом NewWindowResponse::Create (put_NewWindow): у страницы
//! окна работают window.opener, window.name, postMessage. Окно — owned-окно
//! владельца (parent): всегда поверх, закрывается вместе с ним.
//!
//! Особенности подставленного окна (замеры пробником карточки). Обработчики
//! контента ставятся ДО навигации — первый запрос popup'а несёт
//! Chrome-идентичность (duopulse-259: UA без Edg/, sec-ch-ua с брендами Google
//! Chrome; у вкладки первый запрос её обгоняет). navigator.userAgentData в JS
//! согласован с запросами с duopulse-325 (content_machinery! кладёт init-скрипт
//! content/chrome-identity.js с старта документа, Core переписывает брендовые
//! sec-ch-ua подресурсов). WebMessage ПЕРВОГО настоящего документа popup'а до
//! Core не доходит (duopulse-326: WebView2 после подстановки окна не подключает
//! каналу «страница → хозяин» этот документ — сообщения не получает никто;
//! ответы Core → страница и все следующие документы работают; замеры и
//! отвергнутые попытки — шапка content/popup-ipc-shim.js). Транспорт подменяет
//! init-скрипт ipc_shim: сообщения бандла уходят POST на адрес-маркер
//! IPC_ENDPOINT, Core перехватывает запрос и передаёт тому же обработчику, что
//! WebMessageReceived вкладок. WindowCloseRequested до Core доходит (страховка
//! install_close_watcher ловит родной close() мимо шима — проверка 17 стенда).
//! События навигации, сетевой перехват и заголовок приходят исправно.
//!
//! window.close() страницы: первый скрипт popup-окна — шим CLOSE_SHIM: close()
//! ведёт на адрес-маркер CLOSE_URL, on_navigation его ловит и закрывает окно
//! (хост закрывает WebContents — opener видит window.closed). Страховка
//! install_close_watcher — если WindowCloseRequested всё же поднялся. Прочие
//! запросы (target=_blank, window.open без фич) — прежней дорожкой: фоновая
//! вкладка TabManager (карточки 057/088).
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2;

use tauri::webview::{NewWindowFeatures, NewWindowResponse};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// Попап не крошечный и не больше экрана владельца (Chrome так же урезает
/// окно до видимой области); без фич размера — 800×600.
const MIN_WIDTH: f64 = 200.0;
const MIN_HEIGHT: f64 = 120.0;
const DEFAULT_WIDTH: f64 = 800.0;
const DEFAULT_HEIGHT: f64 = 600.0;
/// Экран владельца недоступен (окно уже без монитора) — запасной потолок Full HD.
const FALLBACK_SCREEN: (f64, f64) = (1920.0, 1080.0);

/// Адрес-маркер window.close() страницы popup-окна: шим CLOSE_SHIM ведёт окно
/// на него, on_navigation ловит, закрывает окно и отменяет навигацию.
const CLOSE_URL: &str = "about:blank#duopulse-popup-close";

/// window.close() страницы popup-окна. Родной close() Core видит только
/// событием WindowCloseRequested (wry на него лишь разрушает контейнер webview
/// — окно закрывает страховка install_close_watcher), а без close не живёт ни
/// одно окно оплаты/авторизации. Шим ставится до скриптов страницы (после
/// транспорта ipc_shim) и только в верхнем документе: close() ведёт на
/// адрес-маркер CLOSE_URL — событие навигации Core видит и закрывает окно.
const CLOSE_SHIM: &str = r#"(function () {
  if (window.top !== window) return;
  try {
    Object.defineProperty(window, 'close', {
      value: function close() {
        try {
          location.replace('about:blank#duopulse-popup-close');
        } catch (e) {}
      },
      writable: true,
      configurable: true,
      enumerable: true
    });
  } catch (e) {}
})();"#;

/// Адрес-маркер транспорта сообщений контента popup-окон (duopulse-326,
/// content/popup-ipc-shim.js): init-скрипт шлёт сообщения бандла POST-ом сюда,
/// Core перехватывает запрос в WebResourceRequested (install_request_blocker)
/// и передаёт телу тот же обработчик, что у WebMessageReceived вкладок. Хост
/// в зарезервированной зоне .invalid (RFC 6761): без перехвата запрос не
/// уйдёт дальше DNS-вопроса об имени — тело сообщения наружу не попадает.
pub(crate) const IPC_ENDPOINT: &str = "https://duopulse-ipc.invalid/__duopulse_message";

const IPC_SHIM_SOURCE: &str = include_str!("../../content/popup-ipc-shim.js");

/// Init-скрипт транспорта popup-окна (первым, до бандла). Пустая строка —
/// транспорт выключен (DUOPULSE_POPUP_IPC=0: A/B стендов — в первом документе
/// окна ответы Core пропадают, как до карточки).
fn ipc_shim() -> String {
    if std::env::var("DUOPULSE_POPUP_IPC").map(|v| v != "0").unwrap_or(true) {
        IPC_SHIM_SOURCE.replace("__DUOPULSE_POPUP_IPC_ENDPOINT__", IPC_ENDPOINT)
    } else {
        String::new()
    }
}

struct Popup {
    label: String,
    /// Метка открывшего webview (вкладка main-окна, окно приложения, другой попап).
    opener: String,
    incognito: bool,
}

static POPUPS: Mutex<Vec<Popup>> = Mutex::new(Vec::new());
static SEQ: AtomicU64 = AtomicU64::new(0);

fn popups() -> MutexGuard<'static, Vec<Popup>> {
    POPUPS.lock().unwrap_or_else(|p| p.into_inner())
}

/// Фичи окна заданы (размер или позиция) — Chrome такую пару window.open
/// открывает отдельным окном; без фич — вкладкой.
fn wants_popup(has_size: bool, has_position: bool) -> bool {
    has_size || has_position
}

/// Размер popup: запрошенный в границах [минимум, экран]; NaN/бесконечность —
/// дефолт.
fn fit_size(width: f64, height: f64, screen: (f64, f64)) -> (f64, f64) {
    let fit = |value: f64, default: f64, min: f64, max: f64| {
        let max = max.max(min);
        let value = if value.is_finite() { value } else { default };
        value.clamp(min, max)
    };
    (
        fit(width, DEFAULT_WIDTH, MIN_WIDTH, screen.0),
        fit(height, DEFAULT_HEIGHT, MIN_HEIGHT, screen.1),
    )
}

/// Схема, которую popup-окну разрешено грузить: сайты и about:blank (окно под
/// document.write — `window.open('', 'имя', 'width=…')`); прочие блокированы.
fn scheme_allowed(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https" | "about")
}

/// Центр окна владельца в его логических координатах (владельца нет — 100,100).
fn center_on(owner: Option<&WebviewWindow<tauri::Wry>>, width: f64, height: f64) -> (f64, f64) {
    let Some(owner) = owner else {
        return (100.0, 100.0);
    };
    let scale = owner.scale_factor().unwrap_or(1.0);
    let (Ok(pos), Ok(size)) = (owner.outer_position(), owner.outer_size()) else {
        return (100.0, 100.0);
    };
    let pos = pos.to_logical::<f64>(scale);
    let size = size.to_logical::<f64>(scale);
    (
        pos.x + (size.width - width) / 2.0,
        pos.y + (size.height - height) / 2.0,
    )
}

fn remember(label: &str, opener: &str, incognito: bool) {
    popups().push(Popup {
        label: label.to_string(),
        opener: opener.to_string(),
        incognito,
    });
}

fn labels_of(opener: &str) -> Vec<String> {
    popups()
        .iter()
        .filter(|p| p.opener == opener)
        .map(|p| p.label.clone())
        .collect()
}

/// webview — popup-окно инкогнито-вкладки (среда и изоляция — открывшей страницы).
pub(crate) fn is_incognito(label: &str) -> bool {
    popups().iter().any(|p| p.label == label && p.incognito)
}

/// webview — открытое popup-окно (метка в реестре).
#[cfg(test)]
pub(crate) fn is_popup(label: &str) -> bool {
    popups().iter().any(|p| p.label == label)
}

/// Окно закрылось (WindowEvent::Destroyed).
pub(crate) fn forget(label: &str) {
    popups().retain(|p| p.label != label);
}

/// Закрыть popup-окна с метками labels. Закрытие уходит задачей: из
/// обработчиков WebView2/событий окна окно своего же webview не трогаем, а
/// WindowMessage::Close на потоке цикла событий tauri-runtime-wry паникует.
fn close_labels(app: &AppHandle, labels: Vec<String>) {
    for label in &labels {
        forget(label);
    }
    if labels.is_empty() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        for label in labels {
            match app.get_webview_window(&label) {
                Some(window) => {
                    if let Err(e) = window.close() {
                        eprintln!("popup: закрытие окна {label}: {e}");
                    }
                }
                None => eprintln!("popup: окно {label} уже закрыто"),
            }
        }
    });
}

/// Закрыть popup-окна, открытые webview «opener» (закрытие вкладки или окна
/// приложения — попапы уходят вместе с ним; иначе инкогнито-окно пережило бы
/// чистку среды последней инкогнито-вкладки).
pub(crate) fn close_of(app: &AppHandle, opener: &str) {
    close_labels(app, labels_of(opener));
}

/// window.close() страницы popup-окна (WindowCloseRequested): wry на это
/// событие разрушает лишь контейнер webview — окно DuoPulse закрываем сами.
unsafe fn install_close_watcher(core: &ICoreWebView2, app: &AppHandle, label: &str) {
    use webview2_com::WindowCloseRequestedEventHandler;

    let app = app.clone();
    let label = label.to_string();
    let res = core.add_WindowCloseRequested(
        &WindowCloseRequestedEventHandler::create(Box::new(move |_sender, _args| {
            eprintln!("popup: window.close() из окна {label}");
            close_labels(&app, vec![label.clone()]);
            Ok(())
        })),
        std::ptr::null_mut(),
    );
    if let Err(e) = res {
        eprintln!("popup: WindowCloseRequested не установлен: {e}");
    }
}

/// on_navigation popup-окна (duopulse-322): адрес-маркер window.close()
/// (CLOSE_URL) — окно закрывается, навигация отменяется.
fn navigation_handler(app: &AppHandle, label: &str) -> impl Fn(&Url) -> bool + Send + 'static {
    let app = app.clone();
    let label = label.to_string();
    move |url| {
        if url.as_str() == CLOSE_URL {
            close_labels(&app, vec![label.clone()]);
            return false;
        }
        true
    }
}

/// Обработчик window.open / target=_blank контентного webview с меткой
/// «opener» (вкладка, окно приложения, другой попап) — строителям вкладок и
/// popup-окон (on_new_window). Решение одно для всех поверхностей:
/// popup с фичами окна → отдельное окно (Create), остальное — прежняя дорожка
/// карточек 057/088, фоновая вкладка (Deny + TabManager::open_background).
pub(crate) fn new_window_handler(
    app: &AppHandle,
    opener: &str,
) -> impl Fn(Url, NewWindowFeatures) -> NewWindowResponse<tauri::Wry> + Send + 'static {
    let app = app.clone();
    let opener = opener.to_string();
    move |url, features| {
        // Окно приложения (этап 2 duopulse-249): свой origin — навигация
        // внутри app-окна, чужой — вкладка main (+ фокус), main закрыт —
        // навигация в app-окне (деграда). Запрос обработан там.
        if crate::webapps::window::handle_new_window(&app, &opener, url.as_str()) {
            return NewWindowResponse::Deny;
        }
        let incognito =
            app.state::<crate::tabs::TabManager>().is_incognito(&opener) || is_incognito(&opener);
        if wants_popup(features.size().is_some(), features.position().is_some()) {
            if !scheme_allowed(&url) {
                return NewWindowResponse::Deny; // чужая схема — блокировано
            }
            return match open(&app, &opener, incognito, features) {
                Ok(window) => NewWindowResponse::Create { window },
                Err(e) => {
                    eprintln!("popup: окно не открылось ({opener} → {url}): {e}");
                    NewWindowResponse::Deny
                }
            };
        }
        // Вкладка: только http(s) — прочие схемы (about:blank и т.п.) блокированы.
        if !matches!(url.scheme(), "http" | "https") {
            return NewWindowResponse::Deny;
        }
        // Создание webview — async-задачей: round-trip создания нельзя делать
        // на потоке цикла событий, см. tabs::open.
        let app = app.clone();
        let opener = opener.clone();
        let uri = url.to_string();
        tauri::async_runtime::spawn(async move {
            let manager = app.state::<crate::tabs::TabManager>();
            // ссылка из инкогнито-вкладки открывается инкогнито (096)
            let incognito = manager.is_incognito(&opener);
            if let Err(e) = manager.open_background(&app, uri.clone(), incognito) {
                eprintln!("tabs: new-window не открыл {uri}: {e}");
            }
        });
        NewWindowResponse::Deny
    }
}

/// Открыть popup-окно для запроса window.open: webview в среде открывшего,
/// размер/позиция — из фич запроса (урезаны до экрана, без позиции — центр
/// окна владельца), owned-окно владельца. Возвращается строителю ответа
/// NewWindowResponse::Create — навигацию на адрес запроса выполнит WebView2
/// после Deferral. Popup из инкогнито-вкладки — тоже InPrivate (duopulse-324):
/// среду открывшего переносит window_features, режим инкогнито — только
/// здесь; popup без флага рождался в общем профиле, и WebView2 не навигировал
/// его из InPrivate-вкладки (окно стояло на about:blank).
pub(crate) fn open(
    app: &AppHandle,
    opener: &str,
    incognito: bool,
    features: NewWindowFeatures,
) -> Result<WebviewWindow<tauri::Wry>, String> {
    let seq = SEQ.fetch_add(1, Ordering::Relaxed) + 1;
    let label = format!("popup-{seq}");
    // Владелец окна — окно открывшего webview: у app-окна и попапа метка webview
    // совпадает с меткой окна; вкладки main-окна своей метки окна не имеют.
    let owner = app
        .get_webview_window(opener)
        .or_else(|| app.get_webview_window("main"));
    let scale = owner
        .as_ref()
        .and_then(|w| w.scale_factor().ok())
        .unwrap_or(1.0);
    let screen = owner
        .as_ref()
        .and_then(|w| w.current_monitor().ok().flatten())
        .map(|m| {
            let s = m.size().to_logical::<f64>(scale);
            (s.width, s.height)
        })
        .filter(|(w, h)| *w > 0.0 && *h > 0.0)
        .unwrap_or(FALLBACK_SCREEN);
    let (width, height) = fit_size(
        features.size().map_or(DEFAULT_WIDTH, |s| s.width),
        features.size().map_or(DEFAULT_HEIGHT, |s| s.height),
        screen,
    );
    // Позиция: запрошенная; не задана — по центру окна владельца (как Chrome).
    let (x, y) = features
        .position()
        .map(|p| (p.x, p.y))
        .unwrap_or_else(|| center_on(owner.as_ref(), width, height));
    let start = WebviewUrl::External(Url::parse("about:blank").expect("about:blank — валидный URL"));
    let mut builder = WebviewWindowBuilder::new(app, &label, start)
        // Транспорт сообщений контента — первым: первый настоящий документ
        // popup'а не владеет нативным каналом страницы → Core (duopulse-326)
        .initialization_script(&ipc_shim())
        .initialization_script(CLOSE_SHIM)
        .title("")
        .resizable(true)
        .min_inner_size(MIN_WIDTH, MIN_HEIGHT)
        .focused(true)
        // Инкогнито-вкладка → инкогнито-окно (duopulse-324): тот же профиль
        // InPrivate, что у открывшего webview — popup видит сессию
        // инкогнито-вкладки, общий профиль не видит данных popup.
        .incognito(incognito)
        // Сперва фичи запроса: window_features подставляет ОКРУЖЕНИЕ открывшего
        // webview (условие Create: тот же профиль; инкогнито-вкладка →
        // инкогнито-окно); затем урезанные размер/позицию — поздние вызовы
        // перекрывают ранние. Режим инкогнито фичи НЕ переносят — только флагом
        // выше.
        .window_features(features)
        .position(x, y)
        .inner_size(width, height);
    if let Some(owner) = &owner {
        // Owned-окно (Chrome так же открывает попапы): всегда поверх
        // владельца, прячется вместе с его минимизацией, закрывается вместе с ним.
        builder = builder
            .parent(owner)
            .map_err(|e| format!("владелец popup-окна: {e}"))?;
    }
    let builder = crate::tabs::content_machinery!(builder, app)
        .on_navigation(navigation_handler(app, &label))
        // Заголовок окна — заголовок документа (до первой смены — пустой).
        .on_document_title_changed(|wv, title| {
            let _ = wv.set_title(&title);
        })
        // Попап из попапа (3-D Secure внутри окна оплаты и т.п.) — та же логика.
        .on_new_window(new_window_handler(app, &label));
    let window = builder
        .build()
        .map_err(|e| format!("создание popup-окна: {e}"))?;
    // Обработчики контента — ДО навигации: окно рождается на about:blank,
    // запрос уйдёт после Deferral; в т.ч. Chrome-идентичность первого запроса
    // (duopulse-259).
    let app_handlers = app.clone();
    let label_handlers = label.clone();
    window
        .with_webview(move |wv| unsafe {
            // Контроллер достаём до передачи wv дальше (install берёт wv по
            // значению) — обработчик window.close() вешаем на тот же core.
            let controller = wv.controller();
            crate::install_content_handlers(wv, &app_handlers, &label_handlers);
            if incognito {
                // контроль изоляции (duopulse-324): popup обязан быть InPrivate
                crate::tabs::note_inprivate(&controller, &label_handlers);
            }
            if let Ok(core) = controller.CoreWebView2() {
                install_close_watcher(&core, &app_handlers, &label_handlers);
            }
        })
        .map_err(|e| format!("обработчики popup-окна: {e}"))?;
    // Запрошенная позиция могла оказаться за пределами мониторов — окно,
    // которого не видно ни на одном, возвращаем на основной (паттерн
    // webapps::window).
    if window.current_monitor().ok().flatten().is_none() {
        if let Ok(Some(primary)) = app.primary_monitor() {
            let scale = window.scale_factor().unwrap_or(1.0);
            let pos = primary.position();
            let size = primary.size().to_logical::<f64>(scale);
            let _ = window.set_position(tauri::LogicalPosition::new(
                pos.x as f64 + (size.width - width) / 2.0,
                pos.y as f64 + (size.height - height) / 2.0,
            ));
        }
    }
    remember(&label, opener, incognito);
    let label_ev = label.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::Destroyed = event {
            forget(&label_ev);
        }
    });
    eprintln!(
        "popup: окно {label} для «{opener}»{}",
        if incognito { " (инкогнито)" } else { "" }
    );
    Ok(window)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Popup — только запрос с фичами окна (размер или позиция); target=_blank
    /// и window.open без фич остаются вкладкой (карточки 057/088).
    #[test]
    fn popup_only_with_window_features() {
        assert!(wants_popup(true, false));
        assert!(wants_popup(false, true));
        assert!(wants_popup(true, true));
        assert!(!wants_popup(false, false));
    }

    /// Размер popup: запрошенный в границах экрана, не крошечный, NaN — дефолт.
    #[test]
    fn popup_size_fits_screen() {
        assert_eq!(fit_size(520.0, 420.0, (1920.0, 1080.0)), (520.0, 420.0));
        assert_eq!(fit_size(5000.0, 3000.0, (1366.0, 768.0)), (1366.0, 768.0));
        assert_eq!(fit_size(10.0, 10.0, (1920.0, 1080.0)), (MIN_WIDTH, MIN_HEIGHT));
        assert_eq!(
            fit_size(f64::NAN, f64::INFINITY, (1920.0, 1080.0)),
            (DEFAULT_WIDTH, DEFAULT_HEIGHT)
        );
        // экран меньше минимума — минимум
        assert_eq!(fit_size(5000.0, 5000.0, (100.0, 50.0)), (MIN_WIDTH, MIN_HEIGHT));
    }

    /// Popup-окну разрешены сайты и about:blank; чужие схемы блокированы.
    #[test]
    fn popup_scheme_policy() {
        assert!(scheme_allowed(&Url::parse("https://pay.google.com/gp/p/loading").unwrap()));
        assert!(scheme_allowed(&Url::parse("about:blank").unwrap()));
        assert!(!scheme_allowed(&Url::parse("javascript:alert(1)").unwrap()));
        assert!(!scheme_allowed(&Url::parse("file:///C:/Windows/win.ini").unwrap()));
    }

    /// Транспорт duopulse-326: шим несёт адрес-маркер Core ровно одним
    /// местом, после подстановки адрес в скрипте есть, маркера не остаётся.
    /// A/B-флажок DUOPULSE_POPUP_IPC=0 читает окружение процесса — его держит
    /// стенд e2e/popups/popup-window.mjs.
    #[test]
    fn ipc_shim_carries_endpoint() {
        assert!(IPC_ENDPOINT.starts_with("https://duopulse-ipc.invalid/"));
        assert_eq!(IPC_SHIM_SOURCE.matches("__DUOPULSE_POPUP_IPC_ENDPOINT__").count(), 1);
        let shim = IPC_SHIM_SOURCE.replace("__DUOPULSE_POPUP_IPC_ENDPOINT__", IPC_ENDPOINT);
        assert!(shim.contains(IPC_ENDPOINT));
        assert!(!shim.contains("__DUOPULSE_POPUP_IPC_ENDPOINT__"));
    }

    /// Реестр попапов: инкогнито-флаг, принадлежность окну и закрытие по
    /// открывшему webview (вкладка закрывается — её окна уходят вместе с ней).
    #[test]
    fn registry_tracks_incognito_and_opener() {
        const OPENER: &str = "tab-popup-registry-test";
        remember("popup-registry-test-a", OPENER, true);
        remember("popup-registry-test-b", OPENER, false);
        assert!(is_incognito("popup-registry-test-a"));
        assert!(!is_incognito("popup-registry-test-b"));
        assert!(!is_incognito("tab-unknown"));
        assert!(is_popup("popup-registry-test-a"));
        assert!(!is_popup("tab-1"));
        let mut labels = labels_of(OPENER);
        labels.sort();
        assert_eq!(labels, ["popup-registry-test-a", "popup-registry-test-b"]);
        assert!(labels_of("tab-without-popups").is_empty());
        forget("popup-registry-test-a");
        assert_eq!(labels_of(OPENER), ["popup-registry-test-b"]);
        forget("popup-registry-test-b");
        assert!(labels_of(OPENER).is_empty());
        assert!(!is_popup("popup-registry-test-b"));
    }
}

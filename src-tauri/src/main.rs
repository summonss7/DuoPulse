// DuoPulse — M0 спайк: Tauri 2 + WebView2 против YouTube (карточка duopulse-003).
// Внешний прокси SOCKS5/HTTP(S) — задача 1.8 этапа M1 (карточка duopulse-009).
// IPC-контракт bridge (команды/события UI|Content ↔ Core) — задача 1.1,
// реализация и регистрация команд — src/bridge.rs (docs/05 §1–2).
// Менеджер вкладок (мульти-webview, таб-бар) — задача 1.2, src/tabs/;
// восстановление сессии (ленивое, session.json в профиле) — задача 1.6,
// src/tabs/session.rs: сохранение при каждой мутации и при выходе (RunEvent).
//
// Архитектура (docs/02-architecture.md, слои Shell/UI):
//   окно "main"
//     ├─ webview UI (label "main", фронтенд из ../dist): таб-бар + адресная строка
//     └─ webview вкладок "tab-N" (дочерние, удалённые сайты): активная видна,
//        остальные скрыты; жизненным циклом управляет src/tabs/ (задача 1.2)
//
// Проверяемые гипотезы M0 (сохранены на каждой вкладке):
//   1) WebView2 играет видео YouTube (1080p60/4K) — мониторит инжектируемый скрипт;
//   2) инжекция content-скрипта в каждый документ
//      (WebviewBuilder::initialization_script → AddScriptToExecuteOnDocumentCreatedAsync);
//   3) перехват сетевых запросов (WebResourceRequested):
//      запросы с путём /duopulse_block_test_probe получают 403 + X-DuoPulse-Block: 1.
//
// Прокси/роутер (docs/02 §6): WebView2 ПОСТОЯННО направлен на локальный
// SOCKS5-роутер Core (задача 6.1) — аргументы --proxy-server задаются на
// старте и указывают на 127.0.0.1:<port>; режим (direct/upstream) роутер
// меняет на лету, тумблер прокси перезапуска не требует. Креденшалы внешнего
// прокси (задача 1.8) подставляет роутер из DPAPI — обработчик
// BasicAuthenticationRequested больше не нужен. Если роутер не поднялся —
// деградация к поведению инкремента A (внешний прокси напрямую / без прокси).

// schemars schema!-макросы в contract_json (bridge.rs) вложены в один json!:
// с ростом словаря (v2: subtitles.load_file) глубина экспансии превысила
// дефолт макро-рекурсии rustc (128).
#![recursion_limit = "512"]
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod adblock;
/// Аккаунт Aila и синк паролей между устройствами (этап 4 duopulse-106).
mod aila;
mod asr;
/// HTTP-авторизация сайта (карточка duopulse-148): 401-челлендж роутера —
/// диалог логин/пароль (панель auth) вместо падения навигации с кодом 17.
mod auth;
mod bridge;
mod chrome_menu;
mod chrome_panel;
/// Загрузка видео/аудио/субтитров (карточка duopulse-118): yt-dlp + ffmpeg
/// по требованию, субтитры — контент-адаптером активной вкладки.
mod download;
/// Документы Word (.docx) во встроенном просмотрщике (этап 1 duopulse-264):
/// чистые функции (URL duopulse://docs, куски base64) — общие с мобильной
/// либой; команды контракта docs.* — в bridge.rs.
mod docs;
/// Фавиконы сайтов (карточка duopulse-161): фетч `<link rel=icon>` + фолбэки
/// для строки закладок, кэш — таблица favicons профиля (history).
mod favicon;
mod history;
mod omnibox;
/// Менеджер паролей (этап 1 duopulse-106): passwords.db + ключ под DPAPI.
mod passwords;
mod perf;
mod popup;
mod prefetch;
mod proxy;
mod secrets;
mod settings;
mod subtitles;
mod tabs;
// Чистые части мобильного duo-модуля (карточка duopulse-228): константы
// innertube/gtx и парсеры — единый источник с мобильной веткой (сеть там —
// cfg(mobile), сюда не попадает).
mod duo_mobile;
// Фолбэк-добыча дорожек YouTube ядром десктопа (карточка duopulse-228):
// innertube player + gtx-пачки для деградированных сессий без captions.
mod yt_fallback;
mod translate;
mod translate_menu;
mod updater;
// «Просмотреть код страницы» (duopulse-301): хранилище исходников + скрипт
// сбора в странице; просмотрщик — duopulse://viewsource?id=<N>.
mod viewsource;
mod video_sound;
// Геометрия главного окна (duopulse-271, п.4): размер/позиция/развёрнутость
// переживают закрытие — profile/window.json, чистые функции + память сессии.
mod window_state;
// Установка сайтов как приложения (этап 1 duopulse-243): стор web_apps,
// кэш меты по вкладке, иконки, ярлыки .lnk (COM) — Windows-механика,
// мобильная ветка — этап 3 (CARDS/250).
mod webapps;
mod vpn;

use std::sync::OnceLock;

use tauri::{AppHandle, Manager};

#[cfg(windows)]
use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2, ICoreWebView2Environment};

/// Метка фазы старта: «[startup] <фаза>: N мс» от входа в main (печать +
/// накопление для страницы «Диагностика» — perf::record_phase, задачи 2.4/2.5).
fn startup_mark(stage: &str) {
    perf::record_phase(stage);
}

/// Путь-маркер для теста сетевого перехвата: такие запросы блокируются (403).
const BLOCK_TEST_PATH: &str = "/duopulse_block_test_probe";

/// Content-скрипты каждой вкладки (docs/02 §4): монитор M0 + горячие клавиши
/// таб-бара (задача 1.2) + монитор медиа для спящего режима (задача 2.3) +
/// косметика блокировщика (задача 2.2) + бандл субтитров (задача 3.2) +
/// трекер SPA-навигации (карточка duopulse-057).
pub(crate) const CONTENT_INIT_SCRIPT_M0: &str = include_str!("../../content/m0-spike.js");
pub(crate) const CONTENT_INIT_SCRIPT_HOTKEYS: &str =
    include_str!("../../content/chrome-hotkeys.js");
pub(crate) const CONTENT_INIT_SCRIPT_URL_WATCH: &str = include_str!("../../content/url-watch.js");
pub(crate) const CONTENT_INIT_SCRIPT_MEDIA: &str = include_str!("../../content/media-watch.js");
pub(crate) const CONTENT_INIT_SCRIPT_COSMETIC: &str = include_str!("../../content/cosmetic.js");
/// Субтитры (M3, задача 3.2): content/*.ts → esbuild-IIFE → content/gen/
/// (npm run build:content, входит в npm run dev/build). Генерат в .gitignore,
/// как dist/: cargo требует его до сборки — fresh clone собирает npm-шагом.
pub(crate) const CONTENT_INIT_SCRIPT_SUBTITLES: &str =
    include_str!("../../content/gen/duopulse-content.js");
/// Кнопка «Пропустить рекламу» на YouTube (карточка duopulse-076): SSAI-преролл
/// вшит в медиапоток — фильтры его не снимают; кнопка — ручная эскалация
/// (seek в конец секции → перезагрузка с &t=, «лотерея SSAI» из карточки 072).
pub(crate) const CONTENT_INIT_SCRIPT_AD_SKIP: &str = include_str!("../../content/ad-skip.js");
/// Закрытие панелей хрома кликом по контенту (карточка duopulse-090): панель —
/// child-webview, клик «мимо» уходит в документ вкладки; репорт сюда.
pub(crate) const CONTENT_INIT_SCRIPT_PANEL_CLOSE: &str =
    include_str!("../../content/panel-close.js");

/// Аргументы окружения WebView2, зафиксированные на старте приложения:
/// каждая новая вкладка наследует их (сменить можно только перезапуском).
/// С роутером (задача 6.1) здесь всегда socks5://127.0.0.1:<port> — режим
/// переключает роутер, аргументы от режима не зависят.
static STARTUP_PROXY_ARGS: OnceLock<String> = OnceLock::new();

/// Порт loopback-эндпоинта ранней косметики (adblock::start_early_endpoint,
/// карточка duopulse-044): 0 — эндпоинта нет, content/cosmetic.js работает
/// только асинхронным путём. Встраивается в init-скрипт косметики до создания
/// первой вкладки.
static EARLY_COSMETIC_PORT: OnceLock<u16> = OnceLock::new();

/// Init-скрипт косметики с портом раннего канала (плейсхолдер заменяется;
/// карточка 044).
pub(crate) fn content_init_script_cosmetic() -> String {
    crate::CONTENT_INIT_SCRIPT_COSMETIC.replace(
        "__DUOPULSE_COSMETIC_PORT__",
        &EARLY_COSMETIC_PORT
            .get()
            .map(|p| p.to_string())
            .unwrap_or_else(|| "0".into()),
    )
}

pub(crate) fn startup_proxy_args() -> &'static str {
    STARTUP_PROXY_ARGS.get().map(String::as_str).unwrap_or("")
}

/// Стартовый URL из argv (файлы ассоциаций PDF/видео — duopulse-119/176):
/// None — обычный старт «новая вкладка».
fn start_file_arg() -> Option<tauri::Url> {
    shell_arg_url(&std::env::args().collect::<Vec<_>>(), "")
}

/// Стартовая геометрия из DUOPULSE_E2E_WINDOW=x,y,w,h — только для e2e-смоуков
/// (окно в предсказуемом месте без SetWindowPos извне: mixed-DPI SetWindowPos
/// на не-aware окно делал его гигантом, живой прогон duopulse-271). Битый
/// формат — тихий None, стартуем с конструктора по умолчанию.
fn e2e_window_from_env() -> Option<window_state::Placement> {
    let raw = std::env::var("DUOPULSE_E2E_WINDOW").ok()?;
    let nums: Vec<f64> = raw
        .split(',')
        .map(|s| s.trim().parse::<f64>())
        .collect::<Result<_, _>>()
        .ok()?;
    if nums.len() != 4 {
        return None;
    }
    let p = window_state::Placement {
        x: nums[0],
        y: nums[1],
        width: nums[2],
        height: nums[3],
        maximized: false,
    };
    p.usable().then_some(p)
}

/// Поднять окно браузера (duopulse-255): setup — обычный старт, а меню
/// app-окна («Открыть в DuoPulse»/«Сохранённые пароли…»), single-instance
/// без main и деграда handle_new_window при закрытом main — создают его
/// по требованию: раньше путь вёл в никуда (окна «main» просто нет).
/// first_url — стартовая вкладка вместо новой (инициализация TabManager
/// ещё не прошла); при живом main вкладку открывает вызывающий.
pub(crate) fn ensure_main_window(
    app: &tauri::AppHandle,
    first_url: Option<String>,
) -> Result<tauri::WebviewWindow<tauri::Wry>, String> {
    if let Some(window) = app.get_webview_window("main") {
        return Ok(window);
    }
    // Прежняя геометрия окна (duopulse-271, п.4): размер/позиция/развёрнутость
    // при последнем закрытии — окно открывается таким, каким его закрыли
    // (как у Chrome); нет файла — конструктор по умолчанию. DUOPULSE_E2E_
    // WINDOW (x,y,w,h) — стартовый дефолт e2e-смоуков (без window.json);
    // сохранённая геометрия всегда важнее (проверяется именно восстановление).
    let saved = window_state::load(&crate::proxy::profile_dir()).filter(|p| p.usable());
    if let Some(p) = &saved {
        window_state::note_normal(p.x, p.y, p.width, p.height);
    }
    // Тот же конструктор, что у setup (заголовок с версией/датой сборки,
    // дроп-файлы вкладкой, язык UI до скриптов, аргументы окружения).
    let mut builder = tauri::WebviewWindowBuilder::new(
        app,
        "main",
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title(window_title(
        &app.package_info().version.to_string(),
        build_unix_stamp(),
    ))
    .inner_size(1360.0, 860.0)
    .min_inner_size(800.0, 600.0)
    .resizable(true)
    .disable_drag_drop_handler()
    .on_navigation({
        let ui_app = app.clone();
        move |url| {
            if url.scheme() != "file" {
                return true;
            }
            let url = url.to_string();
            let app = ui_app.clone();
            tauri::async_runtime::spawn(async move {
                let manager = app.state::<tabs::TabManager>();
                if let Err(e) = manager.open(&app, Some(url), None, false) {
                    eprintln!("[shell-open] дроп на хром: открыть вкладкой: {e}");
                }
            });
            false
        }
    })
    .initialization_script(crate::settings::ui_lang_script(
        &crate::proxy::profile_dir(),
    ))
    .additional_browser_args(startup_proxy_args());
    if let Some(p) = &saved {
        builder = builder.position(p.x, p.y).inner_size(p.width, p.height);
    } else if let Some(p) = e2e_window_from_env() {
        builder = builder.position(p.x, p.y).inner_size(p.width, p.height);
    }
    let window = builder
        .build()
        .map_err(|e| format!("создание окна main: {e}"))?;
    // Развёрнутость — maximize() после build: снимок разворота в size/position
    // не хранится, «нормальная» геометрия уже подана билдеру — «свернуть»
    // вернёт прежний размер, не гиганта.
    if saved.map(|p| p.maximized).unwrap_or(false) {
        let _ = window.maximize();
    }
    // Сохранённая позиция могла остаться за отключённым монитором — окно,
    // которого не видно ни на одном, возвращаем на основной (паттерн
    // webapps/window.rs).
    if window.current_monitor().ok().flatten().is_none() {
        if let Ok(Some(primary)) = app.primary_monitor() {
            let pos = primary.position();
            let size = primary
                .size()
                .to_logical::<f64>(window.scale_factor().unwrap_or(1.0));
            let _ = window.set_position(tauri::LogicalPosition::new(
                pos.x as f64 + (size.width - 1360.0) / 2.0,
                pos.y as f64 + (size.height - 860.0) / 2.0,
            ));
        }
    }
    // Дочерние webview вкладок делят окружение — живая сессия восстано-
    // вливается как при старте; first_url подменяет первую вкладку (как PDF
    // из argv: init сам поднимает активной при живой сессии). Мёртвые записи
    // вкладок закрытого main чистим — restore поверх живого списка писал
    // бы дубли (записи закрытия окна не вычеркиваются — persist_session на
    // ExitRequested их ещё читает).
    let manager = app.state::<tabs::TabManager>();
    manager.reset_closed();
    manager.init(app, first_url.map(|u| u.to_string()))?;
    manager.spawn_restore_materialize(app);
    // Геометрия вкладок реагирует на ресайз (как в setup); Resized/Moved копят
    // нормальные границы окна в память (duopulse-271), CloseRequested пишет
    // их на диск — окно откроется таким, каким его закрыли.
    let app_ev = app.clone();
    let w_ev = window.clone();
    window.on_window_event(move |event| {
        let kind = match event {
            tauri::WindowEvent::Resized(_) => "Resized",
            tauri::WindowEvent::Moved(_) => "Moved",
            tauri::WindowEvent::CloseRequested { .. } => "CloseRequested",
            tauri::WindowEvent::Destroyed => "Destroyed",
            tauri::WindowEvent::Focused(_) => "Focused",
            tauri::WindowEvent::ScaleFactorChanged { .. } => "ScaleChanged",
            _ => "other",
        };
        if let tauri::WindowEvent::Resized(_) = event {
            chrome_panel::close_on_main_geometry_change(&app_ev);
            app_ev.state::<tabs::TabManager>().relayout(&app_ev);
        }
        if let tauri::WindowEvent::Moved(_) = event {
            chrome_panel::close_on_main_geometry_change(&app_ev);
        }
        note_main_geometry(&w_ev, kind);
        if let tauri::WindowEvent::CloseRequested { .. } = event {
            save_main_geometry(&w_ev);
        }
    });
    let _ = window.show();
    Ok(window)
}

/// Поднять окно браузера к пользователю — ответ живого экземпляра на второй
/// старт (duopulse-333, жалоба «открываю видео/изображение — DuoPulse не
/// раскрывается, а стоит свёрнутым; открываю сам — файл внутри уже
/// открыт»). До правки обработчик звал show()+set_focus(): SW_SHOW свёрнутое
/// окно не разворачивает, а tao set_focus для свёрнутого — пустая операция
/// (`if is_visible && !is_minimized && !is_foreground`) — вкладка файла
/// открывалась в невидимом окне.
///
/// Порядок: свернутое развернуть → показать → фокус (set_focus у tao сам
/// снимает foreground-lock фонового процесса — Alt-трюк). Разворачиваем
/// только СВЁРНУТОЕ: SW_RESTORE развёрнутого на весь экран окна вернул бы
/// его в нормальный размер — «раскрыться» значит вернуться в то состояние,
/// в котором пользователь окно оставил (свёрнутое развёрнутым — снова
/// развёрнуто, это делает сама Windows). Спрятанное ИЗВНЕ окно (утилиты
/// «свернуть в трей» зовут SW_HIDE мимо tao; своего трея у DuoPulse нет)
/// show() не поднимает — tao помнит флаг «видимо» и не делает ничего:
/// такого показываем напрямую Win32.
pub(crate) fn activate_main_window(window: &tauri::Window<tauri::Wry>) {
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }
    let _ = window.show();
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            IsWindowVisible, ShowWindow, SW_SHOW,
        };
        if let Ok(raw) = window.hwnd() {
            let hwnd = HWND(raw.0);
            if !unsafe { IsWindowVisible(hwnd) }.as_bool() {
                unsafe {
                    let _ = ShowWindow(hwnd, SW_SHOW);
                }
            }
        }
    }
    let _ = window.set_focus();
}

/// Запомнить нормальные границы окна (duopulse-271, п.4): только когда окно
/// не развёрнуто и не свёрнуто — под разворотом inner_size это размер экрана
/// (после рестарта «свернуть» дало бы гиганта), свёрнутое шлёт Resized(0×0)
/// (грабля duopulse-195). Разворот ловится и по факту окна, и по покрытию:
/// при переходе в maximize событие Moved приходит ДО WM_SIZE, пока
/// is_maximized ещё false (живой смоук поймал подмену нормальных границ
/// размером экрана) — окно, покрывающее ≥98% своего монитора, развёрнуто.
/// Пишем в память сессии — на диск только при закрытии.
fn note_main_geometry(window: &tauri::WebviewWindow<tauri::Wry>, kind: &str) {
    let (Ok(size), Ok(pos), Ok(maximized)) =
        (window.inner_size(), window.outer_position(), window.is_maximized())
    else {
        return;
    };
    let scale = window.scale_factor().unwrap_or(1.0);
    let logical = size.to_logical::<f64>(scale);
    let pos_logical = pos.to_logical::<f64>(scale);
    // e2e-диагностика гонки maximize (duopulse-271): лог событий окна
    if std::env::var_os("DUOPULSE_E2E_LOG_GEOMETRY").is_some() {
        let mon = window.current_monitor().ok().flatten()
            .map(|m| (m.size().width, m.size().height));
        eprintln!(
            "[geometry] {kind} max={maximized} inner={size:?} outer_pos={pos:?} logical={logical:?} scale={scale} mon={mon:?}"
        );
    }
    if maximized || size.width == 0 || size.height == 0 {
        return;
    }
    if maximized_covers_screen(window, &size) {
        return;
    }
    window_state::note_normal(pos_logical.x, pos_logical.y, logical.width, logical.height);
}

/// Разворот, пойманный по покрытию: окно, покрывающее ≥90% монитора по ОБЕИМ
/// осям — не «нормальные» границы (полный монитор не берём: maximize — это
/// рабочая область минус панели, живой лог duopulse-271: окно 1920×1111 при
/// мониторе 1920×1200 — 92.6%, порог 98% его пропускал; панели редко >10%,
/// а окно ≥90%×90% и вручную тянуть на экран бессмысленно — «свернуть»
/// обязано вернуть прежнее, а не почти-экран). Сравнение в системных
/// координатах (виртуализация DPI хоста их не сводит с LogicalSize).
/// monitor неизвестен (переход между экранами) — не пишем.
fn maximized_covers_screen(window: &tauri::WebviewWindow<tauri::Wry>, size: &tauri::PhysicalSize<u32>) -> bool {
    let Some(Some(monitor)) = window.current_monitor().ok() else {
        return true; // монитор неизвестен — границам не доверяем
    };
    let mon = monitor.size();
    size.width as f64 >= mon.width as f64 * 0.90 && size.height as f64 >= mon.height as f64 * 0.90
}

/// Сохранить геометрию при закрытии окна (duopulse-271, п.4): развёрнутость —
/// по факту окна, нормальные границы — накопленные за сессию. Вызывается из
/// CloseRequested (окно ещё живо, геометрия читается) и страховочно из
/// ExitRequested (закрытие не крестиком: app.exit/restart — main мог уйти
/// раньше, тогда вызывающий молча не находит окно).
fn save_main_geometry(window: &tauri::WebviewWindow<tauri::Wry>) {
    let maximized = window.is_maximized().unwrap_or(false);
    let p = window_state::closing(maximized);
    if !p.usable() {
        return; // за сессию ни одного нормального кадра — нечего портить
    }
    window_state::save(&crate::proxy::profile_dir(), p);
}

/// Критерий M0: сетевой перехват через WebView2 WebResourceRequested.
///
/// ВАЖНО: tauri `on_web_resource_request` срабатывает только на запросы к
/// собственному tauri://-протоколу приложения, поэтому для внешних http/https
/// запросов регистрируем нативный COM-обработчик:
/// AddWebResourceRequestedFilter("*", ALL) + add_WebResourceRequested.
/// Задача 2.1: каждый http(s)-запрос проходит через движок блокировщика
/// (adblock-rs, src/adblock/): решение должно быть быстрым — обработчик
/// вызывается синхронно на UI-потоке WebView2.
///
/// Перезапись тел ответов ($replace, карточка duopulse-050): если запрос
/// проходит блокировку и под него есть replace-правила — обработчик берёт
/// Deferral, снимок запроса уходит в фоновую нить (самофетч через локальный
/// SOCKS5-роутер + замены в теле + CreateWebResourceResponse/SetResponse),
/// UI-поток возвращается сразу. Любой сбой — Deferral завершается без
/// ответа, и WebView2 выполняет свой сетевой запрос (слой перезаписи не
/// может ухудшить поведение страницы относительно своего отсутствия).
///
/// Источник запроса для движка: Referer (для подресурсов), при его отсутствии
/// URL вкладки tab_id; тип запроса — из ResourceContext. Запросы с путём
/// BLOCK_TEST_PATH получают 403 + заголовок X-DuoPulse-Block: 1 (тест M0).
#[cfg(windows)]
unsafe fn install_request_blocker(
    core: &ICoreWebView2,
    env: &ICoreWebView2Environment,
    app: &AppHandle,
    tab_id: &str,
    identity: Option<std::sync::Arc<ChromeIdentityHeaders>>,
) {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
        WebResourceRequestedEventHandler,
    };
    use windows_core::{HSTRING, PWSTR};

    // duopulse-190: перегрузка ICoreWebView2_22 AddWebResourceRequestedFilter
    // WithRequestSourceKinds с request source kinds = ALL закрывает сетевой
    // пробел OOPIF — базовая регистрация не поднимает WebResourceRequested
    // для запросов кросс-доменных (out-of-process) фреймов (реклама
    // плеер-iframe уходила с 200 мимо движка). Браузер-флаг
    // msWebViewApplyWebResourceRequestedFilterForOOPIFs НЕ нужен: замер
    // e2e/adblock/frame-storm-probe.mjs — перегрузка работает и без него
    // (рантайм ≥ SDK 1.0.2957). DUOPULSE_OOPIF_FILTER=0 — A/B-выключатель
    // стендов (базовая регистрация, фреймы снова мимо). Старый рантайм без
    // ICoreWebView2_22 — тихий фолбэк на базовую регистрацию.
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL, ICoreWebView2_22,
    };
    use windows_core::Interface;
    let oopif_on = std::env::var("DUOPULSE_OOPIF_FILTER").map(|v| v != "0").unwrap_or(true);
    match (oopif_on, core.cast::<ICoreWebView2_22>()) {
        (true, Ok(core22)) => core22
            .AddWebResourceRequestedFilterWithRequestSourceKinds(
                &HSTRING::from("*"),
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
            )
            .expect("AddWebResourceRequestedFilterWithRequestSourceKinds"),
        _ => core
            .AddWebResourceRequestedFilter(&HSTRING::from("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)
            .expect("AddWebResourceRequestedFilter"),
    }

    let env = env.clone();
    let app = app.clone();
    let tab_id = tab_id.to_string();
    core.add_WebResourceRequested(
        &WebResourceRequestedEventHandler::create(Box::new(move |sender, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let request = args.Request()?;
            let mut uri_pw = PWSTR::null();
            request.Uri(&mut uri_pw)?;
            let uri = webview2_com::CoTaskMemPWSTR::from(uri_pw).to_string();
            // Транспорт сообщений контента popup-окон (duopulse-326,
            // popup::IPC_SHIM): POST с телом сообщения на адрес-маркер — тот же
            // обработчик, что у WebMessageReceived вкладок (sender — CoreWebView2
            // popup'а, ответы странице уходят ему PostWebMessage). Первым: адрес
            // не должен дойти ни до движка блокировщика, ни до сети.
            if uri.starts_with(crate::popup::IPC_ENDPOINT) {
                let message = match request.Content() {
                    Ok(stream) => read_stream(&stream).ok().flatten(),
                    Err(_) => None,
                }
                .and_then(|bytes| String::from_utf8(bytes).ok())
                .unwrap_or_default();
                handle_content_message(&app, &tab_id, &message, sender.as_ref());
                let response = env.CreateWebResourceResponse(
                    None,
                    200,
                    &HSTRING::from("OK"),
                    &HSTRING::from("Content-Type: application/json\r\nAccess-Control-Allow-Origin: *"),
                )?;
                args.SetResponse(&response)?;
                return Ok(());
            }
            if uri.contains(BLOCK_TEST_PATH) {
                let response = env.CreateWebResourceResponse(
                    None,
                    403,
                    &HSTRING::from("Blocked by DuoPulse"),
                    &HSTRING::from("X-DuoPulse-Block: 1\r\nAccess-Control-Allow-Origin: *"),
                )?;
                args.SetResponse(&response)?;
                return Ok(());
            }
            // Блокировщик (задача 2.1): фильтруем только http(s) — app-origin
            // (tauri://, dev-сервер vite грузится из webview без обработчика),
            // ws/wss и прочие схемы движку не нужны.
            let is_http = uri.starts_with("http://") || uri.starts_with("https://");
            if !is_http {
                return Ok(());
            }
            // Chrome-идентичность подресурсов (duopulse-325): брендовые
            // клиентские подсказки — как у запроса документа (для документов
            // переписывает тем же значением, что ставит Emulation).
            if let Some(identity) = identity.as_deref() {
                apply_chrome_identity_headers(&request, identity);
            }
            let rtype = resource_type_name(&args);
            let referer = referer_of(&request);
            let tab_url = app.state::<tabs::TabManager>().url_of(&tab_id);
            let blocked = app
                .state::<std::sync::Arc<adblock::AdblockService>>()
                .should_block(tab_url.as_deref(), &uri, rtype, referer.as_deref());
            if blocked {
                let response = env.CreateWebResourceResponse(
                    None,
                    403,
                    &HSTRING::from("Blocked by DuoPulse adblock"),
                    &HSTRING::from("X-DuoPulse-Block: adblock\r\nAccess-Control-Allow-Origin: *"),
                )?;
                args.SetResponse(&response)?;
                return Ok(());
            }
            // Перезапись тела ответа ($replace, карточка duopulse-050): план
            // замен есть — уводим обработку в фон (Deferral), ответ подменяем
            // самофетчем с заменами; сбой — дефолтный сетевой запрос WebView2.
            let ops = app
                .state::<std::sync::Arc<adblock::AdblockService>>()
                .replace_plan(tab_url.as_deref(), &uri, rtype, referer.as_deref());
            if let Some(ops) = ops {
                if let Err(e) =
                    rewrite_response_in_background(&env, &args, &request, &uri, ops, &app)
                {
                    eprintln!("adblock: $replace не начат для {uri}: {e}");
                }
            }
            Ok(())
        })),
        std::ptr::null_mut(),
    )
    .expect("add_WebResourceRequested");
}

/// duopulse-188: скриптлеты в плеер-фреймах — OOPIF-пробел WebView2.
///
/// WebView2 не поднимает WebResourceRequested для запросов кросс-доменных
/// (out-of-process) фреймов — их трафик идёт целиком мимо сетевого
/// блокировщика: плеер-iframe кинотеатров (uakinogo → cinemar.cc) крутит
/// VAST-прероллы на aj2517/srv224/kinoroll/kingads даже под EasyList, чьи
/// правила эти хосты закрывают (замер стенда e2e/adblock/sites-ads-probe:
/// рекламные теги внутри фрейма уходят с 200). Cosmetic.js во фреймах тоже
/// не работает — ответ PostWebMessage доставляется только top-level документу
/// (скрипт там выходит сразу). Поэтому: FrameCreated → DOMContentLoaded
/// фрейма → URL читаем из самого документа (у ICoreWebView2Frame нет
/// get_Source) → инъекция compiled-скрипта движка (AdblockService::
/// cosmetic_injection_script — тот же артефакт, что у мобильного оверлея)
/// через ExecuteScript в мире страницы: скриптлеты no-fetch-if/no-xhr-if
/// рвут доставку VAST до старта воспроизведения.
///
/// Гейт по хостам снят (duopulse-190, согласовано с Артёмом: «расширить на
/// все фреймы с префильтром»): решение принимает [`AdblockService::
/// frame_script_plan`] — дешёвый префильтр «есть ли у хоста хоть какие-то
/// правила» (по текстам списков) + кэш по хостнейму + дедупликация
/// in-flight расчётов: результат `url_cosmetic_resources` зависит только от
/// хоста, а шторм уникальных URL рекламных фреймов гасится кэшем (расчёт
/// 0,2–0,9 с CPU — один раз на хост, в фоновой нити). Тумблер адблока и
/// сайт-исключения действуют и здесь — движок вернёт пустой скрипт.

#[cfg(windows)]
unsafe fn install_frame_scriptlets(core: &ICoreWebView2, app: &AppHandle) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2Frame2, ICoreWebView2_4};
    use webview2_com::{
        ExecuteScriptCompletedHandler, FrameCreatedEventHandler, FrameDOMContentLoadedEventHandler,
    };
    use windows_core::Interface;

    // FrameCreated — интерфейс ICoreWebView2_4 (не базовый ICoreWebView2)
    let Ok(core4) = core.cast::<ICoreWebView2_4>() else {
        return; // старый рантайм WebView2 без фреймовых событий
    };
    let app = app.clone();
    core4.add_FrameCreated(
        &FrameCreatedEventHandler::create(Box::new(move |_sender, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let Ok(frame2) = args.Frame()?.cast::<ICoreWebView2Frame2>() else {
                return Ok(()); // рантайм без ExecuteScript/событий у фрейма
            };
            let app = app.clone();
            // Токен подписки не храним: хендлер живёт вместе с фреймом и
            // срабатывает на каждую его навигацию заново. Подписка — на
            // клоне: замыкание хендлера захватывает frame2 целиком, а
            // вложенные замыкания ниже работают с собственными клонами.
            let frame_owner = frame2.clone();
            let _ = frame_owner.add_DOMContentLoaded(
                &FrameDOMContentLoadedEventHandler::create(Box::new(move |_fs, _fa| {
                    // Шаг 1 (UI-нить, мгновенно): URL документа фрейма.
                    // (клоны по одному на замыкание: FnMut не отдаёт capture)
                    let app = app.clone();
                    let frame_inject = frame2.clone();
                    let _ = frame2.ExecuteScript(
                        &windows_core::HSTRING::from("location.href"),
                        &ExecuteScriptCompletedHandler::create(Box::new(
                            move |_hr, href| {
                                // Результат ExecuteScript — JSON-литерал в кавычках
                                let url = href.trim_matches('"');
                                if !url.starts_with("http://") && !url.starts_with("https://") {
                                    return Ok(()); // about:blank/data: — нечего фильтровать
                                }
                                // Решение — префильтр/кэш модуля adblock
                                // (duopulse-190): мгновенно на UI-нити.
                                let svc = app
                                    .state::<std::sync::Arc<adblock::AdblockService>>()
                                    .inner()
                                    .clone();
                                match svc.frame_script_plan(url) {
                                    adblock::FrameScriptPlan::Inject(script) => {
                                        // Кэш-хит: вливаем сразу, без фоновой нити.
                                        let _ = frame_inject.ExecuteScript(
                                            &windows_core::HSTRING::from(&script),
                                            &ExecuteScriptCompletedHandler::create(Box::new(
                                                |_, _| Ok(()),
                                            )),
                                        );
                                        Ok(())
                                    }
                                    adblock::FrameScriptPlan::Compute { host } => {
                                        // Шаг 2 (фон): движок считает ресурсы под URL
                                        // (0,2–0,9 с — нельзя на UI-нити), инъекция —
                                        // назад на main-нить (COM-квартира фрейма).
                                        let url = url.to_string();
                                        let frame_send = SendCom(frame_inject);
                                        let app = app.clone();
                                        std::thread::spawn(move || {
                                            let script = svc.frame_injection_script(&url);
                                            if let Some(s) = script.as_ref().filter(|s| !s.is_empty()) {
                                                let script = s.clone();
                                                let _ = app.run_on_main_thread(move || {
                                                    let frame = frame_send.into_inner();
                                                    // Фрейм мог умереть, пока считали — тихо.
                                                    let _ = frame.ExecuteScript(
                                                        &windows_core::HSTRING::from(script.as_str()),
                                                        &ExecuteScriptCompletedHandler::create(Box::new(
                                                            |_, _| Ok(()),
                                                        )),
                                                    );
                                                });
                                            }
                                            // Мемоизация по хосту (None — движок не
                                            // готов: кэш не трогаем, следующий DCL
                                            // фрейма повторит).
                                            svc.frame_script_done(&host, script);
                                        });
                                        Ok(())
                                    }
                                    adblock::FrameScriptPlan::Skip => Ok(()),
                                }
                            },
                        )),
                    );
                    Ok(())
                })),
                std::ptr::null_mut(),
            );
            Ok(())
        })),
        std::ptr::null_mut(),
    )
    .expect("add_FrameCreated");
}

/// COM-интерфейсы WebView2 не помечены Send, а Environment ещё и привязан к
/// нити-создателю (0x802A000C «thread that created the object»): обёртка
/// переносит их через границы нитей, а все вызовы методов — только на главном
/// потоке (run_on_main_thread; самофетч живёт в фоновой нити без COM).
/// Доступ — только через `into_inner` (метод на целом значении): точечный
/// захват `env.0` в замыкании обошёл бы обёртку и захватил бы сырой
/// интерфейс.
#[cfg(windows)]
struct SendCom<T>(T);
#[cfg(windows)]
unsafe impl<T> Send for SendCom<T> {}
#[cfg(windows)]
impl<T> SendCom<T> {
    fn into_inner(self) -> T {
        self.0
    }
}

/// Снять с запроса данные для самофетча и отправить перезапись в фоновую
/// нить. Deferral держит событие открытым до SetResponse + Complete. Ошибка —
/// событие уже нельзя «отменить» безопасно: вызывающий только логирует
/// (Deferral ещё не взят, WebView2 продолжит своим сетевым запросом).
#[cfg(windows)]
unsafe fn rewrite_response_in_background(
    env: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment,
    args: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2WebResourceRequestedEventArgs,
    request: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2WebResourceRequest,
    uri: &str,
    ops: Vec<adblock::replace::ReplaceOp>,
    app: &AppHandle,
) -> Result<(), String> {
    let mut method_pw = windows_core::PWSTR::null();
    request
        .Method(&mut method_pw)
        .map_err(|e| format!("Method: {e}"))?;
    let method = webview2_com::CoTaskMemPWSTR::from(method_pw).to_string();

    let headers = request_headers(request).map_err(|e| format!("Headers: {e}"))?;
    let body = match request.Content() {
        Ok(stream) => read_stream(&stream).map_err(|e| format!("Content: {e}"))?,
        Err(_) => None,
    };

    let deferral = args
        .GetDeferral()
        .map_err(|e| format!("GetDeferral: {e}"))?;
    // Complete обязан быть вызван ровно один раз при любом исходе:
    // - нить не поднялась → UI-нить (здесь), клон 1;
    // - run_on_main_thread не принял замыкание → рабочая нить, клон 2
    //   (недостижимо практически; Complete без SetResponse — фолббек
    //   дефолтным сетевым запросом WebView2);
    // - норма → замыкание finish на главном потоке.
    let deferral_spawn_fallback = deferral.clone();
    let deferral_dispatch_fallback = SendCom(deferral.clone());
    let svc = app
        .state::<std::sync::Arc<adblock::AdblockService>>()
        .inner()
        .clone();
    // Самофетч — тем же сетевым путём, что и WebView2 (через локальный
    // SOCKS5-роутер, задача 6.1): IP-адрес сессии согласован с остальным
    // трафиком плеера. Роутера нет — напрямую.
    let socks_port = app
        .try_state::<Option<vpn::router::Router>>()
        .and_then(|r| r.inner().as_ref().map(vpn::router::Router::port));

    let env = SendCom(env.clone());
    let args = SendCom(args.clone());
    let deferral = SendCom(deferral);
    let uri = uri.to_string();
    let app = app.clone();
    // DUOPULSE_REPLACE_DEBUG=1: журнал решений слоя перезаписи (e2e/диагностика)
    let debug = std::env::var("DUOPULSE_REPLACE_DEBUG").is_ok();
    let spawned = std::thread::Builder::new()
        .name("adblock-replace".into())
        .spawn(move || {
            // фоновая нить: только сеть, без COM (Environment привязан к
            // нити-создателю — 0x802A000C)
            let rewritten = adblock::replace::fetch_and_rewrite(
                &method,
                &uri,
                &headers,
                body.as_deref(),
                &ops,
                socks_port,
            );
            // финализация — на главном потоке (нить создания COM-объектов):
            // CreateWebResourceResponse/SetResponse/Complete
            let finish = move |rr: Option<adblock::replace::RewrittenResponse>| {
                let (env, args, deferral) =
                    (env.into_inner(), args.into_inner(), deferral.into_inner());
                if debug {
                    match &rr {
                        Some(rr) => eprintln!(
                            "[replace] {method} {uri} → {} {} (изменён: {}, тело {} Б)",
                            rr.status,
                            rr.reason,
                            rr.changed,
                            rr.body.len()
                        ),
                        None => {
                            eprintln!("[replace] {method} {uri} → самофетч не удался (фолббек)")
                        }
                    }
                }
                if let Some(rr) = rr {
                    if unsafe { set_rewritten_response(&env, &args, &rr) } && rr.changed {
                        svc.note_replaced();
                    }
                    // подмена не удалась (COM) — просто Complete без ответа:
                    // WebView2 сделает сетевой запрос сам
                }
                let _ = deferral.Complete();
            };
            if app.run_on_main_thread(move || finish(rewritten)).is_err() {
                eprintln!(
                    "adblock: $replace: не вернуться на главный поток — фолбэк без перезаписи"
                );
                let _ = deferral_dispatch_fallback.into_inner().Complete();
            }
        });
    if spawned.is_err() {
        let _ = deferral_spawn_fallback.Complete();
    }
    Ok(())
}

/// Заголовки запроса парами (переходят в самофетч как есть, кроме
/// отфильтрованных в fetch_and_rewrite).
#[cfg(windows)]
unsafe fn request_headers(
    request: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2WebResourceRequest,
) -> Result<Vec<(String, String)>, windows_core::Error> {
    let headers = request.Headers()?;
    let it = headers.GetIterator()?;
    let mut out = Vec::new();
    loop {
        let mut has = windows_core::BOOL::default();
        it.HasCurrentHeader(&mut has)?;
        if !has.as_bool() {
            break;
        }
        let mut name = windows_core::PWSTR::null();
        let mut value = windows_core::PWSTR::null();
        it.GetCurrentHeader(&mut name, &mut value)?;
        out.push((
            webview2_com::CoTaskMemPWSTR::from(name).to_string(),
            webview2_com::CoTaskMemPWSTR::from(value).to_string(),
        ));
        let mut next = windows_core::BOOL::default();
        it.MoveNext(&mut next)?;
        if !next.as_bool() {
            break;
        }
    }
    Ok(out)
}

/// Прочитать IStream тела запроса (POST /player — единицы КБ) до конца;
/// None — тела нет/пустое. Потолок — защита от патологических тел.
#[cfg(windows)]
unsafe fn read_stream(
    stream: &windows::Win32::System::Com::IStream,
) -> Result<Option<Vec<u8>>, String> {
    const CAP: usize = 4 * 1024 * 1024;
    let mut out = Vec::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let mut read = 0u32;
        let hr = stream.Read(
            buf.as_mut_ptr() as *mut core::ffi::c_void,
            buf.len() as u32,
            Some(&mut read),
        );
        if hr.is_err() {
            return Err(format!("IStream::Read: {}", hr.0));
        }
        if read == 0 {
            break;
        }
        if out.len() + read as usize > CAP {
            return Err("тело запроса больше потолка".into());
        }
        out.extend_from_slice(&buf[..read as usize]);
    }
    Ok((!out.is_empty()).then_some(out))
}

/// Собрать ответ из переписанного тела и подменить им событие. false —
/// COM-сбой (вызывающий не считает замену сделанной).
#[cfg(windows)]
unsafe fn set_rewritten_response(
    env: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment,
    args: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2WebResourceRequestedEventArgs,
    rr: &adblock::replace::RewrittenResponse,
) -> bool {
    // Заголовки ответа + Content-Length итогового тела (контентные/хоп-
    // заголовки исходного уже отфильтрованы в fetch_and_rewrite)
    let mut headers = String::new();
    for (name, value) in &rr.headers {
        headers.push_str(name);
        headers.push_str(": ");
        headers.push_str(value);
        headers.push_str("\r\n");
    }
    headers.push_str(&format!("Content-Length: {}\r\n", rr.body.len()));
    let stream = windows::Win32::UI::Shell::SHCreateMemStream(Some(&rr.body));
    let Some(stream) = stream else {
        eprintln!("adblock: $replace: SHCreateMemStream не создал поток");
        return false;
    };
    let response = match env.CreateWebResourceResponse(
        &stream,
        rr.status as i32,
        &windows_core::HSTRING::from(rr.reason.as_str()),
        &windows_core::HSTRING::from(headers.as_str()),
    ) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("adblock: $replace: CreateWebResourceResponse: {e}");
            return false;
        }
    };
    match args.SetResponse(&response) {
        Ok(()) => true,
        Err(e) => {
            eprintln!("adblock: $replace: SetResponse: {e}");
            false
        }
    }
}

/// Тип запроса для движка adblock-rs из ResourceContext (строки — словарь
/// Brave-движка: «document», «script», …; всё нераспознанное — «other»).
#[cfg(windows)]
unsafe fn resource_type_name(
    args: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2WebResourceRequestedEventArgs,
) -> &'static str {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_CSP_VIOLATION_REPORT,
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FETCH,
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FONT, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_IMAGE,
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_MEDIA, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_OTHER,
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_PING, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_SCRIPT,
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_STYLESHEET, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_WEBSOCKET,
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_XML_HTTP_REQUEST,
    };
    let mut ctx = COREWEBVIEW2_WEB_RESOURCE_CONTEXT_OTHER;
    if args.ResourceContext(&mut ctx).is_err() {
        return "other";
    }
    match ctx {
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT => "document",
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_STYLESHEET => "stylesheet",
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_SCRIPT => "script",
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_IMAGE => "image",
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FONT => "font",
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_MEDIA => "media",
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_XML_HTTP_REQUEST
        | COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FETCH => "xhr",
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_WEBSOCKET => "websocket",
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_PING => "ping",
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_CSP_VIOLATION_REPORT => "csp_report",
        // manifest/web worker/service worker/event source/signed exchange/прочее
        _ => "other",
    }
}

/// Заголовок Referer запроса — источник подресурса для движка (кросс-доменные
/// правила и $domain-исключения). Отсутствует/пустой — None.
#[cfg(windows)]
unsafe fn referer_of(
    request: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2WebResourceRequest,
) -> Option<String> {
    use windows_core::{HSTRING, PWSTR};
    let headers = request.Headers().ok()?;
    let mut value = PWSTR::null();
    headers
        .GetHeader(&HSTRING::from("Referer"), &mut value)
        .ok()?;
    let value = webview2_com::CoTaskMemPWSTR::from(value).to_string();
    if value.is_empty() {
        None
    } else {
        Some(value)
    }
}

/// Сообщения content-слоя вкладки (window.chrome.webview.postMessage):
/// - «hotkey» — горячие клавиши таб-бара (content/chrome-hotkeys.js →
///   tabs::handle_hotkey, задача 1.2; Ctrl+D — закладка страницы, карточка
///   duopulse-057);
/// - «spa-url» — фактический URL документа после SPA-навигации
///   (content/url-watch.js, карточка duopulse-057): TabManager::on_spa_url
///   актуализирует адрес вкладки (omnibox/история/сессия);
/// - «media» — состояние медиа документа (content/media-watch.js, задача
///   2.3: играет звук/видео → вкладка не усыпляется); вкладка-отправитель —
///   tab_id (обработчик ставится на каждый webview отдельно);
/// - «cosmetic»/«cosmetic-generic» — запросы косметических ресурсов документа
///   (content/cosmetic.js, задача 2.2): селекторы скрытия из adblock-rs
///   возвращаются тому же webview PostWebMessageAsString (доставляется только
///   top-level документу — скрипт во фреймах запросы не шлёт); в том же
///   ответе — код скриптлетов `##+js` (injectedScript, карточка duopulse-043);
/// - «video» — детектор <video> нашёл/сменял ключевое видео (content-бандл
///   субтитров, задача 3.2): Core эмитит событие контракта page:video_detected
///   в UI (payload PageVideoDetected — videoKey/canTracks, docs/05 §2) и
///   чистит состояние субтитров вкладки в сервисе (задача 3.7: список/набор
///   прошлого видео не актуальны);
/// - «tracks» — YouTube-адаптер выдал список дорожек видео (задача 3.3):
///   полный список (базовые + переводы) уходит в сервис состояния (3.7) и
///   событием subtitles:tracks_ready — панель наполняет выбор языков;
/// - «set-state» — content-слой сообщил состояние показа (задача 3.7:
///   состав набора, enabled, offset, стиль — источник изменения в via):
///   сервис состояния + событие subtitles:set_applied (кнопка «duo»/панель);
/// - «file-tracks» — файловые дорожки применились к набору (задача 3.6:
///   drag&drop или subtitles.load_file); журнал [subtitles];
/// - «auto-translate-file» — автоперевод файловой дорожки запущен (карточка
///   duopulse-177): телеметрия решения; сам конвейер — «translate-track»;
/// - «parse-subtitles» — разбор payload дорожки каноническими парсерами
///   src/subtitles (задача 3.1) по запросу content-слоя (задача 3.3):
///   ответ {duopulse:"subtitles-parsed", reqId, ok, cues, warnings} приходит
///   тому же документу PostWebMessageAsString;
/// - «translate-track» — перевод дорожки облаком (задача 4.2, docs/03 §7):
///   content-слой владеет cue дорожек, Core прогоняет конвейер
///   (src/translate/pipeline.rs: батчинг ≤ 2 КБ, контекст пачки, кэш SQLite,
///   событие subtitles:translate_progress) и отвечает document-событием
///   duopulse-translate-track eval'ом активной вкладки;
/// - «translate-selection» — смена языков в баббле перевода выделения
///   (карточки duopulse-098/116): текст — эхом из меню, источник и цели —
///   выбор бабла, gtx-конвейер — translate_menu::translate_selection_for_
///   page, ответ — WebMessage «translate-selection-result» тому же
///   документу;
/// - «translate-page-set-target» — цель перевода всей страницы (карточка
///   duopulse-244): селект бара content/page-translate.ts; запоминается
///   для подписи пункта контекстного меню и дефолта «⋮»-меню;
/// - «asr-begin» — распознавание речи (карточка duopulse-060): content-слой
///   добыл URL аудио в контексте страницы (адаптер YouTube / src видео),
///   Core скачивает его тем же сетевым путём (SOCKS5-роутер), декодирует,
///   транскрибирует (локальный whisper-server / OpenAI-совместимое облако,
///   src/asr/pipeline.rs), кэширует и отвечает document-событием
///   duopulse-asr-track; прогресс — событием subtitles:asr_progress;
/// - «yt-fallback» — фолбэк-добыча дорожек ядром (карточка duopulse-228):
///   ответ страницы без captions при живом videoDetails (деградированная
///   анонимная сессия YouTube) — Core переспрашивает player innertube
///   (ANDROID, свежая сессия без куки страницы; src/yt_fallback.rs) и
///   отвечает document-событием duopulse-yt-fallback;
/// - «gtx-translate» — перевод пачки cue-текстов бесплатным gtx
///   (duopulse-228: переводы tlang на фолбэк-дорожках невозможны — подпись
///   baseUrl их не покрывает); ответ — document-событие
///   duopulse-gtx-translate;
/// - «download-subs» — ответ контент-слоя на duopulse-download-subs (карточка
///   duopulse-118: download.begin subs → eval в активную вкладку): cues дорожки
///   выбранного языка — заданию загрузки, поток пишет .srt в каталог загрузок;
/// - «password-candidate»/«passwords-lookup»/«passwords-fill» — жизненный
///   цикл паролей в странице (этап 2 duopulse-108): сабмит формы логина →
///   кандидат бара «Сохранить пароль?» (passwords/prompts.rs; событие
///   passwords:save_prompt в UI — без пароля), запрос логинов origin для
///   автозаполнения (usernames без паролей) и пароль выбранного логина по
///   клику на поле; инкогнито — молча (не сохраняем и не заполняем),
///   origin — всегда по URL вкладки Core;
/// - прочие (IPC tauri обрабатывает свои параллельно) игнорируются.
#[cfg(windows)]
unsafe fn install_content_messaging(core: &ICoreWebView2, app: &AppHandle, tab_id: &str) {
    use webview2_com::WebMessageReceivedEventHandler;
    use windows_core::PWSTR;

    let app = app.clone();
    let tab_id = tab_id.to_string();
    core.add_WebMessageReceived(
        &WebMessageReceivedEventHandler::create(Box::new(move |sender, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut msg_pw = PWSTR::null();
            if args.TryGetWebMessageAsString(&mut msg_pw).is_err() {
                return Ok(()); // бинарное сообщение — не наше
            }
            let msg = webview2_com::CoTaskMemPWSTR::from(msg_pw).to_string();
            handle_content_message(&app, &tab_id, &msg, sender.as_ref());
            Ok(())
        })),
        std::ptr::null_mut(),
    )
    .expect("add_WebMessageReceived");
}

/// Сообщение контентного бандла от webview «tab_id» (JSON-строка): разбор и
/// маршрутизация по полю «duopulse» — перечень команд выше, у
/// install_content_messaging. Два входа с одним обработчиком: WebMessageReceived
/// вкладки (install_content_messaging) и адрес-маркер popup-окон
/// (install_request_blocker, duopulse-326 — первый настоящий документ
/// popup'а нативным каналом не владеет). sender — CoreWebView2 документа-
/// отправителя: ответы уходят ему PostWebMessage (post_to_page).
#[cfg(windows)]
unsafe fn handle_content_message(
    app: &AppHandle,
    tab_id: &str,
    msg: &str,
    sender: Option<&ICoreWebView2>,
) {
    let app = app.clone();
    let tab_id = tab_id.to_string();
    let Ok(parsed) = serde_json::from_str::<serde_json::Value>(msg) else {
        return;
    };
    if parsed["duopulse"] == "close-panel" {
        // клик по контенту страницы: выпадающая панель хрома — мимо
        chrome_panel::on_content_close_message(&app);
    } else if parsed["duopulse"] == "hotkey" {
        if let Some(key) = parsed["key"].as_str() {
            app.state::<tabs::TabManager>().handle_hotkey(&app, key);
        }
    } else if parsed["duopulse"] == "spa-url" {
        // SPA-навигация документа (карточка duopulse-057):
        // pushState/replaceState/popstate из content/url-watch.js —
        // загрузки документа нет, адрес вкладки Core актуализирует
        // здесь (omnibox, история, сессия).
        if let Some(url) = parsed["url"].as_str() {
            app.state::<tabs::TabManager>().on_spa_url(&app, &tab_id, url);
        }
    } else if parsed["duopulse"] == "app-menu" {
        // Кнопка «⋮» оверлея app-окна (duopulse-255): нативное меню
        // управления приложением у точки клика (модально — таска).
        if let (Some(x), Some(y)) = (parsed["x"].as_f64(), parsed["y"].as_f64()) {
            if let Some(id) = app.state::<webapps::window::AppWindows>().id_of(&tab_id) {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = webapps::menu::show_app_menu(&app, &id, x, y).await {
                        eprintln!("[webapps] меню приложения: {e}");
                    }
                });
            }
        }
    } else if parsed["duopulse"] == "app-zoom" {
        // Ctrl+= / Ctrl+- / Ctrl+0 в app-окне (duopulse-255):
        // WebView2 не даёт аксселераторов сам — клавиши ловит
        // оверлей content/appmenu.ts, Core двигает масштаб по сетке
        // меню к ближайшему шагу (как у Chrome).
        if let Some(id) = app.state::<webapps::window::AppWindows>().id_of(&tab_id) {
            let act = parsed["act"].as_str().unwrap_or("");
            let cur = app.state::<webapps::appstate::AppStateStore>().zoom_pct(&id);
            match act {
                "in" => {
                    let pct = webapps::menu::nearest_step(cur, true);
                    webapps::menu::apply_zoom(&app, &id, pct);
                }
                "out" => {
                    let pct = webapps::menu::nearest_step(cur, false);
                    webapps::menu::apply_zoom(&app, &id, pct);
                }
                "reset" => webapps::menu::apply_zoom(&app, &id, 100),
                _ => {}
            }
        }
    } else if parsed["duopulse"] == "media" {
        if let Some(playing) = parsed["playing"].as_bool() {
            app.state::<tabs::TabManager>()
                .on_media(&app, &tab_id, playing);
        }
    } else if parsed["duopulse"] == "favicon-payload" {
        // Иконка руками самой страницы (duopulse-339): fetch в контексте
        // вкладки прошёл с куками профиля, страница вернула байты. Приём и
        // проверки (однодоменность с САМОЙ вкладкой, не инкогнито, лимит,
        // магия байтов) — tabs::favicon_page_payload.
        tabs::favicon_page_payload(&app, &tab_id, &parsed);
    } else if parsed["duopulse"] == "ad-learn" {
        // Самообучение адблока (duopulse-314): преролл-детектор
        // контент-бандла (content/ad-learn.ts) докладывает хосты
        // рекламного видео и VAST-цепочки — Core дописывает правила
        // в learned-файл и подменяет крошечный движок без пересборки.
        // duopulse-342: сайт доклада — адрес САМОЙ вкладки по данным Core
        // (TabManager), а не поле «page» сообщения: init-скрипты исполняются
        // в главном мире страницы, и любой её скрипт может прислать
        // «ad-learn» от имени другого сайта. Core сверяет поле с адресом
        // вкладки (не совпало — доклад отброшен) и пишет правило с областью
        // сайта-источника. Инкогнито не учит: правило с датой и сайтом
        // попало бы в файл профиля — след закрытого визита (паритет
        // duopulse-315 мобильной ветки).
        let hosts = |key: &str| -> Vec<String> {
            parsed[key]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default()
        };
        let manager = app.state::<tabs::TabManager>();
        if !manager.is_incognito(&tab_id) {
            let added = manager.url_of(&tab_id).map_or(0, |tab_url| {
                app.state::<std::sync::Arc<adblock::AdblockService>>().learn_ad_hosts_report(
                    parsed["page"].as_str(),
                    Some(&tab_url),
                    &hosts("media"),
                    &hosts("vast"),
                    &hosts("content"),
                )
            });
            if added > 0 {
                eprintln!("[adblock-learn] вкладка {tab_id}: +{added} правил");
            }
        }
    } else if parsed["duopulse"] == "video" {
        // Детектор <video> content-бандла субтитров (задача 3.2):
        // проброс в UI событием контракта. Детектор эмитит только по
        // факту (новое видео/смена ключа), повторов не бывает.
        // Задача 3.7: tab_id — кнопка «duo»/панель следят за активной
        // вкладкой; сервис состояния чистит прошлое видео.
        if let (Some(video_key), Some(can_tracks)) = (
            parsed["videoKey"].as_str(),
            parsed["canTracks"].as_bool(),
        ) {
            eprintln!("[subtitles] video detected: {video_key} (tab {tab_id}, canTracks={can_tracks})");
            let service = app.state::<subtitles::service::SubtitlesService>();
            service.on_video(&tab_id, video_key, can_tracks);
            let _ = bridge::emit::<bridge::PageVideoDetected>(
                &app,
                &bridge::PageVideoDetected {
                    tab_id: tab_id.clone(),
                    video_key: video_key.to_string(),
                    can_tracks,
                },
            );
        }
    } else if parsed["duopulse"] == "tracks" {
        // Полный список дорожек от YouTube-адаптера (задача 3.3) в
        // сервис состояния + событие subtitles:tracks_ready (3.7):
        // панель наполняет выбор языков/переводов. note (duopulse-228)
        // — статус добычи: «сессия без captions» (фолбэк ядром/его
        // отказ) против «у видео нет субтитров»; журнал ниже.
        if let Some(video_key) = parsed["videoKey"].as_str() {
            let base = parse_base_tracks(&parsed["base"]);
            let translations = parse_translation_langs(&parsed["translations"]);
            let note = parsed["note"].as_str().unwrap_or_default().to_string();
            eprintln!(
                "[subtitles] tracks: {video_key} — {} дорожек, {} переводов (путь {}, tab {tab_id}){}",
                base.len(),
                translations.len(),
                parsed["path"].as_str().unwrap_or("?"),
                if note.is_empty() {
                    String::new()
                } else {
                    format!(" · {note}")
                },
            );
            let service = app.state::<subtitles::service::SubtitlesService>();
            let st = service.on_tracks(&tab_id, video_key, base, translations, note);
            let _ = bridge::emit::<bridge::SubtitlesTracksReadyEvent>(
                &app,
                &bridge::SubtitlesTracksReady {
                    tab_id: tab_id.clone(),
                    video_key: video_key.to_string(),
                    base: st.base,
                    translations: st.translations,
                    note: st.list_note.clone(),
                },
            );
        }
    } else if parsed["duopulse"] == "set-state" {
        // Состояние показа content-слоя (задача 3.7): сервис состояния
        // + событие subtitles:set_applied — кнопка «duo» (выкл/1/дуо/
        // три) и панель обновляются; via — источник изменения.
        let state = parse_set_state(&parsed);
        let via = parsed["via"].as_str().unwrap_or("?").to_string();
        // duopulse-128: последнее пользовательское вкл/выкл duo — в
        // настройки. duopulse-203: показ на новых видео теперь
        // включён всегда (память больше не гейтит video-auto), флаг
        // остаётся согласием на автоперевод файлов/фреймов — пишем
        // его только от ЯВНЫх переключений показа (alt-d/панель);
        // транзиентные select/remove/load_file могли мимоходом
        // записать false («набор пуст») и молча вырубить автоперевод.
        if matches!(via.as_str(), "alt-d" | "panel") {
            settings::save_last_duo_enabled(&proxy::profile_dir(), state.enabled);
        }
        eprintln!(
            "[subtitles] set-state: {} — {} дорожек (via {via}, tab {tab_id})",
            if state.enabled { "вкл" } else { "выкл" },
            state.tracks.len(),
        );
        let service = app.state::<subtitles::service::SubtitlesService>();
        let st = service.on_set_state(&tab_id, state);
        let _ = bridge::emit::<bridge::SubtitlesSetAppliedEvent>(
            &app,
            &bridge::SubtitlesSetApplied {
                tab_id: tab_id.clone(),
                video_key: st.video_key.clone(),
                enabled: st.enabled,
                tracks: st.tracks.clone(),
                offset_ms: st.offset_ms,
                style: st.style.clone(),
                via,
            },
        );
    } else if parsed["duopulse"] == "file-tracks" {
        // Файловые дорожки в наборе (задача 3.6): журнал до сервисной
        // обвязки subtitles.* (панель — задача 3.7).
        let applied = parsed["applied"].as_u64().unwrap_or(0);
        let failures = parsed["failures"].as_u64().unwrap_or(0);
        let dropped = parsed["dropped"].as_u64().unwrap_or(0);
        let via = parsed["via"].as_str().unwrap_or("drop");
        eprintln!(
            "[subtitles] file-tracks: применено {applied}, отказов {failures}, сверх набора {dropped} ({via}, tab {tab_id})"
        );
    } else if parsed["duopulse"] == "auto-translate-file" {
        // Автоперевод файловой дорожки запущен (карточка duopulse-177):
        // телеметрия решения (сам перевод — конвейер «translate-track»,
        // его прогресс — события subtitles:translate_progress).
        if let (Some(video_key), Some(target)) =
            (parsed["videoKey"].as_str(), parsed["targetLang"].as_str())
        {
            let source = parsed["sourceLang"].as_str().unwrap_or("?");
            let cues = parsed["cues"].as_u64().unwrap_or(0);
            eprintln!(
                "[subtitles] auto-translate-file: {video_key} {source} → {target} ({cues} cue, tab {tab_id})"
            );
        }
    } else if parsed["duopulse"] == "auto-translate-embed" {
        // Автоперевод дорожки плеер-фрейма кино-сайта запущен
        // (duopulse-196: «другие видеохостинги» — у плееров нет tlang,
        // вторую строку дуо поднимает облако). Телеметрия решения.
        if let (Some(video_key), Some(target)) =
            (parsed["videoKey"].as_str(), parsed["targetLang"].as_str())
        {
            let source = parsed["sourceLang"].as_str().unwrap_or("?");
            let cues = parsed["cues"].as_u64().unwrap_or(0);
            eprintln!(
                "[subtitles] auto-translate-embed: {video_key} {source} → {target} ({cues} cue, tab {tab_id})"
            );
        }
    } else if parsed["duopulse"] == "parse-subtitles" {
        // Разбор payload дорожки в Core (задача 3.3): канонические
        // парсеры задачи 3.1, формат — автодетект по содержимому.
        if let (Some(req_id), Some(payload)) =
            (parsed["reqId"].as_u64(), parsed["payload"].as_str())
        {
            let parsed_cues = if payload.len() > 4 * 1024 * 1024 {
                eprintln!(
                    "[subtitles] parse reqId={req_id}: payload {} КБ — сверх лимита",
                    payload.len() / 1024
                );
                None
            } else {
                Some(subtitles::parse_auto(payload))
            };
            let reply = match parsed_cues {
                Some(out) => {
                    let mut r = serde_json::json!({
                        "duopulse": "subtitles-parsed",
                        "reqId": req_id,
                        "ok": true,
                        "cues": out.cues.iter().map(|c| serde_json::json!({
                            "startMs": c.start_ms, "endMs": c.end_ms, "text": c.text,
                        })).collect::<Vec<_>>(),
                        "warnings": out.warnings.iter()
                            .map(|w| format!("строка {}: {}", w.line, w.message))
                            .collect::<Vec<_>>(),
                    });
                    // Реплики верхнего расположения (.ass \an7/8/9, карточка
                    // duopulse-178): боковой канал — startMs, Cue не меняется.
                    if !out.top_cue_starts.is_empty() {
                        r["topStarts"] = serde_json::json!(out.top_cue_starts);
                    }
                    r
                }
                None => serde_json::json!({
                    "duopulse": "subtitles-parsed",
                    "reqId": req_id,
                    "ok": false,
                    "error": "payload слишком большой",
                }),
            };
            post_to_page(sender, &reply);
        }
    } else if parsed["duopulse"] == "download-subs" {
        // Ответ content-слоя на duopulse-download-subs (карточка
        // duopulse-118): cues дорожки выбранного языка — заданию
        // загрузки (поток ждёт в канале, напишет .srt в каталог).
        if let Some(req_id) = parsed["reqId"].as_u64() {
            let service = app.state::<download::DownloadService>();
            if !service.deliver_subs_reply(req_id, parsed.clone()) {
                eprintln!("[download] subs reqId={req_id}: задание не найдено/успло");
            }
        }
    } else if parsed["duopulse"] == "font-request" {
        // Гарнитура субтитров (карточка duopulse-068): контент-оверлей
        // живёт в контексте страницы, где фирменные @font-face не
        // загружены (CSP) — Core отдаёт woff2-сабсеты гарнитуры base64,
        // контент регистрирует их FontFace'ами из ArrayBuffer (без
        // сетевой загрузки — CSP не подчинён). Один запрос на гарнитуру
        // на вкладку: контент кеширует по имени.
        if let Some(family) = parsed["family"].as_str() {
            let faces = subtitles::fonts::family_faces(family);
            let reply = if faces.is_empty() {
                serde_json::json!({
                    "duopulse": "font-data",
                    "family": family,
                    "ok": false,
                    "error": "гарнитура не требует доставки",
                })
            } else {
                serde_json::json!({
                    "duopulse": "font-data",
                    "family": family,
                    "ok": true,
                    "faces": faces.iter().map(|f| serde_json::json!({
                        "weight": f.weight,
                        "unicodeRange": f.unicode_range,
                        "data": subtitles::fonts::base64(f.data),
                    })).collect::<Vec<_>>(),
                })
            };
            post_to_page(sender, &reply);
        }
    } else if parsed["duopulse"] == "translate-track" {
        // Перевод дорожки облаком (задача 4.2): cues — у content-слоя,
        // конвейер (кэш → пачки → провайдер → кэш) — src/translate/.
        // Обработчик сразу уходит в spawn_blocking ( COM-поток не
        // блокируем), прогресс — событием subtitles:translate_progress.
        translate::handle_translate_request(&app, &tab_id, &parsed);
    } else if parsed["duopulse"] == "translate-selection" {
        // Смена языков в баббле перевода выделения (карточки
        // duopulse-098/116): текст — из меню (эхом), источник и
        // несколько целей — выбор бабла; конвейер — тот же
        // gtx-перевод; ответ — WebMessage тому же документу.
        if let Some(text) = parsed["text"].as_str() {
            let source = parsed["source"].as_str().unwrap_or("auto").to_string();
            let targets: Vec<String> = parsed["targets"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .or_else(|| {
                    parsed["target"]
                        .as_str()
                        .map(|t| vec![t.to_string()])
                })
                .unwrap_or_default();
            if !targets.is_empty() {
                // выбранные в бабле языки — подпись пункта меню в след. раз
                translate_menu::note_selection_langs(&source, &targets);
                handle_selection_translate(
                    &app,
                    sender,
                    text,
                    &source,
                    &targets,
                    parsed["reqId"].as_u64().unwrap_or(0),
                );
            }
        }
    } else if parsed["duopulse"] == "translate-page-set-target" {
        // Цель перевода страницы из бара контента (карточка
        // duopulse-244): подпись пункта контекстного меню и дефолт
        // «⋮»-меню (bridge translate.page_begin) ведут на неё.
        if let Some(target) = parsed["target"].as_str() {
            translate_menu::note_page_target(target);
        }
    } else if parsed["duopulse"] == "view-source-payload" {
        // «Просмотреть код страницы» (duopulse-301, «как в Chrome»):
        // скрипт сбора (viewsource::COLLECT_JS — пункт контекстного
        // меню или bridge viewsource.begin) привёз HTML. Кладём в
        // хранилище слотов и открываем вкладку-просмотрщик
        // duopulse://viewsource?id=<N>; инкогнито-источник открывает
        // приватную вкладку — HTML сессии не покидает режим.
        if let (Some(html), Some(url)) = (parsed["html"].as_str(), parsed["url"].as_str())
        {
            let title = parsed["title"].as_str().unwrap_or("").to_string();
            let mode = parsed["mode"].as_str().unwrap_or("").to_string();
            let id = viewsource::store(html, url, &title, &mode);
            let incognito = app
                .state::<tabs::TabManager>()
                .snapshot()
                .tabs
                .iter()
                .any(|t| t.id == tab_id && t.incognito);
            let address = viewsource::viewsource_url(id);
            let app = app.clone();
            // открытие вкладки — блокирующий round-trip на главный
            // поток (spawn_tab), из COM-колбэка — через async-пул
            tauri::async_runtime::spawn(async move {
                let manager = app.state::<tabs::TabManager>();
                if let Err(e) = manager.open(&app, Some(address), None, incognito) {
                    eprintln!("[viewsource] вкладка-просмотрщик не открылась: {e}");
                }
            });
        }
    } else if parsed["duopulse"] == "webapp-meta" {
        // Мета «установить сайт как приложение» (этап 1 duopulse-243):
        // ответ content/webapp.ts на probe (bridge webapps.meta).
        // Кэш по вкладке для webapps.install, копия — событием
        // webapps:meta в UI-панель установки (reqId связывает запрос).
        if let Some(meta) = webapps::WebAppMetaSnapshot::from_message(&parsed) {
            let req_id = parsed["reqId"].as_i64().unwrap_or(-1);
            app.state::<webapps::MetaCache>().put(&tab_id, meta.clone());
            let _ = bridge::emit::<bridge::WebappsMetaEvent>(
                &app,
                &bridge::WebappsMeta {
                    req_id,
                    meta,
                },
            );
        }
    } else if parsed["duopulse"] == "asr-begin" {
        // Распознавание речи (карточка duopulse-060): URL аудио — у
        // content-слоя, конвейер (самофетч → декод → чанки → движок →
        // кэш) — src/asr/pipeline.rs; обработчик сразу уходит в
        // spawn_blocking, прогресс — subtitles:asr_progress.
        asr::pipeline::handle_asr_begin(&app, &tab_id, &parsed);
    } else if parsed["duopulse"] == "yt-fallback" {
        // Фолбэк-добыча дорожек ядром (карточка duopulse-228): ответ
        // страницы без captions при живом videoDetails — переспросить
        // player innertube (ANDROID) свежей анонимной сессией; ответ —
        // document-событием вкладки (паттерн asr-begin), сеть — в
        // отдельной нити (COM-поток не блокируем).
        yt_fallback::handle_yt_fallback(&app, &tab_id, &parsed);
    } else if parsed["duopulse"] == "gtx-translate" {
        // Перевод пачки cue-текстов бесплатным gtx (duopulse-228):
        // вторая строка дуо на фолбэк-дорожках, где tlang подписью
        // baseUrl не покрыт. Ответ — document-событием вкладки.
        yt_fallback::handle_gtx_translate(&app, &tab_id, &parsed);
    } else if parsed["duopulse"] == "password-candidate" {
        // Сабмит формы логина (этап 2 duopulse-108): content-слой
        // нашёл пару логин+пароль. Решение и пароль — в Core
        // (passwords/prompts.rs), UI получает событие без пароля.
        handle_password_candidate(&app, &tab_id, &parsed);
    } else if parsed["duopulse"] == "passwords-lookup" {
        // Страница с полем пароля (этап 2 duopulse-108): есть ли
        // сохранённые логины для origin вкладки — список usernames
        // (без паролей) тем же документом для автозаполнения.
        handle_passwords_lookup(&app, &tab_id, sender);
    } else if parsed["duopulse"] == "passwords-fill" {
        // Клик по полю (этап 2): пароль выбранного логина — тем же
        // документом. Origin — по URL вкладки Core, содержимому
        // сообщения не верим: чужие пароли наружу не утекают.
        handle_passwords_fill(&app, &tab_id, &parsed, sender);
    } else if parsed["duopulse"] == "m0-badge" {
        // Галочка «Диагностика» (карточка duopulse-129): бейдж M0
        // (content/m0-spike.js) показывается только при включённой
        // настройке; читаем файл на каждый новый документ — смена
        // галочки действует после перезагрузки страницы.
        let reply = serde_json::json!({
            "duopulse": "m0-badge-enabled",
            "enabled": crate::settings::load_diagnostics(&crate::proxy::profile_dir())
                .m0_badge,
        });
        post_to_page(sender, &reply);
    } else if parsed["duopulse"] == "cosmetic" {
        if let Some(url) = parsed["url"].as_str() {
            let res = app
                .state::<std::sync::Arc<adblock::AdblockService>>()
                .cosmetic_resources(url);
            let reply = serde_json::json!({
                "duopulse": "cosmetic-resources",
                "url": url,
                "active": res.active,
                "ready": res.ready,
                "hide": res.hide,
                "generichide": res.generichide,
                "injectedScript": res.injected_script,
            });
            post_to_page(sender, &reply);
        }
    } else if parsed["duopulse"] == "cosmetic-generic" {
        if let Some(url) = parsed["url"].as_str() {
            let classes: Vec<String> = parsed["classes"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let ids: Vec<String> = parsed["ids"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let selectors = app
                .state::<std::sync::Arc<adblock::AdblockService>>()
                .cosmetic_generic_selectors(url, &classes, &ids);
            let reply = serde_json::json!({
                "duopulse": "cosmetic-generic-selectors",
                "url": url,
                "selectors": selectors,
            });
            post_to_page(sender, &reply);
        }
    }
}

/// Смена языков перевода выделения (бабл, карточки duopulse-098/116):
/// фоновый перевод тем же gtx-конвейером на каждую цель, ответ — документу
/// вкладки (COM-перенос и сборка ответа — translate_menu::translate_selection_for_page).
#[cfg(windows)]
fn handle_selection_translate(
    app: &AppHandle,
    core: Option<&webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2>,
    text: &str,
    source: &str,
    targets: &[String],
    req_id: u64,
) {
    if let Some(core) = core {
        translate_menu::translate_selection_for_page(app, core, text, source, targets, req_id);
    }
}

/// Кандидат «Сохранить пароль?» от content-слоя (этап 2 duopulse-108).
/// Инкогнито и неактивная вкладка — молча; origin — по URL вкладки.
/// Бар заслужен — событие passwords:save_prompt в UI (payload без пароля).
#[cfg(windows)]
fn handle_password_candidate(app: &AppHandle, tab_id: &str, parsed: &serde_json::Value) {
    let manager = app.state::<tabs::TabManager>();
    if manager.is_incognito(tab_id) {
        return; // инкогнито: пароли не сохраняем (duopulse-108)
    }
    let Some(tab_url) = manager.url_of(tab_id) else {
        return;
    };
    let (Some(username), Some(password)) =
        (parsed["username"].as_str(), parsed["password"].as_str())
    else {
        return;
    };
    // бар — активной вкладке (как бабл Chrome): сабмит в фоне не беспокоит
    if manager.active_id().as_deref() != Some(tab_id) {
        return;
    }
    let title = parsed["title"].as_str().unwrap_or_default().to_string();
    let prompts = app.state::<passwords::PasswordPrompts>();
    let store = app.state::<std::sync::Arc<passwords::PasswordStore>>();
    match prompts.offer(&store, tab_id, &tab_url, &title, username, password) {
        Ok(Some(view)) => {
            eprintln!(
                "[passwords] кандидат: {}@{} ({})",
                view.username,
                view.origin,
                if view.updated {
                    "обновление"
                } else {
                    "новый"
                }
            );
            let _ = bridge::emit::<bridge::PasswordsSavePromptEvent>(
                app,
                &bridge::PasswordsSavePrompt {
                    tab_id: view.tab_id.clone(),
                    origin: view.origin.clone(),
                    username: view.username.clone(),
                    updated: view.updated,
                },
            );
        }
        Ok(None) => {}
        Err(e) => eprintln!("[passwords] кандидат отклонён: {e}"),
    }
}

/// Запрос логинов origin вкладки для автозаполнения (этап 2 duopulse-108):
/// ответ «passwords-found» тем же документом — usernames без паролей.
/// Отвечаем ВСЕГДА, пустой список — тоже ответ (duopulse-194): content по
/// отсутствию ответа переспрашивает — ранний lookup, ушедший раньше, чем
/// Core узнал URL вкладки, больше не оставляет страницу без автозаполнения.
/// Инкогнито — без ответа (модуль content там пассивен и не спросит).
#[cfg(windows)]
fn handle_passwords_lookup(
    app: &AppHandle,
    tab_id: &str,
    sender: Option<&webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2>,
) {
    let manager = app.state::<tabs::TabManager>();
    if manager.is_incognito(tab_id) {
        return; // инкогнито: не заполняем (duopulse-108)
    }
    let Some(tab_url) = manager.url_of(tab_id) else {
        return;
    };
    let Ok(origin) = passwords::origin_of(&tab_url) else {
        return;
    };
    let accounts = app
        .state::<std::sync::Arc<passwords::PasswordStore>>()
        .accounts_for(&origin)
        .unwrap_or_default();
    post_to_page(
        sender,
        &serde_json::json!({
            "duopulse": "passwords-found",
            "origin": origin,
            "accounts": accounts,
        }),
    );
}

/// Пароль выбранного логина для автозаполнения (этап 2 duopulse-108) —
/// ответ «passwords-fill-data» тем же документом. Origin — по URL вкладки:
/// страница получает пароли только своего сайта.
#[cfg(windows)]
fn handle_passwords_fill(
    app: &AppHandle,
    tab_id: &str,
    parsed: &serde_json::Value,
    sender: Option<&webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2>,
) {
    let manager = app.state::<tabs::TabManager>();
    if manager.is_incognito(tab_id) {
        return;
    }
    let Some(tab_url) = manager.url_of(tab_id) else {
        return;
    };
    let Ok(origin) = passwords::origin_of(&tab_url) else {
        return;
    };
    let Some(username) = parsed["username"].as_str() else {
        return;
    };
    let password = app
        .state::<std::sync::Arc<passwords::PasswordStore>>()
        .credential(&origin, username)
        .ok()
        .flatten();
    if let Some(password) = password {
        post_to_page(
            sender,
            &serde_json::json!({
                "duopulse": "passwords-fill-data",
                "username": username,
                "password": password,
            }),
        );
    }
}

/// Ответ документу вкладки (WebMessage-канал задачи 2.2): PostWebMessageAsString
/// доставляет строку в window.chrome.webview «message» top-level документа.
#[cfg(windows)]
pub(crate) fn post_to_page(
    sender: Option<&webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2>,
    value: &serde_json::Value,
) {
    if let Some(core) = sender {
        // Доставка Best-effort: страница могла уже уйти навигацией — ошибка не критична.
        let _ =
            unsafe { core.PostWebMessageAsString(&windows_core::HSTRING::from(value.to_string())) };
    }
}

// --- разбор сообщений content-слоя субтитров (задача 3.7, снисходительно) ---

fn json_str(v: &serde_json::Value, key: &str) -> String {
    v[key].as_str().unwrap_or_default().to_string()
}

fn json_bool(v: &serde_json::Value, key: &str) -> bool {
    v[key].as_bool().unwrap_or(false)
}

fn json_u32(v: &serde_json::Value, key: &str) -> u32 {
    v[key].as_u64().map(|n| n as u32).unwrap_or(0)
}

/// «tracks».base — базовые дорожки адаптера (content BaseTrackInfo).
fn parse_base_tracks(value: &serde_json::Value) -> Vec<subtitles::service::BaseTrackInfo> {
    value
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter(|v| !v["id"].as_str().unwrap_or("").is_empty())
                .map(|v| subtitles::service::BaseTrackInfo {
                    id: json_str(v, "id"),
                    lang: json_str(v, "lang"),
                    kind: json_str(v, "kind"),
                    name: json_str(v, "name"),
                    original: json_bool(v, "original"),
                    translatable: json_bool(v, "translatable"),
                })
                .collect()
        })
        .unwrap_or_default()
}

/// «tracks».translations — языки машинного перевода (tlang).
fn parse_translation_langs(
    value: &serde_json::Value,
) -> Vec<subtitles::service::TranslationLangInfo> {
    value
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter(|v| !v["lang"].as_str().unwrap_or("").is_empty())
                .map(|v| subtitles::service::TranslationLangInfo {
                    lang: json_str(v, "lang"),
                    name: json_str(v, "name"),
                })
                .collect()
        })
        .unwrap_or_default()
}

/// «set-state» — состояние показа вкладки: состав набора, enabled, offset,
/// стиль (клампы остаются за content-слоем; здесь — снисходительный разбор).
fn parse_set_state(value: &serde_json::Value) -> subtitles::service::TabSubtitles {
    let mut st = subtitles::service::TabSubtitles::fresh();
    st.video_key = value["videoKey"].as_str().map(str::to_string);
    st.enabled = value["enabled"].as_bool().unwrap_or(true);
    st.offset_ms = value["offsetMs"].as_i64().unwrap_or(0);
    if let Some(tracks) = value["tracks"].as_array() {
        st.tracks = tracks
            .iter()
            .filter(|t| !t["id"].as_str().unwrap_or("").is_empty())
            .map(|t| subtitles::service::AppliedTrackInfo {
                id: json_str(t, "id"),
                lang: json_str(t, "lang"),
                source: json_str(t, "source"),
                name: json_str(t, "name"),
                role: json_str(t, "role"),
            })
            .collect();
    }
    if let Some(style) = value["style"].as_object() {
        let style = serde_json::Value::Object(style.clone());
        let defaults = subtitles::service::SubtitlesStyleInfo::default();
        st.style = subtitles::service::SubtitlesStyleInfo {
            font_scale_pct: json_u32(&style, "fontScalePct"),
            // Гарнитура (карточка 068): старые бандлы поле не шлют — дефолт
            // Inter; неизвестное значение тоже молча дефолтится.
            font_family: {
                let f = json_str(&style, "fontFamily");
                if subtitles::fonts::is_valid_family(&f) {
                    f
                } else {
                    defaults.font_family
                }
            },
            position: {
                let p = json_str(&style, "position");
                if p.is_empty() {
                    "bottom".to_string()
                } else {
                    p
                }
            },
            margin_pct: json_u32(&style, "marginPct"),
            plate_opacity: style["plateOpacity"].as_f64().unwrap_or(defaults.plate_opacity),
            // Цвета/обводка (карточка 059): старые бандлы их не шлют — дефолты;
            // канонизацию делает content-слой, здесь — снисходительный разбор.
            original_color: json_str(&style, "originalColor"),
            translation_color: {
                let c = json_str(&style, "translationColor");
                if c.is_empty() {
                    defaults.translation_color
                } else {
                    c
                }
            },
            muted_color: {
                let c = json_str(&style, "mutedColor");
                if c.is_empty() {
                    defaults.muted_color
                } else {
                    c
                }
            },
            plate_color: {
                let c = json_str(&style, "plateColor");
                if c.is_empty() {
                    defaults.plate_color
                } else {
                    c
                }
            },
            text_stroke: style["textStroke"].as_bool().unwrap_or(defaults.text_stroke),
            // Перестановка строк (duopulse-181): старые бандлы не шлют — false.
            swap_rows: style["swapRows"].as_bool().unwrap_or(defaults.swap_rows),
            // Рамка плашки (duopulse-312): старый бандл не шлёт — дефолт вида
            // (выкл с duopulse-318; прежде был вкл).
            plate_frame: style["plateFrame"].as_bool().unwrap_or(defaults.plate_frame),
            // Подложка и её поля (duopulse-318): нет поля — дефолт (вкл, 50%).
            plate_enabled: style["plateEnabled"].as_bool().unwrap_or(defaults.plate_enabled),
            plate_padding_pct: style["platePaddingPct"]
                .as_u64()
                .map(|n| n as u32)
                .unwrap_or(defaults.plate_padding_pct),
            // Множитель Shorts (duopulse-327): старый бандл не шлёт — дефолт 150.
            shorts_scale_pct: style["shortsScalePct"]
                .as_u64()
                .map(|n| n as u32)
                .unwrap_or(defaults.shorts_scale_pct),
        };
        if st.style.original_color.is_empty() {
            st.style.original_color = defaults.original_color;
        }
    }
    st
}

/// Чистая Chrome-идентичность вкладки (duopulse-259, жалоба «Електронний суд
/// через Дію — DB_ERROR»): дефолтный UA WebView2 несёт токен «Edg/<v>», а
/// client hints sec-ch-ua — бренды «Microsoft Edge»/«Microsoft Edge
/// WebView2». Хосты с анти-бот-защитой (хаб Дії id.gov.ua) отвергают такой
/// фингерпринт заглушкой «DB ERROR» — в Chrome тот же флоу работает; смена
/// одной UA-строки не помогает (WAF смотрит на связку UA + sec-ch-ua —
/// замер зондом dp259: чистый UA с брендами WebView2 всё ещё DB_ERROR,
/// чистые Chrome-бренды принимаются). SetUserAgent чистит UA-строку, но
/// ЗАМЕТНО не трогает client hints — потому вторым шагом override DevTools-
/// протоколом (Emulation.setUserAgentOverride: UA + бренды одним пакетом).
/// Версии — из дефолтного UA рантайма (движок WebView2 свой, номер не
/// завышен). Первый запрос новой вкладки успевает уйти до применения
/// (стартовый URL грузится с созданием) — флоу авторизации это не задевает:
/// критичные переходы (id.court.gov.ua → id.gov.ua) идут тем же документом.
/// Выключатель стендов (A/B): DUOPULSE_CHROME_IDENTITY=0.
/// duopulse-259: разбор дефолтного UA WebView2 для Chrome-идентичности
/// (чистая функция ради тестов): (UA без токенов «Edg/<v>», major, full).
/// None — маркера Chrome нет, подменять нечего.
#[cfg(windows)]
fn chrome_identity_from_ua(ua: &str) -> Option<(String, String, String)> {
    let cleaned: String = ua
        .split(' ')
        .filter(|t| !t.starts_with("Edg/"))
        .collect::<Vec<_>>()
        .join(" ");
    let (_, rest) = cleaned.split_once("Chrome/")?;
    let ver: String = rest
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    let major = ver.split('.').next()?.to_string();
    let full = if ver.is_empty() { format!("{major}.0.0.0") } else { ver };
    Some((cleaned, major, full))
}

#[cfg(windows)]
pub(crate) unsafe fn apply_chrome_identity(
    core: &ICoreWebView2,
) -> Option<std::sync::Arc<ChromeIdentityHeaders>> {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings2;
    use windows_core::{HSTRING, Interface, PWSTR};

    let Ok(settings) = core.Settings().and_then(|s| s.cast::<ICoreWebView2Settings2>()) else {
        return None;
    };
    let mut ua_pw = PWSTR::null();
    if settings.UserAgent(&mut ua_pw).is_err() {
        return None;
    }
    let ua = webview2_com::CoTaskMemPWSTR::from(ua_pw).to_string();
    let Some((cleaned, major, full)) = chrome_identity_from_ua(&ua) else {
        return None;
    };
    if !chrome_identity_enabled() {
        // Выключатель стендов (A/B): вкладка остаётся с родней идентичностью
        // WebView2 — самофетч Core ходит с ней же (duopulse-339): UA как есть,
        // бренды движка без подмены (порядок приблизительный — только для A/B).
        crate::favicon::note_tab_identity(
            &ua,
            &format!(
                "\"Microsoft Edge WebView2\";v=\"{major}\", \"Chromium\";v=\"{major}\", \"Not.A/Brand\";v=\"{}\"",
                CHROME_IDENTITY_GREASE.1
            ),
        );
        return None;
    }
    if cleaned != ua && settings.SetUserAgent(&HSTRING::from(cleaned.as_str())).is_err() {
        return None;
    }
    // duopulse-325: метаданные — из chrome_identity_metadata (тот же источник,
    // что JS-навигатор); заголовки — на перезапись подресурсов
    // (install_request_blocker), пакет — в Emulation (заголовки документов).
    // До навигатора нового документа и worker'ов вызов без сессии DevTools не
    // доходит (замер стенда e2e/popups/popup-window.mjs) — JS-поверхность
    // согласует init-скрипт content/chrome-identity.js.
    let metadata = chrome_identity_metadata(&major, &full);
    let headers = std::sync::Arc::new(ChromeIdentityHeaders::from_metadata(&metadata));
    // duopulse-339: самофетч Core (иконки сайтов, инструменты загрузчика) ходит
    // с той же идентичностью — UA без Edg/ и брендовые подсказки отсюда,
    // единый источник для webview и Core.
    crate::favicon::note_tab_identity(&cleaned, &headers.sec_ch_ua);
    let params = serde_json::json!({ "userAgent": cleaned, "userAgentMetadata": metadata });
    call_set_user_agent_override(core, &params.to_string());
    Some(headers)
}

/// Выключатель стендов (A/B): DUOPULSE_CHROME_IDENTITY=0 — общий для заголовков
/// документов (apply_chrome_identity), перезаписи подресурсов и JS-навигатора
/// (content/chrome-identity.js).
pub(crate) fn chrome_identity_enabled() -> bool {
    !std::env::var("DUOPULSE_CHROME_IDENTITY")
        .map(|v| v == "0")
        .unwrap_or(false)
}

/// Бренды и статические поля метаданных Chrome-идентичности — единственный
/// источник трёх потребителей: Emulation.setUserAgentOverride (заголовки
/// документов), перезапись подресурсов (ChromeIdentityHeaders) и JS-навигатор
/// (content/chrome-identity.js — константы сверяет тест
/// chrome_identity_js_constants).
#[cfg(any(windows, test))]
const CHROME_IDENTITY_BRANDS: [&str; 2] = ["Chromium", "Google Chrome"];
#[cfg(any(windows, test))]
const CHROME_IDENTITY_GREASE: (&str, &str) = ("Not.A/Brand", "24");
#[cfg(any(windows, test))]
const CHROME_IDENTITY_PLATFORM_VERSION: &str = "19.0.0";
#[cfg(any(windows, test))]
const CHROME_IDENTITY_ARCH: (&str, &str) = ("x86", "64");

/// Метаданные Chrome-идентичности по версиям движка (duopulse-259) — пакет
/// userAgentMetadata для Emulation.setUserAgentOverride.
#[cfg(any(windows, test))]
fn chrome_identity_metadata(major: &str, full: &str) -> serde_json::Value {
    serde_json::json!({
        "brands": [
            { "brand": CHROME_IDENTITY_BRANDS[0], "version": major },
            { "brand": CHROME_IDENTITY_BRANDS[1], "version": major },
            { "brand": CHROME_IDENTITY_GREASE.0, "version": CHROME_IDENTITY_GREASE.1 },
        ],
        "fullVersionList": [
            { "brand": CHROME_IDENTITY_BRANDS[0], "version": full },
            { "brand": CHROME_IDENTITY_BRANDS[1], "version": full },
            { "brand": CHROME_IDENTITY_GREASE.0, "version": format!("{}.0.0.0", CHROME_IDENTITY_GREASE.1) },
        ],
        "fullVersion": full,
        "platform": "Windows",
        "platformVersion": CHROME_IDENTITY_PLATFORM_VERSION,
        "architecture": CHROME_IDENTITY_ARCH.0,
        "model": "",
        "mobile": false,
        "bitness": CHROME_IDENTITY_ARCH.1,
        "wow64": false,
    })
}

/// Заголовки брендовых клиентских подсказок Chrome-идентичности — для
/// перезаписи подресурсов (duopulse-325): Blink собирает sec-ch-ua запросов
/// страницы по СВОЕМУ метаданному навигатора; пока override до него не дошёл,
/// подресурсы уходили с брендами WebView2 при Chrome-брендах у запроса
/// документа (замер стенда e2e/popups/popup-window.mjs до правки).
#[cfg(windows)]
pub(crate) struct ChromeIdentityHeaders {
    sec_ch_ua: String,
    sec_ch_ua_full_version_list: String,
}

#[cfg(windows)]
impl ChromeIdentityHeaders {
    fn from_metadata(metadata: &serde_json::Value) -> Self {
        let header = |key: &str| -> String {
            metadata[key]
                .as_array()
                .map(|brands| {
                    brands
                        .iter()
                        .filter_map(|b| {
                            Some(format!(
                                "\"{}\";v=\"{}\"",
                                b["brand"].as_str()?,
                                b["version"].as_str()?
                            ))
                        })
                        .collect::<Vec<_>>()
                        .join(", ")
                })
                .unwrap_or_default()
        };
        Self {
            sec_ch_ua: header("brands"),
            sec_ch_ua_full_version_list: header("fullVersionList"),
        }
    }
}

/// Перезапись брендовых клиентских подсказок запроса (duopulse-325): только
/// там, где подсказка уже есть — Chrome не шлёт sec-ch-ua на IP-литералы,
/// полную версию — без Accept-CH сервера. Прочие подсказки (platform,
/// platformVersion, architecture, bitness, model, wow64) не трогаем: в JS
/// они нативные (content/chrome-identity.js), на проводе — те же.
#[cfg(windows)]
unsafe fn apply_chrome_identity_headers(
    request: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2WebResourceRequest,
    identity: &ChromeIdentityHeaders,
) {
    use windows_core::{HSTRING, PWSTR};

    let Ok(headers) = request.Headers() else {
        return;
    };
    for (name, value) in [
        ("sec-ch-ua", &identity.sec_ch_ua),
        ("sec-ch-ua-full-version-list", &identity.sec_ch_ua_full_version_list),
    ] {
        let name = HSTRING::from(name);
        let mut current = PWSTR::null();
        if headers.GetHeader(&name, &mut current).is_ok() {
            drop(webview2_com::CoTaskMemPWSTR::from(current));
            let _ = headers.SetHeader(&name, &HSTRING::from(value.as_str()));
        }
    }
}

/// Accept-Language вебвью (duopulse-339): в WebResourceRequested этого
/// заголовка ещё нет — его добавляет сетевой стек движка уже после
/// перехватчика (замер стенда e2e/favicon/identity-smoke: пусто). Смотрим
/// настоящий запрос изнутри: на webview, созданном до первой записи,
/// включается CDP-домен Network, первый `Network.requestWillBeSentExtraInfo`
/// приносит заголовки «как на проводе» — записываем (favicon ::
/// note_tab_accept_language) и домен гасим. Список языков у всех webview среды
/// один — хватает одного взгляда.
#[cfg(windows)]
unsafe fn install_accept_language_probe(core: &ICoreWebView2) {
    use windows_core::{HSTRING, PWSTR};

    if !crate::favicon::identity().accept_language.is_empty() {
        return;
    }
    let Ok(receiver) = core
        .GetDevToolsProtocolEventReceiver(&HSTRING::from("Network.requestWillBeSentExtraInfo"))
    else {
        return;
    };
    let mut token: i64 = 0;
    if receiver
        .add_DevToolsProtocolEventReceived(
            &webview2_com::DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |sender, args| {
                let lang = args
                    .and_then(|a| {
                        let mut json = PWSTR::null();
                        a.ParameterObjectAsJson(&mut json).ok().map(|()| json)
                    })
                    .map(|json| webview2_com::CoTaskMemPWSTR::from(json).to_string())
                    .and_then(|json| serde_json::from_str::<serde_json::Value>(&json).ok())
                    .and_then(|v| {
                        v["headers"]["Accept-Language"]
                            .as_str()
                            .map(str::to_string)
                    })
                    .unwrap_or_default();
                if lang.is_empty() {
                    return Ok(());
                }
                crate::favicon::note_tab_accept_language(&lang);
                // одного взгляда достаточно — домен гасим
                if let Some(core) = sender.as_ref() {
                    let _ = core.CallDevToolsProtocolMethod(
                        &HSTRING::from("Network.disable"),
                        &HSTRING::from("{}"),
                        &webview2_com::CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                            |_, _| Ok(()),
                        )),
                    );
                }
                Ok(())
            })),
            &mut token,
        )
        .is_err()
    {
        return;
    }
    let _ = core.CallDevToolsProtocolMethod(
        &HSTRING::from("Network.enable"),
        &HSTRING::from("{}"),
        &webview2_com::CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(()))),
    );
}

/// Emulation.setUserAgentOverride (UA + метаданные одним пакетом).
#[cfg(windows)]
unsafe fn call_set_user_agent_override(core: &ICoreWebView2, params: &str) {
    use windows_core::HSTRING;

    if let Err(e) = core.CallDevToolsProtocolMethod(
        &HSTRING::from("Emulation.setUserAgentOverride"),
        &HSTRING::from(params),
        &webview2_com::CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(()))),
    ) {
        eprintln!("chrome-identity: setUserAgentOverride: {e}");
    }
}

/// Init-скрипт Chrome-идентичности навигатора (duopulse-325) — тот же файл,
/// что content/chrome-identity.js (юнит-тесты — content/chrome-identity.test.ts).
pub(crate) const CONTENT_INIT_SCRIPT_CHROME_IDENTITY: &str =
    include_str!("../../content/chrome-identity.js");

/// Скрипт для content_machinery! (вкладки, popup-окна, app-окна). Пустая
/// строка — подмена выключена (DUOPULSE_CHROME_IDENTITY=0): заголовки Core в
/// этом режиме тоже не подменяет.
pub(crate) fn chrome_identity_script() -> &'static str {
    if chrome_identity_enabled() {
        CONTENT_INIT_SCRIPT_CHROME_IDENTITY
    } else {
        ""
    }
}

/// Полный набор COM-обработчиков для каждой вкладки: сетевой перехват M0 +
/// блокировщик (задача 2.1), аутентификация прокси (1.8), сообщения content
/// (горячие клавиши, 1.2), разогрев косметики (карточка 044). tab_id — вкладка-
/// владелец: её URL — запасной источник запроса для движка.
#[cfg(windows)]
pub(crate) unsafe fn install_content_handlers(
    wv: tauri::webview::PlatformWebview,
    app: &AppHandle,
    tab_id: &str,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2, ICoreWebView2Environment};

    let controller = wv.controller();
    let core: ICoreWebView2 = controller.CoreWebView2().expect("CoreWebView2 вкладки");
    let env: ICoreWebView2Environment = wv.environment();
    let identity = apply_chrome_identity(&core);
    install_request_blocker(&core, &env, app, tab_id, identity);
    install_frame_scriptlets(&core, app);
    install_content_messaging(&core, app, tab_id);
    install_accept_language_probe(&core);
    translate_menu::install_translate_menu(&core, &env, app);
    auth::install_basic_auth_handler(&core, app, tab_id);
    install_cosmetic_prewarm(&core, app, tab_id);
    install_nav_failure_watcher(&core, app, tab_id);
    install_fullscreen_watcher(&core, app, tab_id);
    install_download_safety_watcher(&core, app, tab_id);
}

/// «Подвисшая» навигация-кандидат лимбо вердикта (duopulse-287):
/// NavigationStarting был, а ни страницы, ни загрузки, ни ошибки — запись
/// дожила до чекера; resolved — навигация завершилась (снимает и запись,
/// и ложный blocked-дубль, если медленный сервер опоздал настоящей).
#[cfg(windows)]
#[derive(Clone)]
struct LimboNav {
    tab_id: String,
    uri: String,
    /// Поднятая blocked-запись filedl (самолечение при опоздавшей загрузке).
    limbo_id: Option<u64>,
    resolved: bool,
}

#[cfg(windows)]
fn limbo_navs_lock() -> std::sync::MutexGuard<'static, std::vec::Vec<LimboNav>> {
    static NAVS: std::sync::Mutex<std::vec::Vec<LimboNav>> = std::sync::Mutex::new(Vec::new());
    NAVS.lock().unwrap_or_else(|p| p.into_inner())
}

/// Навигация вкладки завершилась (успех/ошибка/отмена — включая отмену в
/// загрузку с настоящим DownloadStarting): снимаем «подвисшую» запись и,
/// если успели поднять blocked-дубль, гасим его (медленный сервер догнал —
/// форсированные/настоящие записи не трогаем).
#[cfg(windows)]
fn limbo_resolve_tab(app: &AppHandle, tab_id: &str) {
    let limbo_ids: Vec<u64> = {
        let mut navs = limbo_navs_lock();
        let mut ids = Vec::new();
        for n in navs.iter_mut() {
            if n.tab_id == tab_id {
                n.resolved = true;
                if let Some(id) = n.limbo_id.take() {
                    ids.push(id);
                }
            }
        }
        navs.retain(|n| !n.resolved);
        ids
    };
    for id in limbo_ids {
        download::filedl::remove_entry_if_blocked(app, id);
    }
}

/// Имя файла из Content-Disposition HEAD-перепроверки (упрощённо: filename=
/// до закрывающей кавычки/точки с запятой; filename* — срезаем префикс
/// кодировки; тест ниже).
#[cfg(windows)]
fn cd_filename(cd: &str) -> Option<String> {
    let lower = cd.to_ascii_lowercase();
    // filename*= (RFC 6266/5987) приоритетен перед голым filename= —
    // иначе «filename*=UTF-8''…» не находит «filename=» вовсе
    let idx = lower
        .find("filename*=")
        .map(|i| i + "filename*=".len())
        .or_else(|| lower.find("filename=").map(|i| i + "filename=".len()))?;
    let rest = cd[idx..].trim();
    let mut name = if let Some(stripped) = rest.strip_prefix('"') {
        stripped.split('"').next().unwrap_or("")
    } else {
        rest.split(';').next().unwrap_or("")
    }
    .trim()
    .trim_matches('\'')
    .to_string();
    if let Some(pos) = name.rfind("''") {
        name = name[pos + 2..].to_string();
    }
    let name = name.trim();
    if name.is_empty() {
        None
    } else {
        Some(name.to_string())
    }
}

/// HEAD-перепроверка адреса «подвисшей» навигации (duopulse-287): тем же
/// сетевым путём, что и WebView2 (локальный SOCKS5-роутер, паттерн favicon/
/// самофетча $replace); Some((похоже-на-загрузку, конечный адрес, имя)),
/// None — адрес не ответил (мёртвый/виснущий сайт — не наш случай).
#[cfg(windows)]
fn probe_download_like(app: &AppHandle, url: &str) -> Option<(bool, String, Option<String>)> {
    let socks_port = app
        .try_state::<Option<crate::vpn::router::Router>>()
        .and_then(|r| r.inner().as_ref().map(crate::vpn::router::Router::port))
        .filter(|_| {
            url::Url::parse(url)
                .ok()
                .and_then(|u| u.host_str().map(|h| h.to_string()))
                .map(|h| !crate::proxy::is_local_host(&h))
                .unwrap_or(true)
        });
    let mut builder = ureq::AgentBuilder::new()
        .timeout_connect(std::time::Duration::from_secs(10))
        .timeout_read(std::time::Duration::from_secs(10));
    if let Some(port) = socks_port {
        if let Ok(proxy) = ureq::Proxy::new(format!("socks5://127.0.0.1:{port}")) {
            builder = builder.proxy(proxy);
        }
    }
    let resp = builder
        .build()
        .get(url)
        .set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) DuoPulse")
        .call()
        .ok()?;
    let cd = resp.header("content-disposition").unwrap_or_default().to_string();
    let ct = resp.header("content-type").unwrap_or_default().to_string();
    let like = cd.to_ascii_lowercase().contains("attachment")
        || ct.eq_ignore_ascii_case("application/octet-stream");
    let final_url = resp.get_url().to_string();
    Some((like, final_url, cd_filename(&cd)))
}

/// duopulse-287 — «опасные» загрузки и тишина авто-загрузок: два сырых
/// подписчика WebView2, которых wry/tauri не пробрасывают в on_download.
///
/// (a) Вердикты безопасности (SmartScreen; API вердикта/промпта у WebView2
///     НЕТ — ICoreWebView2Settings8::IsReputationCheckingRequired только
///     глушит проверку целиком, это не решение). Диагностика 19.12: загрузка
///     доходит до встраивающего ТОЛЬКО когда тело пошло (DownloadStarting у
///     WebView2 не поднимается на одних заголовках — проверено живым стендом:
///     Content-Length без тела держит все события, пока не придут байты).
///     Отсюда две механики гашения:
///     (a1) жёсткое прерывание MID-FLIGHT: StateChanged INTERRUPTED с
///     причиной FILE_MALICIOUS/FILE_BLOCKED_BY_POLICY/FILE_SECURITY_CHECK_
///     FAILED — wry в on_download знает лишь success=false, вердикт терялся;
///     (a2) ЛИМБО живого кейса (qpdf-12.4.3-mingw64.exe 07.12, History
///     живого профиля: danger_type=DANGEROUS, received=0, end_time=0,
///     CANCELLED только при закрытии браузера): вердикт DANGEROUS держит
///     тело без единого байта вечно — загрузка НЕВИДИМА встраивающему
///     в принципе. Единственный внешний сигнал — повисшая навигация:
///     NavigationStarting был, а ни страницы, ни загрузки, ни ошибки.
///     Чекер через 9 с перепроверяет адрес ureq-HEAD'ом через роутер —
///     ответ и правда загрузка (attachment) → blocked-запись с решением
///     пользователя; медленный сервер самолечится опоздавшей настоящей
///     загрузкой. Обе ветки: предупреждение уровня Chrome + «скачать всё
///     равно» (filedl.force — повтор МИМО движка) или «убрать»
///     (filedl.dismiss). До создания download-элемента не доходит только
///     тишинг авто-загрузок (пункт b).
/// (b) Тишинг авто-загрузок: все загрузки без жеста ПОСЛЕ ПЕРВОЙ на
///     страницу движок гасит до создания элемента (MultipleAutomaticDownloads
///     Chrome — ни DownloadStarting, ни записи в History), но перед этим
///     спрашивает пермишен MULTIPLE_AUTOMATIC_DOWNLOADS у встраивающего;
///     без обработчика запрос получает молчаливый DENY. DuoPulse спрашивает
///     пользователя, как Chrome: бар в панели «Скачать» (dlperm:asked),
///     Deferral держит запрос до решения, ответ запоминается на сеанс по
///     origin; таймаут 90 с — отказ без запоминания (сайт переспросит).
///     Прочие пермишены (микрофон/камера и пр.) не трогаем — прежнее
///     поведение движка.
#[cfg(windows)]
unsafe fn install_download_safety_watcher(core: &ICoreWebView2, app: &AppHandle, tab_id: &str) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON, COREWEBVIEW2_DOWNLOAD_STATE,
        COREWEBVIEW2_DOWNLOAD_STATE_INTERRUPTED, COREWEBVIEW2_PERMISSION_KIND,
        COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS,
        COREWEBVIEW2_PERMISSION_STATE_ALLOW, COREWEBVIEW2_PERMISSION_STATE_DENY, ICoreWebView2_4,
    };
    use webview2_com::{
        CoTaskMemPWSTR, DownloadStartingEventHandler, NavigationStartingEventHandler,
        PermissionRequestedEventHandler, StateChangedEventHandler,
    };
    use windows_core::{Interface, PWSTR};

    // (a1) жёсткие прерывания вердиктов безопасности по операциям загрузок
    // (вердикт по содержимому/политика гасят тело MID-FLIGHT — единственная
    // ветка, где операция добирается до встраивающего: тело уже текло)
    if let Ok(core4) = core.cast::<ICoreWebView2_4>() {
        let app_dl = app.clone();
        let tab_dl = tab_id.to_string();

        let res = core4.add_DownloadStarting(
            &DownloadStartingEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let op = args.DownloadOperation()?;
                // duopulse-343: навигация вкладки обратилась в загрузку и
                // дошла до старта — лимбо-запись и флаг записи сняты: чекер
                // лимбо (287) молчит, следующий NavigationCompleted — как прежде
                limbo_resolve_tab(&app_dl, &tab_dl);
                app_dl
                    .state::<tabs::TabManager>()
                    .clear_download_nav(&tab_dl);

                let app_dl = app_dl.clone();
                op.add_StateChanged(
                    &StateChangedEventHandler::create(Box::new(move |op, _| {
                        let Some(op) = op else {
                            return Ok(());
                        };
                        let mut state = COREWEBVIEW2_DOWNLOAD_STATE::default();
                        if op.State(&mut state).is_err() {
                            return Ok(());
                        }
                        // InProgress/Completed — обычный путь wry (on_download)
                        if state != COREWEBVIEW2_DOWNLOAD_STATE_INTERRUPTED {
                            return Ok(());
                        }
                        let mut reason = COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON::default();
                        if op.InterruptReason(&mut reason).is_err() {
                            return Ok(());
                        }
                        let mut uri_pw = PWSTR::null();
                        if op.Uri(&mut uri_pw).is_err() {
                            return Ok(());
                        }
                        let uri = CoTaskMemPWSTR::from(uri_pw).to_string();
                        download::filedl::note_interrupted(&app_dl, &uri, reason.0);
                        Ok(())
                    })),
                    std::ptr::null_mut(),
                )?;
                Ok(())
            })),
            std::ptr::null_mut(),
        );
        if let Err(e) = res {
            eprintln!("[filedl] наблюдатель вердиктов загрузок не установлен: {e}");
        }
    }

    // (a2) ЛИМБО вердикта (живой кейс qpdf 07.12): SB-«опасная» загрузка
    // невидима встраивающему ВООБЩЕ — DownloadStarting WebView2 поднимает
    // только когда тело ПОШЛО (диагностика 19.12: заголовки+Content-Length
    // без тела → событие не приходит, пока не придут байты), а вердикт
    // DANGEROUS держит тело без единого байта вечно (History живого профиля:
    // 0 байт, end_time=0). Единственный внешний сигнал — навигация,
    // обратившаяся в загрузку, «висит»: NavigationStarting был, а ни
    // NavigationCompleted, ни DownloadStarting, ни ошибки — никогда.
    // Регистрируем такие навигации; через 9 с без исхода перепроверяем адрес
    // ureq-HEAD'ом через роутер: ответ и правда загрузка (attachment) —
    // поднимаем blocked-запись (filedl::note_limbo): предупреждение уровня
    // Chrome + решение пользователя в панели «Скачать».
    let app_nav = app.clone();
    let tab_nav = tab_id.to_string();
    let res = core.add_NavigationStarting(
        &NavigationStartingEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut uri_pw = PWSTR::null();
            args.Uri(&mut uri_pw)?;
            let uri = CoTaskMemPWSTR::from(uri_pw).to_string();
            // duopulse-343: новая навигация вкладки — метка «ответ-загрузка»
            // прошлой снята (эта решает по своему ответу)
            let tabs_nav = app_nav.state::<tabs::TabManager>();
            tabs_nav.clear_download_nav(&tab_nav);
            // duopulse-344: документ текущей навигации ещё не закоммичен —
            // поднимет ContentLoading (иначе «закоммичена» живёт с первого
            // ContentLoading вкладки, и страница ошибки не строится никогда)
            tabs_nav.note_nav_start(&tab_nav);
            if !(uri.starts_with("http://") || uri.starts_with("https://")) {
                return Ok(());
            }
            {
                let mut navs = limbo_navs_lock();
                // новая навигация вкладки снимает прежнюю запись
                navs.retain(|n| !(n.tab_id == tab_nav && !n.resolved));
                navs.push(LimboNav {
                    tab_id: tab_nav.clone(),
                    uri: uri.clone(),
                    limbo_id: None,
                    resolved: false,
                });
            }
            // чекер лимбо: через 9 с без исхода
            let app_chk = app_nav.clone();
            let uri_chk = uri.clone();
            let tab_chk = tab_nav.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(9));
                let alive = limbo_navs_lock()
                    .iter()
                    .any(|n| n.tab_id == tab_chk && n.uri == uri_chk && !n.resolved);
                if !alive {
                    return; // навигация завершилась/сменилась — не лимбо
                }
                // перепроверка адреса: HEAD не прошёл (мёртвый адрес/медленная
                // страница) или ответ не загрузка — снимаем запись молча
                let Some((like, final_url, name)) = probe_download_like(&app_chk, &uri_chk) else {
                    limbo_resolve_tab(&app_chk, &tab_chk);
                    return;
                };
                if !like
                    || download::filedl::has_active_url(&app_chk, &uri_chk)
                    || download::filedl::has_active_url(&app_chk, &final_url)
                {
                    // настоящая загрузка уже идёт (медленный сервер/редирект)
                    limbo_resolve_tab(&app_chk, &tab_chk);
                    return;
                }
                let id = download::filedl::note_limbo(&app_chk, &uri_chk, name);
                if let Some(n) = limbo_navs_lock()
                    .iter_mut()
                    .find(|n| n.tab_id == tab_chk && n.uri == uri_chk)
                {
                    n.limbo_id = Some(id);
                }
                // попап с «опасной» загрузкой (duopulse-284): DownloadStarting
                // не поднимется — закрываем сами, как это делал note_popup_download
                app_chk
                    .state::<tabs::TabManager>()
                    .note_popup_download(&app_chk, &tab_chk);
            });
            Ok(())
        })),
        std::ptr::null_mut(),
    );
    if let Err(e) = res {
        eprintln!("[filedl] подписка NavigationStarting (лимбо) не установлена: {e}");
    }

    // (c) duopulse-343 — навигация обратилась в загрузку: ответ документа с
    // Content-Disposition: attachment или «бинарным» типом. WebView2
    // завершает такую навигацию NavigationCompleted'ом со сбоем
    // CONNECTION_ABORTED (пробник: тот же статус у загрузки прямым якорем),
    // а DownloadStarting поднимается позже — только когда тело пошло. Для
    // вкладки без документа (отложенный старт duopulse-337: target=_blank /
    // window.open → фоновая вкладка, чей ПЕРВЫЙ переход — кнопка «Скачать»
    // письма) сбой выглядел как падение сайта: страница ошибки закрывала
    // webview до старта загрузки — файл гиб или уходил путём WebView2 по
    // умолчанию в системный «Загрузки», без панели «Скачать» и проверок.
    // Ответ приходит ДО NavigationCompleted — по нему помечаем навигацию
    // вкладки (tabs::note_download_response): on_nav_failed страницу ошибки
    // не строит, лимбо-запись держится до старта загрузки.
    use webview2_com::WebResourceResponseReceivedEventHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_2;
    use windows_core::HSTRING;
    if let Ok(core2) = core.cast::<ICoreWebView2_2>() {
        let app_resp = app.clone();
        let tab_resp = tab_id.to_string();
        let res = core2.add_WebResourceResponseReceived(
            &WebResourceResponseReceivedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let (Ok(req), Ok(resp)) = (args.Request(), args.Response()) else {
                    return Ok(());
                };
                // контекст запроса у ответа не узнать (ResourceContext — только у
                // WebResourceRequested); ответ подресурса с attachment не мешает:
                // каждый NavigationStarting рамки снимает метку, решает только
                // ответ, пришедший в пределах текущей навигации
                let _ = req;
                let Ok(headers) = resp.Headers() else {
                    return Ok(());
                };
                let header = |name: &str| -> String {
                    let mut value = PWSTR::null();
                    headers
                        .GetHeader(&HSTRING::from(name), &mut value)
                        .map(|_| CoTaskMemPWSTR::from(value).to_string())
                        .unwrap_or_default()
                };
                if download::filedl::response_is_download(
                    &header("Content-Disposition"),
                    &header("Content-Type"),
                ) {
                    app_resp
                        .state::<tabs::TabManager>()
                        .note_download_response(&tab_resp);
                }
                Ok(())
            })),
            std::ptr::null_mut(),
        );
        if let Err(e) = res {
            eprintln!("[filedl] подписка ответов ресурсов (загрузка навигацией) не установлена: {e}");
        }
    }

    // (b) пермишен авто-загрузок: спрашиваем пользователя, как Chrome
    let app_perm = app.clone();
    let res = core.add_PermissionRequested(
        &PermissionRequestedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
            args.PermissionKind(&mut kind)?;
            if kind != COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS {
                return Ok(()); // микрофон/камера и пр. — прежнее поведение движка
            }
            let mut uri_pw = PWSTR::null();
            args.Uri(&mut uri_pw)?;
            let uri = CoTaskMemPWSTR::from(uri_pw).to_string();
            let origin = download::filedl::dlperm_origin(&uri);
            // решение сеанса по origin уже есть — применяем сразу (как Chrome)
            let known = download::filedl::dlperm_decisions_lock()
                .iter()
                .find(|(o, _)| o == &origin)
                .map(|(_, a)| *a);
            if let Some(allow) = known {
                args.SetState(if allow {
                    COREWEBVIEW2_PERMISSION_STATE_ALLOW
                } else {
                    COREWEBVIEW2_PERMISSION_STATE_DENY
                })?;
                return Ok(());
            }
            // прежний висящий гасим отказом: один бар (паттерн auth)
            if let Some(old) = download::filedl::dlperm_pending_lock().take() {
                let _ = old.args().SetState(COREWEBVIEW2_PERMISSION_STATE_DENY);
                let _ = old.deferral().Complete();
            }
            let deferral = args.GetDeferral()?;
            *download::filedl::dlperm_pending_lock() = Some(download::filedl::PendingDlPerm {
                args: auth::ComSend(args),
                deferral: auth::ComSend(deferral),
                origin: origin.clone(),
                asked_at: std::time::Instant::now(),
            });
            println!("[filedl] сайт {origin} хочет скачивать несколько файлов автоматически");
            let _ = bridge::emit::<download::filedl::DlPermAskedEvent>(
                &app_perm,
                &download::filedl::DlPermAsked { origin },
            );
            // таймаут: бар не вечен — через 90 с отказ без запоминания
            let app_to = app_perm.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(90));
                if download::filedl::dlperm_pending_lock()
                    .as_ref()
                    .is_some_and(|p| p.asked_at.elapsed() >= std::time::Duration::from_secs(89))
                {
                    download::filedl::resolve_dlperm(&app_to, None);
                }
            });
            Ok(())
        })),
        std::ptr::null_mut(),
    );
    if let Err(e) = res {
        eprintln!("[filedl] подписка пермишена загрузок не установлена: {e}");
    }
}

/// Страница ошибки загрузки (карточка duopulse-048): NavigationCompleted без
/// успеха отдаётся TabManager::on_nav_failed — вкладка превращается в
/// duopulse://error с адресом, причиной и действием «этот сайт — через
/// туннель». Отменённые навигации (WebErrorStatus OPERATION_CANCELED — Esc,
/// перебитая новой) и внутренние страницы отфильтровывает TabManager (у него
/// состояние вкладки). Вызывается после подписки wry на то же событие —
/// on_page_load(Finished) успевает актуализировать URL вкладки.
/// Любое завершение навигации вкладки-владельца закрывает диалог
/// HTTP-авторизации (duopulse-148): успех — вошли, ошибка — отменили/таймаут.
#[cfg(windows)]
unsafe fn install_nav_failure_watcher(core: &ICoreWebView2, app: &AppHandle, tab_id: &str) {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN,
        NavigationCompletedEventHandler,
    };
    use windows_core::BOOL;

    let app = app.clone();
    let tab_id = tab_id.to_string();
    let res = core.add_NavigationCompleted(
        &NavigationCompletedEventHandler::create(Box::new(move |_sender, args| {
            let Some(args) = args else {
                return Ok(());
            };
            // duopulse-287: любая завершённая навигация вкладки (успех/
            // ошибка/отмена — включая отмену в загрузку настоящим
            // DownloadStarting) снимает «подвисшую» запись лимбо и её
            // ложный blocked-дубль (медленный сервер опоздал настоящей)
            // duopulse-343: навигация обратилась в загрузку (ответ attachment
            // был) — лимбо-запись держим до старта загрузки: DownloadStarting
            // приходит позже (когда тело пошло), а «подвисшая» без старта
            // загрузка — дело чекера лимбо (287)
            if !app.state::<tabs::TabManager>().has_download_nav(&tab_id) {
                limbo_resolve_tab(&app, &tab_id);
            }

            let mut ok = BOOL::default();
            if args.IsSuccess(&mut ok).is_err() {
                return Ok(());
            }
            if ok.as_bool() {
                auth::on_nav_completed(&app, &tab_id);
                return Ok(());
            }
            let mut status = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
            if args.WebErrorStatus(&mut status).is_err() {
                return Ok(());
            }
            auth::on_nav_completed(&app, &tab_id);
            app.state::<tabs::TabManager>()
                .on_nav_failed(&app, &tab_id, status.0, None);
            Ok(())
        })),
        std::ptr::null_mut(),
    );
    if let Err(e) = res {
        eprintln!("error-page: NavigationCompleted не установлен: {e}");
    }
}

/// Разогрев кэша косметических ресурсов на NavigationStarting (карточка
/// duopulse-044): ранний синхронный канал (content/cosmetic.js →
/// adblock::start_early_endpoint) блокирующе ждёт ресурсы на document-start;
/// холодный расчёт `url_cosmetic_resources` по EasyList+uBO — 0,2–0,9 с, и без
/// разогрева код скриптлетов приходит после того, как инлайн-скрипты страницы
/// прочли свои глобалы (на YouTube — проходит SSAI-реклама). Событие стреляет
/// до сетевого запроса документа — расчёт идёт параллельно загрузке, к
/// document-start кэш тёплый; расчёт в фоновой нити (движок потокобезопасен,
/// обработчик — на UI-потоке). Стартовый URL вкладки разгоняем сразу: его
/// NavigationStarting может опередить установку обработчика.
#[cfg(windows)]
unsafe fn install_cosmetic_prewarm(core: &ICoreWebView2, app: &AppHandle, tab_id: &str) {
    use webview2_com::NavigationStartingEventHandler;
    use windows_core::PWSTR;

    fn prewarm_async(app: &AppHandle, url: String) {
        if !(url.starts_with("http://") || url.starts_with("https://")) {
            return;
        }
        let svc = app
            .state::<std::sync::Arc<adblock::AdblockService>>()
            .inner()
            .clone();
        std::thread::spawn(move || svc.prewarm(&url));
    }

    if let Some(start) = app.state::<tabs::TabManager>().url_of(tab_id) {
        prewarm_async(app, start);
    }

    let app_for_nav = app.clone();
    let res = core.add_NavigationStarting(
        &NavigationStartingEventHandler::create(Box::new(move |_sender, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut uri = PWSTR::null();
            args.Uri(&mut uri)?;
            prewarm_async(
                &app_for_nav,
                webview2_com::CoTaskMemPWSTR::from(uri).to_string(),
            );
            Ok(())
        })),
        std::ptr::null_mut(),
    );
    if let Err(e) = res {
        eprintln!("cosmetic-prewarm: NavigationStarting не установлен: {e}");
    }
}

/// HTML-fullscreen во вкладке (карточка duopulse-062): WebView2 сообщает
/// ContainsFullScreenElementChanged, TabManager::on_fullscreen уводит окно
/// в borderless-fullscreen и растягивает webview вкладки на всё окно —
/// развёрнутое видео занимает весь экран без рамок и полосы хрома.
/// (tauri-runtime-wry по этому же событию переключает fullscreen самого
/// окна, но webview вкладки остаётся под полосой хрома — геометрией
/// владеет TabManager.)
#[cfg(windows)]
unsafe fn install_fullscreen_watcher(core: &ICoreWebView2, app: &AppHandle, tab_id: &str) {
    use webview2_com::ContainsFullScreenElementChangedEventHandler;
    use windows_core::BOOL;

    let app = app.clone();
    let tab_id = tab_id.to_string();
    let res = core.add_ContainsFullScreenElementChanged(
        &ContainsFullScreenElementChangedEventHandler::create(Box::new(move |sender, _args| {
            let Some(sender) = sender else {
                return Ok(());
            };
            let mut contains = BOOL::default();
            if sender.ContainsFullScreenElement(&mut contains).is_err() {
                return Ok(());
            }
            app.state::<tabs::TabManager>()
                .on_fullscreen(&app, &tab_id, contains.as_bool());
            Ok(())
        })),
        std::ptr::null_mut(),
    );
    if let Err(e) = res {
        eprintln!("fullscreen: ContainsFullScreenElementChanged не установлен: {e}");
    }
}

/// Нешиндовс-фолбэк: без COM (сборка проекта — только Windows, см. Cargo.toml).
#[cfg(not(windows))]
pub(crate) unsafe fn install_content_handlers(
    _wv: tauri::webview::PlatformWebview,
    _app: &AppHandle,
    _tab_id: &str,
) {
}

fn main() {
    startup_mark("main");
    // Остаток данных инкогнито-среды прежних версий (до duopulse-324 —
    // отдельная папка во %TEMP%, карточка duopulse-096): могла остаться после
    // креша/убийства процесса; инкогнито (InPrivate) на диск больше не
    // пишет — чистим до создания любых webview.
    tabs::clean_incognito_data();
    // IPC-контракт bridge (задача 1.1): все команды/события — src/bridge.rs.
    // Менеджер вкладок (задача 1.2) — состояние Core для tabs.* и nav.*.
    // История и закладки (задача 1.4) — SQLite в профиле (docs/02 §8):
    // duopulse.db, запись визитов — из on_page_load вкладок (src/tabs/).
    // Блокировщик (задача 2.1) — src/adblock/: движок adblock-rs + списки;
    // нити обновления/слива счётчика стартуют в setup (нужен AppHandle).
    // Метрики (задача 2.5): профиль существовал до запуска → тёплый старт
    // (P-02), пустой → холодный (P-01); проверка ДО открытия хранилищ.
    let profile_dir = proxy::profile_dir();
    perf::set_cold(!profile_dir.join("duopulse.db").exists());
    // Миграции settings.json (задача 5.1): до открытия хранилищ и чтения
    // конфигов — все разделы видят актуальную схему.
    let migrated_from = settings::migrate(&profile_dir);
    if migrated_from < settings::SETTINGS_SCHEMA_VERSION {
        eprintln!(
            "[settings] settings.json мигрирован: v{migrated_from} → v{}",
            settings::SETTINGS_SCHEMA_VERSION
        );
    }
    let adblock_service = std::sync::Arc::new(adblock::AdblockService::new(&profile_dir));
    // Arc — хранилище у команд bridge и у воркера синка Aila (этап 5):
    // закладки синкаются тем же кругом, что и пароли.
    let history_store = std::sync::Arc::new(
        history::HistoryStore::open(&profile_dir)
            .expect("открыть/создать duopulse.db в профиле (docs/02 §8)"),
    );
    // Локальный менеджер паролей (этап 1 duopulse-106): passwords.db в профиле,
    // username/password — только AES-256-GCM, ключ в passwords.key под DPAPI.
    // Arc — хранилище у команд bridge и у воркера синка Aila (этап 4).
    let password_store = std::sync::Arc::new(
        passwords::PasswordStore::open(&profile_dir)
            .expect("открыть/создать passwords.db и ключ DPAPI в профиле"),
    );
    // Аккаунт Aila и синк паролей с закладками (этап 4 duopulse-110, этап 5
    // duopulse-111): восстановленный вход + воркер; восстановленная сессия
    // будит первый синк сама (старт — один из триггеров), без входа воркер
    // просто спит, локальная работа не зависит.
    let aila_account = std::sync::Arc::new(aila::AilaAccount::new(&profile_dir));
    let session_restored = aila_account.restore();
    aila_account.start_worker(
        std::sync::Arc::clone(&password_store),
        std::sync::Arc::clone(&history_store),
    );
    if session_restored {
        aila_account.schedule_sync();
    }
    let perf_store = perf::PerfStore::open(&profile_dir)
        .expect("открыть/создать таблицу perf_runs в duopulse.db (задача 2.5)");
    // Кэш переведённых дорожек (задача 4.2, docs/03 §7): та же duopulse.db,
    // таблица translated_tracks — повторный просмотр без сети (DoD 4.2).
    let translations_cache = std::sync::Arc::new(
        subtitles::cache::TranslationsCache::open(&profile_dir)
            .expect("открыть/создать таблицу translated_tracks в duopulse.db"),
    );
    // Очередь переводов в работе (задача 4.3): дедуп запросов по ключу и
    // офлайн-цикл автоповтора (watcher.rs, docs/01 §5.4).
    let translation_jobs = std::sync::Arc::new(translate::watcher::TranslationJobs::default());
    // Кэш ASR-дорожек (карточка duopulse-060): та же duopulse.db, таблица
    // asr_tracks — повторный просмотр видео без скачивания аудио; поколения
    // задач ASR — отмена конвейера при новом запросе/уходе с видео.
    let asr_cache = asr::cache::AsrCache::open(&profile_dir)
        .expect("открыть/создать таблицу asr_tracks в duopulse.db");
    let asr_jobs = std::sync::Arc::new(asr::pipeline::AsrJobs::default());
    // Split-правила и vpn-режим (задача 6.3, docs/02 §6.2): vpn/split-rules.json,
    // общий стор IPC ↔ роутер — правки действуют на новые соединения сразу.
    let rules_store = vpn::rules::RuleStore::load(&profile_dir);
    // Локальный SOCKS5-роутер (задача 6.1, docs/02 §6.1): WebView2 постоянно
    // направлен на 127.0.0.1:<port>, режим (direct/upstream/split) переключается
    // на лету — перезапуск для смены прокси больше не нужен. Не поднялся —
    // деградация к поведению инкремента A (аргументы по конфигу напрямую).
    let router = match vpn::router::Router::start() {
        Ok(router) => {
            router.apply_config(&proxy::load_config(&profile_dir), &profile_dir);
            Some(router)
        }
        Err(e) => {
            eprintln!(
                "[vpn] SOCKS5-роутер не поднялся: {e} — трафик по старой схеме, прокси без роутера"
            );
            None
        }
    };
    let router_port = router.as_ref().map(vpn::router::Router::port);
    startup_mark("stores-open");
    let adblock_for_setup = std::sync::Arc::clone(&adblock_service);
    let builder = bridge::register(tauri::Builder::default())
        .on_menu_event(|app, event| {
            // Меню app-окна (duopulse-255): «app:<id>:<act>» обрабатывается
            // в Core напрямую (зум/ссылка/пароли/удаление), остальное —
            // маршруты хрома в UI-webview
            if !webapps::menu::handle_app_action(app, &event.id.0) {
                chrome_menu::emit_action(app, &event.id.0);
            }
        });
    // Одиночный экземпляр (карточка duopulse-119): файл (PDF, с duopulse-176 —
    // видео), открытый из проводника при живом DuoPulse, не должен поднимать
    // второй процесс
    // (профиль/SQLite/session.json не переживают двух владельцев) —
    // второй старт форвардит argv первому и гаснет. Регистрируется
    // ПЕРВЫМ плагином (требование документации Tauri).
    // e2e-стенды запускают debug-exe при живом установленном DuoPulse:
    // мьютекс идентификатора держит пользовательский процесс, и экземпляр
    // стенда молча гаснет (exit 0 ещё до окна). Стенды всегда в изолированном
    // APPDATA — двух владельцев профиля нет, для них single-instance
    // выключаем отравленным env (duopulse-163).
    let builder =
        if std::env::var("DUOPULSE_E2E_NO_SINGLE_INSTANCE").ok().as_deref() == Some("1") {
            builder
        } else {
            builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
                // Ярлык установленного приложения при живом браузере (этап 2
                // duopulse-249): окно приложения открывает ЖИВОЙ экземпляр
                // (второй процесс только форвардит argv и гаснет). Свой разбор
                // аргументов — shell_arg_url ниже смотрит только файлы
                // ассоциаций (PDF/видео) и флаги пропускает.
                if let Some(id) = webapps::window::app_arg(argv.iter().cloned()) {
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Err(e) = app
                            .state::<webapps::window::AppWindows>()
                            .open(&app, &id)
                        {
                            // деграда — как у «просто поднять окно живого
                            // экземпляра» (ярлык устарел: приложения нет)
                            eprintln!("[webapps] окно приложения из второго экземпляра: {e}");
                            if let Some(w) = app.get_window("main") {
                                activate_main_window(&w);
                            } else {
                                // браузера в этом экземпляре нет (сессия
                                // только app-окон) — поднимаем (duopulse-255)
                                let _ = ensure_main_window(&app, None);
                            }
                        }
                    });
                    return;
                }
                let file_url = shell_arg_url(&argv, &cwd);
                match app.get_window("main") {
                    // Живое окно: файл — вкладкой (создание webview — блокирующий
                    // round-trip, нельзя на потоке цикла — как tabs.open), окно —
                    // к пользователю (duopulse-333: свернутое разворачивается)
                    Some(w) => {
                        if let Some(url) = file_url {
                            let app = app.clone();
                            tauri::async_runtime::spawn(async move {
                                let manager = app.state::<tabs::TabManager>();
                                if let Err(e) =
                                    manager.open(&app, Some(url.to_string()), None, false)
                                {
                                    eprintln!("[shell-open] открыть из второго экземпляра: {e}");
                                }
                            });
                        }
                        activate_main_window(&w);
                    }
                    // Без файла — просто поднять окно живого экземпляра; main
                    // закрыт (сессия только app-окон) — поднимаем браузер, файл
                    // — его первой вкладкой (duopulse-255: раньше окно «main»
                    // просто не находилось и второй запуск молча ничего не
                    // делал; файл открывался в закрытое окно и терялся)
                    None => {
                        let _ = ensure_main_window(&app, file_url.map(|u| u.to_string()));
                    }
                }
            }))
        };
    builder
        .plugin(tauri_plugin_dialog::init())
        // Автообновление (задача 5.2): конфиг plugins.updater (pubkey/фид) и
        // состояние UpdaterExt::updater_builder — драйвится из src/updater.rs.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(tabs::TabManager::new())
        .manage(history_store)
        .manage(password_store)
        .manage(std::sync::Arc::clone(&aila_account))
        .manage(passwords::PasswordPrompts::default())
        .manage(perf_store)
        .manage(adblock_service)
        .manage(subtitles::service::SubtitlesService::new())
        .manage(translations_cache)
        .manage(translation_jobs)
        .manage(asr_cache)
        .manage(asr_jobs)
        .manage(updater::UpdaterService::new())
        .manage(download::DownloadService::default())
        .manage(download::filedl::FileDownloadService::default())
        .manage(router)
        // Установка сайтов как приложения (этап 1 duopulse-243): стор web_apps
        // (duopulse.db) и кэш меты по вкладке (probe → WebMessage «webapp-meta»).
        .manage(std::sync::Arc::new(
            webapps::WebAppsStore::open(&profile_dir)
                .expect("открыть/создать таблицу web_apps в duopulse.db"),
        ))
        .manage(webapps::MetaCache::default())
        // Состояние приложений по id (duopulse-255): зум/геометрия окон —
        // профиль/webapps/windows.json, переживают перезапуск.
        .manage(webapps::appstate::AppStateStore::open(&profile_dir))
        // Открытые окна приложений (этап 2 duopulse-249): (id, label) — фокус
        // повторного ярлыка, маршрут on_title, вычеркивание по Destroyed.
        .manage(webapps::window::AppWindows::default())
        .manage(rules_store)
        .setup(move |app| {
            startup_mark("setup");
            // duopulse-258: ручка приложения аккаунту Aila — воркер синка
            // эмитит history:changed, когда слияние меняет закладки
            if let Some(account) = app.try_state::<std::sync::Arc<aila::AilaAccount>>() {
                account.set_app(app.handle().clone());
            }
            // Фон блокировщика: обновление списков (кэш → движок → сеть) и
            // батчинг счётчика adblock:blocked_count (задача 2.1).
            adblock_for_setup.start(app.handle());
            // Ранний синхронный канал косметики (карточка duopulse-044):
            // до создания вкладок — порт вшивается в init-скрипт косметики.
            if let Some(port) = adblock_for_setup.start_early_endpoint() {
                let _ = EARLY_COSMETIC_PORT.set(port);
            }
            // Спящий режим вкладок (задача 2.3): нить авто-усыпления
            // долгих простоев (DUOPULSE_SLEEP_AFTER_SECS=0 — выключена).
            tabs::start_sleeper(app.handle().clone());
            // Прогрев топ-сайтов (задача 2.4, docs/04 §1.4): preconnect/
            // dns-prefetch частых хостов истории при простое UI.
            prefetch::start(app.handle().clone());
            // Аргументы WebView2 задаются только на старте (docs/02 §6.1).
            // С роутером (задача 6.1) — ПОСТОЯННО socks5://127.0.0.1:<port>,
            // от режима не зависят; фолбэк без роутера — поведение инкремента
            // A (внешний прокси напрямую / без прокси). Фиксируем для всех
            // будущих вкладок (STARTUP_PROXY_ARGS).
            let mut proxy_args = match router_port {
                Some(port) => proxy::router_browser_args(port),
                None => proxy::browser_args(Some(&proxy::load_config(&proxy::profile_dir()))),
            };
            // CDP e2e-стендов (задача 6.6): WebView2 Runtime ≥150 игнорирует
            // WEBVIEW2_*-переменные окружения в elevated-процессах (шаги
            // GitHub Actions — администратор; WebView2Feedback #5645), поэтому
            // порт прокидываем аргументом через API — его elevated не режет.
            if let Some(port) = std::env::var("DUOPULSE_CDP_PORT")
                .ok()
                .and_then(|v| v.trim().parse::<u16>().ok())
                .filter(|p| *p > 0)
            {
                proxy_args.push_str(&format!(" --remote-debugging-port={port}"));
            }
            // duopulse-190: сетевой уровень OOPIF решён НЕ браузер-флагом, а
            // перегрузкой AddWebResourceRequestedFilterWithRequestSourceKinds
            // (install_request_blocker; детали и A/B-замеры —
            // e2e/adblock/OOPIF-NETWORK-SPIKE.md).
            STARTUP_PROXY_ARGS
                .set(proxy_args.clone())
                .expect("STARTUP_PROXY_ARGS инициализируется один раз");

            // Туннель WireGuard (задача 6.2): активный профиль wg-profiles.json
            // поднимается на старте в сохранённом vpn-режиме (задача 6.3:
            // global — весь трафик в туннель, split — только правила «tunnel»,
            // off — не поднимается; события vpn:state_changed — из
            // bridge::apply_wg_saved).
            bridge::apply_wg_saved(app.handle());

            // События маршрутных решений (задача 6.5, vpn:route_changed):
            // роутер сообщает первый маршрут домена и его смену — панель VPN
            // видит, как split-правила ложатся на живые соединения.
            if let Some(router) = app.try_state::<Option<vpn::router::Router>>() {
                if let Some(router) = router.inner().as_ref() {
                    let app_for_events = app.handle().clone();
                    router.set_event_sink(std::sync::Arc::new(move |domain, route| {
                        let _ = bridge::emit::<bridge::VpnRouteChangedEvent>(
                            &app_for_events,
                            &bridge::VpnRouteChanged {
                                domain: domain.to_string(),
                                route: route.to_string(),
                            },
                        );
                    }));
                }
            }

            // Холодный старт по ярлыку установленного приложения (этап 2,
            // карточка duopulse-249): --duopulse-app=<id> поднимает ТОЛЬКО
            // окно приложения — main-окно и первая вкладка TabManager не
            // создаются (как Chrome: ярлык app-режима не открывает браузер).
            // id нет в сторе (приложение снесено, ярлык остался) — внятная
            // деграда: обычный старт браузера, причина — в журнал.
            let app_arg_id = webapps::window::app_arg(std::env::args());
            if let Some(id) = &app_arg_id {
                match app
                    .state::<std::sync::Arc<webapps::WebAppsStore>>()
                    .get(id)
                {
                    Ok(Some(_)) => {
                        // Окно приложения создаёт фоновый поток после прогрева
                        // цикла событий: создание webview в setup — гонка с
                        // дедлоком (см. tabs::init / spawn_restore_materialize).
                        let app_for_window = app.handle().clone();
                        let id = id.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(std::time::Duration::from_millis(250));
                            if let Err(e) = app_for_window
                                .state::<webapps::window::AppWindows>()
                                .open(&app_for_window, &id)
                            {
                                eprintln!("[webapps] окно приложения не открылось: {e}");
                            }
                        });
                        return Ok(());
                    }
                    Ok(None) => {
                        eprintln!(
                            "[webapps] --duopulse-app={id}: приложения нет в сторе — стартую браузер"
                        );
                    }
                    Err(e) => {
                        eprintln!(
                            "[webapps] --duopulse-app={id}: стор недоступен ({e}) — стартую браузер"
                        );
                    }
                }
            }

            ensure_main_window(&app.handle(), start_file_arg().map(|u| u.to_string()))?;
            startup_mark("window-built");
            // Первая вкладка и события ресайза main — в ensure_main_window
            // (общий конструктор со вторым поднятием окна, duopulse-255).
            startup_mark("tab-init");

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("ошибка сборки DuoPulse")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit = event {
                // Локальный whisper-server ASR (карточка duopulse-060): гасим
                // дочерний процесс, чтобы не остался висеть после выхода.
                asr::server::global().shutdown();
                // Сохранение сессии при выходе (задача 1.6): при закрытии окна
                // (ExitRequested) и на финальном Exit (в т.ч. после app.restart).
                // Запись идемпотентна — менеджер вкладок в момент выхода ещё жив,
                // состояние списка не меняется между событиями.
                app.state::<tabs::TabManager>().persist_session();
                // Геометрия главного окна (duopulse-271, п.4): закрытие не
                // крестиком (app.exit/restart) — страховочная запись; main,
                // закрытый крестиком, уже записал геометрию в CloseRequested,
                // здесь запись идемпотентно повторяет её (или тихо skip).
                if let Some(main) = app.get_webview_window("main") {
                    save_main_geometry(&main);
                }
                // Приватность (задача 5.1): очищать историю при выходе —
                // настройка privacy.clearHistoryOnExit; вся история (диапазон
                // до «будущего»), закладки не трогаются (как на странице
                // управления). app.restart тоже проходит здесь — после
                // перезапуска для применения прокси история будет чиста.
                if settings::load_privacy(&proxy::profile_dir()).clear_history_on_exit {
                    let far = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_millis() as i64 + 86_400_000)
                        .unwrap_or(i64::MAX / 4);
                    if let Err(e) = app.state::<history::HistoryStore>().delete_range(0, far) {
                        eprintln!("[settings] очистка истории при выходе: {e}");
                    }
                }
                // Инкогнито (duopulse-324): профиль InPrivate живёт в памяти —
                // с выходом приложения данных не остаётся, чистить нечего.
            }
            if let tauri::RunEvent::Ready = event {
                startup_mark("ready");
                // Метрики старта (задача 2.5): итог main → Ready уходит на
                // страницу «Диагностика» (событие perf:startup_ms + срез
                // perf.snapshot); фазы — в [startup]-логе stderr.
                perf::emit_startup(app);
                // Автопроверка обновлений (задача 5.2): тихая, отложена на
                // 20 с — не мешает метрикам старта; найденное обновление
                // ждёт решения на странице «Настройки» (установка — руками).
                // Отказы (фид ещё не поднят) — только журнал.
                let updater_app = app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(20));
                    let service = updater_app.state::<updater::UpdaterService>();
                    tauri::async_runtime::block_on(updater::auto_check_if_enabled(
                        &updater_app,
                        &service,
                    ));
                });
                // Восстановление сессии (задача 1.6): webview активной вкладки
                // создаётся только когда цикл событий гарантированно качает
                // сообщения (в setup и первые его мгновения — гонка с дедлоком
                // создания webview, см. tabs::init). Задача 2.4: свежий старт
                // идёт тем же путём — первая вкладка тоже ленивая.
                app.state::<tabs::TabManager>()
                    .spawn_restore_materialize(app);
            }
        });
}

/// Момент сборки из build.rs (DUOPULSE_BUILD_UNIX); 0 — момент неизвестен
/// (ранний кэш без скрипта). Отдельно от window_title для лёгких тестов.
fn build_unix_stamp() -> u64 {
    env!("DUOPULSE_BUILD_UNIX").parse::<u64>().unwrap_or(0)
}

/// Изображения (duopulse-286): рендерит сам WebView2 из file:// — как
/// PDF/видео. В отличие от них НЕ попадают в fileAssociations tauri.conf:
/// NSIS-шаблон Tauri каждой ассоциацией ЗАБИРАЕТ дефолт расширения
/// (APP_ASSOCIATE пишет ProgId значением «(По умолчанию)» .ext — так DuoPulse
/// стал просмотрщиком PDF), для jpg/png это silently уводило бы двойной клик
/// от «Фотографий». Список «Открыть с помощью» пишет хук установщика
/// src-tauri/windows/hooks.nsh (те же расширения — сверяет тест
/// image_extensions_match_installer_hook). tif/heic движок не декодирует —
/// в ассоциации не даём.
const SHELL_IMAGE_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "jfif", "png", "gif", "webp", "bmp", "svg", "avif", "ico",
];

/// Расширения ассоциированных файлов (duopulse-119 — PDF; duopulse-176 —
/// видео, играющее встроенным плеером WebView2: mp4/m4v/mkv/webm; avi
/// движок не открывает — в ассоциации не даём). Изображения — отдельным
/// списком SHELL_IMAGE_EXTENSIONS (duopulse-286), таблицы Excel —
/// SHELL_SHEET_EXTENSIONS (duopulse-359).
const SHELL_OPEN_EXTENSIONS: &[&str] = &["pdf", "mp4", "m4v", "mkv", "webm", "docx", "doc"];

/// Таблицы Excel (duopulse-359): .xls/.xlsx открываются страницей-просмотрщиком
/// duopulse://docs (таблица по СОДЕРЖИМОМУ zip: «Звірка *.xls» с xlsx-начинкой
/// — обычный случай экспортёров). В «Открыть с помощью» попадают NSIS-хуком
/// (hooks.nsh, макрос DP_SHEET_OPENWITH) — дефолт расширений у Excel не
/// отбираем (тот же приём, что у изображений duopulse-286); список — источник
/// правды для теста sheet_extensions_match_installer_hook.
const SHELL_SHEET_EXTENSIONS: &[&str] = &["xls", "xlsx"];

/// NSIS-хук установщика — источник правды для списка «Открыть с помощью»:
/// тест сверяет, что каждое расширение SHELL_IMAGE_EXTENSIONS зарегистрировано
/// хуком.
#[cfg(test)]
const INSTALLER_HOOKS_NSH: &str = include_str!("../windows/hooks.nsh");

/// Расширение — из ассоциаций (общий список + изображения + таблицы), без
/// учёта регистра.
fn is_shell_open_ext(ext: &std::ffi::OsStr) -> bool {
    SHELL_OPEN_EXTENSIONS
        .iter()
        .chain(SHELL_IMAGE_EXTENSIONS)
        .chain(SHELL_SHEET_EXTENSIONS)
        .any(|x| ext.eq_ignore_ascii_case(x))
}

/// Ассоциации файлов (карточка duopulse-119 — PDF, duopulse-176 — видео):
/// вытащить из argv путь к ассоциированному файлу — так Windows shell
/// запускает «Открыть с помощью → DuoPulse» и двойной клик
/// (duopulse.exe "C:\Docs\file.pdf", duopulse.exe "D:\Фильмы\фильм.mkv").
/// Флаги и прочие аргументы (в т.ч. флаги dev-стенда) игнорируются;
/// расширение — без учёта регистра.
fn shell_arg_candidate<I: IntoIterator<Item = String>>(args: I) -> Option<std::path::PathBuf> {
    args.into_iter()
        .skip(1)
        .map(std::path::PathBuf::from)
        .find(|p| {
            !p.starts_with("-")
                && p.extension().is_some_and(is_shell_open_ext)
        })
}

/// Кандидат из argv → адрес вкладки существующего файла (относительный путь
/// достраивается от cwd — argv второго экземпляра приходит с cwd плагина).
/// PDF/видео — file://-URL (WebView2 рендерит сам); документы Word
/// (.docx/.doc, duopulse-264) и таблицы Excel (.xls/.xlsx, duopulse-359) —
/// внутренняя страница-просмотрщик duopulse://docs?src=…: WebView2 docx не
/// показывает, байты отдаёт Core кусками (docs.read_chunk), рендерит
/// docx-preview или таблицу (содержимое решает); .doc/.xls страница честно
/// отклоняет подсказкой «старый формат» (ассоциации у Word/Excel не отбираем,
/// сюда файлы попадают ручным «Открыть с помощью» или хуком установщика).
fn shell_arg_url(args: &[String], cwd: &str) -> Option<tauri::Url> {
    let mut path = shell_arg_candidate(args.iter().cloned())?;
    if path.is_relative() && !cwd.is_empty() {
        path = std::path::Path::new(cwd).join(path);
    }
    if !path.is_file() {
        return None;
    }
    let canon = path.canonicalize().ok()?;
    if let Some(url) = crate::docs::docs_url(&canon.to_string_lossy()) {
        return tauri::Url::parse(&url).ok();
    }
    tauri::Url::from_file_path(canon).ok()
}

/// Заголовок главного окна: «DuoPulse 0.1.6 · 07.11.2026 14:32» — версия
/// + локальные дата/время сборки (карточка duopulse-078; до этого версия
/// дублировалась бейджем в навбаре от CARGO_PKG_VERSION и отставала на
/// релиз, если Cargo.toml забыли поднять). Без момента сборки — только
/// версия.
fn window_title(version: &str, build_unix: u64) -> String {
    // 0 — момент неизвестен (build.rs не сработал/раный кэш): без штампа
    let stamp = (build_unix > 0)
        .then(|| chrono::DateTime::from_timestamp(build_unix as i64, 0))
        .flatten()
        .map(|dt| {
            dt.with_timezone(&chrono::Local)
                .format("%d.%m.%Y %H:%M")
                .to_string()
        });
    match stamp {
        Some(s) => format!("DuoPulse {version} · {s}"),
        None => format!("DuoPulse {version}"),
    }
}

#[cfg(test)]
mod tests {
    use super::{
        build_unix_stamp, cd_filename, chrome_identity_from_ua, chrome_identity_metadata,
        shell_arg_candidate, shell_arg_url, window_title, INSTALLER_HOOKS_NSH,
        SHELL_SHEET_EXTENSIONS,
    };
    use chrono::TimeZone;

    #[test]
    fn shell_arg_candidate_filters_flags_and_other_exts() {
        let args = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        // флаги стендов/путей без ассоциации пропускаются, регистр не важен
        assert_eq!(
            shell_arg_candidate(args(&["duopulse.exe", "--DUOPULSE_SLEEP_AFTER_SECS=0"])),
            None
        );
        assert_eq!(
            shell_arg_candidate(args(&[
                "duopulse.exe",
                "C:\\Docs\\readme.md",
                "D:/Docs/report.PDF"
            ]))
            .map(|p| p.to_string_lossy().into_owned()),
            Some("D:/Docs/report.PDF".into())
        );
        // видео из ассоциаций duopulse-176; avi движок не играет — мимо
        assert_eq!(
            shell_arg_candidate(args(&[
                "duopulse.exe",
                "D:\\Фильмы\\клип.mkv",
                "E:\\old.avi"
            ]))
            .map(|p| p.to_string_lossy().into_owned()),
            Some("D:\\Фильмы\\клип.mkv".into())
        );
        // изображения из ассоциаций duopulse-286 (регистр не важен);
        // tif движок не декодирует — мимо
        assert_eq!(
            shell_arg_candidate(args(&[
                "duopulse.exe",
                "C:\\Users\\Артём\\Pictures\\отпуск.JPG",
                "D:\\scan.tiff"
            ]))
            .map(|p| p.to_string_lossy().into_owned()),
            Some("C:\\Users\\Артём\\Pictures\\отпуск.JPG".into())
        );
    }

    #[test]
    fn shell_arg_candidate_image_extensions() {
        let args = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        for ext in super::SHELL_IMAGE_EXTENSIONS {
            let upper = format!("photo.{ext}").to_uppercase();
            let got = shell_arg_candidate(args(&["duopulse.exe", "--flag=1", &upper]))
                .map(|p| p.to_string_lossy().into_owned());
            assert_eq!(got.as_deref(), Some(upper.as_str()), "{ext}");
        }
        // не-изображения: Chromium их не декодирует — ассоциацию не даём
        for ext in ["tif", "tiff", "heic", "heif", "psd", "raw"] {
            let name = format!("photo.{ext}");
            assert_eq!(
                shell_arg_candidate(args(&["duopulse.exe", &name])),
                None,
                "{ext}"
            );
        }
    }

    /// Список «Открыть с помощью» в NSIS-хукe (windows/hooks.nsh) и список
    /// argv (SHELL_IMAGE_EXTENSIONS) — одни и те же расширения: расхождение
    /// = shell предлагает DuoPulse для файла, который тот не откроет
    /// (или наоборот), duopulse-286.
    #[test]
    fn image_extensions_match_installer_hook() {
        let registered: std::collections::BTreeSet<String> = INSTALLER_HOOKS_NSH
            .lines()
            .filter_map(|l| l.trim().strip_prefix("!insertmacro DP_IMAGE_OPENWITH "))
            .map(|rest| rest.trim_matches('"').to_ascii_lowercase())
            .collect();
        let expected: std::collections::BTreeSet<String> =
            super::SHELL_IMAGE_EXTENSIONS.iter().map(|e| e.to_string()).collect();
        assert_eq!(registered, expected);
        // дефолт расширений хук не забирает (в этом смысл хука вместо
        // fileAssociations): записи в раздел расширения — только свои
        // значения в OpenWithProgids, значение «(По умолчанию)» .ext и чужие
        // ключи не трогаются, сам раздел не удаляется
        for line in INSTALLER_HOOKS_NSH.lines() {
            let l = line.trim();
            if l.starts_with("WriteReg") && l.contains("\"Software\\Classes\\.") {
                assert!(l.contains("\\OpenWithProgids\" "), "запись вне OpenWithProgids: {l}");
            }
            if l.starts_with("DeleteReg") && l.contains("\"Software\\Classes\\.") {
                assert!(l.starts_with("DeleteRegValue") && l.contains("\\OpenWithProgids\" "),
                    "удаление вне своего значения OpenWithProgids: {l}");
            }
        }
    }

    /// Таблицы Excel (duopulse-359): список argv (SHELL_SHEET_EXTENSIONS) и
    /// список NSIS-хука (hooks.nsh, DP_SHEET_OPENWITH) — одни и те же
    /// расширения, см. image_extensions_match_installer_hook.
    #[test]
    fn sheet_extensions_match_installer_hook() {
        let registered: std::collections::BTreeSet<String> = INSTALLER_HOOKS_NSH
            .lines()
            .filter_map(|l| l.trim().strip_prefix("!insertmacro DP_SHEET_OPENWITH "))
            .map(|rest| rest.trim_matches('"').to_ascii_lowercase())
            .collect();
        let expected: std::collections::BTreeSet<String> =
            SHELL_SHEET_EXTENSIONS.iter().map(|e| e.to_string()).collect();
        assert_eq!(registered, expected);
    }

    #[test]
    fn shell_arg_url_only_existing_file() {
        let dir = std::env::temp_dir().join("duopulse-pdf-arg-test");
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("документ.pdf"); // кириллица/пробелы — как из shell
        std::fs::write(&file, b"%PDF-1.4").unwrap();
        let argv = vec!["duopulse.exe".to_string(), file.to_string_lossy().into_owned()];
        let url = shell_arg_url(&argv, "").expect("существующий .pdf — URL");
        assert_eq!(url.scheme(), "file");
        assert!(url
            .to_string()
            .to_lowercase()
            .contains("%d0%b4%d0%be%d0%ba%d1%83%d0%bc%d0%b5%d0%bd%d1%82.pdf"));
        // несуществующий файл — None (второй экземпляр с мусорным argv)
        let gone = vec![
            "duopulse.exe".to_string(),
            dir.join("нет такого.pdf").to_string_lossy().into_owned(),
        ];
        assert!(shell_arg_url(&gone, "").is_none());
        // видео из argv — тот же путь (duopulse-176)
        let clip = dir.join("фильм.MKV");
        std::fs::write(&clip, b"0").unwrap();
        let argv = vec!["duopulse.exe".to_string(), clip.to_string_lossy().into_owned()];
        let url = shell_arg_url(&argv, "").expect("существующий .mkv — URL");
        assert_eq!(url.scheme(), "file");
        // документы Word — внутренняя страница-просмотрщик (duopulse-264),
        // не file:// (WebView2 docx не рендерит); .doc адресуется туда же —
        // страница покажет подсказку о старом формате; таблицы Excel — туда
        // же (duopulse-359, «Звірка *.xls» с xlsx-начинкой — таблицей)
        for name in ["заява.docx", "old.doc", "Upper.DOCX", "Звірка 2026_12_29.xls", "книга.XLSX"] {
            let doc = dir.join(name);
            std::fs::write(&doc, b"PK").unwrap();
            let argv = vec!["duopulse.exe".to_string(), doc.to_string_lossy().into_owned()];
            let url = shell_arg_url(&argv, "")
                .unwrap_or_else(|| panic!("существующий {name} — URL"));
            assert_eq!(url.scheme(), "duopulse", "{name}");
            assert_eq!(url.host_str(), Some("docs"), "{name}");
            assert!(url.query().unwrap_or_default().contains("src="), "{name}");
            let _ = std::fs::remove_file(&doc);
        }
        // изображения (duopulse-286) — file://-URL вкладкой: рендерит сам
        // WebView2 (как PDF/видео), внутренняя страница не нужна
        for name in ["shot.PNG", "logo.svg", "icon.ico"] {
            let img = dir.join(name);
            std::fs::write(&img, b"\x89PNG").unwrap();
            let argv = vec!["duopulse.exe".to_string(), img.to_string_lossy().into_owned()];
            let url = shell_arg_url(&argv, "")
                .unwrap_or_else(|| panic!("существующий {name} — URL"));
            assert_eq!(url.scheme(), "file", "{name}");
            assert!(url.to_string().ends_with(name), "{url}");
            let _ = std::fs::remove_file(&img);
        }
        // кириллица/пробелы в имени — как из shell
        let img = dir.join("фото кота.JPG");
        std::fs::write(&img, b"\xFF\xD8\xFF").unwrap();
        let argv = vec!["duopulse.exe".to_string(), img.to_string_lossy().into_owned()];
        let url = shell_arg_url(&argv, "").expect("существующий .JPG — URL");
        assert_eq!(url.scheme(), "file");
        assert!(url.to_string().contains("%20"), "{url}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn title_with_build_stamp() {
        // Дата/время зависят от зоны — проверяем форму, а не точные цифры.
        assert_eq!(
            window_title("0.1.6", 1_762_300_000),
            format!(
                "DuoPulse 0.1.6 · {}",
                chrono::Local
                    .timestamp_opt(1_762_300_000, 0)
                    .unwrap()
                    .format("%d.%m.%Y %H:%M")
            )
        );
    }

    #[test]
    fn title_without_build_stamp() {
        assert_eq!(window_title("0.1.6", 0), "DuoPulse 0.1.6");
    }

    #[test]
    fn build_stamp_parses_env() {
        // build.rs всегда кладёт число — парсинг не должен молча давать 0
        assert!(build_unix_stamp() > 0);
    }

    // duopulse-259: разбор UA для Chrome-идентичности (чистка «Edg/<v>» +
    // версии для client hints — см. apply_chrome_identity)
    #[test]
    fn chrome_identity_strips_edge_token() {
        let (cleaned, major, full) = chrome_identity_from_ua(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
             (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0",
        )
        .expect("UA WebView2 разбирается");
        assert_eq!(
            cleaned,
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
             (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36"
        );
        assert_eq!(major, "158");
        assert_eq!(full, "158.0.0.0");
    }

    #[test]
    fn chrome_identity_plain_ua_unchanged() {
        // уже чистая Chrome-строка: cleaned == ua (вызывающий всё равно
        // применит override — client hints могли остаться WebView)
        let ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
                  (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
        let (cleaned, major, _) = chrome_identity_from_ua(ua).expect("Chrome/ есть");
        assert_eq!(cleaned, ua);
        assert_eq!(major, "131");
        // без маркера Chrome — подменять нечего
        assert!(chrome_identity_from_ua("curl/8.9.1").is_none());
    }

    // duopulse-325: константы JS-скрипта навигатора — те же бренды/GREASE, что
    // в метаданных Emulation (единственный источник — CHROME_IDENTITY_*)
    #[test]
    fn chrome_identity_js_constants() {
        let script = include_str!("../../content/chrome-identity.js");
        let (_, rest) = script
            .split_once("/* CHROME-IDENTITY-META */")
            .expect("мета-блок скрипта");
        let (meta, _) = rest
            .split_once("/* CHROME-IDENTITY-META-END */")
            .expect("конец мета-блока");
        let meta: serde_json::Value = serde_json::from_str(meta.trim()).expect("мета-блок — JSON");
        let md = chrome_identity_metadata("159", "159.0.0.0");
        let brand = |key: &str, i: usize| {
            md[key][i]["brand"]
                .as_str()
                .expect("brand")
                .to_string()
        };
        let version = |key: &str, i: usize| {
            md[key][i]["version"]
                .as_str()
                .expect("version")
                .to_string()
        };
        assert_eq!(
            meta["brands"],
            serde_json::json!([brand("brands", 0), brand("brands", 1)])
        );
        assert_eq!(
            meta["grease"],
            serde_json::json!([brand("brands", 2), version("brands", 2)])
        );
        assert_eq!(
            meta["greaseFull"],
            serde_json::json!(version("fullVersionList", 2))
        );
        // список брендов Emulation — ровно три: два бренда + GREASE
        assert_eq!(md["brands"].as_array().map(Vec::len), Some(3));
        assert_eq!(md["fullVersionList"].as_array().map(Vec::len), Some(3));
    }

    // duopulse-325: формат заголовков перезаписи подресурсов — как у sec-ch-ua
    // запроса документа
    #[cfg(windows)]
    #[test]
    fn chrome_identity_headers_format() {
        let md = chrome_identity_metadata("159", "159.0.0.0");
        let h = super::ChromeIdentityHeaders::from_metadata(&md);
        assert_eq!(
            h.sec_ch_ua,
            "\"Chromium\";v=\"159\", \"Google Chrome\";v=\"159\", \"Not.A/Brand\";v=\"24\""
        );
        assert_eq!(
            h.sec_ch_ua_full_version_list,
            "\"Chromium\";v=\"159.0.0.0\", \"Google Chrome\";v=\"159.0.0.0\", \"Not.A/Brand\";v=\"24.0.0.0\""
        );
    }

    // duopulse-287: имя из Content-Disposition — источник имени записи
    // filedl, поднятой лимбо-детектором (до движка имя не доходит)
    #[test]
    fn cd_filename_кавычки_и_rfc5987() {
        assert_eq!(
            cd_filename("attachment; filename=\"qpdf-12.4.3-mingw64.exe\""),
            Some("qpdf-12.4.3-mingw64.exe".into())
        );
        assert_eq!(cd_filename("attachment; filename=setup.exe; size=1"), Some("setup.exe".into()));
        assert_eq!(
            cd_filename("attachment; filename*=UTF-8''%D0%B0.exe"),
            Some("%D0%B0.exe".into())
        );
        assert_eq!(cd_filename("inline"), None);
        assert_eq!(cd_filename("attachment; filename=\"\""), None);
    }

    /// duopulse-339: брендовые подсказки самофетча иконок — та же строка, что
    /// у запросов вкладки (chrome_identity_metadata): один источник, без
    /// своего формата в favicon.rs.
    #[test]
    fn favicon_identity_shares_tab_source() {
        let md = chrome_identity_metadata("159", "159.0.0.0");
        let tab = super::ChromeIdentityHeaders::from_metadata(&md).sec_ch_ua;
        let h = crate::favicon::request_headers(
            crate::favicon::Kind::Document,
            None,
            "https://example.com/",
            &crate::favicon::Identity {
                ua: "Mozilla/5.0 Chrome/159.0.0.0".to_string(),
                sec_ch_ua: tab.clone(),
                accept_language: String::new(),
            },
        );
        assert_eq!(
            h.iter().find(|(k, _)| *k == "sec-ch-ua").map(|(_, v)| v.as_str()),
            Some(tab.as_str())
        );
        assert!(tab.contains("\"Google Chrome\";v=\"159\"") && !tab.contains("WebView2"));
    }
}

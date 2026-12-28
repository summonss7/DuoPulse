//! Менеджер вкладок Core (задача 1.2, docs/02 §3, docs/05 §1–2): жизненный
//! цикл WebView2-инстансов «одна вкладка = один дочерний webview» под полосой
//! хрома, порядок/активная вкладка/стек закрытых для восстановления.
//!
//! Спящий режим (задача 2.3, docs/04 §1.3) — модуль `sleep`: долгонеактивные
//! вкладки приостанавливаются (WebView2 TrySuspend, состояние сохраняется),
//! будятся при активации; вкладки с играющим звуком/видео не усыпляются
//! (состояние сообщает content/media-watch.js).
//!
//! Восстановление сессии (задача 1.6, docs/04 §1.3 «отложенная активация»):
//! список вкладок сохраняется в профиль при каждом изменении и при выходе
//! (session.json, `session`-модуль); на старте таб-бар восстанавливается весь,
//! но webview создаётся только для активной — остальные стоят в баре лениво
//! (`TabEntry::lazy`) и материализуются при первом обращении (activate/
//! navigate). DUOPULSE_START_URL (e2e-стенды) отключает сессию — старт
//! детерминирован.
//!
//! Взаимодействие UI — только через команды/события контракта bridge
//! (`tabs.{open, close, reopen, activate, list}`, событие `tabs:updated`);
//! хендлеры-обёртки — src/bridge.rs. URL/заголовок вкладки отслеживаются
//! событиями webview (on_page_load / on_document_title_changed) и хранятся
//! в менеджере — tabs.list читает их из состояния, не опрашивая webview.
//!
//! Внутренние страницы (задача 1.4): вкладка с url `duopulse://<имя>` грузит
//! UI-бандл (WebviewUrl::App) в webview с меткой `page-<имя>-N` — как
//! chrome://history в браузерах. Канонический адрес вкладки остаётся
//! `duopulse://<имя>`, пока webview живёт в app-origin (уход по внешнему
//! адресу — превращает вкладку в обычную). IPC доступен внутренним страницам
//! через capability `page-*` (src-tauri/capabilities/pages.json), контентные
//! вкладки (tab-*) его не имеют.
//!
//! Визиты истории (задача 1.4): on_page_load(Finished) внешних http/https
//! страниц пишет HistoryStore.visit; заголовок страницы (on_title)
//! подтягивает note_title.
//!
//! Инкогнито-вкладки (карточка duopulse-096): помечаются при создании
//! (tabs.open {incognito} / «Открыть копию в инкогнито» / ссылки из
//! инкогнито-вкладок). Webview создаётся в режиме InPrivate WebView2
//! (duopulse-324: IsInPrivateModeEnabled при создании контроллера — среда и
//! браузерный процесс те же, что у обычных вкладок, но профиль InPrivate
//! живёт в памяти): куки/кэш/хранилища сайтов не касаются общего профиля и
//! наоборот, все инкогнито-webview делят один профиль, данные удаляются
//! средой при закрытии последнего (вкладка или её popup). Визиты истории не
//! пишутся (и note_title), в session.json вкладка не попадает; закладки
//! разрешены (как в браузерах). Стартовая страница — duopulse://incognito
//! («Вы перешли в режим инкогнито»); уход по адресу превращает вкладку в
//! обычную контентную (режим назначен webview при создании и остаётся).

mod session;
mod sleep;

pub(crate) use sleep::start_sleeper;

use std::collections::VecDeque;
use std::sync::Mutex;

use tauri::{
    webview::{PageLoadEvent, WebviewBuilder},
    AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl, Window,
};

use crate::bridge::{emit, TabInfo, TabsListResult, TabsUpdated};
use crate::tabs::session::{Session, SessionTab};

/// Высота полосы хрома по умолчанию в логических пикселях: таб-бар + навбар.
/// Синхронизирована с #app (grid-template-rows) в src/style.css. Строка
/// закладок (карточка duopulse-143) добавляет высоту: UI сообщает фактическую
/// высоту #app командой tabs.set_chrome_height, Core кладёт webview вкладок
/// под ней (ChromeHeight в TabsState; до первого отчёта — эта константа).
pub(crate) const CHROME_HEIGHT: f64 = 84.0;

/// Глубина стека закрытых вкладок для tabs.reopen (Ctrl+Shift+T).
const CLOSED_STACK_CAP: usize = 25;

/// Папка данных инкогнито-среды прежних версий: до duopulse-324
/// инкогнито-вкладки жили в отдельной user data folder во %TEMP% (карточка
/// duopulse-096). Инкогнито больше ничего не пишет на диск (InPrivate) —
/// папка нужна только для чистки остатка прошлых запусков (куки/кэш
/// инкогнито-сессий старых версий) на старте, best effort.
pub(crate) fn incognito_data_dir() -> std::path::PathBuf {
    std::env::temp_dir().join("duopulse-incognito")
}

/// Удалить остаток данных инкогнито-среды прежних версий (нет папки — no-op;
/// ошибки занятых файлов молчаливы).
pub(crate) fn clean_incognito_data() {
    let _ = std::fs::remove_dir_all(incognito_data_dir());
}

/// Контроль изоляции инкогнито-webview (duopulse-324): созданный контроллер
/// обязан быть в InPrivate. Runtime без ControllerOptions2 (старее
/// 101.0.1210.39, апрель 2022; в продукцию не попадает — Evergreen) создал
/// бы webview обычным, и данные инкогнито молча ходили бы в общий профиль —
/// о такой потере изоляции нельзя молчать: строка в stderr. Вызывается на
/// главном потоке (with_webview) после установки обработчиков.
pub(crate) unsafe fn note_inprivate(
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    id: &str,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_13;
    use windows_core::Interface;

    let profile = controller
        .CoreWebView2()
        .ok()
        .and_then(|core| core.cast::<ICoreWebView2_13>().ok())
        .and_then(|core13| unsafe { core13.Profile().ok() });
    let in_private = profile.is_some_and(|profile| unsafe {
        let mut value = windows_core::BOOL::default();
        profile
            .IsInPrivateModeEnabled(&mut value)
            .map(|_| value.as_bool())
            .unwrap_or(false)
    });
        if !in_private {
            eprintln!(
                "tabs: инкогнито-webview {id} создан БЕЗ InPrivate (устаревший WebView2 Runtime) — изоляция от общего профиля не действует"
            );
        }
    }

/// Навигация контроллера WebView2 на адрес отложенного старта (duopulse-337):
/// core.Navigate ПОСЛЕ установленных обработчиков вкладки, на главном потоке
/// (замыкание with_webview) — первый запрос уходит с Chrome-идентичностью.
pub(crate) unsafe fn navigate_core(
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    url: &str,
) {
    use windows_core::HSTRING;

    let Ok(core) = controller.CoreWebView2() else {
        eprintln!("tabs: отложенный старт — CoreWebView2 недоступен, вкладка стоит на about:blank");
        return;
    };
    if let Err(e) = core.Navigate(&HSTRING::from(url)) {
        eprintln!("tabs: отложенный старт — навигация на «{url}»: {e}");
    }
}

/// Стартовая страница: первый таб и новые вкладки (кнопка «+», tabs.open без
/// url) — фирменная «Новая вкладка» (задача 1.5, гайд 06 §7). DUOPULSE_START_URL
/// переопределяет для e2e-стендов.
fn default_tab_url() -> String {
    std::env::var("DUOPULSE_START_URL").unwrap_or_else(|_| "duopulse://newtab".into())
}

/// Полный размер окна в логических пикселях (HTML-fullscreen, карточка 062).
fn window_logical_size(window: &Window<tauri::Wry>) -> LogicalSize<f64> {
    let scale = window.scale_factor().unwrap_or(1.0);
    window
        .inner_size()
        .unwrap_or_default()
        .to_logical::<f64>(scale)
}

/// Окно свёрнуто (duopulse-195): минимизация даёт клиентский размер 0×0 —
/// relayout в этом состоянии пропускается (см. relayout).
fn minimized_window(full: LogicalSize<f64>) -> bool {
    full.width <= 0.0 || full.height <= 0.0
}

/// Размер дочернего webview вкладки под полосой хрома (chrome_h — текущая
/// высота #app, карточка duopulse-143).
fn content_rect(
    window: &Window<tauri::Wry>,
    chrome_h: f64,
) -> (LogicalPosition<f64>, LogicalSize<f64>) {
    let full = window_logical_size(window);
    (
        LogicalPosition::new(0.0, chrome_h),
        LogicalSize::new(full.width, (full.height - chrome_h).max(0.0)),
    )
}

/// Состояние менеджера вкладок (регистрируется через app.manage).
pub struct TabManager {
    state: Mutex<TabsState>,
}

#[derive(Default)]
struct TabsState {
    /// Вкладки в порядке следования в таб-баре; label webview == id вкладки.
    tabs: Vec<TabEntry>,
    /// Индекс активной вкладки (None — все вкладки закрыты).
    active: Option<usize>,
    /// Счётчик id: tab-1, tab-2… Метки webview не переиспользуются.
    next_seq: u64,
    /// Стек закрытых для tabs.reopen: (url, позиция в баре на момент закрытия,
    /// инкогнито ли была — восстановление сохраняет приватность вкладки).
    closed: VecDeque<(String, usize, bool)>,
    /// Вкладка в HTML-fullscreen (карточка duopulse-062): видео развёрнуто
    /// на весь экран — webview этой вкладки растянут на всё окно (поверх
    /// полосы хрома), окно — borderless-fullscreen. None — обычный режим.
    fullscreen_tab: Option<String>,
    /// Фактическая высота полосы хрома из tabs.set_chrome_height (карточка
    /// duopulse-143): строка закладок добавляет высоту. 0.0 — UI ещё не
    /// сообщил, действует CHROME_HEIGHT.
    chrome_height: f64,
    /// init прошёл — сессию можно сохранять. Холодный старт по ярлыку
    /// приложения (этап 2 duopulse-249) поднимает ТОЛЬКО app-окно, TabManager
    /// не инициализируется: пустой менеджер на выходе не должен затирать
    /// session.json пользователя.
    session_ready: bool,
}

impl TabsState {
    /// Высота хрома для размещения вкладок: отчёт UI или константа по умолчанию.
    fn effective_chrome_height(&self) -> f64 {
        if self.chrome_height > 0.0 {
            self.chrome_height
        } else {
            CHROME_HEIGHT
        }
    }
}

struct TabEntry {
    id: String,
    url: String,
    title: Option<String>,
    /// Идёт загрузка документа (пульс-индикатор на вкладке, гайд 06 §3).
    loading: bool,
    /// Вкладке принадлежит живой документ: ContentLoading основной рамки
    /// пришёл — сервер начал отдавать страницу (duopulse-157). Хвостовая
    /// навигация может упасть (например, CONNECTION_RESET после начала
    /// отдачи YouTube-mix) уже поверх работающей страницы — браузерное
    /// поведение (и Chromium, и Firefox): текущий документ остаётся, страницу
    /// ошибки не подставляем. false — документ ещё не начинал грузиться
    /// (новая/ленивая вкладка): падение первой загрузки показывает
    /// duopulse://error.
    has_document: bool,
    /// Текущая навигация вкладки закоммичена — был её ContentLoading
    /// (on_page_load Started; ERR-страница Chromium — тоже документ).
    /// Сбрасывается на NavigationStarting основной рамки (note_nav_start).
    /// Сбой БЕЗ ContentLoading при живом документе (duopulse-157: сброс
    /// хвостовой навигации YouTube-mix) документ сохраняет — Chromium остаётся
    /// на работающей странице; сбой ПОСЛЕ ContentLoading — в webview уже
    /// ERR-страница Chromium или пустота «вход отменён», живого документа
    /// нет, строим duopulse://error (duopulse-344).
    nav_committed: bool,
    /// Внутренняя страница duopulse:// (см. модульный комментарий).
    internal: bool,
    /// Ленивая вкладка восстановленной сессии (задача 1.6): стоит в баре с
    /// сохранённым URL/заголовком, webview ещё не создан — появится при
    /// первом обращении (materialize).
    lazy: bool,
    /// Спит (задача 2.3): webview приостановлен WebView2 TrySuspend —
    /// рендер-процессы заморожены, состояние страницы сохранено; будится
    /// при активации.
    sleeping: bool,
    /// Играет звук/видео (content/media-watch.js, задача 2.3): исключение
    /// спящего режима.
    media_playing: bool,
    /// unix-ms последней активности (активация/открытие/стоп медиа) — отсчёт
    /// таймаута спящего режима (задача 2.3).
    last_active_ms: i64,
    /// Инкогнито-вкладка (карточка duopulse-096): изолированная среда
    /// WebView2, без визитов истории и в session.json не попадает.
    incognito: bool,
    /// Вкладка-попап: открыта NewWindowRequested (target=_blank, средняя
    /// кнопка, пункт меню «в новом окне» — карточка duopulse-088). Если её
    /// первичная навигация превращается в загрузку файла (кнопка «Скачать»
    /// письма, window.open на attachment), Chrome закрывает такое окно сам;
    /// DuoPulse оставал мёртвый about:blank (duopulse-284) — теперь попап
    /// без документа закрывается по старту загрузки (note_popup_download).
    popup: bool,
    /// Отложенный старт (duopulse-337): webview родился на about:blank, адрес
    /// записи — цель навигации, которая пойдёт ПОСЛЕ установки обработчиков
    /// Core (Chrome-идентичность первого запроса). Пока флаг стоит, родовой
    /// about:blank не трогает запись (адрес, документ, история); снимает
    /// первый настоящий документ (skip_birth_blank).
    start_pending: bool,
    /// Навигация вкладки обратилась в загрузку (duopulse-343): ответ
    /// документа — attachment или «бинарный» тип (сырой подписчик
    /// WebResourceResponseReceived в main.rs → note_download_response).
    /// WebView2 завершает такую навигацию как сбой CONNECTION_ABORTED — это
    /// не ошибка сайта: страница ошибки не строится, webview живёт до старта
    /// загрузки (DownloadStarting приходит позже, когда тело пошло;
    /// закрытый webview терял загрузку — она уходила путём WebView2 по
    /// умолчанию в системный «Загрузки» либо гибла). Снимают: следующий
    /// NavigationStarting (clear_download_nav) и старт загрузки.
    download_nav: bool,
}

impl TabEntry {
    fn info(&self, active: bool) -> TabInfo {
        TabInfo {
            id: self.id.clone(),
            url: self.url.clone(),
            title: self.title.clone(),
            active,
            loading: self.loading,
            sleeping: self.sleeping,
            incognito: self.incognito,
        }
    }

    /// Событие загрузки документа при отложенном старте (duopulse-337):
    /// true — документ родовой (about:blank webview до навигации на адрес
    /// записи), запись не трогаем: адрес вкладки остаётся целью (омнибокс,
    /// таб-бар, сессия, источник правил блокировщика), has_document — false
    /// (падение первой настоящей навигации всё ещё показывает страницу
    /// ошибки, попап без документа закрывается по старту загрузки). Первый
    /// настоящий документ снимает флаг; обычная навигация на about:blank
    /// записывается как прежде.
    fn skip_birth_blank(&mut self, url: &Url) -> bool {
        if !self.start_pending {
            return false;
        }
        if url.scheme() == "about" {
            return true;
        }
        self.start_pending = false;
        false
    }
}

impl Default for TabManager {
    fn default() -> Self {
        Self::new()
    }
}

impl TabManager {
    pub fn new() -> Self {
        Self {
            state: Mutex::new(TabsState::default()),
        }
    }
    /// Канонический URL вкладки по её id (метке webview): docs.context
    /// (duopulse-264) читает так duopulse://docs?src=… вкладки-просмотрщика.
    /// None — вкладка не найдена.
    pub fn tab_url(&self, id: &str) -> Option<String> {
        let st = self.state.lock().expect("tabs: лок не отравлен");
        st.tabs
            .iter()
            .find(|t| t.id == id)
            .map(|t| t.url.clone())
    }
    /// Снапшот списка вкладок для tabs.list / события tabs.updated.
    pub fn snapshot(&self) -> TabsListResult {
        let st = self.state.lock().expect("tabs: лок не отравлен");
        TabsListResult {
            tabs: st
                .tabs
                .iter()
                .enumerate()
                .map(|(i, t)| t.info(st.active == Some(i)))
                .collect(),
        }
    }

    /// Активный webview (цель nav.* из задачи 1.1: навигация активной вкладки).
    pub fn active_webview(&self, app: &AppHandle) -> Option<tauri::Webview<tauri::Wry>> {
        let id = {
            let st = self.state.lock().expect("tabs: лок не отравлен");
            st.active.map(|i| st.tabs[i].id.clone())?
        };
        app.get_webview(&id)
    }

    /// id активной вкладки (бар «Сохранить пароль?» предлагается только ей,
    /// этап 2 duopulse-108 — как бабл Chrome).
    pub fn active_id(&self) -> Option<String> {
        let st = self.state.lock().expect("tabs: лок не отравлен");
        st.active.map(|i| st.tabs[i].id.clone())
    }

    /// Текущий URL вкладки по id — для сетевого перехватчика (задача 2.1:
    /// запасной источник запроса движка adblock). Вызывается из COM-колбэка
    /// WebView2 — лок берётся с падением в None, паника туда невозможна.
    pub fn url_of(&self, id: &str) -> Option<String> {
        let st = self.state.lock().ok()?;
        st.tabs.iter().find(|t| t.id == id).map(|t| t.url.clone())
    }

    /// Живая вкладка хоста (duopulse-339): не инкогнито (хосты инкогнито в
    /// профиль не попадают), не ленивая и не спящая (документ есть и отвечает
    /// на ExecuteScript), адрес — того же ключа кэша фавиконов, что `host`
    /// (хост с портом — favicon::cache_key). None — сайт не открыт: самофетч
    /// Core ходит как прежде.
    pub fn live_tab_for_host(&self, host: &str) -> Option<(String, String)> {
        let st = self.state.lock().ok()?;
        st.tabs
            .iter()
            .find(|t| {
                !t.incognito
                    && !t.lazy
                    && !t.sleeping
                    && crate::favicon::cache_key(&t.url).as_deref() == Some(host)
            })
            .map(|t| (t.id.clone(), t.url.clone()))
    }

    /// Документ вкладки ещё грузится (duopulse-339: проба по требованию ждёт
    /// загрузки — у загрузки будет своя).
    pub fn is_loading(&self, id: &str) -> bool {
        self.state
            .lock()
            .map(|st| st.tabs.iter().any(|t| t.id == id && t.loading))
            .unwrap_or(false)
    }

    /// Инкогнито-вкладка ли (карточка duopulse-096) — наследование приватности
    /// ссылками «в новом окне» (NewWindowRequested из вкладки-источника).
    pub fn is_incognito(&self, id: &str) -> bool {
        self.state
            .lock()
            .expect("tabs: лок не отравлен")
            .tabs
            .iter()
            .find(|t| t.id == id)
            .is_some_and(|t| t.incognito)
    }

    /// Первая вкладка приложения (вызывается из setup окна): восстановление
    /// сессии из профиля (задача 1.6) либо стартовая страница. DUOPULSE_START_URL
    /// (e2e-стенды) сессию игнорирует — старт детерминирован.
    ///
    /// Оба пути ставят вкладки лениво (записи в баре без webview): материализация
    /// — задача по сигналу цикла событий (main.rs, RunEvent::Ready). Создание
    /// webview внутри setup — блокирующий round-trip на ещё не качающий цикл:
    /// задерживал старт цикла (и с ним первую отрисовку таб-бара) — задача 2.4
    /// перевела сюда и свежий старт (раньше первая вкладка создавалась в setup).
    pub fn init(
        &self,
        _app: &AppHandle,
        // стартовый URL поверх нового таба (карточка duopulse-119): PDF из
        // argv (двойной клик по файлу / «Открыть с помощью» — Windows)
        start_override: Option<String>,
    ) -> Result<(), String> {
        // С этого момента сессия валидна к сохранению (см. session_ready).
        self.state
            .lock()
            .expect("tabs: лок не отравлен")
            .session_ready = true;
        let restore = if std::env::var("DUOPULSE_START_URL").is_err() {
            session::load(&crate::proxy::profile_dir())
        } else {
            None
        };
        match (restore, start_override) {
            (Some(session), Some(url)) => {
                // файл при живой сессии: сессию восстановить, файл — активной
                // вкладкой сверху (как браузеры, запущенные с URL в argv)
                self.restore_entries(session);
                self.push_lazy_entry(url)?;
            }
            (Some(session), None) => self.restore_entries(session),
            (None, url) => self.spawn_lazy_first(url)?,
        }
        Ok(())
    }

    /// Первая вкладка свежего старта (сессии нет): ленивая запись со стартовым
    /// URL, webview создаёт spawn_restore_materialize по RunEvent::Ready —
    /// как у восстановленных вкладок (задача 2.4, docs/04 §1.3). url —
    /// переопределение старта (PDF из argv, карточка duopulse-119); None —
    /// стандартная «Новая вкладка».
    fn spawn_lazy_first(&self, url: Option<String>) -> Result<(), String> {
        let url = url.unwrap_or_else(default_tab_url);
        self.push_lazy_entry(url)
    }

    /// Ленивая запись вкладки в конец бара + активация (материализация —
    /// spawn_restore_materialize по Ready): стартовый PDF из argv при живой
    /// сессии (карточка duopulse-119) и первая вкладка свежего старта.
    fn push_lazy_entry(&self, url: String) -> Result<(), String> {
        let parsed =
            Url::parse(&url).map_err(|e| format!("некорректный стартовый URL «{url}»: {e}"))?;
        let name = internal_page_name(&parsed);
        let mut st = self.state.lock().expect("tabs: лок не отравлен");
        st.next_seq += 1;
        let seq = st.next_seq;
        let id = name.map_or_else(|| format!("tab-{seq}"), |n| format!("page-{n}-{seq}"));
        st.tabs.push(TabEntry {
            id,
            // канонический адрес: для внутренних страниц Url сериализует
            // «duopulse://history» как «duopulse://history/»
            url: parsed.to_string(),
            title: None,
            loading: false,
            has_document: false,
            nav_committed: false,
            internal: name.is_some(),
            lazy: true,
            sleeping: false,
            media_playing: false,
            last_active_ms: now_ms(),
            incognito: false,
            popup: false,
            start_pending: false,
            download_nav: false,
        });
        // push_lazy_entry вызывается и поверх восстановленной сессии —
        // активна всегда новая (последняя) запись
        st.active = Some(st.tabs.len() - 1);
        Ok(())
    }

    /// Материализовать активную вкладку восстановленной сессии фоновой
    /// задачей (RunEvent::Ready в main.rs + короткая пауза на прогрев цикла
    /// событий). Сессии нет/активная не ленивая — no-op.
    pub fn spawn_restore_materialize(&self, app: &AppHandle) {
        if !self.has_lazy_active() {
            return;
        }
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(250));
            let manager = app.state::<TabManager>();
            if let Err(e) = manager.materialize_active(&app) {
                eprintln!("session: материализация активной вкладки: {e}");
            }
        });
    }

    /// Мёртвые вкладки закрытого окна main (webview умерли вместе с окном,
    /// записи в списке остались — закрытие окна вкладки не вычеркивает):
    /// очистка перед повторным поднятием main (ensure_main_window,
    /// duopulse-255) — init восстановит сессию с диска (последняя мутация),
    /// restore поверх живого списка писал бы дубли. Пустой список — no-op
    /// (первый старт: чистить нечего).
    pub(crate) fn reset_closed(&self) {
        let mut st = self.state.lock().expect("tabs: лок не отравлен");
        st.tabs.clear();
        st.active = None;
    }

    /// Есть ли ленивая активная вкладка (старт с восстановлением сессии).
    fn has_lazy_active(&self) -> bool {
        let st = self.state.lock().expect("tabs: лок не отравлен");
        st.active.is_some_and(|i| st.tabs[i].lazy)
    }

    /// Восстановление сессии: все вкладки встают в бар лениво (записи без
    /// webview с сохранёнными URL/заголовками); активную материализует задача,
    /// порождённая init (материализация — только из async-контекста, см. open).
    fn restore_entries(&self, session: Session) {
        let mut st = self.state.lock().expect("tabs: лок не отравлен");
        for tab in &session.tabs {
            st.next_seq += 1;
            let seq = st.next_seq;
            let internal = internal_page_name(
                &Url::parse(&tab.url).expect("session::load гарантирует разбираемый URL вкладки"),
            );
            let id =
                internal.map_or_else(|| format!("tab-{seq}"), |name| format!("page-{name}-{seq}"));
            st.tabs.push(TabEntry {
                id,
                url: tab.url.clone(),
                title: tab.title.clone(),
                loading: false,
                has_document: false,
                nav_committed: false,
                internal: internal.is_some(),
                lazy: true,
                sleeping: false,
                media_playing: false,
                last_active_ms: now_ms(),
                incognito: false, // сессия инкогнито-вкладок не сохраняется
                popup: false, // попапы в session.json не попадают (дуо-088: фон)
                start_pending: false, // webview ещё нет — ставит spawn_webview
                download_nav: false,
            });
        }
        // session::load зажимает active в границы; None там не бывает
        st.active = Some(session.active.unwrap_or(0));
    }

    /// Материализация ленивой вкладки: webview создаётся по её сохранённому
    /// URL (id назначен при восстановлении). Не-lazy вкладка — no-op.
    /// Вызывать только вне потока цикла событий (см. open): из async-команд
    /// или setup.
    pub fn materialize(&self, app: &AppHandle, id: &str) -> Result<(), String> {
        let url = {
            let mut st = self.state.lock().expect("tabs: лок не отравлен");
            let entry = st
                .tabs
                .iter_mut()
                .find(|t| t.id == id)
                .ok_or_else(|| format!("вкладка {id} не найдена"))?;
            if !entry.lazy {
                return Ok(());
            }
            // Заявка материализации под локом (duopulse-255): два потока
            // (ensure_main_window + RunEvent::Ready) проходят проверку lazy
            // одновременно — второй увидит уже «не ленивую» и уйдёт no-op'ом,
            // вместо дубля webview («tab-N already exists»)
            entry.lazy = false;
            entry.url.clone()
        };
        let parsed =
            Url::parse(&url).map_err(|e| format!("некорректный URL вкладки «{url}»: {e}"))?;
        let internal = internal_page_name(&parsed).is_some();
        // материализуются только ленивые вкладки восстановленной сессии —
        // инкогнито туда не попадает (не сохраняется, карточка 096)
        self.spawn_webview(app, id, &parsed, internal, false)?;
        // Звук локального видео (duopulse-304): стартовый файл из argv —
        // тоже file://-видео (ленивая первая вкладка жива этим путём,
        // spawn_tab её не видит); AC-3/DTS чиним конвертацией дорожки.
        crate::video_sound::note_opened(app, id, &parsed, false);
        {
            let mut st = self.state.lock().expect("tabs: лок не отравлен");
            // lazy уже снят заявкой; webview создан — фиксируем окончательно
            // (запись на случай, если materialize деградировал через retry)
            if let Some(entry) = st.tabs.iter_mut().find(|t| t.id == id) {
                entry.lazy = false;
            }
            // Лок обязан быть снят до apply_visibility/finish: обе берут тот же
            // Mutex, а std::sync::Mutex нереентерабелен — удержание лока здесь
            // намертво вешало поток (и с ним главный поток в on_page_load).
        }
        self.apply_visibility(app);
        Ok(())
    }

    /// Материализовать активную вкладку, если она ленивая (nav.navigate и
    /// активации по кольцу из async-контекста).
    pub fn materialize_active(&self, app: &AppHandle) -> Result<(), String> {
        let id = {
            let st = self.state.lock().expect("tabs: лок не отравлен");
            st.active.map(|i| st.tabs[i].id.clone())
        };
        match id {
            Some(id) => self.materialize(app, &id),
            None => Ok(()),
        }
    }

    /// nav.navigate активной вкладки: у ленивой вкладки webview ещё нет —
    /// новый URL подставляется в запись, и webview создаётся под него фоновой
    /// задачей (без двойной загрузки и без ожидания командой — см. activate).
    pub fn navigate_active(&self, app: &AppHandle, url: &Url) -> Result<(), String> {
        {
            let mut st = self.state.lock().expect("tabs: лок не отравлен");
            let active = st.active.ok_or("активной вкладки нет")?;
            let entry = &mut st.tabs[active];
            if entry.lazy {
                entry.url = url.to_string();
                entry.internal = internal_page_name(url).is_some();
                drop(st);
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let manager = app.state::<TabManager>();
                    if let Err(e) = manager.materialize_active(&app) {
                        eprintln!("tabs: материализация для navigate: {e}");
                    }
                });
                return Ok(());
            }
        }
        let webview = self.active_webview(app).ok_or("активной вкладки нет")?;
        webview
            .navigate(url.clone())
            .map_err(|e| format!("navigate: {e}"))
    }

    /// tabs.open: новая вкладка, становится активной (как в браузерах).
    /// incognito (карточка duopulse-096) — приватная вкладка: изолированная
    /// среда, без истории и сессии; без url стартует со страницы
    /// duopulse://incognito. Вызывается из async-команды: создание webview —
    /// блокирующий round-trip на главный поток, его нельзя делать на потоке
    /// цикла событий.
    pub fn open(
        &self,
        app: &AppHandle,
        url: Option<String>,
        position: Option<usize>,
        incognito: bool,
    ) -> Result<TabsListResult, String> {
        let url = url.unwrap_or_else(|| {
            if incognito {
                "duopulse://incognito".to_string()
            } else {
                default_tab_url()
            }
        });
        self.spawn_tab(app, url, position, true, incognito, false)
    }

    /// «Открыть ссылку в новом окне» без перехода (карточка duopulse-088):
    /// NewWindowRequested (target=_blank, средняя кнопка, пункт контекстного
    /// меню) открывает вкладку в фоне — активной остаётся текущая, фокус не
    /// крадётся; пользователь переключается сам, когда захочет. Ссылка из
    /// инкогнито-вкладки наследует приватность (как в браузерах).
    pub fn open_background(
        &self,
        app: &AppHandle,
        url: String,
        incognito: bool,
    ) -> Result<TabsListResult, String> {
        self.spawn_tab(app, url, None, false, incognito, true)
    }

    /// Ответ документа навигации вкладки — загрузка (duopulse-343): сырой
    /// подписчик WebResourceResponseReceived (main.rs) увидел Content-
    /// Disposition: attachment или «бинарный» тип. Ставит флаг записи: ближайший
    /// NavigationCompleted вкладки — не ошибка сайта (on_nav_failed), лимбо-
    /// запись main.rs держится до старта загрузки (has_download_nav).
    pub(crate) fn note_download_response(&self, id: &str) {
        self.edit_download_nav(id, true);
    }

    /// Снять флаг «навигация обратилась в загрузку»: новый NavigationStarting
    /// вкладки (ответ прошлой навигации больше ни при чём) либо старт загрузки
    /// (filedl зарегистрирован, лимбо-запись снята).
    pub(crate) fn clear_download_nav(&self, id: &str) {
        self.edit_download_nav(id, false);
    }

    /// Навигация вкладки началась (NavigationStarting основной рамки, main.rs):
    /// документа у текущей навигации ещё нет — ContentLoading (on_page_load
    /// Started) поднимет nav_committed. Без сброса «закоммичена» жила бы с
    /// первого ContentLoading до конца вкладки, и страница ошибки не строилась
    /// ни для одной навигации вкладки с историей (duopulse-344).
    pub(crate) fn note_nav_start(&self, id: &str) {
        if let Some(entry) = self
            .state
            .lock()
            .expect("tabs: лок не отравлен")
            .tabs
            .iter_mut()
            .find(|t| t.id == id)
        {
            entry.nav_committed = false;
        }
    }

    /// Флаг «навигация обратилась в загрузку» ещё стоит: NavigationCompleted-
    /// watcher main.rs решает по нему, держать ли лимбо-запись до старта
    /// загрузки.
    pub(crate) fn has_download_nav(&self, id: &str) -> bool {
        self.state
            .lock()
            .expect("tabs: лок не отравлен")
            .tabs
            .iter()
            .any(|t| t.id == id && t.download_nav)
    }

    fn edit_download_nav(&self, id: &str, download_nav: bool) {
        if let Some(entry) = self
            .state
            .lock()
            .expect("tabs: лок не отравлен")
            .tabs
            .iter_mut()
            .find(|t| t.id == id)
        {
            entry.download_nav = download_nav;
        }
    }

    /// Загрузка файла стартовала во вкладке (duopulse-284): попап, чья
    /// первичная навигация превратилась в загрузку (target=_blank/window.open
    /// на attachment — кнопка «Скачать» у вложений писем), Chrome закрывает
    /// сам; DuoPulse оставлял мёртвый about:blank в баре. Закрываем ПОСЛЕ
    /// старта загрузки (короткая пауза — обработчик DownloadStarting обязан
    /// вернуть true до закрытия). Попап, успевший открыть настоящий документ
    /// (интерстишл «проверки на вирусы» или обычная страница), не трогаем:
    /// has_document=true; обычные вкладки — не попапы.
    pub(crate) fn note_popup_download(&self, app: &AppHandle, id: &str) {
        let fresh_popup = {
            let st = self.state.lock().expect("tabs: лок не отравлен");
            st.tabs.iter().any(|t| t.id == id && t.popup && !t.has_document)
        };
        if !fresh_popup {
            return;
        }
        let app = app.clone();
        let id = id.to_string();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(500));
            let manager = app.state::<TabManager>();
            let still = {
                let st = manager.state.lock().expect("tabs: лок не отравлен");
                st.tabs
                    .iter()
                    .any(|t| t.id == id && t.popup && !t.has_document)
            };
            // навигация уже обратилась в загрузку: документ не закоммитится
            // (случай интерстишла коммитируется ДО старта загрузки — не наш)
            if still {
                if let Err(e) = manager.close(&app, &id) {
                    eprintln!("[filedl] авто-закрытие попап-вкладки {id}: {e}");
                }
            }
        });
    }

    /// tabs.reopen (Ctrl+Shift+T): последняя закрытая возвращается на прежнюю
    /// позицию бара. WebView2 не восстанавливает уничтоженный инстанс — вкладка
    /// создаётся заново по URL (id новый); инкогнито-вкладка восстанавливается
    /// инкогнито (карточка duopulse-096).
    pub fn reopen(&self, app: &AppHandle) -> Result<TabsListResult, String> {
        let (url, index, incognito) = {
            let mut st = self.state.lock().expect("tabs: лок не отравлен");
            st.closed
                .pop_back()
                .ok_or_else(|| "закрытых вкладок нет".to_string())?
        };
        self.spawn_tab(app, url, Some(index), true, incognito, false)
    }

    /// tabs.close: закрыть вкладку по id; активной становится соседняя
    /// (правая, иначе левая). Закрытие последней — пустой экран, таб-бар жив.
    /// Данные инкогнито среда удаляет сама — с закрытием последнего
    /// инкогнито-webview (duopulse-324; popup закрывается вместе с вкладкой).
    pub fn close(&self, app: &AppHandle, id: &str) -> Result<TabsListResult, String> {
        let standby = {
            let mut st = self.state.lock().expect("tabs: лок не отравлен");
            let index = st
                .tabs
                .iter()
                .position(|t| t.id == id)
                .ok_or_else(|| format!("вкладка {id} не найдена"))?;
            let entry = st.tabs.remove(index);
            st.closed.push_back((entry.url, index, entry.incognito));
            if st.closed.len() > CLOSED_STACK_CAP {
                st.closed.pop_front();
            }
            if let Some(a) = st.active {
                st.active = match (a, st.tabs.is_empty()) {
                    (_, true) => None,
                    (a, false) if a >= index => Some(a.min(st.tabs.len() - 1)),
                    _ => Some(a),
                };
            }
            // Каким стал новый активный (duopulse-275): close переводит соседа
            // в активные МИМО activate — ленивый (webview не создан) и спящий
            // не готовы к показу, состояние чинится после снятия лока ниже.
            let standby = st
                .active
                .and_then(|i| st.tabs.get(i))
                .map(|t| (t.id.clone(), t.lazy, t.sleeping));
            standby
        };
        // Закрыта вкладка-владелец HTML-fullscreen (карточка 062) — выходим
        // из fullscreen: вебview уничтожается и события выхода можно не ждать.
        self.exit_fullscreen(app, None);
        // Мета «установить как приложение» (этап 1 duopulse-243): кэш по
        // вкладке больше не нужен — id вкладок одноразовые, чистим, чтобы
        // install не видел устаревшую мету.
        app.state::<crate::webapps::MetaCache>().remove_tab(id);
        // Popup-окна, открытые этой вкладкой (duopulse-322), закрываются
        // вместе с ней.
        crate::popup::close_of(app, id);
        if let Some(wv) = app.get_webview(id) {
            wv.close().map_err(|e| format!("close webview: {e}"))?;
        }
        self.apply_visibility(app);
        // Новый активный обязан быть готов к показу (duopulse-275): ленивый
        // сосед восстановленной сессии материализуем — иначе контент пуст до
        // Enter в адресной строке (жалоба «страница не подгружается»);
        // спящего будим — close не проходит через activate с его Resume.
        if let Some((active_id, lazy, sleeping)) = standby {
            if sleeping {
                if let Err(e) = self.wake_by_id(app, &active_id) {
                    eprintln!("tabs: пробуждение активной после закрытия: {e}");
                }
            }
            if lazy {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let manager = app.state::<TabManager>();
                    if let Err(e) = manager.materialize(&app, &active_id) {
                        eprintln!("tabs: материализация активной после закрытия: {e}");
                    }
                });
            }
        }
        Ok(self.finish(app))
    }

    /// tabs.activate / клик по вкладке: показать webview активной, скрыть
    /// остальные, фокус — в контент. Спящая вкладка (задача 2.3) просыпается:
    /// явный Resume + сброс отсчёта простоя. Ленивая вкладка сессии (задача
    /// 1.6) становится активной сразу (бар переключается), её webview создаёт
    /// вызывающая async-команда (materialize) — webview-создание нельзя
    /// делать на потоке цикла событий.
    pub fn activate(&self, app: &AppHandle, id: &str) -> Result<TabsListResult, String> {
        // Метрика переключения вкладок (задача 2.5, perf:tab_switch_ms):
        // смена видимости webview + фокус; ленивая материализация — фон,
        // в счёт не входит (переключение видно пользователю уже здесь).
        let t0 = std::time::Instant::now();
        let (wake, switched) = {
            let mut st = self.state.lock().expect("tabs: лок не отравлен");
            let index = st
                .tabs
                .iter()
                .position(|t| t.id == id)
                .ok_or_else(|| format!("вкладка {id} не найдена"))?;
            let switched = st.active != Some(index);
            st.active = Some(index);
            let entry = &mut st.tabs[index];
            entry.last_active_ms = now_ms();
            (std::mem::replace(&mut entry.sleeping, false), switched)
        };
        if wake {
            self.resume_webview(app, id);
        }
        // Переключение с вкладки в HTML-fullscreen (карточка 062) — выходим
        // из fullscreen (как браузеры); повторная активация владельца — остаётся.
        self.exit_fullscreen(app, Some(id));
        self.apply_visibility(app);
        if let Some(wv) = self.active_webview(app) {
            wv.set_focus().ok();
        }
        if switched {
            crate::perf::note_tab_switch(app, t0.elapsed().as_millis() as u64);
        }
        Ok(self.finish(app))
    }

    /// Переключение по кольцу (Ctrl+Tab / Ctrl+Shift+Tab).
    pub fn cycle(&self, app: &AppHandle, step: i32) -> Result<TabsListResult, String> {
        let id = {
            let st = self.state.lock().expect("tabs: лок не отравлен");
            match st.tabs.len() {
                0 => return Err("вкладок нет".to_string()),
                n => st.tabs[(st.active.unwrap_or(0) as i32 + step).rem_euclid(n as i32) as usize]
                    .id
                    .clone(),
            }
        };
        self.activate(app, &id)
    }

    /// tabs.move (карточка duopulse-205): переставить вкладку в таб-баре —
    /// drag&drop мышью. Вкладка вынимается и вставляется перед before_id
    /// (None / не найдена — в конец). Активная вкладка не меняется (индекс
    /// пересчитывается по id), webview не трогаем: позиция в баре не связана
    /// с раскладкой (все webview в одном content_rect, виден активный).
    pub fn move_tab(
        &self,
        app: &AppHandle,
        id: &str,
        before_id: Option<&str>,
    ) -> Result<TabsListResult, String> {
        {
            let mut st = self.state.lock().expect("tabs: лок не отравлен");
            let from = st
                .tabs
                .iter()
                .position(|t| t.id == id)
                .ok_or_else(|| format!("вкладка {id} не найдена"))?;
            if before_id == Some(id) {
                return Ok(self.snapshot()); // перед самим собой — нет хода
            }
            // активная — по id: после перестановки индекс другой
            let active_id = st.active.map(|i| st.tabs[i].id.clone());
            let entry = st.tabs.remove(from);
            let at = match before_id {
                Some(b) => st.tabs.iter().position(|t| t.id == b),
                None => None,
            }
            .unwrap_or(st.tabs.len());
            st.tabs.insert(at, entry);
            st.active = active_id.and_then(|aid| st.tabs.iter().position(|t| t.id == aid));
        }
        Ok(self.finish(app))
    }

    /// Горячие клавиши таб-бара: из content-webview (content/chrome-hotkeys.js
    /// → WebMessageReceived, main.rs) и из UI (src/chrome/tabbar.ts).
    pub fn handle_hotkey(&self, app: &AppHandle, key: &str) {
        match key {
            // Переключение по кольцу: активация может материализовать ленивую
            // вкладку сессии (задача 1.6) — создание webview допустимо только
            // вне потока цикла событий (см. open), как у ctrl+shift+t.
            "ctrl+tab" | "ctrl+shift+tab" => {
                let step = if key == "ctrl+tab" { 1 } else { -1 };
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let manager = app.state::<TabManager>();
                    if let Err(e) = manager
                        .cycle(&app, step)
                        .and_then(|_| manager.materialize_active(&app))
                    {
                        eprintln!("tabs: cycle: {e}");
                    }
                });
            }
            // Создание webview — только вне главного потока (см. open).
            "ctrl+shift+t" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let manager = app.state::<TabManager>();
                    if let Err(e) = manager.reopen(&app) {
                        eprintln!("tabs: reopen: {e}");
                    }
                });
            }
            // Закладка активной вкладки вкл/выкл (карточка duopulse-057):
            // дублирует звёздочку навбара для фокуса в контенте; итоговое
            // состояние UI видит по событию tabs.updated (finish).
            "ctrl+d" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let manager = app.state::<TabManager>();
                    if let Err(e) = manager.toggle_bookmark_active(&app) {
                        eprintln!("tabs: закладка (ctrl+d): {e}");
                    }
                });
            }
            // Новая вкладка (карточка duopulse-075): как и прочие действия с
            // созданием webview — вне потока цикла событий.
            "ctrl+t" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let manager = app.state::<TabManager>();
                    if let Err(e) = manager.open(&app, None, None, false) {
                        eprintln!("tabs: new tab (ctrl+t): {e}");
                    }
                });
            }
            // Инкогнито-вкладка (карточка duopulse-096): как ctrl+t — вне
            // потока цикла событий (создание webview).
            "ctrl+shift+n" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let manager = app.state::<TabManager>();
                    if let Err(e) = manager.open(&app, None, None, true) {
                        eprintln!("tabs: new incognito tab (ctrl+shift+n): {e}");
                    }
                });
            }
            // Закрыть активную вкладку (Ctrl+W — браузерная норма, до duopulse-321
            // клавиши не было): тот же путь, что «✕» вкладки — close с политикой
            // последней вкладки; вне потока цикла событий, как прочие действия
            // с webview. Событие tabs.updated обновит таб-бар.
            "ctrl+w" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let manager = app.state::<TabManager>();
                    if let Some(id) = manager.active_id() {
                        if let Err(e) = manager.close(&app, &id) {
                            eprintln!("tabs: close (ctrl+w): {e}");
                        }
                    }
                });
            }
            _ => {}
        }
    }

    /// Ctrl+D: закладка активной вкладки — добавить/убрать (внешние http/https
    /// адреса; внутренние страницы и прочие схемы не закладываются). Ответ —
    /// стала ли страница закладкой; событие tabs.updated обновит звёздочку.
    /// Правка — пометка на синк аккаунта Aila (этап 5 duopulse-111).
    fn toggle_bookmark_active(&self, app: &AppHandle) -> Result<bool, String> {
        let (url, title) = {
            let st = self.state.lock().expect("tabs: лок не отравлен");
            let entry = st
                .active
                .and_then(|i| st.tabs.get(i))
                .ok_or("активной вкладки нет")?;
            let parsed = Url::parse(&entry.url).map_err(|e| format!("url вкладки: {e}"))?;
            if entry.internal || !matches!(parsed.scheme(), "http" | "https") {
                return Ok(false);
            }
            (parsed.to_string(), entry.title.clone().unwrap_or_default())
        };
        let added = app
            .state::<std::sync::Arc<crate::history::HistoryStore>>()
            .toggle_bookmark(&url, &title)?;
        // и добавление, и удаление — правка хранилища: надгробие/новая
        // закладка должны уехать в облако (этап 5 duopulse-111)
        app.state::<std::sync::Arc<crate::aila::AilaAccount>>()
            .schedule_sync();
        self.finish(app);
        Ok(added)
    }

    /// Активная вкладка ещё без webview (ленивая, задача 1.6)? Навигационным
    /// командам «назад/вперёд/обновить» по ленивой вкладке нечего делать —
    /// документа и истории ещё не существует.
    pub fn active_is_lazy(&self) -> bool {
        let st = self.state.lock().expect("tabs: лок не отравлен");
        st.active.is_some_and(|i| st.tabs[i].lazy)
    }

    /// Грузится ли хоть одна вкладка (задача 2.4): признак «UI не простой»
    /// для прогрева топ-сайтов — пока страница грузится, сетевой стек занят
    /// её запросами и раунд прогрева пропускается.
    pub fn any_loading(&self) -> bool {
        let st = self.state.lock().expect("tabs: лок не отравлен");
        st.tabs.iter().any(|t| t.loading)
    }

    /// Текущая высота полосы хрома для размещения вкладок (карточка
    /// duopulse-143): отчёт UI (строка закладок добавляет высоту) или
    /// константа по умолчанию до первого отчёта.
    fn chrome_height(&self) -> f64 {
        self.state
            .lock()
            .expect("tabs: лок не отравлен")
            .effective_chrome_height()
    }

    /// tabs.set_chrome_height: UI сообщил фактическую высоту #app — под неё
    /// кладутся webview вкладок. Кламп от вандальства, перекомпоновка при
    /// изменении (при старте вкладки уже стоят на 84 — сдвигаются сюда).
    pub fn set_chrome_height(&self, app: &AppHandle, h: f64) {
        let changed = {
            let mut st = self.state.lock().expect("tabs: лок не отравлен");
            let h = h.clamp(CHROME_HEIGHT, CHROME_HEIGHT + 64.0).round();
            let changed = st.chrome_height != h;
            st.chrome_height = h;
            changed
        };
        if changed {
            self.relayout(app);
        }
    }

    /// Подгонка всех webview вкладок под размер окна (событие Resized):
    /// скрытые тоже — чтобы переключение не показало старую геометрию.
    /// Вкладка в HTML-fullscreen (карточка 062) растягивается на всё окно
    /// (0,0 — поверх полосы хрома), остальные — под хромом как обычно.
    /// Минимизация окна здесь не работает (duopulse-195): сворачивание даёт
    /// Resized(0×0) — перестановка всех webview в нулевой размер (и обратно
    /// при разворачивании) устраивала бурю ресайзов рендер-процессов и
    /// подтормаживание на слабых машинах; restore присылает Resized с живым
    /// размером — геометрия восстановится там.
    pub fn relayout(&self, app: &AppHandle) {
        let Some(window) = app.get_window("main") else {
            return;
        };
        let full = window_logical_size(&window);
        if minimized_window(full) {
            return;
        }
        let (pos, size) = content_rect(&window, self.chrome_height());
        let (fullscreen_tab, ids): (Option<String>, Vec<String>) = {
            let st = self.state.lock().expect("tabs: лок не отравлен");
            (
                st.fullscreen_tab.clone(),
                st.tabs.iter().map(|t| t.id.clone()).collect(),
            )
        };
        for id in ids {
            let Some(wv) = app.get_webview(&id) else {
                continue;
            };
            if Some(&id) == fullscreen_tab.as_ref() {
                wv.set_position(LogicalPosition::new(0.0, 0.0)).ok();
                wv.set_size(full).ok();
            } else {
                wv.set_position(pos).ok();
                wv.set_size(size).ok();
            }
        }
    }

    /// HTML-fullscreen во вкладке (карточка duopulse-062): документ вызвал
    /// requestFullscreen/exitFullscreen — WebView2 сообщает
    /// ContainsFullScreenElementChanged. Вход: окно уходит в borderless-
    /// fullscreen (рамок нет), webview вкладки растягивается на всё окно —
    /// полоса хрома не остаётся полосой поверх видео. Выход: обратный
    /// переход. Учитывается только активная вкладка — фоновая не должна
    /// уводить окно (браузеры при переключении вкладок выходят из
    /// fullscreen). Вызывается из COM-колбэка на главном потоке: только
    /// состояние под локом, оконные вызовы — после снятия лока.
    pub(crate) fn on_fullscreen(&self, app: &AppHandle, id: &str, contains: bool) {
        let Some(window) = app.get_window("main") else {
            return;
        };
        let mut relayout_needed = false;
        {
            let mut st = self.state.lock().expect("tabs: лок не отравлен");
            if contains {
                let is_active = st.active.is_some_and(|i| st.tabs[i].id == id);
                if !is_active || st.fullscreen_tab.is_some() {
                    return; // фоновая вкладка или уже в fullscreen
                }
                st.fullscreen_tab = Some(id.to_string());
                relayout_needed = true;
            } else if st.fullscreen_tab.as_deref() == Some(id) {
                st.fullscreen_tab = None;
                relayout_needed = true;
            }
        }
        if relayout_needed {
            let _ = window.set_fullscreen(contains);
            self.relayout(app);
        }
    }

    /// Выйти из HTML-fullscreen при закрытии вкладки-владельца или
    /// переключении на другую (карточка 062): окну возвращаются рамки,
    /// вкладки — геометрия под полосой хрома. except — вкладка, за которой
    /// fullscreen сохраняется (повторная активация вкладки-владельца).
    /// True — вышли.
    fn exit_fullscreen(&self, app: &AppHandle, except: Option<&str>) -> bool {
        let exited = {
            let mut st = self.state.lock().expect("tabs: лок не отравлен");
            let keep = except.is_some_and(|keep| st.fullscreen_tab.as_deref() == Some(keep));
            if st.fullscreen_tab.is_some() && !keep {
                st.fullscreen_tab = None;
                true
            } else {
                false
            }
        };
        if exited {
            if let Some(window) = app.get_window("main") {
                let _ = window.set_fullscreen(false);
            }
            self.relayout(app);
        }
        exited
    }

    /// Создание webview вкладки; position — индекс вставки в бар (None — конец);
    /// activate — стать активной (tabs.open/Ctrl+T — как в браузерах) или
    /// открыться в фоне (карточка duopulse-088: «новое окно» не крадёт фокус).
    /// `duopulse://<имя>` — внутренняя страница (webview с UI-бандлом).
    /// incognito (карточка duopulse-096) — изолированная среда WebView2; такой
    /// вкладке разрешён только старт с duopulse://incognito (webview грузит
    /// UI-бандл с полным набором content-скриптов — уход с внутренней страницы
    /// делает вкладку обычной контентной, как у страницы ошибки, карточка 048).
    fn spawn_tab(
        &self,
        app: &AppHandle,
        url: String,
        position: Option<usize>,
        activate: bool,
        incognito: bool,
        popup: bool,
    ) -> Result<TabsListResult, String> {
        let parsed =
            Url::parse(&url).map_err(|e| format!("некорректный URL вкладки «{url}»: {e}"))?;
        let internal = internal_page_name(&parsed);

        let id = {
            let mut st = self.state.lock().expect("tabs: лок не отравлен");
            st.next_seq += 1;
            let seq = st.next_seq;
            let id =
                internal.map_or_else(|| format!("tab-{seq}"), |name| format!("page-{name}-{seq}"));
            let index = position.unwrap_or(st.tabs.len()).min(st.tabs.len());
            st.tabs.insert(
                index,
                TabEntry {
                    id: id.clone(),
                    // канонический адрес: для внутренних страниц Url сериализует
                    // «duopulse://history» как «duopulse://history/»
                    url: parsed.to_string(),
                    title: None,
                    loading: false,
                    has_document: false,
                    nav_committed: false,
                    internal: internal.is_some(),
                    lazy: false,
                    sleeping: false,
                    media_playing: false,
                    last_active_ms: now_ms(),
                    incognito,
                    popup,
                    start_pending: false, // ставит spawn_webview (отложенный старт)
                    download_nav: false,
                },
            );
            // Фоновое открытие (карточка duopulse-088): активной остаётся
            // текущая вкладка — перехода на новую нет; активных нет (пустой
            // бар) — держать фон неоткуда, новая становится активной.
            if activate || st.active.is_none() {
                st.active = Some(index);
            }
            id
        };

        self.spawn_webview(app, &id, &parsed, internal.is_some(), incognito)?;
        self.apply_visibility(app);
        // Звук локального видео (duopulse-304): AC-3/DTS движок не декодирует,
        // файл играет немой картинкой — фоново чиним дорожку (ffmpeg) и
        // перезагружаем вкладку на починенную копию; статус — плашка
        // duopulse-audio-fix. Не-видео и попапы уходят сразу.
        crate::video_sound::note_opened(app, &id, &parsed, popup);
        if !activate {
            // Создание webview может перехватить фокус — возвращаем его
            // активной (прежней) вкладке: пользователь продолжает её читать.
            if let Some(wv) = self.active_webview(app) {
                wv.set_focus().ok();
            }
        }
        Ok(self.finish(app))
    }

    /// Создание webview по назначенному id вкладки (общая часть spawn_tab и
    /// materialize). Вызывать только вне потока цикла событий: add_child —
    /// блокирующий round-trip на главный поток (см. open). Инкогнито-вкладка
    /// (карточка duopulse-096) — webview в режиме InPrivate WebView2
    /// (duopulse-324) и старт с UI-бандла: набор content-скриптов тот же,
    /// что у контентных вкладок — уход со страницы инкогнито на сайт работает
    /// полноценно (блокировщик, субтитры), режим InPrivate остаётся у webview.
    fn spawn_webview(
        &self,
        app: &AppHandle,
        id: &str,
        url: &Url,
        internal: bool,
        incognito: bool,
    ) -> Result<(), String> {
        let window = app
            .get_window("main")
            .ok_or_else(|| "окно main не найдено".to_string())?;
        // Отложенный старт (duopulse-337): вкладка с адресом сайта рождается на
        // about:blank, как popup-окно (popup::open), а на адрес её ведёт
        // замыкание with_webview — ПОСЛЕ установленных обработчиков. Старт
        // сразу с адреса (WebviewUrl::External) гнал первый запрос раньше
        // обработчиков — с идентичностью WebView2 (UA с Edg/, бренды WebView2
        // в sec-ch-ua); при защите от ботов первый запрос решающий (хаб Дії,
        // duopulse-259). Попутно адрес записи остаётся источником правил
        // блокировщика для первого запроса. Флаг записи — до создания webview:
        // родовые события about:blank придут на главный поток раньше замыкания.
        let deferred = deferred_start(url, internal);
        if deferred {
            self.state
                .lock()
                .expect("tabs: лок не отравлен")
                .tabs
                .iter_mut()
                .find(|t| t.id == id)
                .map(|entry| entry.start_pending = true);
        }
        let blank = WebviewUrl::External(Url::parse("about:blank").expect("about:blank — валидный URL"));
        let builder = if incognito {
            build_tab_webview(
                app,
                id,
                if deferred {
                    blank
                } else {
                    WebviewUrl::App("index.html".into())
                },
                true,
                false,
            )
                // маркер для e2e/страницы инкогнито (роутер — по метке webview);
                // сам маркер — первым скриптом внутри build_tab_webview.
                // InPrivate (карточка duopulse-324): контроллер создаётся с
                // IsInPrivateModeEnabled — тот же браузерный процесс, что у
                // обычных вкладок, но профиль InPrivate в памяти: не видит
                // общий профиль и наоборот, общий для всех инкогнито-webview,
                // удаляется средой с закрытием последнего. Прежняя схема
                // (data_directory во %TEMP%) держала второй браузерный
                // процесс, а в e2e её схлопывала в общий профиль переменная
                // окружения WEBVIEW2_USER_DATA_FOLDER стендов — замер 322
                // видел общее хранилище.
                .incognito(true)
        } else if internal {
            build_page_webview(id)
        } else {
            build_tab_webview(
                app,
                id,
                if deferred {
                    blank
                } else {
                    WebviewUrl::External(url.clone())
                },
                false,
                false,
            )
        };
        // Новый webview встанет выше панели по композитору (порядок создания,
        // спайк 086) — панель закрываем заранее (duopulse-090).
        crate::chrome_panel::close_if_open(app);
        let webview = {
            let (pos, size) = content_rect(&window, self.chrome_height());
            window
                .add_child(builder, pos, size)
                .map_err(|e| format!("создание webview вкладки: {e}"))?
        };
        // Инкогнито-вкладка с адресом сайта («открыть копию в инкогнито»,
        // ссылки из приватных вкладок): среда назначается только при создании,
        // поэтому webview стартует с UI-бандла — сразу уводим его на адрес;
        // внутренние страницы (duopulse://incognito) живут в самом бандле.
        // Адрес сайта (http/https) — отложенным стартом, в замыкании ниже.
        if incognito && !internal && !deferred {
            webview
                .navigate(url.clone())
                .map_err(|e| format!("navigate инкогнито-вкладки: {e}"))?;
        }

        // COM-обработчики WebView2: сетевой перехват M0 + блокировщик (2.1),
        // аутентификация прокси, приём сообщений content (горячие клавиши) —
        // см. main.rs (вкладка передаётся по id: её URL — источник запросов).
        let app_for_handlers = app.clone();
        let id_for_handlers = id.to_string();
        // Навигация отложенного старта — в том же замыкании, ПОСЛЕ обработчиков
        // (как popup::open): с потока команды with_webview — сообщение в
        // главный поток, оно исполняется позже создания webview; навигация
        // рядом с созданием ушла бы вперёд обработчиков (гонка duopulse-337).
        let start_url = deferred.then(|| url.to_string());
        webview
            .with_webview(move |wv| unsafe {
                // Контроллер достаём до передачи wv дальше (install берёт его
                // по значению) — контроль InPrivate вешается на него же.
                let controller = wv.controller();
                crate::install_content_handlers(wv, &app_for_handlers, &id_for_handlers);
                if incognito {
                    note_inprivate(&controller, &id_for_handlers);
                }
                if let Some(start) = start_url.as_deref() {
                    navigate_core(&controller, start);
                }
            })
            .map_err(|e| format!("установка обработчиков вкладки: {e}"))?;
        Ok(())
    }

    /// Финал любой мутации списка вкладок: снапшот, сохранение сессии
    /// (задача 1.6), событие таб-бару.
    fn finish(&self, app: &AppHandle) -> TabsListResult {
        let snapshot = self.snapshot();
        self.persist_session();
        emit::<TabsUpdated>(app, &snapshot).ok();
        // Кандидат бара «Сохранить пароль?» гасится, когда его вкладка
        // закрыта; переключение вкладок бар переживает (duopulse-142),
        // UI перепоказывает панель по tabs.updated.
        let live_ids: Vec<&str> = snapshot.tabs.iter().map(|t| t.id.as_str()).collect();
        app.state::<crate::passwords::PasswordPrompts>()
            .on_tabs_changed(&live_ids);
        snapshot
    }

    /// Сохранить сессию в профиль (session.json). Сессия некритична: ошибка
    /// записи логируется, работа браузера продолжается. DUOPULSE_START_URL
    /// (e2e-стенды) — не сохранять, чтобы стенды не мутировали профили.
    /// Инкогнито-вкладки в сессию не попадают (карточка duopulse-096):
    /// проекция — session_projection.
    pub(crate) fn persist_session(&self) {
        if std::env::var("DUOPULSE_START_URL").is_ok() {
            return;
        }
        let (tabs, active) = {
            let st = self.state.lock().expect("tabs: лок не отравлен");
            if !st.session_ready {
                // старт app-окном (этап 2 duopulse-249): менеджер пуст, сессию
                // пользователя на диске не трогаем
                return;
            }
            session_projection(&st.tabs, st.active)
        };
        let session = Session {
            tabs,
            active,
            saved_at: now_ms(),
        };
        if let Err(e) = session::save(&crate::proxy::profile_dir(), &session) {
            eprintln!("session: не сохранена: {e}");
        }
    }

    /// Показать webview активной вкладки, скрыть остальные.
    fn apply_visibility(&self, app: &AppHandle) {
        let (active_id, ids) = {
            let st = self.state.lock().expect("tabs: лок не отравлен");
            (
                st.active.map(|i| st.tabs[i].id.clone()),
                st.tabs.iter().map(|t| t.id.clone()).collect::<Vec<_>>(),
            )
        };
        for id in ids {
            let Some(wv) = app.get_webview(&id) else {
                continue;
            };
            if Some(&id) == active_id.as_ref() {
                wv.show().ok();
            } else {
                wv.hide().ok();
            }
        }
    }

    /// SPA-навигация документа (карточка duopulse-057): history.pushState/
    /// replaceState/popstate сообщаются content/url-watch.js — новой загрузки
    /// документа (on_page_load) не происходит, адрес вкладки актуализируется
    /// здесь: omnibox, история (визит с текущим заголовком — заголовок новый
    /// документ подтянет on_title → note_title) и сессия видят каждый
    /// переход. Флаги loading/internal не трогаем: документ тот же. Вызывается
    /// из COM-колбэка на главном потоке — фильтры под локом и finish,
    /// как у on_page_load.
    pub(crate) fn on_spa_url(&self, app: &AppHandle, id: &str, url: &str) {
        let Ok(parsed) = Url::parse(url) else {
            return;
        };
        if !matches!(parsed.scheme(), "http" | "https") {
            return;
        }
        // App-окна (duopulse-255): SPA-переходы без загрузки документа тоже
        // обновляют адрес (меню «Скопировать ссылку»/«Открыть в DuoPulse»).
        app.state::<crate::webapps::window::AppWindows>()
            .note_url(id, url);
        let canonical = parsed.to_string();
        let (visit_url, visit_title) = {
            let mut st = self.state.lock().expect("tabs: лок не отравлен");
            let Some(entry) = st.tabs.iter_mut().find(|t| t.id == id) else {
                return;
            };
            if entry.internal || entry.url == canonical {
                return;
            }
            entry.url = canonical.clone();
            // инкогнито (карточка duopulse-096): адрес вкладки актуализируется
            // (omnibox), визит истории не пишется
            if entry.incognito {
                (String::new(), String::new())
            } else {
                (canonical, entry.title.clone().unwrap_or_default())
            }
        };
        if visit_url.is_empty() {
            self.finish(app);
            return;
        }
        if let Err(e) = app
            .state::<std::sync::Arc<crate::history::HistoryStore>>()
            .visit(&visit_url, &visit_title)
        {
            eprintln!("history: визит SPA не записан ({visit_url}): {e}");
        }
        self.finish(app);
    }

    /// on_page_load: URL актуализируется на каждом переходе (в т.ч. клики по
    /// ссылкам), loading — индикатор пульса на вкладке (гайд 06 §3). Для
    /// внешних http/https документов Finished записывает визит истории
    /// (задача 1.4). Внутренняя страница держит канонический duopulse://…,
    /// пока webview в app-origin: уход по внешнему адресу превращает вкладку
    /// в обычную.
    pub(crate) fn on_page_load(&self, app: &AppHandle, id: &str, event: PageLoadEvent, url: &Url) {
        if matches!(event, PageLoadEvent::Started) {
            // Новый документ вкладки: состояние субтитров прошлого документа
            // (список дорожек, набор) не актуально — чистим до первых
            // сообщений нового документа (задача 3.7).
            app.state::<crate::subtitles::service::SubtitlesService>()
                .reset_tab(id);
        }
        // App-окна (duopulse-255): адрес — для «Скопировать ссылку»/
        // «Открыть в DuoPulse» меню приложения; дальше маршрут вкладок
        // сам отфильтруется (метки app-<id> в списке вкладок нет).
        app.state::<crate::webapps::window::AppWindows>()
            .note_url(id, url.as_str());
        let mut st = self.state.lock().expect("tabs: лок не отравлен");
        let Some(entry) = st.tabs.iter_mut().find(|t| t.id == id) else {
            return;
        };
        // Родовой about:blank отложенного старта (duopulse-337): запись не
        // трогаем (TabEntry::skip_birth_blank) — адрес, документ, история
        // принадлежат настоящему документу.
        if entry.skip_birth_blank(url) {
            return;
        }
        let record_visit = matches!(event, PageLoadEvent::Finished)
            && matches!(url.scheme(), "http" | "https")
            && !entry.incognito // инкогнито: без визитов истории (duopulse-096)
            && !(entry.internal && is_app_origin(app, url));
        if entry.internal && is_app_origin(app, url) {
            entry.loading = matches!(event, PageLoadEvent::Started);
            drop(st);
            self.finish(app);
            return;
        }
        if entry.internal {
            entry.internal = false; // webview ушёл с внутренней страницы
        }
        entry.url = url.to_string();
        entry.loading = matches!(event, PageLoadEvent::Started);
        if entry.loading {
            // ContentLoading (wry Started): документ вкладки существует —
            // сервер начал его отдавать (duopulse-157). Даже если догрузка
            // оборвётся (CONNECTION_RESET), документ жив и работает: сбой
            // не подменяет вкладку страницей ошибки — так ведут себя
            // браузеры. До ContentLoading (DNS/отказ/таймаут) документа нет.
            entry.has_document = true;
            entry.nav_committed = true;
        }
        let (visit_url, visit_title) = if record_visit {
            (url.to_string(), entry.title.clone().unwrap_or_default())
        } else {
            (String::new(), String::new())
        };
        let incognito = entry.incognito;
        drop(st);
        if record_visit {
            if let Err(e) = app
                .state::<std::sync::Arc<crate::history::HistoryStore>>()
                .visit(&visit_url, &visit_title)
            {
                eprintln!("history: визит не записан ({visit_url}): {e}");
            }
        }
        // duopulse-310: страница объявила иконку — сверить кэш (инкогнито —
        // без следа хостов в профиле, как визиты)
        if matches!(event, PageLoadEvent::Finished)
            && matches!(url.scheme(), "http" | "https")
            && !incognito
        {
            probe_favicon(app, id, url, incognito);
        }
        self.finish(app);
    }

    /// on_document_title_changed: заголовок вкладки для таб-бара и последнего
    /// визита истории (приходит после Finished — history.note_title).
    pub(crate) fn on_title(&self, app: &AppHandle, id: &str, title: String) {
        // App-окна (этап 2 duopulse-249): заголовок документа — заголовок
        // окна приложения, маршрут таб-бара/истории дальше не идёт.
        if app
            .state::<crate::webapps::window::AppWindows>()
            .set_title(app, id, &title)
        {
            return;
        }
        let mut st = self.state.lock().expect("tabs: лок не отравлен");
        let Some(entry) = st.tabs.iter_mut().find(|t| t.id == id) else {
            return;
        };
        // Отложенный старт (duopulse-337): заголовок родового about:blank
        // (пустой) не пишем в запись и не подтягиваем им визит истории цели.
        if entry.start_pending {
            return;
        }
        if entry.title.as_deref() == Some(title.as_str()) {
            return;
        }
        entry.title = Some(title.clone());
        // инкогнито (duopulse-096): заголовок в истории не подтягивается —
        // визитов инкогнито нет, note_title обновил бы последний визит обычной
        // навигации по совпавшему URL
        let note = if entry.internal || entry.incognito {
            None
        } else {
            Some(entry.url.clone())
        };
        let (page_url, incognito) = (entry.url.clone(), entry.incognito);
        drop(st);
        if let Some(url) = note {
            if let Err(e) = app
                .state::<std::sync::Arc<crate::history::HistoryStore>>()
                .note_title(&url, &title)
            {
                eprintln!("history: заголовок не обновлён ({url}): {e}");
            }
        }
        // duopulse-310: SPA выставляет <link rel=icon> после загрузки — смена
        // заголовка (переход внутри приложения) повод переспросить страницу
        if let Ok(u) = Url::parse(&page_url) {
            probe_favicon(app, id, &u, incognito);
        }
        self.finish(app);
    }

    /// NavigationCompleted с ошибкой (карточка duopulse-048, docs/02 §6.2):
    /// неудачная навигация внешней страницы превращает вкладку в собственную
    /// страницу ошибки duopulse://error — с адресом, причиной и действием
    /// «этот сайт — через туннель». Вызывается из COM-колбэка на главном
    /// потоке: только фильтры под локом, пересоздание webview — async-задачей
    /// (round-trip создания нельзя делать на потоке цикла событий, см. open).
    /// Живой документ не подменяем (duopulse-157): сбой хвостовой навигации
    /// (CONNECTION_RESET поверх доигранного редиректа YouTube-mix) раньше
    /// сносил работающую вкладку — вместе с видео и кэшем дорожек субтитров,
    /// панель «Скачать» видела «дорожек нет».
    /// failed_url — адрес упавшей навигации, когда Core знает исход сам, до
    /// событий Chromium (отмена HTTP-авторизации: запись вкладки ещё держит
    /// прежний адрес и «незакоммиченную» навигацию — duopulse-344); None —
    /// адрес записи
    /// (NavigationCompleted: подписка wry на то же событие успела его
    /// актуализировать).
    pub(crate) fn on_nav_failed(
        &self,
        app: &AppHandle,
        tab_id: &str,
        status: i32,
        failed_url: Option<&str>,
    ) {
        let url = {
            let st = self.state.lock().expect("tabs: лок не отравлен");
            let Some(entry) = st.tabs.iter().find(|t| t.id == tab_id) else {
                return;
            };
            let url = failed_url.unwrap_or(&entry.url);
            let parsed = Url::parse(url).ok();
            // код 17 при живом/отвеченном челлендже авторизации — не ошибка
            // сайта (duopulse-148): нога-ретрай с кредами грузится сама
            // duopulse-343: навигация обратилась в загрузку (ответ документа —
            // attachment): WebView2 завершает её со сбоем CONNECTION_ABORTED,
            // это не ошибка сайта. Страница ошибки закрывала webview до старта
            // загрузки (DownloadStarting приходит позже) — загрузка гибла или
            // уходила путём WebView2 по умолчанию в системный «Загрузки».
            // Флаг снимут старт загрузки (filedl) либо новый NavigationStarting;
            // загрузка без старта — дело лимбо-чекера main.rs.
            if download_nav_hides_error(entry.download_nav, status) {
                return;
            }
            if status == WEB_ERROR_AUTH_REQUIRED && crate::auth::suppress_error_page() {
                return;
            }
            // живой документ вкладки переживёт сбой: у текущей навигации не было
            // ContentLoading (Chromium не коммитил новую страницу), иначе в webview
            // уже ERR-страница Chromium или пустота «вход отменён» (duopulse-344).
            // failed_url (отмена HTTP-авторизации) — Core гасит челлендж сам, до
            // событий Chromium: гейт не применяется, Chromium покажет пустоту
            let kept =
                failed_url.is_none() && document_kept(entry.has_document, entry.nav_committed);
            if !should_show_error_page(entry.internal, kept, parsed.as_ref(), status) {
                return;
            }
            url.to_string()
        };
        let app = app.clone();
        let tab_id = tab_id.to_string();
        tauri::async_runtime::spawn(async move {
            let manager = app.state::<TabManager>();
            if let Err(e) = manager.show_error_page(&app, &tab_id, &url, status) {
                eprintln!("tabs: страница ошибки не показана ({url}): {e}");
            }
        });
    }

    /// Замена webview вкладки на страницу ошибки: прежний webview (ERR-страница
    /// Chromium) закрывается, новый с меткой page-error-<N> грузит UI-бандл —
    /// метка матчит роутер src/main.ts и capability page-* (IPC для кнопки
    /// «через туннель»). Контекст (адрес/причина) — init-скриптом до бандла.
    /// Content-скрипты ставятся как у контентных вкладок: «Повторить» уводит
    /// webview на сайт, и он должен работать полноценно (блокировщик, субтитры).
    /// Канонический адрес вкладки (omnibox, сессия) остаётся адресом сайта —
    /// как в браузерах: рестарт загрузит сайт заново, не страницу ошибки.
    fn show_error_page(
        &self,
        app: &AppHandle,
        old_id: &str,
        url: &str,
        status: i32,
    ) -> Result<(), String> {
        let new_id = {
            let mut st = self.state.lock().expect("tabs: лок не отравлен");
            // seq берём до поиска entry: и то и другое через DerefMut guard,
            // живой mutable-borrow tabs не даёт тронуть next_seq после.
            st.next_seq += 1;
            let seq = st.next_seq;
            let entry = st
                .tabs
                .iter_mut()
                .find(|t| t.id == old_id)
                .ok_or_else(|| format!("вкладка {old_id} не найдена"))?;
            // Пока задача дошла до выполнения, вкладка могла уйти с упавшего
            // адреса (Finished новой навигации) — ошибка уже не про неё.
            if entry.url != url {
                return Ok(());
            }
            let new_id = format!("page-error-{seq}");
            entry.id = new_id.clone();
            entry.internal = true; // app-origin загрузки не трогают URL вкладки
            entry.title = None;
            entry.loading = false;
            entry.sleeping = false;
            entry.media_playing = false;
            entry.start_pending = false; // страница ошибки — App-бандл, не отложенный старт
            entry.last_active_ms = now_ms();
            new_id
        };
        if let Some(wv) = app.get_webview(old_id) {
            wv.close()
                .map_err(|e| format!("закрытие webview вкладки: {e}"))?;
        }
        let window = app
            .get_window("main")
            .ok_or_else(|| "окно main не найдено".to_string())?;
        let script = format!(
            "window.__DUOPULSE_ERROR__ = {};",
            serde_json::json!({ "url": url, "code": status, "reason": describe_web_error(status) })
        );
        let builder = build_tab_webview(app, &new_id, WebviewUrl::App("index.html".into()), false, false)
            .initialization_script(script);
        let (pos, size) = content_rect(&window, self.chrome_height());
        let webview = window
            .add_child(builder, pos, size)
            .map_err(|e| format!("создание webview страницы ошибки: {e}"))?;
        let app_for_handlers = app.clone();
        let id_for_handlers = new_id;
        webview
            .with_webview(move |wv| unsafe {
                crate::install_content_handlers(wv, &app_for_handlers, &id_for_handlers)
            })
            .map_err(|e| format!("установка обработчиков страницы ошибки: {e}"))?;
        self.apply_visibility(app);
        self.finish(app);
        Ok(())
    }
}

/// Подсказка фавикона (duopulse-310): вкладка загрузила http/https страницу
/// (или сменила заголовок — SPA выставляет иконку после головы) — спросить у
/// документа адрес `<link rel=icon>` (favicon::PROBE_JS, ExecuteScript из
/// Core — content-бандл не трогаем) и сверить источник кэша: сайт сменил
/// иконку — строка закладок и таб-бар получают новую сразу (событие
/// history:favicon_changed), а не через 30 дней TTL; тот же адрес старше 6
/// часов — условный GET (файл заменили по тому же адресу). Жалоба Артёма:
/// ERP Ai-Business сменил иконку 16.12, в строке закладок до января стояла
/// старая — кэш по хосту жил 30 дней, не глядя на страницу. Инкогнито —
/// без пробы (хосты не попадают в профиль). Решение и сеть — вне UI-нити.
/// duopulse-339: при живой вкладке сайт видит одного клиента — иконку
/// качает сама страница, см. [`favicon_probed`].
fn probe_favicon(app: &AppHandle, tab_id: &str, url: &Url, incognito: bool) {
    if incognito || !matches!(url.scheme(), "http" | "https") || !crate::favicon::probe_due(tab_id)
    {
        return;
    }
    run_favicon_probe(app, tab_id, url);
}

/// Проба без троттлинга — по требованию history.favicon при живой вкладке
/// (duopulse-339): значок ждёт строка закладок, а повода для очередной пробы
/// (загрузка, смена заголовка) нет. Вызов — из любой нити.
pub(crate) fn probe_favicon_now(app: &AppHandle, tab_id: &str, url: &Url) {
    if !matches!(url.scheme(), "http" | "https") {
        return;
    }
    let tab_id = tab_id.to_string();
    let url = url.clone();
    let app = app.clone();
    // with_webview требует главной нити
    let ui_app = app.clone();
    let _ = app.run_on_main_thread(move || run_favicon_probe(&ui_app, &tab_id, &url));
}

/// ExecuteScript PROBE_JS в webview вкладки (из UI-нити); ответ документа —
/// в [`favicon_probed`].
fn run_favicon_probe(app: &AppHandle, tab_id: &str, url: &Url) {
    let page_url = url.to_string();
    let Some(wv) = app.get_webview(tab_id) else {
        return;
    };
    let app = app.clone();
    let probed_tab = tab_id.to_string();
    let _ = wv.with_webview(move |pw| unsafe {
        use webview2_com::ExecuteScriptCompletedHandler;
        let Ok(core) = pw.controller().CoreWebView2() else {
            return;
        };
        let app = app.clone();
        let _ = core.ExecuteScript(
            &windows_core::HSTRING::from(crate::favicon::PROBE_JS),
            &ExecuteScriptCompletedHandler::create(Box::new(move |_hr, res| {
                // результат — JSON: строка адреса, null (иконок не объявляет)
                // либо не JSON (документ умер) — как «подсказки нет»
                let hint = serde_json::from_str::<Option<String>>(&res.to_string()).ok().flatten();
                favicon_probed(&app, &probed_tab, &page_url, hint.as_deref());
                Ok(())
            })),
        );
    });
}

/// Ответ живой страницы на пробу иконки (duopulse-310/339): `hint` — адрес
/// `<link rel=icon>` либо None (страница иконок не объявляет). Решение и сеть
/// — вне UI-нити; иконка сменилась — событием в UI.
///
/// duopulse-339 — пока вкладка жива, сайт видит одного клиента: однодоменную
/// иконку качает САМА страница (fetch с куками профиля и настоящим отпечатком
/// движка — анти-бот-защите нечего отличить), Core с идентичностью вкладки
/// (favicon::request_headers) — запасной путь для чужих доменов (CORS не
/// пускает fetch страницы) и когда страница не смогла (CSP, сеть). Документ
/// страницы из Core при живой вкладке не запрашивается вовсе. Без подсказки
/// корневые фолбэки — руками страницы, но только когда значок уже ждут
/// (`history.favicon`: favicon::want_icon) — иначе каждый сайт без иконки
/// получал бы по два лишних запроса на каждой загрузке.
fn favicon_probed(app: &AppHandle, tab_id: &str, page_url: &str, hint: Option<&str>) {
    let Some(host) = crate::favicon::cache_key(page_url) else {
        return;
    };
    let Ok(page) = url::Url::parse(page_url) else {
        return;
    };
    let history = app
        .state::<std::sync::Arc<crate::history::HistoryStore>>()
        .inner()
        .clone();
    let cached = history.favicon_entry(&host);
    let view = cached.as_ref().map(|c| (c.data.as_str(), c.src.as_str(), c.age_ms()));
    use crate::favicon::HintAction;
    // фрагмент (#…) адресу иконки не нужен — как в favicon::reconcile
    let hint = hint
        .and_then(|h| h.split('#').next())
        .map(str::trim)
        .filter(|h| !h.is_empty())
        .map(str::to_string);
    let action = match hint.as_deref() {
        Some(h) => match crate::favicon::hint_action(h, view) {
            HintAction::Ignore | HintAction::Keep => return, // без сети — и без паузы
            action => action,
        },
        None => {
            // иконок не объявляет: корневые фолбэки — только если значок ждут и в кэше его нет
            let waits = crate::favicon::want_take(&host)
                && cached.as_ref().map_or(true, |c| c.data.is_empty());
            if !waits || !crate::favicon::hint_claim(&host, crate::favicon::ROOTS_HINT) {
                return;
            }
            HintAction::Ignore
        }
    };
    if let Some(h) = hint.as_deref() {
        if !crate::favicon::hint_claim(&host, h) {
            return;
        }
    }
    let socks_port = app
        .try_state::<Option<crate::vpn::router::Router>>()
        .and_then(|r| r.inner().as_ref().map(crate::vpn::router::Router::port));
    let tab_id = tab_id.to_string();
    let wv = app.get_webview(&tab_id);
    let app = app.clone();
    std::thread::spawn(move || {
        let update = favicon_live_update(
            wv.as_ref(),
            &tab_id,
            &page,
            &host,
            hint.as_deref(),
            action,
            cached.as_ref(),
            socks_port,
        );
        if let Some(icon) = apply_favicon_update(&history, &host, cached.as_ref(), update) {
            let _ = emit::<crate::bridge::HistoryFaviconChangedEvent>(
                &app,
                &crate::bridge::HistoryFaviconChanged {
                    host: host.clone(),
                    icon: (!icon.is_empty()).then_some(icon),
                },
            );
        }
    });
}

/// Сеть живой вкладки по подсказке (фоновая нить, duopulse-339) — чем обновить
/// кэш: None — менять нечего (сеть молчит, бот-блок). `wv` — webview вкладки
/// (None — закрылась между пробой и нитью: остаётся Core).
fn favicon_live_update(
    wv: Option<&tauri::Webview>,
    tab_id: &str,
    page: &url::Url,
    host: &str,
    hint: Option<&str>,
    action: crate::favicon::HintAction,
    cached: Option<&crate::history::FaviconEntry>,
    socks_port: Option<u16>,
) -> Option<crate::favicon::HintUpdate> {
    use crate::favicon::{Candidate, HintAction, HintUpdate};
    let Some(hint) = hint else {
        let fetched = fetch_roots_live(wv, tab_id, page, socks_port);
        if fetched.responded {
            // сайт ответил (значок либо честное «нет») — корни не долбим
            crate::favicon::hint_note_blocked(host, crate::favicon::ROOTS_HINT);
        }
        return Some(HintUpdate::Fetched(fetched));
    };
    let reload = action == HintAction::Revalidate;
    // однодоменная — руками страницы (инлайн data: — без сети)
    let page_side = wv.filter(|_| {
        !hint.starts_with("data:image/") && crate::favicon::same_origin(hint, page.as_str())
    });
    if !reload {
        // новая иконка: куки и отпечаток движка страницы — анти-бот-защите
        // нечего отличить; Core не понадобится
        if let Some(wv) = page_side {
            match fetch_by_page(wv, tab_id, hint, false).ok() {
                Some(Ok(icon)) => return Some(HintUpdate::Icon(icon)),
                // сайт ответил странице не иконкой (бот-блок и с куками, 404) —
                // Core не поможет
                Some(Err(true)) => {
                    crate::favicon::hint_note_blocked(host, hint);
                    return None;
                }
                // страница не смогла (CSP, сеть, таймаут, вкладка ушла) — Core ниже
                _ => {}
            }
        }
    }
    // Core с идентичностью вкладки: чужой домен (CORS не пускает fetch
    // страницы), недоступная страница и перепроверка того же адреса —
    // условный GET с валидаторами прошлого ответа (304 — только время)
    let Some((agent, base)) = crate::favicon::agent_for(page.as_str(), socks_port) else {
        return None;
    };
    let (etag, lm) = if reload {
        cached.map(|c| (c.etag.as_str(), c.lm.as_str())).unwrap_or(("", ""))
    } else {
        ("", "")
    };
    match crate::favicon::download_for(&agent, hint, etag, lm, Some(&base)) {
        Candidate::Icon(icon) => Some(HintUpdate::Icon(icon)),
        Candidate::NotModified => Some(HintUpdate::Touch),
        Candidate::Miss => {
            // сайт ответил не иконкой (бот-блок): по этому адресу — не раньше 6 ч
            crate::favicon::hint_note_blocked(host, hint);
            if reload {
                // перепроверку заблокированного адреса делает сама страница
                // (cache: reload, мимо HTTP-кэша): те же байты — только время
                return match page_side.and_then(|wv| fetch_by_page(wv, tab_id, hint, true).ok()) {
                    Some(Ok(icon)) => Some(if cached.is_some_and(|c| c.data == icon.data) {
                        HintUpdate::Touch
                    } else {
                        HintUpdate::Icon(icon)
                    }),
                    _ => None,
                };
            }
            // иконки в кэше не было — корневые фолбэки руками страницы
            if cached.map_or(true, |c| c.data.is_empty()) {
                Some(HintUpdate::Fetched(fetch_roots_live(wv, tab_id, page, socks_port)))
            } else {
                None
            }
        }
        Candidate::Unreached => None,
    }
}

/// Иконку руками страницы (duopulse-339): Err — webview не исполнил скрипт
/// (вкладка закрылась/ушла); Ok(Err) — см. favicon::page_expect.
fn fetch_by_page(
    wv: &tauri::Webview,
    tab_id: &str,
    href: &str,
    reload: bool,
) -> Result<Result<crate::favicon::Icon, bool>, ()> {
    let (tx, rx) = std::sync::mpsc::channel();
    let key = format!("{tab_id}\n{href}");
    crate::favicon::page_expect(&key, tx);
    if wv.eval(&crate::favicon::page_fetch_js(href, reload, crate::popup::IPC_ENDPOINT)).is_err() {
        crate::favicon::page_forget(&key);
        return Err(());
    }
    let reply = rx.recv_timeout(crate::favicon::PAGE_FETCH_TIMEOUT);
    crate::favicon::page_forget(&key);
    // таймаут — страница не смогла, не бот-блок
    Ok(reply.unwrap_or(Err(false)))
}

/// Корневые фолбэки при живой вкладке (duopulse-339): /favicon.ico и
/// /apple-touch-icon.png своей страницы качает она сама (куки), чужой домен
/// (apex, duopulse-268) и недоступная страница — Core с идентичностью вкладки.
fn fetch_roots_live(
    wv: Option<&tauri::Webview>,
    tab_id: &str,
    page: &url::Url,
    socks_port: Option<u16>,
) -> crate::favicon::FetchedIcon {
    use crate::favicon::{Candidate, FetchedIcon};
    let mut responded = false;
    let agent = crate::favicon::agent_for(page.as_str(), socks_port).map(|(a, _)| a);
    for link in crate::favicon::root_links(page) {
        let page_got = wv
            .filter(|_| crate::favicon::same_origin(&link, page.as_str()))
            .and_then(|wv| fetch_by_page(wv, tab_id, &link, false).ok());
        match page_got {
            Some(Ok(icon)) => return FetchedIcon { icon: Some(icon), responded: true },
            // сайт ответил странице не иконкой (404) — Core тоже не даст
            Some(Err(true)) => {
                responded = true;
                continue;
            }
            _ => {}
        }
        if let Some(agent) = &agent {
            match crate::favicon::download_for(agent, &link, "", "", Some(page)) {
                Candidate::Icon(icon) => return FetchedIcon { icon: Some(icon), responded: true },
                Candidate::Miss => responded = true,
                _ => {}
            }
        }
    }
    FetchedIcon { icon: None, responded }
}

/// Записать исход сверки с живой страницей в кэш (duopulse-310): Some(data) —
/// значок сменился, строка закладок и таб-бар ждут события.
fn apply_favicon_update(
    history: &crate::history::HistoryStore,
    host: &str,
    cached: Option<&crate::history::FaviconEntry>,
    update: Option<crate::favicon::HintUpdate>,
) -> Option<String> {
    use crate::favicon::HintUpdate;
    let store = |icon: &crate::favicon::Icon| {
        let changed = cached.map_or(true, |c| c.data != icon.data);
        let _ = history.favicon_store(host, icon);
        changed.then(|| icon.data.clone())
    };
    match update {
        Some(HintUpdate::Touch) => {
            let _ = history.favicon_touch(host);
            None
        }
        Some(HintUpdate::Icon(icon)) => store(&icon),
        // иконки не было — негатив не новость: строка и так рисует бейдж
        Some(HintUpdate::Fetched(f)) => match f.icon {
            Some(icon) => store(&icon),
            None => {
                // поздний негатив не затирает значок, который принесла другая
                // попытка (корневые фолбэки и подсказка идут разными нитями)
                if history.favicon_entry(host).map_or(true, |c| c.data.is_empty()) {
                    let _ = history.favicon_put_fetched(host, None, f.responded);
                }
                None
            }
        },
        None => None,
    }
}

/// Сообщение «favicon-payload» (duopulse-339: POST на адрес-маркер через
/// перехватчик запросов) — страница вернула иконку,
/// которую Core попросил её скачать. Доверие как подсказке `<link rel=icon>`:
/// адрес обязан быть однодоменным с САМОЙ вкладкой (адрес вкладки — по данным
/// TabManager, не поле сообщения: init-скрипты и ExecuteScript живут в главном
/// мире страницы, любой её скрипт может прислать такое сообщение); инкогнито —
/// мимо. Ответ получает только ждущая нить (favicon::page_resolve): чужое
/// сообщение ничего не даёт — в кэш пишет она, ключом хоста своей вкладки.
pub(crate) fn favicon_page_payload(app: &AppHandle, tab_id: &str, msg: &serde_json::Value) {
    let manager = app.state::<TabManager>();
    if manager.is_incognito(tab_id) {
        return;
    }
    let Some(href) = msg["href"].as_str() else {
        return;
    };
    let Some(page_url) = manager.url_of(tab_id) else {
        return;
    };
    if !crate::favicon::same_origin(href, &page_url) {
        return;
    }
    let _ = crate::favicon::page_resolve(&format!("{tab_id}\n{href}"), crate::favicon::payload_icon(msg));
}

/// Текущее время, unix-ms (метка сохранения сессии, отсчёт простоя вкладок).
pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Проекция вкладок для session.json (карточка duopulse-096): инкогнито-вкладки
/// не сохраняются — ни URL, ни заголовки (приватность переживает рестарт).
/// Активная инкогнито переносится на ближайшую обычную слева (как браузеры:
/// закрытие приватного окна возвращает туда, откуда пришли), слева обычных
/// нет — на первую обычную; обычных нет совсем — пустая сессия (старт с чистого
/// листа, session::load вернёт None).
fn session_projection(
    tabs: &[TabEntry],
    active: Option<usize>,
) -> (Vec<SessionTab>, Option<usize>) {
    let normal: Vec<usize> = tabs
        .iter()
        .enumerate()
        .filter(|(_, t)| !t.incognito)
        .map(|(i, _)| i)
        .collect();
    if normal.is_empty() {
        return (Vec::new(), None);
    }
    let chosen = match active {
        Some(a) if !tabs[a].incognito => a,
        // активная инкогнито: ближайшая обычная слева, иначе первая обычная
        Some(a) => normal
            .iter()
            .copied()
            .filter(|&i| i < a)
            .max()
            .unwrap_or(normal[0]),
        None => normal[0],
    };
    let out = normal
        .iter()
        .map(|&i| SessionTab {
            url: tabs[i].url.clone(),
            title: tabs[i].title.clone(),
        })
        .collect();
    (out, normal.iter().position(|&i| i == chosen))
}

// --- страница ошибки загрузки (карточка duopulse-048, docs/02 §6.2) -----------
// Значения COREWEBVIEW2_WEB_ERROR_STATUS, участвующие в решениях: числа
// стабильны в API WebView2; словарь живёт здесь, чтобы модуль не зависел от
// виндового крейта (юнит-тесты фильтра гоняются везде).

/// Навигация отменена (Esc, перебита новой) — не ошибка сайта, страницу
/// ошибки не показываем.
const WEB_ERROR_OPERATION_CANCELED: i32 = 14;

/// Соединение оборвано. Им WebView2 завершает навигацию, обратившуюся в
/// загрузку (duopulse-343: пробник показал тот же статус у загрузки прямым
/// якорем) — DownloadStarting при этом приходит позже, когда тело пошло.
const WEB_ERROR_CONNECTION_ABORTED: i32 = 9;


/// Сервер требует HTTP-авторизацию: решает диалог auth (duopulse-148), а не
/// страница ошибки — ошибка показывается только если диалог отменён.
pub(crate) const WEB_ERROR_AUTH_REQUIRED: i32 = 17;

/// Человекочитаемая причина для страницы ошибки (дефолт — «сайт недоступен»).
pub(crate) fn describe_web_error(status: i32) -> &'static str {
    match status {
        1 => "имя в сертификате сайта не совпадает с адресом",
        2 => "сертификат сайта истёк",
        3 | 5 => "сертификат сайта недействителен",
        4 => "сертификат сайта отозван",
        6 => "сервер недоступен",
        7 => "превышено время ожидания ответа",
        8 => "сервер вернул некорректный ответ",
        9 | 12 => "не удаётся подключиться к серверу",
        10 | 11 => "соединение прервано",
        13 => "домен не найден (DNS)",
        15 => "цикл или сбой перенаправления",
        16 => "неожиданная ошибка сети",
        17 => "сервер требует авторизацию",
        18 => "прокси требует авторизацию",
        _ => "сайт недоступен",
    }
}

/// Показывать ли страницу ошибки для завершившейся навигации: только внешние
/// http/https-страницы (внутренние duopulse:// и app-origin бандл не считаются)
/// и только настоящие сбои — отменённая навигация (Esc, перебитая новой) не
/// ошибка сайта.
/// duopulse-343: NavigationCompleted со сбоем после ответа-загрузки — не
/// ошибка сайта (флаг download_nav записи; WebView2 завершает такую навигацию
/// CONNECTION_ABORTED, DownloadStarting приходит позже). Статусы — как у
/// загрузки и отмены; прочий код при живом флаге (например, DNS) — настоящий
/// сбой, страница ошибки как прежде.
fn download_nav_hides_error(download_nav: bool, status: i32) -> bool {
    download_nav && matches!(status, WEB_ERROR_CONNECTION_ABORTED | WEB_ERROR_OPERATION_CANCELED)
}

/// Документ вкладки переживёт сбой навигации (duopulse-157): документ был И у
/// сорвавшейся навигации не было ContentLoading — Chromium не коммитил новую
/// страницу (сброс/обрыв хвостовой навигации YouTube-mix), вкладка остаётся на
/// работающей странице. Был ContentLoading — Chromium закоммитил СВОЮ ERR-страницу
/// или пустоту «вход отменён»: живого документа больше нет.
/// duopulse-344: прежде гейтом служил сам факт «у вкладки когда-либо был
/// документ» (has_document поднимается первым ContentLoading и не сбрасывался) —
/// вкладка с историей не получала страницу ошибки ВООБЩЕ: при сбое до ответа
/// (DNS, отказ, таймаут, отказ прокси, отмена HTTP-авторизации) в webview
/// оставалась сырая ERR-страница Chromium или пустота вместо duopulse://error с
/// «Повторить» (так молча сломались стенды 048 fail-closed и 148 «Отмена»).
/// Код статуса не годится: отказ прокси WebView2 завершает теми же 0 и 9, что и
/// сброс хвостовой навигации, — признак один: был ли ContentLoading у этой навигации.
fn document_kept(has_document: bool, nav_committed: bool) -> bool {
    has_document && !nav_committed
}

fn should_show_error_page(internal: bool, document_kept: bool, url: Option<&Url>, status: i32) -> bool {
    if internal || document_kept || status == WEB_ERROR_OPERATION_CANCELED {
        return false;
    }
    matches!(url.map(|u| u.scheme()), Some("http" | "https"))
}

/// Внутренние страницы duopulse:// (задача 1.4): адрес → имя страницы.
/// Новые страницы добавляются сюда + в роутер src/main.ts.
fn internal_page_name(url: &Url) -> Option<&'static str> {
    match url.host_str()? {
        "history" => Some("history"),
        "newtab" => Some("newtab"), // «Новая вкладка», задача 1.5 (гайд 06 §7)
        "diagnostics" => Some("diagnostics"), // «Диагностика», задача 2.5
        "settings" => Some("settings"), // «Настройки», задача 5.1
        "passwords" => Some("passwords"), // «Пароли», этап 1 duopulse-106
        "apps" => Some("apps"), // «Приложения» (установленные сайты), 243
        "docs" => Some("docs"), // просмотрщик документов Word (.docx), 264
        "viewsource" => Some("viewsource"), // «Код страницы» (правый клик), 301
        "error" => Some("error"),   // страница ошибки загрузки, карточка 048
        "incognito" => Some("incognito"), // стартовая страница инкогнито, 096
        _ => None,
    }
}

/// True, если URL принадлежит app-origin (тот же origin, что у UI-webview
/// «main») — так внутренняя страница отличает свои загрузки от ухода
/// по внешнему адресу (dev: vite-сервер, прод: tauri-протокол).
fn is_app_origin(app: &AppHandle, url: &Url) -> bool {
    app.get_webview("main")
        .and_then(|wv| wv.url().ok())
        .map(|main| main.origin() == url.origin())
        .unwrap_or(false)
}

/// Отложенный старт webview вкладки (duopulse-337) — только внешние адреса
/// сайтов: внутренние страницы грузят App-бандл (обработчики его не
/// обгоняют — сетевых запросов нет), прочие схемы (file://, about:) запросов
/// с заголовками идентичности не несут — стартуют как прежде. Выключатель
/// стендов (A/B, паттерн chrome_identity_enabled): DUOPULSE_DEFERRED_START=0 —
/// прежний старт сразу с адреса.
pub(crate) fn deferred_start(url: &Url, internal: bool) -> bool {
    let enabled = !std::env::var("DUOPULSE_DEFERRED_START")
        .map(|v| v == "0")
        .unwrap_or(false);
    enabled && !internal && matches!(url.scheme(), "http" | "https")
}

/// Общая машинерия контентного webview (duopulse-322 вынесена из
/// build_tab_webview): инициализационные скрипты (язык UI, бейдж M0, горячие
/// клавиши, SPA-трекер, монитор медиа, косметика блокировщика, дефолты
/// субтитров, бандл субтитров, «Пропустить рекламу», закрытие панелей) и
/// файловые загрузки. Потребители — вкладка main-окна и окно приложения
/// (WebviewBuilder, дочерний webview), popup-окно window.open (duopulse-322:
/// WebviewWindowBuilder, самостоятельное окно): у строителей методы с теми же
/// именами, но нет общего трейта — потому макрос. Вкладочные on_page_load /
/// on_document_title_changed (трекинг TabManager) остаются в build_tab_webview.
macro_rules! content_machinery {
    ($b:expr, $app:expr) => {{
        let b = $b;
        let app_for_dl = $app.clone();
        b
        // Chrome-идентичность JS-навигатора (duopulse-325): navigator.userAgentData
        // без «WebView2», тем же брендам, что sec-ch-ua запросов. Заголовки
        // подменяет Core (apply_chrome_identity), но до навигатора нового
        // документа override доходит не всегда (popup-окно, вкладка после
        // смены процесса). Пустая строка — подмена выключена
        // (DUOPULSE_CHROME_IDENTITY=0).
        .initialization_script(crate::chrome_identity_script())
        // HTML5 drag&drop на страницах (duopulse-155): без этого wry ставит
        // свой OLE IDropTarget на HWND webview — перетаскивание мышью внутри
        // страницы (и файловый дроп на контент, content/adapters/file.ts)
        // глохнет курсором «нельзя»; синтетические e2e-DragEvent не ловили.
        .disable_drag_drop_handler()
        // Язык интерфейса (duopulse-136): нужен странице ошибки (App-бандл);
        // на сайтах безвреден — UI-бандл туда не грузится.
        .initialization_script(crate::settings::ui_lang_script(
            &crate::proxy::profile_dir(),
        ))
        // Критерий M0: скрипт выполняется в каждом новом документе
        // (WebView2: AddScriptToExecuteOnDocumentCreatedAsync). Видимость
        // бейджа решает сам скрипт — спрашивает Core по WebMessage
        // (галочка «Диагностика», карточка duopulse-129).
        .initialization_script(crate::CONTENT_INIT_SCRIPT_M0)
        // Горячие клавиши таб-бара в контенте (задача 1.2) — до скриптов
        // страницы, чтобы перехват нельзя было снять.
        .initialization_script(crate::CONTENT_INIT_SCRIPT_HOTKEYS)
        // Трекер SPA-навигации (карточка duopulse-057): pushState/replaceState
        // не порождают загрузки документа — адрес вкладки актуализируется
        // сообщением из страницы (TabManager::on_spa_url).
        .initialization_script(crate::CONTENT_INIT_SCRIPT_URL_WATCH)
        // Монитор медиа для спящего режима (задача 2.3): играет звук/видео —
        // вкладка не усыпляется (сообщение → TabManager::on_media).
        .initialization_script(crate::CONTENT_INIT_SCRIPT_MEDIA)
        // Косметика блокировщика (задача 2.2): селекторы скрытия до отрисовки
        // страницы — ресурс запрашивается у Core сразу после создания
        // документа (content/cosmetic.js → main.rs → PostWebMessage).
        .initialization_script(crate::content_init_script_cosmetic())
        // Дефолты субтитров из настроек (задача 5.1): до бандла субтитров —
        // window.__DUOPULSE_DEFAULTS__ (язык перевода дефолт-набора Alt+D,
        // стиль плашки новых вкладок). Читается при создании каждой вкладки:
        // новые вкладки видят свежесохранённые настройки.
        .initialization_script(crate::settings::content_defaults_script(
            &crate::proxy::profile_dir(),
        ))
        // Бандл субтитров (задача 3.2): детектор <video> + движок cue-таймлайна
        // + оверлей; обнаруженное видео уходит в Core сообщением «video»
        // (main.rs → событие контракта page:video_detected, docs/05 §2).
        .initialization_script(crate::CONTENT_INIT_SCRIPT_SUBTITLES)
        // Кнопка «Пропустить рекламу» (карточка duopulse-076): активна только
        // на watch-страницах YouTube (host-проверка внутри скрипта).
        .initialization_script(crate::CONTENT_INIT_SCRIPT_AD_SKIP)
        // Закрытие панелей хрома кликом (duopulse-090): репорт из документа.
        .initialization_script(crate::CONTENT_INIT_SCRIPT_PANEL_CLOSE)
        // Файловые загрузки (карточка duopulse-158): старт — в настроенный
        // каталог «Загрузки» + события filedl:* (индикатор навбара и секция
        // «Файлы» панели); итог — filedl:finished.
        .on_download(move |wv, event| {
            crate::download::filedl::handle(&app_for_dl, Some(wv.label()), event)
        })
    }};
}
pub(crate) use content_machinery;

/// Сборка webview контентной вкладки: стартовый URL (External сайта; для
/// страницы ошибки — App-бандл, см. show_error_page), content-скрипты (монитор
/// M0 + горячие клавиши таб-бара), аргументы окружения старта, трекинг
/// URL/заголовка. Ещё один потребитель — окно установленного приложения
/// (webapps::window, этап 2 duopulse-249): тот же конструктор даёт app-окну
/// полную машинерию DuoPulse; popup-окна window.open (duopulse-322) собирает
/// popup.rs тем же макросом content_machinery.
pub(crate) fn build_tab_webview(
    app: &AppHandle,
    id: &str,
    start: WebviewUrl,
    incognito: bool,
    app_mode: bool,
) -> WebviewBuilder<tauri::Wry> {
    let app_for_load = app.clone();
    let app_for_title = app.clone();
    let builder = WebviewBuilder::new(id, start);
    // Маркер app-окна (duopulse-255) — ПЕРВЫМ скриптом: content-бандл ниже
    // читает его при старте (кнопка «⋮» меню приложения + Ctrl-зум); после
    // бандла было бы поздно — бандл уже решил, что вкладка обычная.
    let builder = if app_mode {
        builder.initialization_script("window.__DUOPULSE_APP__ = true;")
    } else {
        builder
    };
    // Маркер инкогнито (карточка duopulse-096) — ПЕРВЫМ инициализационным
    // скриптом: контент-скрипты ниже читают его при старте (passwords-fill
    // этапа 2 duopulse-108 гасит сохранение/автозаполнение по нему).
    let builder = if incognito {
        builder.initialization_script("window.__DUOPULSE_INCOGNITO__ = 1;")
    } else {
        builder
    };
    // Общая машинерия контента (скрипты, загрузки) — content_machinery выше.
    let builder = content_machinery!(builder, app);
    builder
        // Аргументы те же, что у UI-webview: окружение WebView2 создаётся
        // первым webview, но дублируем для устойчивости к порядку создания.
        .additional_browser_args(crate::startup_proxy_args())
        .on_page_load(move |wv, payload| {
            // label webview == id вкладки, но берём фактический label —
            // единая правда о источнике события.
            let label = wv.label().to_string();
            app_for_load.state::<TabManager>().on_page_load(
                &app_for_load,
                &label,
                payload.event(),
                payload.url(),
            );
        })
        .on_document_title_changed(move |wv, title| {
            let label = wv.label().to_string();
            app_for_title
                .state::<TabManager>()
                .on_title(&app_for_title, &label, title);
        })
        // Новые окна из страницы (карточка duopulse-057 → duopulse-322):
        // window.open с фичами окна — отдельное popup-окно, связанное с
        // открывшей страницей (opener, имя, postMessage, close); target=_blank
        // и window.open без фич — прежней дорожкой, фоновая вкладка (088).
        // Логика и механика — popup::new_window_handler.
        .on_new_window(crate::popup::new_window_handler(app, id))
}


/// Сборка webview внутренней страницы duopulse:// (задача 1.4): UI-бандл
/// (WebviewUrl::App), горячие клавиши таб-бара работают и на странице,
/// трекинг URL/заголовка тот же (модульный комментарий TabManager).
/// Метка webview задаётся при создании (page-<имя>-N) — SPA определяет по
/// ней страницу (src/main.ts).
fn build_page_webview(id: &str) -> WebviewBuilder<tauri::Wry> {
    let id_for_load = id.to_string();
    let id_for_title = id.to_string();
    WebviewBuilder::new(id, WebviewUrl::App("index.html".into()))
        // HTML5 drag&drop (duopulse-155): OLE-перехватчик wry глушил drag
        // мышью и в контентных webview — выключаем (как у вкладок-сайтов и
        // UI-окна, см. build_tab_webview и main.rs).
        .disable_drag_drop_handler()
        // Язык интерфейса (duopulse-136): до бандла — внутренние страницы
        // переводятся src/i18n по window.__DUOPULSE_UI_LANG__.
        .initialization_script(crate::settings::ui_lang_script(
            &crate::proxy::profile_dir(),
        ))
        .initialization_script(crate::CONTENT_INIT_SCRIPT_HOTKEYS)
        // Те же аргументы окружения, что у UI-webview и вкладок: WebView2 не
        // даёт смешивать environment с разными аргументами на одну папку
        // данных — контроллер не создаётся (0x8007139F).
        .additional_browser_args(crate::startup_proxy_args())
        .on_page_load(move |wv, payload| {
            let label = id_for_load.clone();
            let app = wv.app_handle().clone();
            app.state::<TabManager>()
                .on_page_load(&app, &label, payload.event(), payload.url());
        })
        .on_document_title_changed(move |wv, title| {
            let label = id_for_title.clone();
            let app = wv.app_handle().clone();
            app.state::<TabManager>().on_title(&app, &label, title);
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Реестр внутренних страниц (задача 1.5: добавлена «Новая вкладка»):
    /// duopulse:// распознаётся по хосту, внешние адреса — не внутренние.
    #[test]
    fn internal_pages_registry() {
        assert_eq!(
            internal_page_name(&Url::parse("duopulse://newtab").unwrap()),
            Some("newtab")
        );
        assert_eq!(
            internal_page_name(&Url::parse("duopulse://newtab/").unwrap()),
            Some("newtab")
        );
        assert_eq!(
            internal_page_name(&Url::parse("duopulse://history").unwrap()),
            Some("history")
        );
        assert_eq!(
            internal_page_name(&Url::parse("duopulse://diagnostics").unwrap()),
            Some("diagnostics")
        );
        assert_eq!(
            internal_page_name(&Url::parse("duopulse://settings").unwrap()),
            Some("settings"),
            "страница «Настройки» (задача 5.1)"
        );
        assert_eq!(
            internal_page_name(&Url::parse("https://www.youtube.com/").unwrap()),
            None
        );
        assert_eq!(
            internal_page_name(&Url::parse("duopulse://unknown").unwrap()),
            None
        );
        assert_eq!(
            internal_page_name(&Url::parse("duopulse://error?url=https://x").unwrap()),
            Some("error"),
            "страница ошибки (карточка 048) — внутренняя"
        );
        assert_eq!(
            internal_page_name(&Url::parse("duopulse://docs?src=C%3A%5Cdoc.docx").unwrap()),
            Some("docs"),
            "просмотрщик документов Word с путём в src (duopulse-264) — внутренняя"
        );
        assert_eq!(
            internal_page_name(&Url::parse("duopulse://viewsource?id=42").unwrap()),
            Some("viewsource"),
            "просмотрщик кода страницы со слотом в id (duopulse-301) — внутренняя"
        );
        assert_eq!(
            internal_page_name(&Url::parse("duopulse://incognito").unwrap()),
            Some("incognito"),
            "стартовая страница инкогнито (карточка 096)"
        );
        assert_eq!(
            internal_page_name(&Url::parse("duopulse://apps").unwrap()),
            Some("apps"),
            "«Приложения» (установленные сайты, duopulse-243)"
        );
    }

    /// Черновик вкладки для тестов проекции сессии.
    fn entry(url: &str, incognito: bool) -> TabEntry {
        TabEntry {
            id: String::new(),
            url: url.into(),
            title: None,
            loading: false,
            has_document: false,
            nav_committed: false,
            internal: false,
            lazy: false,
            sleeping: false,
            media_playing: false,
            last_active_ms: 0,
            incognito,
            popup: false,
            start_pending: false,
            download_nav: false,
        }
    }

    /// Родовой about:blank отложенного старта (duopulse-337): запись вкладки
    /// не трогает, флаг снимает первый настоящий документ; вне отложенного
    /// старта about:blank — обычная навигация. Отложенный старт — только
    /// внешние адреса сайтов.
    #[test]
    fn birth_blank_keeps_entry_until_first_document() {
        let blank = Url::parse("about:blank").unwrap();
        let site = Url::parse("https://example.example/").unwrap();
        let mut tab = entry("https://example.example/", false);
        assert!(
            !tab.skip_birth_blank(&blank),
            "без отложенного старта about:blank — обычный документ"
        );
        assert!(deferred_start(&site, false), "адрес сайта — отложенный старт");
        assert!(!deferred_start(&site, true), "внутренняя страница — App-бандл");
        assert!(
            !deferred_start(&Url::parse("file:///C:/video.mp4").unwrap(), false),
            "file:// запросов с заголовками идентичности не несёт"
        );
        assert!(!deferred_start(&blank, false), "about:blank сам по себе — цель вкладки");
        tab.start_pending = true;
        assert!(tab.skip_birth_blank(&blank), "Started родового about:blank — мимо записи");
        assert!(tab.skip_birth_blank(&blank), "Finished родового about:blank — мимо записи");
        assert_eq!(tab.url, "https://example.example/", "адрес вкладки — цель, не about:blank");
        assert!(!tab.has_document, "родовой документ документом вкладки не считается");
        assert!(tab.start_pending, "флаг держится до настоящего документа");
        assert!(!tab.skip_birth_blank(&site), "первый настоящий документ — обычная запись");
        assert!(!tab.start_pending, "флаг снят");
        assert!(
            !tab.skip_birth_blank(&blank),
            "после первого документа about:blank — обычная навигация"
        );
    }

    /// Проекция сессии (карточка duopulse-096): инкогнито-вкладки не
    /// сохраняются, активная инкогнито переносится на ближайшую обычную
    /// слева (нет слева — первая обычная), все инкогнито — пустая сессия.
    #[test]
    fn session_projection_drops_incognito() {
        let tabs = vec![
            entry("https://a.example/", false),
            entry("https://secret.example/", true),
            entry("https://b.example/", false),
            entry("https://c.example/", false),
        ];
        // активная — инкогнито: ближайшая обычная слева (a), инкогнито выпала
        let (out, active) = session_projection(&tabs, Some(1));
        assert_eq!(
            out.iter().map(|t| t.url.as_str()).collect::<Vec<_>>(),
            vec![
                "https://a.example/",
                "https://b.example/",
                "https://c.example/"
            ]
        );
        assert_eq!(active, Some(0));
        // активная — обычная: она и остаётся
        let (_, active) = session_projection(&tabs, Some(2));
        assert_eq!(active, Some(1));
        // инкогнито левее всех обычных: активной становится первая обычная
        let mixed = vec![
            entry("https://x.example/", true),
            entry("https://y.example/", false),
        ];
        let (out, active) = session_projection(&mixed, Some(0));
        assert_eq!(out.len(), 1);
        assert_eq!(active, Some(0));
        // только инкогнито — пустая сессия (свежий старт после рестарта)
        let only = vec![entry("https://x.example/", true)];
        let (out, active) = session_projection(&only, Some(0));
        assert!(out.is_empty());
        assert_eq!(active, None);
    }

    /// Фильтр страницы ошибки (карточка 048): отмена (Esc, перебитая
    /// навигация) и внутренние страницы кнопку/страницу не показывают,
    /// внешние http/https — показывают.
    #[test]
    fn error_page_filters() {
        let site = Url::parse("https://blocked.example/").unwrap();
        // отменённая навигация — не ошибка сайта (критерий карточки)
        assert!(!should_show_error_page(false, false, Some(&site), 14));
        // внутренняя страница / app-origin бандл (в т.ч. повторная ошибка
        // поверх страницы ошибки, пока вкладка не ушла «Повторить»)
        assert!(!should_show_error_page(true, false, Some(&site), 13));
        assert!(!should_show_error_page(true, false, None, 13));
        // не-внешние схемы (tauri:// бандл, file://, about:)
        assert!(!should_show_error_page(
            false,
            false,
            Some(&Url::parse("tauri://localhost/index.html").unwrap()),
            13
        ));
        assert!(!should_show_error_page(false, false, None, 13));
        // настоящий сетевой сбой внешней страницы — показываем
        assert!(should_show_error_page(false, false, Some(&site), 13));
        assert!(should_show_error_page(false, false, Some(&site), 0));
        // duopulse-157: Chromium сохранил прежний документ (у сорвавшейся навигации
        // не было ContentLoading) — сбой хвостовой навигации страницу ошибки не
        // строит, вкладка остаётся на странице
        assert!(document_kept(true, false));
        assert!(!should_show_error_page(false, true, Some(&site), 9));
        assert!(!should_show_error_page(false, true, Some(&site), 10));
        // duopulse-344: вкладка с историей, навигация закоммичена (ContentLoading
        // был) и сорвалась — в webview ERR-страница Chromium или пустота: страница
        // ошибки строится при любом статусе — у отказа прокси код 9 тот же, что у
        // сброса хвостовой навигации, статусом их не отличить
        assert!(!document_kept(true, true));
        assert!(!document_kept(false, false), "документа не было — сохранять нечего");
        for status in [0, 6, 7, 9, 10, 12, 13, WEB_ERROR_AUTH_REQUIRED, 18] {
            assert!(should_show_error_page(false, false, Some(&site), status), "status {status}");
        }
        // отказ по-прежнему не страница: внутренняя вкладка (ошибка поверх
        // страницы ошибки), не-внешняя схема, отменённая навигация
        assert!(!should_show_error_page(true, false, Some(&site), 13));
        assert!(!should_show_error_page(
            false,
            false,
            Some(&Url::parse("tauri://localhost/index.html").unwrap()),
            13
        ));
        assert!(!should_show_error_page(false, false, Some(&site), 14));
    }

    /// duopulse-343: навигация, обратившаяся в загрузку (ответ attachment),
    /// не строит страницу ошибки — WebView2 завершает её CONNECTION_ABORTED,
    /// а DownloadStarting приходит позже: закрытый webview терял загрузку.
    #[test]
    fn download_navigation_hides_error_page() {
        assert!(download_nav_hides_error(true, WEB_ERROR_CONNECTION_ABORTED));
        // ответа-загрузки не было — обрыв соединения остаётся ошибкой сайта
        assert!(!download_nav_hides_error(false, WEB_ERROR_CONNECTION_ABORTED));
        // прочий сбой при живом флаге (DNS, неизвестный) — настоящая ошибка
        assert!(!download_nav_hides_error(true, 13));
        assert!(!download_nav_hides_error(true, 0));
        // флаг записи: свежая вкладка без ответа-загрузки; после ответа и
        // нового NavigationStarting / старта загрузки (clear_download_nav)
        // — как прежде
        let mut tab = entry("https://dl.example/file.bin", false);
        assert!(!tab.download_nav);
        tab.download_nav = true;
        assert!(download_nav_hides_error(tab.download_nav, WEB_ERROR_CONNECTION_ABORTED));
        tab.download_nav = false;
        assert!(!download_nav_hides_error(tab.download_nav, WEB_ERROR_CONNECTION_ABORTED));
    }

    /// Словарь причин: ключевые статусы дают осмысленный текст, неизвестный
    /// код — честный дефолт «сайт недоступен».
    #[test]
    fn error_page_reasons() {
        assert_eq!(describe_web_error(13), "домен не найден (DNS)");
        assert_eq!(describe_web_error(7), "превышено время ожидания ответа");
        assert_eq!(describe_web_error(14), "сайт недоступен");
        assert_eq!(describe_web_error(99), "сайт недоступен");
    }

    /// Свёрнутое окно — нулевой размер (duopulse-195): relayout пропускает
    /// минимизацию (Resized 0×0) и работает на живых размерах.
    #[test]
    fn minimized_window_detection() {
        assert!(minimized_window(LogicalSize::new(0.0, 0.0)));
        assert!(minimized_window(LogicalSize::new(1280.0, 0.0)));
        assert!(minimized_window(LogicalSize::new(0.0, 720.0)));
        assert!(!minimized_window(LogicalSize::new(1280.0, 720.0)));
    }
}

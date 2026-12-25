//! Нативные popup-меню хрома (карточка duopulse-086).
//!
//! Контентные webview вкладок — нативные child-инстансы WebView2, и их
//! композитор всегда рисует поверх HTML UI-webview: z-order дочерних HWND
//! между webview не действует (проверено спайком карточки — свап обёрток
//! WRY_WEBVIEW + hide/show не меняет картинку). Любое выпадающее меню,
//! выезжающее за полосу хрома (84px), физически уходило под страницу —
//! «звёздочка ничего не делает», таб-меню видно было до первого пункта.
//!
//! Отдельный webview-оверлей (окном и child-webview) не состоялся: у окна,
//! созданного скрытым, WebView2 не просыпается на show — чёрный
//! прямоугольник при живом DOM; child-webview не презентует кадры после
//! ресайза. Поэтому меню — нативные popup'ы muda (tauri::menu): системный
//! рендер поверх всех webview, модальность и Escape из коробки.
//!
//! Механика: UI-webview вызывает ui_menu_open {kind, x, y, payload} — Core
//! строит меню (пункты/доступность из payload) и показывает popup у точки
//! (x/y — клиентские логические координаты UI-webview → физические через
//! scale_factor). Выбор пункта приходит в on_menu_event (main.rs) и
//! пересылается событием «menu-action» в UI — транспорт совпадает с
//! прежним оверлеем, фронтенд (tabbar.ts) не зависит от бэкенда.
//! Идентификаторы пунктов: «tab:<act>» и «bmchip:rename:<url>» /
//! «bmchip:delete:<url>» /
//! «bmchip:opentab:<url>» / «bmchip:openwin:<url>» (duopulse-268) /
//! «bmgroup:rename:<id группы>» (строка закладок, duopulse-149/160),
//! «bmbar:newgroup» (правый клик по пустому месту строки, duopulse-160),
//! «bmbar:sort:<режим>» (сортировка чипов строки; duopulse-331 — ещё и
//! подменю «Сортировать закладки» в меню чипа) и
//! «bmgroup:sort:<id группы>:<режим>» (живая сортировка папки) — duopulse-219,
//! а также меню ПАНЕЛИ папки: «bmrow:section» / «bmrow:rename:<url>» /
//! «bmrow:delete:<url>» / «bmrow:opentab:<url>» / «bmrow:openwin:<url>»
//! (duopulse-273 — паритет открытия с чипом строки 268) /
//! «bmsection:new» (duopulse-189) и меню подпапки
//! «bmsub:rename:<id>» / «bmsub:up:<id>» / «bmsub:delete:<id>» (duopulse-242)
//! / «bmsection:sort:<id группы>:<режим>» (живая сортировка открытой папки
//! строкой сортировки панели — меню «bmsort» — и подменю меню пустого места,
//! duopulse-331) — их выбор
//! уходит не в UI-webview, а в панель-webview (emit_to chrome-panel).
//! Содержимое папки строки закладок — панель-webview bmfolder
//! (chrome_panel.rs, duopulse-147): список не сделать нативным меню —
//! drag&drop и подсветка доменов; контекстные меню строк — нативные.
//! Выбор папки звёздочкой (duopulse-328) — тоже панель-webview star
//! (chrome_panel.rs; src/chrome/star-panel.ts): дереву групп нужны отступы
//! и направляющие, нативное меню их не рисует; выбор панель шлёт тем же
//! событием «menu-action».

use serde_json::Value;
use tauri::menu::{CheckMenuItem, ContextMenu, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, Position};

/// Таб-меню: подписи и акселераторы как в разметке index.html (до 086).
/// Инкогнито-пункты — карточка duopulse-096.
const TAB_ITEMS: &[(&str, &str, Option<&str>)] = &[
    ("newtab", "Новая вкладка", Some("Ctrl+T")),
    (
        "newIncognito",
        "Новая вкладка инкогнито",
        Some("Ctrl+Shift+N"),
    ),
    ("duplicate", "Дублировать вкладку", None),
    ("openIncognito", "Открыть копию в инкогнито", None),
    ("sleep", "Усыпить вкладку", None),
    ("close", "Закрыть вкладку", None),
    ("closeOthers", "Закрыть другие вкладки", None),
    ("reopen", "Переоткрыть закрытую", Some("Ctrl+Shift+T")),
];

fn item<R: tauri::Runtime>(
    app: &AppHandle<R>,
    id: &str,
    text: &str,
    enabled: bool,
    accel: Option<&str>,
) -> Result<MenuItem<R>, String> {
    MenuItem::with_id(app, id, text, enabled, accel).map_err(|e| format!("пункт меню: {e}"))
}

/// Меню вкладки: вкладочные действия, недоступные — из payload.disabled.
fn build_tab_menu(app: &AppHandle, payload: &Value) -> Result<Menu<tauri::Wry>, String> {
    let disabled: Vec<String> = payload
        .get("disabled")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(String::from)
                .collect()
        })
        .unwrap_or_default();
    let mut items: Vec<tauri::menu::MenuItem<tauri::Wry>> = Vec::new();
    for (act, label, accel) in TAB_ITEMS {
        items.push(item(
            app,
            &format!("tab:{act}"),
            label,
            !disabled.iter().any(|d| d == act),
            *accel,
        )?);
    }
    let menu = Menu::new(app).map_err(|e| format!("меню: {e}"))?;
    for it in items {
        menu.append(&it).map_err(|e| format!("меню: {e}"))?;
    }
    Ok(menu)
}

/// Режимы сортировки чипов СТРОКИ закладок (duopulse-219): порядок пишется
/// командой UI bmbar_reorder; duopulse-331 — те же пункты подменю
/// «Сортировать закладки» в меню чипа.
const BM_BAR_SORT: &[(&str, &str)] = &[
    ("title", "Сортировать по алфавиту"),
    ("title_desc", "Сортировать по алфавиту (обратный порядок)"),
    ("added", "Сортировать по дате добавления (сначала новые)"),
    ("added_asc", "Сортировать по дате добавления (сначала старые)"),
];

/// Режимы ЖИВОЙ сортировки папки (duopulse-219 — sort_by группы): меню папки
/// строки; duopulse-331 — строка сортировки и меню пустого места панели папки.
const BM_GROUP_SORT: &[(&str, &str)] = &[
    ("manual", "Сортировка: вручную"),
    ("title", "Сортировка: по алфавиту"),
    ("title_desc", "Сортировка: по алфавиту (обратно)"),
    ("added", "Сортировка: по дате (сначала новые)"),
    ("added_asc", "Сортировка: по дате (сначала старые)"),
];

/// Меню закладки строки (duopulse-149: правый клик по чипу — «Переименовать…»,
/// как в Chrome; duopulse-160 — ещё и «Удалить»: жалоба «могу только
/// переименовывать») и папки строки (duopulse-163 — папке тоже «Удалить»:
/// группа удаляется с подгруппами, закладки остаются — семантика страницы
/// управления; строка групп по умолчанию не показывает, Core её не снесёт).
/// Выбранный адрес/ид группы кодируется в id (bmchip:rename:<url> /
/// bmchip:delete:<url> / bmgroup:rename:<id> / bmgroup:delete:<id>) — UI
/// не хранит снапшот, чип ищется по data-url после события.
fn build_bm_item_menu(app: &AppHandle, kind: &str, key: &str) -> Result<Menu<tauri::Wry>, String> {
    let menu = Menu::new(app).map_err(|e| format!("меню: {e}"))?;
    // duopulse-268: закладке — «Открыть в новой вкладке» и «Открыть в новом
    // окне» первыми (как в панели закладок Chrome; жалоба Артёма «где
    // переименовать, удалить — сделай открыть в новом окне и в новой
    // вкладке»). Новое окно — окно приложения без хрома (webapps-механика,
    // без установки): одно окно DuoPulse остаётся, сайт живёт своей
    // вершиной таскбара, как app-окна Chrome.
    if kind == "bmchip" {
        menu.append(&item(
            app,
            &format!("{kind}:opentab:{key}"),
            "Открыть в новой вкладке",
            true,
            None,
        )?)
        .map_err(|e| format!("меню: {e}"))?;
        menu.append(&item(
            app,
            &format!("{kind}:openwin:{key}"),
            "Открыть в новом окне",
            true,
            None,
        )?)
        .map_err(|e| format!("меню: {e}"))?;
        menu.append(&PredefinedMenuItem::separator(app).map_err(|e| format!("меню: {e}"))?)
            .map_err(|e| format!("меню: {e}"))?;
    }
    // duopulse-332 (пожелание Артёма: «чтобы в общем меню было создать раздел
    // и оно появлялось бы ниже того раздела, на котором я нажал правой
    // кнопкой»): папке строки — «Создать раздел…» соседом сразу под ней.
    // Раздел в подпапке и раньше создавался правым кликом по ПУСТОМУ месту
    // панели — «нужно попасть мышкой между закладками — очень сложно»
    if kind == "bmgroup" {
        menu.append(&item(
            app,
            &format!("bmgroup:section:{key}"),
            "Создать раздел…",
            true,
            None,
        )?)
        .map_err(|e| format!("меню: {e}"))?;
        menu.append(&PredefinedMenuItem::separator(app).map_err(|e| format!("меню: {e}"))?)
            .map_err(|e| format!("меню: {e}"))?;
    }
    menu.append(&item(
        app,
        &format!("{kind}:rename:{key}"),
        "Переименовать…",
        true,
        None,
    )?)
    .map_err(|e| format!("меню: {e}"))?;
    let delete_label = if kind == "bmchip" { "Удалить" } else { "Удалить группу" };
    menu.append(&PredefinedMenuItem::separator(app).map_err(|e| format!("меню: {e}"))?)
        .map_err(|e| format!("меню: {e}"))?;
    menu.append(&item(
        app,
        &format!("{kind}:delete:{key}"),
        delete_label,
        true,
        None,
    )?)
    .map_err(|e| format!("меню: {e}"))?;
    // папке — режим сортировки группы (duopulse-219): живой sort_by группы,
    // применяется к содержимому папки на строке, в панели и на странице
    // управления; id несёт и группу, и режим — «bmgroup:sort:<id>:<mode>»
    if kind == "bmgroup" {
        menu.append(&separator(app)?).map_err(|e| format!("меню: {e}"))?;
        for (mode, label) in BM_GROUP_SORT {
            menu.append(&item(
                app,
                &format!("bmgroup:sort:{key}:{mode}"),
                label,
                true,
                None,
            )?)
            .map_err(|e| format!("меню: {e}"))?;
        }
    } else if kind == "bmchip" {
        // duopulse-331 (пожелание Артёма: «добавить возможность в закладках
        // избранного отсортировать по алфавиту по названию — в прямом и обратном
        // порядке»): сортировка чипов строки жила только в меню ПУСТОГО места
        // строки — заполненной строке такого места нет, правый клик по чипу
        // давал только меню закладки. Подменю с теми же режимами (bmbar:sort —
        // порядок пишет UI командой bmbar_reorder).
        let mut modes: Vec<MenuItem<tauri::Wry>> = Vec::new();
        for (mode, label) in BM_BAR_SORT {
            modes.push(item(app, &format!("bmbar:sort:{mode}"), label, true, None)?);
        }
        let refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> =
            modes.iter().map(|i| i as _).collect();
        menu.append(&separator(app)?).map_err(|e| format!("меню: {e}"))?;
        menu.append(&submenu(app, "bmchip:sortmenu", "Сортировать закладки", &refs)?)
            .map_err(|e| format!("меню: {e}"))?;
    }
    Ok(menu)
}

/// Меню пустого места строки закладок (duopulse-160: «нажать правую кнопку
/// и создать новую группу») + сортировка чипов (duopulse-219, пожелание:
/// «отсортировать по алфавиту / в обратной последовательности / по дате
/// добавления»): порядок пишет UI командой bmbar_reorder (безгрупповые чипы
/// усыновляются группой по умолчанию — семантика drag&drop duopulse-147).
fn build_bmbar_menu(app: &AppHandle) -> Result<Menu<tauri::Wry>, String> {
    let menu = Menu::new(app).map_err(|e| format!("меню: {e}"))?;
    menu.append(&item(app, "bmbar:newgroup", "Новая группа…", true, None)?)
        .map_err(|e| format!("меню: {e}"))?;
    menu.append(&PredefinedMenuItem::separator(app).map_err(|e| format!("меню: {e}"))?)
        .map_err(|e| format!("меню: {e}"))?;
    for (mode, label) in BM_BAR_SORT {
        menu.append(&item(
            app,
            &format!("bmbar:sort:{mode}"),
            label,
            true,
            None,
        )?)
        .map_err(|e| format!("меню: {e}"))?;
    }
    Ok(menu)
}

/// Меню строки закладки ПАНЕЛИ папки (duopulse-189): раньше HTML-меню .bm-ctx
/// внутри панель-webview (duopulse-160) — но панель короткой папки (2
/// закладки ≈ 73px) НИЖЕ меню из трёх пунктов (≈ 110px): кламп упирался в
/// потолок, «Удалить закладку» выходил за нижнюю границу панель-webview и
/// прятался за видео вкладки («прячется за видео на Ютубе»). Нативный popup
/// (шаблон 086) живёт системным окном поверх всех webview — обрезки нет в
/// принципе. Состав: «Открыть в новой вкладке» и «Открыть в новом окне»
/// первыми (duopulse-273 — паритет с чипом строки 268: жалоба Артёма
/// «вверху такая кнопка есть, в папочках нету»), затем «Создать раздел…»
/// (если дерево позволяет), «Переименовать…», «Удалить закладку»; адрес —
/// в id пункта, выбор возвращается панель-webview.
fn build_bmrow_menu(app: &AppHandle, payload: &Value) -> Result<Menu<tauri::Wry>, String> {
    let menu = Menu::new(app).map_err(|e| format!("меню: {e}"))?;
    let url = payload.get("url").and_then(Value::as_str).unwrap_or("");
    // duopulse-273: закладке в папке — те же пункты открытия, что чипу строки
    // (268): новая вкладка (tabs_open) и окно приложения без хрома
    // (webapps.open_ephemeral — без установки, как app-окна Chrome).
    menu.append(&item(
        app,
        &format!("bmrow:opentab:{url}"),
        "Открыть в новой вкладке",
        true,
        None,
    )?)
    .map_err(|e| format!("меню: {e}"))?;
    menu.append(&item(
        app,
        &format!("bmrow:openwin:{url}"),
        "Открыть в новом окне",
        true,
        None,
    )?)
    .map_err(|e| format!("меню: {e}"))?;
    menu.append(&PredefinedMenuItem::separator(app).map_err(|e| format!("меню: {e}"))?)
        .map_err(|e| format!("меню: {e}"))?;
    if payload.get("canNest").and_then(Value::as_bool).unwrap_or(false) {
        menu.append(&item(app, "bmrow:section", "Создать раздел…", true, None)?)
            .map_err(|e| format!("меню: {e}"))?;
        menu.append(&PredefinedMenuItem::separator(app).map_err(|e| format!("меню: {e}"))?)
            .map_err(|e| format!("меню: {e}"))?;
    }
    menu.append(&item(
        app,
        &format!("bmrow:rename:{url}"),
        "Переименовать…",
        true,
        None,
    )?)
    .map_err(|e| format!("меню: {e}"))?;
    menu.append(&item(
        app,
        &format!("bmrow:delete:{url}"),
        "Удалить закладку",
        true,
        None,
    )?)
    .map_err(|e| format!("меню: {e}"))?;
    Ok(menu)
}

/// Меню пустого места панели папки (duopulse-173/189): «Создать раздел…»
/// внутри открытой папки — тоже нативное (единый механизм с меню строки,
/// duopulse-189); duopulse-331 — подменю «Сортировка» с режимами открытой
/// папки (пункты те же, что у строки сортировки панели).
fn build_bmsection_menu(app: &AppHandle, payload: &Value) -> Result<Menu<tauri::Wry>, String> {
    let menu = Menu::new(app).map_err(|e| format!("меню: {e}"))?;
    menu.append(&item(app, "bmsection:new", "Создать раздел…", true, None)?)
        .map_err(|e| format!("меню: {e}"))?;
    menu.append(&separator(app)?).map_err(|e| format!("меню: {e}"))?;
    let items = sort_check_items(app, payload)?;
    let refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = items.iter().map(|i| i as _).collect();
    menu.append(&submenu(app, "bmsection:sortmenu", "Сортировка", &refs)?)
        .map_err(|e| format!("меню: {e}"))?;
    Ok(menu)
}

/// Пункты живой сортировки ОТКРЫТОЙ папки (duopulse-331): чекбоксы, текущий
/// режим отмечен; id — «bmsection:sort:<id группы>:<режим>» (payload —
/// группа и её sort_by от панели, которая их только что читала).
fn sort_check_items(
    app: &AppHandle,
    payload: &Value,
) -> Result<Vec<CheckMenuItem<tauri::Wry>>, String> {
    let gid = payload.get("groupId").and_then(Value::as_i64).unwrap_or(-1);
    let current = payload.get("sortBy").and_then(Value::as_str).unwrap_or("manual");
    let mut items = Vec::new();
    for (mode, label) in BM_GROUP_SORT {
        items.push(check(
            app,
            &format!("bmsection:sort:{gid}:{mode}"),
            label,
            *mode == current,
        )?);
    }
    Ok(items)
}

/// Меню СТРОКИ сортировки панели папки (duopulse-331, пожелание Артёма
/// «добавить возможность в закладках избранного отсортировать по алфавиту
/// по названию, в обратной последовательности и прямой»): сортировка с
/// duopulse-219 жила только в правом клике по папке НА СТРОКЕ — в самой
/// панели, где закладки видны списком, её не было. Те же пять режимов.
fn build_bmsort_menu(app: &AppHandle, payload: &Value) -> Result<Menu<tauri::Wry>, String> {
    let menu = Menu::new(app).map_err(|e| format!("меню: {e}"))?;
    for it in sort_check_items(app, payload)? {
        menu.append(&it).map_err(|e| format!("меню: {e}"))?;
    }
    Ok(menu)
}

/// Меню ПОДПАПКИ открытой папки (duopulse-242): раньше правый клик по строке
/// подпапки в панели молчал (или предлагал «Создать раздел…» из меню пустого
/// места), а вытащить подпапку из родителя было НЕЛЬЗЯ никак — ни drag&drop
/// (строки подпапок не были draggable), ни меню. Жалоба Артёма: перетащил
/// папку AI «левее», она зашла внутрь Network, назад не достать. Состав:
/// «Переименовать…» / «Переместить на уровень выше» (group_move в родителя
/// открытой папки — тот самый выход из вложенности, UI зовёт с проверками
/// canGroupMoveTo) / «Удалить папку» (group_remove — с подгруппами,
/// закладки остаются, как у папок строки). id группы — в пункте меню.
fn build_bmsub_menu(app: &AppHandle, payload: &Value) -> Result<Menu<tauri::Wry>, String> {
    let menu = Menu::new(app).map_err(|e| format!("меню: {e}"))?;
    let key = payload
        .get("id")
        .and_then(Value::as_i64)
        .unwrap_or(-1)
        .to_string();
    // duopulse-332: «Создать раздел…» соседом сразу под этой подпапкой (та
    // же папка панели/вылета) — жалоба «очень сложно создать новый раздел в
    // подразделе избранного»
    menu.append(&item(app, &format!("bmsub:section:{key}"), "Создать раздел…", true, None)?)
        .map_err(|e| format!("меню: {e}"))?;
    menu.append(&PredefinedMenuItem::separator(app).map_err(|e| format!("меню: {e}"))?)
        .map_err(|e| format!("меню: {e}"))?;
    menu.append(&item(app, &format!("bmsub:rename:{key}"), "Переименовать…", true, None)?)
        .map_err(|e| format!("меню: {e}"))?;
    menu.append(&item(app, &format!("bmsub:up:{key}"), "Переместить на уровень выше", true, None)?)
        .map_err(|e| format!("меню: {e}"))?;
    menu.append(&PredefinedMenuItem::separator(app).map_err(|e| format!("меню: {e}"))?)
        .map_err(|e| format!("меню: {e}"))?;
    menu.append(&item(app, &format!("bmsub:delete:{key}"), "Удалить папку", true, None)?)
        .map_err(|e| format!("меню: {e}"))?;
    Ok(menu)
}

/// Шаги размера плашки в меню duo (точный размер слайдером — панель/страница
/// настроек; в меню — быстрый выбор, клампы — в content-слое).
const DUO_SCALES: &[i32] = &[75, 100, 125, 150, 175, 200, 250, 300];

fn check<R: tauri::Runtime>(
    app: &AppHandle<R>,
    id: &str,
    text: &str,
    checked: bool,
) -> Result<CheckMenuItem<R>, String> {
    CheckMenuItem::with_id(app, id, text, true, checked, None::<&str>)
        .map_err(|e| format!("пункт меню: {e}"))
}

fn separator<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<PredefinedMenuItem<R>, String> {
    PredefinedMenuItem::separator(app).map_err(|e| format!("меню: {e}"))
}

fn submenu<R: tauri::Runtime>(
    app: &AppHandle<R>,
    id: &str,
    text: &str,
    items: &[&dyn tauri::menu::IsMenuItem<R>],
) -> Result<Submenu<R>, String> {
    Submenu::with_id_and_items(app, id, text, true, items).map_err(|e| format!("подменю: {e}"))
}

/// Меню кнопки duo (карточка duopulse-087: «не могу найти, где настроить
/// языки субтитров и формат плашки» — HTML-панель уходит под страницу, вход
/// в настройки субтитров стал нативным меню поверх webview). Состав:
/// показ набора, языки текущего видео (оригинал/перевод), перевод по
/// умолчанию для новых видео, формат плашки (позиция/размер/вид), сдвиг
/// синхронизации, свои субтитры, ASR, переход на страницу настроек.
/// Варианты и текущие отметки считает UI (payload), здесь — только сборка
/// muda-меню: чекбоксы по флагу current, подменю для списков.
fn build_duo_menu(app: &AppHandle, payload: &Value) -> Result<Menu<tauri::Wry>, String> {
    let menu = Menu::new(app).map_err(|e| format!("меню: {e}"))?;
    let append = |it: &dyn tauri::menu::IsMenuItem<tauri::Wry>| -> Result<(), String> {
        menu.append(it).map_err(|e| format!("меню: {e}"))
    };

    let enabled = payload
        .get("enabled")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let has_video = payload
        .get("hasVideo")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    append(
        &CheckMenuItem::with_id(
            app,
            "duo:toggle",
            "Показ субтитров",
            true,
            enabled,
            Some("Alt+D"),
        )
        .map_err(|e| format!("пункт меню: {e}"))?,
    )?;

    // --- языки текущего видео: оригинал и перевод (подменю, ✓ текущий)
    let from: Vec<Value> = payload
        .get("from")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let to: Vec<Value> = payload
        .get("to")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if !from.is_empty() || !to.is_empty() {
        append(&separator(app)?)?;
    }
    if !from.is_empty() {
        let mut items: Vec<CheckMenuItem<tauri::Wry>> = Vec::new();
        for (i, f) in from.iter().enumerate() {
            items.push(check(
                app,
                &format!("duo:from:{i}"),
                f.get("name").and_then(Value::as_str).unwrap_or("?"),
                f.get("current").and_then(Value::as_bool).unwrap_or(false),
            )?);
        }
        let refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> =
            items.iter().map(|i| i as _).collect();
        append(&submenu(app, "duo-from", "Язык видео", &refs)?)?;
    }
    if !to.is_empty() {
        // «Нет» и платформенные — до разделителя, облачные — после
        let (mut head, mut cloud): (
            Vec<CheckMenuItem<tauri::Wry>>,
            Vec<CheckMenuItem<tauri::Wry>>,
        ) = (Vec::new(), Vec::new());
        for (i, t) in to.iter().enumerate() {
            let item = check(
                app,
                &format!("duo:to:{i}"),
                t.get("name").and_then(Value::as_str).unwrap_or("?"),
                t.get("current").and_then(Value::as_bool).unwrap_or(false),
            )?;
            if t.get("group").and_then(Value::as_str) == Some("cloud") {
                cloud.push(item);
            } else {
                head.push(item);
            }
        }
        let sep = (!cloud.is_empty()).then(|| separator(app)).transpose()?;
        let mut refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> =
            head.iter().map(|i| i as _).collect();
        if let Some(s) = &sep {
            refs.push(s);
        }
        for it in &cloud {
            refs.push(it);
        }
        append(&submenu(app, "duo-to", "Перевод", &refs)?)?;
    }

    // --- перевод по умолчанию для новых видео (settings.subtitles)
    let def_langs: Vec<Value> = payload
        .get("defLangs")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if !def_langs.is_empty() {
        let mut items: Vec<CheckMenuItem<tauri::Wry>> = Vec::new();
        let def = payload.get("defLang").and_then(Value::as_str).unwrap_or("");
        for l in &def_langs {
            let code = l.get("code").and_then(Value::as_str).unwrap_or("");
            let name = l.get("name").and_then(Value::as_str).unwrap_or(code);
            items.push(check(
                app,
                &format!("duo:deflang:{code}"),
                &format!("{name} ({code})"),
                code == def,
            )?);
        }
        let refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> =
            items.iter().map(|i| i as _).collect();
        append(&submenu(
            app,
            "duo-deflang",
            "Перевод по умолчанию (новые видео)",
            &refs,
        )?)?;
    }

    // --- формат плашки: перестановка строк, позиция, размер, вид, шрифт,
    // --- палитры цветов (duopulse-181: быстрые правки, эффект сразу на видео)
    append(&separator(app)?)?;
    let style = payload.get("style").cloned().unwrap_or_default();
    append(&check(
        app,
        "duo:swap",
        "Оригинал и перевод местами",
        style
            .get("swapRows")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    )?)?;
    // duopulse-312: рамка вокруг строк — сплошной фон и обводка по кругу,
    // субтитры заметны на фоне титров в самом видео.
    // Нет поля (старый бандл) — дефолт вида: выкл (duopulse-318).
    append(&check(
        app,
        "duo:frame",
        "Плотная рамка вокруг субтитров",
        style
            .get("plateFrame")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    )?)?;
    let position = style
        .get("position")
        .and_then(Value::as_str)
        .unwrap_or("bottom");
    let mut pos_items: Vec<CheckMenuItem<tauri::Wry>> = Vec::new();
    for (pos, label) in [("bottom", "Низ"), ("top", "Верх")] {
        pos_items.push(check(
            app,
            &format!("duo:pos:{pos}"),
            label,
            position == pos,
        )?);
    }
    let pos_refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> =
        pos_items.iter().map(|i| i as _).collect();
    append(&submenu(app, "duo-pos", "Позиция плашки", &pos_refs)?)?;

    let scale = style
        .get("fontScalePct")
        .and_then(Value::as_i64)
        .unwrap_or(100) as i32;
    let mut scale_items: Vec<CheckMenuItem<tauri::Wry>> = Vec::new();
    for pct in DUO_SCALES {
        scale_items.push(check(
            app,
            &format!("duo:scale:{pct}"),
            &format!("{pct}%"),
            *pct == scale,
        )?);
    }
    let scale_refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> =
        scale_items.iter().map(|i| i as _).collect();
    append(&submenu(app, "duo-scale", "Размер плашки", &scale_refs)?)?;

    let look = style.get("look").and_then(Value::as_str);
    let mut look_items: Vec<CheckMenuItem<tauri::Wry>> = Vec::new();
    for p in payload
        .get("lookPresets")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
    {
        let id = p.get("id").and_then(Value::as_str).unwrap_or("");
        let label = p.get("label").and_then(Value::as_str).unwrap_or(id);
        look_items.push(check(
            app,
            &format!("duo:look:{id}"),
            label,
            look == Some(id),
        )?);
    }
    look_items.push(check(
        app,
        "duo:look:custom",
        "Свои (точные — на странице настроек)",
        look.is_none(),
    )?);
    let look_refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> =
        look_items.iter().map(|i| i as _).collect();
    append(&submenu(app, "duo-look", "Вид плашки", &look_refs)?)?;

    // Гарнитура (duopulse-181): список — payload fonts, текущая — ✓.
    let font = style
        .get("fontFamily")
        .and_then(Value::as_str)
        .unwrap_or("Inter");
    let mut font_items: Vec<CheckMenuItem<tauri::Wry>> = Vec::new();
    for f in payload
        .get("fonts")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
    {
        let id = f.get("id").and_then(Value::as_str).unwrap_or("");
        let label = f.get("label").and_then(Value::as_str).unwrap_or(id);
        font_items.push(check(app, &format!("duo:font:{id}"), label, id == font)?);
    }
    if !font_items.is_empty() {
        let font_refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> =
            font_items.iter().map(|i| i as _).collect();
        append(&submenu(app, "duo-font", "Шрифт плашки", &font_refs)?)?;
    }

    // Палитры цветов строк (duopulse-181): быстрая смена цвета оригинала/
    // перевода без похода в настройки; точная пипетка — полная панель duo.
    let palette: Vec<Value> = payload
        .get("colorPalette")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if !palette.is_empty() {
        for (field, title) in [("orig", "Цвет оригинала"), ("tr", "Цвет перевода")] {
            let current = style
                .get(if field == "orig" {
                    "originalColor"
                } else {
                    "translationColor"
                })
                .and_then(Value::as_str)
                .unwrap_or("");
            let mut items: Vec<CheckMenuItem<tauri::Wry>> = Vec::new();
            for c in &palette {
                let hex = c.get("hex").and_then(Value::as_str).unwrap_or("");
                let label = c.get("label").and_then(Value::as_str).unwrap_or(hex);
                items.push(check(
                    app,
                    &format!("duo:color:{field}:{hex}"),
                    label,
                    hex == current,
                )?);
            }
            let refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> =
                items.iter().map(|i| i as _).collect();
            append(&submenu(app, &format!("duo-color-{field}"), title, &refs)?)?;
        }
    }

    // --- синхронизация: шаг слайдера панели 100 мс, здесь по 0,5 с
    let mut off_items: Vec<MenuItem<tauri::Wry>> = Vec::new();
    for (delta, label) in [
        (-500, "Раньше на 0,5 с"),
        (0, "Сброс (0 с)"),
        (500, "Позже на 0,5 с"),
    ] {
        off_items.push(
            MenuItem::with_id(
                app,
                &format!("duo:offset:{delta}"),
                label,
                true,
                None::<&str>,
            )
            .map_err(|e| format!("пункт меню: {e}"))?,
        );
    }
    let off_refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> =
        off_items.iter().map(|i| i as _).collect();
    append(&submenu(
        app,
        "duo-offset",
        "Синхронизация (сдвиг субтитров)",
        &off_refs,
    )?)?;

    // --- свои субтитры / ASR / полный вход в настройки
    append(&separator(app)?)?;
    append(
        &MenuItem::with_id(
            app,
            "duo:file",
            "Свои субтитры… (.srt / .vtt / .ass)",
            has_video,
            None::<&str>,
        )
        .map_err(|e| format!("пункт меню: {e}"))?,
    )?;
    append(
        &MenuItem::with_id(
            app,
            "duo:asr",
            "Распознать речь (ASR)…",
            has_video,
            None::<&str>,
        )
        .map_err(|e| format!("пункт меню: {e}"))?,
    )?;
    append(&separator(app)?)?;
    // Полная панель duo (карточка 090): все контролы набора/стиля — в popup-окне
    // над webview; пункт из 087 остаётся быстрым входом.
    append(
        &MenuItem::with_id(
            app,
            "duo:panel",
            "Полная панель субтитров…",
            true,
            None::<&str>,
        )
        .map_err(|e| format!("пункт меню: {e}"))?,
    )?;
    append(
        &MenuItem::with_id(
            app,
            "duo:settings",
            "Все настройки субтитров…",
            true,
            None::<&str>,
        )
        .map_err(|e| format!("пункт меню: {e}"))?,
    )?;
    Ok(menu)
}

/// Панельный webview, открывший последнее меню папки (панель bmfolder или её
/// вылет подпапки — duopulse-313): выбор пункта уходит туда же (emit_action).
static MENU_CALLER: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// Показать popup-меню у точки (x/y — клиентские логические координаты
/// UI-webview). Модально: команда ждёт закрытия в отдельном потоке.
/// Вызов из панель-webview (bmfolder, duopulse-189): x/y приходят ЛОКАЛЬНЫМИ
/// координатами панели — переводим в клиентские окна, прибавляя фактическую
/// позицию панель-webview (Core клампил её при создании — фронт про сдвиг
/// не знает); UI-webview занимает всю клиентскую область окна, так что
/// клиентские координаты окна и UI-webview совпадают.
#[tauri::command]
pub async fn ui_menu_open(
    app: AppHandle,
    webview: tauri::Webview,
    kind: String,
    x: f64,
    y: f64,
    payload: Option<Value>,
) -> Result<(), String> {
    let payload = payload.unwrap_or(Value::Null);
    let menu = match kind.as_str() {
        "tab" => build_tab_menu(&app, &payload)?,
        "duo" => build_duo_menu(&app, &payload)?,
        "bmchip" => build_bm_item_menu(
            &app,
            "bmchip",
            payload.get("url").and_then(Value::as_str).unwrap_or(""),
        )?,
        "bmgroup" => build_bm_item_menu(
            &app,
            "bmgroup",
            &payload
                .get("id")
                .and_then(Value::as_i64)
                .unwrap_or(-1)
                .to_string(),
        )?,
        "bmbar" => build_bmbar_menu(&app)?,
        "bmrow" => build_bmrow_menu(&app, &payload)?,
        "bmsection" => build_bmsection_menu(&app, &payload)?,
        "bmsort" => build_bmsort_menu(&app, &payload)?,
        "bmsub" => build_bmsub_menu(&app, &payload)?,
        other => return Err(format!("неизвестное меню: {other}")),
    };
    let window = app.get_window("main").ok_or("окно main не найдено")?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    // панель-webview bmfolder И её вылет подпапки (duopulse-313): локальные
    // координаты + позиция самого вызывающего webview
    let from_panel = webview.label() == crate::chrome_panel::PANEL_WEBVIEW
        || webview.label() == crate::chrome_panel::SUB_WEBVIEW;
    let (x, y) = if from_panel {
        *MENU_CALLER.lock().unwrap() = Some(webview.label().to_string());
        let pos = webview.position().map_err(|e| e.to_string())?;
        (x + pos.x as f64 / scale, y + pos.y as f64 / scale)
    } else {
        (x, y)
    };
    // Позиция попапа — КЛИЕНТСКИЕ координаты окна: tauri передаёт точку в
    // muda, а muda сам приводит её по hwnd_dpi и делает ClientToScreen
    // (show_context_menu). Раньше прибавляли inner_position() (экранный ноль
    // клиентской области) — muda прибавлял его через ClientToScreen ещё раз,
    // и меню уезжало ниже/правее клика на позицию окна на экране
    // («сантиметра на три ниже», duopulse-163). Physical с масштабом
    // scale_factor окна самосогласован в любом DPI-контексте процесса.
    let px = tauri::PhysicalPosition::new((x * scale).round() as i32, (y * scale).round() as i32);
    // popup модален (TrackPopupMenu) — не занимаем поток IPC
    tauri::async_runtime::spawn_blocking(move || menu.popup_at(window, Position::Physical(px)))
        .await
        .map_err(|e| format!("popup: {e}"))?
        .map_err(|e| format!("popup: {e}"))?;
    Ok(())
}

/// Переслать выбор пункта в UI (подписка main.rs на on_menu_event).
pub fn emit_action(app: &AppHandle, id: &str) {
    use tauri::Emitter;
    // «tab:<act>» / «duo:<act>[:<парам>]»
    let action = if let Some(act) = id.strip_prefix("tab:") {
        serde_json::json!({ "menu": "tab", "act": act })
    } else if let Some(url) = id.strip_prefix("bmchip:rename:") {
        serde_json::json!({ "menu": "bmchip", "act": "rename", "url": url })
    } else if let Some(url) = id.strip_prefix("bmchip:delete:") {
        serde_json::json!({ "menu": "bmchip", "act": "delete", "url": url })
    } else if let Some(url) = id.strip_prefix("bmchip:opentab:") {
        serde_json::json!({ "menu": "bmchip", "act": "opentab", "url": url })
    } else if let Some(url) = id.strip_prefix("bmchip:openwin:") {
        serde_json::json!({ "menu": "bmchip", "act": "openwin", "url": url })
    } else if let Some(g) = id.strip_prefix("bmgroup:rename:") {
        serde_json::json!({ "menu": "bmgroup", "act": "rename", "groupId": g.parse::<i64>().unwrap_or(-1) })
    } else if let Some(g) = id.strip_prefix("bmgroup:delete:") {
        serde_json::json!({ "menu": "bmgroup", "act": "delete", "groupId": g.parse::<i64>().unwrap_or(-1) })
    } else if let Some(g) = id.strip_prefix("bmgroup:section:") {
        // duopulse-332: раздел соседом сразу под папкой строки
        serde_json::json!({ "menu": "bmgroup", "act": "section", "groupId": g.parse::<i64>().unwrap_or(-1) })
    } else if let Some(rest) = id.strip_prefix("bmgroup:sort:") {
        // duopulse-219: «bmgroup:sort:<id группы>:<режим>» — живая сортировка
        // группы (group_set_sort); порядок аргументов не путать с bmbar:sort
        let (g, mode) = rest.split_once(':').unwrap_or((rest, ""));
        serde_json::json!({
            "menu": "bmgroup", "act": "sort",
            "groupId": g.parse::<i64>().unwrap_or(-1), "sortBy": mode
        })
    } else if let Some(mode) = id.strip_prefix("bmbar:sort:") {
        serde_json::json!({ "menu": "bmbar", "act": "sort", "sortBy": mode })
    } else if id == "bmbar:newgroup" {
        serde_json::json!({ "menu": "bmbar", "act": "newgroup" })
    } else if id == "bmrow:section" {
        serde_json::json!({ "menu": "bmrow", "act": "section" })
    } else if let Some(url) = id.strip_prefix("bmrow:rename:") {
        serde_json::json!({ "menu": "bmrow", "act": "rename", "url": url })
    } else if let Some(url) = id.strip_prefix("bmrow:delete:") {
        serde_json::json!({ "menu": "bmrow", "act": "delete", "url": url })
    } else if let Some(url) = id.strip_prefix("bmrow:opentab:") {
        // duopulse-273: паритет с bmchip (268) — «открыть в новой вкладке /
        // новом окне» и у закладок внутри папок (выбор — в панель-webview)
        serde_json::json!({ "menu": "bmrow", "act": "opentab", "url": url })
    } else if let Some(url) = id.strip_prefix("bmrow:openwin:") {
        serde_json::json!({ "menu": "bmrow", "act": "openwin", "url": url })
    } else if let Some(rest) = id.strip_prefix("bmsection:sort:") {
        // duopulse-331: «bmsection:sort:<id группы>:<режим>» — живая
        // сортировка открытой папки (панель зовёт group_set_sort)
        let (g, mode) = rest.split_once(':').unwrap_or((rest, ""));
        serde_json::json!({
            "menu": "bmsection", "act": "sort",
            "groupId": g.parse::<i64>().unwrap_or(-1), "sortBy": mode
        })
    } else if let Some(rest) = id.strip_prefix("bmsection:sort:") {
        // duopulse-331: «bmsection:sort:<id группы>:<режим>» — живая
        // сортировка открытой папки (панель зовёт group_set_sort)
        let (g, mode) = rest.split_once(':').unwrap_or((rest, ""));
        serde_json::json!({
            "menu": "bmsection", "act": "sort",
            "groupId": g.parse::<i64>().unwrap_or(-1), "sortBy": mode
        })
    } else if id == "bmsection:new" {
        serde_json::json!({ "menu": "bmsection", "act": "section" })
    } else if let Some(g) = id.strip_prefix("bmsub:section:") {
        // duopulse-332: раздел соседом сразу под подпапкой панели/вылета
        serde_json::json!({ "menu": "bmsub", "act": "section", "groupId": g.parse::<i64>().unwrap_or(-1) })
    } else if let Some(g) = id.strip_prefix("bmsub:rename:") {
        serde_json::json!({ "menu": "bmsub", "act": "rename", "groupId": g.parse::<i64>().unwrap_or(-1) })
    } else if let Some(g) = id.strip_prefix("bmsub:up:") {
        serde_json::json!({ "menu": "bmsub", "act": "up", "groupId": g.parse::<i64>().unwrap_or(-1) })
    } else if let Some(g) = id.strip_prefix("bmsub:delete:") {
        serde_json::json!({ "menu": "bmsub", "act": "delete", "groupId": g.parse::<i64>().unwrap_or(-1) })
    } else if let Some(rest) = id.strip_prefix("duo:") {
        let (act, param) = rest.split_once(':').unwrap_or((rest, ""));
        match act {
            // индексы — в payload, с которым меню построено (duo.ts хранит снапшот)
            "toggle" => serde_json::json!({ "menu": "duo", "act": "toggle" }),
            "from" | "to" => serde_json::json!({
                "menu": "duo", "act": act,
                "index": param.parse::<usize>().unwrap_or(usize::MAX),
            }),
            "deflang" => serde_json::json!({ "menu": "duo", "act": "deflang", "lang": param }),
            "pos" => serde_json::json!({ "menu": "duo", "act": "pos", "pos": param }),
            "scale" => serde_json::json!({
                "menu": "duo", "act": "scale",
                "pct": param.parse::<i32>().unwrap_or(100),
            }),
            "look" => serde_json::json!({ "menu": "duo", "act": "look", "look": param }),
            // duopulse-181: перестановка строк, гарнитура, быстрые цвета
            "swap" | "frame" => serde_json::json!({ "menu": "duo", "act": act }),
            "font" => serde_json::json!({ "menu": "duo", "act": "font", "family": param }),
            "color" => {
                // param: "<orig|tr>:#rrggbb"
                let (fld, hex) = param.split_once(':').unwrap_or(("", ""));
                serde_json::json!({ "menu": "duo", "act": "color", "field": fld, "value": hex })
            }
            "offset" => serde_json::json!({
                "menu": "duo", "act": "offset",
                "deltaMs": param.parse::<i64>().unwrap_or(0),
            }),
            "file" => serde_json::json!({ "menu": "duo", "act": "file" }),
            "asr" => serde_json::json!({ "menu": "duo", "act": "asr" }),
            "panel" => serde_json::json!({ "menu": "duo", "act": "panel" }),
            "settings" => serde_json::json!({ "menu": "duo", "act": "settings" }),
            _ => return,
        }
    } else {
        return;
    };
    // duopulse-332: «menu-action» доходит ВООБЩЕ всем webview с listen()
    // (Tauri: слушатель с целью Any получает любое событие с этим именем —
    // emit_to конкретного webview его не отсекает). При открытой панели И
    // вылете пункт меню вылета исполнялся в обеих: раздел создавался дважды
    // («подпапка уже есть»), откат ошибки перерисовывал вылет и закрывал поле
    // имени; «Открыть в новой вкладке» из вылета открывал две вкладки.
    // Подписываем действие меткой webview, открывшего меню (caller) —
    // исполняет только он.
    let mut action = action;
    if let Some(label) = MENU_CALLER.lock().unwrap().clone() {
        if let Some(obj) = action.as_object_mut() {
            obj.insert("caller".into(), Value::String(label));
        }
    }
    // Меню панели папки (duopulse-189; bmsub — duopulse-242) открывается
    // ТОЛЬКО из панель-webview
    // — выбор уходит туда; UI-webview такие события не ждёт (его обработчики
    // switch-ят по menu и неизвестный вид молча пропустят, но и слать незачем).
    if matches!(
        action.get("menu").and_then(Value::as_str),
        Some("bmrow") | Some("bmsection") | Some("bmsub")
    ) {
        // меню открыли из панели или из её вылета (duopulse-313) — туда и выбор
        let label = MENU_CALLER
            .lock()
            .unwrap()
            .clone()
            .unwrap_or_else(|| crate::chrome_panel::PANEL_WEBVIEW.to_string());
        let _ = app.emit_to(
            tauri::EventTarget::Webview { label },
            "menu-action",
            &action,
        );
        return;
    }
    let _ = app.emit_to("main", "menu-action", &action);
}

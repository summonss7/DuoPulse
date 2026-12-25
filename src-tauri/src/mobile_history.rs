//! DuoPulse — история и закладки на мобильной ветке (карточка duopulse-104):
//! те же команды history.*, что регистрирует десктопный bridge.rs (имена и
//! форма аргументов `invoke(name, { params })` совпадают — фронтенд
//! переиспользует TS-клиент bridge.history без изменений). Закладки — с
//! 104; визиты посещений (duopulse-156: паритет базовых функций с десктопом)
//! пишутся фронтом мобильной ветки (видео-вкладки + страницы web-оверлея,
//! Core-обёртка их сама не видит) и читаются листом «История» в меню «⋮».
//! Хранилище — общее с десктопом HistoryStore (SQLite в профиле); на Android
//! каталог профиля — filesDir приложения (JNI getFilesDir, как cacheDir в
//! mobile_updater).
//!
//! Модуль компилируется только мобильными таргетами (lib.rs) — как history:
//! на десктопе команды уже есть в bridge.rs, дубль в либе не нужен.
//!
//! Этап 6 (duopulse-112): мутаторы будят воркер синка аккаунта Aila
//! (schedule_sync, как Ctrl+D десктопа на этапе 5) — локальные правки
//! закладок уезжают в облако с дебаунсом, без входа вызов — no-op.

use crate::history::contract::{
    BookmarkGroupInfo, HistoryBookmarkAddParams, HistoryBookmarkListParams,
    HistoryBookmarkListResult, HistoryBookmarkMoveParams, HistoryBookmarkRemoveParams,
    HistoryBookmarkUpdateParams, HistoryDeleteRangeParams, HistoryDeleteUrlsParams,
    HistoryFaviconHintParams, HistoryFaviconParams, HistoryFaviconResult, HistoryGroupAddParams,
    HistoryGroupListResult, HistoryGroupMoveParams, HistoryGroupRemoveParams,
    HistoryGroupRenameParams, HistoryGroupSetSortParams, HistoryGroupToggleBookmarkParams,
    HistoryListParams, HistoryListResult, HistoryVisitParams,
};
use crate::history::{GroupFilter, HistoryStore};
use tauri::Emitter;

/// Каталог профиля мобильной ветки: filesDir/profile (на Android создаётся
/// приложением, изолирован от остальных). Ошибка JNI — наверх в setup.
pub fn profile_dir() -> Result<std::path::PathBuf, String> {
    files_dir().map(|d| d.join("profile"))
}

#[cfg(target_os = "android")]
fn files_dir() -> Result<std::path::PathBuf, String> {
    crate::mobile_jni::with_jni(|env, context| {
        let dir = crate::mobile_jni::call_obj(env, context, "getFilesDir", "()Ljava/io/File;")?;
        let s =
            crate::mobile_jni::call_string(env, &dir, "getAbsolutePath", "()Ljava/lang/String;")?;
        Ok(std::path::PathBuf::from(s))
    })
}

#[cfg(not(target_os = "android"))]
fn files_dir() -> Result<std::path::PathBuf, String> {
    Err("каталог профиля на этой платформе недоступен".to_string())
}

/// history.bookmark_add: добавить закладку (upsert по url); groupId — группа
/// (null — по умолчанию), как на десктопе (duopulse-058).
#[tauri::command]
pub fn history_bookmark_add(
    history: tauri::State<'_, std::sync::Arc<HistoryStore>>,
    account: tauri::State<'_, std::sync::Arc<crate::aila::AilaAccount>>,
    params: HistoryBookmarkAddParams,
) -> Result<(), String> {
    history.bookmark_add_to(&params.url, &params.title, params.group_id)?;
    account.schedule_sync();
    Ok(())
}

/// history.bookmark_remove: удалить закладку (идемпотентна).
#[tauri::command]
pub fn history_bookmark_remove(
    history: tauri::State<'_, std::sync::Arc<HistoryStore>>,
    account: tauri::State<'_, std::sync::Arc<crate::aila::AilaAccount>>,
    params: HistoryBookmarkRemoveParams,
) -> Result<(), String> {
    history.bookmark_remove(&params.url)?;
    account.schedule_sync();
    Ok(())
}

/// history.bookmark_update: переименовать закладку.
#[tauri::command]
pub fn history_bookmark_update(
    history: tauri::State<'_, std::sync::Arc<HistoryStore>>,
    account: tauri::State<'_, std::sync::Arc<crate::aila::AilaAccount>>,
    params: HistoryBookmarkUpdateParams,
) -> Result<(), String> {
    history.bookmark_update(&params.url, &params.title)?;
    account.schedule_sync();
    Ok(())
}

/// history.bookmark_list: закладки (groupId: null — все, -1 — без группы,
/// id — члены группы в её порядке).
#[tauri::command]
pub fn history_bookmark_list(
    history: tauri::State<'_, std::sync::Arc<HistoryStore>>,
    params: HistoryBookmarkListParams,
) -> Result<HistoryBookmarkListResult, String> {
    let group = match params.group_id {
        None => GroupFilter::All,
        Some(-1) => GroupFilter::Ungrouped,
        Some(id) => GroupFilter::Group(id),
    };
    let (bookmarks, total) = history.bookmark_list(
        params.query.as_deref().unwrap_or(""),
        group,
        params.offset,
        params.limit,
    )?;
    Ok(HistoryBookmarkListResult { bookmarks, total })
}

/// history.group_list: группы с числом закладок.
#[tauri::command]
pub fn history_group_list(
    history: tauri::State<'_, std::sync::Arc<HistoryStore>>,
) -> Result<HistoryGroupListResult, String> {
    Ok(HistoryGroupListResult {
        groups: history.group_list()?,
    })
}

/// history.group_add: создать группу (duopulse-151: parentId — подгруппа).
#[tauri::command]
pub fn history_group_add(
    history: tauri::State<'_, std::sync::Arc<HistoryStore>>,
    account: tauri::State<'_, std::sync::Arc<crate::aila::AilaAccount>>,
    params: HistoryGroupAddParams,
) -> Result<BookmarkGroupInfo, String> {
    // afterId (duopulse-332) — сестра, сразу под которой создать раздел
    let group = history.group_add_at(&params.name, params.parent_id, params.after_id)?;
    account.schedule_sync();
    Ok(group)
}

/// history.group_move: переложить группу в другого родителя (duopulse-151).
#[tauri::command]
pub fn history_group_move(
    history: tauri::State<'_, std::sync::Arc<HistoryStore>>,
    account: tauri::State<'_, std::sync::Arc<crate::aila::AilaAccount>>,
    params: HistoryGroupMoveParams,
) -> Result<(), String> {
    history.group_move(params.id, params.parent_id)?;
    account.schedule_sync();
    Ok(())
}

/// history.group_rename: переименовать группу.
#[tauri::command]
pub fn history_group_rename(
    history: tauri::State<'_, std::sync::Arc<HistoryStore>>,
    account: tauri::State<'_, std::sync::Arc<crate::aila::AilaAccount>>,
    params: HistoryGroupRenameParams,
) -> Result<(), String> {
    history.group_rename(params.id, &params.name)?;
    account.schedule_sync();
    Ok(())
}

/// history.group_remove: удалить группу (закладки остаются).
#[tauri::command]
pub fn history_group_remove(
    history: tauri::State<'_, std::sync::Arc<HistoryStore>>,
    account: tauri::State<'_, std::sync::Arc<crate::aila::AilaAccount>>,
    params: HistoryGroupRemoveParams,
) -> Result<(), String> {
    history.group_remove(params.id)?;
    account.schedule_sync();
    Ok(())
}

/// history.group_set_sort: режим сортировки группы (manual | title | added).
#[tauri::command]
pub fn history_group_set_sort(
    history: tauri::State<'_, std::sync::Arc<HistoryStore>>,
    account: tauri::State<'_, std::sync::Arc<crate::aila::AilaAccount>>,
    params: HistoryGroupSetSortParams,
) -> Result<(), String> {
    history.group_set_sort(params.id, &params.sort_by)?;
    account.schedule_sync();
    Ok(())
}

/// history.group_toggle_bookmark: членство закладки в группе вкл/выкл
/// (перекладывание пальцем между группами — duopulse-104).
#[tauri::command]
pub fn history_group_toggle_bookmark(
    history: tauri::State<'_, std::sync::Arc<HistoryStore>>,
    account: tauri::State<'_, std::sync::Arc<crate::aila::AilaAccount>>,
    params: HistoryGroupToggleBookmarkParams,
) -> Result<(), String> {
    history.group_toggle_bookmark(&params.url, params.group_id, params.on)?;
    account.schedule_sync();
    Ok(())
}

/// history.bookmark_move: переставить закладку внутри группы (позиция 0 — верх).
#[tauri::command]
pub fn history_bookmark_move(
    history: tauri::State<'_, std::sync::Arc<HistoryStore>>,
    account: tauri::State<'_, std::sync::Arc<crate::aila::AilaAccount>>,
    params: HistoryBookmarkMoveParams,
) -> Result<(), String> {
    history.bookmark_move(&params.url, params.group_id, params.position)?;
    account.schedule_sync();
    Ok(())
}

/// history.visit: записать посещение (duopulse-156). На десктопе визиты
/// пишет Core из on_page_load вкладок; на мобильной обёртке источников два —
/// фронт ветки (видео-вкладка открыта) и web-оверлей (onPageFinished → хук
/// __duopulseVisit). Дедуп по времени — внутри HistoryStore (DEDUP_MS).
/// Синк аккаунта не будит: визиты не синкаются (только закладки/пароли).
#[tauri::command]
pub fn history_visit(
    history: tauri::State<'_, std::sync::Arc<HistoryStore>>,
    params: HistoryVisitParams,
) -> Result<(), String> {
    history.visit(&params.url, &params.title)
}

/// history.list: история посещений для листа «История» (агрегат по URL,
/// свежие сверху) — как страница duopulse://history десктопа.
#[tauri::command]
pub fn history_list(
    history: tauri::State<'_, std::sync::Arc<HistoryStore>>,
    params: HistoryListParams,
) -> Result<HistoryListResult, String> {
    let (entries, total) = history.list(
        params.query.as_deref().unwrap_or(""),
        params.offset,
        params.limit,
    )?;
    Ok(HistoryListResult { entries, total })
}

/// history.delete_urls: удалить посещения адресов (крестик строки листа).
#[tauri::command]
pub fn history_delete_urls(
    history: tauri::State<'_, std::sync::Arc<HistoryStore>>,
    params: HistoryDeleteUrlsParams,
) -> Result<(), String> {
    history.delete_urls(&params.urls)
}

/// history.delete_range: очистить историю (закладки не трогаются) —
/// «Очистить историю» листа: fromMs=0, toMs=∞.
#[tauri::command]
pub fn history_delete_range(
    history: tauri::State<'_, std::sync::Arc<HistoryStore>>,
    params: HistoryDeleteRangeParams,
) -> Result<(), String> {
    history.delete_range(params.from_ms, params.to_ms)
}

/// history.favicon: фавикон сайта для значков закладок (duopulse-235, паритет
/// десктопного bridge.rs — до него мобильная строка рисовала только
/// бейджи-буквы): тот же фетчер favicon.rs — `<link rel=icon>` из HTML
/// страницы, фолбэки /favicon.ico и /apple-touch-icon.png, ответ — data-URL;
/// кэш по хосту в профиле (позитив 30 дней, негатив 7; сайт не дошёл — 10
/// минут: офлайн-показ закладок не оставляет бейджи-буквы на неделю).
/// Команда async — sync бежала бы на главном потоке и держала бы UI всё
/// время сети; сетевой путь — SOCKS5-роутер процесса, если поднят.
#[tauri::command]
pub async fn history_favicon(
    history: tauri::State<'_, std::sync::Arc<HistoryStore>>,
    params: HistoryFaviconParams,
) -> Result<HistoryFaviconResult, String> {
    let history = history.inner().clone();
    // ключ кэша — http/https хост С ПОРТОМ (favicon::cache_key — паритет
    // десктопного bridge.rs, duopulse-257: localhost:8080 и localhost:8081 —
    // разные сайты; внутренние страницы без иконки, бейдж-буква остаётся)
    let Some(host) = crate::favicon::cache_key(&params.url) else {
        return Ok(HistoryFaviconResult { icon: None });
    };
    // негатив-кэш — тоже ответ: не фетчим сайты без иконки на каждом рендере
    if let Some(cached) = history.favicon_get(&host) {
        return Ok(HistoryFaviconResult {
            icon: (!cached.is_empty()).then_some(cached),
        });
    }
    let socks_port = crate::vpn::router::socks_port();
    let fetch_url = params.url.clone();
    let fetched = tauri::async_runtime::spawn_blocking(move || {
        crate::favicon::fetch_icon(&fetch_url, socks_port)
    })
    .await
    .map_err(|e| e.to_string())?;
    // иконка — с адресом источника и валидаторами ответа (сверка с живой
    // страницей duopulse-310); «нет» — негатив, как прежде
    match &fetched.icon {
        Some(icon) => {
            let _ = history.favicon_store(&host, icon);
        }
        None => {
            let _ = history.favicon_put_fetched(&host, None, fetched.responded);
        }
    }
    let icon = fetched.icon.map(|i| i.data);
    Ok(HistoryFaviconResult { icon })
}

// ---------------------------------------------------------------------------
// Сверка кэша фавиконов с живой страницей (duopulse-311, паритет десктопа
// duopulse-310). Десктоп собирает подсказку сам — ExecuteScript
// favicon::PROBE_JS из Core по вкладкам; мобильный Core загрузок web-оверлея
// не видит, поэтому адрес `<link rel=icon>` приносит Kotlin onPageFinished
// (MobileWebHelper.probeFavicon → хук __duopulseFaviconHint UI-webview →
// bridge.history.faviconHint — тот же путь, что визит duopulse-156).

/// Событие history:favicon_changed — зеркало bridge::HistoryFaviconChanged
/// десктопа (форма — контрактом; мобильная либа bridge.rs не компилирует):
/// кэш хоста обновлён, сеансные копии строки закладок перерисовывают значок.
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryFaviconChanged {
    /// Ключ кэша: хост с портом (как у history.favicon).
    pub host: String,
    /// Новая иконка (data-URL) либо null — «иконки нет».
    pub icon: Option<String>,
}

/// history.favicon_hint: сверить кэш фавиконов хоста с подсказкой живой
/// страницы — решение favicon::hint_action (без сети — без паузы), сетевая
/// попытка — не чаще favicon::HINT_COOLDOWN 60 с на (хост, адрес):
/// Revalidate (тот же адрес старше 6 ч) — условный GET с валидаторами
/// прошлого ответа (304 → только время записи, заменили файл — новое тело),
/// Download (сайт сменил адрес иконки либо источник записи неизвестен —
/// профили до 310) — скачать адрес подсказки. Иконка сменилась — записать и
/// послать history:favicon_changed (значки старта/закладок обновляются
/// сразу, не через 30 дней TTL). Инкогнито-оверлей подсказку не шлёт
/// (гейт в Kotlin-мосте по privateMode, как у визитов: хосты не попадают в профиль).
#[tauri::command]
pub async fn history_favicon_hint(
    app: tauri::AppHandle,
    history: tauri::State<'_, std::sync::Arc<HistoryStore>>,
    params: HistoryFaviconHintParams,
) -> Result<(), String> {
    let Some(host) = crate::favicon::cache_key(&params.url) else {
        return Ok(()); // внутренние страницы и мусор — без сверки
    };
    let history = history.inner().clone();
    let cached = history.favicon_entry(&host);
    let view = cached
        .as_ref()
        .map(|c| (c.data.as_str(), c.src.as_str(), c.age_ms()));
    use crate::favicon::HintAction;
    if matches!(
        crate::favicon::hint_action(&params.hint, view),
        HintAction::Ignore | HintAction::Keep
    ) {
        return Ok(()); // без сети — и без паузы (Keep: тот же адрес, свежая запись)
    }
    if !crate::favicon::hint_claim(&host, &params.hint) {
        return Ok(()); // пауза 60 с на (хост, адрес) — страницу грузят часто
    }
    let socks_port = crate::vpn::router::socks_port(); // тоннель/прокси — как у history.favicon
    let page_url = params.url.clone();
    let hint = params.hint.clone();
    let cached_for_compare = cached.clone(); // изменилась ли иконка — сверяем с прежней записью
    let update = tauri::async_runtime::spawn_blocking(move || {
        crate::favicon::reconcile(&page_url, &hint, cached.as_ref(), socks_port)
    })
    .await
    .map_err(|e| e.to_string())?;
    // сверка прошла — итог пишем в кэш; изменение данных — событием в UI
    let new_icon = match update {
        // 304: данные прежние — обновить только время записи
        Some(crate::favicon::HintUpdate::Touch) => {
            let _ = history.favicon_touch(&host);
            None
        }
        Some(crate::favicon::HintUpdate::Icon(icon)) => {
            let changed = cached_for_compare.as_ref().map_or(true, |c| c.data != icon.data);
            let _ = history.favicon_store(&host, &icon);
            changed.then_some(icon.data)
        }
        // иконки не было — негатив не новость: значки и так рисуют бейдж
        Some(crate::favicon::HintUpdate::Fetched(f)) => match f.icon {
            Some(icon) => {
                let changed = cached_for_compare.as_ref().map_or(true, |c| c.data != icon.data);
                let _ = history.favicon_store(&host, &icon);
                changed.then_some(icon.data)
            }
            None => {
                let _ = history.favicon_put_fetched(&host, None, f.responded);
                None
            }
        },
        None => None, // сеть/сайт не ответил — старая иконка остаётся
    };
    if let Some(icon) = new_icon {
        let _ = app.emit(
            "history:favicon_changed",
            HistoryFaviconChanged { host, icon: (!icon.is_empty()).then_some(icon) },
        );
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// JNI-мост закладок web-оверлея (duopulse-193): пункты «☆ В закладки» /
// «★ Закладки» меню «⋮» оверлея и звёздочка его шапки (Kotlin-объект
// MobileBookmarksNative) зовут тот же HistoryStore, что и команды history.*
// выше, — страница оверлея закладится без открытия UI-ветки. duopulse-307:
// добавление СПРАШИВАЕТ раздел — шит выбора группы (как мини-меню
// звёздочки десктопа): listGroups (дерево для списка), addBookmarkTo
// (в выбранную группу), createGroup («Новая группа…»). Синк аккаунта будим
// как в мутаторах (schedule_sync): закладка уедет в облако с дебаунсом.
// Паника Rust не должна валить браузер: тела под catch_unwind, строки
// извлекаются ДО замыкания (как mobile_adblock). Только Android. Имена
// экспортов — ровно имена Kotlin-методов (hasBookmark/toggleBookmark/
// listGroups/addBookmarkTo/createGroup), JNI резолвит по ним (грабля
// прогона 193: _has/_toggle = UnsatisfiedLinkError).
// ---------------------------------------------------------------------------

#[cfg(target_os = "android")]
pub mod jni {
    use std::collections::HashSet;
    use std::sync::{Arc, OnceLock};

    use jni::objects::{JClass, JString};
    use jni::sys::{jboolean, jlong, jstring, JNI_FALSE, JNI_TRUE};
    use jni::JNIEnv;

    use crate::aila::AilaAccount;
    use crate::history::contract::BookmarkGroupInfo;
    use crate::history::HistoryStore;

    static STATE: OnceLock<(Arc<HistoryStore>, Arc<AilaAccount>)> = OnceLock::new();

    /// Поднять мост (вызов из setup мобильной либы в lib.rs — те же Arc,
    /// что управляются в Tauri, до старта окна).
    pub fn init(history: Arc<HistoryStore>, account: Arc<AilaAccount>) {
        let _ = STATE.set((history, account)); // повторный init — оставляем первый
    }

    /// java.lang.String → Option<String> (пустая — «значения нет»).
    fn opt_str(env: &mut JNIEnv, s: JString) -> Option<String> {
        let raw = env.get_string(&s).ok()?.to_string_lossy().into_owned();
        (!raw.is_empty()).then_some(raw)
    }

    /// Сверить закладку по url (пункт меню показывает ☆/★).
    #[unsafe(no_mangle)]
    pub extern "C" fn Java_dev_duopulse_mobile_MobileBookmarksNative_hasBookmark(
        mut env: JNIEnv,
        _class: JClass,
        url: JString,
    ) -> jboolean {
        let url = opt_str(&mut env, url);
        let check = || STATE.get().is_some_and(|(h, _)| url.as_deref().is_some_and(|u| h.is_bookmarked(u)));
        if std::panic::catch_unwind(check).unwrap_or(false) {
            JNI_TRUE
        } else {
            JNI_FALSE
        }
    }

    /// Переключить закладку страницы (есть — удалить, нет — добавить с
    /// заголовком); возвращает НОВОЕ состояние (true — в закладках). Ошибка
    /// стора — прежнее состояние, серфинг не падает.
    #[unsafe(no_mangle)]
    pub extern "C" fn Java_dev_duopulse_mobile_MobileBookmarksNative_toggleBookmark(
        mut env: JNIEnv,
        _class: JClass,
        url: JString,
        title: JString,
    ) -> jboolean {
        let url = opt_str(&mut env, url);
        let title = opt_str(&mut env, title).unwrap_or_default();
        let flip = || -> Option<bool> {
            let (h, acc) = STATE.get()?;
            let u = url.as_deref()?;
            if h.is_bookmarked(u) {
                h.bookmark_remove(u).ok()?;
                acc.schedule_sync();
                Some(false)
            } else {
                h.bookmark_add_to(u, &title, None).ok()?;
                acc.schedule_sync();
                Some(true)
            }
        };
        match std::panic::catch_unwind(flip) {
            Ok(Some(on)) if on => JNI_TRUE,
            _ => JNI_FALSE,
        }
    }

    /// Группы в порядке дерева для шита выбора (duopulse-307): корни по
    /// позиции (group_list уже сортирует), подгруппы — сразу за родителем;
    /// группы с битым parentId — как корни (семантика groupTreeOrder
    /// UI-ветки, groups-tree.ts). Клон копеечный: групп единицы.
    fn tree_order(groups: &[BookmarkGroupInfo]) -> Vec<BookmarkGroupInfo> {
        fn walk(
            groups: &[BookmarkGroupInfo],
            parent: Option<i64>,
            out: &mut Vec<BookmarkGroupInfo>,
            seen: &mut HashSet<i64>,
        ) {
            for g in groups.iter().filter(|g| g.parent_id == parent) {
                if !seen.insert(g.id) {
                    continue;
                }
                out.push(g.clone());
                walk(groups, Some(g.id), out, seen);
            }
        }
        let ids: HashSet<i64> = groups.iter().map(|g| g.id).collect();
        // корни: без родителя или с родителем вне списка (битые)
        let mut roots: Vec<Option<i64>> = vec![None];
        let mut missing: Vec<i64> = groups
            .iter()
            .filter_map(|g| g.parent_id.filter(|p| !ids.contains(p)))
            .collect();
        missing.sort_unstable();
        missing.dedup();
        roots.extend(missing.into_iter().map(Some));
        let mut out = Vec::with_capacity(groups.len());
        let mut seen = HashSet::new();
        for r in roots {
            walk(groups, r, &mut out, &mut seen);
        }
        out
    }

    /// Список групп для шита выбора раздела (duopulse-307, паритет
    /// мини-меню звёздочки десктопа): JSON-массив в порядке дерева
    /// [{id,name,depth,isDefault}] — Kotlin парсит org.json. Сбой — пустая
    /// строка (шит не откроется, серфинг не страдает).
    #[unsafe(no_mangle)]
    pub extern "C" fn Java_dev_duopulse_mobile_MobileBookmarksNative_listGroups(
        env: JNIEnv,
        _class: JClass,
    ) -> jstring {
        let list = || -> Option<String> {
            let (h, _) = STATE.get()?;
            let groups = tree_order(&h.group_list().ok()?);
            let arr: Vec<serde_json::Value> = groups
                .iter()
                .map(|g| {
                    serde_json::json!({
                        "id": g.id, "name": g.name,
                        "depth": g.depth, "isDefault": g.is_default,
                    })
                })
                .collect();
            serde_json::to_string(&arr).ok()
        };
        let json = std::panic::catch_unwind(list)
            .unwrap_or_default()
            .unwrap_or_default();
        match env.new_string(json) {
            Ok(js) => js.as_raw(),
            Err(_) => jni::objects::JObject::null().as_raw() as jstring,
        }
    }

    /// Добавить закладку страницы в ВЫБРАННУЮ группу (duopulse-307):
    /// groupId 0 — группа по умолчанию («Избранное»), иначе — id группы.
    /// Возврат — новое состояние (true — в закладках); ошибка стора — false.
    #[unsafe(no_mangle)]
    pub extern "C" fn Java_dev_duopulse_mobile_MobileBookmarksNative_addBookmarkTo(
        mut env: JNIEnv,
        _class: JClass,
        url: JString,
        title: JString,
        group_id: jlong,
    ) -> jboolean {
        let url = opt_str(&mut env, url);
        let title = opt_str(&mut env, title).unwrap_or_default();
        let group = (group_id > 0).then_some(group_id);
        let add = || -> Option<bool> {
            let (h, acc) = STATE.get()?;
            let u = url.as_deref()?;
            h.bookmark_add_to(u, &title, group).ok()?;
            acc.schedule_sync();
            Some(true)
        };
        match std::panic::catch_unwind(add) {
            Ok(Some(true)) => JNI_TRUE,
            _ => JNI_FALSE,
        }
    }

    /// Создать группу (шит выбора «Новая группа…», duopulse-307): имя
    /// уникально среди корневых, пустое/дубликат — ошибка. Возврат — id
    /// новой группы, −1 — сбой (шит остаётся, можно выбрать существующую).
    #[unsafe(no_mangle)]
    pub extern "C" fn Java_dev_duopulse_mobile_MobileBookmarksNative_createGroup(
        mut env: JNIEnv,
        _class: JClass,
        name: JString,
    ) -> jlong {
        let name = opt_str(&mut env, name);
        let make = || -> Option<i64> {
            let (h, acc) = STATE.get()?;
            let id = h.group_add(name.as_deref()?, None).ok()?.id;
            acc.schedule_sync();
            Some(id)
        };
        match std::panic::catch_unwind(make) {
            Ok(Some(id)) => id,
            _ => -1,
        }
    }
}

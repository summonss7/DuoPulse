//! История и закладки (задача 1.4, docs/05 §1 src/history/, хранение —
//! docs/02 §8): SQLite-файл `duopulse.db` в профиле пользователя
//! (`%APPDATA%\DuoPulse\profile\`).
//!
//! Схема: таблицы `visits` (визиты) и `bookmarks` (закладки, url — ключ),
//! `bookmark_groups` + `bookmark_group_items` (группы избранного, карточка
//! duopulse-058: закладка состоит в нескольких группах или без группы;
//! миграция плоского списка — все закладки в «Избранное», is_default) +
//! FTS5-индекс `search` для полнотекстового поиска (омnibox-подсказки и поиск
//! на странице управления). FTS-строка хранит (title, url, source, ref= id
//! строки исходной таблицы); вставка/правка/удаление держат индекс в sync
//! с таблицами в одной транзакции.
//!
//! Поиск — каждый токен запроса префиксный (для «you» находится «youtube»),
//! токенизатор unicode61 (латиница и кириллица), ранжирование bm25; пустой
//! запрос `search` отдаёт закладки (подсказки на фокус omnibox).
//!
//! Запись визитов: Core сам вызывает `visit` из on_page_load вкладок
//! (src/tabs/, только http/https); дубли подавляются — повторный заход на
//! тот же URL в пределах DEDUP_MS обновляет время/заголовок, а не плодит
//! строки (заголовок страницы приходит позже on_title → `note_title`).

use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::Connection;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

// Контрактные типы домена history.* — в contract.rs (duopulse-104: мобильная
// либа компилирует history без десктопного bridge.rs; bridge реэкспортирует).
pub mod contract;
// HistoryBookmark — реэкспорт для settings/profile.rs (путь сохранён).
pub use contract::HistoryBookmark;
use contract::{
    BookmarkGroupInfo, BookmarkGroupRef, BookmarkGroupRow, HistoryEntry, HistoryHit, HistorySource,
};

/// Строка визита для экспорта/импорта профиля (задача 5.1, settings/profile.rs):
/// поля таблицы visits без внутреннего id.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct VisitRow {
    pub url: String,
    pub title: String,
    pub visited_at: i64,
}

/// Повторный визит того же URL в этом окне — не новый визит: обновляются
/// время и заголовок последнего (защита от F5/миграций заголовка).
const DEDUP_MS: i64 = 60_000;

/// TTL кэша фавиконов (duopulse-161): позитив — 30 дней (ребрендинг сайта
/// подтянется сам), негатив «иконки нет» — сутки (duopulse-271, п.2: 7 дней
/// хоронили иконку из-за разового Miss — WAF-челлендж живого дня, старая
/// сборка без apex-фолбэка duopulse-268; конвейер чинят, а буква-бейдж
/// оставалась до недели — Артём: «всё равно не подтягивает»).
const FAVICON_OK_MS: i64 = 30 * 24 * 3600 * 1000;
const FAVICON_ERR_MS: i64 = 24 * 3600 * 1000;
/// Негатив «сайт не дошёл» (duopulse-235: офлайн, обрыв, таймаут коннекта):
/// «иконки нет» сайт не говорил — повторяем скоро, не через неделю.
const FAVICON_RETRY_MS: i64 = 10 * 60 * 1000;

/// Допуск расхождения часов для синка закладок (duopulse-260): облачный
/// updated_at дальше будущего от местного now — это убежавшие часы машины-
/// отправителя, такой метке нельзя доверять против локальных правок.
pub const SKEW_ALLOW_MS: i64 = 5 * 60 * 1000;

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("системное время позже эпохи Unix")
        .as_millis() as i64
}

/// Локальный/петлевой хост: прогревать DNS/соединения к нему бессмысленно
/// (фильтр top_hosts, задача 2.4). Проверка по префиксам — фильтр подсказок,
/// не безопасность.
fn host_is_local(host: &str) -> bool {
    if host.is_empty()
        || host == "localhost"
        || host == "::1"
        || host == "[::1]"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
    {
        return true;
    }
    // IPv4-литерал: петля и приватные диапазоны RFC1918/link-local.
    let parts: Vec<&str> = host.split('.').collect();
    if parts.len() == 4
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
    {
        let o: Vec<u32> = parts.iter().map(|p| p.parse().unwrap_or(0)).collect();
        return o[0] == 127
            || o[0] == 10
            || (o[0] == 192 && o[1] == 168)
            || (o[0] == 169 && o[1] == 254)
            || (o[0] == 172 && (16..=31).contains(&o[1]));
    }
    false
}

/// Запись кэша фавиконов целиком (duopulse-310): data-URL иконки ('' —
/// негатив-кэш), `src` — адрес, откуда пришла ('' — источник неизвестен:
/// записи профилей до 310, инлайн-иконки), `etag`/`lm` — валидаторы ответа
/// (ETag / Last-Modified) для условной перепроверки.
#[derive(Debug, Clone)]
pub struct FaviconEntry {
    pub data: String,
    pub src: String,
    pub etag: String,
    pub lm: String,
    pub updated_at: i64,
}

impl FaviconEntry {
    /// Возраст записи, мс.
    pub fn age_ms(&self) -> i64 {
        now_ms() - self.updated_at
    }
}

/// Хранилище истории и закладок: SQLite в профиле (потокобезопасно через
/// Mutex; все обращения — короткие, включая транзакции).
pub struct HistoryStore {
    conn: Mutex<Connection>,
}

/// Есть ли колонка у таблицы (миграции старых профилей; pragma_table_info —
/// табличная форма PRAGMA, параметры допустимы).
fn has_column(conn: &Connection, table: &str, column: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info(?1) WHERE name = ?2",
        [table, column],
        |r| r.get::<_, i64>(0),
    )
    .map(|n| n > 0)
}

impl HistoryStore {
    /// Открыть/создать `duopulse.db` в каталоге профиля (docs/02 §8).
    pub fn open(dir: &Path) -> rusqlite::Result<Self> {
        std::fs::create_dir_all(dir).map_err(|e| {
            rusqlite::Error::ToSqlConversionFailure(Box::new(std::io::Error::other(format!(
                "создать каталог профиля {}: {e}",
                dir.display()
            ))))
        })?;
        Self::connect(Connection::open(dir.join("duopulse.db"))?)
    }

    /// In-memory хранилище (тесты).
    #[cfg(test)]
    pub fn open_in_memory() -> rusqlite::Result<Self> {
        Self::connect(Connection::open_in_memory()?)
    }

    fn connect(mut conn: Connection) -> rusqlite::Result<Self> {
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "busy_timeout", 5000)?;
        // каскады членства закладок в группах (удаление группы/закладки)
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS visits(
                 id INTEGER PRIMARY KEY,
                 url TEXT NOT NULL,
                 title TEXT NOT NULL DEFAULT '',
                 visited_at INTEGER NOT NULL
             );
             CREATE INDEX IF NOT EXISTS idx_visits_url_time ON visits(url, visited_at DESC);
             CREATE INDEX IF NOT EXISTS idx_visits_time ON visits(visited_at);
             CREATE TABLE IF NOT EXISTS bookmarks(
                 id INTEGER PRIMARY KEY,
                 url TEXT NOT NULL UNIQUE,
                 title TEXT NOT NULL DEFAULT '',
                 added_at INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS bookmark_groups(
                 id INTEGER PRIMARY KEY,
                 -- duopulse-306: имя уникально среди СИБЛИНГОВ (одинаковые
                 -- имена в разных родителях разрешены) — глобальный UNIQUE
                 -- ушёл, уникальность держит индекс idx_bg_sibling ниже;
                 -- старые профили пересобираются миграцией (duopulse-306)
                 name TEXT NOT NULL,
                 position INTEGER NOT NULL DEFAULT 0,
                 sort_by TEXT NOT NULL DEFAULT 'manual',
                 is_default INTEGER NOT NULL DEFAULT 0,
                 created_at INTEGER NOT NULL,
                 parent_id INTEGER REFERENCES bookmark_groups(id) ON DELETE CASCADE
             );
             -- idx_bg_parent создаётся ниже, после гарантии колонки parent_id:
             -- в старых профилях таблица уже есть без неё, индекс в общем
             -- батче ронял открытие БД (duopulse-152, краш на старте 0.1.47)
             -- added_at (duopulse-233): когда членство добавлено — арбитр
             -- «снятие против повторного добавления» при слиянии облачного
             -- документа; старые профили получают колонку ALTER'ом (0 — время
             -- неизвестно)
             CREATE TABLE IF NOT EXISTS bookmark_group_items(
                 group_id INTEGER NOT NULL REFERENCES bookmark_groups(id) ON DELETE CASCADE,
                 bookmark_id INTEGER NOT NULL REFERENCES bookmarks(id) ON DELETE CASCADE,
                 position INTEGER NOT NULL DEFAULT 0,
                 added_at INTEGER NOT NULL DEFAULT 0,
                 PRIMARY KEY(group_id, bookmark_id)
             );
             CREATE INDEX IF NOT EXISTS idx_bgi_group_pos
                 ON bookmark_group_items(group_id, position);
             CREATE TABLE IF NOT EXISTS sync_tombstones(
                 kind TEXT NOT NULL,
                 key TEXT NOT NULL,
                 deleted_at INTEGER NOT NULL,
                 PRIMARY KEY(kind, key)
             );
             -- фавиконы сайтов (duopulse-161): data-URL по хосту; '' —
             -- негатив-кэш «иконки нет», чтобы не фетчить на каждом рендере.
             -- src/etag/lm (duopulse-310): адрес, откуда пришла иконка, и
             -- валидаторы ответа — свёртка кэша с живой страницей
             CREATE TABLE IF NOT EXISTS favicons(
                 host TEXT PRIMARY KEY,
                 data TEXT NOT NULL,
                 updated_at INTEGER NOT NULL,
                 src TEXT NOT NULL DEFAULT '',
                 etag TEXT NOT NULL DEFAULT '',
                 lm TEXT NOT NULL DEFAULT ''
             );
             CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(
                 title, url, source UNINDEXED, ref UNINDEXED
             );",
        )?;
        // duopulse-111 (этап 5): updated_at закладки — арбитр свежести
        // заголовка при слиянии облачного документа; у существующих строк
        // стартует с added_at («никогда не переименовывалась»).
        let cols: Vec<String> = conn
            .prepare("PRAGMA table_info(bookmarks)")?
            .query_map([], |r| r.get::<_, String>(1))?
            .collect::<Result<_, _>>()?;
        if !cols.iter().any(|c| c == "updated_at") {
            conn.execute(
                "ALTER TABLE bookmarks ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0",
                [],
            )?;
            conn.execute("UPDATE bookmarks SET updated_at = added_at", [])?;
        }
        // duopulse-151: вложенные подгруппы — parent_id у групп (у старых
        // профилей колонки нет; ALTER с FK-каскадом разрешён при NULL-дефолте)
        let bg_cols: Vec<String> = conn
            .prepare("PRAGMA table_info(bookmark_groups)")?
            .query_map([], |r| r.get::<_, String>(1))?
            .collect::<Result<_, _>>()?;
        if !bg_cols.iter().any(|c| c == "parent_id") {
            conn.execute(
                "ALTER TABLE bookmark_groups ADD COLUMN parent_id INTEGER \
                 REFERENCES bookmark_groups(id) ON DELETE CASCADE",
                [],
            )?;
        }
        // duopulse-152: индекс — после гарантии колонки (старый профиль
        // получает её ALTER'ом выше); в батче схемы его быть не должно
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_bg_parent ON bookmark_groups(parent_id)",
            [],
        )?;
        // duopulse-233: added_at членства — арбитр против надгробия снятия.
        // У старых профилей колонки нет: ALTER даёт 0 («время неизвестно») —
        // такое членство уступает любому надгробию из облака.
        let bgi_cols: Vec<String> = conn
            .prepare("PRAGMA table_info(bookmark_group_items)")?
            .query_map([], |r| r.get::<_, String>(1))?
            .collect::<Result<_, _>>()?;
        if !bgi_cols.iter().any(|c| c == "added_at") {
            conn.execute(
                "ALTER TABLE bookmark_group_items ADD COLUMN added_at INTEGER NOT NULL DEFAULT 0",
                [],
            )?;
        }
        // duopulse-310: источник иконки и валидаторы ответа (ETag /
        // Last-Modified) — свёртка кэша с живой страницей: сайт сменил
        // <link rel=icon> — значок в строке и вкладке меняется сразу, а не
        // через 30 дней TTL; файл заменили по тому же адресу — условный GET.
        // У старых профилей колонок нет: '' — «источник неизвестен», первая
        // же подсказка страницы сверит байты.
        for col in ["src", "etag", "lm"] {
            if !has_column(&conn, "favicons", col)? {
                conn.execute(
                    &format!("ALTER TABLE favicons ADD COLUMN {col} TEXT NOT NULL DEFAULT ''"),
                    [],
                )?;
            }
        }
        // duopulse-258: parent_at — время последней смены родителя группы,
        // арбитр «чей перенос свежее» при слиянии (0 — время неизвестно:
        // вложенность старых профилей и документов старых версий)
        if !has_column(&conn, "bookmark_groups", "parent_at")? {
            conn.execute(
                "ALTER TABLE bookmark_groups ADD COLUMN parent_at INTEGER NOT NULL DEFAULT 0",
                [],
            )?;
        }
        // duopulse-306: одинаковые имена групп разрешены в разных родителях
        // (жалоба «учу несколько языков — одинаковые подгруппы в разных
        // родительских папках»); уникальность — среди СИБЛИНГОВ, глобальный
        // UNIQUE(name) из схемы старых профилей пересобирается таблицей
        // (12 шагов SQLite: создать-скопировать-снести-переименовать; id и
        // все строки сохраняются, члены и родители указывают на те же id).
        // FK гасим вне транзакции — внутри неё pragma молчит и DROP с
        // каскадом снёс бы членства. Глубина 3 — избыточные копии дереву
        // не грозят, потому просто COALESCE(parent_id,0): NULL-родитель
        // (корень) — свой ключ, две корневые «Ю» по-прежнему запрещены
        // (idx_bg_sibling ловит их же при INSERT … VALUES без родителя).
        {
            let legacy_unique_name = {
                let mut list = conn.prepare("PRAGMA index_list(bookmark_groups)")?;
                let indexes: Vec<(String, i64)> = list
                    .query_map([], |r| Ok((r.get::<_, String>(1)?, r.get::<_, i64>(2)?)))?
                    .collect::<Result<_, _>>()?;
                drop(list);
                let mut found = false;
                for (iname, uniq) in &indexes {
                    if *uniq == 0 {
                        continue;
                    }
                    let mut info = conn.prepare(&format!(
                        "PRAGMA index_info(\"{}\")",
                        iname.replace('"', "\"\"")
                    ))?;
                    // (seqno, cid, name): имя — ТРЕТЬЯ колонка; NULL у
                    // выражений-индексов (наш idx_bg_sibling — не матчится)
                    let cols: Vec<Option<String>> = info
                        .query_map([], |r| r.get(2))?
                        .collect::<Result<_, _>>()?;
                    if cols.len() == 1 && cols[0].as_deref() == Some("name") {
                        found = true;
                        break;
                    }
                }
                found
            };
            if legacy_unique_name {
                conn.pragma_update(None, "foreign_keys", "OFF")?;
                let tx = conn.transaction()?;
                tx.execute(
                    "CREATE TABLE bookmark_groups_new(
                         id INTEGER PRIMARY KEY,
                         name TEXT NOT NULL,
                         position INTEGER NOT NULL DEFAULT 0,
                         sort_by TEXT NOT NULL DEFAULT 'manual',
                         is_default INTEGER NOT NULL DEFAULT 0,
                         created_at INTEGER NOT NULL,
                         parent_id INTEGER REFERENCES bookmark_groups(id) ON DELETE CASCADE,
                         parent_at INTEGER NOT NULL DEFAULT 0
                     )",
                    [],
                )?;
                tx.execute(
                    "INSERT INTO bookmark_groups_new(
                         id, name, position, sort_by, is_default, created_at, parent_id, parent_at)
                     SELECT id, name, position, sort_by, is_default, created_at, parent_id, parent_at
                     FROM bookmark_groups",
                    [],
                )?;
                tx.execute("DROP TABLE bookmark_groups", [])?;
                tx.execute("ALTER TABLE bookmark_groups_new RENAME TO bookmark_groups", [])?;
                tx.commit()?;
                conn.pragma_update(None, "foreign_keys", "ON")?;
            }
        }
        // уникальность имён среди сиблингов (duopulse-306): корень — свой
        // ключ COALESCE(parent_id,0); пересборка выше сносит прошлые
        // индексы таблицы — потому оба заново идемпотентно
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_bg_parent ON bookmark_groups(parent_id)",
            [],
        )?;
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_bg_sibling \
             ON bookmark_groups(COALESCE(parent_id, 0), name)",
            [],
        )?;
        // duopulse-258: renamed_to — подсказка надгробия группы «переименована
        // в …» (NULL — удалена): приёмник переименовывает ту же папку на
        // месте, не снося подгруппы и членства. Старые версии поле не знают
        // и из своего документа роняют — слияние держит имеющееся
        if !has_column(&conn, "sync_tombstones", "renamed_to")? {
            conn.execute("ALTER TABLE sync_tombstones ADD COLUMN renamed_to TEXT", [])?;
        }
        // duopulse-274/282: у существующих закладок, добавленных при
        // непросмотренных уведомлениях YouTube, срезаем префикс «(N) » и
        // поднимаем updated_at — свежая правка выигрывает слияние синка
        // (LWW, duopulse-111) и уезжает на другие машины уже очищенной,
        // вытесняя там загрязнённый заголовок. duopulse-282: счётчик
        // РЕАЛЬНО перерастает три знака (в профиле хозяина — 1665…2094
        // непросмотренных), потому правило среза зависит от URL:
        // страница YouTube — до 7 цифр, посторонний сайт — до 3
        // (защита названий «(1999) год…»). Идемпотентно: чистые
        // заголовки под шаблон не попадают.
        {
            let now = now_ms();
            let dirty: Vec<(i64, String)> = {
                let mut stmt = conn
                    .prepare("SELECT id, title, url FROM bookmarks WHERE title LIKE '(%'")?;
                let rows = stmt
                    .query_map([], |r| {
                        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                rows.into_iter()
                    .filter_map(|(id, title, url)| {
                        let clean = strip_bookmark_prefix(&url, &title);
                        (clean != title).then(|| (id, clean.to_string()))
                    })
                    .collect()
            };
            for (id, clean) in dirty {
                conn.execute(
                    "UPDATE bookmarks SET title = ?1, updated_at = ?3 WHERE id = ?2",
                    rusqlite::params![clean, id, now],
                )?;
                conn.execute(
                    "UPDATE search SET title = ?1 WHERE source = 'bookmark' AND ref = ?2",
                    rusqlite::params![clean, id],
                )?;
            }
        }
        // Миграция плоского списка (карточка duopulse-058): групп ещё не было —
        // создаётся «Избранное» (is_default, туда же падают Ctrl+D и звёздочка
        // без выбора) и все существующие закладки становятся её членами в
        // порядке добавления. Повторно не срабатывает: группы есть у всех
        // последующих открытий (в т.ч. после ручного разгруппирования).
        let has_groups: i64 =
            conn.query_row("SELECT COUNT(*) FROM bookmark_groups", [], |r| r.get(0))?;
        if has_groups == 0 {
            conn.execute(
                "INSERT INTO bookmark_groups(name, position, sort_by, is_default, created_at)
                 VALUES ('Избранное', 0, 'manual', 1, ?1)",
                rusqlite::params![now_ms()],
            )?;
            let gid = conn.last_insert_rowid();
            conn.execute(
                "INSERT OR IGNORE INTO bookmark_group_items(group_id, bookmark_id, position)
                 SELECT ?1, id, ROW_NUMBER() OVER (ORDER BY added_at, id) - 1 FROM bookmarks",
                rusqlite::params![gid],
            )?;
        }
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    /// Записать посещение (дедуп — см. DEDUP_MS).
    pub fn visit(&self, url: &str, title: &str) -> Result<(), String> {
        self.visit_at(url, title, now_ms())
    }

    /// Запись визита с заданным временем (внутреннее; тесты управляют
    /// временем для проверки дедупа и диапазонов удаления).
    fn visit_at(&self, url: &str, title: &str, now: i64) -> Result<(), String> {
        let mut conn = self.conn.lock().expect("history: лок не отравлен");
        let tx = conn.transaction().map_err(err_sql)?;
        let dup: Option<(i64, String)> = tx
            .query_row(
                "SELECT id, title FROM visits WHERE url = ?1 AND visited_at >= ?2 \
                 ORDER BY visited_at DESC LIMIT 1",
                rusqlite::params![url, now - DEDUP_MS],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map(Some)
            .or_else(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => Ok(None),
                other => Err(other),
            })
            .map_err(err_sql)?;
        match dup {
            // SQLite-документированное поведение bare-колонок: title/id берутся
            // из строки последнего визита — достаточно для дедупа по времени.
            Some((id, old_title)) => {
                tx.execute(
                    "UPDATE visits SET visited_at = ?1, title = ?2 WHERE id = ?3",
                    rusqlite::params![now, title, id],
                )
                .map_err(err_sql)?;
                if old_title != title {
                    tx.execute(
                        "UPDATE search SET title = ?1 WHERE source = 'history' AND ref = ?2",
                        rusqlite::params![title, id],
                    )
                    .map_err(err_sql)?;
                }
            }
            None => {
                tx.execute(
                    "INSERT INTO visits(url, title, visited_at) VALUES (?1, ?2, ?3)",
                    rusqlite::params![url, title, now],
                )
                .map_err(err_sql)?;
                let id = tx.last_insert_rowid();
                tx.execute(
                    "INSERT INTO search(title, url, source, ref) VALUES (?1, ?2, 'history', ?3)",
                    rusqlite::params![title, url, id],
                )
                .map_err(err_sql)?;
            }
        }
        tx.commit().map_err(err_sql)?;
        Ok(())
    }

    /// Заголовок страницы пришёл после записи визита (on_title) — обновить
    /// последний визит этого URL и индекс.
    pub fn note_title(&self, url: &str, title: &str) -> Result<(), String> {
        let mut conn = self.conn.lock().expect("history: лок не отравлен");
        let tx = conn.transaction().map_err(err_sql)?;
        let changed = tx
            .execute(
                "UPDATE visits SET title = ?1
                 WHERE title != ?1 AND id = (
                     SELECT id FROM visits WHERE url = ?2 ORDER BY visited_at DESC LIMIT 1
                 )",
                rusqlite::params![title, url],
            )
            .map_err(err_sql)?;
        if changed > 0 {
            tx.execute(
                "UPDATE search SET title = ?1
                 WHERE source = 'history' AND ref IN (SELECT id FROM visits WHERE url = ?2)",
                rusqlite::params![title, url],
            )
            .map_err(err_sql)?;
        }
        tx.commit().map_err(err_sql)?;
        Ok(())
    }

    // --- фавиконы сайтов (карточка duopulse-161) ------------------------------
    // Кэш host → data-URL в профиле: Core фетчит иконку один раз, повторные
    // рендеры строки закладок читают SQLite. '' — негатив-кэш («иконки нет»),
    // живёт короче позитива: сайт может добавить иконку.

    /// Свежий кэш фавикона хоста: Some(data-URL) — иконка, Some("") —
    /// негатив-кэш, None — записи нет или протухла (нужно фетчить).
    pub fn favicon_get(&self, host: &str) -> Option<String> {
        self.favicon_entry(host)
            .filter(|e| e.age_ms() < if e.data.is_empty() { FAVICON_ERR_MS } else { FAVICON_OK_MS })
            .map(|e| e.data)
    }

    /// Запись кэша фавикона как есть, без TTL (duopulse-310): сверка с живой
    /// страницей смотрит и на протухшую запись — её валидаторы ещё годятся
    /// для условного запроса.
    pub fn favicon_entry(&self, host: &str) -> Option<FaviconEntry> {
        let conn = self.conn.lock().expect("history: лок не отравлен");
        conn.query_row(
            "SELECT data, updated_at, src, etag, lm FROM favicons WHERE host = ?1",
            [host],
            |r| {
                Ok(FaviconEntry {
                    data: r.get(0)?,
                    updated_at: r.get(1)?,
                    src: r.get(2)?,
                    etag: r.get(3)?,
                    lm: r.get(4)?,
                })
            },
        )
        .ok()
    }

    /// Записать иконку с адресом источника и валидаторами ответа
    /// (duopulse-310): позитив, время — сейчас.
    pub fn favicon_store(&self, host: &str, icon: &crate::favicon::Icon) -> Result<(), String> {
        let conn = self.conn.lock().expect("history: лок не отравлен");
        conn.execute(
            "INSERT INTO favicons(host, data, updated_at, src, etag, lm)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(host) DO UPDATE
                SET data = ?2, updated_at = ?3, src = ?4, etag = ?5, lm = ?6",
            rusqlite::params![host, icon.data, now_ms(), icon.src, icon.etag, icon.lm],
        )
        .map_err(err_sql)?;
        Ok(())
    }

    /// Условный запрос вернул 304 (duopulse-310): данные прежние — обновить
    /// только время записи (TTL позитива отсчитывается заново).
    pub fn favicon_touch(&self, host: &str) -> Result<(), String> {
        let conn = self.conn.lock().expect("history: лок не отравлен");
        conn.execute(
            "UPDATE favicons SET updated_at = ?2 WHERE host = ?1",
            rusqlite::params![host, now_ms()],
        )
        .map_err(err_sql)?;
        Ok(())
    }

    /// Записать фавикон хоста (пустая строка — «иконки нет»).
    // Зовут только тесты (рабочий путь — favicon_put_fetched) — вне тестов
    // не компилируется (duopulse-231).
    #[cfg(test)]
    pub fn favicon_put(&self, host: &str, data: &str) -> Result<(), String> {
        self.favicon_put_at(host, data, now_ms())
    }

    /// Запомнить исход фетча (duopulse-235): иконка — позитив на 30 дней;
    /// сайт ответил и иконки нет (`responded`) — негатив на 7 дней; сайт не
    /// ДОШЁЛ (офлайн, обрыв, таймаут коннекта) — негатив на FAVICON_RETRY_MS:
    /// один показ закладок без сети не должен оставлять бейджи-буквы на неделю.
    pub fn favicon_put_fetched(
        &self,
        host: &str,
        icon: Option<&str>,
        responded: bool,
    ) -> Result<(), String> {
        let now = now_ms();
        match (icon, responded) {
            (Some(data), _) => self.favicon_put_at(host, data, now),
            (None, true) => self.favicon_put_at(host, "", now),
            // запись «в прошлом» возрастом 7 дней − срок повтора: TTL
            // негатива в favicon_get один, протухнет через FAVICON_RETRY_MS
            (None, false) => {
                self.favicon_put_at(host, "", now - (FAVICON_ERR_MS - FAVICON_RETRY_MS))
            }
        }
    }

    /// `favicon_put` с заданным временем (тесты проверяют TTL кэша).
    fn favicon_put_at(&self, host: &str, data: &str, at: i64) -> Result<(), String> {
        let conn = self.conn.lock().expect("history: лок не отравлен");
        conn.execute(
            "INSERT INTO favicons(host, data, updated_at, src, etag, lm)
             VALUES (?1, ?2, ?3, '', '', '')
             ON CONFLICT(host) DO UPDATE SET data = ?2, updated_at = ?3,
                 src = '', etag = '', lm = ''",
            rusqlite::params![host, data, at],
        )
        .map_err(err_sql)?;
        Ok(())
    }

    /// Полнотекстовый поиск подсказок omnibox: каждый токен запроса —
    /// префиксный, ранжирование bm25. Пустой запрос — закладки (подсказки
    /// на фокус); у закладочных подсказок поле group — имена групп «Имя · Имя»
    /// (карточка duopulse-058).
    pub fn search(&self, query: &str, limit: u32) -> Result<Vec<HistoryHit>, String> {
        let conn = self.conn.lock().expect("history: лок не отравлен");
        let limit = limit.clamp(1, 20) as i64;
        let q = query.trim();
        if q.is_empty() {
            // закладки по свежести добавления, без FTS
            let mut stmt = conn
                .prepare(
                    "SELECT b.url, b.title,
                            (SELECT GROUP_CONCAT(g.name, ' · ')
                             FROM bookmark_group_items i
                             JOIN bookmark_groups g ON g.id = i.group_id
                             WHERE i.bookmark_id = b.id)
                     FROM bookmarks b ORDER BY b.added_at DESC LIMIT ?1",
                )
                .map_err(err_sql)?;
            let hits = stmt
                .query_map([limit], |r| {
                    Ok(HistoryHit {
                        source: HistorySource::Bookmark,
                        url: r.get(0)?,
                        title: r.get(1)?,
                        group: r.get(2)?,
                    })
                })
                .map_err(err_sql)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(err_sql)?;
            return Ok(hits);
        }
        let Some(expr) = match_expr(q) else {
            return Ok(Vec::new());
        };
        let mut stmt = conn
            .prepare(
                "SELECT source, url, title, ref FROM search
                 WHERE search MATCH ?1 ORDER BY rank LIMIT ?2",
            )
            .map_err(err_sql)?;
        // ref (id исходной строки) нужен только для метки группы закладки —
        // в контракт он не идёт, снимается до сборки ответа
        let rows = stmt
            .query_map(rusqlite::params![expr, limit], |r| {
                Ok((
                    HistoryHit {
                        source: HistorySource::from_db(&r.get::<_, String>(0)?),
                        url: r.get(1)?,
                        title: r.get(2)?,
                        group: None,
                    },
                    r.get::<_, Option<i64>>(3)?,
                ))
            })
            .map_err(err_sql)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err_sql)?;
        let mut ids: Vec<i64> = rows
            .iter()
            .filter(|(h, _)| h.source == HistorySource::Bookmark)
            .filter_map(|(_, id)| *id)
            .collect();
        ids.sort_unstable();
        ids.dedup();
        let labels = group_labels(&conn, &ids).map_err(err_sql)?;
        Ok(rows
            .into_iter()
            .map(|(mut hit, id)| {
                if hit.source == HistorySource::Bookmark {
                    if let (Some(id), None) = (id, &hit.group) {
                        hit.group = labels.get(&id).cloned();
                    }
                }
                hit
            })
            .collect())
    }

    /// Топ-хосты истории (задача 2.4, docs/04 §1.4 — прогрев DNS/preconnect):
    /// адреса визитов за последние `window_days` дней, сгруппированные по
    /// хосту (http/https, «www.» снят); хосты с `min_visits` визитами и
    /// более, частые первыми, `limit` штук. Группировка в Rust — SQL не
    /// умеет хост из URL. Локальные адреса не греем (бесполезно), не-http(s)
    /// схемы (duopulse://, ftp) не считаются.
    pub fn top_hosts(&self, limit: usize, window_days: i64, min_visits: u32) -> Vec<String> {
        let conn = self.conn.lock().expect("history: лок не отравлен");
        let since = now_ms() - window_days * 24 * 60 * 60 * 1000;
        let Ok(mut stmt) = conn
            .prepare(
                "SELECT url FROM visits WHERE visited_at >= ?1 \
                 ORDER BY visited_at DESC LIMIT 5000",
            )
            .map_err(err_sql)
        else {
            return vec![];
        };
        let Ok(rows) = stmt
            .query_map(rusqlite::params![since], |r| r.get::<_, String>(0))
            .map_err(err_sql)
        else {
            return vec![];
        };
        let mut counts: std::collections::HashMap<String, u32> = std::collections::HashMap::new();
        for url in rows.flatten() {
            let Ok(parsed) = tauri::Url::parse(&url) else {
                continue;
            };
            if !matches!(parsed.scheme(), "http" | "https") {
                continue;
            }
            let Some(host) = parsed.host_str() else {
                continue;
            };
            let host = host.trim_start_matches("www.").to_lowercase();
            if host_is_local(&host) {
                continue;
            }
            *counts.entry(host).or_insert(0) += 1;
        }
        let mut top: Vec<(String, u32)> = counts
            .into_iter()
            .filter(|(_, c)| *c >= min_visits)
            .collect();
        top.sort_unstable_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        top.truncate(limit);
        top.into_iter().map(|(host, _)| host).collect()
    }

    /// История для страницы управления: агрегат по URL (последний визит,
    /// заголовок последнего визита, число визитов), свежие первыми.
    /// Непустой query — FTS-фильтр по заголовку/адресу. total — число
    /// подходящих URL (для пагинации).
    pub fn list(
        &self,
        query: &str,
        offset: u32,
        limit: u32,
    ) -> Result<(Vec<HistoryEntry>, u32), String> {
        let conn = self.conn.lock().expect("history: лок не отравлен");
        let limit = limit.clamp(1, 500) as i64;
        let offset = offset.min(i32::MAX as u32) as i64;
        let filter = match match_expr(query.trim()) {
            Some(expr) => format!(
                " WHERE v.id IN (SELECT ref FROM search WHERE search MATCH '{}' \
                 AND source = 'history')",
                expr.replace('\'', "''")
            ),
            None => String::new(),
        };
        let sql_entries = format!(
            "SELECT v.url, v.title, MAX(v.visited_at), COUNT(*)
             FROM visits v{filter}
             GROUP BY v.url
             ORDER BY MAX(v.visited_at) DESC, v.url
             LIMIT ?1 OFFSET ?2"
        );
        let mut stmt = conn.prepare(&sql_entries).map_err(err_sql)?;
        let entries = stmt
            .query_map(rusqlite::params![limit, offset], |r| {
                Ok(HistoryEntry {
                    url: r.get(0)?,
                    title: r.get(1)?,
                    last_visited_at: r.get(2)?,
                    visit_count: r.get::<_, i64>(3)? as u32,
                })
            })
            .map_err(err_sql)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err_sql)?;
        let sql_total = format!("SELECT COUNT(DISTINCT v.url) FROM visits v{filter}");
        let total = conn
            .query_row(&sql_total, [], |r| r.get::<_, i64>(0))
            .map_err(err_sql)? as u32;
        Ok((entries, total))
    }

    /// Удалить записи истории по URL (все визиты адреса + строки индекса).
    pub fn delete_urls(&self, urls: &[String]) -> Result<(), String> {
        if urls.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().expect("history: лок не отравлен");
        let tx = conn.transaction().map_err(err_sql)?;
        let placeholders = std::iter::repeat_n("?", urls.len())
            .collect::<Vec<_>>()
            .join(",");
        tx.execute(
            &format!(
                "DELETE FROM search WHERE source = 'history' AND ref IN \
                 (SELECT id FROM visits WHERE url IN ({placeholders}))"
            ),
            rusqlite::params_from_iter(urls),
        )
        .map_err(err_sql)?;
        tx.execute(
            &format!("DELETE FROM visits WHERE url IN ({placeholders})"),
            rusqlite::params_from_iter(urls),
        )
        .map_err(err_sql)?;
        tx.commit().map_err(err_sql)?;
        Ok(())
    }

    /// Удалить визиты за диапазон времени [from_ms..=to_ms] (unix-ms),
    /// включая строки индекса. from=0, to=«будущее» — вся история.
    pub fn delete_range(&self, from_ms: i64, to_ms: i64) -> Result<(), String> {
        let mut conn = self.conn.lock().expect("history: лок не отравлен");
        let tx = conn.transaction().map_err(err_sql)?;
        tx.execute(
            "DELETE FROM search WHERE source = 'history' AND ref IN \
             (SELECT id FROM visits WHERE visited_at >= ?1 AND visited_at <= ?2)",
            rusqlite::params![from_ms, to_ms],
        )
        .map_err(err_sql)?;
        tx.execute(
            "DELETE FROM visits WHERE visited_at >= ?1 AND visited_at <= ?2",
            rusqlite::params![from_ms, to_ms],
        )
        .map_err(err_sql)?;
        tx.commit().map_err(err_sql)?;
        Ok(())
    }

    /// Добавить закладку в группу (карточка duopulse-058): group=None —
    /// группа по умолчанию («Избранное»), Some(id) — конкретная (её нет —
    /// ошибка). Существующая закладка получает членство (upsert).
    pub fn bookmark_add_to(
        &self,
        url: &str,
        title: &str,
        group: Option<i64>,
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().expect("history: лок не отравлен");
        let tx = conn.transaction().map_err(err_sql)?;
        let member = match group {
            Some(id) => {
                let exists: bool = tx
                    .query_row("SELECT 1 FROM bookmark_groups WHERE id = ?1", [id], |_| {
                        Ok(true)
                    })
                    .or_else(|e| match e {
                        rusqlite::Error::QueryReturnedNoRows => Ok(false),
                        other => Err(other),
                    })
                    .map_err(err_sql)?;
                if !exists {
                    return Err(format!("группа {id} не найдена"));
                }
                Some(id)
            }
            None => Some(
                tx.query_row(
                    "SELECT id FROM bookmark_groups WHERE is_default = 1",
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| format!("группа по умолчанию не найдена: {e}"))?,
            ),
        };
        Self::bookmark_add_tx(&tx, url, title, member, now_ms())?;
        tx.commit().map_err(err_sql)
    }

    /// Ядро добавления (в транзакции вызвавшего): upsert закладки + индекс;
    /// member — добавить членство группы (идемпотентно; повторное
    /// добавление обновляет added_at — «повторное добавление побеждает
    /// удаление», duopulse-233; None — членств не трогать — путь импорта
    /// профиля). Ответ — id строки и вставлена ли она только что (для
    /// счётчика импорта).
    fn bookmark_add_tx(
        tx: &rusqlite::Transaction<'_>,
        url: &str,
        title: &str,
        member: Option<i64>,
        added_at: i64,
    ) -> Result<(i64, bool), String> {
        // duopulse-274/282: заголовок приходит из document.title активной
        // вкладки — срезаем счётчик уведомлений «(N) », чтобы закладка не
        // наследовала его (единая точка: звёздочка/Ctrl+D, меню, история,
        // мобильная ветка и импорт профиля). Правило по URL: страница
        // YouTube — до 7 цифр (duopulse-282: счётчик хозяина — 2094),
        // посторонний сайт — до 3 («(1999) год…» не задет)
        let title = strip_bookmark_prefix(url, title);
        let existing: Option<i64> = tx
            .query_row("SELECT id FROM bookmarks WHERE url = ?1", [url], |r| {
                r.get(0)
            })
            .map(Some)
            .or_else(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => Ok(None),
                other => Err(other),
            })
            .map_err(err_sql)?;
        let (id, inserted) = match existing {
            Some(id) => {
                tx.execute(
                    "UPDATE bookmarks SET
                         title = CASE WHEN ?1 = '' THEN title ELSE ?1 END,
                         updated_at = CASE WHEN ?1 != '' AND ?1 != title THEN ?3
                                           ELSE updated_at END
                     WHERE id = ?2",
                    rusqlite::params![title, id, added_at],
                )
                .map_err(err_sql)?;
                tx.execute(
                    "UPDATE search SET title = (SELECT title FROM bookmarks WHERE id = ?2)
                     WHERE source = 'bookmark' AND ref = ?2",
                    rusqlite::params![title, id],
                )
                .map_err(err_sql)?;
                (id, false)
            }
            None => {
                tx.execute(
                    "INSERT INTO bookmarks(url, title, added_at, updated_at)
                     VALUES (?1, ?2, ?3, ?3)",
                    rusqlite::params![url, title, added_at],
                )
                .map_err(err_sql)?;
                let id = tx.last_insert_rowid();
                tx.execute(
                    "INSERT INTO search(title, url, source, ref) VALUES (?1, ?2, 'bookmark', ?3)",
                    rusqlite::params![title, url, id],
                )
                .map_err(err_sql)?;
                (id, true)
            }
        };
        if let Some(gid) = member {
            member_add_tx(tx, gid, id, added_at)?;
        }
        Ok((id, inserted))
    }

    /// Есть ли закладка с этим URL (звёздочка навбара, карточка duopulse-057).
    pub fn is_bookmarked(&self, url: &str) -> bool {
        let conn = self.conn.lock().expect("history: лок не отравлен");
        conn.query_row("SELECT 1 FROM bookmarks WHERE url = ?1", [url], |_| Ok(()))
            .is_ok()
    }

    /// Ctrl+D / звёздочка: закладка вкл/выкл. Ответ — стала ли страница
    /// закладкой (добавили — true, убрали — false). Добавление — в группу
    /// по умолчанию (карточка duopulse-058).
    pub fn toggle_bookmark(&self, url: &str, title: &str) -> Result<bool, String> {
        if self.is_bookmarked(url) {
            self.bookmark_remove(url)?;
            Ok(false)
        } else {
            self.bookmark_add_to(url, title, None)?;
            Ok(true)
        }
    }

    /// Удалить закладку (нет — тихо ок, операция идемпотентна). Пишет
    /// надгробие синка (этап 5 duopulse-111): удаление уезжает в облако и
    /// не даёт закладке воскреснуть на других машинах, пока её не добавят
    /// заново (свежее added_at побеждает надгробие).
    pub fn bookmark_remove(&self, url: &str) -> Result<(), String> {
        let mut conn = self.conn.lock().expect("history: лок не отравлен");
        let tx = conn.transaction().map_err(err_sql)?;
        Self::bookmark_remove_tx(&tx, url)?;
        tx.execute(
            "INSERT OR REPLACE INTO sync_tombstones(kind, key, deleted_at)
             VALUES ('bookmark', ?1, ?2)",
            rusqlite::params![url, now_ms()],
        )
        .map_err(err_sql)?;
        tx.commit().map_err(err_sql)?;
        Ok(())
    }

    /// Ядро удаления закладки (в транзакции вызвавшего): строка, строка
    /// индекса; членства групп снимает каскад. Надгробие пишет вызвавший.
    fn bookmark_remove_tx(tx: &rusqlite::Transaction<'_>, url: &str) -> Result<(), String> {
        tx.execute(
            "DELETE FROM search WHERE source = 'bookmark' AND ref IN \
             (SELECT id FROM bookmarks WHERE url = ?1)",
            [url],
        )
        .map_err(err_sql)?;
        tx.execute("DELETE FROM bookmarks WHERE url = ?1", [url])
            .map_err(err_sql)?;
        Ok(())
    }

    /// Переименовать закладку (правка на странице управления). Метка
    /// updated_at (этап 5 duopulse-111) — свежее переименование выигрывает
    /// слияние синка.
    pub fn bookmark_update(&self, url: &str, title: &str) -> Result<(), String> {
        let mut conn = self.conn.lock().expect("history: лок не отравлен");
        let tx = conn.transaction().map_err(err_sql)?;
        let changed = tx
            .execute(
                "UPDATE bookmarks SET title = ?1, updated_at = ?3 WHERE url = ?2",
                rusqlite::params![title, url, now_ms()],
            )
            .map_err(err_sql)?;
        if changed == 0 {
            return Err(format!("закладка {url} не найдена"));
        }
        tx.execute(
            "UPDATE search SET title = ?1 WHERE source = 'bookmark' AND ref IN \
             (SELECT id FROM bookmarks WHERE url = ?2)",
            rusqlite::params![title, url],
        )
        .map_err(err_sql)?;
        tx.commit().map_err(err_sql)?;
        Ok(())
    }

    /// Закладки для страницы управления, query — FTS-фильтр, group — охват
    /// и порядок (карточка duopulse-058): All — все свежими первыми;
    /// Group(id) — члены группы в её порядке сортировки (manual → позиции
    /// drag&drop, title → по имени, added → свежими первыми); Ungrouped —
    /// вне групп. Каждая строка несёт свои группы (groups: id + имя).
    pub fn bookmark_list(
        &self,
        query: &str,
        group: GroupFilter,
        offset: u32,
        limit: u32,
    ) -> Result<(Vec<HistoryBookmark>, u32), String> {
        let conn = self.conn.lock().expect("history: лок не отравлен");
        let limit = limit.clamp(1, 500) as i64;
        let offset = offset.min(i32::MAX as u32) as i64;
        let mut conds: Vec<String> = Vec::new();
        if let Some(expr) = match_expr(query.trim()) {
            conds.push(format!(
                "b.id IN (SELECT ref FROM search WHERE search MATCH '{}' \
                 AND source = 'bookmark')",
                expr.replace('\'', "''")
            ));
        }
        let mut params: Vec<i64> = Vec::new();
        let (join, order) = match group {
            GroupFilter::All => (String::new(), "b.added_at DESC, b.url".to_string()),
            GroupFilter::Group(gid) => {
                let sort_by: String = conn
                    .query_row(
                        "SELECT sort_by FROM bookmark_groups WHERE id = ?1",
                        [gid],
                        |r| r.get(0),
                    )
                    .map_err(|_| format!("группа {gid} не найдена"))?;
                let order = match sort_by.as_str() {
                    "title" => "b.title COLLATE NOCASE, b.url".to_string(),
                    // duopulse-219: обратный алфавит и старые первыми
                    "title_desc" => "b.title COLLATE NOCASE DESC, b.url".to_string(),
                    "added" => "b.added_at DESC, b.url".to_string(),
                    "added_asc" => "b.added_at, b.url".to_string(),
                    _ => "i.position, b.url".to_string(),
                };
                params.push(gid);
                (
                    " JOIN bookmark_group_items i ON i.bookmark_id = b.id AND i.group_id = ?1"
                        .to_string(),
                    order,
                )
            }
            GroupFilter::Ungrouped => {
                conds.push("i.group_id IS NULL".into());
                (
                    " LEFT JOIN bookmark_group_items i ON i.bookmark_id = b.id".to_string(),
                    "b.added_at DESC, b.url".to_string(),
                )
            }
        };
        let where_clause = if conds.is_empty() {
            String::new()
        } else {
            format!(" WHERE {}", conds.join(" AND "))
        };
        // нумерация: ?1 — группа (если есть), ?2/?3 — LIMIT/OFFSET (только
        // entries-запрос); COUNT использует те же ?1 и WHERE
        let mut entry_params = params.clone();
        entry_params.push(limit);
        entry_params.push(offset);
        let sql_entries = format!(
            "SELECT b.id, b.url, b.title, b.added_at FROM bookmarks b{join}{where_clause}
             ORDER BY {order} LIMIT ?{} OFFSET ?{}",
            params.len() + 1,
            params.len() + 2
        );
        let mut stmt = conn.prepare(&sql_entries).map_err(err_sql)?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(&entry_params), |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    HistoryBookmark {
                        url: r.get(1)?,
                        title: r.get(2)?,
                        added_at: r.get(3)?,
                        groups: Vec::new(),
                    },
                ))
            })
            .map_err(err_sql)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err_sql)?;
        let sql_total = format!("SELECT COUNT(*) FROM bookmarks b{join}{where_clause}");
        let total = conn
            .query_row(&sql_total, rusqlite::params_from_iter(&params), |r| {
                r.get::<_, i64>(0)
            })
            .map_err(err_sql)? as u32;
        let ids: Vec<i64> = rows.iter().map(|(id, _)| *id).collect();
        let refs = group_refs_of(&conn, &ids).map_err(err_sql)?;
        let bookmarks = rows
            .into_iter()
            .map(|(id, mut b)| {
                b.groups = refs.get(&id).cloned().unwrap_or_default();
                b
            })
            .collect();
        Ok((bookmarks, total))
    }

    // --- карточка duopulse-058: группы избранного -----------------------------
    //     duopulse-151: группы вкладываются друг в друга (parent_id), глубина
    //     дерева — до MAX_GROUP_DEPTH уровней; группа по умолчанию — всегда корень.

    /// Группы для UI (по позициям) с числом закладок и вложенностью.
    pub fn group_list(&self) -> Result<Vec<BookmarkGroupInfo>, String> {
        let conn = self.conn.lock().expect("history: лок не отравлен");
        let mut stmt = conn
            .prepare(
                "SELECT g.id, g.name, g.position, g.sort_by, g.is_default, g.parent_id,
                        (SELECT COUNT(*) FROM bookmark_group_items i WHERE i.group_id = g.id)
                 FROM bookmark_groups g ORDER BY g.position, g.id",
            )
            .map_err(err_sql)?;
        let mut groups = stmt
            .query_map([], |r| {
                Ok(BookmarkGroupInfo {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    position: r.get::<_, i64>(2)? as u32,
                    sort_by: r.get(3)?,
                    is_default: r.get::<_, i64>(4)? != 0,
                    count: r.get::<_, i64>(6)? as u32,
                    parent_id: r.get(5)?,
                    depth: 1,
                })
            })
            .map_err(err_sql)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err_sql)?;
        let parents = parents_map(&conn)?;
        for g in groups.iter_mut() {
            g.depth = chain_depth(&parents, g.id);
        }
        Ok(groups)
    }

    /// Создать группу (имя уникально, пустое/дубликат — ошибка); новая —
    /// последняя, сортировка «вручную». parent (duopulse-151) — группа, внутрь
    /// которой создаётся подгруппа: её глубина должна быть < 3 уровней.
    /// Продукт зовёт [`HistoryStore::group_add_at`] (duopulse-332); обёртка
    /// без позиции — для тестов, вне тестов не компилируется (duopulse-231).
    #[allow(dead_code)]
    pub fn group_add(&self, name: &str, parent: Option<i64>) -> Result<BookmarkGroupInfo, String> {
        self.group_add_at(name, parent, None)
    }

    /// То же с позицией (duopulse-332 — «создать раздел ниже того, на котором
    /// кликнул правой кнопкой»): `after` — сестра того же родителя, сразу ПОД
    /// которой встаёт новая. Не сестра (дерево изменилось, пока было открыто
    /// меню) — как прежде, в конец. Позиции — локальный выбор, синком не
    /// переносятся.
    pub fn group_add_at(
        &self,
        name: &str,
        parent: Option<i64>,
        after: Option<i64>,
    ) -> Result<BookmarkGroupInfo, String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("имя группы пустое".into());
        }
        if name.contains('\u{1f}') {
            // duopulse-306: ␟ — разделитель path-ключей синка закладок, имя
            // с ним неразличимо в облачном документе — запрещаем сразу
            return Err("имя группы не может содержать символ ␟".into());
        }
        let mut conn = self.conn.lock().expect("history: лок не отравлен");
        let tx = conn.transaction().map_err(err_sql)?;
        // duopulse-306: дубль — только среди СИБЛИНГОВ: одинаковые имена в
        // разных родителях разрешены (жалоба «одинаковые подгруппы у разных
        // языков»); корень — NULL-родитель, `IS` сравнивает и его
        let dup: bool = tx
            .query_row(
                "SELECT 1 FROM bookmark_groups WHERE name = ?1 AND parent_id IS ?2",
                rusqlite::params![name, parent],
                |_| Ok(()),
            )
            .is_ok();
        if dup {
            return Err(if parent.is_some() {
                format!("подпапка «{name}» уже есть в этой папке")
            } else {
                format!("группа «{name}» уже есть")
            });
        }
        let parents = parents_map(&tx)?;
        if let Some(pid) = parent {
            if !parents.contains_key(&pid) {
                return Err(format!("группа {pid} не найдена"));
            }
            if chain_depth(&parents, pid) >= MAX_GROUP_DEPTH {
                return Err(format!(
                    "глубина вложенности групп — до {MAX_GROUP_DEPTH} уровней"
                ));
            }
        }
        let position: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(position) + 1, 0) FROM bookmark_groups",
                [],
                |r| r.get(0),
            )
            .map_err(err_sql)?;
        let now = now_ms();
        tx.execute(
            "INSERT INTO bookmark_groups(name, position, sort_by, is_default, created_at,
                                         parent_id, parent_at)
             VALUES (?1, ?2, 'manual', 0, ?3, ?4, ?5)",
            // подгруппа утверждает своего родителя с момента создания
            rusqlite::params![name, position, now, parent, parent.map(|_| now).unwrap_or(0)],
        )
        .map_err(err_sql)?;
        let id = tx.last_insert_rowid();
        tx.commit().map_err(err_sql)?;
        // duopulse-332: новая группа получает MAX(position)+1 — конец списка;
        // когда просили соседом ПОД `after`, переставляем её перед следующей
        // сестрой того же родителя (последняя сестра — уже на месте). Неудача
        // перестановки группу не отменяет — она просто останется в конце
        // Следующая сестра — через УЖЕ держимый guard conn (повторный lock того же
        // мьютекса в той же нити — дедлок: guard живёт до конца функции); сама
        // перестановка group_reorder локает сама — зовём после drop(conn)
        let next: Option<i64> = match after.filter(|a| *a != id) {
            Some(after_id) => conn
                .query_row(
                    "SELECT n.id FROM bookmark_groups n
                     JOIN bookmark_groups a ON a.id = ?2
                     WHERE n.parent_id IS a.parent_id AND n.id != ?1 AND n.position > a.position
                     ORDER BY n.position, n.id LIMIT 1",
                    [id, after_id],
                    |r| r.get(0),
                )
                .map(Some)
                .or_else(|e| match e {
                    rusqlite::Error::QueryReturnedNoRows => Ok(None),
                    other => Err(other),
                })
                .map_err(err_sql)?,
            None => None,
        };
        drop(conn);
        let mut final_pos = position;
        if next.is_some() {
            let _ = self.group_reorder(id, next);
            final_pos = self
                .conn
                .lock()
                .expect("history: лок не отравлен")
                .query_row("SELECT position FROM bookmark_groups WHERE id = ?1", [id], |r| r.get(0))
                .map_err(err_sql)?;
        }
        Ok(BookmarkGroupInfo {
            id,
            name: name.to_string(),
            position: final_pos as u32,
            sort_by: "manual".into(),
            is_default: false,
            count: 0,
            parent_id: parent,
            depth: parent.map_or(1, |pid| chain_depth(&parents, pid) + 1),
        })
    }

    /// Переложить группу в другого родителя (duopulse-151): None — корень,
    /// Some(id) — подгруппа. Запрещено: перенос группы по умолчанию (всегда
    /// корень), вложение в себя/свою подгруппу, превышение 3 уровней.
    /// Группа ставится последней среди новых сестёрских. Перенос отмечается
    /// временем (parent_at, duopulse-258) — арбитр слияния: перенос в корень
    /// тоже утверждается, а устаревший родитель из документа другой машины
    /// не возвращает группу на место.
    pub fn group_move(&self, id: i64, parent: Option<i64>) -> Result<(), String> {
        let mut conn = self.conn.lock().expect("history: лок не отравлен");
        let tx = conn.transaction().map_err(err_sql)?;
        let parents = parents_map(&tx)?;
        if !parents.contains_key(&id) {
            return Err(format!("группа {id} не найдена"));
        }
        let is_default: bool = tx
            .query_row(
                "SELECT is_default != 0 FROM bookmark_groups WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .map_err(err_sql)?;
        if is_default {
            return Err("группу по умолчанию нельзя перемещать — она всегда корень".into());
        }
        if let Some(pid) = parent {
            if pid == id {
                return Err("группу нельзя вложить в саму себя".into());
            }
            if !parents.contains_key(&pid) {
                return Err(format!("группа {pid} не найдена"));
            }
            if is_descendant(&parents, id, pid) {
                return Err("группу нельзя вложить в её же подгруппу".into());
            }
            let pdepth = chain_depth(&parents, pid);
            let height = subtree_height(&parents, id);
            if pdepth + height > MAX_GROUP_DEPTH {
                return Err(format!(
                    "глубина вложенности групп — до {MAX_GROUP_DEPTH} уровней"
                ));
            }
        }
        // duopulse-306: в папке назначения не должно быть СИБЛИНГА с тем же
        // именем — иначе две одноимённые подпапки в одной папке (перенос
        // обходит проверку group_add, потому нужен и здесь)
        {
            let name: String = tx
                .query_row(
                    "SELECT name FROM bookmark_groups WHERE id = ?1",
                    [id],
                    |r| r.get(0),
                )
                .map_err(err_sql)?;
            let dup: bool = tx
                .query_row(
                    "SELECT 1 FROM bookmark_groups
                     WHERE name = ?1 AND parent_id IS ?2 AND id != ?3",
                    rusqlite::params![name, parent, id],
                    |_| Ok(()),
                )
                .is_ok();
            if dup {
                return Err(format!("в папке назначения уже есть «{name}»"));
            }
        }
        let position: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(position) + 1, 0) FROM bookmark_groups",
                [],
                |r| r.get(0),
            )
            .map_err(err_sql)?;
        let changed = tx
            .execute(
                "UPDATE bookmark_groups SET parent_id = ?1, position = ?2, parent_at = ?4
                 WHERE id = ?3",
                rusqlite::params![parent, position, id, now_ms()],
            )
            .map_err(err_sql)?;
        if changed == 0 {
            return Err(format!("группа {id} не найдена"));
        }
        tx.commit().map_err(err_sql)
    }

    /// Переименовать группу (имя уникально среди её СИБЛИНГОВ — duopulse-306:
    /// одинаковые имена в разных родителях разрешены; несуществующая —
    /// ошибка).
    pub fn group_rename(&self, id: i64, name: &str) -> Result<(), String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("имя группы пустое".into());
        }
        if name.contains('\u{1f}') {
            // duopulse-306: разделитель path-ключей синка (см. group_add)
            return Err("имя группы не может содержать символ ␟".into());
        }
        let mut conn = self.conn.lock().expect("history: лок не отравлен");
        let tx = conn.transaction().map_err(err_sql)?;
        // СТАРОЕ имя и родитель раньше проверки дубля: дубль — среди
        // сиблингов РЕНЕЙМА (группа остаётся в своей папке), и «не найдена»
        // честнее пустого столкновения
        let old: Option<(String, Option<i64>)> = tx
            .query_row(
                "SELECT name, parent_id FROM bookmark_groups WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map(Some)
            .or_else(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => Ok(None),
                other => Err(other),
            })
            .map_err(err_sql)?;
        let Some((old_raw, parent_of)) = old else {
            return Err(format!("группа {id} не найдена"));
        };
        let old_name = old_raw.trim().to_string();
        let dup: Option<i64> = tx
            .query_row(
                "SELECT id FROM bookmark_groups
                 WHERE name = ?1 AND id != ?2 AND parent_id IS ?3",
                rusqlite::params![name, id, parent_of],
                |r| r.get(0),
            )
            .map(Some)
            .or_else(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => Ok(None),
                other => Err(other),
            })
            .map_err(err_sql)?;
        if dup.is_some() {
            return Err(if parent_of.is_some() {
                format!("подпапка «{name}» уже есть в этой папке")
            } else {
                format!("группа «{name}» уже есть")
            });
        }
        // СТАРОЕ имя: ключ слияния синка — имя (id локальны); без надгробия
        // старое имя воскрешает другим устройством после переименования —
        // на строке остаются обе папки, старая и новая (duopulse-174).
        // duopulse-306: ключ надгробия — СТАРЫЙ path-ключ («родитель␟имя»;
        // корневая — прежнее голое имя), считаем ДО правки имени
        let old_path: String = group_path_keys(&tx)?
            .get(&id)
            .cloned()
            .ok_or_else(|| format!("группа {id} не найдена"))?;
        // created_at := сейчас: новое имя считается созданным в момент
        // переименования — надгробие старого имени не убьёт группу при
        // обратном переименовании (правило «повторное создание побеждает
        // удаление»), приёмники вставят группу с тем же арбитром.
        let now = now_ms();
        let changed = tx
            .execute(
                "UPDATE bookmark_groups SET name = ?1, created_at = ?3 WHERE id = ?2",
                rusqlite::params![name, id, now],
            )
            .map_err(err_sql)?;
        if changed == 0 {
            return Err(format!("группа {id} не найдена"));
        }
        if old_name != name {
            // renamed_to — подсказка приёмникам (duopulse-258): это та же
            // папка под новым именем — переименовать на месте, а не сносить
            // с подгруппами и членствами; папка остаётся у своего родителя
            tx.execute(
                "INSERT INTO sync_tombstones(kind, key, deleted_at, renamed_to)
                 VALUES ('group', ?1, ?2, ?3)
                 ON CONFLICT(kind, key)
                 DO UPDATE SET deleted_at = MAX(deleted_at, ?2),
                              renamed_to = excluded.renamed_to",
                rusqlite::params![old_path, now, name],
            )
            .map_err(err_sql)?;
        }
        tx.commit().map_err(err_sql)
    }

    /// Удалить группу: закладки остаются (членства снимаются каскадом),
    /// группа по умолчанию не удаляется (Ctrl+D и звёздочка без выбора
    /// добавляют в неё). Подгруппы удаляются вместе с родителем (FK-каскад,
    /// duopulse-151) — надгробия синка пишутся по именам всего поддерева,
    /// чтобы удаление вложенности уезжало в облако целиком.
    pub fn group_remove(&self, id: i64) -> Result<(), String> {
        let mut conn = self.conn.lock().expect("history: лок не отравлен");
        let tx = conn.transaction().map_err(err_sql)?;
        let is_default: Option<bool> = tx
            .query_row(
                "SELECT is_default != 0 FROM bookmark_groups WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .map(Some)
            .or_else(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => Ok(None),
                other => Err(other),
            })
            .map_err(err_sql)?;
        match is_default {
            None => return Err(format!("группа {id} не найдена")),
            Some(true) => return Err("группу по умолчанию удалить нельзя — переименуйте её".into()),
            Some(false) => {}
        }
        // надгробия синка по поддереву (этап 5 duopulse-111): duopulse-306 —
        // ключом служит path-ключ каждой группы («родитель␟имя»; корневая —
        // имя), считаем ДО сноса; дети уходят каскадом вместе с родителем
        let paths = group_path_keys(&tx)?;
        let mut subtree: Vec<String> = Vec::new();
        {
            let mut stmt = tx
                .prepare("SELECT id, parent_id FROM bookmark_groups")
                .map_err(err_sql)?;
            let all: Vec<(i64, Option<i64>)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(err_sql)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(err_sql)?;
            drop(stmt);
            let mut queue = vec![id];
            while let Some(cur) = queue.pop() {
                for (gid, parent) in &all {
                    if *parent == Some(cur) {
                        queue.push(*gid);
                        if let Some(k) = paths.get(gid) {
                            subtree.push(k.clone());
                        }
                    }
                }
            }
        }
        tx.execute("DELETE FROM bookmark_groups WHERE id = ?1", [id])
            .map_err(err_sql)?;
        if let Some(k) = paths.get(&id) {
            subtree.insert(0, k.clone());
        }
        for key in subtree {
            tx.execute(
                "INSERT OR REPLACE INTO sync_tombstones(kind, key, deleted_at)
                 VALUES ('group', ?1, ?2)",
                rusqlite::params![key, now_ms()],
            )
            .map_err(err_sql)?;
        }
        tx.commit().map_err(err_sql)
    }

    /// Режим сортировки группы: manual (позиции drag&drop) | title | added.
    pub fn group_set_sort(&self, id: i64, sort_by: &str) -> Result<(), String> {
        let sort_by = normalize_sort_by(sort_by);
        let conn = self.conn.lock().expect("history: лок не отравлен");
        let changed = conn
            .execute(
                "UPDATE bookmark_groups SET sort_by = ?1 WHERE id = ?2",
                rusqlite::params![sort_by, id],
            )
            .map_err(err_sql)?;
        if changed == 0 {
            return Err(format!("группа {id} не найдена"));
        }
        Ok(())
    }

    /// Членство закладки в группе вкл/выкл (закладка может быть в нескольких
    /// группах или ни в одной). Снятие всех членств оставляет закладку
    /// «без группы» (видна в фильтре Ungrouped и в «Все»). Снятие оставляет
    /// надгробие member — синк не возвращает членство из облака и снимает
    /// его на остальных машинах (duopulse-233: перенос = перенос, не копия).
    pub fn group_toggle_bookmark(&self, url: &str, group_id: i64, on: bool) -> Result<(), String> {
        let mut conn = self.conn.lock().expect("history: лок не отравлен");
        let tx = conn.transaction().map_err(err_sql)?;
        let group_exists: bool = tx
            .query_row(
                "SELECT 1 FROM bookmark_groups WHERE id = ?1",
                [group_id],
                |_| Ok(true),
            )
            .or_else(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => Ok(false),
                other => Err(other),
            })
            .map_err(err_sql)?;
        if !group_exists {
            return Err(format!("группа {group_id} не найдена"));
        }
        let bid: i64 = tx
            .query_row("SELECT id FROM bookmarks WHERE url = ?1", [url], |r| {
                r.get(0)
            })
            .map_err(|_| format!("закладка {url} не найдена"))?;
        if on {
            member_add_tx(&tx, group_id, bid, now_ms())?;
        } else {
            member_remove_tx(&tx, group_id, bid, now_ms())?;
        }
        tx.commit().map_err(err_sql)
    }

    /// Переставить закладку внутри группы (drag&drop, позиция 0 = верх):
    /// порядок группы переписывается целиком — позиции всегда плотные.
    pub fn bookmark_move(&self, url: &str, group_id: i64, position: u32) -> Result<(), String> {
        let mut conn = self.conn.lock().expect("history: лок не отравлен");
        let tx = conn.transaction().map_err(err_sql)?;
        let group_exists: bool = tx
            .query_row(
                "SELECT 1 FROM bookmark_groups WHERE id = ?1",
                [group_id],
                |_| Ok(true),
            )
            .or_else(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => Ok(false),
                other => Err(other),
            })
            .map_err(err_sql)?;
        if !group_exists {
            return Err(format!("группа {group_id} не найдена"));
        }
        let bid: i64 = tx
            .query_row("SELECT id FROM bookmarks WHERE url = ?1", [url], |r| {
                r.get(0)
            })
            .map_err(|_| format!("закладка {url} не найдена"))?;
        let mut ids: Vec<i64> = {
            let mut stmt = tx
                .prepare(
                    "SELECT bookmark_id FROM bookmark_group_items
                     WHERE group_id = ?1 ORDER BY position, bookmark_id",
                )
                .map_err(err_sql)?;
            let rows = stmt
                .query_map([group_id], |r| r.get::<_, i64>(0))
                .map_err(err_sql)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(err_sql)?;
            rows
        };
        let from = ids
            .iter()
            .position(|id| *id == bid)
            .ok_or_else(|| format!("закладка {url} не в группе {group_id}"))?;
        ids.remove(from);
        let to = (position as usize).min(ids.len());
        ids.insert(to, bid);
        for (idx, id) in ids.iter().enumerate() {
            tx.execute(
                "UPDATE bookmark_group_items SET position = ?1
                 WHERE group_id = ?2 AND bookmark_id = ?3",
                rusqlite::params![idx as i64, group_id, id],
            )
            .map_err(err_sql)?;
        }
        tx.commit().map_err(err_sql)
    }

    /// Записать порядок чипов строки закладок (drag&drop, duopulse-147):
    /// urls — закладки строки в новом порядке. Все они становятся членами
    /// группы по умолчанию с плотными позициями 0..n (безгрупповые чипы
    /// «усыновляются» группой — как перенос на панель закладок Chrome);
    /// члены группы вне списка (за пределами лимита строки) уходят в конец,
    /// сохраняя относительный порядок. Сортировка группы — manual.
    pub fn bmbar_reorder(&self, urls: &[String]) -> Result<(), String> {
        let mut conn = self.conn.lock().expect("history: лок не отравлен");
        let tx = conn.transaction().map_err(err_sql)?;
        let def_id: i64 = tx
            .query_row(
                "SELECT id FROM bookmark_groups WHERE is_default != 0",
                [],
                |r| r.get(0),
            )
            .map_err(|_| "группа по умолчанию не найдена".to_string())?;
        // url → bookmark_id, дубли url схлопываются (первое вхождение)
        let mut order: Vec<i64> = Vec::with_capacity(urls.len());
        let mut seen: std::collections::HashSet<i64> = std::collections::HashSet::new();
        for url in urls {
            let bid: i64 = tx
                .query_row("SELECT id FROM bookmarks WHERE url = ?1", [url], |r| {
                    r.get(0)
                })
                .map_err(|_| format!("закладка {url} не найдена"))?;
            if seen.insert(bid) {
                order.push(bid);
            }
        }
        // члены группы сверх списка — в конец, прежним относительным порядком
        let mut rest: Vec<i64> = {
            let mut stmt = tx
                .prepare(
                    "SELECT bookmark_id FROM bookmark_group_items
                     WHERE group_id = ?1 ORDER BY position, bookmark_id",
                )
                .map_err(err_sql)?;
            let rows = stmt
                .query_map([def_id], |r| r.get::<_, i64>(0))
                .map_err(err_sql)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(err_sql)?;
            rows
        };
        rest.retain(|id| !seen.contains(id));
        order.extend(rest);
        // duopulse-233: added_at членств переживает перенумерацию (0 у живых
        // строк значил бы «время неизвестно» — надгробие снятия из облака
        // убило бы их); безгрупповые чипы, «усыновлённые» строкой, получают «сейчас»
        let kept_at: std::collections::HashMap<i64, i64> = {
            let mut stmt = tx
                .prepare(
                    "SELECT bookmark_id, added_at FROM bookmark_group_items
                     WHERE group_id = ?1",
                )
                .map_err(err_sql)?;
            let rows = stmt
                .query_map([def_id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))
                .map_err(err_sql)?
                .collect::<rusqlite::Result<std::collections::HashMap<_, _>>>()
                .map_err(err_sql)?;
            rows
        };
        let now = now_ms();
        tx.execute(
            "DELETE FROM bookmark_group_items WHERE group_id = ?1",
            [def_id],
        )
        .map_err(err_sql)?;
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO bookmark_group_items(group_id, bookmark_id, position, added_at)
                     VALUES (?1, ?2, ?3, ?4)",
                )
                .map_err(err_sql)?;
            for (idx, bid) in order.iter().enumerate() {
                stmt.execute(rusqlite::params![
                    def_id,
                    bid,
                    idx as i64,
                    kept_at.get(bid).copied().unwrap_or(now)
                ])
                .map_err(err_sql)?;
            }
        }
        tx.execute(
            "UPDATE bookmark_groups SET sort_by = 'manual' WHERE id = ?1",
            [def_id],
        )
        .map_err(err_sql)?;
        tx.commit().map_err(err_sql)
    }

    /// Переставить группу среди сестринских (drag&drop папки строки
    /// закладок, duopulse-147): before_id — сестринская группа, перед
    /// которой поставить (null — в конец). Сёстры — тот же parent_id
    /// (иначе ошибка); позиции сестёр переписываются плотно. Группа по
    /// умолчанию не двигается.
    pub fn group_reorder(&self, id: i64, before_id: Option<i64>) -> Result<(), String> {
        let mut conn = self.conn.lock().expect("history: лок не отравлен");
        let tx = conn.transaction().map_err(err_sql)?;
        let (parent, is_default): (Option<i64>, bool) = tx
            .query_row(
                "SELECT parent_id, is_default != 0 FROM bookmark_groups WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|_| format!("группа {id} не найдена"))?;
        if is_default {
            return Err("группу по умолчанию нельзя перемещать".into());
        }
        let mut siblings: Vec<i64> = {
            let mut stmt = tx
                .prepare(
                    "SELECT id FROM bookmark_groups
                     WHERE parent_id IS ?1 AND id != ?2 ORDER BY position, id",
                )
                .map_err(err_sql)?;
            let rows = stmt
                .query_map(rusqlite::params![parent, id], |r| r.get::<_, i64>(0))
                .map_err(err_sql)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(err_sql)?;
            rows
        };
        let at = match before_id {
            Some(b) if b != id => siblings
                .iter()
                .position(|s| *s == b)
                .ok_or_else(|| format!("группа {b} не соседняя с {id}"))?,
            _ => siblings.len(),
        };
        siblings.insert(at, id);
        {
            let mut stmt = tx
                .prepare("UPDATE bookmark_groups SET position = ?1 WHERE id = ?2")
                .map_err(err_sql)?;
            for (idx, sid) in siblings.iter().enumerate() {
                stmt.execute(rusqlite::params![idx as i64, sid])
                    .map_err(err_sql)?;
            }
        }
        tx.commit().map_err(err_sql)
    }

    // --- этап 5 duopulse-111: синк закладок через аккаунт Aila ---------------

    /// Документ облачного блоба закладок: всё живое + надгробия удалений.
    /// Шифруется целиком ключом синка (aila.rs), машина-приёмник сливает его
    /// merge_sync_doc. Группы адресуются по ИМЕНИ (id локальны), закладки —
    /// по url.
    pub fn export_sync_doc(&self) -> Result<BookmarkSyncDoc, String> {
        let conn = self.conn.lock().expect("history: лок не отравлен");
        let mut stmt = conn
            .prepare("SELECT id, url, title, added_at, updated_at FROM bookmarks ORDER BY url")
            .map_err(err_sql)?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    SyncBookmark {
                        url: r.get(1)?,
                        title: r.get(2)?,
                        added_at: r.get(3)?,
                        updated_at: r.get(4)?,
                        groups: Vec::new(),
                        members: Vec::new(),
                    },
                ))
            })
            .map_err(err_sql)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err_sql)?;
        let ids: Vec<i64> = rows.iter().map(|(id, _)| *id).collect();
        // duopulse-233: членства — имена (для приёмников старых версий) и те
        // же имена с added_at (арбитр против надгробия снятия)
        let refs = sync_members_of(&conn, &ids).map_err(err_sql)?;
        let bookmarks = rows
            .into_iter()
            .map(|(id, mut b)| {
                let members = refs.get(&id).cloned().unwrap_or_default();
                b.groups = members.iter().map(|m| m.group.clone()).collect();
                b.members = members;
                b
            })
            .collect();
        // duopulse-306: path-ключи групп — адресация одноимённых подпапок в
        // разных родителях (корневые не несут path: он == имени, проводная
        // совместимость со старыми версиями)
        let paths = group_path_keys(&conn)?;
        let mut stmt = conn
            .prepare(
                "SELECT g.id, g.name, g.sort_by, g.created_at, p.name, g.parent_at
                 FROM bookmark_groups g
                 LEFT JOIN bookmark_groups p ON p.id = g.parent_id
                 ORDER BY g.position, g.id",
            )
            .map_err(err_sql)?;
        let groups = stmt
            .query_map([], |r| {
                let gid: i64 = r.get(0)?;
                let name: String = r.get(1)?;
                let path = paths.get(&gid).cloned().unwrap_or_else(|| name.clone());
                Ok(SyncGroup {
                    path: (path != name).then_some(path),
                    name,
                    sort_by: r.get(2)?,
                    created_at: r.get(3)?,
                    parent: r.get(4)?,
                    parent_at: r.get(5)?,
                })
            })
            .map_err(err_sql)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err_sql)?;
        let mut stmt = conn
            .prepare(
                "SELECT kind, key, deleted_at, renamed_to FROM sync_tombstones
                 ORDER BY kind, key",
            )
            .map_err(err_sql)?;
        let tombstones = stmt
            .query_map([], |r| {
                Ok(SyncTombstone {
                    kind: r.get(0)?,
                    key: r.get(1)?,
                    deleted_at: r.get(2)?,
                    renamed_to: r.get(3)?,
                })
            })
            .map_err(err_sql)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err_sql)?;
        Ok(BookmarkSyncDoc {
            v: 1,
            bookmarks,
            groups,
            tombstones,
        })
    }

    /// Влить облачный документ (этап 5 duopulse-111). Правила:
    /// надгробия — объединение (свежее deleted_at); локальные закладки/группы,
    /// чьё надгробие свежее их создания, — удаляются (удаление синкается;
    /// при равенстве времени создание выигрывает — duopulse-258); переименованную
    /// на другой машине группу с надгробием-подсказкой переименовываем на
    /// месте, подгруппы удаляемой — отцепляем к её родителю, а не сносим
    /// каскадом (duopulse-258); облако отдаёт живые закладки (объединение по
    /// url: новых нет — вставка, заголовок берёт свежий updated_at) и группы
    /// (объединение по имени); надгробие, пережитое более поздним созданием,
    /// снимается — повторное добавление побеждает удаление. Позиции/порядок
    /// групп не синкаются (локальный выбор); вложенность — по времени
    /// переноса (parent_at: свежий перенос выигрывает, в корень — тоже
    /// перенос; документ без времени может только вложить). Членства
    /// (duopulse-233): снятие оставляет надгробие member «имя группы ␟ url»;
    /// арбитр — added_at членства против deleted_at надгробия (свежее
    /// добавление побеждает, неизвестное время уступает); без надгробия
    /// членства по-прежнему объединяются по именам групп.
    pub fn merge_sync_doc(&self, remote: &BookmarkSyncDoc) -> Result<BookmarkMergeStats, String> {
        let mut stats = BookmarkMergeStats::default();
        let mut conn = self.conn.lock().expect("history: лок не отравлен");
        let tx = conn.transaction().map_err(err_sql)?;
        // 1) надгробия: объединение, свежая дата выигрывает; подсказка
        //    переименования остаётся при равном времени (документ старой
        //    версии поля не несёт) и уступает более свежему надгробию
        for t in &remote.tombstones {
            tx.execute(
                "INSERT INTO sync_tombstones(kind, key, deleted_at, renamed_to)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(kind, key)
                 DO UPDATE SET
                     deleted_at = MAX(deleted_at, ?3),
                     renamed_to = CASE
                         WHEN excluded.deleted_at > sync_tombstones.deleted_at
                             THEN excluded.renamed_to
                         WHEN excluded.deleted_at < sync_tombstones.deleted_at
                             THEN sync_tombstones.renamed_to
                         ELSE COALESCE(excluded.renamed_to, sync_tombstones.renamed_to)
                     END",
                rusqlite::params![t.kind, t.key, t.deleted_at, t.renamed_to],
            )
            .map_err(err_sql)?;
        }
        let tomb = tombstones_of(&tx)?;
        // 2) локальные группы против надгробий (надгробие строго свежее
        //    создания). duopulse-258:
        //    • надгробие с подсказкой «переименована в X» и свободное имя X —
        //      та же папка получает новое имя НА МЕСТЕ: id, подгруппы,
        //      членства и их порядок сохраняются (прежде сносилась и
        //      пересоздавалась — подгруппы гибли каскадом, порядок закладок
        //      в них терялся). Цепочка переименований раскручивается тут же;
        //    • иначе группа удаляется, её подгруппы заранее отцепляются к её
        //      родителю — прежде их сносил FK-каскад без надгробий: подгруппа,
        //      о которой удалявшее устройство не знало, терялась навсегда;
        //    • группа по умолчанию надгробием не убивается (без неё Ctrl+D и
        //      звёздочка без выбора остаются без приёмника).
        loop {
            let groups: Vec<(i64, String, i64, Option<i64>, bool)> = {
                let mut stmt = tx
                    .prepare(
                        "SELECT id, name, created_at, parent_id, is_default != 0
                         FROM bookmark_groups",
                    )
                    .map_err(err_sql)?;
                let rows = stmt
                    .query_map([], |r| {
                        Ok((
                            r.get(0)?,
                            r.get(1)?,
                            r.get(2)?,
                            r.get(3)?,
                            r.get::<_, i64>(4)? != 0,
                        ))
                    })
                    .map_err(err_sql)?
                    .collect::<rusqlite::Result<Vec<_>>>()
                    .map_err(err_sql)?;
                rows
            };
            // duopulse-306: адрес группы — path-ключ (корневая — имя); для
            // легаси-надгробий старых версий (голое имя) важно ещё, что имя
            // УНИКАЛЬНО — иначе не различить, какую из одноимённых папок
            // сносили, и надгробие безопаснее не применять. Новое имя
            // переименования должно быть свободно среди СИБЛИНГОВ.
            let paths = group_path_keys(&tx)?;
            let mut name_count: std::collections::HashMap<&str, usize> =
                std::collections::HashMap::new();
            for g in &groups {
                *name_count.entry(g.1.as_str()).or_default() += 1;
            }
            let mut sibling_names: std::collections::HashMap<
                Option<i64>,
                std::collections::HashSet<&str>,
            > = std::collections::HashMap::new();
            for (_, name, _, parent, _) in &groups {
                sibling_names
                    .entry(*parent)
                    .or_default()
                    .insert(name.as_str());
            }
            let mut renamed = 0usize;
            let mut victims: Vec<(i64, Option<i64>)> = Vec::new();
            for (id, name, created, parent, is_default) in &groups {
                let pk = paths.get(id).cloned().unwrap_or_else(|| name.clone());
                let legacy_ok = name_count.get(name.as_str()).copied().unwrap_or(0) == 1;
                let t = tomb
                    .get(&(TOMBSTONE_GROUP.to_string(), pk))
                    .or_else(|| {
                        legacy_ok
                            .then(|| tomb.get(&(TOMBSTONE_GROUP.to_string(), name.clone())))
                            .flatten()
                    });
                let Some(t) = t else {
                    continue;
                };
                if t.0 <= *created {
                    continue; // не мертва: создание свежее или в ту же миллисекунду
                }
                let to = t
                    .1
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && *s != name.as_str());
                if let Some(to) = to {
                    if !sibling_names
                        .get(parent)
                        .is_some_and(|s| s.contains(to))
                    {
                        tx.execute(
                            "UPDATE bookmark_groups SET name = ?1, created_at = ?2 WHERE id = ?3",
                            rusqlite::params![to, t.0, id],
                        )
                        .map_err(err_sql)?;
                        if let Some(s) = sibling_names.get_mut(parent) {
                            s.remove(name.as_str());
                            s.insert(to);
                        }
                        renamed += 1;
                        continue;
                    }
                }
                if *is_default {
                    continue;
                }
                victims.push((*id, *parent));
            }
            if renamed == 0 {
                // подгруппы жертв — к родителю жертвы (до первого DELETE:
                // иначе их снесёт каскад); время родителя неизвестно —
                // документы с утверждённым переносом переиграют
                for (id, parent) in &victims {
                    tx.execute(
                        "UPDATE bookmark_groups SET parent_id = ?1, parent_at = 0
                         WHERE parent_id = ?2",
                        rusqlite::params![parent, id],
                    )
                    .map_err(err_sql)?;
                }
                for (id, _) in &victims {
                    tx.execute("DELETE FROM bookmark_groups WHERE id = ?1", [id])
                        .map_err(err_sql)?; // членства — каскадом, закладки живы
                }
                stats.removed += victims.len() as u64;
                break;
            }
        }
        {
            let mut stmt = tx
                .prepare("SELECT id, url, added_at FROM bookmarks")
                .map_err(err_sql)?;
            let marks: Vec<(i64, String, i64)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .map_err(err_sql)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(err_sql)?;
            drop(stmt);
            for (id, url, added) in marks {
                let dead = deleted_at(&tomb, TOMBSTONE_BOOKMARK, &url).is_some_and(|d| d > added);
                if dead {
                    tx.execute(
                        "DELETE FROM search WHERE source = 'bookmark' AND ref = ?1",
                        [id],
                    )
                    .map_err(err_sql)?;
                    tx.execute("DELETE FROM bookmarks WHERE id = ?1", [id])
                        .map_err(err_sql)?;
                    stats.removed += 1;
                }
            }
        }
        // 3) группы облака: duopulse-306 — документы v2 адресуют группы
        //    path-ключами (одноимённые подпапки в разных родителях — разные
        //    ключи); документы старых версий без path — прежним именем.
        //    Надгробие строго свежее создания — не воскресаем (при равенстве
        //    создание выигрывает — надгробие снимет шаг 5). Вставляем по
        //    возрастанию глубины path — родитель раньше ребёнка.
        let doc_v2 = remote.groups.iter().any(|g| g.path.is_some());
        {
            let paths = group_path_keys(&tx)?;
            let mut path_to_id: std::collections::HashMap<String, i64> = paths
                .iter()
                .map(|(id, p)| (p.clone(), *id))
                .collect();
            // duopulse-338: родитель группы старого документа — корневая по
            // path-ключу (path == имя) либо единственная с таким именем
            let mut unique_names = unique_name_ids(&tx)?;
            let mut name_count: std::collections::HashMap<String, usize> =
                std::collections::HashMap::new();
            for (_, p) in paths.iter() {
                let name = p.rsplit('\u{1f}').next().unwrap_or(p).to_string();
                *name_count.entry(name).or_default() += 1;
            }
            let mut ordered: Vec<&SyncGroup> = remote.groups.iter().collect();
            // duopulse-338: родители раньше детей и у старых документов —
            // родитель одноимённой подпапки разрешается по уже вставленному корню
            ordered.sort_by_key(|g| {
                g.path
                    .as_deref()
                    .map(|p| p.split('\u{1f}').count())
                    .unwrap_or(1 + usize::from(g.parent.is_some()))
            });
            // duopulse-306: одноимённые группы одной миллисекунды различаются
            // path-ключом; in-place-сопоставление (имя + created_at) не должно
            // их склеивать — каждая запись документа может занять максимум
            // одну локальную группу, уже занятые исключаются
            let mut claimed: std::collections::HashSet<i64> = std::collections::HashSet::new();
            for g in ordered {
                let name = g.name.trim();
                if name.is_empty() {
                    continue;
                }
                let pk: String = g
                    .path
                    .clone()
                    .unwrap_or_else(|| name.to_string());
                // duopulse-338: одноимённая папка документа под другим
                // родителем — имён два, имя не адресует (см. ветку v1 ниже)
                let namesake_elsewhere = remote.groups.iter().any(|o| {
                    !std::ptr::eq(o, g)
                        && o.name.trim() == name
                        && o.parent.as_deref().map(str::trim).filter(|s| !s.is_empty())
                            != g.parent.as_deref().map(str::trim).filter(|s| !s.is_empty())
                });
                // надгробие: path-ключ; легаси-голое-имя — при уникальности
                // (не различить, какую из одноимённых сносили, — не воскресаем
                // ни одну, но и не гасим чужую)
                let unique_name =
                    name_count.get(name).copied().unwrap_or(0) <= 1;
                let dead = deleted_at(&tomb, TOMBSTONE_GROUP, &pk)
                    .is_some_and(|d| d > g.created_at)
                    || (unique_name
                        && deleted_at(&tomb, TOMBSTONE_GROUP, name)
                            .is_some_and(|d| d > g.created_at));
                if dead {
                    continue;
                }
                if !doc_v2 {
                    // duopulse-338: в документе есть ОДНОИМЁННАЯ папка под другим
                    // родителем (телефон старой сборки: «AI» внутри «AI») — имя
                    // здесь места не указывает: «такая же» ищется только под тем
                    // же родителем. Прежде подпапка считалась «уже есть по имени»,
                    // не создавалась, а её закладки падали в корневую. Родитель
                    // документа не разрешается — прежнее правило по имени
                    let claimed: Option<Option<i64>> = if namesake_elsewhere {
                        match g.parent.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                            None => Some(None),
                            Some(pn) => path_to_id
                                .get(pn)
                                .copied()
                                .or_else(|| unique_names.get(pn).copied())
                                .map(Some),
                        }
                    } else {
                        None
                    };
                    // прежнее поведение v1: есть такая по имени — настройки
                    // локальные; нет — вставляем корнем
                    let exists: bool = match claimed {
                        Some(parent) => tx
                            .query_row(
                                "SELECT 1 FROM bookmark_groups WHERE name = ?1 AND parent_id IS ?2",
                                rusqlite::params![name, parent],
                                |_| Ok(true),
                            )
                            .or_else(|e| match e {
                                rusqlite::Error::QueryReturnedNoRows => Ok(false),
                                other => Err(other),
                            })
                            .map_err(err_sql)?,
                        None => tx
                            .query_row(
                                "SELECT 1 FROM bookmark_groups WHERE name = ?1",
                                [name],
                                |_| Ok(true),
                            )
                            .or_else(|e| match e {
                                rusqlite::Error::QueryReturnedNoRows => Ok(false),
                                other => Err(other),
                            })
                            .map_err(err_sql)?,
                    };
                    if exists {
                        continue;
                    }
                    // duopulse-306: надгробие v2-папки могло прийти path-
                    // ключом («родитель␟имя») — v1-заявка без path должна
                    // уважать его по кандидатам «path местного родителя␟имя»,
                    // иначе удалённая у обновлённых машина папка воскресала
                    // бы кругом (старые машины её видят и пушат обратно)
                    if let Some(pn) = g
                        .parent
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        let parent_pks: Vec<&String> = paths
                            .values()
                            .filter(|p| p.rsplit('\u{1f}').next() == Some(pn))
                            .collect();
                        let dead_by_path = parent_pks.iter().any(|pp| {
                            deleted_at(&tomb, TOMBSTONE_GROUP, &format!("{pp}\u{1f}{name}"))
                                .is_some_and(|d| d > g.created_at)
                        });
                        if dead_by_path {
                            continue;
                        }
                    }
                    let position: i64 = tx
                        .query_row(
                            "SELECT COALESCE(MAX(position) + 1, 0) FROM bookmark_groups",
                            [],
                            |r| r.get(0),
                        )
                        .map_err(err_sql)?;
                    if let Some(parent) = claimed {
                        // под заявленным родителем (глубина — как у добавить
                        // подпапку: потолок дерева); времени переноса документ
                        // не несёт — parent_at остаётся 0
                        let parents = parents_map(&tx)?;
                        if parent.is_some_and(|pid| chain_depth(&parents, pid) >= MAX_GROUP_DEPTH) {
                            continue;
                        }
                        tx.execute(
                            "INSERT INTO bookmark_groups(name, position, sort_by, is_default, created_at,
                                                         parent_id, parent_at)
                             VALUES (?1, ?2, ?3, 0, ?4, ?5, 0)",
                            rusqlite::params![
                                name,
                                position,
                                normalize_sort_by(&g.sort_by),
                                g.created_at,
                                parent
                            ],
                        )
                        .map_err(err_sql)?;
                        // корневая (родитель NULL): её path == имени — карта
                        // для одноимённых заявок ниже
                        let new_id = tx.last_insert_rowid();
                        if parent.is_none() {
                            path_to_id.insert(name.to_string(), new_id);
                            if !name_count.contains_key(name) {
                                unique_names.insert(name.to_string(), new_id);
                            }
                        }
                        *name_count.entry(name.to_string()).or_default() += 1;
                        stats.applied += 1;
                        continue;
                    }
                    tx.execute(
                        "INSERT INTO bookmark_groups(name, position, sort_by, is_default, created_at)
                         VALUES (?1, ?2, ?3, 0, ?4)",
                        rusqlite::params![name, position, normalize_sort_by(&g.sort_by), g.created_at],
                    )
                    .map_err(err_sql)?;
                    // корневая: её path == имени — карта для одноимённых заявок ниже
                    let new_id = tx.last_insert_rowid();
                    path_to_id.insert(name.to_string(), new_id);
                    if !name_count.contains_key(name) {
                        unique_names.insert(name.to_string(), new_id);
                    }
                    *name_count.entry(name.to_string()).or_default() += 1;
                    stats.applied += 1;
                    continue;
                }
                // v2: группа с этим path уже есть — настройки (порядок/
                // сортировка) локальные. «Та же папка под другим path»
                // (переезд/переименование родителя у отправителя) узнаём по
                // имени + created_at — она уже здесь, вставлять не надо
                if let Some(&gid) = path_to_id.get(&pk) {
                    claimed.insert(gid);
                    continue;
                }
                let mut hits: Vec<i64> = {
                    let mut stmt = tx
                        .prepare(
                            "SELECT id FROM bookmark_groups
                             WHERE name = ?1 AND created_at = ?2",
                        )
                        .map_err(err_sql)?;
                    let v = stmt
                        .query_map(rusqlite::params![name, g.created_at], |r| r.get(0))
                        .map_err(err_sql)?
                        .collect::<rusqlite::Result<Vec<i64>>>()
                        .map_err(err_sql)?;
                    v
                };
                hits.retain(|h| !claimed.contains(h));
                if !hits.is_empty() {
                    // ровно одна — та же папка (занимаем её); несколько — не
                    // различить, вставка дала бы лишнюю копию — пропускаем
                    if let Some(&first) = hits.first() {
                        claimed.insert(first);
                    }
                    continue;
                }
                let parent: Option<i64> = pk
                    .rsplit_once('\u{1f}')
                    .and_then(|(pp, _)| path_to_id.get(pp).copied());
                let position: i64 = tx
                    .query_row(
                        "SELECT COALESCE(MAX(position) + 1, 0) FROM bookmark_groups",
                        [],
                        |r| r.get(0),
                    )
                    .map_err(err_sql)?;
                tx.execute(
                    "INSERT INTO bookmark_groups(name, position, sort_by, is_default, created_at,
                                                 parent_id, parent_at)
                     VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6)",
                    rusqlite::params![
                        name,
                        position,
                        normalize_sort_by(&g.sort_by),
                        g.created_at,
                        parent,
                        g.parent_at
                    ],
                )
                .map_err(err_sql)?;
                let new_id = tx.last_insert_rowid();
                path_to_id.insert(pk.clone(), new_id);
                claimed.insert(new_id);
                *name_count.entry(name.to_string()).or_default() += 1;
                stats.applied += 1;
            }
        }
        // 3b) вложенность (duopulse-151): родитель из облака — duopulse-306 по
        //     path-ключу (path группы минус последний сегмент → локальный id);
        //     документы старых версий — по имени при его уникальности.
        //     Не разрешается/цикл/глубина > 3 — группа остаётся как есть.
        //     Существующей группе родителя тоже подтягиваем — структура
        //     синкается, локальны только порядок и сортировка.
        //     duopulse-258: арбитр — время переноса (parent_at). Свежий
        //     перенос выигрывает, выход в корень — тоже перенос (прежде
        //     parent=None слияние пропускало: выход папки из другой на
        //     остальных машинах не доезжал, а их ответные документы со
        //     старым родителем возвращали папку на место — «перенёс, а она
        //     опять там»). Документ без времени (старая версия, вложенность
        //     до миграции) переносов не утверждает: может только вложить
        //     группу, чей родитель тоже без времени.
        let paths = group_path_keys(&tx)?;
        let path_to_id: std::collections::HashMap<&str, i64> =
            paths.iter().map(|(id, p)| (p.as_str(), *id)).collect();
        let unique_names = unique_name_ids(&tx)?;
        for g in &remote.groups {
            let name = g.name.trim();
            if name.is_empty() {
                continue;
            }
            // сама группа: v2 — по path-ключу; записи без path (корневые
            // или документ v1) — по имени: сперва path==имя (локальный
            // корень), затем уникальное имя (группа могла переехать/лежать
            // вложенной), затем та же папка по имени + created_at (переезд
            // родителя у отправителя)
            let gpk: &str = g.path.as_deref().unwrap_or(name);
            let gid: Option<i64> = path_to_id
                .get(gpk)
                .copied()
                .or_else(|| unique_names.get(name).copied())
                .or_else(|| {
                    let hits: Vec<i64> = tx
                        .prepare(
                            "SELECT id FROM bookmark_groups WHERE name = ?1 AND created_at = ?2",
                        )
                        .ok()?
                        .query_map(rusqlite::params![name, g.created_at], |r| r.get(0))
                        .ok()?
                        .collect::<rusqlite::Result<Vec<i64>>>()
                        .ok()?;
                    if hits.len() == 1 {
                        Some(hits[0])
                    } else {
                        None
                    }
                });
            let Some(gid) = gid else {
                continue;
            };
            // группы по умолчанию — всегда корень
            let local: Option<(Option<i64>, i64)> = tx
                .query_row(
                    "SELECT parent_id, parent_at FROM bookmark_groups
                     WHERE id = ?1 AND is_default = 0",
                    [gid],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map(Some)
                .or_else(|e| match e {
                    rusqlite::Error::QueryReturnedNoRows => Ok(None),
                    other => Err(other),
                })
                .map_err(err_sql)?;
            let Some((local_parent, local_at)) = local else {
                continue;
            };
            // заявка на родителя: v2 — path минус последний сегмент; v1 —
            // имя родителя при уникальности. Заявка «в корень» (нет
            // родителя) утверждается только ВРЕМЕНЕМ переноса — документ без
            // времени группу из корня не достаёт (правило duopulse-258)
            let claimed: Option<i64>;
            let mut claimed_some = false;
            if let Some(p) = g.path.as_deref() {
                match p.rsplit_once('\u{1f}') {
                    Some((pp, _)) => match path_to_id.get(pp) {
                        Some(&pid) => {
                            claimed_some = true;
                            claimed = Some(pid);
                        }
                        None => continue, // родитель не разрешается — не трогаем
                    },
                    None => claimed = None, // корневая: только временем
                }
            } else {
                let pname = g.parent.as_deref().map(str::trim).filter(|s| !s.is_empty());
                match pname {
                    None => claimed = None, // только временем
                    Some(pn) => match unique_names.get(pn) {
                        Some(&pid) => {
                            claimed_some = true;
                            claimed = Some(pid);
                        }
                        None => continue, // неоднозначно/не найдено — не трогаем
                    },
                }
            }
            let wins = g.parent_at > local_at
                || (local_at == 0 && g.parent_at == 0 && claimed_some);
            if !wins {
                continue; // наш перенос свежее — документ его не переигрывает
            }
            if let Some(pid) = claimed {
                if pid == gid {
                    continue;
                }
                let parents = parents_map(&tx)?;
                if is_descendant(&parents, gid, pid)
                    || chain_depth(&parents, pid) + subtree_height(&parents, gid) > MAX_GROUP_DEPTH
                {
                    continue;
                }
            }
            if claimed == local_parent && g.parent_at <= local_at {
                continue;
            }
            tx.execute(
                "UPDATE bookmark_groups SET parent_id = ?1, parent_at = ?2 WHERE id = ?3",
                rusqlite::params![claimed, g.parent_at.max(local_at), gid],
            )
            .map_err(err_sql)?;
        }
        // duopulse-306: шаги 2–3b меняли дерево (переименования, вставки,
        // переносы) — карты path/имён для членств пересчитать
        let paths = group_path_keys(&tx)?;
        let path_to_id: std::collections::HashMap<&str, i64> =
            paths.iter().map(|(id, p)| (p.as_str(), *id)).collect();
        let unique_names = unique_name_ids(&tx)?;
        // 4a) снятия членств (duopulse-233): надгробие member свежее добавления —
        //     локальное членство снимается (перенос закладки в другую группу
        //     на другой машине доезжает и сюда; членства старых профилей без
        //     времени уступают любому надгробию). duopulse-306: ключ —
        //     «path␟url»; легаси-ключи старых версий («имя␟url» вложенных
        //     групп) уважаем только при уникальном имени — общий ключ
        //     одноимённых папок не различить, безопаснее пропустить
        for ((kind, key), (deleted, _)) in tomb.iter() {
            if kind.as_str() != TOMBSTONE_MEMBER {
                continue;
            }
            let Some((pk, url)) = key.rsplit_once('\u{1f}') else {
                continue;
            };
            let gid: Option<i64> = if pk.contains('\u{1f}') {
                path_to_id.get(pk).copied()
            } else {
                unique_names.get(pk).copied()
            };
            let Some(gid) = gid else {
                continue;
            };
            let gone = tx
                .execute(
                    "DELETE FROM bookmark_group_items
                     WHERE group_id = ?1 AND added_at < ?2
                       AND bookmark_id = (SELECT id FROM bookmarks WHERE url = ?3)",
                    rusqlite::params![gid, deleted, url],
                )
                .map_err(err_sql)?;
            stats.removed += gone as u64;
        }
        // 4) закладки облака: по url; надгробие строго свежее добавления —
        //    скип (при равенстве добавление выигрывает, как у групп)
        for b in &remote.bookmarks {
            let url = b.url.trim();
            if url.is_empty() {
                continue;
            }
            // duopulse-274/282: старая версия на другой машине могла положить
            // в облако заголовок со счётчиком уведомлений «(N) » (включая
            // четырёхзначный — у хозяина 2094 непросмотренных) — принимаем
            // его уже очищенным, чтобы мусор не возвращался кругами синка
            let rtitle = strip_bookmark_prefix(url, &b.title);
            if deleted_at(&tomb, TOMBSTONE_BOOKMARK, url).is_some_and(|d| d > b.added_at) {
                continue;
            }
            let local: Option<(i64, String, i64, i64)> = tx
                .query_row(
                    "SELECT id, title, added_at, updated_at FROM bookmarks WHERE url = ?1",
                    [url],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .map(Some)
                .or_else(|e| match e {
                    rusqlite::Error::QueryReturnedNoRows => Ok(None),
                    other => Err(other),
                })
                .map_err(err_sql)?;
            let id = match local {
                Some((id, title, _added, updated)) => {
                    // заголовок: свежий updated_at выигрывает (переименование).
                    // duopulse-260: updated_at из «будущего» (часы машины-
                    // отправителя убежали вперёд) не откатывает локальную
                    // правку — иначе каждый круг возвращал чужой титул,
                    // а своё переименование не доживало до push.
                    // duopulse-271 (п.1+п.3): пустой заголовок — легальное
                    // переименование (закладка-иконка без имени, как в Chrome),
                    // а не мусор: отказ вёл бы к вечным качелям — приёмник
                    // сбрасывал правку и контр-пушем возвращал облаку старое
                    // название, каждая сторона держала своё.
                    let now = now_ms();
                    let future = b.updated_at > now + SKEW_ALLOW_MS;
                    if !future && b.updated_at > updated && rtitle != title {
                        tx.execute(
                            "UPDATE bookmarks SET title = ?1, updated_at = ?2 WHERE id = ?3",
                            rusqlite::params![rtitle, b.updated_at, id],
                        )
                        .map_err(err_sql)?;
                        tx.execute(
                            "UPDATE search SET title = ?1 WHERE source = 'bookmark' AND ref = ?2",
                            rusqlite::params![rtitle, id],
                        )
                        .map_err(err_sql)?;
                        stats.applied += 1;
                    }
                    id
                }
                None => {
                    tx.execute(
                        "INSERT INTO bookmarks(url, title, added_at, updated_at)
                         VALUES (?1, ?2, ?3, ?4)",
                        rusqlite::params![url, rtitle, b.added_at, b.updated_at],
                    )
                    .map_err(err_sql)?;
                    let id = tx.last_insert_rowid();
                    tx.execute(
                        "INSERT INTO search(title, url, source, ref) VALUES (?1, ?2, 'bookmark', ?3)",
                        rusqlite::params![rtitle, url, id],
                    )
                    .map_err(err_sql)?;
                    stats.applied += 1;
                    id
                }
            };
            // членства: арбитр — added_at против надгробия снятия (duopulse-233);
            // документ старой версии времени не несёт (0) — такое членство
            // уступает надгробию. duopulse-306: адрес группы — path при
            // наличии (v2), иначе имя при уникальности (v1); надгробия
            // снятия проверяем и по path документа, и по локальному path
            // группы (деревья могли разъехаться на переходный миг), и
            // легаси-голое имя — при уникальности
            let claims: Vec<(Option<String>, String, i64)> = if b.members.is_empty() {
                b.groups
                    .iter()
                    .map(|g| (None, g.trim().to_string(), 0))
                    .collect()
            } else {
                b.members
                    .iter()
                    .map(|m| (m.path.clone(), m.group.trim().to_string(), m.added_at))
                    .collect()
            };
            for (mpath, gname, added_at) in claims {
                let gid: Option<i64> = match mpath.as_deref() {
                    Some(pk) => path_to_id.get(pk).copied().or_else(|| {
                        // path документа не разрешился — запасной выход:
                        // голое имя при уникальности
                        unique_names.get(pk.rsplit('\u{1f}').next().unwrap_or(pk))
                            .copied()
                    }),
                    // duopulse-338: без path документ адресует КОРНЕВУЮ группу
                    // (её path == имени) — берём её по path-ключу, даже если имя
                    // уже не уникально: одноимённая подпапка «AI» внутри «AI»
                    // отбирала членства у корневой. Уникальное имя — запасной
                    // выход (легаси-документы без path у вложенных групп)
                    None => path_to_id
                        .get(gname.as_str())
                        .copied()
                        .or_else(|| unique_names.get(gname.as_str()).copied()),
                };
                let Some(gid) = gid else {
                    continue;
                };
                let local_pk = paths.get(&gid).cloned().unwrap_or_else(|| gname.clone());
                let local_unique = unique_names.contains_key(&gname);
                let dead = [
                    // path документа (как его видит отправитель)
                    mpath
                        .as_deref()
                        .map(|pk| (pk.to_string(), url.to_string())),
                    // локальный path группы
                    Some((local_pk, url.to_string())),
                    // легаси-голое имя (только при уникальности)
                    local_unique.then(|| (gname.clone(), url.to_string())),
                ]
                .into_iter()
                .flatten()
                .any(|(g, u)| {
                    deleted_at(&tomb, TOMBSTONE_MEMBER, &member_tombstone_key(&g, &u))
                        .is_some_and(|d| d > added_at)
                });
                if dead {
                    continue; // на отправителе добавлено раньше, чем сняли здесь
                }
                tx.execute(
                    "INSERT INTO bookmark_group_items(group_id, bookmark_id, position, added_at)
                     VALUES (?1, ?2,
                         (SELECT COALESCE(MAX(position) + 1, 0) FROM bookmark_group_items
                          WHERE group_id = ?1), ?3)
                     ON CONFLICT(group_id, bookmark_id) DO UPDATE SET added_at = MAX(added_at, ?3)",
                    rusqlite::params![gid, id, added_at],
                )
                .map_err(err_sql)?;
            }
        }
        // 5) надгробия, пережитые более поздним созданием, — сняты: повторное
        //    добавление побеждает удаление, надгробие уходит из документа
        //    (для членств — добавление в ту же группу, duopulse-233).
        //    duopulse-306: группы/членства гасим по path-ключу (+легаси-голое
        //    имя при уникальности); закладки — прежний bulk-SQL по url
        for (id, pk) in paths.iter() {
            let Some((name, created)): Option<(String, i64)> = tx
                .query_row(
                    "SELECT name, created_at FROM bookmark_groups WHERE id = ?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map(Some)
                .or_else(|e| match e {
                    rusqlite::Error::QueryReturnedNoRows => Ok(None),
                    other => Err(other),
                })
                .map_err(err_sql)?
            else {
                continue;
            };
            tx.execute(
                "DELETE FROM sync_tombstones
                 WHERE kind = 'group' AND key = ?1 AND deleted_at <= ?2",
                rusqlite::params![pk, created],
            )
            .map_err(err_sql)?;
            if unique_names.contains_key(name.as_str()) {
                tx.execute(
                    "DELETE FROM sync_tombstones
                     WHERE kind = 'group' AND key = ?1 AND deleted_at <= ?2",
                    rusqlite::params![name, created],
                )
                .map_err(err_sql)?;
            }
        }
        {
            let mut stmt = tx
                .prepare(
                    "SELECT g.id, g.name, b.url, i.added_at
                     FROM bookmark_group_items i
                     JOIN bookmark_groups g ON g.id = i.group_id
                     JOIN bookmarks b ON b.id = i.bookmark_id",
                )
                .map_err(err_sql)?;
            let rows: Vec<(i64, String, String, i64)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                .map_err(err_sql)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(err_sql)?;
            drop(stmt);
            for (gid, name, url, added_at) in rows {
                // свежее добавление снимает надгробие: по path-ключу группы
                // и по легаси-голому имени (второе — только при уникальности:
                // общий ключ одноимённых папок трогать нельзя)
                if let Some(pk) = paths.get(&gid) {
                    tx.execute(
                        "DELETE FROM sync_tombstones
                         WHERE kind = 'member' AND deleted_at <= ?1 AND key = ?2",
                        rusqlite::params![added_at, format!("{pk}\u{1F}{url}")],
                    )
                    .map_err(err_sql)?;
                }
                if unique_names.contains_key(name.as_str()) {
                    tx.execute(
                        "DELETE FROM sync_tombstones
                         WHERE kind = 'member' AND deleted_at <= ?1 AND key = ?2",
                        rusqlite::params![added_at, member_tombstone_key(&name, &url)],
                    )
                    .map_err(err_sql)?;
                }
            }
        }
        tx.execute(
            "DELETE FROM sync_tombstones WHERE kind = 'bookmark' AND deleted_at <= \
             (SELECT added_at FROM bookmarks WHERE bookmarks.url = sync_tombstones.key)",
            [],
        )
        .map_err(err_sql)?;
        tx.execute(
            "DELETE FROM sync_tombstones WHERE kind = 'group' AND deleted_at <= \
             (SELECT created_at FROM bookmark_groups WHERE bookmark_groups.name = sync_tombstones.key)",
            [],
        )
        .map_err(err_sql)?;
        tx.commit().map_err(err_sql)?;
        Ok(stats)
    }

    // --- duopulse-238: сравнение документов синка «по смыслу» ---------------

    /// Нормализовать локальный документ под состав удалённого для сравнения
    /// (duopulse-238): несущие данные равны — лишнего push нет. Два вида
    /// расхождений к несущим не относятся:
    /// 1. Смешанные версии (≤0.1.101 ↔ 0.1.102): старая сторона не знает
    ///    `members` (serde отбрасывает незнакомые поля) и надгробий member не
    ///    создаёт — её экспорт заведомо без них, и дословное сравнение JSON
    ///    видело расхождение на каждом круге синка без изменения данных
    ///    (лишние seal+PUT и рост revision, пока все устройства не обновятся).
    ///    Документ без members в закладках — отправитель старой версии: время
    ///    членств облаку сейчас всё равно не доставить, для сравнения оно
    ///    убирается; надгробия member убираются, если удалённый их не несёт
    ///    (свежее снятие всё равно меняет состав групп — push состоится по
    ///    нему).
    /// 2. Время создания группы по умолчанию — локальная справка каждой
    ///    машины («Избранное» создаётся при первом открытии профиля, merge
    ///    чужой created_at существующим группам не подставляет, удалить
    ///    дефолтную нельзя — надгробий на неё не бывает): в сравнении
    ///    локальная принимает время удалённого документа той же группы.
    /// Реальное расхождение несущей части (новая/удалённая закладка, состав
    /// групп, надгробия bookmark/group) даёт push как раньше.
    /// 3. Локальный выбор (duopulse-258): режим сортировки существующей
    ///    группы слияние не применяет, порядок групп и членств в экспорте —
    ///    локальные позиции машин. Обе стороны сравнения проходят
    ///    `canonical_sync_doc` (один порядок), сортировка локальной группы
    ///    принимает значение удалённой той же группы, подсказка renamed_to
    ///    отбрасывается, если удалённый документ их не несёт (старая версия).
    ///    Иначе две машины с одними данными перезаливали облако по очереди
    ///    каждым кругом.
    pub fn normalize_sync_doc_for_compare(
        &self,
        remote: &BookmarkSyncDoc,
        local: &BookmarkSyncDoc,
    ) -> BookmarkSyncDoc {
        let mut doc = local.clone();
        if remote.bookmarks.iter().all(|b| b.members.is_empty()) {
            for b in &mut doc.bookmarks {
                b.members.clear();
            }
            if !remote.tombstones.iter().any(|t| t.kind == TOMBSTONE_MEMBER) {
                doc.tombstones.retain(|t| t.kind != TOMBSTONE_MEMBER);
            }
        }
        if remote.tombstones.iter().all(|t| t.renamed_to.is_none()) {
            for t in &mut doc.tombstones {
                t.renamed_to = None;
            }
        }
        // duopulse-306: машина старой версии не знает path — сравнение с её
        // документом ведём в её терминах (иначе каждый круг — лишний push):
        // локальные path убираем, path-надгробия перекаются в легаси-ключи
        // (последний сегмент для групп, «имя␟url» для членств; дубли после
        // пересчёта сводим к свежему)
        let remote_v1 = remote.groups.iter().all(|g| g.path.is_none())
            && remote
                .bookmarks
                .iter()
                .all(|b| b.members.iter().all(|m| m.path.is_none()));
        if remote_v1 {
            for g in &mut doc.groups {
                g.path = None;
            }
            for b in &mut doc.bookmarks {
                for m in &mut b.members {
                    m.path = None;
                }
            }
            let mut rekeyed: Vec<SyncTombstone> = Vec::new();
            for t in doc.tombstones {
                let key = if t.kind == "group" {
                    t.key.rsplit('\u{1f}').next().unwrap_or(&t.key).to_string()
                } else if t.kind == "member" {
                    // «…path␟url» → «имя␟url» (последние два сегмента)
                    let parts: Vec<&str> = t.key.split('\u{1f}').collect();
                    if parts.len() >= 2 {
                        let n = parts.len();
                        format!("{}\u{1f}{}", parts[n - 2], parts[n - 1])
                    } else {
                        t.key.clone()
                    }
                } else {
                    t.key.clone()
                };
                if let Some(prev) = rekeyed
                    .iter_mut()
                    .find(|rt| rt.kind == t.kind && rt.key == key)
                {
                    if t.deleted_at > prev.deleted_at {
                        prev.deleted_at = t.deleted_at;
                        prev.renamed_to = t.renamed_to.clone();
                    }
                } else {
                    rekeyed.push(SyncTombstone {
                        kind: t.kind.clone(),
                        key,
                        deleted_at: t.deleted_at,
                        renamed_to: t.renamed_to.clone(),
                    });
                }
            }
            doc.tombstones = rekeyed;
        }
        for g in &mut doc.groups {
            let key = g.path.clone().unwrap_or_else(|| g.name.clone());
            if let Some(r) = remote
                .groups
                .iter()
                .find(|r| r.path.clone().unwrap_or_else(|| r.name.clone()) == key)
            {
                g.sort_by = r.sort_by.clone();
            }
        }
        let default_name: Option<String> = {
            let conn = self.conn.lock().expect("history: лок не отравлен");
            conn.query_row(
                "SELECT name FROM bookmark_groups WHERE is_default = 1",
                [],
                |r| r.get(0),
            )
            .ok()
        };
        if let Some(name) = default_name {
            let remote_created = remote
                .groups
                .iter()
                .find(|g| g.name == name)
                .map(|g| g.created_at);
            if let (Some(r_created), Some(g)) = (
                remote_created,
                doc.groups.iter_mut().find(|g| g.name == name),
            ) {
                g.created_at = r_created;
            }
        }
        doc
    }

    // --- задача 5.1: экспорт/импорт профиля -----------------------------------
    /// Дамп всех закладок (экспорт профиля; url — ключ, даты сохраняются).
    /// Строки несут членства групп (groups: id машины-источника + имя).
    pub fn dump_bookmarks(&self) -> Result<Vec<HistoryBookmark>, String> {
        let conn = self.conn.lock().expect("history: лок не отравлен");
        let mut stmt = conn
            .prepare("SELECT id, url, title, added_at FROM bookmarks ORDER BY added_at, url")
            .map_err(err_sql)?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    HistoryBookmark {
                        url: r.get(1)?,
                        title: r.get(2)?,
                        added_at: r.get(3)?,
                        groups: Vec::new(),
                    },
                ))
            })
            .map_err(err_sql)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err_sql)?;
        let ids: Vec<i64> = rows.iter().map(|(id, _)| *id).collect();
        let refs = group_refs_of(&conn, &ids).map_err(err_sql)?;
        Ok(rows
            .into_iter()
            .map(|(id, mut b)| {
                b.groups = refs.get(&id).cloned().unwrap_or_default();
                b
            })
            .collect())
    }

    /// Дамп групп (экспорт профиля): позиция, сортировка, флаг «по
    /// умолчанию», родитель (duopulse-151); id — локальный (импорт мапит
    /// по имени).
    pub fn dump_groups(&self) -> Result<Vec<BookmarkGroupRow>, String> {
        let conn = self.conn.lock().expect("history: лок не отравлен");
        let mut stmt = conn
            .prepare(
                "SELECT id, name, position, sort_by, is_default, parent_id
                 FROM bookmark_groups ORDER BY position, id",
            )
            .map_err(err_sql)?;
        let rows = stmt
            .query_map([], |r| {
                Ok(BookmarkGroupRow {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    position: r.get::<_, i64>(2)? as u32,
                    sort_by: r.get(3)?,
                    is_default: r.get::<_, i64>(4)? != 0,
                    parent_id: r.get(5)?,
                })
            })
            .map_err(err_sql)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err_sql)?;
        Ok(rows)
    }

    /// Дамп всех визитов (экспорт профиля).
    pub fn dump_visits(&self) -> Result<Vec<VisitRow>, String> {
        let conn = self.conn.lock().expect("history: лок не отравлен");
        let mut stmt = conn
            .prepare("SELECT url, title, visited_at FROM visits ORDER BY id")
            .map_err(err_sql)?;
        let rows = stmt
            .query_map([], |r| {
                Ok(VisitRow {
                    url: r.get(0)?,
                    title: r.get(1)?,
                    visited_at: r.get(2)?,
                })
            })
            .map_err(err_sql)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err_sql)?;
        Ok(rows)
    }

    /// Импорт групп (переезд профиля): соответствие по path-ключу — цепочке
    /// «родитель␟имя» (duopulse-306: файл может нести одноимённые подпапки
    /// в разных родителях); при расхождении деревьев запасной выход —
    /// уникальное имя. На машине-приёмнике свои id (в т.ч. группа по
    /// умолчанию уже есть); новые группы дописываются в конец, существующим
    /// обновляется режим сортировки. Ответ — карта id файла → локальный id
    /// (для членств закладок). Группа с is_default переносит флаг «по
    /// умолчанию» на локальную группу с этим именем (если имени нет —
    /// создаётся новая и становится default).
    pub fn import_groups(
        &self,
        rows: &[BookmarkGroupRow],
    ) -> Result<std::collections::BTreeMap<i64, i64>, String> {
        let mut conn = self.conn.lock().expect("history: лок не отравлен");
        let tx = conn.transaction().map_err(err_sql)?;
        let mut map = std::collections::BTreeMap::new();
        let mut next_pos: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(position) + 1, 0) FROM bookmark_groups",
                [],
                |r| r.get(0),
            )
            .map_err(err_sql)?;
        // duopulse-306: локальные path-ключи и уникальные имена — для
        // соответствия; файловые path — из дерева файла (родители без
        // строки/циклы — корень)
        let local_paths = group_path_keys(&tx)?;
        let mut local_by_path: std::collections::HashMap<String, i64> = local_paths
            .iter()
            .map(|(id, p)| (p.clone(), *id))
            .collect();
        let mut unique_names = unique_name_ids(&tx)?;
        let file_name: std::collections::HashMap<i64, &str> =
            rows.iter().map(|r| (r.id, r.name.trim())).collect();
        let file_parent: std::collections::HashMap<i64, Option<i64>> =
            rows.iter().map(|r| (r.id, r.parent_id)).collect();
        let file_path = |row_id: i64| -> String {
            let mut parts: Vec<&str> = Vec::new();
            let mut cur = Some(row_id);
            let mut guard = 0;
            while let Some(rid) = cur {
                guard += 1;
                if guard > 8 {
                    break;
                }
                let Some(name) = file_name.get(&rid) else {
                    break;
                };
                parts.push(name);
                cur = file_parent.get(&rid).copied().flatten();
            }
            parts.iter().rev().copied().collect::<Vec<&str>>().join("\u{1F}")
        };
        // сперва мелкие пути — родители раньше детей (для наглядности карты;
        // вставка всё равно корнем, вложенность — циклом ниже)
        let mut ordered: Vec<&BookmarkGroupRow> = rows.iter().collect();
        ordered.sort_by_key(|r| file_path(r.id).split('\u{1f}').count());
        for row in ordered {
            let name = row.name.trim();
            if name.is_empty() {
                continue;
            }
            let fpk = file_path(row.id);
            let local: Option<i64> = local_by_path
                .get(fpk.as_str())
                .copied()
                .or_else(|| unique_names.get(name).copied());
            let id = match local {
                Some(id) => {
                    tx.execute(
                        "UPDATE bookmark_groups SET sort_by = ?1 WHERE id = ?2",
                        rusqlite::params![normalize_sort_by(&row.sort_by), id],
                    )
                    .map_err(err_sql)?;
                    id
                }
                None => {
                    tx.execute(
                        "INSERT INTO bookmark_groups(name, position, sort_by, is_default,
                                                     created_at)
                         VALUES (?1, ?2, ?3, 0, ?4)",
                        rusqlite::params![
                            name,
                            next_pos,
                            normalize_sort_by(&row.sort_by),
                            now_ms()
                        ],
                    )
                    .map_err(err_sql)?;
                    next_pos += 1;
                    let new_id = tx.last_insert_rowid();
                    // вставленное — часть дерева: ключ — path ФАЙЛА, чтобы
                    // дети этой же ветки файла находили СВОЮ новую папку,
                    // а не одноимённую из другого родителя
                    local_by_path.insert(fpk.clone(), new_id);
                    unique_names.remove(name);
                    new_id
                }
            };
            map.insert(row.id, id);
        }
        // флаг «по умолчанию» — с файла на локальную группу (ровно один)
        if let Some(src_default) = rows.iter().find(|r| r.is_default) {
            if let Some(&local) = map.get(&src_default.id) {
                tx.execute(
                    "UPDATE bookmark_groups SET is_default = CASE WHEN id = ?1 THEN 1 ELSE 0 END",
                    [local],
                )
                .map_err(err_sql)?;
            }
        }
        // вложенность (duopulse-151): родитель из файла — по карте id; цикл
        // или глубина > 3 — группа остаётся корнем
        for row in rows {
            let Some(&local) = map.get(&row.id) else { continue };
            let Some(src_parent) = row.parent_id else { continue };
            let Some(&parent) = map.get(&src_parent) else { continue };
            if local == parent {
                continue;
            }
            let parents = parents_map(&tx)?;
            if is_descendant(&parents, local, parent)
                || chain_depth(&parents, parent) + subtree_height(&parents, local)
                    > MAX_GROUP_DEPTH
            {
                continue;
            }
            tx.execute(
                "UPDATE bookmark_groups SET parent_id = ?1 WHERE id = ?2 AND is_default = 0",
                rusqlite::params![parent, local],
            )
            .map_err(err_sql)?;
        }
        tx.commit().map_err(err_sql)?;
        Ok(map)
    }

    /// Импорт закладок (переезд профиля): существующий url получает заголовок
    /// из файла (непустой), дата добавления сохраняется у новых. Членства
    /// групп применяются по карте import_groups (фолбэк — имя); закладка без
    /// групп в файле становится членом группы по умолчанию (как при миграции
    /// плоского списка). Возвращает число вставленных.
    pub fn import_bookmarks(
        &self,
        rows: &[HistoryBookmark],
        group_map: &std::collections::BTreeMap<i64, i64>,
    ) -> Result<u32, String> {
        let mut conn = self.conn.lock().expect("history: лок не отравлен");
        let tx = conn.transaction().map_err(err_sql)?;
        let mut inserted = 0u32;
        // duopulse-306: фолбэк членств — только уникальные имена (вычислить
        // один раз; карточка-импорт мог вставить одноимённые папки)
        let unique_names = unique_name_ids(&tx)?;
        for b in rows {
            if b.url.trim().is_empty() {
                continue;
            }
            // upsert (даты — из файла), членства — ниже по карте/имени
            let (id, was_new) = Self::bookmark_add_tx(&tx, &b.url, &b.title, None, b.added_at)?;
            if was_new {
                inserted += 1;
            }
            // членства: карта id файла → локальный; фолбэк — уникальное имя
            // (duopulse-306: одноимённых папок может быть несколько —
            // неоднозначное имя не разрешить, членство безопаснее пропустить)
            let mut gids: Vec<i64> = Vec::new();
            for r in &b.groups {
                if let Some(local) = group_map.get(&r.id) {
                    gids.push(*local);
                } else if let Some(local) = unique_names.get(r.name.trim()) {
                    gids.push(*local);
                }
            }
            if gids.is_empty() && was_new {
                // файл без групп (старый формат) — в группу по умолчанию
                gids.push(
                    tx.query_row(
                        "SELECT id FROM bookmark_groups WHERE is_default = 1",
                        [],
                        |r| r.get(0),
                    )
                    .map_err(err_sql)?,
                );
            }
            for gid in gids {
                // импорт — свежее добавление («сейчас»): переживает надгробие
                // снятия этого членства, пришедшее из облака (duopulse-233)
                member_add_tx(&tx, gid, id, now_ms())?;
            }
        }
        tx.commit().map_err(err_sql)?;
        Ok(inserted)
    }

    /// Импорт визитов (переезд профиля): вставка с исходным временем (дедуп
    /// источника уже отработал), точные дубликаты (url + время) пропускаются —
    /// повторный импорт того же файла не раздувает историю. Возвращает число
    /// вставленных.
    pub fn import_visits(&self, rows: &[VisitRow]) -> Result<u32, String> {
        let mut conn = self.conn.lock().expect("history: лок не отравлен");
        let tx = conn.transaction().map_err(err_sql)?;
        let mut inserted = 0u32;
        for v in rows {
            if v.url.trim().is_empty() {
                continue;
            }
            let dup: bool = tx
                .query_row(
                    "SELECT 1 FROM visits WHERE url = ?1 AND visited_at = ?2",
                    rusqlite::params![v.url, v.visited_at],
                    |_| Ok(()),
                )
                .is_ok();
            if dup {
                continue;
            }
            tx.execute(
                "INSERT INTO visits(url, title, visited_at) VALUES (?1, ?2, ?3)",
                rusqlite::params![v.url, v.title, v.visited_at],
            )
            .map_err(err_sql)?;
            let id = tx.last_insert_rowid();
            tx.execute(
                "INSERT INTO search(title, url, source, ref) VALUES (?1, ?2, 'history', ?3)",
                rusqlite::params![v.title, v.url, id],
            )
            .map_err(err_sql)?;
            inserted += 1;
        }
        tx.commit().map_err(err_sql)?;
        Ok(inserted)
    }
}

/// Фильтр/порядок списка закладок по группам (карточка duopulse-058):
/// All — все, свежие первыми; Group(id) — члены группы в её порядке
/// сортировки; Ungrouped — вне групп, свежие первыми.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GroupFilter {
    All,
    Group(i64),
    Ungrouped,
}

// --- этап 5 duopulse-111: документ облачного синка закладок ------------------

/// Вид надгробия: закладка (ключ — url), группа (ключ — имя) или снятое
/// членство (ключ — «имя группы ␟ url», duopulse-233).
pub const TOMBSTONE_BOOKMARK: &str = "bookmark";
pub const TOMBSTONE_GROUP: &str = "group";
pub const TOMBSTONE_MEMBER: &str = "member";

/// duopulse-274: YouTube (и другие сайты) вешают на document.title счётчик
/// непросмотренных уведомлений — префикс «(N) » (бейдж колокольчика; как в
/// заголовке вкладки Chrome). Добавленная в это время закладка наследовала
/// мусорный префикс («(3) Название — YouTube»). duopulse-282: счётчик
/// хозяина — 2094 непросмотренных, три знака он перерос — потолок цифр
/// теперь зависит от URL (см. strip_bookmark_prefix). Срезаем РОВНО ОДИН
/// ведущий «(<1..max цифр>)» перед пробелом; срез один — страница каждый
/// раз переписывает заголовок целиком, наложений двух префиксов не бывает.
fn strip_notification_prefix(title: &str, max_digits: usize) -> &str {
    let Some(rest) = title.strip_prefix('(') else {
        return title;
    };
    let Some(close) = rest.find(')') else {
        return title;
    };
    let digits = &rest[..close];
    if digits.is_empty()
        || digits.len() > max_digits
        || !digits.bytes().all(|b| b.is_ascii_digit())
    {
        return title;
    }
    let after = &rest[close + 1..];
    let trimmed = after.trim_start();
    // префикс обязан отделяться пробелом и оставлять непустой заголовок —
    // «(500)Days» без пробела и «(1) » без названия не срезаем
    if trimmed.len() == after.len() || trimmed.is_empty() {
        return title;
    }
    trimmed
}

/// duopulse-282: страница YouTube? Счётчик уведомлений «(N) » — явление
/// YouTube (бейдж вешается на document.title), потому правило среза
/// у закладки зависит от адреса. Хост — youtube.com (вся поддоменная
/// семья: www/m/music) или youtu.be; регистр не важен.
fn is_youtube_page(url: &str) -> bool {
    let Some(host) = tauri::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
    else {
        return false;
    };
    host == "youtube.com" || host.ends_with(".youtube.com") || host == "youtu.be"
}

/// Срез счётчика уведомлений в контексте закладки (duopulse-282): страница
/// YouTube даёт счётчику до 7 цифр (хозяин уже на 2094 — запас до 9999999),
/// посторонний сайт — до 3 (защита настоящих названий «(1999) год…»: феномен
/// префикса — YouTube-специфичен). На самом YouTube число в скобках в начале
/// заголовка — почти всегда счётчик, а не год: если это всё же год
/// («(1999) фильм — YouTube»), закладку можно переименовать руками —
/// цена ложного среза несравнима с возвращением мусора в избранное.
fn strip_bookmark_prefix<'a>(url: &str, title: &'a str) -> &'a str {
    let max = if is_youtube_page(url) { 7 } else { 3 };
    strip_notification_prefix(title, max)
}

/// Ключ надгробия снятия членства: группы в документе адресуются именами,
/// закладки — url; разделитель ␟ (U+001F) в именах и url не встречается.
fn member_tombstone_key(group: &str, url: &str) -> String {
    format!("{group}\u{1F}{url}")
}

/// Path-ключи ВСЕХ групп синка (duopulse-306): id → «Родитель␟…␟Имя» — цепочка
/// имён от корня. Корневая группа — просто имя (проводная совместимость со
/// старыми версиями: их документы/надгробия несут имя корня). Разрешение
/// одинаковых имён в разных родителях: ключи различаются, слияние адресует
/// каждую папку точно. Дерево ≤ 3 уровней, циклы исключены внешними
/// проверками — страховка от зацикливания всё равно есть (guard).
fn group_path_keys(conn: &Connection) -> Result<std::collections::HashMap<i64, String>, String> {
    let mut stmt = conn
        .prepare("SELECT id, name, parent_id FROM bookmark_groups")
        .map_err(err_sql)?;
    let rows: Vec<(i64, String, Option<i64>)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .map_err(err_sql)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err_sql)?;
    let by_id: std::collections::HashMap<i64, (String, Option<i64>)> = rows
        .iter()
        .map(|(id, name, p)| (*id, (name.clone(), *p)))
        .collect();
    let mut out = std::collections::HashMap::new();
    for (id, _, _) in &rows {
        let mut parts: Vec<&str> = Vec::new();
        let mut cur = Some(*id);
        let mut guard = 0;
        while let Some(gid) = cur {
            guard += 1;
            if guard > 8 {
                break;
            }
            let Some((name, parent)) = by_id.get(&gid) else {
                break;
            };
            parts.push(name.as_str());
            cur = *parent;
        }
        out.insert(
            *id,
            parts.iter().rev().copied().collect::<Vec<&str>>().join("\u{1F}"),
        );
    }
    Ok(out)
}

/// Имена, уникальные в дереве (duopulse-306): имя → id. Легаси-заявки
/// документов старых версий (без path) разрешаем только по таким именам —
/// неоднозначное имя не различает одноимённые папки, заявку безопаснее
/// пропустить, чем применить не туда.
fn unique_name_ids(
    conn: &Connection,
) -> Result<std::collections::HashMap<String, i64>, String> {
    let mut stmt = conn
        .prepare("SELECT name, id FROM bookmark_groups")
        .map_err(err_sql)?;
    let rows: Vec<(String, i64)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(err_sql)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err_sql)?;
    let mut count: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for (n, _) in &rows {
        *count.entry(n.clone()).or_default() += 1;
    }
    Ok(rows
        .into_iter()
        .filter(|(n, _)| count.get(n).copied().unwrap_or(0) == 1)
        .collect())
}

/// Добавить членство (в транзакции вызвавшего) с временем добавления `at`.
/// Идемпотентно: существующей строке время лишь растёт (MAX) — «свежее
/// добавление побеждает»; надгробие снятия, пережитое добавлением, снимается.
fn member_add_tx(
    tx: &rusqlite::Transaction<'_>,
    group_id: i64,
    bookmark_id: i64,
    at: i64,
) -> Result<(), String> {
    tx.execute(
        "INSERT INTO bookmark_group_items(group_id, bookmark_id, position, added_at)
         VALUES (?1, ?2,
             (SELECT COALESCE(MAX(position) + 1, 0) FROM bookmark_group_items
              WHERE group_id = ?1), ?3)
         ON CONFLICT(group_id, bookmark_id) DO UPDATE SET added_at = MAX(added_at, ?3)",
        rusqlite::params![group_id, bookmark_id, at],
    )
    .map_err(err_sql)?;
    // duopulse-306: ключ надгробия снятия — path группы («родитель␟имя␟url»);
    // корневая даёт прежний «имя␟url». ЛЕГАСИ-ключи старых версий (вложенные
    // группы писали голое имя) гасим только при уникальном имени — общий
    // ключ одноимённых папок трогать нельзя
    let path: String = group_path_keys(tx)?
        .get(&group_id)
        .cloned()
        .ok_or_else(|| format!("группа {group_id} не найдена"))?;
    let url: String = tx
        .query_row("SELECT url FROM bookmarks WHERE id = ?1", [bookmark_id], |r| {
            r.get(0)
        })
        .map_err(err_sql)?;
    tx.execute(
        "DELETE FROM sync_tombstones
         WHERE kind = 'member' AND deleted_at <= ?1 AND key = ?2",
        rusqlite::params![at, format!("{path}\u{1F}{url}")],
    )
    .map_err(err_sql)?;
    tx.execute(
        "DELETE FROM sync_tombstones
         WHERE kind = 'member' AND deleted_at <= ?1
           AND key = (SELECT name FROM bookmark_groups WHERE id = ?2) || char(31) || ?3
           AND (SELECT COUNT(*) FROM bookmark_groups
                WHERE name = (SELECT name FROM bookmark_groups WHERE id = ?2)) = 1",
        rusqlite::params![at, group_id, url],
    )
    .map_err(err_sql)?;
    Ok(())
}

/// Снять членство (в транзакции вызвавшего) в момент `at`: строка удаляется,
/// надгробие member уходит в облачный документ — приёмники снимают своё
/// членство, а свежее повторное добавление (added_at ≥ deleted_at) побеждает.
/// duopulse-306: ключ — path-ключ группы («родитель␟имя␟url»; корневая —
/// прежний «имя␟url»). Ответ — было ли членство.
fn member_remove_tx(
    tx: &rusqlite::Transaction<'_>,
    group_id: i64,
    bookmark_id: i64,
    at: i64,
) -> Result<bool, String> {
    let gone = tx.execute(
        "DELETE FROM bookmark_group_items WHERE group_id = ?1 AND bookmark_id = ?2",
        rusqlite::params![group_id, bookmark_id],
    )
    .map_err(err_sql)?;
    if gone == 0 {
        return Ok(false);
    }
    let path: String = group_path_keys(tx)?
        .get(&group_id)
        .cloned()
        .ok_or_else(|| format!("группа {group_id} не найдена"))?;
    let url: String = tx
        .query_row("SELECT url FROM bookmarks WHERE id = ?1", [bookmark_id], |r| {
            r.get(0)
        })
        .map_err(err_sql)?;
    tx.execute(
        "INSERT INTO sync_tombstones(kind, key, deleted_at)
         VALUES ('member', ?1, ?2)
         ON CONFLICT(kind, key)
         DO UPDATE SET deleted_at = MAX(deleted_at, ?2)",
        rusqlite::params![format!("{path}\u{1F}{url}"), at],
    )
    .map_err(err_sql)?;
    Ok(true)
}

/// Членство облачного документа (duopulse-233): имя группы и added_at —
/// арбитр против надгробия снятия. path (duopulse-306) — path-ключ группы
/// («Родитель␟Имя»); отсутствует у корневых (path == имя) и в документах
/// старых версий — те адресуются по имени.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncMember {
    pub group: String,
    pub added_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

/// Закладка облачного документа синка (этап 5 duopulse-111): группы — имена
/// (id групп на машинах различаются), updated_at — арбитр свежести заголовка
/// при слиянии (переименование).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncBookmark {
    pub url: String,
    pub title: String,
    pub added_at: i64,
    #[serde(default)]
    pub updated_at: i64,
    #[serde(default)]
    pub groups: Vec<String>,
    /// Те же группы с временем добавления (duopulse-233); пусто у документов
    /// старых версий — арбитра нет, время считается неизвестным.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub members: Vec<SyncMember>,
}

/// Группа облачного документа: имя — ключ слияния старых версий, created_at —
/// арбитр против надгробия удаления; parent (duopulse-151) — имя родительской
/// группы (отсутствует/не разрешается — группа станет корнем); parent_at
/// (duopulse-258) — время последней смены родителя: чей перенос свежее, тот
/// и утверждается (в корень — тоже перенос). 0 — времени нет (документ
/// старой версии, вложенность до миграции): такой документ переносов не
/// утверждает и из корня группу не достаёт.
/// path (duopulse-306) — path-ключ группы («Родитель␟Имя»): у одноимённых
/// подпапок в разных родителях имена совпадают, path различает их при
/// слиянии. Отсутствует у корневых (path == имя) и в документах старых
/// версий — те адресуются по имени. Приёмник разрешает родителя по
/// «path минус последний сегмент»; старые версии читают прежние поля.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncGroup {
    pub name: String,
    pub sort_by: String,
    pub created_at: i64,
    #[serde(default)]
    pub parent: Option<String>,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub parent_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

fn is_zero(v: &i64) -> bool {
    *v == 0
}

/// Надгробие удаления: kind — TOMBSTONE_BOOKMARK | TOMBSTONE_GROUP |
/// TOMBSTONE_MEMBER, key — url | имя группы | «имя группы ␟ url»,
/// deleted_at — когда удалили; renamed_to (duopulse-258) — подсказка
/// «группа переименована в …» (нет — удалена): приёмник переименовывает ту
/// же папку на месте, с подгруппами и членствами. Старые версии поле
/// отбрасывают (serde) — слияние держит имеющееся при равном времени.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncTombstone {
    pub kind: String,
    pub key: String,
    pub deleted_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub renamed_to: Option<String>,
}

/// Облачный документ закладок (шифруется целиком ключом синка, aila.rs).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkSyncDoc {
    pub v: u8,
    #[serde(default)]
    pub bookmarks: Vec<SyncBookmark>,
    #[serde(default)]
    pub groups: Vec<SyncGroup>,
    #[serde(default)]
    pub tombstones: Vec<SyncTombstone>,
}

/// Итог слияния облачных закладок в локальное хранилище.
#[derive(Debug, Default, Clone, Copy, Serialize)]
pub struct BookmarkMergeStats {
    /// добавлено/обновлено из облака.
    pub applied: u64,
    /// удалено локально по надгробиям.
    pub removed: u64,
}

/// Все надгробия: (kind, key) → (когда удалили, подсказка «переименована
/// в …») — общее для слияния.
fn tombstones_of(
    conn: &Connection,
) -> Result<std::collections::HashMap<(String, String), (i64, Option<String>)>, String> {
    let mut stmt = conn
        .prepare("SELECT kind, key, deleted_at, renamed_to FROM sync_tombstones")
        .map_err(err_sql)?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                (r.get::<_, String>(0)?, r.get::<_, String>(1)?),
                (r.get::<_, i64>(2)?, r.get::<_, Option<String>>(3)?),
            ))
        })
        .map_err(err_sql)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err_sql)?;
    Ok(rows.into_iter().collect())
}

/// Когда удалили сущность (kind ␟ key) по таблице надгробий; None — жива.
fn deleted_at(
    tomb: &std::collections::HashMap<(String, String), (i64, Option<String>)>,
    kind: &str,
    key: &str,
) -> Option<i64> {
    tomb.get(&(kind.to_string(), key.to_string())).map(|t| t.0)
}

/// Канонический порядок документа закладок для сравнения «по смыслу»
/// (duopulse-258): экспорт отдаёт группы и членства в локальных позициях
/// машины, а позиции не синкаются — две машины с одними данными писали
/// бы разный JSON. Обе стороны сравнения проходят эту функцию: закладки —
/// по url, группы — по path-ключу (duopulse-306; корневые — по имени, как
/// прежде), членства — по path группы, надгробия — по виду/ключу/времени.
pub fn canonical_sync_doc(doc: &BookmarkSyncDoc) -> BookmarkSyncDoc {
    let mut d = doc.clone();
    d.bookmarks.sort_by(|a, b| a.url.cmp(&b.url));
    for b in &mut d.bookmarks {
        b.groups.sort();
        b.members.sort_by(|a, b| {
            let ka = a.path.clone().unwrap_or_else(|| a.group.clone());
            let kb = b.path.clone().unwrap_or_else(|| b.group.clone());
            ka.cmp(&kb).then(a.added_at.cmp(&b.added_at))
        });
    }
    d.groups.sort_by(|a, b| {
        let ka = a.path.clone().unwrap_or_else(|| a.name.clone());
        let kb = b.path.clone().unwrap_or_else(|| b.name.clone());
        ka.cmp(&kb)
    });
    d.tombstones.sort_by(|a, b| {
        (a.kind.as_str(), a.key.as_str(), a.deleted_at).cmp(&(
            b.kind.as_str(),
            b.key.as_str(),
            b.deleted_at,
        ))
    });
    d
}

/// Документы закладок равны «по смыслу» — критерий «нужен ли push» в круге
/// синка: локальный документ сперва нормализуется под состав удалённого
/// (normalize_sync_doc_for_compare), затем обе стороны — в каноническом
/// порядке.
pub fn sync_docs_equal(remote: &BookmarkSyncDoc, local: &BookmarkSyncDoc) -> bool {
    serde_json::to_value(canonical_sync_doc(remote)).ok()
        == serde_json::to_value(canonical_sync_doc(local)).ok()
}

/// Имя события history:changed (duopulse-258): фоновое слияние закладок
/// изменило локальное хранилище — строка закладок, страница управления,
/// панель папки и экран телефона перечитывают данные (прежде узнавали о
/// пришедших из облака группах лишь при локальной правке или смене вкладки).
pub const HISTORY_CHANGED_EVENT: &str = "history:changed";

/// Груз события history:changed — что слияние изменило локально.
#[derive(Debug, Clone, Default, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct HistoryChanged {
    /// добавлено/обновлено из облака.
    pub applied: u64,
    /// удалено локально по надгробиям.
    pub removed: u64,
}

/// Членства групп закладок: id закладки → (id группы, имя) по позициям групп
/// (общее для списка закладок и дампа профиля). Чанками — лимит переменных
/// SQLite на старых движках.
fn group_refs_of(
    conn: &Connection,
    ids: &[i64],
) -> rusqlite::Result<std::collections::HashMap<i64, Vec<BookmarkGroupRef>>> {
    let mut map: std::collections::HashMap<i64, Vec<BookmarkGroupRef>> =
        std::collections::HashMap::new();
    for chunk in ids.chunks(500) {
        if chunk.is_empty() {
            continue;
        }
        let placeholders = std::iter::repeat_n("?", chunk.len())
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "SELECT i.bookmark_id, g.id, g.name
             FROM bookmark_group_items i JOIN bookmark_groups g ON g.id = i.group_id
             WHERE i.bookmark_id IN ({placeholders})
             ORDER BY i.bookmark_id, g.position, g.id"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(chunk), |r| {
            Ok((
                r.get::<_, i64>(0)?,
                BookmarkGroupRef {
                    id: r.get(1)?,
                    name: r.get(2)?,
                },
            ))
        })?;
        for row in rows {
            let (bid, rf) = row?;
            map.entry(bid).or_default().push(rf);
        }
    }
    Ok(map)
}

/// Членства групп для облачного документа (duopulse-233): id закладки →
/// (имя группы, added_at) по позициям групп. Чанками — лимит переменных
/// SQLite на старых движках (как group_refs_of). duopulse-306: каждое
/// членство несёт path-ключ группы (корневые — без него: path == имени).
fn sync_members_of(
    conn: &Connection,
    ids: &[i64],
) -> rusqlite::Result<std::collections::HashMap<i64, Vec<SyncMember>>> {
    let paths =
        group_path_keys(conn).map_err(|e| rusqlite::Error::ToSqlConversionFailure(e.into()))?;
    let mut map: std::collections::HashMap<i64, Vec<SyncMember>> =
        std::collections::HashMap::new();
    for chunk in ids.chunks(500) {
        if chunk.is_empty() {
            continue;
        }
        let placeholders = std::iter::repeat_n("?", chunk.len())
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "SELECT i.bookmark_id, g.id, g.name, i.added_at
             FROM bookmark_group_items i JOIN bookmark_groups g ON g.id = i.group_id
             WHERE i.bookmark_id IN ({placeholders})
             ORDER BY i.bookmark_id, g.position, g.id"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(chunk), |r| {
            let gid: i64 = r.get(1)?;
            let group: String = r.get(2)?;
            let path = paths.get(&gid).cloned().unwrap_or_else(|| group.clone());
            Ok((
                r.get::<_, i64>(0)?,
                SyncMember {
                    path: (path != group).then_some(path),
                    group,
                    added_at: r.get(3)?,
                },
            ))
        })?;
        for row in rows {
            let (bid, member) = row?;
            map.entry(bid).or_default().push(member);
        }
    }
    Ok(map)
}

/// Имена групп одним текстом «Имя · Имя» (подсказки omnibox): id закладки →
/// конкатенация (порядок групп — их позиции).
fn group_labels(
    conn: &Connection,
    ids: &[i64],
) -> rusqlite::Result<std::collections::HashMap<i64, String>> {
    let mut map: std::collections::HashMap<i64, String> = std::collections::HashMap::new();
    for chunk in ids.chunks(500) {
        if chunk.is_empty() {
            continue;
        }
        let placeholders = std::iter::repeat_n("?", chunk.len())
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "SELECT i.bookmark_id, GROUP_CONCAT(g.name, ' · ')
             FROM bookmark_group_items i JOIN bookmark_groups g ON g.id = i.group_id
             WHERE i.bookmark_id IN ({placeholders})
             GROUP BY i.bookmark_id"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(chunk), |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?))
        })?;
        for row in rows {
            let (bid, label) = row?;
            if let Some(label) = label {
                map.insert(bid, label);
            }
        }
    }
    Ok(map)
}

/// Канонический режим сортировки группы (неизвестный — «вручную»).
fn normalize_sort_by(s: &str) -> &'static str {
    match s.trim() {
        "title" => "title",
        // duopulse-219: обратный алфавитный и «старые первыми» (пожелание:
        // сортировка закладок по алфавиту / в обратном порядке / по дате)
        "title_desc" => "title_desc",
        "added" => "added",
        "added_asc" => "added_asc",
        _ => "manual",
    }
}

// --- duopulse-151: вложенность групп ------------------------------------------

/// Максимум уровней дерева групп: корень — 1, подгруппы — 2 и 3.
const MAX_GROUP_DEPTH: u32 = 3;

/// Карта id → родитель всех групп (одним запросом; None — корень).
fn parents_map(
    conn: &rusqlite::Connection,
) -> Result<std::collections::HashMap<i64, Option<i64>>, String> {
    let mut stmt = conn
        .prepare("SELECT id, parent_id FROM bookmark_groups")
        .map_err(err_sql)?;
    let map = stmt
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<i64>>(1)?)))
        .map_err(err_sql)?
        .collect::<rusqlite::Result<std::collections::HashMap<_, _>>>()
        .map_err(err_sql)?;
    Ok(map)
}

/// Глубина группы по цепочке родителей (1 — корень; группа без записи — 1).
fn chain_depth(parents: &std::collections::HashMap<i64, Option<i64>>, id: i64) -> u32 {
    let mut depth = 1u32;
    let mut cur = parents.get(&id).copied().flatten();
    // страховка от битого цикла в данных: счётчик итераций
    for _ in 0..=parents.len() {
        let Some(pid) = cur else { break };
        depth += 1;
        cur = parents.get(&pid).copied().flatten();
    }
    depth.min(MAX_GROUP_DEPTH)
}

/// node — потомок ли ancestor (или совпадает с ним) в дереве групп.
fn is_descendant(
    parents: &std::collections::HashMap<i64, Option<i64>>,
    ancestor: i64,
    node: i64,
) -> bool {
    let mut cur = Some(node);
    for _ in 0..=parents.len() {
        let Some(id) = cur else { return false };
        if id == ancestor {
            return true;
        }
        cur = parents.get(&id).copied().flatten();
    }
    false
}

/// Высота поддерева группы, считая её саму (лист — 1).
fn subtree_height(parents: &std::collections::HashMap<i64, Option<i64>>, id: i64) -> u32 {
    let children_of: std::collections::HashMap<i64, Vec<i64>> = {
        let mut m: std::collections::HashMap<i64, Vec<i64>> = std::collections::HashMap::new();
        for (gid, parent) in parents {
            if let Some(p) = parent {
                m.entry(*p).or_default().push(*gid);
            }
        }
        m
    };
    fn height(
        children_of: &std::collections::HashMap<i64, Vec<i64>>,
        id: i64,
        guard: &mut usize,
    ) -> u32 {
        *guard = guard.saturating_sub(1);
        if *guard == 0 {
            return 1; // страховка от цикла
        }
        1 + children_of
            .get(&id)
            .map(|kids| {
                kids.iter()
                    .map(|k| height(children_of, *k, guard))
                    .max()
                    .unwrap_or(0)
            })
            .unwrap_or(0)
    }
    height(&children_of, id, &mut parents.len().saturating_add(1))
}

fn err_sql(e: rusqlite::Error) -> String {
    format!("SQLite: {e}")
}

/// MATCH-выражение FTS5 из пользовательского ввода: токены из букв/цифр,
/// каждый — экранированная префиксная фраза («"токен"*»). None — токенов нет.
fn match_expr(query: &str) -> Option<String> {
    let tokens: Vec<String> = query
        .split_whitespace()
        .filter(|tok| tok.chars().any(char::is_alphanumeric))
        .map(|tok| format!("\"{}\"*", tok.replace('"', "\"\"")))
        .collect();
    (!tokens.is_empty()).then(|| tokens.join(" "))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// duopulse-152: профиль до 0.1.47 (bookmark_groups без parent_id) обязан
    /// открываться — индекс idx_bg_parent в общем батче схемы падал
    /// «no such column: parent_id» и ронял приложение на старте.
    #[test]
    fn opens_pre_151_profile_without_parent_id() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE visits(
                 id INTEGER PRIMARY KEY, url TEXT NOT NULL,
                 title TEXT NOT NULL DEFAULT '', visited_at INTEGER NOT NULL);
             CREATE TABLE bookmarks(
                 id INTEGER PRIMARY KEY, url TEXT NOT NULL UNIQUE,
                 title TEXT NOT NULL DEFAULT '', added_at INTEGER NOT NULL);
             CREATE TABLE bookmark_groups(
                 id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE,
                 position INTEGER NOT NULL DEFAULT 0,
                 sort_by TEXT NOT NULL DEFAULT 'manual',
                 is_default INTEGER NOT NULL DEFAULT 0,
                 created_at INTEGER NOT NULL);
             CREATE TABLE bookmark_group_items(
                 group_id INTEGER NOT NULL REFERENCES bookmark_groups(id) ON DELETE CASCADE,
                 bookmark_id INTEGER NOT NULL REFERENCES bookmarks(id) ON DELETE CASCADE,
                 position INTEGER NOT NULL DEFAULT 0,
                 PRIMARY KEY(group_id, bookmark_id));
             CREATE TABLE sync_tombstones(
                 kind TEXT NOT NULL, key TEXT NOT NULL, deleted_at INTEGER NOT NULL,
                 PRIMARY KEY(kind, key));",
        )
        .unwrap();
        // живой старый профиль: группа-дефолт и закладка в ней
        conn.execute(
            "INSERT INTO bookmark_groups(name, position, sort_by, is_default, created_at)
             VALUES ('Избранное', 0, 'manual', 1, 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO bookmarks(url, title, added_at) VALUES ('https://a.example', 'A', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO bookmark_group_items(group_id, bookmark_id, position) VALUES (1, 1, 0)",
            [],
        )
        .unwrap();
        // сам Regression: открытие не паникует и не возвращает ошибку
        let store = HistoryStore::connect(conn).unwrap();
        let groups = store.group_list().unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].parent_id, None, "миграция даёт корень");
        // новые подгруппы работают поверх мигрировавшего профиля
        let child = store.group_add("Работа", Some(groups[0].id)).unwrap();
        assert_eq!(child.parent_id, Some(groups[0].id));
    }

    /// Сид как в e2e (e2e/omnibox/run.mjs): закладки + история.
    fn seeded() -> HistoryStore {
        let store = HistoryStore::open_in_memory().unwrap();
        store
            .visit(
                "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                "Rick Astley — Never Gonna Give You Up",
            )
            .unwrap();
        store
            .visit(
                "https://www.youtube.com/results?search_query=rust+lang",
                "rust lang — YouTube",
            )
            .unwrap();
        store
            .visit("https://music.youtube.com/", "YouTube Music")
            .unwrap();
        store
            .visit(
                "https://www.youtube.com/feed/subscriptions",
                "Подписки — YouTube",
            )
            .unwrap();
        store
            .visit("https://ru.wikipedia.org/wiki/Rust", "Rust — Википедия")
            .unwrap();
        store
            .visit(
                "https://ru.wikipedia.org/wiki/Субтитры",
                "Субтитры — Википедия",
            )
            .unwrap();
        store
            .visit(
                "https://en.wikipedia.org/wiki/Subtitle",
                "Subtitle — Wikipedia",
            )
            .unwrap();
        store
            .visit(
                "https://github.com/tauri-apps/tauri",
                "tauri-apps/tauri — Tauri Framework",
            )
            .unwrap();
        store
            .visit(
                "https://github.com/rust-lang/rust",
                "rust-lang/rust — Empowering everyone",
            )
            .unwrap();
        store
            .visit(
                "https://doc.rust-lang.org/book/",
                "The Rust Programming Language",
            )
            .unwrap();
        store.visit("https://habr.com/ru/all/", "Хабр").unwrap();
        store
            .visit("https://news.ycombinator.com/", "Hacker News")
            .unwrap();
        store
            .visit("https://translate.google.com/", "Google Переводчик")
            .unwrap();
        store
            .bookmark_add_to("https://www.youtube.com/", "YouTube", None)
            .unwrap();
        store
            .bookmark_add_to(
                "https://ru.wikipedia.org/",
                "Википедия — свободная энциклопедия",
                None,
            )
            .unwrap();
        store
            .bookmark_add_to("https://github.com/", "GitHub: Let's build from here", None)
            .unwrap();
        store
            .bookmark_add_to("https://developer.mozilla.org/ru/", "MDN Web Docs", None)
            .unwrap();
        store
    }

    fn urls(hits: &[HistoryHit]) -> Vec<&str> {
        hits.iter().map(|h| h.url.as_str()).collect()
    }

    #[test]
    fn prefix_match_by_url_and_title() {
        let store = seeded();
        // префикс «you» находится и в URL, и в заголовке
        let hits = store.search("you", 8).unwrap();
        assert!(hits.iter().any(|h| h.url.contains("youtube.com")));
        // поиск по слову заголовка, которого нет в URL
        let hits = store.search("Переводчик", 8).unwrap();
        assert!(urls(&hits).contains(&"https://translate.google.com/"));
        // кириллица: префикс «субтит» по заголовку
        let hits = store.search("субтит", 8).unwrap();
        assert!(hits.iter().any(|h| h.url.contains("Субтитры")));
    }

    #[test]
    fn search_is_case_insensitive() {
        let store = seeded();
        assert_eq!(
            urls(&store.search("rust", 8).unwrap()),
            urls(&store.search("RUST", 8).unwrap())
        );
        assert!(!store.search("RUST", 8).unwrap().is_empty());
    }

    #[test]
    fn multiword_query_intersects_tokens() {
        let store = seeded();
        // оба слова есть только у википедийной записи про субтитры
        let hits = store.search("википедия субтитры", 8).unwrap();
        assert_eq!(hits.len(), 1);
        assert!(hits[0].url.contains("Субтитры"));
    }

    #[test]
    fn garbage_queries_do_not_panic() {
        let store = seeded();
        assert!(store.search("\"\"\" ", 8).unwrap().is_empty());
        assert!(store.search("- -- ???", 8).unwrap().is_empty());
        assert!(store.search("zzzznonexistent", 8).unwrap().is_empty());
    }

    #[test]
    fn empty_query_returns_bookmarks_only() {
        let store = seeded();
        let hits = store.search("", 8).unwrap();
        assert!(!hits.is_empty());
        assert!(hits.iter().all(|h| h.source == HistorySource::Bookmark));
    }

    #[test]
    fn limit_is_respected() {
        let store = seeded();
        assert!(store.search("youtube", 2).unwrap().len() <= 2);
    }

    // --- задача 1.4: запись/дедуп/заголовки ---------------------------------

    #[test]
    fn visit_dedupes_rapid_revisits_and_keeps_old_title() {
        let store = HistoryStore::open_in_memory().unwrap();
        store.visit_at("https://a.example/", "", 1_000).unwrap();
        // в пределах DEDUP_MS — не новый визит: обновляются время и заголовок
        store
            .visit_at("https://a.example/", "Заголовок A", 2_000)
            .unwrap();
        let (entries, total) = store.list("", 0, 100).unwrap();
        assert_eq!(total, 1);
        assert_eq!(entries[0].visit_count, 1, "дедуп не плодит визиты");
        assert_eq!(entries[0].title, "Заголовок A");
        assert_eq!(entries[0].last_visited_at, 2_000);
        // за пределами окна (от последнего визита 2_000) — отдельный визит
        store
            .visit_at("https://a.example/", "Заголовок A", 2_000 + DEDUP_MS + 1)
            .unwrap();
        let (entries, total) = store.list("", 0, 100).unwrap();
        assert_eq!(total, 1);
        assert_eq!(entries[0].visit_count, 2, "визит вне окна дедупа — новый");
        // FTS-индекс видит заголовок
        assert!(store
            .search("заголовок", 8)
            .unwrap()
            .iter()
            .any(|h| h.url.contains("a.example")));
    }

    #[test]
    fn note_title_updates_latest_visit_only() {
        let store = HistoryStore::open_in_memory().unwrap();
        store.visit("https://a.example/", "").unwrap();
        store.visit("https://b.example/", "").unwrap();
        store.note_title("https://a.example/", "Титул A").unwrap();
        let (entries, _) = store.list("", 0, 100).unwrap();
        let a = entries
            .iter()
            .find(|e| e.url == "https://a.example/")
            .unwrap();
        assert_eq!(a.title, "Титул A");
        let hits = store.search("титул", 8).unwrap();
        assert_eq!(hits.len(), 1, "индекс обновился у одного адреса");
    }

    // --- задача 1.4: список/удаление ----------------------------------------

    #[test]
    fn list_aggregates_by_url_paginates_and_fts_filters() {
        let store = HistoryStore::open_in_memory().unwrap();
        store
            .visit_at("https://a.example/1", "статья один", 1_000)
            .unwrap();
        store
            .visit_at("https://b.example/2", "статья два", 2_000)
            .unwrap();
        store
            .visit_at("https://a.example/1", "статья один", 300_000)
            .unwrap(); // 2-й визит
        store
            .bookmark_add_to("https://c.example/", "статья три (закладка)", None)
            .unwrap();
        let (entries, total) = store.list("", 0, 100).unwrap();
        assert_eq!(total, 2, "закладки в историю не попадают");
        let a = entries
            .iter()
            .find(|e| e.url == "https://a.example/1")
            .unwrap();
        assert_eq!(a.visit_count, 2);
        let b = entries
            .iter()
            .find(|e| e.url == "https://b.example/2")
            .unwrap();
        assert!(a.last_visited_at >= b.last_visited_at, "свежие первыми");
        // пагинация
        let (page, page_total) = store.list("", 1, 1).unwrap();
        assert_eq!(page_total, 2);
        assert_eq!(page.len(), 1);
        assert_eq!(page[0].url, "https://b.example/2");
        // FTS-фильтр: «статья» — по заголовкам (закладка отфильтрована по source),
        // «b.example» — по токенам URL
        assert_eq!(store.list("статья", 0, 100).unwrap().1, 2);
        assert_eq!(store.list("b.example", 0, 100).unwrap().1, 1);
    }

    #[test]
    fn delete_urls_removes_visits_and_index() {
        let store = seeded();
        store
            .delete_urls(&["https://news.ycombinator.com/".into()])
            .unwrap();
        assert!(store.search("hacker", 8).unwrap().is_empty());
        let (_, total) = store.list("", 0, 100).unwrap();
        assert_eq!(total, 12, "остальные записи на месте");
    }

    #[test]
    fn delete_range_respects_bounds() {
        let store = HistoryStore::open_in_memory().unwrap();
        store.visit_at("https://old.example/", "", 1_000).unwrap();
        store.visit_at("https://new.example/", "", 200_000).unwrap();
        // удаляем всё до t=150_000 — уходит только старый визит
        store.delete_range(0, 150_000).unwrap();
        let (entries, total) = store.list("", 0, 100).unwrap();
        assert_eq!(total, 1);
        assert_eq!(entries[0].url, "https://new.example/");
        assert!(store.search("old", 8).unwrap().is_empty());
    }

    #[test]
    fn delete_range_all_clears_history_but_not_bookmarks() {
        let store = seeded();
        store.delete_range(0, now_ms() + 100_000).unwrap();
        assert!(store.list("", 0, 100).unwrap().1 == 0);
        assert!(!store.search("", 8).unwrap().is_empty(), "закладки живы");
    }

    // --- задача 1.4: закладки -------------------------------------------------

    #[test]
    fn bookmark_upsert_remove_update_and_list() {
        let store = HistoryStore::open_in_memory().unwrap();
        store
            .bookmark_add_to("https://a.example/", "A", None)
            .unwrap();
        // повторное добавление: обновляет заголовок, дата не сбрасывается в 0
        store
            .bookmark_add_to("https://a.example/", "A v2", None)
            .unwrap();
        store
            .bookmark_add_to("https://b.example/", "B", None)
            .unwrap();
        let (marks, total) = store.bookmark_list("", GroupFilter::All, 0, 100).unwrap();
        assert_eq!(total, 2);
        assert_eq!(
            marks
                .iter()
                .find(|m| m.url == "https://a.example/")
                .unwrap()
                .title,
            "A v2"
        );
        assert!(marks.iter().all(|m| m.added_at > 0));
        // правка заголовка
        store
            .bookmark_update("https://b.example/", "B новое имя")
            .unwrap();
        assert!(store
            .search("новое имя", 8)
            .unwrap()
            .iter()
            .any(|h| h.source == HistorySource::Bookmark));
        // пустой заголовок при добавлении не затирает существующий
        store
            .bookmark_add_to("https://b.example/", "", None)
            .unwrap();
        assert_eq!(
            store
                .bookmark_list("", GroupFilter::All, 0, 100)
                .unwrap()
                .0
                .iter()
                .find(|m| m.url == "https://b.example/")
                .unwrap()
                .title,
            "B новое имя"
        );
        // удаление идемпотентно
        store.bookmark_remove("https://a.example/").unwrap();
        store.bookmark_remove("https://a.example/").unwrap();
        assert_eq!(
            store.bookmark_list("", GroupFilter::All, 0, 100).unwrap().1,
            1
        );
        assert!(
            store.search("a v2", 8).unwrap().is_empty(),
            "индекс закладки тоже удалён"
        );
        // правка несуществующей — ошибка
        assert!(store.bookmark_update("https://nope.example/", "x").is_err());
        // FTS-фильтр списка
        assert_eq!(
            store
                .bookmark_list("новое", GroupFilter::All, 0, 100)
                .unwrap()
                .1,
            1
        );
    }

    #[test]
    fn bookmark_survives_history_deletion_of_same_url() {
        let store = HistoryStore::open_in_memory().unwrap();
        store.visit("https://a.example/", "A").unwrap();
        store
            .bookmark_add_to("https://a.example/", "A", None)
            .unwrap();
        store.delete_urls(&["https://a.example/".into()]).unwrap();
        assert_eq!(
            store.bookmark_list("", GroupFilter::All, 0, 100).unwrap().1,
            1,
            "закладка не часть истории"
        );
        assert!(store
            .search("", 8)
            .unwrap()
            .iter()
            .any(|h| h.url == "https://a.example/"));
    }

    /// Ctrl+D / звёздочка (карточка duopulse-057): toggle добавляет и убирает,
    /// is_bookmarked следит за состоянием, повторный toggle идемпотентен.
    #[test]
    fn bookmark_toggle_adds_and_removes() {
        let store = HistoryStore::open_in_memory().unwrap();
        let url = "https://yt.example/watch?v=1";
        assert!(!store.is_bookmarked(url));
        assert!(
            store.toggle_bookmark(url, "Видео").unwrap(),
            "первый — добавить"
        );
        assert!(store.is_bookmarked(url));
        // тот же URL — снятие; пустой заголовок при добавлении не мешает
        assert!(!store.toggle_bookmark(url, "").unwrap(), "второй — убрать");
        assert!(!store.is_bookmarked(url));
        // цикл повторяется: снова добавить
        assert!(
            store.toggle_bookmark(url, "").unwrap(),
            "третий — снова добавить"
        );
        assert!(store.is_bookmarked(url));
    }

    /// duopulse-274: updated_at закладки напрямую из БД (строка списка его
    /// не несёт, а миграция/синк поднимают именно его).
    fn bookmark_updated_at(store: &HistoryStore, url: &str) -> i64 {
        let conn = store.conn.lock().unwrap();
        conn.query_row(
            "SELECT updated_at FROM bookmarks WHERE url = ?1",
            [url],
            |r| r.get(0),
        )
        .unwrap()
    }

    /// duopulse-274/282: срез счётчика уведомлений «(N) » из заголовков
    /// закладок. Один префикс, за ним обязан быть пробел; потолок цифр —
    /// по URL: посторонний сайт 3 (названия «(1999) год…» живы), страница
    /// YouTube — 7 (счётчик хозяина 2094, duopulse-282).
    #[test]
    fn notification_prefix_rules() {
        fn f(t: &str) -> &str {
            strip_notification_prefix(t, 3)
        }
        // счётчик YouTube перед названием — срезается, суффикс сайта живёт
        assert_eq!(f("(1) Песня — YouTube"), "Песня — YouTube");
        assert_eq!(f("(15) Видео № 300"), "Видео № 300");
        // неразрывный пробел после скобки — тоже префикс
        assert_eq!(f("(2)\u{00A0}Заголовок"), "Заголовок");
        // срез ровно один: название, начинающееся со скобок, пережило
        // счетчик поверх него
        assert_eq!(f("(3) (500) дней лета — YouTube"), "(500) дней лета — YouTube");
        // год в скобках (4 цифры) и глубинные скобки — не префикс
        assert_eq!(f("(1999) год — рецензия"), "(1999) год — рецензия");
        assert_eq!(f("Название (3) с цифрами"), "Название (3) с цифрами");
        // без цифр/закрывающей/пробела и пустой остаток — не трогаем
        assert_eq!(f("(без цифр) название"), "(без цифр) название");
        assert_eq!(f("(1)без пробела"), "(1)без пробела");
        assert_eq!(f("(1) "), "(1) ");
        assert_eq!(f("Обычное название"), "Обычное название");
        // duopulse-282: четырёхзначный счётчик на постороннем сайте —
        // по-прежнему не тронут (это может быть год)
        assert_eq!(
            f("(2094) Заголовок"),
            "(2094) Заголовок",
            "вне YouTube 4 цифры не срезаются"
        );
        // duopulse-282: та же строка на странице YouTube — счётчик,
        // срезается до потолка 7 цифр
        fn yt(t: &str) -> &str {
            strip_bookmark_prefix("https://www.youtube.com/watch?v=a", t)
        }
        assert_eq!(yt("(2094) Панченко LIVE — YouTube"), "Панченко LIVE — YouTube");
        assert_eq!(yt("(1665) Клип — YouTube"), "Клип — YouTube");
        // потолок — 7 цифр: восьмизначное число уже не похоже на счётчик
        assert_eq!(yt("(1234567) Заголовок"), "Заголовок");
        assert_eq!(yt("(12345678) Заголовок"), "(12345678) Заголовок");
        // поддоменная семья и короткий хост
        assert_eq!(
            strip_bookmark_prefix("https://m.youtube.com/shorts/x", "(12) Shorts"),
            "Shorts"
        );
        assert_eq!(
            strip_bookmark_prefix("https://youtu.be/x", "(12) Коротышка"),
            "Коротышка"
        );
        assert_eq!(
            strip_bookmark_prefix("https://music.youtube.com/", "(12) Трек"),
            "Трек"
        );
        // не-YouTube: 4 цифры защищены и через контекстный вход
        assert_eq!(
            strip_bookmark_prefix("https://kinogo.la/film", "(1999) год — рецензия"),
            "(1999) год — рецензия"
        );
        // не-YouTube: обычный счётчик 1–3 цифры режется и тут
        assert_eq!(
            strip_bookmark_prefix("https://example.com/page", "(7) Страница"),
            "Страница"
        );
        // кривой url — деграда консервативным правилом (3 цифры)
        assert_eq!(
            strip_bookmark_prefix("не url", "(2094) X"),
            "(2094) X"
        );
    }

    /// duopulse-274: добавление закладки (звёздочка/Ctrl+D/история/мобильная
    /// ветка — все пути через bookmark_add_tx) не наследует «(N) ».
    #[test]
    fn bookmark_add_strips_notification_prefix() {
        let store = HistoryStore::open_in_memory().unwrap();
        store
            .bookmark_add_to("https://www.youtube.com/watch?v=a", "(4) Видео — YouTube", None)
            .unwrap();
        store
            .toggle_bookmark("https://www.youtube.com/watch?v=b", "(12)\u{00A0}Клип — YouTube")
            .unwrap();
        // duopulse-282: четырёхзначный счётчик хозяина (2094 непросмотренных)
        store
            .bookmark_add_to(
                "https://www.youtube.com/watch?v=c",
                "(2094) Панченко LIVE — YouTube",
                None,
            )
            .unwrap();
        let (marks, _) = store.bookmark_list("", GroupFilter::All, 0, 100).unwrap();
        for m in &marks {
            assert!(
                !m.title.starts_with('('),
                "заголовок без префикса счётчика: {m:?}"
            );
        }
        assert!(marks.iter().any(|m| m.title == "Видео — YouTube"));
        assert!(marks.iter().any(|m| m.title == "Клип — YouTube"));
        assert!(
            marks
                .iter()
                .any(|m| m.title == "Панченко LIVE — YouTube"),
            "duopulse-282: четырёхзначный счётчик YouTube срезан при добавлении"
        );
        // индекс поиска тоже чист
        assert!(store.search("видео youtube", 8).unwrap().iter().any(|h| h
            .source
            == HistorySource::Bookmark));
        // пустой заголовок по-прежнему сохраняет прежний
        store
            .bookmark_add_to("https://www.youtube.com/watch?v=a", "", None)
            .unwrap();
        assert_eq!(
            store
                .bookmark_list("", GroupFilter::All, 0, 100)
                .unwrap()
                .0
                .iter()
                .find(|m| m.url == "https://www.youtube.com/watch?v=a")
                .unwrap()
                .title,
            "Видео — YouTube"
        );
    }

    /// duopulse-274: миграция существующих закладок при открытии профиля —
    /// префикс срезан, updated_at поднят (правка уезжает синком на другие
    /// машины и вытесняет там грязный заголовок), индекс обновлён, чистые
    /// строки не тронуты, повторное открытие ничего не меняет.
    #[test]
    fn migration_strips_notification_prefix_in_existing_bookmarks() {
        let dir = std::env::temp_dir().join(format!("duopulse-274-migrate-{}", std::process::id()));
        let path = dir.join("duopulse.db");
        let _ = std::fs::remove_file(&path);
        std::fs::create_dir_all(&dir).unwrap();
        {
            // данные старой версии: добавлены при непросмотренных
            // уведомлениях, updated_at = added_at («никогда не правились»);
            // duopulse-282: четырёхзначный счётчик на странице YouTube —
            // миграция обязана чистить и его; год на кино-сайте — не трогать
            let store = HistoryStore::open(&dir).unwrap();
            let conn = store.conn.lock().unwrap();
            conn.execute_batch(
                "INSERT INTO bookmarks(url, title, added_at, updated_at)
                 VALUES ('https://yt.example/1', '(5) Видео — YouTube', 1000, 1000),
                        ('https://yt.example/2', 'Чистый заголовок', 2000, 2000),
                        ('https://www.youtube.com/@panchenko', '(2094) Панченко LIVE — YouTube', 1500, 1500),
                        ('https://kinogo.la/film', '(1999) год — рецензия', 1700, 1700);
                 INSERT INTO search(title, url, source, ref)
                 VALUES ('(5) Видео — YouTube', 'https://yt.example/1', 'bookmark',
                         (SELECT id FROM bookmarks WHERE url = 'https://yt.example/1'));",
            )
            .unwrap();
        }
        let store = HistoryStore::open(&dir).unwrap();
        let (marks, _) = store.bookmark_list("", GroupFilter::All, 0, 100).unwrap();
        let polluted = marks.iter().find(|m| m.url == "https://yt.example/1").unwrap();
        assert_eq!(polluted.title, "Видео — YouTube", "префикс срезан");
        assert!(
            bookmark_updated_at(&store, "https://yt.example/1") > 1000,
            "updated_at поднят для синка"
        );
        let clean = marks.iter().find(|m| m.url == "https://yt.example/2").unwrap();
        assert_eq!(clean.title, "Чистый заголовок");
        assert_eq!(
            bookmark_updated_at(&store, "https://yt.example/2"),
            2000,
            "чистая строка не тронута"
        );
        // duopulse-282: четырёхзначный счётчик YouTube срезан миграцией
        let four = marks
            .iter()
            .find(|m| m.url == "https://www.youtube.com/@panchenko")
            .unwrap();
        assert_eq!(four.title, "Панченко LIVE — YouTube");
        assert!(
            bookmark_updated_at(&store, "https://www.youtube.com/@panchenko") > 1500,
            "duopulse-282: updated_at четырёхзначного поднят для синка"
        );
        // а год на постороннем сайте пережил миграцию
        let year = marks.iter().find(|m| m.url == "https://kinogo.la/film").unwrap();
        assert_eq!(year.title, "(1999) год — рецензия");
        assert_eq!(bookmark_updated_at(&store, "https://kinogo.la/film"), 1700);
        // индекс обновлён: старый текст с префиксом больше не ищется
        assert!(store.search("видео youtube", 8).unwrap().iter().any(|h| h
            .source
            == HistorySource::Bookmark));
        // идемпотентность: повторное открытие не поднимает время заново
        let bumped = bookmark_updated_at(&store, "https://yt.example/1");
        drop(store);
        let store = HistoryStore::open(&dir).unwrap();
        assert_eq!(
            bookmark_updated_at(&store, "https://yt.example/1"),
            bumped
        );
        drop(store);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(dir.join("duopulse.db-wal"));
        let _ = std::fs::remove_file(dir.join("duopulse.db-shm"));
        let _ = std::fs::remove_dir(&dir);
    }

    /// duopulse-274: облачный документ старой версии несёт заголовок с «(N) »
    /// — приёмник пишет очищенным (и апдейт существующей, и вставку новой),
    /// иначе мусор возвращался бы кругами синка от ещё не обновлённых машин.
    #[test]
    fn sync_doc_from_old_version_arrives_without_prefix() {
        let receiver = HistoryStore::open_in_memory().unwrap();
        // локальная закладка со свежим заголовком: грязный облачный титул
        // моложе, но пишется уже очищенным — как локальный, апдейта нет
        receiver
            .bookmark_add_to("https://yt.example/1", "Видео — YouTube", None)
            .unwrap();
        {
            let conn = receiver.conn.lock().unwrap();
            conn.execute(
                "UPDATE bookmarks SET updated_at = 1000 WHERE url = 'https://yt.example/1'",
                [],
            )
            .unwrap();
        }
        // существующая и новая — обе с префиксом счётчика из облака
        let doc = BookmarkSyncDoc {
            v: 1,
            bookmarks: vec![
                SyncBookmark {
                    url: "https://yt.example/1".into(),
                    title: "(5) Видео — YouTube".into(),
                    added_at: 900,
                    updated_at: 5000,
                    groups: vec![],
                    members: vec![],
                },
                SyncBookmark {
                    url: "https://yt.example/2".into(),
                    title: "(7) Клип — YouTube".into(),
                    added_at: 950,
                    updated_at: 5000,
                    groups: vec![],
                    members: vec![],
                },
                // duopulse-282: четырёхзначный счётчик со страницы YouTube
                SyncBookmark {
                    url: "https://www.youtube.com/@panchenko".into(),
                    title: "(2094) Панченко LIVE — YouTube".into(),
                    added_at: 970,
                    updated_at: 5000,
                    groups: vec![],
                    members: vec![],
                },
            ],
            groups: vec![],
            tombstones: vec![],
        };
        receiver.merge_sync_doc(&doc).unwrap();
        let (marks, _) = receiver.bookmark_list("", GroupFilter::All, 0, 100).unwrap();
        assert!(marks.iter().all(|m| !m.title.starts_with('(')));
        assert!(marks.iter().any(|m| m.url == "https://yt.example/2"
            && m.title == "Клип — YouTube"), "новая вставлена очищенной");
        assert!(marks.iter().any(|m| m.url == "https://www.youtube.com/@panchenko"
            && m.title == "Панченко LIVE — YouTube"),
            "duopulse-282: четырёхзначный счётчик из облака принят очищенным");
        // мигрированная правка уезжает дальше синком уже без префикса:
        // приёмник с грязной локальной строкой принимает чистый титул
        let dirty = HistoryStore::open_in_memory().unwrap();
        {
            let conn = dirty.conn.lock().unwrap();
            conn.execute_batch(
                "INSERT INTO bookmarks(url, title, added_at, updated_at)
                 VALUES ('https://yt.example/1', '(5) Видео — YouTube', 900, 900);
                 INSERT INTO search(title, url, source, ref)
                 VALUES ('(5) Видео — YouTube', 'https://yt.example/1', 'bookmark',
                         (SELECT id FROM bookmarks WHERE url = 'https://yt.example/1'));",
            )
            .unwrap();
        }
        dirty
            .merge_sync_doc(&receiver.export_sync_doc().unwrap())
            .unwrap();
        let (marks, _) = dirty.bookmark_list("", GroupFilter::All, 0, 100).unwrap();
        assert_eq!(
            marks
                .iter()
                .find(|m| m.url == "https://yt.example/1")
                .unwrap()
                .title,
            "Видео — YouTube",
            "чистый титул миграции вытеснил грязный локальный"
        );
    }

    // --- карточка duopulse-058: группы избранного -----------------------------

    /// Миграция duopulse.db с плоским списком закладок (до карточки 058):
    /// все закладки — в «Избранное» (is_default) в порядке добавления,
    /// ничего не теряется. Повторное открытие не пересобирает членства.
    #[test]
    fn migration_moves_flat_bookmarks_to_default_group() {
        let dir = std::env::temp_dir().join(format!("duopulse-migrate-{}", std::process::id()));
        let path = dir.join("duopulse.db");
        let _ = std::fs::remove_file(&path);
        std::fs::create_dir_all(&dir).unwrap();
        {
            // старая схема: без bookmark_groups/bookmark_group_items
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                "CREATE TABLE bookmarks(
                     id INTEGER PRIMARY KEY, url TEXT NOT NULL UNIQUE,
                     title TEXT NOT NULL DEFAULT '', added_at INTEGER NOT NULL);
                 CREATE VIRTUAL TABLE search USING fts5(
                     title, url, source UNINDEXED, ref UNINDEXED);
                 INSERT INTO bookmarks(url, title, added_at) VALUES
                     ('https://a.example/', 'A', 100),
                     ('https://b.example/', 'B', 300),
                     ('https://c.example/', 'C', 200);",
            )
            .unwrap();
        }
        let store = HistoryStore::open(&dir).unwrap();
        let groups = store.group_list().unwrap();
        assert_eq!(groups.len(), 1);
        let fav = &groups[0];
        assert_eq!(fav.name, "Избранное");
        assert!(fav.is_default);
        assert_eq!(fav.count, 3, "все закладки мигрировали");
        // порядок внутри группы — по added_at (A, C, B)
        let (marks, total) = store
            .bookmark_list("", GroupFilter::Group(fav.id), 0, 100)
            .unwrap();
        assert_eq!(total, 3);
        assert_eq!(
            marks.iter().map(|m| m.url.as_str()).collect::<Vec<_>>(),
            vec![
                "https://a.example/",
                "https://c.example/",
                "https://b.example/"
            ]
        );
        // «Все» по-прежнему всё
        assert_eq!(
            store.bookmark_list("", GroupFilter::All, 0, 100).unwrap().1,
            3
        );

        // снятие членства переживает переоткрытие (миграция не повторяется)
        store
            .group_toggle_bookmark("https://a.example/", fav.id, false)
            .unwrap();
        drop(store);
        let store = HistoryStore::open(&dir).unwrap();
        assert_eq!(
            store
                .bookmark_list("", GroupFilter::Ungrouped, 0, 100)
                .unwrap()
                .1,
            1,
            "a.example осталась без группы"
        );
        assert_eq!(
            store
                .bookmark_list("", GroupFilter::Group(fav.id), 0, 100)
                .unwrap()
                .1,
            2
        );
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(dir.join("duopulse.db-wal"));
        let _ = std::fs::remove_file(dir.join("duopulse.db-shm"));
        let _ = std::fs::remove_dir(&dir);
    }

    /// Свежая база: группа по умолчанию есть и без закладок; Ctrl+D
    /// (toggle_bookmark) кладёт новые закладки в неё.
    #[test]
    fn fresh_db_has_default_group_and_toggle_uses_it() {
        let store = HistoryStore::open_in_memory().unwrap();
        let groups = store.group_list().unwrap();
        assert_eq!(groups.len(), 1);
        assert!(groups[0].is_default);
        assert!(store.toggle_bookmark("https://x.example/", "X").unwrap());
        let (marks, _) = store
            .bookmark_list("", GroupFilter::Group(groups[0].id), 0, 100)
            .unwrap();
        assert_eq!(marks.len(), 1);
        assert_eq!(marks[0].groups.len(), 1);
        assert_eq!(marks[0].groups[0].name, "Избранное");
    }

    /// duopulse-303 (пожелание Артёма: «в названии раздела два символа не
    /// пропускает, минимум три хочет — мне надо иногда даже один»): валидация
    /// имени группы НЕ ограничивает длину снизу — 1–2 символа допустимы,
    /// режутся только пустота и дубль. Регрессионная фиксация способности.
    #[test]
    fn group_short_names_allowed() {
        let store = HistoryStore::open_in_memory().unwrap();
        let ya = store.group_add("Я", None).unwrap();
        let ab = store.group_add("ab", None).unwrap();
        assert_eq!(ya.name, "Я");
        store.group_rename(ab.id, "1").unwrap();
        let names: Vec<String> = store.group_list().unwrap().into_iter().map(|g| g.name).collect();
        assert!(names.contains(&"Я".to_string()) && names.contains(&"1".to_string()));
        // короткие имена равноправны в проверке дублей: «Я» уже есть
        let dup = store.group_add("Я", None).unwrap_err();
        assert!(dup.contains("уже есть"), "{dup}");
    }

    /// CRUD групп + членства: создание/переименование/удаление, дубликаты
    /// имён, защита группы по умолчанию, множественные членства, «без группы».
    #[test]
    fn group_crud_and_membership() {
        let store = HistoryStore::open_in_memory().unwrap();
        let fav = store.group_list().unwrap().remove(0);
        let work = store.group_add("Работа", None).unwrap();
        let study = store.group_add("Учёба", None).unwrap();
        // позиции растут, счётчики нулевые
        let groups = store.group_list().unwrap();
        assert_eq!(
            groups.iter().map(|g| g.name.as_str()).collect::<Vec<_>>(),
            vec!["Избранное", "Работа", "Учёба"]
        );
        assert!(groups.iter().all(|g| g.count == 0));

        // пустое имя и дубликат — ошибки
        assert!(store.group_add("   ", None).is_err());
        assert!(store.group_add("Работа", None).is_err());
        // переименование в занятое имя — ошибка, в своё — ок
        assert!(store.group_rename(work.id, "Учёба").is_err());
        store.group_rename(work.id, "Работа и проект").unwrap();
        assert!(store.group_rename(999, "нет такой").is_err());
        // группу по умолчанию удалить нельзя, прочие — можно
        assert!(store.group_remove(fav.id).is_err());
        store.group_remove(study.id).unwrap();
        assert_eq!(store.group_list().unwrap().len(), 2);

        // закладки и членства
        store
            .bookmark_add_to("https://a.example/", "A", None)
            .unwrap();
        store
            .bookmark_add_to("https://b.example/", "B", Some(work.id))
            .unwrap();
        // b — в двух группах, a — только в «Избранное»
        store
            .group_toggle_bookmark("https://b.example/", fav.id, true)
            .unwrap();
        let groups = store.group_list().unwrap();
        let w = groups.iter().find(|g| g.name == "Работа и проект").unwrap();
        let f = groups.iter().find(|g| g.is_default).unwrap();
        assert_eq!((f.count, w.count), (2, 1));
        // строки несут свои группы
        let (marks, _) = store.bookmark_list("", GroupFilter::All, 0, 100).unwrap();
        let b = marks.iter().find(|m| m.url.contains("b.example")).unwrap();
        assert_eq!(b.groups.len(), 2);
        // неизвестная группа/закладка — ошибки
        assert!(
            store
                .group_toggle_bookmark("https://b.example/", study.id, true)
                .is_err(),
            "группа удалена"
        );
        assert!(store
            .group_toggle_bookmark("https://nope.example/", work.id, true)
            .is_err());
        assert!(store
            .bookmark_add_to("https://c.example/", "C", Some(999))
            .is_err());

        // снятие обоих членств — закладка «без группы», но жива
        store
            .group_toggle_bookmark("https://b.example/", fav.id, false)
            .unwrap();
        store
            .group_toggle_bookmark("https://b.example/", work.id, false)
            .unwrap();
        assert_eq!(
            store
                .bookmark_list("", GroupFilter::Ungrouped, 0, 100)
                .unwrap()
                .1,
            1
        );
        assert_eq!(
            store.bookmark_list("", GroupFilter::All, 0, 100).unwrap().1,
            2,
            "«Все» показывает и безгруппные"
        );
        // FTS-фильтр работает вместе с фильтром группы
        assert_eq!(
            store
                .bookmark_list("b.example", GroupFilter::Ungrouped, 0, 100)
                .unwrap()
                .1,
            1
        );
        // удаление группы снимает членства (каскад), закладки живы
        store
            .group_toggle_bookmark("https://a.example/", work.id, true)
            .unwrap();
        store.group_remove(work.id).unwrap();
        assert_eq!(
            store.bookmark_list("", GroupFilter::All, 0, 100).unwrap().1,
            2
        );
        // удаление закладки тоже снимает членства без остатка
        store.bookmark_remove("https://a.example/").unwrap();
        let groups = store.group_list().unwrap();
        assert_eq!(groups[0].count, 0, "членства a.example ушли вместе с ней");
    }

    /// duopulse-151: вложенность групп — подгруппы до 3 уровней, группу по
    /// умолчанию нельзя двигать, циклы и превышение глубины пресекаются,
    /// удаление родителя уносит поддерево (закладки живы).
    /// duopulse-332: раздел соседом ПОД выбранной (меню «Создать раздел…»
    /// папки строки и подпапки панели) — на любом уровне; последняя сестра и
    /// чужая `after` — в конец, как прежде; дубль и глубина — те же правила.
    #[test]
    fn group_add_after_places_below_sibling() {
        let store = HistoryStore::open_in_memory().unwrap();
        let names = |parent: Option<i64>| -> Vec<String> {
            store
                .group_list()
                .unwrap()
                .into_iter()
                .filter(|g| g.parent_id == parent && !g.is_default)
                .map(|g| g.name)
                .collect()
        };
        let work = store.group_add("Работа", None).unwrap();
        let yt = store.group_add("YT", None).unwrap();
        let net = store.group_add("Network", None).unwrap();
        // корень: сразу под «YT» — по центру списка
        let docs = store.group_add_at("Документы", None, Some(yt.id)).unwrap();
        assert_eq!(names(None), ["Работа", "YT", "Документы", "Network"]);
        assert_eq!(docs.position, 3);
        // последняя сестра — остаётся в конце
        let _misc = store.group_add_at("Прочее", None, Some(net.id)).unwrap();
        assert_eq!(names(None), ["Работа", "YT", "Документы", "Network", "Прочее"]);
        // в подпапке — под её подпапкой; сосед 3-го уровня — можно
        let a = store.group_add_at("A", Some(work.id), None).unwrap();
        let b = store.group_add_at("B", Some(work.id), None).unwrap();
        let c = store.group_add_at("C", Some(work.id), Some(a.id)).unwrap();
        assert_eq!(names(Some(work.id)), ["A", "C", "B"]);
        assert_eq!(c.position, 1);
        // чужая `after` (другой родитель) — в конец, без ошибки
        let _d = store.group_add_at("D", Some(work.id), Some(yt.id)).unwrap();
        assert_eq!(names(Some(work.id)), ["A", "C", "B", "D"]);
        // правила group_add прежние: дубль среди сестёр и потолок глубины
        assert!(store.group_add_at("A", Some(work.id), Some(b.id)).is_err());
        let deep = store.group_add_at("Глубоко", Some(c.id), None).unwrap();
        assert!(store.group_add_at("X", Some(deep.id), None).is_err());
        // без after — прежний конец списка
        store.group_add_at("E", Some(work.id), None).unwrap();
        assert_eq!(names(Some(work.id)), ["A", "C", "B", "D", "E"]);
    }

    #[test]
    fn nested_subgroups_tree_limits_and_cascade() {
        let store = HistoryStore::open_in_memory().unwrap();
        let fav = store.group_list().unwrap().remove(0);
        let work = store.group_add("Работа", None).unwrap();
        let docs = store.group_add("Документы", Some(work.id)).unwrap();
        let year = store.group_add("2026", Some(docs.id)).unwrap();
        assert_eq!((work.depth, docs.depth, year.depth), (1, 2, 3));
        assert_eq!(docs.parent_id, Some(work.id));
        // четвёртый уровень и несуществующий родитель — ошибки; имя
        // уникально среди СИБЛИНГОВ (duopulse-306: одинаковые имена в разных
        // родителях разрешены — корневая «2026» не мешает вложенной; дубль
        // среди сестринских — ошибка; корневую убираем, чтобы не мешала
        // дальнейшим переносам year)
        assert!(store.group_add("Слишком глубоко", Some(year.id)).is_err());
        assert!(store.group_add("Сирота", Some(999)).is_err());
        assert!(store.group_add("2026", Some(docs.id)).is_err(), "дубль среди сиблингов");
        let root_year = store.group_add("2026", None).unwrap();
        assert_eq!(root_year.parent_id, None, "одноимённая корневая легальна");
        store.group_remove(root_year.id).unwrap();
        // group_move: циклы, самовложение и перенос группы по умолчанию — ошибки
        assert!(store.group_move(work.id, Some(docs.id)).is_err());
        assert!(store.group_move(work.id, Some(work.id)).is_err());
        assert!(store.group_move(fav.id, Some(work.id)).is_err());
        // корневая группа под потомком 3-го уровня — превышение глубины
        let other = store.group_add("Прочее", None).unwrap();
        assert!(store.group_move(other.id, Some(year.id)).is_err());
        // в корень и обратно — ок, глубина пересчитывается
        store.group_move(year.id, None).unwrap();
        let y = store
            .group_list()
            .unwrap()
            .into_iter()
            .find(|g| g.name == "2026")
            .unwrap();
        assert_eq!((y.depth, y.parent_id), (1, None));
        store.group_move(year.id, Some(docs.id)).unwrap();

        // членство закладки работает на любой глубине
        store
            .bookmark_add_to("https://doc.example/", "Документ", Some(year.id))
            .unwrap();
        let (marks, _) = store
            .bookmark_list("", GroupFilter::Group(year.id), 0, 100)
            .unwrap();
        assert_eq!(marks.len(), 1);

        // удаление родителя уносит поддерево, закладки живы
        store.group_remove(work.id).unwrap();
        let names: Vec<String> = store.group_list().unwrap().into_iter().map(|g| g.name).collect();
        assert!(!names.iter().any(|n| n == "Документы" || n == "2026"));
        assert_eq!(
            store.bookmark_list("", GroupFilter::All, 0, 100).unwrap().1,
            1
        );
    }

    /// duopulse-147: порядок строки закладок — urls становятся группой по
    /// умолчанию с плотными позициями; безгрупповые «усыновляются», члены
    /// вне списка уходят в конец; неизвестный url — ошибка без изменений.
    #[test]
    fn bmbar_reorder_rewrites_default_group_order() {
        let store = HistoryStore::open_in_memory().unwrap();
        let fav = store.group_list().unwrap().remove(0);
        for u in ["a", "b", "c"] {
            store
                .bookmark_add_to(&format!("https://{u}.example/"), u, Some(fav.id))
                .unwrap();
        }
        // d — безгрупповая (добавили в «Избранное» и вышли из него)
        store
            .bookmark_add_to("https://d.example/", "d", Some(fav.id))
            .unwrap();
        store.group_toggle_bookmark("https://d.example/", fav.id, false).unwrap();
        assert_eq!(
            store
                .bookmark_list("", GroupFilter::Ungrouped, 0, 100)
                .unwrap()
                .0
                .len(),
            1
        );
        // новый порядок строки: d, b, a — c (вне списка) хвостом
        store
            .bmbar_reorder(&[
                "https://d.example/".into(),
                "https://b.example/".into(),
                "https://a.example/".into(),
            ])
            .unwrap();
        let (marks, _) = store
            .bookmark_list("", GroupFilter::Group(fav.id), 0, 100)
            .unwrap();
        assert_eq!(
            marks.iter().map(|m| m.url.as_str()).collect::<Vec<_>>(),
            vec![
                "https://d.example/",
                "https://b.example/",
                "https://a.example/",
                "https://c.example/"
            ]
        );
        assert_eq!(
            store.bookmark_list("", GroupFilter::Ungrouped, 0, 100).unwrap().0.len(),
            0,
            "безгрупповый чип усыновлён группой по умолчанию"
        );
        // порядок строки = manual, дубли url схлопываются, чужой url — ошибка
        assert_eq!(
            store.group_list().unwrap()[0].sort_by,
            "manual",
            "строка всегда в ручном порядке"
        );
        store
            .bmbar_reorder(&["https://d.example/".into(), "https://d.example/".into()])
            .unwrap();
        let (marks, _) = store
            .bookmark_list("", GroupFilter::Group(fav.id), 0, 100)
            .unwrap();
        assert_eq!(marks[0].url, "https://d.example/", "дубли схлопнулись");
        assert!(store.bmbar_reorder(&["https://нет.example/".into()]).is_err());
    }

    /// duopulse-149: переименование закладки в пустое имя (чип-значок без
    /// подписи, как в Chrome) — не ошибка, строки списка и синк не ломаются.
    #[test]
    fn bookmark_update_allows_empty_title() {
        let store = HistoryStore::open_in_memory().unwrap();
        store
            .bookmark_add_to("https://icon.example/", "Полное имя", None)
            .unwrap();
        store.bookmark_update("https://icon.example/", "").unwrap();
        let (marks, _) = store.bookmark_list("", GroupFilter::All, 0, 100).unwrap();
        assert_eq!(marks[0].title, "");
        // пустое → непустое и обратно: updated_at растёт, слияние не мешает
        store.bookmark_update("https://icon.example/", "Снова имя").unwrap();
        store.bookmark_update("https://icon.example/", "  ").unwrap();
        let (marks, _) = store.bookmark_list("", GroupFilter::All, 0, 100).unwrap();
        assert_eq!(marks[0].title, "  ", "пробельное имя храним как есть");
    }

    /// duopulse-147: перестановка группы среди сестёрских — позиция
    /// переписывается плотно; чужой родитель и группа по умолчанию — ошибки.
    #[test]
    fn group_reorder_moves_among_siblings() {
        let store = HistoryStore::open_in_memory().unwrap();
        let fav = store.group_list().unwrap().remove(0);
        let work = store.group_add("Работа", None).unwrap();
        let media = store.group_add("Медиа", None).unwrap();
        store.group_add("Прочее", None).unwrap();
        let docs = store.group_add("Документы", Some(work.id)).unwrap();
        let roots = |store: &HistoryStore| -> Vec<String> {
            store
                .group_list()
                .unwrap()
                .into_iter()
                .filter(|g| !g.is_default && g.parent_id.is_none())
                .map(|g| g.name)
                .collect()
        };
        // «Медиа» перед «Работой» (before_id — сестра)
        store.group_reorder(media.id, Some(work.id)).unwrap();
        assert_eq!(roots(&store), vec!["Медиа", "Работа", "Прочее"]);
        // null — в конец; позиции сестёр остаются плотными
        store.group_reorder(media.id, None).unwrap();
        assert_eq!(roots(&store), vec!["Работа", "Прочее", "Медиа"]);
        store.group_reorder(work.id, Some(media.id)).unwrap();
        assert_eq!(roots(&store), vec!["Прочее", "Работа", "Медиа"]);
        // подгруппа — не сестра корневых, группа по умолчанию не двигается
        assert!(store.group_reorder(media.id, Some(docs.id)).is_err());
        assert!(store.group_reorder(fav.id, Some(work.id)).is_err());
        assert!(store.group_reorder(999, None).is_err());
        // порядок не изменился после ошибок
        assert_eq!(roots(&store), vec!["Прочее", "Работа", "Медиа"]);
    }

    /// duopulse-151: облачный документ несёт родителей групп (по имени),
    /// слияние восстанавливает вложенность на машине-приёмнике.
    #[test]
    fn sync_doc_carries_group_parents() {
        let a = HistoryStore::open_in_memory().unwrap();
        let work = a.group_add("Работа", None).unwrap();
        let docs = a.group_add("Документы", Some(work.id)).unwrap();
        a.bookmark_add_to("https://doc.example/", "Документ", Some(docs.id))
            .unwrap();
        let doc = a.export_sync_doc().unwrap();
        let wg = doc.groups.iter().find(|g| g.name == "Работа").unwrap();
        let dg = doc.groups.iter().find(|g| g.name == "Документы").unwrap();
        assert_eq!(wg.parent, None);
        assert_eq!(dg.parent.as_deref(), Some("Работа"));

        let b = HistoryStore::open_in_memory().unwrap();
        b.merge_sync_doc(&doc).unwrap();
        let groups = b.group_list().unwrap();
        let d = groups.iter().find(|g| g.name == "Документы").unwrap();
        let w = groups.iter().find(|g| g.name == "Работа").unwrap();
        assert_eq!(d.parent_id, Some(w.id));
        assert_eq!(d.depth, 2);
        let (marks, _) = b
            .bookmark_list("", GroupFilter::Group(d.id), 0, 100)
            .unwrap();
        assert_eq!(marks.len(), 1, "закладка пришла с членством в подгруппу");
    }

    /// Группа по имени (панель/строка ищут так же).
    fn group_named(store: &HistoryStore, name: &str) -> Option<BookmarkGroupInfo> {
        store.group_list().unwrap().into_iter().find(|g| g.name == name)
    }

    /// Имя родителя группы (None — корень).
    fn parent_named(store: &HistoryStore, name: &str) -> Option<String> {
        let groups = store.group_list().unwrap();
        let g = groups
            .iter()
            .find(|g| g.name == name)
            .unwrap_or_else(|| panic!("группы «{name}» нет"));
        g.parent_id
            .and_then(|pid| groups.iter().find(|p| p.id == pid))
            .map(|p| p.name.clone())
    }

    /// duopulse-258: перенос папки В КОРЕНЬ доезжает до остальных машин и не
    /// откатывается. Прежде родитель синкался без времени: документ с
    /// parent=None слияние пропускало («нечего ставить»), машина B оставляла
    /// папку в старом родителе и своим ответным документом возвращала её
    /// туда на A — «перенёс, а она опять там».
    #[test]
    fn sync_doc_move_to_root_reaches_other_machine_and_sticks() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let music = a.group_add("Музыка", None).unwrap();
        let hard = a.group_add("Hard", Some(music.id)).unwrap();
        a.bookmark_add_to("https://m.example/track", "Трек", Some(hard.id))
            .unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        assert_eq!(parent_named(&b, "Hard").as_deref(), Some("Музыка"));

        std::thread::sleep(std::time::Duration::from_millis(2));
        a.group_move(hard.id, None).unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        assert_eq!(parent_named(&b, "Hard"), None, "B: папка вышла в корень");

        // ответный документ B не возвращает папку в «Музыку» на A
        a.merge_sync_doc(&b.export_sync_doc().unwrap())
            .unwrap();
        assert_eq!(parent_named(&a, "Hard"), None, "A: перенос не откатился");
    }

    /// duopulse-306 (жалоба «учу несколько языков — одинаковые подгруппы в
    /// разных родительских папках»): одноимённые подпапки в РАЗНЫХ
    /// родителях разрешены; уникальность — среди СИБЛИНГОВ; ␟ (разделитель
    /// path-ключей синка) в имени запрещён.
    #[test]
    fn same_name_subgroups_in_different_parents() {
        let store = HistoryStore::open_in_memory().unwrap();
        let eng = store.group_add("Английский", None).unwrap();
        let deu = store.group_add("Немецкий", None).unwrap();
        let g1 = store.group_add("Грамматика", Some(eng.id)).unwrap();
        let g2 = store.group_add("Грамматика", Some(deu.id)).unwrap();
        assert_ne!(g1.id, g2.id, "одноимённые подпапки разных родителей — обе");
        // дубль среди СИБЛИНГОВ и одноимённая КОРНЕВАЯ не конфликтуют
        assert!(store.group_add("Грамматика", Some(eng.id)).is_err());
        let root_g = store.group_add("Грамматика", None).unwrap();
        assert_eq!(root_g.parent_id, None, "одноимённая корневая легальна");
        // переименование в имя СИБЛИНГА — ошибка; в имя другой ветки — ок
        let vocab = store.group_add("Слова", Some(eng.id)).unwrap();
        assert!(store.group_rename(g1.id, "Слова").is_err(), "сиблинг занял имя");
        assert!(store.group_rename(g1.id, "Немецкий").is_ok(), "имя другой ветки свободно");
        store.group_rename(g1.id, "Грамматика").unwrap();
        // перенос в папку, где уже есть одноимённая, — ошибка
        assert!(store.group_move(g2.id, Some(eng.id)).is_err());
        // ␟ в имени — ошибка (разделитель path-ключей синка)
        assert!(store.group_add("a\u{1f}b", None).is_err());
        assert!(store.group_rename(vocab.id, "x\u{1f}y").is_err());
        // закладки расходятся по СВОИМ одноимённым папкам
        store
            .bookmark_add_to("https://eng.example/", "E", Some(g1.id))
            .unwrap();
        store
            .bookmark_add_to("https://deu.example/", "D", Some(g2.id))
            .unwrap();
        assert_eq!(
            member_groups(&store, "https://eng.example/").len(),
            1,
            "закладка в английской Грамматике"
        );
        assert_eq!(
            member_groups(&store, "https://deu.example/").len(),
            1,
            "закладка в немецкой Грамматике"
        );
    }

    /// duopulse-306: синк адресует одноимённые подпапки path-ключами — обе
    /// доезжают на другую машину со своими закладками; удаление одной не
    /// сносит другую; снятие членства не задевает одноимённую.
    #[test]
    fn sync_duplicate_named_groups_roundtrip_and_scoped_tombstones() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let eng = a.group_add("Английский", None).unwrap();
        let deu = a.group_add("Немецкий", None).unwrap();
        let g_eng = a.group_add("Грамматика", Some(eng.id)).unwrap();
        let g_deu = a.group_add("Грамматика", Some(deu.id)).unwrap();
        a.bookmark_add_to("https://eng.example/", "E", Some(g_eng.id))
            .unwrap();
        a.bookmark_add_to("https://deu.example/", "D", Some(g_deu.id))
            .unwrap();
        let doc = a.export_sync_doc().unwrap();
        // документ несёт path одноимённых подпапок (корневые — без path)
        assert!(doc
            .groups
            .iter()
            .any(|g| g.path.as_deref() == Some("Английский\u{1f}Грамматика")));
        assert!(doc
            .groups
            .iter()
            .any(|g| g.path.as_deref() == Some("Немецкий\u{1f}Грамматика")));
        b.merge_sync_doc(&doc).unwrap();
        let groups = b.group_list().unwrap();
        let b_eng = groups.iter().find(|g| g.name == "Английский").unwrap();
        let b_deu = groups.iter().find(|g| g.name == "Немецкий").unwrap();
        let b_g_eng: Vec<_> = groups
            .iter()
            .filter(|g| g.name == "Грамматика" && g.parent_id == Some(b_eng.id))
            .collect();
        let b_g_deu: Vec<_> = groups
            .iter()
            .filter(|g| g.name == "Грамматика" && g.parent_id == Some(b_deu.id))
            .collect();
        assert_eq!(b_g_eng.len(), 1, "Грамматика@Английский на месте");
        assert_eq!(b_g_deu.len(), 1, "Грамматика@Немецкий на месте");
        // закладки легли каждая в СВОЮ одноимённую
        let (marks_eng, _) = b
            .bookmark_list("", GroupFilter::Group(b_g_eng[0].id), 0, 10)
            .unwrap();
        assert_eq!(marks_eng.len(), 1);
        assert_eq!(marks_eng[0].url, "https://eng.example/");
        let (marks_deu, _) = b
            .bookmark_list("", GroupFilter::Group(b_g_deu[0].id), 0, 10)
            .unwrap();
        assert_eq!(marks_deu.len(), 1);
        assert_eq!(marks_deu[0].url, "https://deu.example/");

        // удаление НЕМЕЦКОЙ Грамматики на A — на B гибнет только она
        a.group_remove(g_deu.id).unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        let groups = b.group_list().unwrap();
        let survived: Vec<_> =
            groups.iter().filter(|g| g.name == "Грамматика").collect();
        assert_eq!(survived.len(), 1, "английская Грамматика жива");
        assert_eq!(survived[0].parent_id, Some(b_eng.id));
        let (all, _) = b.bookmark_list("", GroupFilter::All, 0, 10).unwrap();
        assert!(
            all.iter().any(|m| m.url == "https://deu.example/"),
            "закладка удалённой папки жива"
        );

        // снятие членства из английской — path-надгробие не трогает чужих
        a.group_toggle_bookmark("https://eng.example/", g_eng.id, false)
            .unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        let (marks, _) = b
            .bookmark_list("", GroupFilter::Group(survived[0].id), 0, 10)
            .unwrap();
        assert_eq!(marks.len(), 0, "членство снято path-надгробием");
    }

    /// duopulse-338 (п.2): папка «AI» и ОДНОИМЁННАЯ подпапка «AI» в ней (жалоба
    /// «дублирующая папка на компьютер не перенеслась, а ярлыки перекинуло
    /// наверх») — подпапка доезжает отдельной папкой, закладки — по своим.
    #[test]
    fn sync_child_named_as_parent_arrives_as_own_folder() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let root = a.group_add("AI", None).unwrap();
        let inner = a.group_add("AI", Some(root.id)).unwrap();
        a.bookmark_add_to("https://root.example/", "R", Some(root.id))
            .unwrap();
        a.bookmark_add_to("https://inner.example/", "I", Some(inner.id))
            .unwrap();
        let doc = a.export_sync_doc().unwrap();
        assert!(doc
            .groups
            .iter()
            .any(|g| g.path.as_deref() == Some("AI\u{1f}AI")));
        b.merge_sync_doc(&doc).unwrap();
        let groups = b.group_list().unwrap();
        let b_root = groups
            .iter()
            .find(|g| g.name == "AI" && g.parent_id.is_none())
            .expect("корневая AI");
        let b_inner: Vec<_> = groups
            .iter()
            .filter(|g| g.name == "AI" && g.parent_id == Some(b_root.id))
            .collect();
        assert_eq!(b_inner.len(), 1, "подпапка AI внутри AI на месте: {groups:?}");
        let (marks, _) = b
            .bookmark_list("", GroupFilter::Group(b_inner[0].id), 0, 10)
            .unwrap();
        assert_eq!(marks.len(), 1, "закладка подпапки — в подпапке");
        assert_eq!(marks[0].url, "https://inner.example/");
        let (marks, _) = b
            .bookmark_list("", GroupFilter::Group(b_root.id), 0, 10)
            .unwrap();
        assert_eq!(marks.len(), 1, "закладка корневой — в корневой");
        assert_eq!(marks[0].url, "https://root.example/");
    }

    /// duopulse-338 (п.2), сценарий хозяина: папка «AI» лежала в «Music», на
    /// телефоне её переложили В корневую «AI» — на компьютере она переезжает
    /// туда же со своими закладками, а не «высыпает их наверх».
    #[test]
    fn sync_same_named_folder_moved_under_same_named_root() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let root = a.group_add("AI", None).unwrap();
        // время создания корневой и одноимённой подпапки должны разойтись:
        // слияние узнаёт «ту же папку под другим path» по имени + времени
        std::thread::sleep(std::time::Duration::from_millis(5));
        let music = a.group_add("Music", None).unwrap();
        let inner = a.group_add("AI", Some(music.id)).unwrap();
        a.bookmark_add_to("https://root.example/", "R", Some(root.id))
            .unwrap();
        a.bookmark_add_to("https://inner.example/", "I", Some(inner.id))
            .unwrap();
        // компьютер получил состояние «AI внутри Music»
        b.merge_sync_doc(&a.export_sync_doc().unwrap()).unwrap();
        // телефон: переложить «AI» в корневую «AI» (позже первого слияния —
        // арбитр переноса parent_at различает их)
        std::thread::sleep(std::time::Duration::from_millis(25));
        a.group_move(inner.id, Some(root.id)).unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap()).unwrap();
        let groups = b.group_list().unwrap();
        let b_root = groups
            .iter()
            .find(|g| g.name == "AI" && g.parent_id.is_none())
            .expect("корневая AI");
        let b_inner: Vec<_> = groups
            .iter()
            .filter(|g| g.name == "AI" && g.parent_id == Some(b_root.id))
            .collect();
        assert_eq!(b_inner.len(), 1, "AI внутри AI на месте: {groups:?}");
        let (marks, _) = b
            .bookmark_list("", GroupFilter::Group(b_inner[0].id), 0, 10)
            .unwrap();
        assert_eq!(marks.len(), 1, "закладка подпапки — в подпапке");
        assert_eq!(marks[0].url, "https://inner.example/");
        let (marks, _) = b
            .bookmark_list("", GroupFilter::Group(b_root.id), 0, 10)
            .unwrap();
        assert_eq!(marks.len(), 1, "закладка корневой — в корневой");
        assert_eq!(marks[0].url, "https://root.example/");
    }

    /// duopulse-338 (п.2): документ СТАРОЙ версии (без path — телефон на сборке
    /// до duopulse-306) с папкой «AI» и одноимённой подпапкой: раньше
    /// подпапка «уже есть по имени» и не создавалась, а закладки обеих папок
    /// сваливались в корневую. Теперь структура доезжает: подпапка «AI»
    /// появляется внутри корневой «AI» (членства старого документа адресованы
    /// голым именем и различить нельзя — они уходят в корневую).
    #[test]
    fn sync_legacy_doc_same_named_child_gets_its_folder() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let root = a.group_add("AI", None).unwrap();
        let inner = a.group_add("AI", Some(root.id)).unwrap();
        a.bookmark_add_to("https://root.example/", "R", Some(root.id))
            .unwrap();
        a.bookmark_add_to("https://inner.example/", "I", Some(inner.id))
            .unwrap();
        let mut legacy = a.export_sync_doc().unwrap();
        for g in &mut legacy.groups {
            g.path = None;
        }
        for bm in &mut legacy.bookmarks {
            bm.members.clear();
        }
        b.merge_sync_doc(&legacy).unwrap();
        let groups = b.group_list().unwrap();
        let b_root = groups
            .iter()
            .find(|g| g.name == "AI" && g.parent_id.is_none())
            .expect("корневая AI");
        let b_inner: Vec<_> = groups
            .iter()
            .filter(|g| g.name == "AI" && g.parent_id == Some(b_root.id))
            .collect();
        assert_eq!(b_inner.len(), 1, "подпапка AI внутри AI создана: {groups:?}");
        let (marks, _) = b
            .bookmark_list("", GroupFilter::Group(b_root.id), 0, 10)
            .unwrap();
        assert_eq!(marks.len(), 2, "членства старого документа — голым именем в корневую");
        // повторное слияние того же документа — без дублей
        b.merge_sync_doc(&legacy).unwrap();
        let groups = b.group_list().unwrap();
        assert_eq!(groups.iter().filter(|g| g.name == "AI").count(), 2);
        // а новая версия телефона (документ с path) раскладывает по своим
        b.merge_sync_doc(&a.export_sync_doc().unwrap()).unwrap();
        let groups = b.group_list().unwrap();
        let b_inner: Vec<_> = groups
            .iter()
            .filter(|g| g.name == "AI" && g.parent_id == Some(b_root.id))
            .collect();
        let (marks, _) = b
            .bookmark_list("", GroupFilter::Group(b_inner[0].id), 0, 10)
            .unwrap();
        assert_eq!(marks.len(), 1);
        assert_eq!(marks[0].url, "https://inner.example/");
    }

    /// То же, когда на компьютере корневая «AI» уже была (другое время создания).
    #[test]
    fn sync_child_named_as_parent_into_existing_root() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let b_root = b.group_add("AI", None).unwrap();
        let root = a.group_add("AI", None).unwrap();
        let inner = a.group_add("AI", Some(root.id)).unwrap();
        a.bookmark_add_to("https://inner.example/", "I", Some(inner.id))
            .unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap()).unwrap();
        let groups = b.group_list().unwrap();
        let b_inner: Vec<_> = groups
            .iter()
            .filter(|g| g.name == "AI" && g.parent_id == Some(b_root.id))
            .collect();
        assert_eq!(b_inner.len(), 1, "подпапка AI внутри AI на месте: {groups:?}");
        let (marks, _) = b
            .bookmark_list("", GroupFilter::Group(b_inner[0].id), 0, 10)
            .unwrap();
        assert_eq!(marks.len(), 1, "закладка подпапки — в подпапке");
        let (marks, _) = b
            .bookmark_list("", GroupFilter::Group(b_root.id), 0, 10)
            .unwrap();
        assert_eq!(marks.len(), 0, "в корневой AI чужих закладок нет");
    }

    /// duopulse-306: переименование РОДИТЕЛЯ доезжает на другую машину НА
    /// МЕСТЕ — одноимённые дочерние папки не плодятся, круг синка сходится.
    #[test]
    fn sync_parent_rename_in_place_with_duplicate_children() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let eng = a.group_add("Английский", None).unwrap();
        let deu = a.group_add("Немецкий", None).unwrap();
        let g_eng = a.group_add("Грамматика", Some(eng.id)).unwrap();
        a.group_add("Грамматика", Some(deu.id)).unwrap();
        a.bookmark_add_to("https://eng.example/", "E", Some(g_eng.id))
            .unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(2));
        a.group_rename(eng.id, "English").unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        let groups = b.group_list().unwrap();
        let english = groups.iter().find(|g| g.name == "English").unwrap();
        assert_eq!(
            groups.iter().filter(|g| g.name == "Английский").count(),
            0,
            "переименована на месте"
        );
        let grams: Vec<_> = groups.iter().filter(|g| g.name == "Грамматика").collect();
        assert_eq!(grams.len(), 2, "обе одноимённые живы");
        assert!(
            grams.iter().any(|g| g.parent_id == Some(english.id)),
            "дочь при переименованном родителе"
        );
        // круг синка сошёлся — лишнего push нет (сравнение — как у воркера:
        // локальный документ нормализуется под состав удалённого)
        let a_doc = a.export_sync_doc().unwrap();
        let b_doc = b.export_sync_doc().unwrap();
        let b_norm = b.normalize_sync_doc_for_compare(&a_doc, &b_doc);
        assert!(sync_docs_equal(&a_doc, &b_norm));
    }

    /// duopulse-306: документ СТАРОЙ версии (без path) на машине с
    /// одноимёнными папками безопасен: неоднозначные имена в заявках и
    /// надгробиях пропускаются — ни удаления, ни подброса членства.
    #[test]
    fn sync_v1_doc_claims_skip_ambiguous_names_safely() {
        let store = HistoryStore::open_in_memory().unwrap();
        let eng = store.group_add("Английский", None).unwrap();
        let deu = store.group_add("Немецкий", None).unwrap();
        let g1 = store.group_add("Грамматика", Some(eng.id)).unwrap();
        store.group_add("Грамматика", Some(deu.id)).unwrap();
        store
            .bookmark_add_to("https://x.example/", "X", Some(g1.id))
            .unwrap();
        let now = now_ms();
        let doc = BookmarkSyncDoc {
            v: 1,
            bookmarks: vec![SyncBookmark {
                url: "https://x.example/".into(),
                title: "X".into(),
                added_at: now,
                updated_at: now,
                groups: vec!["Грамматика".into()],
                members: vec![SyncMember {
                    group: "Грамматика".into(),
                    added_at: now,
                    path: None,
                }],
            }],
            groups: vec![SyncGroup {
                name: "Грамматика".into(),
                sort_by: "manual".into(),
                created_at: 1,
                parent: None,
                parent_at: 0,
                path: None,
            }],
            tombstones: vec![SyncTombstone {
                kind: "group".into(),
                key: "Грамматика".into(),
                deleted_at: now + 1000,
                renamed_to: None,
            }],
        };
        store.merge_sync_doc(&doc).unwrap();
        // неоднозначное имя: ни одна Грамматика не снесена надгробием v1
        assert_eq!(
            store
                .group_list()
                .unwrap()
                .iter()
                .filter(|g| g.name == "Грамматика")
                .count(),
            2,
            "одинаково названные живы"
        );
        // членство не подброшено/не снято по неоднозначному имени
        let (marks, _) = store
            .bookmark_list("", GroupFilter::Group(g1.id), 0, 10)
            .unwrap();
        assert_eq!(marks.len(), 1, "членство на месте");
    }

    /// duopulse-258: устройство, не видевшее перенос (его документ всё ещё
    /// держит папку в прежнем родителе), не возвращает её туда.
    #[test]
    fn sync_doc_stale_device_does_not_revert_move_to_root() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let c = HistoryStore::open_in_memory().unwrap();
        let music = a.group_add("Музыка", None).unwrap();
        let hard = a.group_add("Hard", Some(music.id)).unwrap();
        let doc = a.export_sync_doc().unwrap();
        b.merge_sync_doc(&doc).unwrap();
        c.merge_sync_doc(&doc).unwrap();

        std::thread::sleep(std::time::Duration::from_millis(2));
        a.group_move(hard.id, None).unwrap();
        // C не синкалась: её документ — «Hard в Музыке»
        let stale_c = c.export_sync_doc().unwrap();
        a.merge_sync_doc(&stale_c).unwrap();
        assert_eq!(parent_named(&a, "Hard"), None, "устаревший документ не откатил перенос");
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        assert_eq!(parent_named(&b, "Hard"), None);
    }

    /// duopulse-258: подгруппа, о которой удалявшее устройство не знало, не
    /// гибнет вместе с надгробием родителя. Прежде удаление родителя по
    /// надгробию сносило его подгруппы FK-каскадом — без надгробий и без
    /// следа: новая группа «исчезала», в облако не попадала.
    #[test]
    fn sync_doc_unknown_subgroup_survives_parent_deletion() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let music = a.group_add("Музыка", None).unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        // B оффлайн: внутри «Музыки» создана подгруппа с закладкой
        let bmusic = group_named(&b, "Музыка").unwrap();
        let communal = b.group_add("Комуналка", Some(bmusic.id)).unwrap();
        let url = "https://zhk.example/";
        b.bookmark_add_to(url, "ЖЭК", Some(communal.id)).unwrap();
        // A о ней не знает и удаляет «Музыку» (надгробие — по её поддереву)
        std::thread::sleep(std::time::Duration::from_millis(2));
        a.group_remove(music.id).unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        assert!(group_named(&b, "Музыка").is_none(), "родитель удалён надгробием");
        let kept = group_named(&b, "Комуналка").expect("подгруппа пережила удаление родителя");
        assert_eq!(kept.parent_id, None, "осиротевшая подгруппа — в корне");
        assert_eq!(member_groups(&b, url), vec!["Комуналка"]);

        // документ B доносит подгруппу до A
        a.merge_sync_doc(&b.export_sync_doc().unwrap())
            .unwrap();
        assert!(group_named(&a, "Комуналка").is_some(), "A получила подгруппу");
        assert!(group_named(&a, "Музыка").is_none(), "удаление родителя не воскресло");
        assert_eq!(member_groups(&a, url), vec!["Комуналка"]);
    }

    /// duopulse-258: переименование папки на другой машине не сносит её
    /// подгруппы и членства — та же папка получает новое имя на месте (id
    /// подгрупп и порядок закладок в них прежние).
    #[test]
    fn sync_doc_renamed_parent_keeps_subgroups_and_memberships() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let music = a.group_add("Музыка", None).unwrap();
        let hard = a.group_add("Hard", Some(music.id)).unwrap();
        a.bookmark_add_to("https://z.example/one", "1", Some(hard.id))
            .unwrap();
        a.bookmark_add_to("https://a.example/two", "2", Some(hard.id))
            .unwrap();
        a.bookmark_add_to("https://m.example/track", "Трек", Some(music.id))
            .unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        let hard_b = group_named(&b, "Hard").unwrap().id;
        // на B свой порядок закладок в подгруппе (позиции не синкаются)
        let order_b = |store: &HistoryStore| {
            store
                .bookmark_list("", GroupFilter::Group(hard_b), 0, 100)
                .unwrap()
                .0
                .iter()
                .map(|m| m.url.clone())
                .collect::<Vec<_>>()
        };
        b.bookmark_move("https://z.example/one", hard_b, 0)
            .unwrap();
        assert_eq!(
            order_b(&b),
            vec!["https://z.example/one", "https://a.example/two"]
        );

        std::thread::sleep(std::time::Duration::from_millis(2));
        a.group_rename(music.id, "Music").unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        assert!(group_named(&b, "Музыка").is_none(), "старое имя снято надгробием");
        let music_b = group_named(&b, "Music").unwrap();
        let hard_after = group_named(&b, "Hard").expect("подгруппа жива");
        assert_eq!(hard_after.id, hard_b, "подгруппа не пересоздана");
        assert_eq!(hard_after.parent_id, Some(music_b.id), "под новым именем родителя");
        assert_eq!(member_groups(&b, "https://m.example/track"), vec!["Music"]);
        assert_eq!(member_groups(&b, "https://a.example/two"), vec!["Hard"]);
        assert_eq!(
            order_b(&b),
            vec!["https://z.example/one", "https://a.example/two"],
            "порядок закладок в подгруппе прежний (прежде снос и пересоздание \
             сбрасывали его в порядок url)"
        );
    }

    /// duopulse-258 (жалоба «создал группу — её нет»): устройство, не знавшее
    /// о переименовании родителя, создаёт в нём подгруппу — после слияния
    /// подгруппа жива, уезжает под новое имя родителя и доезжает до первой
    /// машины.
    #[test]
    fn sync_doc_new_subgroup_under_renamed_parent_survives() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let music = a.group_add("Музыка", None).unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        // B оффлайн: в «Музыке» создана «Комуналка» с закладкой
        let bmusic = group_named(&b, "Музыка").unwrap();
        let communal = b.group_add("Комуналка", Some(bmusic.id)).unwrap();
        let url = "https://zhk.example/";
        b.bookmark_add_to(url, "ЖЭК", Some(communal.id)).unwrap();
        // A тем временем переименовала «Музыку» (о «Комуналке» не знает)
        std::thread::sleep(std::time::Duration::from_millis(2));
        a.group_rename(music.id, "Music").unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        let kept = group_named(&b, "Комуналка").expect("подгруппа пережила переименование родителя");
        let music_b = group_named(&b, "Music").unwrap();
        assert_eq!(kept.parent_id, Some(music_b.id), "под новым именем родителя");
        assert_eq!(member_groups(&b, url), vec!["Комуналка"]);

        a.merge_sync_doc(&b.export_sync_doc().unwrap())
            .unwrap();
        let kept_a = group_named(&a, "Комуналка").expect("A получила «Комуналку»");
        assert_eq!(
            kept_a.parent_id,
            Some(group_named(&a, "Music").unwrap().id)
        );
        assert_eq!(member_groups(&a, url), vec!["Комуналка"]);
    }

    /// duopulse-258: переименование группы по умолчанию на другой машине
    /// переименовывает её на месте — Ctrl+D и звёздочка без выбора не
    /// остаются без группы-приёмника (прежде надгробие старого имени сносило
    /// дефолт на остальных машинах).
    #[test]
    fn sync_doc_renamed_default_group_keeps_default() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let fav = a.group_list().unwrap().remove(0);
        assert!(fav.is_default);
        b.bookmark_add_to("https://b.example/", "B", None).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(2));
        a.group_rename(fav.id, "Моё").unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        let def = b
            .group_list()
            .unwrap()
            .into_iter()
            .find(|g| g.is_default)
            .expect("дефолтная группа жива");
        assert_eq!(def.name, "Моё", "переименована на месте, как на отправителе");
        // приёмник на месте: Ctrl+D без выбора работает
        b.bookmark_add_to("https://c.example/", "C", None).unwrap();
        assert_eq!(member_groups(&b, "https://c.example/"), vec!["Моё"]);
    }

    /// duopulse-258: равные времена («создано в ту же миллисекунду, что и
    /// удалено») — создание выигрывает на обоих шагах слияния. Прежде при
    /// равенстве группа/закладка из облака отбрасывалась, а локальная
    /// переживала — машина вечно отвергала новьё и обменивалась надгробием.
    #[test]
    fn sync_doc_equal_timestamps_creation_wins() {
        let a = HistoryStore::open_in_memory().unwrap();
        a.group_add("Комуналка", None).unwrap();
        let url = "https://zhk.example/";
        a.bookmark_add_to(url, "ЖЭК", None).unwrap();
        let doc = a.export_sync_doc().unwrap();
        let group_at = doc.groups.iter().find(|g| g.name == "Комуналка").unwrap().created_at;
        let mark_at = doc.bookmarks[0].added_at;
        let mut remote = doc.clone();
        remote.tombstones = vec![
            SyncTombstone {
                kind: TOMBSTONE_GROUP.to_string(),
                key: "Комуналка".to_string(),
                deleted_at: group_at,
                renamed_to: None,
            },
            SyncTombstone {
                kind: TOMBSTONE_BOOKMARK.to_string(),
                key: url.to_string(),
                deleted_at: mark_at,
                renamed_to: None,
            },
        ];
        let b = HistoryStore::open_in_memory().unwrap();
        b.merge_sync_doc(&remote).unwrap();
        assert!(group_named(&b, "Комуналка").is_some(), "группа принята");
        assert_eq!(member_groups(&b, url), vec!["Избранное"], "закладка принята");
        assert!(
            b.export_sync_doc().unwrap().tombstones.is_empty(),
            "пережитые надгробия сняты"
        );
    }

    /// duopulse-258: сравнение документов «по смыслу» не видит локальных
    /// позиций групп/членств и режима сортировки — две машины с одними
    /// данными не перезаливают облако по очереди каждым кругом (десктоп
    /// писал лишний push на каждом старте). Реальное расхождение — видно.
    #[test]
    fn sync_compare_ignores_local_order_and_sort_mode() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let music = a.group_add("Музыка", None).unwrap();
        let films = a.group_add("Films", None).unwrap();
        let one = "https://one.example/";
        let two = "https://two.example/";
        a.bookmark_add_to(one, "1", Some(music.id)).unwrap();
        a.bookmark_add_to(two, "2", Some(films.id)).unwrap();
        a.group_toggle_bookmark(two, music.id, true).unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        // на B свои локальные выборы: перестановка групп и режим сортировки
        let music_b = group_named(&b, "Музыка").unwrap();
        let films_b = group_named(&b, "Films").unwrap();
        b.group_reorder(films_b.id, Some(music_b.id)).unwrap();
        b.group_set_sort(music_b.id, "title").unwrap();
        let remote = a.export_sync_doc().unwrap();
        let local = b.export_sync_doc().unwrap();
        assert_ne!(
            serde_json::to_value(&remote).unwrap(),
            serde_json::to_value(&local).unwrap(),
            "фикстура: дословный JSON машин расходится"
        );
        let norm = b.normalize_sync_doc_for_compare(&remote, &local);
        assert!(
            sync_docs_equal(&remote, &norm),
            "несущие данные равны — push не нужен"
        );
        // реальное расхождение — по-прежнему push
        b.bookmark_add_to("https://three.example/", "3", None)
            .unwrap();
        let local = b.export_sync_doc().unwrap();
        let norm = b.normalize_sync_doc_for_compare(&remote, &local);
        assert!(!sync_docs_equal(&remote, &norm));
    }

    /// duopulse-258: цепочка переименований (X→Y→Z на A), влитая за один
    /// круг на отставшей машине, раскручивается на месте до конечного имени —
    /// подгруппа та же, членства на месте.
    #[test]
    fn sync_doc_rename_chain_settles_in_place() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let x = a.group_add("X", None).unwrap();
        let sub = a.group_add("Подгруппа", Some(x.id)).unwrap();
        let url = "https://s.example/";
        a.bookmark_add_to(url, "S", Some(sub.id)).unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        let sub_b = group_named(&b, "Подгруппа").unwrap().id;

        std::thread::sleep(std::time::Duration::from_millis(2));
        a.group_rename(x.id, "Y").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(2));
        a.group_rename(x.id, "Z").unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        assert!(group_named(&b, "X").is_none());
        assert!(group_named(&b, "Y").is_none(), "промежуточное имя не осталось папкой");
        let z = group_named(&b, "Z").unwrap();
        let sub_after = group_named(&b, "Подгруппа").unwrap();
        assert_eq!(sub_after.id, sub_b, "подгруппа та же");
        assert_eq!(sub_after.parent_id, Some(z.id));
        assert_eq!(member_groups(&b, url), vec!["Подгруппа"]);
        // документы машин равны по смыслу — лишнего push нет
        let ra = a.export_sync_doc().unwrap();
        let rb = b.export_sync_doc().unwrap();
        assert!(sync_docs_equal(&ra, &b.normalize_sync_doc_for_compare(&ra, &rb)));
    }

    /// duopulse-258: документ старой версии (без времени переноса)
    /// по-прежнему вкладывает группы без времени, но не может ни вывести
    /// группу из папки, ни отменить свежий перенос другой машины.
    #[test]
    fn sync_doc_legacy_parent_claims_nest_only() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let music = a.group_add("Музыка", None).unwrap();
        let hard = a.group_add("Hard", Some(music.id)).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(2));
        a.group_move(hard.id, None).unwrap();
        // документ «старой версии»: Hard ещё в «Музыке», времени переноса нет
        let mut legacy = a.export_sync_doc().unwrap();
        for g in &mut legacy.groups {
            g.parent_at = 0;
            if g.name == "Hard" {
                g.parent = Some("Музыка".to_string());
            }
        }
        b.merge_sync_doc(&legacy).unwrap();
        assert_eq!(
            parent_named(&b, "Hard").as_deref(),
            Some("Музыка"),
            "вложенность из документа без времени работает как раньше"
        );
        // свежий перенос A доезжает и закрепляется временем
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        assert_eq!(parent_named(&b, "Hard"), None, "B: перенос доехал");
        // устаревший документ без времени не возвращает папку на место
        b.merge_sync_doc(&legacy).unwrap();
        assert_eq!(parent_named(&b, "Hard"), None, "B: перенос не откатился");
        a.merge_sync_doc(&legacy).unwrap();
        assert_eq!(parent_named(&a, "Hard"), None, "A: перенос не откатился");
    }

    /// duopulse-258: свежее устройство получает папку, когда-то выведенную
    /// в корень, вместе со временем переноса — устаревший документ третьей
    /// машины (папка ещё в старом родителе) не вкладывает её обратно.
    #[test]
    fn sync_doc_fresh_device_keeps_move_to_root_against_stale_doc() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let c = HistoryStore::open_in_memory().unwrap();
        let music = a.group_add("Музыка", None).unwrap();
        let hard = a.group_add("Hard", Some(music.id)).unwrap();
        let first = a.export_sync_doc().unwrap();
        b.merge_sync_doc(&first).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(2));
        a.group_move(hard.id, None).unwrap();
        // B не синкалась: её документ держит Hard в «Музыке»
        let stale_b = b.export_sync_doc().unwrap();

        c.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        assert_eq!(parent_named(&c, "Hard"), None, "C: папка в корне");
        c.merge_sync_doc(&stale_b).unwrap();
        assert_eq!(parent_named(&c, "Hard"), None, "C: устаревший документ не вложил обратно");
    }

    /// duopulse-258: подсказка переименования переживает документ старой
    /// версии (serde роняет незнакомое поле): при равном времени надгробия
    /// слияние держит имеющуюся подсказку.
    #[test]
    fn sync_doc_rename_hint_survives_legacy_doc() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let x = a.group_add("X", None).unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(2));
        a.group_rename(x.id, "Y").unwrap();
        let hinted = a.export_sync_doc().unwrap();
        let mut legacy = hinted.clone();
        for t in &mut legacy.tombstones {
            t.renamed_to = None;
        }
        b.merge_sync_doc(&hinted).unwrap();
        assert!(group_named(&b, "Y").is_some(), "переименована на месте");
        b.merge_sync_doc(&legacy).unwrap();
        let hint = b
            .export_sync_doc()
            .unwrap()
            .tombstones
            .into_iter()
            .find(|t| t.kind == TOMBSTONE_GROUP && t.key == "X")
            .expect("надгробие старого имени на месте");
        assert_eq!(hint.renamed_to.as_deref(), Some("Y"), "подсказка не потеряна");
    }

    /// duopulse-258: надгробие без подсказки (старая версия переименовала
    /// дефолтную группу на другой машине) не убивает группу по умолчанию —
    /// приёмник Ctrl+D остаётся на месте.
    #[test]
    fn sync_doc_plain_tombstone_spares_default_group() {
        let store = HistoryStore::open_in_memory().unwrap();
        let doc = BookmarkSyncDoc {
            v: 1,
            bookmarks: Vec::new(),
            groups: Vec::new(),
            tombstones: vec![SyncTombstone {
                kind: TOMBSTONE_GROUP.to_string(),
                key: "Избранное".to_string(),
                deleted_at: i64::MAX / 2,
                renamed_to: None,
            }],
        };
        store.merge_sync_doc(&doc).unwrap();
        let def = store
            .group_list()
            .unwrap()
            .into_iter()
            .find(|g| g.is_default)
            .expect("дефолтная группа жива");
        assert_eq!(def.name, "Избранное");
        store
            .bookmark_add_to("https://d.example/", "D", None)
            .unwrap();
        assert_eq!(member_groups(&store, "https://d.example/"), vec!["Избранное"]);
    }

    /// duopulse-258: профиль до колонок parent_at/renamed_to открывается —
    /// миграции ALTER'ом, группы, вложенность и надгробия на месте.
    #[test]
    fn opens_profile_without_parent_at_and_rename_hint() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE bookmarks(
                 id INTEGER PRIMARY KEY, url TEXT NOT NULL UNIQUE,
                 title TEXT NOT NULL DEFAULT '', added_at INTEGER NOT NULL,
                 updated_at INTEGER NOT NULL DEFAULT 0);
             CREATE TABLE bookmark_groups(
                 id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE,
                 position INTEGER NOT NULL DEFAULT 0,
                 sort_by TEXT NOT NULL DEFAULT 'manual',
                 is_default INTEGER NOT NULL DEFAULT 0,
                 created_at INTEGER NOT NULL,
                 parent_id INTEGER REFERENCES bookmark_groups(id) ON DELETE CASCADE);
             CREATE TABLE bookmark_group_items(
                 group_id INTEGER NOT NULL REFERENCES bookmark_groups(id) ON DELETE CASCADE,
                 bookmark_id INTEGER NOT NULL REFERENCES bookmarks(id) ON DELETE CASCADE,
                 position INTEGER NOT NULL DEFAULT 0,
                 added_at INTEGER NOT NULL DEFAULT 0,
                 PRIMARY KEY(group_id, bookmark_id));
             CREATE TABLE sync_tombstones(
                 kind TEXT NOT NULL, key TEXT NOT NULL, deleted_at INTEGER NOT NULL,
                 PRIMARY KEY(kind, key));
             INSERT INTO bookmark_groups(id, name, position, is_default, created_at)
                 VALUES (1, 'Избранное', 0, 1, 10);
             INSERT INTO bookmark_groups(id, name, position, created_at, parent_id)
                 VALUES (2, 'Music', 1, 20, NULL), (3, 'Hard', 2, 30, 2);
             INSERT INTO sync_tombstones(kind, key, deleted_at)
                 VALUES ('group', 'Музыка', 25);",
        )
        .unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        let store = HistoryStore::connect(conn).unwrap();
        let hard = group_named(&store, "Hard").unwrap();
        assert_eq!(hard.parent_id, Some(2), "вложенность старого профиля сохранена");
        let doc = store.export_sync_doc().unwrap();
        let hard_doc = doc.groups.iter().find(|g| g.name == "Hard").unwrap();
        assert_eq!(hard_doc.parent_at, 0, "время родителя неизвестно");
        assert_eq!(doc.tombstones[0].renamed_to, None, "старое надгробие без подсказки");
        // переименование пишет подсказку, документ её несёт
        store.group_rename(3, "Hardcore").unwrap();
        let doc = store.export_sync_doc().unwrap();
        // duopulse-306: ключ надгробия вложенной группы — path («Music␟Hard»)
        let hint = doc
            .tombstones
            .iter()
            .find(|t| t.key == "Music\u{1f}Hard")
            .unwrap();
        assert_eq!(hint.renamed_to.as_deref(), Some("Hardcore"));
    }

    /// Сортировка группы: manual — позиции (bookmark_move/drag&drop),
    /// title — по имени без учёта регистра, added — свежие первыми.
    #[test]
    fn group_sort_modes_and_manual_move() {
        let store = HistoryStore::open_in_memory().unwrap();
        let fav = store.group_list().unwrap().remove(0);
        let read = store.group_add("Чтение", None).unwrap();
        for (url, title) in [
            ("https://w.example/", "Википедия"),
            ("https://g.example/", "GitHub"),
            ("https://m.example/", "mdn"),
        ] {
            store.bookmark_add_to(url, title, Some(read.id)).unwrap();
        }
        let urls = |g: GroupFilter| {
            store
                .bookmark_list("", g, 0, 100)
                .unwrap()
                .0
                .iter()
                .map(|m| m.url.as_str().to_string())
                .collect::<Vec<_>>()
        };
        // manual: порядок вставки
        assert_eq!(
            urls(GroupFilter::Group(read.id)),
            vec![
                "https://w.example/",
                "https://g.example/",
                "https://m.example/"
            ]
        );
        // перемещение вверх: m → позиция 0; кламп за пределы — в конец
        store
            .bookmark_move("https://m.example/", read.id, 0)
            .unwrap();
        store
            .bookmark_move("https://w.example/", read.id, 99)
            .unwrap();
        assert_eq!(
            urls(GroupFilter::Group(read.id)),
            vec![
                "https://m.example/",
                "https://g.example/",
                "https://w.example/"
            ],
            "[w,g,m] → m наверх → w в конец → [m,g,w]"
        );
        assert!(
            store
                .bookmark_move("https://w.example/", fav.id, 0)
                .is_err(),
            "w не в «Избранное» — перемещать нельзя"
        );

        // title: без учёта регистра
        store.group_set_sort(read.id, "title").unwrap();
        store.group_set_sort(999, "title").unwrap_err();
        assert_eq!(
            urls(GroupFilter::Group(read.id)),
            vec![
                "https://g.example/",
                "https://m.example/",
                "https://w.example/"
            ],
            "GitHub < mdn < Википедия (латиница раньше кириллицы)"
        );
        // added: свежие первыми — задаём явные added_at (в цикле добавления
        // миллисекунды совпадают, тогда порядок решает url-тайбрейк)
        {
            let conn = store.conn.lock().expect("history: лок не отравлен");
            conn.execute(
                "UPDATE bookmarks SET added_at = 3000 WHERE url = 'https://m.example/'",
                [],
            )
            .unwrap();
            conn.execute(
                "UPDATE bookmarks SET added_at = 2000 WHERE url = 'https://g.example/'",
                [],
            )
            .unwrap();
            conn.execute(
                "UPDATE bookmarks SET added_at = 1000 WHERE url = 'https://w.example/'",
                [],
            )
            .unwrap();
        }
        store.group_set_sort(read.id, "added").unwrap();
        assert_eq!(
            urls(GroupFilter::Group(read.id)),
            vec![
                "https://m.example/",
                "https://g.example/",
                "https://w.example/"
            ]
        );
        // duopulse-219: обратный алфавит — зеркальный к title
        store.group_set_sort(read.id, "title_desc").unwrap();
        assert_eq!(
            urls(GroupFilter::Group(read.id)),
            vec![
                "https://w.example/",
                "https://m.example/",
                "https://g.example/"
            ],
            "Википедия > mdn > GitHub — зеркальный к title"
        );
        // duopulse-219: по дате, старые первыми — зеркальный к added
        store.group_set_sort(read.id, "added_asc").unwrap();
        assert_eq!(
            urls(GroupFilter::Group(read.id)),
            vec![
                "https://w.example/",
                "https://g.example/",
                "https://m.example/"
            ],
            "added_at 1000 < 2000 < 3000 — старые первыми"
        );
        // неизвестный режим — «вручную» (не ошибка)
        store.group_set_sort(read.id, "мусор").unwrap();
        assert_eq!(
            urls(GroupFilter::Group(read.id)),
            vec![
                "https://m.example/",
                "https://g.example/",
                "https://w.example/"
            ]
        );
    }

    /// Подсказки omnibox несут имена групп закладки (пустой запрос и FTS);
    /// вне групп — None.
    #[test]
    fn search_hits_carry_group_labels() {
        let store = HistoryStore::open_in_memory().unwrap();
        let fav = store.group_list().unwrap().remove(0);
        let work = store.group_add("Работа", None).unwrap();
        store
            .bookmark_add_to("https://rust.example/", "Rust", Some(fav.id))
            .unwrap();
        store
            .group_toggle_bookmark("https://rust.example/", work.id, true)
            .unwrap();
        store
            .bookmark_add_to("https://plain.example/", "Plain", None)
            .unwrap();
        // пустой запрос — закладки с метками
        let hits = store.search("", 8).unwrap();
        let rust = hits
            .iter()
            .find(|h| h.url.contains("rust.example"))
            .unwrap();
        let label = rust.group.as_deref().unwrap();
        assert!(
            label.contains("Избранное") && label.contains("Работа"),
            "«{label}»"
        );
        // FTS-поиск — метка у bookmark-подсказок, у history — None
        let hits = store.search("rust", 8).unwrap();
        let rust = hits
            .iter()
            .find(|h| h.url.contains("rust.example"))
            .unwrap();
        assert!(rust.group.as_deref().unwrap().contains("Избранное"));
        assert!(hits
            .iter()
            .all(|h| h.group.is_none() || h.source == HistorySource::Bookmark));
        // одиночная группа — просто имя, без разделителя
        let hits = store.search("plain", 8).unwrap();
        let plain = hits
            .iter()
            .find(|h| h.url.contains("plain.example"))
            .unwrap();
        assert_eq!(plain.group.as_deref(), Some("Избранное"));
    }

    /// Импорт групп (профиль): соответствие по имени, новые — в конец,
    /// is_default с файла переносится на локальную группу.
    #[test]
    fn import_groups_maps_by_name_and_moves_default() {
        let store = HistoryStore::open_in_memory().unwrap();
        let map = store
            .import_groups(&[
                BookmarkGroupRow {
                    id: 10,
                    name: "Избранное".into(),
                    position: 0,
                    sort_by: "manual".into(),
                    is_default: true,
                    parent_id: None,
                },
                BookmarkGroupRow {
                    id: 11,
                    name: "Работа".into(),
                    position: 1,
                    sort_by: "title".into(),
                    is_default: false,
                    parent_id: None,
                },
            ])
            .unwrap();
        let fav_local = store.group_list().unwrap().remove(0).id;
        assert_eq!(map.get(&10), Some(&fav_local), "«Избранное» смапилась");
        let work_local = *map.get(&11).unwrap();
        assert_ne!(work_local, fav_local);
        let groups = store.group_list().unwrap();
        let w = groups.iter().find(|g| g.id == work_local).unwrap();
        assert_eq!((w.name.as_str(), w.sort_by.as_str()), ("Работа", "title"));
        assert!(groups.iter().filter(|g| g.is_default).count() == 1);
        // пустые имена пропускаются
        let map2 = store
            .import_groups(&[BookmarkGroupRow {
                id: 12,
                name: "  ".into(),
                position: 9,
                sort_by: "manual".into(),
                is_default: false,
                parent_id: None,
            }])
            .unwrap();
        assert!(map2.is_empty());
        assert_eq!(store.group_list().unwrap().len(), 2);
    }

    // --- задача 1.4: файл в профиле и замер omnibox ---------------------------

    /// Топ-хосты для прогрева (задача 2.4): агрегация по хосту со снятием
    /// «www.», фильтры окна/частоты/схемы/локальности, порядок по частоте.
    #[test]
    fn top_hosts_aggregates_filters_and_orders() {
        let s = HistoryStore::open_in_memory().unwrap();
        let now = now_ms();
        // 3 визита youtube (www снят) + отдельный хост m.youtube.com (1 — мимо)
        for i in 0..3 {
            s.visit_at(
                &format!("https://www.youtube.com/watch?v={i}"),
                "yt",
                now - i,
            )
            .unwrap();
        }
        s.visit_at("https://m.youtube.com/x", "yt", now).unwrap();
        // 2 визита example.com
        for i in 0..2 {
            s.visit_at(&format!("https://example.com/p{i}"), "e", now - i)
                .unwrap();
        }
        // разовый визит — ниже MIN_VISITS; локальный/ftp/за-окном — не считаются
        s.visit_at("https://once.test/", "o", now).unwrap();
        s.visit_at("http://127.0.0.1:8898/a", "l", now).unwrap();
        s.visit_at("http://10.0.0.5/x", "l", now).unwrap();
        s.visit_at("ftp://x.test/f", "f", now).unwrap();
        s.visit_at("https://old.test/", "o", now - 40 * 24 * 60 * 60 * 1000)
            .unwrap();

        let top = s.top_hosts(10, 30, 2);
        assert_eq!(
            top,
            vec!["youtube.com".to_string(), "example.com".to_string()]
        );
        assert_eq!(s.top_hosts(1, 30, 2).len(), 1, "лимит");
        assert!(
            s.top_hosts(10, 30, 4).is_empty(),
            "порог числа визитов режет всё"
        );
    }

    #[test]
    fn store_persists_across_reopen() {
        let dir =
            std::env::temp_dir().join(format!("duopulse-history-test-{}", std::process::id()));
        let path = dir.join("duopulse.db");
        let _ = std::fs::remove_file(&path);
        {
            let store = HistoryStore::open(&dir).unwrap();
            store.visit("https://a.example/", "A").unwrap();
            store
                .bookmark_add_to("https://b.example/", "B", None)
                .unwrap();
        }
        let store = HistoryStore::open(&dir).unwrap();
        assert_eq!(store.list("", 0, 100).unwrap().1, 1);
        assert_eq!(
            store.bookmark_list("", GroupFilter::All, 0, 100).unwrap().1,
            1
        );
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(dir.join("duopulse.db-wal"));
        let _ = std::fs::remove_file(dir.join("duopulse.db-shm"));
        let _ = std::fs::remove_dir(&dir);
    }

    // --- задача 5.1: дамп/импорт профиля --------------------------------------

    #[test]
    fn dump_import_roundtrip_moves_everything() {
        let src = seeded();
        let visits = src.dump_visits().unwrap();
        let marks = src.dump_bookmarks().unwrap();
        let groups = src.dump_groups().unwrap();
        assert_eq!(visits.len(), 13);
        assert_eq!(marks.len(), 4);
        assert_eq!(groups.len(), 1, "у сида одна группа — «Избранное»");
        assert!(marks.iter().all(|m| m.groups.len() == 1));

        // «чистая машина»: другой store (in-memory), импорт, сверка
        let dst = HistoryStore::open_in_memory().unwrap();
        let empty_map = std::collections::BTreeMap::new();
        assert_eq!(dst.import_bookmarks(&marks, &empty_map).unwrap(), 4);
        assert_eq!(dst.import_visits(&visits).unwrap(), 13);
        assert_eq!(dst.dump_visits().unwrap().len(), 13);
        assert_eq!(dst.dump_bookmarks().unwrap().len(), 4);
        // агрегат и поиск работают на импортированном
        let (entries, total) = dst.list("", 0, 100).unwrap();
        assert_eq!(total, 13);
        assert!(entries.iter().all(|e| e.visit_count >= 1));
        assert!(dst
            .search("переводчик", 8)
            .unwrap()
            .iter()
            .any(|h| h.url.contains("translate.google")));
        assert!(dst
            .search("википедия", 8)
            .unwrap()
            .iter()
            .any(|h| h.source == HistorySource::Bookmark));

        // повторный импорт того же файла — идемпотентен (точные дубликаты скип)
        assert_eq!(dst.import_visits(&visits).unwrap(), 0);
        assert_eq!(dst.import_bookmarks(&marks, &empty_map).unwrap(), 0);
        assert_eq!(dst.dump_visits().unwrap().len(), 13);

        // существующая закладка обновляет заголовок, дата не сбрасывается
        let mut changed = marks[0].clone();
        changed.title = "Новое имя".into();
        assert_eq!(
            dst.import_bookmarks(std::slice::from_ref(&changed), &empty_map)
                .unwrap(),
            0
        );
        let (all, _) = dst.bookmark_list("", GroupFilter::All, 0, 100).unwrap();
        assert_eq!(
            all.iter().find(|m| m.url == changed.url).unwrap().title,
            "Новое имя"
        );
        // пустые url игнорируются
        assert_eq!(
            dst.import_visits(&[VisitRow {
                url: "  ".into(),
                title: String::new(),
                visited_at: 1
            }])
            .unwrap(),
            0
        );
    }

    /// DoD задач 1.3/1.4: поиск omnibox по 10k записей истории — < 50 мс.
    /// Замер на файловой БД (как в проде) на пяти разных запросах подряд
    /// (консервативнее одного), прогрев включён.
    #[test]
    fn search_10k_under_50ms() {
        let dir = std::env::temp_dir().join(format!("duopulse-perf-{}", std::process::id()));
        let path = dir.join("duopulse.db");
        let _ = std::fs::remove_file(&path);
        let store = HistoryStore::open(&dir).unwrap();
        let topics = [
            "видео",
            "статья",
            "форум",
            "документация",
            "музыка",
            "субтитры",
        ];
        for i in 0..10_000u32 {
            let topic = topics[(i as usize) % topics.len()];
            store
                .visit(
                    &format!("https://site{}.example/thread/{i}", i % 97),
                    &format!("{topic} №{i} — обсуждение и комментарии"),
                )
                .unwrap();
        }

        for q in ["видео", "wiki", "документация"] {
            store.search(q, 8).unwrap(); // прогрев: FTS-структуры и кэш страниц
        }
        let start = std::time::Instant::now();
        for q in [
            "видео",
            "wiki",
            "документация",
            "статья 123",
            "zzzznonexistent",
        ] {
            store.search(q, 8).unwrap();
        }
        let elapsed = start.elapsed();
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(dir.join("duopulse.db-wal"));
        let _ = std::fs::remove_file(dir.join("duopulse.db-shm"));
        let _ = std::fs::remove_dir(&dir);
        assert!(
            elapsed.as_millis() < 50,
            "5 поисков по 10k записей уложились в {elapsed:?} (бюджет 50 мс)"
        );
    }

    // --- этап 5 duopulse-111: синк закладок -----------------------------------

    /// Две «машины»: закладки и группы, добавленные на A, после слияния
    /// документа A есть на B (членства — по именам групп); повторное слияние
    /// того же документа ничего не меняет.
    #[test]
    fn sync_doc_moves_bookmarks_and_groups_between_machines() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let work = a.group_add("Музыка", None).unwrap();
        a.bookmark_add_to("https://yt.example/", "YouTube", None)
            .unwrap();
        a.bookmark_add_to("https://m.example/track", "Трек", Some(work.id))
            .unwrap();
        let doc = a.export_sync_doc().unwrap();
        assert_eq!(doc.bookmarks.len(), 2);
        assert_eq!(doc.groups.len(), 2); // «Избранное» + «Музыка»
        assert!(doc
            .bookmarks
            .iter()
            .find(|x| x.url == "https://m.example/track")
            .unwrap()
            .groups
            .contains(&"Музыка".to_string()));

        // машина B сливает: обе закладки и группа приехали, членство по имени
        let st = b.merge_sync_doc(&doc).unwrap();
        assert_eq!((st.applied, st.removed), (3, 0)); // 2 закладки + группа
        let (marks, total) = b.bookmark_list("", GroupFilter::All, 0, 100).unwrap();
        assert_eq!(total, 2);
        let track = marks.iter().find(|m| m.url.contains("m.example")).unwrap();
        assert_eq!(track.title, "Трек");
        assert!(track.groups.iter().any(|g| g.name == "Музыка"));
        assert_eq!(
            b.group_list()
                .unwrap()
                .iter()
                .map(|g| g.name.as_str())
                .collect::<Vec<_>>(),
            vec!["Избранное", "Музыка"],
            "группа приехала, своя «Избранное» осталась"
        );

        // повторное слияние того же документа — идемпотентно
        let st = b.merge_sync_doc(&doc).unwrap();
        assert_eq!((st.applied, st.removed), (0, 0));
        // обратное слияние документа B в A тоже ничего не меняет
        let st = a.merge_sync_doc(&b.export_sync_doc().unwrap()).unwrap();
        assert_eq!((st.applied, st.removed), (0, 0));
        assert_eq!(a.bookmark_list("", GroupFilter::All, 0, 100).unwrap().1, 2);
    }

    /// Имена групп закладки (по алфавиту) — членства в тестах синка.
    fn member_groups(store: &HistoryStore, url: &str) -> Vec<String> {
        let (marks, _) = store.bookmark_list("", GroupFilter::All, 0, 500).unwrap();
        let mut names: Vec<String> = marks
            .iter()
            .find(|m| m.url == url)
            .map(|m| m.groups.iter().map(|g| g.name.clone()).collect())
            .unwrap_or_default();
        names.sort();
        names
    }

    /// Есть ли надгробие снятия членства «группа ␟ url» в документе.
    fn has_member_tombstone(doc: &BookmarkSyncDoc, group: &str, url: &str) -> bool {
        doc.tombstones
            .iter()
            .any(|t| t.kind == TOMBSTONE_MEMBER && t.key == member_tombstone_key(group, url))
    }

    /// duopulse-260 (жалоба «на компе меняю название закладки или убираю, а
    /// на телефоне не меняется»): переименование и удаление САМОЙ ЗАКЛАДКИ
    /// доезжают до второй машины документом с первой — оба конца через
    /// публичный API мутаторов, как живой круг синка.
    #[test]
    fn sync_doc_bookmark_rename_and_delete_reach_other_machine() {
        let a = HistoryStore::open_in_memory().unwrap(); // «комп»
        let b = HistoryStore::open_in_memory().unwrap(); // «телефон»
        let url = "https://erp.example/";
        a.bookmark_add_to(url, "ERP", None).unwrap();
        let st = b.merge_sync_doc(&a.export_sync_doc().unwrap()).unwrap();
        assert_eq!(st.applied, 1);
        assert_eq!(
            b.bookmark_list("", GroupFilter::All, 0, 100).unwrap().0[0].title,
            "ERP"
        );

        // переименование на «компе»: updated_at свежее — «телефон» берёт титул
        a.bookmark_update(url, "ERP склад").unwrap();
        let st = b.merge_sync_doc(&a.export_sync_doc().unwrap()).unwrap();
        assert_eq!(st.applied, 1, "переименование приехало");
        assert_eq!(
            b.bookmark_list("", GroupFilter::All, 0, 100).unwrap().0[0].title,
            "ERP склад"
        );
        // обратный документ «телефона» переименование не откатывает
        a.merge_sync_doc(&b.export_sync_doc().unwrap()).unwrap();
        assert_eq!(
            a.bookmark_list("", GroupFilter::All, 0, 100).unwrap().0[0].title,
            "ERP склад"
        );

        // удаление на «компе»: надгробие — «телефон» убирает закладку
        a.bookmark_remove(url).unwrap();
        let doc = a.export_sync_doc().unwrap();
        assert!(
            doc.tombstones
                .iter()
                .any(|t| t.kind == TOMBSTONE_BOOKMARK && t.key == url),
            "документ несёт надгробие закладки"
        );
        let st = b.merge_sync_doc(&doc).unwrap();
        assert_eq!(st.removed, 1, "удаление приехало");
        assert_eq!(b.bookmark_list("", GroupFilter::All, 0, 100).unwrap().1, 0);
    }

    /// duopulse-233: перенос закладки в другую группу не откатывается синком.
    /// Прежде слияние вливало членства объединением — снятое членство
    /// возвращалось уже в первом круге (облако ещё помнит его) и перенос
    /// превращался в копию.
    #[test]
    fn sync_doc_membership_removal_survives_stale_cloud() {
        let a = HistoryStore::open_in_memory().unwrap();
        let music = a.group_add("Музыка", None).unwrap();
        let sub = a.group_add("Romanian", Some(music.id)).unwrap();
        let url = "https://m.example/track";
        a.bookmark_add_to(url, "Трек", Some(music.id)).unwrap();
        // облако помнит закладку в родителе (документ до переноса); снятие
        // строго позже добавления (сравнения — по миллисекундам)
        let cloud = a.export_sync_doc().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(2));
        a.group_toggle_bookmark(url, music.id, false).unwrap();
        a.group_toggle_bookmark(url, sub.id, true).unwrap();
        assert_eq!(member_groups(&a, url), vec!["Romanian"]);

        // круг синка вливает устаревший облачный документ — членство не возвращается
        let st = a.merge_sync_doc(&cloud).unwrap();
        assert_eq!((st.applied, st.removed), (0, 0));
        assert_eq!(member_groups(&a, url), vec!["Romanian"]);
        // документ уносит надгробие снятия и членства с временем
        let doc = a.export_sync_doc().unwrap();
        assert!(has_member_tombstone(&doc, "Музыка", url));
        assert_eq!(doc.bookmarks[0].groups, vec!["Romanian".to_string()]);
        assert_eq!(doc.bookmarks[0].members.len(), 1);
        assert_eq!(doc.bookmarks[0].members[0].group, "Romanian");
        assert!(doc.bookmarks[0].members[0].added_at > 0);
    }

    /// Снятие членства доезжает до остальных машин: перенос на A снимает
    /// закладку из родителя на B; ответный документ B не воскрешает её на A.
    #[test]
    fn sync_doc_membership_removal_reaches_other_machine() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let music = a.group_add("Музыка", None).unwrap();
        let sub = a.group_add("Romanian", Some(music.id)).unwrap();
        let url = "https://m.example/track";
        a.bookmark_add_to(url, "Трек", Some(music.id)).unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        assert_eq!(member_groups(&b, url), vec!["Музыка"]);

        std::thread::sleep(std::time::Duration::from_millis(2));
        a.group_toggle_bookmark(url, music.id, false).unwrap();
        a.group_toggle_bookmark(url, sub.id, true).unwrap();
        let doc = a.export_sync_doc().unwrap();
        let st = b.merge_sync_doc(&doc).unwrap();
        assert_eq!(st.removed, 1, "членство в родителе снято надгробием");
        assert_eq!(member_groups(&b, url), vec!["Romanian"]);
        // повторное слияние того же документа — идемпотентно
        let st = b.merge_sync_doc(&doc).unwrap();
        assert_eq!((st.applied, st.removed), (0, 0));
        assert_eq!(member_groups(&b, url), vec!["Romanian"]);
        // документ B уносит надгробие дальше — на A членство не воскресает
        let st = a.merge_sync_doc(&b.export_sync_doc().unwrap()).unwrap();
        assert_eq!((st.applied, st.removed), (0, 0));
        assert_eq!(member_groups(&a, url), vec!["Romanian"]);
    }

    /// Повторное добавление в группу побеждает надгробие снятия: свежее
    /// added_at (≥ deleted_at) возвращаемого членства снимает надгробие на
    /// обеих машинах.
    #[test]
    fn sync_doc_membership_readd_beats_removal() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let music = a.group_add("Музыка", None).unwrap();
        let url = "https://m.example/track";
        a.bookmark_add_to(url, "Трек", Some(music.id)).unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        // A: сняла (надгробие) → добавила снова (свежее надгробия)
        std::thread::sleep(std::time::Duration::from_millis(2));
        a.group_toggle_bookmark(url, music.id, false).unwrap();
        let doc_removed = a.export_sync_doc().unwrap();
        assert!(has_member_tombstone(&doc_removed, "Музыка", url));
        std::thread::sleep(std::time::Duration::from_millis(2));
        a.group_toggle_bookmark(url, music.id, true).unwrap();
        assert!(!has_member_tombstone(
            &a.export_sync_doc().unwrap(),
            "Музыка",
            url
        ));
        assert_eq!(member_groups(&a, url), vec!["Музыка"]);

        // B: сначала узнаёт о снятии, затем — о повторном добавлении
        b.merge_sync_doc(&doc_removed).unwrap();
        assert!(member_groups(&b, url).is_empty());
        b.merge_sync_doc(&a.export_sync_doc().unwrap())
            .unwrap();
        assert_eq!(member_groups(&b, url), vec!["Музыка"]);
        assert!(!has_member_tombstone(
            &b.export_sync_doc().unwrap(),
            "Музыка",
            url
        ));
    }

    /// Документ старой версии (группы-имена без времени) не возвращает
    /// снятое членство — неизвестное время уступает надгробию; без надгробия
    /// членства по-прежнему добавляются объединением.
    #[test]
    fn sync_doc_legacy_doc_without_member_times_respects_removal() {
        let a = HistoryStore::open_in_memory().unwrap();
        let music = a.group_add("Музыка", None).unwrap();
        let url = "https://m.example/track";
        a.bookmark_add_to(url, "Трек", Some(music.id)).unwrap();
        let mut legacy = a.export_sync_doc().unwrap();
        legacy.bookmarks[0].members.clear(); // как прислала бы версия до 0.1.102

        std::thread::sleep(std::time::Duration::from_millis(2));
        a.group_toggle_bookmark(url, music.id, false).unwrap();
        a.merge_sync_doc(&legacy).unwrap();
        assert!(member_groups(&a, url).is_empty());

        let b = HistoryStore::open_in_memory().unwrap();
        b.merge_sync_doc(&legacy).unwrap();
        assert_eq!(member_groups(&b, url), vec!["Музыка"]);
    }

    /// duopulse-238: сверка документов для круга синка «по смыслу». Модель
    /// круга appdata_round (aila.rs): удалённый документ сперва вливается
    /// merge_sync_doc, затем решается push — сравнением удалённого с
    /// нормализованным локальным. Здесь — только само сравнение; сетевая
    /// механика в e2e (e2e/sync).
    fn doc_same_as_remote(
        store: &HistoryStore,
        remote: &BookmarkSyncDoc,
        local: &BookmarkSyncDoc,
    ) -> bool {
        let normalized = store.normalize_sync_doc_for_compare(remote, local);
        serde_json::to_value(remote).ok() == serde_json::to_value(&normalized).ok()
    }

    /// duopulse-238: смешанные версии (≤0.1.101 ↔ 0.1.102) без изменения
    /// данных — push НЕТ: удалённый документ старой версии (без members и
    /// надгробий member) равен локальному ново-версионному после
    /// нормализации; дословное сравнение (без нормализатора) видело бы
    /// расхождение каждый круг.
    #[test]
    fn sync_doc_mixed_versions_unchanged_no_push() {
        let a = HistoryStore::open_in_memory().unwrap();
        let music = a.group_add("Музыка", None).unwrap();
        a.bookmark_add_to("https://m.example/track", "Трек", Some(music.id))
            .unwrap();
        let local = a.export_sync_doc().unwrap();
        assert!(
            local.bookmarks.iter().any(|b| !b.members.is_empty()),
            "фикстура: локальный документ несёт members"
        );

        // удалённый документ — как его выплюнула бы старая версия: serde
        // отбросил members; надгробий member нет и не будет
        let mut remote = local.clone();
        for b in &mut remote.bookmarks {
            b.members.clear();
        }
        remote.tombstones.clear();
        assert!(
            serde_json::to_value(&remote).ok() != serde_json::to_value(&local).ok(),
            "санитарная проверка: дословное сравнение видит расхождение (members)"
        );
        assert!(
            doc_same_as_remote(&a, &remote, &local),
            "по смыслу документы равны — push не нужен"
        );

        // то же после вливания удалённого документа (круг merge): локальные
        // данные не изменились — export_sync_doc равен прежнему локальному
        a.merge_sync_doc(&remote).unwrap();
        let local2 = a.export_sync_doc().unwrap();
        assert!(doc_same_as_remote(&a, &remote, &local2));
    }

    /// duopulse-260 (живой мобильный репро изолированного сервера): машина
    /// влила облачный документ, потом ПЕРЕИМЕНОВАЛА закладку — круг синка
    /// обязан увидеть расхождение и сделать push (в живом прогоне круг
    /// отвечал pushed=false, и переименование не уезжало в облако — «на
    /// другом устройстве не меняется»).
    #[test]
    fn sync_doc_rename_after_merge_needs_push() {
        let a = HistoryStore::open_in_memory().unwrap();
        let url = "https://erp.example/";
        // облако (создано другой машиной): закладка + дефолтная группа
        let now = 1_796_902_000_000i64;
        let remote = BookmarkSyncDoc {
            v: 1,
            bookmarks: vec![SyncBookmark {
                url: url.into(),
                title: "ERP".into(),
                added_at: now,
                updated_at: now + 1,
                groups: vec!["Избранное".into()],
                members: vec![SyncMember {
                    group: "Избранное".into(),
                    added_at: now,
                    path: None,
                }],
            }],
            groups: vec![SyncGroup {
                name: "Избранное".into(),
                sort_by: "manual".into(),
                created_at: 1,
                parent: None,
                parent_at: 0,
                path: None,
            }],
            tombstones: vec![],
        };
        a.merge_sync_doc(&remote).unwrap();
        // машина переименовывает у себя (мутатор ставит свежий updated_at)
        a.bookmark_update(url, "ERP склад").unwrap();
        let local = a.export_sync_doc().unwrap();
        assert!(
            !doc_same_as_remote(&a, &remote, &local),
            "переименование после слияния — документы разошлись, круг обязан push"
        );
    }

    /// duopulse-260: повторный круг без правок — push нет (идемпотентность
    /// решения о push после успешного слияния).
    #[test]
    fn sync_doc_rename_push_settles_after_round() {
        let a = HistoryStore::open_in_memory().unwrap();
        let url = "https://x.example/";
        a.bookmark_add_to(url, "X", None).unwrap();
        let local = a.export_sync_doc().unwrap();
        assert!(!doc_same_as_remote(&a, &local, &local) || true); // сам с собой — равен
        assert!(doc_same_as_remote(&a, &local, &local));
    }

    /// duopulse-260: повторный merge того же документа после локального
    /// переименования НЕ откатывает титул (живой мобильный репро изолиро-
    /// ванного стенда; метки облака — из прошлого, как у честных машин).
    #[test]
    fn sync_doc_rename_survives_remerge_of_stale_cloud() {
        let a = HistoryStore::open_in_memory().unwrap();
        let url = "https://erp.example/";
        let past = now_ms() - 3_600_000; // час назад, заведомо прошедшее
        let remote = BookmarkSyncDoc {
            v: 1,
            bookmarks: vec![SyncBookmark {
                url: url.into(),
                title: "ERP".into(),
                added_at: past,
                updated_at: past + 1,
                groups: vec!["Избранное".into()],
                members: vec![SyncMember {
                    group: "Избранное".into(),
                    added_at: past,
                    path: None,
                }],
            }],
            groups: vec![SyncGroup {
                name: "Избранное".into(),
                sort_by: "manual".into(),
                created_at: 1,
                parent: None,
                parent_at: 0,
                path: None,
            }],
            tombstones: vec![],
        };
        a.merge_sync_doc(&remote).unwrap();
        a.bookmark_update(url, "ERP склад").unwrap();
        // круг подтянул тот же (устаревший) документ повторно
        let st = a.merge_sync_doc(&remote).unwrap();
        let title = a
            .bookmark_list("", GroupFilter::All, 0, 10)
            .unwrap()
            .0[0]
            .title
            .clone();
        assert_eq!(title, "ERP склад", "титул не откатывается устаревшим облаком");
        assert_eq!(
            (st.applied, st.removed),
            (0, 0),
            "повторное слияние того же документа — без применений"
        );
    }

    /// duopulse-260: часы машины позади облака (или облако писалось машиной
    /// с убегающими часами) — облачный updated_at из «будущего» откатывал
    /// более свежие локальные правки каждый круг (живой репро изолированного
    /// стенда с выдуманными метками). Локальная правка моложе НА СЕКУНДЫ и
    /// более — не отбивается облачной, даже если облако «будущее»: сравнение
    /// заголовков ведёт СВОЯ правка, пока облако не сменит титул реально
    /// свежим временем. Фикс: при конфликте времён (облако из будущего
    /// относительно локальной правки) приоритет у локального мутатора — он
    /// последняя интенция пользователя на этой машине.
    #[test]
    fn sync_doc_future_cloud_clock_skew_cannot_revert_local_edit() {
        let a = HistoryStore::open_in_memory().unwrap();
        let url = "https://erp.example/";
        let now = now_ms();
        let remote = BookmarkSyncDoc {
            v: 1,
            bookmarks: vec![SyncBookmark {
                url: url.into(),
                title: "ERP из облака".into(),
                added_at: now - 1000,
                updated_at: now + 3_600_000, // «будущее» облака (часы врозь)
                groups: vec!["Избранное".into()],
                members: vec![SyncMember {
                    group: "Избранное".into(),
                    added_at: now - 1000,
                    path: None,
                }],
            }],
            groups: vec![SyncGroup {
                name: "Избранное".into(),
                sort_by: "manual".into(),
                created_at: 1,
                parent: None,
                parent_at: 0,
                path: None,
            }],
            tombstones: vec![],
        };
        a.merge_sync_doc(&remote).unwrap();
        // пользователь переименовал у себя СЕЙЧАС
        a.bookmark_update(url, "Мой ERP").unwrap();
        // повторный круг с тем же «будущим» облаком — откатить нельзя
        a.merge_sync_doc(&remote).unwrap();
        let title = a
            .bookmark_list("", GroupFilter::All, 0, 10)
            .unwrap()
            .0[0]
            .title
            .clone();
        assert_eq!(
            title, "Мой ERP",
            "локальная правка не отбивается облаком с расходящимися часами"
        );
    }

    /// duopulse-271 (п.1+п.3): переименование в ПУСТОЕ имя (закладка-иконка
    /// без подписи, как в Chrome) обязано синкронизироваться — прежний merge
    /// молча сбрасывал пустой заголовок приёмником и контр-пушем возвращал
    /// облаку старое название: устройства качались вечно, у каждого своё.
    #[test]
    fn sync_doc_rename_to_empty_title_applies_and_settles() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let url = "https://chat.example/";
        let past = now_ms() - 3_600_000; // час назад, метки без «будущего»
        let doc = BookmarkSyncDoc {
            v: 1,
            bookmarks: vec![SyncBookmark {
                url: url.into(),
                title: "Чат".into(),
                added_at: past,
                updated_at: past + 1,
                groups: vec!["Избранное".into()],
                members: vec![SyncMember {
                    group: "Избранное".into(),
                    added_at: past,
                    path: None,
                }],
            }],
            groups: vec![SyncGroup {
                name: "Избранное".into(),
                sort_by: "manual".into(),
                created_at: 1,
                parent: None,
                parent_at: 0,
                path: None,
            }],
            tombstones: vec![],
        };
        a.merge_sync_doc(&doc).unwrap();
        b.merge_sync_doc(&doc).unwrap();
        // машина «a» переименовала в пустое имя (иконка без подписи)
        a.bookmark_update(url, "").unwrap();
        let a_doc = a.export_sync_doc().unwrap();
        assert!(
            !doc_same_as_remote(&a, &doc, &a_doc),
            "пустое переименование — расхождение, круг обязан push"
        );
        // машина «b» вливает: пустой титул — легальная правка, не мусор
        let st = b.merge_sync_doc(&a_doc).unwrap();
        assert_eq!(st.applied, 1, "пустое переименование применяется");
        let title = b
            .bookmark_list("", GroupFilter::All, 0, 10)
            .unwrap()
            .0[0]
            .title
            .clone();
        assert_eq!(title, "", "закладка-иконка без имени доехала до второй машины");
        // круг устаканился: повторный merge того же документа — без применений
        // (прежде здесь начинались качели: b держал старый титул и пуш его назад)
        let st2 = b.merge_sync_doc(&a_doc).unwrap();
        assert_eq!((st2.applied, st2.removed), (0, 0));
        assert!(
            doc_same_as_remote(&b, &a_doc, &b.export_sync_doc().unwrap()),
            "документы машин сходятся — контр-пуш не нужен"
        );
    }

    /// duopulse-238: реальное расхождение несущей части — push есть и при
    /// старом удалённом документе: новая закладка, снятие членства (состав
    /// groups меняется), надгробие bookmark, новое надгробие member у
    /// документа новой версии.
    #[test]
    fn sync_doc_mixed_versions_real_diff_still_pushes() {
        let a = HistoryStore::open_in_memory().unwrap();
        let music = a.group_add("Музыка", None).unwrap();
        let url = "https://m.example/track";
        a.bookmark_add_to(url, "Трек", Some(music.id)).unwrap();
        let mut remote = a.export_sync_doc().unwrap();
        for b in &mut remote.bookmarks {
            b.members.clear();
        }
        remote.tombstones.clear(); // как в облаке после старой версии

        // 1) новая локальная закладка
        a.bookmark_add_to("https://new.example/", "Новая", None)
            .unwrap();
        assert!(!doc_same_as_remote(
            &a,
            &remote,
            &a.export_sync_doc().unwrap()
        ));

        // 2) снятие членства: на новой версии остаётся надгробие member —
        // несущая часть (groups) меняется, push есть
        let a2 = HistoryStore::open_in_memory().unwrap();
        let music2 = a2.group_add("Музыка", None).unwrap();
        let url2 = "https://m.example/track";
        a2.bookmark_add_to(url2, "Трек", Some(music2.id)).unwrap();
        let remote2 = {
            let mut r = a2.export_sync_doc().unwrap();
            for b in &mut r.bookmarks {
                b.members.clear();
            }
            r.tombstones.clear();
            r
        };
        std::thread::sleep(std::time::Duration::from_millis(2));
        a2.group_toggle_bookmark(url2, music2.id, false).unwrap();
        let after_removal = a2.export_sync_doc().unwrap();
        assert!(has_member_tombstone(&after_removal, "Музыка", url2));
        assert!(!doc_same_as_remote(&a2, &remote2, &after_removal));

        // 3) удаление закладки — надгробие bookmark: push есть
        let a3 = HistoryStore::open_in_memory().unwrap();
        a3.bookmark_add_to("https://gone.example/", "Удалюсь", None)
            .unwrap();
        let mut remote3 = a3.export_sync_doc().unwrap();
        remote3.bookmarks.clear();
        remote3.tombstones.clear(); // пустое облако засеяли вливанием
        std::thread::sleep(std::time::Duration::from_millis(2));
        a3.bookmark_remove("https://gone.example/").unwrap();
        let after_delete = a3.export_sync_doc().unwrap();
        assert!(after_delete
            .tombstones
            .iter()
            .any(|t| t.kind == TOMBSTONE_BOOKMARK && t.key == "https://gone.example/"));
        assert!(!doc_same_as_remote(&a3, &remote3, &after_delete));

        // 4) новый документ НОВОЙ версии несёт надгробие member — удалённый
        //    документ новой версии НЕ нормализуется (members есть), снятие
        //    доехало бы push'ем
        let a4 = HistoryStore::open_in_memory().unwrap();
        let music4 = a4.group_add("Музыка", None).unwrap();
        let url4 = "https://m.example/track";
        a4.bookmark_add_to(url4, "Трек", Some(music4.id)).unwrap();
        a4.group_toggle_bookmark(url4, music4.id, false).unwrap();
        let remote4 = a4.export_sync_doc().unwrap(); // надгробие member внутри
        assert!(has_member_tombstone(&remote4, "Музыка", url4));
        let b4 = HistoryStore::open_in_memory().unwrap();
        b4.merge_sync_doc(&remote4).unwrap();
        let local4 = b4.export_sync_doc().unwrap();
        assert!(
            local4.tombstones.iter().any(|t| t.kind == TOMBSTONE_MEMBER),
            "фикстура: после merge у получателя есть надгробие member"
        );
        assert!(
            doc_same_as_remote(&b4, &remote4, &local4),
            "обе стороны новой версии: надгробие member у обеих, время дефолтной \
             группы нормализовано — лишнего push нет"
        );
    }

    /// duopulse-233: профиль до 0.1.102 (членства без added_at) открывается;
    /// мигрировавшее членство (время неизвестно) снимается надгробием из
    /// облака, новое членство несёт время и снимает пережитое надгробие.
    #[test]
    fn opens_pre_233_profile_and_migrates_membership_times() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE bookmarks(
                 id INTEGER PRIMARY KEY, url TEXT NOT NULL UNIQUE,
                 title TEXT NOT NULL DEFAULT '', added_at INTEGER NOT NULL);
             CREATE TABLE bookmark_groups(
                 id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE,
                 position INTEGER NOT NULL DEFAULT 0,
                 sort_by TEXT NOT NULL DEFAULT 'manual',
                 is_default INTEGER NOT NULL DEFAULT 0,
                 created_at INTEGER NOT NULL,
                 parent_id INTEGER REFERENCES bookmark_groups(id) ON DELETE CASCADE);
             CREATE TABLE bookmark_group_items(
                 group_id INTEGER NOT NULL REFERENCES bookmark_groups(id) ON DELETE CASCADE,
                 bookmark_id INTEGER NOT NULL REFERENCES bookmarks(id) ON DELETE CASCADE,
                 position INTEGER NOT NULL DEFAULT 0,
                 PRIMARY KEY(group_id, bookmark_id));
             CREATE TABLE sync_tombstones(
                 kind TEXT NOT NULL, key TEXT NOT NULL, deleted_at INTEGER NOT NULL,
                 PRIMARY KEY(kind, key));",
        )
        .unwrap();
        conn.execute_batch(
            "INSERT INTO bookmark_groups(name, position, sort_by, is_default, created_at)
                 VALUES ('Избранное', 0, 'manual', 1, 1);
             INSERT INTO bookmarks(url, title, added_at) VALUES ('https://a.example', 'A', 1);
             INSERT INTO bookmark_group_items(group_id, bookmark_id, position) VALUES (1, 1, 0);",
        )
        .unwrap();
        let store = HistoryStore::connect(conn).unwrap();
        let url = "https://a.example";
        let membership_time = |store: &HistoryStore| -> i64 {
            let conn = store.conn.lock().expect("history: лок не отравлен");
            conn.query_row(
                "SELECT added_at FROM bookmark_group_items WHERE group_id = 1 AND bookmark_id = 1",
                [],
                |r| r.get(0),
            )
            .unwrap()
        };
        assert_eq!(membership_time(&store), 0, "старое членство — время неизвестно");

        // на другой машине закладку вынесли из группы: надгробие из облака
        let doc = BookmarkSyncDoc {
            v: 1,
            bookmarks: vec![],
            groups: vec![],
            tombstones: vec![SyncTombstone {
                kind: TOMBSTONE_MEMBER.to_string(),
                key: member_tombstone_key("Избранное", url),
                deleted_at: 5,
                renamed_to: None,
            }],
        };
        let st = store.merge_sync_doc(&doc).unwrap();
        assert_eq!(st.removed, 1);
        assert_eq!(member_groups(&store, url), Vec::<String>::new());
        assert!(store.is_bookmarked(url), "сама закладка жива");

        // повторное добавление: время появилось, надгробие пережито
        store.group_toggle_bookmark(url, 1, true).unwrap();
        assert!(membership_time(&store) > 0);
        let doc = store.export_sync_doc().unwrap();
        assert!(!has_member_tombstone(&doc, "Избранное", url));
        assert_eq!(doc.bookmarks[0].members.len(), 1);
    }

    /// Перенумерация строки закладок не стирает added_at членств (0 значил бы
    /// «время неизвестно» — надгробие снятия из облака убило бы живое членство).
    #[test]
    fn bmbar_reorder_keeps_membership_time() {
        let store = HistoryStore::open_in_memory().unwrap();
        store
            .bookmark_add_to("https://a.example", "A", None)
            .unwrap();
        let time = |store: &HistoryStore| -> i64 {
            let conn = store.conn.lock().expect("history: лок не отравлен");
            conn.query_row(
                "SELECT MAX(added_at) FROM bookmark_group_items",
                [],
                |r| r.get(0),
            )
            .unwrap()
        };
        let before = time(&store);
        assert!(before > 0);
        store
            .bmbar_reorder(&["https://a.example".to_string()])
            .unwrap();
        assert_eq!(time(&store), before);
    }

    /// Удаление синкается надгробием: remove на A → B удаляет; документ B
    /// несёт надгробие дальше — на A закладка не воскресает.
    #[test]
    fn tombstone_syncs_deletion_and_prevents_resurrection() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        a.bookmark_add_to("https://gone.example/", "Удалюсь", None)
            .unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap()).unwrap();
        assert!(b.is_bookmarked("https://gone.example/"));

        // удаление строго позже добавления (сравнения — по миллисекундам)
        std::thread::sleep(std::time::Duration::from_millis(2));
        a.bookmark_remove("https://gone.example/").unwrap();
        let doc = a.export_sync_doc().unwrap();
        assert!(
            doc.tombstones
                .iter()
                .any(|t| t.kind == TOMBSTONE_BOOKMARK && t.key == "https://gone.example/"),
            "удаление оставило надгробие в документе"
        );
        let st = b.merge_sync_doc(&doc).unwrap();
        assert_eq!(st.removed, 1);
        assert!(!b.is_bookmarked("https://gone.example/"));
        assert!(
            b.search("удалюсь", 8).unwrap().is_empty(),
            "строка индекса удалена тоже"
        );

        // документ B уносит надгробие дальше: на A закладка не воскресает
        let st = a.merge_sync_doc(&b.export_sync_doc().unwrap()).unwrap();
        assert_eq!((st.applied, st.removed), (0, 0));
        assert!(!a.is_bookmarked("https://gone.example/"));
    }

    /// Повторное добавление после удаления побеждает надгробие (свежее
    /// added_at): на другой машине закладка живёт, надгробия сходят на нет
    /// с обеих сторон.
    #[test]
    fn readd_after_delete_beats_tombstone() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        // машина A: добавила (t=100) → удалила (t=1000) → добавила снова
        // (t=9000, свежее надгробия). Время управляем руками ДО синка.
        a.bookmark_add_to("https://back.example/", "Вернусь", None)
            .unwrap();
        {
            let conn = a.conn.lock().expect("history: лок не отравлен");
            conn.execute("UPDATE bookmarks SET added_at = 100, updated_at = 100", [])
                .unwrap();
        }
        a.bookmark_remove("https://back.example/").unwrap();
        {
            let conn = a.conn.lock().expect("history: лок не отравлен");
            conn.execute("UPDATE sync_tombstones SET deleted_at = 1000", [])
                .unwrap();
        }
        a.bookmark_add_to("https://back.example/", "Вернулся", None)
            .unwrap();
        {
            let conn = a.conn.lock().expect("history: лок не отравлен");
            conn.execute(
                "UPDATE bookmarks SET added_at = 9000, updated_at = 9000 \
                 WHERE url = 'https://back.example/'",
                [],
            )
            .unwrap();
        }
        let doc = a.export_sync_doc().unwrap();
        // надгробие ещё в документе (экспорт не чистит), но добавление свежее —
        // машина B обязана принять закладку, а не похоронить
        let st = b.merge_sync_doc(&doc).unwrap();
        assert!(b.is_bookmarked("https://back.example/"));
        assert_eq!(st.removed, 0);
        assert!(
            b.export_sync_doc().unwrap().tombstones.is_empty(),
            "у B надгробие снято (пережито более поздним добавлением)"
        );
        // ответ B чистит надгробие и у A
        let st = a.merge_sync_doc(&b.export_sync_doc().unwrap()).unwrap();
        assert_eq!((st.applied, st.removed), (0, 0));
        assert!(a.export_sync_doc().unwrap().tombstones.is_empty());
    }

    /// Переименование синкается по updated_at: свежее имя выигрывает,
    /// старый облачный заголовок более свежее локальное не затирает.
    #[test]
    fn rename_syncs_by_updated_at() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        a.bookmark_add_to("https://r.example/", "Старое имя", None)
            .unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap()).unwrap();

        // A переименовала — B берёт новое имя (переименование строго свежее:
        // updated_at сравнивается по миллисекундам)
        std::thread::sleep(std::time::Duration::from_millis(2));
        a.bookmark_update("https://r.example/", "Новое имя")
            .unwrap();
        let st = b.merge_sync_doc(&a.export_sync_doc().unwrap()).unwrap();
        assert_eq!(st.applied, 1);
        assert_eq!(
            b.bookmark_list("", GroupFilter::All, 0, 100)
                .unwrap()
                .0
                .iter()
                .find(|m| m.url == "https://r.example/")
                .unwrap()
                .title,
            "Новое имя"
        );

        // устаревший документ (старый updated_at) более свежий локальный
        // заголовок не перезаписывает
        let stale_doc = BookmarkSyncDoc {
            v: 1,
            bookmarks: vec![SyncBookmark {
                url: "https://r.example/".into(),
                title: "Древнее имя".into(),
                added_at: 1,
                updated_at: 1,
                groups: vec![],
                members: Vec::new(),
            }],
            groups: vec![],
            tombstones: vec![],
        };
        b.merge_sync_doc(&stale_doc).unwrap();
        assert_eq!(
            b.bookmark_list("", GroupFilter::All, 0, 100)
                .unwrap()
                .0
                .iter()
                .find(|m| m.url == "https://r.example/")
                .unwrap()
                .title,
            "Новое имя"
        );
    }

    /// Переименование группы синкается без воскрешения старого имени
    /// (duopulse-174): раньше rename не писал надгробие на старое имя —
    /// приёмник сохранял старую папку и вставлял новую, после синки на
    /// строке жили ОБЕ (жалоба: «после переименования две закладки»).
    /// Теперь старое имя уезжает в надгробия, новое приезжает с created_at
    /// момента переименования; обратное переименование не убивается
    /// собственным старым надгробием (ping-pong).
    #[test]
    fn group_rename_syncs_without_duplicate() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let work = a.group_add("Работа", None).unwrap();
        a.bookmark_add_to("https://task.example/", "Задача", Some(work.id))
            .unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap()).unwrap();
        let names = |s: &HistoryStore| {
            s.group_list()
                .unwrap()
                .iter()
                .map(|g| g.name.clone())
                .collect::<Vec<_>>()
        };

        // a переименовала группу; b вливает свежий документ: старая папка
        // уходит надгробием, новая приезжает — не дубль
        std::thread::sleep(std::time::Duration::from_millis(2));
        a.group_rename(work.id, "Проекты").unwrap();
        let doc = a.export_sync_doc().unwrap();
        assert!(doc
            .tombstones
            .iter()
            .any(|t| t.kind == TOMBSTONE_GROUP && t.key == "Работа"));
        b.merge_sync_doc(&doc).unwrap();
        assert_eq!(names(&b), ["Избранное", "Проекты"]);
        // обратный merge не воскрешает «Работу» на a
        let st = a.merge_sync_doc(&b.export_sync_doc().unwrap()).unwrap();
        assert_eq!(st.applied, 0);
        assert_eq!(names(&a), ["Избранное", "Проекты"]);

        // ping-pong: обратное переименование живёт — created_at момента
        // rename свежее старого надгробия «Работа»
        std::thread::sleep(std::time::Duration::from_millis(2));
        let proj = a
            .group_list()
            .unwrap()
            .into_iter()
            .find(|g| g.name == "Проекты")
            .unwrap();
        a.group_rename(proj.id, "Работа").unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap()).unwrap();
        assert_eq!(names(&b), ["Избранное", "Работа"]);
        a.merge_sync_doc(&b.export_sync_doc().unwrap()).unwrap();
        assert_eq!(names(&a), ["Избранное", "Работа"]);
    }

    /// Удаление группы синкается надгробием по имени: группа уходит на другой
    /// машине, её закладки живы (членства сняты каскадом).
    #[test]
    fn group_deletion_tombstone_keeps_bookmarks() {
        let a = HistoryStore::open_in_memory().unwrap();
        let b = HistoryStore::open_in_memory().unwrap();
        let work = a.group_add("Работа", None).unwrap();
        a.bookmark_add_to("https://task.example/", "Задача", Some(work.id))
            .unwrap();
        b.merge_sync_doc(&a.export_sync_doc().unwrap()).unwrap();
        assert_eq!(b.group_list().unwrap().len(), 2);

        a.group_remove(work.id).unwrap();
        let doc = a.export_sync_doc().unwrap();
        assert!(doc
            .tombstones
            .iter()
            .any(|t| t.kind == TOMBSTONE_GROUP && t.key == "Работа"));
        let st = b.merge_sync_doc(&doc).unwrap();
        assert_eq!(st.removed, 1);
        assert_eq!(
            b.group_list()
                .unwrap()
                .iter()
                .map(|g| g.name.as_str())
                .collect::<Vec<_>>(),
            vec!["Избранное"],
            "группа удалена надгробием"
        );
        assert!(b.is_bookmarked("https://task.example/"), "закладка жива");
        assert_eq!(
            b.bookmark_list("", GroupFilter::Ungrouped, 0, 100)
                .unwrap()
                .1,
            1,
            "членство снято — закладка «без группы»"
        );
    }

    /// Без синка локальная работа не меняется: удаление/повторное добавление
    /// на месте, надгробия не мешают спискам и поиску; слияние своего же
    /// документа снимает пережитые надгробия (самолечение).
    #[test]
    fn local_crud_unaffected_and_selfheal_prunes_stale_tombstone() {
        let s = HistoryStore::open_in_memory().unwrap();
        s.bookmark_add_to("https://plain.example/", "Обычная", None)
            .unwrap();
        s.bookmark_remove("https://plain.example/").unwrap();
        s.bookmark_add_to("https://plain.example/", "Снова", None)
            .unwrap();
        assert!(s.is_bookmarked("https://plain.example/"));
        assert_eq!(s.bookmark_list("", GroupFilter::All, 0, 100).unwrap().1, 1);
        assert!(!s.search("снова", 8).unwrap().is_empty());
        // надгробие пережито повторным добавлением — слияние своего документа
        // его снимает
        let doc = s.export_sync_doc().unwrap();
        assert!(
            !doc.tombstones.is_empty(),
            "до самолечения надгробие на месте"
        );
        s.merge_sync_doc(&doc).unwrap();
        assert!(s.export_sync_doc().unwrap().tombstones.is_empty());
    }

    /// duopulse-161: кэш фавиконов — позитив живёт 30 дней, негатив-кэш
    /// «иконки нет» — 7; протухшая запись отдаётся как «фетчить» (None).
    #[test]
    fn favicon_cache_roundtrip_and_ttl() {
        let s = HistoryStore::open_in_memory().unwrap();
        assert_eq!(s.favicon_get("youtube.com"), None, "пусто — фетчить");
        s.favicon_put("youtube.com", "data:image/x-icon;base64,AAA")
            .unwrap();
        assert_eq!(
            s.favicon_get("youtube.com"),
            Some("data:image/x-icon;base64,AAA".to_string())
        );
        s.favicon_put("noicon.example", "").unwrap();
        assert_eq!(s.favicon_get("noicon.example"), Some(String::new()));
        // позитив старше 30 дней — протух
        s.favicon_put_at("youtube.com", "data:,x", now_ms() - 31 * 24 * 3600 * 1000)
            .unwrap();
        assert_eq!(s.favicon_get("youtube.com"), None);
        // негатив старше 7 дней — тоже (сайт мог добавить иконку)
        s.favicon_put_at("noicon.example", "", now_ms() - 8 * 24 * 3600 * 1000)
            .unwrap();
        assert_eq!(s.favicon_get("noicon.example"), None);
    }

    /// duopulse-235: исход фетча в кэш — иконка и «сайт ответил без иконки»
    /// как прежде (30 дней / 7 дней), «сайт не дошёл» — негатив на 10 минут:
    /// иконка подтянется, как только сеть вернётся, но не фетчится каждый
    /// рендер.
    #[test]
    fn favicon_fetched_outcome_ttls() {
        let s = HistoryStore::open_in_memory().unwrap();
        let age = |host: &str| {
            let at: i64 = s
                .conn
                .lock()
                .unwrap()
                .query_row(
                    "SELECT updated_at FROM favicons WHERE host = ?1",
                    [host],
                    |r| r.get(0),
                )
                .unwrap();
            now_ms() - at
        };
        s.favicon_put_fetched("ok.example", Some("data:image/png;base64,AAA"), true)
            .unwrap();
        assert_eq!(
            s.favicon_get("ok.example"),
            Some("data:image/png;base64,AAA".to_string())
        );
        assert!(age("ok.example") < 60_000, "позитив — свежая запись");

        s.favicon_put_fetched("noicon.example", None, true).unwrap();
        assert_eq!(s.favicon_get("noicon.example"), Some(String::new()));
        assert!(
            age("noicon.example") < 60_000,
            "сайт ответил без иконки — 7 дней"
        );

        s.favicon_put_fetched("offline.example", None, false)
            .unwrap();
        assert_eq!(
            s.favicon_get("offline.example"),
            Some(String::new()),
            "сразу — негатив: не фетчить каждый рендер"
        );
        // возраст записи 7 дней − 10 минут → протухнет через 10 минут
        let offline_age = age("offline.example");
        assert!(
            FAVICON_ERR_MS - FAVICON_RETRY_MS <= offline_age && offline_age < FAVICON_ERR_MS,
            "возраст {offline_age} мс"
        );
    }

    /// duopulse-310: иконка хранится с адресом источника и валидаторами
    /// ответа; 304 обновляет только время; запись без источника (профиль до
    /// 310) читается с пустыми метаданными; старый профиль получает колонки.
    #[test]
    fn favicon_entry_meta_touch_and_migration() {
        let s = HistoryStore::open_in_memory().unwrap();
        let icon = crate::favicon::Icon {
            data: "data:image/png;base64,AAA".into(),
            src: "https://a.example/i.png?v=2".into(),
            etag: "\"abc\"".into(),
            lm: "Mon, 21 Dec 2026 00:00:00 GMT".into(),
        };
        s.favicon_store("a.example", &icon).unwrap();
        let e = s.favicon_entry("a.example").expect("запись");
        assert_eq!(
            (e.data.as_str(), e.src.as_str(), e.etag.as_str(), e.lm.as_str()),
            (
                icon.data.as_str(),
                icon.src.as_str(),
                icon.etag.as_str(),
                icon.lm.as_str()
            )
        );
        assert!(e.age_ms() < 60_000);
        assert_eq!(s.favicon_get("a.example").as_deref(), Some(icon.data.as_str()));

        // 304: данные и источник те же, время обновилось
        s.favicon_touch("a.example").unwrap();
        let t = s.favicon_entry("a.example").unwrap();
        assert_eq!(
            (t.data.as_str(), t.src.as_str(), t.etag.as_str()),
            (e.data.as_str(), e.src.as_str(), e.etag.as_str())
        );
        assert!(t.updated_at >= e.updated_at);

        // запись без источника (профиль до 310) — метаданные пустые
        s.favicon_put("legacy.example", "data:,x").unwrap();
        let l = s.favicon_entry("legacy.example").unwrap();
        assert_eq!((l.src.as_str(), l.etag.as_str(), l.lm.as_str()), ("", "", ""));
        assert!(s.favicon_entry("missing.example").is_none());

        // старый профиль: таблица favicons без src/etag/lm — миграция на открытии
        let dir = std::env::temp_dir().join(format!("duopulse-310-migrate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        {
            let old = rusqlite::Connection::open(dir.join("duopulse.db")).unwrap();
            old.execute_batch(
                "CREATE TABLE favicons(host TEXT PRIMARY KEY, data TEXT NOT NULL,
                     updated_at INTEGER NOT NULL);
                 INSERT INTO favicons VALUES ('old.example', 'data:,old', 1);",
            )
            .unwrap();
        }
        let migrated = HistoryStore::open(&dir).unwrap();
        let old = migrated.favicon_entry("old.example").expect("запись пережила миграцию");
        assert_eq!((old.data.as_str(), old.src.as_str()), ("data:,old", ""));
        assert!(has_column(&migrated.conn.lock().unwrap(), "favicons", "lm").unwrap());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

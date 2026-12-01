//! Установка сайтов как приложения (этап 1 duopulse-243, зонтичная карточка
//! CARDS/243): «Установить как приложение…» в «⋮»-меню — как у Chrome, но
//! внутри установленного приложения работает машинерия DuoPulse (блокировщик,
//! дуо-субтитры, переводы, пароли). Состав этапа 1 — десктоп:
//! - стор `web_apps` в duopulse.db (id = hex(sha256(url))[:16] — повторная
//!   установка того же адреса = обновление записи);
//! - кэш меты по вкладке (WebMessage «webapp-meta» из content/webapp.ts,
//!   probe — document-событие duopulse-webapp-probe от bridge webapps.meta);
//! - иконка приложения: кандидаты — иконки web app manifest (крупнейшие
//!   первыми), затем link rel~=icon документа и корневые фолбэки; байты —
//!   тем же сетевым путём, что фавиконы (SOCKS5-роутер), PNG заворачивается
//!   в ICO-контейнер (IShellLink понимает только .ico);
//! - ярлыки .lnk (shortcut.rs, COM IShellLinkW): цель = текущий exe,
//!   аргументы `--duopulse-app=<id>` (этап 2, карточка 249, даст им жизнь);
//! - менеджер — внутренняя страница duopulse://apps.
//!
//! Этап 2 (CARDS/249): окно приложения и запуск по ярлыку. Этап 3
//! (CARDS/250): мобильная ветка (пиннинг на главный экран, standalone).

/// Ярлыки .lnk — Windows COM (IShellLinkW); стор/мета кроссплатформенны.
#[cfg(windows)]
pub mod shortcut;

/// Окно установленного приложения (этап 2, карточка 249): --duopulse-app.
pub mod window;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::Connection;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// Стабильный id приложения по адресу установки: hex(sha256(url))[:16].
/// Одна и та же страница (без query-мусора от установки к установке)
/// получает один id — повторная установка обновляет запись и ярлыки.
pub fn app_id(url: &str) -> String {
    let digest = Sha256::digest(url.trim().as_bytes());
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    hex[..16].to_string()
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("системное время позже эпохи Unix")
        .as_millis() as i64
}

/// Строка стора для webapps.list (страница duopulse://apps).
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WebAppRow {
    pub id: String,
    pub url: String,
    pub name: String,
    /// Имя файла иконки в профиле/webapps ("" — иконки нет, ярлык с иконкой exe).
    pub icon: String,
    /// Web app manifest как JSON-строка ("" — сайт без манифеста).
    pub manifest: String,
    pub created_at: i64,
}

/// Иконка web app manifest (вид из Core: адрес уже абсолютный — собран
/// content/webapp.ts против адреса манифеста).
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WebAppIconView {
    pub url: String,
    pub sizes: String,
}

/// Разобранный манифест (content/webapp.ts уже нормализовал; Core хранит
/// как пришло — достоверность полей проверяет контент).
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WebAppManifestView {
    pub manifest_url: Option<String>,
    pub fetched: bool,
    pub name: Option<String>,
    pub short_name: Option<String>,
    pub start_url: Option<String>,
    pub display: Option<String>,
    pub theme_color: Option<String>,
    pub icons: Vec<WebAppIconView>,
}

/// Иконка из <link rel~=icon> документа (фолбэк без манифеста).
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WebAppIconLinkView {
    pub url: String,
    pub sizes: String,
    pub apple: bool,
}

/// Мета активной вкладки для панели установки (WebMessage «webapp-meta»):
/// Core кэширует по вкладке (вкладка закрыта/уехала — кэш чист), событие
/// webapps:meta несёт копию в UI.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WebAppMetaSnapshot {
    pub url: String,
    pub title: String,
    pub manifest: WebAppManifestView,
    pub icon_links: Vec<WebAppIconLinkView>,
}

impl WebAppMetaSnapshot {
    /// Разбор WebMessage «webapp-meta» (content/webapp.ts): мусорные поля
    /// трактуем отсутствующими — установка валидна и на одной DOM-мете.
    pub fn from_message(value: &serde_json::Value) -> Option<Self> {
        let url = value["url"].as_str()?.trim().to_string();
        let title = value["title"].as_str().unwrap_or_default().trim().to_string();
        let manifest = &value["manifest"];
        let icons = manifest["icons"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|i| {
                        Some(WebAppIconView {
                            url: i["url"].as_str()?.trim().to_string(),
                            sizes: i["sizes"].as_str().unwrap_or_default().trim().to_string(),
                        })
                    })
                    .filter(|i| !i.url.is_empty())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let icon_links = value["iconLinks"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|i| {
                        Some(WebAppIconLinkView {
                            url: i["url"].as_str()?.trim().to_string(),
                            sizes: i["sizes"].as_str().unwrap_or_default().trim().to_string(),
                            apple: i["apple"].as_bool().unwrap_or(false),
                        })
                    })
                    .filter(|i| !i.url.is_empty())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        // start_url манифеста обязателен к абсолютному адресу (контент уже
        // разрешил); теряем — не страшно, стартовый адрес = адрес вкладки
        Some(Self {
            url,
            title,
            manifest: WebAppManifestView {
                manifest_url: manifest["manifestUrl"].as_str().map(str::to_string),
                fetched: manifest["fetched"].as_bool().unwrap_or(false),
                name: manifest["name"].as_str().map(str::to_string),
                short_name: manifest["shortName"].as_str().map(str::to_string),
                start_url: manifest["startUrl"].as_str().map(str::to_string),
                display: manifest["display"].as_str().map(str::to_string),
                theme_color: manifest["themeColor"].as_str().map(str::to_string),
                icons,
            },
            icon_links,
        })
    }

    /// Кандидаты иконки по убыванию качества: манифест → link rel~=icon
    /// (apple первым) → корневые фолбэки. Дедуп по адресу.
    pub fn icon_candidates(&self) -> Vec<String> {
        let mut urls: Vec<String> = Vec::new();
        let mut push = |u: &str| {
            if !u.is_empty() && !urls.iter().any(|x| x == u) {
                urls.push(u.to_string());
            }
        };
        for icon in &self.manifest.icons {
            push(&icon.url);
        }
        // apple-touch-icon крупнее декларативных — контент уже отсортировал,
        // но/apple-флаг важен при пересборке: сохраняем порядок как пришёл
        for link in &self.icon_links {
            push(&link.url);
        }
        if let Ok(base) = url::Url::parse(&self.url) {
            let origin = base.origin().ascii_serialization();
            push(&format!("{origin}/favicon.ico"));
            push(&format!("{origin}/apple-touch-icon.png"));
        }
        urls
    }

    /// Предложенное имя приложения: манифест (name → short_name) → <title>
    /// → хост адреса. Пустым не бывает — у ярлыка всегда есть подпись.
    pub fn suggested_name(&self) -> String {
        let from_manifest = self
            .manifest
            .name
            .as_deref()
            .or(self.manifest.short_name.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if let Some(name) = from_manifest {
            return name.to_string();
        }
        if !self.title.is_empty() {
            return self.title.clone();
        }
        url::Url::parse(&self.url)
            .ok()
            .and_then(|u| u.host_str().map(str::to_string))
            .unwrap_or_else(|| "Приложение".to_string())
    }
}

/// Кэш меты по вкладке: probe (bridge webapps.meta) → WebMessage от контента
/// → сюда + событие webapps:meta; install (bridge webapps.install) берёт
/// отсюда мету активной вкладки. Вкладка закрыта — TabManager чистает запись
/// (on_tab_closed), устаревшая мета не мешает новой установке.
#[derive(Default)]
pub struct MetaCache {
    map: Mutex<HashMap<String, WebAppMetaSnapshot>>,
}

impl MetaCache {
    pub fn put(&self, tab_id: &str, snapshot: WebAppMetaSnapshot) {
        self.map
            .lock()
            .expect("webapps: лок не отравлен")
            .insert(tab_id.to_string(), snapshot);
    }

    pub fn get(&self, tab_id: &str) -> Option<WebAppMetaSnapshot> {
        self.map
            .lock()
            .expect("webapps: лок не отравлен")
            .get(tab_id)
            .cloned()
    }

    /// Чистка при закрытии вкладки.
    pub fn remove_tab(&self, tab_id: &str) {
        self.map
            .lock()
            .expect("webapps: лок не отравлен")
            .remove(tab_id);
    }
}

/// Хранилище установленных приложений: duopulse.db, таблица web_apps.
pub struct WebAppsStore {
    conn: Mutex<Connection>,
}

impl WebAppsStore {
    /// Открыть/создать таблицу в duopulse.db профиля (как asr/subtitles-кэши).
    pub fn open(dir: &Path) -> rusqlite::Result<Self> {
        std::fs::create_dir_all(dir).map_err(|e| {
            rusqlite::Error::ToSqlConversionFailure(Box::new(std::io::Error::other(format!(
                "создать каталог профиля {}: {e}",
                dir.display()
            ))))
        })?;
        Self::connect(Connection::open(dir.join("duopulse.db"))?)
    }

    #[cfg(test)]
    pub fn open_in_memory() -> rusqlite::Result<Self> {
        Self::connect(Connection::open_in_memory()?)
    }

    fn connect(conn: Connection) -> rusqlite::Result<Self> {
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "busy_timeout", 5000)?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS web_apps(
                 id TEXT PRIMARY KEY,
                 url TEXT NOT NULL,
                 name TEXT NOT NULL,
                 icon TEXT NOT NULL DEFAULT '',
                 manifest TEXT NOT NULL DEFAULT '',
                 created_at INTEGER NOT NULL
             );",
        )?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    /// Установка/обновление (id один — запись одна: имя/иконка/манифест
    /// освежаются, created_at первой установки не трогаем).
    pub fn install(
        &self,
        id: &str,
        url: &str,
        name: &str,
        icon: &str,
        manifest: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        let conn = self.conn.lock().expect("webapps: лок не отравлен");
        conn.execute(
            "INSERT INTO web_apps(id, url, name, icon, manifest, created_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET
                 url=excluded.url, name=excluded.name,
                 icon=excluded.icon, manifest=excluded.manifest",
            rusqlite::params![id, url, name, icon, manifest, now_ms],
        )
        .map_err(|e| format!("запись web_apps: {e}"))?;
        Ok(())
    }

    /// Все приложения по времени установки (новые первыми).
    pub fn list(&self) -> Result<Vec<WebAppRow>, String> {
        let conn = self.conn.lock().expect("webapps: лок не отравлен");
        let mut stmt = conn
            .prepare("SELECT id, url, name, icon, manifest, created_at
                      FROM web_apps ORDER BY created_at DESC, id")
            .map_err(|e| format!("чтение web_apps: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok(WebAppRow {
                    id: row.get(0)?,
                    url: row.get(1)?,
                    name: row.get(2)?,
                    icon: row.get(3)?,
                    manifest: row.get(4)?,
                    created_at: row.get(5)?,
                })
            })
            .map_err(|e| format!("чтение web_apps: {e}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("чтение web_apps: {e}"))
    }

    pub fn get(&self, id: &str) -> Result<Option<WebAppRow>, String> {
        let conn = self.conn.lock().expect("webapps: лок не отравлен");
        conn.query_row(
            "SELECT id, url, name, icon, manifest, created_at
             FROM web_apps WHERE id=?1",
            rusqlite::params![id],
            |row| {
                Ok(WebAppRow {
                    id: row.get(0)?,
                    url: row.get(1)?,
                    name: row.get(2)?,
                    icon: row.get(3)?,
                    manifest: row.get(4)?,
                    created_at: row.get(5)?,
                })
            },
        )
        .map(Some)
        .or_else(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            other => Err(format!("чтение web_apps: {other}")),
        })
    }

    pub fn remove(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().expect("webapps: лок не отравлен");
        conn.execute("DELETE FROM web_apps WHERE id=?1", rusqlite::params![id])
            .map_err(|e| format!("удаление web_apps: {e}"))?;
        Ok(())
    }
}

/// Каталог иконок приложений: профиль/webapps (создаётся при установке).
pub fn icons_dir(profile: &Path) -> PathBuf {
    profile.join("webapps")
}

/// ICO-контейнер вокруг PNG: ICONDIRENTRY с width=height=0 (256), данные —
/// PNG без перекодирования (широко поддерживаемый формат с Win Vista;
/// «any»-иконки манифеста как раз векторные/256). Настоящие .ico байты
/// (00 00 01 00) кладём как есть.
pub fn png_to_ico(png: &[u8]) -> Vec<u8> {
    if png.starts_with(&[0x00, 0x00, 0x01, 0x00]) {
        return png.to_vec(); // уже ICO
    }
    let mut ico = Vec::with_capacity(22 + png.len());
    ico.extend_from_slice(&[0, 0, 1, 0, 1, 0]); // ICONDIR: тип 1, одна иконка
    // ICONDIRENTRY: 0 = сторона 256; цвета/резерв 0; планы 1; бит 32
    ico.extend_from_slice(&[0, 0, 0, 0, 1, 0, 32, 0]);
    let len = u32::try_from(png.len()).unwrap_or(u32::MAX);
    ico.extend_from_slice(&len.to_le_bytes());
    ico.extend_from_slice(&22u32.to_le_bytes()); // данные сразу за заголовком
    ico.extend_from_slice(png);
    ico
}

/// Скачивание иконки по прямому адресу (кандидаты meta.icon_candidates):
/// тот же сетевой путь, что у фавиконов (SOCKS5-роутер, если поднят), лимит
/// тела — как favicon.rs ICON_LIMIT. Отдаёт байты иконки (ICO — как есть,
/// PNG/GIF/JPEG — для контейнера png_to_ico).
pub fn fetch_icon_bytes(icon_url: &str, socks_port: Option<u16>) -> Option<Vec<u8>> {
    let mut builder = ureq::AgentBuilder::new()
        .timeout(std::time::Duration::from_secs(6))
        .timeout_connect(std::time::Duration::from_secs(4));
    if let Some(port) = socks_port {
        let proxy = ureq::Proxy::new(format!("socks5://127.0.0.1:{port}")).ok()?;
        builder = builder.proxy(proxy);
    }
    let agent = builder.build();
    let resp = agent
        .get(icon_url)
        .set(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
             (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        )
        .set("Accept", "image/avif,image/webp,image/png,image/*;q=0.8")
        .call()
        .ok()?;
    let ctype = resp.content_type().to_ascii_lowercase();
    if ctype.starts_with("text/html") {
        return None; // бот-блок/страница — не иконка
    }
    let mut body = Vec::new();
    let mut chunk = [0u8; 16 * 1024];
    let mut reader = resp.into_reader();
    loop {
        let n = match std::io::Read::read(&mut reader, &mut chunk) {
            Ok(n) => n,
            Err(_) => return None,
        };
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
        if body.len() > 256 * 1024 {
            return None;
        }
    }
    if body.is_empty() {
        return None;
    }
    // формат — как favicon.rs sniff_mime: PNG/GIF/JPEG/ICO; SVG и WEBP для
    // ярлыка не годятся (IShellLink их не читает) — пропускаем
    let known = body.starts_with(&[0x89, b'P', b'N', b'G'])
        || body.starts_with(b"GIF87a")
        || body.starts_with(b"GIF89a")
        || body.starts_with(&[0xFF, 0xD8, 0xFF])
        || body.starts_with(&[0x00, 0x00, 0x01, 0x00]);
    known.then(|| png_to_ico(&body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_id_stable_and_short() {
        let a = app_id("https://aila.example.com/");
        let b = app_id("https://aila.example.com/");
        assert_eq!(a, b, "один адрес — один id");
        assert_eq!(a.len(), 16);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, app_id("https://other.example.com/"));
        // пробельные обрезки не меняют id (панель может дать имя с хвостом)
        assert_eq!(app_id(" https://aila.example.com/ "), a);
    }

    #[test]
    fn store_install_list_remove_roundtrip() {
        let store = WebAppsStore::open_in_memory().unwrap();
        store
            .install("abc123def4567890", "https://a.example/", "Пример", "abc.png", "{}", 100)
            .unwrap();
        // повторная установка — обновление, не дубль
        store
            .install("abc123def4567890", "https://a.example/", "Пример 2", "abc2.png", "{}", 200)
            .unwrap();
        let rows = store.list().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].name, "Пример 2");
        assert_eq!(rows[0].created_at, 100, "created_at первой установки");
        assert_eq!(store.get("abc123def4567890").unwrap().unwrap().url, "https://a.example/");
        store
            .install("ffffffffffffffff", "https://b.example/", "B", "", "", 300)
            .unwrap();
        let rows = store.list().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].id, "ffffffffffffffff", "новые первыми");
        store.remove("abc123def4567890").unwrap();
        assert!(store.get("abc123def4567890").unwrap().is_none());
        assert_eq!(store.list().unwrap().len(), 1);
    }

    #[test]
    fn meta_snapshot_from_message_and_names() {
        let msg = serde_json::json!({
            "url": "https://aila.example.com/app",
            "title": "Айла",
            "manifest": {
                "manifestUrl": "https://aila.example.com/manifest.json",
                "fetched": true,
                "name": "Aila Home",
                "shortName": "Aila",
                "startUrl": "https://aila.example.com/",
                "display": "standalone",
                "themeColor": "#0a0a0a",
                "icons": [
                    {"url": "https://aila.example.com/i/512.png", "sizes": "512x512"},
                    {"url": "", "sizes": "мусор"},
                    {"url": "https://aila.example.com/i/192.png", "sizes": "192x192"}
                ]
            },
            "iconLinks": [
                {"url": "https://aila.example.com/touch.png", "sizes": "180x180", "apple": true},
                {"url": "https://aila.example.com/fav.ico", "sizes": "32x32", "apple": false}
            ]
        });
        let meta = WebAppMetaSnapshot::from_message(&msg).unwrap();
        assert_eq!(meta.suggested_name(), "Aila Home");
        assert_eq!(
            meta.icon_candidates(),
            vec![
                "https://aila.example.com/i/512.png",
                "https://aila.example.com/i/192.png",
                "https://aila.example.com/touch.png",
                "https://aila.example.com/fav.ico",
                "https://aila.example.com/favicon.ico",
                "https://aila.example.com/apple-touch-icon.png",
            ]
        );
        // имя: short_name без name
        let msg2 = serde_json::json!({
            "url": "https://x.example/",
            "title": "",
            "manifest": {"fetched": true, "shortName": "Коротыш"},
            "iconLinks": []
        });
        assert_eq!(WebAppMetaSnapshot::from_message(&msg2).unwrap().suggested_name(), "Коротыш");
        // имя: <title> без манифеста
        let msg3 = serde_json::json!({
            "url": "https://y.example/", "title": "Просто сайт",
            "manifest": {"fetched": false}, "iconLinks": []
        });
        assert_eq!(WebAppMetaSnapshot::from_message(&msg3).unwrap().suggested_name(), "Просто сайт");
        // имя: хост без всего
        let msg4 = serde_json::json!({
            "url": "https://z.example/", "title": "",
            "manifest": {"fetched": false}, "iconLinks": []
        });
        assert_eq!(WebAppMetaSnapshot::from_message(&msg4).unwrap().suggested_name(), "z.example");
        // без адреса — снапшот не собирается
        assert!(WebAppMetaSnapshot::from_message(&serde_json::json!({"title": "x"})).is_none());
    }

    #[test]
    fn meta_cache_roundtrip_and_tab_cleanup() {
        let cache = MetaCache::default();
        let meta = WebAppMetaSnapshot::from_message(&serde_json::json!({
            "url": "https://a.example/", "title": "A",
            "manifest": {"fetched": false}, "iconLinks": []
        }))
        .unwrap();
        cache.put("tab-1", meta);
        assert!(cache.get("tab-1").is_some());
        cache.remove_tab("tab-1");
        assert!(cache.get("tab-1").is_none());
        assert!(cache.get("tab-unknown").is_none());
    }

    #[test]
    fn png_to_ico_wraps_and_passthrough() {
        let png = [0x89, b'P', b'N', b'G', 1, 2, 3, 4];
        let ico = png_to_ico(&png);
        assert_eq!(&ico[0..6], &[0, 0, 1, 0, 1, 0]);
        assert_eq!(&ico[22..], &png);
        let ico_bytes = [0x00, 0x00, 0x01, 0x00, 9, 9];
        assert_eq!(png_to_ico(&ico_bytes), ico_bytes, "готовый ICO — как есть");
    }
}

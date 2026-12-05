//! Состояние установленных приложений по id (duopulse-255): масштаб и
//! геометрия окна. Файл профиль/webapps/windows.json — переживает
//! перезапуск, как у Chrome: приложение открывается с прежним зумом и
//! местом на экране, «Открыть в DuoPulse»/деинсталляция поднимают окно
//! браузера без потери состояния приложений. Файл мал (десятки строк на
//! приложение), запись — только на смену (зум) и на закрытие окна
//! (геометрия), под локом — частых переписываний нет.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

/// Значение по умолчанию: масштаб 100%.
pub const DEFAULT_ZOOM_PCT: i32 = 100;

/// Сохранённое состояние окна приложения.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppWindowState {
    /// Масштаб контента, % (50–300, шаги меню приложения).
    pub zoom_pct: i32,
    /// Позиция/размер окна при последнем закрытии, логические пиксели
    /// (tauri LogicalPosition/LogicalSize — перезапуск в том же DPI-мире).
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    /// Свёрнутость в разворот не храним — maximized переживает закрытие
    /// точнее, чем inner_size под разворотом.
    pub maximized: bool,
}

/// Стор состояний: профиль/webapps/windows.json.
pub struct AppStateStore {
    path: PathBuf,
    map: Mutex<HashMap<String, AppWindowState>>,
}

impl AppStateStore {
    /// Открыть/создать (отсутствующий файл — пустая карта, зум по умолчанию).
    pub fn open(profile: &Path) -> Self {
        let path = crate::webapps::icons_dir(profile).join("windows.json");
        let map = std::fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<HashMap<String, AppWindowState>>(&bytes).ok())
            .unwrap_or_default();
        Self {
            path,
            map: Mutex::new(map),
        }
    }

    fn persist(&self, map: &HashMap<String, AppWindowState>) {
        // каталог создаём и здесь (не только при установке): appstate может
        // записаться раньше первой иконки (зум без ярлыков — профиль новый)
        if let Some(parent) = self.path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_vec_pretty(map) {
            if let Err(e) = std::fs::write(&self.path, json) {
                eprintln!("[webapps] состояние окон не сохранено: {e}");
            }
        }
    }

    /// Масштаб приложения (нет записи — 100%).
    pub fn zoom_pct(&self, id: &str) -> i32 {
        self.map
            .lock()
            .expect("webapps: лок не отравлен")
            .get(id)
            .map(|s| s.zoom_pct)
            .unwrap_or(DEFAULT_ZOOM_PCT)
    }

    /// Сменить масштаб (кламп в диапазон меню — WebView2 и сам ограничивает
    /// 0.25–5.0, но файл не должен хранить мусор от рукоправки).
    pub fn set_zoom(&self, id: &str, pct: i32) {
        let pct = pct.clamp(25, 500);
        let mut map = self.map.lock().expect("webapps: лок не отравлен");
        let entry = map.entry(id.to_string()).or_insert(AppWindowState {
            zoom_pct: DEFAULT_ZOOM_PCT,
            x: 0.0,
            y: 0.0,
            width: 0.0,
            height: 0.0,
            maximized: false,
        });
        entry.zoom_pct = pct;
        self.persist(&map);
    }

    /// Запомнить геометрию окна при закрытии (Destroyed), сохранив зум.
    pub fn set_geometry(
        &self,
        id: &str,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        maximized: bool,
    ) {
        let mut map = self.map.lock().expect("webapps: лок не отравлен");
        let entry = map.entry(id.to_string()).or_insert(AppWindowState {
            zoom_pct: DEFAULT_ZOOM_PCT,
            x: 0.0,
            y: 0.0,
            width: 0.0,
            height: 0.0,
            maximized: false,
        });
        entry.x = x;
        entry.y = y;
        entry.width = width;
        entry.height = height;
        entry.maximized = maximized;
        self.persist(&map);
    }

    /// Сохранённое состояние (нет записи — None: окно создаётся с дефолтом).
    pub fn get(&self, id: &str) -> Option<AppWindowState> {
        self.map
            .lock()
            .expect("webapps: лок не отравлен")
            .get(id)
            .cloned()
    }

    /// Снос приложения — состояние тоже (webapps.remove / меню приложения).
    pub fn remove(&self, id: &str) {
        let mut map = self.map.lock().expect("webapps: лок не отравлен");
        if map.remove(id).is_some() {
            self.persist(&map);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_profile(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("dp255-appstate-{tag}"));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn zoom_default_and_set_clamped_and_persisted() {
        let dir = temp_profile("zoom");
        let store = AppStateStore::open(&dir);
        assert_eq!(store.zoom_pct("abc"), DEFAULT_ZOOM_PCT, "нет записи — 100%");
        store.set_zoom("abc", 175);
        assert_eq!(store.zoom_pct("abc"), 175);
        // кламп: мусор от рукоправки не попадает в файл/WebView2
        store.set_zoom("abc", 1000);
        assert_eq!(store.zoom_pct("abc"), 500);
        store.set_zoom("abc", 1);
        assert_eq!(store.zoom_pct("abc"), 25);
        // перечитывание = перезапуск: файл пережил
        let reopened = AppStateStore::open(&dir);
        assert_eq!(reopened.zoom_pct("abc"), 25);
    }

    #[test]
    fn geometry_saved_with_zoom_and_removed() {
        let dir = temp_profile("geometry");
        let store = AppStateStore::open(&dir);
        store.set_zoom("app1", 125);
        store.set_geometry("app1", 10.0, 20.0, 800.0, 600.0, true);
        let st = store.get("app1").unwrap();
        assert_eq!(st.zoom_pct, 125, "геометрия не снесла зум");
        assert_eq!((st.x, st.y, st.width, st.height, st.maximized), (10.0, 20.0, 800.0, 600.0, true));
        let reopened = AppStateStore::open(&dir);
        assert!(reopened.get("app1").is_some(), "пережило перезапуск");
        reopened.remove("app1");
        let reopened2 = AppStateStore::open(&dir);
        assert!(reopened2.get("app1").is_none(), "снос вычистил состояние");
    }

    #[test]
    fn corrupt_file_starts_empty() {
        let dir = temp_profile("corrupt");
        std::fs::create_dir_all(dir.join("webapps")).unwrap();
        std::fs::write(dir.join("webapps").join("windows.json"), "{битый json").unwrap();
        let store = AppStateStore::open(&dir);
        assert_eq!(store.zoom_pct("x"), DEFAULT_ZOOM_PCT);
    }
}

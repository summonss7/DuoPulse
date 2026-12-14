//! Геометрия главного окна браузера (duopulse-271, п.4 пожелания): Артём
//! закрывает развёрнутое на весь экран окно и хочет, чтобы браузер открывался
//! таким же. Нормальные (не под разворотом) границы копятся в памяти по
//! Resized/Moved (на диск по каждому движению не пишем — settings.json
//! переписывается целиком, а здесь и мигать нечему), на диск — при закрытии
//! окна и на выходе приложения; развёрнутость сохраняется честным флагом:
//! inner_size под разворотом — это размер экрана, «нормальную» геометрию он
//! не заменяет (снимок разворота дал бы окно-гиганта после «свернуть»).
//! Файл — profile/window.json, атомарно tmp+rename (паттерн tabs/session.rs),
//! НЕ settings.json: геометрия привязана к мониторам машины, профиль
//! переносится между устройствами — окно чужого экрана нам не нужно.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Границы окна в логических пикселях (tauri LogicalPosition/LogicalSize —
/// переживают смену DPI, как AppWindowState у webapp-окон).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Default)]
pub struct Placement {
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default)]
    pub width: f64,
    #[serde(default)]
    pub height: f64,
    /// Было ли окно развёрнуто при закрытии — восстанавливается set_maximized.
    #[serde(default)]
    pub maximized: bool,
}

impl Placement {
    /// Границы можно подать билдеру (min_inner_size main — 800×600).
    pub fn usable(self) -> bool {
        self.width >= 800.0 && self.height >= 600.0
    }
}

/// Нормальные границы живой сессии (не под разворотом); дефолт — конструктор
/// окна, чтобы при «развернул и закрыл, ни разу не сузив» было что сохранять.
static NORMAL: Mutex<Placement> = Mutex::new(Placement {
    x: 0.0,
    y: 0.0,
    width: 1360.0,
    height: 860.0,
    maximized: false,
});

fn path(dir: &Path) -> PathBuf {
    dir.join("window.json")
}

/// Прочитать сохранённую геометрию (нет файла/битый JSON — None, стартуем
/// с конструктором по умолчанию).
pub fn load(dir: &Path) -> Option<Placement> {
    std::fs::read_to_string(path(dir))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
}

/// Записать геометрию атомарно: частичная запись при падении не оставит
/// битый файл (в отличие от прямой записи).
pub fn save(dir: &Path, p: Placement) {
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    let Ok(json) = serde_json::to_string_pretty(&p) else {
        return;
    };
    let tmp = dir.join("window.json.tmp");
    if std::fs::write(&tmp, json).is_err() {
        return;
    }
    let _ = std::fs::rename(&tmp, path(dir));
}

/// Заметить нормальные границы окна (Resized/Moved, когда окно не свёрнуто
/// и не развёрнуто): под разворотом inner_size — размер экрана, его копить
/// нельзя — «свернуть» после рестарта дало бы окно-гигант. Границы за
/// разумными пределами (мусорный Resized при разрушении окна — Windows
/// шлёт мусор, пойманный живым прогоном) молча отбрасываются.
pub fn note_normal(x: f64, y: f64, width: f64, height: f64) {
    const MIN: f64 = 50.0;
    const MAX: f64 = 16_384.0; // 16K-мониторы влезают, мусор разрушения — нет
    if !(MIN..=MAX).contains(&width) || !(MIN..=MAX).contains(&height) {
        return;
    }
    if !(-16_384.0..=16_384.0).contains(&x) || !(-16_384.0..=16_384.0).contains(&y) {
        return; // минимизация Windows уносит окно в -32000 — не наша геометрия
    }
    if let Ok(mut p) = NORMAL.lock() {
        *p = Placement {
            x,
            y,
            width,
            height,
            maximized: false,
        };
    }
}

/// Геометрия к сохранению при закрытии: развёрнутость — по факту окна,
/// нормальные границы — из памяти сессии (снимок границ под разворотом
/// не портит прежнюю нормальную геометрию).
pub fn closing(maximized: bool) -> Placement {
    match NORMAL.lock() {
        Ok(mut p) => {
            p.maximized = maximized;
            *p
        }
        Err(_) => Placement {
            maximized,
            ..Placement::default()
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip() {
        let dir = std::env::temp_dir().join("duopulse-window-state-test");
        let _ = std::fs::remove_dir_all(&dir);
        let p = Placement {
            x: 12.0,
            y: 34.0,
            width: 1000.0,
            height: 700.0,
            maximized: true,
        };
        save(&dir, p);
        assert_eq!(load(&dir), Some(p));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn missing_file_is_none() {
        assert_eq!(load(Path::new("Z:/duopulse-no-such-dir")), None);
    }

    #[test]
    fn usable_floor() {
        assert!(Placement {
            width: 800.0,
            height: 600.0,
            ..Placement::default()
        }
        .usable());
        assert!(!Placement {
            width: 799.0,
            height: 600.0,
            ..Placement::default()
        }
        .usable());
        // битый/пустой файл распарсится в нули — конструктор по умолчанию
        assert!(!Placement::default().usable());
    }

    #[test]
    fn closing_keeps_normal_under_maximized() {
        note_normal(5.0, 6.0, 1024.0, 768.0);
        let p = closing(true);
        assert!(p.maximized);
        assert_eq!((p.x, p.y, p.width, p.height), (5.0, 6.0, 1024.0, 768.0));
    }

    #[test]
    fn garbage_resize_events_are_ignored() {
        note_normal(5.0, 6.0, 1024.0, 768.0);
        // мусорный Resized при разрушении окна (живой прогон duopulse-271
        // поймал height 65497) — не перезаписывает нормальную геометрию
        note_normal(5.0, 6.0, 885.6, 65_497.6);
        note_normal(-32_000.0, 0.0, 800.0, 600.0); // минимизация к краю экрана
        note_normal(0.0, 0.0, 0.0, 0.0);
        let p = closing(false);
        assert_eq!((p.x, p.y, p.width, p.height), (5.0, 6.0, 1024.0, 768.0));
    }
}

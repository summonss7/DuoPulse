//! Ярлыки .lnk установленных сайтов (этап 1 duopulse-243): COM IShellLinkW +
//! IPersistFile (native .lnk, без PowerShell/WScript — работает и без
//! интерпретатора). Цель — текущий exe DuoPulse с аргументом
//! `--duopulse-app=<id>`: этап 2 (карточка 249) поднимет по нему окно
//! приложения. IconLocation — .ico из профиля/webapps (нет иконки — иконка
//! exe, устанавливать всё равно можно).
//!
//! Корни ярлыков: рабочий стол (SHGetKnownFolderPath FOLDERID_Desktop) и
//! «Пуск» %APPDATA%\Microsoft\Windows\Start Menu\Programs\DuoPulse Apps\
//! (подпапка — как делают Chrome/Edge, чтобы приложения не расползались по
//! корню «Программы»). e2e-стенды пишут в свои песочницы, а не в реальные
//! рабочий стол/«Пуск» пользователя: DUOPULSE_WEBAPPS_DESKTOP_DIR /
//! DUOPULSE_WEBAPPS_STARTMENU_DIR задают корни (паттерн
//! DUOPULSE_E2E_NO_SINGLE_INSTANCE).

use std::path::{Path, PathBuf};

use windows::core::{Interface, PCWSTR};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED,
};
use windows::Win32::UI::Shell::{
    IShellLinkW, ShellLink, FOLDERID_Desktop, KNOWN_FOLDER_FLAG, SHGetKnownFolderPath,
};

/// Папка ярлыков в «Пуске»: под неё — все приложения DuoPulse.
pub const STARTMENU_SUBDIR: &str = "DuoPulse Apps";
/// Буферы строк чтения ярлыка (тесты/диагностика).
#[cfg(test)]
const MAX_PATHBUF: usize = 260;

/// AUMID установленного приложения (duopulse-255): DuoPulse.WebApp.<id> —
/// идентификатор AppUserModelID ярлыка и окна. С ним «Пуск»/таскбар
/// показывают иконку САЙТА (IconLocation/RelaunchIconResource) и не
/// группируют все приложения под кнопкой DuoPulse — как у Chrome
/// (каждое web app — отдельная запись с своей иконкой).
pub fn app_aumid(id: &str) -> String {
    format!("DuoPulse.WebApp.{id}")
}

/// Санитизация имени для имени файла: недопустимые в NTFS/ярлыках символы
/// (<>:"/\|?* и управляющие) → «_», крайние точки/пробелы срезаем (Windows
/// их не любит в именах).
pub fn sanitize_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').trim();
    if trimmed.is_empty() {
        "Приложение".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Рабочий стол пользователя (env-переопределение — песочницы e2e).
pub fn desktop_dir() -> Result<PathBuf, String> {
    if let Some(dir) = std::env::var_os("DUOPULSE_WEBAPPS_DESKTOP_DIR") {
        let dir = PathBuf::from(&dir);
        std::fs::create_dir_all(&dir).map_err(|e| format!("каталог ярлыков {dir:?}: {e}"))?;
        return Ok(dir);
    }
    unsafe {
        // CoTaskMemPWSTR (webview2_com) — чтение до NUL + CoTaskMemFree в Drop,
        // тот же хелпер, что у WebMessage-парсера main.rs
        let pw = SHGetKnownFolderPath(&FOLDERID_Desktop, KNOWN_FOLDER_FLAG(0), None)
            .map_err(|e| format!("путь рабочего стола: {e}"))?;
        let dir = PathBuf::from(webview2_com::CoTaskMemPWSTR::from(pw).to_string());
        Ok(dir)
    }
}

/// Корень «Пуска» для приложений DuoPulse: %APPDATA%\...\Programs\DuoPulse
/// Apps (env-переопределение — песочницы e2e).
pub fn startmenu_dir() -> Result<PathBuf, String> {
    if let Some(dir) = std::env::var_os("DUOPULSE_WEBAPPS_STARTMENU_DIR") {
        let dir = PathBuf::from(&dir).join(STARTMENU_SUBDIR);
        std::fs::create_dir_all(&dir).map_err(|e| format!("каталог ярлыков {dir:?}: {e}"))?;
        return Ok(dir);
    }
    let appdata = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .ok_or_else(|| "APPDATA не задан".to_string())?;
    let dir = appdata
        .join("Microsoft")
        .join("Windows")
        .join("Start Menu")
        .join("Programs")
        .join(STARTMENU_SUBDIR);
    std::fs::create_dir_all(&dir).map_err(|e| format!("каталог ярлыков {dir:?}: {e}"))?;
    Ok(dir)
}

/// Гуард COM-инициализации потока: CoInitializeEx терпит «уже инициализирован»
/// (S_FALSE) и «другой режим» (RPC_E_CHANGED_MODE) — CoCreateInstance при
/// живом init сработает; снимаем только собственную инициализацию.
struct ComGuard {
    owned: bool,
}

impl ComGuard {
    unsafe fn new() -> Self {
        let owned = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        Self { owned }
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.owned {
            unsafe {
                CoUninitialize();
            }
        }
    }
}

/// Путь .lnk по корню и имени (файл не проверяется — для create и remove).
pub fn shortcut_path(dir: &Path, name: &str) -> PathBuf {
    dir.join(format!("{}.lnk", sanitize_name(name)))
}

/// Создать/пересоздать ярлык: цель `exe` с аргументами `args`, рабочая
/// папка — рядом с exe (родные пути приложений), иконка — `icon` (None —
/// иконка exe). Перезапись существующего .lnk без вопросов (переустановка).
/// AUMID (duopulse-255): свойство System.AppUserModel.ID на .lnk — «Пуск»
/// показывает приложение отдельной записью с иконкой сайта, ярлыки разных
/// приложений не сливаются в один «DuoPulse».
pub fn create_shortcut(
    lnk_path: &Path,
    exe: &Path,
    args: &str,
    working_dir: &Path,
    icon: Option<&Path>,
    description: &str,
    aumid: Option<&str>,
) -> Result<(), String> {
    unsafe {
        let _com = ComGuard::new();
        let link: IShellLinkW =
            CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)
                .map_err(|e| format!("IShellLinkW: {e}"))?;
        let exe_w: windows::core::HSTRING = exe.as_os_str().into();
        link.SetPath(PCWSTR(exe_w.as_ptr()))
            .map_err(|e| format!("SetPath: {e}"))?;
        let args_w = windows::core::HSTRING::from(args);
        link.SetArguments(PCWSTR(args_w.as_ptr()))
            .map_err(|e| format!("SetArguments: {e}"))?;
        let wd_w: windows::core::HSTRING = working_dir.as_os_str().into();
        link.SetWorkingDirectory(PCWSTR(wd_w.as_ptr()))
            .map_err(|e| format!("SetWorkingDirectory: {e}"))?;
        if let Some(icon) = icon {
            let icon_w: windows::core::HSTRING = icon.as_os_str().into();
            link.SetIconLocation(PCWSTR(icon_w.as_ptr()), 0)
                .map_err(|e| format!("SetIconLocation: {e}"))?;
        }
        let desc_w = windows::core::HSTRING::from(description);
        link.SetDescription(PCWSTR(desc_w.as_ptr()))
            .map_err(|e| format!("SetDescription: {e}"))?;
        if let Some(aumid) = aumid {
            set_shortcut_aumid(&link, aumid)?;
        }
        let persist: windows::Win32::System::Com::IPersistFile = link
            .cast()
            .map_err(|e| format!("IPersistFile: {e}"))?;
        let lnk_w: windows::core::HSTRING = lnk_path.as_os_str().into();
        persist
            .Save(PCWSTR(lnk_w.as_ptr()), false)
            .map_err(|e| format!("сохранение {}: {e}", lnk_path.display()))?;
        Ok(())
    }
}

/// PROPERTYKEY по каноническому имени («System.AppUserModel.ID» и пр.) —
/// констант PKEY_* в bindings windows-0.62 нет, резолв propsys надёжен
/// (Win7+). Общий хелпер ярлыка и окна приложения (duopulse-255).
pub(crate) unsafe fn property_key(
    name: &str,
) -> Result<windows::Win32::Foundation::PROPERTYKEY, String> {
    use windows::Win32::UI::Shell::PropertiesSystem::PSGetPropertyKeyFromName;
    let mut wide: Vec<u16> = name.encode_utf16().collect();
    wide.push(0);
    let mut key = windows::Win32::Foundation::PROPERTYKEY::default();
    PSGetPropertyKeyFromName(windows::core::PCWSTR(wide.as_ptr()), &mut key)
        .map_err(|e| format!("ключ {name}: {e}"))?;
    Ok(key)
}

/// VT_LPWSTR PROPVARIANT со строкой в CoTaskMem-памяти (Drop — PropVariantClear
/// — освободит сам; указывать на свой буфер нельзя). Общий хелпер ярлыка и
/// окна приложения (duopulse-255).
pub(crate) unsafe fn lpwstr_propvariant(
    text: &str,
) -> Result<windows::Win32::System::Com::StructuredStorage::PROPVARIANT, String> {
    use windows::Win32::System::Com::CoTaskMemAlloc;
    let mut wide: Vec<u16> = text.encode_utf16().collect();
    wide.push(0);
    let bytes = wide.len() * std::mem::size_of::<u16>();
    let mem = CoTaskMemAlloc(bytes);
    if mem.is_null() {
        return Err("CoTaskMemAlloc вернул NULL".into());
    }
    std::ptr::copy_nonoverlapping(wide.as_ptr(), mem as *mut u16, wide.len());
    let mut prop: windows::Win32::System::Com::StructuredStorage::PROPVARIANT =
        std::mem::zeroed();
    // PROPVARIANT_0 — union (Anonymous: ManuallyDrop<PROPVARIANT_0_0>):
    // авто-DerefMut через union-поле компилятор не применяет — выходим из
    // union явным deref; дальше это обычная структура: vt — прямая запись,
    // pwszVal — запись в поле union-ветки VT_LPWSTR (PWSTR, не ManuallyDrop)
    let inner = &mut *prop.Anonymous.Anonymous;
    inner.vt = windows::Win32::System::Variant::VT_LPWSTR;
    inner.Anonymous.pwszVal = windows::core::PWSTR(mem as *mut u16);
    Ok(prop)
}

/// System.AppUserModel.ID на объекте ярлыка (до IPersistFile::Save —
/// свойство сохраняется вместе с .lnk). IPropertyStore берётся с того же
/// IShellLinkW (shell property store), значение — VT_LPWSTR PROPVARIANT:
/// строка лежит в CoTaskMem-памяти, Drop (PropVariantClear) освободит её
/// сам — указывать PROPVARIANT на свой буфер нельзя.
unsafe fn set_shortcut_aumid(link: &IShellLinkW, aumid: &str) -> Result<(), String> {
    use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
    let store: IPropertyStore = link
        .cast()
        .map_err(|e| format!("IPropertyStore ярлыка: {e}"))?;
    let prop = lpwstr_propvariant(aumid)?;
    let key = property_key("System.AppUserModel.ID")?;
    store
        .SetValue(&key, &prop)
        .map_err(|e| format!("System.AppUserModel.ID: {e}"))?;
    let _ = store.Commit();
    Ok(())
}

/// Прочитать AUMID ярлыка (тесты/диагностика): None — свойство не задано.
#[cfg(test)]
unsafe fn read_shortcut_aumid(lnk_path: &Path) -> Result<Option<String>, String> {
    use windows::Win32::System::Com::IPersistFile;
    use windows::Win32::System::Variant::VT_LPWSTR;
    use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
    let _com = ComGuard::new();
    let link: IShellLinkW =
        CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)
            .map_err(|e| format!("IShellLinkW: {e}"))?;
    let persist: IPersistFile = link.cast().map_err(|e| format!("IPersistFile: {e}"))?;
    let lnk_w: windows::core::HSTRING = lnk_path.as_os_str().into();
    persist
        .Load(PCWSTR(lnk_w.as_ptr()), windows::Win32::System::Com::STGM(0))
        .map_err(|e| format!("чтение {}: {e}", lnk_path.display()))?;
    let store: IPropertyStore = link
        .cast()
        .map_err(|e| format!("IPropertyStore ярлыка: {e}"))?;
    let key = property_key("System.AppUserModel.ID")?;
    let Ok(value) = store.GetValue(&key) else {
        return Ok(None);
    };
    if value.Anonymous.Anonymous.vt != VT_LPWSTR {
        return Ok(None);
    }
    let ptr = value.Anonymous.Anonymous.Anonymous.pwszVal; // union-ветка VT_LPWSTR
    if ptr.is_null() {
        return Ok(None);
    }
    Ok(Some(ptr.to_string().map_err(|e| format!("AUMID: {e}"))?))
}

/// Прочитать ярлык (тесты и диагностика): цель, аргументы, иконка
/// (None — ярлык без своей иконки).
#[cfg(test)]
pub fn read_shortcut(lnk_path: &Path) -> Result<(PathBuf, String, Option<PathBuf>), String> {
    unsafe {
        let _com = ComGuard::new();
        let link: IShellLinkW =
            CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)
                .map_err(|e| format!("IShellLinkW: {e}"))?;
        let persist: windows::Win32::System::Com::IPersistFile = link
            .cast()
            .map_err(|e| format!("IPersistFile: {e}"))?;
        let lnk_w: windows::core::HSTRING = lnk_path.as_os_str().into();
        persist
            .Load(PCWSTR(lnk_w.as_ptr()), windows::Win32::System::Com::STGM(0))
            .map_err(|e| format!("чтение {}: {e}", lnk_path.display()))?;
        let mut fd = windows::Win32::Storage::FileSystem::WIN32_FIND_DATAW::default();
        let mut path_buf = [0u16; MAX_PATHBUF];
        link.GetPath(&mut path_buf, &mut fd, 0)
            .map_err(|e| format!("GetPath: {e}"))?;
        let target = pcstr_to_string(&path_buf);
        let mut args_buf = [0u16; MAX_PATHBUF];
        link.GetArguments(&mut args_buf)
            .map_err(|e| format!("GetArguments: {e}"))?;
        let args = pcstr_to_string(&args_buf);
        let mut icon_buf = [0u16; MAX_PATHBUF];
        let mut icon_index = 0i32;
        let icon = link
            .GetIconLocation(&mut icon_buf, &mut icon_index)
            .ok()
            .and_then(|_| {
                let s = pcstr_to_string(&icon_buf);
                (!s.is_empty()).then(|| PathBuf::from(&s))
            });
        Ok((PathBuf::from(&target), args, icon))
    }
}

/// NUL-терминированный буфер → String (юникод, кириллица имён живая).
#[cfg(test)]
fn pcstr_to_string(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

/// Создать ярлыки установки: рабочий стол и/или «Пуск». Отдаёт фактические
/// пути созданных .lnk (UI-панель покажет, куда встало). AUMID (duopulse-255)
/// — на оба корня: записи «Пуска» группируются по приложениям с их иконками.
pub fn create_install_shortcuts(
    name: &str,
    exe: &Path,
    args: &str,
    icon: Option<&Path>,
    description: &str,
    aumid: Option<&str>,
    desktop: bool,
    startmenu: bool,
) -> Result<Vec<PathBuf>, String> {
    let mut created = Vec::new();
    let working_dir = exe
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    if desktop {
        let path = shortcut_path(&desktop_dir()?, name);
        create_shortcut(&path, exe, args, &working_dir, icon, description, aumid)?;
        created.push(path);
    }
    if startmenu {
        let path = shortcut_path(&startmenu_dir()?, name);
        create_shortcut(&path, exe, args, &working_dir, icon, description, aumid)?;
        created.push(path);
    }
    Ok(created)
}

/// Удалить ярлыки приложения по имени (оба корня; отсутствующие — не
/// ошибка: юзер мог удалить ярлык руками, приложение всё равно сносим).
pub fn remove_install_shortcuts(name: &str) {
    for dir in [desktop_dir(), startmenu_dir()] {
        if let Ok(dir) = dir {
            let _ = std::fs::remove_file(shortcut_path(&dir, name));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Песочница %TEMP% с env-переопределением корней (как e2e-стенды).
    struct Sandbox {
        desktop: PathBuf,
        startmenu: PathBuf,
        _guard: EnvGuard,
    }

    struct EnvGuard {
        vars: [(&'static str, Option<std::ffi::OsString>); 2],
    }

    impl Drop for EnvGuard {
        fn drop(&mut self) {
            for (key, was) in &self.vars {
                match was {
                    Some(v) => std::env::set_var(key, v),
                    None => std::env::remove_var(key),
                }
            }
        }
    }

    /// Песочница без env (явные пути в тестах create/read): env-переменные
    /// процесса глобальны — параллельные тесты с их перезаписью гоняются.
    fn temp_dir(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("duopulse-webapps-test-{tag}"));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    /// Песочница с env-переопределением корней (как e2e-стенды) — только
    /// одному тесту: env один на процесс, параллельные тесты конфликтуют.
    fn sandbox(tag: &str) -> Sandbox {
        let desktop = temp_dir(tag).join("desktop");
        let startmenu = std::env::temp_dir()
            .join(format!("duopulse-webapps-test-{tag}-startmenu"))
            .join("startmenu");
        let _ = std::fs::remove_dir_all(
            std::env::temp_dir().join(format!("duopulse-webapps-test-{tag}-startmenu")),
        );
        std::fs::create_dir_all(&desktop).unwrap();
        std::fs::create_dir_all(&startmenu).unwrap();
        let guard = EnvGuard {
            vars: [
                (
                    "DUOPULSE_WEBAPPS_DESKTOP_DIR",
                    std::env::var_os("DUOPULSE_WEBAPPS_DESKTOP_DIR"),
                ),
                (
                    "DUOPULSE_WEBAPPS_STARTMENU_DIR",
                    std::env::var_os("DUOPULSE_WEBAPPS_STARTMENU_DIR"),
                ),
            ],
        };
        std::env::set_var("DUOPULSE_WEBAPPS_DESKTOP_DIR", &desktop);
        std::env::set_var("DUOPULSE_WEBAPPS_STARTMENU_DIR", &startmenu);
        Sandbox {
            desktop,
            startmenu,
            _guard: guard,
        }
    }

    #[test]
    fn sanitize_names() {
        assert_eq!(sanitize_name("Мой сайт"), "Мой сайт");
        assert_eq!(sanitize_name("a<b>:\"c?*d"), "a_b___c__d");
        assert_eq!(sanitize_name("  ..  "), "Приложение", "пустое после чистки");
        assert_eq!(sanitize_name("Конец."), "Конец");
    }

    #[test]
    fn app_aumid_is_stable_and_unique_per_id() {
        assert_eq!(app_aumid("abc123"), "DuoPulse.WebApp.abc123");
        assert_ne!(app_aumid("abc123"), app_aumid("def456"));
        assert!(app_aumid("").starts_with("DuoPulse.WebApp."));
    }

    #[test]
    fn shortcut_create_read_roundtrip() {
        // без env: явные пути, гонок с параллельными тестами нет
        let sb = temp_dir("roundtrip");
        let exe = sb.join("duopulse.exe"); // цель может не существовать:
        // ярлык хранит путь, старт даёт деградацию этапа 2
        let icon = sb.join("app.ico");
        std::fs::write(&icon, [0u8; 8]).unwrap();
        let lnk = shortcut_path(&sb, "Айла — тест");
        create_shortcut(
            &lnk,
            &exe,
            "--duopulse-app=0123456789abcdef",
            &sb,
            Some(&icon),
            "DuoPulse приложение",
            Some(&app_aumid("0123456789abcdef")),
        )
        .unwrap();
        assert!(lnk.is_file(), "ярлык создан");
        let (target, args, read_icon) = read_shortcut(&lnk).unwrap();
        assert_eq!(target, exe, "цель — exe браузера");
        assert_eq!(args, "--duopulse-app=0123456789abcdef");
        assert_eq!(read_icon.as_deref(), Some(icon.as_path()));
        // AUMID (duopulse-255): «Пуск» показывает приложение отдельно от exe
        assert_eq!(
            unsafe { read_shortcut_aumid(&lnk).unwrap() }.as_deref(),
            Some("DuoPulse.WebApp.0123456789abcdef"),
            "System.AppUserModel.ID сохранён в .lnk"
        );
        // перезапись — переустановка того же приложения; БЕЗ иконки и БЕЗ
        // AUMID свойства — старые значения ярлыка снимаются
        create_shortcut(&lnk, &exe, "--duopulse-app=0123456789abcdef", &sb, None, "", None).unwrap();
        let (_, _, read_icon) = read_shortcut(&lnk).unwrap();
        assert_eq!(read_icon, None, "переустановка без иконки сняла IconLocation");
        assert_eq!(
            unsafe { read_shortcut_aumid(&lnk).unwrap() },
            None,
            "переустановка без AUMID сняла свойство"
        );
    }

    #[test]
    fn install_shortcuts_both_roots_and_remove() {
        let sb = sandbox("both-roots");
        let exe = sb.desktop.join("duopulse.exe");
        let created = create_install_shortcuts(
            "Сайт/пример",
            &exe,
            "--duopulse-app=aa",
            None,
            "d",
            Some(&app_aumid("aa")),
            true,
            true,
        )
        .unwrap();
        assert_eq!(created.len(), 2);
        assert!(created[0].is_file(), "рабочий стол: {created:?}");
        // «Пуск» — подпапка DuoPulse Apps
        assert!(
            created[1].starts_with(sb.startmenu.join(STARTMENU_SUBDIR)),
            "пуск: {created:?}"
        );
        assert!(created[1].is_file());
        // только рабочий стол
        let created = create_install_shortcuts("Только стол", &exe, "--duopulse-app=bb", None, "", None, true, false)
            .unwrap();
        assert_eq!(created.len(), 1);
        assert!(created[0].starts_with(&sb.desktop));
        // снос: оба корня чисто, повторный снос — не ошибка
        remove_install_shortcuts("Сайт/пример");
        assert!(!sb.desktop.join("Сайт_пример.lnk").is_file());
        assert!(!sb
            .startmenu
            .join(STARTMENU_SUBDIR)
            .join("Сайт_пример.lnk")
            .is_file());
        remove_install_shortcuts("Сайт/пример");
    }
}

//! Приём изображений из системы (карточка duopulse-286, мобильная ветка):
//! intent-filter ACTION_VIEW/SEND image/* (AndroidManifest, из fileAssociations
//! tauri.android.conf.json) — DuoPulse появляется в «Открыть с помощью» у
//! галерей и файловых менеджеров (дефолт Андроид не меняет — «всегда»
//! выбирает сам пользователь). Kotlin-хелпер gen/android (MobileImageHelper)
//! копирует контентный URI в cache/image/<id>-<имя> и держит pending-строку
//! (паттерн MobileVideoHelper, duopulse-179; grant-грабля — duopulse-141).
//! Команда mobile_image_take — забрать pending ({path, name} | null)
//! однократно.
//!
//! Сам просмотр — web-оверлей (mobile_web_open): страницу-просмотрщик и байты
//! отдаёт intercept хелпера на псевдохосте duopulseimage.localhost (адрес
//! строит фронтенд src/mobile/image.ts), жесты зума/прокрутки — Chromium.
//! Разбор pending-строки — чистая функция, компилируется и тестируется на
//! хосте (как Range-логика mobile_video); JNI — только Android.

use serde::Serialize;

/// Ответ mobile_image_take: путь к копии в cache и исходное имя файла.
#[derive(Debug, PartialEq, Serialize)]
pub struct ImagePending {
    pub path: String,
    pub name: String,
}

/// pending-строка Kotlin-хелпера (MobileImageHelper.take()) → ответ команды:
/// «» — файлов нет (None); «busy» — копирование идёт (duopulse-124), «noperm»
/// — контентный URI без grant (duopulse-141), «error: …» — прочая ошибка
/// хелпера; иначе «path\tимя». Ошибки — строками с маркерами busy:/noperm:,
/// их распознают общие с PDF предикаты фронтенда (pdf.ts).
pub fn parse_pending(s: &str) -> Result<Option<ImagePending>, String> {
    if s.is_empty() {
        return Ok(None);
    }
    if s == "busy" {
        return Err("busy: копирование изображения ещё идёт".into());
    }
    if s == "noperm" {
        return Err("noperm: нет доступа к файлу (проводник не выдал разрешение)".into());
    }
    if let Some(err) = s.strip_prefix("error:") {
        return Err(format!("копирование изображения:{}", err.trim_start()));
    }
    match s.split_once('\t') {
        Some((path, name)) => {
            if path.is_empty() || name.is_empty() {
                return Err(format!("pending с пустым путём или именем: {s}"));
            }
            Ok(Some(ImagePending {
                path: path.into(),
                name: name.into(),
            }))
        }
        None => Err(format!("pending без имени: {s}")),
    }
}

/// mobile_image_take: pending-файл из Kotlin-хелпера («path\tимя»), null —
/// файлов нет. Маркеры — как у PDF/видео (parse_pending).
#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn mobile_image_take() -> Result<Option<ImagePending>, String> {
    jni_impl::take_pending()
}

#[cfg(target_os = "android")]
mod jni_impl {
    use crate::mobile_jni::{app_class, with_jni};

    use super::{parse_pending, ImagePending};

    /// pending-строка из MobileImageHelper.take() — пустая либо маркер либо
    /// «path\tимя»; разбор — parse_pending (тесты на хосте).
    pub fn take_pending() -> Result<Option<ImagePending>, String> {
        with_jni(|env, context| {
            let helper = app_class(env, context, "dev.duopulse.mobile.MobileImageHelper")?;
            let r = env
                .call_static_method(&helper, "take", "()Ljava/lang/String;", &[])
                .map_err(|e| format!("helper: {e}"))?
                .l()
                .map_err(|e| format!("helper: {e}"))?;
            let js = jni::objects::JString::from(r);
            let s = env
                .get_string(&js)
                .map(|s| s.to_string_lossy().into_owned())
                .map_err(|e| format!("helper str: {e}"))?;
            parse_pending(&s)
        })
    }
}

/// iOS-таргет: мобильная ветка проекта — Android; сигнатура для симметрии
/// с mobile_pdf/mobile_video (команда регистрируется, всегда пусто).
#[cfg(all(not(target_os = "android"), target_os = "ios"))]
mod jni_impl {
    use super::ImagePending;

    pub fn take_pending() -> Result<Option<ImagePending>, String> {
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::{parse_pending, ImagePending};

    #[test]
    fn pending_markers() {
        assert_eq!(parse_pending(""), Ok(None));
        assert!(parse_pending("busy").unwrap_err().starts_with("busy:"));
        assert!(parse_pending("noperm").unwrap_err().starts_with("noperm:"));
        let err = parse_pending("error: поток недоступен").unwrap_err();
        assert!(err.contains("поток недоступен"), "{err}");
        // мусор без таба и пустые поля — ошибка, не «файл открылся пустым»
        assert!(parse_pending("просто строка").is_err());
        assert!(parse_pending("\tимя.png").is_err());
        assert!(parse_pending("/data/cache/image/abc.png\t").is_err());
    }

    #[test]
    fn pending_path_and_name() {
        // кириллица/пробелы в имени — как есть, без перекодировок
        assert_eq!(
            parse_pending("/data/user/0/dev.duopulse.mobile/cache/image/0123456789abcdef-фото кота.JPG\tфото кота.JPG"),
            Ok(Some(ImagePending {
                path: "/data/user/0/dev.duopulse.mobile/cache/image/0123456789abcdef-фото кота.JPG".into(),
                name: "фото кота.JPG".into(),
            }))
        );
    }

    /// Список расширений один в трёх местах: fileAssociations tauri.android.conf.json
    /// (intent-filter в манифесте — «должно остаться живых интентов»), сам
    /// сгенерированный блок манифеста и SHELL_IMAGE_EXTENSIONS десктопа
    /// (src/main.rs). Расхождение = Android предлагает DuoPulse для того, что
    /// хелпер/десктоп не считают картинкой, или наоборот.
    #[test]
    fn image_extensions_consistent_across_configs() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let conf: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(root.join("tauri.android.conf.json")).unwrap(),
        )
        .unwrap();
        let assoc = conf["bundle"]["fileAssociations"]
            .as_array()
            .expect("fileAssociations");
        let image = assoc
            .iter()
            .filter(|a| a["mimeType"].as_str() == Some("image/*"))
            .collect::<Vec<_>>();
        assert_eq!(image.len(), 1, "ассоциация image/* — ровно одна");
        assert_eq!(image[0]["role"].as_str(), Some("Viewer"));
        let android: std::collections::BTreeSet<String> = image[0]["ext"]
            .as_array()
            .expect("ext")
            .iter()
            .map(|e| e.as_str().unwrap().to_ascii_lowercase())
            .collect();

        // манифест: сгенерированный блок tauri-CLI (gen/android… AUTO-GENERATED)
        let manifest = std::fs::read_to_string(
            root.join("gen/android/app/src/main/AndroidManifest.xml"),
        )
        .unwrap();
        let block = manifest
            .split("tauri-file-associations. AUTO-GENERATED. DO NOT REMOVE.")
            .nth(1)
            .expect("блок file-associations в манифесте");
        assert!(
            block.contains("android:mimeType=\"image/*\""),
            "в манифесте нет intent-filter image/* — пересобрать tauri android"
        );
        for ext in &android {
            // в XML манифеста backslash экранирован: «.*\.jpg» записан как «.*\\.jpg»
            let pattern = format!("android:pathPattern=\".*\\\\.{}\"", ext);
            assert!(block.contains(&pattern), "в манифесте нет {pattern}");
        }
        // http(s)-ссылки фильтр не перехватывает: схемы у фильтра нет
        assert!(!block.contains("android:scheme=\"http"));

        // десктоп: тот же список расширений argv/«Открыть с помощью»
        let main_rs = std::fs::read_to_string(root.join("src/main.rs")).unwrap();
        let after = main_rs
            .split("const SHELL_IMAGE_EXTENSIONS")
            .nth(1)
            .expect("SHELL_IMAGE_EXTENSIONS в main.rs");
        let list = after.split(';').next().unwrap();
        let desktop: std::collections::BTreeSet<String> = list
            .split('"')
            .skip(1)
            .step_by(2)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_ascii_lowercase())
            .collect();
        assert_eq!(android, desktop, "android.conf ≠ main.rs");
    }
}

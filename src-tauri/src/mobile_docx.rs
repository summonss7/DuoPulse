//! Приём документов Word из системы (этап 1 duopulse-264, мобильная ветка):
//! intent-filter ACTION_VIEW application/vnd.openxmlformats-officedocument.
//! wordprocessingml.document (генерит tauri-CLI из fileAssociations — не
//! должно остаться мёртвых интентов) — DuoPulse появляется в «Открыть с
//! помощью» у файловых менеджеров. Kotlin-хелпер gen/android (MobileDocxHelper,
//! паттерн MobilePdfHelper) копирует контентный URI в
//! cache/docx/<ts>-<имя>.docx и держит pending-строку. Команды:
//!   mobile_docx_take  — забрать pending ({path, name} | null), однократно;
//!   mobile_docx_chunk — кусок файла base64 (фронтенд собирает байты для
//!     docx-preview в оверлее-просмотрщике src/mobile/docs.ts).
//! Путь для chunk валидируется (is_docx_cache_path) — команда читает только
//! файлы, положенные хелпером, а не произвольные пути системы. Валидатор —
//! чистая функция, компилируется и тестируется на хосте (как mobile_pdf).

use serde::Serialize;

/// Разрешённый путь mobile_docx_chunk: файл *.docx непосредственно в папке
/// «docx» внутри «cache» (кладёт туда MobileDocxHelper). Отсекает
/// произвольное чтение файлов системы.
pub fn is_docx_cache_path(path: &str) -> bool {
    // Путь только с ведущим «/» (абсолютный на Android): Path::is_absolute
    // на Windows-хосте (тесты) для «/data/…» ложно — нет буквы диска.
    if !path.starts_with('/') {
        return false;
    }
    let p = std::path::Path::new(path);
    let file_docx = p
        .file_name()
        .is_some_and(|f| f.to_string_lossy().to_lowercase().ends_with(".docx"));
    let in_docx_dir = p.parent().is_some_and(|d| d.file_name().is_some_and(|n| n == "docx"));
    let in_cache = p
        .parent()
        .and_then(|d| d.parent())
        .and_then(|d| d.file_name())
        .is_some_and(|n| n == "cache");
    file_docx && in_docx_dir && in_cache
}

/// Ответ mobile_docx_take: путь к копии в cache и исходное имя файла.
#[derive(Serialize)]
pub struct DocxPending {
    pub path: String,
    pub name: String,
}

/// Сохранение (этап 2 duopulse-265): результат mobile_docx_save — «saved»
/// либо ошибка; noperm фронтенд трактует «деградация в Сохранить как…».
#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn mobile_docx_save(data: String) -> Result<String, String> {
    jni_impl::save(data)
}

/// «Сохранить как…»: SAF CreateDocument с байтами на борту; итог —
/// mobile_docx_take_save_result (полл фронтенда после «started»).
#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn mobile_docx_pick_save(data: String) -> Result<String, String> {
    jni_impl::pick_save(data)
}


/// Итог SAF-сохранения (однократно): «saved\t<имя>» | «cancel» |
/// «error: …» | «» — пикер ещё открыт.
#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn mobile_docx_take_save_result() -> Result<String, String> {
    jni_impl::take_save_result()
}

/// mobile_docx_take: pending-файл из Kotlin-хелпера («path\tимя»), null —
/// файлов нет. Ошибки копирования хелпер возвращает строкой «error: …» —
/// прокидываются как Err (UI показывает в строке статуса).
#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn mobile_docx_take() -> Result<Option<DocxPending>, String> {
    jni_impl::take_pending()
}

/// mobile_docx_chunk (path, offset): кусок файла из cache/docx (см.
/// is_docx_cache_path), base64-строкой — фронтенд собирает документ для
/// docx-preview последовательными вызовами до next == total.
#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn mobile_docx_chunk(path: String, offset: u64) -> Result<crate::docs::DocsChunkResult, String> {
    if !is_docx_cache_path(&path) {
        return Err(format!("путь вне cache/docx: {path}"));
    }
    crate::docs::read_chunk(&path, offset).map(|(data, next, total)| crate::docs::DocsChunkResult {
        data,
        next,
        total,
    })
}

#[cfg(target_os = "android")]
mod jni_impl {
    use crate::mobile_jni::{app_class, with_jni};

    use super::DocxPending;

    /// pending-строка из MobileDocxHelper.take(): "" — пусто, "busy" —
    /// копирование идёт (duopulse-124), "noperm" — URI без grant
    /// (duopulse-141), "error: …" — прочая ошибка; иначе «path\tимя».
    pub fn take_pending() -> Result<Option<DocxPending>, String> {
        with_jni(|env, context| {
            let helper = app_class(env, context, "dev.duopulse.mobile.MobileDocxHelper")?;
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
            if s.is_empty() {
                return Ok(None);
            }
            if s == "busy" {
                return Err("busy: копирование документа ещё идёт".into());
            }
            if s == "noperm" {
                return Err("noperm: нет доступа к файлу (проводник не выдал разрешение)".into());
            }
            if let Some(err) = s.strip_prefix("error:") {
                return Err(format!("копирование документа:{}", err.trim_start()));
            }
            match s.split_once('\t') {
                Some((path, name)) => Ok(Some(DocxPending {
                    path: path.into(),
                    name: name.into(),
                })),
                None => Err(format!("pending без имени: {s}")),
            }
        })
    }

    /// mobile_docx_save: байты (base64 одним куском — правленый документ
    /// небольшой) → MobileDocxHelper.save; ответ хелпера прокидываем.
    pub fn save(data: String) -> Result<String, String> {
        let bytes = crate::docs::decode_base64(&data)?;
        with_jni(|env, context| {
            let helper =
                app_class(env, context, "dev.duopulse.mobile.MobileDocxHelper")?;
            let arr = env
                .new_byte_array(bytes.len() as i32)
                .map_err(|e| format!("byte array: {e}"))?;
            if !bytes.is_empty() {
                env.set_byte_array_region(&arr, 0, unsafe {
                    std::slice::from_raw_parts(bytes.as_ptr() as *const i8, bytes.len())
                })
                .map_err(|e| format!("byte array: {e}"))?;
            }
            let r = env
                .call_static_method(
                    &helper,
                    "save",
                    "(Landroid/content/Context;[B)Ljava/lang/String;",
                    &[context.into(), (&arr).into()],
                )
                .map_err(|e| format!("helper: {e}"))?
                .l()
                .map_err(|e| format!("helper: {e}"))?;
            let s = env
                .get_string(&jni::objects::JString::from(r))
                .map(|s| s.to_string_lossy().into_owned())
                .map_err(|e| format!("helper str: {e}"))?;
            Ok(s)
        })
    }

    /// mobile_docx_pick_save: SAF «Сохранить как…» — байты на борту,
    /// активность хелпер берёт сам (MainActivity.current).
    pub fn pick_save(data: String) -> Result<String, String> {
        let bytes = crate::docs::decode_base64(&data)?;
        with_jni(|env, context| {
            let helper =
                app_class(env, context, "dev.duopulse.mobile.MobileDocxHelper")?;
            let arr = env
                .new_byte_array(bytes.len() as i32)
                .map_err(|e| format!("byte array: {e}"))?;
            if !bytes.is_empty() {
                env.set_byte_array_region(&arr, 0, unsafe {
                    std::slice::from_raw_parts(bytes.as_ptr() as *const i8, bytes.len())
                })
                .map_err(|e| format!("byte array: {e}"))?;
            }
            let r = env
                .call_static_method(
                    &helper,
                    "pickSave",
                    "([B)Ljava/lang/String;",
                    &[(&arr).into()],
                )
                .map_err(|e| format!("helper: {e}"))?
                .l()
                .map_err(|e| format!("helper: {e}"))?;
            let s = env
                .get_string(&jni::objects::JString::from(r))
                .map(|s| s.to_string_lossy().into_owned())
                .map_err(|e| format!("helper str: {e}"))?;
            Ok(s)
        })
    }

    /// mobile_docx_take_save_result: итог SAF (однократно).
    pub fn take_save_result() -> Result<String, String> {
        with_jni(|env, context| {
            let helper =
                app_class(env, context, "dev.duopulse.mobile.MobileDocxHelper")?;
            let r = env
                .call_static_method(
                    &helper,
                    "takeSaveResult",
                    "()Ljava/lang/String;",
                    &[],
                )
                .map_err(|e| format!("helper: {e}"))?
                .l()
                .map_err(|e| format!("helper: {e}"))?;
            let s = env
                .get_string(&jni::objects::JString::from(r))
                .map(|s| s.to_string_lossy().into_owned())
                .map_err(|e| format!("helper str: {e}"))?;
            Ok(s)
        })
    }
}

/// iOS-таргет: мобильная ветка проекта — Android; сигнатура для симметрии
/// с mobile_pdf (команда регистрируется, всегда пусто).
#[cfg(all(not(target_os = "android"), target_os = "ios"))]
mod jni_impl {
    use super::DocxPending;

    pub fn take_pending() -> Result<Option<DocxPending>, String> {
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_docx_paths_allowed() {
        assert!(is_docx_cache_path(
            "/data/user/0/dev.duopulse.spike/cache/docx/1770000000-заява.docx"
        ));
        assert!(is_docx_cache_path(
            "/storage/emulated/0/Android/data/dev.duopulse.spike/cache/docx/a b.DOCX"
        ));
    }

    #[test]
    fn foreign_paths_rejected() {
        // произвольные файлы, чужие каталоги (в т.ч. cache/pdf), относительные
        assert!(!is_docx_cache_path(
            "/data/user/0/dev.duopulse.spike/cache/doc.docx"
        ));
        assert!(!is_docx_cache_path(
            "/data/user/0/dev.duopulse.spike/cache/pdf/1770-doc.pdf"
        ));
        assert!(!is_docx_cache_path("/sdcard/Download/secret.docx"));
        assert!(!is_docx_cache_path("cache/docx/rel.docx"));
        assert!(!is_docx_cache_path(
            "/data/user/0/dev.duopulse.spike/cache/docx/../secret.docx"
        ));
        assert!(!is_docx_cache_path(""));
    }
}

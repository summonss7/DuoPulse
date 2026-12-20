//! DuoPulse — нативный web-оверлей мобильной ветки (duopulse-126). Прежде
//! поиск и все адреса без YouTube-видео уходили в системный браузер
//! (mobile_open.rs → Intent ACTION_VIEW): страницы с X-Frame-Options в iframe
//! UI не встраиваются. Теперь поиск и обычные сайты открываются в приложении —
//! Kotlin-хелпер gen/android (MobileWebHelper) рисует WebView поверх UI Tauri
//! с мини-тулбаром (назад / адрес / «▶ duo» на YouTube-видео / закрыть);
//! YouTube-видео по-прежнему — встроенный /embed-плеер (фронтенд).
//!
//! Команда — только мобильным таргетам (регистрирует mobile_run): у
//! desktop-либы её быть не должно — #[tauri::command] в дереве либы
//! коренит muda с импортом comctl32 v6 (подробности в шапке mobile_open.rs).
//! Валидатор схемы — переиспользуем из mobile_open (чистая функция, тесты там).

#[cfg(any(target_os = "android", target_os = "ios"))]
use crate::mobile_open::is_openable_url;

/// mobile.web_open: открыть http/https-адрес в нативном web-оверлее.
/// incognito (duopulse-211) — оверлей на изолированном профиле WebView:
/// прежде режим выкидывал все запросы в системный браузер (жалоба).
/// Возврат — "opened"; отказы хелпера ("error: …") прокидываются как Err.
#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn mobile_web_open(url: String, incognito: Option<bool>) -> Result<String, String> {
    if !is_openable_url(&url) {
        return Err(format!("схема не разрешена: {url}"));
    }
    jni_impl::call("open", &url, if incognito.unwrap_or(false) { "1" } else { "" })
}

/// mobile.web_close: закрыть оверлей со всеми вкладками и освободить WebView
/// (UI зовёт «Закрыть все» и входом в инкогнито; «домой» с duopulse-290
/// оверлей только прячет — страницы живут).
#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn mobile_web_close() -> Result<String, String> {
    jni_impl::call("close", "", "")
}

/// mobile.web_header_ping: состав ряда 1 шапки старта изменился, пока
/// web-оверлей открыт (duopulse-212 — вкладки/видео/VPN): UI-webview шлёт
/// пинг при фактическом изменении (мутации бейджа/щита в DOM, смена
/// videoOpen), Kotlin переопросит __duopulseHeaderState без смены адреса
/// оверлея. Спрятанный оверлей пинг игнорирует — пустых переопросов
/// (evaluateJavascript) нет, батарея не жжётся.
#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn mobile_web_header_ping() -> Result<String, String> {
    jni_impl::call("headerPing", "", "")
}

/// mobile.web_tabs: список web-вкладок оверлея JSON-массивом
/// [{"id","title","url"}] (duopulse-290 — страницы оверлея стали вкладками:
/// Kotlin держит WebView каждой, лист вкладок старта показывает и видео, и
/// страницы). Кэш Kotlin-стороны: геттеры WebView — только UI-нить. Стартовый
/// экран зовёт при загрузке UI-webview — вкладки переживают его перезагрузку.
#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn mobile_web_tabs() -> Result<String, String> {
    jni_impl::call("listTabs", "", "")
}

/// mobile.web_select: сделать web-вкладку активной и показать оверлей (строка
/// листа вкладок старта). id — строковый: поверхность JNI у всех команд
/// оверлея одна — (Context, String, String) → String.
#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn mobile_web_select(id: String) -> Result<String, String> {
    if id.trim().is_empty() {
        return Err("пустой id вкладки".into());
    }
    jni_impl::call("selectTab", &id, "")
}

/// mobile.web_close_tab: закрыть web-вкладку по id (крестик листа старта):
/// активная уступает соседу, последняя — оверлей разбирается целиком.
#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn mobile_web_close_tab(id: String) -> Result<String, String> {
    if id.trim().is_empty() {
        return Err("пустой id вкладки".into());
    }
    jni_impl::call("closeTabById", &id, "")
}

/// mobile.web_session_clear: стереть сессию web-вкладок (duopulse-292) —
/// «Закрыть все» листа старта: страницы закрыты пользователем, после
/// перезапуска приложения они не восстанавливаются. Вход/выход инкогнито
/// команду не зовёт (setIncognito шлёт только mobile_web_close) — сессия
/// обычного режима переживает приватный заход.
#[cfg(any(target_os = "android", target_os = "ios"))]
#[tauri::command]
pub fn mobile_web_session_clear() -> Result<String, String> {
    jni_impl::call("clearSession", "", "")
}

#[cfg(target_os = "android")]
mod jni_impl {
    use crate::mobile_jni::{app_class, jstr, with_jni};

    /// Вызов статического метода MobileWebHelper (Context, String, String)
    /// → String — поверхность как у MobileOpenHelper: open/close (режим
    /// инкогнито — вторая строка, duopulse-211), исключения гасятся в
    /// Kotlin и возвращаются строкой.
    pub fn call(method: &str, url: &str, mode: &str) -> Result<String, String> {
        with_jni(|env, context| {
            let helper = app_class(env, context, "dev.duopulse.mobile.MobileWebHelper")?;
            let jurl = jstr(env, url)?;
            let jmode = jstr(env, mode)?;
            let r = env
                .call_static_method(
                    &helper,
                    method,
                    "(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",
                    &[context.into(), (&jurl).into(), (&jmode).into()],
                )
                .map_err(|e| format!("helper: {e}"))?
                .l()
                .map_err(|e| format!("helper: {e}"))?;
            let js = jni::objects::JString::from(r);
            env.get_string(&js)
                .map(|s| s.to_string_lossy().into_owned())
                .map_err(|e| format!("helper str: {e}"))
        })
    }
}

/// iOS-таргет: оверлей не поддержан (Android-ветка единственная мобильная);
/// держим сигнатуру, чтобы команда компилировалась.
#[cfg(all(not(target_os = "android"), target_os = "ios"))]
mod jni_impl {
    pub fn call(method: &str, _url: &str, _mode: &str) -> Result<String, String> {
        Err(format!("web-оверлей поддержан только на Android ({method})"))
    }
}

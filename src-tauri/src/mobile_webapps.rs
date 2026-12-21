//! Установка сайтов как приложения — мобильная ветка, этап 3/3 цепочки
//! duopulse-243 (карточка duopulse-250): «📦 Установить приложение» в
//! «⋮»-меню web-оверлея → ярлык на главном экране Android → сайт в
//! standalone-режиме без шапки браузера (extra duopulse_webapp_url в
//! explicit-intent ярлыка, пиннинг/список/deep-link — Kotlin
//! MobileWebappsHelper; модуль здесь — только сеть).
//!
//! Что делает Rust: качает иконку ярлыка для ShortcutInfo (кандидаты меты
//! пейлоада — иконки манифеста/apple-touch → корневые фолбэки; всё падало
//! — конвейер фавиконов favicon.rs, тот же, что у history.favicon
//! duopulse-235). Сеть — процесса Core: SOCKS5-роутер VPN, если поднят
//! (duopulse-170), Kotlin-фетч пошёл бы мимо тоннеля; TLS-профиль ureq —
//! как у фавиконов (живые сайты иконку отдают, бот-блок тут не при чём).
//! Ответ — data-URL (`data:image/…;base64,…`), Kotlin декодирует в
//! Bitmap; пустая строка — иконки нет (Kotlin нарисует букву-бейдж, как
//! у закладок duopulse-235).
//!
//! Пейлоад меты (имя из манифеста, списки иконок) — assets/duopulse/
//! webapp-meta.js, зеркало content/webapp.ts этапа 1 (мобильный оверлей —
//! отдельный WebView без десктопного контент-бандла, паттерн
//! google-video.js duopulse-236). Модуль не несёт tauri::command (грабля
//! lib-duopulse: команда в либе коренит muda/comctl32, см. mobile_web.rs)
//! — только JNI-экспорт, и только Android.

#[cfg(target_os = "android")]
mod jni {
    use jni::objects::{JClass, JString};
    use jni::sys::jstring;
    use jni::JNIEnv;

    use crate::favicon::base64;

    /// Лимит тела иконки — как webapps::fetch_icon_bytes и ICON_LIMIT
    /// favicon.rs (256 КИБ достаточно всем реальным сайтам, мусор не тянем).
    const ICON_LIMIT: usize = 256 * 1024;

    /// java.lang.String → Option<String> (пустая — «значения нет»).
    fn opt_str(env: &mut JNIEnv, s: JString) -> Option<String> {
        let raw = env.get_string(&s).ok()?.to_string_lossy().into_owned();
        (!raw.is_empty()).then_some(raw)
    }

    /// String → jstring (null при недоступной JVM — Kotlin читает как «нет»).
    fn to_jstring(env: &mut JNIEnv, s: &str) -> jstring {
        match env.new_string(s) {
            Ok(js) => js.as_raw(),
            Err(_) => jni::objects::JObject::null().as_raw() as jstring,
        }
    }

    /// Иконка ярлыка: data-URL или пустая строка. Кандидаты — JSON-массив
    /// адресов (мета пейлоада: манифест/apple-touch → /favicon.ico →
    /// /apple-touch-icon.png); первый удачный побеждает. Все пали —
    /// конвейер фавиконов по адресу страницы (кэш стора не трогаем: ярлык
    /// ставится редко, гонять кэш закладок ради него незачем). Вызов — из
    /// фоновой нити Kotlin (сеть до ~10 с по лимитам агентов).
    #[unsafe(no_mangle)]
    pub extern "C" fn Java_dev_duopulse_mobile_MobileWebappsNative_icon(
        mut env: JNIEnv,
        _class: JClass,
        url: JString,
        candidates: JString,
    ) -> jstring {
        let url = opt_str(&mut env, url).unwrap_or_default();
        let candidates = opt_str(&mut env, candidates).unwrap_or_default();
        let answer = std::panic::catch_unwind(|| {
            icon_data_url(&url, &candidates)
        })
        .unwrap_or_default();
        to_jstring(&mut env, &answer)
    }

    /// Кандидаты по порядку → конвейер фавиконов → пустая строка.
    fn icon_data_url(page_url: &str, candidates_json: &str) -> String {
        let socks_port = crate::vpn::router::socks_port();
        let parsed: Vec<String> = serde_json::from_str(candidates_json).unwrap_or_default();
        for candidate in parsed.iter().take(8) {
            if let Some(bytes) = download_icon(candidate, socks_port) {
                if let Some(mime) = image_mime(&bytes) {
                    return format!("data:{mime};base64,{}", base64(&bytes));
                }
            }
        }
        // фолбэк — конвейер фавиконов duopulse-235 (link rel~=icon страницы
        // по убыванию размера + корневые фолбэки; ответ уже data-URL)
        crate::favicon::fetch_icon(page_url, socks_port)
            .icon
            .map(|i| i.data)
            .unwrap_or_default()
    }

    /// Скачать картинку по прямому адресу (зеркало webapps::fetch_icon_bytes
    /// десктопа: агент/лимиты/бот-блок-фильтр те же; без ICO-контейнера —
    /// BitmapFactory читает сырые байты). SVG пропускаем: BitmapFactory
    /// вектор не декодирует, ярлыку нужен растр.
    fn download_icon(icon_url: &str, socks_port: Option<u16>) -> Option<Vec<u8>> {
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
            if body.len() > ICON_LIMIT {
                return None;
            }
        }
        (!body.is_empty()).then_some(body)
    }

    /// MIME по магии байтов (зеркало favicon.rs sniff_mime для форматов,
    /// которые декодирует BitmapFactory): PNG/GIF/JPEG/WebP/BMP. ICO/SVG —
    /// BitmapFactory не декодирует, отфильтровываем честно (None →
    /// следующий кандидат, в конце — конвейер фавиконов).
    fn image_mime(body: &[u8]) -> Option<&'static str> {
        if body.starts_with(&[0x89, b'P', b'N', b'G']) {
            return Some("image/png");
        }
        if body.starts_with(b"GIF87a") || body.starts_with(b"GIF89a") {
            return Some("image/gif");
        }
        if body.starts_with(&[0xFF, 0xD8, 0xFF]) {
            return Some("image/jpeg");
        }
        if body.len() > 12 && &body[0..4] == b"RIFF" && &body[8..12] == b"WEBP" {
            return Some("image/webp");
        }
        if body.len() > 2 && body[0] == b'B' && body[1] == b'M' {
            return Some("image/bmp");
        }
        None
    }
}

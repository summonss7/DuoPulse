package dev.duopulse.mobile

import android.util.Log

/*
 * JNI-мост иконки ярлыка «сайт как приложение» (карточка duopulse-250,
 * этап 3/3 duopulse-243): Rust качает иконку для ShortcutInfo — кандидаты
 * меты пейлоада (иконки манифеста/apple-touch → /favicon.ico →
 * /apple-touch-icon.png), фолбэк — конвейер фавиконов favicon.rs (тот же,
 * что у history.favicon duopulse-235); сеть — SOCKS5-роутер VPN, если
 * поднят (duopulse-170) — Kotlin-фетч пошёл бы мимо тоннеля. Ответ —
 * data-URL (`data:image/…;base64,…`) или пустая строка (иконки нет —
 * Kotlin рисует буква-бейдж, как у закладок). Экспорт
 * Java_dev_duopulse_mobile_MobileWebappsNative_icon —
 * src-tauri/src/mobile_webapps.rs.
 *
 * Обёртки гасят любые сбои (как MobileBookmarksNative): сбой = «нет
 * иконки», бейдж-буква, установка не страдает. Вызов — ТОЛЬКО с фоновой
 * нити (сеть до ~10 с по лимитам агентов).
 */
object MobileWebappsNative {
  private const val TAG = "DuoPulseWeb"

  /** .so приложения (грузит и tauri-рантайм; повторная загрузка — no-op). */
  private val ready = try {
    System.loadLibrary("duopulse_lib"); true
  } catch (e: Throwable) {
    Log.w(TAG, "webapps: libduopulse_lib не загружена — иконки ярлыков фолбэком-бейджем")
    false
  }

  /** Иконка ярлыка: data-URL или null (пустой ответ Rust — «нет иконки»).
   * candidates — JSON-массив адресов меты (первый удачный побеждает). */
  @JvmStatic external fun icon(url: String, candidatesJson: String): String?

  // --- безопасная обёртка (зовёт MobileWebappsHelper) ----------------------

  @JvmStatic fun favicon(url: String, candidatesJson: String): String? =
    if (!ready) null
    else try {
      icon(url, candidatesJson)?.takeIf { it.isNotEmpty() }
    } catch (e: Throwable) {
      Log.w(TAG, "webapps-icon: сбой JNI ($e)"); null
    }
}

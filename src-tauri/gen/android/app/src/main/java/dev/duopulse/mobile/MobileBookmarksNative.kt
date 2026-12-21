package dev.duopulse.mobile

import android.util.Log

/*
 * JNI-мост закладок web-оверлея (карточка duopulse-193): пункты «☆ В закладки»
 * и «★ Закладки» меню «⋮» оверлея, звёздочка шапки и шит выбора раздела
 * (duopulse-307). Тот же HistoryStore Core (SQLite профиля), что у команд
 * history.* мобильной ветки, — закладка уедет в синк аккаунта Aila; экспорты
 * Java_dev_duopulse_mobile_MobileBookmarksNative_* — src-tauri/src/mobile_history.rs.
 *
 * Обёртки гасят любые сбои (как MobileAdblockNative/MobilePassNative): сбой =
 * «не в закладках»/без изменений, серфинг не страдает.
 */
object MobileBookmarksNative {
  private const val TAG = "DuoPulseWeb"

  /** .so приложения (грузит и tauri-рантайм; повторная загрузка — no-op). */
  private val ready = try {
    System.loadLibrary("duopulse_lib"); true
  } catch (e: Throwable) {
    Log.w(TAG, "bookmarks: libduopulse_lib не загружена — закладки оверлея недоступны")
    false
  }

  /** Есть ли закладка с этим url (☆/★ в меню). */
  @JvmStatic external fun hasBookmark(url: String): Boolean

  /** Переключить закладку (добавить с заголовком / удалить); новое состояние. */
  @JvmStatic external fun toggleBookmark(url: String, title: String): Boolean

  /** Группы для шита выбора раздела (duopulse-307): JSON-массив в порядке
   *  дерева [{id,name,depth,isDefault}] — как мини-меню звёздочки десктопа. */
  @JvmStatic external fun listGroups(): String

  /** Добавить закладку в ВЫБРАННУЮ группу (duopulse-307): groupId 0 —
   *  «Избранное» (по умолчанию), иначе id группы; true — заложено. */
  @JvmStatic external fun addBookmarkTo(url: String, title: String, groupId: Long): Boolean

  /** Создать группу («Новая группа…» шита выбора): id новой, −1 — сбой
   *  (пустое имя/дубликат/JNI). */
  @JvmStatic external fun createGroup(name: String): Long

  // --- безопасные обёртки (зовёт MobileWebHelper) --------------------------

  @JvmStatic fun has(url: String): Boolean =
    if (!ready) false
    else try {
      hasBookmark(url)
    } catch (e: Throwable) {
      Log.w(TAG, "bookmarks-has: сбой JNI ($e)"); false
    }

  @JvmStatic fun toggle(url: String, title: String): Boolean =
    if (!ready) false
    else try {
      toggleBookmark(url, title)
    } catch (e: Throwable) {
      Log.w(TAG, "bookmarks-toggle: сбой JNI ($e)"); false
    }

  /** Группы шита выбора (null — мост недоступен, шит не открываем). */
  @JvmStatic fun groups(): String? =
    if (!ready) null
    else try {
      listGroups().ifEmpty { null }
    } catch (e: Throwable) {
      Log.w(TAG, "bookmarks-groups: сбой JNI ($e)"); null
    }

  @JvmStatic fun add(url: String, title: String, groupId: Long): Boolean =
    if (!ready) false
    else try {
      addBookmarkTo(url, title, groupId)
    } catch (e: Throwable) {
      Log.w(TAG, "bookmarks-add: сбой JNI ($e)"); false
    }

  @JvmStatic fun makeGroup(name: String): Long =
    if (!ready) -1
    else try {
      createGroup(name)
    } catch (e: Throwable) {
      Log.w(TAG, "bookmarks-newgroup: сбой JNI ($e)"); -1
    }
}

package dev.duopulse.mobile

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import java.io.File

/*
 * Приём документов Word из системы (этап 1 duopulse-264, паттерн
 * MobilePdfHelper duopulse-119): intent-filter ACTION_VIEW application/vnd.
 * openxmlformats-officedocument.wordprocessingml.document (генерит tauri-CLI
 * из fileAssociations) делает DuoPulse кандидатом «Открыть с помощью» у
 * файловых менеджеров. Контентный URI живёт, пока жив источник, — копируем
 * поток в cache/docx/<ts>-<имя>.docx и держим pending-строку; фронтенд
 * забирает её командой mobile_docx_take (старт + возврат фокуса) и читает
 * документ кусками (mobile_docx_chunk, base64) для docx-preview.
 * Исключения гасятся здесь и уходят строкой «error: …» (как MobilePdfHelper).
 */
object MobileDocxHelper {
  @Volatile private var pending: String = ""
  // duopulse-124: копирование идёт в фоновом потоке, а take фронтенд зовёт
  // сразу (холодный старт/onNewIntent) — без флага take читал пустое pending
  // ДО окончания копирования и файл терялся. take отвечает «busy», пока
  // поток не положил результат.
  @Volatile private var copying: Boolean = false

  // duopulse-265 (правка и сохранение): исходный адрес открытого документа.
  // content-URI с grant ЧТЕНИЯ — прямая запись почти всегда SecurityException
  // (менеджеры дают READ), потому сохранение деградирует в SAF «Сохранить
  // как…» (ACTION_CREATE_DOCUMENT с байтами на борту). file:// и прямые пути
  // пишутся сразу.
  @Volatile private var sourceUri: Uri? = null
  @Volatile private var sourceName: String = "document.docx"
  // SAF-цикл: байты, ждущие выбора места (CreateDocument), и итог записи.
  @Volatile private var pickBytes: ByteArray? = null
  @Volatile private var pickResult: String = ""

  /** Вызывается из MainActivity (onCreate/onNewIntent), копирование — в фоне.
   *  VIEW — «Открыть с помощью» (URI в intent.data); SEND/SEND_MULTIPLE —
   *  «Поделиться» (URI в EXTRA_STREAM, фильтры те же — генерит tauri-CLI
   *  из fileAssociations). */
  @JvmStatic
  fun handle(context: Context, intent: Intent?) {
    val action = intent?.action
    val mime = intent?.type ?: ""
    // duopulse-286: картинка (mime image/*, либо имя с расширением изображения
    // при пустом mime) — не наша, её берёт MobileImageHelper: прежде при пустом
    // mime каждый хелпер считал интент своим
    if (MobileImageHelper.claims(context, intent)) return
    val docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    // пустой mime — у части менеджеров VIEW идёт без типа: копируем, фильтр
    // tauri-CLI уже ограничил интент pathPattern'ом .docx
    if (!mime.isEmpty() && !mime.equals(docx, ignoreCase = true)) return
    val data: Uri? = when (action) {
      Intent.ACTION_VIEW -> intent?.data
      Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE ->
        @Suppress("DEPRECATION")
        intent?.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
      else -> null
    }
    if (data == null) return
    copying = true
    Thread {
      pending = try {
        copy(context, data)
      } catch (e: SecurityException) {
        // duopulse-141: контентный URI пришёл без grant (файловый менеджер
        // не выдал FLAG_GRANT_READ_URI_PERMISSION) — маркер, Rust/фронтенд
        // заменят подсказкой
        "noperm"
      } catch (e: Exception) {
        "error: ${e.message}"
      }
      copying = false
    }.start()
  }

  /** pending для Rust: «path\tимя» | «error: …» | «busy» | «». Читается
   *  однократно; «busy» — копирование ещё идёт, фронтенд повторит take. */
  @JvmStatic
  fun take(): String {
    if (copying && pending.isEmpty()) return "busy"
    val v = pending
    pending = ""
    return v
  }

  /** Итог SAF «Сохранить как…» для Rust (однократно): «saved\t<имя>» |
   *  «cancel» | «error: …» | «». */
  @JvmStatic
  fun takeSaveResult(): String {
    val v = pickResult
    if (v.isNotEmpty()) pickResult = ""
    return v
  }

  /** «💾 Сохранить» (duopulse-265): записать байты в ИСХОДНЫЙ документ.
   *  Возвращает «saved» | «noperm» (нет записи — фронтенд предложит
   *  «Сохранить как…») | «error: …». file:// и прямые пути пишутся сразу,
   *  content-URI — через contentResolver (grant VIEW обычно READ-only). */
  @JvmStatic
  fun save(context: Context, data: ByteArray): String {
    try {
      val uri = sourceUri ?: return "error: нет открытого документа"
      val out = context.contentResolver.openOutputStream(uri, "wt")
        ?: return "error: поток записи недоступен"
      out.use { it.write(data) }
      return "saved"
    } catch (e: SecurityException) {
      return "noperm"
    } catch (e: Exception) {
      return "error: ${e.message}"
    }
  }

  /** «Сохранить как…»: системный пикер места (SAF CreateDocument) с байтами
   *  на борту; итог — takeSaveResult() (onActivityResult ниже). Активность —
   *  companion MainActivity.current (не передаём через JNI). */
  @JvmStatic
  fun pickSave(data: ByteArray): String {
    pickBytes = data
    pickResult = ""
    val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
      addCategory(Intent.CATEGORY_OPENABLE)
      type = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      putExtra(Intent.EXTRA_TITLE, sourceName)
    }
    return try {
      val activity = MainActivity.current
        ?: run { pickBytes = null; return "error: приложение не активно" }
      activity.startActivityForResult(intent, RC_CREATE_DOC)
      "started"
    } catch (e: Exception) {
      pickBytes = null
      "error: ${e.message}"
    }
  }

  /** SAF-ответ (вызывается из MainActivity.onActivityResult). */
  @JvmStatic
  fun onActivityResult(context: Context, requestCode: Int, resultCode: Int, data: Intent?): Boolean {
    if (requestCode != RC_CREATE_DOC) return false
    val bytes = pickBytes
    pickBytes = null
    // Activity.RESULT_OK (== -1): в Kotlin object статик Activity резолвится
    // капризно по сборкам — литеральное значение константы надёжнее
    if (resultCode != -1) {
      pickResult = "cancel"
      return true
    }
    val uri = data?.data ?: run {
      pickResult = "error: адрес не выбран"
      return true
    }
    pickResult = try {
      val out = context.contentResolver.openOutputStream(uri, "wt")
        ?: throw IllegalStateException("поток записи недоступен")
      out.use { it.write(bytes ?: ByteArray(0)) }
      "saved\t${displayName(context, uri)}"
    } catch (e: Exception) {
      "error: ${e.message}"
    }
    return true
  }

  private fun copy(context: Context, data: Uri): String {
    val dir = File(context.cacheDir, "docx")
    dir.mkdirs()
    val name = displayName(context, data)
    val out = File(dir, "${System.currentTimeMillis()}-$name")
    context.contentResolver.openInputStream(data)?.use { input ->
      out.outputStream().use { input.copyTo(it) }
    } ?: throw IllegalStateException("поток недоступен: $data")
    // duopulse-265: исходник для «Сохранить» (прямой путь/file:// — пишем
    // сразу; content-URI держим для попытки записи и имени SAF)
    sourceUri = data
    sourceName = name
    return "${out.absolutePath}\t$name"
  }

  private fun displayName(context: Context, data: Uri): String {
    // duopulse-141: query может быть запрещён, когда сам поток читается
    // (разные пути разрешений у провайдеров) — отказ запроса имени не
    // должен ронять копию, откатываемся на последний сегмент URI
    try {
      context.contentResolver
        .query(data, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
        ?.use { c ->
          if (c.moveToFirst()) {
            val i = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (i >= 0) c.getString(i)?.let { return sanitize(it) }
          }
        }
    } catch (_: Exception) {
    }
    return sanitize(data.lastPathSegment ?: "document.docx")
  }

  /** Имя файла без разделителей пути; расширение .docx — обязательно. */
  private fun sanitize(raw: String): String {
    val n = raw.replace(Regex("[\\\\/:*?\"<>|]"), "_").trim()
    val withExt = if (n.endsWith(".docx", true)) n else "$n.docx"
    return withExt.ifEmpty { "document.docx" }
  }

  private const val RC_CREATE_DOC = 4265
}

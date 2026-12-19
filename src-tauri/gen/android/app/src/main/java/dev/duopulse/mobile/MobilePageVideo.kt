package dev.duopulse.mobile

import android.content.Context
import android.os.Handler
import android.os.Looper
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/*
 * Загрузка видео со страницы web-оверлея (duopulse-294: Instagram без входа —
 * эмбед отдаёт адрес файла, пейлоад assets/duopulse/page-video.js находит
 * его в <video src>). Мобильного ffmpeg/yt-dlp нет и не нужно: файл один
 * (MP4 с CDN Instagram), качаем обычным HttpURLConnection в cacheDir и
 * переносим в медиатеку тем же MobileDownloadHelper.saveMedia, что и
 * загрузки YouTube (Movies/DuoPulse, разрешений не нужно). Сеть — напрямую,
 * минуя страницу: CORS/base64-чанки через IPC не нужны, загрузка не зависит
 * от того, ушла ли вкладка с эмбеда. Прогресс и итог приходят колбэками на
 * UI-нить; исключения гасятся в итоговый Result.failure.
 */
object MobilePageVideo {
  /** Потолок имени файла (без расширения) — как music_filename у YouTube. */
  private const val NAME_MAX = 80

  /** Имя файла из базового: запрещённые символы и управляющие — пробелом,
   *  пробелы схлопнуть, потолок длины; пустое — «video». */
  fun safeName(base: String): String {
    val s =
      base.replace(Regex("[\\\\/:*?\"<>|\\u0000-\\u001f]"), " ").replace(Regex("\\s+"), " ").trim()
    val cut = if (s.length > NAME_MAX) s.substring(0, NAME_MAX).trim() else s
    return cut.ifEmpty { "video" }
  }

  /** Расширение по mime ответа, иначе — по адресу; неизвестно — mp4. */
  fun extOf(mime: String?, url: String): String {
    val byMime =
      when (mime?.substringBefore(';')?.trim()?.lowercase()) {
        "video/webm" -> "webm"
        "video/quicktime" -> "mov"
        else -> null
      }
    if (byMime != null) return byMime
    val m = Regex("\\.(mp4|webm|m4v|mov)(\\?|#|$)", RegexOption.IGNORE_CASE).find(url)
    return m?.groupValues?.get(1)?.lowercase() ?: "mp4"
  }

  /**
   * Скачать файл по адресу в Movies/DuoPulse. onProgress — доля процесса
   * (total 0 — сервер не назвал размер); onDone — Success(«имя · место») или
   * Failure. Оба — на UI-ните.
   */
  fun download(
    context: Context,
    url: String,
    baseName: String,
    onProgress: (done: Long, total: Long) -> Unit,
    onDone: (Result<String>) -> Unit,
  ) {
    val ui = Handler(Looper.getMainLooper())
    Thread({
      var part: File? = null
      val result = runCatching {
        val dir = File(context.cacheDir, "downloads").apply { mkdirs() }
        val tmp = File(dir, "page-${System.currentTimeMillis()}.part")
        part = tmp
        var conn: HttpURLConnection? = null
        try {
          conn = URL(url).openConnection() as HttpURLConnection
          conn.connectTimeout = 15000
          conn.readTimeout = 30000
          conn.instanceFollowRedirects = true
          conn.setRequestProperty(
            "User-Agent",
            System.getProperty("http.agent") ?: "Mozilla/5.0 (Linux; Android) Chrome/145",
          )
          if (conn.responseCode !in 200..299) {
            return@runCatching Result.failure<String>(Exception("HTTP ${conn.responseCode}"))
          }
          val total = conn.contentLengthLong
          val ext = extOf(conn.contentType, url)
          val display = safeName(baseName) + "." + ext
          val mime =
            when (ext) {
              "webm" -> "video/webm"
              "mov" -> "video/quicktime"
              else -> "video/mp4"
            }
          var done = 0L
          var lastAt = 0L
          conn.inputStream.use { input ->
            tmp.outputStream().use { output ->
              val buf = ByteArray(256 * 1024)
              while (true) {
                val n = input.read(buf)
                if (n < 0) break
                output.write(buf, 0, n)
                done += n
                val now = System.currentTimeMillis()
                if (now - lastAt > 300) {
                  lastAt = now
                  ui.post { onProgress(done, total) }
                }
              }
            }
          }
          val saved = MobileDownloadHelper.saveMedia(context, tmp.path, display, mime, "video")
          if (saved.startsWith("ok:")) Result.success("$display · ${saved.removePrefix("ok:")}")
          else Result.failure(Exception(saved.removePrefix("error: ")))
        } finally {
          conn?.disconnect()
          part?.delete()
        }
      }
      val r =
        result.fold(
          onSuccess = { it },
          onFailure = { Result.failure(it) },
        )
      ui.post { onDone(r) }
    }, "dp-page-video").start()
  }
}

package dev.duopulse.mobile

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Log
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import org.json.JSONObject

/*
 * Приём изображений из системы (карточка duopulse-286, паттерн
 * MobileVideoHelper duopulse-179): intent-filter ACTION_VIEW/SEND «image/star»
 * (AndroidManifest, из fileAssociations tauri.android.conf.json) делает
 * DuoPulse кандидатом «Открыть с помощью» у галерей и файловых менеджеров.
 * Контентный URI живёт, пока жив источник, — копируем поток в
 * cache/image/<id>-<имя> и держим pending-строку; фронтенд забирает её
 * командой mobile_image_take (старт + возврат фокуса) и открывает
 * web-оверлеем страницу-просмотрщик: WebView не читает ни content://, ни
 * file:// из http-origin приложения, поэтому страницу и сами байты отдаёт
 * intercept (shouldInterceptRequest оверлея, MobileWebHelper) на
 * псевдохосте duopulseimage.localhost — как WebViewAssetLoader, без сети:
 *   https://duopulseimage.localhost/<файл>      — страница-просмотрщик
 *   https://duopulseimage.localhost/raw/<файл>  — байты картинки
 * Просмотр — жестами самого Chromium (вписывание в экран, щипок, прокрутка),
 * своего просмотрщика поверх вкладок не нужно. Исключения гасятся здесь и
 * уходят строкой «error: …» (как MobileVideoHelper).
 */
object MobileImageHelper {
    private const val TAG = "DuoPulseImage"
    /** Псевдохост локальных копий в web-оверлее (intercept). */
    const val HOST = "duopulseimage.localhost"
    /** Папка копий внутри cache. */
    private const val DIR = "image"
    /** Сколько копий держать: фотографии нетяжёлые, но счёт идёт на десятки
     *  (у PDF чистки нет, у видео держим 4 — они большие). */
    private const val KEEP_COPIES = 8
    /** Длина случайного префикса имени (hex): угадать имя чужой копии по
     *  адресу нельзя — снаружи cache/image перехват ничего не отдаёт. */
    private const val ID_LEN = 16
    /** Расширения, которые Chromium декодирует сам — тот же список, что в
     *  fileAssociations tauri.android.conf.json (intent-filter) и в
     *  SHELL_IMAGE_EXTENSIONS десктопа (src-tauri/src/main.rs). */
    private val EXTS = setOf("jpg", "jpeg", "jfif", "png", "gif", "webp", "bmp", "svg", "avif", "ico")
    /** Файл перехвата: <hex-id>-<имя> без разделителей пути. */
    private val FILE_RE = Regex("^[0-9a-f]{1,$ID_LEN}-.+")

    @Volatile private var pending: String = ""
    // как у PDF/видео (duopulse-124): копирование идёт в фоне, а take фронтенд
    // зовёт сразу (холодный старт/onNewIntent) — без флага файл терялся
    @Volatile private var copying: Boolean = false
    // папка копий: запоминается в handle (контекст есть только там; intercept
    // идёт с фоновой нити загрузчика и контекста не имеет)
    @Volatile private var copiesDir: File? = null

    /** Наш ли интент (иначе handle молчит): mime image/star; пустой mime —
     *  только если имя файла носит расширение изображения. Этим же
     *  предикатом старшие хелперы (PDF/docx/видео) проверяют «не картинка ли
     *  это» при пустом mime — иначе каждый считал интент своим. */
    @JvmStatic
    fun claims(context: Context, intent: Intent?): Boolean {
        intent ?: return false
        when (intent.action) {
            Intent.ACTION_VIEW, Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE -> {}
            else -> return false
        }
        val mime = intent.type ?: ""
        if (mime.isNotEmpty()) return mime.startsWith("image/", ignoreCase = true)
        // фильтр мог сработать по pathPattern (файл .jpg без type): решает имя
        val uri = streamUri(intent) ?: return false
        return extOf(displayName(context, uri)) in EXTS
    }

    /** Вызывается из MainActivity (onCreate/onNewIntent), копирование — в фоне.
     *  VIEW — «Открыть с помощью» (URI в intent.data); SEND/SEND_MULTIPLE —
     *  «Поделиться» (URI в EXTRA_STREAM/clipData; набор — первый файл). */
    @JvmStatic
    fun handle(context: Context, intent: Intent?) {
        if (!claims(context, intent)) return
        val data = streamUri(intent!!) ?: return
        val fallbackExt = extOfMime(intent.type ?: "")
        copiesDir = File(context.cacheDir, DIR)
        copying = true
        Thread {
            pending = try {
                copy(context, data, fallbackExt)
            } catch (e: SecurityException) {
                // duopulse-141 (как у PDF/видео): контентный URI без grant —
                // маркер, фронтенд заменит исключением человеческой подсказкой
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

    /** Перехват web-оверлея (shouldInterceptRequest, фоновая нить
     *  загрузчика — WebView-геттеры там роняют процесс, их здесь нет):
     *  https://duopulseimage.localhost/<файл> — страница-просмотрщик,
     *  /raw/<файл> — байты; не наш хост — null (загружает WebView). Файл —
     *  только из cache/image, положенный хелпером (имя с hex-префиксом). */
    @JvmStatic
    fun intercept(request: WebResourceRequest): WebResourceResponse? {
        val url = request.url
        if (!url.scheme.equals("https", ignoreCase = true) ||
            !url.host.equals(HOST, ignoreCase = true)) return null
        val segments = url.pathSegments.filter { it.isNotEmpty() }
        val raw = segments.firstOrNull() == "raw"
        val name = (if (raw) segments.drop(1) else segments).singleOrNull()
            ?: return text(404, "Not Found", "изображение не найдено")
        val file = copyFile(name) ?: return text(403, "Forbidden", "путь вне cache/$DIR")
        if (!file.isFile) return text(404, "Not Found", "изображение не найдено")
        if (raw) {
            Log.d(TAG, "serve ${file.name} (${file.length()} B)")
            return WebResourceResponse(mimeFor(name), null, FileInputStream(file))
        }
        val html = viewerHtml(displayName(file.name), name)
        return WebResourceResponse(
            "text/html", "utf-8", ByteArrayInputStream(html.toByteArray())
        )
    }

    private fun text(code: Int, reason: String, body: String): WebResourceResponse =
        WebResourceResponse(
            "text/plain", "utf-8", code, reason, emptyMap(),
            ByteArrayInputStream(body.toByteArray())
        )

    /** Файл копии по имени из адреса: только имя с hex-префиксом, без
     *  разделителей и «..», строго внутри папки копий. */
    private fun copyFile(name: String): File? {
        val dir = copiesDir ?: return null
        if (!FILE_RE.matches(name) || name.contains("..")) return null
        val file = File(dir, name)
        return if (file.parentFile == dir) file else null
    }

    /** Имя файла в адресе страницы → человекоческое имя (без hex-префикса). */
    private fun displayName(stored: String): String {
        val i = stored.indexOf('-')
        return if (i in 1..ID_LEN) stored.substring(i + 1) else stored
    }

    private fun copy(context: Context, data: Uri, fallbackExt: String): String {
        val dir = copiesDir ?: File(context.cacheDir, DIR)
        dir.mkdirs()
        val name = sanitize(displayName(context, data), fallbackExt)
        val out = File(dir, "${id()}-$name")
        context.contentResolver.openInputStream(data)?.use { input ->
            out.outputStream().use { input.copyTo(it) }
        } ?: throw IllegalStateException("поток недоступен: $data")
        Log.d(TAG, "copied ${out.name} (${out.length()} B)")
        trimOld(dir)
        return "${out.absolutePath}\t${displayName(out.name)}"
    }

    /** hex-префикс имени: случайный, угадать нельзя. */
    private fun id(): String =
        java.util.UUID.randomUUID().toString().replace("-", "").take(ID_LEN)

    /** Копий держим только последние KEEP_COPIES (старые — вон). Отказы
     *  удаления молчат: это чистка, не работа с файлом пользователя. */
    private fun trimOld(dir: File) {
        try {
            val files = dir.listFiles()?.filter { it.isFile } ?: return
            if (files.size <= KEEP_COPIES) return
            files.sortedByDescending { it.lastModified() }
                .drop(KEEP_COPIES - 1)
                .forEach {
                    if (it.delete()) Log.d(TAG, "trimmed old copy ${it.name}")
                }
        } catch (_: Exception) {
        }
    }

    private fun streamUri(intent: Intent): Uri? {
        val direct: Uri? = when (intent.action) {
            Intent.ACTION_VIEW -> intent.data
            else -> {
                // SEND_MULTIPLE — список в EXTRA_STREAM, берём первый файл
                @Suppress("DEPRECATION")
                val many = if (intent.action == Intent.ACTION_SEND_MULTIPLE)
                    intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM) else null
                @Suppress("DEPRECATION")
                val single = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
                many?.firstOrNull() ?: single
            }
        }
        // «Поделиться» иногда кладёт URI только в clipData
        val uri = direct
            ?: intent.clipData?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.uri
            ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        return if (scheme == "content" || scheme == "file") uri else null
    }

    private fun displayName(context: Context, data: Uri): String {
        // duopulse-141 (как у PDF): query может быть запрещён, когда поток
        // читается — отказ запроса имени не должен ронять копию
        try {
            context.contentResolver
                .query(data, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { c ->
                    if (c.moveToFirst()) {
                        val i = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        if (i >= 0) c.getString(i)?.let { if (it.isNotBlank()) return it }
                    }
                }
        } catch (_: Exception) {
        }
        return data.lastPathSegment ?: "image"
    }

    private fun extOf(name: String): String {
        val base = name.substringAfterLast('/')
        val dot = base.lastIndexOf('.')
        if (dot <= 0 || dot == base.length - 1) return ""
        return base.substring(dot + 1).lowercase()
    }

    /** Расширение по mime интента — для имени без расширения. */
    private fun extOfMime(mime: String): String = when (mime.lowercase().substringBefore(';').trim()) {
        "image/png" -> "png"
        "image/gif" -> "gif"
        "image/webp" -> "webp"
        "image/svg+xml" -> "svg"
        "image/bmp" -> "bmp"
        "image/avif" -> "avif"
        "image/x-icon", "image/vnd.microsoft.icon" -> "ico"
        else -> "jpg"
    }

    /** Content-Type по расширению копии (для /raw/). */
    private fun mimeFor(name: String): String = when (extOf(name)) {
        "png" -> "image/png"
        "gif" -> "image/gif"
        "webp" -> "image/webp"
        "svg" -> "image/svg+xml"
        "bmp" -> "image/bmp"
        "avif" -> "image/avif"
        "ico" -> "image/x-icon"
        else -> "image/jpeg"
    }

    /** Имя без разделителей пути и управляющих; расширение — известное
     *  Chromium (какое было) либо по mime интента — по нему же /raw/ отдаёт
     *  Content-Type. */
    private fun sanitize(raw: String, fallbackExt: String): String {
        val base = raw.substringAfterLast('/').substringAfterLast('\\')
        val n = base.replace(Regex("[\\\\/:*?\"<>|\\p{Cntrl}]"), "_").trim()
            .ifEmpty { "image" }
        return if (extOf(n) in EXTS) n else "$n.$fallbackExt"
    }

    /** Страница-просмотрщик: картинка вписана в экран на тёмном фоне (как
     *  подложка оверлея, duopulse-202), щипок/прокрутка — жесты Chromium.
     *  Окно состояния — для e2e-стендов (__duopulseImage). */
    private fun viewerHtml(display: String, stored: String): String {
        val title = escape(display)
        val src = "raw/" + Uri.encode(stored)
        val state = JSONObject().put("name", display).toString().replace("</", "<\\/")
        val failed = JSONObject.quote("Изображение не открылось: формат не поддержан просмотрщиком.")
            .replace("</", "<\\/")
        return """<!doctype html>
<html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=8, user-scalable=yes">
<meta name="color-scheme" content="dark">
<title>$title</title>
<style>
html,body{margin:0;width:100%;height:100%;background:#0a0e17;overflow:hidden}
body{display:flex;align-items:center;justify-content:center}
img{max-width:100%;max-height:100%;object-fit:contain;user-select:none;-webkit-user-select:none;
-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent}
#err{display:none;color:#c8ccd6;font:14px system-ui;padding:24px;text-align:center}
</style></head>
<body><img id="img" src="$src" alt=""><div id="err"></div>
<script>
window.__duopulseImage=$state;
(function(){var i=document.getElementById("img");var e=document.getElementById("err");
i.addEventListener("error",function(){e.textContent=$failed;e.style.display="block";i.style.display="none";
window.__duopulseImage.failed=true;});
i.addEventListener("load",function(){window.__duopulseImage.width=i.naturalWidth;window.__duopulseImage.height=i.naturalHeight;});})();
</script></body></html>
"""
    }

    private fun escape(s: String): String =
        s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")
}

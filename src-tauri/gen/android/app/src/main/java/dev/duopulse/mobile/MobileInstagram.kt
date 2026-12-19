package dev.duopulse.mobile

import android.net.Uri
import android.webkit.CookieManager
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/*
 * Instagram без входа (duopulse-294, жалоба «ввожу строку
 * https://www.instagram.com/share/… — кроме просмотреть хочу и скачать,
 * сейчас даже просмотреть не могу, хочет чтоб я залогинился; чаще всего
 * нужно в android-версии»).
 *
 * Диагноз (эмулятор, чистый профиль, 19.12.2026): share-ссылка клиентским
 * скриптом приходит на /reel/<код>/ и показывает интерстишл «X поделился
 * роликом» с «Open Instagram / Sign up» — «Continue on web» (тот же адрес с
 * ?l=1) открывает страницу, увешанную «Log in / Sign up», а по репутации IP
 * Instagram и вовсе закрывает её login-стеной. Серверные JSON-эндпоинты без
 * сессии закрыты (__a=1 → 404, web_profile_info → 429, media/info → fail).
 * Что работает анонимно:
 *  - oEmbed (https://www.instagram.com/api/v1/oembed/?url=…) — официальный
 *    эндпоинт для встраивания: по ЛЮБОЙ ссылке публикации (в т.ч. share/…)
 *    отдаёт html с data-instgrm-permalink="…/reel/<код>/";
 *  - страница-эмбед /<reel|p>/<код>/embed/captioned/ — публичная версия для
 *    сторонних сайтов: в WebView показывает ролик, автора, подпись и лайки
 *    без входа, адрес файла лежит прямо в <video src> (CDN отдаёт файл любому
 *    клиенту, диапазоны и CORS:* — пейлоад assets/duopulse/page-video.js и
 *    MobilePageVideo качают оттуда).
 *
 * Правка MobileWebHelper.loadWithUa / shouldOverrideUrlLoading / onPageStarted:
 * публикация, открытая БЕЗ сессии Instagram извне (омнибокс, ссылка другого
 * сайта) — грузится эмбедом; share-ссылка сперва разворачивается oEmbed'ом.
 * Сессия есть (кука sessionid) — обычная страница. Переход ПО ВНУТРИ
 * Instagram («View more on Instagram» из эмбеда, сайт) не заворачивается
 * обратно — иначе цикл.
 */
object MobileInstagram {
  private const val HOST = "instagram.com"

  /** публикации: /p/, /reel/, /reels/, /tv/ + shortcode */
  private val POST_PATH = Regex("^/(p|reel|reels|tv)/([A-Za-z0-9_-]+)")

  /** «поделиться» из приложения: /share/<код> — публикации в адресе нет */
  private val SHARE_PATH = Regex("^/share/([A-Za-z0-9_-]+)")

  /** permalink из oEmbed-html */
  private val PERMALINK = Regex("instagram\\.com/(p|reel|tv)/([A-Za-z0-9_-]+)")

  /** oEmbed — публичный эндпоинт, браузерный UA достаточно */
  private const val UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
      "(KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36"

  fun isInstagramHost(host: String?): Boolean {
    val h = host?.lowercase() ?: return false
    return h == HOST || h.endsWith(".$HOST")
  }

  /** Публикация по адресу: (reel|p|tv, shortcode); не публикация — null. */
  fun postOf(url: Uri): Pair<String, String>? {
    val m = POST_PATH.find(url.path ?: "") ?: return null
    val kind = if (m.groupValues[1] == "reels") "reel" else m.groupValues[1]
    return kind to m.groupValues[2]
  }

  /** Код share-ссылки (/share/<код>); не она — null. */
  fun shareOf(url: Uri): String? = SHARE_PATH.find(url.path ?: "")?.groupValues?.get(1)

  /** Адрес эмбеда публикации. */
  fun embedUrl(url: Uri): String? =
    postOf(url)?.let { (kind, code) -> "https://www.instagram.com/$kind/$code/embed/captioned/" }

  /** Обычная страница публикации (без query — utm-хвост эмбеда не нужен). */
  fun postUrl(url: Uri): String? =
    postOf(url)?.let { (kind, code) -> "https://www.instagram.com/$kind/$code/" }

  /** Есть ли вход в Instagram у профиля WebView (кука сессии;
   *  инкогнито-профиль вызывающий не спрашивает — там сессии нет). */
  fun loggedIn(): Boolean =
    try {
      CookieManager.getInstance().getCookie("https://www.instagram.com/")?.contains("sessionid=") == true
    } catch (e: Exception) {
      false
    }

  /**
   * Share-ссылка → адрес эмбеда публикации через oEmbed (сетевой вызов —
   * только с фоновой нити). Ответ не JSON/без permalink/сеть отказала — null:
   * вызывающий грузит исходный адрес, как прежде.
   */
  fun resolveShare(url: String): String? {
    var conn: HttpURLConnection? = null
    return try {
      conn =
        URL("https://www.instagram.com/api/v1/oembed/?url=" + Uri.encode(url)).openConnection()
          as HttpURLConnection
      conn.connectTimeout = 8000
      conn.readTimeout = 8000
      conn.instanceFollowRedirects = true
      conn.setRequestProperty("User-Agent", UA)
      conn.setRequestProperty("Accept", "application/json")
      if (conn.responseCode != 200) return null
      val html = JSONObject(conn.inputStream.bufferedReader().use { it.readText() }).optString("html", "")
      val m = PERMALINK.find(html) ?: return null
      "https://www.instagram.com/${m.groupValues[1]}/${m.groupValues[2]}/embed/captioned/"
    } catch (e: Exception) {
      null
    } finally {
      conn?.disconnect()
    }
  }
}

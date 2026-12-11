package dev.duopulse.mobile

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.util.Base64
import android.util.Log
import android.webkit.WebView
import android.widget.Toast
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest

/*
 * «Установить сайт как приложение» мобильной ветки (карточка duopulse-250,
 * этап 3/3 цепочки duopulse-243, паритет десктопа 249): пункт «📦» ⋮-меню
 * web-оверлея → ярлык на главном экране Android (requestPinShortcut,
 * системный диалог подтверждения) → тап ярлыка открывает DuoPulse сразу на
 * сайте в standalone-режиме (web-оверлей без шапки браузера, extra
 * duopulse_webapp_url в explicit-intent MainActivity).
 *
 * Состав:
 *  - мета — пейлоад assets/duopulse/webapp-meta.js (зеркало content/webapp.ts
 *    этапа 1: манифест→name/иконки по спеке W3C, фолбэки <title>/link
 *    rel~=icon); пункт диспатчит document-событие duopulse-webapp-probe и
 *    опрашивает снапшот window.__duopulseWebappMeta (до ~4,5 с — фетч
 *    манифеста из контекста страницы, мобильный TLS-профиль duopulse-208);
 *  - имя — манифест (name → short_name) → <title> → хост (как
 *    suggested_name десктопа 249), пустым не бывает;
 *  - иконка — Rust (MobileWebappsNative: кандидаты меты, фолбэк конвейер
 *    фавиконов duopulse-235), фолбэк-фолбэк — буква-бейдж как у закладок
 *    (акцентный круг + тёмная буква); композиция — на подложке --bg-surface
 *    с полями безопасной зоны адаптивной иконки (IconCompat adaptive);
 *  - id ярлыка — hex(sha256(url))[:16] (как app_id стора десктопа, 249):
 *    повторная установка ОБНОВЛЯЕТ тот же ярлык (Android заменяет по id),
 *    дубли не плодятся; список установленных — webapps.json в filesDir
 *    (id/url/name) для де-дуба и будущих листов; удаление ярлыка —
 *    системным лонг-тапом (в приложении не требуется);
 *  - deep-link — handle() из onCreate/onNewIntent MainActivity (паттерн
 *    MobilePdfHelper/MobileVideoHelper): extra → MobileWebHelper.open в
 *    режиме MODE_APP (шапка GONE, «назад» закрывает оверлей — возврат в
 *    приложение, не выход; сброс режима на hide/close — не протекает).
 *
 * duopulse-256 (жалоба Артёма на установленный ярлык Aila): холодный старт
 * ярлыка открывал «просто DuoPulse» — wry ставит webview Tauri через
 * setContentView ПОСЛЕ onCreate и выбрасывал оверлей; теперь handle ждёт
 * onWebViewCreate (поллинг главного лупера). Иконка ярлыка — сайт в полный
 * размер безопасной зоны + малый бейдж-пульс DuoPulse в углу (прежде сайт
 * сидел крошкой в центре на подложке). Сайт с манифестом после загрузки
 * однократно предлагает установку баннером (как мини-инфобар Chrome,
 * память webapps-suggest.json по хосту; установленное не предлагаем).
 */
object MobileWebappsHelper {
  private const val TAG = "DuoPulseWeb"

  /** Extra explicit-intent ярлыка → standalone-режим оверлея (спека карточки). */
  const val EXTRA_WEBAPP_URL = "duopulse_webapp_url"

  /** Режим open MobileWebHelper: standalone (шапка гасится). */
  const val MODE_APP = "app"

  /** Сторока адреса установки (id = hex(sha256(url))[:16], как на десктопе). */
  private fun webappId(url: String): String {
    val digest = MessageDigest.getInstance("SHA-256")
      .digest(url.trim().toByteArray(Charsets.UTF_8))
    val sb = StringBuilder()
    for (b in digest) {
      sb.append("0123456789abcdef"[((b.toInt() and 0xF0) shr 4)])
      sb.append("0123456789abcdef"[b.toInt() and 0x0F])
    }
    return sb.take(16).toString()
  }

  /** Имя последней собранной меты (подпись пункта «⋮», duopulse-250):
   *  обновляется probe; сбрасывается на загрузку новой страницы. */
  @Volatile private var lastName: String? = null

  /** Подпись пункта меню: имя меты, если probe уже собирал его. */
  fun menuLabelSuffix(): String? = lastName

  /** Новая страница — прежнее имя не показывать (подпись не врёт адресом);
   *  баннер подсказки установки (duopulse-256) — тоже: страница ушла,
   *  подсказка её сайта больше не нужна. */
  fun onPageChanged() {
    lastName = null
    probedUrl = null
    MobileWebHelper.hideInstallSuggest()
  }

  /** Пейлоад меты assets/duopulse/webapp-meta.js (кэш на процесс). */
  private var metaJs: String? = null

  /** URL последнего probe (дедуп: SPA-повторы и UA-перезапуски того же
   *  документа не дублируют фетч манифеста). */
  private var probedUrl: String? = null

  /** Текст пейлоада (пустая строка — ассет не прочитан; вызов — любой нити). */
  fun payloadJs(context: Context): String {
    metaJs?.let { return it }
    val js = try {
      context.assets.open("duopulse/webapp-meta.js")
        .use { it.readBytes().toString(Charsets.UTF_8) }
    } catch (e: Exception) {
      Log.d(TAG, "webapp-meta: пейлоад не прочитан (${e.message})")
      ""
    }
    metaJs = js
    return js
  }

  /** Deep-link ярлыка (onCreate/onNewIntent MainActivity): extra есть и это
   *  http/https — web-оверлей в standalone-режиме. Прочие схемы — мимо
   *  (валидация как у мобильного mobile_web_open).
   *  duopulse-256 (жалоба «ярлык открывает просто DuoPulse, помогает лишь
   *  предварительный запуск»): на холодном старте handle() из onCreate звал
   *  open ДО webview Tauri — wry ставит его через setContentView ПОСЛЕ
   *  onCreate (main_pipe.rs: setWebView → setContentView), и setContentView
   *  ЗАМЕНЯЕТ детей android.R.id.content — оверлей выбрасывался, пользователь
   *  видел стартовый экран. Ждём onWebViewCreate (+setContentView в том же
   *  сообщении главного лупера — наш колбэк встанет в очередь ПОСЛЕ него). */
  @JvmStatic
  fun handle(context: Context, intent: Intent?) {
    val url = intent?.getStringExtra(EXTRA_WEBAPP_URL)?.trim().takeIf { !it.isNullOrEmpty() }
      ?: return
    val act = context as? MainActivity ?: return
    if (!url.startsWith("http://") && !url.startsWith("https://")) {
      Log.d(TAG, "webapp-intent: схема не разрешена — $url")
      return
    }
    if (MainActivity.tauriWebView == null) {
      Log.d(TAG, "webapp-intent: холодный старт — ждём webview Tauri → $url")
      waitForTauri(act, url, 0)
      return
    }
    Log.d(TAG, "webapp-intent: standalone ярлык → $url")
    MobileWebHelper.open(act, url, MODE_APP)
  }

  /** Ожидание webview Tauri при холодном старте (100 мс × 100 — до 10 с:
   *  ядро поднимается дольше минуты только на совсем слабых телефонах).
   *  Поллинг — сообщениями главного лупера: увидели tauriWebView — значит,
   *  сообщение wry (setWebView+setContentView одной пачкой) уже отработало. */
  private fun waitForTauri(act: MainActivity, url: String, attempt: Int) {
    if (act.isFinishing) return
    if (attempt >= 100) {
      Log.w(TAG, "webapp-intent: webview Tauri не дождались — ярлык не открыт")
      return
    }
    if (MainActivity.tauriWebView != null) {
      Log.d(TAG, "webapp-intent: webview готов (попытка ${attempt + 1}) → $url")
      MobileWebHelper.open(act, url, MODE_APP)
      return
    }
    android.os.Handler(android.os.Looper.getMainLooper())
      .postDelayed({ waitForTauri(act, url, attempt + 1) }, 100)
  }

  /** Пункт «📦 Установить приложение» (⋮-меню оверлея): собрать мету
   *  (probe + поллинг снапшота), иконку (фоновая нить — сеть), запросить
   *  пиннинг. Вызов — UI-нить (кнопка меню). */
  fun install(act: MainActivity, wv: WebView) {
    // пейлоад идемпотентен (маркер __dpWebappMeta): повторная инъекция
    // безвредна — страховка от страницы без onPageFinished (переход идёт)
    val js = payloadJs(act)
    if (js.isNotEmpty()) wv.evaluateJavascript(js, null)
    wv.evaluateJavascript(
      "(function(){window.__duopulseWebappMeta=null;document.dispatchEvent(" +
        "new CustomEvent('duopulse-webapp-probe',{detail:{reqId:'i'}}))})()", null)
    pollMeta(act, wv, 0)
  }

  /** Probe после загрузки страницы (заводит MobileWebHelper.onPageFinished,
   *  duopulse-250): подпись пункта «📦 Установить приложение» знает имя
   *  сайта ДО открытия меню (манифест→name/short_name→title). Один probe
   *  на документ — SPA-повторы/UA-перезапуски того же URL не дублируют
   *  фетч манифеста; пейлоад идемпотентен (маркер __dpWebappMeta). */
  fun probeAfterLoad(wv: WebView, url: String) {
    if (!url.startsWith("http")) return
    if (probedUrl == url) return
    probedUrl = url
    val js = payloadJs(wv.context)
    if (js.isEmpty()) return
    wv.evaluateJavascript(js, null)
    wv.evaluateJavascript(
      "(function(){window.__duopulseWebappMeta=null;document.dispatchEvent(" +
        "new CustomEvent('duopulse-webapp-probe',{detail:{reqId:'m'}}))})()", null)
    pollName(wv, 0)
  }

  /** Поллинг имени меты для подписи пункта меню (лёгкий, до ~4,5 с — фетч
   *  манифеста таймаутится 4 с в самом пейлоаде; без манифеста снапшот
   *  готов сразу — один тик). Установка не ждёт: install зовёт свой probe. */
  private fun pollName(wv: WebView, attempt: Int) {
    wv.evaluateJavascript("window.__duopulseWebappMeta") { r ->
      if (r == null || r == "null") {
        if (attempt + 1 < 15) android.os.Handler(android.os.Looper.getMainLooper())
          .postDelayed({ pollName(wv, attempt + 1) }, 300)
        return@evaluateJavascript
      }
      try {
        val meta = JSONObject(r)
        val m = meta.optJSONObject("manifest")
        // optStr (duopulse-261): null-поля манифеста не должны попадать в имя
        val name = optStr(m, "name").takeIf { it.isNotEmpty() }
          ?: optStr(m, "shortName").takeIf { it.isNotEmpty() }
          ?: optStr(meta, "title").takeIf { it.isNotEmpty() }
          ?: return@evaluateJavascript
        // не перетирать имя свежего probe именем опоздавшего поллинга
        if (optStr(meta, "url") == probedUrl || lastName == null) lastName = name
        // подсказка установки (duopulse-256, жалоба «не писала мне уведомление
        // установить как приложение хотя на хроме пишет»): сайт с манифестом
        // и иконками — однократный баннер, как мини-инфобар Chrome
        if (m != null && hasIcons(meta, m)) suggest(wv, name)
      } catch (e: Exception) { /* битая мета — подпись нейтральная */ }
    }
  }

  /** Кандидаты иконки в мете (манифест icons → link rel~=icon): есть ли
   *  что ставить на ярлык — «устанавливаемый» сайт по-хромовски. */
  private fun hasIcons(meta: JSONObject, manifest: JSONObject): Boolean {
    if ((manifest.optJSONArray("icons")?.length() ?: 0) > 0) return true
    return (meta.optJSONArray("iconLinks")?.length() ?: 0) > 0
  }

  /** optString без ловушки JSON-null (duopulse-261): org.json на null-поле
   *  возвращает СТРОКУ "null" — манифест Play Store (а webapp-meta.js на
   *  фейле фетча кладёт name: null) рисовал баннер ««null» можно
   *  установить как приложение» (скриншот жалобы). "" — фолбэки имени
   *  (title → хост) работают как прежде. */
  private fun optStr(o: JSONObject?, key: String): String = try {
    o?.optString(key)?.trim()?.takeIf { it.isNotEmpty() && it != "null" } ?: ""
  } catch (e: Exception) { "" }

  /** Показан ли уже баннер в этом процессе (duopulse-256) — хосты. */
  private val suggested = mutableSetOf<String>()

  /** Память подсказок webapps-suggest.json (filesDir): хосты, которым баннер
   *  УЖЕ показывали — подсказка одноразовая, как мини-инфобар Chrome,
   *  повторные заходы не дёргаются. */
  private fun suggestFile(act: Context): File = File(act.filesDir, "webapps-suggest.json")

  private fun suggestedHosts(act: Context): Set<String> = try {
    val arr = JSONArray(suggestFile(act).takeIf { it.isFile }?.readText() ?: "[]")
    buildSet {
      for (i in 0 until arr.length()) add(arr.optJSONObject(i)?.optString("host") ?: continue)
    }
  } catch (e: Exception) {
    emptySet()
  }

  private fun rememberSuggested(act: Context, host: String) {
    try {
      val file = suggestFile(act)
      val arr = try {
        JSONArray(file.takeIf { it.isFile }?.readText() ?: "[]")
      } catch (e: Exception) {
        JSONArray() // битый файл — начинаем список заново
      }
      if ((0 until arr.length()).none {
            arr.optJSONObject(it)?.optString("host") == host
          }) {
        val row = JSONObject()
        row.put("host", host)
        row.put("at", System.currentTimeMillis())
        arr.put(row)
        file.writeText(arr.toString())
      }
    } catch (e: Exception) {
      Log.d(TAG, "webapps-suggest.json: запись не взяла (${e.message})")
    }
  }

  /** Хосты установленных (webapps.json) — их не предлагаем. */
  private fun installedHosts(act: Context): Set<String> = try {
    val arr = JSONArray(File(act.filesDir, "webapps.json").takeIf { it.isFile }?.readText() ?: "[]")
    buildSet {
      for (i in 0 until arr.length()) {
        val u = arr.optJSONObject(i)?.optString("url") ?: continue
        try { add(java.net.URI(u).host ?: continue) } catch (e: Exception) { }
      }
    }
  } catch (e: Exception) {
    emptySet()
  }

  /** Подсказка «установить как приложение» (duopulse-256): сайт с манифестом
   *  после загрузки однократно предлагает установку — баннер внизу оверлея
   *  с кнопками «Установить» (системный диалог пиннинга) и «✕». Одноразовость:
   *  показ запоминается сразу (webapps-suggest.json), установленный (в
   *  webapps.json) сайт не предлагаем вовсе. */
  private fun suggest(wv: WebView, name: String) {
    val act = wv.context as? MainActivity ?: return
    val host = try { java.net.URI(wv.url ?: "").host } catch (e: Exception) { null } ?: return
    if (host in suggested) return
    if (host in suggestedHosts(act)) return
    if (host in installedHosts(act)) return
    suggested.add(host)
    rememberSuggested(act, host)
    Log.d(TAG, "webapp-suggest: «$name» ($host) — баннер установки")
    MobileWebHelper.showInstallSuggest(name) {
      val w = MobileWebHelper.overlayWebView()
      if (w != null) install(act, w)
    }
  }

  /** Поллинг снапшота меты (UI-нить, postDelayed 300 мс × 15 — до ~4,5 с:
   *  фетч манифеста таймаутится 4 с в самом пейлоаде). «null» по истечении —
   *  установка на фолбэках (wv.title/url), без манифеста. */
  private fun pollMeta(act: MainActivity, wv: WebView, attempt: Int) {
    if (attempt >= 15) {
      Log.d(TAG, "webapp-install: мета не собрана (попытки кончились) — фолбэки")
      onMeta(act, wv, null)
      return
    }
    wv.evaluateJavascript("window.__duopulseWebappMeta") { r ->
      if (r != null && r != "null") onMeta(act, wv, r)
      else android.os.Handler(android.os.Looper.getMainLooper())
        .postDelayed({ pollMeta(act, wv, attempt + 1) }, 300)
    }
  }

  /** Мета собрана (или нет): имя/кандидаты иконки → фоновая нить (сеть Rust)
   *  → пиннинг на UI-нити. */
  private fun onMeta(act: MainActivity, wv: WebView, rawMeta: String?) {
    var url = wv.url ?: ""
    var title = wv.title ?: ""
    var manifestName: String? = null
    var manifestShort: String? = null
    var candidates = mutableListOf<String>()
    if (rawMeta != null) {
      try {
        val meta = JSONObject(rawMeta)
        // optStr (duopulse-261): null-поля манифеста не должны попадать в имя
        if (optStr(meta, "url").isNotEmpty()) url = optStr(meta, "url")
        if (optStr(meta, "title").isNotEmpty()) title = optStr(meta, "title")
        val manifest = meta.optJSONObject("manifest")
        if (manifest != null) {
          if (optStr(manifest, "name").isNotEmpty())
            manifestName = optStr(manifest, "name")
          if (optStr(manifest, "shortName").isNotEmpty())
            manifestShort = optStr(manifest, "shortName")
          val icons = manifest.optJSONArray("icons")
          if (icons != null) {
            for (i in 0 until icons.length()) {
              val u = optStr(icons.optJSONObject(i), "url")
              if (u.isNotEmpty() && !candidates.contains(u)) candidates.add(u)
            }
          }
        }
        val links = meta.optJSONArray("iconLinks")
        if (links != null) {
          for (i in 0 until links.length()) {
            val u = optStr(links.optJSONObject(i), "url")
            if (u.isNotEmpty() && !candidates.contains(u)) candidates.add(u)
          }
        }
      } catch (e: Exception) {
        Log.d(TAG, "webapp-install: мета битая (${e.message}) — фолбэки")
      }
    }
    // корневые фолбэки — как icon_candidates десктопа (249): /favicon.ico и
    // /apple-touch-icon.png против origin
    try {
      val origin = java.net.URI(url).let { "${it.scheme}://${it.host}" +
        (if (it.port > 0 && it.port != 80 && it.port != 443) ":${it.port}" else "") }
      for (tail in listOf("/favicon.ico", "/apple-touch-icon.png")) {
        if (!candidates.contains(origin + tail)) candidates.add(origin + tail)
      }
    } catch (e: Exception) { /* битой мете фолбэков не нужно */ }
    // имя — манифест → title → хост (как suggested_name десктопа)
    val name = (manifestName ?: manifestShort)?.trim().takeIf { !it.isNullOrEmpty() }
      ?: title.trim().takeIf { it.isNotEmpty() }
      ?: (try { java.net.URI(url).host } catch (e: Exception) { null })
        .takeIf { !it.isNullOrEmpty() }
      ?: url
    lastName = name
    if (candidates.size > 8) candidates = candidates.subList(0, 8).toMutableList()
    val urlF = url
    val candF = JSONArray(candidates).toString()
    Thread {
      val dataUrl = MobileWebappsNative.favicon(urlF, candF)
      val icon = shortcutIcon(act, dataUrl, name)
      act.runOnUiThread { pin(act, urlF, name, icon) }
    }.start()
  }

  /** data-URL → Bitmap (BitmapFactory декодирует PNG/GIF/JPEG/WebP/BMP;
   *  SVG-фавикон не декодируется — null → буква-бейдж). */
  private fun decodeIcon(dataUrl: String): Bitmap? {
    return try {
      val b64 = dataUrl.substringAfter(',', "").trim()
      if (b64.isEmpty()) return null
      val bytes = Base64.decode(b64, Base64.DEFAULT)
      android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
    } catch (e: Exception) {
      Log.d(TAG, "webapp-icon: декод не взял (${e.message}) — бейдж")
      null
    }
  }

  private fun adaptiveCanvas(): Bitmap =
    Bitmap.createBitmap(432, 432, Bitmap.Config.ARGB_8888)

  /** Композиция под адаптивную иконку (duopulse-256, жалоба «внутри маленькая,
   *  движок DuoPulse как бы вмонтирована»): иконка сайта — В ПОЛНЫЙ РАЗМЕР
   *  безопасной зоны (2/3 канвы 432 = 288 px — лаунчер маскирует край,
   *  «полный размер» как у установленных Chrome), характерный значок
   *  DuoPulse — малый бейдж-круг с пульсом в нижне-правом углу ПОВЕРХ
   *  логотипа сайта. Подложка --bg-surface — под прозрачными иконками
   *  (launchers маскируют края, прозрачность отдала бы чёрный лаунчера).
   *  Canvas 432 px — как 108dp × 4x (xxxhdpi), система масштабирует сама. */
  private fun composeIcon(act: Context, src: Bitmap): Bitmap {
    val bmp = adaptiveCanvas()
    val c = Canvas(bmp)
    c.drawColor(Color.parseColor("#111d2b")) // --bg-surface
    val side = 432f * 2f / 3f // 288 — безопасная зона адаптивной иконки
    val scale = minOf(side / src.width, side / src.height)
    val w = src.width * scale
    val h = src.height * scale
    c.drawBitmap(
      src, null,
      RectF((432f - w) / 2f, (432f - h) / 2f, (432f + w) / 2f, (432f + h) / 2f), null)
    pulseBadge(act, c)
    return bmp
  }

  /** Характерный значок DuoPulse — пульс логотипа (ic_launcher_foreground)
   *  в тёмном круге с неоновым ободком, нижне-правый угол зоны: центр на
   *  диагонали безопасного круга (радиус 144), бейдж r=46 целиком внутри
   *  зоны — лаунчер его не срежет, а поверх иконки сайта он читается. */
  private fun pulseBadge(act: Context, c: Canvas) {
    val r = 46f
    val cx = 216f + (144f - r) * 0.7071f
    val cy = cx
    val plate = Paint(Paint.ANTI_ALIAS_FLAG)
    plate.color = Color.parseColor("#0a0e17") // --bg-base
    c.drawCircle(cx, cy, r, plate)
    plate.color = Color.parseColor("#BDFE4F") // --accent-neon
    plate.style = Paint.Style.STROKE
    plate.strokeWidth = r * 0.09f
    c.drawCircle(cx, cy, r - plate.strokeWidth / 2f, plate)
    // пульс — спрайт лаунчер-иконки DuoPulse: альфа-бокс до краёв (пустые
    // поля спрайта не сжимают знак), впритык в круг с полями, клип по кругу
    val fg = try {
      android.graphics.BitmapFactory.decodeResource(act.resources, R.mipmap.ic_launcher_foreground)
    } catch (e: Exception) {
      Log.d(TAG, "webapp-icon: пульс-спрайт не прочитан (${e.message}) — бейдж без знака")
      null
    }
    if (fg == null) return
    val box = opaqueBounds(fg) ?: return
    val inner = r * 2f * 0.82f // поле ~9% с каждой стороны под ободок
    val fit = minOf(inner / box.width(), inner / box.height())
    val bw = box.width() * fit
    val bh = box.height() * fit
    c.save()
    c.clipPath(android.graphics.Path().apply { addCircle(cx, cy, r, android.graphics.Path.Direction.CW) })
    c.drawBitmap(
      fg, android.graphics.Rect(box.left, box.top, box.right, box.bottom),
      RectF(cx - bw / 2f, cy - bh / 2f, cx + bw / 2f, cy + bh / 2f), null)
    c.restore()
  }

  /** Альфа-бокс спрайта (Rect непрозрачных пикселей) — знак пульса без
   *  пустых полей адаптивного foreground; пустой спрайт — null (бейдж-круг). */
  private fun opaqueBounds(b: Bitmap): android.graphics.Rect? {
    val w = b.width
    val h = b.height
    val px = IntArray(w * h)
    b.getPixels(px, 0, w, 0, 0, w, h)
    var l = w; var t = h; var r = -1; var bo = -1
    for (y in 0 until h) {
      val row = y * w
      for (x in 0 until w) {
        if (px[row + x] ushr 24 != 0) {
          if (x < l) l = x
          if (x > r) r = x
          if (y < t) t = y
          if (y > bo) bo = y
        }
      }
    }
    return if (r < 0) null else android.graphics.Rect(l, t, r + 1, bo + 1)
  }

  /** Буква-бейдж (фолбэк без иконки): как у закладок (duopulse-235) —
   *  акцентный круг + тёмная жирная буква, на подложке --bg-surface. */
  private fun badgeBitmap(name: String): Bitmap {
    val bmp = adaptiveCanvas()
    val c = Canvas(bmp)
    c.drawColor(Color.parseColor("#111d2b")) // --bg-surface
    val circle = Paint(Paint.ANTI_ALIAS_FLAG)
    circle.color = Color.parseColor("#BDFE4F") // --accent-neon
    c.drawCircle(432f / 2f, 432f / 2f, 132f, circle)
    val letter = name.trim().firstOrNull { it.isLetterOrDigit() }?.uppercaseChar() ?: '?'
    val text = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.parseColor("#0a0e17") // --bg-base
      textSize = 150f
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
      textAlign = Paint.Align.CENTER
    }
    val m = text.fontMetrics
    c.drawText(
      letter.toString(), 432f / 2f,
      432f / 2f - (m.ascent + m.descent) / 2f, text)
    return bmp
  }

  /** Итоговая иконка ярлыка: скачанная (композиция adaptive) или бейдж. */
  private fun shortcutIcon(act: Context, dataUrl: String?, name: String): Bitmap =
    dataUrl?.let { decodeIcon(it) }?.let { composeIcon(act, it) } ?: badgeBitmap(name)

  /** Запрос пиннинга + регистрация в webapps.json. UI-нить. */
  private fun pin(act: MainActivity, url: String, name: String, icon: Bitmap) {
    if (url.isEmpty()) return
    val id = webappId(url)
    saveRegistry(act, id, url, name)
    val supported = try {
      ShortcutManagerCompat.isRequestPinShortcutSupported(act)
    } catch (e: Exception) {
      Log.d(TAG, "webapp-pin: pinning не поддержан (${e.message})"); false
    }
    if (!supported) {
      Log.d(TAG, "webapp-pin: лаунчер без requestPinShortcut")
      Toast.makeText(act, "Лаунчер не поддерживает ярлыки", Toast.LENGTH_SHORT).show()
      return
    }
    val intent = Intent(act, MainActivity::class.java).apply {
      action = Intent.ACTION_MAIN
      putExtra(EXTRA_WEBAPP_URL, url)
    }
    // короткая подпись ярлыка ограничена системой (~50 символов) — длинные
    // имена сайтов режем, а не роняем пиннинг IllegalArgumentException'ом
    val label = if (name.length > 47) name.take(47) + "…" else name
    val info = try {
      ShortcutInfoCompat.Builder(act, id)
        .setShortLabel(label)
        .setLongLabel(name)
        .setIcon(IconCompat.createWithAdaptiveBitmap(icon))
        .setIntent(intent)
        .build()
    } catch (e: Exception) {
      Log.w(TAG, "webapp-pin: ярлык не собран ($e)")
      return
    }
    val ok = try {
      ShortcutManagerCompat.requestPinShortcut(act, info, null)
    } catch (e: Exception) {
      Log.w(TAG, "webapp-pin: запрос не ушёл ($e)"); false
    }
    Log.d(TAG, "webapp-pin: requestPinShortcut($id, $url, \"$name\") → $ok")
    Toast.makeText(
      act,
      if (ok) "Ярлык «$name» — подтвердите добавление"
      else "Ярлык «$name» не предложен лаунчером",
      Toast.LENGTH_LONG
    ).show()
  }

  /** webapps.json (filesDir): список установленных id/url/name — де-дуб и
   *  будущие листы; upsert по id (повторная установка — та же запись). */
  private fun saveRegistry(act: MainActivity, id: String, url: String, name: String) {
    try {
      val file = File(act.filesDir, "webapps.json")
      val arr = try {
        if (file.isFile) JSONArray(file.readText()) else JSONArray()
      } catch (e: Exception) {
        JSONArray() // битый файл — начинаем список заново
      }
      var found = false
      for (i in 0 until arr.length()) {
        val row = arr.optJSONObject(i) ?: continue
        if (row.optString("id") == id) {
          row.put("url", url)
          row.put("name", name)
          row.put("updated", System.currentTimeMillis())
          found = true
        }
      }
      if (!found) {
        val row = JSONObject()
        row.put("id", id)
        row.put("url", url)
        row.put("name", name)
        row.put("created", System.currentTimeMillis())
        arr.put(row)
      }
      file.writeText(arr.toString())
    } catch (e: Exception) {
      Log.d(TAG, "webapps.json: запись не взяла (${e.message})")
    }
  }
}

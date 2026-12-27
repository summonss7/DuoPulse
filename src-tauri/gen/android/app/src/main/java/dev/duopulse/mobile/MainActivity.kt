package dev.duopulse.mobile

import android.content.Intent
import android.content.res.Configuration
import android.os.Bundle
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  companion object {
    // duopulse-126: нативный web-оверлей (MobileWebHelper) добавляется в окно
    // активности — Application-контекста из JNI для этого мало, держим
    // активность и UI-webview Tauri (кнопка «▶ duo» открывает видео во
    // встроенном плеере через evaluateJavascript в нём).
    @Volatile var current: MainActivity? = null
    @Volatile var tauriWebView: WebView? = null
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    // duopulse-346: интерфейс всегда тёмный, а enableEdgeToEdge() без аргументов
    // выбирает вид системных панелей по системному «дню/ночи» — в дневном режиме
    // Android рисовал иконки статус-бара тёмными по тёмному фону (часы и
    // индикаторы были почти не видны). Панели прозрачные, иконки — светлые.
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT)
    )
    super.onCreate(savedInstanceState)
    current = this
    // duopulse-218: зонд фоновой музыки (веб-окна + MediaSession + сервис)
    MobileMediaHelper.start()
    // duopulse-119: PDF из «Открыть с помощью» (ACTION_VIEW) — холодный старт
    MobilePdfHelper.handle(this, intent)
    // duopulse-264: документы Word (.docx) из «Открыть с помощью» (ACTION_VIEW
    // application/vnd…wordprocessingml.document) — холодный старт
    MobileDocxHelper.handle(this, intent)
    // duopulse-179: видео из «Открыть с помощью» (ACTION_VIEW video/*)
    MobileVideoHelper.handle(this, intent)
    // duopulse-286: изображение из «Открыть с помощью» (ACTION_VIEW
    // image/*) — копия в cache/image, просмотрщик откроет web-оверлеем
    MobileImageHelper.handle(this, intent)
    // duopulse-250: ярлык «сайт как приложение» с главного экрана (explicit
    // intent + extra duopulse_webapp_url) — сразу web-оверлей в standalone
    MobileWebappsHelper.handle(this, intent)
  }

  override fun onDestroy() {
    if (current === this) {
      // duopulse-247: куки (входы Ютуба/Google и всех сайтов) переживают
      // смерть процесса — Chromium пишет их на диск лениво, без flush вход
      // «сегодня» терялся на убийстве приложения «завтра»
      try { CookieManager.getInstance().flush() } catch (e: Exception) { /* не смертельно */ }
      MobileFullscreen.dismiss()
      MobileWebHelper.destroy()
      // duopulse-218: веб-окна умирают вместе с активностью — музыку глушим
      MobileMediaHelper.shutdown()
      // duopulse-135: wry не вызывает WebView.destroy() — при «назад»-выходе
      // WebView умирает вместе с activity, и натив Chromium при detach лочит
      // уже разрушенный мьютекс (FORTIFY abort). Гасим явно, до super/onDestroy:
      // сначала снять с дерева видов, потом destroy (паттерн из доков WebView).
      tauriWebView?.let { wv ->
        tauriWebView = null
        (wv.parent as? android.view.ViewGroup)?.removeView(wv)
        wv.stopLoading()
        wv.destroy()
      }
      current = null
    }
    super.onDestroy()
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    tauriWebView = webView
    // duopulse-218: приоритет рендерера — как у приложения (фоновая музыка
    // держит процесс FGS-сервисом, рендерер наследует и не замерзает); щит
    // window-visibility — гасит GONE пока играет фоновая музыка
    MobileMediaHelper.bindRenderer(webView)
    MobileMediaHelper.shield(webView)
    // duopulse-134: HTML-fullscreen (кнопка «на весь экран»): сгенерированный
    // RustWebChromeClient гасит fullscreen-view; подменяем наследником с поддержкой
    webView.webChromeClient =
      MobileFullscreen.tauriChromeClient(this, (webView as RustWebView).id, webView)
    // duopulse-217: мост «полного экрана поворота» — фронтенд (класс
    // .m-rotate-full по ландшафту) дергает нативные панели/доворот экрана.
    // Регистрируем ДО загрузки страницы; методы приходят с фоновой нити
    // WebView — UI-работа в runOnUiThread у моста
    webView.addJavascriptInterface(UiBridge(), "DuopulseUi")
    // duopulse-267 (жалоба «не могу переименовать название закладки в
    // избранном»): edge-to-edge гасит windowSoftInputMode=adjustResize —
    // клавиатура накрывала нижние листы UI-страницы (поле и «Сохранить»
    // переименования уходили под IME; паттерн web-оверлея duopulse-256).
    // WebView — legacy-View: setPadding НЕ уменьшает вьюпорт Chromium
    // (проверено живым пробником: innerHeight не меняется) — потому режем
    // САМО окно layoutParams.height = родитель − IME (adjustResize руками):
    // Chromium видит resize, innerHeight падает, листы живут над клавиатурой
    androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(webView) { v, insets ->
      val ime = insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.ime()).bottom
      val lp = v.layoutParams
      if (ime > 0) {
        val parentH = (v.parent as? android.view.ViewGroup)?.height ?: 0
        if (parentH > ime && lp.height != parentH - ime) {
          lp.height = parentH - ime
          v.layoutParams = lp
        }
      } else if (lp.height != android.view.ViewGroup.LayoutParams.MATCH_PARENT) {
        lp.height = android.view.ViewGroup.LayoutParams.MATCH_PARENT
        v.layoutParams = lp
      }
      androidx.core.view.WindowInsetsCompat.CONSUMED
    }
    // duopulse-179: автовоспроизведение <video> без жеста ВНУТРИ WebView —
    // тап «Открыть с помощью» в файловом менеджере и так жест пользователя
    webView.settings.mediaPlaybackRequiresUserGesture = false
    // duopulse-122: document-start скрипт youtube-фреймов — загрузчик качает
    // медиа fetch'ем внутри youtube-документа (см. MobileDownloadHelper)
    MobileDownloadHelper.registerFetcher(webView)
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    // duopulse-217 (жалоба «переворачиваю телефон — не разворачивается»):
    // поворот в ландшафт при открытом видео — плеер на весь экран, обратно
    // в портрет — прежний вид; разворачивает фронтенд, панели гасит Kotlin
    MobileFullscreen.syncRotation()
  }

  // duopulse-218: уход в фон с играющей музыкой. Первая половина ДО super —
  // щит window-visibility поднимается до того, как окно уйдёт в GONE (в
  // super WryActivity гасит UI-webview, а за onPause окно скрывается и
  // Вид-система разносит событие вниз по дереву — Chromium глушит медиа);
  // вторая ПОСЛЕ — вернуть webview'ы из паузы и поднять foreground-сервис,
  // пока старт ещё разрешён (между onPause и onStop)
  override fun onPause() {
    val keep = MobileMediaHelper.onActivityPauseBegin()
    // duopulse-247: уход в фон — форсируем запись куки общего профиля
    // (системный WebView коммитит их на диск отложенно; убийство процесса
    // из кэша теряло свежие входы сайтов) — до super, пока окно живо
    try { CookieManager.getInstance().flush() } catch (e: Exception) { /* не смертельно */ }
    super.onPause()
    if (keep) MobileMediaHelper.onActivityPauseEnd()
  }

  override fun onResume() {
    super.onResume()
    MobileMediaHelper.onActivityResume()
    // duopulse-271 (п.3, «переименовал на Windows — на телефоне старое»):
    // возврат из фона — тихий круг синка закладок. «Открыл» DuoPulse из
    // недавних — это onResume, не рестарт: круг на старте не случился, а
    // фоновый воркер Android заморозил — переименования с десктопа лежали
    // в облаке, пока не откроешь экран закладок (268). Хук с троттлингом —
    // в UI-webview (mobile.ts), webview ещё не готов — тихо, стартовый
    // круг и так делает restore.
    try {
      tauriWebView?.evaluateJavascript(
        "window.__duopulseMobileSyncNow && window.__duopulseMobileSyncNow()", null)
    } catch (e: Exception) { /* не смертельно */ }
  }

  // duopulse-217: window.DuopulseUi из UI-webview (виден и кросс-доменным
  // фреймам страницы — поверхность намеренно минимальна и безвредна: панели
  // и ориентация). videoFullscreen — CSS-fullscreen поворота, setLandscape —
  // доворот по кнопке «на весь экран» плеера
  private class UiBridge {
    @JavascriptInterface
    fun videoFullscreen(on: Boolean) {
      val act = MainActivity.current ?: return
      act.runOnUiThread { MobileFullscreen.systemBars(act, on) }
    }

    @JavascriptInterface
    fun setLandscape(on: Boolean) {
      val act = MainActivity.current ?: return
      act.runOnUiThread { MobileFullscreen.landscapeLock(act, on) }
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    // duopulse-119: launchMode=singleTask — файл при живом приложении
    MobilePdfHelper.handle(this, intent)
    // duopulse-264: документы Word при живом приложении — так же
    MobileDocxHelper.handle(this, intent)
    // duopulse-179: видео при живом приложении — так же
    MobileVideoHelper.handle(this, intent)
    // duopulse-286: изображение при живом приложении — так же
    MobileImageHelper.handle(this, intent)
    // duopulse-250: ярлык «сайт как приложение» при живом приложении —
    // standalone-оверлей поверх текущего состояния
    MobileWebappsHelper.handle(this, intent)
  }

  // duopulse-171: SAF-пикер .conf профиля WireGuard (MobileVpnHelper) —
  // onActivityResult у TauriActivity не переопределён, requestCode свой
  @Deprecated("deprecated in AOSP; простой путь без activity-result API")
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    super.onActivityResult(requestCode, resultCode, data)
    MobileVpnHelper.onActivityResult(requestCode, resultCode, data)
    // duopulse-265: SAF «Сохранить как…» просмотрщика .docx (CreateDocument)
    MobileDocxHelper.onActivityResult(this, requestCode, resultCode, data)
  }
}

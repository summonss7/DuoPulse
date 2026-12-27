package dev.duopulse.mobile

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.app.DownloadManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.ActivityNotFoundException
import android.graphics.Color
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.content.pm.PackageManager
import android.text.InputType
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.SpannableString
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.text.style.StyleSpan
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewParent
import android.view.ViewTreeObserver
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.webkit.CookieManager
import android.webkit.HttpAuthHandler
import android.webkit.URLUtil
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.PopupWindow
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import java.net.URLEncoder
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.Profile
import androidx.webkit.ProfileStore
import androidx.webkit.UserAgentMetadata
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayInputStream

/*
 * Нативный web-оверлей (duopulse-126; переработка duopulse-139 по жалобе
 * «открываю страницы через поиск — интерфейс DuoPulse исчезает, ощущение
 * работы в Гугле, на видео подгружается реклама»; доработка duopulse-145
 * по жалобе «обновился — меню нет, только ссылка сверху, ощущение другой
 * программы»):
 *  - бренд: шапка КАК в мобильной ветке (.m-bar, два ряда: кнопки +
 *    омнибокс-поле с GO, токены темы из tokens.css: surface #111d2b, base
 *    #0a0e17, elevated #1d282b, акцент #BDFE4F), полоса прогресса загрузки;
 *  - меню «⋮» (duopulse-145, стиль .m-menu): Главная DuoPulse (хук
 *    __duopulseGoHome), обновить, вперёд, открыть в плеере duo, копировать
 *    ссылку, поделиться, открыть в системном браузере — страница выдачи
 *    управляется ИЗ DuoPulse, а не «ссылка сверху в другой программе»;
 *  - ссылки YouTube-видео (watch/shorts/live/youtu.be) не открываются
 *    страницей m.youtube со всей рекламой: видео сразу идёт во встроенный
 *    /embed-плеер с duo-субтитрами (evaluateJavascript → окно
 *    __duopulseOpenVideo UI-webview Tauri), оверлей прячется (НЕ
 *    разрушается — выдача живёт), системный «назад» возвращает к ней;
 *    SPA-навигации m.youtube (Navigation API — pushState не зовётся,
 *    см. duopulse-SPA-память проекта) ловит консоль-хук DPURL;
 *  - полный адблок (duopulse-144): shouldInterceptRequest спрашивает движок
 *    adblock-rs десктопа через JNI (EasyList + uBO + quick-fixes — списки
 *    качаются/кэшируются Core в profile/filters, тумблер в меню «⋮»),
 *    лёгкий хост-лист duopulse-139 (doubleclick, googlesyndication, …)
 *    остаётся фолбэком — движок выключен/собирается/сбой = прежнее
 *    поведение; косметика (hide-селекторы + скриптлеты) — JS-пейлоадом
 *    движка на onPageStarted/onPageFinished (evaluateJavascript).
 * Rust-команды mobile_web_open / mobile_web_close (src-tauri/src/mobile_web.rs)
 * валидируют схему и зовут один статический метод — как MobileOpenHelper;
 * исключения гасятся здесь и возвращаются строкой. Системный «назад» —
 * из плеера к выдаче / история WebView / исчерпана — закрыть.
 *
 * duopulse-156 (паритет базовых функций с десктопом):
 *  - клик по ссылке на файл качается системным DownloadManager (на десктопе
 *    файловые загрузки — duopulse-158): куки/UA сессии, прогресс в шторке
 *    уведомлений, сбой — фолбэк системным браузером;
 *  - HTTP Basic-auth (onReceivedHttpAuthRequest) — диалог логин/пароль,
 *    как auth.rs десктопа; прежде запрос молча падал;
 *  - onPageFinished репортит визит (window.__duopulseVisit в UI-webview
 *    Tauri → history.visit SQLite) — история посещений мобильной ветки.
 *
 * duopulse-165 (паритет 2/8 — пароли из форм): пейлоад детекта формы логина
 * (мобильный перенос content/passwords-fill.ts, источник — Rust include_str!)
 * инжектируется onPageFinished; сабмит уходит JS-интерфейсом DuopulsePass →
 * MobilePassNative (JNI, Core) — пароль минует консоль/logcat и UI-webview,
 * бар «Сохранить пароль?» решает Core (событие), запись — только «Сохранить».
 *
 * duopulse-166 (паритет 3/8 — автозаполнение): следом инжектируется пейлоад
 * mobile_pass_fill.js — иконка-ключ 🔑 у поля пароля (когда Core знает логины
 * сайта), тап → один аккаунт: заполнение сразу; несколько: этот нативный
 * нижний лист имён (БЕЗ паролей) → выбор → reveal по id в Core →
 * evaluateJavascript заполняет логин+пароль точечно (пароль живёт в памяти
 * мгновение). Инкогнито: Core отдаёт пустой список — иконок и заполнения нет.
 *
 * duopulse-191 (жалоба «поиск Ютуб → тап по Ютуб — браузер виснет»): органика
 * «Ютуб» в легаси-выдаче Google (WebView-клиенту достается именно она) ведёт
 * на youtube.com/?app=desktop — форс ДЕСКТОПНОГО Polymer-сайта, который вешает
 * WebView телефона бесконечным скелетоном и глушит рендерер («завис», иногда
 * «открывается в обрезанном виде»). UA оверлея мобильный — достаточно
 * выбросить app=desktop (open / shouldOverrideUrlLoading / onPageStarted —
 * редирект google.com/goto не проходит shouldOverride), YouTube сам отдаёт
 * m.youtube.com (проверено на эмуляторе: страница complete, рендерер жив).
 * Заодно: внешние схемы (market:, mailto:, tel:… — карточка приложения в
 * выдаче) прежде глотались молча (тап выглядел зависанием) — теперь уходят
 * системному ACTION_VIEW. Копирование ссылки (жалоба «нет возможности
 * скопировать»): кроме меню «⋮» — долгое нажатие адресного чипа.
 *
 * duopulse-202 (жалоба «при поиске информации открывается новый дизайн
 * браузера, не такой как идёт на старте»): шапка оверлея — ТОЧНОЕ зеркало
 * стартовой .m-bar мобильной ветки, прежний «свой» хром («‹» назад +
 * «✕» закрыть текстовыми кнопками + пассивный адрес-чип) читался другим
 * браузером. Теперь ряд 1 — «⌂» домой + логотип + «▶ duo» (контекстно,
 * стиль .m-duo-btn) + «⋮»; ряд 2 — омнибокс-ПОЛЕ (36dp, скругление 18,
 * текущий адрес, тап = выделение как в Chrome, правка на месте) + круглая
 * акцентная GO (.m-go). Навигация «назад» — системной кнопкой/жестом
 * (backCallback и прежде вёл историю WebView), закрытие — «⌂» (goHome)
 * и системным «назад» по исчерпании истории.
 *
 * duopulse-207 (доработка 202: «всё равно не все кнопки — нет звёздочки,
 * нет двух кнопок перед тремя точками; сделайте такое же окно, как при
 * старте, чтобы не менялось»): шапка — ПОЛНОЕ зеркало .m-bar старта.
 * Добавлены очки-инкогнито (перенос SVG-иконки .m-private-btn; тап — тот же
 * переключатель режима, что на старте: включение закрывает оверлей, он на
 * системном профиле WebView), «⬇» загрузки (на YouTube-видео — встроенный
 * плеер + лист аудио/видео/субтитров хуком __duopulseOpenVideoDownload,
 * прочая страница — тост-подсказка) и звёздочка закладки в строке адреса
 * (☆/★, тот же стор закладок, что у меню «⋮» и экрана ветки). Состав
 * рядов — как на старте с открытым видео: «⌂ логотип [очки] [▶ duo] [⬇] ⋮»
 * и «поле ☆ GO».
 *
 * duopulse-192 (доработка 191: «верхнее меню не такое, строка ввода адреса
 *  не кликабельна — со всеми сайтами из поиска; YouTube верни расширенную»):
 *  - тап по адресному чипу = омнибокс: чип сменяется полем ввода с текущим
 *    адресом, GO — URL-догадка (схема/домен/локальные — пара resolveMobileInput
 *    platform.ts) или поиск Google; YouTube-видео из ввода, как и клик по
 *    ссылке, забирает встроенный плеер;
 *  - «расширенный» YouTube — тумблером «Десктопный YouTube» в меню «⋮»
 *    (SharedPreferences duopulse_web, переживает рестарт): десктопный
 *    Polymer грузится с ДЕСКТОП-UA (вис 191 был у пары «десктопный сайт +
 *    мобильный UA»; с правильной парой главная грузится за секунды),
 *    m.youtube.com переписывается на www, серверный редирект goto ловится
 *    в onPageStarted UA-мисматчем → перезапрос.
 *
 * duopulse-210 (жалоба «мобильная версия не нравится, сбои поиска, окна
 * разные»): ДЕФОЛТ — десктопный YouTube (прошлый дефолт-выкл берёг от
 * «клина», корнем которого был НЕ десктопный сайт, а смена userAgentString
 * ГАСЯЩАЯ идущую навигацию — Android WebView останавливает загрузку на
 * смене UA; «клин 192» = UA застрял десктопным, каждый уход с YouTube
 * отменялся сбросом UA, см. loadWithUa). Теперь:
 *  - loadWithUa: каждое изменение UA сопровождается собственным перезапуском
 *    адреса (stopLoading + следующий такт UI-нити) — переходы
 *    google.com/goto → youtube (302, стартует мимо shouldOverride) и уход
 *    с YouTube обратно живы;
 *  - кнопка «⋮» — пункт «Мобильная версия YouTube»/«Десктопная версия
 *    YouTube» (переход на противоположную, жалобa: «кнопка перехода на
 *    мобильную»);
 *  - SPA-переход сайта YouTube на /watch (поиск внутри YouTube) ловит
 *    консоль-хук DPURL — видео забирает встроенный плеер, как клик по
 *    ссылке из выдачи Google (прежде — страница m/www.youtube в оверлее);
 *  - шапка — зеркальная старту и по ВИДУ иконок: ⌂/вкладки/⋮/★/→/щит —
 *    линейные Path-иконки (перенос SVG старта, как GlassesIcon), а не
 *    текстовые глифы; кнопка вкладок с бейджем — та же sheet-вкладок,
 *    «⬇» и щит VPN — по живому состоянию старта (хук __duopulseHeaderState).
 */
object MobileWebHelper {
  private const val TAG = "DuoPulseWeb"

  /** Настройки оверлея (duopulse-192): SharedPreferences — тумблеры шапки
   *  живут рядом с их UI, без JNI-моста в settings.json Core. */
  private const val PREFS = "duopulse_web"

  /** Сессия web-вкладок (duopulse-292): {url,title} каждой открытой страницы
   *  и активная — файл в filesDir профиля; переживает перезапуск приложения
   *  (force-stop/обновление), инкогнито её не пишет. */
  private const val SESSION_FILE = "webtabs-session.json"

  /** «Десктопный YouTube» (duopulse-192; duopulse-210 — дефолт ВКЛ по
   *  жалобе «мобильная версия вообще не нравится»): «клин 192», из-за
   *  которого дефолт держали выключенным, коренился в отмене навигации
   *  сменой userAgentString (см. loadWithUa), а не в десктопном сайте —
   *  с починенным перезапуском десктопный YouTube живёт в оверлее
   *  стабильно. Ключ ПЕРЕИМЕНОВАН (yt_desktop → yt_desktop2): у всех
   *  носителей старой сборки записан false — это был дефолт 192, а не
   *  осознанный выбор мобильной версии; чтение старого ключа оставило бы
   *  их на мобильной вопреки просьбе нового дефолта. Состояние переживает
   *  рестарт. */
  private const val PREF_YT_DESKTOP = "yt_desktop2"

  /** Дефолт режима YouTube (duopulse-210): десктопный сайт как в просьбе
   *  Артёма; переключение — пунктом «⋮» («Мобильная версия YouTube»). */
  private const val YT_DESKTOP_DEFAULT = true

  /** Хвосты рекламных/трекинговых хостов для лёгкого адблока (суффикс-матч
   *  по host подресурсов; главные фреймы не режем — сайт должен открыться).
   *  С duopulse-144 — фолбэк полного движка: решает первым adblock-rs,
   *  сюда попадает то, что движок не взял (выключен/собирается/сбой JNI). */
  private val AD_HOSTS = setOf(
    "doubleclick.net", "googlesyndication.com", "googleadservices.com",
    "adservice.google.com", "google-analytics.com", "googletagmanager.com",
    "adnxs.com", "criteo.com", "criteo.net", "scorecardresearch.com",
    "outbrain.com", "taboola.com", "moatads.com", "amazon-adsystem.com"
  )

  /** videoId ([\w-]{6,20}) — общий формат id YouTube. */
  private const val ID_RE = "[\\w-]{6,20}"

  /** Зонд «играет ли медиа на странице» (duopulse-218): незапауженный и
   *  незавершённый <video>/<audio> с начатым воспроизведением. */
  private const val MEDIA_PROBE =
    "(function(){var a=document.querySelectorAll('video,audio');" +
      "for(var i=0;i<a.length;i++){var m=a[i];" +
      "if(!m.paused&&!m.ended&&m.currentTime>0)return true}return false})()"

  /** Внешние схемы, которые отдаём системе безусловно (duopulse-191): карточка
   *  приложения в выдаче Google — market:// (Play Store), mailto:/tel: —
   *  почта/звонилка, мессенджеры. Остальные (javascript:, file:, blob:,
   *  data:, about:) не грузим и не отдаём — как прежде. duopulse-261
   *  расширил смысл: незнакомые схемы больше НЕ молча глотаются —
   *  deepLink() спрашивает систему, см. ниже. */
  private val EXTERNAL_SCHEMES = setOf(
    "market", "mailto", "tel", "sms", "geo", "tg", "whatsapp", "viber"
  )

  /** Схемы самого WebView (duopulse-261): их не грузим и НЕ отдаём системе —
   *  внутренние протоколы рендерера, посторонним приложениям не место. */
  private val WEBVIEW_SCHEMES = setOf(
    "about", "data", "blob", "javascript", "file", "filesystem",
    "content", "ws", "wss", "chrome", "view-source"
  )

  /** Рабочие поверхности DuoPulse (duopulse-261): Google и YouTube браузер
   *  ведёт сам — выдача SERP (google.com/url-редиректор и региональные
   *  google.tld), страницы YouTube и его короткие адреса, Google-логин
   *  (accounts.google.com, чистый UA duopulse-259). Chrome-приложение
   *  держит эти домены VERIFIED, и без исключения любой тап по результату
   *  поиска улетал бы из оверлея в чужой браузер — DuoPulse должен
   *  открывать их сам, как и прежде. Прочие верифицированные домены
   *  (diia.app, госпорталы, соцсети) — Chrome-паритет, их забирают
   *  приложения. */
  private fun duoSurface(host: String): Boolean =
    host == "youtu.be" || host.endsWith(".youtube.com") || host == "youtube.com" ||
      host == "google.com" || host.endsWith(".google.com") ||
      host.endsWith(".googlevideo.com") ||
      Regex("^google\\.[a-z]{2,3}(\\.[a-z]{2})?$").containsMatchIn(host)

  /** App Link по https-адресу (duopulse-261, duopulse-263): клик (hasGesture)
   *  по верифицированному чужому домену (Дія: diia.app из QR id.gov.ua) —
   *  запуск приложения. duopulse-263: прежний механизм ПЕРЕЧИСЛЯЛ кандидатов
   *  queryIntentActivities и запускал с setPackage — Package Visibility
   *  (Android 11+, targetSdk 30+) молча прятала от нас Дію (без <queries>
   *  видны только браузеры; <queries> со scheme-only НЕ матчит фильтры с
   *  конкретным host — проверено на эмуляторе API 36), перехват проваливался,
   *  WebView грузил diia.app и его JS уводил на Play Store «установите Дію»
   *  (жалоба duopulse-263: «дия открывается, но авторизация не проходит»).
   *  Видимость НЕ нужна для ЗАПУСКА: startActivity стартует и невидимые
   *  пакеты (developer.android.com/training/package-visibility/automatic).
   *  FLAG_ACTIVITY_REQUIRE_NON_BROWSER (API 30+): верифицированный домен
   *  система открывает напрямую (механизм App Links, как в Chrome); если
   *  кроме браузеров кандидатов нет — ActivityNotFoundException, остаёмся в
   *  оверлее и грузим адрес сами. Оконный редирект-шум не перехватываем
   *  (gesture-гейт, как прежде). true — перехвачено, WebView адрес не грузит. */
  private fun openAppLink(act: MainActivity, url: Uri, gesture: Boolean): Boolean {
    if (!gesture || Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return false
    val host = url.host?.lowercase() ?: return false
    // стенды/локальные страницы — не applicants
    if (host == "localhost" || host.endsWith(".localhost")) return false
    if (duoSurface(host)) return false
    val i = Intent(Intent.ACTION_VIEW, url)
      .addCategory(Intent.CATEGORY_BROWSABLE)
      .addFlags(Intent.FLAG_ACTIVITY_REQUIRE_NON_BROWSER)
    return try {
      act.startActivity(i)
      Log.d(TAG, "app-link: $host — приложение открыто (non-browser launch)")
      true
    } catch (e: ActivityNotFoundException) {
      Log.d(TAG, "app-link: $host — кроме браузеров никого, оверлей грузит сам")
      false
    } catch (e: Exception) {
      Log.d(TAG, "app-link: $host не открыт (${e.message})")
      false
    }
  }

  /** Deep link не-http схемы (duopulse-261): прежний белый список глотал
   *  «незнакомые» схемы приложений молча — тап выглядел мёртвым, сайт
   *  доставал свой фолбэк «установите приложение». Теперь:
   *   - intent://android-app:// парсится Intent.parseUri (браузерная
   *     безопасность: BROWSABLE, component/selector обнулены — страница не
   *     запускает произвольные активити); установлен — запуск, нет —
   *     browser_fallback_url, нет его — маркет пакета;
   *   - знакомые схемы (market/mailto/tel/…) — системный ACTION_VIEW, как
   *     прежде (duopulse-191);
   *   - прочие схемы (в т.ч. чужих приложений): системный ACTION_VIEW, если
   *     хоть одно приложение заявляет их browsable; нет приложения — тихо
   *     глотаем, сайт покажет свой фолбэк сам;
   *   - внутренние схемы WebView (about/data/blob/…) — глотаем без системы. */
  private fun deepLink(act: MainActivity, url: Uri) {
    val scheme = url.scheme?.lowercase() ?: return
    if (scheme in WEBVIEW_SCHEMES) return
    if (scheme == "intent" || scheme == "android-app") {
      try {
        val i = Intent.parseUri(url.toString(), Intent.URI_INTENT_SCHEME)
        i.addCategory(Intent.CATEGORY_BROWSABLE)
        i.component = null
        i.selector = null
        // duopulse-263: запуск без предрезолва — startActivity стартует и
        // невидимые пакету (Package Visibility резала resolveActivity, цель
        // «не установлена» была ложной для сторонних приложений)
        try {
          act.startActivity(i)
          return
        } catch (e: ActivityNotFoundException) { /* приложения нет — фолбэк */ }
        // приложение не установлено: фолбэк браузера, затем маркет пакета
        val fb = i.getStringExtra("browser_fallback_url")
        if (fb != null && (fb.startsWith("http://") || fb.startsWith("https://"))) {
          loadWithUa(fb)
          return
        }
        val pkg = i.`package`
        if (pkg != null) {
          val store = Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$pkg"))
            .addCategory(Intent.CATEGORY_BROWSABLE)
          try { act.startActivity(store) } catch (e: ActivityNotFoundException) { /* нет рынка */ }
        }
      } catch (e: Exception) {
        Log.d(TAG, "deep-link: intent:// не открыт (${e.message})")
      }
      return
    }
    if (scheme in EXTERNAL_SCHEMES) {
      try { act.startActivity(Intent(Intent.ACTION_VIEW, url)) }
      catch (e: Exception) { Log.d(TAG, "deep-link: $scheme не открыт (${e.message})") }
      return
    }
    val i = Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE)
    try {
      act.startActivity(i)
    } catch (e: ActivityNotFoundException) {
      Log.d(TAG, "deep-link: $scheme нет приложения — сайт увидит свой фолбэк")
    } catch (e: Exception) {
      Log.d(TAG, "deep-link: $scheme не открыт (${e.message})")
    }
  }

  private var overlay: FrameLayout? = null
  private var webView: WebView? = null
  private var duoBtn: Button? = null

  /** Инкогнито-оверлей (duopulse-211, жалоба «в режиме инкогнито все запросы
   *  перенаправляет в хром»): прежде режим выкидывал каждый адрес в системный
   *  браузер — теперь оверлей открывается на ИЗОЛИРОВАННОМ профиле WebView
   *  (куки/хранилища отдельны от основного профиля iframe-плеера). Имя
   *  профиля стабильно: остатки прошлой сессии (kill процесса) сносится
   *  deleteProfile перед createProfile — чистый старт. Системный WebView
   *  без MULTI_PROFILE (API<33 / старый рантайм) — общий профиль; следы
   *  чистит выход из режима (mobile_private_cleanup), куки на время
   *  сессии общие с плеером — честный деград, лучше Chrome. */
  private const val PRIVATE_PROFILE = "duopulse-private"

  /** Текущий оверлей — инкогнито (профиль назначается при создании WebView,
   *  смена режима у живого оверлея — пересборка, см. open). */
  private var privateMode = false

  /** androidx-профиль инкогнито-оверлея (null — общий профиль). */
  private var privateProfile: Profile? = null

  /** Очки-инкогнито шапки (duopulse-207): подсветка по состоянию режима. */
  private var glassesIcon: GlassesIcon? = null

  /** Кнопка вкладок шапки (duopulse-210 — зеркало старта): бейдж-счётчик
   *  обновляется из __duopulseHeaderState, тап — лист вкладок старта. */
  private var tabsBadge: TextView? = null

  /** Щит VPN шапки (duopulse-210): виден только при активном тоннеле —
   *  как индикатор .m-vpn-shield старта; тап — лист VPN. */
  private var shieldBtn: View? = null

  /** «⬇» загрузки шапки (duopulse-207): YouTube-видео — плеер + лист
   *  аудио/видео/субтитров, прочая страница — тост-подсказка. */
  private var musicBtn: Button? = null

  /** Звёздочка закладки в строке адреса (duopulse-207; иконка — 210): тот
   *  же стор закладок, что у меню «⋮» и экрана ветки. */
  private var starBtn: StarIcon? = null

  /** Омнибокс-поле адреса шапки (duopulse-202): всегда редактируемое,
   *  как на старте приложения, — показывает текущий URL, тап выделяет
   *  (ввод заменяет, как в Chrome), GO — переход/поиск. */
  private var addrEdit: EditText? = null

  /** Идёт правка адреса (= поле в фокусе): syncChrome не затирает ввод
   *  пользователя URL'ами загрузок. */
  private var addrEditing = false

  /** Дефолтный (мобильный) UA WebView, захвачен при build (duopulse-192):
   *  база для восстановления после десктопного YouTube и для номера Chrome
   *  в собираемом десктоп-UA. */
  private var defaultUa: String? = null

  /** Полоса прогресса загрузки под шапкой (duopulse-145). */
  private var progress: ProgressBar? = null

  /** Открытое меню «⋮» шапки (закрыть при teardown, duopulse-145). */
  private var menu: PopupWindow? = null
  /** Нижний лист выбора аккаунта автозаполнения (duopulse-166; закрыть при
   *  teardown — поверхность выбора исчезла вместе с оверлеем). */
  private var accountSheet: PopupWindow? = null
  /** Нижний лист выбора раздела новой закладки (duopulse-307) — тот же
   *  жизненный цикл: teardown сносит вместе с оверлеем. */
  private var bmPickSheet: PopupWindow? = null

  /** Оверлей спрятан за встроенным плеером (видео открыто из выдачи,
   *  duopulse-139): WebView жив, системный «назад» возвращает к выдаче. */
  private var hidden = false

  /** Standalone-режим «сайт как приложение» (duopulse-250): оверлей открыт
   *  ярлыком главного экрана (extra duopulse_webapp_url) — шапки нет,
   *  контент на весь экран. Сбрасывается на hide/teardown: режим не
   *  протекает в обычные сессии («назад» из плеера — прежний вид). */
  private var appMode = false

  /** Баннер «установить как приложение» (duopulse-256): низ оверлея. */
  private var suggestBar: View? = null

  /** Шапка оверлея (duopulse-250): appMode гасит её (GONE) — ряды
   *  кнопок/омнибокс/прогресс исчезают целиком, контент растягивается. */
  private var headerBox: LinearLayout? = null

  /** duopulse-253: вернуть оверлей на страницу выдачи при перехвате видео.
   *  Прежний wv.goBack() в onConsole отменялся паузой hide() сразу за ним
   *  (траверсал истории не доезжал), а отложенный откат в show() не доезжал
   *  из невидимого WebView — в обоих случаях «назад» из плеера возвращал на
   *  СТРАНИЦУ ВИДЕО с рекламным прероллом, а не к выдаче (жалоба «не могу
   *  открыть видео в новой отдельной вкладке» — видео играло в оверлее).
   *  Надёжный путь — прямая перезагрузка последней не-видео страницы
   *  списка истории: реальный document-load идёт и в спрятанном оверлее
   *  (прецедент reloadForProxy, duopulse-170), рутер YouTube ничего не
   *  может «оттолкнуть» — новый документ. Перезагрузив, подрезаем историю
   *  (onPageFinished): «назад» из выдачи не должен попадать на мёртвую
   *  watch-запись с рекламой. null — не-видео страницы нет; с duopulse-290
   *  состояние живёт в TabClient своей вкладки. */
  private fun rollbackToFeed(wv: WebView): String? {
    val c = clientOf(wv) ?: return null
    val list = wv.copyBackForwardList()
    val cur = list.currentIndex
    for (i in cur - 1 downTo 0) {
      val u = list.getItemAtIndex(i).url
      if (youTubeVideoId(u) == null) {
        Log.d(TAG, "rollback: перезагрузка выдачи $i←$cur ${u.take(80)}")
        c.rollbackLoaded = u
        wv.loadUrl(u)
        return u
      }
    }
    return null
  }

  /** Системный «назад»: оверлей спрятан — вернуться к выдаче; иначе история
   *  WebView; исчерпана — закрыть вкладку (последняя — оверлей, duopulse-290). */
  private val backCallback = object : OnBackPressedCallback(false) {
    override fun handleOnBackPressed() {
      if (hidden) {
        show()
        return
      }
      val wv = webView
      if (wv != null && wv.canGoBack()) {
        wv.goBack()
      } else {
        // duopulse-290: история исчерпана — закрывается ВКЛАДКА (сосед
        // становится активной); последняя — оверлей целиком
        val tab = activeTab()
        if (tab != null) closeTab(tab) else close()
      }
    }
  }

  /** videoId из ссылки YouTube (watch?v=, /shorts/, /live/, youtu.be) или
   *  null. Хост проверяем отдельно (duopulse-139): «watch?v=» в адресе
   *  выдачи Google — это запрос, а не видео. */
  private fun youTubeVideoId(u: Uri): String? {
    val host = u.host?.lowercase()?.removePrefix("www.") ?: return null
    val path = u.path ?: ""
    return when {
      host == "youtu.be" ->
        path.trimStart('/').split("/").firstOrNull()?.takeIf { it.matches(Regex(ID_RE)) }
      host == "youtube.com" || host.endsWith(".youtube.com") -> {
        val id = u.getQueryParameter("v")
        when {
          path == "/watch" && id != null -> id.takeIf { it.matches(Regex(ID_RE)) }
          else -> Regex("^/(?:embed|shorts|live)/($ID_RE)$").find(path)?.groupValues?.get(1)
        }
      }
      else -> null
    }
  }

  /** Строковая обёртка youTubeVideoId (битой строке — null: Uri.parse на
   *  мусоре даёт Uri с null-host; tryParse — API 30+, minSdk ниже). */
  private fun youTubeVideoId(url: String): String? {
    val u = try {
      Uri.parse(url)
    } catch (e: Exception) {
      return null
    }
    return youTubeVideoId(u)
  }

  /** Хост — главный сайт YouTube (без www, любые поддомены). */
  private fun youTubeHost(url: String): Boolean {
    val host = try {
      Uri.parse(url).host?.lowercase()?.removePrefix("www.")
    } catch (e: Exception) {
      null
    } ?: return false
    return host == "youtube.com" || host.endsWith(".youtube.com")
  }

  /** Тумблер «Десктопный YouTube» (duopulse-192; дефолт ВКЛ — duopulse-210):
   *  SharedPreferences. */
  private fun ytDesktop(ctx: Context): Boolean =
    try {
      ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        .getBoolean(PREF_YT_DESKTOP, YT_DESKTOP_DEFAULT)
    } catch (e: Exception) {
      YT_DESKTOP_DEFAULT
    }

  private fun setYtDesktop(ctx: Context, on: Boolean) {
    try {
      ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        .putBoolean(PREF_YT_DESKTOP, on).apply()
    } catch (e: Exception) {
      Log.d(TAG, "yt-desktop-pref: ${e.message}")
    }
  }

  /** Десктопный UA из дефлотного (duopulse-192): номер Chrome берём свой —
   *  возможности движка WebView соответствуют заявленной версии. */
  private fun desktopUa(base: String): String {
    val ver = Regex("Chrome/(\\d+)").find(base)?.groupValues?.get(1) ?: "130"
    return "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
      "(KHTML, like Gecko) Chrome/$ver.0.0.0 Safari/537.36"
  }

  /** Мобильный UA Chrome — сокращённая (reduced) строка, ровно как ходит
   *  настоящий Chrome с M110 (duopulse-285, доработка 259): маркеры
   *  «Version/4.0»/«wv» (жалоба 259 — «браузер не поддерживается и опасный»)
   *  в ней отсутствуют, ОС и модель заморожены («Android 10; K»), минорные
   *  версии Chrome отброшены — модель и полную сборку Chrome отдают только
   *  client hints (applyChromeIdentity). Прежняя «чистка» 259 (дефолтный
   *  WebView без маркеров) оставляла Build/<fingerprint> и полную версию —
   *  формы, которых живой Chrome не шлёт: Google пускал по ней на шаге email
   *  лишь на чистой репутации устройства, под нагрузкой — капча (замер стенда
   *  285); по Chrome-строке с согласованными хинтами вход стабилен.
   *  «Mobile» — как в базовой строке (телефоны), номер Chrome — свой. */
  private fun chromeMobileUa(base: String): String {
    val ver = Regex("Chrome/(\\d+)").find(base)?.groupValues?.get(1) ?: "130"
    return "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 " +
      "(KHTML, like Gecko) Chrome/$ver.0.0.0" +
      (if (base.contains(" Mobile Safari")) " Mobile" else "") + " Safari/537.36"
  }

  /** Полная версия Chrome движка (Chrome/x.y.z.w сырой строки WebView) —
   *  reduced-строка её не несёт, а sec-ch-ua-full-version обязан быть
   *  настоящей сборкой (duopulse-285). */
  private var chromeFull: String? = null

  /** Системные client hints движка — сняты ДО наших подмен: GREASE-бренд
   *  своей мажорной версии, платформа/модель устройства (duopulse-285). */
  private var systemUaMeta: UserAgentMetadata? = null

  /** Хосты цепочки входа/верификации Google (duopulse-247; набор и роль
   *  профиля — duopulse-285, см. uaFor). */
  private fun googleLoginHost(url: String): Boolean {
    val u = try {
      Uri.parse(url)
    } catch (e: Exception) {
      return false
    }
    val host = u.host?.lowercase() ?: return false
    return host == "accounts.google.com" || host == "myaccount.google.com" ||
      host == "consent.google.com" || host == "familylink.google.com" ||
      host == "accounts.youtube.com"
  }

  /** Целевой UA для адреса (duopulse-192): YouTube в «расширенном» режиме —
   *  десктопный (вис 191 был у пары «десктопный Polymer + мобильный UA»),
   *  всё прочее — дефолтный мобильный. duopulse-285 (жалоба «не могу зайти в
   *  аккаунт» — после фикса 279 «ничего не поменялось»): страницы входа
   *  Google — ТОЛЬКО мобильный профиль, в любом режиме. duopulse-247 перевёл
   *  их на десктопный UA ради «одной одежды» кук (выдача на
   *  accounts.google.com, использование на YouTube), но «Windows Chrome» из
   *  Android WebView Google отклоняет на шаге email детерминированно —
   *  /v3/signin/rejected?rrk=46 «браузер или приложение могут быть
   *  небезопасными» — при ЛЮБЫХ client hints (бисекция стенда 285: 7 вариантов
   *  метаданных, все rejected; настоящий Chrome того же устройства с той же
   *  подменой проходит, мобильный профиль WebView — проходит). Приложение по
   *  умолчанию в расширенном режиме — каждое обновление владельцу и «ничего
   *  не менялось». Куки мобильного входа YouTube-десктоп ожидает принимать
   *  без перепроверок (аналог «Полной версии сайта» Chrome, меняющей UA при
   *  живом входе); главная причина потери входов 247 была другая — снос кук
   *  инкогнито. */
  private fun uaFor(url: String, base: String): String =
    if (youTubeHost(url) && !googleLoginHost(url) && ytDesktopSafe())
      desktopUa(base) else base

  private fun ytDesktopSafe(): Boolean =
    MainActivity.current?.let { ytDesktop(it) } ?: true

  /** UA WebView не соответствует целевому для адреса (duopulse-192): адрес
   *  стартовал без нашего хука (серверный редирект) — сигналя перезапуску. */
  private fun uaMismatched(url: String, wv: WebView): Boolean {
    val base = defaultUa ?: return false
    return wv.settings.userAgentString != uaFor(url, base)
  }

  /** Загрузить адрес, при необходимости сменив UA (duopulse-210): смена
   *  userAgentString ГАСИТ идущую навигацию (Android WebView останавливает
   *  загрузку на изменении настройки — живой репро: клик органики YouTube
   *  из выдачи Google при десктоп-режиме «отскакивал» обратно к выдаче).
   *  Потому каждое изменение UA сопровождаем собственным перезапуском:
   *  stopLoading → смена UA → loadUrl на СЛЕДУЮЩЕМ такте UI-нити (новая
   *  навигация стартует уже с устоявшимся UA). UA не меняется — просто
   *  loadUrl. Второй проход идёт с совпавшим UA — цикла нет. */
  private fun loadWithUa(url: String) {
    val wv = webView ?: return
    loadWithUa(url, wv)
  }

  /** Тот же запуск в конкретной вкладке (duopulse-290): колбэки клиента
   *  приходят и от фоновых — их адреса грузятся в СВОЮ вкладку, не в
   *  активную. */
  private fun loadWithUa(url: String, wv: WebView) {
    // duopulse-294: Instagram без входа — публикация/«поделиться» грузится
    // эмбедом (адрес забран — грузится он сам, см. instagramRedirect)
    if (instagramRedirect(Uri.parse(url), wv, inside = false)) return
    val base = defaultUa ?: return
    tabOf(wv)?.url = url // вкладка с адресом — уже не «пустая» (duopulse-290)
    val target = uaFor(url, base)
    if (wv.settings.userAgentString == target) {
      wv.loadUrl(url)
      return
    }
    wv.stopLoading()
    wv.settings.userAgentString = target
    applyChromeIdentity(wv, target != base)
    Log.d(TAG, "ua-switch: ${target.take(60)}… ← ${url.take(80)}")
    wv.post { if (tabOf(wv) != null) wv.loadUrl(url) } // вкладка жива — грузим (duopulse-290)
  }

  /** duopulse-294 (жалоба «ввожу ссылку instagram.com/share/… — даже
   *  посмотреть не могу, хочет чтоб я залогинился»): публикация Instagram
   *  БЕЗ сессии грузится страницей-эмбедом — она показывает ролик, автора и
   *  подпись без входа и отдаёт адрес файла (<video src>, пейлоад
   *  page-video.js → «⬇ Скачать видео»). Почему так — шапка MobileInstagram.
   *  Правила: сессия есть (кука sessionid; инкогнито — всегда «нет») —
   *  обычная страница; публикация открыта ИЗНУТРИ Instagram (inside: «View
   *  more on Instagram» из эмбеда, переход по сайту) — не заворачиваем обратно
   *  (цикл); share-ссылка заворачивается всегда — её код публикации знает
   *  только oEmbed (фоновая нить; промолчал — один раз грузим как прежде).
   *  Ответ true — адрес забрали, вызывающий ничего не грузит. UI-нить. */
  private fun instagramRedirect(target: Uri, wv: WebView, inside: Boolean): Boolean {
    val scheme = target.scheme?.lowercase()
    if ((scheme != "https" && scheme != "http") || !MobileInstagram.isInstagramHost(target.host)) {
      return false
    }
    val path = target.path ?: ""
    if (path.contains("/embed")) return false // сам эмбед
    val post = MobileInstagram.postOf(target)
    val share = MobileInstagram.shareOf(target)
    if (post == null && share == null) return false
    val c = clientOf(wv)
    // адрес уже пробовали развернуть / пользователь явно ушёл с эмбеда —
    // грузим как есть (один раз: поле снимается здесь же)
    if (c?.instaSkip == target.toString()) {
      c.instaSkip = null
      return false
    }
    if (!privateMode && MobileInstagram.loggedIn()) return false
    if (post != null && share == null) {
      if (inside) {
        val from = wv.url ?: ""
        if (MobileInstagram.isInstagramHost(Uri.parse(from).host)) return false
      }
      Log.d(TAG, "instagram: без входа — эмбед /${post.first}/${post.second}")
      loadWithUa(MobileInstagram.embedUrl(target) ?: return false, wv)
      return true
    }
    val act = MainActivity.current ?: return false
    if (wv === webView) progress?.let { it.progress = 15; it.visibility = View.VISIBLE }
    Log.d(TAG, "instagram: share/${share} → oEmbed")
    c?.instaSkip = target.toString()
    Thread {
      val embed = MobileInstagram.resolveShare(target.toString())
      act.runOnUiThread {
        // вкладка могла закрыться, пока шёл oEmbed
        if (tabOf(wv) == null) return@runOnUiThread
        Log.d(
          TAG,
          "instagram: share → ${embed?.take(80) ?: "oEmbed промолчал — обычная страница"}",
        )
        if (embed != null) clientOf(wv)?.instaSkip = null
        loadWithUa(embed ?: target.toString(), wv)
      }
    }.start()
    return true
  }

  /** Chrome-идентичность оверлея на уровне client hints (duopulse-279,
   *  доработано в duopulse-285; жалоба «на мобильной версии не могу зайти в
   *  аккаунт» — интерстишл Google «браузер или приложение могут быть
   *  небезопасными»). duopulse-259 почистил строку UA, но WebView выдавал
   *  «вставленный браузер» брендом «Android WebView» в Sec-CH-UA — на проводе
   *  https и в navigator.userAgentData. Подменяет setUserAgentMetadata.
   *  Бисекция 285 (шаг email accounts.google.com на стенде, три исхода
   *  Google: вход / капча / rejected rrk=46) показала, что Google сверяет
   *  хинты между собой и с формой строки UA — «почти Chrome» не проходит:
   *  - GREASE-бренд зависит от мажора движка (Chrome 133 — «Not(A:Brand»;
   *    v=«99», у соседних мажоров другие пары); захардкоженная на 133 пара на
   *    WebView иной версии — несуществующий Chrome, rejected. Потому список
   *    берём СИСТЕМНЫЙ (getUserAgentMetadata до подмен) и меняем только имя
   *    «Android WebView» → «Google Chrome»; порядок — GREASE первым, как на
   *    проводе Chrome (GREASE первым при полной WebView-строке UA — rejected:
   *    форма UA и порядок брендов обязаны быть парой живого Chrome);
   *  - полная версия — настоящая сборка движка (reduced-строка её не несёт);
   *  - мобильный профиль: architecture/bitness пустые, как Chrome Android
   *    отдаёт на любых CPU (прежние «x86»/«arm» — чужое значение).
   *  Платформа согласована с профилем UA: мобильный — Android, «расширенный»
   *  (YouTube-десктоп) — Windows, как desktopUa.
   *  Заголовок X-Requested-With: <пакет> WebView шлёт всегда: allow-list API
   *  помечен в доке «no longer does anything» и движком игнорируется (замеры
   *  279/285: заголовок остаётся на проводе) — убрать нельзя; блокировкой
   *  входа он НЕ является (мобильный профиль проходит с ним). Вызов оставлен
   *  ради движков, где API ещё действует.
   *  Всё за WebViewFeature-гейтами: не поддержан — тихо пропускаем, деграда
   *  логируется. Вызывается при создании WebView (мобильный профиль) и на
   *  КАЖДОЙ смене UA (loadWithUa) — хинты обязаны соответствовать строке. */
  private fun applyChromeIdentity(wv: WebView, desktop: Boolean) {
    val s = wv.settings
    val major = Regex("Chrome/(\\d+)").find(s.userAgentString)?.groupValues?.get(1)
      ?: chromeFull?.substringBefore('.') ?: "133"
    val full = chromeFull ?: "$major.0.0.0"
    val sys = systemUaMeta
    try {
      if (WebViewFeature.isFeatureSupported(WebViewFeature.USER_AGENT_METADATA)) {
        val meta = UserAgentMetadata.Builder()
          .setBrandVersionList(chromeBrands(sys, major, full))
          .setFullVersion(full)
          .setPlatform(if (desktop) "Windows" else "Android")
          .setPlatformVersion(
            if (desktop) "15.0.0"
            else sys?.platformVersion?.takeIf { it.isNotEmpty() }
              ?: "${Build.VERSION.RELEASE}.0.0")
          .setArchitecture(if (desktop) "x86" else "")
          .setModel(
            if (desktop) ""
            else sys?.model?.takeIf { it.isNotEmpty() } ?: (Build.MODEL ?: ""))
          .setMobile(!desktop)
          .build()
        WebSettingsCompat.setUserAgentMetadata(s, meta)
        Log.d(
          TAG,
          "chrome-identity: hints ${if (desktop) "windows-desktop" else "android-mobile"} " +
            "Chrome/$major brands=${meta.brandVersionList.joinToString(",") { it.brand + "/" + it.majorVersion }} " +
            "full=$full arch=${meta.architecture}"
        )
      } else {
        Log.d(TAG, "chrome-identity: USER_AGENT_METADATA не поддержан — хинты остаются системными")
      }
    } catch (e: Exception) {
      Log.d(TAG, "chrome-identity-meta: ${e.message}")
    }
    try {
      if (WebViewFeature.isFeatureSupported(WebViewFeature.REQUESTED_WITH_HEADER_ALLOW_LIST)) {
        // на современных движках no-op (см. шапку) — ради тех, где действует
        WebSettingsCompat.setRequestedWithHeaderOriginAllowList(s, emptySet())
        Log.d(TAG, "chrome-identity: X-Requested-With allow-list применён " +
          "(движком игнорируется: заголовок на проводе остаётся, входу не мешает)")
      } else {
        Log.d(TAG, "chrome-identity: XRW allow-list не поддержан — заголовок остаётся")
      }
    } catch (e: Exception) {
      Log.d(TAG, "chrome-identity-xrw: ${e.message}")
    }
  }

  /** Список брендов как у Chrome (duopulse-285): GREASE — СИСТЕМНЫЙ (своя
   *  пара «бренд/версия» мажора движка, см. applyChromeIdentity), первым, как
   *  на проводе Chrome; «Android WebView» подменён «Google Chrome» с теми же
   *  версиями; Chromium — системный. Системных хинтов нет (старый движок) —
   *  прежняя захардкоженная пара Chrome 133 и версии из строки WebView. */
  private fun chromeBrands(
    sys: UserAgentMetadata?, major: String, full: String
  ): List<UserAgentMetadata.BrandVersion> {
    val list = sys?.brandVersionList.orEmpty()
    fun copy(b: UserAgentMetadata.BrandVersion, name: String = b.brand) =
      UserAgentMetadata.BrandVersion.Builder()
        .setBrand(name).setMajorVersion(b.majorVersion).setFullVersion(b.fullVersion).build()
    val chromium = list.firstOrNull { it.brand == "Chromium" }
    val grease =
      list.firstOrNull { it.brand != "Chromium" && it.brand != "Android WebView" && it.brand != "Google Chrome" }
        ?: UserAgentMetadata.BrandVersion.Builder()
          .setBrand("Not(A:Brand").setMajorVersion("99").setFullVersion("99.0.0.0").build()
    val chrome =
      chromium?.let { copy(it, "Google Chrome") }
        ?: UserAgentMetadata.BrandVersion.Builder()
          .setBrand("Google Chrome").setMajorVersion(major).setFullVersion(full).build()
    val chr =
      chromium
        ?: UserAgentMetadata.BrandVersion.Builder()
          .setBrand("Chromium").setMajorVersion(major).setFullVersion(full).build()
    return listOf(grease, chrome, chr)
  }

  /** navigator.platform как у Chrome (duopulse-285): настоящий Chrome Android
   *  на любом CPU пишет «Linux armv81», десктопный Windows — «Win32»; WebView
   *  отдаёт реальный («Linux aarch64»/«armv8l»/«x86_64»). Google читает его на
   *  шаге email: Chrome-строка UA + хинты при «чужом» navigator.platform —
   *  капча, при «Linux armv81» — вход (замер стенда 285). Document-start на
   *  всяком документе (и во фреймах), значение подбирает по активной строке
   *  UA документа — мобильный/десктопный профиль одного скрипта. */
  private fun installChromePlatform(wv: WebView) {
    try {
      if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
      val js = "(function(){try{var u=navigator.userAgent;" +
        "var p=/Windows NT/.test(u)?'Win32':(/Android/.test(u)?'Linux armv81':null);" +
        "if(p)Object.defineProperty(Navigator.prototype,'platform'," +
        "{get:function(){return p},configurable:true})}catch(e){}})()"
      WebViewCompat.addDocumentStartJavaScript(wv, js, setOf("*"))
    } catch (e: Exception) {
      Log.d(TAG, "chrome-identity: platform document-start не зарегистрирован (${e.message})")
    }
  }

  /** Адрес главного фрейма YouTube под режимом (duopulse-191/192):
   *  мобильный режим (тумблер выкл) — выбросить app=desktop: десктопный
   *  Polymer на мобильном UA вешает WebView скелетоном (191); «расширенный»
   *  (вкл, дефолт) — наоборот, m.youtube.com переписать на www (тот же сайт
   *  загрузится десктопной версией с десктоп-UA, см. loadWithUa). Страницы
   *  видео не трогаем (их забирает встроенный плеер). null — не трогать. */
  private fun youTubeModeUrl(url: String): String? {
    val u = try {
      Uri.parse(url)
    } catch (e: Exception) {
      return null
    }
    val host = u.host?.lowercase()?.removePrefix("www.") ?: return null
    if (host != "youtube.com" && !host.endsWith(".youtube.com")) return null
    if (youTubeVideoId(u) != null) return null
    if (ytDesktopSafe()) {
      if (host != "m.youtube.com") return null
      // m → www: расширенный режим грузит десктопный сайт (music и прочие
      // поддомены не трогаем — у них свои версии)
      return u.buildUpon().authority("www.youtube.com").build().toString()
    }
    if (!url.contains("app=desktop")) return null
    // пересборка без app=…: очищенный URL параметра не несёт — цикла нет
    val b = u.buildUpon().clearQuery()
    for (name in u.queryParameterNames) {
      if (name == "app") continue
      for (v in u.getQueryParameters(name)) b.appendQueryParameter(name, v)
    }
    return b.build().toString()
  }

  /** «Голый домен» без схемы (TLD с буквы) — пара BARE_DOMAIN platform.ts
   *  (отсекает «2.5»/«1.2.3.4.5» — это поиск; IP ловится отдельно). */
  private val BARE_DOMAIN =
    Regex("^[a-z0-9-]+(\\.[a-z0-9-]+)*\\.[a-z][a-z0-9-]*([/?#:].*)?$", RegexOption.IGNORE_CASE)

  /** IPv4-литерал ввода (порт/путь после хоста допустимы) — isIpv4Input. */
  private fun isIpv4Input(q: String): Boolean {
    val host = (q.split(Regex("[/?#]")).firstOrNull() ?: "")
      .replace(Regex(":\\d+$"), "")
    val parts = host.split(".")
    return parts.size == 4 &&
      parts.all { it.matches(Regex("\\d{1,3}")) && it.toInt() <= 255 }
  }

  /** IPv6-литерал в скобках (порт/путь допустимы) — IPV6_LITERAL. */
  private val IPV6_LITERAL =
    Regex("^\\[[0-9a-f:.]+\\](:\\d+)?([/?#].*)?$", RegexOption.IGNORE_CASE)

  /** Ввод «URL (догадка схемы) или поиск» — мобильная пара resolveMobileInput
   *  (platform.ts): http(s) — как есть; домен/localhost/IP — с догадкой схемы
   *  (локальные — http, роутеры почти всегда без TLS, duopulse-154); прочее —
   *  поиск Google (дефолт мобильной ветки, duopulse-085). */
  private fun resolveInput(q: String): String {
    if (q.startsWith("http://", true) || q.startsWith("https://", true)) return q
    val local = q.startsWith("localhost", true) &&
      (q.length == 9 || "/:?#".contains(q[9])) ||
      isIpv4Input(q) || IPV6_LITERAL.containsMatchIn(q)
    if (BARE_DOMAIN.containsMatchIn(q) || local) {
      return (if (local) "http://" else "https://") + q
    }
    return "https://www.google.com/search?q=" +
      URLEncoder.encode(q, "UTF-8")
  }

  /** Спрятать клавиатуру омнибокса (GO/teardown оверлея). */
  private fun hideKb() {
    addrEdit?.let {
      val imm = it.context
        .getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
      imm.hideSoftInputFromWindow(it.windowToken, 0)
    }
  }

  /** GO омнибокса (duopulse-192): разбор ввода, YouTube-видео — как клик
   * по ссылке во встроенный плеер, прочее — загрузка в оверлее. Фокус
   * снимаем — syncChrome пишет в поле адрес загрузки (duopulse-202). */
  private fun commitAddrEdit(raw: String) {
    hideKb()
    addrEdit?.clearFocus()
    val q = raw.trim()
    if (q.isEmpty()) return
    val target = resolveInput(q)
    youTubeVideoId(target)?.let { id ->
      openVideoInPlayer(id)
      return
    }
    // duopulse-210: смена UA (YouTube↔прочие) гасит идущую навигацию —
    // перезапуск адреса берёт на себя loadWithUa
    loadWithUa(target)
    focusContent() // duopulse-349: после GO фокус ввода — странице
  }

  /** Показ адреса и кнопок шапки — на каждой смене URL. Пока поле в
   *  фокусе (правка), ввод пользователя не затираем — только кнопки. */
  private fun syncChrome(url: String?) {
    if (!addrEditing) addrEdit?.setText(url ?: "")
    val hasVideo = url != null && youTubeVideoId(url) != null
    duoBtn?.visibility = if (hasVideo) View.VISIBLE else View.GONE
    syncStar(url)
    syncHeaderState()
  }

  /** Живое состояние шапки старта (duopulse-210): вкладки/видео/VPN из
   *  UI-webview (хук __duopulseHeaderState mobile.ts) — состав ряда 1
   *  оверлея повторяет старт, а не живёт своей жизнью. */
  private fun syncHeaderState() {
    val tw = MainActivity.tauriWebView ?: return
    tw.evaluateJavascript(
      "window.__duopulseHeaderState ? window.__duopulseHeaderState() : null"
    ) { v ->
      if (v == "null" || v.isEmpty()) return@evaluateJavascript
      try {
        val o = org.json.JSONObject(v)
        val tabs = o.optInt("tabs", 0)
        val video = o.optBoolean("video", false)
        val vpn = o.optBoolean("vpn", false)
        tabsBadge?.let { b ->
          // как старта (tabs.ts): бейдж скрыт только при нуле вкладок
          if (tabs > 0) {
            b.text = if (tabs > 99) "99" else tabs.toString()
            b.visibility = View.VISIBLE
          } else {
            b.visibility = View.GONE
          }
        }
        // ⬇ — как старт: есть только при открытом видео (duopulse-210);
        // duopulse-294: и при видео самой страницы (Instagram-эмбед, хук DPVID)
        val pageVideo = webView?.let { clientOf(it) }?.pageVideo != null
        musicBtn?.visibility = if (video || pageVideo) View.VISIBLE else View.GONE
        shieldBtn?.visibility = if (vpn) View.VISIBLE else View.GONE
        // duopulse-212: след для смоука — переопрос шёл и с каким составом
        Log.d(TAG, "header-state: tabs=$tabs video=$video vpn=$vpn pageVideo=$pageVideo")
      } catch (e: Exception) {
        Log.d(TAG, "header-state: ${e.message}")
      }
    }
  }

  /** Звёздочка закладки (duopulse-207): состояние страницы — тот же стор,
   *  что у пункта меню «В закладки» и экрана закладок ветки (JNI
   *  MobileBookmarksNative); не-http (about:blank) — прячем, как старт
   *  прячет звёздочку без видео. */
  private fun syncStar(url: String?) {
    val b = starBtn ?: return
    val trusted = url?.takeIf { it.startsWith("http") }
    if (trusted == null) {
      b.visibility = View.GONE
      return
    }
    b.visibility = View.VISIBLE
    val on = MobileBookmarksNative.has(trusted)
    b.setOn(on)
    b.contentDescription = if (on) "Убрать из избранного" else "В избранное"
  }

  /** Звёздочка шапки и пункт «В закладки» меню (duopulse-307, жалоба «не
   *  даёт выбрать раздел — добавляет сразу в общий, сделай как на windows-
   *  версии»): закладанная страница — убрать, незакладанная — шит выбора
   *  раздела (мини-меню звёздочки десктопа). */
  private fun toggleStarOrPick(act: MainActivity, url: String, title: String) {
    if (MobileBookmarksNative.has(url)) {
      MobileBookmarksNative.toggle(url, title) // закладана → снимает
      syncStar(url)
      refreshBookmarkBar() // duopulse-290: строка закладок шапки — живая
      Toast.makeText(act, "☆ Убрано из закладок", Toast.LENGTH_SHORT).show()
      return
    }
    showBookmarkPicker(act, url, title)
  }

  /** Применить выбор шита (и «создать группу → добавить»): пишет в Core,
   *  звёздочка/строка закладок шапки и строка старта перерисовываются,
   *  тост подтверждает раздел (как у меню звёздочки десктопа). */
  private fun bookmarkAdded(act: MainActivity, url: String, title: String, name: String, id: Long) {
    val on = MobileBookmarksNative.add(url, title, id)
    syncStar(url)
    refreshBookmarkBar() // duopulse-290: чип/строка — сразу; пинг перечитает и старт
    Toast.makeText(
      act,
      if (on) "★ Добавлено в «$name»" else "Закладка не добавлена",
      Toast.LENGTH_SHORT
    ).show()
  }

  /** Строка дерева шита: группа + глубина (1 — корень). */
  private class PickRow(val id: Long, val name: String, val depth: Int, val isDefault: Boolean)

  /** Колонка детей уровня l (1 — корень; l = depth − 1 строки — её собственный
   *  уголок) тянется и через строку i (duopulse-309): после строки у предка
   *  этого уровня есть ещё ребёнок. Первый более поздний пункт с глубиной
   *  ≤ l + 1 — его и смотрим: равен l + 1 — ветка продолжается («├»),
   *  мельче — закрылась («└»). */
  private fun pickGuideContinues(rows: List<PickRow>, i: Int, l: Int): Boolean {
    for (j in i + 1 until rows.size) {
      val d = rows[j].depth
      if (d <= l + 1) return d == l + 1
    }
    return false
  }

  /** Пометка дефолтного раздела: текст тот же, что у DOM-шита ветки и прежде
   *  ({name} (по умолчанию) — по нему шит находят стенды 290/294/307), но
   *  акцентом и мельче имени (duopulse-309). */
  private fun pickDefaultLabel(name: String): CharSequence {
    val s = SpannableString("$name (по умолчанию)")
    val a = name.length
    s.setSpan(ForegroundColorSpan(Color.argb(200, 189, 254, 79)), a, s.length,
      Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    s.setSpan(RelativeSizeSpan(0.78f), a, s.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    return s
  }

  /** Иконка строки дерева (duopulse-309): залитая звезда у дефолтного
   *  раздела (ею и закладаем — ☆ шапки), папка — у остальных. Canvas без
   *  ресурсов: папка — скруглённые корпус и язычок. */
  private class PickIcon(context: Context, private val star: Boolean) : View(context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val path = Path()

    init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }

    override fun onDraw(c: Canvas) {
      val w = width.toFloat()
      val h = height.toFloat()
      if (w <= 0f || h <= 0f) return
      if (star) {
        paint.color = Color.parseColor("#BDFE4F") // --accent-neon
        val cx = w / 2f
        val cy = h / 2f
        val ro = minOf(w, h) / 2f
        path.reset()
        for (k in 0 until 10) {
          val ang = Math.toRadians(-90.0 + 36.0 * k) // первый луч — вверх
          val r = if (k % 2 == 0) ro else ro * 0.46f
          val x = cx + r * Math.cos(ang).toFloat()
          val y = cy + r * Math.sin(ang).toFloat()
          if (k == 0) path.moveTo(x, y) else path.lineTo(x, y)
        }
        path.close()
        c.drawPath(path, paint)
        return
      }
      val r = minOf(w, h) * 0.2f
      paint.color = Color.parseColor("#c6d2e6") // язычок — светлее корпуса
      path.reset()
      path.addRoundRect(RectF(0f, 0f, w * 0.52f, h * 0.64f), r * 0.7f, r * 0.7f, Path.Direction.CW)
      c.drawPath(path, paint)
      paint.color = Color.parseColor("#9db1d0")
      path.reset()
      path.addRoundRect(RectF(0f, h * 0.22f, w, h), r, r, Path.Direction.CW)
      c.drawPath(path, paint)
    }
  }

  /** Левая колонка строки дерева (duopulse-309): направляющие вложенности —
   *  вертикали под предками, у которых есть ещё дети ниже (cont), и уголок
   *  своей строки («├» с братом ниже, «└» — последний). Отступ — настоящая
   *  ширина колонки (step на уровень), линии — оттенок иконки папки. */
  private class PickGuides(context: Context, private val step: Int, off: Int,
    private val cont: BooleanArray, private val last: Boolean) : View(context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.argb(125, 157, 177, 208)
      strokeWidth = context.resources.displayMetrics.density * 1.5f
    }
    private val x0 = off + paint.strokeWidth / 2f

    init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }

    override fun onDraw(c: Canvas) {
      val h = height.toFloat()
      val cy = h / 2f
      for (k in cont.indices) {
        if (cont[k]) c.drawLine(x0 + k * step, 0f, x0 + k * step, h, paint)
      }
      val x = x0 + cont.size * step
      c.drawLine(x, 0f, x, if (last) cy else h, paint)
      c.drawLine(x, cy, width.toFloat(), cy, paint)
    }
  }

  /** Нативный нижний лист выбора РАЗДЕЛА новой закладки (duopulse-307):
   *  что закладаем — заголовок страницы и адрес (duopulse-187, как мини-меню
   *  десктопа), дерево групп, «Новая группа…» с диалогом ввода; пометка
   *  дефолта — как DOM-шит ветки ({name} (по умолчанию)). Стиль — m-sheet
   *  мобильной ветки (лист аккаунтов duopulse-166).
   *
   *  duopulse-309 (жалоба «нет скроллинга — вниз не пройти и в нужный раздел
   *  не добавить; вложенность не видно, что к чему относится»): список был
   *  плоским LinearLayout — длинное дерево обрезалось кромкой экрана, нижние
   *  группы и «Новая группа…» были недостижимы; вложенность — текстовым
   *  префиксом «· ». Теперь строки дерева — в ScrollView с потолком высоты
   *  (шапка и «Новая группа…» закреплены, до низа дерева — прокруткой, лист
   *  поднят над системной панелью), дерево — направляющими под родителями
   *  (│ ├ └), иконкой папки/звезды и отступом по глубине. */
  private fun showBookmarkPicker(act: MainActivity, url: String, title: String) {
    bmPickSheet?.dismiss()
    val wv = webView ?: return
    val raw = MobileBookmarksNative.groups()
    if (raw == null) {
      Toast.makeText(act, "Закладки недоступны", Toast.LENGTH_SHORT).show()
      return
    }
    val rows = try {
      val arr = org.json.JSONArray(raw)
      (0 until arr.length()).map { i ->
        val g = arr.getJSONObject(i)
        PickRow(g.getLong("id"), g.getString("name"),
          g.optInt("depth", 1).coerceIn(1, 9), g.optBoolean("isDefault", false))
      }
    } catch (e: Exception) {
      Log.w("DuoPulseWeb", "bookmarks-picker: битый JSON групп ($e)")
      return
    }
    val dm = act.resources.displayMetrics
    val dp = { v: Int -> (v * dm.density).toInt() }
    val ripple = TypedValue().let {
      act.theme.resolveAttribute(android.R.attr.selectableItemBackground, it, true)
      it.resourceId
    }

    val list = LinearLayout(act)
    list.orientation = LinearLayout.VERTICAL
    // duopulse-309: окно шита лежит до физической кромки экрана (оверлей
    // edge-to-edge) — нижняя строка обязана быть над системной панелью
    val navBottom = ViewCompat.getRootWindowInsets(wv)
      ?.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      ?.bottom ?: 0
    list.setPadding(dp(8), dp(10), dp(8), dp(12) + navBottom)
    list.background = GradientDrawable().apply {
      cornerRadii = floatArrayOf(
        dp(16).toFloat(), dp(16).toFloat(), dp(16).toFloat(), dp(16).toFloat(),
        0f, 0f, 0f, 0f) // скругление только сверху — лист у нижней кромки
      setColor(Color.parseColor("#1d282b")) // --bg-elevated
      setStroke(dp(1), Color.argb(64, 189, 254, 79))
    }
    val row = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
    fun divider() {
      val line = View(act)
      line.setBackgroundColor(Color.argb(36, 242, 247, 238))
      list.addView(line, LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT, dp(1)).apply {
        marginStart = dp(12)
        marginEnd = dp(12)
      })
    }

    // что закладаем (duopulse-187: строка-заголовок с именем и адресом);
    // duopulse-309: длинные имя/адрес режутся — шапка не вытесняет список
    val head = TextView(act)
    head.text = title.ifEmpty { url }
    head.setTextColor(Color.parseColor("#F2F7EE")) // --text-primary
    head.textSize = 14f
    head.maxLines = 2
    head.ellipsize = TextUtils.TruncateAt.END
    head.setPadding(dp(12), dp(4), dp(12), dp(2))
    list.addView(head, row)
    val addr = TextView(act)
    addr.text = url
    addr.setTextColor(Color.parseColor("#8a94a6")) // --text-secondary
    addr.textSize = 12f
    addr.maxLines = 1
    addr.ellipsize = TextUtils.TruncateAt.MIDDLE
    addr.setPadding(dp(12), 0, dp(12), dp(8))
    list.addView(addr, row)
    divider()

    // дерево групп: отступ и направляющие — геометрией строки (duopulse-309;
    // duopulse-151: глубина дерева), а не текстом; content-desc — путь к
    // разделу (TalkBack и стенды читают вложенность, а не отступ на глаз)
    val column = LinearLayout(act)
    column.orientation = LinearLayout.VERTICAL
    val step = dp(22)
    val path = ArrayList<String>(9)
    for ((i, r) in rows.withIndex()) {
      while (path.size >= r.depth) path.removeAt(path.size - 1)
      path.add(r.name)
      val item = LinearLayout(act)
      item.orientation = LinearLayout.HORIZONTAL
      item.gravity = Gravity.CENTER_VERTICAL
      item.minimumHeight = dp(48)
      item.setPadding(dp(12), dp(9), dp(12), dp(9))
      item.setBackgroundResource(ripple)
      item.isClickable = true
      item.contentDescription = path.joinToString(" › ") + (if (r.isDefault) " (по умолчанию)" else "")
      if (r.depth > 1) {
        val cont = BooleanArray(r.depth - 2) { k -> pickGuideContinues(rows, i, k + 1) }
        item.addView(PickGuides(act, step, dp(7), cont, !pickGuideContinues(rows, i, r.depth - 1)),
          LinearLayout.LayoutParams(step * (r.depth - 1), LinearLayout.LayoutParams.MATCH_PARENT))
      }
      item.addView(PickIcon(act, r.isDefault),
        LinearLayout.LayoutParams(dp(20), dp(20)).apply { marginEnd = dp(10) })
      val label = TextView(act)
      label.text = if (r.isDefault) pickDefaultLabel(r.name) else r.name
      label.setTextColor(Color.parseColor(if (r.depth > 1) "#cfd9e4" else "#F2F7EE"))
      label.textSize = if (r.depth > 1) 15f else 16f
      label.maxLines = 1
      label.ellipsize = TextUtils.TruncateAt.END
      item.addView(label, LinearLayout.LayoutParams(
        0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
      item.setOnClickListener {
        bmPickSheet?.dismiss()
        bookmarkAdded(act, url, title, r.name, r.id)
      }
      column.addView(item, LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
    }

    // duopulse-309: список прокручивается, шапка и «Новая группа…» — вне
    // прокрутки и всегда на экране (прежде плоский список обрезался кромкой
    // экрана). Потолок — половина экрана (и не больше «экран − 260 dp»);
    // короткое дерево лист не растягивает
    column.measure(
      View.MeasureSpec.makeMeasureSpec(dm.widthPixels - dp(16), View.MeasureSpec.EXACTLY),
      View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED))
    val cap = maxOf(dp(96), minOf(dm.heightPixels / 2, dm.heightPixels - dp(260)))
    val scroll = ScrollView(act)
    scroll.isVerticalScrollBarEnabled = true
    scroll.isScrollbarFadingEnabled = false // ползунок виден всегда
    scroll.isVerticalFadingEdgeEnabled = true
    scroll.setFadingEdgeLength(dp(28))
    scroll.overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
    scroll.clipToPadding = false
    scroll.setPadding(0, dp(4), 0, dp(4))
    scroll.addView(column, FrameLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
    list.addView(scroll, LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT, minOf(column.measuredHeight + dp(8), cap)))
    divider()

    val newG = TextView(act)
    newG.text = "Новая группа…"
    newG.setTextColor(Color.parseColor("#BDFE4F")) // --accent-neon, .m-sheet-new
    newG.textSize = 16f
    newG.gravity = Gravity.CENTER_VERTICAL
    newG.setPadding(dp(12), dp(13), dp(12), dp(13))
    newG.setBackgroundResource(ripple)
    newG.isClickable = true
    newG.setOnClickListener {
      bmPickSheet?.dismiss()
      val input = EditText(act).apply { hint = "Имя группы" }
      val box = LinearLayout(act).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(16), 0, dp(16), 0)
        addView(input)
      }
      AlertDialog.Builder(act)
        .setTitle("Новая группа")
        .setView(box)
        .setPositiveButton("Создать группу") { _, _ ->
          val name = input.text.toString().trim()
          if (name.isEmpty()) return@setPositiveButton
          val id = MobileBookmarksNative.makeGroup(name)
          if (id > 0) bookmarkAdded(act, url, title, name, id)
          else Toast.makeText(
            act, "Группа не создана: имя пустое или занято", Toast.LENGTH_SHORT).show()
        }
        .setNegativeButton(android.R.string.cancel, null)
        .show()
    }
    list.addView(newG, row)

    val popup = PopupWindow(list, LinearLayout.LayoutParams.MATCH_PARENT,
      LinearLayout.LayoutParams.WRAP_CONTENT, true)
    popup.setBackgroundDrawable(ColorDrawable())
    popup.isOutsideTouchable = true
    popup.elevation = dp(12).toFloat()
    popup.setOnDismissListener { bmPickSheet = null }
    bmPickSheet = popup
    popup.showAtLocation(wv, Gravity.BOTTOM, 0, 0)
  }

  /** Подсветка очков-инкогнито оверлея (duopulse-207): состояние режима —
   *  из UI-webview Tauri (хук __duopulsePrivateOn старта). */
  private fun queryPrivateState() {
    val tw = MainActivity.tauriWebView ?: return
    tw.evaluateJavascript(
      "window.__duopulsePrivateOn ? window.__duopulsePrivateOn() : false"
    ) { v -> glassesIcon?.setOn(v == "true") }
  }

  /** Тап «⬇» шапки оверлея (duopulse-207): YouTube-видео — открыть
   *  встроенным плеером и поднять лист загрузок (аудио/видео/субтитры)
   *  хуком __duopulseOpenVideoDownload, оверлей спрятать («назад» вернёт);
   *  прочая страница — тост-подсказка (кнопка видна всегда: шапка — зеркало
   *  старта и не «меняется», жалоба duopulse-207). */
  private fun openVideoDownload(id: String) {
    hide()
    MainActivity.tauriWebView?.evaluateJavascript(
      "window.__duopulseOpenVideoDownload && window.__duopulseOpenVideoDownload('$id')", null)
  }

  /** Текст пробы иконки (assets/duopulse/favicon-probe.js, duopulse-311);
   *  пустая строка — ассет не прочитан. Читается один раз. */
  private var faviconProbeCache: String = ""

  /** duopulse-311: текст пробы <link rel=icon> — один файл с десктопом
   *  (favicon::PROBE_JS включает его include_str!). */
  private fun faviconProbeJs(ctx: android.content.Context): String {
    if (faviconProbeCache.isEmpty()) {
      faviconProbeCache = try {
        ctx.assets.open("duopulse/favicon-probe.js")
          .use { it.readBytes().toString(Charsets.UTF_8) }
      } catch (e: Exception) { "" }
    }
    return faviconProbeCache
  }

  /** JSON-строка для evaluateJavascript (duopulse-156: визит в историю —
   *  URL/заголовок с кавычками и переводами строк не ломают JS-литерал). */
  private fun jsonStr(s: String): String {
    val sb = StringBuilder("\"")
    for (c in s) when {
      c == '"' -> sb.append("\\\"")
      c == '\\' -> sb.append("\\\\")
      c == '\n' -> sb.append("\\n")
      c == '\r' || c < ' ' -> {} // управляющие выкидываем
      else -> sb.append(c)
    }
    return sb.append("\"").toString()
  }

  @JvmStatic fun open(context: Context, url: String, mode: String): String {
    val act = MainActivity.current ?: return "error: активность не готова"
    act.runOnUiThread { openUi(act, url, mode) }
    return "opened"
  }

  /** Тело open() (duopulse-292 — вынесено для selectTab: первый выбор
   *  восстановленной вкладки материализует её тем же путём, что обычное
   *  открытие адреса). Только UI-нить. */
  private fun openUi(act: MainActivity, url: String, mode: String) {
    val root = act.findViewById<FrameLayout>(android.R.id.content) ?: return
    // duopulse-211: режим задаётся при создании (профиль WebView) — живой
    // оверлей другого режима пересобираем; на практике вход/выход из
    // инкогнито закрывает оверлей раньше (setIncognito → mobile_web_close)
    val wantPrivate = mode == "1"
    // duopulse-250: standalone-режим ярлыка «сайт как приложение» — шапка
    // гасится, контент на весь экран; сбрасывается на hide/teardown
    // (не протекает в обычные сессии)
    appMode = mode == MobileWebappsHelper.MODE_APP
    // duopulse-290: вкладка «извне» — картинка из системы (duopulse-286)
    // или приложение-ярлык; её закрытие не выталкивает соседнюю страницу
    val external = appMode || isExternalUrl(url)
    if (overlay != null && privateMode != wantPrivate) close()
    hidden = false
    var ov = overlay
    if (ov == null) {
      ov = build(act, root, wantPrivate)
    } else {
      // duopulse-290: адрес — НОВАЯ вкладка (прежде заменял страницу
      // единственного WebView: несколько страниц не жили одновременно);
      // пустая активная («Новая вкладка» из меню) принимает адрес в себя
      val cur = activeTab()
      if (cur == null || !isBlankTab(cur)) addWebTab(createWebTab(act, external))
    }
    headerBox?.visibility = if (appMode) View.GONE else View.VISIBLE
    // оверлей мог быть спрятан («домой», лист вкладок): активная вкладка
    // оживает, фоновые остаются на паузе
    webView?.onResume()
    for (t in webTabs) if (t.web !== webView) t.web.onPause()
    syncChrome(url)
    queryPrivateState()
    refreshBookmarkBar()
    // duopulse-191/192: адрес под режимом YouTube — мобильный срезает
    // app=desktop, «расширенный» держит десктоп (с десктоп-UA до запроса;
    // duopulse-210 — перезапуск/смена UA одной функцией)
    val target = youTubeModeUrl(url) ?: url
    loadWithUa(target)
    ov.visibility = View.VISIBLE
    // duopulse-349: показанный контент получает фокус ввода (клавиатура,
    // D-pad) без тапа по странице
    focusGuardBudget = FOCUS_GUARD_BUDGET
    focusContent()
    backCallback.isEnabled = true
    // duopulse-217: оверлей открыт поверх UI — полный экран поворота снять
    MobileFullscreen.syncRotation()
  }

  /** Виден ли web-оверлей пользователю (duopulse-217): спрятанный за
   *  встроенным плеером (hidden) не считается — решает видимость UI-webview
   *  для полного экрана поворота (MobileFullscreen.syncRotation). */
  @JvmStatic fun isOverlayShown(): Boolean = overlay != null && !hidden

  /** WebView оверлея для MobileWebappsHelper (duopulse-256: баннер установки
   *  живёт дольше его меты — клик «Установить» берёт ЖИВОЙ webview, а не
   *  успевший умереть за время показа баннера). */
  fun overlayWebView(): WebView? = webView

  /** Баннер «установить как приложение» (duopulse-256, жалоба «не писала мне
   *  уведомление установить как приложение хотя на хроме пишет»): сайт с
   *  манифестом после загрузки однократно предлагает установку — низ
   *  оверлея, как мини-инфобар Chrome. Решение и память (одноразовость,
   *  установленные хосты) — MobileWebappsHelper.suggest; «Установить» —
   *  его install (probe по клику + системный диалог пиннинга). */
  fun showInstallSuggest(name: String, onInstall: () -> Unit) {
    val act = MainActivity.current ?: return
    val ov = overlay ?: return
    hideInstallSuggest()
    val dp = { v: Int -> (v * act.resources.displayMetrics.density).toInt() }
    val bar = LinearLayout(act)
    bar.orientation = LinearLayout.HORIZONTAL
    bar.setPadding(dp(14), dp(8), dp(4), dp(8))
    bar.background = GradientDrawable().apply {
      cornerRadius = dp(18).toFloat()
      setColor(Color.parseColor("#1d282b")) // --bg-elevated
      setStroke(dp(1), Color.argb(64, 189, 254, 79)) // рамка .m-menu
    }
    bar.elevation = dp(8).toFloat()
    val label = TextView(act)
    label.text = "📦  «$name» можно установить как приложение"
    label.setTextColor(Color.parseColor("#F2F7EE")) // --text-primary
    label.textSize = 13f
    label.gravity = Gravity.CENTER_VERTICAL
    bar.addView(label, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
      .apply { marginEnd = dp(8); gravity = Gravity.CENTER_VERTICAL })
    fun pill(text: String, accent: Boolean): TextView {
      val t = TextView(act)
      t.text = text
      t.textSize = 13f
      t.typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
      t.gravity = Gravity.CENTER
      t.setPadding(dp(12), dp(6), dp(12), dp(6))
      t.setTextColor(if (accent) Color.parseColor("#0a0e17") else Color.parseColor("#F2F7EE"))
      t.background = GradientDrawable().apply {
        cornerRadius = dp(14).toFloat()
        setColor(if (accent) Color.parseColor("#BDFE4F") else Color.TRANSPARENT) // --accent-neon
        setStroke(dp(1), Color.argb(64, 189, 254, 79))
      }
      bar.addView(t, LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        .apply { marginEnd = dp(4); gravity = Gravity.CENTER_VERTICAL })
      return t
    }
    pill("Установить", true).setOnClickListener {
      hideInstallSuggest()
      onInstall()
    }
    pill("✕", false).setOnClickListener { hideInstallSuggest() }
    ov.addView(bar, FrameLayout.LayoutParams(
      FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT,
      Gravity.BOTTOM).apply {
      leftMargin = dp(10); rightMargin = dp(10); bottomMargin = dp(10)
    })
    suggestBar = bar
  }

  /** Убрать баннер подсказки установки (кнопки, новая страница, закрытие
   *  оверлея — teardown дочистит ссылку сам). */
  fun hideInstallSuggest() {
    val bar = suggestBar ?: return
    (bar.parent as? android.view.ViewGroup)?.removeView(bar)
    suggestBar = null
  }

  /** duopulse-349: фокус ввода — контенту оверлея. WebView берёт фокус окна
   *  только от тапа по странице (так просит Chromium), показ оверлея и жест
   *  прокрутки его не передают, а с моделью вкладок (duopulse-290) каждый
   *  новый адрес — НОВЫЙ WebView без фокуса, прежний уходит в GONE: клавиши
   *  внешней клавиатуры, D-pad/пульт и switch-access работали в оверлее
   *  только после тапа (document.hasFocus()=false — Enter по «▶» выдачи
   *  Google не открывал плеер, стенд google-video, проверка 8). Отдаём фокус
   *  активной вкладке при показе оверлея, смене вкладки и GO омнибокса;
   *  касание контента (steal) — и поверх правки омнибокса. Омнибокс в фокусе
   *  (пустая вкладка: клавиатура всплывает, как раньше) не перебиваем,
   *  спрятанный оверлей не трогаем. Фокус страницы подтверждается лесенкой
   *  ensurePageFocus (фокус вью — ещё не фокус страницы). */
  private fun focusContent(wv: WebView? = webView, steal: Boolean = false) {
    val ov = overlay ?: return
    if (wv == null || wv !== webView) return
    if (hidden || ov.visibility != View.VISIBLE) return
    if (!steal && addrEdit?.hasFocus() == true) return
    if (!wv.hasFocus()) {
      wv.requestFocus()
      Log.d(TAG, "focus: контенту — вью=${wv.hasFocus()} steal=$steal")
    }
    ensurePageFocus(wv)
  }

  /** duopulse-349: фокус вью — ещё не фокус страницы (Chromium хранит их
   *  раздельно): запрос в момент показа уходит раньше, чем у вкладки появляется
   *  рендер-виджет, и document.hasFocus() остаётся false — клавиши до страницы
   *  не доходят, пока её не коснутся (пробник стенда: тап и свайп фокусируют
   *  страницу, цикл фокуса окна и window.focus() — нет). Передачу подтверждаем
   *  лесенкой: страница без фокуса при сфокусированном вью — цикл clearFocus →
   *  requestFocus (настоящая передача фокуса будит AwContents); вью без фокуса
   *  (UI-webview старта под оверлеем забрал его сам) — запрос снова. Уже
   *  сфокусированную страницу не трогаем — без мигания. */
  private val pageFocusLadder = longArrayOf(0, 400, 1500, 4000)

  private fun focusableNow(wv: WebView): Boolean =
    wv === webView && !hidden && overlay?.visibility == View.VISIBLE &&
      addrEdit?.hasFocus() != true

  private fun ensurePageFocus(wv: WebView) {
    for (delay in pageFocusLadder) {
      wv.postDelayed({
        if (!focusableNow(wv)) return@postDelayed
        if (!wv.hasFocus()) {
          wv.requestFocus()
          return@postDelayed
        }
        wv.evaluateJavascript("document.hasFocus()") { v ->
          if (v == "true" || !focusableNow(wv) || !wv.hasFocus()) return@evaluateJavascript
          Log.d(TAG, "focus: страница без фокуса при сфокусированном вью — передача повторена")
          wv.clearFocus()
          wv.requestFocus()
        }
      }, delay)
    }
  }

  /** duopulse-349: страж фокуса — пока оверлей виден, фокус ввода окна живёт в
   *  нём. Система умеет вернуть фокус по умолчанию (restoreDefaultFocus — обход
   *  дерева от корня) UI-webview стартового экрана ПОД оверлеем: без события
   *  потери фокуса у вкладки и секундами позже её показа (холодный старт,
   *  закрытие вкладки — поймано стендом overlay-focus-smoke: +4,4 с после
   *  закрытия), когда лесенка уже отработала — клавиши печати уходили в
   *  невидимый стартовый экран. Фокус оказался вне оверлея — возвращаем
   *  контенту следующим тактом (в слушателе фокус не трогаем). Шапка оверлея
   *  (омнибокс, кнопки) фокус держит свободно, спрятанный оверлей не защищаем;
   *  бюджет — страховка от «пинг-понга» с вью, которые сами просят фокус в
   *  ответ на потерю (пополняется при показе оверлея и смене вкладки). */
  private var focusGuard: ViewTreeObserver.OnGlobalFocusChangeListener? = null
  private var focusGuardObserver: ViewTreeObserver? = null
  private const val FOCUS_GUARD_BUDGET = 3
  private var focusGuardBudget = FOCUS_GUARD_BUDGET

  private fun insideOverlay(v: View): Boolean {
    val ov = overlay ?: return false
    if (v === ov) return true
    var cur: ViewParent? = v.parent
    while (cur != null) {
      if (cur === ov) return true
      cur = cur.parent
    }
    return false
  }

  private fun detachFocusGuard() {
    val g = focusGuard ?: return
    focusGuardObserver?.takeIf { it.isAlive }?.removeOnGlobalFocusChangeListener(g)
    focusGuard = null
    focusGuardObserver = null
  }

  /** Показать спрятанный оверлей (системный «назад» из встроенного плеера):
   *  активная вкладка-плеер под ним уходит на паузу (__duopulseOverlayShown).
   *  duopulse-253: выдача к этому моменту уже перезагружена скрытой
   *  (rollbackToFeed при перехвате видео) — пользователь видит её сразу. */
  private fun show() {
    val ov = overlay ?: return
    hidden = false
    // duopulse-290: активная вкладка оживает, фоновые остаются на паузе
    for (t in webTabs) if (t.web !== webView) t.web.onPause()
    webView?.onResume()
    ov.visibility = View.VISIBLE
    focusGuardBudget = FOCUS_GUARD_BUDGET // duopulse-349: новый показ — новый бюджет
    focusContent() // duopulse-349: вернувшийся оверлей — фокус контенту
    backCallback.isEnabled = true
    // duopulse-250: шапка — по текущему режиму (после hide appMode уже
    // сброшен — обычный вид; прямое открытие без hide — standalone)
    headerBox?.visibility = if (appMode) View.GONE else View.VISIBLE
    // состояние шапки старта могло измениться, пока оверлей был спрятан
    // за плеером (открыто/закрыто видео, вкладки) — duopulse-210
    syncHeaderState()
    queryPrivateState()
    refreshBookmarkBar() // duopulse-290: строка закладок — зеркало старта
    MainActivity.tauriWebView?.evaluateJavascript(
      "window.__duopulseOverlayShown && window.__duopulseOverlayShown()", null)
    // duopulse-217: оверлей стал виден — полный экран поворота не нужен
    MobileFullscreen.syncRotation()
  }

  /** Спрятать оверлей за встроенным плеером (duopulse-139): выдача живёт —
   *  INVISIBLE (layout не меняем — UI Tauri под ним не перетасовывается),
   *  WebView на паузу (таймеры/аудио страницы). */
  private fun hide() {
    val ov = overlay ?: return
    hidden = true
    // duopulse-250: standalone-режим не протекает — прятание за плеером
    // возвращает оверлей к обычному виду со шапкой
    appMode = false
    headerBox?.visibility = View.VISIBLE
    for (t in webTabs) t.web.onPause() // duopulse-290: все вкладки
    ov.visibility = View.INVISIBLE
    // duopulse-349: спрятанная страница не держит фокус ввода — клавиши
    // достаются плееру/старту поверх; show() вернёт фокус контенту
    if (ov.hasFocus()) ov.clearFocus()
    backCallback.isEnabled = true
    // duopulse-217: плеер снова перед пользователем — ландшафт разворачивает
    MobileFullscreen.syncRotation()
  }

  /** Открыть видео во встроенном плеере мобильной ветки (tabs.open в
   *  mobile.ts через __duopulseOpenVideo) вместо страницы m.youtube с
   *  рекламой; оверлей прячем — «назад» вернёт к выдаче. */
  private fun openVideoInPlayer(id: String) {
    hide()
    MainActivity.tauriWebView?.evaluateJavascript(
      "window.__duopulseOpenVideo && window.__duopulseOpenVideo('$id')", null)
  }

  /** «Главная DuoPulse» из меню/кнопки «⌂» оверлея (duopulse-145): логика
   *  «домой» уже есть у кнопки «⌂» мобильной ветки — хук __duopulseGoHome в
   *  mobile.ts открывает новую вкладку и фокусирует omnibox; видео остаются
   *  в фоне. duopulse-290: страницы тоже — оверлей лишь прячется (прежде
   *  хук звал mobile_web_close, и все страницы гибли: «домой» был выходом
   *  из браузера, нескольких вкладок не получалось); медиа вкладок — на
   *  паузу: за стартовым экраном страницы не звучат. */
  private fun goHome() {
    if (!hidden) {
      for (t in webTabs) pauseTabMedia(t.web)
      hide()
    }
    MainActivity.tauriWebView?.evaluateJavascript(
      "window.__duopulseGoHome && window.__duopulseGoHome()", null)
  }

  /** «Закладки» из меню оверлея (duopulse-193): спрятать оверлей («назад»
   *  вернёт к странице) и открыть экран закладок мобильной ветки — прежде
   *  он был достижим только кнопкой со стартового экрана, из оверлея
   *  закладок было не достать. */
  private fun openBookmarksList() {
    hide()
    MainActivity.tauriWebView?.evaluateJavascript(
      "window.__duopulseShowBookmarks && window.__duopulseShowBookmarks()", null)
  }

  /** «Настройки DuoPulse» из меню оверлея (duopulse-193): полный лист
   *  настроек «⋮» мобильной ветки (поисковик, язык, аккаунт, VPN,
   *  обновления) — прежде из оверлея были доступны только тумблеры
   *  «Десктопный YouTube» и блокировщика. */
  private fun openSettings() {
    hide()
    MainActivity.tauriWebView?.evaluateJavascript(
      "window.__duopulseOpenSettings && window.__duopulseOpenSettings()", null)
  }

  /** «Копировать ссылку» из меню: буфер обмена + тост. */
  private fun copyUrl(act: MainActivity, url: String) {
    if (url.isEmpty()) return
    val cm = act.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    cm.setPrimaryClip(ClipData.newPlainText("DuoPulse URL", url))
    Toast.makeText(act, "Ссылка скопирована", Toast.LENGTH_SHORT).show()
  }

  /** «Поделиться…» из меню: системный chooser (ACTION_SEND). */
  private fun share(act: MainActivity, url: String) {
    if (url.isEmpty()) return
    val i = Intent(Intent.ACTION_SEND).apply {
      type = "text/plain"
      putExtra(Intent.EXTRA_TEXT, url)
    }
    act.startActivity(Intent.createChooser(i, "Поделиться ссылкой"))
  }

  /** «Открыть в браузере» из меню: системный ACTION_VIEW (как фолбэк
   *  mobile_open_url); браузера нет — честный тост, не падение. */
  private fun openInBrowser(act: MainActivity, url: String) {
    if (url.isEmpty()) return
    try {
      act.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
    } catch (e: android.content.ActivityNotFoundException) {
      Toast.makeText(act, "Браузер не найден", Toast.LENGTH_SHORT).show()
    }
  }

  /** Обёртка openInBrowser для мест без активности под рукой (фолбэк
   *  загрузчика файлов, duopulse-156). */
  private fun openInBrowserSafe(url: String) {
    val a = MainActivity.current ?: return
    openInBrowser(a, url)
  }

  /** Меню «⋮» шапки оверлея (duopulse-145): действия над страницей, стиль —
   *  .m-menu мобильной ветки (тёмный elevated-фон, акцентная рамка,
   *  скругление 16). Состав живой: «вперёд»/«плеер duo» — только когда есть
   *  смысл; тап вне — закрыть. */
  private fun showMenu(act: MainActivity, anchor: View) {
    val wv = webView ?: return
    menu?.dismiss()
    val url = wv.url ?: ""
    val video = youTubeVideoId(url)
    val items = mutableListOf<Pair<String, () -> Unit>>()
    items += "⌂  Главная DuoPulse" to { goHome() }
    // duopulse-290: новая вкладка оверлея — страницы больше не заменяют
    // друг друга; пустая вкладка ждёт адрес в омнибоксе
    items += "⧉  Новая вкладка" to { newBlankTab(act) }
    items += "★  Закладки" to { openBookmarksList() }
    // Страница — в закладки (duopulse-193): тот же стор, что у экрана
    // закладок ветки (JNI MobileBookmarksNative); ☆/★ — текущее состояние.
    // duopulse-307: добавление — через шит выбора раздела (как на Windows),
    // повторный выбор по закладанной странице снимает. Доверенный URL —
    // SPA-хук держит свежее.
    val pageUrl = trustedUrl(wv)
    if (pageUrl != null) {
      val starred = MobileBookmarksNative.has(pageUrl)
      items += (if (starred) "★" else "☆") + "  " +
        (if (starred) "Убрать из закладок" else "В закладки") to {
          toggleStarOrPick(act, pageUrl, wv.title ?: pageUrl)
        }
    }
    items += "⟳  Обновить страницу" to { wv.reload() }
    if (wv.canGoForward()) items += "›  Вперёд" to { wv.goForward() }
    if (video != null) items += "▶  Открыть в плеере duo" to { openVideoInPlayer(video) }
    // duopulse-294: видео самой страницы (Instagram без входа — эмбед):
    // адрес отдаёт пейлоад page-video.js, файл — в Movies/DuoPulse
    // (MobilePageVideo). Пункт — на страницах Instagram (пейлоад живой)
    val pageUri = try { Uri.parse(wv.url ?: "") } catch (e: Exception) { null }
    if (pageUri != null && MobileInstagram.isInstagramHost(pageUri.host)) {
      items += "⬇  Скачать видео" to { startPageVideoDownload(wv) }
      // эмбед → обычная страница Instagram (вход, профиль, комментарии):
      // один раз не заворачиваем обратно (instaSkip)
      val full = MobileInstagram.postUrl(pageUri)
      if ((wv.url ?: "").contains("/embed/") && full != null) {
        items += "↗  Открыть страницу Instagram" to {
          clientOf(wv)?.instaSkip = full
          loadWithUa(full, wv)
        }
      }
    }
    // Перевод всей страницы (duopulse-245, паритет десктопа 244): пейлоад
    // page-translate.js уже в документе (onPageFinished), begin — старт
    // перевода с последней выбранной целью (пейлоад покажет бар с селектом)
    items += "🌐  Перевести страницу…" to { beginPageTranslate(wv) }
    // Установить сайт как приложение (duopulse-250, этап 3/3 duopulse-243,
    // паритет десктопа 249): ярлык на главном экране (requestPinShortcut +
    // системный диалог) → standalone-режим. Подпись — имя из меты пейлоада
    // (probe на onPageFinished), нет меты — нейтральная; имя/иконку соберёт
    // сам install (probe по клику, фолбэки title/url)
    val webappName = MobileWebappsHelper.menuLabelSuffix()
    items += "📦  " + (webappName?.let { "Установить приложение «$it»" }
      ?: "Установить приложение") to { MobileWebappsHelper.install(act, wv) }
    items += "⧉  Копировать ссылку" to { copyUrl(act, url) }
    items += "↗  Поделиться…" to { share(act, url) }
    items += "⌘  Открыть в браузере" to { openInBrowser(act, url) }
    // Версия YouTube (duopulse-192; duopulse-210 — дефолт десктопная, пункт
    // называет ЦЕЛЬ перехода — «кнопка перехода на мобильную» из жалобы):
    // десктоп — десктопный сайт с десктоп-UA (мобильный UA + десктопный
    // Polymer = вис 191); мобильная — поведение 191 (app=desktop срезается,
    // m.youtube). Видео-страницы режим не касается — их всегда забирает
    // встроенный плеер duo
    val ytDesk = ytDesktop(act)
    items += (if (ytDesk) "▦" else "□") + "  " +
      (if (ytDesk) "Мобильная версия YouTube" else "Десктопная версия YouTube") to {
      val on = !ytDesk
      setYtDesktop(act, on)
      Toast.makeText(
        act,
        if (on) "YouTube — расширенная (десктопная) версия"
        else "YouTube — мобильная версия",
        Toast.LENGTH_SHORT
      ).show()
      // на YouTube — перечитать адрес уже в новом режиме (duopulse-210 —
      // UA-перезапуск одной функцией)
      val wv2 = webView
      if (wv2 != null && youTubeHost(wv2.url ?: "")) {
        val cur = wv2.url ?: ""
        val target = youTubeModeUrl(cur) ?: cur
        loadWithUa(target)
      }
    }
    // Тумблер полного блокировщика (duopulse-144): галка — состояние из
    // settings.json Core (переживает перезапуск); выкл = прежнее поведение
    // (лёгкий хост-лист duopulse-139)
    val adOn = MobileAdblockNative.adblockEnabled()
    items += (if (adOn) "✓" else "○") + "  Блокировщик рекламы" to {
      val on = !adOn
      MobileAdblockNative.setAdblockEnabled(on)
      Toast.makeText(
        act,
        if (on) "Блокировщик рекламы включён"
        else "Блокировщик выключен — остался лёгкий список",
        Toast.LENGTH_SHORT
      ).show()
      MobileAdblockNative.logStatus()
    }
    // Полные настройки приложения из оверлея (duopulse-193): оверлей
    // прячется («назад» вернёт к странице), лист «⋮» ветки открывается хуком
    items += "⚙  Настройки DuoPulse" to { openSettings() }

    val popup = menuPopup(act, items) { menu = null }
    menu = popup
    popup.showAsDropDown(anchor, 0, 0, Gravity.TOP or Gravity.END)
  }

  /** Косметика движка (duopulse-144, второй этап): JS-пейлоад (скриптлеты
   *  + hide-селекторы) собирается в Rust на фоновой нити (холодный расчёт
   *  до ~0,9 с — UI не подвешиваем), применяется в UI-нити оверлея
   *  evaluateJavascript'ом. Дедуп: тот же скрипт повторно не гоняем
   *  (onPageStarted + onPageFinished + SPA-повторы одного документа). */
  private fun injectCosmetic(wv: WebView, url: String) {
    if (!url.startsWith("http")) return
    Thread {
      val js = MobileAdblockNative.cosmeticFor(url) ?: return@Thread
      val c = clientOf(wv) ?: return@Thread
      if (js.isEmpty() || js == c.lastCosmetic) return@Thread
      val act = MainActivity.current ?: return@Thread
      act.runOnUiThread {
        // вкладка могла закрыться — живость проверяем по списку (duopulse-290:
        // косметика нужна и фоновым вкладкам)
        if (tabOf(wv) != null) {
          c.lastCosmetic = js
          wv.evaluateJavascript(js, null)
        }
      }
    }.start()
  }

  /** Сообщение консоль-хука DPURL (SPA-навигации m.youtube — Navigation API,
   *  shouldOverrideUrlLoading их не видит). Смена URL — обновить хром;
   *  переход на YouTube-видео — откатить SPA-навигацию (выдача остаётся под
   *  оверлеем) и открыть видео во встроенном плеере. duopulse-290: сообщение
   *  приходит из КОНКРЕТНОЙ вкладки — её клиент хранит дедуп и адрес, а
   *  шапку и перехват видео правит только активная. */
  private fun onConsole(msg: String, view: WebView) {
    // duopulse-236: клик по ролику YouTube в выдаче Google (пейлоад
    // google-video.js) — сразу во встроенный плеер, минуя плеер Google
    if (msg.startsWith("DPYT:")) {
      val id = msg.removePrefix("DPYT:")
      if (!hidden && view === webView && id.matches(Regex(ID_RE))) openVideoInPlayer(id)
      return
    }
    // duopulse-294: адрес видео страницы (пейлоад page-video.js, Instagram-
    // эмбед) — запомнить своей вкладке; активная показывает «⬇» шапки
    if (msg.startsWith("DPVID:")) {
      val c = clientOf(view) ?: return
      c.pageVideo = msg.removePrefix("DPVID:")
      if (view === webView && !hidden) syncHeaderState()
      return
    }
    // duopulse-308: повтор опроса подписи Дія.Підпис (пейлоад
    // diia-poll-retry.js, id.gov.ua) — журнал в logcat: фоновый сбой сети
    // пережит, алерт сайта не показан
    if (msg.startsWith("DPDIIA:")) {
      Log.d(TAG, "diia-poll: ${msg.removePrefix("DPDIIA:")}")
      return
    }
    // duopulse-323: сайт без своего фона — холст рисует пейлоад canvas-default
    if (msg.startsWith("DPCANVAS:")) {
      Log.d(TAG, "canvas-default: холст ${msg.removePrefix("DPCANVAS:")} (сайт без фона)")
      return
    }
    // duopulse-315: доклад преролл-детектора (пейлоад ad-learn.js, паритет
    // десктопа duopulse-314) — выучить хосты в Core: learned-движок режет
    // сеть без пересборки списков, правила в filesDir/profile/filters/
    // duopulse-learned.txt переживают рестарт. Инкогнито — БЕЗ записи в
    // профиль (как визит/проба иконки): доклады гасим.
    if (msg.startsWith("DPADLEARN:")) {
      if (privateMode) return
      val json = msg.removePrefix("DPADLEARN:")
      // duopulse-342: сайт доклада — адрес САМОГО WebView, а не поле JSON
      // (пейлоад исполняется в главном мире страницы — любой её скрипт может
      // прислать поддельный «DPADLEARN» от имени другого сайта). Core
      // применяет выученное правило только к страницам этого сайта.
      val trusted = try {
        org.json.JSONObject(json).put("page", view.url ?: "").toString()
      } catch (e: org.json.JSONException) {
        Log.d(TAG, "ad-learn: доклад не разобран")
        return
      }
      val n = MobileAdblockNative.learnHosts(trusted)
      Log.d(TAG, "ad-learn: +$n правил ($json)")
      return
      return
    }
    if (!msg.startsWith("DPURL:")) return
    val url = msg.removePrefix("DPURL:")
    // duopulse-290: дедуп и адрес — у клиента СВОЕЙ вкладки
    val c = clientOf(view) ?: return
    if (url == c.lastReportedUrl) return
    c.lastReportedUrl = url
    c.pageUrl = url // SPA-навигация: адрес для движка (нити загрузчика)
    tabOf(view)?.url = url
    if (view !== webView) return // фоновая вкладка шапку не трогает
    syncChrome(url)
    if (hidden) return
    youTubeVideoId(url)?.let { id ->
      // duopulse-253: вернуть выдачу ДО паузы (rollbackToFeed — прямая
      // перезагрузка, историю-траверсал гасили hide()/невидимость)
      rollbackToFeed(view)
      openVideoInPlayer(id)
    }
  }

  /** Перезагрузить страницу оверлея после смены прокси WebView
   * (duopulse-170, MobileProxyHelper): прокси действует на новые запросы —
   *  открытые страницы перечитываются уже через выбранный маршрут (все
   *  вкладки оверлея, duopulse-290). Вызовы
   * идут из колбэка ProxyController на UI-ните; скрытый оверлей тоже
   * перезагружаем — выдача обновится к возвращению. */
  @JvmStatic fun reloadForProxy() {
    val act = MainActivity.current ?: return
    act.runOnUiThread { for (t in webTabs) t.web.reload() } // все вкладки (duopulse-290)
  }

  // ── duopulse-218: фоновой музыке нужен доступ к WebView оверлея ────────

  /** Зонд «играет ли медиа на странице» (MobileMediaHelper): незапауженный
   *  <video>/<audio> топ-документа. Спрятанный за плеером оверлей — на
   *  намеренной паузе (hide), его не спрашиваем. Колбэк — на UI-нити. */
  fun probeMedia(cb: (Boolean) -> Unit) {
    val wv = webView
    if (wv == null || hidden) {
      cb(false)
      return
    }
    val act = MainActivity.current
    if (act == null) {
      cb(false)
      return
    }
    act.runOnUiThread {
      if (webView == null || hidden) cb(false)
      else webView?.evaluateJavascript(MEDIA_PROBE) { r -> cb(r == "true") }
    }
  }

  /** Заголовок страницы оверлея (сессия/уведомление фоновой музыки):
   *  геттер WebView — только UI-нить, вызовы MobileMediaHelper оттуда и идут. */
  fun mediaTitle(): String? {
    val wv = webView ?: return null
    return if (wv.url?.startsWith("http") == true) wv.title else null
  }

  /** Вернуть WebView оверлея из onPause при уходе в фон с играющей музыкой
   *  (duopulse-218): спрятанный за плеером остаётся на паузе (так задумано),
   *  видимый — играет дальше. */
  fun resumeForBackground() {
    if (hidden) return
    webView?.onResume()
  }

  /** Пауза всей медиа оверлея (кнопка «⏸» уведомления фоновой музыки). */
  fun pauseMedia() {
    val wv = webView ?: return
    val act = MainActivity.current ?: return
    act.runOnUiThread {
      webView?.evaluateJavascript(
        "(function(){document.querySelectorAll('video,audio')" +
          ".forEach(function(m){try{m.pause()}catch(e){})})()", null)
    }
  }

  /** Закрытие из Rust (mobile_web_close). Поверхность JNI у open/close общая
   *  — (Context, String, String) → String (jni_impl в mobile_web.rs: дескриптор
   *  один на оба метода): параметры у close не используются, но обязателены
   *  дескриптору. РЕГРЕСС duopulse-211 пойман смоуком duopulse-218: дескриптор
   *  стал трёхаргументным (режим инкогнито у open), а close остался
   *  двухаргументным — NoSuchMethodException на КАЖДОМ mobile_web_close
   *  («⌂ домой» и закрытие оверлея не работали с 0.1.93). До того — та же
   *  история с одним параметром (duopulse-145: выдача «воскресала» «назад»). */
  @JvmStatic fun close(context: Context, unused: String, unused2: String): String {
    val act = MainActivity.current ?: return "error: активность не готова"
    act.runOnUiThread { close() }
    return "closed"
  }

  /** Пинг «состав шапки старта изменился» (duopulse-212, mobile_web_header_ping
   *  из UI-webview): переопросить __duopulseHeaderState — бейдж вкладок/«⬇»/
   *  щит VPN оверлея обновляются без смены его адреса. Дескриптор тот же, что
   *  у open/close (Context, String, String) → String — параметры не нужны,
   *  но обязательны jni_impl в mobile_web.rs. СПРЯТАННЫЙ оверлей молчит:
   *  переопрос (evaluateJavascript) только у видимого — батарея. */
  @JvmStatic fun headerPing(context: Context, unused: String, unused2: String): String {
    val act = MainActivity.current ?: return "error: активность не готова"
    act.runOnUiThread {
      if (!hidden && overlay != null) {
        syncHeaderState()
        refreshBookmarkBar() // duopulse-290: строка закладок — зеркало старта
      }
      else Log.d(TAG, "header-ping: оверлей спрятан — переопроса нет (duopulse-212)")
    }
    return "ok"
  }

  /** Разобрать оверлей совсем (выход/закрытие): WebView destroy — память. */
  @JvmStatic fun destroy() {
    overlay?.let { ov ->
      val act = MainActivity.current
      if (act != null) act.runOnUiThread { teardown(act, ov) } else teardown(null, ov)
    }
  }

  private fun close() {
    val act = MainActivity.current ?: return
    val ov = overlay ?: return
    teardown(act, ov)
  }

  private fun teardown(act: MainActivity?, ov: FrameLayout) {
    MobileFullscreen.dismiss()
    detachFocusGuard() // duopulse-349: оверлей уходит — страж фокуса больше не нужен
    // оверлей закрылся — ожидающий кандидат пароля больше не актуален
    // (мобильный аналог on_tabs_changed десктопа, duopulse-165)
    MobilePassNative.resetPending()
    // duopulse-250: standalone-режим умирает вместе с оверлеем — следующее
    // открытие (обычное или ярлыком) начинает с чистого состояния
    appMode = false
    menu?.dismiss()
    menu = null
    accountSheet?.dismiss()
    accountSheet = null
    bmPickSheet?.dismiss() // duopulse-307: шит выбора раздела — тот же цикл
    bmPickSheet = null
    auxMenu?.dismiss()
    auxMenu = null
    backCallback.isEnabled = false
    backCallback.remove()
    if (addrEditing) hideKb() // клавиатура не должна пережить оверлей
    // duopulse-290: гасим ВСЕ вкладки (прежде — единственный WebView)
    val dead = ArrayList(webTabs)
    webTabs.clear()
    webView = null
    addrEdit = null
    addrEditing = false
    duoBtn = null
    glassesIcon = null
    musicBtn = null
    starBtn = null
    tabsBadge = null
    headerBox = null
    suggestBar = null // duopulse-256: баннер умирает вместе с оверлеем (removeAllViews)
    pageVideoPill = null // duopulse-294: пилюля загрузки — тоже
    pageVideoHide = null
    shieldBtn = null
    progress = null
    defaultUa = null
    chromeFull = null
    systemUaMeta = null
    hidden = false
    bmBarJson = null // duopulse-290: следующая сессия рисует строку закладок заново
    bmLine = null
    bmScroll = null
    pages = null
    // WebView.detach перед destroy (иначе окна/текстуры текут): сначала
    // снимаем оверлей с активити, потом гасим WebView
    (ov.parent as? FrameLayout)?.removeView(ov)
    ov.removeAllViews()
    for (t in dead) MobileMediaHelper.unshield(t.web)
    // duopulse-247: сессия оверлея могла поставить свежие куки (вход на
    // сайте) — форсируем запись до смерти WebView (ленивый коммит Chromium
    // терял их на убийстве процесса)
    try { CookieManager.getInstance().flush() } catch (e: Exception) { /* не смертельно */ }
    for (t in dead) {
      t.web.apply {
        stopLoading()
        loadUrl("about:blank")
        onResume() // teardown из спрятанного (onPause) состояния — убрать паузу перед destroy
        // слушателей и куки общего профиля не трогаем: он разделён с
        // iframe-плеером, инкогнито на деграде чистит его при выходе из
        // режима (mobile_private_cleanup)
        destroy()
      }
    }
    // Инкогнито-оверлей (duopulse-211): изолированный профиль снести —
    // закрытие приватной сессии следов не оставляет. Куки/хранилища чистим
    // НАПРЯМУЮ всегда: deleteProfile часто отказывает «in-use» — рендерер
    // отпускает профиль асинхронно после destroy(); сам профиль добьёт
    // отложенный ретрай (а если и он не успел — deleteProfile при следующем
    // входе, см. build)
    if (privateMode) {
      val profile = privateProfile
      privateProfile = null
      privateMode = false
      try {
        @Suppress("DEPRECATION") // профильная замена clearAll недоступна в androidx 1.14
        profile?.cookieManager?.removeAllCookies(android.webkit.ValueCallback { })
        profile?.webStorage?.deleteAllData()
      } catch (e: Exception) {
        Log.d(TAG, "private-profile: куки/хранилища (${e.message})")
      }
      try {
        ProfileStore.getInstance().deleteProfile(PRIVATE_PROFILE)
      } catch (e: Exception) {
        Log.d(TAG, "private-profile: deleteProfile (${e.message}) — ретрай")
        android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
          try {
            ProfileStore.getInstance().deleteProfile(PRIVATE_PROFILE)
          } catch (re: Exception) {
            Log.d(TAG, "private-profile: ретрай (${re.message}) — дочистит вход")
          }
        }, 1500)
      }
    }
    overlay = null
    // duopulse-290: лист вкладок старта узнаёт, что web-вкладок не стало
    if (act != null) pushWebTabs()
    // duopulse-217: оверлея больше нет — если ландшафт, вернуть полный экран
    // поворота видео (act null — активность умирает, синк не нужен)
    if (act != null) MobileFullscreen.syncRotation()
  }

  /** Клиент вкладки оверлея (duopulse-290). Прежде — анонимный клиент
   *  единственного WebView в build(), а состояние документа (адрес для
   *  движка адблока, дедуп косметики, откат выдачи duopulse-253, последний
   *  DPURL) — поля объекта: с вкладками документы смешивались бы, и колбэки
   *  фоновых страниц правили бы шапку активной. Теперь состояние живёт в
   *  экземпляре клиента, каждый колбэк работает со СВОИМ view; шапку
   *  (адрес, прогресс, «▶ duo», перехват видео) трогает только активная
   *  вкладка — страницы, загружающиеся в фоне, не дёргают UI. */
  private class TabClient(private val act: MainActivity) : WebViewClient() {
    /** Текущий URL страницы для движка (shouldInterceptRequest идёт с нити
     *  загрузчика WebView, где нельзя звать view.url — только UI-нить; поле
     *  пишется на onPageStarted/консоль-хуке и читается без лока — гонка
     *  безвредна: это лишь запасной источник запроса, Referer точнее). */
    @Volatile var pageUrl: String = ""

    /** Последний применённый косметический скрипт (дедуп между
     *  onPageStarted/onPageFinished и повторами на том же документе). */
    var lastCosmetic: String? = null

    /** duopulse-253: адрес выдачи, перезагруженной после перехвата видео —
     *  onPageFinished подрежет историю. null — не-видео страницы нет. */
    var rollbackLoaded: String? = null

    /** Последний URL консоль-хука DPURL — на повторы не реагируем. */
    var lastReportedUrl: String? = null

    /** duopulse-294: адрес видео страницы (консоль-хук DPVID пейлоада
     *  page-video.js — Instagram-эмбед); новая страница сбрасывает. */
    var pageVideo: String? = null

    /** duopulse-294: адрес Instagram, который НЕ заворачиваем в эмбед (один
     *  раз): oEmbed по share-ссылке уже пробовали либо пользователь явно
     *  ушёл с эмбеда пунктом меню. */
    var instaSkip: String? = null

    private fun isActive(view: WebView): Boolean = view === webView

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
      // всё открываем в оверлее (youtube/m.youtube/music.youtube — их
      // мобильные страницы); внешние протоколы не грузим
      val scheme = request.url.scheme?.lowercase() ?: return false
      if (scheme != "http" && scheme != "https") {
        // vnd.youtube://VIDEO (duopulse-261): это видео — DuoPulse играет
        // сам (встроенный плеер), а не отдаёт приложению YouTube; формат
        // opaque (vnd.youtube:ID?t=) и иерархический (vnd.youtube://ID)
        if (scheme == "vnd.youtube" || scheme == "vnd.youtube.launch") {
          val vid = request.url.host ?: request.url.schemeSpecificPart
          val m = Regex("^($ID_RE)([:?#].*)?$").find(vid ?: "")
          if (m != null) {
            if (isActive(view)) openVideoInPlayer(m.groupValues[1])
            return true
          }
        }
        // duopulse-191: знакомые приложению схемы (карточка приложения в
        // выдаче — market://, mailto:, tel:…) отдаём системе — прежде тап
        // молча пропадал и выглядел зависанием; отказ — тишина.
        // duopulse-261: и intent://, и незнакомые схемы приложений тоже —
        // deepLink() (см. выше), а не белый список
        deepLink(act, request.url)
        return true
      }
      if (request.isForMainFrame) {
        // duopulse-294: публикация/«поделиться» Instagram без входа — эмбед
        // (inside: переход изнутри Instagram обратно не заворачивается)
        if (instagramRedirect(request.url, view, inside = true)) return true
        // YouTube под режимом (duopulse-191/192): мобильный срезает
        // app=desktop, расширенный переписывает m → www — и грузим с
        // правильным UA (до запроса)
        youTubeModeUrl(request.url.toString())?.let { clean ->
          loadWithUa(clean, view)
          return true
        }
        // Переход на YouTube-видео с выдачи/другого сайта (duopulse-139) — не
        // страница m.youtube с рекламой, а сразу встроенный плеер
        // (duopulse-290: перехват — только активной вкладки; фоновая
        // страница не выкидывает пользователя на плеер)
        youTubeVideoId(request.url)?.let { id ->
          if (isActive(view)) openVideoInPlayer(id)
          return true
        }
        // App Link чужого приложения (duopulse-261): VERIFIED домен — Дія
        // из QR id.gov.ua и подобные; СВОЙ YouTube-перехват выше уже
        // забрал свои адреса, сюда доходит только то, что DuoPulse не
        // обрабатывает сам. Должен стоять РАНЬШЕ uaMismatched — тот
        // перезапускает адрес loadWithUa минуя shouldOverride, и чужое
        // приложение больше не получило бы свой запуск
        if (openAppLink(act, request.url, request.hasGesture())) return true
        // UA под цель до запроса (duopulse-192): youtube↔прочие сайты.
        // duopulse-210: смена UA гасит эту навигацию — забираем адрес себе
        // и перезапускаем уже с устоявшимся UA (loadWithUa своей вкладки)
        if (uaMismatched(request.url.toString(), view)) {
          loadWithUa(request.url.toString(), view)
          return true
        }
      }
      return false
    }

    override fun shouldInterceptRequest(
      view: WebView, request: WebResourceRequest
    ): WebResourceResponse? {
      // duopulse-286: локальные копии изображений («Открыть с помощью») —
      // страница-просмотрщик и байты из cache/image на псевдохосте
      // duopulseimage.localhost (MobileImageHelper.intercept); главную
      // навигацию тоже — это и есть просмотрщик. Фоновая нить: внутри
      // хелпера WebView-геттеров нет (как ниже — pageUrl, не view.url)
      MobileImageHelper.intercept(request)?.let { return it }
      // полный адблок (duopulse-144) + лёгкий фолбэк (duopulse-139):
      // решает движок adblock-rs (EasyList/uBO, тип запроса Core выводит
      // из URL/Accept); невырезанное проходит хвостовой хост-лист.
      // Главную навигацию не трогаем — сайт должен открыться.
      if (request.isForMainFrame) return null
      val url = request.url.toString()
      val headers = request.requestHeaders
      val referer = headers?.get("Referer") ?: headers?.get("referer") ?: ""
      val accept = headers?.get("Accept") ?: headers?.get("accept") ?: ""
      // pageUrl (не view.url!): shouldInterceptRequest — фоновая нить
      // загрузчика, WebView-геттеры там роняют процесс (поймано смоуком);
      // duopulse-290: адрес — СВОЕЙ вкладки (поле клиента)
      if (MobileAdblockNative.engineBlocks(url, pageUrl, referer, accept, false)) {
        Log.d(TAG, "adblock-engine: $url")
        return WebResourceResponse("text/plain", "utf-8", ByteArrayInputStream(ByteArray(0)))
      }
      val host = request.url.host?.lowercase() ?: return null
      if (AD_HOSTS.any { host == it || host.endsWith(".$it") }) {
        Log.d(TAG, "adblock: $host${request.url.path ?: ""}")
        return WebResourceResponse("text/plain", "utf-8", ByteArrayInputStream(ByteArray(0)))
      }
      return null
    }

    override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
      val active = isActive(view)
      // прогресс: страница грузится — полоса видна (100% погасит onProgress)
      if (active) progress?.let { it.progress = 5; it.visibility = View.VISIBLE }
      // duopulse-294: новая страница — видео прежней не предлагает «⬇»
      if (pageVideo != null) {
        pageVideo = null
        if (active) syncHeaderState()
      }
      // duopulse-294: серверский редирект привёл на share-ссылку Instagram
      // (мимо shouldOverrideUrlLoading) — разворачиваем так же
      if (MobileInstagram.shareOf(Uri.parse(url)) != null &&
        instagramRedirect(Uri.parse(url), view, inside = false)) {
        return
      }
      if (active) progress?.let { it.progress = 5; it.visibility = View.VISIBLE }
      // duopulse-250: новая страница — подпись пункта «Установить
      // приложение» соберётся заново (probe в onPageFinished)
      MobileWebappsHelper.onPageChanged()
      // duopulse-191/192: серверный редирект (google.com/goto → 302) не
      // проходит shouldOverrideUrlLoading — YouTube под режимом ловим и
      // здесь: адрес под режимом + UA (duopulse-210 — перезапуск и смену
      // UA ведёт loadWithUa: смена UA в одиночку гасила бы навигацию)
      youTubeModeUrl(url)?.let { clean ->
        loadWithUa(clean, view)
        return
      }
      // duopulse-192: редирект мог привести на десктопный YouTube до нашего
      // ведома (goto несёт app=desktop) — запрос уже ушёл с мобильным UA,
      // той паре и обязан вис 191: выставить десктоп-UA и перезапросить
      // (второй проход идёт правильным UA — цикла нет). Уход с YouTube —
      // вернуть мобильный UA (duopulse-210: ТОЖЕ с перезапуском — голый
      // сброс UA отменял навигацию, «клин до конца сессии» карточки 192).
      // duopulse-247/285: цель сравнивается с uaFor ВСЯ, а не с дефолтом:
      // в расширенном режиме десктопный UA носят страницы YouTube (страницы
      // входа Google с 285 — мобильный профиль); сравнение «≠ defaultUa»
      // перезагружало бы YouTube в цикле (loadWithUa при совпавшем UA —
      // просто loadUrl, onPageStarted — снова, и так по кругу)
      if (uaMismatched(url, view)) {
        loadWithUa(url, view)
        return
      }
      // duopulse-290: адрес страницы — в модель вкладки (лист вкладок старта)
      tabOf(view)?.url = url
      // чип адреса — сразу (duopulse-192), не дожидаясь onPageFinished
      if (active) syncChrome(url)
      // текущий адрес — фоновым нитям загрузчика (движок адблока)
      pageUrl = url
      // косметика — пораньше (документ создаётся): скриптлеты до скриптов
      injectCosmetic(view, url)
    }

    // duopulse-146: журнал загрузок/ошибок главного фрейма в logcat — у
    // релиз-сборки нет CDP-сокета webview (полный смоук гоняется debug), а
    // ERR_CLEARTEXT_NOT_PERMITTED и прочие сетевые ошибки оверлея видны
    // только по «Webpage not available» на экране. Стенд e2e/mobile/
    // http-release-smoke.mjs верифицирует релиз по этим строкам.
    override fun onReceivedError(
      view: WebView, request: WebResourceRequest, error: android.webkit.WebResourceError
    ) {
      if (request.isForMainFrame) {
        Log.d(TAG, "overlay-error: ${request.url} ${error.description}")
      }
    }

    override fun onPageFinished(view: WebView, url: String) {
      Log.d(TAG, "overlay-loaded: $url")
      // duopulse-349: загруженная страница получает фокус ввода (рендер-виджет
      // вкладки готов — подтверждение фокуса страницы доезжает)
      if (view === webView) focusContent(view)
      // duopulse-290: заголовок/адрес страницы — в модель вкладки и лист
      // вкладок старта (геттеры WebView — здесь можно: UI-нить)
      val tab = tabOf(view)
      if (tab != null) {
        tab.title = view.title ?: ""
        tab.url = url
        pushWebTabs()
      }
      if (isActive(view)) syncChrome(url)
      // duopulse-253: выдача перезагружена после перехвата видео —
      // подрезаем историю: «назад» из выдачи не попадает на мёртвую
      // watch-запись с рекламой (закрытие оверлея вместо ad-страницы)
      val rb = rollbackLoaded
      if (rb != null && url == rb) {
        rollbackLoaded = null
        view.clearHistory()
      }
      installUrlWatch(view)
      // duopulse-236: фолбэк рантайма без DOCUMENT_START_SCRIPT
      injectGoogleVideoLate(view, url)
      injectPageVideoLate(view, url) // duopulse-294: фолбэк без DOCUMENT_START_SCRIPT
      injectDiiaPollRetryLate(view, url) // duopulse-308: фолбэк без DOCUMENT_START_SCRIPT
      injectAdLearnLate(view) // duopulse-315: фолбэк без DOCUMENT_START_SCRIPT
      injectCanvasDefaultLate(view) // duopulse-323: фолбэк без DOCUMENT_START_SCRIPT
      // duopulse-250: мета «установить как приложение» — фолбэк без
      // DOCUMENT_START_SCRIPT + probe для подписи пункта меню (один на
      // документ: имя сайта пункт «⋮» знает до своего открытия)
      injectWebappMetaLate(view)
      MobileWebappsHelper.probeAfterLoad(view, url)
      // duopulse-245: перевод всей страницы — пейлоад готовит документ к
      // пункту «⋮»-меню (идемпотентен, маркер __dpPageTranslate)
      injectPageTranslate(view)
      // захват паролей из форм (duopulse-165): пейлоад идемпотентен
      // (маркер __dpPassWatch), повтор на том же документе — тишина
      injectPassCapture(view)
      // автозаполнение (duopulse-166): пейлоад зовёт DuopulseFill.ready(),
      // логины сайта вернутся в страницу __dpPassAccounts (без паролей)
      injectPassFill(view)
      // повтор — на случай холодного движка (пустой пейлоад на старте);
      // дубли исключены сравнением с последним применённым скриптом
      injectCosmetic(view, url)
      // визит в историю мобильной ветки (duopulse-156): URL + заголовок
      // страницы — в UI Tauri (запись/дедуп/инкогнито решает фронт)
      if (url.startsWith("http")) {
        MainActivity.tauriWebView?.evaluateJavascript(
          "window.__duopulseVisit && window.__duopulseVisit(" +
            jsonStr(url) + "," + jsonStr(view.title ?: "") + ")", null)
      }
      // duopulse-311: паритет десктопа (duopulse-310) — адрес <link rel=icon>
      // живой страницы в Core: кэш фавиконов сверяется с источником (сайт
      // сменил адрес иконки — значки закладок/чипов обновляются сразу, не
      // через 30 дней TTL; тот же адрес старше 6 ч — условный GET).
      // Инкогнито — БЕЗ пробы (как визит): хосты не попадают в профиль
      // (гейт по privateMode здесь — хук UI этот оверлей не читает).
      if (url.startsWith("http") && !privateMode) probeFavicon(view, url)
    }

    // duopulse-311: проба иконки страницы — текст ассета
    // duopulse/favicon-probe.js (тот же, что ExecuteScript десктопа:
    // favicon::PROBE_JS включает файл include_str!). Результат evaluate —
    // JSON: строка абсолютного адреса либо null (иконок не объявляет);
    // подсказку несёт хук __duopulseFaviconHint UI-webview (как визит).
    fun probeFavicon(wv: WebView, url: String) {
      val js = faviconProbeJs(wv.context)
      if (js.isEmpty()) return
      wv.evaluateJavascript(js) { r ->
        if (r == null || r == "null" || r.isEmpty()) return@evaluateJavascript
        val hint = try {
          org.json.JSONTokener(r).nextValue() as? String
        } catch (e: Exception) { null }
        if (hint.isNullOrEmpty()) return@evaluateJavascript
        MainActivity.tauriWebView?.evaluateJavascript(
          "window.__duopulseFaviconHint && window.__duopulseFaviconHint(" +
            jsonStr(url) + "," + jsonStr(hint) + ")", null)
      }
    }

    // HTTP Basic-auth (duopulse-156): диалог логин/пароль, как auth.rs
    // десктопа; прежде запрос авторизации молча проваливал загрузку.
    override fun onReceivedHttpAuthRequest(
      view: WebView, handler: HttpAuthHandler, host: String, realm: String
    ) {
      val a = MainActivity.current
      if (a == null) { handler.cancel(); return }
      val pad = (10 * a.resources.displayMetrics.density).toInt()
      val user = EditText(a).apply { hint = "Логин" }
      val pass = EditText(a).apply {
        hint = "Пароль"
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
      }
      val box = LinearLayout(a).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(pad, pad / 2, pad, 0)
        addView(user)
        addView(pass)
      }
      AlertDialog.Builder(a)
        .setTitle("Вход: $host" + (realm.takeIf { it.isNotEmpty() }?.let { " ($it)" } ?: ""))
        .setView(box)
        .setPositiveButton("Войти") { _, _ ->
          handler.proceed(user.text.toString(), pass.text.toString())
        }
        .setNegativeButton(android.R.string.cancel) { _, _ -> handler.cancel() }
        .setOnCancelListener { handler.cancel() }
        .show()
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  private fun build(act: MainActivity, root: FrameLayout, wantPrivate: Boolean): FrameLayout {
    privateMode = wantPrivate
    val dp = { v: Int -> (v * act.resources.displayMetrics.density).toInt() }
    val ov = FrameLayout(act)
    // фон оверлея — --bg-base (duopulse-202): тёмная тема старта, без
    // белой вспышки под страницей при загрузке
    ov.setBackgroundColor(Color.parseColor("#0a0e17"))
    // edge-to-edge (duopulse-133): enableEdgeToEdge в MainActivity гасит
    // fitsSystemWindows у decor — оверлей рисуется под статус-баром и тот
    // перекрывал тулбар с адресом. Применяем инсеты сами: паддинг системными
    // панелями + вырезом дисплея.
    // duopulse-256 (жалоба «клавиатура перекрывает окно, нереально работать»):
    // edge-to-edge гасит и автосжатие окна под клавиатуру — IME-инсеты
    // добавляем в тот же паддинг (adjustResize руками): WebView сжимается
    // НАД клавиатурой, фокус дотягивается в видимую часть (scrollIntoView —
    // страховка: Chromium сам панирует при resize не всегда)
    ViewCompat.setOnApplyWindowInsetsListener(ov) { v, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
      if (ime.bottom > 0) webView?.evaluateJavascript(
        "(function(){var e=document.activeElement;" +
          "if(e&&(e.tagName==='INPUT'||e.tagName==='TEXTAREA'||e.isContentEditable))" +
          "e.scrollIntoView({block:'center'})})()", null)
      WindowInsetsCompat.CONSUMED
    }

    val col = LinearLayout(act)
    col.orientation = LinearLayout.VERTICAL

    // ── Шапка оверлея — зеркало .m-bar стартового экрана (duopulse-202:
    // жалоба «при поиске открывается новый дизайн, не такой как идёт на
    // старте» — прежние «‹»/«✕» + пассивный адрес-чип читались другим
    // браузером; duopulse-207 — полное зеркало по кнопкам). Ряд 1 — «⌂»
    // домой + логотип + очки-инкогнито + «▶ duo» (контекстно) + «⬇» + «⋮»;
    // ряд 2 — омнибокс-поле + звёздочка ☆ + круглая GO. Размеры/отступы —
    // как .m-bar/.m-bar-top/.m-urlrow mobile.css (кнопки 36dp, gap 8,
    // паддинги 6/10/0 и 8/10); цвета — токены tokens.css:
    // surface/base/elevated/акцент.
    val header = LinearLayout(act)
    header.orientation = LinearLayout.VERTICAL
    header.setBackgroundColor(Color.parseColor("#111d2b")) // --bg-surface

    fun toolButton(label: String, title: String, tint: String = "#F2F7EE"): Button {
      val b = Button(act)
      b.text = label
      b.contentDescription = title
      b.setBackgroundColor(Color.TRANSPARENT)
      b.setTextColor(Color.parseColor(tint))
      b.textSize = 16f
      b.gravity = Gravity.CENTER
      b.setPadding(0, 0, 0, 0)
      b.minimumWidth = 0
      b.minWidth = 0
      b.minimumHeight = 0
      b.minHeight = 0
      return b
    }

    // .m-icon: круглая прозрачная 36dp
    fun iconLp(marginEndDp: Int = 0) = LinearLayout.LayoutParams(dp(36), dp(36)).apply {
      marginEnd = dp(marginEndDp)
    }

    // ряд 1 — зеркало .m-bar-top старта ПО СОСТАВУ (duopulse-210): ⌂ + логотип
    // (растягивается) + вкладки(бейдж) + щит VPN (при тоннеле) + очки +
    // [▶ duo] [⬇] (при видео) + ⋮; «назад»/закрытие — системной кнопкой/жестом
    // (backCallback и прежде вёл историю WebView), «⌂» — домой (goHome)
    val bar = LinearLayout(act)
    bar.orientation = LinearLayout.HORIZONTAL
    bar.setPadding(dp(10), dp(6), dp(10), 0)
    // бейдж вкладок выступает за кнопку (как .m-tabs-badge) — не резать
    bar.clipChildren = false
    bar.clipToPadding = false

    // круглая прозрачная иконка-кнопка — как .m-icon старта (36dp, ripple)
    val rippleId = TypedValue().let {
      act.theme.resolveAttribute(android.R.attr.selectableItemBackgroundBorderless, it, true)
      it.resourceId
    }
    fun iconBtn(icon: View, title: String): View {
      icon.contentDescription = title
      icon.setBackgroundResource(rippleId)
      return icon
    }

    val homeBtn = iconBtn(HomeIcon(act), "На стартовый экран")
    homeBtn.setOnClickListener { goHome() }
    bar.addView(homeBtn, iconLp(8))

    // логотип duoPulse — как .m-logo шапки мобильной ветки (duo обычным,
    // Pulse жирным акцентом, 15px), растягивается на свободную ширину
    val logo = TextView(act)
    val mark = SpannableStringBuilder("duoPulse")
    mark.setSpan(ForegroundColorSpan(Color.parseColor("#F2F7EE")), 0, 3,
      Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    mark.setSpan(ForegroundColorSpan(Color.parseColor("#BDFE4F")), 3, 8,
      Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    mark.setSpan(StyleSpan(Typeface.BOLD), 3, 8, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    logo.typeface = Typeface.create("sans-serif", Typeface.NORMAL)
    logo.text = mark
    logo.textSize = 15f
    logo.gravity = Gravity.CENTER_VERTICAL
    logo.setPadding(dp(8), 0, 0, 0)
    bar.addView(logo, LinearLayout.LayoutParams(
      0, LinearLayout.LayoutParams.MATCH_PARENT, 1f).apply { marginEnd = dp(8) })

    // вкладки (duopulse-210) — как #mTabsBtn старта: иконка + бейдж-счётчик
    // (акцентная пилюля на углу кнопки), тап — тот же лист вкладок старта
    // (хук __duopulseShowTabs UI-webview)
    val tabsBox = FrameLayout(act)
    tabsBox.clipChildren = false
    tabsBox.addView(iconBtn(TabsIcon(act), "Вкладки"), FrameLayout.LayoutParams(
      FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    val badge = TextView(act)
    badge.setTextColor(Color.parseColor("#0a0e17")) // --bg-base
    badge.textSize = 11f
    badge.typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    badge.gravity = Gravity.CENTER
    badge.setPadding(dp(4), 0, dp(4), 0)
    badge.background = GradientDrawable().apply {
      shape = GradientDrawable.OVAL
      setColor(Color.parseColor("#BDFE4F")) // --accent-neon
    }
    badge.visibility = View.GONE
    tabsBox.addView(badge, FrameLayout.LayoutParams(
      FrameLayout.LayoutParams.WRAP_CONTENT, dp(16), Gravity.TOP or Gravity.END).apply {
      marginEnd = dp(-5)
      topMargin = dp(-2)
    })
    tabsBox.setOnClickListener {
      // лист вкладок живёт в UI-webview ПОД оверлеем — прячем оверлей
      // (как «Закладки»/«Настройки» меню, duopulse-193); «назад» вернёт
      hide()
      MainActivity.tauriWebView?.evaluateJavascript(
        "window.__duopulseShowTabs && window.__duopulseShowTabs()", null)
    }
    bar.addView(tabsBox, LinearLayout.LayoutParams(dp(36), dp(36)).apply {
      topMargin = dp(2)
      marginEnd = dp(8)
    })
    tabsBadge = badge

    // щит VPN (duopulse-210) — как .m-vpn-shield старта: виден при активном
    // тоннеле (состояние — __duopulseHeaderState), тап — лист VPN старта
    val shield = iconBtn(ShieldIcon(act), "VPN")
    shield.visibility = View.GONE
    shield.setOnClickListener {
      hide() // лист VPN — в UI-webview под оверлеем, как у старта
      MainActivity.tauriWebView?.evaluateJavascript(
        "window.__duopulseShowVpn && window.__duopulseShowVpn()", null)
    }
    bar.addView(shield, iconLp(8))
    shieldBtn = shield

    // очки-инкогнито (duopulse-207) — как .m-private-btn старта: иконка 18dp
    // в круге 36dp (перенос SVG — юникод-«очки» это эмодзи и ломает дизайн);
    // тап — тот же переключатель режима (включение закрывает оверлей — он на
    // системном профиле WebView, см. setIncognito мобильной ветки)
    val glasses = GlassesIcon(act)
    glasses.contentDescription = "Инкогнито"
    glasses.setOnClickListener {
      MainActivity.tauriWebView?.evaluateJavascript(
        "window.__duopulseTogglePrivate && window.__duopulseTogglePrivate()", null)
    }
    bar.addView(glasses, iconLp(8))
    glassesIcon = glasses

    // «▶ duo» на страницах YouTube-видео — как «duo»-кнопка старта
    // (.m-duo-btn: pill 30dp, рамка акцента 0.35, elevated-фон)
    val duo = Button(act)
    duo.text = "▶ duo"
    duo.contentDescription = "Открыть во встроенном плеере"
    duo.transformationMethod = null // «duo» без автокапитализации кнопки
    duo.setTextColor(Color.parseColor("#BDFE4F"))
    duo.textSize = 13f
    duo.gravity = Gravity.CENTER
    duo.setPadding(dp(12), 0, dp(12), 0)
    duo.minimumWidth = 0
    duo.minWidth = 0
    duo.minimumHeight = 0
    duo.minHeight = 0
    duo.background = GradientDrawable().apply {
      cornerRadius = dp(15).toFloat()
      setColor(Color.parseColor("#1d282b")) // --bg-elevated
      setStroke(dp(1), Color.argb(89, 189, 254, 79))
    }
    duo.visibility = View.GONE
    duo.setOnClickListener {
      val id = youTubeVideoId(webView?.url ?: "") ?: return@setOnClickListener
      openVideoInPlayer(id)
    }
    bar.addView(duo, LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.WRAP_CONTENT, dp(30)).apply { marginEnd = dp(8) })
    duoBtn = duo

    // «⬇» загрузка (duopulse-207) — как .m-music-btn старта: pill 34×30,
    // рамка акцента 0.35, elevated-фон; видео — плеер + лист загрузок,
    // прочее — тост. duopulse-210: видимость — по живому состоянию старта
    // (кнопка есть ⇔ открыто видео, как #mMusic; без видео старта её нет —
    // зеркало по составу, а не «всегда»)
    val music = Button(act)
    music.text = "⬇"
    music.contentDescription = "Скачать: аудио, видео или субтитры"
    music.transformationMethod = null
    music.setTextColor(Color.parseColor("#BDFE4F")) // --accent-neon
    music.textSize = 14f
    music.gravity = Gravity.CENTER
    music.setPadding(0, 0, 0, 0)
    music.minimumWidth = 0
    music.minWidth = 0
    music.minimumHeight = 0
    music.minHeight = 0
    music.background = GradientDrawable().apply {
      cornerRadius = dp(15).toFloat()
      setColor(Color.parseColor("#1d282b")) // --bg-elevated
      setStroke(dp(1), Color.argb(89, 189, 254, 79))
    }
    music.setOnClickListener {
      val wv = webView ?: return@setOnClickListener
      val id = youTubeVideoId(trustedUrl(wv) ?: "")
      if (id != null) {
        openVideoDownload(id)
      } else if (!startPageVideoDownload(wv)) {
        // duopulse-294: видео самой страницы (Instagram-эмбед) качает
        // startPageVideoDownload; прочее — прежняя подсказка
        Toast.makeText(
          act, "Скачивание — для YouTube-видео: откройте видео в плеере duo",
          Toast.LENGTH_LONG).show()
      }
    }
    music.visibility = View.GONE
    bar.addView(music, LinearLayout.LayoutParams(dp(34), dp(30)).apply {
      gravity = Gravity.CENTER_VERTICAL
      marginEnd = dp(8)
    })
    musicBtn = music

    // ⋮ (duopulse-210) — линейная иконка, как #mMenu старта (текстовый
    // глиф рендерился тяжёлее прочих линий шапки)
    val menuBtn = iconBtn(DotsIcon(act), "Меню")
    menuBtn.setOnClickListener { showMenu(act, it) }
    bar.addView(menuBtn, iconLp())

    bar.layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
    header.addView(bar)

    // ряд 2 — как .m-urlrow старта: омнибокс-ПОЛЕ (36dp, скругление 18,
    // фон --bg-base, рамка акцента 0.18, в фокусе — акцент) + круглая
    // акцентная GO (.m-go). Поле всегда редактируемое и показывает текущий
    // адрес — омнибокс старта ведёт себя так же (duopulse-202)
    val urlRow = LinearLayout(act)
    urlRow.orientation = LinearLayout.HORIZONTAL
    urlRow.setPadding(dp(10), dp(8), dp(10), dp(8))

    fun omniboxBg(focused: Boolean) = GradientDrawable().apply {
      cornerRadius = dp(18).toFloat()
      setColor(Color.parseColor("#0a0e17")) // --bg-base
      setStroke(dp(1), if (focused) Color.parseColor("#BDFE4F")
        else Color.argb(46, 189, 254, 79))
    }

    val edit = EditText(act)
    edit.setTextColor(Color.parseColor("#F2F7EE")) // --text-primary
    edit.setHintTextColor(Color.parseColor("#8a94a6")) // --text-secondary
    edit.textSize = 15f
    edit.hint = "Адрес или поиск"
    edit.maxLines = 1
    edit.setSingleLine()
    edit.imeOptions = EditorInfo.IME_ACTION_GO
    edit.inputType = InputType.TYPE_CLASS_TEXT or
      InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
    edit.background = omniboxBg(false)
    edit.setPadding(dp(12), 0, dp(12), 0)
    edit.contentDescription = "Адресная строка"
    // тап/фокус — как омнибокс Chrome: адрес выделен целиком, ввод
    // заменяет; пока поле в фокусе, смены URL его не затирают
    edit.setOnFocusChangeListener { _, hasFocus ->
      addrEditing = hasFocus
      edit.background = omniboxBg(hasFocus)
      edit.setPadding(dp(12), 0, dp(12), 0)
      if (hasFocus) edit.post { edit.selectAll() }
    }
    edit.setOnClickListener {
      val imm = edit.context
        .getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
      imm.showSoftInput(edit, 0)
    }
    edit.setOnEditorActionListener { v, actionId, _ ->
      if (actionId == EditorInfo.IME_ACTION_GO) {
        commitAddrEdit(v.text.toString())
        true
      } else {
        false
      }
    }
    urlRow.addView(edit, LinearLayout.LayoutParams(0, dp(36), 1f))
    addrEdit = edit

    // звёздочка закладки (duopulse-207; иконка — duopulse-210) — между
    // адресом и GO, как mStar старта: контур/заливка. duopulse-307 (жалоба
    // «добавляет сразу в общий раздел, не спрашивает»): тап по незакладанной
    // странице открывает ШИТ ВЫБОРА РАЗДЕЛА (как мини-меню звёздочки
    // десктопа), по закладанной — убирает закладку
    val star = StarIcon(act)
    star.contentDescription = "В избранное"
    star.setBackgroundResource(rippleId)
    star.setOnClickListener {
      val wv = webView ?: return@setOnClickListener
      val url = trustedUrl(wv) ?: return@setOnClickListener
      toggleStarOrPick(act, url, wv.title ?: url)
    }
    urlRow.addView(star, LinearLayout.LayoutParams(dp(36), dp(36)).apply {
      marginStart = dp(8)
    })
    starBtn = star

    // GO — как .m-go старта: круглая 36dp акцентная, тёмная СТРЕЛКА-иконка
    // (duopulse-210 — линейный SVG вместо текстового «→»)
    val goBtn = FrameLayout(act)
    goBtn.contentDescription = "Перейти"
    goBtn.background = GradientDrawable().apply {
      shape = GradientDrawable.OVAL
      setColor(Color.parseColor("#BDFE4F")) // --accent-neon
    }
    val goArrow = GoArrowIcon(act)
    goArrow.setTint(Color.parseColor("#0a0e17")) // --bg-base
    goBtn.addView(goArrow, FrameLayout.LayoutParams(
      FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    goBtn.setOnClickListener { commitAddrEdit(edit.text.toString()) }
    urlRow.addView(goBtn, LinearLayout.LayoutParams(dp(36), dp(36)).apply {
      marginStart = dp(8)
    })

    urlRow.layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
    header.addView(urlRow)

    // duopulse-290: строка закладок — третий ряд шапки, зеркало .m-bmbar
    // старта (duopulse-219; жалоба «зашёл на страницу — закладок сверху
    // нет, они только при старте»): те же чипы/папки данными UI-webview
    // (хук __duopulseBookmarkBar, модель bmBarModel), тап по чипу — переход
    // в текущей вкладке, по папке — экран закладок в группе. Настройка
    // «Закладки под адресом» и пустая строка — ряд скрыт.
    val bmScroller = android.widget.HorizontalScrollView(act)
    bmScroller.isHorizontalScrollBarEnabled = false
    bmScroller.visibility = View.GONE
    val bmChips = LinearLayout(act)
    bmChips.orientation = LinearLayout.HORIZONTAL
    bmChips.setPadding(dp(10), 0, dp(10), dp(8)) // как .m-bmbar: padding 0 10px 8px (duopulse-294)
    bmScroller.addView(bmChips)
    header.addView(bmScroller)
    bmScroll = bmScroller
    bmLine = bmChips

    // полоса прогресса загрузки (браузерный индикатор): появляется на старте
    // страницы, гаснет на 100% — страница «живая», оверлей ведёт себя как
    // браузер, а не безымянная вьюха
    val prog = ProgressBar(act, null, android.R.attr.progressBarStyleHorizontal)
    prog.max = 100
    prog.progressTintList = android.content.res.ColorStateList.valueOf(
      Color.parseColor("#BDFE4F"))
    prog.progressBackgroundTintList = android.content.res.ColorStateList.valueOf(
      Color.TRANSPARENT)
    prog.layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT, dp(3))
    prog.visibility = View.GONE
    header.addView(prog)
    progress = prog

    // border-bottom шапки — как .m-bar (rgba(189,254,79,0.14))
    val divider = View(act)
    divider.setBackgroundColor(Color.argb(36, 189, 254, 79))
    divider.layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT, dp(1))
    header.addView(divider)

    header.layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
    col.addView(header)
    // duopulse-250: шапка под рукой для standalone-режима (open погасит её
    // GONE, если оверлей открыт ярлыком «сайт как приложение»)
    headerBox = header

    // Инкогнито (duopulse-211): изолированный профиль готовится здесь, ДО
    // первого WebView оверлея (назначение каждой вкладке — createWebTab,
    // строго до любого другого использования: иначе IllegalStateException);
    // куки и хранилища этих WebView отдельны от основного профиля плеера
    privateProfile = null
    if (wantPrivate && WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
      try {
        val store = ProfileStore.getInstance()
        // остатки прошлой приватной сессии (kill процесса между teardown и
        // чисткой) сносим — старт всегда чистый; «профиль используется»
        // (рендерер прошлого WebView ещё не отпустил) — напрямую чистим
        // куки/хранилища старого профиля до переиспользования
        try { store.deleteProfile(PRIVATE_PROFILE) } catch (e: Exception) {
          Log.d(TAG, "private-profile: прошлый не удалён (${e.message})")
          try {
            val old = store.getProfile(PRIVATE_PROFILE)
            @Suppress("DEPRECATION")
            old?.cookieManager?.removeAllCookies(android.webkit.ValueCallback { })
            old?.webStorage?.deleteAllData()
          } catch (ce: Exception) {
            Log.d(TAG, "private-profile: прошлого не чистить (${ce.message})")
          }
        }
        privateProfile = store.getOrCreateProfile(PRIVATE_PROFILE)
        Log.d(TAG, "private-profile: изолированный профиль назначен")
      } catch (e: Exception) {
        privateProfile = null
        Log.d(TAG, "private-profile: недоступен (${e.message}) — общий профиль")
      }
    } else if (wantPrivate) {
      Log.d(TAG, "private-profile: MULTI_PROFILE не поддержан — общий профиль")
    }

    // duopulse-290: страницы оверлея — ВКЛАДКИ, каждая в своём WebView
    // (прежде один на весь оверлей: каждый новый адрес заменял страницу, а
    // «домой» убивал её — «не могу открыть несколько вкладок»). Контейнер
    // под шапкой: активная видна, фоновые GONE и на паузе; первая вкладка —
    // здесь, открытый адрес грузит в неё open()
    val pagesBox = FrameLayout(act)
    pagesBox.layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f)
    col.addView(pagesBox)
    pages = pagesBox

    ov.addView(col)
    root.addView(ov, FrameLayout.LayoutParams(
      FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    act.onBackPressedDispatcher.addCallback(act, backCallback)
    overlay = ov
    // duopulse-349: страж фокуса — слушатель на корне ОКНА (observer самого
    // оверлея при attach сливается с оконным и обратно не снимается)
    detachFocusGuard()
    focusGuard = ViewTreeObserver.OnGlobalFocusChangeListener { _, new ->
      if (hidden || ov.visibility != View.VISIBLE || new == null || insideOverlay(new)) {
        return@OnGlobalFocusChangeListener
      }
      if (addrEdit?.hasFocus() == true || focusGuardBudget <= 0) return@OnGlobalFocusChangeListener
      focusGuardBudget--
      Log.d(TAG, "focus: фокус ушёл из оверлея (${new.javaClass.simpleName}) — возвращён контенту")
      ov.post { focusContent() }
    }.also { g ->
      root.viewTreeObserver.addOnGlobalFocusChangeListener(g)
      focusGuardObserver = root.viewTreeObserver
      focusGuardBudget = FOCUS_GUARD_BUDGET
    }
    addWebTab(createWebTab(act, external = false))
    return ov
  }


  /** duopulse-272: отслеживание финала системной загрузки (DownloadManager
   *  из web-оверлея): прогресс живёт только в шторке уведомлений, внутри
   *  приложения загрузка была невидима после стартового тоста (жалоба
   *  «нажимаю скачать — никакой реакции, а файл скачался» — квитанции PDF
   *  на dmsu.gov.ua). Фоновая нить опрашивает статус (шаг 1 с, потолок
   *  10 минут), итог — тост в UI-нити: завершена/не удалась. Оверлей к
   *  финалу уже закрыт (активити мертво) — runOnUiThread тихо не исполнит
   *  тост, это честная деграда; сбой опроса — нить гасится без шума. */
  private fun watchDownload(act: MainActivity, dm: DownloadManager, id: Long, name: String) {
    Thread {
      val q = DownloadManager.Query().setFilterById(id)
      var left = 600
      while (left-- > 0) {
        try {
          dm.query(q).use { c ->
            if (c != null && c.moveToFirst()) {
              val col = c.getColumnIndex(DownloadManager.COLUMN_STATUS)
              if (col >= 0) {
                when (c.getInt(col)) {
                  DownloadManager.STATUS_SUCCESSFUL -> {
                    act.runOnUiThread {
                      Toast.makeText(act, "Загрузка завершена: $name", Toast.LENGTH_LONG).show()
                    }
                    return@Thread
                  }
                  DownloadManager.STATUS_FAILED -> {
                    act.runOnUiThread {
                      Toast.makeText(act, "Загрузка не удалась: $name", Toast.LENGTH_LONG).show()
                    }
                    return@Thread
                  }
                }
              }
            }
          }
        } catch (e: Exception) {
          return@Thread
        }
        try { Thread.sleep(1000) } catch (e: InterruptedException) { return@Thread }
      }
    }.apply {
      setName("duopulse-dl-watch")
      isDaemon = true
    }.start()
  }

  /** Инжекция пейлоада детекта формы логина (duopulse-165): источник — Core
   *  (include_str! mobile_pass_capture.js), подаётся evaluateJavascript на
   *  каждой странице; идемпотентность — маркер __dpPassWatch в пейлоаде. */
  private fun injectPassCapture(wv: WebView) {
    val js = MobilePassNative.script() ?: return
    if (js.isEmpty()) return
    wv.evaluateJavascript(js, null)
  }

  /** Инжекция пейлоада автозаполнения (duopulse-166): источник — Core
   *  (include_str! mobile_pass_fill.js); идемпотентность — маркер
   *  __dpPassFillWatch. Порядок не важен: мосты независимы. */
  private fun injectPassFill(wv: WebView) {
    val js = MobilePassNative.fill() ?: return
    if (js.isEmpty()) return
    wv.evaluateJavascript(js, null)
  }

  /** Заполнить форму выбранным логином (duopulse-166): reveal по факту
   *  выбора → пароль сразу уходит evaluateJavascript'ом в поля страницы
   *  (__dpPassFill) — нигде не хранится и не логируется. Битый/пустой
   *  ответ Core — тихо (страница не страдает). */
  private fun fillUsername(username: String) {
    val wv = webView ?: return
    val url = trustedUrl(wv) ?: return
    val pass = MobilePassNative.credential(url, username) ?: return
    // jsonStr экранирует значения: литералы не ломаются переводами строк
    wv.evaluateJavascript(
      "window.__dpPassFill && window.__dpPassFill(${jsonStr(username)}, ${jsonStr(pass)})",
      null)
  }

  /** Доверенный URL текущей страницы (SPA-хук держит pageUrl свежее wv.url,
   *  геттеры WebView — только UI-нить); не-http — null. */
  private fun trustedUrl(wv: WebView): String? {
    // duopulse-290: свежий адрес — у клиента СВОЕЙ вкладки
    val c = clientOf(wv)
    val url = if (c != null && c.pageUrl.startsWith("http")) c.pageUrl else (wv.url ?: "")
    return if (url.startsWith("http")) url else null
  }

  /** Нативный нижний лист выбора аккаунта (duopulse-166): имена логинов
   *  сайта БЕЗ паролей (reveal — только по факту выбора), стиль — m-sheet
   *  мобильной ветки (elevated-фон, скругление сверху, акцентная рамка).
   *  Один аккаунт сюда не попадает — заполнение сразу в pick(). */
  private fun showAccountSheet(act: MainActivity, usernames: List<String>) {
    val wv = webView ?: return
    accountSheet?.dismiss()
    val dp = { v: Int -> (v * act.resources.displayMetrics.density).toInt() }
    val ripple = TypedValue().let {
      act.theme.resolveAttribute(android.R.attr.selectableItemBackground, it, true)
      it.resourceId
    }

    val list = LinearLayout(act)
    list.orientation = LinearLayout.VERTICAL
    list.setPadding(dp(8), dp(10), dp(8), dp(12))
    list.background = GradientDrawable().apply {
      cornerRadii = floatArrayOf(
        dp(16).toFloat(), dp(16).toFloat(), dp(16).toFloat(), dp(16).toFloat(),
        0f, 0f, 0f, 0f) // скругление только сверху — лист у нижней кромки
      setColor(Color.parseColor("#1d282b")) // --bg-elevated
      setStroke(dp(1), Color.argb(64, 189, 254, 79))
    }

    val head = TextView(act)
    head.text = "Выберите аккаунт"
    head.setTextColor(Color.parseColor("#8a94a6")) // --text-secondary
    head.textSize = 13f
    head.setPadding(dp(12), dp(4), dp(12), dp(6))
    list.addView(head, LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))

    for (name in usernames) {
      val row = TextView(act)
      row.text = name
      row.setTextColor(Color.parseColor("#F2F7EE")) // --text-primary
      row.textSize = 16f
      row.gravity = Gravity.CENTER_VERTICAL
      row.setPadding(dp(12), dp(13), dp(12), dp(13))
      row.setBackgroundResource(ripple)
      row.isClickable = true
      row.setOnClickListener {
        accountSheet?.dismiss()
        fillUsername(name)
      }
      list.addView(row, LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
    }

    val popup = PopupWindow(list, LinearLayout.LayoutParams.MATCH_PARENT,
      LinearLayout.LayoutParams.WRAP_CONTENT, true)
    popup.setBackgroundDrawable(ColorDrawable())
    popup.isOutsideTouchable = true
    popup.elevation = dp(12).toFloat()
    popup.setOnDismissListener { accountSheet = null }
    accountSheet = popup
    popup.showAtLocation(wv, Gravity.BOTTOM, 0, 0)
  }

  // ── duopulse-290: вкладки web-оверлея и строка закладок шапки ───────────
  // Жалоба: «в мобильной версии не могу открыть несколько вкладок, и если
  // зашёл на страницу — нет меню закладок сверху, они только при старте».
  // Оверлей был одним WebView на все адреса: каждый новый open заменял
  // страницу, «домой» разбирал оверлей, а лист вкладок старта знал только
  // видео-iframe. Теперь страницы — вкладки (своя WebView у каждой, состояние
  // документа — в TabClient), «домой» только прячет оверлей, лист старта
  // показывает и видео, и страницы, а шапка оверлея несёт строку закладок.

  /** Потолок web-вкладок (как MAX_TABS видео-вкладок старта): свыше —
   *  закрывается самая старая. */
  private const val MAX_WEB_TABS = 12

  /** Вкладка web-оверлея: WebView, его клиент (состояние документа) и
   *  зеркало для листа вкладок (title/url — кэш: JNI-команда mobile_web_tabs
   *  читает их не с UI-нити, где только и можно звать геттеры WebView).
   *  external — открыта извне (картинка из системы, приложение-ярлык). */
  private class WebTab(
    val id: Int,
    val web: WebView,
    val client: TabClient,
    var title: String = "",
    var url: String = "",
    val external: Boolean = false
  )

  /** Вкладки оверлея в порядке открытия; активная — та, чей WebView стоит в
   *  webView (все прежние потребители поля работают с активной). */
  private val webTabs = ArrayList<WebTab>()
  private var tabSeq = 0

  /** Контейнер WebView-ов вкладок под шапкой оверлея. */
  private var pages: FrameLayout? = null

  /** Кэш списка вкладок JSON-ом (mobile_web_tabs читает его не с UI-нити). */
  @Volatile private var tabsJson = "[]"

  /** Восстановленная вкладка (duopulse-292): страница прошлого запуска —
   *  {url,title} без WebView; лист вкладок показывает её строкой, WebView
   *  создаётся и грузится при ПЕРВОМ выборе строки (selectTab → openUi) —
   *  как ленивые фоновые видео-вкладки: фоновые не грузятся, автозвука нет. */
  private data class PendingTab(val id: Int, val url: String, val title: String)

  /** Восстановленные сессией вкладки (duopulse-292), переживают смену
   *  инкогнито (снимает их только «Закрыть все» — clearSession). Доступ с
   *  двух нитей: UI-нить (pushWebTabs/select/close) и пул Tauri (listTabs
   *  читает состав для ответа) — потому CopyOnWriteArrayList. */
  private val pendingTabs =
    java.util.concurrent.CopyOnWriteArrayList<PendingTab>()

  /** Сессия прочитана (одно чтение файла за процесс, duopulse-292). */
  @Volatile private var sessionLoaded = false

  /** Строка закладок шапки (duopulse-290): прокрутка, ряд чипов и последний
   *  JSON от UI-webview (перерисовка только по изменению — скролл строки
   *  не сбрасывается на каждой загрузке). */
  private var bmScroll: android.widget.HorizontalScrollView? = null
  private var bmLine: LinearLayout? = null
  private var bmBarJson: String? = null

  /** Открытое служебное меню: ссылка (долгое нажатие) или папка строки
   *  закладок — закрыть при teardown. */
  private var auxMenu: PopupWindow? = null

  private fun tabOf(view: WebView): WebTab? = webTabs.firstOrNull { it.web === view }

  private fun clientOf(view: WebView): TabClient? = tabOf(view)?.client

  private fun activeTab(): WebTab? {
    val wv = webView ?: return null
    return tabOf(wv)
  }

  /** Добавить вкладку в оверлей и сделать её активной; свыше потолка —
   *  самая старая уступает место. */
  private fun addWebTab(tab: WebTab) {
    pages?.addView(tab.web)
    webTabs.add(tab)
    activate(tab)
    if (webTabs.size > MAX_WEB_TABS) {
      val victim = webTabs.firstOrNull { it !== tab } ?: return
      closeTab(victim)
      MainActivity.current?.let {
        Toast.makeText(
          it, "Лимит вкладок ($MAX_WEB_TABS) — самая старая закрыта", Toast.LENGTH_SHORT).show()
      }
    }
  }

  /** Добавить вкладку ФОНОМ (duopulse-335): в контейнер и в список, но
   *  активной остаётся прежняя — WebView GONE и на паузе, как у прочих
   *  неактивных (страница грузится, как фоновая вкладка Chrome; медиа без
   *  жеста не стартует — автозапуск настройками вкладки не разрешён), бейдж
   *  и лист старта — pushWebTabs. Свыше потолка уступает самая старая
   *  НЕактивная: активную у пользователя из-под рук не забираем. */
  private fun addWebTabInBackground(tab: WebTab) {
    tab.web.visibility = View.GONE
    tab.web.onPause()
    pages?.addView(tab.web)
    webTabs.add(tab)
    pushWebTabs()
    if (webTabs.size > MAX_WEB_TABS) {
      val victim = webTabs.firstOrNull { it !== tab && it.web !== webView }
        ?: webTabs.firstOrNull { it !== tab } ?: return
      closeTab(victim)
      MainActivity.current?.let {
        Toast.makeText(
          it, "Лимит вкладок ($MAX_WEB_TABS) — самая старая закрыта", Toast.LENGTH_SHORT).show()
      }
    }
  }

  /** Сделать вкладку активной: её WebView виден и ожил, прочие GONE и на
   *  паузе (медиа ушедшей вкладки — на паузу, как в Chrome), шапка и лист
   *  вкладок старта — по её адресу. Спрятанный оверлей (hidden) вкладку не
   *  оживляет — это делает show(). */
  private fun activate(tab: WebTab) {
    for (t in webTabs) {
      val on = t === tab
      if (!on && t.web === webView) pauseTabMedia(t.web)
      t.web.visibility = if (on) View.VISIBLE else View.GONE
      if (on) {
        if (!hidden) t.web.onResume()
      } else {
        t.web.onPause()
      }
    }
    webView = tab.web
    progress?.visibility = View.GONE // полоса загрузки прежней вкладки не висит
    syncChrome(trustedUrl(tab.web) ?: tab.web.url)
    pushWebTabs()
    // duopulse-349: сменившая вкладку страница наследует фокус ввода (пустая
    // вкладка — нет: омнибокс «Новой вкладки» заберёт его себе чуть позже)
    if (!isBlankTab(tab)) {
      focusGuardBudget = FOCUS_GUARD_BUDGET // смена вкладки — новый бюджет стража
      focusContent(tab.web)
    }
  }

  /** Пустая вкладка («Новая вкладка» из меню): документа нет, истории нет —
   *  следующий open() грузит адрес в неё, а не в новую. */
  private fun isBlankTab(tab: WebTab): Boolean =
    !tab.web.canGoBack() && (tab.url.isEmpty() || tab.url == "about:blank")

  /** Закрыть вкладку оверлея: активной становится сосед справа, за краем
   *  списка — слева (как planAfterClose видео-вкладок); последняя — оверлей
   *  разбирается целиком (close). Внешняя вкладка (картинка из системы,
   *  приложение-ярлык) при живых соседях соседа НЕ показывает: оверлей
   *  прячется, как прежде закрывался — пользователь пришёл извне и «назад»
   *  ожидает вернуть туда же (стартовый экран), а не на оставшуюся страницу. */
  private fun closeTab(tab: WebTab) {
    val idx = webTabs.indexOf(tab)
    if (idx < 0) return
    val wasActive = tab.web === webView
    val wasVisible = !hidden
    webTabs.removeAt(idx)
    pages?.removeView(tab.web)
    MobileMediaHelper.unshield(tab.web)
    // destroy — следующим тактом: закрытие по «назад» не роняет кадр
    android.os.Handler(android.os.Looper.getMainLooper()).post { destroyWeb(tab.web) }
    if (webTabs.isEmpty()) {
      webView = null
      close()
      return
    }
    if (wasActive) {
      activate(webTabs[minOf(idx, webTabs.size - 1)])
      // duopulse-349: закрытая вкладка держала фокус — её удаление отдаёт фокус
      // системе уже ПОСЛЕ activate; соседней возвращаем следующим тактом
      webView?.post { focusContent() }
      if (tab.external && wasVisible) hide()
    } else {
      pushWebTabs()
    }
  }

  /** Гасим WebView вкладки (память): пауза снята, как у прежнего
   *  единственного в teardown. */
  private fun destroyWeb(wv: WebView) {
    wv.stopLoading()
    wv.loadUrl("about:blank")
    wv.onResume()
    wv.destroy()
  }

  /** Медиа вкладки — на паузу (уход в фон / «домой»): та же команда, что у
   *  кнопки «⏸» фоновой музыки. */
  private fun pauseTabMedia(wv: WebView) {
    wv.evaluateJavascript(
      "(function(){document.querySelectorAll('video,audio')" +
        ".forEach(function(m){try{m.pause()}catch(e){})})()", null)
  }

  /** Лист вкладок стартового экрана узнаёт состав web-вкладок: хук
   *  __duopulseWebTabs в UI-webview (mobile.ts → MobileTabs.setWebTabs).
   *  Только UI-нить: читает title WebView. duopulse-292: сюда же —
   *  восстановленные сессией вкладки (строки листа без WebView), а состав
   *  уходит в файл сессии — пережить перезапуск приложения. */
  private fun pushWebTabs() {
    val ja = org.json.JSONArray()
    for (t in webTabs) {
      ja.put(org.json.JSONObject().put("id", t.id).put("title", t.title).put("url", t.url))
    }
    // duopulse-292: восстановленные — в листе и наравне с живыми; в инкогнито
    // (приватный оверлей) они не показываются — сессия обычного режима
    // не должна быть видна приватному, как и не пишется (persistSession)
    if (!privateMode) {
      for (p in pendingTabs) {
        ja.put(org.json.JSONObject().put("id", p.id).put("title", p.title).put("url", p.url))
      }
    }
    tabsJson = ja.toString()
    MainActivity.tauriWebView?.evaluateJavascript(
      "window.__duopulseWebTabs && window.__duopulseWebTabs($tabsJson)", null)
    persistSession()
  }

  /** Подлежит ли вкладка сессии (duopulse-292): внешние (картинка из системы,
   *  ярлык-приложение) и пустые («Новая вкладка» about:blank) адресов для
   *  восстановления не имеют. */
  private fun persistableTab(t: WebTab): Boolean = !t.external && t.url.startsWith("http")

  /** Запись сессии web-вкладок (duopulse-292): живые + ещё не открытые
   *  восстановленные — файл в filesDir переживает перезапуск приложения
   *  (force-stop, обновление). Инкогнито НЕ пишет: приватная сессия следов
   *  не оставляет, файл продолжает держать обычную. teardown зовёт pushWebTabs
   *  уже без живых вкладок — файл честно сужается до восстановленных.
   *  Только UI-нить (persistableTab читает WebView). */
  private fun persistSession() {
    if (privateMode) return
    restoreSessionOnce() // не открытое за сессию не теряем: merge с pending
    val act = MainActivity.current ?: return
    try {
      val ja = org.json.JSONArray()
      var active = -1
      var idx = 0
      val cur = activeTab()
      for (t in webTabs) {
        if (!persistableTab(t)) continue
        ja.put(org.json.JSONObject().put("url", t.url).put("title", t.title))
        if (t === cur) active = idx
        idx++
      }
      for (p in pendingTabs) {
        ja.put(org.json.JSONObject().put("url", p.url).put("title", p.title))
        idx++
      }
      java.io.File(act.filesDir, SESSION_FILE)
        .writeText(org.json.JSONObject().put("tabs", ja).put("active", active).toString())
    } catch (e: Exception) {
      Log.d(TAG, "webtabs-session: не записана (${e.message})")
    }
  }

  /** Однократное чтение сессии за процесс (duopulse-292): вкладки прошлого
   *  запуска — в pendingTabs, WebView не создаются. Инкогнито-страниц там
   *  не бывает — приватная сессия файл не пишет. Нить — любая (файл+JSON,
   *  копия при чтении не обязана быть UI-нитью). */
  private fun restoreSessionOnce() {
    if (sessionLoaded) return
    synchronized(pendingTabs) {
      if (sessionLoaded) return // параллельный вызов с другой нити подождал
      sessionLoaded = true
      val act = MainActivity.current ?: return
      try {
        val f = java.io.File(act.filesDir, SESSION_FILE)
        if (!f.exists()) return
        val ja = org.json.JSONObject(f.readText()).optJSONArray("tabs") ?: return
        for (i in 0 until ja.length()) {
          if (pendingTabs.size >= MAX_WEB_TABS) break
          val t = ja.optJSONObject(i) ?: continue
          if (t.isNull("url")) continue
          val url = t.optString("url") // org.json: optString на null → «null» — гейт isNull выше
          if (!url.startsWith("http")) continue
          val title = if (t.isNull("title")) "" else t.optString("title")
          pendingTabs.add(PendingTab(++tabSeq, url, title))
        }
        if (pendingTabs.isNotEmpty()) {
          Log.d(TAG, "webtabs-session: восстановлено вкладок — ${pendingTabs.size}")
        }
      } catch (e: Exception) {
        Log.d(TAG, "webtabs-session: не прочитана (${e.message})")
      }
    }
  }

  /** Адрес «извне»: просмотрщик картинок (duopulse-286, псевдохост). */
  private fun isExternalUrl(url: String): Boolean =
    try { Uri.parse(url).host == MobileImageHelper.HOST } catch (e: Exception) { false }

  /** Ссылка — в новую вкладку (меню долгого нажатия), БЕЗ перехода на неё
   *  (duopulse-335: «открывалось в новой вкладке, но не переходило в неё —
   *  с главной YouTube набираю много и смотрю потом»). Прежде видео
   *  открывалось плеером сразу (hide + __duopulseOpenVideo), ссылки —
   *  активной вкладкой: с одной страницы больше одной не откроешь. Теперь
   *  видео YouTube — ленивая вкладка встроенного плеера (хук
   *  __duopulseOpenVideoBackground: строка листа и бейдж шапки, iframe
   *  грузится при первом выборе), оверлей остаётся на экране; прочее —
   *  фоновая вкладка оверлея. Тост — единственный видимый отклик: экран
   *  не меняется. */
  private fun openInNewTab(act: MainActivity, url: String) {
    youTubeVideoId(url)?.let {
      MainActivity.tauriWebView?.evaluateJavascript(
        "window.__duopulseOpenVideoBackground && window.__duopulseOpenVideoBackground('$it')", null)
      openedInBackground()
      return
    }
    if (overlay == null) return
    val tab = createWebTab(act, external = false)
    addWebTabInBackground(tab)
    loadWithUa(url, tab.web)
    openedInBackground()
  }

  /** Тост «Открыто в новой вкладке» (duopulse-335): страница не меняется —
   *  без отклика жест выглядел бы неработающим. */
  private fun openedInBackground() {
    MainActivity.current?.let {
      Toast.makeText(it, "Открыто в новой вкладке", Toast.LENGTH_SHORT).show()
    }
  }

  /** «Новая вкладка» из меню «⋮»: пустая вкладка (about:blank) с омнибоксом
   *  в фокусе — следующий адрес уйдёт в неё. */
  private fun newBlankTab(act: MainActivity) {
    if (overlay == null) return
    addWebTab(createWebTab(act, external = false))
    // окно меню «⋮» отпускает фокус асинхронно (dismiss): запрос сразу после
    // закрытия пункта уходил в никуда — фокус и клавиатуру просим чуть позже
    // (поймано смоуком web-tabs: клавиатура не поднималась)
    addrEdit?.postDelayed({
      val edit = addrEdit ?: return@postDelayed
      edit.requestFocus()
      val imm = edit.context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
      imm.showSoftInput(edit, 0)
    }, 180)
  }

  /** Тап по чипу строки закладок: как GO омнибокса — в ТЕКУЩУЮ вкладку
   *  (видео YouTube — встроенный плеер). */
  private fun openUrlInTab(url: String) {
    youTubeVideoId(url)?.let {
      openVideoInPlayer(it)
      return
    }
    // омнибокс мог остаться в фокусе (пустая вкладка только что открыта, или
    // пользователь правил адрес): «в правке» поле адресами загрузок не
    // затирается — страница уходила бы во вкладку с ПУСТЫМ полем (поймано
    // смоуком web-tabs). Снимаем правку, как это делает GO омнибокса
    hideKb()
    addrEdit?.clearFocus()
    loadWithUa(url)
    focusContent() // duopulse-349: как GO — фокус ввода странице
  }

  /** Папка строки закладок — экран закладок стартового экрана в этой группе
   *  (как тап по папке строки старта, duopulse-219): оверлей прячется,
   *  «назад» вернёт к странице. */
  private fun openBookmarkGroup(groupId: Int) {
    hide()
    MainActivity.tauriWebView?.evaluateJavascript(
      "window.__duopulseOpenBookmarkGroup && window.__duopulseOpenBookmarkGroup($groupId)", null)
  }

  /** Список web-вкладок (mobile_web_tabs, duopulse-290): JSON-массив
   *  [{"id","title","url"}]. duopulse-292: сессия читается СИНХРОННО на
   *  вызывающей нити (Tauri-пул), а ответ несёт состав СРАЗУ — в том числе
   *  восстановленные за старт вкладки. Гонка «хук от pushWebTabs пришёл
   *  раньше IPC-ответа, пустой ответ затирал зеркало» поймана пробником:
   *  лист после рестарта оставался пустым при живом хуке — теперь ответ и
   *  хук несут один и тот же состав, порядок не важен. Кэш обновляется на
   *  UI-нити при каждом изменении (pushWebTabs); без оверлея состав —
   *  только pending (live-геттеры WebView с пула недоступны, а их и нет). */
  @JvmStatic fun listTabs(context: Context, unused: String, unused2: String): String {
    restoreSessionOnce()
    val act = MainActivity.current
    if (act != null) act.runOnUiThread {
      pushWebTabs() // хук + запись сессии — только UI-нить (геттеры WebView)
    }
    if (overlay != null) return tabsJson // живой оверлей — кэш свеж (каждый push)
    // оверлея нет: страницы — восстановленные сессией (инкогнито-лист — пуст)
    if (privateMode) return "[]"
    val ja = org.json.JSONArray()
    for (p in pendingTabs) ja.put(org.json.JSONObject().put("id", p.id).put("title", p.title).put("url", p.url))
    return ja.toString()
  }

  /** Выбрать вкладку (строка листа старта, mobile_web_select): сделать
   *  активной и показать оверлей. Дескриптор — как у open/close.
   *  duopulse-292: восстановленная вкладка (WebView ещё нет) материализуется
   *  первым выбором — оверлей поднимается тем же путём, что обычное открытие
   *  адреса, страница грузится СЕЙЧАС; фоновые восстановленные остаются
   *  ленивыми (без загрузки в фоне, без автозвука). */
  @JvmStatic fun selectTab(context: Context, id: String, unused2: String): String {
    val act = MainActivity.current ?: return "error: активность не готова"
    val want = id.trim()
    act.runOnUiThread {
      val pi = pendingTabs.indexOfFirst { it.id.toString() == want }
      if (pi >= 0) {
        val p = pendingTabs.removeAt(pi)
        openUi(act, p.url, "0")
        return@runOnUiThread
      }
      val tab = webTabs.firstOrNull { it.id.toString() == want } ?: return@runOnUiThread
      if (tab.web === webView && !hidden) return@runOnUiThread
      activate(tab)
      show()
    }
    return "ok"
  }

  /** Закрыть вкладку по id (крестик листа старта, mobile_web_close_tab).
   *  duopulse-292: восстановленная (ещё не открытая) уходит без WebView —
   *  просто из списка и сессии (persistSession в pushWebTabs). */
  @JvmStatic fun closeTabById(context: Context, id: String, unused2: String): String {
    val act = MainActivity.current ?: return "error: активность не готова"
    val want = id.trim()
    act.runOnUiThread {
      val pi = pendingTabs.indexOfFirst { it.id.toString() == want }
      if (pi >= 0) {
        pendingTabs.removeAt(pi)
        pushWebTabs()
        return@runOnUiThread
      }
      val tab = webTabs.firstOrNull { it.id.toString() == want } ?: return@runOnUiThread
      closeTab(tab)
    }
    return "ok"
  }

  /** Стереть сессию web-вкладок (mobile_web_session_clear, duopulse-292):
   *  «Закрыть все» листа старта — пользователь закрыл страницы, после
   *  перезапуска они не восстанавливаются. Вход/выход инкогнито команду НЕ
   *  зовёт: их сессия переживает приватный заход (setIncognito шлёт только
   *  mobile_web_close). */
  @JvmStatic fun clearSession(context: Context, unused: String, unused2: String): String {
    val act = MainActivity.current ?: return "error: активность не готова"
    act.runOnUiThread {
      pendingTabs.clear()
      pushWebTabs() // persistSession запишет пустой состав — файла сессии нет
    }
    return "ok"
  }

  /** WebView новой вкладки оверлея (duopulse-290: build создавал один на
   *  весь оверлей — теперь по вкладке): настройки, UA/Chrome-идентичность,
   *  клиент TabClient, мосты паролей, загрузки, chrome-client и
   *  document-start пейлоады — как у прежнего единственного. Дефолтный UA и
   *  системные хинты читаются с ПЕРВОЙ вкладки (движок один на все),
   *  остальные получают готовые. */
  private fun createWebTab(act: MainActivity, external: Boolean): WebTab {
    val wv = WebView(act)
    // Инкогнито (duopulse-211): изолированный профиль — строго ДО любого
    // другого использования WebView (иначе IllegalStateException); профиль
    // подготовлен build()
    if (privateProfile != null) {
      try {
        WebViewCompat.setProfile(wv, PRIVATE_PROFILE)
      } catch (e: Exception) {
        Log.d(TAG, "private-profile: вкладке профиль не назначен (${e.message})")
      }
    }
    wv.settings.javaScriptEnabled = true
    wv.settings.domStorageEnabled = true
    // duopulse-218: приоритет рендерера — как у приложения, без сброса в фоне
    // (фоновая музыка: FGS поднимает процесс, рендерер наследует)
    MobileMediaHelper.bindRenderer(wv)
    // подложка страницы — тёмная (duopulse-202): без белой вспышки до
    // первой отрисовки сайта, как старт приложения
    wv.setBackgroundColor(Color.parseColor("#0a0e17"))
    // дефолтный (мобильный) UA (duopulse-192): база переключения на
    // десктопный для «расширенного» YouTube и для номера Chrome в
    // собираемом десктоп-UA. duopulse-259/285: строка Chrome в reduced-форме
    // — ДО первого запроса, чтобы стартовая навигация уже шла с ней
    // (WebView-маркеры и полная сборка движка выдают встроенный браузер
    // страницам входа Google).
    if (defaultUa == null) {
      val rawUa = wv.settings.userAgentString
      chromeFull = Regex("Chrome/([\\d.]+)").find(rawUa)?.groupValues?.get(1)
      systemUaMeta = try {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.USER_AGENT_METADATA))
          WebSettingsCompat.getUserAgentMetadata(wv.settings) else null
      } catch (e: Exception) {
        Log.d(TAG, "chrome-identity: системные хинты не прочитаны (${e.message})")
        null
      }
      defaultUa = chromeMobileUa(rawUa)
    }
    wv.settings.userAgentString = defaultUa
    // duopulse-279/285: и client hints — сразу мобильным профилем (первая
    // навигация уже с Chrome-идентичностью; loadWithUa переустановит под
    // десктопный профиль, если адрес его получит)
    applyChromeIdentity(wv, false)
    val client = TabClient(act)
    wv.webViewClient = client
    // Захват паролей из форм (duopulse-165): страница отдаёт кандидата
    // напрямую в Kotlin (addJavascriptInterface — пароль не идёт через
    // консоль-хук, как DPURL); MobilePassNative уносит его в Core.
    wv.addJavascriptInterface(PassReport, "DuopulsePass")
    // Автозаполнение (duopulse-166): пейлоад mobile_pass_fill.js спрашивает
    // логины сайта (ready) и выбор пользователя (pick) — Core решает по
    // доверенному URL; пароль приходит только credential-заполнением.
    wv.addJavascriptInterface(PassFill, "DuopulseFill")
    // Файловые загрузки (duopulse-156): клик по ссылке на файл качает
    // системный DownloadManager (куки/UA сессии, прогресс в шторке), сбой —
    // фолбэк внешним браузером; прежде клик просто молчал.
    // duopulse-272 (жалоба «нажимаю скачать — никакой реакции, а файл
    // скачался»): видимый старт (LENGTH_LONG) + отслеживание финала —
    // DownloadManager молчит внутри приложения, итог докладывается тостом
    // (завершена/не удалась), см. watchDownload.
    wv.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
      val a = MainActivity.current
      if (a == null) { openInBrowserSafe(url); return@setDownloadListener }
      try {
        val name = URLUtil.guessFileName(url, contentDisposition, mimeType)
        val req = DownloadManager.Request(Uri.parse(url))
        if (mimeType.isNotEmpty()) req.setMimeType(mimeType)
        CookieManager.getInstance().getCookie(url)?.let { req.addRequestHeader("Cookie", it) }
        if (userAgent.isNotEmpty()) req.addRequestHeader("User-Agent", userAgent)
        req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
        req.setTitle(name)
        req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
        val dm = a.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
        val id = dm.enqueue(req)
        Toast.makeText(a, "Загрузка началась: $name", Toast.LENGTH_LONG).show()
        watchDownload(a, dm, id, name)
      } catch (e: Exception) {
        Log.d(TAG, "download-fallback: $url ${e.message}")
        openInBrowserSafe(url)
      }
    }
    // duopulse-134: кнопка «на весь экран» YouTube — без WebChromeClient
    // fullscreen не работает вовсе; консоль — хук DPURL (onConsole своей
    // вкладки); прогресс — полоса шапки (duopulse-145), только активной
    wv.webChromeClient = MobileFullscreen.chromeClient(act, wv, { msg -> onConsole(msg, wv) }) { p ->
      if (wv !== webView) return@chromeClient
      progress?.let { it.progress = p }
      if (p >= 100) progress?.visibility = View.GONE
    }
    // duopulse-290: долгое нажатие на ссылку — меню браузера («Открыть в
    // новой вкладке» / копировать / системный браузер): жест, которым в
    // Chrome открывают вторую страницу, не уходя с текущей. Адрес берём
    // requestFocusNodeHref (асинхронно, знает и картинку-ссылку — hitTest
    // отдаёт для неё src, не href); press на тексте/пустом месте клиент не
    // забирает — выделение и «Перевести» ветки живут как жили.
    var downX = 0
    var downY = 0
    wv.setOnTouchListener { _, ev ->
      if (ev.actionMasked == android.view.MotionEvent.ACTION_DOWN) {
        downX = ev.x.toInt()
        downY = ev.y.toInt()
        // duopulse-349: жест по контенту — фокус вкладке (страницу Chromium
        // фокусирует сам, но только при сфокусированном вью)
        if (!wv.hasFocus()) focusContent(wv, steal = true)
      }
      false
    }
    wv.setOnLongClickListener { v ->
      val w = v as? WebView ?: return@setOnLongClickListener false
      val hr = w.hitTestResult
      val isLink = hr.type == WebView.HitTestResult.SRC_ANCHOR_TYPE ||
        hr.type == WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE
      if (!isLink) return@setOnLongClickListener false
      val h = android.os.Handler(android.os.Looper.getMainLooper()) { m ->
        val url = m.data?.getString("url")
        if (!url.isNullOrEmpty() && w === webView) showLinkMenu(act, w, url, downX, downY)
        true
      }
      w.requestFocusNodeHref(android.os.Message.obtain(h))
      true
    }

    wv.layoutParams = FrameLayout.LayoutParams(
      FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT)
    // duopulse-218: щит window-visibility — фоновая музыка оверлея
    MobileMediaHelper.shield(wv)
    // duopulse-236: видео-результаты выдачи Google — во встроенный плеер
    installGoogleVideo(wv)
    // duopulse-250: мета «установить как приложение» — слушатель probe с
    // document-start (пейлоад идемпотентен; поздний фолбэк — onPageFinished)
    installWebappMeta(wv)
    installPageVideo(wv) // duopulse-294: адрес видео страницы (Instagram-эмбед)
    installDiiaPollRetry(wv) // duopulse-308: живучий опрос подписи Дія.Підпис (id.gov.ua)
    installAdLearn(wv) // duopulse-315: преролл-детектор самообучения адблока
    installCanvasDefault(wv) // duopulse-323: холст страницы по умолчанию (как в Chrome)
    // duopulse-285: navigator.platform как у Chrome — вход Google читает
    installChromePlatform(wv)
    return WebTab(++tabSeq, wv, client, external = external)
  }

  /** Меню долгого нажатия на ссылку (duopulse-290, жест Chrome): открыть в
   *  новой вкладке / копировать / системный браузер. Показ у точки касания
   *  (нижняя половина экрана — лист поднимается над пальцем). */
  private fun showLinkMenu(act: MainActivity, wv: WebView, url: String, x: Int, y: Int) {
    auxMenu?.dismiss()
    val popup = menuPopup(
      act,
      listOf(
        "⧉  Открыть в новой вкладке" to { openInNewTab(act, url) },
        "⧉  Копировать ссылку" to { copyUrl(act, url) },
        "↗  Открыть в браузере" to { openInBrowser(act, url) }
      )
    ) { auxMenu = null }
    auxMenu = popup
    val loc = IntArray(2)
    wv.getLocationInWindow(loc)
    if (y > wv.height / 2) {
      popup.showAtLocation(wv, Gravity.BOTTOM or Gravity.START, loc[0] + x, wv.height - y)
    } else {
      popup.showAtLocation(wv, Gravity.TOP or Gravity.START, loc[0] + x, loc[1] + y)
    }
  }

  /** Всплывающий список пунктов (стиль .m-menu ветки: elevated-фон, рамка
   *  акцента, ripple по строкам): «⋮»-меню, меню ссылки, папка строки
   *  закладок. Выбор пункта закрывает список и исполняет действие. */
  private fun menuPopup(
    act: MainActivity,
    items: List<Pair<String, () -> Unit>>,
    onDismiss: () -> Unit
  ): PopupWindow {
    val dp = { v: Int -> (v * act.resources.displayMetrics.density).toInt() }
    val list = LinearLayout(act)
    list.orientation = LinearLayout.VERTICAL
    list.setPadding(dp(6), dp(6), dp(6), dp(6))
    list.background = GradientDrawable().apply {
      cornerRadius = dp(16).toFloat()
      setColor(Color.parseColor("#1d282b")) // --bg-elevated
      setStroke(dp(1), Color.argb(64, 189, 254, 79)) // рамка .m-menu
    }
    // ripple-подсветка пунктов — как у кнопок приложения
    val ripple = TypedValue().let {
      act.theme.resolveAttribute(android.R.attr.selectableItemBackground, it, true)
      it.resourceId
    }
    lateinit var popup: PopupWindow
    for ((label, action) in items) {
      val row = TextView(act)
      row.text = label
      row.setTextColor(Color.parseColor("#F2F7EE")) // --text-primary
      row.textSize = 15f
      row.gravity = Gravity.CENTER_VERTICAL
      row.setPadding(dp(12), dp(11), dp(12), dp(11))
      row.setBackgroundResource(ripple)
      row.setOnClickListener {
        popup.dismiss()
        action()
      }
      list.addView(row, LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
    }
    popup = PopupWindow(list, LinearLayout.LayoutParams.WRAP_CONTENT,
      LinearLayout.LayoutParams.WRAP_CONTENT, true)
    popup.setBackgroundDrawable(ColorDrawable())
    popup.isOutsideTouchable = true
    popup.elevation = dp(8).toFloat()
    popup.setOnDismissListener { onDismiss() }
    return popup
  }

  /** Строка закладок шапки — данными UI-webview (duopulse-290): хук
   *  __duopulseBookmarkBar отдаёт массив [{label,url} | {label,group}] — ту
   *  же модель, что рисует строку под адресом старта (duopulse-219); пустой
   *  (строка выключена настройкой/закладок нет) — ряд скрыт. Перерисовка
   *  только по изменению JSON. */
  private fun refreshBookmarkBar() {
    val tw = MainActivity.tauriWebView ?: return
    // заодно просим UI перечитать стор: ☆ и меню пишут закладки прямо в Core
    // (JNI), события history:changed нет — перерисовка строки старта пингует
    // оверлей, второй проход приходит уже со свежим списком (дедуп по JSON
    // гасит цикл)
    tw.evaluateJavascript(
      "(function(){window.__duopulseBookmarkBarRefresh && window.__duopulseBookmarkBarRefresh();" +
        "return window.__duopulseBookmarkBar ? window.__duopulseBookmarkBar() : null})()"
    ) { v ->
      if (v.isEmpty() || v == "null" || v == bmBarJson) return@evaluateJavascript
      bmBarJson = v
      try {
        renderBookmarkBar(org.json.JSONArray(v))
      } catch (e: Exception) {
        Log.d(TAG, "bm-bar: ${e.message}")
      }
    }
  }

  /** Нарисовать строку закладок шапки — ЗЕРКАЛО чипов .m-bmbar старта
   *  (duopulse-294, жалоба «меню закладок на страницах не такое, как на
   *  старте — сделай одинаковым»; прежде голый текст 13sp): значок-бейдж
   *  18dp (буква цветом домена, поверх — фавикон сайта), подпись 12sp с
   *  потолком ширины, пилюля с рамкой --bg-warm-2; закладка без названия —
   *  чип-значок без подписи; папка — линейная иконка цветом акцента + имя.
   *  Тап по чипу — переход в текущей вкладке (duopulse-290), по папке —
   *  экран закладок в группе; long-press чипа — меню закладки старта. */
  private fun renderBookmarkBar(items: org.json.JSONArray) {
    val line = bmLine ?: return
    val a = MainActivity.current ?: return
    val dp = { v: Int -> (v * a.resources.displayMetrics.density).toInt() }
    line.removeAllViews()
    for (i in 0 until items.length()) {
      val o = items.optJSONObject(i) ?: continue
      val url = o.optString("url", "")
      val group = if (o.has("group")) o.optInt("group", -1) else -1
      val label = o.optString("label", "").trim()
      if (label.isEmpty() && url.isEmpty()) continue
      val iconOnly = o.optBoolean("iconOnly", false)
      val chip = LinearLayout(a)
      chip.orientation = LinearLayout.HORIZONTAL
      chip.gravity = Gravity.CENTER_VERTICAL
      chip.setPadding(dp(10), dp(4), dp(10), dp(4))
      // :active (opacity .8) у старта — здесь ripple поверх пилюли
      val shape = GradientDrawable().apply {
        cornerRadius = dp(999).toFloat()
        setColor(Color.parseColor("#1d282b")) // --bg-elevated
        setStroke(dp(1), Color.parseColor("#555138")) // --bg-warm-2, как .m-bmbar-chip
      }
      val mask = GradientDrawable().apply { setColor(Color.WHITE) }
      chip.background = android.graphics.drawable.RippleDrawable(
        android.content.res.ColorStateList.valueOf(Color.argb(51, 255, 255, 255)), shape, mask)
      var iconSize = 18
      if (group >= 0) {
        iconSize = 13
        chip.addView(FolderIcon(a), LinearLayout.LayoutParams(dp(13), dp(13)).apply { marginEnd = dp(6) })
      } else {
        chip.addView(bmBadgeView(a, label, o), LinearLayout.LayoutParams(dp(18), dp(18)).apply { marginEnd = dp(6) })
      }
      if (!iconOnly) {
        val text = TextView(a)
        text.text = label
        text.contentDescription = label
        text.setTextColor(Color.parseColor("#F2F7EE")) // --text-primary
        text.textSize = 12f
        text.setSingleLine()
        text.ellipsize = android.text.TextUtils.TruncateAt.END
        // потолок чипа 150px (border-box) минус поля, рамка, значок и зазор
        text.maxWidth = dp(150 - 22 - iconSize - 6)
        chip.addView(text)
      }
      chip.setOnClickListener {
        if (group >= 0) openBookmarkGroup(group) else openUrlInTab(url)
      }
      if (group < 0 && url.isNotEmpty()) {
        chip.setOnLongClickListener {
          openBookmarkChipMenu(url)
          true
        }
      }
      line.addView(chip, LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT
      ).apply { marginEnd = dp(6) })
    }
    bmScroll?.visibility = if (line.childCount == 0) View.GONE else View.VISIBLE
  }

  /** Значок закладки чипа строки (duopulse-294) — перенос bmBadge старта
   *  (.m-bmbar-badge): фавикон сайта (fav — data-URL из кэша сеанса Core)
   *  поверх; иконки нет — круг-градиент цветом домена (hue) с буквой. */
  private fun bmBadgeView(a: MainActivity, label: String, o: org.json.JSONObject): View {
    val badge = FrameLayout(a)
    val favBmp = o.optString("fav", "").takeIf { it.startsWith("data:image/") }?.let(::decodeDataUrl)
    val letter = TextView(a)
    letter.text = o.optString("letter", "•")
    letter.setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 10f)
    letter.setTextColor(Color.WHITE)
    letter.gravity = Gravity.CENTER
    letter.includeFontPadding = false
    if (favBmp == null) {
      val hue = o.optDouble("hue", 0.0).toFloat()
      letter.background = GradientDrawable(
        GradientDrawable.Orientation.TL_BR,
        intArrayOf(hsl(hue, 0.46f, 0.46f), hsl(hue, 0.46f, 0.33f)),
      ).apply { shape = GradientDrawable.OVAL }
      badge.addView(letter, FrameLayout.LayoutParams(
        FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    } else {
      val iv = android.widget.ImageView(a)
      iv.setImageBitmap(favBmp)
      iv.scaleType = android.widget.ImageView.ScaleType.FIT_CENTER
      iv.contentDescription = label
      badge.addView(iv, FrameLayout.LayoutParams(
        FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
    }
    return badge
  }

  /** HSL → ARGB (цвет бейджа: hsl(hue 46% 46%) старта). */
  private fun hsl(h: Float, s: Float, l: Float): Int =
    androidx.core.graphics.ColorUtils.HSLToColor(floatArrayOf(h, s, l))

  /** data-URL иконки → Bitmap (data:image/png;base64,…); не удалось — null
   *  (чип останется с бейджем-буквой). */
  private fun decodeDataUrl(data: String): android.graphics.Bitmap? = try {
    val b64 = data.substringAfter("base64,", "")
    if (b64.isEmpty()) null
    else {
      val bytes = android.util.Base64.decode(b64, android.util.Base64.DEFAULT)
      android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
    }
  } catch (e: Exception) {
    null
  }

  /** Long-press чипа строки закладок (duopulse-294): то же меню, что у чипа
   *  старта (duopulse-268: открыть в новой вкладке / переименовать /
   *  удалить) — хук __duopulseBookmarkMenu UI-webview; оверлей прячется,
   *  «назад» вернёт к странице (как папка и «Закладки»). Закладки в модели
   *  уже нет — оверлей остаётся, строка перечитывается. */
  private fun openBookmarkChipMenu(url: String) {
    val tw = MainActivity.tauriWebView ?: return
    tw.evaluateJavascript(
      "(window.__duopulseBookmarkMenu ? window.__duopulseBookmarkMenu(${jsonStr(url)}) : false)"
    ) { opened ->
      if (opened == "true") hide() else refreshBookmarkBar()
    }
  }

  /** Иконка папки строки закладок (duopulse-294) — перенос SVG
   *  .m-bmbar-folder старта (viewBox 16, контур 1.5, цвет акцента), корпус
   *  13dp. */
  private class FolderIcon(act: Context) : View(act) {
    private val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
      style = android.graphics.Paint.Style.STROKE
      strokeJoin = android.graphics.Paint.Join.ROUND
      strokeCap = android.graphics.Paint.Cap.ROUND
      color = Color.parseColor("#BDFE4F") // --accent-neon
    }

    override fun onDraw(c: android.graphics.Canvas) {
      val box = 13f * resources.displayMetrics.density
      c.save()
      c.scale(box / 16f, box / 16f)
      paint.strokeWidth = 1.5f // юниты viewBox
      val p = android.graphics.Path()
      p.moveTo(1.8f, 4.2f)
      p.rCubicTo(0f, -0.6f, 0.5f, -1.1f, 1.1f, -1.1f)
      p.rLineTo(3f, 0f)
      p.rLineTo(1.4f, 1.6f)
      p.rLineTo(5.8f, 0f)
      p.rCubicTo(0.6f, 0f, 1.1f, 0.5f, 1.1f, 1.1f)
      p.rLineTo(0f, 6.9f)
      p.rCubicTo(0f, 0.6f, -0.5f, 1.1f, -1.1f, 1.1f)
      p.rLineTo(-10.2f, 0f)
      p.rCubicTo(-0.6f, 0f, -1.1f, -0.5f, -1.1f, -1.1f)
      p.close()
      c.drawPath(p, paint)
      c.restore()
    }
  }

  /** Мост «страница → Core» автозаполнения (duopulse-166): пейлоад нашёл
   *  форму логина (ready — прислать логины сайта в __dpPassAccounts) либо
   *  пользователь тапнул иконку-ключ (pick — один аккаунт: заполнить сразу,
   *  несколько: лист выбора). Вызовы идут с нити JavaBridge — webView.url
   *  читаем только на UI-ните; URL берём свой, странице не верим. Инкогнито
   *  решает Core (пустой список — ни иконок, ни заполнения). */
  private object PassFill {
    @android.webkit.JavascriptInterface
    fun ready() {
      val act = MainActivity.current ?: return
      act.runOnUiThread {
        val wv = webView ?: return@runOnUiThread
        val url = trustedUrl(wv) ?: return@runOnUiThread
        // JSON-массив логинов (без паролей) — как есть в страницу; пустой
        // список честен: снимет иконки после SPA-перехода на чужой сайт
        val accounts = MobilePassNative.accounts(url) ?: return@runOnUiThread
        if (webView !== wv) return@runOnUiThread
        wv.evaluateJavascript(
          "window.__dpPassAccounts && window.__dpPassAccounts($accounts)", null)
      }
    }

    @android.webkit.JavascriptInterface
    fun pick() {
      val act = MainActivity.current ?: return
      act.runOnUiThread {
        val wv = webView ?: return@runOnUiThread
        val url = trustedUrl(wv) ?: return@runOnUiThread
        // список свежий (мог измениться сохранением после загрузки страницы)
        val names = try {
          org.json.JSONArray(MobilePassNative.accounts(url) ?: "[]").let { ja ->
            List(ja.length()) { i -> ja.optString(i, "") }.filter { it.isNotEmpty() }
          }
        } catch (e: Exception) {
          emptyList()
        }
        when (names.size) {
          0 -> {} // сохранённых нет (или инкогнито) — тап тихо пропадает
          1 -> fillUsername(names[0])
          else -> showAccountSheet(act, names)
        }
      }
    }
  }

  /** Мост «страница → Core» захвата паролей (duopulse-165): пейлоад нашёл
   *  сабмит формы логина и принёс пару {username, password} (JSON со
   *  страницы — парсим, длинам верим с потолком). Вызовы идут с нити
   *  JavaBridge — webView.url/title читаем только на UI-ните (геттеры с
   *  фоновых нитей роняют процесс); URL берём свой (pageUrl свежее SPA-хука,
   *  fallback — wv.url), странице не верим. Инкогнито/denylist решает Core. */
  private object PassReport {
    /** Потолки длин (пароль из менеджера бывает длинным, но не мегабайт). */
    private const val MAX_USER = 256
    private const val MAX_PASS = 512

    @android.webkit.JavascriptInterface
    fun report(json: String) {
      val act = MainActivity.current ?: return
      act.runOnUiThread {
        val wv = webView ?: return@runOnUiThread
        try {
          val o = org.json.JSONObject(json)
          val u = o.optString("username", "")
          val p = o.optString("password", "")
          if (u.isEmpty() || p.isEmpty()) return@runOnUiThread
          if (u.length > MAX_USER || p.length > MAX_PASS) return@runOnUiThread
          // доверенный URL: SPA-хук держит pageUrl свежее wv.url
          val c = clientOf(wv)
          val url = if (c != null && c.pageUrl.startsWith("http")) c.pageUrl else (wv.url ?: "")
          if (!url.startsWith("http")) return@runOnUiThread
          MobilePassNative.report(u, p, url, wv.title ?: "")
        } catch (e: Exception) {
          // битый JSON с чужой страницы — тихо, страница не страдает
        }
      }
    }
  }

  /** Линейная иконка шапки (duopulse-210): перенос SVG старта (viewBox
   *  16×16, stroke из исходника, ROUND cap/join) в Canvas-рисование —
   *  текстовые глифы (⌂/⋮/☆/→) рендерятся системным шрифтом толще и
   *  «другим браузером» на фоне тонких линий .m-bar (жалоба 210-1).
   *  18dp иконка по центру кнопки 36dp — как 18px SVG в кнопке старта. */
  private open class LineIcon(act: Context, private val strokeUnits: Float) : View(act) {
    protected val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
      style = android.graphics.Paint.Style.STROKE
      strokeCap = android.graphics.Paint.Cap.ROUND
      strokeJoin = android.graphics.Paint.Join.ROUND
      color = Color.parseColor("#F2F7EE") // --text-primary
    }

    fun setTint(color: Int) {
      paint.color = color
      invalidate()
    }

    override fun onDraw(c: android.graphics.Canvas) {
      val box = 18f * resources.displayMetrics.density
      val pad = (width - box) / 2f
      paint.strokeWidth = strokeUnits // юниты viewBox — масштаб canvas.scale
      c.save()
      c.translate(pad, pad)
      c.scale(box / 16f, box / 16f)
      iconDraw(c)
      c.restore()
    }

    /** Рисование в координатах viewBox 16×16 (краска уже настроена). */
    protected open fun iconDraw(c: android.graphics.Canvas) {}
  }

  /** ⌂ домой — SVG #mHome старта: домик с дверной выемкой. */
  private class HomeIcon(act: Context) : LineIcon(act, 1.6f) {
    override fun iconDraw(c: android.graphics.Canvas) {
      val path = android.graphics.Path().apply {
        moveTo(2.5f, 7f); lineTo(8f, 2.5f); lineTo(13.5f, 7f); lineTo(13.5f, 13.5f)
        lineTo(9.5f, 13.5f); lineTo(9.5f, 9.5f); lineTo(6.5f, 9.5f); lineTo(6.5f, 13.5f)
        lineTo(2.5f, 13.5f); close()
      }
      c.drawPath(path, paint)
    }
  }

  /** Вкладки — SVG #mTabsBtn старта: подложка-прякладка + линия ряда. */
  private class TabsIcon(act: Context) : LineIcon(act, 1.6f) {
    override fun iconDraw(c: android.graphics.Canvas) {
      c.drawRoundRect(2f, 3f, 14f, 13f, 1.5f, 1.5f, paint)
      c.drawLine(2f, 7f, 14f, 7f, paint)
    }
  }

  /** ⋮ меню — SVG #mMenu старта: три точки заливкой. */
  private class DotsIcon(act: Context) : LineIcon(act, 1.6f) {
    override fun iconDraw(c: android.graphics.Canvas) {
      val fill = android.graphics.Paint(paint).apply { style = android.graphics.Paint.Style.FILL }
      for (y in intArrayOf(3, 8, 13)) c.drawCircle(8f, y.toFloat(), 1.5f, fill)
    }
  }

  /** → GO — SVG .m-go старта: стрелка stroke 1.8 (тёмная на акцентном круге). */
  private class GoArrowIcon(act: Context) : LineIcon(act, 1.8f) {
    init { paint.color = Color.parseColor("#0a0e17") } // --bg-base на акценте

    override fun iconDraw(c: android.graphics.Canvas) {
      c.drawLine(3f, 8f, 12f, 8f, paint)
      val path = android.graphics.Path().apply {
        moveTo(9f, 4.5f); lineTo(12.5f, 8f); lineTo(9f, 11.5f)
      }
      c.drawPath(path, paint)
    }
  }

  /** ☆/★ закладка — SVG #mStar старта: контур text-primary / заливка
   *  accent-neon (setOn, как dataset.on у старта). */
  private class StarIcon(act: Context) : LineIcon(act, 1.6f) {
    private var on = false
    private val fill = android.graphics.Paint()

    fun setOn(onState: Boolean) {
      on = onState
      invalidate()
    }

    override fun iconDraw(c: android.graphics.Canvas) {
      val path = android.graphics.Path().apply {
        moveTo(8f, 2.2f); lineTo(9.7f, 5.8f); lineTo(13.6f, 6.3f)
        lineTo(10.7f, 9f); lineTo(11.5f, 12.9f); lineTo(8f, 11f)
        lineTo(4.5f, 12.9f); lineTo(5.3f, 9f); lineTo(2.4f, 6.3f)
        lineTo(6.3f, 5.8f); close()
      }
      if (on) {
        fill.set(paint)
        fill.style = android.graphics.Paint.Style.FILL
        fill.color = Color.parseColor("#BDFE4F") // --accent-neon
        c.drawPath(path, fill)
      } else {
        c.drawPath(path, paint)
      }
    }
  }

  /** Щит VPN — SVG .m-vpn-shield старта (виден при активном тоннеле). */
  private class ShieldIcon(act: Context) : LineIcon(act, 1.6f) {
    override fun iconDraw(c: android.graphics.Canvas) {
      val path = android.graphics.Path().apply {
        moveTo(8f, 1.8f); lineTo(13f, 3.6f); lineTo(13f, 7.5f)
        cubicTo(13f, 10.7f, 10.9f, 13f, 8f, 14.2f)
        cubicTo(5.1f, 13f, 3f, 10.7f, 3f, 7.5f)
        lineTo(3f, 3.6f); close()
      }
      c.drawPath(path, paint)
      val check = android.graphics.Path().apply {
        moveTo(5.6f, 7.8f); lineTo(7.4f, 9.6f); lineTo(10.4f, 6.2f)
      }
      c.drawPath(check, paint)
    }
  }

  /** Очки-инкогнито шапки (duopulse-207) — перенос SVG-иконки
   *  .m-private-btn старта (viewBox 16×16, stroke 1.6, дужки + две линзы +
   *  переносье): юникод-«очки» — эмодзи и ломает дизайн-язык шапки, а
   *  зеркальность иконок — суть жалобы 202/207. Включённый режим —
   *  фиолетовый tint и внутреннее кольцо, как .m-private-btn.on. */
  private class GlassesIcon(act: Context) : View(act) {
    private val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
      style = android.graphics.Paint.Style.STROKE
      strokeCap = android.graphics.Paint.Cap.ROUND
      color = Color.parseColor("#8a94a6") // --text-muted (выкл)
    }

    fun setOn(on: Boolean) {
      paint.color = Color.parseColor(if (on) "#9a8fd8" else "#8a94a6")
      background = if (on) {
        GradientDrawable().apply {
          shape = GradientDrawable.OVAL
          setStroke(
            (1.5f * resources.displayMetrics.density).toInt(),
            Color.parseColor("#9a8fd8"))
        }
      } else {
        null
      }
      invalidate()
    }

    override fun onDraw(c: android.graphics.Canvas) {
      // иконка 18dp по центру круга 36dp — как SVG 18px в кнопке 36px старта
      val box = 18f * resources.displayMetrics.density
      val pad = (width - box) / 2f
      paint.strokeWidth = 1.6f // юниты viewBox — масштаб canvas.scale
      val p = android.graphics.Path()
      p.moveTo(4f, 6.5f); p.lineTo(5f, 4f); p.lineTo(11f, 4f); p.lineTo(12f, 6.5f)
      p.moveTo(3f, 6.5f); p.lineTo(13f, 6.5f)
      p.addCircle(5.5f, 10.5f, 2f, android.graphics.Path.Direction.CW)
      p.addCircle(10.5f, 10.5f, 2f, android.graphics.Path.Direction.CW)
      p.moveTo(7.5f, 10.5f); p.lineTo(8.5f, 10.5f)
      c.translate(pad, pad)
      c.scale(box / 16f, box / 16f)
      c.drawPath(p, paint)
    }
  }

  /** Консоль-хук URL (duopulse-139): SPA-навигации m.youtube (Navigation
   *  API — pushState не зовётся) shouldOverrideUrlLoading не видит; здесь
   *  страница сама репортит location.href (префикс DPURL:, ловит
   *  WebChromeClient), navigatesuccess — мгновенно, интервал — фолбэк. */
  private fun installUrlWatch(wv: WebView) {
    val js = "(function(){if(window.__dpUrlWatch)return;window.__dpUrlWatch=1;" +
      "var s=function(){console.log('DPURL:'+location.href)};" +
      "if(window.navigation)navigation.addEventListener('navigatesuccess',s);" +
      "setInterval(s,700)})"
    wv.evaluateJavascript("$js()", null)
  }

  /** Пейлоад assets/duopulse/google-video.js (кэш на процесс). */
  private var googleVideoJs: String? = null

  /** Хост поиска Google (google.com, google.com.ua, …). */
  private val GOOGLE_HOST = Regex("(^|\\.)google\\.[a-z.]+$")

  private fun googleVideoScript(wv: WebView): String {
    googleVideoJs?.let { return it }
    val js = try {
      wv.context.assets.open("duopulse/google-video.js")
        .use { it.readBytes().toString(Charsets.UTF_8) }
    } catch (e: Exception) {
      Log.d(TAG, "google-video: пейлоад не прочитан (${e.message})")
      ""
    }
    googleVideoJs = js
    return js
  }

  /** Перехват видео-результатов выдачи Google (duopulse-236, жалоба «открываю
   *  видео из поиска — реклама не блокируется, играет прямо на сайте Google»):
   *  миниатюра «▶» и заголовок ролика YouTube открывают плеер Google в самом
   *  документе выдачи — без навигации, мимо shouldOverrideUrlLoading /
   *  onPageStarted / DPURL. Пейлоад ловит клик раньше обработчиков страницы
   *  и репортит 'DPYT:<id>' консолью (onConsole). Document-start — на всяком
   *  документе (хост проверяет сам скрипт). */
  private fun installGoogleVideo(wv: WebView) {
    try {
      if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
      val js = googleVideoScript(wv)
      if (js.isEmpty()) return
      WebViewCompat.addDocumentStartJavaScript(wv, js, setOf("*"))
    } catch (e: Exception) {
      Log.d(TAG, "google-video: document-start не зарегистрирован (${e.message})")
    }
  }

  /** Регистрация пейлоада меты «установить как приложение» (duopulse-250)
   *  document-start'ом: слушатель probe стоит с создания документа — пункту
   *  «📦» ⋮-меню мета достанется свежей даже на медленных страницах. */
  private fun installWebappMeta(wv: WebView) {
    try {
      if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
      val js = MobileWebappsHelper.payloadJs(wv.context)
      if (js.isEmpty()) return
      WebViewCompat.addDocumentStartJavaScript(wv, js, setOf("*"))
    } catch (e: Exception) {
      Log.d(TAG, "webapp-meta: document-start не зарегистрирован (${e.message})")
    }
  }

  /** Регистрация пейлоада адреса видео страницы (duopulse-294): только
   *  документы Instagram (хост проверяет и сам скрипт) — наблюдатель вешается
   *  с создания документа, <video> эмбеда ловится в момент появления. */
  private fun installPageVideo(wv: WebView) {
    try {
      if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
      val js = pageVideoScript(wv)
      if (js.isEmpty()) return
      // правило origin — без пути: «https://www.instagram.com/*» WebView
      // отвергает как invalid (поймано смоуком duopulse-294)
      WebViewCompat.addDocumentStartJavaScript(
        wv, js, setOf("https://www.instagram.com", "https://instagram.com"))
    } catch (e: Exception) {
      Log.d(TAG, "page-video: document-start не зарегистрирован (${e.message})")
    }
  }

  /** Регистрация холста страницы по умолчанию (duopulse-323, жалоба «на
   *  некоторых сайтах дизайн открывается не так, как предусмотрен: шрифт
   *  сливается с фоном, в Chrome всё нормально», пример notino.ua): WebView
   *  оверлея непрозрачно тёмный (duopulse-202 — без белой вспышки до первой
   *  отрисовки сайта), и Chromium этим цветом рисует ХОЛСТ страницы, если
   *  сайт не задал фон <html>/<body> — такие сайты (в Chrome холст белый)
   *  стояли тёмным текстом на тёмном. Пейлоад assets/duopulse/
   *  canvas-default.js document-start'ом на всяком документе рисует холст
   *  цветом браузера по умолчанию, пока сайт не задал фон сам; верхний
   *  документ и не about: — проверяет сам скрипт. */
  private fun installCanvasDefault(wv: WebView) {
    try {
      if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
      val js = canvasDefaultScript(wv)
      if (js.isEmpty()) return
      WebViewCompat.addDocumentStartJavaScript(wv, js, setOf("*"))
    } catch (e: Exception) {
      Log.d(TAG, "canvas-default: document-start не зарегистрирован (${e.message})")
    }
  }

  /** Пейлоад assets/duopulse/canvas-default.js (кэш на процесс). */
  private var canvasDefaultJs: String? = null

  private fun canvasDefaultScript(wv: WebView): String {
    canvasDefaultJs?.let { return it }
    val js = try {
      wv.context.assets.open("duopulse/canvas-default.js")
        .use { it.readBytes().toString(Charsets.UTF_8) }
    } catch (e: Exception) {
      Log.d(TAG, "canvas-default: пейлоад не прочитан (${e.message})")
      ""
    }
    canvasDefaultJs = js
    return js
  }

  /** duopulse-323: фолбэк рантайма без DOCUMENT_START_SCRIPT — тот же
   *  пейлоад после загрузки (идемпотентен, маркер __dpCanvasDefault): первая
   *  отрисовка успевает пройти на подложке, дальше холст как в Chrome. */
  private fun injectCanvasDefaultLate(wv: WebView) {
    if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
    val js = canvasDefaultScript(wv)
    if (js.isEmpty()) return
    wv.evaluateJavascript(js, null)
  }

  /** Регистрация пейлоада повтора опроса подписи (duopulse-308, жалоба «не
   *  могу опять зайти в електронний суд через Дію»: алерт «Виникла помилка під
   *  час запиту до сервера undefined»): id.gov.ua/diiaid-auth (Дія.Підпис из
   *  «Електронного суду») опрашивает POST /ajax-diia-request каждые 10 с,
   *  пока пользователь подписывает в приложении Дії — DuoPulse в это время в
   *  фоне, и первый же опрос, упавший на сети (усыпление фоновых, смена сети
   *  на возврате) либо на 5xx, сайт считает фатальным: QR исчезает, алерт,
   *  опрос прекращается. Пейлоад повторяет такой запрос молча, с паузой
   *  1→15 с, тем же XHR — для сайта запрос «долго шёл». Document-start на
   *  id.gov.ua: подмена XMLHttpRequest обязана стоять ДО скриптов страницы
   *  (наследник сайт создаёт уже своим new). */
  private fun installDiiaPollRetry(wv: WebView) {
    try {
      if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
      val js = diiaPollScript(wv)
      if (js.isEmpty()) return
      WebViewCompat.addDocumentStartJavaScript(
        wv, js, setOf("https://id.gov.ua", "https://www.id.gov.ua"))
    } catch (e: Exception) {
      Log.d(TAG, "diia-poll: document-start не зарегистрирован (${e.message})")
    }
  }

  /** Пейлоад assets/duopulse/diia-poll-retry.js (кэш на процесс). */
  private var diiaPollJs: String? = null

  private fun diiaPollScript(wv: WebView): String {
    diiaPollJs?.let { return it }
    val js = try {
      wv.context.assets.open("duopulse/diia-poll-retry.js")
        .use { it.readBytes().toString(Charsets.UTF_8) }
    } catch (e: Exception) {
      Log.d(TAG, "diia-poll: пейлоад не прочитан (${e.message})")
      ""
    }
    diiaPollJs = js
    return js
  }

  /** Фолбэк рантайма без DOCUMENT_START_SCRIPT: пейлоад после загрузки
   *  страницы id.gov.ua (идемпотентен — маркер __dpDiiaPoll; первый запрос
   *  подписи уходит позже onPageFinished — опросы тем более). */
  private fun injectDiiaPollRetryLate(wv: WebView, url: String) {
    if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
    val host = try { Uri.parse(url).host?.lowercase() } catch (e: Exception) { null }
    if (host != "id.gov.ua" && host != "www.id.gov.ua") return
    val js = diiaPollScript(wv)
    if (js.isEmpty()) return
    wv.evaluateJavascript(js, null)
  }

  /** Регистрация преролл-детектора самообучения адблока (duopulse-315,
   *  паритет десктопа duopulse-314): document-start на ВСЕХ http(s)
   *  документах — хост проверяет сам пейлоад (только top-документ, семью
   *  YouTube пропускает); доклад «DPADLEARN:» консолью ловит onConsole →
   *  JNI MobileAdblockNative.learn → AdblockService::learn_ad_hosts. */
  private fun installAdLearn(wv: WebView) {
    try {
      if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
      val js = adLearnScript(wv)
      if (js.isEmpty()) return
      WebViewCompat.addDocumentStartJavaScript(wv, js, setOf("*"))
    } catch (e: Exception) {
      Log.d(TAG, "ad-learn: document-start не зарегистрирован (${e.message})")
    }
  }

  /** Пейлоад assets/duopulse/ad-learn.js (кэш на процесс). */
  private var adLearnJs: String? = null

  private fun adLearnScript(wv: WebView): String {
    adLearnJs?.let { return it }
    val js = try {
      wv.context.assets.open("duopulse/ad-learn.js")
        .use { it.readBytes().toString(Charsets.UTF_8) }
    } catch (e: Exception) {
      Log.d(TAG, "ad-learn: пейлоад не прочитан (${e.message})")
      ""
    }
    adLearnJs = js
    return js
  }

  /** Фолбэк рантайма без DOCUMENT_START_SCRIPT: тот же пейлоад после
   *  загрузки страницы (идемпотентен — маркер __dpAdLearn). */
  private fun injectAdLearnLate(wv: WebView) {
    if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
    val js = adLearnScript(wv)
    if (js.isEmpty()) return
    wv.evaluateJavascript(js, null)
  }

  /** Пейлоад assets/duopulse/page-video.js (кэш на процесс). */
  private var pageVideoJs: String? = null

  private fun pageVideoScript(wv: WebView): String {
    pageVideoJs?.let { return it }
    val js = try {
      wv.context.assets.open("duopulse/page-video.js")
        .use { it.readBytes().toString(Charsets.UTF_8) }
    } catch (e: Exception) {
      Log.d(TAG, "page-video: пейлоад не прочитан (${e.message})")
      ""
    }
    pageVideoJs = js
    return js
  }

  /** Фолбэк рантайма без DOCUMENT_START_SCRIPT: пейлоад адреса видео после
   *  загрузки страницы Instagram (идемпотентен — маркер __dpPageVideo; адрес
   *  пункт меню и «⬇» спросят по требованию). */
  private fun injectPageVideoLate(wv: WebView, url: String) {
    if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
    val host = try { Uri.parse(url).host?.lowercase() } catch (e: Exception) { null }
    if (!MobileInstagram.isInstagramHost(host)) return
    val js = pageVideoScript(wv)
    if (js.isEmpty()) return
    wv.evaluateJavascript(js, null)
  }

  /** «⬇ Скачать видео» / тап «⬇» на странице Instagram (duopulse-294): адрес
   *  спрашивает пейлоад (window.__duopulsePageVideo — JSON {url,name,…}),
   *  файл качает MobilePageVideo в Movies/DuoPulse, ход — пилюлей внизу
   *  оверлея. Ответ false — не страница Instagram (вызывающий скажет свое). */
  private fun startPageVideoDownload(wv: WebView): Boolean {
    val act = MainActivity.current ?: return false
    if (!MobileInstagram.isInstagramHost(Uri.parse(wv.url ?: "").host)) return false
    if (pageVideoBusy) {
      Toast.makeText(act, "⬇ Видео уже качается", Toast.LENGTH_SHORT).show()
      return true
    }
    wv.evaluateJavascript(
      "(function(){try{return window.__duopulsePageVideo?window.__duopulsePageVideo():''}catch(e){return ''}})()"
    ) { v ->
      // результат evaluateJavascript — JSON-литерал строки: снимаем кавычки
      val raw = try { org.json.JSONTokener(v).nextValue() as? String } catch (e: Exception) { null }
      val info = raw?.takeIf { it.isNotEmpty() }?.let { s ->
        try { org.json.JSONObject(s) } catch (e: Exception) { null }
      }
      val videoUrl = info?.optString("url", "")?.takeIf { it.startsWith("https://") }
      if (info == null || videoUrl == null) {
        Toast.makeText(act, "На этой странице нет видео для скачивания", Toast.LENGTH_SHORT).show()
        return@evaluateJavascript
      }
      pageVideoBusy = true
      pageVideoStatus("⬇ Качаю видео…", 0)
      Log.d(TAG, "page-video: качаю ${videoUrl.take(80)}…")
      MobilePageVideo.download(act, videoUrl, info.optString("name", ""), { done, total ->
        pageVideoStatus(pageVideoProgress(done, total), 0)
      }) { r ->
        pageVideoBusy = false
        r.onSuccess { place ->
          Log.d(TAG, "page-video: сохранено $place")
          pageVideoStatus("⬇ Сохранено: $place", 6000)
        }.onFailure { e ->
          Log.d(TAG, "page-video: не удалось (${e.message})")
          pageVideoStatus("⬇ Не получилось: ${e.message ?: "ошибка сети"}", 6000)
        }
      }
    }
    return true
  }

  /** Строка хода загрузки: «⬇ Видео: 45% · 6.3 из 14.0 МБ» (размер не назван —
   *  сколько ушло). */
  private fun pageVideoProgress(done: Long, total: Long): String {
    val mb = { b: Long -> String.format(java.util.Locale.US, "%.1f", b / 1048576.0) }
    return if (total > 0) {
      val pct = (done * 100 / total).coerceIn(0, 100)
      "⬇ Видео: $pct% · ${mb(done)} из ${mb(total)} МБ"
    } else {
      "⬇ Видео: ${mb(done)} МБ"
    }
  }

  /** Пилюля статуса загрузки внизу оверлея (как баннер «установить как
   *  приложение»): autoHideMs > 0 — погасить через столько (итог). */
  private fun pageVideoStatus(text: String, autoHideMs: Long) {
    val ov = overlay ?: return
    val act = MainActivity.current ?: return
    pageVideoHide?.let { ov.removeCallbacks(it) }
    pageVideoHide = null
    var pill = pageVideoPill
    if (pill == null || pill.parent !== ov) {
      val dp = { v: Int -> (v * act.resources.displayMetrics.density).toInt() }
      val made = TextView(act)
      made.setTextColor(Color.parseColor("#F2F7EE")) // --text-primary
      made.textSize = 13f
      made.maxLines = 2
      made.setPadding(dp(14), dp(8), dp(14), dp(8))
      made.background = GradientDrawable().apply {
        cornerRadius = dp(18).toFloat()
        setColor(Color.parseColor("#1d282b")) // --bg-elevated
        setStroke(dp(1), Color.argb(64, 189, 254, 79)) // рамка .m-menu
      }
      made.elevation = dp(8).toFloat()
      ov.addView(
        made,
        FrameLayout.LayoutParams(
          FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT,
          Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply { bottomMargin = dp(14) },
      )
      pill = made
      pageVideoPill = made
    }
    pill.text = text
    pill.visibility = View.VISIBLE
    if (autoHideMs > 0) {
      val hide = Runnable { pill.visibility = View.GONE }
      pageVideoHide = hide
      ov.postDelayed(hide, autoHideMs)
    }
  }

  private var pageVideoBusy = false
  private var pageVideoPill: TextView? = null
  private var pageVideoHide: Runnable? = null

  /** Фолбэк рантайма без DOCUMENT_START_SCRIPT: пейлоад меты после загрузки
   *  (идемпотентен — маркер __dpWebappMeta; probe из install самодостаточен,
   *  подпись пункта меню — единственный потребитель «раннего» старта). */
  private fun injectWebappMetaLate(wv: WebView) {
    if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
    val js = MobileWebappsHelper.payloadJs(wv.context)
    if (js.isEmpty()) return
    wv.evaluateJavascript(js, null)
  }

  /** Фолбэк рантайма без DOCUMENT_START_SCRIPT: тот же пейлоад после загрузки
   *  страницы поиска (идемпотентен — маркер __dpGoogleVideo); клик раньше
   *  окончания загрузки остаётся за Google. */
  private fun injectGoogleVideoLate(wv: WebView, url: String) {
    if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
    val host = try {
      Uri.parse(url).host?.lowercase()
    } catch (e: Exception) {
      null
    }
    if (host == null || !GOOGLE_HOST.containsMatchIn(host)) return
    val js = googleVideoScript(wv)
    if (js.isEmpty()) return
    wv.evaluateJavascript(js, null)
  }

  /** Пейлоад assets/duopulse/page-translate.js (кэш на процесс). */
  private var pageTranslateJs: String? = null

  private fun pageTranslateScript(wv: WebView): String {
    pageTranslateJs?.let { return it }
    val js = try {
      wv.context.assets.open("duopulse/page-translate.js")
        .use { it.readBytes().toString(Charsets.UTF_8) }
    } catch (e: Exception) {
      Log.d(TAG, "page-translate: пейлоад не прочитан (${e.message})")
      ""
    }
    pageTranslateJs = js
    return js
  }

  /** Перевод всей страницы оверлея (duopulse-245, паритет десктопа 244):
   *  пейлоад в каждый документ (onPageFinished — переводу ранний старт не
   *  нужен, вход всегда от пользователя через «⋮»-меню; идемпотентен —
   *  маркер __dpPageTranslate). Транспорт — веб-фетч gtx из самой страницы
   *  (duopulse-208, браузерный TLS-профиль). */
  private fun injectPageTranslate(wv: WebView) {
    val js = pageTranslateScript(wv)
    if (js.isEmpty()) return
    wv.evaluateJavascript(js, null)
  }

  /** Пункт «Перевести страницу…» (⋮-меню): старт перевода текущего
   *  документа (цель — последняя выбранная либо «ru»; пусто до инжекции —
   *  guarded-вызов молчит, повтор из бара пойдёт после загрузки). */
  private fun beginPageTranslate(wv: WebView) {
    wv.evaluateJavascript(
      "window.__duopulsePageTranslate && window.__duopulsePageTranslate.begin()", null)
  }
}/*
 * duopulse-290 — ВКЛАДКИ web-оверлея и строка закладок шапки (жалоба «в
 * мобильной версии не могу открыть несколько вкладок, и если зашёл на
 * страницу — нет меню закладок сверху, они только при старте»):
 *  - страницы — вкладки: каждая в своём WebView (createWebTab), состояние
 *    документа — в клиенте TabClient; активная видна, фоновые GONE и на
 *    паузе. Лист вкладок стартового экрана (src/mobile/tabs.ts) показывает
 *    и видео, и страницы: зеркало ходит хуком __duopulseWebTabs в
 *    UI-webview, выбор/закрытие — команды mobile_web_select /
 *    mobile_web_close_tab;
 *  - каждый open() — новая вкладка (кроме пустой активной), «⌂ домой» только
 *    прячет оверлей (прежде разбирал: страницы гибли), системный «назад» по
 *    исчерпании истории закрывает вкладку, последняя — оверлей;
 *  - долгое нажатие на ссылку — «Открыть в новой вкладке», «⋮» — «Новая
 *    вкладка»; вкладка извне (картинка из системы, приложение-ярлык) при
 *    закрытии с живыми соседями соседа не показывает — оверлей прячется, как
 *    прежде закрывался;
 *  - строка закладок — третий ряд шапки: та же модель, что у строки под
 *    адресом старта (duopulse-219), данными хука __duopulseBookmarkBar.
 */


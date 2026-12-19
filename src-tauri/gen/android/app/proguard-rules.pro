# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile
# duopulse-083: Kotlin-хелпер OTA-установки (MobileUpdateHelper.install)
# зовётся из Rust по имени через JNI — ссылок в Java/Kotlin-коде нет, без
# keep R8 переименует/удалит класс (грабля novagrid-063)
-keep class dev.duopulse.mobile.MobileUpdateHelper { *; }
# duopulse-102: тот же JNI-вызов у внешнего открытия ссылок (MobileOpenHelper.open).
# Правило proguard-wry.pro «dev.duopulse.mobile.* → native <methods>» держит имя
# класса, но НЕ его методы: R8 (release, optimization.enable=true) выпилил open(),
# и каждый ввод omnibox без YouTube-видео падал «helper: Java exception was thrown»
# (репродьюс живьём на release 0.1.14; смоук duopulse-085 гонял debug — без R8)
-keep class dev.duopulse.mobile.MobileOpenHelper { *; }
# duopulse-112: JNI-хелперы аккаунта Aila — Keystore-секреты (синоним DPAPI
# десктопа: ключ синка/токен) и системный буфер обмена для паролей.
# Та же грабля, что 083/102: без Java-ссылок R8 вырезает методы.
-keep class dev.duopulse.mobile.MobileKeystoreHelper { *; }
-keep class dev.duopulse.mobile.MobileClipboardHelper { *; }
# duopulse-121: JNI-хелпер загрузки музыки (MobileDownloadHelper.saveMusic) —
# та же грабля, что 083/102: без Java-ссылок R8 вырезает метод в release.
-keep class dev.duopulse.mobile.MobileDownloadHelper { *; }
# duopulse-119: JNI-хелпер приёма PDF из «Открыть с помощью»
# (MobilePdfHelper.take) — та же грабля, что 083/102/121: без Java-ссылок
# R8 вырезает метод в release.
-keep class dev.duopulse.mobile.MobilePdfHelper { *; }
# duopulse-126: JNI-хелпер нативного web-оверлея (MobileWebHelper.open/
# close) — та же грабля, что 083/102/119/121: без Java-ссылок R8 вырезает
# методы в release.
-keep class dev.duopulse.mobile.MobileWebHelper { *; }
# duopulse-144: JNI-мост движка блокировщика (MobileAdblockNative.* —
# external-методы зовутся shouldInterceptRequest'ом оверлея; символы
# Java_dev_duopulse_mobile_MobileAdblockNative_* экспортирует libduopulse_lib).
# Та же грабля, что 083/102/126: без Java-ссылок из generated-кода R8
# переименует класс и каждый external-вызов упадёт UnsatisfiedLinkError.
-keep class dev.duopulse.mobile.MobileAdblockNative { *; }
# duopulse-179: JNI-хелпер приёма видео из «Открыть с помощью»
# (MobileVideoHelper.take) — та же грабля, что 083/102/119: без Java-ссылок
# R8 вырезает метод в release.
-keep class dev.duopulse.mobile.MobileVideoHelper { *; }
# duopulse-286: JNI-хелпер приёма изображений из «Открыть с помощью»
# (MobileImageHelper.take — mobile_image.rs зовёт по имени через JNI; take
# опрашивается поллом мобильного UI на каждом старте, src/mobile/image.ts).
# Та же грабля, что 179: без Java-ссылок R8 вырезает метод в release.
-keep class dev.duopulse.mobile.MobileImageHelper { *; }
# duopulse-168: JNI-хелпер локального ASR-движка (MobileAsrHelper.external
# nativeInit/nativeTranscribe/nativeFree — libwhisperjni.so; зовётся из Rust
# по имени через JNI, asr/engine.rs local_jni). Та же грабля, что 083/102:
# без Java-ссылок R8 вырезает/переименует методы — UnsatisfiedLinkError.
-keep class dev.duopulse.mobile.MobileAsrHelper { *; }
# duopulse-170: JNI-хелпер прокси WebView (MobileProxyHelper.apply/clear —
# ProxyController, зовётся из Rust mobile_vpn.rs по имени через JNI). Та же
# грабля, что 083/102/119: без Java-ссылок R8 вырезает/переименует методы.
-keep class dev.duopulse.mobile.MobileProxyHelper { *; }
# duopulse-171: JNI-хелпер SAF-пикера .conf профиля WireGuard
# (MobileVpnHelper.pick, зовётся из Rust mobile_vpn.rs по имени через JNI).
# Та же грабля, что 083/102/119/170: без Java-ссылок R8 вырезает/переименует
# методы — UnsatisfiedLinkError в release.
-keep class dev.duopulse.mobile.MobileVpnHelper { *; }
# duopulse-193: JNI-мост закладок web-оверлея (MobileBookmarksNative.*
# external hasBookmark/toggleBookmark — символы
# Java_dev_duopulse_mobile_MobileBookmarksNative_* экспортирует
# libduopulse_lib; зовётся меню «⋮» оверлея). Та же грабля, что 083/102/144.
-keep class dev.duopulse.mobile.MobileBookmarksNative { *; }
# duopulse-250: JNI-мост иконки ярлыка «сайт как приложение»
# (MobileWebappsNative.external icon — символ
# Java_dev_duopulse_mobile_MobileWebappsNative_icon экспортирует
# libduopulse_lib; зовётся установкой из меню «⋮» оверлея). Та же грабля,
# что 083/102/144/193.
-keep class dev.duopulse.mobile.MobileWebappsNative { *; }
# duopulse-274: JNI-хелпер приёма документов Word (MobileDocxHelper.take/
# save/pick_save — mobile_docx.rs зовёт их по имени через JNI; take опрашивается
# поллом мобильного UI на каждом старте, src/mobile/docs.ts). Та же грабля, что
# 083/102/119/179: без Java-ссылок R8 вырезал класс в release — каждый старт
# release-APK заканчивался тостом «DOCX: helper: Java exception was thrown»
# (жалоба Артёма). Страховка от повторения — тест
# mobile_docx::tests::jni_helpers_have_proguard_keeps.
-keep class dev.duopulse.mobile.MobileDocxHelper { *; }

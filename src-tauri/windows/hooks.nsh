;; DuoPulse — хуки NSIS-установщика (duopulse-286: изображения в «Открыть с
;; помощью»). Подключён tauri.conf.json → bundle.windows.nsis.installerHooks;
;; tauri-bundler вставляет !insertmacro NSIS_HOOK_POSTINSTALL и
;; NSIS_HOOK_POSTUNINSTALL в свой installer.nsi — в этих местах уже определены
;; ${MAINBINARYNAME} (имя exe), $INSTDIR, SHCTX (HKCU/HKLM — по контексту
;; установщика: у DuoPulse installMode=currentUser → HKCU) и $UpdateMode.
;;
;; Почему НЕ fileAssociations (как PDF/видео/docx): NSIS-шаблон Tauri на
;; каждую ассоциацию выполняет APP_ASSOCIATE — пишет ProgId значением
;; «(По умолчанию)» раздела .ext, то есть ЗАБИРАЕТ дефолт расширения (так
;; DuoPulse стал просмотрщиком PDF). Для картинок это молча уводило бы двойной
;; клик от «Фотографий», а в задаче (duopulse-286) просили другое: «в списке
;; программ не зарегистрирована наша программа и я не могу ею открыть».
;; Хук регистрирует ТОЛЬКО кандидатуру:
;;   - ProgId «DuoPulse.Image» — описание, иконка и команда «open»;
;;   - своё значение в .ext\OpenWithProgids — меню «Открыть с помощью»;
;;   - Applications\<exe> (FriendlyAppName + SupportedTypes) — список
;;     «Выбрать другое приложение» с понятным именем.
;; Значение «(По умолчанию)» .ext и UserChoice не трогаем: дефолт остаётся у
;; текущего просмотрщика, «Всегда» пользователь выбирает сам.
;; Список расширений = SHELL_IMAGE_EXTENSIONS (src-tauri/src/main.rs) —
;; тест image_extensions_match_installer_hook сверяет оба списка.
;;
;; Таблицы Excel (duopulse-359) — тот же приём: ProgId «DuoPulse.Sheet» и
;; кандидатура в .xls/.xlsx (дефолт у Excel остаётся). Список =
;; SHELL_SHEET_EXTENSIONS — тест sheet_extensions_match_installer_hook.
!include LogicLib.nsh
!ifndef LOGICLIB
  !error "hooks.nsh: нужен LogicLib.nsh"
!endif

;; Одна кандидатура: ProgId в OpenWithProgids расширения + тип в SupportedTypes
;; exe. Только свои значения — чужие ProgId и значение «(По умолчанию)» .ext
;; остаются как были.
!macro DP_IMAGE_OPENWITH EXT
  WriteRegStr SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "DuoPulse.Image" ""
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\SupportedTypes" ".${EXT}" ""
!macroend

!macro DP_IMAGE_OPENWITH_REMOVE EXT
  DeleteRegValue SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "DuoPulse.Image"
!macroend

;; Кандидатура таблиц (duopulse-359): та же механика, свой ProgId.
!macro DP_SHEET_OPENWITH EXT
  WriteRegStr SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "DuoPulse.Sheet" ""
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\SupportedTypes" ".${EXT}" ""
!macroend

!macro DP_SHEET_OPENWITH_REMOVE EXT
  DeleteRegValue SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "DuoPulse.Sheet"
!macroend

;; Обновление shell: списки «Открыть с помощью» кэшируются Проводником
;; (SHCNE_ASSOCCHANGED, SHCNF_FLUSH — тот же вызов, что UPDATEFILEASSOC
;; шаблона; здесь свой — FileAssociation.nsh подключает шаблон только при
;; непустом fileAssociations).
!macro DP_IMAGE_SHELL_NOTIFY
  System::Call "shell32::SHChangeNotify(i i i i) (0x08000000, 0x1000, 0, 0)"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; ProgId: минимум, по которому shell показывает приложение в списке
  WriteRegStr SHCTX "Software\Classes\DuoPulse.Image" "" "Изображение"
  WriteRegStr SHCTX "Software\Classes\DuoPulse.Image\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr SHCTX "Software\Classes\DuoPulse.Image\shell" "" "open"
  WriteRegStr SHCTX "Software\Classes\DuoPulse.Image\shell\open" "" "Open with DuoPulse"
  WriteRegStr SHCTX "Software\Classes\DuoPulse.Image\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  ; ProgId таблиц (duopulse-359): минимум для списка «Открыть с помощью»
  WriteRegStr SHCTX "Software\Classes\DuoPulse.Sheet" "" "Таблица"
  WriteRegStr SHCTX "Software\Classes\DuoPulse.Sheet\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr SHCTX "Software\Classes\DuoPulse.Sheet\shell" "" "open"
  WriteRegStr SHCTX "Software\Classes\DuoPulse.Sheet\shell\open" "" "Open with DuoPulse"
  WriteRegStr SHCTX "Software\Classes\DuoPulse.Sheet\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  ; Applications: имя в списке «Выбрать другое приложение» и команда
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe" "FriendlyAppName" "DuoPulse"
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  !insertmacro DP_IMAGE_OPENWITH "jpg"
  !insertmacro DP_IMAGE_OPENWITH "jpeg"
  !insertmacro DP_IMAGE_OPENWITH "jfif"
  !insertmacro DP_IMAGE_OPENWITH "png"
  !insertmacro DP_IMAGE_OPENWITH "gif"
  !insertmacro DP_IMAGE_OPENWITH "webp"
  !insertmacro DP_IMAGE_OPENWITH "bmp"
  !insertmacro DP_IMAGE_OPENWITH "svg"
  !insertmacro DP_IMAGE_OPENWITH "avif"
  !insertmacro DP_IMAGE_OPENWITH "ico"
  !insertmacro DP_SHEET_OPENWITH "xls"
  !insertmacro DP_SHEET_OPENWITH "xlsx"
  !insertmacro DP_IMAGE_SHELL_NOTIFY
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; Обновление (/UPDATE): старый деинсталлятор идёт ПЕРЕД установкой новой
  ; версии — регистрацию не снимаем, установщик перепишет её сам ($INSTDIR
  ; тот же). Идём в обратном порядке: shell — в самом конце.
  ${If} $UpdateMode <> 1
    !insertmacro DP_IMAGE_OPENWITH_REMOVE "jpg"
    !insertmacro DP_IMAGE_OPENWITH_REMOVE "jpeg"
    !insertmacro DP_IMAGE_OPENWITH_REMOVE "jfif"
    !insertmacro DP_IMAGE_OPENWITH_REMOVE "png"
    !insertmacro DP_IMAGE_OPENWITH_REMOVE "gif"
    !insertmacro DP_IMAGE_OPENWITH_REMOVE "webp"
    !insertmacro DP_IMAGE_OPENWITH_REMOVE "bmp"
    !insertmacro DP_IMAGE_OPENWITH_REMOVE "svg"
    !insertmacro DP_IMAGE_OPENWITH_REMOVE "avif"
    !insertmacro DP_IMAGE_OPENWITH_REMOVE "ico"
    !insertmacro DP_SHEET_OPENWITH_REMOVE "xls"
    !insertmacro DP_SHEET_OPENWITH_REMOVE "xlsx"
    DeleteRegKey SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe"
    DeleteRegKey SHCTX "Software\Classes\DuoPulse.Image"
    DeleteRegKey SHCTX "Software\Classes\DuoPulse.Sheet"
    !insertmacro DP_IMAGE_SHELL_NOTIFY
  ${EndIf}
!macroend

// Просмотр изображений из системы (карточка duopulse-286): DuoPulse —
// кандидат «Открыть с помощью» для image/* (intent-filter из fileAssociations
// tauri.android.conf.json), Kotlin-хелпер копирует контентный URI в
// cache/image, команда mobile_image_take (mobile_image.rs) отдаёт его сюда.
// Показывает web-оверлей (mobile_web_open): WebView Android не читает ни
// content://, ни file:// из http-origin приложения, поэтому страницу-просмотрщик
// и байты картинки отдаёт intercept оверлея (MobileWebHelper.
// shouldInterceptRequest → MobileImageHelper) на псевдохосте
// duopulseimage.localhost — без сети, как WebViewAssetLoader. Вписывание в
// экран, щипок и прокрутка — жесты самого Chromium, своего просмотрщика
// поверх вкладок (как у PDF/видео) не нужно; «назад» закрывает оверлей.
//
// Чистые функции (имя копии, адрес страницы) — тесты image.test.ts;
// DOM/команды — createMobileImage (контроллер для mobile.ts: poll на старте/
// фокусе), маркеры busy/noperm — общие с PDF (pdf.ts).
import { invoke } from "@tauri-apps/api/core";
import { t } from "../i18n";
import { BUSY_RETRIES, BUSY_RETRY_MS, isBusyError, isNoPermError } from "./pdf";

/** Псевдохост локальных копий в web-оверлее (MobileImageHelper.HOST):
 *  перехват отвечает только на него, остальные адресы идут в сеть. */
export const IMAGE_HOST = "duopulseimage.localhost";

/** Имя копии в cache/image — последний сегмент пути хелпера (Android даёт
 *  «/», сегмент «\» страхует от Windows-разделителя в чужом пути). Пустая
 *  строка — пути нет (контроллер такое не открывает). */
export function imageFileName(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut >= 0 ? path.slice(cut + 1) : path;
}

/** Имя копии → адрес страницы-просмотрщика в web-оверлее: имя кодируем
 *  целиком (encodeURIComponent) — кириллица, пробелы и «#»/«?» в имени
 *  файла остаются одним сегментом пути. */
export function mobileImageUrl(fileName: string): string {
  return `https://${IMAGE_HOST}/${encodeURIComponent(fileName)}`;
}

/** Параметры контроллера от мобильного UI (mobile.ts). */
export interface MobileImageDeps {
  /** строка статуса внизу экрана (note в mobile.ts) */
  note: (text: string) => void;
  /** режим инкогнито UI — оверлей открывается в профиле текущего режима
   *  (как openUrl: инкогнито-сессия не подменяется общим профилем) */
  incognito: () => boolean;
}

interface ImagePendingFile {
  path: string;
  name: string;
}

/** Состояние для e2e-стендов (window.__duopulseMobileImage). */
export interface ImageSnapshot {
  /** оверлей с просмотрщиком открыт (последний успешный mobile_web_open) */
  open: boolean;
  name: string | null;
  /** адрес страницы-просмотрщика — им стенд находит CDP-цель оверлея */
  url: string | null;
  error: string | null;
}

/**
 * Контроллер просмотрщика: poll() зовётся мобильным UI на старте и по
 * возврату фокуса (onNewIntent при живом приложении); файл — командой
 * mobile_image_take (однократно), показ — web-оверлеем.
 */
export function createMobileImage(deps: MobileImageDeps) {
  let open = false;
  let name: string | null = null;
  let url: string | null = null;
  let error: string | null = null;

  const snapshot = (): ImageSnapshot => ({ open, name, url, error });

  /** Притянуть pending-файл из системы («Открыть с помощью»): busy — копия
   *  ещё готовится фоновым потоком хелпера, ждём и повторяем (duopulse-124);
   *  noperm — контентный URI без grant (duopulse-141) — подсказка, не стена
   *  исключения. Маркеры — общие с PDF (pdf.ts). */
  async function poll(): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      let pending: ImagePendingFile | null = null;
      try {
        pending = await invoke<ImagePendingFile | null>("mobile_image_take");
      } catch (e) {
        if (isBusyError(e) && attempt < BUSY_RETRIES) {
          await new Promise((r) => setTimeout(r, BUSY_RETRY_MS));
          continue;
        }
        if (isNoPermError(e)) {
          error = String(e);
          deps.note(
            t(
              "Изображение не открыто: нет доступа к файлу. Откройте файл ещё раз из проводника.",
            ),
          );
          return;
        }
        error = `Изображение: ${e}`;
        deps.note(error);
        return;
      }
      if (pending) await openFile(pending);
      return;
    }
  }

  async function openFile(file: ImagePendingFile): Promise<void> {
    const stored = imageFileName(file.path);
    if (!stored) {
      error = `Изображение: непонятный путь к копии «${file.path}»`;
      deps.note(error);
      return;
    }
    url = mobileImageUrl(stored);
    try {
      const r = await invoke<string>("mobile_web_open", {
        url,
        incognito: deps.incognito(),
      });
      if (r !== "opened") throw new Error(r);
      open = true;
      name = file.name;
      error = null;
      deps.note(t("Изображение «{name}» открыто.", { name: file.name }));
    } catch (e) {
      open = false;
      error = `Изображение: ${e}`;
      deps.note(error);
    }
  }

  return { poll, snapshot };
}

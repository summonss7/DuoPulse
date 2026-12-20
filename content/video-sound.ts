// DuoPulse — плашка «чиню звук» поверх локального видео (карточка
// duopulse-304, жалоба «видео открывается браузером, а звука нет»).
// Причина — кодеки AC-3/E-AC-3/DTS/TrueHD: WebView2 играет КАРТИНКУ,
// звук тихо отсутствует (движок таких дорожек не декодирует). Лечит Core
// (video_sound.rs): ffprobe находит плохую дорожку → ffmpeg конвертирует
// звук в AAC (видео копией) → вкладка перезагружается на починенную копию.
// Здесь — только статус пользователю: document-событие duopulse-audio-fix
// приходит eval'ом прямо в file://-вкладку (паттерн duopulse-audio-set,
// bridge.rs). Работает на файловых медиа-документах (protocol file:);
// обычные сайты и внутренние страницы модуль не трогает вовсе.
//
// Фазы: tools (качаем ffmpeg — свежий профиль), converting (гоним дорожку),
// done (плашка снимается, вкладку перезагружает Core), failed (причина
// остаётся — молчать нельзя, файл играет без звука).

/** Контракт события duopulse-audio-fix (detail; шлёт Core — video_sound.rs). */
export interface AudioFixDetail {
  phase: "tools" | "converting" | "done" | "failed";
  name: string;
  codec?: string;
  error?: string;
}

/** Текст плашки по фазе (чистая — тест без DOM). */
export function audioFixText(detail: AudioFixDetail): string {
  switch (detail.phase) {
    case "tools":
      return "Скачиваю ffmpeg, чтобы починить звук (один раз, ~95 МБ)…";
    case "converting":
      return `Звуковая дорожка (${detail.codec ?? "?"}) не поддержана плеером — конвертирую в AAC, вкладка перезагрузится…`;
    case "failed":
      return `Звук не поддержан: ${detail.error ?? "неизвестная ошибка"}`;
    default:
      return "";
  }
}

/** Снапшот для e2e/диагностики (window.__duopulseVideoSound). */
export interface VideoSoundDebug {
  phase: string;
  text: string;
}

const PLAQUE_ID = "__duopulseVideoSoundFix";

function ensurePlaque(doc: Document): HTMLElement {
  let el = doc.getElementById(PLAQUE_ID);
  if (!el) {
    el = doc.createElement("div");
    el.id = PLAQUE_ID;
    // фиксированная плашка поверх видеопроигрывателя WebView2: без
    // взаимодействия (pointer-events none — управление плеера доступно),
    // контраст к любой картинке
    Object.assign(el.style, {
      position: "fixed",
      left: "12px",
      bottom: "12px",
      maxWidth: "70%",
      padding: "8px 12px",
      borderRadius: "8px",
      background: "rgba(20, 20, 26, 0.92)",
      color: "#fff",
      fontFamily: "system-ui, sans-serif",
      fontSize: "13px",
      lineHeight: "1.4",
      pointerEvents: "none",
      zIndex: "2147483000",
      boxShadow: "0 2px 10px rgba(0,0,0,0.4)",
    });
    doc.body.appendChild(el);
  }
  return el;
}

/**
 * Включить модуль в документе. Ставится бандлом на каждой странице (дёшево:
 * один слушатель), живёт только на file://-медиа-документах — Core шлёт
 * событие лишь туда, где открыл видео с плохой дорожкой.
 */
export function installVideoSoundFix(
  doc: Document = document,
  win: Window = window,
): void {
  if (win.location.protocol !== "file:") return;
  const debug: VideoSoundDebug = { phase: "", text: "" };
  (win as unknown as { __duopulseVideoSound?: VideoSoundDebug }).__duopulseVideoSound =
    debug;
  doc.addEventListener("duopulse-audio-fix", (e) => {
    const detail = (e as CustomEvent<AudioFixDetail>).detail;
    if (!detail) return;
    debug.phase = detail.phase;
    debug.text = audioFixText(detail);
    if (detail.phase === "done") {
      doc.getElementById(PLAQUE_ID)?.remove();
      return;
    }
    // неизвестная фаза без текста — не заводим пустую плашку
    if (!debug.text) return;
    // медиа-документ строится движком — body может ещё не быть (фаза tools
    // приходит через секунды после старта, но случай гонки честно ждём)
    if (!doc.body) {
      setTimeout(() => {
        if (debug.text) ensurePlaque(doc).textContent = debug.text;
      }, 200);
      return;
    }
    ensurePlaque(doc).textContent = debug.text;
  });
}

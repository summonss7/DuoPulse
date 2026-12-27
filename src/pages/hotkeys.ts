// DuoPulse — горячие клавиши таб-бара во внутренних страницах duopulse:// (duopulse-321).
// Фокус обычно внутри самой страницы (поиск «Новой вкладки», поле настроек), а
// слушатель таб-бара живёт только в хроме — Ctrl+T / Ctrl+W / Ctrl+Tab по внутренним
// страницам не работали. Набор тот же, что в src/chrome/tabbar.ts (UI) и
// content/chrome-hotkeys.js (контент); действия — те же команды Core, активную вкладку
// берём из tabs.list. Слушатель — на захвате: страница клавишу не перехватит раньше.
import { bridge } from "../bridge";

type TabLike = { id: string; active?: boolean };

const fail = (e: unknown) => console.error("hotkeys:", e);

async function list(): Promise<TabLike[]> {
  const r = (await bridge.tabs.list()) as unknown;
  if (Array.isArray(r)) return r as TabLike[];
  return ((r as { tabs?: TabLike[] })?.tabs ?? []) as TabLike[];
}

const stop = (e: KeyboardEvent) => {
  e.preventDefault();
  e.stopImmediatePropagation();
};

window.addEventListener(
  "keydown",
  (e) => {
    if (!e.ctrlKey || e.altKey || e.metaKey) return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (k === "Tab") {
      // переключение по кольцу (Shift — назад)
      stop(e);
      void list().then(async (tabs) => {
        if (!tabs.length) return;
        const i = tabs.findIndex((t) => t.active);
        const next = tabs[(Math.max(i, 0) + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length];
        await bridge.tabs.activate({ id: next.id }).catch(fail);
      }, fail);
    } else if (e.repeat) {
      return; // удержание не превращается в серию новых вкладок
    } else if (k === "t" && e.shiftKey) {
      stop(e);
      void bridge.tabs.reopen().catch(fail);
    } else if (k === "n" && e.shiftKey) {
      stop(e);
      void bridge.tabs.open({ incognito: true }).catch(fail);
    } else if (k === "t") {
      stop(e);
      void bridge.tabs.open({}).catch(fail);
    } else if (k === "w") {
      // закрыть активную вкладку — как «✕» (политика последней — на стороне Core)
      stop(e);
      void list().then(async (tabs) => {
        const active = tabs.find((t) => t.active);
        if (active) await bridge.tabs.close({ id: active.id }).catch(fail);
      }, fail);
    }
  },
  true,
);

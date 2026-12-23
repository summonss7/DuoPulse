// DuoPulse — меню папки строки закладок по наведению (duopulse-310; жалоба
// Артёма: «при наведении на подгруппу закладок избранного не всплывают
// закладки — нужно нажать»). Машина состояний без DOM: строка (bmbar.ts)
// переводит pointer-события и клики в сигналы, исходы — в openPanel/closePanel;
// панель-меню (bm-folder-panel.ts) докладывает, когда курсор на ней. Таймеры
// инъецируются — тесты на фейковых часах (bm-hover.test.ts).
//
// Правила — как в строке меню Chrome:
//  • курсор на папке HOVER_OPEN_MS — меню открывается НАВЕДЕНИЕМ (не закреплено
//    кликом); пролёт мыши по строке папку не раскрывает;
//  • наведённое меню уходит само, когда курсор покинул и папку, и панель
//    (HOVER_CLOSE_MS — время дойти вниз до панели; панель — отдельный webview,
//    её события в строку не приходят, потому она докладывает сама);
//  • при открытом наведённом меню соседняя папка переключает его сразу
//    (HOVER_SWITCH_MS); закреплённое кликом меню наведением не переключается;
//  • клик по папке открывает/переключает меню ЗАКРЕПЛЁННЫМ (живёт до клика
//    мимо/Esc); клик по открытому наведением — закрепляет (а не гасит: раньше
//    mousedown-обработчик хрома закрывал панель до клика, и «навёл, нажал»
//    оставало строку без меню); клик по закреплённому той же папки — закрывает
//    (тумблер, как у нативного);
//  • во время drag&drop строки и до ухода курсора со строки после него меню
//    наведением не открывается (ре-рендер после дропа даёт синтетический
//    pointerover на папке-приёмнике);
//  • duopulse-317: открытое наведением меню ПЕРЕЖИВАЕТ тягу — захват чипа
//    взводит close-таймер ухода, а drag-сессия отбирает у документа поток
//    pointer-событий (панель «курсор на мне» не доложит): без защиты окно
//    гасло посреди перетаскивания (жалоба «указатель появляется, но
//    исчезает само окно»). Тяга кончилась мимо меню — обычное правило
//    ухода курсора.

export const HOVER_OPEN_MS = 250;
export const HOVER_SWITCH_MS = 80;
export const HOVER_CLOSE_MS = 350;

export type HoverOutcome =
  | { act: "open"; id: number; byHover: boolean }
  | { act: "close" }
  | { act: "pin" };

export interface HoverClock {
  set(fn: () => void, ms: number): number;
  clear(id: number): void;
}

export class FolderHoverMenu {
  /** Папка открытого меню (null — меню нет). */
  private openId: number | null = null;
  /** Открыто наведением — не закреплено кликом. */
  private byHover = false;
  /** Папка под курсором (null — курсор не на папке строки). */
  private overId: number | null = null;
  /** Курсор на панели-меню. */
  private overPanel = false;
  private openTimer: number | null = null;
  private closeTimer: number | null = null;
  private drag = false;
  /** После drag&drop наведение снова действует лишь когда курсор уйдёт со
   *  строки и вернётся. */
  private quiet = false;

  constructor(
    private readonly clock: HoverClock,
    private readonly fire: (o: HoverOutcome) => void,
  ) {}

  /** Папка открытого меню и чем открыто; null — меню нет. */
  get opened(): { id: number; byHover: boolean } | null {
    return this.openId === null ? null : { id: this.openId, byHover: this.byHover };
  }

  /** Курсор вошёл на папку строки (null — ушёл с папок на фон строки). */
  enter(id: number | null): void {
    this.overId = id;
    this.cancelOpen();
    if (id === null) {
      this.armClose();
      return;
    }
    this.cancelClose();
    // закреплённое кликом меню наведением не переключается (живёт до клика
    // мимо/Esc — как меню Chrome); открытая та же папка не переоткрывается
    if (this.drag || this.quiet || (this.openId !== null && (!this.byHover || this.openId === id))) {
      return;
    }
    const ms = this.byHover && this.openId !== null ? HOVER_SWITCH_MS : HOVER_OPEN_MS;
    this.openTimer = this.clock.set(() => {
      this.openTimer = null;
      if (!this.drag && !this.quiet && this.overId === id && this.openId !== id) {
        this.show(id, true);
      }
    }, ms);
  }

  /** Курсор ушёл со строки закладок. */
  leave(): void {
    this.overId = null;
    // duopulse-317: leave самой тяги (drag-сессия забирает поток событий)
    // тишину наведения не снимает — лишь настоящий уход после dragend
    if (!this.drag) this.quiet = false;
    this.cancelOpen();
    this.armClose();
  }

  /** Панель-меню: курсор на ней (`over`) или покинул её. */
  panel(over: boolean): void {
    this.overPanel = over;
    if (over) this.cancelClose();
    else this.armClose();
  }

  /** Клик по папке строки. */
  click(id: number): void {
    this.cancelOpen();
    this.cancelClose();
    if (this.openId === id) {
      if (this.byHover) {
        this.byHover = false; // открыто наведением — клик закрепляет
        this.fire({ act: "pin" });
      } else {
        this.hide(); // закреплённое — повторный клик закрывает (тумблер)
      }
      return;
    }
    this.show(id, false);
  }

  /** Идёт drag&drop строки или панели (dragstart … dragend): открытое
   *  наведением меню живёт всю тягу — окно панели обязано дожить до дропа
   *  (duopulse-317); взведённый уходом close-таймер снят, наведение молчит. */
  dragging(on: boolean): void {
    this.drag = on;
    if (on) {
      this.quiet = true;
      this.cancelOpen();
      this.cancelClose(); // duopulse-317: захват после схода с папки — таймер ухода гасим
    } else {
      // тяга кончилась: курсор ни на папке, ни на панели (не докладывает
      // dragenter/dragover панели) — наведённое меню уходит по обычному
      // правилу ухода, не висит над омнибоксом/контентом (duopulse-317)
      this.armClose();
    }
  }

  /** Панель закрылась извне (Escape, клик мимо, Core) — меню больше нет. */
  closed(): void {
    this.openId = null;
    this.byHover = false;
    this.overPanel = false;
    this.cancelOpen();
    this.cancelClose();
  }

  private show(id: number, byHover: boolean): void {
    this.openId = id;
    this.byHover = byHover;
    this.overPanel = false;
    this.fire({ act: "open", id, byHover });
  }

  private hide(): void {
    this.openId = null;
    this.byHover = false;
    this.overPanel = false;
    this.cancelClose();
    this.fire({ act: "close" });
  }

  /** Наведённое меню закрывается, когда курсор ни на папке, ни на панели — не
   *  сразу: HOVER_CLOSE_MS даёт дойти вниз до панели. */
  private armClose(): void {
    if (this.drag || !this.byHover || this.openId === null || this.overPanel || this.overId !== null)
      return;
    if (this.closeTimer !== null) return;
    this.closeTimer = this.clock.set(() => {
      this.closeTimer = null;
      if (
        this.byHover &&
        this.openId !== null &&
        !this.overPanel &&
        this.overId === null &&
        !this.drag // duopulse-317: arm→dragstart→350мс — тяга держит окно
      ) {
        this.hide();
      }
    }, HOVER_CLOSE_MS);
  }

  private cancelOpen(): void {
    if (this.openTimer === null) return;
    this.clock.clear(this.openTimer);
    this.openTimer = null;
  }

  private cancelClose(): void {
    if (this.closeTimer === null) return;
    this.clock.clear(this.closeTimer);
    this.closeTimer = null;
  }
}

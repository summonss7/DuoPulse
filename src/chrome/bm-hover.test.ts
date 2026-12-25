// DuoPulse — меню папки строки закладок по наведению (duopulse-310): машина
// состояний без DOM на фейковых часах. Жалоба Артёма: «при наведении мыши на
// подгруппу закладок избранного не всплывают закладки, нужно нажать».
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FolderHoverMenu,
  HOVER_CLOSE_MS,
  HOVER_OPEN_MS,
  HOVER_SWITCH_MS,
  type HoverOutcome,
} from "./bm-hover";

const mk = () => {
  const out: HoverOutcome[] = [];
  const menu = new FolderHoverMenu(
    {
      set: (fn, ms) => setTimeout(fn, ms) as unknown as number,
      clear: (id) => clearTimeout(id),
    },
    (o) => out.push(o),
  );
  return { menu, out };
};
/** Открыть папку наведением (ждёт HOVER_OPEN_MS). */
const hoverOpen = (m: FolderHoverMenu, id = 1) => {
  m.enter(id);
  vi.advanceTimersByTime(HOVER_OPEN_MS);
};

describe("duopulse-310: меню папки по наведению — правила как в строке меню Chrome", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("курсор на папке 250 мс — меню открывается наведением; до срока — нет", () => {
    const { menu, out } = mk();
    menu.enter(1);
    vi.advanceTimersByTime(HOVER_OPEN_MS - 1);
    expect(out).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(out).toEqual([{ act: "open", id: 1, byHover: true }]);
  });

  it("пролёт мыши по строке папку не раскрывает", () => {
    const { menu, out } = mk();
    menu.enter(1);
    vi.advanceTimersByTime(100);
    menu.enter(null); // ушли на фон строки
    vi.advanceTimersByTime(1000);
    expect(out).toEqual([]);
  });

  it("наведённое меню уходит само после ухода курсора — с задержкой на дорогу до панели", () => {
    const { menu, out } = mk();
    hoverOpen(menu);
    menu.leave();
    vi.advanceTimersByTime(HOVER_CLOSE_MS - 1);
    expect(out).toHaveLength(1); // ещё открыто
    vi.advanceTimersByTime(1);
    expect(out).toEqual([{ act: "open", id: 1, byHover: true }, { act: "close" }]);
    expect(menu.opened).toBeNull();
  });

  it("курсор на панели держит наведённое меню; ушёл с панели — меню закрывается", () => {
    const { menu, out } = mk();
    hoverOpen(menu);
    menu.leave();
    vi.advanceTimersByTime(100);
    menu.panel(true);
    vi.advanceTimersByTime(10 * HOVER_CLOSE_MS);
    expect(out).toHaveLength(1); // панель под курсором — живёт
    menu.panel(false);
    vi.advanceTimersByTime(HOVER_CLOSE_MS);
    expect(out[out.length - 1]).toEqual({ act: "close" });
  });

  it("при открытом наведённом меню соседняя папка переключает его сразу", () => {
    const { menu, out } = mk();
    hoverOpen(menu, 1);
    menu.enter(null);
    menu.enter(2);
    vi.advanceTimersByTime(HOVER_SWITCH_MS);
    expect(out[out.length - 1]).toEqual({ act: "open", id: 2, byHover: true });
    expect(out).toHaveLength(2); // без промежуточного закрытия
  });

  it("клик открывает меню закреплённым — наведением не переключается и не закрывается", () => {
    const { menu, out } = mk();
    menu.click(1);
    expect(out).toEqual([{ act: "open", id: 1, byHover: false }]);
    menu.enter(2);
    vi.advanceTimersByTime(5000);
    menu.leave();
    vi.advanceTimersByTime(5000);
    expect(out).toHaveLength(1); // закреплено: и соседка, и уход курсора молчат
  });

  it("клик по открытому НАВЕДЕНИЕМ — закрепляет, а не гасит (regress жалобы)", () => {
    const { menu, out } = mk();
    hoverOpen(menu, 1);
    menu.click(1);
    expect(out).toEqual([{ act: "open", id: 1, byHover: true }, { act: "pin" }]);
    expect(menu.opened).toEqual({ id: 1, byHover: false });
    menu.leave();
    vi.advanceTimersByTime(5000);
    expect(out).toHaveLength(2); // закреплено — не закрылось
  });

  it("тумблер: повторный клик по закреплённому меню той же папки закрывает", () => {
    const { menu, out } = mk();
    menu.click(1);
    menu.click(1);
    expect(out).toEqual([{ act: "open", id: 1, byHover: false }, { act: "close" }]);
  });

  it("клик по другой папке при открытом меню — переключает закреплённым", () => {
    const { menu, out } = mk();
    hoverOpen(menu, 1);
    menu.click(2);
    expect(out[out.length - 1]).toEqual({ act: "open", id: 2, byHover: false });
  });

  it("клик по папке во время паузы наведения отменяет её и открывает сразу", () => {
    const { menu, out } = mk();
    menu.enter(1);
    vi.advanceTimersByTime(100);
    menu.click(1);
    vi.advanceTimersByTime(1000);
    expect(out).toEqual([{ act: "open", id: 1, byHover: false }]);
  });

  it("drag&drop: во время тяги наведение молчит; после дропа — пока курсор стоит в точке дропа", () => {
    const { menu, out } = mk();
    menu.enter(1);
    vi.advanceTimersByTime(100);
    menu.dragging(true);
    vi.advanceTimersByTime(1000);
    expect(out).toEqual([]); // armed-таймер тяги не дождался
    menu.dragAt(100, 100); // dragover над папкой
    menu.dragging(false);
    // ре-рендер после дропа: синтетический pointerover В ТОЧКЕ дропа
    menu.enter(1, { x: 100, y: 100 });
    vi.advanceTimersByTime(1000);
    expect(out).toEqual([]);
    menu.leave();
    hoverOpen(menu, 1);
    expect(out).toEqual([{ act: "open", id: 1, byHover: true }]);
  });

  // --- duopulse-332: жалоба «после перетаскивания из папки в папку при
  // наведении на подраздел список не открывается — нужно зайти по-новой»:
  // тишина после тяги держалась до ухода курсора со строки, а после дропа
  // курсор остаётся на строке (в панели) — ухода нет, наведение молчало.
  it("duopulse-332: после дропа реальный сдвиг курсора на соседнюю папку открывает её меню без ухода со строки", () => {
    const { menu, out } = mk();
    menu.dragging(true);
    menu.dragAt(100, 100); // dragover над папкой 2
    menu.dragging(false); // дроп на папку 2 — курсор остался на строке
    menu.enter(2, { x: 100, y: 100 }); // синтетический pointerover приёмника
    vi.advanceTimersByTime(10 * HOVER_OPEN_MS);
    expect(out).toEqual([]); // без движения курсора меню не вскакивает
    menu.enter(3, { x: 140, y: 100 }); // повёл курсор на соседнюю папку
    vi.advanceTimersByTime(HOVER_OPEN_MS);
    expect(out).toEqual([{ act: "open", id: 3, byHover: true }]);
  });

  it("duopulse-332: возврат на папку-приёмник после ухода с неё тоже открывает её меню", () => {
    const { menu, out } = mk();
    menu.dragging(true);
    menu.dragAt(100, 100);
    menu.dragging(false);
    menu.enter(2, { x: 100, y: 100 });
    menu.enter(null, { x: 160, y: 120 }); // ушли на чип строки
    menu.enter(2, { x: 101, y: 99 }); // вернулись на папку-приёмник
    vi.advanceTimersByTime(HOVER_OPEN_MS);
    expect(out).toEqual([{ act: "open", id: 2, byHover: true }]);
  });

  it("duopulse-332: курсор в точке дропа на ДРУГОЙ папке — открытое наведением меню уходит (без зомби)", () => {
    const { menu, out } = mk();
    hoverOpen(menu, 1);
    menu.dragging(true);
    menu.dragAt(100, 100);
    menu.dragging(false); // дроп на папку 2 при открытом меню папки 1
    menu.panel(false);
    menu.enter(2, { x: 100, y: 100 }); // синтетический pointerover приёмника
    vi.advanceTimersByTime(HOVER_CLOSE_MS);
    expect(out).toEqual([{ act: "open", id: 1, byHover: true }, { act: "close" }]); // меню 1 ушло, меню 2 не открылось
    expect(menu.opened).toBeNull();
  });

  it("duopulse-332: дроп на панель — открытое меню живёт; возврат на строку настоящим движением открывает папку", () => {
    const { menu, out } = mk();
    hoverOpen(menu, 1);
    menu.leave();
    menu.panel(true); // курсор на панели
    menu.dragging(true); // тяга панели
    menu.dragging(false); // дроп в панель: у строки точки тяги нет
    vi.advanceTimersByTime(10 * HOVER_CLOSE_MS);
    expect(out).toHaveLength(1); // панель держит
    menu.panel(false); // курсор ушёл с панели на строку
    menu.enter(2, { x: 30, y: 8 }); // настоящий вход (сравнивать не с чем)
    vi.advanceTimersByTime(HOVER_SWITCH_MS);
    expect(out[out.length - 1]).toEqual({ act: "open", id: 2, byHover: true });
    expect(out).toHaveLength(2); // переключение без промежуточного закрытия
  });

  it("duopulse-332: во время самой тяги настоящий вход тишину не снимает", () => {
    const { menu, out } = mk();
    menu.dragging(true);
    menu.dragAt(100, 100);
    menu.enter(3, { x: 300, y: 300 });
    menu.dragging(false);
    menu.enter(3, { x: 100, y: 100 }); // синтетический pointerover в точке дропа
    vi.advanceTimersByTime(10 * HOVER_OPEN_MS);
    expect(out).toEqual([]); // вход во время тяги тишину не снял
    menu.enter(3, { x: 112, y: 100 }); // сдвиг курсора — наведение снова действует
    vi.advanceTimersByTime(HOVER_OPEN_MS);
    expect(out).toEqual([{ act: "open", id: 3, byHover: true }]);
  });

  it("duopulse-317: тяга не гасит наведённое меню — close-таймер, взведённый на хвате, снят", () => {
    const { menu, out } = mk();
    hoverOpen(menu, 1);
    menu.enter(null); // схватили чип: курсор сошёл с папки — таймер ухода взведён
    menu.dragging(true); // dragstart той же секунды (указатель перетаскивания)
    vi.advanceTimersByTime(10 * HOVER_CLOSE_MS);
    expect(out).toEqual([{ act: "open", id: 1, byHover: true }]); // живо всю тягу
    menu.panel(false); // панель: drag-сессия забрала поток pointer-событий
    vi.advanceTimersByTime(10 * HOVER_CLOSE_MS);
    expect(out).toHaveLength(1); // окно не исчезает
  });

  it("duopulse-317: конец тяги при курсоре ни на папке, ни на панели закрывает меню (нет зомби)", () => {
    const { menu, out } = mk();
    hoverOpen(menu, 1);
    menu.enter(null);
    menu.dragging(true);
    menu.dragging(false); // дроп мимо меню: омнибокс/контент
    vi.advanceTimersByTime(HOVER_CLOSE_MS - 1);
    expect(out).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(out[out.length - 1]).toEqual({ act: "close" });
  });

  it("duopulse-317: конец тяги на панели (dragenter докладывает «курсор на мне») — меню живёт", () => {
    const { menu, out } = mk();
    hoverOpen(menu, 1);
    menu.enter(null); // курсор с папки на чип — как при хвате
    menu.dragging(true);
    menu.panel(true); // тяга над панелью: dragenter/dragover докладывают
    menu.dragging(false);
    vi.advanceTimersByTime(10 * HOVER_CLOSE_MS);
    expect(out).toHaveLength(1);
    menu.panel(false); // курсор покинул панель уже без тяги
    vi.advanceTimersByTime(HOVER_CLOSE_MS);
    expect(out[out.length - 1]).toEqual({ act: "close" });
  });

  it("duopulse-317: leave самой тяги не снимает тишину наведения (лишь настоящий уход после)", () => {
    const { menu, out } = mk();
    menu.dragging(true);
    menu.leave(); // drag-сессия стреляет pointerleave по документу-источнику
    menu.dragAt(50, 50); // dragover над папкой 2
    menu.dragging(false);
    menu.enter(2, { x: 50, y: 50 }); // синтетический pointerover ре-рендера после дропа
    vi.advanceTimersByTime(10 * HOVER_OPEN_MS);
    expect(out).toEqual([]); // тихо
    menu.leave(); // настоящий уход со строки — наведение снова действует
    hoverOpen(menu, 2);
    expect(out).toEqual([{ act: "open", id: 2, byHover: true }]);
  });

  it("внешнее закрытие (Escape, клик мимо) сбрасывает машину: уход курсора не шлёт close, клик открывает заново", () => {
    const { menu, out } = mk();
    hoverOpen(menu, 1);
    menu.closed();
    menu.leave();
    vi.advanceTimersByTime(1000);
    expect(out).toEqual([{ act: "open", id: 1, byHover: true }]);
    menu.click(1);
    expect(out[out.length - 1]).toEqual({ act: "open", id: 1, byHover: false });
  });

  it("повторный вход на открытую папку не переоткрывает её", () => {
    const { menu, out } = mk();
    hoverOpen(menu, 1);
    menu.enter(null);
    menu.enter(1);
    vi.advanceTimersByTime(1000);
    expect(out).toHaveLength(1);
  });
});

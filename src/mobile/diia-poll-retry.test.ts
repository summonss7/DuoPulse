// Юнит-тесты пейлоада повтора опроса подписи Дія.Підпис (карточка duopulse-308,
// жалоба «в мобильной версии не могу опять зайти в електронний суд через Дію,
// ошибка в скрине» — алерт «Виникла помилка під час запиту до сервера
// undefined»): источник — assets/duopulse/diia-poll-retry.js (тот же текст,
// что MobileWebHelper регистрирует document-start'ом на id.gov.ua), исполняем
// честно в happy-dom поверх ФЕЙКОВОГО XMLHttpRequest — исход каждой попытки
// задаёт сценарий (транспортная ошибка / 5xx / пустое 200 / 4xx / удача).
// Страницу представляет SendMSSRequest сайта (id.gov.ua/js/diiaid/app.js):
// onload с не-200 либо onerror — фатальный onError, тот самый алерт.
// Живой круг суд → Дія → назад и обрыв сети в фоне гоняет смоук
// e2e/mobile/applink-smoke.mjs.
// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const payload = readFileSync(
  resolve(process.cwd(), "src-tauri/gen/android/app/src/main/assets/duopulse/diia-poll-retry.js"),
  "utf8",
);

type Diag = { wrapped: number; retries: number; given: number };
type Hooks = { __dpDiiaPoll?: Diag };
const win = window as unknown as Hooks;
const happyDOM = (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM;

type Handler = ((ev: Event) => void) | null;
type Step = (x: FakeXHR) => void;

/** Фейковый XMLHttpRequest: как настоящий, событийно — readystatechange(DONE)
 *  → load|error → loadend; обработчики-свойства — те же слушатели в порядке
 *  регистрации (на этом стоит пейлоад: его слушатели встанут раньше). */
class FakeXHR extends EventTarget {
  static DONE = 4;
  static script: Step[] = [];
  static last: FakeXHR | null = null;
  readyState = 0;
  status = 0;
  responseText = "";
  method = "";
  url = "";
  headers: [string, string][] = [];
  body: unknown = null;
  attempts = 0;
  private handlers = new Map<string, EventListenerOrEventListenerObject>();
  constructor() {
    super();
    FakeXHR.last = this;
  }
  private setHandler(type: string, fn: Handler): void {
    const old = this.handlers.get(type);
    if (old) this.removeEventListener(type, old);
    this.handlers.delete(type);
    if (fn) {
      this.addEventListener(type, fn);
      this.handlers.set(type, fn);
    }
  }
  private getHandler(type: string): Handler {
    return (this.handlers.get(type) as Handler) ?? null;
  }
  get onload(): Handler { return this.getHandler("load"); }
  set onload(fn: Handler) { this.setHandler("load", fn); }
  get onerror(): Handler { return this.getHandler("error"); }
  set onerror(fn: Handler) { this.setHandler("error", fn); }
  get onloadend(): Handler { return this.getHandler("loadend"); }
  set onloadend(fn: Handler) { this.setHandler("loadend", fn); }
  get onreadystatechange(): Handler { return this.getHandler("readystatechange"); }
  set onreadystatechange(fn: Handler) { this.setHandler("readystatechange", fn); }
  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
    this.readyState = 1;
    this.headers = []; // как у настоящего: open сбрасывает заголовки
  }
  setRequestHeader(k: string, v: string): void {
    this.headers.push([k, v]);
  }
  send(body: unknown): void {
    this.body = body;
    this.attempts++;
    const step = FakeXHR.script.shift();
    if (!step) throw new Error(`сценарий исчерпан: попытка ${this.attempts}`);
    step(this);
  }
  /** Ответ сервера (полная событийная цепочка, как у настоящего). */
  respond(status: number, text: string): void {
    this.status = status;
    this.responseText = text;
    this.readyState = 4;
    this.emit("readystatechange");
    this.emit("load");
    this.emit("loadend");
  }
  /** Транспортная неудача (status 0, error). */
  netFail(): void {
    this.status = 0;
    this.responseText = "";
    this.readyState = 4;
    this.emit("readystatechange");
    this.emit("error");
    this.emit("loadend");
  }
  private emit(type: string): void {
    this.dispatchEvent(new Event(type));
  }
}

const PENDING = '{"data":null,"error":{"code":504,"message":""}}';
const SIGNED = '{"data":{"signerinfo":{"subjectcn":"Тест"},"requestid":"r1"},"error":{"code":1,"message":""}}';

type Sent = {
  xhr: FakeXHR;
  ok: unknown[];
  errors: number;
  states: number[];
  loads: number;
};

/** SendMSSRequest сайта (js/diiaid/app.js): не-200 / onerror / не-JSON —
 *  onError (фатальный алерт «… undefined» в опросе статуса). */
function sendMSS(command: string, params: Record<string, unknown> = {}): Sent {
  const out: Sent = { xhr: null as unknown as FakeXHR, ok: [], errors: 0, states: [], loads: 0 };
  const httpRequest = new XMLHttpRequest();
  out.xhr = httpRequest as unknown as FakeXHR;
  // сайт onreadystatechange/loadend не ставит — наши счётчики доказывают,
  // что неудачную попытку не увидел бы и он
  httpRequest.onreadystatechange = () => {
    out.states.push(httpRequest.readyState);
  };
  httpRequest.onloadend = () => {
    out.loads++;
  };
  httpRequest.onload = () => {
    if (httpRequest.readyState !== 4) return;
    if (httpRequest.status !== 200) {
      out.errors++;
      return;
    }
    let response: { data?: unknown };
    try {
      response = JSON.parse(httpRequest.responseText);
    } catch {
      out.errors++;
      return;
    }
    out.ok.push(response?.data);
  };
  httpRequest.onerror = () => {
    out.errors++;
  };
  httpRequest.open("POST", "/ajax-diia-request");
  httpRequest.setRequestHeader("Content-Type", "application/json");
  httpRequest.send(JSON.stringify({ command, parameters: params }));
  return out;
}

let Real: unknown; // то, что пейлоад застанет как window.XMLHttpRequest (фейк)
let Native: typeof XMLHttpRequest; // happy-dom-оригинал — вернуть после теста
let onLineDescriptor: PropertyDescriptor | undefined;

/** Исполнить пейлоад на текущем документе (снять маркер — новая навигация). */
function boot(): void {
  delete win.__dpDiiaPoll;
  new Function(payload)();
}

function setOnline(on: boolean): void {
  Object.defineProperty(navigator, "onLine", { get: () => on, configurable: true });
}

beforeEach(() => {
  vi.useFakeTimers();
  happyDOM.setURL("https://id.gov.ua/diiaid-auth");
  FakeXHR.script = [];
  FakeXHR.last = null;
  Native = window.XMLHttpRequest;
  Real = FakeXHR;
  onLineDescriptor = Object.getOwnPropertyDescriptor(navigator, "onLine");
  window.XMLHttpRequest = FakeXHR as unknown as typeof XMLHttpRequest;
});

afterEach(() => {
  window.XMLHttpRequest = Native;
  delete win.__dpDiiaPoll;
  if (onLineDescriptor) Object.defineProperty(navigator, "onLine", onLineDescriptor);
  else delete (navigator as unknown as { onLine?: boolean }).onLine;
  vi.useRealTimers();
});

describe("diia-poll-retry: документ id.gov.ua", () => {
  it("подменяет XMLHttpRequest только на id.gov.ua и ставится один раз", () => {
    boot();
    expect(win.__dpDiiaPoll).toEqual({ wrapped: 0, retries: 0, given: 0 });
    const shim = window.XMLHttpRequest;
    expect(shim).not.toBe(Real);
    expect(Object.getPrototypeOf(shim)).toBe(Real);
    new Function(payload)(); // рантайм-фолбэк ТОГО ЖЕ документа (маркер на месте) — вторая копия не нужна
    expect(window.XMLHttpRequest).toBe(shim);
  });

  it("чужой хост не трогает", () => {
    happyDOM.setURL("https://example.com/diiaid-auth");
    boot();
    expect(win.__dpDiiaPoll).toBeUndefined();
    expect(window.XMLHttpRequest).toBe(Real);
  });

  it("транспортная ошибка → повтор, страница видит только удачный ответ", () => {
    boot();
    FakeXHR.script = [(x) => x.netFail(), (x) => x.respond(200, SIGNED)];
    const s = sendMSS("getSignHashStatus", { requestId: "r1" });
    expect(s.errors).toBe(0); // неудачная попытка спрятана — алерта нет
    expect(s.ok).toEqual([]); // ответ ещё не пришёл
    vi.advanceTimersByTime(1000); // первая пауза
    expect(s.errors).toBe(0);
    expect(s.ok).toHaveLength(1);
    expect(s.xhr.attempts).toBe(2);
    expect(win.__dpDiiaPoll?.retries).toBe(1);
    expect(win.__dpDiiaPoll?.given).toBe(0);
    // неудачную попытку не увидел бы и onreadystatechange/loadend страницы
    expect(s.states).toEqual([4]);
    expect(s.loads).toBe(1);
    // повтор — тем же объектом, с теми же методом/заголовками/телом
    expect(s.xhr.method).toBe("POST");
    expect(s.xhr.url).toBe("/ajax-diia-request");
    expect(s.xhr.headers).toEqual([["Content-Type", "application/json"]]);
    expect(s.xhr.body).toBe(JSON.stringify({ command: "getSignHashStatus", parameters: { requestId: "r1" } }));
  });

  it.each([
    ["5xx", (x: FakeXHR) => x.respond(500, "")],
    ["пустое тело с 200", (x: FakeXHR) => x.respond(200, "")],
  ])("%s → повтор (сайт такое не разберёт)", (_name, step) => {
    boot();
    FakeXHR.script = [step, (x) => x.respond(200, PENDING)];
    const s = sendMSS("authGetLink", { data: "d" });
    expect(s.errors).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(s.errors).toBe(0);
    expect(s.ok).toHaveLength(1);
    expect(s.xhr.attempts).toBe(2);
  });

  it("серия неудач: пауза растёт 1→2→4→8→15 с, опрос не умирает", () => {
    boot();
    FakeXHR.script = [
      (x) => x.netFail(), (x) => x.netFail(), (x) => x.netFail(),
      (x) => x.respond(503, ""), (x) => x.netFail(), (x) => x.respond(200, SIGNED),
    ];
    const s = sendMSS("getSignHashStatus");
    expect(s.xhr.attempts).toBe(1);
    vi.advanceTimersByTime(999);
    expect(s.xhr.attempts).toBe(1);
    vi.advanceTimersByTime(1);
    expect(s.xhr.attempts).toBe(2); // 1 с
    vi.advanceTimersByTime(1999);
    expect(s.xhr.attempts).toBe(2);
    vi.advanceTimersByTime(1);
    expect(s.xhr.attempts).toBe(3); // 2 с
    vi.advanceTimersByTime(4000);
    expect(s.xhr.attempts).toBe(4); // 4 с
    vi.advanceTimersByTime(8000);
    expect(s.xhr.attempts).toBe(5); // 8 с
    vi.advanceTimersByTime(14999);
    expect(s.xhr.attempts).toBe(5);
    vi.advanceTimersByTime(1);
    expect(s.xhr.attempts).toBe(6); // потолок 15 с
    expect(s.errors).toBe(0);
    expect(s.ok).toHaveLength(1);
    expect(win.__dpDiiaPoll?.retries).toBe(5);
  });

  it("сети нет — повтор стартует по online, не ждя паузы", () => {
    boot();
    setOnline(false);
    FakeXHR.script = [
      (x) => x.netFail(), (x) => x.netFail(), (x) => x.respond(200, SIGNED),
    ];
    const s = sendMSS("getSignHashStatus");
    vi.advanceTimersByTime(1000); // первая пауза — вторая неудача (пауза 2 с)
    expect(s.xhr.attempts).toBe(2);
    setOnline(true);
    window.dispatchEvent(new Event("online"));
    vi.advanceTimersByTime(499);
    expect(s.xhr.attempts).toBe(2);
    vi.advanceTimersByTime(1);
    expect(s.xhr.attempts).toBe(3); // online → повтор через 0,5 с, а не через 2 с
    expect(s.errors).toBe(0);
    expect(s.ok).toHaveLength(1);
  });

  it("4xx (400 — сессия/CSRF сайта) странице сразу — её алерт как прежде", () => {
    boot();
    FakeXHR.script = [(x) => x.respond(400, "")];
    const s = sendMSS("authGetLink");
    expect(s.errors).toBe(1);
    expect(s.xhr.attempts).toBe(1);
    expect(s.states).toEqual([4]);
    vi.advanceTimersByTime(60000);
    expect(s.xhr.attempts).toBe(1); // повторов нет
    expect(win.__dpDiiaPoll?.retries).toBe(0);
  });

  it("чужой адрес страницы не оборачивается", () => {
    boot();
    FakeXHR.script = [(x) => x.netFail()];
    const x = new XMLHttpRequest();
    const errors: number[] = [];
    x.onerror = () => errors.push(1);
    x.open("GET", "/data/CAs.json?v=1.1.50");
    x.send();
    expect(errors).toEqual([1]);
    expect(win.__dpDiiaPoll?.wrapped).toBe(0);
  });

  it("бюджет 10 минут исчерпан — неудачу видит страница (ровно один раз)", () => {
    boot();
    FakeXHR.script = Array.from({ length: 200 }, () => (x: FakeXHR) => x.netFail());
    const s = sendMSS("getSignHashStatus");
    for (let i = 0; i < 200 && s.errors === 0; i++) vi.advanceTimersByTime(20000);
    expect(s.errors).toBe(1);
    expect(s.states).toEqual([4]); // неудачная попытка дошла до страницы один раз
    expect(s.ok).toEqual([]);
    expect(win.__dpDiiaPoll?.given).toBe(1);
    expect(s.xhr.attempts).toBeGreaterThan(30);
    expect(s.xhr.attempts).toBeLessThan(50);
  });
});

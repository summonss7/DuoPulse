// Тесты init-скрипта Chrome-идентичности навигатора (content/chrome-identity.js,
// duopulse-325). Скрипт — IIFE без зависимостей: исполняем его source (тот же
// файл кладёт в Core include_str!) в фейковом окружении Blink — Navigator и
// NavigatorUAData с бренд-проверкой «Illegal invocation» на чужом this.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

const source = readFileSync(new URL("./chrome-identity.js", import.meta.url), "utf8");

type Brand = { brand: string; version: string };

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
/** Бренды WebView2 рантайма (снимок пробника карточки). */
const WEBVIEW_BRANDS: Brand[] = [
  { brand: "Microsoft Edge WebView2", version: "159" },
  { brand: "Chromium", version: "159" },
  { brand: "Not/A)Brand", version: "8" },
  { brand: "Microsoft Edge", version: "159" },
];
/** Бренды, когда override дошёл до документа: движок сам привёл навигатор к Chrome. */
const NATIVE_CHROME_BRANDS: Brand[] = [
  { brand: "Chromium", version: "159" },
  { brand: "Google Chrome", version: "159" },
  { brand: "Not.A/Brand", version: "24" },
];
const CHROME_BRANDS = ["Chromium/159", "Google Chrome/159", "Not.A/Brand/24"];
const CHROME_FULL = ["Chromium/159.0.0.0", "Google Chrome/159.0.0.0", "Not.A/Brand/24.0.0.0"];
const HINTS = [
  "architecture",
  "bitness",
  "fullVersionList",
  "fullVersion",
  "model",
  "platformVersion",
  "uaFullVersion",
  "wow64",
];
const brandCheck = (self: unknown, ctor: Function): void => {
  if (!(self instanceof ctor)) throw new TypeError("Illegal invocation");
};
const freezeList = (list: Brand[]): Brand[] => list.map((b) => Object.freeze({ ...b }));

/** NavigatorUAData: геттеры и методы с бренд-проверкой, результаты — как у Blink. */
// состояние — в WeakMap: у настоящего NavigatorUAData нет своих свойств
const uaState = new WeakMap<FakeUAData, UaState>();
class FakeUAData {
  constructor(state: UaState) {
    uaState.set(this, state);
  }
  get brands(): Brand[] {
    brandCheck(this, FakeUAData);
    return freezeList(uaState.get(this)!.brands);
  }
  get mobile(): boolean {
    brandCheck(this, FakeUAData);
    return false;
  }
  get platform(): string {
    brandCheck(this, FakeUAData);
    return "Windows";
  }
  getHighEntropyValues(hints: string[]): Promise<Record<string, unknown>> {
    brandCheck(this, FakeUAData);
    const state = uaState.get(this)!;
    if (!Array.isArray(hints) || hints.some((h) => !HINTS.includes(h))) {
      return Promise.reject(new TypeError("invalid hint"));
    }
    const out: Record<string, unknown> = {
      brands: this.brands,
      mobile: this.mobile,
      platform: this.platform,
    };
    // не-брендовые подсказки — «чужие» значения: скрипт обязан пропустить их
    // нативными, а не подменить константами Core
    if (hints.includes("architecture")) out.architecture = "arm";
    if (hints.includes("bitness")) out.bitness = "32";
    if (hints.includes("platformVersion")) out.platformVersion = "15.0.0";
    if (hints.includes("model")) out.model = "model-x";
    if (hints.includes("wow64")) out.wow64 = true;
    if (hints.includes("fullVersionList")) {
      out.fullVersionList = freezeList(
        state.brands.map((b) => ({ brand: b.brand, version: state.full[b.brand] ?? b.version })),
      );
    }
    if (hints.includes("fullVersion")) out.fullVersion = state.full.Chromium;
    if (hints.includes("uaFullVersion")) out.uaFullVersion = state.full[state.brands[0].brand];
    return Promise.resolve(out);
  }
  toJSON(): Record<string, unknown> {
    brandCheck(this, FakeUAData);
    return { brands: this.brands, mobile: this.mobile, platform: this.platform };
  }
}
Object.defineProperty(FakeUAData.prototype, Symbol.toStringTag, { value: "NavigatorUAData" });

type UaState = { brands: Brand[]; full: Record<string, string> };

/** Navigator: userAgentData — геттер прототипа, каждый вызов даёт новый объект. */
class FakeNavigator {
  constructor(public userAgent: string, state: UaState) {
    navigatorState.set(this, state);
  }
  /** Ставится Object.defineProperty ниже (геттер прототипа, как у Blink). */
  declare userAgentData: FakeUAData;
}
const navigatorState = new WeakMap<FakeNavigator, UaState>();
Object.defineProperty(FakeNavigator.prototype, "userAgentData", {
  get(this: FakeNavigator) {
    brandCheck(this, FakeNavigator);
    return new FakeUAData(navigatorState.get(this)!);
  },
  set: undefined,
  enumerable: true,
  configurable: true,
});
// скрипт подменяет геттер ОБЩЕГО прототипа FakeNavigator — после каждого
// теста возвращаем исходный дескриптор (иначе подмена протекает в следующий тест)
const ORIGINAL_UA_DATA = Object.getOwnPropertyDescriptor(FakeNavigator.prototype, "userAgentData")!;
// NavigatorUAData.prototype скрипт трогать не должен — запоминаем функции до подмены
const ORIGINAL_BRANDS_GETTER = Object.getOwnPropertyDescriptor(FakeUAData.prototype, "brands")!.get;
const ORIGINAL_HEV = FakeUAData.prototype.getHighEntropyValues;
const ORIGINAL_TO_JSON = FakeUAData.prototype.toJSON;
afterEach(() => {
  Object.defineProperty(FakeNavigator.prototype, "userAgentData", ORIGINAL_UA_DATA);
});

function run(opts: { ua?: string; surface?: boolean; brands?: Brand[] } = {}) {
  const state: UaState = {
    brands: opts.brands ?? WEBVIEW_BRANDS,
    full: {
      "Microsoft Edge WebView2": "159.0.4402.78",
      Chromium: "159.0.8154.113",
      "Not/A)Brand": "8.0.0.0",
      "Microsoft Edge": "159.0.4402.78",
    },
  };
  // surface:false — защищённого контекста нет: на Navigator.prototype нет userAgentData
  // (на http Chrome не отдаёт его вовсе); any — строители с разными сигнатурами
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const Navigator: new (...args: any[]) => unknown = opts.surface === false ? class {} : FakeNavigator;
  const nav = new Navigator(opts.ua ?? UA, state) as FakeNavigator;
  new Function("Navigator", "navigator", source)(Navigator, nav);
  return { nav, state };
}

const brandList = (v: { brand: string; version: string }[]): string[] => v.map((b) => `${b.brand}/${b.version}`);

describe("chrome-identity.js: navigator.userAgentData без «WebView2» (duopulse-325)", () => {
  it("brands — Chrome-бренды тех же версий, что sec-ch-ua запросов", () => {
    const { nav } = run();
    const brands = nav.userAgentData!.brands as Brand[];
    expect(brandList(brands)).toEqual(CHROME_BRANDS);
    expect(brandList(brands).join(",")).not.toMatch(/WebView|Edge/);
    // массив заморожен — как у Chromium; каждое чтение даёт новый массив
    expect(Object.isFrozen(brands)).toBe(true);
    expect(Object.isFrozen(brands[0])).toBe(true);
  });

  it("UA без маркера Chrome — навигатор не тронут", () => {
    const { nav } = run({ ua: "curl/8.9.1" });
    expect(brandList(nav.userAgentData!.brands as Brand[])).toEqual(brandList(WEBVIEW_BRANDS));
    expect(nav.userAgentData).toBeInstanceOf(FakeUAData);
  });

  it("нет поверхности (незащищённый контекст) — userAgentData не выдаём", () => {
    const { nav } = run({ surface: false });
    expect("userAgentData" in nav).toBe(false);
  });

  it("platform и mobile — нативные", () => {
    const { nav } = run();
    expect(nav.userAgentData!.platform).toBe("Windows");
    expect(nav.userAgentData!.mobile).toBe(false);
  });

  it("getHighEntropyValues: брендовые списки заменены, прочие подсказки — нативные", async () => {
    const { nav } = run();
    const v = (await nav.userAgentData!.getHighEntropyValues(HINTS)) as Record<string, unknown>;
    expect(brandList(v.brands as Brand[])).toEqual(CHROME_BRANDS);
    expect(brandList(v.fullVersionList as Brand[])).toEqual(CHROME_FULL);
    expect(v.fullVersion).toBe("159.0.0.0");
    expect(v.uaFullVersion).toBe("159.0.0.0");
    // не-брендовые подсказки скрипт не подменяет: на проводе их собирает Blink
    expect(v.architecture).toBe("arm");
    expect(v.bitness).toBe("32");
    expect(v.platformVersion).toBe("15.0.0");
    expect(v.model).toBe("model-x");
    expect(v.wow64).toBe(true);
    expect(v.platform).toBe("Windows");
    // запрошены только бренды — лишних подсказок нет (как у нативного вызова)
    const low = (await nav.userAgentData!.getHighEntropyValues([])) as Record<string, unknown>;
    expect(Object.keys(low).sort()).toEqual(["brands", "mobile", "platform"]);
    expect(brandList(low.brands as Brand[])).toEqual(CHROME_BRANDS);
  });

  it("getHighEntropyValues: чужая подсказка отклоняется нативным вызовом", async () => {
    const { nav } = run();
    await expect(nav.userAgentData!.getHighEntropyValues(["no-such-hint"])).rejects.toThrow(TypeError);
  });

  it("toJSON и JSON.stringify — бренды Chrome", () => {
    const { nav } = run();
    expect(brandList(nav.userAgentData!.toJSON().brands as Brand[])).toEqual(CHROME_BRANDS);
    expect(JSON.parse(JSON.stringify(nav.userAgentData)).brands.map((b: Brand) => `${b.brand}/${b.version}`)).toEqual(
      CHROME_BRANDS,
    );
  });

  it("поверхность как у Chromium: прототипы и функции не тронуты, геттер — нативный на вид", () => {
    const { nav } = run();
    const data = nav.userAgentData!;
    // NavigatorUAData.prototype: методы и геттеры — те же функции, что до подмены
    expect(data).toBeInstanceOf(FakeUAData);
    expect(Object.getPrototypeOf(data)).toBe(FakeUAData.prototype);
    expect(Object.getOwnPropertyNames(data)).toEqual([]);
    expect(Object.prototype.toString.call(data)).toBe("[object NavigatorUAData]");
    // NavigatorUAData.prototype не тронут: геттер brands и методы — те же функции
    expect(Object.getOwnPropertyDescriptor(FakeUAData.prototype, "brands")!.get).toBe(ORIGINAL_BRANDS_GETTER);
    expect(FakeUAData.prototype.getHighEntropyValues).toBe(ORIGINAL_HEV);
    expect(FakeUAData.prototype.toJSON).toBe(ORIGINAL_TO_JSON);
    expect(FakeUAData.prototype.getHighEntropyValues).toBeTypeOf("function");
    const desc = Object.getOwnPropertyDescriptor(FakeNavigator.prototype, "userAgentData")!;
    expect(desc.set).toBeUndefined();
    expect(desc.enumerable).toBe(true);
    expect(desc.configurable).toBe(true);
    const getter = desc.get!;
    expect(getter.name).toBe("get userAgentData");
    expect(getter.length).toBe(0);
    expect(getter.toString()).toContain("[native code]");
    expect(Object.getOwnPropertyNames(getter)).toEqual(["length", "name"]);
    // navigator без своих свойств: геттер стоит на прототипе, как у Chromium
    expect(Object.getOwnPropertyNames(nav).filter((k) => k === "userAgentData")).toEqual([]);
    const hev = data.getHighEntropyValues!;
    expect(hev.name).toBe("getHighEntropyValues");
    expect(hev.length).toBe(1);
    expect(hev.toString()).toContain("[native code]");
    // при каждом чтении — тот же объект-метод, что и прежде
    expect(data.getHighEntropyValues).toBe(hev);
    // прямой вызов геттера прототипа с навигатором — та же подмена, не «настоящий» объект
    expect(brandList(getter.call(nav).brands as Brand[])).toEqual(CHROME_BRANDS);
  });

  it("нативные бренды уже Chrome (override дошёл до документа) — подмена отступает", async () => {
    const { nav, state } = run();
    const data = nav.userAgentData!;
    const hev = data.getHighEntropyValues!;
    expect(brandList(data.brands as Brand[])).toEqual(CHROME_BRANDS);
    // движок сам привёл навигатор к тем же брендам
    state.brands = NATIVE_CHROME_BRANDS;
    expect(data.getHighEntropyValues).toBe(hev);
    expect(brandList(data.brands as Brand[])).toEqual(brandList(NATIVE_CHROME_BRANDS));
    // раз бренды нативные — результат целиком нативный (версии из state),
    // и нативный код вызван с настоящим объектом, а не с Proxy в this
    const v = (await data.getHighEntropyValues(["fullVersionList"])) as Record<string, unknown>;
    expect(brandList(v.fullVersionList as Brand[])).toEqual([
      "Chromium/159.0.8154.113",
      "Google Chrome/159",
      "Not.A/Brand/24",
    ]);
    expect(brandList(data.toJSON().brands as Brand[])).toEqual(brandList(NATIVE_CHROME_BRANDS));
    expect(JSON.parse(JSON.stringify(data)).brands.map((b: Brand) => `${b.brand}/${b.version}`)).toEqual(
      brandList(NATIVE_CHROME_BRANDS),
    );
  });

  it("короткая UA-строка с маркером Chrome — brands подменены", () => {
    const { nav } = run({ ua: "Mozilla/5.0 Chrome/159.0.0.0" });
    expect(brandList(nav.userAgentData!.brands as Brand[])).toEqual(CHROME_BRANDS);
  });
});

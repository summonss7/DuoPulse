// Мета «установить сайт как приложение» (этап 1 duopulse-243, зонтичная
// карточка duopulse-243): пункт «⋮»-меню «Установить как приложение…»
// (bridge webapps.meta) диспатчит document-событие duopulse-webapp-probe
// {reqId} — этот пейлоад собирает мету активного документа и отчитывается
// WebMessage'ом «webapp-meta» в Core (паттерн page-translate, duopulse-244),
// Core кэширует по вкладке и эмитит событие webapps:meta в UI-панель.
// Мобильный оверлей (этап 3) читает тот же механизм: диспатч события из
// Kotlin и опрос снапшота __duopulseContent.state().webapp (кэш последнего
// probe) — манифест один раз собран, оба фронта без переделок.
//
// Состав меты: манифест (link rel=manifest — href, фетч JSON из контекста
// страницы same-origin/CORS; name/short_name/start_url/display/theme_color/
// icons с абсолютными адресами, иконки — по убыванию заявленного размера,
// «any» — максимум) + фолбэки документа: <title> и адреса <link rel~=icon>
// (с URLs + apple-метка — мобильный пиннинг любит apple-touch-icon). Фетч
// манифеста с таймаутом; ошибки/CORS — fetched:false, мета всё равно уходит
// (установка возможна и без манифеста — имя из <title>, иконка из фавикона).
// DOM — только чтение; сетевой запрос — один (манифест), CSP-директиву
// connect_src не трогаем (манифест же сайт сам объявил). Вне WebView2 канала
// Core нет (content/messaging) — модуль пассивен.

/** Иконка манифеста: абсолютный URL + заявленный sizes (сырой атрибут). */
export interface WebAppIconInfo {
  url: string;
  sizes: string;
}

/** Разобранный web app manifest (W3C): null-поля — сайт не объявил. */
export interface WebAppManifestInfo {
  /** href link rel=manifest (абсолютный) или null — манифеста нет. */
  manifestUrl: string | null;
  /** JSON манифеста получен и распарсен (false — нет/CORS/ошибка/таймаут). */
  fetched: boolean;
  name: string | null;
  shortName: string | null;
  /** start_url, разрешённый против адреса манифеста (спека W3C). */
  startUrl: string | null;
  display: string | null;
  themeColor: string | null;
  /** Иконки манифеста по убыванию размера («any» = 512, максимум веса). */
  icons: WebAppIconInfo[];
}

/** Иконка из <link rel~=icon> документа (фолбэк без манифеста). */
export interface WebAppIconLink {
  url: string;
  sizes: string;
  /** true — apple-touch-icon (крупный, 180; приоритет мобильного пиннинга). */
  apple: boolean;
}

/** Мета документа для установки (WebMessage «webapp-meta» / снапшот). */
export interface WebAppMeta {
  /** Адрес вкладки на момент probe (location.href, SPA-актуальный). */
  url: string;
  /** <title> документа (пустой — сайт не дал). */
  title: string;
  manifest: WebAppManifestInfo;
  /** <link rel~=icon> документа по убыванию размера. */
  iconLinks: WebAppIconLink[];
}

/** Таймаут фетча манифеста, мс (бот-блок/медленный сайт не вешают пункт). */
const MANIFEST_FETCH_TIMEOUT_MS = 4000;
/** Вес иконки с sizes «any» (векторная/масштабируемая — считаем крупной). */
const ANY_ICON_WEIGHT = 512;
/** Иконок манифеста в ответе (защита от мусорных манифестов). */
const MAX_ICONS = 8;

/** Максимальная заявленная сторона из sizes («192x192 512x512» → 512;
 * «any» → вес вектора; мусор → 0). Порядок иконок — по ней, убывание. */
export function iconSizeWeight(sizes: string): number {
  let best = 0;
  for (const token of sizes.trim().toLowerCase().split(/\s+/)) {
    if (token === "any") return ANY_ICON_WEIGHT;
    const m = /^(\d+)x(\d+)$/.exec(token);
    if (m) {
      best = Math.max(best, Number(m[1]), Number(m[2]));
    }
  }
  return best;
}

/** Собрать мету DOM без сети: адрес, title, link rel=manifest, link rel~=icon.
 * Синхронная часть probe и снапшота state().webapp — манифест достаётся
 * отдельно (async fetchManifestInfo). */
export function collectDomMeta(): {
  url: string;
  title: string;
  manifestUrl: string | null;
  iconLinks: WebAppIconLink[];
} {
  const manifestUrl = document
    .querySelector('link[rel~="manifest"]')
    ?.getAttribute("href")
    ?.trim();
  const iconLinks: WebAppIconLink[] = [];
  for (const el of Array.from(document.querySelectorAll("link"))) {
    const rel = (el.getAttribute("rel") ?? "").toLowerCase();
    // rel составной («shortcut icon»); stylesheet-ссылки не трогаем
    const tokens = rel.split(/\s+/);
    if (tokens.includes("stylesheet") || !tokens.some((t) => t.includes("icon"))) {
      continue;
    }
    const href = el.getAttribute("href")?.trim();
    if (!href) continue;
    try {
      const url = new URL(href, location.href).toString();
      iconLinks.push({
        url,
        sizes: (el.getAttribute("sizes") ?? "").trim(),
        apple: tokens.includes("apple-touch-icon"),
      });
    } catch {
      /* мусорный href — пропускаем */
    }
  }
  // apple-touch-icon крупнее декларативных 32×32 — при равном весе он выше
  iconLinks.sort(
    (a, b) =>
      Math.max(iconSizeWeight(b.sizes), b.apple ? 180 : 0) -
      Math.max(iconSizeWeight(a.sizes), a.apple ? 180 : 0),
  );
  return {
    url: location.href,
    title: document.title ?? "",
    manifestUrl: manifestUrl ? new URL(manifestUrl, location.href).toString() : null,
    iconLinks,
  };
}

/** Фетч и разбор манифеста из контекста страницы (same-origin/CORS).
 * Отказ — не ошибка установки: fetched:false, поля null. */
export async function fetchManifestInfo(
  manifestUrl: string | null,
): Promise<WebAppManifestInfo> {
  const empty = (fetched: boolean): WebAppManifestInfo => ({
    manifestUrl,
    fetched,
    name: null,
    shortName: null,
    startUrl: null,
    display: null,
    themeColor: null,
    icons: [],
  });
  if (!manifestUrl) return empty(false);
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), MANIFEST_FETCH_TIMEOUT_MS);
    try {
      const resp = await fetch(manifestUrl, {
        credentials: "omit",
        signal: ctrl.signal,
      });
      if (!resp.ok) return empty(false);
      const json = (await resp.json()) as Record<string, unknown>;
      const icons: WebAppIconInfo[] = [];
      if (Array.isArray(json["icons"])) {
        for (const icon of json["icons"]) {
          if (!icon || typeof icon !== "object") continue;
          const src = (icon as Record<string, unknown>)["src"];
          if (typeof src !== "string" || !src.trim()) continue;
          try {
            // src иконки разрешается против адреса манифеста (спека W3C)
            icons.push({
              url: new URL(src.trim(), manifestUrl).toString(),
              sizes:
                typeof (icon as Record<string, unknown>)["sizes"] === "string"
                  ? ((icon as Record<string, unknown>)["sizes"] as string).trim()
                  : "",
            });
          } catch {
            /* мусорный src — пропускаем */
          }
          if (icons.length >= MAX_ICONS) break;
        }
      }
      icons.sort((a, b) => iconSizeWeight(b.sizes) - iconSizeWeight(a.sizes));
      let startUrl: string | null = null;
      if (typeof json["start_url"] === "string" && json["start_url"].trim()) {
        try {
          startUrl = new URL(json["start_url"].trim(), manifestUrl).toString();
        } catch {
          startUrl = null;
        }
      }
      return {
        manifestUrl,
        fetched: true,
        name: typeof json["name"] === "string" ? json["name"] : null,
        shortName: typeof json["short_name"] === "string" ? json["short_name"] : null,
        startUrl,
        display: typeof json["display"] === "string" ? json["display"] : null,
        themeColor: typeof json["theme_color"] === "string" ? json["theme_color"] : null,
        icons,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return empty(false);
  }
}

/** Порты для юнит-тестов (happy-dom без window.chrome.webview). */
export interface WebAppMetaPorts {
  post(message: Record<string, unknown>): void;
}

/** Жизнь пейлоада: слушатель probe-события + кэш последней меты
 * (снапшот state().webapp для смоуков и мобильного Kotlin, этап 3). */
export class WebAppMetaProbe {
  private lastMeta: WebAppMeta | null = null;
  private readonly doc: Document;
  private readonly ports: WebAppMetaPorts;

  constructor(doc: Document, ports: WebAppMetaPorts) {
    this.doc = doc;
    this.ports = ports;
    doc.addEventListener("duopulse-webapp-probe", this.onProbe);
  }

  /** Слушатель document-события (стрелка — для removeEventListener в stop). */
  private readonly onProbe = (event: Event): void => {
    const reqId = (event as CustomEvent).detail?.["reqId"];
    const dom = collectDomMeta();
    void this.collectAndReport(dom, reqId);
  };

  /** Единый путь: DOM-мета + манифест (упавший фетч — fetched:false, ответ
   * уходит всё равно: установка без манифеста валидна). Снапшот
   * state().webapp — любая завершённая сборка, включая отказ манифеста
   * (мобильный пиннинг, этап 3, берёт имя из <title>). */
  private async collectAndReport(
    dom: ReturnType<typeof collectDomMeta>,
    reqId: unknown,
  ): Promise<void> {
    let manifest: WebAppManifestInfo;
    try {
      manifest = await fetchManifestInfo(dom.manifestUrl);
    } catch {
      // fetchManifestInfo глотает свои отказы — это страховка от будущих правок
      manifest = {
        manifestUrl: dom.manifestUrl,
        fetched: false,
        name: null,
        shortName: null,
        startUrl: null,
        display: null,
        themeColor: null,
        icons: [],
      };
    }
    const meta: WebAppMeta = {
      url: dom.url,
      title: dom.title,
      manifest,
      iconLinks: dom.iconLinks,
    };
    this.lastMeta = meta;
    this.ports.post({ duopulse: "webapp-meta", reqId, ...meta });
  }

  /** Снапшот последней собранной меты (null — probe ещё не было). */
  state(): WebAppMeta | null {
    return this.lastMeta;
  }

  /** Снять слушатели (навигация документа — тесты чистят happy-dom). */
  stop(): void {
    this.doc.removeEventListener("duopulse-webapp-probe", this.onProbe);
  }
}

/** Установка в документ (вызов — content/duopulse-content.ts). */
export function installWebappMeta(doc: Document, ports: WebAppMetaPorts): WebAppMetaProbe {
  return new WebAppMetaProbe(doc, ports);
}

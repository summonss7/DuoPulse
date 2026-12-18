// DuoPulse — загрузки из sandbox-фреймов (карточка duopulse-284, жалоба
// «в Gmail не качаются вложения — клик „Скачать" молчит»).
//
// Корень (подтверждён форензикой живого профиля + стендом
// e2e/downloads/gmail-attach-smoke.mjs): предпросмотр вложения Gmail
// (projector, ?projector=1&messagePartId=…) живёт в iframe с sandbox БЕЗ
// allow-downloads. По спецификации кадр без токена НЕ может запускать
// загрузки — Chromium гасит их ДО создания, молча, без событий: ни вкладки
// (NewWindowRequested), ни DownloadStarting, ни записи в History загрузок
// (попытки хозяина 18.12.2026 в письме FMfcgzQjhTFTNRq… — ноль следов).
// В Chrome виден индикатор «загрузка заблокирована» с кнопкой «Скачать всё
// равно»; в WebView2-хроме DuoPulse сигнала нет вообще — клик умирает.
// Правка на уровне движка/вебдрайвера невозможна: блок ниже любого события.
//
// DuoPulse — полноценный браузер: файловые загрузки всё равно идут через наш
// конвейер (filedl: перенос в каталог «Загрузки», индикатор навбара), окно
// подтверждения не нужно — разрешаем загрузки сами. ТОП-документ (кадры свой
// sandbox менять не могут) дописывает одноимённым (same-origin) кадрам
// недостающие токены:
//   allow-downloads — сама загрузка;
//   allow-popups + allow-popups-to-escape-sandbox — «Скачать» Gmail уходит
//     цепочкой в НОВОЙ вкладке (интерстишл «проверка на вирусы»): без токенов
//     попап из кадра молчит, а унаследовавший песочницу попап и сам качать
//     бы не смог (непрозрачный origin — без сессионных кук Google).
//
// ГЛАВНАЯ ЛОВУШКА — СНАПШОТ В ДВЕ СТУПЕНИ (вскрыта стендом в трёх прогонах):
// флаги песочницы движок привязывает к ДОКУМЕНТУ кадра и переснимает их
// только при (а) подключении кадра к дереву и (б) «become about:blank» —
// НО лишь у кадра, у которого документ УЖЕ ЕСТЬ: снять-вернуть src у
// ПОРОЖНЕГО кадра (навигация лишь запланирована) — тихий no-op, а
// дописанный атрибут «догнать» снапшот уже не может. Отсюда правило
// перезапуска: кадр С документом — тоггл (снять src → вернуть) немедленно:
// become about:blank переснимает флаги, новая навигация грузит кадр уже с
// токенами; кадр БЕЗ документа (динамика Gmail: вставлен по клику, src
// назначен раньше атрибутного патча) — ждём его первый load и тогглим
// ПОСЛЕ: без документа переснимать нечего. Динамический кадр грузится
// дважды (первый раз «холостым», без токенов) — цена рабочих загрузок;
// элемент остаётся прежним — ссылки сайта живы. Перезапуск каждого кадра
// ОДИН раз (WeakSet): load-ы после тоггла цикла не дают.
// Пустые src (about:blank под управлением JS) не перезапускаем: их
// будущие навигации и так читают патч. Только same-origin кадры — реклама
// и кино-плееры (кросс-доменные) не трогаем: их загрузки остаются закрытыми,
// как Chrome и закрывает. Сайтовый allow-downloads (кадр, которому сайт сам
// разрешил загрузки) не трогаем вовсе — выбор сайта уважаем.

/** Токены, которых не хватает sandbox-кадру для полной механики «Скачать». */
const DL_TOKENS = ["allow-downloads", "allow-popups", "allow-popups-to-escape-sandbox"];

/** Уже есть ли токен allow-downloads в атрибуте sandbox? */
function hasAllowDownloads(sandbox: string | null): boolean {
  return sandbox !== null && /\ballow-downloads\b/.test(sandbox);
}

/** Кадр одноимённый документу? Пустой src/about:blank/about:srcdoc —
 * «свои»: будущую навигацию кадра решает сам сайт (srcdoc/JS). */
function isSameOriginFrame(doc: Document, frame: HTMLIFrameElement): boolean {
  const raw = frame.getAttribute("src");
  if (!raw || raw === "about:blank" || raw === "about:srcdoc") return true;
  try {
    const pageOrigin = new URL(doc.baseURI).origin;
    return new URL(raw, doc.baseURI).origin === pageOrigin;
  } catch {
    return false; // битый src/baseURI — кадр не трогаем
  }
}

/**
 * Перезапустить кадр, чтобы движок переснял снапшот sandbox (duopulse-284):
 * снапшот привязан к документу кадра (ступени в шапке), потому переснять
 * его может только «become about:blank». ГРАБЛЯ, пойманная стендом:
 * setAttribute("src", <то же значение>) — НЕ изменение, HTML change-steps
 * кадра на него не срабатывают — навигации нет. Потому тоггл: снять
 * атрибут (у кадра С документом — become about:blank, флаги переснимаются),
 * вернуть значение — настоящая навигация уже с нашими токенами.
 * Пустые src (about:blank под управлением JS) не перезапускаем: их будущие
 * навигации и так читают патч.
 */
export function rearmFrame(frame: HTMLIFrameElement): void {
  const src = frame.getAttribute("src");
  if (src && src !== "about:blank" && src !== "about:srcdoc") {
    try {
      frame.removeAttribute("src"); // сброс: кадр уходит в about:blank
      frame.setAttribute("src", src); // настоящий change → навигация с патчем
    } catch {
      // readonly-экзотика — кадр продолжит жить со старым снапшотом
    }
    return;
  }
  const srcdoc = frame.getAttribute("srcdoc");
  if (srcdoc !== null) {
    try {
      frame.setAttribute("srcdoc", ""); // изменение → кадр пересоздаёт документ
      frame.setAttribute("srcdoc", srcdoc);
    } catch {
      /* то же — молча */
    }
  }
}

/** У кадра уже есть загруженный документ? (same-origin — доступ открыт;
 * about:blank-документ порожнего кадра не считается). */
function hasLoadedDocument(frame: HTMLIFrameElement): boolean {
  try {
    const d = frame.contentDocument;
    if (!d) return false;
    // у порожнего кадра — пустой about:blank: тоггл сейчас был бы no-op
    return d.readyState === "complete" || (d.readyState === "interactive" && d.URL !== "about:blank");
  } catch {
    return false; // доступ закрыт — считаем «не готов» (безопаснее)
  }
}

/** Дописать недостающие токены и перезапустить кадр (если нужно).
 * rearmed — кадры, уже перезапущенные (WeakSet установки): повторные
 * тогглы (собственные load-ы после перезапуска) цикла не дают. */
function patchFrame(doc: Document, frame: HTMLIFrameElement, rearmed: WeakSet<object>): void {
  const sandbox = frame.getAttribute("sandbox");
  if (sandbox === null || hasAllowDownloads(sandbox)) return;
  if (!isSameOriginFrame(doc, frame)) return;
  const have = new Set(sandbox.split(/\s+/));
  const add = DL_TOKENS.filter((t) => !have.has(t));
  try {
    frame.setAttribute("sandbox", `${sandbox.trim()}${add.map((t) => ` ${t}`).join("")}`);
  } catch {
    return; // кадр недоступен — снапшот менять нечем
  }
  if (rearmed.has(frame)) return; // уже перезапускали — цикл закрыт
  if (hasLoadedDocument(frame)) {
    // снапшот кадра старше патча — немедленный перезапуск (у кадра с
    // документом become about:blank переснимает флаги)
    rearmed.add(frame);
    rearmFrame(frame);
    return;
  }
  // кадр ещё без документа (вставлен, навигация запланирована/идёт):
  // переснимать пока нечего — перезапуск по ПЕРВОМУ load кадра, когда
  // become about:blank станет возможен (динамика Gmail). Атрибут к этому
  // моменту уже пропатчен НАМИ — проверять его как «сайт передумал»
  // нельзя (собственный патч совпадает с разрешением сайта); повторные
  // load-ы гасит rearmed, чужие перезаписи sandbox — наблюдатель
  frame.addEventListener(
    "load",
    () => {
      if (rearmed.has(frame)) return;
      rearmed.add(frame);
      rearmFrame(frame);
    },
    { once: true },
  );
}

/** Пропатчить все кадры под корнем (стартовый скан и поддеревья вставок). */
function scanRoot(doc: Document, root: ParentNode, rearmed: WeakSet<object>): void {
  const frames = root.querySelectorAll?.("iframe[sandbox]");
  if (!frames) return;
  frames.forEach((f) => patchFrame(doc, f as HTMLIFrameElement, rearmed));
}

/**
 * Разрешить загрузки из одноимённых sandbox-фреймов (duopulse-284): патч
 * ставится в топ-документ (кадры свой sandbox менять не могут). Повторная
 * установка (e2e) безопасна — hasAllowDownloads коротит; собственные
 * мутации (sandbox/src перезапуска) тоже гасятся тем же гардом.
 */
export function installSandboxDownloads(doc: Document): void {
  if (window.top !== window) return; // только топ-документ
  const w = doc.defaultView as unknown as { __DUOPULSE_SANDBOX_DL__?: boolean } | null;
  if (w?.__DUOPULSE_SANDBOX_DL__) return;
  if (w) w.__DUOPULSE_SANDBOX_DL__ = true;

  const rearmed = new WeakSet<object>();
  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === "attributes") {
        // сайт догрузил/переопределил sandbox или src кадра — пересмотреть
        const node = m.target;
        if (node instanceof HTMLIFrameElement) patchFrame(doc, node, rearmed);
        continue;
      }
      for (const node of m.addedNodes) {
        if (node instanceof HTMLIFrameElement) patchFrame(doc, node, rearmed);
        else if (node instanceof Element) scanRoot(doc, node, rearmed);
      }
    }
  });
  observer.observe(doc, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["sandbox", "src"],
  });
  // document-start может быть раньше <html> (ловушка appmenu, duopulse-249):
  // стартовый скан — по готовности документа, живые вставки ловит наблюдатель.
  // Парсерные кадры на DCL, как правило, уже с документом — их тоггл
  // немедленный; опоздавшие успеют по своему load.
  if (doc.documentElement) scanRoot(doc, doc.documentElement, rearmed);
  else
    doc.addEventListener(
      "DOMContentLoaded",
      () => scanRoot(doc, doc.documentElement, rearmed),
      { once: true },
    );
}

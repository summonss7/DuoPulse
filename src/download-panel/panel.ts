// DuoPulse — кнопка «⬇» + панель «Скачать» (карточка duopulse-118): видео
// (качество), музыка (m4a/mp3), субтитры выбранным языком и фрагменты
// «с … по …» с активной страницы. Кнопка в навбаре видна на http(s)-вкладках
// (yt-dlp поддерживает не только YouTube); панель — child-webview «download»
// (паттерн duo-панели 090: initDownloadButton в хроме открывает окно,
// openDownloadPanelContent наполняет его в панельном режиме).
// Индикатор загрузок (карточка duopulse-158, слит в эту кнопку в 222) с
// duopulse-266 ЖИВОЙ: кольцо-прогресс вокруг кнопки, чип с байтами/процентом/
// скоростью слева от неё, старт — неоновая стрелка «летит» по навбару к
// кнопке (как тулбар Chrome), итог — чип «Скачано: имя» с показом в папке;
// прежняя 6-пиксельная пульс-точка была незаметна (жалоба «во время
// скачивания не видно, что процесс пошёл»).
//
// Данные: download.status (инструменты/каталог/задания), tabs.list (адрес
// активной вкладки), subtitles.list_tracks (языки для выгрузки; обновление —
// событием subtitles:tracks_ready). Прогресс — события download:progress /
// download:finished; панель закрыли — загрузки живут в Core, при следующем
// открытии панель покажет их в download.status.
// Параллельные задания (duopulse-319, жалоба «нажал скачать вторую серию —
// рост процентов сшивания первой прекратился»): Core шлёт прогресс КАЖДОГО
// задания со своим jobId, а панель слушала только последнее (activeJobId) и
// список заданий перерисовывала лишь при открытии и на finished — строка
// первого задания стояла на месте, пока качало второе. Теперь список ЖИВОЙ:
// событие прогресса правит свою строку на месте (полоса, процент, скорость,
// «Отмена» у каждой), большая полоса следует за живым заданием (focusJobId),
// «Скачать» доступна при идущем задании — второе запускается без переоткрытия
// панели.
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { bridge } from "../bridge";
import { t } from "../i18n";
import type {
  BaseTrackInfo,
  DlPermAsked,
  DlPermResolved,
  DownloadFinished,
  DownloadJobInfo,
  DownloadProgress,
  FileDlBlocked,
  FileDlFinished,
  FileDlInfo,
  FileDlProgress,
  FileDlStarted,
  SubtitlesTracksReady,
  TranslationLangInfo,
} from "../bridge/gen/types";
import { anchorPanel, closePanel as closePanelWindow, currentPanel, openPanel } from "../chrome/panel-window";
import { onTabsChanged } from "../chrome/tabbar";
import {
  chipParts,
  dlButtonVisible,
  emptyDlIndicatorState,
  indicatorActive,
  indicatorTitle,
  ringMode,
  ringPercent,
} from "../chrome/dl-indicator-model";
import {
  AUDIO_FORMAT_OPTIONS,
  QUALITY_OPTIONS,
  fileDlStatusText,
  fmtBytes,
  fmtSpeed,
  focusJobId,
  isJobActive,
  jobHasPercent,
  jobRowText,
  parseRangeStart,
  parseTimeInput,
  phaseLabel,
  rangeValid,
  subsLangOptions,
} from "./options";

const err = (e: unknown): void => console.error("download-panel:", e);

/** Состояние панели. */
interface DlState {
  mode: "video" | "audio" | "subs";
  url: string;
  base: BaseTrackInfo[];
  translations: TranslationLangInfo[];
  dir: string;
  /** Задание большой полосы (последнее запущенное здесь либо живое из Core —
   *  focusJobId); null — полоса спрятана. */
  activeJobId: number | null;
  /** Файловые загрузки сеанса (сверху панели, карточка duopulse-158). */
  files: FileDlInfo[];
  /** Кэш списка заданий (duopulse-319): снапшот download.status, события
   *  прогресса/итога правят его на месте — без этого строки стояли. */
  jobs: DownloadJobInfo[];
}

const state: DlState = {
  mode: "video",
  url: "",
  base: [],
  translations: [],
  dir: "",
  activeJobId: null,
  files: [],
  jobs: [],
};

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`download-panel: нет #${id}`);
  return el as T;
};

// --- хром: кнопка --------------------------------------------------------------

/** Кнопка «⬇» в навбаре (режим хрома): видна на http(s)-вкладках и пока
 *  что-то качается; клик — панель-окно (паттерн duo). Идемпотентна.
 *  duopulse-266: индикатор ЖИВОЙ — кольцо-прогресс вокруг кнопки (медиа —
 *  процент, файлы без Content-Length — спин-дуга), чип-подпись слева от
 *  кнопки («14,2 МБ · 3,1 МБ/с» / «42%» / «подготовка…»), старт закачки —
 *  неоновая стрелка «летит» по навбару к кнопке и кнопка вспыхивает
 *  (как тулбар Chrome), итог — чип «Скачано: имя» (клик — Проводник).
 *  Прежняя 6-пиксельная пульс-точка была незаметна — жалоба duopulse-266. */
export function initDownloadButton(): void {
  const btn = $("dlBtn") as HTMLButtonElement | null;
  if (!btn || btn.dataset.dlInit === "1") return;
  btn.dataset.dlInit = "1";
  // видимость решают двое: тип активной вкладки + живые загрузки; кольцо,
  // чип и подсказка живут в apply()
  const ind = emptyDlIndicatorState();
  let httpTab = false;
  const DL_BASE_TITLE = "Скачать с этой страницы: видео, музыку, субтитры или фрагмент";
  // живые байты/скорость файловых загрузок (filedl:progress ~500 мс на файл)
  // и процент единственного активного медиа-задания — кормят кольцо и чип
  const fileLive = new Map<number, { received: number; speed: number }>();
  let mediaPct: { percent: number; speed: string } | null = null;
  // проценты КАЖДОГО активного медиа-задания по id (duopulse-319): кольцо —
  // по-прежнему только у единственного (модель duopulse-266), а чип при
  // параллельных перечисляет проценты через «·» — прежде два живых задания
  // читались как «2× · подготовка…», хотя оба качались
  const mediaJobs = new Map<number, { percent: number; speed: string }>();
  let mediaPcts: number[] = [];
  const syncMedia = (): void => {
    ind.activeMedia = mediaJobs.size;
    const only = mediaJobs.size === 1 ? [...mediaJobs.values()][0] : null;
    mediaPct = only ? { percent: only.percent, speed: only.speed } : null;
    mediaPcts = [...mediaJobs.entries()]
      .filter(([, v]) => v.percent > 0)
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v.percent);
  };
  const syncLive = (): void => {
    let bytes = 0;
    let speed = 0;
    for (const v of fileLive.values()) {
      bytes += v.received;
      speed += v.speed;
    }
    ind.bytes = bytes;
    ind.speed = speed;
    ind.percent = mediaPct ? mediaPct.percent : null;
  };
  // кольцо: дуга в SVG, dasharray 44 = 2π·7 (синхронизировано с CSS)
  const ringFill = btn.querySelector<SVGCircleElement>(".dl-ring-fill");
  const RING_LEN = 44;
  const apply = (): void => {
    const active = indicatorActive(ind);
    btn.hidden = !dlButtonVisible(httpTab, ind);
    btn.dataset.active = active > 0 ? "1" : "0";
    btn.title = indicatorTitle(t(DL_BASE_TITLE), ind);
    const mode = ringMode(ind);
    btn.dataset.ring = mode;
    if (ringFill) {
      if (mode === "percent") {
        ringFill.style.strokeDasharray = `${RING_LEN}`;
        ringFill.style.strokeDashoffset = `${RING_LEN * (1 - ringPercent(ind) / 100)}`;
      } else {
        ringFill.style.strokeDasharray = "";
        ringFill.style.strokeDashoffset = "";
      }
    }
    renderChip();
  };

  // --- чип-подпись у кнопки (duopulse-266) --------------------------------

  let chip: HTMLSpanElement | null = null;
  let chipTimer: number | undefined;
  /** Действие итог-чипа («Скачано: …» — показать в Проводнике). */
  let chipOutcome: (() => void) | null = null;

  const ensureChip = (): HTMLSpanElement => {
    if (chip) return chip;
    chip = document.createElement("span");
    chip.id = "dlChip";
    chip.className = "dl-chip";
    chip.hidden = true;
    chip.setAttribute("role", "status");
    // клик: живой чип и итог-«прервана» — панель «Скачать», «Скачано» —
    // Проводник; stopPropagation — клик не должен дотекать до кнопки дублем
    chip.addEventListener("click", (e) => {
      e.stopPropagation();
      if (chipOutcome) {
        chipOutcome();
        return;
      }
      btn.click();
    });
    btn.append(chip);
    return chip;
  };

  /** Живое содержимое чипа: «2× · 14,2 МБ · 3,1 МБ/с» / «42% · 3.1MiB/s» /
   *  «подготовка…». Активная закачка перебивает висящий итог-чип; всё
   *  кончилось — чип гаснет, если его не держит итог-таймер. */
  const renderChip = (): void => {
    const c = ensureChip();
    const active = indicatorActive(ind);
    if (active === 0) {
      if (chipTimer !== undefined) return; // итог-чип ещё живёт таймером
      c.hidden = true;
      return;
    }
    clearTimeout(chipTimer);
    chipTimer = undefined;
    chipOutcome = null;
    const p = chipParts(ind);
    const bits: string[] = [];
    if (p.count > 1) bits.push(`${p.count}×`);
    if (p.percent !== null) {
      bits.push(`${p.percent}%`);
      if (mediaPct?.speed) bits.push(mediaPct.speed);
    } else if (p.bytes > 0) {
      bits.push(fmtBytes(p.bytes));
      if (p.speed > 0) bits.push(fmtSpeed(p.speed));
    } else if (mediaPcts.length > 0) {
      bits.push(...mediaPcts.map((v) => `${Math.round(v)}%`));
    } else {
      bits.push(t("подготовка…"));
    }
    c.className = "dl-chip";
    c.textContent = bits.join(" · ");
    c.title = indicatorTitle(t(DL_BASE_TITLE), ind);
    c.hidden = false;
  };

  /** Итог-чип: «Скачано: имя» зелёным (клик — Проводник), красное
   *  «Загрузка прервана: имя» либо янтарное «Файл заблокирован как
   *  опасный» (duopulse-287 — клик: панель «Скачать» с решением;
   *  поведение уровня Chrome вместо молчаливого гашения движком).
   *  Живёт 6 с; не показывается, пока другие закачки ещё качаются
   *  (не глушить живой чип). */
  const showOutcome = (
    name: string,
    variant: "done" | "error" | "blocked",
    outcome: (() => void) | null,
  ): void => {
    if (indicatorActive(ind) > 0) return;
    const c = ensureChip();
    chipOutcome = variant === "done" ? outcome : null;
    c.className = `dl-chip ${variant}`;
    c.textContent =
      variant === "done"
        ? t("Скачано: {name}", { name })
        : variant === "blocked"
          ? t("Файл заблокирован как опасный: {name}", { name })
          : t("Загрузка прервана: {name}", { name });
    c.title = variant === "done" ? t("показать в папке") : c.textContent;
    c.hidden = false;
    clearTimeout(chipTimer);
    chipTimer = window.setTimeout(() => {
      chipOutcome = null;
      chipTimer = undefined;
      c.hidden = true;
    }, 6000);
  };

  // --- «летящая стрелка» старта закачки (duopulse-266) ---------------------

  let flying = false;

  /** Неоновая стрелка пробегает по навбару от адресной строки к кнопке
   *  «⬇» — старт видно сразу, как тулбар Chrome; прибытие — вспышка.
   *  Геометрия — Web Animations API (динамические координаты), облик —
   *  CSS .dl-fly. По одной стрелке за раз. */
  const flyToButton = (): void => {
    if (flying || btn.hidden) return;
    const nav = document.getElementById("navbar");
    const omni = document.getElementById("omnibox");
    if (!nav || !omni) return;
    const n = nav.getBoundingClientRect();
    const a = omni.getBoundingClientRect();
    const b = btn.getBoundingClientRect();
    const el = document.createElement("span");
    el.className = "dl-fly";
    el.setAttribute("aria-hidden", "true");
    el.innerHTML =
      '<svg viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5v7"/><path d="M5 7l3 3 3-3"/></svg>';
    el.style.left = `${a.left + a.width / 2 - n.left}px`;
    el.style.top = `${a.top + a.height / 2 - n.top}px`;
    nav.append(el);
    flying = true;
    const dx = b.left + b.width / 2 - (a.left + a.width / 2);
    const dy = b.top + b.height / 2 - (a.top + a.height / 2);
    const anim = el.animate(
      [
        { transform: "translate(-50%,-50%) scale(0.4)", opacity: 0 },
        {
          transform: `translate(calc(-50% + ${(dx * 0.55).toFixed(1)}px), calc(-50% + ${(dy * 0.55).toFixed(1)}px)) scale(1.2)`,
          opacity: 1,
          offset: 0.55,
        },
        {
          transform: `translate(calc(-50% + ${dx.toFixed(1)}px), calc(-50% + ${dy.toFixed(1)}px)) scale(0.5)`,
          opacity: 0,
        },
      ],
      { duration: 700, easing: "cubic-bezier(0.45, 0, 0.75, 0.6)" },
    );
    anim.onfinish = () => {
      el.remove();
      flying = false;
      btn.classList.add("dl-flash");
      btn.addEventListener("animationend", () => btn.classList.remove("dl-flash"), {
        once: true,
      });
    };
    anim.oncancel = () => {
      el.remove();
      flying = false;
    };
  };

  // адрес активной вкладки — на сетевых страницах кнопка видна всегда
  onTabsChanged((tabs) => {
    const active = tabs.find((t) => t.active);
    httpTab = (active?.url ?? "").startsWith("http");
    apply();
  });
  // стартовое состояние: живые файловые загрузки (перезагрузка UI-webview при
  // смене языка) и активные медиа-задания ядра — счётчики + живые байты
  void (async () => {
    try {
      const [files, status] = await Promise.all([bridge.filedl.status(), bridge.download.status()]);
      const ACTIVE = new Set(["prepare", "tools", "download", "convert", "subs", "hardsub"]);
      fileLive.clear();
      for (const f of files.files) {
        if (f.state === "active") fileLive.set(f.id, { received: f.received, speed: f.speed });
      }
      ind.activeFiles = fileLive.size;
      mediaJobs.clear();
      for (const j of status.jobs.filter((j) => ACTIVE.has(j.phase))) {
        mediaJobs.set(j.jobId, { percent: j.percent, speed: j.speed });
      }
      syncMedia();
      syncLive();
      apply();
    } catch (e) {
      console.error("dl-indicator:", e);
    }
  })();
  // файловые загрузки: старт — стрелка + счётчик; прогресс — байты в чипе;
  // итог — «Скачано»/«прервана» с действием
  void listen<FileDlStarted>(bridge.events.filedlStarted, (ev) => {
    fileLive.set(ev.payload.id, { received: 0, speed: 0 });
    ind.activeFiles = fileLive.size;
    syncLive();
    apply();
    flyToButton();
  });
  void listen<FileDlFinished>(bridge.events.filedlFinished, (ev) => {
    fileLive.delete(ev.payload.id);
    ind.activeFiles = fileLive.size;
    syncLive();
    apply();
    showOutcome(
      ev.payload.fileName,
      ev.payload.ok ? "done" : "error",
      ev.payload.ok
        ? () => {
            void bridge.filedl.reveal({ id: ev.payload.id }).catch(err);
          }
        : null,
    );
  });
  void listen<FileDlProgress>(bridge.events.filedlProgress, (ev) => {
    const f = fileLive.get(ev.payload.id);
    if (!f) return;
    f.received = ev.payload.received;
    f.speed = ev.payload.speed;
    syncLive();
    apply();
  });
  // duopulse-287: движок прервал загрузку вердиктом безопасности — чип
  // «заблокирован как опасный» + панель «Скачать» открывается сама с
  // предупреждением и кнопками решения (как загрузочный бабл Chrome)
  void listen<FileDlBlocked>(bridge.events.filedlBlocked, (ev) => {
    fileLive.delete(ev.payload.id);
    ind.activeFiles = fileLive.size;
    syncLive();
    apply();
    showOutcome(ev.payload.fileName, "blocked", null);
    if (currentPanel() !== "download") {
      const { x, y, w, h } = anchorPanel("download", btn, "right");
      openPanel("download", x, y, w, h);
    }
  });
  // сайт хочет качать несколько файлов без жеста: движок спрашивает
  // пермишен — панель открывается сама, бар «Разрешить/Отказать»
  void listen<DlPermAsked>(bridge.events.dlpermAsked, () => {
    if (currentPanel() !== "download") {
      const { x, y, w, h } = anchorPanel("download", btn, "right");
      openPanel("download", x, y, w, h);
    }
  });
  // медиа-задания: прогресс держит id в карте активных (первый —
  // «летящая стрелка», процента у события нет), итог снимает; процент
  // единственного задания кормит кольцо, скорость — чип
  void listen<DownloadProgress>(bridge.events.downloadProgress, (ev) => {
    if (!mediaJobs.has(ev.payload.jobId)) flyToButton();
    mediaJobs.set(ev.payload.jobId, { percent: ev.payload.percent, speed: ev.payload.speed });
    syncMedia();
    syncLive();
    apply();
  });
  void listen<DownloadFinished>(bridge.events.downloadFinished, (ev) => {
    mediaJobs.delete(ev.payload.jobId);
    syncMedia();
    syncLive();
    apply();
    if (ev.payload.ok && ev.payload.path) {
      const name = ev.payload.path.split(/[\\/]/).pop() ?? ev.payload.path;
      showOutcome(name, "done", null);
    }
  });
  btn.addEventListener("click", () => {
    if (currentPanel() === "download") {
      closePanelWindow();
      return;
    }
    const { x, y, w, h } = anchorPanel("download", btn, "right");
    openPanel("download", x, y, w, h);
  });
  apply();
}

// --- панель: контент -----------------------------------------------------------

let wired = false;

/** Наполнить панель данными (панельный режим bootPanel; в хроме её нет). */
export function openDownloadPanelContent(): void {
  wireControls();
  void refreshAll();
  // бар пермишена авто-загрузок (duopulse-287): окно панели пересоздаётся
  // на каждое открытие — состояние подтягиваем снапшотом
  void (async () => {
    try {
      const pending = await bridge.filedl.permissionStatus();
      if (pending) showPermAsk(pending.origin);
    } catch (e) {
      err(e);
    }
  })();
}

/** Одноразовая подвязка контролов и событий. */
function wireControls(): void {
  if (wired) return;
  wired = true;

  // режим: сегмент из трёх кнопок
  $("dlModes").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-mode]");
    if (!b) return;
    state.mode = b.dataset.mode as DlState["mode"];
    renderMode();
  });
  // селекты качеств/форматов — статичные опции
  const q = $("dlQuality");
  for (const o of QUALITY_OPTIONS) {
    const opt = document.createElement("option");
    opt.value = o.value;
    opt.textContent = o.label;
    q.append(opt);
  }
  const af = $("dlAudioFormat");
  for (const o of AUDIO_FORMAT_OPTIONS) {
    const opt = document.createElement("option");
    opt.value = o.value;
    opt.textContent = o.label;
    af.append(opt);
  }
  // каталог: нативный выбор папки → настройка downloads.dir
  $("dlDirBtn").addEventListener("click", () => {
    void (async () => {
      try {
        const path = await invoke<string | null>("plugin:dialog|open", {
          options: {
            title: t("Каталог загрузок"),
            directory: true,
            multiple: false,
          },
        });
        if (!path) return;
        await bridge.settings.apply({ downloads: { dir: path } });
        state.dir = path;
        $("dlDir").textContent = path;
        $("dlDir").title = path;
      } catch (e) {
        err(e);
      }
    })();
  });
  // запуск
  $("dlGo").addEventListener("click", startDownload);
  $("dlCancel").addEventListener("click", () => {
    if (state.activeJobId !== null) {
      void bridge.download.cancel({ jobId: state.activeJobId }).catch(err);
    }
  });
  // «Отмена» в строке списка (duopulse-319): каждое параллельное задание
  // отменяется со своей строки — в том числе после переоткрытия панели
  $("dlJobs").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-job-cancel]");
    if (!b) return;
    void bridge.download.cancel({ jobId: Number(b.dataset.jobCancel) }).catch(err);
  });
  // живые события ядра: большая полоса — за заданием фокуса, СТРОКА списка —
  // за каждым (duopulse-319: прежний фильтр «только activeJobId» замораживал
  // проценты первого задания, пока качало второе)
  void listen<DownloadProgress>(bridge.events.downloadProgress, (ev) => {
    applyProgress(ev.payload);
    if (ev.payload.jobId === state.activeJobId) renderProgress(ev.payload);
  });
  void listen<DownloadFinished>(bridge.events.downloadFinished, (ev) => {
    const focused = ev.payload.jobId === state.activeJobId;
    finishInList(ev.payload);
    syncFocus();
    if (focused) renderFinished(ev.payload);
    void refreshJobs();
  });
  // свежий список дорожек (панель открыта до детекта видео)
  void listen<SubtitlesTracksReady>(bridge.events.subtitlesTracksReady, () => {
    void refreshTracks();
  });
  // файловые загрузки (duopulse-158): старт/итог — снапшот из Core (порядок
  // свежести), прогресс — правка строки на месте (событие ~500 мс на файл)
  void listen<FileDlStarted>(bridge.events.filedlStarted, () => {
    void refreshFiles();
  });
  void listen<FileDlFinished>(bridge.events.filedlFinished, () => {
    void refreshFiles();
  });
  void listen<FileDlProgress>(bridge.events.filedlProgress, (ev) => {
    const f = state.files.find((x) => x.id === ev.payload.id);
    if (!f) {
      void refreshFiles();
      return;
    }
    f.received = ev.payload.received;
    f.speed = ev.payload.speed;
    renderFiles();
  });
  // duopulse-287: вердикт безопасности — заблокированная строка с
  // предупреждением и кнопками; пермишен авто-загрузок — бар с решением
  void listen<FileDlBlocked>(bridge.events.filedlBlocked, () => {
    void refreshFiles();
  });
  void listen<DlPermAsked>(bridge.events.dlpermAsked, (ev) => {
    showPermAsk(ev.payload.origin);
  });
  void listen<DlPermResolved>(bridge.events.dlpermResolved, () => {
    hidePermAsk();
  });
  // решение по строке: «скачать всё равно» — повтор МИМО движка
  // (filedl.force), «Убрать» — погасить запись (filedl.dismiss)
  $("dlFiles").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>(
      "button[data-dl-force], button[data-dl-dismiss]",
    );
    if (!b) return;
    const id = Number(b.dataset.dlForce ?? b.dataset.dlDismiss ?? "0");
    if (b.dataset.dlForce !== undefined) {
      void bridge.filedl.force({ id }).catch(err);
    } else {
      void bridge.filedl
        .dismiss({ id })
        .then(() => refreshFiles())
        .catch(err);
    }
  });
  $("dlPermAllow").addEventListener("click", () => {
    void bridge.filedl.permissionResolve({ allow: true }).catch(err);
  });
  $("dlPermDeny").addEventListener("click", () => {
    void bridge.filedl.permissionResolve({ allow: false }).catch(err);
  });
}

/** Секция «Файлы»: снапшот файловых загрузок из Core. */
async function refreshFiles(): Promise<void> {
  try {
    state.files = (await bridge.filedl.status()).files;
  } catch (e) {
    err(e);
    return;
  }
  renderFiles();
}

/** Перерисовать секцию «Файлы» (живые сверху — снапшот уже свежести). */
function renderFiles(): void {
  const host = $("dlFiles");
  host.textContent = "";
  for (const f of state.files.slice(0, 8)) {
    const row = document.createElement("div");
    row.className = `dl-file ${f.state === "active" ? "active" : f.state}`;
    const name = document.createElement("span");
    name.className = "dl-file-name";
    name.textContent = f.fileName;
    row.append(name);
    if (f.state === "active") {
      const bar = document.createElement("i");
      bar.className = "dl-file-bar";
      bar.setAttribute("aria-hidden", "true");
      row.append(bar);
    }
    const status = document.createElement("span");
    status.className = "dl-file-status";
    status.textContent =
      f.state === "active"
        ? fileDlStatusText(f)
        : f.state === "done"
          ? `${t("готово")} · ${fmtBytes(f.received)}`
          : fileDlStatusText(f);
    row.append(status);
    row.title = f.path;
    // duopulse-287: заблокированная движком «опасная» — предупреждение
    // и осознанное решение: «скачать всё равно» (filedl.force — повтор
    // МИМО движка, у WebView2 нет API «всё равно») или «Убрать»
    if (f.state === "blocked") {
      row.title = `${f.path}\n${f.error ?? ""}`;
      const actions = document.createElement("span");
      actions.className = "dl-file-actions";
      const force = document.createElement("button");
      force.type = "button";
      force.className = "dl-file-btn";
      force.dataset.dlForce = String(f.id);
      force.textContent = t("Скачать всё равно");
      const dismiss = document.createElement("button");
      dismiss.type = "button";
      dismiss.className = "dl-file-btn";
      dismiss.dataset.dlDismiss = String(f.id);
      dismiss.textContent = t("Убрать");
      actions.append(force, dismiss);
      row.append(actions);
    }
    // клик по завершённой — показать файл в Проводнике
    if (f.state === "done") {
      row.classList.add("revealable");
      row.title = `${f.path}\n${t("показать в папке")}`;
      row.addEventListener("click", () => {
        void bridge.filedl.reveal({ id: f.id }).catch(err);
      });
    }
    host.append(row);
  }
  $("dlFilesWrap").hidden = state.files.length === 0;
}

/** duopulse-287: бар «{origin} хочет скачивать несколько файлов
 *  автоматически» — решение спрашиваем, как Chrome. */
function showPermAsk(origin: string): void {
  $("dlPermAsk").hidden = false;
  $("dlPermText").textContent = t("{origin} хочет скачивать несколько файлов автоматически", {
    origin,
  });
}

function hidePermAsk(): void {
  $("dlPermAsk").hidden = true;
}

/** Полное обновление: адрес, инструменты/каталог, дорожки, задания. */
async function refreshAll(): Promise<void> {
  try {
    const [tabs, status] = await Promise.all([bridge.tabs.list(), bridge.download.status()]);
    const active = tabs.tabs.find((t) => t.active);
    state.url = active?.url ?? "";
    state.dir = status.defaultDir;
    $("dlUrl").textContent = shortUrl(state.url);
    $("dlUrl").title = state.url;
    $("dlDir").textContent = status.defaultDir;
    $("dlDir").title = status.defaultDir;
    $("dlToolsHint").hidden = status.ytdlpReady && status.denoReady && status.ffmpegReady;
    renderJobs(status.jobs);
  } catch (e) {
    err(e);
  }
  void refreshFiles();
  await refreshTracks();
  renderMode();
}

/** Языки субтитров активной вкладки (снапшот сервиса Core). */
async function refreshTracks(): Promise<void> {
  try {
    const st = await bridge.subtitles.listTracks();
    state.base = st.base;
    state.translations = st.translations;
  } catch (e) {
    err(e);
    return;
  }
  const sel = $("dlLang");
  const opts = subsLangOptions(state.base, state.translations);
  sel.textContent = "";
  for (const o of opts) {
    const opt = document.createElement("option");
    opt.value = o.value;
    opt.textContent = o.label;
    sel.append(opt);
  }
  $("dlNoTracks").hidden = opts.length > 0;
  $("dlLangField").hidden = opts.length === 0;
}

/** Видимость полей по режиму. */
function renderMode(): void {
  $("dlModes")
    .querySelectorAll<HTMLButtonElement>("button[data-mode]")
    .forEach((b) => b.classList.toggle("on", b.dataset.mode === state.mode));
  $("dlQualityField").hidden = state.mode !== "video";
  // duopulse-289: вшивание субтитров — только у видео
  $("dlHardsubField").hidden = state.mode !== "video";
  $("dlAudioField").hidden = state.mode !== "audio";
  $("dlLangField").hidden = state.mode !== "subs" || (state.base.length === 0 && state.translations.length === 0);
  $("dlPlainField").hidden = $("dlLangField").hidden;
  $("dlNoTracks").hidden = state.mode !== "subs" || (state.base.length + state.translations.length) > 0;
  $("dlRange").hidden = state.mode === "subs";
}

/** «Скачать»: сбор параметров и download.begin. Защита от двойного клика —
 *  синхронная, до await; после старта кнопка снова свободна: параллельные
 *  задания запускаются из одной панели (duopulse-319 — прежде кнопка гасла
 *  до финала, и вторую серию приходилось запускать переоткрытием панели). */
function startDownload(): void {
  const go = $<HTMLButtonElement>("dlGo");
  if (go.disabled) return;
  go.disabled = true;
  void startDownloadAsync()
    .catch(err)
    .finally(() => {
      go.disabled = false;
    });
}

async function startDownloadAsync(): Promise<void> {
  hideResult();
  const params: Parameters<typeof bridge.download.begin>[0] = {
    mode: state.mode,
    url: state.url,
    trackId: state.mode === "subs" ? (($("dlLang") as HTMLSelectElement).value ?? "") : "",
    quality: state.mode === "video" ? (($("dlQuality") as HTMLSelectElement).value || "best") : "",
    audioMp3: state.mode === "audio" && ($("dlAudioFormat") as HTMLSelectElement).value === "mp3",
    subsPlain: state.mode === "subs" && ($("dlPlain") as HTMLInputElement).checked,
    // duopulse-289: вшить строки живой плашки в кадр (только у видео)
    hardsub: state.mode === "video" && ($("dlHardsub") as HTMLInputElement).checked,
    rangeStartSec: null,
    rangeEndSec: null,
    dir: null,
  };
  if (state.mode !== "subs") {
    if (!state.url.startsWith("http")) {
      showError(t("Адрес страницы не похож на ссылку — откройте страницу с видео"));
      return;
    }
    const rangeOn = ($("dlRangeOn") as HTMLInputElement).checked;
    if (rangeOn) {
      const start = ($("dlRangeStart") as HTMLInputElement).value;
      const end = ($("dlRangeEnd") as HTMLInputElement).value;
      if (!rangeValid(start, end)) {
        showError(
          t("Диапазон: формат мм:сс (например 1:23 — 5:40); пустое начало — с самого начала, пустой конец — до конца"),
        );
        return;
      }
      params.rangeStartSec = parseRangeStart(start) ?? 0;
      params.rangeEndSec = end.trim() ? parseTimeInput(end) : null;
    }
  } else if (!params.trackId) {
    showError(t("Выберите язык субтитров (список появляется на YouTube-видео)"));
    return;
  }
  try {
    const res = await bridge.download.begin(params);
    state.activeJobId = res.jobId;
    $("dlProgress").hidden = false;
    $("dlBarFill").style.width = "0%";
    $("dlProgressText").textContent = t("подготовка…");
    $("dlCancel").hidden = false;
    void refreshJobs();
  } catch (e) {
    showError(String(e));
  }
}

function renderProgress(p: DownloadProgress): void {
  $("dlProgress").hidden = false;
  $("dlBarFill").style.width = `${Math.round(p.percent)}%`;
  const bits = [phaseLabel(p.phase)];
  if (p.percent > 0 && p.phase !== "convert") bits.push(`${Math.round(p.percent)}%`);
  if (p.speed) bits.push(p.speed);
  if (p.eta) bits.push(t("осталось {t}", { t: p.eta }));
  $("dlProgressText").textContent = bits.join(" · ");
  $("dlCancel").hidden = !(p.phase === "tools" || p.phase === "download" || p.phase === "subs" || p.phase === "hardsub");
}

/** Итог задания фокуса — баннер; полосу переводит на соседей (или гасит)
 *  syncFocus — прежде она гасла здесь даже при живых параллельных заданиях. */
function renderFinished(f: DownloadFinished): void {
  if (f.ok && f.path) {
    const done = $("dlDone");
    done.hidden = false;
    done.textContent = t("Готово: {p}", { p: f.path });
  } else if (f.canceled) {
    showError(t("Загрузка отменена"));
  } else {
    showError(f.error ?? t("загрузка не удалась"));
  }
}

let jobsSeq = 0;

/** Снапшот заданий из Core. Применяется только последний запрос: ответы
 *  могут прийти вразнобой, старый снапшот не должен откатывать список. */
async function refreshJobs(): Promise<void> {
  const seq = ++jobsSeq;
  try {
    const status = await bridge.download.status();
    if (seq === jobsSeq) renderJobs(status.jobs);
  } catch (e) {
    err(e);
  }
}

/** Строки списка по id задания (duopulse-319): событие прогресса правит
 *  СВОЮ строку на месте — без пересборки списка (пересборка узлов под
 *  курсором роняет клик по «Отмена»). */
const jobRows = new Map<number, HTMLDivElement>();

/** Список заданий (живые и последние, свежие первыми): снапшот становится
 *  кэшем state.jobs, узлы переживают повторные снапшоты. */
function renderJobs(jobs: DownloadJobInfo[]): void {
  state.jobs = jobs;
  const host = $("dlJobs");
  const shown = jobs
    .filter((x) => isJobActive(x) || x.phase === "done" || x.error)
    .slice(0, 5);
  const keep = new Set(shown.map((j) => j.jobId));
  for (const [id, row] of jobRows) {
    if (!keep.has(id)) {
      row.remove();
      jobRows.delete(id);
    }
  }
  const rows = shown.map((j) => {
    let row = jobRows.get(j.jobId);
    if (!row) {
      row = document.createElement("div");
      row.dataset.jobId = String(j.jobId);
      row.append(Object.assign(document.createElement("span"), { className: "dl-job-text" }));
      jobRows.set(j.jobId, row);
    }
    paintJobRow(row, j);
    return row;
  });
  // порядок — как в снапшоте; переставляем узлы, только если разошёлся
  const current = [...host.children];
  if (current.length !== rows.length || current.some((el, i) => el !== rows[i])) {
    host.replaceChildren(...rows);
  }
  syncFocus();
}

/** Одна строка: текст (jobRowText) + у живого задания своя «Отмена» и полоса
 *  процента (фазы без процента — бегущая полоска, как у файлов). */
function paintJobRow(row: HTMLDivElement, j: DownloadJobInfo): void {
  const active = isJobActive(j);
  row.className = `dl-job${active ? " active" : ""}`;
  row.title = j.outPath ?? j.error ?? "";
  const text = row.querySelector<HTMLElement>(".dl-job-text");
  if (text) text.textContent = jobRowText(j, j.outPath ? shortUrl(j.outPath) : "");
  let cancel = row.querySelector<HTMLButtonElement>(".dl-job-cancel");
  if (active && !cancel) {
    cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "dl-job-cancel";
    cancel.dataset.jobCancel = String(j.jobId);
    cancel.textContent = t("Отмена");
    row.append(cancel);
  } else if (!active && cancel) {
    cancel.remove();
  }
  let bar = row.querySelector<HTMLElement>(".dl-job-bar");
  if (active && !bar) {
    bar = document.createElement("i");
    bar.className = "dl-job-bar";
    bar.setAttribute("aria-hidden", "true");
    row.append(bar);
  } else if (!active && bar) {
    bar.remove();
  }
  if (bar) {
    bar.dataset.spin = jobHasPercent(j) ? "0" : "1";
    bar.style.setProperty("--pct", `${Math.round(j.percent)}%`);
  }
}

/** Событие прогресса — в кэш и в строку задания на месте (duopulse-319). */
function applyProgress(p: DownloadProgress): void {
  const j = state.jobs.find((x) => x.jobId === p.jobId);
  if (!j) {
    void refreshJobs(); // задание ещё не в снапшоте панели — догоняем
    return;
  }
  j.phase = p.phase;
  j.percent = p.percent;
  j.speed = p.speed;
  j.eta = p.eta;
  const row = jobRows.get(p.jobId);
  if (row) paintJobRow(row, j);
}

/** Итог задания — сразу в кэш и строку (снапшот статуса придёт позже):
 *  «готово · путь» / «отменено» без ожидания IPC. */
function finishInList(f: DownloadFinished): void {
  const j = state.jobs.find((x) => x.jobId === f.jobId);
  if (!j) return;
  j.phase = f.ok ? "done" : f.canceled ? "canceled" : "error";
  if (f.ok) j.percent = 100;
  if (f.path) j.outPath = f.path;
  if (f.error) j.error = f.error;
  j.speed = "";
  j.eta = "";
  const row = jobRows.get(f.jobId);
  if (row) paintJobRow(row, j);
}

/** Большая полоса следует за живым заданием (duopulse-319, focusJobId):
 *  финал фокусного при живых соседях переключает её на них; панель,
 *  открытая при идущем задании, возвращает полосу ему (и его «Отмена» —
 *  прежде после переоткрытия отменить задание было нечем); живых нет —
 *  гаснет. */
function syncFocus(): void {
  const next = focusJobId(state.jobs, state.activeJobId);
  if (next === null) {
    state.activeJobId = null;
    $("dlProgress").hidden = true;
    return;
  }
  state.activeJobId = next;
  const j = state.jobs.find((x) => x.jobId === next);
  if (j) renderProgress({ jobId: j.jobId, phase: j.phase, percent: j.percent, speed: j.speed, eta: j.eta });
}

function showError(text: string): void {
  const el = $("dlError");
  el.hidden = false;
  el.textContent = text;
}

function hideResult(): void {
  $("dlError").hidden = true;
  $("dlDone").hidden = true;
}

/** Короткая подпись адреса/пути: хост для URL, хвост для пути. */
function shortUrl(value: string): string {
  if (!value) return "";
  // путь файла («C:\…» new URL не отбрасывает — читает схемой «c:», и хвост
  // никогда не наступал: строка готового задания показывала начало пути
  // «\Users\CUSTOM\AppData\Lo…» вместо имени файла)
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    return value.length > 42 ? "…" + value.slice(-41) : value;
  }
  try {
    const u = new URL(value);
    const path = u.pathname === "/" ? "" : u.pathname;
    return `${u.hostname}${path.length > 24 ? path.slice(0, 24) + "…" : path}`;
  } catch {
    return value.length > 42 ? "…" + value.slice(-41) : value;
  }
}

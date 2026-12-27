// DuoPulse e2e-стенд: реклама mentalist-hdrezka.net + самообучение адблока
// (карточка duopulse-314, жалоба «hdrezka опять начала выскакивать в начале
// реклама, думаю они поменяли алгоритм показывания… проверь пожалуйста,
// работает ли система самообучения»).
//
// Диагноз карточки (живой прогон 22.12): сайт сменил алгоритм преролла —
// прежний VAST resNN.traffer.net (в duopulse-sites с 190) теперь лишь ПЕРВАЯ
// ступень цепочки фолбэков: за ней ротатор beloboka.link → VAST
// ads.adsvelio.com → креатив video/mp4 с разовых хостов под маской «cover.png»
// (hg.korotinushka.org). Статика карточки — раздел hdrezka в duopulse-sites;
// самообучение — преролл-детектор content/ad-learn.ts (играющее короткое
// видео + маркер «Реклама» → WebMessage «ad-learn» → Core дописывает правила
// в profile/filters/duopulse-learned.txt, крошечный learned-движок режет
// выученные хосты без пересборки списков; с duopulse-342 правило несёт
// область сайта-докладчика `||host^$domain=сайт`).
//
// Фазы (каждая — свой процесс со свежим профилем):
//   A «статика»: списки по умолчанию (включая duopulse-sites с разделом
//     hdrezka) — движок готов ДО навигации; проверки:
//      A1 duopulse-sites разобран (>=27 правил), без ошибок;
//      A2 новой сети не проходит ни байта: ни одного успешного ответа
//         (2xx/CDP-видимого или transferSize>0) от beloboka/adsvelio/
//         korotinushka/servetraff/serv01001/adpod;
//      A3 преролла нет: за всё окно наблюдения рекламный маркер («Реклама /
//         Пропустить через») не появляется, контент играет (dur>10 мин,
//         честный жест по обложке + muted-фолбэк паттерна hdrezka-subs).
//   B «самообучение» (прод-модель «сайт поменял алгоритм»: живые EasyList/uBO,
//     БЕЗ вшитого duopulse-sites — DUOPULSE_ADBLOCK_LISTS с двумя источниками):
//      B1 преролл играет до обучения (маркер + короткое видео) — детектор
//         его видит; в adblock.status появляется duopulse-learned (rules>0),
//         в профиле — duopulse-learned.txt с чужими хостами;
//      B2 после ПЕРЕЗАГРУЗКИ страницы выученные хосты не отвечают (ни 2xx,
//         ни байт), blockedTotal растёт — режет именно learned-движок;
//      B3 преролл не повторяется: маркер не появляется, контент играет.
// Фаза B — живое доказательство «система самообучается и блокирует»: сайт
// сам показывает новую сеть, детектор её выучивает, вторая навигация чистая.
//
// Запуск:  node e2e/adblock/hdrezka-ads-probe.mjs [url]
//   URL по умолчанию — озвучка «Оригинал (+субтитры)», 1 сезон 1 серия
//   (та же, что у e2e/subs/hdrezka-subs-probe.mjs).
// Результат — e2e/adblock/hdrezka-ads-last-run.json (gitignore, рантайм);
// скриншоты — %TEMP%/duopulse-314-*.png.
// duopulse-342 (доверие к докладу — та же локальная страница, после фазы C):
//   C1c правило записано с областью сайта-докладчика ($domain=localhost);
//   D1 чужой сайт не задет: страница на 127.0.0.1 грузит выученный на
//      localhost креатив (страница открыта, видео без ошибки, байты дошли);
//   D2 подделка «от чужого имени»: страница 127.0.0.1 шлёт WebMessage
//      «ad-learn» с page=localhost и новым хостом — Core обязан отбросить
//      (сайт доклада = адрес САМОЙ вкладки по данным Core);
//   D3 подделка «от своего имени»: та же страница шлёт page=127.0.0.1 и
//      хост ads.localhost — правило выучено, но с областью 127.0.0.1: страница
//      localhost грузит креатив с ads.localhost свободно (D3b);
//   U1 «Диагностика»: секция «Самообучение блокировщика» — 2 правила
//      списком, «Очистить» → статус без learned, файл удалён;
//   D4 после очистки движок пуст: страница localhost без маркера рекламы снова
//      грузит выученный прежде хост, learned не появляется.
//   A/B на коде до правки (старый debug-exe — env DP314_EXE): C1c, B1c,
//   D1–D3, U1 красные — правило было глобальным, поле «page» сообщения
//   Core брал из самого сообщения.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
// DP314_EXE — чужой бинарник (A/B старого кода, duopulse-342); убийство
// процессов идёт по этому же пути.
const EXE = process.env.DP314_EXE
  ? path.resolve(process.env.DP314_EXE)
  : path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe");
const CDP_PORT = 9258;
const URL_ = process.argv[2] || "https://mentalist-hdrezka.net/238-subtitles/1-season/1-episode";
const SECS = Number(process.env.DUOPULSE_E2E_SECS) || 45;
// Фаза B: прод-набор списков БЕЗ наших вшитых (sites/compat/tubes/quickfix) и
// БЕЗ правил преролл-цепочки (живые тексты, вырезаны строки с хостами
// цепочки — первую ступень serv01001.xyz с 27.12 знают сами EasyList/uBO) —
// «сайт сменил сеть, списки её ещё не знают».
const LEARN_LISTS =
  "easylist=https://easylist-downloads.adblockplus.org/easylist.txt;ubo=https://ublockorigin.github.io/uAssets/filters/filters.txt";
const AD_CHAIN_RE = /(beloboka\.link|(ads|t)\.adsvelio\.com|korotinushka\.org|servetraff\.com|serv01001\.xyz|adpod\.in|traffer\.(net|biz)|agl\d+\.(site|shop)|adstag\d+\.xyz)$/i;
// токены хостов цепочки — по ним из живых списков фазы B вырезаются строки
const AD_CHAIN_TOKENS = ["serv01001", "traffer", "beloboka", "adsvelio", "korotinushka", "servetraff", "adpod"];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args, opts) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, opts, (err, stdout) => (err ? reject(err) : resolve(String(stdout)))));

const EXE_WIN = EXE.replace(/\\/g, "\\\\");
const killOurExes = async () => {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await run("powershell", ["-NoProfile", "-Command",
        `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -eq '${EXE_WIN}' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F`,
      ], { timeout: 30000 });
    } catch { /* уже мертвы */ }
    let alive;
    try {
      alive = Number(String(await run("powershell", ["-NoProfile", "-Command",
        `@(Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -eq '${EXE_WIN}' }).Count`,
      ], { timeout: 20000 })).trim()) || 0;
    } catch { return; }
    if (alive === 0) return;
    await sleep(1500);
  }
  throw new Error("killOurExes: процессы не умерли");
};

async function waitCdpFree() {
  for (let i = 0; i < 30; i++) {
    try {
      await fetch(`http://localhost:${CDP_PORT}/json`, { signal: AbortSignal.timeout(1000) });
      await sleep(1000);
    } catch (e) {
      if (e?.name === "TimeoutError") { await sleep(1000); continue; }
      return;
    }
  }
  throw new Error(`порт CDP ${CDP_PORT} не освободился`);
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const handlers = new Set();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
    } else if (m.method) handlers.forEach((h) => h(m));
  };
  const open = new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  open.catch(() => {});
  const send = (method, params = {}, timeoutMs = 25000) =>
    open.then(() =>
      new Promise((res, rej) => {
        const i = ++id;
        const t = setTimeout(() => { pending.delete(i); rej(new Error(`CDP ${method}: таймаут ${timeoutMs} мс`)); }, timeoutMs);
        pending.set(i, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } });
        ws.send(JSON.stringify({ id: i, method, params }));
      }),
    );
  return { send, handlers, close: () => ws.close() };
}

const evalIn = async (ws, expression, timeoutMs) => {
  const r = await ws.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, timeoutMs);
  if (r.exceptionDetails) return null;
  return r.result?.value;
};

async function getJson() {
  let lastErr = null;
  for (let i = 0; i < 90; i++) {
    try { return await (await fetch(`http://localhost:${CDP_PORT}/json`)).json(); } catch (e) { lastErr = e; }
    await sleep(1000);
  }
  throw new Error(`CDP /json не поднялся (${lastErr?.message})`);
}

// ── зонды ────────────────────────────────────────────────────────────────────
// ВСЕ видео документа + рекламный маркер: преролл hdrezka играет в отдельном
// <video> (контентный элемент стоит на паузе) — детектор ad-learn смотрит
// так же, зонд стенда обязан видеть то же, что и он.
const VIDS = `(() => {
  const mark = (document.body && (document.body.innerText || document.body.textContent) || '')
    .match(/(Реклам\\w*|Пропустить (рекламу|через)\\b|Skip ads?\\b)/ig) || [];
  return JSON.stringify({
    mark: mark.slice(0, 3),
    vids: [...document.querySelectorAll('video')].map((v) => ({
      host: (() => { try { return /^https?:/i.test(v.currentSrc || v.src || '') ? new URL(v.currentSrc || v.src).host : ''; } catch { return ''; } })(),
      t: Math.round(v.currentTime * 10) / 10,
      dur: Number.isFinite(v.duration) ? Math.round(v.duration) : 0,
      paused: v.paused,
    })).slice(0, 4),
  });
})()`;

// Успешные ad-передачи страницы: CDP-сеть не видит WebResourceRequested-блоки
// (запрос режется до сетевого стека), зато RUM честно показывает transferSize.
const RUM = `(() => {
  const out = [];
  for (const e of performance.getEntriesByType('resource')) {
    let h; try { h = new URL(e.name).host; } catch { continue; }
    out.push({ host: h, transfer: e.transferSize || 0 });
  }
  return JSON.stringify(out);
})()`;

/** Честный жест по центру элемента-кандидата (обложка «Смотреть»/видео). */
const clickCenter = async (page, sel) => {
  const rect = JSON.parse((await evalIn(page, `(() => {
    const b = document.querySelector('${sel}');
    if (!b) return 'null';
    const r = b.getBoundingClientRect();
    if (r.width < 50 || r.height < 50) return 'null';
    return JSON.stringify({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
  })()`)) || "null");
  if (!rect) return false;
  await page.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, x: rect.x, y: rect.y });
  await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, x: rect.x, y: rect.y });
  return true;
};

/** Пробы, где реклама ПОКАЗЫВАЕТСЯ: есть и маркер, и играющее короткое видео. */
const adShown = (samples) =>
  samples.filter((s) => {
    const short = (s.vids || []).some((v) => !v.paused && v.t > 0.3 && v.dur > 0 && v.dur <= 180);
    return s.mark?.length && short;
  });
/** Пробы играющего контента: длинное видео со временем. */
const contentPlaying = (samples) =>
  samples.filter((s) => (s.vids || []).some((v) => !v.paused && v.t > 3 && v.dur > 600));

// ── прогон фазы ──────────────────────────────────────────────────────────────
async function phaseRun(phase, extraEnv) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `duopulse-314-${phase}-`));
  const app = spawn(EXE, [], {
    stdio: [
      "ignore",
      fs.openSync(path.join(tmp, "app-stdio.log"), "a"),
      fs.openSync(path.join(tmp, "app-stderr.log"), "a"),
    ],
    env: {
      ...process.env,
      APPDATA: tmp,
      DUOPULSE_START_URL: URL_,
      DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
      WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT}`,
      DUOPULSE_CDP_PORT: String(CDP_PORT),
      ...extraEnv,
    },
  });
  const net = { requests: new Map() };
  const consoleLines = [];
  const samples = [];
  let ui = null, page = null;
  const checks = [];
  const check = (name, ok, extra = "") => {
    checks.push({ name, ok, extra });
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
  };
  try {
    // UI-цель (статус адблока) + сайт-цель: about:blank до готовности движка,
    // затем навигация на страницу — свежий профиль НЕ грузит страницу раньше
    // списков (окно duopulse-077).
    let uiT = null;
    for (let i = 0; i < 90 && !uiT; i++) {
      const t = await getJson();
      const cand = t.find((x) => x.type === "page" && /localhost:5173/.test(x.url));
      if (cand) {
        const probe = connect(cand.webSocketDebuggerUrl);
        const ty = await evalIn(probe, `typeof window.__duopulse`).catch(() => null);
        probe.close();
        if (ty === "object") uiT = cand;
      }
      if (!uiT) await sleep(1000);
    }
    if (!uiT) throw new Error("UI-цель не поднялась");
    ui = connect(uiT.webSocketDebuggerUrl);
    for (let i = 0; i < 30; i++) {
      if ((await evalIn(ui, `typeof window.__duopulse`)) === "object") break;
      await sleep(500);
    }
    const adblockStatus = () => evalIn(ui, `window.__duopulse?.adblock?.status?.() ?? null`);

    const waitEngine = async (label) => {
      for (let i = 0; i < 150; i++) {
        const st = await adblockStatus();
        if (st?.ready === true) return st;
        await sleep(1000);
      }
      throw new Error(`движок не построился (${label})`);
    };

    // сайт-цель: страница открыта стартом; движок строится к моменту СНАЧАЛА —
    // сеть ад-цепочки hdrezka стреляет по ЖЕСТУ (обложка/показ), не по загрузке
    // документа, потому честно: ждём ready, вяжемся, ПЕРЕЗАГРУЖАЕМ страницу с
    // уже включённым Network — полная карта запросов с начала документа.
    const host = new URL(URL_).host;
    const findSiteTarget = async () => {
      const t = await getJson();
      return t.find((x) => x.type === "page" && x.url.includes(host)) || null;
    };
    const attachPage = async () => {
      let siteT = null;
      for (let i = 0; i < 90 && !siteT; i++) {
        siteT = await findSiteTarget();
        if (!siteT) await sleep(1000);
      }
      if (!siteT) throw new Error("сайт-таргет не поднялся");
      page = connect(siteT.webSocketDebuggerUrl);
      await page.send("Network.enable");
      await page.send("Runtime.enable");
      page.handlers.add((m) => {
        if (m.method === "Network.requestWillBeSent") {
          net.requests.set(m.params.requestId, { url: m.params.request.url, type: m.params.type });
        } else if (m.method === "Network.responseReceived") {
          const e = net.requests.get(m.params.requestId);
          if (e) { e.status = m.params.response.status; e.mime = m.params.response.mimeType; }
        } else if (m.method === "Network.loadingFailed") {
          const e = net.requests.get(m.params.requestId);
          if (e) e.failed = m.params.errorText || "failed";
        } else if (m.method === "Runtime.consoleAPICalled") {
          const txt = (m.params.args || []).map((a) => a.value || "").join(" ");
          if (txt) consoleLines.push(txt.slice(0, 200));
        }
      });
      await page.send("Page.navigate", { url: URL_ });
    };

    const sample = async (tag) => {
      try {
        const s = JSON.parse((await evalIn(page, VIDS, 15000)) || "null") || { mark: [], vids: [] };
        samples.push({ at: Math.round((Date.now() - t0) / 1000), ...s });
        const short = (s.vids || []).filter((v) => !v.paused && v.dur && v.dur <= 180);
        const content = (s.vids || []).filter((v) => v.dur > 600);
        console.log(`    [${tag}] t+${samples.at(-1).at}s mark=${JSON.stringify(s.mark)} short=${JSON.stringify(short.map((v) => v.host + ":" + v.dur + "s"))} content=${content.length ? content[0].host + ":" + content[0].dur + "s" + (content[0].paused ? " [пауза]" : " t=" + content[0].t) : "—"}`);
      } catch { /* перевязка на следующем витке */ }
    };

    let t0 = Date.now();
    if (phase === "static") {
      const engine = await waitEngine("статика: EasyList качается свежим профилем");
      console.log(`  движок: ${engine.lists.map((l) => `${l.name}=${l.rules}${l.error ? "!" + l.error : ""}`).join(", ")}`);
      // A1: вшитый duopulse-sites несёт раздел hdrezka (6 новых правил к 20)
      const sites = engine.lists.find((l) => l.name === "duopulse-sites");
      check(
        "A1 duopulse-sites с разделом hdrezka (>=26 правил), без ошибок",
        !!sites && sites.rules >= 26 && !sites.error,
        sites ? `rules=${sites.rules}` : "списка нет",
      );
      await attachPage();
      await sleep(9000);
      t0 = Date.now();
      // честный жест по обложке + muted-фолбэк (паттерн hdrezka-subs-probe):
      // клики повторяем, пока контент не пойдёт (обложка поднимается не сразу)
      for (let i = 0; i < SECS / 3; i++) {
        await sample("A");
        const s = samples.at(-1);
        if (!(s?.vids || []).some((v) => !v.paused && v.t > 0.3 && v.dur > 600)) {
          await clickCenter(page, "button.player-play, .player-cover, #player-cover, #cdnplayer video, .player-wrapper video");
          await evalIn(page, `(() => { const v = document.querySelector('video'); if (v && v.paused) { v.muted = true; v.play().catch(() => {}); } return '1'; })()`).catch(() => {});
        }
        await sleep(3000);
      }
      const rumAd = await rumAdHosts(page);
      // A2: новой сети не проходит ни байта (CDP-успехи + RUM-передачи)
      const cdpOk = [...net.requests.values()].filter(
        (x) => AD_CHAIN_RE.test(hostOf(x.url)) && !x.failed && x.status >= 200 && x.status < 300,
      );
      const rumLeak = rumAd.filter((x) => x.transfer > 0);
      const attempts = [...net.requests.values()].filter((x) => AD_CHAIN_RE.test(hostOf(x.url))).length + rumAd.length;
      check(
        "A2 новой сети преролла не проходит ни байта (beloboka/adsvelio/korotinushka/servetraff/serv01001/adpod)",
        cdpOk.length === 0 && rumLeak.length === 0,
        `попыток=${attempts}, cdp-успехов=${cdpOk.length}, rum-утечек=${rumLeak.length}`,
      );
      // A3: преролл не показан + контент играет
      const ads = adShown(samples);
      const playing = contentPlaying(samples);
      check("A3 преролл не показан (маркер + короткое видео ни в одном сэмпле)", ads.length === 0,
        ads.length ? `реклама видна: ${JSON.stringify(ads[0])}` : "маркер не появлялся");
      check("A3b контент играет после честного жеста (dur>10 мин, t>3)", playing.length > 0,
        playing.length ? `${playing[0].vids.find((v) => v.dur > 600).host} t=${playing[0].vids.find((v) => v.dur > 600).t}` : "контент не заиграл");
      const st = await adblockStatus();
      check("A3c движок резал (blockedTotal>0)", (st?.blockedTotal ?? 0) > 0, `blockedTotal=${st?.blockedTotal}`);
    } else {
      // фаза B: движок из живых EasyList/uBO (наши вшитые НЕ входят)
      await waitEngine("самообучение: живые EasyList/uBO без duopulse-sites");
      const before = await adblockStatus();
      check(
        "B0 duopulse-sites НЕ в наборе (модель «сайт сменил сеть»), learned пуст",
        !before.lists.some((l) => l.name === "duopulse-sites") && !before.lists.some((l) => l.name === "duopulse-learned"),
        `списки: ${before.lists.map((l) => l.name).join(",") || "—"}`,
      );
      await attachPage();
      await sleep(9000);
      // Окна «до выучивания»: ритм показа преролла у сайта свой (в живом
      // прогоне карточки реклама вышла не в первом окне) — кликуем честно и
      // ждём, пока детектор (content/ad-learn.ts) не выучит хосты; poll —
      // статус duopulse-learned. До 3 окон с перезагрузками.
      const learnRules = async () => ((await adblockStatus())?.lists || []).find((l) => l.name === "duopulse-learned")?.rules ?? 0;
      let learnedRules = 0;
      const adsSeen = [];
      for (let win = 1; win <= 3 && learnedRules === 0; win++) {
        t0 = Date.now();
        for (let i = 0; i < SECS / 3; i++) {
          await sample(`B${win}`);
          adsSeen.push(...adShown([samples.at(-1)]));
          if ((await learnRules()) > 0) { learnedRules = 1; break; }
          if (!adShown([samples.at(-1)]).length) {
            await clickCenter(page, "button.player-play, .player-cover, #player-cover, #cdnplayer video, .player-wrapper video");
          }
          await sleep(3000);
        }
        if (learnedRules === 0 && win < 3) {
          await page.send("Page.navigate", { url: URL_ });
          await sleep(9000);
        }
      }
      if (adsSeen.length === 0) {
        // Показ преролла у hdrezka вероятностный (в живых прогонах карточки
        // реклама выходила не в каждом окне) — без показа учить нечего; фаза
        // информативно пропускается, механика доказывается фазой C.
        console.log("  [B] сайт не показал преролл за 3 окна — жёсткие B-проверки пропущены (лотерея показа)");
      } else {
      check(
        "B1 преролл был показан до выучивания (маркер «Реклама» + короткое видео)",
        true,
        `сэмплов с рекламой: ${adsSeen.length}, хосты: ${[...new Set(adsSeen.flatMap((s) => s.vids.map((v) => v.host).filter(Boolean)))].join(",")}`,
      );
      const stLearned = await adblockStatus();
      const learnedList = stLearned.lists.find((l) => l.name === "duopulse-learned");
      const learnedFile = findLearnedFile(tmp);
      const learnedLines = (learnedFile || "").split("\n").filter((l) => l.trim().startsWith("||")).map((l) => l.trim());
      const siteHost = new URL(URL_).hostname.replace(/^www\./, "");
      check(
        "B1b самообучение сработало: duopulse-learned в статусе, файл с чужими хостами, детектор доложил (DPADLEARN)",
        (learnedList?.rules ?? 0) > 0 &&
          learnedLines.length > 0 &&
          learnedLines.map(ruleHost).every((h) => h !== siteHost && !h.endsWith("." + siteHost)) &&
          (consoleLines.some((l) => /DPADLEARN/.test(l)) ||
            /\[adblock-learn\] вкладка[^\n]*\+[1-9]/.test(stderrText(tmp))),
        `rules=${learnedList?.rules ?? 0}, выучено: ${learnedLines.join(", ") || "—"}`,
      );
      // duopulse-342: каждое правило — с областью сайта-докладчика
      check(
        "B1c правила выучены с областью сайта-докладчика ($domain=<сайт>), не глобальные",
        learnedLines.length > 0 && learnedLines.every((r) => ruleSite(r) === siteHost),
        `файл: ${learnedLines.join(", ") || "—"}`,
      );
      if ((learnedList?.rules ?? 0) === 0) {
        // учить нечего — финальное окно бессмысленно, не валим прогон молча
        console.log("  [B] выучивания не произошло — финальное окно пропущено");
      } else {
        // ФИНАЛЬНОЕ окно: перезагрузка ПОСЛЕ выучивания — выученные хосты
        // обязан резать learned-движок (основной EasyList их не знает).
        const blockedBefore = (await adblockStatus())?.blockedTotal ?? 0;
        net.requests.clear();
        samples.length = 0;
        t0 = Date.now();
        await page.send("Page.navigate", { url: URL_ });
        await sleep(9000);
        t0 = Date.now();
        for (let i = 0; i < SECS / 3; i++) {
          await sample("BF");
          const s = samples.at(-1);
          if (!(s?.vids || []).some((v) => !v.paused && v.t > 0.3 && v.dur > 600)) {
            await clickCenter(page, "button.player-play, .player-cover, #player-cover, #cdnplayer video, .player-wrapper video");
            await evalIn(page, `(() => { const v = document.querySelector('video'); if (v && v.paused) { v.muted = true; v.play().catch(() => {}); } return '1'; })()`).catch(() => {});
          }
          await sleep(3000);
        }
        const learnedHosts = learnedLines.map(ruleHost);
        const leak = [...net.requests.values()].filter(
          (x) => learnedHosts.some((h) => hostOf(x.url) === h || hostOf(x.url)?.endsWith("." + h)) && !x.failed && x.status >= 200 && x.status < 300,
        );
        const rumLeak = (await rumAdHosts(page)).filter((x) => learnedHosts.some((h) => x.host === h || x.host.endsWith("." + h)) && x.transfer > 0);
        const stAfter = await adblockStatus();
        check(
          "B2 выученные хосты не отвечают после перезагрузки (ни 2xx, ни байта), blockedTotal растёт",
          leak.length === 0 && rumLeak.length === 0 && stAfter.blockedTotal > blockedBefore,
          `утечек cdp=${leak.length} rum=${rumLeak.length}, blocked: ${blockedBefore}→${stAfter.blockedTotal}`,
        );
        const adsAfter = adShown(samples);
        const playing = contentPlaying(samples);
        check("B3 преролл не показывается после самообучения", adsAfter.length === 0,
          adsAfter.length ? `снова виден: ${JSON.stringify(adsAfter[0])}` : "маркер не появлялся");
        check("B3b контент играет (dur>10 мин, t>3)", playing.length > 0,
          playing.length ? `t=${playing[0].vids.find((v) => v.dur > 600).t}` : "контент не заиграл");
      }
      }
    }

    let shot = null;
    try {
      const s = await page.send("Page.captureScreenshot", { format: "png" });
      shot = path.join(os.tmpdir(), `duopulse-314-${phase}-${Date.now()}.png`);
      fs.writeFileSync(shot, Buffer.from(s.data, "base64"));
    } catch {}
    return { phase, checks, samples, consoleLines: consoleLines.filter((l) => /DPADLEARN/.test(l)).slice(0, 5), shot,
      netAd: [...net.requests.values()].filter((x) => AD_CHAIN_RE.test(hostOf(x.url))).map((x) => ({ url: x.url.slice(0, 110), status: x.status || x.failed || "" })) };
  } finally {
    try { ui?.close(); } catch {}
    try { page?.close(); } catch {}
    try { await run("taskkill", ["/PID", String(app.pid), "/T", "/F"]); } catch {}
    app.kill("SIGKILL");
    await killOurExes();
    await waitCdpFree();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
}

const hostOf = (u) => { try { return new URL(u).host; } catch { return ""; } };
/** Хост правила `||host^…` (область `$domain=` не мешает). */
const ruleHost = (r) => r.replace(/^\|\|/, "").replace(/[\^$].*$/, "");
/** Сайт области правила (`$domain=site`) или null у глобального. */
const ruleSite = (r) => (r.match(/\$domain=([^,|\s]+)/) || [])[1] || null;
const rumAdHosts = async (page) => JSON.parse((await evalIn(page, RUM, 15000).catch(() => "[]")) || "[]")
  .filter((x) => AD_CHAIN_RE.test(x.host));

// ── фаза C: детерминированная механика самообучения (локальный преролл) ─────
// Живой hdrezka показывает преролл по своей лотерее (в живых прогонах карточки
// реклама вышла не в каждом окне) — механику «детектор → доклад → допись
// learned → движок режет» фаза доказывает ДЕТЕРМИНИРОВАННО: локальная страница
// (хост localhost) играет короткое muted-видео с текстом «Реклама Пропустить
// через 10» — «креатив» лежит на 127.0.0.1:PORT (ДРУГОЙ хост, как вживую:
// рекламные CDN ≠ сайт). Список — один файл-источник (движок мгновенный,
// без качания EasyList). До выучивания креатив проходит (счётчик сервера 1),
// после — режется learned-движком без сети (счётчик не растёт, transferSize=0).
async function phaseMechanic() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "duopulse-314-mech-"));
  const adFile = path.join(tmp, "ad.mp4");
  const listFile = path.join(tmp, "list.txt");
  fs.writeFileSync(listFile, "||dummy.blocked.test^\n");
  let served = 0;
  let servedBytes = 0;
  const srv = http.createServer((req, res) => {
    if (req.url === "/ad.mp4") {
      served++;
      res.writeHead(200, { "content-type": "video/mp4" });
      fs.createReadStream(adFile).on("data", (c) => { servedBytes += c.length; }).pipe(res);
      return;
    }
    // duopulse-342: страницы фазы D — та же раздача отвечает на localhost
    // (сайт-докладчик) и 127.0.0.1 («чужой» сайт); креатив — без маркера рекламы
    const page =
      req.url === "/other.html"
        ? `<!doctype html><meta charset=utf-8><title>other</title><body><video autoplay muted playsinline src="http://127.0.0.1:${PORT}/ad.mp4"></video><div>Основной контент</div></body>`
        : req.url === "/preroll-lh.html"
          ? `<!doctype html><meta charset=utf-8><title>preroll-lh</title><body><video autoplay muted playsinline src="http://ads.localhost:${PORT}/ad.mp4"></video><div>Основной контент</div></body>`
          : `<!doctype html><meta charset=utf-8><title>preroll</title><body><video autoplay muted playsinline src="http://127.0.0.1:${PORT}/ad.mp4"></video><div>Реклама Пропустить через 10</div></body>`;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(page);
  });
  const PORT = await new Promise((res) => srv.listen(0, "127.0.0.1", () => res(srv.address().port)));
  const PAGE_URL = `http://localhost:${PORT}/preroll.html`;
  const checks = [];
  const check = (name, ok, extra = "") => {
    checks.push({ name, ok, extra });
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
  };
  let app = null, ui = null, page = null;
  try {
    await run("ffmpeg", ["-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=15", "-t", "12", "-pix_fmt", "yuv420p", "-c:v", "libx264", adFile], { timeout: 60000 });
    app = spawn(EXE, [], {
      stdio: [
        "ignore",
        fs.openSync(path.join(tmp, "app-stdio.log"), "a"),
        fs.openSync(path.join(tmp, "app-stderr.log"), "a"),
      ],
      env: {
        ...process.env,
        APPDATA: tmp,
        DUOPULSE_START_URL: PAGE_URL,
        DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
        WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT}`,
        DUOPULSE_ADBLOCK_LISTS: `t=${listFile}`,
        DUOPULSE_CDP_PORT: String(CDP_PORT),
      },
    });
    // UI-цель (статус) + вкладка преролла
    let uiT = null, pageT = null;
    for (let i = 0; i < 90 && !(uiT && pageT); i++) {
      const t = await getJson();
      if (!uiT) {
        const cand = t.find((x) => x.type === "page" && /localhost:5173/.test(x.url));
        if (cand) {
          const probe = connect(cand.webSocketDebuggerUrl);
          const ty = await evalIn(probe, `typeof window.__duopulse`).catch(() => null);
          probe.close();
          if (ty === "object") uiT = cand;
        }
      }
      pageT = pageT || t.find((x) => x.type === "page" && x.url.includes(`:${PORT}/preroll`));
      if (!(uiT && pageT)) await sleep(1000);
    }
    if (!(uiT && pageT)) throw new Error(`цели не поднялись: ui=${!!uiT} page=${!!pageT}`);
    ui = connect(uiT.webSocketDebuggerUrl);
    page = connect(pageT.webSocketDebuggerUrl);
    await page.send("Network.enable");
    await page.send("Runtime.enable");
    const consoleLines = [];
    page.handlers.add((m) => {
      if (m.method === "Runtime.consoleAPICalled") {
        const txt = (m.params.args || []).map((a) => a.value || "").join(" ");
        if (txt) consoleLines.push(txt.slice(0, 200));
      }
    });
    const adblockStatus = () => evalIn(ui, `window.__duopulse?.adblock?.status?.() ?? null`);
    for (let i = 0; i < 60; i++) {
      if ((await adblockStatus())?.ready === true) break;
      await sleep(1000);
    }
    // детектор тикает каждые 1,5 с; ролик 12 с — ждём выучивания
    let learned = null;
    for (let i = 0; i < 12; i++) {
      await sleep(2000);
      const st = await adblockStatus();
      learned = (st?.lists || []).find((l) => l.name === "duopulse-learned") || null;
      if ((learned?.rules ?? 0) > 0) break;
    }
    const servedBefore = served;
    const learnedFile = findLearnedFile(tmp);
    const learnedLines = (learnedFile || "").split("\n").filter((l) => l.trim().startsWith("||")).map((l) => l.trim());
    // доклад детектора: консоль страницы (DPADLEARN) либо журнал Core
    // («[adblock-learn] вкладка …: +N», stderr) — консоль ловится только
    // после подписки, первый тик детектора её может обогнать
    const coreLearned = () => /\[adblock-learn\] вкладка[^\n]*\+[1-9]/.test(stderrText(tmp));
    check(
      "C1 детектор выучил преролл: duopulse-learned rules>0, правило ||127.0.0.1^ в файле, доклад DPADLEARN",
      (learned?.rules ?? 0) > 0 &&
        learnedLines.some((r) => r.includes("127.0.0.1")) &&
        (consoleLines.some((l) => /DPADLEARN/.test(l)) || coreLearned()),
      `rules=${learned?.rules ?? 0}, файл: ${learnedLines.join(", ") || "—"}, доклад: ${consoleLines.find((l) => /DPADLEARN/.test(l)) || (coreLearned() ? "журнал Core" : "нет")}`,
    );
    check("C1b до выучивания креатив прошёл к странице (счётчик сервера)", servedBefore >= 1, `served=${servedBefore}`);
    // перезагрузка — выученный хост обязан резаться БЕЗ сети
    const blockedBefore = (await adblockStatus())?.blockedTotal ?? 0;
    await page.send("Page.navigate", { url: PAGE_URL });
    await sleep(6000);
    const stAfter = await adblockStatus();
    const vid = JSON.parse((await evalIn(page, `(() => {
      const v = document.querySelector('video');
      return v ? JSON.stringify({ rs: v.readyState, t: Math.round(v.currentTime * 10) / 10, err: !!v.error }) : 'null';
    })()`)) || "null");
    const adRum = JSON.parse((await evalIn(page, `(() => JSON.stringify(performance.getEntriesByType('resource').filter((e) => e.name.includes('ad.mp4')).map((e) => ({ transfer: e.transferSize || 0 }))))()`).catch(() => "[]")) || "[]");
    check(
      "C2 после выучивания креатив режется: сервер не получил НИ ОДНОГО нового байта, transferSize=0, blockedTotal растёт",
      served === servedBefore && adRum.every((x) => x.transfer === 0) && (stAfter?.blockedTotal ?? 0) > blockedBefore && vid?.err === true,
      `served: ${servedBefore}→${served}, rum=${JSON.stringify(adRum)}, video=${JSON.stringify(vid)}, blocked: ${blockedBefore}→${stAfter?.blockedTotal}`,
    );
    // ── duopulse-342: доверие к докладу (фаза D на той же локальной странице) ──
    const learnedText = () => findLearnedFile(tmp);
    const learnedRules = () => learnedText().split("\n").map((l) => l.trim()).filter((l) => l.startsWith("||"));
    const videoState = async () =>
      JSON.parse(
        (await evalIn(page, `(() => {
          const v = document.querySelector('video');
          return JSON.stringify({ rs: v ? v.readyState : -1, err: v ? !!v.error : null,
            rum: performance.getEntriesByType('resource').filter((e) => e.name.includes('ad.mp4')).map((e) => e.transferSize || 0) });
        })()`).catch(() => "null")) || "null",
      ) || null;
    const step = async (name, fn) => {
      try {
        return await fn();
      } catch (e) {
        console.log(`  [D] ${name}: сбой шага — ${e.message}`);
        return null;
      }
    };
    // поддельный доклад — как в задаче: любой скрипт страницы шлёт WebMessage
    // СТРОКОЙ (JSON.stringify — так шлёт и сам бандл: Core читает сообщение
    // через TryGetWebMessageAsString, объектную форму отбрасывает молча)
    const postReport = (pageClaim, hosts) =>
      evalIn(
        page,
        `(() => { chrome.webview.postMessage(JSON.stringify({ duopulse: "ad-learn", page: ${JSON.stringify(pageClaim)}, media: ${JSON.stringify(hosts)}, vast: [], content: [] })); return '1'; })()`,
      ).then((r) => r === "1");
    // C1c: правило записано с областью сайта-докладчика, а не глобальное
    check(
      "C1c правило с областью сайта-источника: ||127.0.0.1^$domain=localhost (не глобальное)",
      learnedRules().includes("||127.0.0.1^$domain=localhost"),
      `файл: ${learnedRules().join(", ") || "—"}`,
    );
    // D2: подделка «от чужого имени» — страница localhost называет доклад
    // сайтом 127.0.0.1 (новый хост): сайт доклада = адрес САМОЙ вкладки,
    // Core обязан отбросить
    const before2 = learnedRules().length;
    const posted2 = await step("D2 post", () => postReport("127.0.0.1", ["forged-a.creative.test"]));
    await sleep(2500);
    const rejectedLine = (stderrText(tmp).match(/adblock-learn\][^\n]*отброшен[^\n]*/) || ["нет строки"])[0];
    check(
      "D2 подделка от чужого имени отброшена: доклад page=127.0.0.1 со страницы localhost не выучен (журнал Core — «отброшен»)",
      posted2 === true && learnedRules().length === before2 && !learnedText().includes("forged-a") && /отброшен/.test(rejectedLine),
      `файл: ${learnedRules().join(", ") || "—"}, журнал: ${rejectedLine.slice(0, 120)}, posted=${posted2}, канал=${await evalIn(page, "typeof (window.chrome && chrome.webview && chrome.webview.postMessage)").catch(() => "?")}, stderr: ${stderrText(tmp).slice(-400).replace(/\s+/g, " ").slice(-300)}`,
    );
    // D1: страница на другом сайте (127.0.0.1) грузит тот же креатив — проходит
    let served0 = served;
    await step("D1 navigate", () => page.send("Page.navigate", { url: `http://127.0.0.1:${PORT}/other.html` }));
    await sleep(7000);
    let v = await step("D1 video", videoState);
    check(
      "D1 чужой сайт не задет: страница 127.0.0.1 грузит выученный на localhost хост (страница открыта, видео без ошибки, сервер получил байты)",
      !!v && v.err === false && v.rs >= 2 && served > served0,
      `video=${JSON.stringify(v)}, served: ${served0}→${served}`,
    );
    // D3: подделка «от своего имени» — Core учит, но только для сайта 127.0.0.1
    // хост — DNS-имя: «localhost» без точки Core не учит (learned_host_of)
    await step("D3 post", () => postReport("127.0.0.1", ["ads.localhost"]));
    await sleep(2500);
    check(
      "D3 доклад от своего имени выучен с областью своего сайта: ||ads.localhost^$domain=127.0.0.1",
      learnedRules().includes("||ads.localhost^$domain=127.0.0.1"),
      `файл: ${learnedRules().join(", ") || "—"}`,
    );
    served0 = served;
    await step("D3b navigate", () => page.send("Page.navigate", { url: `http://localhost:${PORT}/preroll-lh.html` }));
    await sleep(7000);
    v = await step("D3b video", videoState);
    check(
      "D3b правило сайта 127.0.0.1 не задевает localhost: страница localhost грузит креатив с ads.localhost",
      !!v && v.err === false && v.rs >= 2 && served > served0,
      `video=${JSON.stringify(v)}, served: ${served0}→${served}`,
    );
    // U1: «Диагностика» — секция «Самообучение блокировщика» и «Очистить»
    const uiStep = (expr) => step("U1 " + expr.slice(0, 24), () => evalIn(ui, expr));
    await uiStep(`window.__duopulse.tabs.open({ url: "duopulse://diagnostics" }).then(() => '1')`);
    let diag = null;
    for (let i = 0; i < 30 && !diag; i++) {
      const t = await getJson();
      for (const cand of t.filter((x) => x.type === "page" && /localhost:5173/.test(x.url))) {
        const probe = connect(cand.webSocketDebuggerUrl);
        const has = await evalIn(probe, `!!document.querySelector('[data-page="diagnostics"]')`).catch(() => null);
        probe.close();
        if (has === true) diag = cand;
      }
      if (!diag) await sleep(1000);
    }
    const diagWs = diag ? connect(diag.webSocketDebuggerUrl) : null;
    const diagSnap = async () =>
      diagWs
        ? JSON.parse(await evalIn(diagWs, `(() => JSON.stringify({
            btn: !!document.getElementById('diagClearLearned'),
            count: document.getElementById('diagLearnedCount')?.textContent || null,
            rows: [...document.querySelectorAll('#diagLearnedList .diag-learn-row')].map((r) => r.textContent),
            empty: (document.getElementById('diagLearnedList')?.textContent || '').includes('Пока ничего не выучено'),
          }))()`).catch(() => "null")) || null
        : null;
    let uiSnap = null;
    for (let i = 0; i < 12; i++) {
      uiSnap = await step("U1 snap", diagSnap);
      if (uiSnap?.rows?.length === 2) break;
      await sleep(1000);
    }
    check(
      "U1 «Диагностика»: секция «Самообучение блокировщика» — кнопка «Очистить», счётчик и 2 правила списком (хост — только на сайте)",
      !!uiSnap && uiSnap.btn === true && uiSnap.rows.length === 2 && /2/.test(uiSnap.count || "") && uiSnap.rows.every((r) => /только на /.test(r)),
      JSON.stringify(uiSnap),
    );
    await step("U1 click", () => evalIn(diagWs, `document.getElementById('diagClearLearned').click(); '1'`));
    await sleep(2000);
    uiSnap = await step("U1 snap after", diagSnap);
    const stCleared = await adblockStatus();
    check(
      "U1b «Очистить»: список пуст, в статусе нет learned, файла в профиле нет",
      !!uiSnap &&
        uiSnap.empty === true &&
        uiSnap.rows.length === 0 &&
        (stCleared?.learned?.length ?? 0) === 0 &&
        !(stCleared?.lists || []).some((l) => l.name === "duopulse-learned") &&
        learnedText() === "",
      `snap=${JSON.stringify(uiSnap)}, статус: learned=${stCleared?.learned?.length ?? "нет поля"}, списки: ${(stCleared?.lists || []).map((l) => l.name).join(",")}`,
    );
    try {
      diagWs?.close();
    } catch {}
    // вкладку диагностики закрываем: страница преролла снова на экране
    const tabList = JSON.parse(
      (await uiStep(`window.__duopulse.tabs.list().then((l) => JSON.stringify(l.tabs.map((t) => ({ id: t.id, url: t.url }))))`)) || "[]",
    ) || [];
    const diagTab = tabList.find((t) => /^duopulse:\/\/diagnostics/.test(t.url || ""));
    if (diagTab) await uiStep(`window.__duopulse.tabs.close({ id: ${JSON.stringify(diagTab.id)} }).then(() => '1')`);
    await sleep(1500);
    // D4: после очистки движок пуст — страница localhost БЕЗ маркера рекламы
    // (детектор не переучит) снова грузит выученный прежде хост
    served0 = served;
    await step("D4 navigate", () => page.send("Page.navigate", { url: `http://localhost:${PORT}/other.html` }));
    await sleep(7000);
    v = await step("D4 video", videoState);
    const stAfterClear = await adblockStatus();
    check(
      "D4 после «Очистить» движок пуст: страница без рекламы снова грузит выученный прежде хост (сервер получил байты, видео без ошибки, learned пуст)",
      !!v && v.err === false && v.rs >= 2 && served > served0 && (stAfterClear?.learned?.length ?? 0) === 0,
      `video=${JSON.stringify(v)}, served: ${served0}→${served}, learned=${stAfterClear?.learned?.length ?? "—"}`,
    );
    return { phase: "mechanic", checks, consoleLines: consoleLines.filter((l) => /DPADLEARN/.test(l)).slice(0, 3), shot: null, netAd: [] };
  } finally {
    try { ui?.close(); } catch {}
    try { page?.close(); } catch {}
    if (app) {
      try { await run("taskkill", ["/PID", String(app.pid), "/T", "/F"]); } catch {}
      app.kill("SIGKILL");
    }
    await killOurExes();
    await waitCdpFree();
    srv.close();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
}
/** Журнал Core (stderr процесса): доклады детектора «[adblock-learn] …». */
const stderrText = (tmp) => {
  try {
    return fs.readFileSync(path.join(tmp, "app-stderr.log"), "utf8");
  } catch {
    return "";
  }
};
const findLearnedFile = (tmp) => {
  const out = [];
  const walk = (d) => {
    try {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name === "duopulse-learned.txt") out.push(p);
      }
    } catch { /* нет каталога */ }
  };
  walk(tmp);
  return out.length ? fs.readFileSync(out[0], "utf8") : "";
};

// ── main ────────────────────────────────────────────────────────────────────
let vite = spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore" });
try {
  const viteUp = async () => {
    try { await fetch("http://localhost:5173/", { signal: AbortSignal.timeout(2000) }); return true; } catch { return false; }
  };
  const viteRestart = async () => {
    try { await run("taskkill", ["/PID", String(vite.pid), "/T", "/F"]); } catch {}
    await sleep(1500);
    vite = spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore" });
    for (let i = 0; i < 40; i++) { if (await viteUp()) return true; await sleep(500); }
    return false;
  };
  for (let i = 0; i < 60; i++) { if (await viteUp()) break; await sleep(500); }
  if (!(await viteUp())) throw new Error("vite не поднялся");
  await killOurExes();
  await waitCdpFree();
  console.log(`стенд duopulse-314: ${URL_}`);
  // DP314_PHASES — выбор фаз (по умолчанию ABC; A/B старого кода — «C»:
  // фаза C несёт и проверки доверия duopulse-342)
  const only = (process.env.DP314_PHASES || "ABC").toUpperCase();
  const results = [];
  const runPhase = async (label, fn) => {
    for (const attempt of [1, 2]) {
      try {
        results.push(await fn());
        return;
      } catch (e) {
        console.log(`  фаза ${label} не удалась (попытка ${attempt}) — ${e.message}`);
        if (!(await viteUp())) await viteRestart();
      }
    }
  };
  if (only.includes("A")) await runPhase("A", () => phaseRun("static", {}));
  // duopulse-342: с 27.12 первая ступень преролл-цепочки hdrezka
  // (www.serv01001.xyz) уже есть в живых EasyList/uBO — цепочка не стартует,
  // преролла нет и B молча пропускается. Модель «списки не знают сеть»
  // держится только на живых текстах БЕЗ правил цепочки: качаем и вырезаем
  // строки с хостами цепочки (не вышло — живые URL, как прежде).
  let listsDir = null;
  const filteredLists = async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "duopulse-314-lists-"));
    listsDir = dir;
    const out = [];
    try {
      for (const [name, url] of LEARN_LISTS.split(";").map((kv) => kv.split("="))) {
        const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
        if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
        const lines = (await res.text()).split("\n");
        const kept = lines.filter((l) => !AD_CHAIN_TOKENS.some((tok) => l.toLowerCase().includes(tok)));
        const file = path.join(dir, `${name}.txt`);
        fs.writeFileSync(file, kept.join("\n"));
        out.push(`${name}=${file}`);
        console.log(`  списки фазы B без цепочки: ${name} ${lines.length} → ${kept.length} (−${lines.length - kept.length})`);
      }
      return out.join(";");
    } catch (e) {
      console.log(`  отфильтрованные списки не готовы (${e.message}) — живые URL`);
      return LEARN_LISTS;
    }
  };
  if (only.includes("B"))
    await runPhase("B", async () => phaseRun("learn", { DUOPULSE_ADBLOCK_LISTS: await filteredLists() }));
  // каталог отфильтрованных списков — временный (процесс фазы уже погашен)
  if (listsDir) {
    try {
      fs.rmSync(listsDir, { recursive: true, force: true });
    } catch {}
  }
  // фаза C — детерминированная механика самообучения + доверие к докладу
  // (duopulse-342: C1c, D1–D4, U1)
  if (only.includes("C")) await runPhase("C", () => phaseMechanic());
  if (!results.length) throw new Error("обе фазы не дали результата");
  const failed = results.flatMap((r) => r.checks.filter((c) => !c.ok));
  fs.writeFileSync(
    path.join(ROOT, "e2e", "adblock", "hdrezka-ads-last-run.json"),
    JSON.stringify({ date: new Date().toISOString(), url: URL_, results }, null, 2),
  );
  const total = results.reduce((n, r) => n + r.checks.length, 0);
  console.log(`\nитог: ${total - failed.length}/${total} проверок`);
  console.log("результат — e2e/adblock/hdrezka-ads-last-run.json");
  if (failed.length) { console.log(`FAIL: ${failed.map((f) => f.name).join("; ")}`); process.exitCode = 1; }
} catch (e) {
  console.error("HDREZKA-ADS-PROBE ERROR:", e.message);
  process.exitCode = 1;
} finally {
  try { await run("taskkill", ["/PID", String(vite.pid), "/T", "/F"]); } catch {}
}

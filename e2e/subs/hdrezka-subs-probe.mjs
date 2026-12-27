// DuoPulse e2e-стенд: субтитры PlayerJS/CDN-плеера hdrezka-семьи в топ-документе
// (карточка duopulse-276, mentalist-hdrezka.net: «чтоб работала наша система
// показа субтитров — на сайте есть всё необходимое»).
//
// Сайт: плеер — обычный <video> в ТОП-документе (не OOPIF!), дорожки
// субтитров лежат в инлайн-конфиге CDN-плеера строками
//   "subtitle":"[Русский]https://static.voidboost.com/…/x.vtt,[English]…",
//   "subtitle_lns":{"откл.":"","Русский":"ru","English":"en"}
// (эскейпы \uXXXX\/, подписи URL короткоживущие — свежие на каждой загрузке;
// «дубляж»-озвучки идут БЕЗ поля subtitle — дорожки только у озвучки
// «Оригинал (+субтитры)», /238-subtitles/). Фикс duopulse-276: парсер
// parsePlayerjsSubtitles в content/adapters/embed.ts + проводка в
// duopulse-content.ts — список дорожек тем же контрактом, что у кино-фреймов
// (embedAdapterList, путь добычи «playerjs-site»), загрузка .vtt прямым
// fetch из топа (voidboost отдаёт ACAO:* — relay агента фрейма не нужен),
// видео-авто поднимает дефолт-дуо «English + Русский» без облака.
//
// Проверки:
//  1. страница эпизода загрузилась (title «Менталист»);
//  2. топ-бандл детектировал <video> (videoKey);
//  3. список дорожек из конфига: путь «playerjs-site», ≥2 в base, есть en+ru;
//  4. авто-дуо без облака: движок держит ДВЕ строки (en + ru), enabled;
//  5. воспроизведение (muted-playback автовключён в WebView2; обложку
//     «Смотреть» кликаем честным жестом): плашка видна, реплики меняются;
//  5b. duopulse-281: «липкие» реплики — в паузах между репликами (до
//      следующей ≤ 2,5 с) плашка держит строки: плотная выборка 200 мс
//      против таймингов самих .vtt (жалоба «субтитры скачут»);
//  5c. duopulse-281: одиночная строка редка — пара держится ЦЕЛИКОМ
//      (жалоба «проскакивают оригинальные русские между нашими»);
//  5d. нативный слой субтитров плеера (свой DOM) не рисуется при нашем
//      показе: лист-тексты плеера против реплик .vtt текущего момента;
//  5e. duopulse-281: смена пары ОДНА и «в центре окна рассинхрона»:
//      границы EN/RU рядом (300–900 мс), но не равны — seek-пробами вокруг
//      кластера: до центра пара старая, после — новая, смешанной нет;
//  5f. duopulse-305: чужих пар нет — в плотной выборке ни одна показанная
//      пара не «просроченная строка + неперекрывающаяся чужая фраза» (по
//      таймингам самих .vtt; жалоба «всё равно немножко не совпадают»);
//  5g. duopulse-305: рассинхрон границ 1–1,5 с — одна смена в центре
//      (окно сопоставления 1000 → 1500 мс; тот же seek-пробор, что 5e).
//  6. [soft] нативные сабы плеера не рисуются при нашем показе
//     (textTracks <video> пусты/hidden — рендерит наша плашка);
//  6b. duopulse-281: гашение textTracks ПРОДОЛЖАЕТСЯ после старта нашего
//      показа — доработка NativeCaptionsBlanker: дорожка, поднятая ПОВЕРХ
//      нашего показа (addTextTrack + showing), уходит в hidden;
//  7. дубляж-озвучка без subtitle: список не появляется, бандл не врёт.
//
// Запуск:  node e2e/subs/hdrezka-subs-probe.mjs [url]
//   URL по умолчанию — озвучка «Оригинал (+субтитры)», 1 сезон 1 серия;
//   DUOPULSE_E2E_SECS — окно наблюдения реплик (по умолчанию 120 с).
// duopulse-305 (жалоба «субтитры всё равно немножко не совпадают русские с
// английскими»): дорожки сайта делают независимо (EN — SDH-рип, RU —
// фан-перевод): границы одних фраз расходятся на медиану 170–440 мс с
// хвостом до 1,5 с. Движок (content/engine): окно 1000 → 1500 мс, партнёр
// границы — ближайшая граница другой дорожки (монотонное сопоставление),
// просроченная строка не висит рядом с чужой фразой.
// Результат — e2e/subs/hdrezka-subs-last-run.json (gitignore, рантайм);
// скриншоты — %TEMP%/duopulse-276-*.png.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe");
const CDP_PORT = 9242;
const URL_ = process.argv[2] || "https://mentalist-hdrezka.net/238-subtitles/1-season/1-episode";
const SECS = Number(process.env.DUOPULSE_E2E_SECS) || 120;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args, opts) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, opts, (err, stdout) => (err ? reject(err) : resolve(String(stdout)))));

const EXE_WIN = EXE.replace(/\\/g, "\\\\");
/** Убить только экземпляры НАШЕГО exe (Артёмов DuoPulse не трогаем). */
const killOurExes = async () => {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await run("powershell", ["-NoProfile", "-Command",
        `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -eq '${EXE_WIN}' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F`,
      ], { timeout: 30000 });
    } catch { /* уже мертвы — проверим фактом */ }
    let alive;
    try {
      alive = Number(String(await run("powershell", ["-NoProfile", "-Command",
        `@(Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -eq '${EXE_WIN}' }).Count`,
      ], { timeout: 20000 })).trim()) || 0;
    } catch { return; }
    if (alive === 0) return;
    await sleep(1500);
  }
  throw new Error("killOurExes: процессы не умерли за 3 попытки");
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
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
    }
  };
  const open = new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  open.catch(() => {});
  const send = (method, params = {}, timeoutMs = 25000, sessionId) =>
    open.then(() =>
      new Promise((res, rej) => {
        const i = ++id;
        const t = setTimeout(() => { pending.delete(i); rej(new Error(`CDP ${method}: таймаут ${timeoutMs} мс`)); }, timeoutMs);
        pending.set(i, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } });
        ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) }));
      }),
    );
  return { send, close: () => ws.close() };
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

// Состояние субтитров топ-бандла (диагностика __duopulseContent).
const SUBS_STATE = `(() => {
  const c = window.__duopulseContent;
  if (!c) return null;
  const s = c.state();
  const ti = c.tracksInfo && c.tracksInfo();
  return JSON.stringify({
    videoKey: s.videoKey, enabled: s.enabled, canTracks: s.canTracks,
    engine: s.engine, overlayVisible: s.overlayVisible,
    tracksInfo: ti ? { path: ti.path, base: ti.base.map((b) => b.id + ':' + b.lang), translationsCount: ti.translationsCount } : null,
    overlayText: (document.querySelector('[data-duopulse-subtitles]')?.textContent || '').trim().slice(0, 120),
    nativeTracks: [...document.querySelectorAll('video')].flatMap((v) => [...v.textTracks].map((t) => t.label + ':' + t.mode)),
  });
})()`;

/** Честный жест по центру элемента-кандидата (кнопка «Смотреть»/видео). */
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

// ── прогон ──────────────────────────────────────────────────────────────────
async function probeRun() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "duopulse-276-"));
  const app = spawn(EXE, [], {
    stdio: ["ignore", fs.openSync(path.join(tmp, "app-stdio.log"), "a"), "ignore"],
    env: {
      ...process.env,
      APPDATA: tmp,
      DUOPULSE_START_URL: URL_,
      DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
      WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT}`,
      DUOPULSE_CDP_PORT: String(CDP_PORT),
    },
  });
  let page = null;
  const checks = [];
  const check = (name, ok, extra = "") => {
    checks.push({ name, ok, extra });
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
  };
  const shot = async (tag) => {
    try {
      const s = await page.send("Page.captureScreenshot", { format: "png" });
      const p = path.join(os.tmpdir(), `duopulse-276-${tag}-${Date.now()}.png`);
      fs.writeFileSync(p, Buffer.from(s.data, "base64"));
      return p;
    } catch { return null; }
  };
  try {
    const host = new URL(URL_).hostname;
    let siteT = null;
    for (let i = 0; i < 90 && !siteT; i++) {
      const t = await getJson();
      siteT = t.find((x) => x.type === "page" && x.url.includes(host));
      if (!siteT) await sleep(1000);
    }
    if (!siteT) throw new Error("вкладка сайта не поднялась");
    page = connect(siteT.webSocketDebuggerUrl);
    await page.send("Runtime.enable").catch(() => {});
    await page.send("Page.enable").catch(() => {});
    await sleep(9000); // страница + построение плеера

    // (1) страница живая
    const title = await evalIn(page, "document.title");
    check("страница эпизода загрузилась", /менталист/i.test(String(title)), String(title).slice(0, 70));

    // (2)+(3) детект видео и список дорожек конфига (до 30 с — плеер строится)
    let st = null;
    for (let i = 0; i < 30; i++) {
      st = JSON.parse((await evalIn(page, SUBS_STATE)) || "null");
      if (st?.videoKey && st?.tracksInfo) break;
      await sleep(1000);
    }
    check("топ-бандл детектировал <video> плеера (videoKey)", !!st?.videoKey, st ? String(st.videoKey).slice(0, 60) : "состояния нет");
    const base = st?.tracksInfo?.base ?? [];
    check(
      "дорожки конфига PlayerJS: путь «playerjs-site», ≥2, есть en+ru",
      st?.tracksInfo?.path === "playerjs-site" && base.length >= 2 && base.some((b) => b.endsWith(":en")) && base.some((b) => b.endsWith(":ru")),
      st?.tracksInfo ? `path=${st.tracksInfo.path}, ${base.join(", ")}` : "список не пришёл за 30 с",
    );

    // (4) авто-дуо без облака: движок держит обе строки (загрузка .vtt — до 30 с)
    let duo = null;
    for (let i = 0; i < 30; i++) {
      const s = JSON.parse((await evalIn(page, SUBS_STATE)) || "null");
      const tr = s?.engine?.tracks ?? [];
      if (tr.length === 2 && tr.every((t) => (t.cues ?? 0) > 50) && s.enabled) { duo = s; break; }
      await sleep(1000);
    }
    const duoTracks = duo?.engine?.tracks ?? [];
    check(
      "авто-дуо из дорожек плеера: ДВЕ строки (en + ru), cues загружены",
      duoTracks.length === 2 && duoTracks.some((t) => t.lang === "en") && duoTracks.some((t) => t.lang === "ru"),
      duoTracks.map((t) => `${t.id}:${t.lang}(${t.cues})`).join(", ") || "не дождались",
    );

    // (5) воспроизведение: честный клик по «Смотреть», muted-play фолбэк,
    // seek в середину — плашка обязана показать реплики и менять их.
    await clickCenter(page, "button.player-play, .player-cover, #player-cover");
    await sleep(4000);
    await evalIn(page, `(() => {
      const v = document.querySelector('video');
      if (!v) return 'нет видео';
      v.muted = true;           // muted-autoplay в WebView2 разрешён без жеста
      v.play().catch(() => {});
      return 'play';
    })()`);
    await sleep(3000);
    await evalIn(page, `(() => {
      const v = document.querySelector('video');
      if (v && v.duration > 60 && isFinite(v.duration)) v.currentTime = Math.min(300, v.duration / 2);
      return 'seek';
    })()`);
    const overlayTexts = [];
    const t0 = Date.now();
    while (Date.now() - t0 < SECS * 1000) {
      const s = JSON.parse((await evalIn(page, SUBS_STATE)) || "null");
      const text = s?.overlayText || "";
      if (text) overlayTexts.push({ at: Math.round((Date.now() - t0) / 1000), text });
      const vid = await evalIn(page, `(() => {
        const v = document.querySelector('video');
        return v ? JSON.stringify({ t: Math.round(v.currentTime), paused: v.paused }) : null;
      })()`);
      const playing = vid && !JSON.parse(vid).paused;
      if (overlayTexts.length >= 3 && new Set(overlayTexts.map((x) => x.text)).size >= 2) break;
      if (!playing) {
        await clickCenter(page, "#cdnplayer video, .player-wrapper video");
        await evalIn(page, `(() => { const v = document.querySelector('video'); if (v) { v.muted = true; v.play().catch(() => {}); } return '1'; })()`);
      }
      await sleep(3000);
    }
    const distinct = [...new Set(overlayTexts.map((x) => x.text))];
    check(
      "реплики идут по плашке поверх плеера (текст меняется)",
      distinct.length >= 2,
      distinct.length ? `реплик: ${distinct.length}, первая: «${distinct[0].slice(0, 50)}»` : "плашка пуста за окно наблюдения",
    );
    const shotPlate = await shot("plate");

    // ── duopulse-281: липкие фразы, парная синхронизация, нативный слой ──
    // Данные таймингов — сами .vtt дорожек (URL из конфига страницы; voidboost
    // отдаёт ACAO:* — Node fetch). Плотная выборка 200 мс в странице: пары
    // строк движка + лист-тексты плеера против реплик .vtt текущего момента.
    const vttUrlPairs = JSON.parse(
      (await evalIn(page, `(() => {
        const src = [...document.querySelectorAll("script")].map((s) => s.textContent || "").join("\\n");
        const m = src.match(/"subtitle"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"/);
        if (!m) return null;
        let s = m[1];
        try { s = JSON.parse('{"v":"' + m[1] + '"}').v; } catch (e) { /* сырая строка */ }
        const out = [];
        for (const mm of s.matchAll(/\\[([^\\]]*)\\]\\s*(https?:\\/\\/[^\\s,]+)/g)) out.push([mm[1], mm[2]]);
        return JSON.stringify(out);
      })()`)) || "null",
    );
    /** Seek к моменту ms + выдержка: состояние субтитров после пересчёта. */
    const seekTo = async (ms) => {
      await evalIn(
        page,
        `(async () => {
          const v = document.querySelector("video");
          if (!v) return "нет видео";
          await new Promise((res) => {
            const done = () => { v.removeEventListener("seeked", done); res(); };
            v.addEventListener("seeked", done);
            v.currentTime = ${ms / 1000};
            setTimeout(res, 3000);
          });
          v.play().catch(() => {});
          await new Promise((r) => setTimeout(r, 250));
          return "ok";
        })()`,
        15000,
      );
      return JSON.parse((await evalIn(page, SUBS_STATE)) || "null");
    };
    const parseVtt = (text) => {
      const cues = [];
      for (const block of text.replace(/\r/g, "").split(/\n\n+/)) {
        const lines = block.split(/\n/);
        const ti = lines.findIndex((l) => l.includes("-->"));
        if (ti < 0) continue;
        const m = lines[ti].match(/(\d+):(\d{2}):(\d{2})[.,](\d{3})\s*-->\s*(\d+):(\d{2}):(\d{2})[.,](\d{3})/);
        if (!m) continue;
        const start = +m[1] * 3600000 + +m[2] * 60000 + +m[3] * 1000 + +m[4];
        const end = +m[5] * 3600000 + +m[6] * 60000 + +m[7] * 1000 + +m[8];
        // текст — после строки тайминга (до неё: ID блока); теги в строку
        const body = lines
          .slice(ti + 1)
          .join(" ")
          .replace(/<[^>]*>/g, "")
          .replace(/\s+/g, " ")
          .trim();
        if (body) cues.push({ start, end, text: body });
      }
      return cues;
    };
    let vttByLang = null;
    if (Array.isArray(vttUrlPairs) && vttUrlPairs.length >= 2) {
      const byLang = {};
      for (const [label, url] of vttUrlPairs) {
        const lang = /рус/i.test(label) ? "ru" : /engl/i.test(label) ? "en" : null;
        if (!lang || byLang[lang]) continue;
        try {
          const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
          byLang[lang] = parseVtt(await r.text());
        } catch (e) { /* мёртвая подпись URL — возьмём что есть */ }
      }
      if (byLang.ru?.length > 50 && byLang.en?.length > 50) vttByLang = byLang;
    }

    let dense = null;
    if (vttByLang) {
      const denseRaw = await evalIn(
        page,
        `(async () => {
          const vtts = ${JSON.stringify(vttByLang)};
          const norm = (s) => s.replace(/<[^>]*>/g, " ").replace(/\\s+/g, " ").trim();
          const active = (cues, t) => cues.find((c) => t >= c.start && t < c.end) || null;
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const samples = [];
          const t0 = Date.now();
          while (Date.now() - t0 < 40000) {
            const v = document.querySelector("video");
            const c = window.__duopulseContent;
            if (v && !v.paused && c) {
              const t = v.currentTime;
              const rows = (c.state().engine.activeRows || []).map((r) => ({ lang: r.lang || "", text: norm(r.text || "") }));
              const known = [active(vtts.ru, t), active(vtts.en, t)].filter(Boolean).map((x) => norm(x.text));
              let nativeHit = null;
              if (known.length > 0) {
                const plate = document.querySelector("[data-duopulse-subtitles]");
                for (const el of document.querySelectorAll("#cdnplayer *, #player *, .player-wrapper *")) {
                  if (el.childElementCount !== 0 || (plate && plate.contains(el))) continue;
                  const txt = norm(el.textContent || "");
                  if (txt.length < 5 || txt.length > 250) continue;
                  if (known.some((k) => k.slice(0, 25) === txt.slice(0, 25))) {
                    nativeHit = el.tagName + "." + String(el.className).slice(0, 40);
                    break;
                  }
                }
              }
              // duopulse-305: чужая пара — строка своего cue уже лишилась (запас
              // липкости), а соседняя реплика с ней не перекрывается и границами
              // не сопоставлена (дальше 1500 мс)
              const cueOf = (lang, text) => (vtts[lang] || []).find((c) => norm(c.text) === text) || null;
              const a = cueOf("en", (rows.find((r) => r.lang === "en") || {}).text);
              const b = cueOf("ru", (rows.find((r) => r.lang === "ru") || {}).text);
              let alien = false;
              if (a && b) {
                const stale = (x, y) => t * 1000 >= x.end + 150 && !(x.start < y.end && y.start < x.end) && Math.abs(x.start - y.start) > 1500;
                alien = stale(a, b) || stale(b, a);
              }
              samples.push({ t, rows, nativeHit, alien });
            }
            await sleep(200);
          }
          return JSON.stringify({ samples });
        })()`,
        55000,
      );
      const parsed = JSON.parse(denseRaw || '{"samples":[]}');
      let shown = 0;
      let single = 0;
      let nativeHits = 0;
      let alienHits = 0;
      for (const s of parsed.samples) {
        if (s.nativeHit) nativeHits++;
        if (s.alien) alienHits++;
        if (s.rows.length > 0) {
          shown++;
          if (s.rows.length === 1) single++;
        }
      }
      dense = { samples: parsed.samples.length, shown, single, nativeHits, alienHits };
    }
    // (5b) duopulse-281: липкость — детерминированные seek-пробы по .vtt:
    // пауза 300–2000 мс — плашка ДЕРЖИТ прежние строки обеих дорожек;
    // тишина > 3,5 с — плашки нет (держание ограничено +2,5 с).
    const stickyProbe = { holds: 0, holdsOk: 0, silenceOk: null, holdTexts: [] };
    if (vttByLang) {
      const all = [...vttByLang.en, ...vttByLang.ru].sort((a, b) => a.start - b.start);
      const vNowMs =
        JSON.parse((await evalIn(page, `(() => { const v = document.querySelector("video"); return v ? v.currentTime * 1000 : 0; })()`)) || "0") || 0;
      const norm = (s) => s.replace(/\s+/g, " ").trim();
      const lastCueBefore = (cues, ms) => [...cues].reverse().find((c) => c.start <= ms) ?? null;
      const holdWindows = [];
      const silenceWindows = [];
      for (let i = 0; i + 1 < all.length && (holdWindows.length < 4 || silenceWindows.length < 1); i++) {
        const gap = all[i + 1].start - all[i].end;
        if (all[i + 1].start < vNowMs + 5000) continue;
        // duopulse-305: пара в паузе держится, когда реплики дорожек перекрываются;
        // пауза ≥ 1,5 с — до центра следующей группы границ остаётся запас
        const pe = lastCueBefore(vttByLang.en, all[i].end);
        const pr = lastCueBefore(vttByLang.ru, all[i].end);
        const pairOverlaps = !!pe && !!pr && pe.start < pr.end && pr.start < pe.end;
        if (gap >= 1500 && gap < 3500 && holdWindows.length < 6 && pairOverlaps) holdWindows.push(all[i]);
        if (gap >= 3500 && silenceWindows.length < 1) silenceWindows.push(all[i]);
      }
      for (const w of holdWindows) {
        const next = all.find((c) => c.start > w.end);
        const wantEn = lastCueBefore(vttByLang.en, w.end);
        const wantRu = lastCueBefore(vttByLang.ru, w.end);
        // duopulse-305: момент пробы — обе реплики закончились, липкий запас ещё
        // в силе (≥ 250 мс до его конца) и до центра следующей группы ≥ 900 мс
        const lo = Math.max(wantEn.end, wantRu.end) + 150;
        const hi = Math.min(Math.min(wantEn.end, wantRu.end) + 2250, next.start - 900);
        if (!wantEn || !wantRu || hi - lo < 150) continue;
        const t = Math.min(hi, lo + 600);
        const st = await seekTo(t);
        const rows = Object.fromEntries((st?.engine?.activeRows ?? []).map((r) => [r.lang || "?", norm(r.text || "")]));
        stickyProbe.holds++;
        if (wantEn && wantRu && rows.en === norm(wantEn.text) && rows.ru === norm(wantRu.text)) {
          stickyProbe.holdsOk++;
          stickyProbe.holdTexts.push(`${rows.en.slice(0, 30)} / ${rows.ru.slice(0, 30)}`);
        }
      }
      if (silenceWindows.length > 0) {
        const w = silenceWindows[0];
        const st = await seekTo(w.end + 3000);
        stickyProbe.silenceOk = (st?.engine?.activeRows ?? []).length === 0;
      }
    }
    check(
      "duopulse-281: липкие реплики — пауза до следующей фразы не проваливает плашку, тишина её уводит",
      stickyProbe.holds >= 3 && stickyProbe.holdsOk === stickyProbe.holds && stickyProbe.silenceOk === true,
      stickyProbe.holds
        ? `держание ${stickyProbe.holdsOk}/${stickyProbe.holds} проб в паузах${stickyProbe.holdTexts[0] ? `, первая: «${stickyProbe.holdTexts[0]}»` : ""}, тишина: ${stickyProbe.silenceOk}`
        : "нет .vtt для проб",
    );
    check(
      "duopulse-281: пара держится целиком — одиночная строка редка",
      !!dense && dense.shown > 0 && dense.single / dense.shown <= 0.2,
      dense ? `одиночных ${dense.single} из ${dense.shown} показанных выборок` : "нет данных",
    );
    check(
      "duopulse-305: чужих пар нет — просроченная строка не висит рядом с чужой фразой",
      !!dense && dense.alienHits === 0,
      dense
        ? dense.alienHits
          ? `${dense.alienHits} из ${dense.samples} выборок — старая строка рядом с неперекрывающейся чужой`
          : `пар в выборке ${dense.shown}, чужих 0`
        : "нет данных",
    );
    check(
      "нативный слой субтитров плеера не рисуется при нашем показе",
      !!dense && dense.nativeHits === 0,
      dense ? (dense.nativeHits ? `${dense.nativeHits} совпадений с репликами .vtt вне плашки` : "лист-тексты плеера чисты") : "нет данных",
    );

    // (5e) смена пары «в центре»: ищем окно рассинхрона границ EN/RU
    // 300–900 мс без чужих границ рядом — seek-пробами сверяем пары строк.
    let pairProbe = null;
    const centerProbes = [
      [300, 900, "duopulse-281: смена пары ОДНА, в центре окна рассинхрона (смешанной пары нет)"],
      [1000, 1500, "duopulse-305: рассинхрон границ 1–1,5 с — одна смена в центре (окно 1000 → 1500 мс)"],
    ];
    if (vttByLang) {
      // (5e)/(5g) окно рассинхрона границ EN/RU заданного диапазона без чужих
      // границ рядом (пара изолирована — границы взаимно ближайшие); старая пара —
      // перекрывающиеся реплики, чьего запаса держания хватает до центра.
      const findJitterPair = (minJitter, maxJitter) => {
        for (let i = 1; i < vttByLang.en.length; i++) {
          const b1 = vttByLang.en[i].start;
          if (!vttByLang.en[i].text) continue;
          for (const rc of vttByLang.ru) {
            const jitter = Math.abs(b1 - rc.start);
            if (jitter < minJitter || jitter > maxJitter || !rc.text) continue;
            const bMin = Math.min(b1, rc.start);
            const bMax = Math.max(b1, rc.start);
            const center = (b1 + rc.start) / 2;
            const all = [...vttByLang.en, ...vttByLang.ru];
            if (all.some((c) => c.start > bMin - 400 && c.start < bMax + 400 && c.start !== b1 && c.start !== rc.start)) continue;
            const prevEn = [...vttByLang.en].reverse().find((c) => c.start < bMin - 400);
            const prevRu = [...vttByLang.ru].reverse().find((c) => c.start < bMin - 400);
            if (!prevEn || !prevRu) continue;
            if (!(prevEn.start < prevRu.end && prevRu.start < prevEn.end)) continue;
            if (prevEn.end + 2500 < center + 200 || prevRu.end + 2500 < center + 200) continue;
            return { b1, b2: rc.start, center, bMin, bMax, jitter };
          }
        }
        return null;
      };
      const rowsByLang = (st) =>
        Object.fromEntries(
          (st?.engine?.activeRows ?? []).map((r) => [r.lang || "?", (r.text || "").replace(/\s+/g, " ").trim().slice(0, 60)]),
        );
      for (const [minJ, maxJ, title] of centerProbes) {
        const jp = findJitterPair(minJ, maxJ);
        if (!jp) {
          check(title, false, `окно рассинхрона ${minJ}–${maxJ} мс в .vtt не найдено`);
          continue;
        }
        const before = rowsByLang(await seekTo(jp.bMin - 300));
        const holdOld = rowsByLang(await seekTo(jp.center - 200));
        const after = rowsByLang(await seekTo(jp.center + 200));
        const holdNew = rowsByLang(await seekTo(jp.bMax + 300));
        pairProbe = { jitterMs: Math.round(jp.jitter), before, holdOld, after, holdNew };
        check(
          title,
          Object.keys(before).length === 2 &&
            JSON.stringify(before) === JSON.stringify(holdOld) &&
            JSON.stringify(after) === JSON.stringify(holdNew) &&
            JSON.stringify(before) !== JSON.stringify(after),
          `окно ${Math.round(jp.jitter)} мс: до центра «${before.en || "?"} / ${before.ru || "?"}» → после «${after.en || "?"} / ${after.ru || "?"}»`,
        );
        await shot(minJ >= 1000 ? "pair-center-305" : "pair-center");
      }
    } else {
      for (const [, , title] of centerProbes) check(title, false, "нет .vtt дорожек для пробы");
    }

    // (6) [soft] нативные сабы плеера не дублируют наши: PlayerJS держит
    // дорожки <track>-элементами, но пользователь их не включал — textTracks
    // пусты; наша плашка — единственный рендер (мягкий чек: даже если
    // плеер что-то поднял, режим hidden — рендерит только наша).
    const native = JSON.parse((await evalIn(page, `(() => {
      const v = document.querySelector('video');
      return JSON.stringify(v ? [...v.textTracks].map((t) => t.label + ':' + t.mode) : []);
    })()`)) || "[]");
    check(
      "нативный показ плеера не дублирует плашку (showing нет)",
      !native.some((x) => x.endsWith(":showing")),
      native.length ? native.join(", ") : "textTracks пусты (дорожки не включали)",
    );

    // (6b) duopulse-281: гашение продолжается ПОСЛЕ старта нашего показа —
    // textTracks не стреляют событием о смене mode (только add/remove),
    // потому NativeCaptionsBlanker переопрашивает дорожки на КАЖДОЙ смене
    // строк плашки (onRowsChange). Поднимаем showing-дорожку поверх дуо и
    // ждём смены фраз: режим обязан уйти в hidden.
    const raised = await evalIn(
      page,
      `(() => {
        const v = document.querySelector("video");
        if (!v || !v.addTextTrack) return "нет addTextTrack";
        const t = v.addTextTrack("captions", "Тест duopulse-281", "ru");
        t.mode = "showing";
        window.__dp281Track = t;
        return "raised";
      })()`,
      15000,
    );
    let reblankMode = raised === "raised" ? "no-change" : raised;
    if (raised === "raised") {
      const rowsBefore = JSON.stringify(JSON.parse((await evalIn(page, SUBS_STATE)) || "null")?.engine?.activeRows ?? []);
      for (let i = 0; i < 40; i++) {
        await sleep(1000);
        await evalIn(page, `(() => { const v = document.querySelector("video"); if (v && v.paused) v.play().catch(() => {}); return 1; })()`);
        const st = JSON.parse((await evalIn(page, SUBS_STATE)) || "null");
        const rowsNow = JSON.stringify(st?.engine?.activeRows ?? []);
        if (rowsNow !== rowsBefore && rowsNow !== "[]") {
          reblankMode = await evalIn(page, `(() => (window.__dp281Track ? window.__dp281Track.mode : "gone"))()`);
          break;
        }
      }
      await evalIn(page, `(() => { if (window.__dp281Track) window.__dp281Track.mode = "disabled"; return 1; })()`);
    }
    check(
      "duopulse-281: гашение textTracks продолжается после старта показа (showing → hidden)",
      reblankMode === "hidden",
      `поднятая при нашем показе дорожка после смены фраз: ${reblankMode}`,
    );

    // (7) дубляж-озвучка без subtitle: страница «Дубляж русский» не должна
    // обещать дорожек — конфиг без поля subtitle, список не появляется.
    const dubUrl = await evalIn(page, `(() => {
      const a = [...document.querySelectorAll('a.voiceover-item, .voiceover-wrapper a')]
        .find((x) => /дубляж/i.test(x.textContent || ''));
      return a ? new URL(a.getAttribute('href'), location.href).href : null;
    })()`);
    if (dubUrl) {
      await evalIn(page, `location.href = ${JSON.stringify(dubUrl)}; 'nav'`);
      await sleep(9000);
      let dubSt = null;
      for (let i = 0; i < 25; i++) {
        dubSt = JSON.parse((await evalIn(page, SUBS_STATE)) || "null");
        if (dubSt?.videoKey && dubSt?.tracksInfo !== null) break;
        if (dubSt?.videoKey && !dubSt?.canTracks && dubSt?.tracksInfo === null) break;
        await sleep(1000);
      }
      check(
        "дубляж без субтитров: список дорожек не появляется (canTracks=false)",
        !!dubSt?.videoKey && !dubSt?.canTracks && dubSt?.tracksInfo === null,
        dubSt ? `canTracks=${dubSt.canTracks}, tracksInfo=${dubSt.tracksInfo ? dubSt.tracksInfo.path : "null"}` : "не дождались видео",
      );
      await shot("dublyazh");
    } else {
      check("дубляж без субтитров: список дорожек не появляется (canTracks=false)", false, "ссылка дубляжа не найдена на странице");
    }

    return { checks, url: URL_, duoTracks, overlayTexts: overlayTexts.slice(0, 10), shotPlate, dense, stickyProbe, pairProbe };
  } finally {
    page?.close();
    try { await run("taskkill", ["/PID", String(app.pid), "/T", "/F"]); } catch {}
    app.kill("SIGKILL");
    await killOurExes();
    await waitCdpFree();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
}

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
  console.log(`стенд duopulse-276 (субтитры PlayerJS hdrezka): ${URL_}`);
  let result = null;
  for (let attempt = 1; attempt <= 3 && !result; attempt++) {
    console.log(`попытка ${attempt}`);
    try { result = await probeRun(); }
    catch (e) { console.log(`  прогон не удался — ${e.message}`); }
    if (!result && !(await viteUp())) { console.log("  vite не отвечает — перезапускаю"); await viteRestart(); }
  }
  if (!result) throw new Error("все попытки исчерпаны");
  const failed = result.checks.filter((c) => !c.ok);
  fs.writeFileSync(
    path.join(ROOT, "e2e", "subs", "hdrezka-subs-last-run.json"),
    JSON.stringify({ date: new Date().toISOString(), ...result }, null, 2),
  );
  console.log(`\nитог: ${result.checks.length - failed.length}/${result.checks.length} проверок`);
  console.log("результат — e2e/subs/hdrezka-subs-last-run.json");
  if (failed.length) { console.log(`FAIL: ${failed.map((f) => f.name).join("; ")}`); process.exitCode = 1; }
} catch (e) {
  console.error("HDREZKA-SUBS-PROBE ERROR:", e.message);
  process.exitCode = 1;
} finally {
  try { await run("taskkill", ["/PID", String(vite.pid), "/T", "/F"]); } catch {}
}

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
//  6. [soft] нативные сабы плеера не рисуются при нашем показе
//     (textTracks <video> пусты/hidden — рендерит наша плашка);
//  7. дубляж-озвучка без subtitle: список не появляется, бандл не врёт.
//
// Запуск:  node e2e/subs/hdrezka-subs-probe.mjs [url]
//   URL по умолчанию — озвучка «Оригинал (+субтитры)», 1 сезон 1 серия;
//   DUOPULSE_E2E_SECS — окно наблюдения реплик (по умолчанию 120 с).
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

    return { checks, url: URL_, duoTracks, overlayTexts: overlayTexts.slice(0, 10), shotPlate };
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

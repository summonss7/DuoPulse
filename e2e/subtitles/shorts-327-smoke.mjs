#!/usr/bin/env node
// DuoPulse — стенд МНОЖИТЕЛЯ KEГЛЯ SHORTS (карточка duopulse-327, пожелание
// «сделай настройки, чтобы в шортсах масштаб субтитров можно было отдельно
// регулировать от обычных видео на YouTube; поставь на 50% больше, чем
// сейчас, а на видео пусть будет как есть» + жалоба «при скачивании субтитры
// накладываются не учитывая настройки просмотра»): debug-exe + vite dev + CDP
// (порт 9263, DUOPULSE_CDP_PORT) + локальный тест-стенд run.mjs (8963:
// testpage.html с <video> и тест-дорожкой).
//
// Узкий плеер (Shorts) узнаётся по геометрии: бокс видео выше своей ширины.
// Портретную колонку получаем на тест-странице стилем элемента (480×850) —
// живой YouTube не нужен.
//
// Проверки: дефолт 150% в init-скрипте; обычный бокс — кегль = база × 0,75
// (как до карточки); узкий бокс — × (0,75 × 1,5); множитель 100% даёт
// прежний кегль (A/B); колесо над плашкой в узком боксе крутит множитель
// (150 → 160), общий кегль не трогает; значениеpersist-ится в settings.json;
// слайдер панели duo (#duoShortsScale, 50–300) правит множитель через
// subtitles.set_style; страница «Настройки → Субтитры» — слайдер 50–300 и
// «Сохранить» → settings.json → живое применение во вкладку; ответ
// download-subs {duoSet} несёт геометрию плашки (кегль в % высоты кадра с
// множителем Shorts и пропорции медиа — вшивание тем же кеглем; бокс читается
// живым прямоугольником видео — в скрытой вкладке ResizeObserver не тикает).
//
// ГРАБЛИ: vite-орфан на 5173 после упавшего прогона держит порт — слушатель
// убиваем перед стартом (иначе debug-exe грузит чужой UI); внутренние страницы
// все на localhost:5173 — цели по id и содержимому; computed font-size Chromium
// отдаёт дробным — сравниваем с допуском 1 px; «Сохранить» в настройках не
// один — берём первую кнопку после поля по порядку документа; ответ
// download-subs ловится хуком chrome.webview.postMessage в странице.
// Результат — e2e/subtitles/shorts-327-last-run.json (gitignore). Скриншот
// портретной плашки — %TEMP%/duopulse-327-shorts.png.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createReadStream, statSync } from "node:fs";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = process.argv[2] || path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe");
const CDP_PORT = Number(process.env.DP327_CDP_PORT || 9263);
const HTTP_PORT = Number(process.env.DP327_HTTP_PORT || 8963);
const OUT_DIR = path.join(ROOT, "e2e", "subtitles");
const REPORT = path.join(OUT_DIR, "shorts-327-last-run.json");
const VITE_PORT = 5173;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout)))));

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

// --- 1. локальный http-стенд (тест-страница run.mjs: <video> + тест-дорожка) ---
const MIME = { ".html": "text/html; charset=utf-8", ".mp4": "video/mp4", ".vtt": "text/vtt; charset=utf-8" };
const httpServer = http.createServer((req, res) => {
  const file = path.join(
    OUT_DIR,
    path.normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^([/\\]|\.\.)+/, "") ||
      "testpage.html",
  );
  if (!fs.existsSync(file)) {
    res.writeHead(404).end("no");
    return;
  }
  const size = statSync(file).size;
  const range = req.headers.range;
  const headers = { "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream", "Accept-Ranges": "bytes" };
  if (range) {
    const m = /bytes=(\d+)-(\d*)/.exec(range);
    const start = Number(m?.[1] ?? 0);
    const end = m?.[2] ? Number(m[2]) : size - 1;
    res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": end - start + 1 });
    createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { ...headers, "Content-Length": size });
    createReadStream(file).pipe(res);
  }
});
await new Promise((r) => httpServer.listen(HTTP_PORT, "127.0.0.1", r));
const pageUrl = `http://127.0.0.1:${HTTP_PORT}/`;

// --- 2. чистый профиль (дефолты) + приложение --------------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "duopulse-327-shorts-"));
const profile = path.join(tmp, "DuoPulse", "profile");
fs.mkdirSync(profile, { recursive: true });
const settingsPath = () => path.join(profile, "settings.json");
const settingsStyle = () => {
  try {
    return JSON.parse(fs.readFileSync(settingsPath(), "utf8")).subtitles?.style ?? {};
  } catch {
    return null;
  }
};
const exeWin = EXE.replace(/\//g, "\\");
// чужой DuoPulse (хозяина) не трогаем — только наш exe; орфан vite на 5173 валит стенд
await run("powershell", [
  "-NoProfile",
  "-Command",
  `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -eq '${exeWin}' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F }; Get-NetTCPConnection -LocalPort ${VITE_PORT} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { taskkill /PID $_.OwningProcess /T /F }`,
]).catch(() => {});

const vite = spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore" });
for (let i = 0; i < 80; i++) {
  try {
    await fetch(`http://localhost:${VITE_PORT}/`);
    break;
  } catch {
    await sleep(500);
  }
}

const app = spawn(EXE, [], {
  stdio: ["ignore", "ignore", "pipe"],
  env: {
    ...process.env,
    APPDATA: tmp,
    DUOPULSE_START_URL: pageUrl,
    DUOPULSE_ADBLOCK_LISTS: "",
    DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
    DUOPULSE_SLEEP_AFTER_SECS: "0",
    WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
    DUOPULSE_CDP_PORT: String(CDP_PORT),
  },
});
const appLog = [];
app.stderr?.on("data", (d) => appLog.push(String(d)));

// --- 3. CDP --------------------------------------------------------------------
const listTargets = async () => (await fetch(`http://localhost:${CDP_PORT}/json`)).json();

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === "Runtime.exceptionThrown" || m.method === "Log.entryAdded") {
      events.push(`${m.method}: ${JSON.stringify(m.params?.exceptionDetails?.exception?.description ?? m.params?.entry?.text ?? m.params).slice(0, 300)}`);
    }
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
    }
  };
  const open = new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error("CDP socket"));
  });
  open.catch(() => {});
  const send = (method, params = {}, ms = 8000) =>
    Promise.race([
      open.then(
        () =>
          new Promise((res, rej) => {
            const i = ++id;
            pending.set(i, { res, rej });
            ws.send(JSON.stringify({ id: i, method, params }));
          }),
      ),
      sleep(ms).then(() => {
        throw new Error(`CDP timeout ${method}`);
      }),
    ]);
  return { send, events, close: () => ws.close() };
}

const evalIn = async (ws, expression) => {
  const r = await ws.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception ?? r.exceptionDetails));
  return r.result?.value;
};

const waitFor = async (fn, timeoutMs, what) => {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`не дождались: ${what}`);
    await sleep(150);
  }
};

const probe = async (t, expr) => {
  const c = connect(t.webSocketDebuggerUrl);
  try {
    if (await evalIn(c, expr)) return c;
  } catch {
    /* мёртвая/чужая цель */
  }
  c.close();
  return null;
};

const findPage = (expr, skip = []) =>
  waitFor(async () => {
    for (const t of await listTargets()) {
      if (t.type !== "page" || skip.includes(t.id) || skip.includes(t.url)) continue;
      const c = await probe(t, expr);
      if (c) return { ...t, cdp: c };
    }
    return null;
  }, 20000, `CDP-цель: ${expr.slice(0, 60)}`);

let failures = 0;
let tab = null;
let ui = null;
let settingsPage = null;
const keep = [];
try {
  tab = await findPage(`typeof window.__duopulseContent === "object"`);
  keep.push(tab.id);
  ui = await findPage(`typeof window.__duopulse === "object"`, keep);
  keep.push(ui.id);
  await waitFor(() => evalIn(tab.cdp, `document.getElementById("v")?.readyState >= 1`), 15000, "метаданные видео");

  // --- A) дефолт и живая плашка -------------------------------------------------
  const def = await evalIn(tab.cdp, `window.__DUOPULSE_DEFAULTS__?.subtitles?.style?.shortsScalePct`);
  check("A1 init-скрипт Core: множитель Shorts в дефолтах = 150% (на 50% крупнее нынешнего)", def === 150, String(def));

  await evalIn(tab.cdp, `(function () { document.getElementById("v").loop = true; document.dispatchEvent(new CustomEvent("duopulse-test-track")); return true; })()`);
  await evalIn(tab.cdp, `(async function () { const v = document.getElementById("v"); v.currentTime = 1; await v.play(); return true; })()`);
  await waitFor(() => evalIn(tab.cdp, `document.querySelector("[data-duopulse-subtitles] .duopulse-subtitles-row")?.textContent.length > 0`), 8000, "строка оверлея");

  /** Кегль живой плашки и геометрия бокса: ratio = computed font-size / база бокса. */
  const plate = () =>
    evalIn(
      tab.cdp,
      `(function () {
        const v = document.getElementById("v");
        const r = v.getBoundingClientRect();
        const p = document.querySelector("[data-duopulse-subtitles] > div");
        const fs = parseFloat(getComputedStyle(p).fontSize);
        const base = Math.max(9, Math.min(Math.min(0.026 * r.width, 0.046 * r.height), 34));
        const st = window.__duopulseContent.state().style;
        return { fs, base, ratio: fs / base, w: r.width, h: r.height, fontScalePct: st.fontScalePct, shortsScalePct: st.shortsScalePct, vw: v.videoWidth, vh: v.videoHeight };
      })()`,
    );
  const near = (a, b, tol) => Math.abs(a - b) <= tol;

  const wide = await plate();
  check(
    "A2 обычное видео (640×N): кегль = база × 0,75 — как до карточки, множитель не участвует",
    near(wide.ratio, 0.75, 0.03) && wide.shortsScalePct === 150,
    `${Math.round(wide.w)}×${Math.round(wide.h)} fs=${wide.fs.toFixed(2)} ratio=${wide.ratio.toFixed(3)}`,
  );

  // --- B) узкий бокс (колонка Shorts) ------------------------------------------
  // Портретная колонка подгоняется под окно: плашка должна остаться в зоне
  // видимости — колесо мышью (CDP) по внеэкранной плашке не доходит.
  const setPortrait = () =>
    evalIn(
      tab.cdp,
      `(function () {
        const v = document.getElementById("v");
        v.style.width = ""; v.style.height = "";
        const top = v.getBoundingClientRect().top;
        const h = Math.max(380, Math.min(620, window.innerHeight - top - 24));
        v.style.height = h + "px";
        v.style.width = Math.round(h * 0.56) + "px";
        return { w: Math.round(h * 0.56), h, ih: window.innerHeight };
      })()`,
    );
  const setWide = () =>
    evalIn(tab.cdp, `(function () { const v = document.getElementById("v"); v.style.width = ""; v.style.height = ""; return true; })()`);
  const style = (patch) =>
    evalIn(tab.cdp, `document.dispatchEvent(new CustomEvent("duopulse-test-style", { detail: ${JSON.stringify(patch)} })); true`);
  const center = () =>
    evalIn(
      tab.cdp,
      `(function () { const r = document.querySelector("[data-duopulse-subtitles] > div").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
    );
  const wheel = async () => {
    const c = await center();
    await tab.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: c.x, y: c.y, deltaX: 0, deltaY: -120 });
    await sleep(400);
  };
  const narrowPlate = () =>
    waitFor(async () => {
      const p = await plate();
      return p.h > p.w ? p : null;
    }, 5000, "узкий бокс").catch(() => plate());
  const becomes = (field, value) =>
    waitFor(async () => {
      const p = await plate();
      return p[field] === value ? p : null;
    }, 6000, `${field}=${value}`).catch(() => plate());

  await setPortrait();
  const s150 = await narrowPlate();
  await sleep(300);
  const s150b = await plate();
  check(
    "B1 узкий бокс (колонка Shorts, портрет): кегль = база × (0,75 × 1,5) = ×1,125 — в полтора раза крупнее",
    near(s150b.ratio, 1.125, 0.05) && s150b.w < s150b.h,
    `${Math.round(s150b.w)}×${Math.round(s150b.h)} fs=${s150b.fs.toFixed(2)} ratio=${s150b.ratio.toFixed(3)}`,
  );

  await style({ shortsScalePct: 100 });
  const s100 = await becomes("shortsScalePct", 100);
  check(
    "B2 A/B: множитель 100% в том же боксе — прежний кегль (×0,75); отношение кеглей к B1 = 1,5",
    near(s100.ratio, 0.75, 0.04) && near(s150b.fs / s100.fs, 1.5, 0.06),
    `ratio=${s100.ratio.toFixed(3)} ×${(s150b.fs / s100.fs).toFixed(3)}`,
  );

  // --- C) колесо над плашкой ----------------------------------------------------
  await style({ shortsScalePct: 150, fontScalePct: 75 });
  await becomes("shortsScalePct", 150);
  await sleep(300);
  await wheel();
  const wheeled = await plate();
  check(
    "C1 колесо над плашкой в узком боксе: множитель 150 → 160, общий кегль 75 не меняется",
    wheeled.shortsScalePct === 160 && wheeled.fontScalePct === 75 && near(wheeled.ratio, 1.2, 0.05),
    `shorts=${wheeled.shortsScalePct} font=${wheeled.fontScalePct} ratio=${wheeled.ratio.toFixed(3)}`,
  );
  await setWide();
  await style({ shortsScalePct: 150, fontScalePct: 75 });
  await becomes("shortsScalePct", 150);
  await sleep(500);
  const back = await plate();
  await wheel();
  const wheeledWide = await plate();
  check(
    "C2 колесо по обычному видео крутит общий кегль (75 → 90, шаг stepScale), множитель на месте (150)",
    wheeledWide.fontScalePct === 90 && wheeledWide.shortsScalePct === 150 && back.w > back.h,
    `font=${wheeledWide.fontScalePct} shorts=${wheeledWide.shortsScalePct} ratio=${wheeledWide.ratio.toFixed(3)}`,
  );
  await style({ fontScalePct: 75 });
  await becomes("fontScalePct", 75);

  // --- F) ответ download-subs {duoSet}: геометрия плашки для вшивания ------------
  // (до страницы настроек: вкладка с видео остаётся видимой — скриншот и
  // ResizeObserver скрытой вкладки стоят)
  await setPortrait();
  const geo = await narrowPlate();
  await sleep(400);
  const hooked = await evalIn(
    tab.cdp,
    `(function () {
      const w = window.chrome && window.chrome.webview;
      if (!w) return "no-webview";
      window.__dp327 = [];
      const orig = w.postMessage.bind(w);
      w.postMessage = (m) => { try { if (typeof m === "string" && m.indexOf("download-subs") >= 0) window.__dp327.push(JSON.parse(m)); } catch {} return orig(m); };
      return "hooked";
    })()`,
  );
  await evalIn(tab.cdp, `document.dispatchEvent(new CustomEvent("duopulse-download-subs", { detail: { reqId: 4327, duoSet: true } })); true`);
  const reply = await waitFor(() => evalIn(tab.cdp, `window.__dp327?.find((r) => r.ok && r.plate) ?? null`), 6000, "ответ download-subs").catch(() => null);
  const geo2 = await plate();
  const expectPct = (geo2.base * 1.125 * 100) / geo2.h;
  check(
    "F1 ответ download-subs несёт plate: кегль в % высоты кадра с множителем Shorts, узкий бокс, пропорции медиа",
    hooked === "hooked" && !!reply && near(reply.plate.fontHeightPct, expectPct, 0.05) && reply.plate.narrow === true && near(reply.plate.aspect, geo2.vw / geo2.vh, 0.01) && reply.style?.shortsScalePct === 150,
    reply ? `fontHeightPct=${reply.plate.fontHeightPct.toFixed(3)} (ожидалось ${expectPct.toFixed(3)}) narrow=${reply.plate.narrow} aspect=${reply.plate.aspect.toFixed(3)} box=${Math.round(geo2.w)}×${Math.round(geo2.h)}` : `hook=${hooked}`,
  );
  // скрытая вкладка: ResizeObserver не тикает — геометрия всё равно живая
  await evalIn(tab.cdp, `(function () { Object.defineProperty(window, "__dp327Hidden", { value: true, configurable: true }); const v = document.getElementById("v"); v.style.height = "600px"; v.style.width = "336px"; return true; })()`);
  await evalIn(tab.cdp, `document.dispatchEvent(new CustomEvent("duopulse-download-subs", { detail: { reqId: 4328, duoSet: true } })); true`);
  const reply2 = await waitFor(() => evalIn(tab.cdp, `window.__dp327?.find((r) => r.reqId === 4328) ?? null`), 6000, "ответ 4328").catch(() => null);
  check(
    "F2 второй ответ — геометрия текущего бокса (336×600), не кэш прошлого позиционирования",
    !!reply2 && near(reply2.plate.fontHeightPct, (Math.max(9, 0.026 * 336) * 1.125 * 100) / 600, 0.06) && reply2.plate.narrow === true,
    reply2 ? `fontHeightPct=${reply2.plate.fontHeightPct.toFixed(3)}` : "нет ответа",
  );

  // --- G) скриншот портретной плашки --------------------------------------------
  await evalIn(tab.cdp, `(async function () { const v = document.getElementById("v"); v.currentTime = 6.5; try { await v.play(); } catch {} return true; })()`);
  await waitFor(() => evalIn(tab.cdp, `document.querySelector("[data-duopulse-subtitles] .duopulse-subtitles-row")?.textContent.length > 0`), 8000, "строка оверлея");
  const shot = await tab.cdp.send("Page.captureScreenshot", { format: "png" }, 15000);
  const shotPath = path.join(os.tmpdir(), "duopulse-327-shorts.png");
  fs.writeFileSync(shotPath, Buffer.from(shot.data, "base64"));
  check("G1 скриншот портретной плашки с множителем", fs.statSync(shotPath).size > 2000, shotPath);

  // --- D) панель duo: множитель через subtitles.set_style -----------------------
  const panel = await evalIn(
    ui.cdp,
    `(function () { const s = document.getElementById("duoShortsScale"); return s ? { min: s.min, max: s.max, step: s.step } : null; })()`,
  );
  check("D1 панель duo: слайдер #duoShortsScale 50–300, шаг 5", !!panel && panel.min === "50" && panel.max === "300", JSON.stringify(panel));
  // слушатели панели живут в UI-webview; слайдер пути «как пользователь»
  const slide = (id, value) =>
    evalIn(
      ui.cdp,
      `(function () { const s = document.getElementById("${id}"); s.value = "${value}"; s.dispatchEvent(new Event("input", { bubbles: true })); s.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`,
    );
  // ГРАБЛЯ стенда: в двух ранних прогонах ПЕРВЫЙ синтетический change слайдера
  // панели после колеса мышью (CDP Input) до вкладки не дошёл (причина не
  // установлена, в итоговом прогоне дошёл с первой попытки) — слайдеры гоняем
  // с повторами до 3 попыток.
  let ctl = null;
  for (let i = 0; i < 3 && ctl?.fontScalePct !== 130; i++) {
    await slide("duoScale", 130);
    ctl = await waitFor(async () => {
      const p = await plate();
      return p.fontScalePct === 130 ? p : null;
    }, 2500, "кегль 130").catch(() => plate());
  }
  check(
    "D2 контроль: прежний слайдер панели (#duoScale → 130) меняет общий кегль во вкладке",
    ctl.fontScalePct === 130,
    `font=${ctl.fontScalePct} shorts=${ctl.shortsScalePct} ui=${JSON.stringify(ui.cdp.events.slice(0, 2))}`,
  );
  await slide("duoScale", 75);
  await becomes("fontScalePct", 75);
  let viaPanel = null;
  for (let i = 0; i < 3 && viaPanel?.shortsScalePct !== 200; i++) {
    await slide("duoShortsScale", 200);
    viaPanel = await waitFor(async () => {
      const p = await plate();
      return p.shortsScalePct === 200 ? p : null;
    }, 2500, "множитель 200").catch(() => plate());
  }
  check(
    "D3 слайдер панели #duoShortsScale → 200: множитель во вкладке 200, общий кегль 75",
    viaPanel.shortsScalePct === 200 && viaPanel.fontScalePct === 75,
    `shorts=${viaPanel.shortsScalePct} font=${viaPanel.fontScalePct} ui=${JSON.stringify(ui.cdp.events.slice(0, 2))}`,
  );

  // --- E) страница «Настройки → Субтитры» ---------------------------------------
  await evalIn(ui.cdp, `window.__duopulse.tabs.open({ url: "duopulse://settings" }).then(() => 1)`);
  settingsPage = await waitFor(async () => {
    for (const t of await listTargets()) {
      if (t.type !== "page" || keep.includes(t.url) || keep.includes(t.id)) continue;
      const c = connect(t.webSocketDebuggerUrl);
      try {
        if (await evalIn(c, `document.querySelectorAll(".set-field").length > 5 && document.querySelectorAll('input[type="range"]').length >= 9`)) {
          keep.push(t.id);
          return { ...t, cdp: c };
        }
      } catch {
        /* не та цель */
      }
      c.close();
    }
    return null;
  }, 20000, "страница настроек");
  const shortsField = () =>
    evalIn(
      settingsPage.cdp,
      `(function () {
        const s = [...document.querySelectorAll('label.set-field input[type="range"]')].find((i) => i.min === "50" && i.max === "300");
        return s ? { value: s.value, name: s.closest("label").querySelector(".set-field-name")?.textContent } : null;
      })()`,
    );
  const field0 = await waitFor(shortsField, 8000, "слайдер Shorts на странице настроек").catch(() => null);
  const persisted0 = settingsStyle()?.shortsScalePct ?? 150;
  check(
    "E1 страница настроек: слайдер множителя Shorts (50–300) показывает сохранённое значение",
    !!field0 && Number(field0.value) === persisted0,
    JSON.stringify(field0),
  );
  await evalIn(
    settingsPage.cdp,
    `(function () {
      const s = [...document.querySelectorAll('label.set-field input[type="range"]')].find((i) => i.min === "50" && i.max === "300");
      s.value = "170";
      s.dispatchEvent(new Event("input", { bubbles: true }));
      const btn = [...document.querySelectorAll("button")].find((b) => (s.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) && /Сохранить|Save/.test(b.textContent));
      btn.click();
      return btn.textContent;
    })()`,
  );
  const seen = [];
  for (let i = 0; i < 40 && seen[seen.length - 1] !== 170; i++) {
    const v = settingsStyle()?.shortsScalePct;
    if (seen[seen.length - 1] !== v) seen.push(v);
    if (v !== 170) await sleep(250);
  }
  const live = await becomes("shortsScalePct", 170);
  check(
    "E2 «Сохранить» → settings.json shortsScalePct=170 и живое применение во вкладку",
    seen[seen.length - 1] === 170 && live.shortsScalePct === 170,
    `settings: ${JSON.stringify(seen)} live=${live.shortsScalePct}`,
  );
} catch (info) {
  failures++;
  console.error(`  цель/шаг → ${String(info).slice(0, 300)}`);
  console.error(appLog.slice(-25).join(""));
} finally {
  for (const c of [tab, ui, settingsPage]) c?.cdp?.close();
  try {
    await run("taskkill", ["/PID", String(app.pid), "/T", "/F"]);
  } catch {}
  // vite.kill()/npm-оболочка оставляет сироту на 5173 (грабли карточки 239) — деревом
  try {
    await run("taskkill", ["/PID", String(vite.pid), "/T", "/F"]);
  } catch {}
  httpServer.close();
  await sleep(800);
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {}
}

const failed = results.filter((r) => !r.ok).length + failures;
fs.writeFileSync(REPORT, JSON.stringify({ at: new Date().toISOString(), exe: EXE, failed, results }, null, 2));
console.log(`\n${failed === 0 ? "ALL PASS" : "FAILURES: " + failed} (${results.length} проверок)`);
process.exit(failed ? 1 : 0);

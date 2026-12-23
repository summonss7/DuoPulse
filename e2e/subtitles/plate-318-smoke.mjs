// E2E-стенд настроек вида плашки (карточка duopulse-318, пожелание «в настройках
// закладка субтитры»). На реальном приложении (debug-exe, каркас —
// e2e/subtitles/font-family.mjs):
//   A) миграция settings.json v3 → v4: прежние дефолты вида (кегль 100,
//      непрозрачность 0,78, рамка вкл) заменяются новыми (75 / 0,55 / выкл),
//      новые поля добираются (подложка вкл, поля 50%), чужой язык цел;
//   B) init-скрипт контента несёт новые поля (window.__DUOPULSE_DEFAULTS__);
//   C) плашка по умолчанию: градиент 0,55, поля 50% от прежних (в em кегля),
//      без обводки/тени; поля 100% — прежние (0.28em 0.65em), 0 — вплотную,
//      200% — вдвое шире; рамка — сплошной фон + кольцо; непрозрачность 0 в
//      рамке гасит кольцо; подложка выкл — фон none без размытия; кегль
//      от 10% и до 300%;
//   D) страница «Настройки → Субтитры»: язык — select из CLOUD_LANGS (+ «Свой
//      код» для сохранённого вне списка), слайдеры 10–300% / 0–100% / поля
//      0–200%, тумблеры «Подложка» (вкл) и «Плотная рамка» (выкл), чип
//      «Фирменный»; сохранение пишет новые поля в settings.json и применяет
//      стиль живьём во вкладку с видео; повторное открытие показывает
//      сохранённое.
// Запуск:  node e2e/subtitles/plate-318-smoke.mjs [путь-к-duopulse.exe]
// Требует собранный debug-exe (cargo build) и запускает vite dev сам (debug-exe
// грузит UI с 5173 — без vite страница хрома падает в chrome-error://).
// Скриншоты — %TEMP%/duopulse-318-*.png.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createReadStream, statSync } from "node:fs";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = process.argv[2] || path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe");
const CDP_PORT = Number(process.env.DP318_CDP_PORT || 9261);
const HTTP_PORT = Number(process.env.DP318_HTTP_PORT || 8961);
const OUT_DIR = path.join(ROOT, "e2e", "subtitles");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, (err, stdout) => (err ? reject(err) : resolve(String(stdout)))));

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
  if (range) {
    const m = /bytes=(\d+)-(\d*)/.exec(range);
    const start = Number(m?.[1] ?? 0);
    const end = m?.[2] ? Number(m?.[2]) : size - 1;
    res.writeHead(206, {
      "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream",
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Accept-Ranges": "bytes",
      "Content-Length": end - start + 1,
    });
    createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream",
      "Content-Length": size,
    });
    createReadStream(file).pipe(res);
  }
});
await new Promise((r) => httpServer.listen(HTTP_PORT, "127.0.0.1", r));
const pageUrl = `http://127.0.0.1:${HTTP_PORT}/`;

// --- 2. изолированный профиль «эпохи v3» + приложение ------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "duopulse-318-plate-"));
const profile = path.join(tmp, "DuoPulse", "profile");
fs.mkdirSync(profile, { recursive: true });
// профиль до 318: материализованные прежние дефолты вида + язык вне CLOUD_LANGS
fs.writeFileSync(
  path.join(profile, "settings.json"),
  JSON.stringify({
    settingsVersion: 3,
    search: { engine: "google" },
    subtitles: {
      defaultTranslationLang: "pt-br",
      style: {
        fontScalePct: 100,
        fontFamily: "Inter",
        position: "bottom",
        marginPct: 6,
        plateOpacity: 0.78,
        originalColor: "#ffffff",
        translationColor: "#bdfe4f",
        mutedColor: "#ffffff",
        plateColor: "#0a0e17",
        textStroke: true,
        swapRows: false,
        plateFrame: true,
      },
    },
  }),
);
const settingsNow = () => JSON.parse(fs.readFileSync(path.join(profile, "settings.json"), "utf8"));

const vite = spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore" });
for (let i = 0; i < 80; i++) {
  try {
    await fetch("http://localhost:5173/");
    break;
  } catch {
    await sleep(500);
  }
}

await run("powershell", [
  "-NoProfile",
  "-Command",
  `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -eq '${EXE.replace(/\//g, "\\")}' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F }`,
]).catch(() => {});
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
    // WebView2-рантайм игнорирует WEBVIEW2_* env — порт CDP через API-канал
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
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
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
  return { send, close: () => ws.close() };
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

/** Первая CDP-цель страницы, где `expr` истинно (поиск по контенту: внутренние
 *  страницы все на tauri.localhost). */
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

const shot = async (cdp, name) => {
  const r = await cdp.send("Page.captureScreenshot", { format: "png" });
  const file = path.join(os.tmpdir(), `duopulse-318-${name}.png`);
  fs.writeFileSync(file, Buffer.from(r.data, "base64"));
  return file;
};

let failures = 0;
let tab = null;
let ui = null;
let settingsPage = null;
const keep = [];
try {
  // внутренние страницы (хром, настройки) все на одном адресе localhost:5173 —
  // цели различаем только по id и содержимому, не по URL
  tab = await findPage(`typeof window.__duopulseContent === "object"`);
  keep.push(tab.id);
  ui = await findPage(`typeof window.__duopulse === "object"`, keep);
  keep.push(ui.id);
  await waitFor(() => evalIn(tab.cdp, `document.getElementById("v")?.readyState >= 1`), 15000, "метаданные видео");

  // --- A) миграция v3 → v4 ----------------------------------------------------
  const cfg = settingsNow();
  const st = cfg.subtitles?.style ?? {};
  check(
    "A1 миграция v3→v4: прежние дефолты заменены новыми (кегль 100→75, непрозрачность 0,78→0,55, рамка вкл→выкл)",
    cfg.settingsVersion === 4 && st.fontScalePct === 75 && st.plateOpacity === 0.55 && st.plateFrame === false,
    `v=${cfg.settingsVersion} scale=${st.fontScalePct} opacity=${st.plateOpacity} frame=${st.plateFrame}`,
  );
  check(
    "A2 новые поля добраны дефолтами (подложка вкл, поля 50%), язык вне списка цел",
    st.plateEnabled === true && st.platePaddingPct === 50 && cfg.subtitles.defaultTranslationLang === "pt-br",
    JSON.stringify(st),
  );

  // --- B) init-скрипт контента -------------------------------------------------
  const def = await evalIn(tab.cdp, `window.__DUOPULSE_DEFAULTS__?.subtitles`);
  check(
    "B1 window.__DUOPULSE_DEFAULTS__ несёт новые поля стиля и язык",
    def?.defaultTranslationLang === "pt-br" &&
      def?.style?.fontScalePct === 75 &&
      def?.style?.plateOpacity === 0.55 &&
      def?.style?.plateFrame === false &&
      def?.style?.plateEnabled === true &&
      def?.style?.platePaddingPct === 50,
    JSON.stringify(def),
  );

  // --- C) живая плашка ---------------------------------------------------------
  await evalIn(tab.cdp, `(function () { document.getElementById("v").loop = true; document.dispatchEvent(new CustomEvent("duopulse-test-track")); return true; })()`);
  const live = () => evalIn(tab.cdp, `(async function () { const v = document.getElementById("v"); v.currentTime = 1; await v.play(); return true; })()`);
  await live();
  const rowUp = () => waitFor(() => evalIn(tab.cdp, `document.querySelector("[data-duopulse-subtitles] .duopulse-subtitles-row")?.textContent.length > 0`), 8000, "строка оверлея");
  await rowUp();
  const plate = () =>
    evalIn(
      tab.cdp,
      `(function () {
         const p = document.querySelector("[data-duopulse-subtitles] > div");
         const cs = getComputedStyle(p);
         const fs = parseFloat(cs.fontSize);
         return {
           fs, pl: parseFloat(cs.paddingLeft) / fs, pt: parseFloat(cs.paddingTop) / fs,
           bgImage: cs.backgroundImage, bgColor: cs.backgroundColor, shadow: cs.boxShadow,
           blur: cs.backdropFilter, radius: parseFloat(cs.borderRadius) / fs,
           style: window.__duopulseContent.state().style,
         };
       })()`,
    );
  const style = (patch) =>
    evalIn(tab.cdp, `document.dispatchEvent(new CustomEvent("duopulse-test-style", { detail: ${JSON.stringify(patch)} })); 1`);
  const near = (a, b, eps = 0.012) => Math.abs(a - b) < eps;

  const d = await plate();
  check(
    "C1 дефолт: градиент подложки 0,55, без обводки и тени, радиус legacy",
    /linear-gradient/.test(d.bgImage) && /0\.55[0-9]*\)/.test(d.bgImage) && d.shadow === "none" && d.blur === "blur(2px)" && Math.abs(d.radius * d.fs - 6) < 0.6,
    `bg=${d.bgImage.slice(0, 80)} shadow=${d.shadow} blur=${d.blur} radius=${(d.radius * d.fs).toFixed(1)}px`,
  );
  check(
    "C2 дефолт полей 50%: в em кегля — горизонталь 0,325em, вертикаль 0,14em (в два раза ближе к буквам, чем 0,65/0,28)",
    near(d.pl, 0.325) && near(d.pt, 0.14),
    `padding-left ${d.pl.toFixed(3)}em, top ${d.pt.toFixed(3)}em (кегль ${d.fs.toFixed(1)}px)`,
  );
  check("C3 дефолт кегля 75% (state стиля)", d.style.fontScalePct === 75 && d.style.plateFrame === false && d.style.plateEnabled === true, JSON.stringify(d.style));
  await shot(tab.cdp, "default");

  await style({ platePaddingPct: 100 });
  const p100 = await plate();
  check("C4 поля 100% — прежние 0,65em/0,28em", near(p100.pl, 0.65) && near(p100.pt, 0.28), `${p100.pl.toFixed(3)}/${p100.pt.toFixed(3)}`);
  await style({ platePaddingPct: 0 });
  const p0 = await plate();
  check("C5 поля 0% — подложка вплотную к буквам", p0.pl === 0 && p0.pt === 0, `${p0.pl}/${p0.pt}`);
  await style({ platePaddingPct: 200 });
  const p200 = await plate();
  check("C6 поля 200% — вдвое шире прежних (1,3em/0,56em)", near(p200.pl, 1.3) && near(p200.pt, 0.56), `${p200.pl.toFixed(3)}/${p200.pt.toFixed(3)}`);
  await style({ platePaddingPct: 9999 });
  const pMax = await plate();
  check("C7 поля за диапазоном клампятся к 200", near(pMax.pl, 1.3), `${pMax.pl.toFixed(3)}`);

  await style({ plateFrame: true, plateOpacity: 0.78, platePaddingPct: 100 });
  const fr = await plate();
  check(
    "C8 рамка вкл: сплошной фон (×0,85), кольцо box-shadow, радиус 0,6em, blur(6px)",
    fr.bgImage === "none" && /^rgba\(10, 14, 23, 0\.66/.test(fr.bgColor) && fr.shadow !== "none" && /rgb\(10, 14, 23\) 0px 0px 0px /.test(fr.shadow) && near(fr.radius, 0.6, 0.03) && fr.blur === "blur(6px)",
    `bg=${fr.bgColor} shadow=${fr.shadow.slice(0, 60)} radius=${fr.radius.toFixed(2)}em blur=${fr.blur}`,
  );
  await shot(tab.cdp, "frame-100");
  await style({ plateOpacity: 0 });
  const z = await plate();
  check("C9 непрозрачность 0 в рамке: фон и кольцо прозрачны (контура нет)", /^rgba\(10, 14, 23, 0\)$/.test(z.bgColor) && z.shadow === "none", `bg=${z.bgColor} shadow=${z.shadow}`);
  await style({ plateFrame: false });
  const g0 = await plate();
  check("C10 непрозрачность 0 в градиенте: подложки не видно (0 проходит — прежний пол 0,2 снят)", /0\)/.test(g0.bgImage) && g0.style.plateOpacity === 0, g0.bgImage.slice(0, 70));

  await style({ plateOpacity: 0.55 });
  await style({ plateEnabled: false });
  const off = await plate();
  check(
    "C11 подложка выкл: фон none/прозрачный, без тени и размытия; поля держатся (текст не прыгает)",
    off.bgImage === "none" && /rgba\(0, 0, 0, 0\)/.test(off.bgColor) && off.shadow === "none" && off.blur === "none" && off.style.plateEnabled === false,
    `bg=${off.bgImage}/${off.bgColor} shadow=${off.shadow} blur=${off.blur}`,
  );
  await shot(tab.cdp, "plate-off");
  await style({ plateEnabled: true });
  const on = await plate();
  check("C12 подложка снова вкл — градиент на месте", /linear-gradient/.test(on.bgImage) && on.blur === "blur(2px)", on.bgImage.slice(0, 60));

  await live();
  await rowUp();
  await style({ fontScalePct: 10 });
  const s10 = await plate();
  await style({ fontScalePct: 300 });
  const s300 = await plate();
  check(
    "C13 кегль от 10% до 300% (прежде пол 75): 10% проходит и реально мельче, 300% проходит и крупнее",
    s10.style.fontScalePct === 10 && s10.fs < d.fs * 0.2 && s300.style.fontScalePct === 300 && s300.fs > d.fs * 1.5,
    `fs ${d.fs.toFixed(1)} → 10%: ${s10.fs.toFixed(1)} → 300%: ${s300.fs.toFixed(1)} (300% мог ужать авто-подгон)`,
  );
  await style({ fontScalePct: 5 });
  const s5 = await plate();
  check("C14 кегль ниже 10 клампится к 10", s5.style.fontScalePct === 10, String(s5.style.fontScalePct));
  await style({ fontScalePct: 75 });

  // --- D) страница «Настройки → Субтитры» ---------------------------------------
  await evalIn(ui.cdp, `window.__duopulse.tabs.open({ url: "duopulse://settings" }).then(() => 1)`);
  settingsPage = await waitFor(async () => {
    for (const t of await listTargets()) {
      if (t.type !== "page" || keep.includes(t.url) || keep.includes(t.id)) continue;
      const c = connect(t.webSocketDebuggerUrl);
      try {
        if (await evalIn(c, `document.querySelectorAll(".set-field").length > 5 && document.querySelectorAll('input[type="range"]').length >= 8`)) {
          keep.push(t.id);
          return { ...t, cdp: c };
        }
      } catch {
        /* не та цель */
      }
      c.close();
    }
    return null;
  }, 20000, "вкладка настроек");
  const sp = settingsPage.cdp;
  await waitFor(() => evalIn(sp, `document.querySelector("input[type=range]")?.value === "75"`), 10000, "форма субтитров заполнена");

  const FORM = `(() => {
    const ranges = [...document.querySelectorAll('input[type="range"]')];
    const label = (el) => (el.closest("label")?.textContent ?? "").replace(/\\s+/g, " ").trim();
    const sel = [...document.querySelectorAll("select")].find((s) => [...s.options].some((o) => o.value === "ro") && s.options.length >= 15);
    const byName = (name) => ranges.find((r) => label(r).startsWith(name));
    const checks = [...document.querySelectorAll("label.set-check")];
    const check = (name) => checks.find((l) => l.textContent.includes(name))?.querySelector("input");
    const chip = [...document.querySelectorAll(".set-look-chips button")].find((b) => b.classList.contains("on"));
    return {
      old: window.__dp318Old === true,
      langOptions: sel ? [...sel.options].map((o) => o.value + "=" + o.textContent) : null,
      lang: sel?.value ?? null,
      scale: byName("Размер плашки")?.value, scaleMin: byName("Размер плашки")?.min, scaleMax: byName("Размер плашки")?.max,
      opacity: byName("Непрозрачность подложки")?.value, opacityMin: byName("Непрозрачность подложки")?.min,
      padding: byName("Поля подложки")?.value, paddingMin: byName("Поля подложки")?.min, paddingMax: byName("Поля подложки")?.max,
      plate: check("Подложка за строками")?.checked, frame: check("Плотная рамка")?.checked,
      chip: chip?.textContent ?? null,
      labels: [...document.querySelectorAll(".set-field-name")].map((n) => n.textContent),
    };
  })()`;
  const f = await evalIn(sp, FORM);
  check(
    "D1 язык — выпадающий список: CLOUD_LANGS (15) + «Свой код: pt-br», выбран сохранённый pt-br",
    Array.isArray(f.langOptions) && f.langOptions.length === 16 && f.langOptions[0] === "en=English (en)" && f.lang === "pt-br" && f.langOptions.some((o) => o.endsWith("Свой код: pt-br")),
    JSON.stringify(f.langOptions),
  );
  check(
    "D2 слайдеры: размер 10–300 (значение 75), непрозрачность от 0 (значение 0,55), поля 0–200 (значение 50)",
    f.scaleMin === "10" && f.scaleMax === "300" && f.scale === "75" && f.opacityMin === "0" && f.opacity === "0.55" && f.paddingMin === "0" && f.paddingMax === "200" && f.padding === "50",
    JSON.stringify({ scale: [f.scaleMin, f.scale, f.scaleMax], opacity: [f.opacityMin, f.opacity], padding: [f.paddingMin, f.padding, f.paddingMax] }),
  );
  check(
    "D3 тумблеры дефолта: подложка вкл, плотная рамка выкл; активный пресет — «Фирменный»",
    f.plate === true && f.frame === false && f.chip === "Фирменный",
    `plate=${f.plate} frame=${f.frame} chip=${f.chip}`,
  );
  check(
    "D4 состав полей: «Поля подложки» и «Непрозрачность подложки» — поля, «Подложка за строками» — тумблер",
    f.labels.includes("Поля подложки") && f.labels.includes("Непрозрачность подложки") && typeof f.plate === "boolean",
    f.labels.join(" | "),
  );
  const hasTextInput = await evalIn(sp, `[...document.querySelectorAll(".set-field input[type=text]")].some((i) => /^(ru|en)$/.test(i.placeholder) || i.classList.contains("set-lang"))`);
  check("D5 поля ввода кода языка больше нет", hasTextInput === false, String(hasTextInput));

  // Правка формы: язык es, кегль 10%, непрозрачность 0, поля 200; подложка выкл/вкл.
  const SET = `(() => {
    const fire = (el, ev) => el.dispatchEvent(new Event(ev, { bubbles: true }));
    const ranges = [...document.querySelectorAll('input[type="range"]')];
    const label = (el) => (el.closest("label")?.textContent ?? "").replace(/\\s+/g, " ").trim();
    const byName = (name) => ranges.find((r) => label(r).startsWith(name));
    const sel = [...document.querySelectorAll("select")].find((s) => [...s.options].some((o) => o.value === "ro") && s.options.length >= 15);
    const checks = [...document.querySelectorAll("label.set-check")];
    const plate = checks.find((l) => l.textContent.includes("Подложка за строками"))?.querySelector("input");
    sel.value = "es"; fire(sel, "change");
    const op = byName("Непрозрачность подложки"), pad = byName("Поля подложки"), sc = byName("Размер плашки");
    sc.value = "10"; fire(sc, "input");
    op.value = "0"; fire(op, "input");
    pad.value = "200"; fire(pad, "input");
    plate.checked = false; fire(plate, "change");
    const disabledOff = op.disabled === true && pad.disabled === true;
    plate.checked = true; fire(plate, "change");
    return { disabledOff, disabledOn: op.disabled === false && pad.disabled === false, vals: [sel.value, sc.value, op.value, pad.value] };
  })()`;
  const set = await evalIn(sp, SET);
  check(
    "D6 правка формы: es / 10% / 0% / 200%; подложка выкл блокирует непрозрачность и поля, вкл — возвращает",
    set.disabledOff && set.disabledOn && set.vals.join(",") === "es,10,0,200",
    JSON.stringify(set),
  );
  await evalIn(
    sp,
    `(() => {
      const sc = [...document.querySelectorAll('input[type="range"]')].find((r) => (r.closest("label")?.textContent ?? "").startsWith("Размер плашки"));
      const btn = [...document.querySelectorAll("button.primary")].find((b) => b.parentElement.parentElement.contains(sc));
      btn.click();
      return btn.textContent;
    })()`,
  );
  const saved = await waitFor(() => evalIn(sp, `[...document.querySelectorAll(".set-status")].some((s) => s.textContent.startsWith("Сохранено"))`), 8000, "статус «Сохранено»");
  check("D7 «Сохранить» — статус «Сохранено»", saved === true);
  const cfg2 = settingsNow();
  const st2 = cfg2.subtitles.style;
  check(
    "D8 settings.json: язык es, кегль 10, непрозрачность 0, поля 200, подложка вкл, рамка выкл, версия 4",
    cfg2.subtitles.defaultTranslationLang === "es" && st2.fontScalePct === 10 && st2.plateOpacity === 0 && st2.platePaddingPct === 200 && st2.plateEnabled === true && st2.plateFrame === false && cfg2.settingsVersion === 4,
    JSON.stringify(cfg2.subtitles),
  );
  const liveStyle = await waitFor(() => {
    const s = null;
    return evalIn(tab.cdp, `window.__duopulseContent.state().style`).then((v) => (v.platePaddingPct === 200 && v.plateOpacity === 0 ? v : s));
  }, 8000, "живое применение стиля во вкладке");
  check(
    "D9 сохранённый стиль применён живьём во вкладку с видео (duopulse-set-style)",
    liveStyle.fontScalePct === 10 && liveStyle.platePaddingPct === 200 && liveStyle.plateOpacity === 0 && liveStyle.plateEnabled === true,
    JSON.stringify(liveStyle),
  );

  // Подложка выкл → сохранить
  await evalIn(
    sp,
    `(() => {
      const sc = [...document.querySelectorAll('input[type="range"]')].find((r) => (r.closest("label")?.textContent ?? "").startsWith("Размер плашки"));
      const plate = [...document.querySelectorAll("label.set-check")].find((l) => l.textContent.includes("Подложка за строками"))?.querySelector("input");
      plate.checked = false; plate.dispatchEvent(new Event("change", { bubbles: true }));
      [...document.querySelectorAll("button.primary")].find((b) => b.parentElement.parentElement.contains(sc)).click();
      return 1;
    })()`,
  );
  await sleep(600);
  const st3 = settingsNow().subtitles.style;
  check("D10 подложка выкл сохранена (plateEnabled=false)", st3.plateEnabled === false, JSON.stringify(st3));

  // Перечитывание страницы: форма заново из settings.json (тот же путь, что у
  // свежей вкладки настроек — loadAll → fillLangSel → форма)
  // метка старого документа: пока она жива, форма ещё не перечитана
  await evalIn(sp, `window.__dp318Old = true; 1`);
  await sp.send("Page.reload", {}, 15000);
  const reopened = await waitFor(() => {
    const c = connect(settingsPage.webSocketDebuggerUrl);
    return evalIn(c, FORM)
      .then((v) => (!v.old && v.scale === "10" && v.lang === "es" ? v : null))
      .catch(() => null);
  }, 15000, "перечитанная страница настроек");
  check(
    "D11 повторное открытие: форма из settings.json — es, 10%, 0%, поля 200, подложка выкл, рамка выкл, «Свой код» не появился",
    reopened.lang === "es" && reopened.opacity === "0" && reopened.padding === "200" && reopened.plate === false && reopened.frame === false && !reopened.langOptions.some((o) => o.includes("Свой код")),
    JSON.stringify([reopened.lang, reopened.scale, reopened.opacity, reopened.padding, reopened.plate, reopened.frame]),
  );
  await shot(settingsPage.cdp, "settings");
} catch (e) {
  failures++;
  console.error("ОШИБКА стенда:", e.message);
  // диагностика целей: тип/адрес + чем отвечает страница (поиск UI по контенту)
  for (const t of await listTargets().catch(() => [])) {
    if (t.type !== "page") continue;
    const c = connect(t.webSocketDebuggerUrl);
    const info = await evalIn(
      c,
      `JSON.stringify({ href: location.href, title: document.title, duo: typeof window.__duopulse, content: typeof window.__duopulseContent, fields: document.querySelectorAll(".set-field").length })`,
    ).catch((err) => "ERR " + err.message);
    c.close();
    console.error(`  цель ${t.type} ${t.url.slice(0, 70)} → ${String(info).slice(0, 200)}`);
  }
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
console.log(`\n${failed === 0 ? "ALL PASS" : "FAILURES: " + failed} (${results.length} проверок)`);
process.exit(failed ? 1 : 0);

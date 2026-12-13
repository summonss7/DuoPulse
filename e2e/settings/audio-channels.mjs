// E2E-стенд секции «Звук 5.1/7.1» (карточка duopulse-270 — «играют только
// фронты»). Настройки (duopulse://settings, debug-exe + vite dev, изолированный
// APPDATA) + контентная вкладка с локальным видео:
//
//   1) страница настроек с секцией «Звук 5.1/7.1» поднялась;
//   2) диагностика устройства согласована с реальностью (снапшот
//      __duopulseSettingsAudio против контрольного AudioContext);
//   3) ФИКС duopulse-270: destination.channelCount контекста поднят до
//      min(maxChannelCount, 8) — раньше рантайм держал спековый дефолт 2 и
//      тоны центра/саба/тыла «не играли» своей колонки даже при 5.1;
//   4) кнопки теста за пределами раскладки устройства отключены; на стерео
//      видно предупреждение «Windows сейчас отдаёт браузеру стерео»;
//   5) тон «Фронт левый» играется (статус «Играет: …» после живого клика);
//   6) отключённая кнопка тон не запускает;
//   7) «Все по очереди» доводит тест до «Тест каналов пройден.»;
//   8) «Проверить устройство» пересоздаёт контекст (seq+1) — канал
//      по-прежнему поднят;
//   9) контентная вкладка: бандл жив (__duopulseAudio), applyToPlayback
//      выключен по дефолту — граф не строится;
//  10) включение «Применять к видео» живым кликом чекбокса (реальный путь
//      settings.apply → Core eval_all_tabs_event duopulse-audio-set): видео
//      хукнуто, outChannels=min(max,8), destChannels===outChannels (фикс в
//      content/audio-balance.ts), рёбра матрицы = ожидаемая апмикс-формула;
//  11) настройка сохранена в профиль (settings.get_all → audio).
//
// Железо стенда обычно стерео (maxChannelCount=2): проверяется формула и
// механика фикса; на 5.1/7.1-машине те же проверки автоматически расширяются
// (кнопки 2..5 включены, матрица длиннее). Аппаратную часть (5.1-колонки
// звучат поканально) подтверждает владелец на своём железе (см. карточку).
//
// Запуск: node e2e/settings/audio-channels.mjs [путь-duopulse.exe]
// Результат — e2e/settings/audio-channels-last-run.json (gitignore,
// рантайм-артефакт). Чистка — деревом: taskkill /T на vite и app
// (грабли карточки 239).
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = process.argv[2] || path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe");
const EXE_PS = EXE.replaceAll("/", "\\");
const CDP_PORT = 9241; // свежий порт: чужие цели прошлых сессий исключены
const HTTP_PORT = 8933;
const RESULT = path.join(ROOT, "e2e", "settings", "audio-channels-last-run.json");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "duopulse-270-"));
const MEDIA = path.join(TMP, "media.mp4");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, { windowsHide: true }, (err, stdout, stderr) =>
      err ? reject(new Error(String(stderr || err))) : resolve(String(stdout)),
    ),
  );

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok, note: extra });
  console.log(`${ok ? "ok" : "FAIL"} — ${name}${extra ? ` (${extra})` : ""}`);
};

// ---------------- CDP (паттерн sync-nesting) ----------------
const cdpTargets = async (port) => {
  try {
    return await (await fetch(`http://localhost:${port}/json`)).json();
  } catch {
    return [];
  }
};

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
    ws.onerror = rej;
  });
  open.catch(() => {});
  const send = (method, params = {}) =>
    open.then(
      () =>
        new Promise((res, rej) => {
          const i = ++id;
          const killer = setTimeout(() => {
            pending.delete(i);
            rej(new Error(`CDP ${method}: таймаут 30 с`));
          }, 30_000);
          pending.set(i, {
            res: (v) => {
              clearTimeout(killer);
              res(v);
            },
            rej: (e) => {
              clearTimeout(killer);
              rej(e);
            },
          });
          ws.send(JSON.stringify({ id: i, method, params }));
        }),
    );
  return { send, close: () => ws.close(), closed: open };
}

const evalIn = async (ws, expression) => {
  const r = await ws.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception ?? r.exceptionDetails));
  return r.result?.value;
};

/** CDP-цель по DOM-предикату (у всех UI-целей один URL — vite 5173). */
async function findTarget(port, predicate, timeoutMs = 90_000) {
  const t0 = Date.now();
  for (;;) {
    for (const t of await cdpTargets(port)) {
      if (t.type !== "page") continue;
      const ws = connect(t.webSocketDebuggerUrl);
      try {
        await Promise.race([ws.closed, sleep(3000)]);
        if (await evalIn(ws, predicate)) return ws;
      } catch {
        /* цель ещё не готова / мёртвая — пробуем следующую */
      }
      ws.close();
    }
    if (Date.now() - t0 > timeoutMs) throw new Error(`цель «${predicate}» не нашлась на порту ${port}`);
    await sleep(400);
  }
}

/** Живой клик по CSS-селектору (с уточнением по тексту): scrollIntoView +
 * Input.dispatchMouseEvent — trusted-жест поднимает AudioContext. */
async function clickSel(ws, sel, text) {
  const rect = await evalIn(
    ws,
    `(() => { const el = ${text ? `[...document.querySelectorAll('${sel}')].find(e => e.textContent.includes(${JSON.stringify(text)}))` : `document.querySelector('${sel}')`}; if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`,
  );
  if (!rect) throw new Error(`клик: элемент не найден ${sel} ${text ?? ""}`);
  await ws.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rect.x, y: rect.y });
  for (const type of ["mousePressed", "mouseReleased"]) {
    await ws.send("Input.dispatchMouseEvent", { type, x: rect.x, y: rect.y, button: "left", clickCount: 1 });
  }
  return rect;
}

const waitUntil = async (fn, timeoutMs = 30_000, stepMs = 300) => {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) return null;
    await sleep(stepMs);
  }
};

/** Ожидаемая апмикс-матрица content/audio-balance.ts для стерео-источника
 * (gains все 100): фронты бит-точно, центр/саб — по 0.5·база на ребро,
 * тыл — база от своего фронта. out за пределами 2 — только при out>2. */
const expectedEdges = (out) => {
  const base = [1, 1, 0.7, 0.8, 0.35, 0.35, 0.35, 0.35];
  const edges = [
    { from: 0, to: 0, gain: 1 },
    { from: 1, to: 1, gain: 1 },
  ];
  if (out > 2) {
    for (const to of [2, 3]) {
      edges.push({ from: 0, to, gain: 0.5 * base[to] });
      edges.push({ from: 1, to, gain: 0.5 * base[to] });
    }
    for (let to = 4; to < out; to++) {
      edges.push({ from: to % 2 === 0 ? 0 : 1, to, gain: base[to] });
    }
  }
  return edges;
};

// ---------------- подготовка ----------------
const startedAt = new Date();
let app = null;
let vite = null;
let server = null;
let settingsWs = null;
let contentWs = null;

const killTree = async (pid) => {
  try {
    await run("taskkill", ["/PID", String(pid), "/T", "/F"]);
  } catch {
    /* уже мёртв */
  }
};

async function cleanup() {
  try {
    if (app?.pid) await killTree(app.pid);
  } catch {}
  try {
    if (vite?.pid) await killTree(vite.pid);
  } catch {}
  try {
    server?.close();
  } catch {}
  try {
    settingsWs?.close();
  } catch {}
  try {
    contentWs?.close();
  } catch {}
  await sleep(600);
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch {
    /* файлы отпустит позже — профиль в %TEMP%, чистка ОС подчистит */
  }
}

try {
  // тихий 2-секундный mp4 (64×64 h264 + стерео-дорожка): muted-autoplay в
  // WebView2 разрешён без жеста — «play» придёт в бандл
  await run("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "color=c=black:s=64x64:d=2:r=10",
    "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
    "-t", "2", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-shortest", MEDIA,
  ]);

  // локальная страница-видео (вкладка получает контентный бандл из exe)
  server = http.createServer((req, res) => {
    if (req.url.startsWith("/media.mp4")) {
      res.writeHead(200, { "content-type": "video/mp4" });
      res.end(fs.readFileSync(MEDIA));
    } else {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        '<!doctype html><meta charset="utf-8"><video id="v" autoplay muted loop playsinline width="320" src="/media.mp4"></video>',
      );
    }
  });
  await new Promise((r) => server.listen(HTTP_PORT, "127.0.0.1", r));

  // наш debug-exe прошлых прогонов (мьютекс гасим и без того, но порт/цели
  // должны быть свободны); webview2-чистка не нужна: профиль в свежем TMP
  try {
    await run("powershell", [
      "-NoProfile", "-Command",
      `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -eq '${EXE_PS}' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F }`,
    ]);
  } catch {}

  // vite dev (порт 5173): debug-exe грузит UI, включая duopulse://settings
  vite = spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore" });
  const viteUp = waitUntil(async () => {
    try {
      await (await fetch("http://localhost:5173/")).text();
      return true;
    } catch {
      return false;
    }
  }, 90_000);
  if (!(await viteUp)) throw new Error("vite (5173) не поднялся");

  app = spawn(EXE, [], {
    stdio: ["ignore", "ignore", "ignore"],
    env: {
      ...process.env,
      APPDATA: TMP,
      WEBVIEW2_USER_DATA_FOLDER: path.join(TMP, "webview2-data"),
      // CDP-порт — только через DUOPULSE_CDP_PORT: приложение задаёт свои
      // browser-args через API, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS игнорируется
      DUOPULSE_CDP_PORT: String(CDP_PORT),
      DUOPULSE_START_URL: "duopulse://settings",
      DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
      DUOPULSE_ADBLOCK_LISTS: "",
      DUOPULSE_SLEEP_AFTER_SECS: "0",
    },
  });

  settingsWs = await findTarget(
    CDP_PORT,
    `!!document.querySelector('[data-page=settings]') && !!document.body.textContent.includes('Звук 5.1/7.1')`,
  );
  check("настройки: секция «Звук 5.1/7.1» на странице", true, "duopulse://settings из DUOPULSE_START_URL");

  // 2. снапшот секции против контрольного контекста
  const snap1 = await evalIn(settingsWs, `window.__duopulseSettingsAudio`);
  const control = await evalIn(
    settingsWs,
    `(() => { const c = new AudioContext(); const v = { max: c.destination.maxChannelCount, def: c.destination.channelCount }; c.close(); return v; })()`,
  );
  check(
    "диагностика: канал устройства согласован с реальностью",
    !!snap1 && snap1.max === control.max && snap1.sampleRate > 0,
    `страница max=${snap1?.max}, контроль max=${control?.max}, ${snap1?.sampleRate} Гц`,
  );

  // 3. ФИКС duopulse-270: контекст поднят до каналов устройства
  const wantCh = Math.max(2, Math.min(snap1.max || 2, 8));
  check(
    "фикс: destination.channelCount контекста = min(max,8)",
    snap1.channelCount === wantCh,
    `контекст ${snap1.channelCount} из ${snap1.max} (спековый дефолт был бы ${control.def})`,
  );

  // 4. кнопки за пределами раскладки отключены + предупреждение стерео
  const buttons = await evalIn(
    settingsWs,
    `[...document.querySelectorAll('.set-audio-channels button')].map((b) => ({ text: b.textContent, disabled: b.disabled, title: b.title }))`,
  );
  const layout = Math.min(snap1.max, 8);
  check(
    "кнопки теста за пределами раскладки устройства отключены",
    buttons.length === 8 && buttons.filter((b) => b.disabled).length === 8 - Math.max(2, layout),
    `${buttons.filter((b) => b.disabled).length} отключено из 8 при max=${snap1.max}`,
  );
  const warnVisible = await evalIn(
    settingsWs,
    `[...document.querySelectorAll('.set-warn')].some((w) => w.textContent.startsWith('Windows сейчас отдаёт браузеру стерео') && !w.hidden)`,
  );
  check(
    "предупреждение про стерео видно ровно при max<6",
    warnVisible === (snap1.max < 6),
    snap1.max >= 6 ? `устройство ${snap1.max} каналов — предупреждения нет` : "стерео: предупреждение видно",
  );

  // 5. тон фронта живым кликом
  await clickSel(settingsWs, ".set-audio-channels button", "Фронт левый");
  const playing = await waitUntil(
    () => evalIn(settingsWs, `document.body.textContent.includes('Играет: Фронт левый — 440 Гц') ? true : null`),
    8000,
  );
  check("тест-тон: «Фронт левый» играется (статус «Играет: …»)", !!playing, "живой клик-жест поднял AudioContext");

  // 6. отключённая кнопка тон не запускает
  const disabledBtn = buttons.find((b) => b.disabled);
  if (disabledBtn) {
    await clickSel(settingsWs, ".set-audio-channels button", disabledBtn.text);
    await sleep(700);
    const started = await evalIn(
      settingsWs,
      `document.body.textContent.includes(${JSON.stringify(`Играет: ${disabledBtn.text}`)})`,
    );
    check(`отключённая кнопка «${disabledBtn.text}» тон не запускает`, !started, "раскладка устройства не даёт канал");
  } else {
    check("отключённая кнопка: SKIP (7.1-устройство — все 8 каналов доступны)", true);
  }

  // 7. «Все по очереди» доводит до конца
  await clickSel(settingsWs, "button", "Все по очереди");
  const seqDone = await waitUntil(
    () => evalIn(settingsWs, `document.body.textContent.includes('Тест каналов пройден.') ? true : null`),
    layout * 1600 + 8000,
  );
  check(
    "«Все по очереди»: последовательность дошла до «Тест каналов пройден.»",
    !!seqDone,
    `${layout} каналов, ~${(layout * 1.4).toFixed(1)} с`,
  );

  // 8. «Проверить устройство» пересоздаёт контекст — фикс на новом контексте
  await clickSel(settingsWs, "button", "Проверить устройство");
  const snap2 = await waitUntil(
    () => evalIn(settingsWs, `window.__duopulseSettingsAudio?.seq === ${snap1.seq + 1} ? window.__duopulseSettingsAudio : null`),
    10_000,
  );
  check(
    "«Проверить устройство»: контекст пересоздан (seq+1), канал по-прежнему поднят",
    !!snap2 && snap2.channelCount === Math.max(2, Math.min(snap2.max || 2, 8)) && snap2.max === snap1.max,
    `после пересоздания channelCount=${snap2?.channelCount} из ${snap2?.max}`,
  );

  // 9. контентная вкладка с видео: бандл жив, applyToPlayback по дефолту выключен
  await evalIn(settingsWs, `window.__duopulse.tabs.open({ url: "http://127.0.0.1:${HTTP_PORT}/" })`);
  contentWs = await findTarget(
    CDP_PORT,
    `!!window.__duopulseAudio && location.origin === 'http://127.0.0.1:${HTTP_PORT}'`,
  );
  const videoReady = await waitUntil(
    () => evalIn(contentWs, `(() => { const v = document.getElementById('v'); return v && v.readyState >= 2 && !v.paused && !v.ended ? true : null; })()`),
    15_000,
  );
  const pre = await evalIn(contentWs, `window.__duopulseAudio`);
  check(
    "контент: видео играет, бандл жив, applyToPlayback выключен по дефолту",
    !!videoReady && pre.enabled === false && pre.hooked === 0,
    `__duopulseAudio enabled=${pre.enabled}, hooked=${pre.hooked}`,
  );

  // 10. включение «Применять к видео» живым кликом — реальный путь до контента
  // (клик по label — зачёт как за клик по чекбоксу)
  await clickSel(settingsWs, "label.set-check", "Применять к видео");
  const saved = await waitUntil(
    () => evalIn(settingsWs, `document.body.textContent.includes('Сохранено.') ? true : null`),
    8000,
  );
  const hooked = await waitUntil(() => evalIn(contentWs, `window.__duopulseAudio.hooked > 0 ? window.__duopulseAudio : null`), 15_000);
  const wantOut = Math.max(2, Math.min(snap1.max || 2, 8));
  const edgesSame =
    !!hooked &&
    JSON.stringify(hooked.edges) === JSON.stringify(expectedEdges(hooked.outChannels));
  check(
    "контент: хук видео, канал destination поднят до каналов устройства (фикс)",
    !!saved && !!hooked && hooked.destChannels === hooked.outChannels && hooked.outChannels === wantOut && hooked.srcChannels === 2 && edgesSame,
    `hooked=${hooked?.hooked}, out=${hooked?.outChannels}, dest=${hooked?.destChannels}, рёбер=${hooked?.edges?.length}`,
  );

  // 11. настройка сохранена в профиль
  const persisted = await evalIn(settingsWs, `window.__duopulse.settings.getAll().then((a) => a.audio)`);
  check(
    "профиль: audio.applyToPlayback сохранён",
    !!persisted && persisted.applyToPlayback === true && persisted.gains.frontLeft === 100,
    `applyToPlayback=${persisted?.applyToPlayback}`,
  );

  const allPassed = results.every((r) => r.ok);
  fs.writeFileSync(
    RESULT,
    JSON.stringify(
      {
        started: startedAt.toISOString(),
        finished: new Date().toISOString(),
        host: { maxChannelCount: snap1.max, contextDefault: control.def },
        allPassed,
        checks: results,
      },
      null,
      1,
    ),
  );
  console.log(allPassed ? "ALL PASS" : "HAS FAILURES");
  process.exitCode = allPassed ? 0 : 1;
} catch (e) {
  console.error("СТЕНД УПАЛ:", e.message);
  results.push({ name: "стенд", ok: false, note: e.message });
  try {
    fs.writeFileSync(RESULT, JSON.stringify({ started: startedAt.toISOString(), finished: new Date().toISOString(), allPassed: false, error: e.message, checks: results }, null, 1));
  } catch {}
  process.exitCode = 1;
} finally {
  await cleanup();
}

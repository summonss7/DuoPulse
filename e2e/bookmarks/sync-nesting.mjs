// E2E-стенд синка закладок (карточка duopulse-258 — жалоба «создал группу
// "Комуналка" — её нет; делаю перенос — опять она там»): вложенность групп
// между двумя машинами и «живой» UI.
//   1) изолированный сервер Aila (node src/index.js из D:\Aila, AILA_DATA во
//      временный каталог) + первый пользователь по API (как у клиента);
//   2) машина A (чистый профиль): вход через UI, «Музыка» → подгруппа «Hard» с
//      закладкой, «Network»; круг синка — документ в облаке (блоб
//      расшифровывается ключом-цепочкой, как aila.rs);
//   3) машина B (чистый профиль, работает ОДНОВРЕМЕННО с A —
//      DUOPULSE_E2E_NO_SINGLE_INSTANCE): стартовый синк приносит вложенность;
//      B выносит «Hard» в корень, свой порядок групп и сортировку → круг;
//   4) A кругом подтягивает перенос (в корне), без лишнего push (порядок и
//      sort_by — локальный выбор: прежде каждая машина перезаливала облако);
//   5) «Комуналка»: A переименовывает «Музыка» → «Music»; B (не синкалась,
//      у неё ещё старое имя) создаёт под «Музыкой» подгруппу с закладкой и
//      синкает — подгруппа жива, уезжает под новое имя, доезжает до A
//      (прежде надгробие родителя сносило её FK-каскадом без следа);
//   6) UI: B создаёт группу «ЖК» → после круга A строка закладок показывает
//      её без смены вкладки (событие history:changed; прежде — только при
//      переключении вкладки или локальной правке);
//   7) перезапуск B: восстановленная сессия, структура на месте.
// Без vite-сборки: debug-exe грузит UI с 5173 (поднятый стендом или уже
// стоящий), window.__duopulse — на duopulse://settings.
//
// Запуск:  node e2e/bookmarks/sync-nesting.mjs [путь-к-duopulse.exe]
// Результат — e2e/bookmarks/sync-nesting-last-run.json (gitignore).
import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const AILA_ROOT = process.env.E2E_AILA_ROOT || "D:\\Aila\\server";
const EXE = path.resolve(process.argv[2] || path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe"));
const PORT_A = Number(process.env.CDP_PORT_A || 9240);
const PORT_B = Number(process.env.CDP_PORT_B || 9241);
const AILA_PORT = Number(process.env.E2E_AILA_PORT || 8878);
const USER = "duoe2e258";
const PASS = "duo-e2e-pass-258";
const ARTIFACT = path.join(ROOT, "e2e", "bookmarks", "sync-nesting-last-run.json");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args, opts = {}) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, opts, (err, stdout) => (err ? reject(err) : resolve(String(stdout)))));

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok, extra: extra || undefined });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

// сторож: полумёртвое окружение не держит стенд бесконечно
setTimeout(() => {
  console.error("СТЕНД: глобальный таймаут 15 мин — принудительное завершение");
  process.exit(2);
}, 15 * 60_000).unref?.();

const killPortOwner = async (port) => {
  try {
    await run("powershell", [
      "-NoProfile", "-Command",
      `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue` +
      ` | Select-Object -ExpandProperty OwningProcess -Unique` +
      ` | ForEach-Object { taskkill /PID $_ /T /F }`,
    ]);
  } catch {}
};

/** Убить только НАШИ debug-exe (по пути) — релизный DuoPulse хозяина не трогаем. */
const killOurExes = async () => {
  try {
    await run("powershell", [
      "-NoProfile", "-Command",
      `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -eq '${EXE}' } | ForEach-Object { taskkill /PID $_.ProcessID /T /F }`,
    ]);
  } catch {}
};

async function gracefulClose(app) {
  if (!app || app.exitCode !== null) return;
  try {
    await run("taskkill", ["/PID", String(app.pid)]);
  } catch {}
  for (let i = 0; i < 40; i++) {
    if (app.exitCode !== null) break;
    await sleep(250);
  }
  if (app.exitCode === null) {
    try {
      await run("taskkill", ["/PID", String(app.pid), "/T", "/F"]);
    } catch {}
    await sleep(500);
  }
}

/** Вебвью профиля — по маркеру временного каталога в командной строке. */
async function killWebViewOf(profile) {
  const marker = path.join(profile, "webview2-data");
  const ps =
    `Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe' ` +
    `| Where-Object { $_.CommandLine -like '*${marker}*' } | ForEach-Object { taskkill /PID $_.ProcessID /T /F }`;
  try {
    await run("powershell", ["-NoProfile", "-Command", ps]);
  } catch {}
}

// ---------------- CDP ----------------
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
            res: (v) => { clearTimeout(killer); res(v); },
            rej: (e) => { clearTimeout(killer); rej(e); },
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

/** CDP-цель по DOM-предикату (у целей один URL — vite 5173). */
async function findTarget(port, predicate, timeoutMs = 90_000) {
  const t0 = Date.now();
  for (;;) {
    for (const t of await cdpTargets(port)) {
      const ws = connect(t.webSocketDebuggerUrl);
      try {
        await Promise.race([ws.closed, sleep(3000)]);
        if (await evalIn(ws, predicate)) return ws;
      } catch { /* цель ещё не готова / мёртвая */ }
      ws.close();
    }
    if (Date.now() - t0 > timeoutMs) throw new Error(`цель «${predicate}» не нашлась на порту ${port}`);
    await sleep(400);
  }
}

const noErr = (v) => !(typeof v === "string" && v.startsWith("ERR:"));

async function waitUntil(fn, timeoutMs = 40_000, stepMs = 400) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) return null;
    await sleep(stepMs);
  }
}

/** Машина: свежий/существующий профиль, старт на duopulse://settings. */
async function startMachine(name, profile) {
  const port = name === "A" ? PORT_A : PORT_B;
  const errFd = fs.openSync(`${profile}-stderr.log`, "a");
  const app = spawn(EXE, [], {
    stdio: ["ignore", "ignore", errFd],
    env: {
      ...process.env,
      APPDATA: profile,
      WEBVIEW2_USER_DATA_FOLDER: path.join(profile, "webview2-data"),
      // CDP-порт — только через DUOPULSE_CDP_PORT: приложение всегда задаёт
      // свои browser-args через API, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
      // при этом игнорируется
      DUOPULSE_CDP_PORT: String(port),
      DUOPULSE_ADBLOCK_LISTS: "",
      DUOPULSE_AILA_SERVER: `http://127.0.0.1:${AILA_PORT}`,
      DUOPULSE_START_URL: "duopulse://settings",
      DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
    },
  });
  const settings = await findTarget(
    port,
    `!!window.__duopulse && !!document.querySelector('[data-aila=status]')`,
  );
  return {
    name,
    profile,
    port,
    app,
    settings,
    /** Команда отладочного API (ошибка — строка 'ERR:…', не исключение). */
    call: (expr) =>
      evalIn(
        settings,
        `(async()=>{ try { return await (window.__duopulse.${expr}); } catch(e){ return 'ERR:' + e; } })()`,
      ),
    /** Строка закладок UI-хрома (цель — по элементу #bmbar). */
    chrome: async () =>
      findTarget(
        port,
        `!!document.getElementById('bmbar') && !document.querySelector('[data-aila=status]')`,
        60_000,
      ),
  };
}

async function closeMachine(m) {
  if (!m) return;
  await gracefulClose(m.app);
  await killWebViewOf(m.profile);
  await waitUntil(async () => (await cdpTargets(m.port)).length === 0, 20_000, 300);
}

/** Группа по имени (groupList) — {id, parentId} или null. */
const groupNamed = async (m, name) => {
  const gl = await m.call("history.groupList()");
  const g = (gl?.groups || []).find((x) => x.name === name);
  return g ? { id: g.id, parentId: g.parentId ?? null } : null;
};

/** Имена групп закладки (по всем закладкам). */
const memberGroups = async (m, url) => {
  const list = await m.call(`history.bookmarkList({query:null, groupId:null, offset:0, limit:500})`);
  return (list?.bookmarks || []).find((b) => b.url === url)?.groups?.map((g) => g.name) ?? null;
};

/** Папки строки закладок машины (подписи кнопок .bm-folder). */
const barFolders = async (m) => {
  const ws = await m.chrome();
  const names = await evalIn(
    ws,
    `[...document.querySelectorAll('#bmbar .bm-folder')].map((f) => (f.textContent || '').trim())`,
  );
  ws.close();
  return names;
};

async function loginViaUi(m) {
  const clicked = await evalIn(
    m.settings,
    `(function(){
      const btn = document.querySelector('[data-aila=login]');
      const row = btn && btn.parentElement;
      const u = row && row.querySelector('input[type=text]');
      const p = row && row.querySelector('input[type=password]');
      if (!btn || !u || !p) return 'no-fields';
      u.value = ${JSON.stringify(USER)};
      p.value = ${JSON.stringify(PASS)};
      u.dispatchEvent(new Event('input', {bubbles:true}));
      p.dispatchEvent(new Event('input', {bubbles:true}));
      btn.click();
      return 'clicked';
    })()`,
  );
  if (clicked !== "clicked") throw new Error(`поля входа не нашлись: ${clicked}`);
  const status = await waitUntil(async () => {
    const text = await evalIn(m.settings, `document.querySelector('[data-aila=status]').textContent`);
    if (/Вошли/.test(text || "")) return text;
    if (/неверное имя|пароль не заполнены|недоступен|отвечал|не выдал/.test(text || "")) {
      throw new Error(`вход не удался: ${text}`);
    }
    return null;
  }, 75_000, 500);
  if (!status) throw new Error("вход не увиден в статусе за 75 с");
  return status;
}

let exitCode = 0;
let ailaSrv = null;
let vite = null;
let machineA = null;
let machineB = null;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "duopulse-258-sync-"));
try {
  await killOurExes();
  await killPortOwner(AILA_PORT);
  await killPortOwner(PORT_A);
  await killPortOwner(PORT_B);

  // --- 0. UI: debug-exe грузит его с 5173 — поднятый стендом или уже стоящий
  let viteUp = false;
  try {
    viteUp = (await fetch("http://localhost:5173/")).ok;
  } catch { /* нет — поднимем */ }
  if (!viteUp) {
    vite = spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore" });
    viteUp = !!((await waitUntil(async () => {
      try {
        return (await fetch("http://localhost:5173/")).ok;
      } catch {
        return false;
      }
    }, 40_000, 500)));
  }
  check("UI (vite 5173) доступен", viteUp, vite ? "поднят стендом" : "уже стоял");

  // --- 1. изолированный сервер Aila + владелец
  const ailaData = path.join(tmpRoot, "aila-data");
  const ailaLog = fs.openSync(path.join(tmpRoot, "aila-server.log"), "a");
  ailaSrv = spawn("node", ["src/index.js"], {
    cwd: AILA_ROOT,
    stdio: ["ignore", ailaLog, ailaLog],
    env: { ...process.env, AILA_DATA: ailaData, PORT: String(AILA_PORT), HOST: "127.0.0.1" },
  });
  const health = await waitUntil(async () => {
    try {
      const r = await fetch(`http://127.0.0.1:${AILA_PORT}/api/health`);
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  }, 30_000, 500);
  check("изолированный сервер Aila поднялся", !!health, health ? health.name : "health не дождались");

  // ключи как у клиента (aila.rs): стенд расшифровывает блоб закладок
  const AUTH_SALT = "a1b2c3d4e5f60718";
  const WRAP_SALT = "1122334455667788";
  const WRAP_KEY = crypto.pbkdf2Sync(PASS, Buffer.from(WRAP_SALT, "hex"), 600_000, 32, "sha256");
  const hkdf = (ikm, info) =>
    Buffer.from(crypto.hkdfSync("sha256", ikm, Buffer.from("duopulse"), Buffer.from(info), 32));
  const BM_KEY = hkdf(hkdf(WRAP_KEY, "duopulse-passwords-v1"), "duopulse-bookmarks-v1");
  const openBmBlob = (blob) => {
    const iv = Buffer.from(blob.iv, "hex");
    const ct = Buffer.from(blob.ct, "hex");
    const d = crypto.createDecipheriv("aes-256-gcm", BM_KEY, iv);
    d.setAuthTag(ct.subarray(ct.length - 16));
    return JSON.parse(
      Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]).toString("utf8"),
    );
  };
  const reg = await fetch(`http://127.0.0.1:${AILA_PORT}/api/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: USER,
      display_name: "Дуо Тест",
      auth_hash: crypto.pbkdf2Sync(PASS, Buffer.from(AUTH_SALT, "hex"), 600_000, 32, "sha256").toString("hex"),
      auth_salt: AUTH_SALT,
      wrap_salt: WRAP_SALT,
      pubkey: "",
      vault_iv: "",
      enc_vault: "",
    }),
  });
  const ownerToken = ((reg.headers.get("set-cookie") || "").match(/aila_sess=([^;]+)/) || [])[1];
  check("первый пользователь Aila зарегистрирован (владелец)", reg.status === 200 && !!ownerToken);
  const cloudBm = async () => {
    const r = await fetch(`http://127.0.0.1:${AILA_PORT}/api/appdata?app=duopulse&key=bookmarks`, {
      headers: { Cookie: `aila_sess=${ownerToken}` },
    });
    const body = await r.json().catch(() => null);
    return { revision: body?.revision ?? 0, doc: body?.blob?.ct ? openBmBlob(body.blob) : null };
  };
  const cloudGroup = async (name) => {
    const c = await cloudBm();
    return c.doc?.groups?.find((g) => g.name === name) ?? null;
  };

  // --- 2. машина A: структура + первый круг
  const profileA = path.join(tmpRoot, "machineA");
  machineA = await startMachine("A", profileA);
  await loginViaUi(machineA);
  const musicA = await machineA.call("history.groupAdd({name:'Музыка'})");
  const hardA = await machineA.call(`history.groupAdd({name:'Hard', parentId:${musicA.id}})`);
  await machineA.call("history.groupAdd({name:'Network'})");
  const track = "https://m.example/track";
  const added = await machineA.call(`history.bookmarkAdd({url:'${track}', title:'Трек', groupId:${hardA.id}})`);
  check(
    "A: «Музыка» → «Hard» с закладкой, «Network» созданы",
    musicA?.id > 0 && hardA?.id > 0 && noErr(added),
    `music=${musicA?.id} hard=${hardA?.id}`,
  );
  await machineA.call("aila.syncNow()");
  const hardCloud = await waitUntil(async () => {
    const g = await cloudGroup("Hard");
    return g?.parent === "Музыка" ? g : null;
  }, 30_000, 500);
  check(
    "A → облако: «Hard» внутри «Музыки» (документ несёт время родителя)",
    !!hardCloud && hardCloud.parentAt > 0,
    hardCloud ? `parentAt=${hardCloud.parentAt}` : "не дождались",
  );

  // --- 3. машина B: чистый профиль, тот же аккаунт, стартовый синк
  const profileB = path.join(tmpRoot, "machineB");
  machineB = await startMachine("B", profileB);
  await loginViaUi(machineB);
  const nestedB = await waitUntil(async () => {
    const music = await groupNamed(machineB, "Музыка");
    const hard = await groupNamed(machineB, "Hard");
    return music && hard && hard.parentId === music.id ? { music, hard } : null;
  }, 60_000, 500);
  check(
    "B: стартовый синк принёс вложенность («Hard» внутри «Музыки») и членство",
    !!nestedB && (await memberGroups(machineB, track))?.includes("Hard") === true,
    JSON.stringify(nestedB ?? (await machineB.call("history.groupList()"))),
  );
  const netB = await groupNamed(machineB, "Network");

  // --- B: перенос «Hard» в корень + свой порядок групп и сортировка → круг
  const moved = await machineB.call(`history.groupMove({id:${nestedB.hard.id}, parentId:null})`);
  await machineB.call(`history.groupReorder({id:${netB.id}, beforeId:${nestedB.music.id}})`);
  await machineB.call(`history.groupSetSort({id:${nestedB.music.id}, sortBy:'title'})`);
  const roundB = await machineB.call("aila.syncNow()");
  const hardB = await groupNamed(machineB, "Hard");
  const cloudAfterB = await cloudGroup("Hard");
  check(
    "B: «Hard» вынесена в корень, документ это утверждает (parent отсутствует, parentAt > 0)",
    noErr(moved) && hardB?.parentId === null && !!cloudAfterB && cloudAfterB.parent == null && cloudAfterB.parentAt > 0,
    `local=${JSON.stringify(hardB)} cloud=${JSON.stringify(cloudAfterB)}`,
  );
  const revAfterB = (await cloudBm()).revision;
  check(
    "B: круг синка записал документ (push)",
    roundB?.bookmarksPushed === true && revAfterB >= 2,
    `bookmarksPushed=${roundB?.bookmarksPushed} ревизия ${revAfterB}`,
  );

  // --- 4. A кругом подтягивает перенос — и не перезаливает облако
  const roundA = await machineA.call("aila.syncNow()");
  const hardA2 = await groupNamed(machineA, "Hard");
  check(
    "A: круг принёс перенос — «Hard» в корне (прежде выход папки из другой не доезжал)",
    hardA2?.parentId === null,
    JSON.stringify(hardA2),
  );
  const revAfterA = (await cloudBm()).revision;
  check(
    "A: лишнего push нет — порядок групп и sort_by локальные (прежде каждая машина перезаливала облако)",
    roundA?.bookmarksPushed === false && revAfterA === revAfterB,
    `bookmarksPushed=${roundA?.bookmarksPushed} ревизия ${revAfterB} → ${revAfterA}`,
  );

  // --- 5. «Комуналка»: A переименовывает «Музыку»; B (отставшая) создаёт подгруппу
  const renamed = await machineA.call(`history.groupRename({id:${musicA.id}, name:'Music'})`);
  await machineA.call("aila.syncNow()");
  const renameTomb = await waitUntil(async () => {
    const c = await cloudBm();
    return c.doc?.tombstones?.some((t) => t.kind === "group" && t.key === "Музыка" && t.renamedTo === "Music") || null;
  }, 30_000, 500);
  check("A → облако: переименование «Музыка» → «Music» с подсказкой renamedTo", noErr(renamed) && !!renameTomb);
  const staleMusic = await groupNamed(machineB, "Музыка");
  check("B (не синкалась): у неё ещё старое имя «Музыка»", !!staleMusic);
  const zhk = "https://zhk.example/";
  const communalB = await machineB.call(`history.groupAdd({name:'Комуналка', parentId:${staleMusic?.id}})`);
  const addedZhk = await machineB.call(`history.bookmarkAdd({url:'${zhk}', title:'ЖЭК', groupId:${communalB?.id}})`);
  await machineB.call("aila.syncNow()");
  const afterB = await waitUntil(async () => {
    const music = await groupNamed(machineB, "Music");
    const communal = await groupNamed(machineB, "Комуналка");
    return music && communal && communal.parentId === music.id ? { music, communal } : null;
  }, 20_000, 500);
  check(
    "B: подгруппа «Комуналка», созданная под старым именем родителя, жива и уехала под «Music» (прежде гибла каскадом)",
    communalB?.id > 0 && noErr(addedZhk) && !!afterB && (await groupNamed(machineB, "Музыка")) === null,
    JSON.stringify(afterB ?? (await machineB.call("history.groupList()"))),
  );
  check(
    "B: закладка «ЖЭК» осталась в «Комуналке»",
    (await memberGroups(machineB, zhk))?.includes("Комуналка") === true,
  );
  await machineA.call("aila.syncNow()");
  const onA = await waitUntil(async () => {
    const music = await groupNamed(machineA, "Music");
    const communal = await groupNamed(machineA, "Комуналка");
    return music && communal && communal.parentId === music.id;
  }, 20_000, 500);
  check(
    "A: «Комуналка» с закладкой доехала под «Music»",
    !!onA && (await memberGroups(machineA, zhk))?.includes("Комуналка") === true,
  );
  const cloudCommunal = await cloudGroup("Комуналка");
  check(
    "облако: «Комуналка» под «Music», старого имени нет",
    cloudCommunal?.parent === "Music" && (await cloudGroup("Музыка")) === null,
    JSON.stringify(cloudCommunal),
  );

  // --- 6. UI: группа с другой машины появляется в строке закладок без смены вкладки
  const barA = await machineA.chrome();
  // первый рендер строки мог не завершиться к моменту подключения — ждём папки
  const foldersBefore = await waitUntil(async () => {
    const names = await evalIn(
      barA,
      `[...document.querySelectorAll('#bmbar .bm-folder')].map((f) => (f.textContent || '').trim())`,
    );
    return names.length > 0 ? names : null;
  }, 15_000, 400);
  const okBefore = foldersBefore?.includes("Network") && !foldersBefore?.includes("ЖК");
  check("A: строка закладок жива, папки отрисованы, «ЖК» нет", okBefore === true, JSON.stringify(foldersBefore));
  const created = await machineB.call("history.groupAdd({name:'ЖК'})");
  await machineB.call("aila.syncNow()");
  await machineA.call("aila.syncNow()");
  const shown = await waitUntil(async () => {
    const names = await evalIn(
      barA,
      `[...document.querySelectorAll('#bmbar .bm-folder')].map((f) => (f.textContent || '').trim())`,
    );
    return names.includes("ЖК") ? names : null;
  }, 10_000, 300);
  check(
    "A: «ЖК» появилась в строке сразу после круга синка — событие history:changed (прежде ждала смены вкладки)",
    created?.id > 0 && !!shown,
    JSON.stringify(shown ?? (await evalIn(barA, `[...document.querySelectorAll('#bmbar .bm-folder')].map((f) => (f.textContent || '').trim())`))),
  );
  barA.close();

  // --- 7. перезапуск B: восстановленная сессия, структура на месте
  await closeMachine(machineB);
  machineB = await startMachine("B", profileB);
  const restored = await waitUntil(async () => {
    const st = await machineB.call("aila.status()");
    const hard = await groupNamed(machineB, "Hard");
    const music = await groupNamed(machineB, "Music");
    const communal = await groupNamed(machineB, "Комуналка");
    const zhkGrp = await groupNamed(machineB, "ЖК");
    return st?.loggedIn === true && hard && music && communal && zhkGrp
      ? { hard, music, communal, zhkGrp }
      : null;
  }, 60_000, 500);
  check(
    "B (перезапуск): сессия восстановлена, «Hard» в корне, «Комуналка» под «Music», «ЖК» на месте",
    !!restored && restored.hard.parentId === null && restored.communal.parentId === restored.music.id,
    JSON.stringify(restored ?? (await machineB.call("aila.status()"))),
  );
  check(
    "B (перезапуск): порядок групп и сортировка — свои (локальный выбор пережив синк)",
    !!restored && (await machineB.call("history.groupList()"))?.groups?.find?.((g) => g.name === "Music")?.sortBy === "title",
  );
} catch (e) {
  console.error("СТЕНД УПАЛ:", e?.message || e);
  exitCode = 1;
} finally {
  await closeMachine(machineB);
  await closeMachine(machineA);
  if (ailaSrv && ailaSrv.exitCode === null) {
    try {
      ailaSrv.kill();
    } catch {}
    await sleep(300);
  }
  await killPortOwner(AILA_PORT);
  if (vite) {
    try {
      await run("taskkill", ["/PID", String(vite.pid), "/T", "/F"]);
    } catch {}
  }
  // диагностика воркера — в артефакт, каталог профилей удаляем
  const logs = {};
  for (const m of [machineA, machineB]) {
    if (!m) continue;
    try {
      logs[m.name] = fs
        .readFileSync(`${m.profile}-stderr.log`, "utf8")
        .split("\n")
        .filter((l) => l.includes("[aila]"))
        .slice(-6);
    } catch {}
  }
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {}
  const failed = results.filter((r) => !r.ok).length;
  fs.writeFileSync(
    ARTIFACT,
    JSON.stringify({ at: new Date().toISOString(), exe: EXE, ok: failed === 0 && exitCode === 0, results, logs }, null, 2),
  );
  console.log(failed || exitCode ? `\nПРОВАЛ: ${failed}/${results.length} (exit ${exitCode})` : `\nOK: ${results.length}/${results.length}`);
  process.exit(failed || exitCode ? 1 : 0);
}

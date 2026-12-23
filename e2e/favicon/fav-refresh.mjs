// E2E-приёмка duopulse-310 «иконка сайта не обновляется в браузере» (жалоба
// Артёма на ERP Ai-Business http://localhost:8081/orders: иконку заменили
// 16.12, в строке закладок до января стояла старая). Диагноз: значки вкладок
// и строки закладок DuoPulse берёт не из движка WebView2, а из собственного
// кэша Core (history::favicons) — по хосту, позитив живёт 30 дней и с живой
// страницей не сверяется. Фикс: проба `<link rel=icon>` вкладки после
// загрузки и на смене заголовка (favicon::PROBE_JS) → свёртка с источником
// кэша: другой адрес (кеш-бастер) — новая иконка сразу (событие
// history:favicon_changed → строка/таб-бар перерисовываются); тот же адрес
// старше 6 ч — условный GET (304 → только время; файл заменили — новое тело).
//
// Живой CDP-прогон (паттерн e2e/bookmarks/bm-drag242.mjs: временный APPDATA,
// vite dev, собранный debug-exe) + локальный HTTP-стенд с программным PNG
// (crc32 + IHDR + IDAT; ETag/Last-Modified, условные ответы):
//   1) кэш Core прогрет иконкой v1 (красная) — чип строки И вкладка несут
//      её data-URL;
//   2) строка кэша превращена в «профиль до 310» (src/etag/lm пустые — python
//      правит duopulse.db временного профиля): сайт сменил адрес (?v=2,
//      синяя) → открытие вкладки обновляет значок вкладки И чипа строки без
//      перезапуска — регресс жалобы; в кэше — адрес и валидаторы ответа;
//   3) тот же адрес, запись свежая — сайт перекрасил файл (зелёная): сети
//      нет, значок прежний (условный запрос не раньше 6 ч);
//   4) запись состарена (updated_at − 7 ч): открытие вкладки → условный GET
//      (If-None-Match прошлого ответа) отдаёт новое тело (200) — зелёная;
//   5) снова состарена, файл не менялся: 304 — значок прежний, время записи
//      обновилось (без нового тела);
//   6) консоль без ошибок.
// Пауза HINT_COOLDOWN (60 с) между сетевыми попытками по одному адресу — фазы
// 4 и 5 ждут её (стенд идёт ~3 мин).
// Результат: e2e/favicon/fav-refresh-last-run.json (gitignore, рантайм).
//
// Запуск:  node e2e/favicon/fav-refresh.mjs [путь-к-duopulse.exe]
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const step = (s) => console.log(`-- шаг: ${s}`);
const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = process.argv[2] || path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe");
const EXE_PS = EXE.replaceAll("/", "\\");
const CDP_PORT = Number(process.env.CDP_PORT || 9249);
const HTTP_PORT = Number(process.env.E2E_310_PORT || 8944);
const LAST_RUN = path.join(ROOT, "e2e", "favicon", "fav-refresh-last-run.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, (err, stdout) => (err ? reject(err) : resolve(String(stdout).trim()))),
  );
const killOurExes = async () => {
  try {
    await run("powershell", [
      "-NoProfile",
      "-Command",
      `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -eq '${EXE_PS}' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F | Out-Null }`,
    ]);
  } catch {
    /* уже мертвы — ок */
  }
};

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok, extra });
  console.log(`${ok ? "OK" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};
const consoleLog = [];

function connect(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
    } else if (!m.id) {
      if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
        consoleLog.push("[ui] " + m.params.args.map((a) => a.value ?? a.description ?? "").join(" "));
      }
      if (m.method === "Runtime.exceptionThrown") {
        consoleLog.push("[ui] EXC: " + JSON.stringify(m.params.exceptionDetails.exception ?? {}).slice(0, 300));
      }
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
          pending.set(i, { res, rej });
          ws.send(JSON.stringify({ id: i, method, params }));
        }),
    );
  const evalIn = (expr, awaitPromise = true) =>
    send("Runtime.evaluate", { expression: expr, awaitPromise, returnByValue: true }).then((r) => {
      if (r?.exceptionDetails) {
        const d = r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "?";
        return "EXC: " + String(d).slice(0, 200);
      }
      return r?.result?.value;
    });
  return { ws, send, evalIn };
}

const waitFor = async (fn, ms, stepMs = 250) => {
  for (let end = Date.now() + ms; Date.now() < end; ) {
    const v = await fn();
    if (v) return v;
    await sleep(stepMs);
  }
  return null;
};

// --- программный PNG 8×8 одним цветом (crc32 + IHDR + IDAT + IEND) -----------
const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
const crc32 = (buf) => {
  let c = -1;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};
function png(rgb) {
  const w = 8;
  const h = 8;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0; // фильтр none
    for (let x = 0; x < w; x++) raw.set(rgb, y * (w * 3 + 1) + 1 + x * 3);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // глубина
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const COLORS = { red: [255, 0, 0], blue: [0, 80, 255], green: [0, 190, 80] };
const dataUrl = (color) => `data:image/png;base64,${png(COLORS[color]).toString("base64")}`;
const RED = dataUrl("red");
const BLUE = dataUrl("blue");
const GREEN = dataUrl("green");

// --- стенд сайта: страница с <link rel=icon> и сама иконка --------------------
const site = { linkV: 1, color: "red", etagN: 1 };
const iconHits = [];
const httpServer = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/site") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      `<html><head><title>Стенд 310</title><link rel="icon" type="image/png" href="/icon.png?v=${site.linkV}">` +
        `</head><body><h1>Иконка v${site.linkV}</h1></body></html>`,
    );
    return;
  }
  if (u.pathname === "/icon.png") {
    const inm = req.headers["if-none-match"] ?? null;
    const etag = `"e${site.etagN}"`;
    if (inm === etag) {
      iconHits.push({ v: u.searchParams.get("v"), inm, status: 304 });
      res.writeHead(304);
      res.end();
      return;
    }
    const body = png(COLORS[site.color]);
    iconHits.push({ v: u.searchParams.get("v"), inm, status: 200 });
    res.writeHead(200, {
      "Content-Type": "image/png",
      ETag: etag,
      "Last-Modified": new Date().toUTCString(),
      "Content-Length": body.length,
    });
    res.end(body);
    return;
  }
  res.writeHead(404);
  res.end("no");
});
await new Promise((r) => httpServer.listen(HTTP_PORT, "127.0.0.1", r));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "duopulse-310-fav-"));
const vite = spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore" });
for (let i = 0; i < 60; i++) {
  try {
    await fetch("http://localhost:5173/");
    break;
  } catch {
    await sleep(500);
  }
}

await killOurExes();
const app = spawn(EXE, [], {
  stdio: "ignore",
  env: {
    ...process.env,
    APPDATA: tmp,
    DUOPULSE_START_URL: "duopulse://start",
    DUOPULSE_ADBLOCK_LISTS: "",
    DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
    WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
    // WebView2-рантайм игнорирует WEBVIEW2_* env (грабли duopulse-265/VPN-CI):
    // порт CDP — через API-канал DUOPULSE_CDP_PORT
    DUOPULSE_CDP_PORT: String(CDP_PORT),
  },
});

const HOST = `127.0.0.1:${HTTP_PORT}`;
const SITE = `http://${HOST}/site`;
const dbFile = path.join(tmp, "DuoPulse", "profile", "duopulse.db");
/** Правка/чтение кэша профиля python-ом (node без sqlite): машина реального
 *  профиля Артёма воспроизводится честно — «профиль до 310» и состаренная
 *  запись получаются SQL по живой базе Core. */
const py = (code, ...args) => run("python", ["-c", code, dbFile, ...args]);
const legacyRow = () =>
  py(
    'import sqlite3,sys\nc=sqlite3.connect(sys.argv[1],timeout=15)\nc.execute("UPDATE favicons SET src=\'\',etag=\'\',lm=\'\' WHERE host=?",(sys.argv[2],))\nc.commit()',
    HOST,
  );
const ageRow = (hours) =>
  py(
    "import sqlite3,sys\nc=sqlite3.connect(sys.argv[1],timeout=15)\nc.execute(\"UPDATE favicons SET updated_at=updated_at-? WHERE host=?\",(int(sys.argv[3])*3600*1000,sys.argv[2]))\nc.commit()",
    HOST,
    String(hours),
  );
const rowInfo = () =>
  py(
    'import sqlite3,sys,json\nc=sqlite3.connect("file:"+sys.argv[1]+"?mode=ro",uri=True)\nr=c.execute("SELECT substr(data,1,30),src,etag,lm,updated_at FROM favicons WHERE host=?",(sys.argv[2],)).fetchone()\nprint(json.dumps({"data":r[0],"src":r[1],"etag":r[2],"lm":r[3],"updated_at":r[4]}))',
    HOST,
  ).then((s) => JSON.parse(s));

let ui = null;
try {
  step("ждём CDP-цель UI");
  ui = await waitFor(async () => {
    try {
      const list = await (await fetch(`http://localhost:${CDP_PORT}/json`)).json();
      return list.find((t) => t.type === "page" && /localhost:5173/.test(t.url) && !/panel=/.test(t.url)) ?? null;
    } catch {
      return null;
    }
  }, 60000);
  check("приложение поднялось (CDP-цель UI)", !!ui, ui?.url ?? "не дождались");
  if (!ui) throw new Error("нет CDP");
  ui = connect(ui.webSocketDebuggerUrl);
  await ui.send("Runtime.enable").catch(() => {});
  await waitFor(() => ui.evalIn(`document.querySelectorAll('.tab').length > 0 ? 1 : 0`, false), 15000);
  const H = `window.__duopulse.history`;
  const T = `window.__duopulse.tabs`;
  const openSite = () => ui.evalIn(`${T}.open({ url: ${JSON.stringify(SITE)} }).then(() => 1)`);
  /** Значки активной вкладки и чипа строки: data-URL атрибута src. */
  const iconsNow = () =>
    ui.evalIn(
      `(() => { const b = document.querySelector('#bmbar .bm-item:not(.bm-folder) .bm-fav'); const t = document.querySelector('.tab.active .tab-fav img'); return { bar: b ? b.getAttribute('src') : null, tab: t ? t.getAttribute('src') : null }; })()`,
      false,
    );
  const waitIcons = (want, ms) =>
    waitFor(async () => {
      const v = await iconsNow();
      return v.bar === want && v.tab === want ? v : null;
    }, ms);

  // --- 1. прогрев кэша -----------------------------------------------------------
  step("1) закладка стенд-сайта + вкладка: кэш Core прогрет иконкой v1 (красная)");
  await ui.evalIn(`${H}.bookmarkAdd(${JSON.stringify({ url: SITE, title: "Стенд 310", groupId: null })})`);
  await openSite();
  const icons1 = await waitIcons(RED, 25000);
  check(
    "1) чип строки и вкладка несут иконку v1 (красная) из кэша Core",
    !!icons1,
    JSON.stringify(icons1 ?? (await iconsNow())),
  );
  const row1 = await rowInfo();
  check(
    "1) в кэше — адрес источника и валидаторы ответа",
    row1.src === `http://${HOST}/icon.png?v=1` && row1.etag === '"e1"' && row1.lm.length > 0,
    JSON.stringify(row1),
  );

  // --- 2. профиль до 310 + сайт сменил адрес иконки (регресс жалобы) ------------
  step("2) «профиль до 310» (src пуст) + сайт сменил иконку (?v=2, синяя) — новая вкладка");
  await legacyRow();
  site.linkV = 2;
  site.color = "blue";
  site.etagN = 2;
  const claimedAt = Date.now();
  await openSite();
  const icons2 = await waitIcons(BLUE, 25000);
  check(
    "2) значок вкладки И чипа строки сменились на v2 без перезапуска (жалоба Артёма)",
    !!icons2,
    JSON.stringify(icons2 ?? (await iconsNow())),
  );
  const row2 = await rowInfo();
  check(
    "2) кэш перезаписан: адрес v2 и валидаторы нового ответа",
    row2.src === `http://${HOST}/icon.png?v=2` && row2.etag === '"e2"',
    JSON.stringify(row2),
  );

  // --- 3. тот же адрес, запись свежая: сайт перекрасил файл ----------------------
  step("3) тот же адрес, запись свежая — файл перекрашен (зелёная): сети быть не должно");
  const hits3 = iconHits.length;
  site.color = "green";
  site.etagN = 3;
  await openSite();
  await sleep(4000);
  const icons3 = await iconsNow();
  check(
    "3) значок прежний (синий), запросов иконки не было — условный запрос не раньше 6 ч",
    icons3.tab === BLUE && icons3.bar === BLUE && iconHits.length === hits3,
    JSON.stringify({ icons: icons3, hits: iconHits.length - hits3 }),
  );

  // --- 4. запись состарена: условный GET отдаёт новое тело ------------------------
  step("4) запись состарена (−7 ч) — условный GET: файл менялся → 200, зелёная");
  const waitCooldown = async (since, label) => {
    const left = 61000 - (Date.now() - since);
    if (left > 0) {
      console.log(`   пауза HINT_COOLDOWN ${label}: ${Math.round(left / 1000)} с`);
      await sleep(left);
    }
  };
  await waitCooldown(claimedAt, "(после фазы 2)");
  await ageRow(7);
  const claimedAt4 = Date.now();
  await openSite();
  const icons4 = await waitIcons(GREEN, 25000);
  check(
    "4) значок вкладки и чипа — зелёная (новое тело по тому же адресу)",
    !!icons4,
    JSON.stringify(icons4 ?? (await iconsNow())),
  );
  const hit4 = iconHits.at(-1);
  check(
    "4) запрос был условным (If-None-Match прошлого ответа) и получил 200",
    hit4?.inm === '"e2"' && hit4?.status === 200,
    JSON.stringify(hit4),
  );

  // --- 5. запись состарена, файл не менялся: 304 --------------------------------
  step("5) запись состарена снова, файл тот же — 304: значок прежний, время обновилось");
  await waitCooldown(claimedAt4, "(после фазы 4)");
  await ageRow(7);
  const before5 = await rowInfo(); // состаренное значение — точка отсчёта «время обновилось»
  const hits5 = iconHits.length;
  await openSite();
  await sleep(5000);
  const icons5 = await iconsNow();
  const after5 = await rowInfo();
  const hit5 = iconHits[hits5];
  check(
    "5) значок прежний (зелёная), условный запрос ответил 304 — нового тела не было",
    icons5.tab === GREEN && icons5.bar === GREEN && hit5?.inm === '"e3"' && hit5?.status === 304,
    JSON.stringify({ icons: icons5, hit: hit5 }),
  );
  check(
    "5) время записи обновлено (без нового тела) — следующая перепроверка через 6 ч",
    after5.updated_at > before5.updated_at + 6 * 3600 * 1000,
    `updated_at ${before5.updated_at} → ${after5.updated_at}`,
  );

  // --- 6. консоль ---------------------------------------------------------------
  check("6) консоль UI без ошибок", consoleLog.length === 0, consoleLog.slice(0, 3).join(" | "));
} catch (e) {
  check("стенд завершился без падения", false, String(e));
} finally {
  try { app.kill(); } catch {}
  try { vite.kill(); } catch {}
  try { httpServer.close(); } catch {}
  await killOurExes();
  await run("taskkill", ["/PID", String(vite.pid), "/T", "/F"]).catch(() => {});
  await run("taskkill", ["/PID", String(app.pid), "/T", "/F"]).catch(() => {});
  await sleep(800);
  for (let i = 0; i < 3; i++) {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
      break;
    } catch {
      await sleep(700);
    }
  }
}

if (consoleLog.length) {
  console.log("\nКонсоль приложения (ошибки):");
  for (const line of consoleLog) console.log("  " + line);
}
const failed = results.filter((r) => !r.ok);
console.log(`\nИтог: ${results.length - failed.length}/${results.length} проверок прошло`);
fs.writeFileSync(
  LAST_RUN,
  JSON.stringify({ when: new Date().toISOString(), results, consoleErrors: consoleLog }, null, 2),
);
if (failed.length) {
  console.log("Провалены:\n" + failed.map((r) => `  ${r.name} — ${r.extra}`).join("\n"));
  process.exitCode = 1;
}

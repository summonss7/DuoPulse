// e2e/downloads/gmail-attach-smoke.mjs — стенд ЗАГРУЗКИ ВЛОЖЕНИЙ ПОЧТЫ
// (карточка duopulse-284, жалоба «в Gmail не качаются вложения — клик
// молчит, чувство что висит на анализе вирусов; через Chrome качается»).
// Гипотезы по механике Gmail: кнопка «Скачать» у вложения — якорь
// target="_blank" на mail.google.com/?view=att…, ответ — цепочка
// редиректов с Content-Disposition: attachment; «опасные» файлы идут
// через интерстишл «Проверка на вирусы» (страница-спиннер, JS сам
// уходит на конечный URL загрузки). DuoPulse перехватывает
// NewWindowRequested (Handled=true, фоновая вкладка) — вопрос, доезжает
// ли DownloadStarting до файла, если запрос на загрузку пришёл из
// _blank-окна, и не остаётся ли вкладка-интерстишл висеть.
//
// Запуск: node e2e/downloads/gmail-attach-smoke.mjs [путь-к-duopulse.exe]
// (до запуска: cargo build — правки Core в тесте; UI debug-exe — vite 5173).
// Проверки (15): контрольный прямой якорь (duopulse-158 регресс); якорь
// target="_blank" (кнопка Gmail) — файл доезжает в каталог загрузок;
// window.open — тот же вопрос; интерстишл вируса в _blank-окне и window.open
// интерстишл — скачивание срабатывает после JS-редиректа; «опасный» .exe;
// кириллическое имя; лишние about:blank-вкладки (попапы закрываются сами);
// filedl.status видит все старты; sandbox-фреймы без allow-downloads —
// патч дописывает токены и ПЕРЕЗАПУСКАЕТ кадр (снапшот песочницы движок
// снимает при старте навигации — правка одного атрибута не действует):
// прямая ссылка, target=_blank (попап качает и закрывается сам) и
// ДИНАМИЧЕСКАЯ вставка кадра — механика предпросмотра Gmail (проектор
// добавляется по клику, перезапуск отменяет ещё не начатую навигацию).
//
// duopulse-343: загрузка ПЕРВЫМ переходом новой вкладки (target=_blank /
// window.open при отложенном старте duopulse-337) — WebView2 завершает такую
// навигацию CONNECTION_ABORTED, а DownloadStarting приходит позже (когда
// тело пошло); страница ошибки закрывала webview до старта загрузки: файл
// гиб или уходил путём WebView2 по умолчанию в системный «Загрузки». Фикс
// Core: ответ документа attachment помечает навигацию (страницы ошибки нет,
// попап без документа закрывается по старту загрузки). Проверки 14–15 —
// системный «Загрузки» чист (файлы с суффиксом прогона) и таблица загрузок
// WebView2 профиля стенда — только каталог DuoPulse.
// Результат — e2e/downloads/gmail-attach-last-run.json (gitignore,
// рантайм-артефакт). Каталог загрузок — песочница (settings.json в
// подменённом APPDATA), в системный Downloads ничего не пишем.
// Чистка — деревом: taskkill /T на vite и exe (грабли карточки 239).

import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXE = process.argv[2] || path.join(ROOT, "src-tauri", "target", "debug", "duopulse.exe");
const CDP_PORT = Number(process.env.DUOPULSE_CDP_PORT || 9243);
const LAST_RUN = path.join(ROOT, "e2e", "downloads", "gmail-attach-last-run.json");
const RUN = Date.now().toString(36); // уникальные имена файлов на прогон

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (cmd, args) =>
  new Promise((r) => {
    const p = spawn(cmd, args, { stdio: "ignore" });
    p.on("exit", () => r());
  });

const results = [];
const raw = {};
const check = (name, ok, extra = "") => {
  results.push({ name, ok: !!ok, extra });
  console.log(`${ok ? "OK" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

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
    }
  };
  const open = new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  return {
    ws,
    opened: open,
    send(method, params) {
      return open.then(
        () =>
          new Promise((res, rej) => {
            const mid = ++id;
            pending.set(mid, { res, rej });
            ws.send(JSON.stringify({ id: mid, method, params }));
          }),
      );
    },
    close() {
      try {
        ws.close();
      } catch {
        /* уже закрыт */
      }
    },
  };
}

const evalIn = async (c, expression) =>
  (await c.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }))?.result?.value;

const waitUntil = async (fn, timeoutMs = 30_000, stepMs = 300) => {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) return null;
    await sleep(stepMs);
  }
};

const cdpTargets = async (port) => {
  for (;;) {
    try {
      return await (await fetch(`http://localhost:${port}/json`)).json();
    } catch {
      await sleep(500);
    }
  }
};

async function findTarget(port, predicate, timeoutMs = 90_000) {
  const t0 = Date.now();
  for (;;) {
    for (const t of await cdpTargets(port)) {
      if (t.type !== "page") continue;
      const c = connect(t.webSocketDebuggerUrl);
      try {
        await Promise.race([c.opened, sleep(3000)]);
        if (await evalIn(c, predicate)) return c;
      } catch {
        /* цель ещё не готова / мёртвая — пробуем следующую */
      }
      c.close();
    }
    if (Date.now() - t0 > timeoutMs) throw new Error("цель не найдена: " + predicate);
    await sleep(700);
  }
}

async function clickSel(c, sel) {
  const rect = await evalIn(
    c,
    `(() => { const el = document.querySelector('${sel}'); if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`,
  );
  if (!rect) throw new Error("клик: элемент не найден " + sel);
  await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rect.x, y: rect.y });
  for (const type of ["mousePressed", "mouseReleased"]) {
    await c.send("Input.dispatchMouseEvent", { type, x: rect.x, y: rect.y, button: "left", clickCount: 1 });
  }
  return rect;
}

// --- локальный HTTP-стенд -------------------------------------------------------

const BODY = Buffer.alloc(300 * 1024, 7); // 300 КБ предсказуемого мусора
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  const n = u.searchParams.get("n") || "x.bin";
  if (u.pathname === "/" || u.pathname === "/index.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><meta charset=utf-8><body style="font:20px sans-serif">
<p>dp284 стенд механик Gmail</p>
<p><a id="a-plain" href="/att?n=plain-${RUN}.bin" style="display:block;padding:14px">plain — прямой якорь</a></p>
<p><a id="a-blank" href="/att?n=blank-${RUN}.bin" target="_blank" rel="noopener" style="display:block;padding:14px">blank — target=_blank (кнопка Gmail)</a></p>
<p><button id="b-open" style="display:block;padding:14px">window.open — загрузка</button></p>
<p><a id="a-scan" href="/scan?n=scan-${RUN}.bin" target="_blank" rel="noopener" style="display:block;padding:14px">scan — «проверка на вирусы» в _blank</a></p>
<p><button id="b-scan-open" style="display:block;padding:14px">window.open — интерстишл вируса</button></p>
<p><a id="a-exe" href="/att?n=dp284-setup-${RUN}.exe" style="display:block;padding:14px">exe — «опасный» тип файла (GitHub-кейс qpdf)</a></p>
<p><a id="a-cyrl" href="/att?n=${encodeURIComponent(`відповідь суду ${RUN}.bin`)}" target="_blank" rel="noopener" style="display:block;padding:14px">кириллица — как имена вложений Gmail (_blank)</a></p>
<iframe id="fr-nodl" src="/frame?n=sandbox-nodl-${RUN}.bin" sandbox="allow-same-origin allow-scripts" style="display:block;width:90%;height:80px;border:2px solid red"></iframe>
<iframe id="fr-dl" src="/frame?n=sandbox-dl-${RUN}.bin" sandbox="allow-same-origin allow-scripts allow-downloads" style="display:block;width:90%;height:80px;border:2px solid green"></iframe>
<iframe id="fr-nodl-blank" src="/frame?n=sandbox-nodl-blank-${RUN}.bin&blank=1" sandbox="allow-same-origin allow-scripts" style="display:block;width:90%;height:80px;border:2px solid orange"></iframe>
  <script>
    document.getElementById('b-open').addEventListener('click', () => window.open('/att?n=opened-${RUN}.bin'));
    document.getElementById('b-scan-open').addEventListener('click', () => window.open('/scan?n=scanopen-${RUN}.bin'));
    window.__dp284addDyn = (n) => { const f = document.createElement('iframe'); f.id = 'fr-dyn'; f.setAttribute('sandbox', 'allow-same-origin allow-scripts'); f.setAttribute('src', '/frame?n=' + encodeURIComponent(n)); f.style.cssText = 'display:block;width:90%;height:80px;border:2px solid blue'; document.body.appendChild(f); };
  </script>`);
    return;
  }
  if (u.pathname === "/att") {
    // цепочка редиректов Gmail: view=att → doc-XX.googleusercontent.com
    res.writeHead(302, { location: `/file?n=${encodeURIComponent(n)}` });
    res.end();
    return;
  }
  if (u.pathname === "/file") {
    // RFC 5987: кириллица как filename* (ASCII-фолбэк в filename=)
    const ascii = n.replace(/[^\x20-\x7e]/g, "_");
    const star = encodeURIComponent(n);
    res.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${star}`,
    });
    res.end(BODY);
    return;
  }
  if (u.pathname === "/frame") {
    // страница-заглушка для sandbox-фрейма: якорь загрузки (+ target=_blank)
    const blank = u.searchParams.get("blank") === "1";
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><meta charset=utf-8><body style="font:16px sans-serif">
фрейм-заглушка
<a id="a-in-frame" href="/att?n=${n}"${blank ? ' target="_blank"' : ""} style="display:inline-block;padding:10px">скачать из фрейма</a>
<script>window.__dp284frame = true;</script></body>`);
    return;
  }
  if (u.pathname === "/scan") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><meta charset=utf-8><body><p>Проверка на вирусы…</p>
<script>window.__dp284scan = true; setTimeout(() => { location.href = '/att?n=${n}'; }, 1200);</script></body>`);
    return;
  }
  res.writeHead(404);
  res.end("no");
});

let HTTP_PORT = 8935;
await new Promise((res, rej) => {
  server.on("error", (e) => (e.code === "EACCES" || e.code === "EADDRINUSE") && rej(e));
  server.listen(HTTP_PORT, "127.0.0.1", res);
}).catch(async () => {
  for (HTTP_PORT = 8936; HTTP_PORT < 8960; HTTP_PORT++) {
    try {
      await new Promise((res, rej) => {
        server.once("error", rej);
        server.listen(HTTP_PORT, "127.0.0.1", res);
      });
      return;
    } catch {
      /* следующий порт */
    }
  }
  throw new Error("нет свободного порта 8935..8959");
});

// --- песочница и запуск -----------------------------------------------------------

// чистка прошлых прогонов: только НАШ exe (Артём может держать свой DuoPulse)
const EXE_PS = EXE.replace(/\\/g, "\\");
await run("powershell", [
  "-NoProfile",
  "-Command",
  `Get-CimInstance Win32_Process -Filter "Name='duopulse.exe'" | Where-Object { $_.ExecutablePath -eq '${EXE_PS}' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F }`,
]).catch(() => {});

const tmp = fs.mkdtempSync(path.join(process.env.TEMP || "/tmp", "duopulse-284-"));
const dlDir = path.join(tmp, "downloads");
fs.mkdirSync(dlDir, { recursive: true });
// каталог загрузок — песочница (resolve_dir: настройка → иначе системный
// Downloads, а в системный писать тестами нельзя)
fs.mkdirSync(path.join(tmp, "DuoPulse", "profile"), { recursive: true });
fs.writeFileSync(
  path.join(tmp, "DuoPulse", "profile", "settings.json"),
  JSON.stringify({ downloads: { dir: dlDir }, settingsVersion: 3 }),
);

const vite = spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore" });
const appEnv = {
  ...process.env,
  APPDATA: tmp,
  DUOPULSE_ADBLOCK_LISTS: "",
  DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
  DUOPULSE_CDP_PORT: String(CDP_PORT),
  WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview2-data"),
};
const app = spawn(EXE, [], { stdio: "ignore", env: appEnv });

let uiWs = null;
let standWs = null;
try {
  uiWs = await findTarget(CDP_PORT, `typeof window.__duopulse?.tabs?.open === 'function'`);
  await evalIn(uiWs, `window.__duopulse.tabs.open({ url: "http://127.0.0.1:${HTTP_PORT}/" })`);
  standWs = await findTarget(
    CDP_PORT,
    `location.origin === 'http://127.0.0.1:${HTTP_PORT}' && !!document.getElementById('a-plain')`,
  );

  const filedlStatus = () =>
    evalIn(uiWs, `window.__duopulse.filedl ? window.__duopulse.filedl.status() : window.__TAURI_INTERNALS__.invoke('filedl_status')`);
  const tabsList = () => evalIn(uiWs, `window.__duopulse.tabs.list()`);
  const fileOf = (n) => {
    try {
      const st = fs.statSync(path.join(dlDir, n));
      return st.size;
    } catch {
      return null;
    }
  };
  // ждём файл (или его .crdownload) нужного размера
  const waitFile = (n) =>
    waitUntil(() => {
      const s = fileOf(n);
      if (s !== null && s >= BODY.length) return s;
      const cr = fileOf(n + ".crdownload");
      if (cr !== null) return null; // качается — ещё не готово
      return null;
    }, 20_000, 400);

  raw.initialTabs = await tabsList();

  // --- 1. контроль: прямой якорь (duopulse-158) ---------------------------------
  await clickSel(standWs, "#a-plain");
  const plainSize = await waitFile(`plain-${RUN}.bin`);
  raw.plain = {
    size: plainSize,
    filedl: await filedlStatus(),
  };
  check("контроль: прямой якорь — файл 300 КБ в каталоге загрузок", plainSize === BODY.length, plainSize ?? "не появился");

  // --- 2. target=_blank — кнопка «Скачать» Gmail --------------------------------
  const tabsBefore = (await tabsList()).tabs?.length ?? -1;
  await clickSel(standWs, "#a-blank");
  const blankSize = await waitFile(`blank-${RUN}.bin`);
  const blankTabs = await tabsList();
  raw.blank = {
    tabsBefore,
    size: blankSize,
    tabsAfter: blankTabs,
    filedl: await filedlStatus(),
  };
  check(
    "target=_blank (кнопка Gmail): файл скачался в каталог загрузок",
    blankSize === BODY.length,
    blankSize ?? "файл не появился",
  );

  // --- 3. window.open — альтернативный путь Gmail --------------------------------
  await clickSel(standWs, "#b-open");
  const openedSize = await waitFile(`opened-${RUN}.bin`);
  raw.opened = { size: openedSize, filedl: await filedlStatus() };
  check("window.open: файл скачался", openedSize === BODY.length, openedSize ?? "файл не появился");

  // --- 4. интерстишл «проверка на вирусы» в _blank-окне ---------------------------
  await clickSel(standWs, "#a-scan");
  const scanSize = await waitFile(`scan-${RUN}.bin`);
  const scanTabs = await tabsList();
  raw.scan = { size: scanSize, tabsAfter: scanTabs, filedl: await filedlStatus() };
  check(
    "интерстишл вируса (_blank → спиннер → JS-редирект на attachment): файл скачался",
    scanSize === BODY.length,
    scanSize ?? "файл не появился (застрял на анализе вирусов?)",
  );

  // --- 5. window.open интерстишл --------------------------------------------------
  await clickSel(standWs, "#b-scan-open");
  const scanOpenSize = await waitFile(`scanopen-${RUN}.bin`);
  raw.scanopen = { size: scanOpenSize, filedl: await filedlStatus() };
  check("window.open интерстишл вируса: файл скачался", scanOpenSize === BODY.length, scanOpenSize ?? "файл не появился");

  // --- 6. «опасный» тип файла (.exe) — кейс qpdf с GitHub из живого профиля ----
  await clickSel(standWs, "#a-exe");
  await sleep(6000);
  const exeFiles = fs.readdirSync(dlDir).filter((f) => f.startsWith("dp284-setup"));
  const exeSize = exeFiles.length ? fs.statSync(path.join(dlDir, exeFiles[0])).size : null;
  const exeFiledl = (await filedlStatus()).files?.filter((f) => /dp284-setup/.test(f.fileName)) || [];
  raw.exe = { exeFiles, exeSize, exeFiledl };
  check(
    "exe (danger-тип): файл скачался (в Chrome — предупреждение, но качается)",
    exeSize === BODY.length,
    exeSize ?? `не появился; filedl: ${exeFiledl.map((f) => `${f.state}/${f.received}`).join(",") || "пусто"}`,
  );

  // --- 6b. кириллическое имя вложения (как у документов суда в Gmail) ------------
  await clickSel(standWs, "#a-cyrl");
  const cyrlSize = await waitFile(`відповідь суду ${RUN}.bin`);
  raw.cyrl = { cyrlSize, filedl: await filedlStatus() };
  check("кириллическое имя (_blank): файл скачался", cyrlSize === BODY.length, cyrlSize ?? "не появился");

  // --- 7. мусорные вкладки после конвертации навигаций в загрузки -----------------
  // 700 мс паузы: авто-закрытие попапа (note_popup_download) идёт с задержкой
  await sleep(700);
  const finalTabs = await tabsList();
  const blankTabsLeft = (finalTabs.tabs ?? []).filter(
    (t) => !t.url || t.url === "about:blank",
  );
  raw.finalTabs = finalTabs;
  check(
    "хвостов about:blank после загрузок нет (попапы закрываются сами, как Chrome)",
    blankTabsLeft.length === 0,
    `${blankTabsLeft.length}: ${blankTabsLeft.map((t) => t.url).join(", ")}`,
  );

  // --- 8. filedl.status видел все старты (индикатор навбара) ----------------------
  const st = await filedlStatus();
  const names = (st.files ?? []).map((f) => f.fileName);
  const expected = [
    `plain-${RUN}.bin`,
    `blank-${RUN}.bin`,
    `opened-${RUN}.bin`,
    `scan-${RUN}.bin`,
    `scanopen-${RUN}.bin`,
    `dp284-setup-${RUN}.exe`,
    `відповідь суду ${RUN}.bin`,
  ];
  const missing = expected.filter((e) => !names.includes(e));
  raw.filedlNames = names;
  check("filedl.status: все 7 загрузок зарегистрированы (индикатор навбара)", missing.length === 0, missing.join(", "));

  // --- 9–11. sandbox-фреймы: гипотеза предпросмотра Gmail (projector) --------------
  // Кнопка «Скачать» в предпросмотре вложения живёт в iframe с sandbox;
  // Chromium блокирует загрузку из фрейма без allow-downloads (в Chrome —
  // индикатор «заблокированная загрузка» с «Скачать всё равно»; в WebView2 —
  // молча). Жмём через contentDocument (same-origin).
  // ВАЖНО (грабля, вскрыта пробником 18.12): клик ОБЯЗАН быть «доверенным»
  // (CDP Input.dispatchMouseEvent по координатам якоря кадра), НЕ
  // el.click(): синтетический клик = «автоматическая загрузка» — WebView2
  // тихо гасит ВСЕ автоматические загрузки ПОСЛЕ ПЕРВОЙ на страницу
  // (тишинг MultipleAutomaticDownloads Chrome; UI-разрешения в WebView2
  // нет — в живом браузере пользователь видит запрос «скачать несколько
  // файлов»). Реальный жест (мышь/клавиша) лимита не задевает — потому
  // живой Gmail не страдает; стенд с el.click() видел ложно-красные фазы
  // (первая авто-загрузка страницы проходила, остальные молча умирали,
  // даже топ-документные — пробник dp284 с el.click() по топу).
  const clickInFrame = async (frameId) => {
    const pt = await evalIn(
      standWs,
      `(() => { const f = document.getElementById('${frameId}'); if (!f) return null; f.scrollIntoView({ block: 'center' }); const a = f.contentDocument && f.contentDocument.getElementById('a-in-frame'); if (!a) return null; const fr = f.getBoundingClientRect(); const ar = a.getBoundingClientRect(); return { x: Math.round(fr.x + ar.x + ar.width / 2), y: Math.round(fr.y + ar.y + ar.height / 2) }; })()`,
    );
    if (!pt) return false;
    await standWs.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y });
    for (const type of ["mousePressed", "mouseReleased"]) {
      await standWs.send("Input.dispatchMouseEvent", { type, x: pt.x, y: pt.y, button: "left", clickCount: 1 });
    }
    return true;
  };
  const tabsCount = async () => (await tabsList()).tabs?.length ?? 0;
  // тоггл перезапуска кадра (duopulse-284) оставляет переходный about:blank:
  // ждём якорь, даём навигациям осесть, подтверждаем якорь в ФИНАЛЬНОМ документе
  const awaitFrame = async (frameId) => {
    await waitUntil(() => evalIn(standWs, `!!document.getElementById('${frameId}')?.contentDocument?.getElementById('a-in-frame')`));
    await sleep(900);
    await waitUntil(() => evalIn(standWs, `!!document.getElementById('${frameId}')?.contentDocument?.getElementById('a-in-frame')`));
  };

  // 9. sandbox БЕЗ allow-downloads (прямая ссылка из фрейма)
  const sandboxAttrs = await evalIn(
    standWs,
    `(() => ['fr-nodl','fr-dl','fr-nodl-blank'].map(i => document.getElementById(i)?.getAttribute('sandbox')) )()`,
  );
  const bundleAlive = await evalIn(standWs, `typeof window.__DUOPULSE_SANDBOX_DL__ === 'boolean'`);
  await awaitFrame("fr-nodl");
  const nodlClicked = await clickInFrame("fr-nodl");
  const nodlSize = await waitFile(`sandbox-nodl-${RUN}.bin`);
  const nodlFiledl = (await filedlStatus()).files?.filter((f) => /sandbox-nodl-/.test(f.fileName)) || [];
  raw.sandboxNodl = { sandboxAttrs, bundleAlive, clicked: nodlClicked, nodlSize, nodlFiledl };
  check(
    "sandbox-фрейм без allow-downloads (токены + перезапуск кадра): загрузка доезжает",
    nodlSize === BODY.length,
    nodlSize ?? "молчаливый блок — снапшот песочницы не переснят",
  );

  // 10. sandbox С allow-downloads (контроль: флаг разрешает; патч кадр
  // не трогает — сайт сам выдал токен)
  await awaitFrame("fr-dl");
  raw.sandboxDlState = await evalIn(
    standWs,
    `(() => { const d = document.getElementById('fr-dl')?.contentDocument; return d ? d.readyState + ' ' + d.URL : 'no-doc'; })()`,
  );
  raw.sandboxDlClicked = await clickInFrame("fr-dl");
  const dlSize = await waitFile(`sandbox-dl-${RUN}.bin`);
  raw.sandboxDl = { dlSize };
  check("sandbox-фрейм с allow-downloads: файл скачался", dlSize === BODY.length, dlSize ?? "не появился");

  // 11. sandbox без allow-downloads + target=_blank (попап из фрейма —
  // «Скачать» Gmail уходит в новую вкладку: allow-popups/escape + попап
  // качает и закрывается сам, note_popup_download)
  const tabsBeforeSb = await tabsCount();
  await awaitFrame("fr-nodl-blank");
  await clickInFrame("fr-nodl-blank");
  const sbBlankSize = await waitFile(`sandbox-nodl-blank-${RUN}.bin`);
  await sleep(1500); // авто-закрытие попапа — 500 мс после старта загрузки
  const tabsAfterSb = await tabsCount();
  raw.sandboxBlank = { sbBlankSize, tabsBeforeSb, tabsAfterSb };
  check(
    "sandbox-фрейм target=_blank: попап качает файл и закрывается сам",
    sbBlankSize === BODY.length && tabsAfterSb === tabsBeforeSb,
    `файл: ${sbBlankSize ?? "нет"}, вкладок: ${tabsBeforeSb}→${tabsAfterSb}`,
  );

  // 12. ДИНАМИЧЕСКАЯ вставка sandbox-кадра — механика предпросмотра Gmail
  // (проектор добавляется JS по клику уже после загрузки страницы): патч
  // должен встать ДО старта навигации кадра — перезапуск отменяет ещё не
  // начатую навигацию, кадр грузится один раз и уже с токенами.
  await evalIn(standWs, `window.__dp284addDyn('sandbox-dyn-${RUN}.bin')`);
  await awaitFrame("fr-dyn");
  const dynSandbox = await evalIn(standWs, `document.getElementById('fr-dyn').getAttribute('sandbox')`);
  await clickInFrame("fr-dyn");
  const dynSize = await waitFile(`sandbox-dyn-${RUN}.bin`);
  raw.sandboxDyn = { dynSandbox, dynSize };
  check(
    "динамический sandbox-кадр (вставка предпросмотра Gmail по клику): файл скачался",
    dynSize === BODY.length,
    dynSize ?? `не появился; sandbox: ${dynSandbox}`,
  );

  // --- 14. системный «Загрузки» чист (duopulse-343) -------------------------------
  // До правки: первый переход фоновой вкладки (target=_blank/window.open при
  // отложенном старте duopulse-337) завершался CONNECTION_ABORTED, страница
  // ошибки закрывала webview до DownloadStarting — загрузка уходила путём
  // WebView2 по умолчанию в системный каталог, мимо менеджера.
  const sysDl = path.join(process.env.USERPROFILE || process.env.HOME, "Downloads");
  let sysStray = [];
  try {
    sysStray = fs.readdirSync(sysDl).filter((f) => f.includes(RUN));
  } catch {
    /* системного каталога нет — чисто */
  }
  raw.sysStray = sysStray;
  check("системный «Загрузки» чист: файлы прогона не пишутся мимо каталога DuoPulse", sysStray.length === 0, sysStray.join(", "));
} catch (e) {
  results.push({ name: "стенд упал", ok: false, extra: String(e?.stack || e) });
  console.error("СТЕНД УПАЛ:", e);
} finally {
  server.close();
  const killTree = (target) =>
    run("powershell", [
      "-NoProfile",
      "-Command",
      `Get-CimInstance Win32_Process -Filter "${target}" | ForEach-Object { taskkill /PID $_.ProcessId /T /F }`,
    ]);
  await killTree(`Name='duopulse.exe' And ExecutablePath='${EXE_PS}'`).catch(() => {});
  await killTree("Name='node.exe' And CommandLine LIKE '%vite%'").catch(() => {});
  app.kill();
  vite.kill();
  await sleep(2500);
  // таблица загрузок WebView2 песочницы: как Chromium записал прогон
  // (state/danger/interrupt — сверка с живым профилем duopulse-284)
  try {
    const { execFileSync } = await import("node:child_process");
    const hist = path.join(appEnv.WEBVIEW2_USER_DATA_FOLDER, "EBWebView", "Default", "History");
    const out = execFileSync(
      "python",
      [
        "-c",
        `import sqlite3,sys,shutil,tempfile,os,json
src=sys.argv[1]; tmp=os.path.join(tempfile.gettempdir(),'dp284-hist-copy.db')
shutil.copyfile(src,tmp)
con=sqlite3.connect(tmp)
rows=con.execute("select target_path,received_bytes,total_bytes,state,interrupt_reason,danger_type,original_mime_type from downloads order by start_time").fetchall()
urls=con.execute("select url from urls order by id").fetchall()
vis=con.execute("select u.url,v.visit_time from visits v join urls u on u.id=v.url order by v.id").fetchall()
print(json.dumps({'downloads':[{'path':(r[0] or ''),'recv':r[1],'total':r[2],'state':r[3],'interrupt':r[4],'danger':r[5],'mime':r[6]} for r in rows],'urls':[u[0] for u in urls],'visits':[u[0] for u in vis]},ensure_ascii=False))`,
        hist,
      ],
      { encoding: "utf8" },
    );
    raw.webview2Downloads = JSON.parse(out);

    // duopulse-343: каждая загрузка профиля стенда — в песочнице (каталог
    // DuoPulse); системный «Загрузки» — путь WebView2 по умолчанию, мимо
    // менеджера (до правки туда уходили blank-/opened-файлы прогона)
    const inSandbox = (p) =>
      path.resolve(p).toLowerCase().startsWith(path.resolve(dlDir).toLowerCase() + path.sep);
    const stray = (raw.webview2Downloads.downloads || []).filter((d) => !inSandbox(d.path));
    check(
      "таблица загрузок WebView2: ни одна не ушла путём по умолчанию (все файлы — каталог DuoPulse)",
      stray.length === 0,
      stray.map((d) => d.path).join(", "),
    );
    console.log("WebView2 downloads:", out.trim());
  } catch (e) {
    raw.webview2DownloadsError = String(e);
  }
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* webview2 может держать файлы — оставим %TEMP%-хвост, чистка старых */
  }
}

  // итог — в конце: журнал WebView2 ниже добавляет проверку 15 (duopulse-343)
  raw.results = results;
  fs.writeFileSync(LAST_RUN, JSON.stringify(raw, null, 2));
  console.log("результат:", LAST_RUN);


const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `FAIL: ${failed}` : "ALL OK");
process.exit(failed ? 1 : 0);

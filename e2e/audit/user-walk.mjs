#!/usr/bin/env node
// DuoPulse — стенд ПОЛЬЗОВАТЕЛЬСКОГО ПРОХОДА по десктопу (карточка duopulse-321,
// этапы 2/4 и 3/4 — «представь, что ты пользователь, и прошёл по всем разделам»).
// Релизный exe (UI вшит, vite не нужен; по умолчанию src-tauri/target/release/
// duopulse.exe — копируется в %TEMP%, чтобы чистка других стендов его не гасила)
// + CDP (порт 9285, env DUOPULSE_WALK_CDP_PORT) + локальный HTTP-стенд (8985).
// Что делает:
//   A. Разделы: стартовая вкладка с хромом, внутренние страницы duopulse://
//      (newtab/start/history/settings/passwords/apps/diagnostics/incognito) —
//      скриншот, lint вёрстки (безымянные кнопки, мелкие цели < 24 px, обрезанный
//      текст, горизонтальное переполнение), ошибки консоли/исключения, заголовок.
//   B. Хром: инвентарь контролов, подсказки омнибокса (ввод → панель suggest),
//      звезда закладки, «новая вкладка»/«закрыть» с клавиатуры, узкое (720) и
//      широкое (1600) окно.
//   C. Память: циклы «6 тяжёлых вкладок → закрыть» ×4 + финал через 30 с — дерево
//      процессов duopulse.exe+msedgewebview2 (рабочий набор, private, дескрипторы,
//      число процессов) и JS-куча UI-webview после GC. Утечка = «после закрытия»
//      растёт от цикла к циклу и не возвращается к базовой линии.
//   D. CSP (duopulse-341): security.csp tauri.conf.json Tauri доставляет ЗАГОЛОВКОМ ответа
//      tauri-протокола каждому .html app-origin — на релизной сборке (tauri build, вшитый
//      дист) это UI-webview, внутренние страницы (page-*) и панели хрома; в dev (страницу
//      отдаёт vite) политика не доставляется — проверки CSP тогда пропускаются. На цели
//      стоит слушатель securitypolicyviolation на НОВЫЙ документ (addScriptToEvaluateOnNewDocument
//      + перезагрузка: события до подписки страница не хранит), отказы читаются и из консоли
//      (Log.entryAdded, source «security»). Разделы: + docs (просмотрщик .docx: docx-preview
//      и режим правки mammoth) и viewsource; панели: suggest, star, меню/прокси/VPN.
//      Проверки: «CSP применён» (инлайн-скрипт тестовой вставки и inline-обработчик не
//      исполняются, блокировка подписана событиями script-src), «заголовок CSP доставлен
//      документам внутренних страниц», «нет нарушений на разделах». Красная проверка —
//      код выхода 1. A/B: exe с csp: null (2.0.28) — краснеют три (применён, подпись блокировки, заголовок), «нет нарушений» остаётся зелёной.
// Скриншоты — %TEMP%/duopulse-321/walk/*.png. Результат —
// e2e/audit/user-walk-last-run.json (gitignore, рантайм-артефакт).
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Синхронная пауза (Node без sleepSync): Atomics.wait в главном потоке. */
const sleepSync = (ms) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const EXE_SRC = process.env.DUOPULSE_WALK_EXE || path.join(ROOT, "src-tauri", "target", "release", "duopulse.exe");
const CDP_PORT = Number(process.env.DUOPULSE_WALK_CDP_PORT || 9285);
const HTTP_PORT = Number(process.env.DUOPULSE_WALK_HTTP_PORT || 8985);
const OUT_DIR = path.join(os.tmpdir(), "duopulse-321", "walk");
const RESULT = path.join(ROOT, "e2e", "audit", "user-walk-last-run.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const started = new Date().toISOString();

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Set();
    this.ws.onmessage = (ev) => {
      const m = JSON.parse(typeof ev.data === "string" ? ev.data : "");
      if (m.id) {
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        if (m.error) p.rej(new Error(m.error.message));
        else p.res(m.result);
      } else {
        for (const l of this.listeners) l(m);
      }
    };
  }
  static async open(url, timeoutMs = 8000) {
    const c = new CDP(url);
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error("ws open timeout")), timeoutMs);
      c.ws.onopen = () => { clearTimeout(t); res(); };
      c.ws.onerror = () => { clearTimeout(t); rej(new Error("ws error")); };
    });
    return c;
  }
  send(method, params = {}, timeoutMs = 20000) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      const t = setTimeout(() => { this.pending.delete(id); rej(new Error("cdp timeout: " + method)); }, timeoutMs);
      this.pending.set(id, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expr, timeoutMs = 20000) {
    const r = await this.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, timeoutMs);
    if (r.exceptionDetails) {
      throw new Error("eval: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    }
    return r.result.value;
  }
  async shot(file) {
    const r = await this.send("Page.captureScreenshot", { format: "png" }, 30000);
    fs.writeFileSync(file, Buffer.from(r.data, "base64"));
    return file;
  }
  close() { try { this.ws.close(); } catch { /* уже закрыт */ } }
}

const targets = async () => {
  try {
    return await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
  } catch {
    return [];
  }
};

// --- CSP (duopulse-341) --------------------------------------------------------
/** Слушатель событий CSP на новый документ цели (ставится ДО её загрузки). */
const CSP_LISTENER = `(() => {
  window.__walkCsp = [];
  window.__walkCspBorn = Date.now();
  document.addEventListener("securitypolicyviolation", (e) => {
    const v = { directive: e.effectiveDirective || e.violatedDirective, blocked: String(e.blockedURI || ""), disposition: e.disposition, line: e.lineNumber, sample: String(e.sample || "").slice(0, 60) };
    window.__walkCsp.push(v);
    console.error("DPWALK_CSP_VIOLATION " + JSON.stringify(v));
  });
})()`;
/** Проба «CSP применён»: инлайн-скрипт вставкой в DOM и inline-обработчик под script-src
 *  без 'unsafe-inline' не исполняются (флаги остаются 0). Картинка data: грузится (img-src)
 *  — onload сработает, только если разрешён inline-обработчик. */
const CSP_PROBE = `(() => {
  window.__walkInline = 0; window.__walkHandler = 0;
  const s = document.createElement("script");
  s.textContent = "window.__walkInline = 1";
  document.head.appendChild(s); s.remove();
  const img = document.createElement("img");
  img.setAttribute("onload", "window.__walkHandler = 1");
  img.src = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  document.head.appendChild(img);
  return 1;
})()`;
const CSP_PROBE_READ = `({ inline: window.__walkInline || 0, handler: window.__walkHandler || 0, viol: (window.__walkCsp || []).length })`;

const cspViolations = []; // { where, via, directive, blocked, line, text }
let cspTag = null; // метка проб: нарушения «пробы» не смешивать с разделами
const noteCspViolation = (where, v) => {
  const key = where + "|" + (v.via || "") + "|" + (v.directive || "") + "|" + (v.blocked || "") + "|" + (v.line ?? "") + "|" + (v.text || "");
  if (cspViolations.some((x) => x.key === key)) return;
  cspViolations.push({ where, ...v, key });
};
const CSP_TEXT = /Content Security Policy/i;
const CSP_DIRECTIVE = (t) => (String(t).match(/directive ['"]([a-z]+(?:-[a-z]+)*)/) || String(t).match(/directive: ?["']?([a-z]+(?:-[a-z]+)*)/) || [])[1] || "";
const CSP_BLOCKED = (t) => (String(t).match(/Refused to [^'"]*['"]([^'"]+)['"]/) || [])[1] || "";
/** Нарушения CSP цели: консоль браузера (Log.entryAdded, source «security», и повтор тех же
 *  сообщений через Runtime — Chromium так печатает отказы, в т.ч. накопленные до подписки)
 *  и маркер слушателя DPWALK_CSP_VIOLATION. */
function watchCsp(cdp, where) {
  cdp.listeners.add((m) => {
    const w = cspTag || where;
    if (m.method === "Log.entryAdded") {
      const e = m.params.entry;
      if (e.source === "security" || CSP_TEXT.test(e.text || "")) {
        noteCspViolation(w, { via: "log", directive: CSP_DIRECTIVE(e.text), blocked: CSP_BLOCKED(e.text), line: e.lineNumber, text: String(e.text || "").slice(0, 240), url: String(e.url || "").slice(0, 120) });
      }
    } else if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
      const text = m.params.args.map((a) => a.value ?? a.description ?? "").join(" ");
      if (text.startsWith("DPWALK_CSP_VIOLATION ")) {
        try { noteCspViolation(w, { via: "event", ...JSON.parse(text.slice("DPWALK_CSP_VIOLATION ".length)) }); } catch { /* обрыв сообщения */ }
      } else if (CSP_TEXT.test(text)) {
        noteCspViolation(w, { via: "console", directive: CSP_DIRECTIVE(text), blocked: CSP_BLOCKED(text), text: text.slice(0, 240) });
      }
    }
  });
}
/** Домены + слушатель CSP на новый документ цели (до её перезагрузки). */
async function armCsp(cdp) {
  await cdp.send("Runtime.enable");
  await cdp.send("Log.enable");
  await cdp.send("Page.enable");
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: CSP_LISTENER });
}

/** Ошибки консоли/исключения цели, пока она открыта. */
function watchErrors(cdp) {
  const errors = [];
  cdp.listeners.add((m) => {
    if (m.method === "Runtime.exceptionThrown") {
      const d = m.params.exceptionDetails;
      errors.push("exception: " + (d.exception?.description || d.text).slice(0, 300));
    } else if (m.method === "Runtime.consoleAPICalled" && ["error", "assert"].includes(m.params.type)) {
      errors.push("console." + m.params.type + ": " + m.params.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 300));
    } else if (m.method === "Log.entryAdded" && m.params.entry.level === "error") {
      errors.push("log: " + (m.params.entry.text || "").slice(0, 300) + " " + (m.params.entry.url || "").slice(0, 120));
    }
  });
  return errors;
}

const LINT = `(() => {
  const vw = innerWidth, vh = innerHeight;
  const vis = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && cs.opacity !== "0"; };
  const name = (el) => (el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("placeholder") || (el.labels && el.labels[0] ? el.labels[0].textContent : "") || el.textContent || "").replace(/\\s+/g, " ").trim();
  const out = { vw, vh, dpr: devicePixelRatio, docOverflowX: document.documentElement.scrollWidth - vw, controls: 0,
    unnamed: [], small: [], clipped: [], smallN: 0, clippedN: 0 };
  for (const el of document.querySelectorAll("button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=menuitem]")) {
    if (!vis(el)) continue;
    out.controls++;
    const r = el.getBoundingClientRect();
    if (r.bottom < 0 || r.top > vh) continue;
    const nm = name(el);
    if (!nm) out.unnamed.push(el.tagName + (el.id ? "#" + el.id : "") + (el.type ? "[type=" + el.type + "]" : "") + "." + String(el.className).slice(0, 40));
    // чекбокс/радио меряем вместе с подписью (labels) — нативный квадратик сам по себе мелкий
    const hr = /^(checkbox|radio)$/.test(el.type) && el.labels && el.labels[0] ? el.labels[0].getBoundingClientRect() : r;
    if (el.tagName !== "SELECT" && el.type !== "range" && (hr.width < 24 || hr.height < 24)) { out.smallN++; if (out.small.length < 12) out.small.push(el.tagName + (el.id ? "#" + el.id : "") + (el.type ? "[" + el.type + "]" : "") + " " + Math.round(hr.width) + "x" + Math.round(hr.height) + " \\"" + nm.slice(0, 30) + "\\""); }
  }
  for (const el of document.querySelectorAll("body *")) {
    if (el.children.length || !vis(el)) continue;
    const cs = getComputedStyle(el);
    if ((cs.overflow === "hidden" || cs.textOverflow === "ellipsis") && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2) {
      out.clippedN++;
      if (out.clipped.length < 10) out.clipped.push(el.tagName + (el.id ? "#" + el.id : "") + " \\"" + el.textContent.trim().slice(0, 30) + "\\" " + el.scrollWidth + ">" + el.clientWidth);
    }
  }
  out.unnamed = out.unnamed.slice(0, 10);
  return out;
})()`;

const CHROME_VERDICT = `(() => {
  if (!document.body) return "wait";
  if (document.body.classList.contains("internal-page")) return "page";
  return document.querySelectorAll("#tabs .tab").length > 0 ? "chrome" : "wait";
})()`;

/** Инвентарь контролов хрома (id, классы, подпись, геометрия) — для обзора дизайна. */
const INVENTORY = `(() => [...document.querySelectorAll("button, input, select, [role=button]")].map((b) => {
  const r = b.getBoundingClientRect();
  return (b.id ? "#" + b.id : b.tagName.toLowerCase()) + "." + String(b.className).replace(/\\s+/g, ".").slice(0, 50) +
    " [" + Math.round(r.x) + "," + Math.round(r.y) + " " + Math.round(r.width) + "x" + Math.round(r.height) + "]" +
    " «" + (b.getAttribute("aria-label") || b.title || b.placeholder || b.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 60) + "»";
}))()`;

/** Снять внутренний скролл страницы (контейнеры overflow:auto → видимы), чтобы
 *  снять её целиком за пределами вьюпорта; восстановление — window.__walkRestore(). */
const FULLPAGE_PREP = `(() => {
  const st = [];
  const save = (el, prop) => { st.push([el, prop, el.style[prop]]); };
  let containers = 0;
  for (const el of document.querySelectorAll("body *")) {
    const cs = getComputedStyle(el);
    if (/(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 4) {
      save(el, "height"); save(el, "maxHeight"); save(el, "overflow");
      el.style.height = "auto"; el.style.maxHeight = "none"; el.style.overflow = "visible"; containers++;
    }
  }
  for (const el of [document.documentElement, document.body]) { save(el, "height"); save(el, "overflow"); el.style.height = "auto"; el.style.overflow = "visible"; }
  window.__walkRestore = () => { for (const [el, p, v] of st) el.style[p] = v; delete window.__walkRestore; };
  return { containers, h: document.documentElement.scrollHeight };
})()`;

const PS_KEYS = path.join(OUT_DIR, "realkey.ps1");
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(PS_KEYS, `param([int]$ProcId, [string]$Keys)
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System; using System.Runtime.InteropServices;
public class W32 {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
}
"@
$p = Get-Process -Id $ProcId
if ($p.MainWindowHandle -eq [IntPtr]::Zero) { Write-Output "no-window"; exit 1 }
[W32]::ShowWindow($p.MainWindowHandle, 9) | Out-Null
# ALT-трюк: системе нужен «жест пользователя», иначе SetForegroundWindow отклоняют
[W32]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero); [W32]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
[W32]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
Start-Sleep -Milliseconds 700
$fg = [W32]::GetForegroundWindow() -eq $p.MainWindowHandle
[System.Windows.Forms.SendKeys]::SendWait($Keys)
Start-Sleep -Milliseconds 1000
Write-Output ("foreground=" + $fg)
`);

/** Настоящая клавиша окну приложения (SendKeys): нативные ускорители и фокус — только живым вводом.
 *  Повторяем до 3 раз, пока окно не станет передним (поверх могло встать чужое окно). */
function realKeys(keys) {
  let last = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      last = execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", PS_KEYS, String(app.pid), keys], {
        encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "ignore"],
      }).replace(/^\uFEFF/, "").trim();
    } catch (e) {
      last = "error: " + String(e.message).slice(0, 160);
    }
    if (/foreground=True/.test(last)) return last;
    sleepSync(700);
  }
  return last;
}

const PS_MEM = path.join(OUT_DIR, "mem.ps1");
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(PS_MEM, `param([int]$Root)
$all = Get-CimInstance Win32_Process
$kids = @{}
foreach ($x in $all) { $k = [string]$x.ParentProcessId; if (-not $kids.ContainsKey($k)) { $kids[$k] = New-Object System.Collections.ArrayList }; [void]$kids[$k].Add($x) }
$seen = @{}; $q = New-Object System.Collections.Queue; $q.Enqueue([string]$Root); $acc = @()
while ($q.Count -gt 0) { $id = $q.Dequeue(); if ($seen.ContainsKey($id)) { continue }; $seen[$id] = 1
  $me = $all | Where-Object { [string]$_.ProcessId -eq $id }; if ($me) { $acc += $me }
  if ($kids.ContainsKey($id)) { foreach ($c in $kids[$id]) { $q.Enqueue([string]$c.ProcessId) } } }
$ws = [int64]0; $priv = [int64]0; $h = [int64]0; $names = @{}
foreach ($p in $acc) { $ws += [int64]$p.WorkingSetSize; $priv += [int64]$p.PrivatePageCount; $h += [int64]$p.HandleCount
  $n = $p.Name; if (-not $names.ContainsKey($n)) { $names[$n] = 0 }; $names[$n] += 1 }
@{ n = $acc.Count; ws = $ws; priv = $priv; handles = $h; names = $names } | ConvertTo-Json -Compress
`);

/** Память дерева процессов приложения (duopulse.exe + msedgewebview2.exe). */
function memTree(pid) {
  try {
    const out = execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", PS_MEM, String(pid)], {
      encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "ignore"],
    });
    const j = JSON.parse(out.replace(/^\uFEFF/, "").trim());
    return { procs: j.n, wsMB: Math.round(j.ws / 1048576), privMB: Math.round(j.priv / 1048576), handles: j.handles, names: j.names };
  } catch (e) {
    return { error: String(e.message).slice(0, 200) };
  }
}

// --- локальный HTTP-стенд ------------------------------------------------------
const HEAVY = `<!doctype html><html><head><meta charset="utf-8"><title>heavy</title>
<style>body{margin:0;background:#123;color:#eee;font:16px sans-serif} .b{height:40px;margin:6px;background:linear-gradient(90deg,#f80,#08f);border-radius:8px}</style>
</head><body><h1>Heavy page</h1><div id="list"></div><canvas id="c" width="800" height="300"></canvas>
<script>
  const list = document.getElementById("list");
  for (let i = 0; i < 300; i++) { const d = document.createElement("div"); d.className = "b"; d.textContent = "row " + i + " " + "x".repeat(200); list.appendChild(d); }
  window.__heap = []; for (let i = 0; i < 40; i++) window.__heap.push(new Array(20000).fill(i + Math.random()));
  const c = document.getElementById("c").getContext("2d");
  (function anim() { c.fillStyle = "hsl(" + (Date.now() / 20) % 360 + ",70%,50%)"; c.fillRect(0, 0, 800, 300); requestAnimationFrame(anim); })();
  document.title = "heavy " + new URLSearchParams(location.search).get("i");
  setInterval(() => { list.firstChild && list.appendChild(list.firstChild); }, 500);
</script></body></html>`;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/heavy.html") { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(HEAVY); return; }
  if (u.pathname === "/page.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Walk page</title></head><body style="font:20px sans-serif;padding:40px"><h1>Walk page</h1><p id="ok">ok</p></body></html>`);
    return;
  }
  res.writeHead(404); res.end("not found");
});

const report = { started, exe: EXE_SRC, cdpPort: CDP_PORT, httpPort: HTTP_PORT, sections: [], chrome: {}, memory: {}, errors: [], notes: [] };
const phase = async (name, fn) => {
  try {
    await fn();
  } catch (e) {
    report.errors.push(name + ": " + String(e.message).slice(0, 400));
    console.log(`  ✗ фаза «${name}»: ${String(e.message).slice(0, 300)}`);
  }
};
const mb = (n) => Math.round(n / 1048576);

let app = null;
let ui = null;
let tmp = null;
let exe = null;
let viteChild = null;
const open = new Set(); // cdp-соединения
const base = `http://127.0.0.1:${HTTP_PORT}`;
const known = new Set();
const uiTabs = async (expr) => ui.eval(`window.__duopulse.tabs.${expr}`);

async function findUi(timeoutMs = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (app.exitCode !== null) throw new Error(`приложение вышло code=${app.exitCode}`);
    for (const t of await targets()) {
      if (t.type !== "page" || known.has(t.id)) continue;
      let c = null;
      try {
        c = await CDP.open(t.webSocketDebuggerUrl, 2500);
        if ((await c.eval(CHROME_VERDICT, 3000)) === "chrome") {
          await c.send("Runtime.enable");
          await c.send("Log.enable");
          await c.send("Page.enable");
          await c.send("Page.addScriptToEvaluateOnNewDocument", { source: CSP_LISTENER });
          known.add(t.id);
          return c;
        }
      } catch { /* не та цель */ }
      if (c) c.close();
    }
    await sleep(400);
  }
  throw new Error("UI-хром не найден");
}

/** Новая цель внутренней страницы duopulse:// (body.internal-page), не из known. */
async function findInternalPage(timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    for (const t of await targets()) {
      if (t.type !== "page" || known.has(t.id)) continue;
      let c = null;
      try {
        c = await CDP.open(t.webSocketDebuggerUrl, 2500);
        const v = await c.eval(CHROME_VERDICT, 3000);
        // скрытая страница (вкладка в фоне) глотает ввод без ответа — берём только видимую
        if (v === "page" && (await c.eval("document.visibilityState", 3000)) === "visible") {
          await c.send("Runtime.enable");
          await c.send("Log.enable");
          await c.send("Page.enable");
          await c.send("Page.addScriptToEvaluateOnNewDocument", { source: CSP_LISTENER });
          known.add(t.id);
          return c;
        }
      } catch { /* мимо */ }
      if (c) c.close();
    }
    await sleep(300);
  }
  return null;
}

const tabList = async () => {
  const list = await uiTabs("list()");
  return Array.isArray(list) ? list : list.tabs || [];
};

const seenPanels = new Set();
/** Новые цели панелей хрома (child-webview «chrome-panel», адрес с panel=). */
async function newPanels(timeoutMs = 6000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const fresh = (await targets()).filter((x) => x.type === "page" && x.url.includes("panel=") && !seenPanels.has(x.id));
    if (fresh.length) {
      const out = [];
      for (const t of fresh) {
        seenPanels.add(t.id);
        try { out.push({ url: t.url, id: t.id, cdp: await CDP.open(t.webSocketDebuggerUrl, 2500) }); } catch { /* закрылась */ }
      }
      if (out.length) return out;
    }
    await sleep(200);
  }
  return [];
}

const closeTabByUrl = async (prefix) => {
  const tabs = await tabList();
  for (const t of tabs.filter((x) => String(x.url || "").startsWith(prefix))) {
    await uiTabs(`close({ id: ${JSON.stringify(t.id)} }).then(() => 1, (e) => 'err:' + e)`);
  }
  await sleep(500);
  return tabs.length;
};
const closeTabsNotIn = async (ids) => {
  for (const t of (await tabList()).filter((x) => !ids.has(x.id))) {
    await uiTabs(`close({ id: ${JSON.stringify(t.id)} }).then(() => 1, (e) => 'err:' + e)`);
  }
  await sleep(500);
};

const shotTarget = async (cdp, file) => {
  try {
    await cdp.shot(path.join(OUT_DIR, file));
    return file;
  } catch (e) {
    return "shot failed: " + String(e.message).slice(0, 120);
  }
};

const key = async (cdp, k, mods = 0, timeoutMs = 20000) => {
  const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers: mods };
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...base, text: k.text }, timeoutMs);
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base }, timeoutMs);
};
const clickAt = async (cdp, x, y) => {
  for (const type of ["mousePressed", "mouseReleased"]) {
    await cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  }
};

try {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const f of fs.readdirSync(OUT_DIR)) if (f.endsWith(".png")) fs.unlinkSync(path.join(OUT_DIR, f));
  await new Promise((res, rej) => { server.once("error", rej); server.listen(HTTP_PORT, "127.0.0.1", res); });

  exe = path.join(OUT_DIR, "duopulse.exe");
  // Копируем вместе с DLL каталога exe (windows-gnu: без соседних библиотек
  // старт падает 0xC0000135 STATUS_DLL_NOT_FOUND).
  fs.copyFileSync(EXE_SRC, exe);
  for (const f of fs.readdirSync(path.dirname(EXE_SRC))) {
    if (/\.dll$/i.test(f)) fs.copyFileSync(path.join(path.dirname(EXE_SRC), f), path.join(OUT_DIR, f));
  }
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dp321-walk-"));
  fs.mkdirSync(path.join(tmp, "local"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "roaming"), { recursive: true });
  // UI: у exe, собранного `npm run release` (tauri build), дист вшит; у собранного
  // простым `cargo build --release` — devPath (vite 5173): тогда поднимаем vite сами
  // (грабля duopulse-321: такой exe без vite показывает пустую страницу).
  const viteUp = async () => {
    try {
      return (await fetch("http://localhost:5173/", { signal: AbortSignal.timeout(1500) })).ok;
    } catch {
      return false;
    }
  };
  if (!(await viteUp())) {
    viteChild = spawn("npm", ["run", "dev"], { cwd: ROOT, shell: true, stdio: "ignore" });
    const t0 = Date.now();
    while (!(await viteUp()) && Date.now() - t0 < 120000) await sleep(500);
    report.notes.push(`vite поднят стендом за ${Date.now() - t0} мс`);
  }
  app = spawn(exe, [], {
    cwd: OUT_DIR,
    stdio: "ignore",
    env: {
      ...process.env,
      APPDATA: path.join(tmp, "roaming"),
      LOCALAPPDATA: path.join(tmp, "local"),
      WEBVIEW2_USER_DATA_FOLDER: path.join(tmp, "webview"),
      DUOPULSE_CDP_PORT: String(CDP_PORT),
      DUOPULSE_E2E_NO_SINGLE_INSTANCE: "1",
    },
  });
  console.log(`exe: ${exe} pid=${app.pid} cdp=${CDP_PORT} http=${HTTP_PORT}`);
  ui = await findUi();
  const appOrigin = String(await ui.eval("location.origin"));
  watchCsp(ui, "ui");
  await sleep(1500);
  // UI-webview перезагружается с подписанным слушателем CSP (duopulse-341): нарушения
  // загрузки хрома (шрифты, стили, иконки) иначе не видны — события до подписки
  // страница не хранит; готовность — бандл поднялся и мост вкладок отвечается
  const uiReady = async (timeoutMs = 30000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      try {
        if ((await ui.eval(`document.readyState === "complete" && typeof window.__duopulse?.tabs?.list === "function"`, 3000)) === true) return true;
      } catch { /* документ сменяется */ }
      await sleep(300);
    }
    return false;
  };
  const bornUi = await ui.eval("window.__walkCspBorn || 0").catch(() => 0);
  await ui.send("Page.reload");
  if (!(await uiReady())) report.notes.push("UI-webview после перезагрузки не ответил за 30 с");
  if ((await ui.eval("window.__walkCspBorn || 0").catch(() => 0)) <= bornUi) report.notes.push("UI-webview: новый документ с слушателем CSP не подтверждён");
  const uiErrors = watchErrors(ui);
  await sleep(2500);

  // --- A. стартовая вкладка + хром --------------------------------------------
  await phase("start", async () => {
    const lint = await ui.eval(LINT);
    const tabsRaw = await uiTabs("list()");
    const tabs = Array.isArray(tabsRaw) ? tabsRaw : tabsRaw.tabs || [];
    report.chrome.start = {
      lint,
      shot: await shotTarget(ui, "01-start.png"),
      tabs: tabs.map((t) => ({ id: t.id, url: t.url, title: t.title })),
      tabKeys: tabs[0] ? Object.keys(tabs[0]) : [],
      inventory: await ui.eval(INVENTORY),
    };
    console.log(`  старт: вкладок ${tabs.length}, first=${tabs[0]?.url} | lint: controls=${lint.controls} unnamed=${lint.unnamed.length} small=${lint.smallN} clipped=${lint.clippedN} overflowX=${lint.docOverflowX}`);
  });

  // --- A2. внутренние страницы -------------------------------------------------
  // duopulse-341: набор расширен просмотрщиком .docx (docx-preview + режим правки mammoth)
  // и view-source — тоже внутренние страницы app-origin
  const pageList = ["start", "newtab", "history", "settings", "passwords", "apps", "diagnostics", "incognito"].map((name) => ({ name, url: `duopulse://${name}` }));
  try {
    const { Document, Packer, Paragraph, TextRun, HeadingLevel } = await import("docx");
    const docxPath = path.join(tmp, "walk-csp.docx");
    fs.writeFileSync(docxPath, await Packer.toBuffer(new Document({ sections: [{ children: [
      new Paragraph({ text: "DuoPulse CSP walk", heading: HeadingLevel.HEADING_1 }),
      new Paragraph({ children: [new TextRun("Абзац для прохода CSP: docx-preview под политикой.")] }),
    ] }] })));
    pageList.push({ name: "docs", url: "duopulse://docs?src=" + encodeURIComponent(docxPath) });
  } catch (e) {
    report.notes.push("docx для страницы docs не собран: " + String(e.message).slice(0, 160));
  }
  // view-source нужен id вкладки-источника (duopulse://viewsource?id=<N>): страница стенда
  await uiTabs(`open({ url: ${JSON.stringify(`${base}/page.html`)} }).then(() => 1, (e) => "err:" + e)`);
  await sleep(1500);
  const vsTab = (await tabList()).find((t) => String(t.url || "").startsWith(`${base}/page.html`)) || null;
  if (vsTab) pageList.push({ name: "viewsource", url: `duopulse://viewsource?id=${vsTab.id}` });
  else report.notes.push("view-source: вкладка-источник не найдена — страница пропущена");
  for (const page of pageList) {
    await phase("page:" + page.name, async () => {
      const before = new Set((await tabList()).map((t) => t.id));
      const r = await uiTabs(`open({ url: ${JSON.stringify(page.url)} }).then(() => "ok", (e) => "err:" + e)`);
      if (r !== "ok") { report.sections.push({ page: page.name, open: String(r).slice(0, 300) }); console.log(`  ${page.name}: open → ${String(r).slice(0, 160)}`); return; }
      const c = await findInternalPage();
      if (!c) { report.sections.push({ page: page.name, open: "цель страницы не найдена" }); console.log(`  ${page.name}: цель не найдена`); return; }
      watchCsp(c, "page:" + page.name);
      await sleep(1500);
      // перезагрузка с подписанным слушателем CSP (страницы бессостоятельны): нарушения
      // загрузки видны событиями; заодно снимаем заголовок CSP ответа документа
      const docCsp = { header: undefined };
      c.listeners.add((m) => {
        if (m.method === "Network.responseReceived" && m.params.type === "Document" && docCsp.header === undefined) {
          const h = Object.keys(m.params.response.headers).reduce((a, k) => (a[k.toLowerCase()] = m.params.response.headers[k], a), {});
          if (String(m.params.response.url).startsWith(appOrigin + "/")) docCsp.header = h["content-security-policy"] || null;
        }
      });
      await c.send("Network.enable");
      const born = await c.eval("window.__walkCspBorn || 0").catch(() => 0);
      await c.send("Page.reload");
      const t0 = Date.now();
      let fresh = false;
      while (Date.now() - t0 < 15000) {
        try { fresh = (await c.eval(`document.readyState === "complete" && (window.__walkCspBorn || 0) > ${born}`, 3000)) === true; } catch { /* документ сменяется */ }
        if (fresh) break;
        await sleep(250);
      }
      if (!fresh) report.notes.push(`страница ${page.name}: перезагрузка с слушателем CSP не подтверждена`);
      await sleep(1500);
      const errors = watchErrors(c);
      const info = await c.eval(`({ title: document.title, h1: (document.querySelector("h1,h2")?.textContent || "").trim().slice(0, 80), href: location.href, body: document.body.className, text: document.body.innerText.replace(/\\s+/g, " ").length, controls: document.querySelectorAll("button,input,select,textarea,a[href]").length, sections: document.querySelectorAll("section,.set-section,.set-field,fieldset").length })`);
      await sleep(600);
      const lint = await c.eval(LINT);
      const shot = await shotTarget(c, `02-page-${page}.png`);
      // страница целиком: внутренний скролл снят, кадр за пределами вьюпорта
      let full = null;
      try {
        const prep = await c.eval(FULLPAGE_PREP);
        await sleep(300);
        const r = await c.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: prep.h > 0 ? info.vw || lint.vw : lint.vw, height: Math.min(prep.h, 6000), scale: 1 } }, 30000);
        fs.writeFileSync(path.join(OUT_DIR, `02-page-${page}-full.png`), Buffer.from(r.data, "base64"));
        await c.eval("window.__walkRestore && window.__walkRestore(), 1");
        full = `02-page-${page}-full.png (${prep.containers} контейнеров, ${prep.h}px)`;
      } catch (e) {
        full = "full failed: " + String(e.message).slice(0, 100);
      }
      const extra = {};
      if (page.name === "docs") {
        // режим правки (mammoth → HTML в contentEditable): второй рендер просмотрщика
        const click = await c.eval(`(() => { const b = [...document.querySelectorAll("button")].find((x) => /✎/.test(x.textContent || "")); if (!b) return "нет кнопки ✎"; b.click(); return "ok"; })()`);
        await sleep(1500);
        extra.docsEdit = { click, editing: await c.eval(`document.querySelector("[contenteditable=true]") !== null`) };
      }
      extra.cspEvents = await c.eval("(window.__walkCsp || []).length");
      report.sections.push({ page: page.name, ...info, lint, errors, shot, full, cspHeader: docCsp.header, cspReloaded: fresh, ...extra });
      console.log(`  ${page.name}: «${info.title}» h1=«${info.h1}» controls=${info.controls} | lint: unnamed=${lint.unnamed.length} small=${lint.smallN} clipped=${lint.clippedN} overflowX=${lint.docOverflowX} | errors=${errors.length} | csp: заголовок ${docCsp.header ? "есть" : "НЕТ"}, событий ${extra.cspEvents}`);
      c.close();
      await closeTabsNotIn(before);
    });
  }

  await closeTabByUrl(`${base}/page.html`);

  // --- B. хром как пользователь ------------------------------------------------
  await phase("omnibox", async () => {
    const box = await ui.eval(`(() => { const el = document.querySelector("#omnibox, [id*=omni], input[role=combobox], [role=combobox] input, input[aria-label*=адрес i], input[type=url], input[type=text][spellcheck=false]") || [...document.querySelectorAll("input")].find((i) => ["text", "url", "search", ""].includes(i.type)); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, id: el.id, w: r.width, h: r.height, ph: el.placeholder, value: el.value }; })()`);
    if (!box) throw new Error("омнибокс не найден");
    await clickAt(ui, box.x, box.y);
    await sleep(200);
    await ui.send("Input.insertText", { text: "duopulse" });
    await sleep(900);
    const sugPanels = await newPanels(2500);
    const sug = sugPanels[0]?.cdp || null;
    if (sug) { watchCsp(sug, "panel:suggest"); await armCsp(sug); await sleep(600); }
    report.chrome.omnibox = { box, suggest: sug ? sugPanels[0].url : "нет панели", shot: null };
    if (sug) {
      report.chrome.suggest = await sug.eval(`({ items: document.querySelectorAll("li, [role=option], .suggest-item").length, text: document.body.innerText.replace(/\\s+/g, " ").slice(0, 300), html: document.body.innerHTML.replace(/\\s+/g, " ").slice(0, 900), vw: innerWidth, vh: innerHeight })`);
      await sleep(1200);
      report.chrome.omnibox.shot = await shotTarget(sug, "03-suggest.png");
      sug.close();
    }
    await shotTarget(ui, "03-omnibox-typing.png");
    await ui.eval(`(document.querySelector("#omnibox, [id*=omni], input[role=combobox], [role=combobox] input, input[type=text][spellcheck=false]") || document.querySelector("input")).select(), 1`).catch(() => {});
    await ui.send("Input.insertText", { text: `${base}/page.html` });
    await sleep(400);
    await key(ui, { key: "Enter", code: "Enter", vk: 13, text: "\r" });
    const t0 = Date.now();
    let active = null;
    while (Date.now() - t0 < 12000) {
      const raw = await uiTabs("list()");
      const tabs = Array.isArray(raw) ? raw : raw.tabs || [];
      active = tabs.find((t) => t.active || t.activeId === t.id) || null;
      const target = tabs.find((t) => String(t.url || "").startsWith(`${base}/page.html`));
      if (target && /Walk page/.test(String(target.title || ""))) { active = target; break; }
      await sleep(300);
    }
    report.chrome.navigate = { url: active?.url, title: active?.title, ms: Date.now() - t0, tabsNow: ((r) => (Array.isArray(r) ? r : r.tabs || []))(await uiTabs("list()")).length };
    console.log(`  омнибокс: box=${box.id || "?"} ${Math.round(box.w)}x${Math.round(box.h)} подсказки=${report.chrome.omnibox.suggest}${report.chrome.suggest ? " items=" + report.chrome.suggest.items : ""} | переход: «${active?.title}» за ${Date.now() - t0} мс`);
  });

  await phase("star", async () => {
    const star = await ui.eval(`(() => { const b = [...document.querySelectorAll("button")].find((x) => /star/i.test(x.id + " " + x.className + " " + (x.getAttribute("aria-label") || "") + " " + (x.title || ""))); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, id: b.id, cls: String(b.className).slice(0, 60), label: b.getAttribute("aria-label") || b.title || "", w: r.width, h: r.height }; })()`);
    if (!star) throw new Error("кнопка-звезда не найдена");
    await clickAt(ui, star.x, star.y);
    await sleep(900);
    const starPanels = await newPanels(2500);
    const panel = starPanels[0]?.cdp || null;
    if (panel) { watchCsp(panel, "panel:star"); await armCsp(panel); await sleep(600); }
    report.chrome.star = { star, panel: panel ? starPanels[0].url : "нет панели", shot: null };
    if (panel) {
      report.chrome.starPanel = await panel.eval(`({ text: document.body.innerText.replace(/\\s+/g, " ").slice(0, 240), vw: innerWidth, vh: innerHeight, lint: null })`);
      report.chrome.star.shot = await shotTarget(panel, "04-star-panel.png");
      panel.close();
    }
    await shotTarget(ui, "04-star-open.png");
    await key(ui, { key: "Escape", code: "Escape", vk: 27 });
    await sleep(400);
    console.log(`  звезда: #${star.id} «${star.label}» ${Math.round(star.w)}x${Math.round(star.h)} → ${report.chrome.star.panel}${report.chrome.starPanel ? " «" + report.chrome.starPanel.text.slice(0, 80) + "»" : ""}`);
  });

  await phase("keyboard-tabs", async () => {
    const count = async () => (await tabList()).length;
    const ctrlT = { key: "t", code: "KeyT", vk: 84 };
    const ctrlW = { key: "w", code: "KeyW", vk: 87 };
    const before = await count();
    console.log("  клавиши: UI Ctrl+T");
    await key(ui, ctrlT, 2);
    await sleep(1200);
    const afterNew = await count();
    // фокус во внутренней странице новой вкладки (поиск «Новой вкладки»): там
    // слушатель src/pages/hotkeys.ts — та же команда Core, что у таб-бара
    let pageKeys = null;
    const pc = await findInternalPage(6000);
    if (pc) {
      console.log("  клавиши: страница Ctrl+T");
      await key(pc, ctrlT, 2);
      await sleep(1200);
      const afterPageT = await count();
      const fresh = (await findInternalPage(4000)) || pc;
      console.log("  клавиши: страница Ctrl+W");
      await key(fresh, ctrlW, 2);
      await sleep(1200);
      const afterPageW = await count();
      pageKeys = { afterUiCtrlT: afterNew, afterPageCtrlT: afterPageT, afterPageCtrlW: afterPageW };
      console.log(`  клавиатура во внутренней странице: Ctrl+T ${afterNew}→${afterPageT}, Ctrl+W →${afterPageW}`);
      pc.close();
      if (fresh !== pc) fresh.close();
    } else {
      report.notes.push("внутренняя страница новой вкладки для пробы клавиш не найдена");
    }
    console.log("  клавиши: UI Ctrl+W");
    await key(ui, ctrlW, 2);
    await sleep(1000);
    const afterClose = await count();
    report.chrome.keyboardTabs = { before, afterNew, afterClose, pageKeys };
    console.log(`  клавиатура (UI): Ctrl+T ${before}→${afterNew}, Ctrl+W →${afterClose}`);
    // настоящие клавиши окну (нативные ускорители синтетика не достаёт); фокус — в омнибоксе
    const count2 = count;
    const n0 = await count2();
    const box = report.chrome.omnibox?.box;
    if (box) await clickAt(ui, box.x, box.y);
    await sleep(300);
    const r1 = realKeys("^t");
    await sleep(1200);
    const n1 = await count2();
    const r2 = realKeys("^w");
    await sleep(1200);
    const n2 = await count2();
    report.chrome.realKeys = { start: n0, afterRealCtrlT: n1, afterRealCtrlW: n2, ctrlT: r1, ctrlW: r2 };
    console.log(`  живые клавиши: Ctrl+T ${n0}→${n1} (${r1}), Ctrl+W →${n2} (${r2})`);
  });
  for (const [w, h] of [[720, 600], [1600, 900]]) {
    await phase(`viewport-${w}`, async () => {
      await ui.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 0, mobile: false });
      await sleep(900);
      const lint = await ui.eval(LINT);
      const shot = await shotTarget(ui, `05-chrome-${w}x${h}.png`);
      await ui.send("Emulation.clearDeviceMetricsOverride");
      await sleep(400);
      (report.chrome.viewports ||= []).push({ w, h, lint, shot });
      console.log(`  окно ${w}x${h}: controls=${lint.controls} unnamed=${lint.unnamed.length} small=${lint.smallN} clipped=${lint.clippedN} overflowX=${lint.docOverflowX}`);
    });
  }

  // прочие панели хрома (child-webview ?panel=<kind>) — консоль и слушатель CSP (duopulse-341).
  // Фаза стоит ПОСЛЕ клавиатурной: оставшаяся открытой панель мешает вводу во вкладки
  // (первый прогон — таймаут Input.dispatchKeyEvent в keyboard-tabs); закрытие каждой
  // панели контролируется по уходу её цели из /json.
  const panelGone = async (id, ms = 4000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (!(await targets()).some((x) => x.id === id)) return true;
      await sleep(250);
    }
    return false;
  };
  for (const btn of ["#mainBtn", "#proxyBtn", "#vpnBtn"]) {
    await phase("panel:" + btn, async () => {
      let panels = [];
      let rect = null;
      for (let attempt = 0; attempt < 2 && !panels.length; attempt++) {
        rect = await ui.eval(`(() => { const el = document.querySelector(${JSON.stringify(btn)}); if (!el || el.hidden || el.offsetParent === null) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
        if (!rect) throw new Error(`кнопка ${btn} скрыта`);
        await clickAt(ui, rect.x, rect.y);
        panels = await newPanels(3500);
      }
      if (!panels.length) throw new Error("цель панели не найдена");
      const p = panels[0];
      const kind = (p.url.match(/[?&]panel=([^&]+)/) || [])[1] || "?";
      watchCsp(p.cdp, "panel:" + kind);
      await armCsp(p.cdp);
      await sleep(1200);
      const rec = { url: p.url.slice(0, 120), shot: await shotTarget(p.cdp, `06-panel-${kind}.png`) };
      (report.chrome.panelsCsp ||= {})[kind] = rec;
      try { await key(p.cdp, { key: "Escape", code: "Escape", vk: 27 }, 0, 5000); } catch { /* панель не принимает ввод или уже закрылась */ }
      p.cdp.close();
      let gone = await panelGone(p.id);
      if (!gone) { await key(ui, { key: "Escape", code: "Escape", vk: 27 }, 0, 5000).catch(() => {}); gone = await panelGone(p.id); }
      if (!gone) { await clickAt(ui, rect.x, rect.y); gone = await panelGone(p.id); }
      rec.closed = gone;
      if (!gone) report.notes.push(`панель ${kind} не закрылась (Escape в панели, Escape в UI, повторный клик) — остаётся открытой`);
      await sleep(500);
      console.log(`  панель ${kind}: ${p.url.slice(0, 90)} | закрыта: ${gone}`);
    });
  }

  await closeTabByUrl(`${base}/page.html`);

  // --- C. память ---------------------------------------------------------------
  await phase("memory", async () => {
    const uiHeap = async () => {
      await ui.send("HeapProfiler.collectGarbage", {}, 30000).catch(() => {});
      const h = await ui.send("Runtime.getHeapUsage").catch(() => null);
      const dom = await ui.eval("document.getElementsByTagName('*').length");
      return h ? { usedMB: mb(h.usedSize), totalMB: mb(h.totalSize), domNodes: dom } : null;
    };
    await sleep(3000);
    const baseline = { ...memTree(app.pid), heap: await uiHeap(), t: Date.now() };
    const cycles = [];
    for (let c = 1; c <= 4; c++) {
      for (let i = 1; i <= 6; i++) {
        await uiTabs(`open({ url: ${JSON.stringify(`${base}/heavy.html?i=${c}-${i}`)} }).then(() => 1, (e) => 'err:' + e)`);
        await sleep(700);
      }
      await sleep(6000);
      const loaded = memTree(app.pid);
      await closeTabByUrl(`${base}/heavy.html`);
      await sleep(10000);
      const closed = { ...memTree(app.pid), heap: await uiHeap() };
      cycles.push({ cycle: c, loaded, closed });
      console.log(`  цикл ${c}: загружено procs=${loaded.procs} ws=${loaded.wsMB} priv=${loaded.privMB} handles=${loaded.handles} | закрыто procs=${closed.procs} ws=${closed.wsMB} priv=${closed.privMB} handles=${closed.handles} heap=${closed.heap?.usedMB}MB dom=${closed.heap?.domNodes}`);
    }
    await sleep(30000);
    const final = { ...memTree(app.pid), heap: await uiHeap(), t: Date.now() };
    report.memory = { baseline, cycles, final };
  });

  // --- D. CSP: проба «применён» и вердикт (duopulse-341) ------------------------
  await phase("csp", async () => {
    const origin = String(await ui.eval("location.origin"));
    const checks = [];
    const check = (name, ok, detail = "") => {
      checks.push({ name, ok: !!ok, detail: String(detail).slice(0, 500) });
      console.log(`  ${ok ? "✓" : "✗"} CSP: ${name}${detail ? " — " + String(detail).slice(0, 220) : ""}`);
    };
    // политика доставляется заголовком tauri-протокола — только на релизной сборке;
    // dev (vite отдаёт страницу сам) CSP не имеет по построению
    const dev = !/^https?:\/\/tauri\.localhost$/.test(origin);
    const seen = report.sections.filter((x) => x.cspHeader !== undefined);
    const withHeader = seen.filter((x) => x.cspHeader);
    const headers = [...new Set(withHeader.map((x) => x.cspHeader))];
    const n0 = cspViolations.length;
    let probe = null;
    if (dev) {
      report.notes.push(`CSP: UI-webview в dev-режиме (${origin}) — страницу отдаёт vite, политика не доставляется; проверки пропущены`);
    } else {
      cspTag = "probe";
      try {
        await ui.eval(CSP_PROBE);
        await sleep(800);
        probe = await ui.eval(CSP_PROBE_READ);
      } finally { cspTag = null; }
      await sleep(400);
      const probeViol = cspViolations.slice(n0).filter((v) => /script/.test(v.directive || "") || /script/.test(v.text || ""));
      check("CSP применён: инлайн-скрипт тестовой вставки и inline-обработчик не исполняются", probe && probe.inline === 0 && probe.handler === 0, probe ? `inline=${probe.inline} handler=${probe.handler}` : "проба не выполнена");
      check("блокировка подписана CSP (события script-src по пробе)", probeViol.length >= 2, `событий ${probeViol.length}: ` + probeViol.map((v) => v.directive || v.text.slice(0, 40)).join(", "));
      const header = String(headers[0] || "");
      check("заголовок CSP доставлен документам внутренних страниц (script-src без unsafe-inline)", seen.length > 0 && withHeader.length === seen.length && /script-src 'self'/.test(header) && !/script-src[^;]*unsafe-inline/.test(header), `${withHeader.length}/${seen.length}` + (seen.length > withHeader.length ? ` — без заголовка: ${seen.filter((x) => !x.cspHeader).map((x) => x.page).join(", ")}` : ""));
    }
    const real = cspViolations.filter((v) => v.where !== "probe");
    const uniq = [...new Map(real.map((v) => [v.where + "|" + (v.directive || "") + "|" + (v.blocked || "") + "|" + (v.line ?? ""), v])).values()];
    check("нет нарушений CSP на разделах (UI, внутренние страницы, панели)", uniq.length === 0, uniq.length ? uniq.slice(0, 8).map((v) => `${v.where}: ${v.directive} ${v.blocked} ${String(v.text || v.sample || "").slice(0, 100)}`).join(" | ") : `целей: ui + ${seen.length} страниц + панели ${["suggest", "star", ...Object.keys(report.chrome.panelsCsp || {})].join(",")}`);
    report.csp = { origin, mode: dev ? "dev" : "release", policy: headers[0] || null, checks, ok: checks.every((c) => c.ok), probe, violations: { all: cspViolations.length, sections: uniq } };
    if (!report.csp.ok) process.exitCode = 1;
  });

  await phase("console", async () => {
    // шум пробы CSP (её собственные отказы инлайн-скрипта/обработчика) — не ошибки раздела;
    // настоящие нарушения CSP читает фаза «csp»
    const probeNoise = (t) => /DPWALK_CSP_VIOLATION|Content Security Policy/.test(t);
    report.chrome.consoleErrors = [...new Set(uiErrors.filter((t) => !probeNoise(t)))];
    report.chrome.consoleCsp = [...new Set(uiErrors.filter(probeNoise))].length;
    console.log(`  консоль UI: ошибок ${report.chrome.consoleErrors.length} (сообщений CSP — ${report.chrome.consoleCsp}: отказы пробы)`);
    if (report.chrome.consoleErrors.length) console.log("    " + report.chrome.consoleErrors.slice(0, 4).map((t) => t.slice(0, 160)).join("\n    "));
  });
} catch (e) {
  report.errors.push("fatal: " + String(e.message).slice(0, 500));
  console.log("FATAL " + String(e.message).slice(0, 400));
  process.exitCode = 1;
} finally {
  for (const c of open) c.close();
  try { ui?.close(); } catch { /* n/a */ }
  try { app && app.kill(); } catch { /* n/a */ }
  try { execFileSync("taskkill", ["/PID", String(app?.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* уже вышел */ }
  if (viteChild) {
    try { execFileSync("taskkill", ["/PID", String(viteChild.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* уже вышел */ }
  }
  await new Promise((res) => server.close(res));
  report.finished = new Date().toISOString();
  fs.mkdirSync(path.dirname(RESULT), { recursive: true });
  fs.writeFileSync(RESULT, JSON.stringify(report, null, 2));
  await sleep(3000);
  if (tmp) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* профиль занят — вебвизы выходят с задержкой */ } }
  console.log(`отчёт: ${RESULT} | скриншоты: ${OUT_DIR}`);
  if (report.csp) console.log(`CSP: ${report.csp.ok ? "OK" : "FAIL"} — проверок ${report.csp.checks.filter((c) => c.ok).length}/${report.csp.checks.length}, режим ${report.csp.mode}`);
}

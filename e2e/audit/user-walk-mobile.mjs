#!/usr/bin/env node
// DuoPulse — стенд ПОЛЬЗОВАТЕЛЬСКОГО ПРОХОДА по мобильной ветке (карточка
// duopulse-321, этап 3/4 — «представь, что ты пользователь, и прошёл по всем
// разделам»). debug-APK (новейший по времени из gen-выходов и builds/ — конвенция
// смоуков 299/290; env DUOPULSE_WALK_APK) + CDP 9223 (adb forward на сокет
// webview_devtools_remote_<pid>) + локальный сервер хоста (10.0.2.2:8986).
// Эмулятор должен быть загружен (emulator-5554, sys.boot_completed=1).
// Что делает:
//   A. Разделы старта: стартовый экран, список «⋮», лист настроек, закладки,
//      история, VPN, диагностика, лист вкладок, инкогнито — скриншот (screencap
//      для нативных частей, CDP-кадр страницы целиком для листов DOM), lint
//      вёрстки (безымянные кнопки, цели касания < 44 px по ФАКТИЧЕСКИМ зонам
//      elementFromPoint и перекрытие зон соседей — duopulse-348, обрезанный
//      текст) и ошибки консоли UI-webview; «small»/перекрытие — красный выход.
//   B. Web-оверлей: локальная страница, лист вкладок оверлея, нативное «⋮»-меню
//      шапки (uiautomator-тап).
//   C. Безопасность: проба IPC из кросс-доменного iframe внутри UI-webview
//      (withGlobalTauri) — что видит чужая страница и что ей отвечают команды.
//   D. Память: циклы «6 тяжёлых оверлеев → Закрыть все» ×4 — PSS/RSS приложения
//      (dumpsys meminfo), процессы sandboxed-рендереров; logcat без крашей.
// Скриншоты — %TEMP%/duopulse-321/walkm/*.png. Результат —
// e2e/audit/user-walk-mobile-last-run.json (gitignore, рантайм-артефакт).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SDK = process.env.ANDROID_HOME || path.join(process.env.LOCALAPPDATA, "Android", "Sdk");
const ADB = path.join(SDK, "platform-tools", "adb.exe");
const SERIAL = process.env.ANDROID_SERIAL || "emulator-5554";
const CDP_PORT = Number(process.env.MOB_CDP_PORT || 9223);
const HTTP_PORT = Number(process.env.DUOPULSE_WALK_HTTP_PORT || 8986);
const PKG = "dev.duopulse.mobile";
const OUT_DIR = path.join(os.tmpdir(), "duopulse-321", "walkm");
const RESULT = path.join(ROOT, "e2e", "audit", "user-walk-mobile-last-run.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const started = new Date().toISOString();

fs.mkdirSync(OUT_DIR, { recursive: true });

/** adb с текстом (CRLF срезаем — грабля 165), с таймаутом (зависший эмулятор). */
const adb = (...a) =>
  execFileSync(ADB, ["-s", SERIAL, ...a], { encoding: "utf8", timeout: 60000, stdio: ["ignore", "pipe", "pipe"] }).replace(/\r/g, "");
const adbBuf = (...a) => execFileSync(ADB, ["-s", SERIAL, ...a], { timeout: 60000, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });

function newestApk() {
  const found = [];
  const walk = (d, depth) => {
    if (depth > 4) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (/debug\.apk$/i.test(e.name)) found.push(p);
    }
  };
  walk(path.join(ROOT, "src-tauri", "gen", "android", "app", "build", "outputs", "apk"), 0);
  walk(path.join(ROOT, "builds"), 0);
  found.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return found[0];
}
const APK = process.env.DUOPULSE_WALK_APK || newestApk();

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
  static async open(url, timeoutMs = 4000) {
    const c = new CDP(url);
    await new Promise((res, rej) => {
      const t = setTimeout(() => { try { c.ws.close(); } catch { /* мёртвая */ } rej(new Error("cdp timeout")); }, timeoutMs);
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
  close() { try { this.ws.close(); } catch { /* уже закрыт */ } }
}

const targets = async () => {
  try {
    return (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json()).filter((t) => t.type === "page");
  } catch {
    return []; // сокет webview_devtools_remote поднимается позже старта
  }
};

/** UI-webview мобильной ветки — по хуку шапки (есть только в UI). */
async function findUi(timeoutMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    for (const t of await targets()) {
      let c = null;
      try {
        c = await CDP.open(t.webSocketDebuggerUrl, 2500);
        if ((await c.eval("typeof window.__duopulseHeaderState", 3000)) === "function") {
          await c.send("Runtime.enable");
          await c.send("Log.enable");
          await c.send("Page.enable");
          return c;
        }
      } catch { /* не та */ }
      if (c) c.close();
    }
    await sleep(500);
  }
  throw new Error("UI-webview мобильной ветки не найден");
}

/** Порог целей касания мобильной ветки (duopulse-348): рекомендация для сенсора
 *  WCAG 2.5.5 / Material 48 dp (минимум WCAG 2.5.8 — 24 px). */
const LINT_MIN = 44;

/** Исполняется в UI-webview (строкой через CDP): lint вёрстки листа. Размер
 *  цели — ФАКТИЧЕСКАЯ зона попадания (duopulse-348): от центра кнопки (чекбокс/
 *  радио и поля в label — центр label) шагами 4 px в четыре стороны до первого
 *  промаха elementFromPoint, затем бисекция до 1/16 px; расстояние — до
 *  середины между последним попаданием и первым промахом. Так видны невидимые
 *  расширения (псевдоэлементы ::after, обёртки-label), которых нет в
 *  getBoundingClientRect; порог сравнивается с допуском 0,25 px (шум измерения).
 *  sels — селекторы целей карточки поимённо (out.targets: рисунок, зона, углы). */
function lintInPage(minPx, sels) {
  const vw = innerWidth, vh = innerHeight;
  const vis = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && cs.opacity !== "0"; };
  const name = (el) => (el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("placeholder") || (el.labels && el.labels[0] && el.labels[0].textContent !== "" ? el.labels[0].textContent : "") || el.textContent || "").replace(/\s+/g, " ").trim();
  const labelOf = (el) => (el.labels && el.labels[0]) || null;
  const hit = (el, x, y) => { const t = document.elementFromPoint(x, y); if (!t) return false;
    if (t === el || el.contains(t)) return true;
    const lab = labelOf(el); return !!(lab && (lab === t || lab.contains(t))); };
  const zone = (el) => {
    const b = (labelOf(el) || el).getBoundingClientRect();
    const cx = b.left + b.width / 2, cy = b.top + b.height / 2;
    const c = hit(el, cx, cy);
    const edge = (dx, dy) => { let k = 4; while (k < 420 && hit(el, cx + dx * k, cy + dy * k)) k += 4;
      let a = k - 4, m = k; if (!hit(el, cx + dx * a, cy + dy * a)) return 0;
      for (let i = 0; i < 6; i++) { const mid = (a + m) / 2; if (hit(el, cx + dx * mid, cy + dy * mid)) a = mid; else m = mid; }
      return (a + m) / 2; };
    const z = { c };
    if (c) { z.l = edge(-1, 0); z.r = edge(1, 0); z.t = edge(0, -1); z.b = edge(0, 1);
      z.L = cx - z.l; z.R = cx + z.r; z.T = cy - z.t; z.B = cy + z.b; z.w = z.l + z.r; z.h = z.t + z.b; }
    else { z.l = z.r = z.t = z.b = z.w = z.h = 0; z.L = z.R = z.T = z.B = 0; }
    // углы зоны: у прямоугольной расширенной зоны попадают в элемент; круглая
    // собственная коробка (пилюли ≥ 44 px) — нет, это норм, в «small» не входит
    z.corners = z.c && [[z.L + 0.25, z.T + 0.25], [z.R - 0.25, z.T + 0.25], [z.L + 0.25, z.B - 0.25], [z.R - 0.25, z.B - 0.25]].every((p) => hit(el, p[0], p[1]));
    return z;
  };
  const f = (v) => Math.round(v * 16) / 16;
  const out = { vw, vh, dpr: devicePixelRatio, docOverflowX: document.documentElement.scrollWidth - vw, controls: 0, unnamed: [], small: [], clipped: [], covered: [], overlap: [], cornerMiss: [], smallN: 0, clippedN: 0, targets: {} };
  const seen = [];
  for (const el of document.querySelectorAll("button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=menuitem]")) {
    if (!vis(el)) continue;
    out.controls++;
    const r = el.getBoundingClientRect();
    const nm = name(el);
    const tag = el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).slice(0, 3).join(".") : "");
    if (!nm) out.unnamed.push(tag + " " + Math.round(r.width) + "x" + Math.round(r.height));
    if (r.bottom < 0 || r.top > vh) continue;
    const cy = (labelOf(el) || el).getBoundingClientRect().top + (labelOf(el) || el).getBoundingClientRect().height / 2;
    if (cy < 0 || cy > vh) continue;
    const z = zone(el);
    const label = tag + " «" + nm.slice(0, 26) + "»";
    if (!z.c) { out.covered.push(label + " rect " + Math.round(r.width) + "x" + Math.round(r.height)); continue; }
    seen.push({ nm: label, z });
    if (el.tagName !== "SELECT" && el.type !== "range" && (z.w < minPx - 0.25 || z.h < minPx - 0.25)) { out.smallN++; if (out.small.length < 40) out.small.push(label + " rect " + Math.round(r.width) + "x" + Math.round(r.height) + " zone " + f(z.w) + "x" + f(z.h)); }
    else if (z.w >= minPx - 0.25 && z.h >= minPx - 0.25 && !z.corners) out.cornerMiss.push(label + " zone " + f(z.w) + "x" + f(z.h));
  }
  for (let i = 0; i < seen.length; i++) for (let j = i + 1; j < seen.length; j++) {
    const a = seen[i].z, b2 = seen[j].z;
    const ox = Math.min(a.R, b2.R) - Math.max(a.L, b2.L), oy = Math.min(a.B, b2.B) - Math.max(a.T, b2.T);
    if (ox > 0.5 && oy > 0.5) out.overlap.push(seen[i].nm + " × " + seen[j].nm + " (" + f(ox) + "×" + f(oy) + ")");
  }
  for (const el of document.querySelectorAll("body *")) {
    if (el.children.length || !vis(el)) continue;
    const cs = getComputedStyle(el);
    if ((cs.overflow === "hidden" || cs.textOverflow === "ellipsis") && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2) {
      out.clippedN++;
      if (out.clipped.length < 10) out.clipped.push(el.tagName + (el.id ? "#" + el.id : "") + " \"" + el.textContent.trim().slice(0, 30) + "\" " + el.scrollWidth + ">" + el.clientWidth);
    }
  }
  for (const sel of sels || []) {
    const el = [...document.querySelectorAll(sel)].find(vis);
    if (!el) { out.targets[sel] = null; continue; }
    const r = el.getBoundingClientRect();
    const z = zone(el);
    out.targets[sel] = { rect: [f(r.width), f(r.height)], x: f(r.left), y: f(r.top), zone: [f(z.w), f(z.h)], corners: z.corners, edges: !!z.c };
  }
  out.unnamed = out.unnamed.slice(0, 10);
  return out;
}
const lint = (minPx, sels) => `(${lintInPage})(${minPx}, ${JSON.stringify(sels || [])})`;
/** Цели карточки поимённо: рисунок (rect), позиция, зона, углы зоны. */
const touchTargets = async (sels) => (await ui.eval(lint(LINT_MIN, sels))).targets;

const INVENTORY = `(() => [...document.querySelectorAll("button, input, select, [role=button]")].map((b) => {
  const r = b.getBoundingClientRect();
  return (b.id ? "#" + b.id : b.tagName.toLowerCase()) + "." + String(b.className).replace(/\\s+/g, ".").slice(0, 40) +
    " [" + Math.round(r.x) + "," + Math.round(r.y) + " " + Math.round(r.width) + "x" + Math.round(r.height) + "]" +
    "«" + (b.getAttribute("aria-label") || b.title || b.placeholder || b.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 50) + "»";
}))()`;

// --- локальный сервер хоста ------------------------------------------------------
const reports = [];
const HEAVY = `<!doctype html><html><head><meta charset="utf-8"><title>heavy</title>
<style>body{margin:0;background:#124;color:#eee;font:16px sans-serif} .b{height:40px;margin:6px;background:linear-gradient(90deg,#f80,#08f);border-radius:8px}</style>
</head><body><h1>Heavy page</h1><div id="list"></div>
<script>
  const list = document.getElementById("list");
  for (let i = 0; i < 300; i++) { const d = document.createElement("div"); d.className = "b"; d.textContent = "row " + i + " " + "x".repeat(200); list.appendChild(d); }
  window.__heap = []; for (let i = 0; i < 20; i++) window.__heap.push(new Array(20000).fill(i + Math.random()));
  document.title = "heavy " + new URLSearchParams(location.search).get("i");
  setInterval(() => { list.firstChild && list.appendChild(list.firstChild); }, 500);
</script></body></html>`;
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Walk mobile</title>
<style>body{font:18px sans-serif;margin:0;padding:24px;background:#f6f6f6;color:#222} button{font-size:20px;padding:14px 20px;border-radius:10px;border:1px solid #999;background:#fff} .box{height:180px;margin:16px 0;background:linear-gradient(135deg,#0f8,#08f);border-radius:14px}</style>
</head><body><h1>Walk mobile</h1><p>Локальная страница стенда пользовательского прохода DuoPulse.</p>
<div class="box"></div><button onclick="document.title='clicked'">Кнопка</button><div class="box"></div><div class="box"></div><div class="box"></div></body></html>`;
const PROBE = `<!doctype html><html><head><meta charset="utf-8"><title>probe</title></head><body><h1>IPC probe</h1><script>
(async () => {
  const r = { href: location.href };
  r.hasTauriGlobal = typeof window.__TAURI__;
  r.hasInternals = typeof window.__TAURI_INTERNALS__;
  r.hasIpc = typeof window.ipc;
  r.hasChromeWebview = typeof (window.chrome && window.chrome.webview);
  const tryInvoke = async (label, fn) => { try { const v = await fn(); r[label] = "OK " + String(JSON.stringify(v)).slice(0, 120); } catch (e) { r[label] = "ERR " + String(e && (e.message || e)).slice(0, 160); } };
  await tryInvoke("invoke_app_version", () => window.__TAURI_INTERNALS__.invoke("plugin:app|version"));
  await tryInvoke("invoke_core_web_tabs", () => window.__TAURI__.core.invoke("mobile_web_tabs"));
  await tryInvoke("invoke_core_open", () => window.__TAURI__.core.invoke("mobile_web_open", { url: "http://10.0.2.2:${HTTP_PORT}/should-not-open.html", incognito: false }));
  try { r.parentDuopulse = typeof top.__duopulseShowTabs; } catch (e) { r.parentDuopulse = "blocked: " + String(e && e.name); }
  try { parent.postMessage({ dpWalkProbe: r }, "*"); } catch {}
  await fetch("/report", { method: "POST", body: JSON.stringify(r) }).catch(() => {});
  document.title = "probe-done";
})();
</script></body></html>`;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  const html = (s) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(s); };
  if (u.pathname === "/heavy.html") return html(HEAVY);
  if (u.pathname === "/page.html") return html(PAGE);
  if (u.pathname === "/probe.html") return html(PROBE);
  if (u.pathname === "/should-not-open.html") { reports.push({ UNAUTHORIZED_NAVIGATION: req.url }); return html("<h1>opened by iframe</h1>"); }
  if (u.pathname === "/report" && req.method === "POST") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => { try { reports.push(JSON.parse(body)); } catch { reports.push({ bad: body.slice(0, 200) }); } res.writeHead(204); res.end(); });
    return;
  }
  res.writeHead(404); res.end("not found");
});

const report = { started, apk: APK, serial: SERIAL, sections: [], overlay: {}, security: {}, seed: null, touch: {}, memory: {}, console: [], errors: [], notes: [] };
const phase = async (name, fn) => {
  try {
    await fn();
  } catch (e) {
    report.errors.push(name + ": " + String(e.message).slice(0, 400));
    console.log(`  ✗ фаза «${name}»: ${String(e.message).slice(0, 300)}`);
  }
};

let ui = null;
const base = `http://10.0.2.2:${HTTP_PORT}`;
const invoke = (cmd, args) => ui.eval(`window.__TAURI__.core.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args ?? {})})`);
const shot = async (name) => {
  const png = adbBuf("exec-out", "screencap", "-p");
  fs.writeFileSync(path.join(OUT_DIR, name), png);
  return `${name} ${Math.round(png.length / 1024)} КБ`;
};
/** Кадр UI-webview целиком (листы DOM): внутренние скроллы сняты на время съёмки. */
const fullShot = async (name) => {
  const prep = await ui.eval(`(() => {
    const st = [];
    const save = (el, prop) => { st.push([el, prop, el.style[prop]]); };
    let n = 0;
    for (const el of document.querySelectorAll("body *")) {
      const cs = getComputedStyle(el);
      if (/(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 4) {
        save(el, "height"); save(el, "maxHeight"); save(el, "overflow");
        el.style.height = "auto"; el.style.maxHeight = "none"; el.style.overflow = "visible"; n++;
      }
    }
    window.__walkRestore = () => { for (const [el, p, v] of st) el.style[p] = v; delete window.__walkRestore; };
    return { n, h: document.documentElement.scrollHeight, vw: innerWidth };
  })()`);
  await sleep(300);
  const r = await ui.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: prep.vw, height: Math.min(prep.h, 6000), scale: 1 } }, 30000);
  fs.writeFileSync(path.join(OUT_DIR, name), Buffer.from(r.data, "base64"));
  await ui.eval("window.__walkRestore && window.__walkRestore(), 1").catch(() => {});
  return `${name} (${prep.n} скроллов, ${prep.h}px)`;
};
const clickId = (id) => ui.eval(`(() => { const el = document.getElementById(${JSON.stringify(id)}); if (!el) return "no-el"; el.click(); return "ok"; })()`);
const clickText = (re) => ui.eval(`(() => { const rx = new RegExp(${JSON.stringify(re.source)}, "i");
  const el = [...document.querySelectorAll("button, [role=button], .m-menu-item, .m-sheet-item")].find((e) => rx.test((e.textContent || "").trim()));
  if (!el) return "no-el"; el.click(); return "ok «" + el.textContent.trim().slice(0, 40) + "»"; })()`);
const closeDom = async () => {
  await ui.eval(`document.querySelectorAll('.m-sheet-backdrop, .m-menu-backdrop').forEach((b) => { if (!b.hidden) b.click(); }), 1`).catch(() => {});
  await sleep(400);
};
const visibleSheets = () => ui.eval(`[...document.querySelectorAll('[id$="Wrap"], .m-sheet-wrap, .m-bm-wrap')].filter((e) => !e.hidden && e.getBoundingClientRect().height > 0).map((e) => e.id || e.className).slice(0, 6)`);

function dump() {
  const dumpPath = `/sdcard/window_dump_${process.pid}.xml`;
  let xml = "";
  for (let a = 0; a < 4 && !xml.includes("<node"); a++) {
    try { adb("shell", "uiautomator", "dump", dumpPath); xml = adb("exec-out", "cat", dumpPath); } catch { /* ретрай: dump падает «could not get idle state» */ }
  }
  return [...xml.matchAll(/<node [^>]*?>/g)].map((m) => m[0]);
}
const attr = (node, name) => (node.match(new RegExp(`${name}="([^"]*)"`)) || [])[1] || "";
/** Нативная иконка шапки оверлея по content-desc: сначала класс android.view.View
 *  (родные вьюхи; одноимённые DOM-кнопки старта идут классом android.widget.Button),
 *  затем любой узел. */
const nativeIcon = (nodes, rx) =>
  nodes.find((n) => /class="android\.view\.View"/.test(n) && rx.test(attr(n, "content-desc"))) ||
  nodes.find((n) => rx.test(attr(n, "content-desc")));
const tapNode = (node) => {
  const [, x1, y1, x2, y2] = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/).map(Number);
  adb("shell", "input", "tap", String(Math.round((x1 + x2) / 2)), String(Math.round((y1 + y2) / 2)));
};

/** ANR-диалог debug-сборки на холодном старте (система вешает «isn't responding»
 *  поверх сцены — нативные проверки дальше врут, паттерн overlay-focus-smoke):
 *  закрыть «Wait», пока диалог есть. */
const dismissAnr = async (rounds = 3) => {
  let n = 0;
  for (let i = 0; i < rounds; i++) {
    const waitBtn = dump().find((nd) => attr(nd, "class") === "android.widget.Button" && attr(nd, "text") === "Wait");
    if (!waitBtn) break;
    tapNode(waitBtn);
    n++;
    await sleep(1500);
  }
  if (n) {
    report.anr = (report.anr || 0) + n;
    console.log(`  ANR-диалог закрыт «Wait» ×${n}`);
  }
  return n;
};

/** Память приложения: dumpsys meminfo (PSS/RSS, КБ) + процессы рендереров. */
function mem() {
  try {
    const m = adb("shell", "dumpsys", "meminfo", PKG);
    const pss = (m.match(/TOTAL PSS:\s+(\d+)/) || [])[1];
    const rss = (m.match(/TOTAL RSS:\s+(\d+)/) || [])[1];
    const heap = (m.match(/TOTAL HEAP SIZE:\s+(\d+)/) || [])[1];
    const graphics = (m.match(/\sGraphics:\s+(\d+)/) || [])[1];
    const ps = adb("shell", "ps", "-A", "-o", "PID,NAME");
    const lines = ps.split("\n");
    return {
      pssMB: pss ? Math.round(Number(pss) / 1024) : null,
      rssMB: rss ? Math.round(Number(rss) / 1024) : null,
      heapMB: heap ? Math.round(Number(heap) / 1024) : null,
      graphicsMB: graphics ? Math.round(Number(graphics) / 1024) : null,
      ownProcs: lines.filter((l) => l.includes(PKG)).length,
      sandboxProcs: lines.filter((l) => /sandboxed_process/.test(l)).length,
    };
  } catch (e) {
    return { error: String(e.message).slice(0, 200) };
  }
}

try {
  console.log(`APK: ${APK}`);
  const boot = adb("shell", "getprop", "sys.boot_completed").trim();
  if (boot !== "1") throw new Error("эмулятор не загружен (sys.boot_completed=" + boot + ")");
  for (const f of fs.readdirSync(OUT_DIR)) if (f.endsWith(".png")) fs.unlinkSync(path.join(OUT_DIR, f));
  await new Promise((res, rej) => { server.once("error", rej); server.listen(HTTP_PORT, "0.0.0.0", res); });
  adb("install", "-r", APK);
  adb("shell", "pm", "clear", PKG);
  adb("logcat", "-c");
  adb("shell", "am", "start", "-n", `${PKG}/.MainActivity`);
  let pid = "";
  for (let i = 0; i < 40 && !pid; i++) {
    try { pid = adb("shell", "pidof", PKG).trim(); } catch { /* ещё не поднялся */ }
    if (!pid) await sleep(500);
  }
  if (!pid) throw new Error("процесс приложения не поднялся");
  adb("forward", `tcp:${CDP_PORT}`, `localabstract:webview_devtools_remote_${pid}`);
  ui = await findUi();
  const consoleErrors = [];
  ui.listeners.add((m) => {
    if (m.method === "Runtime.exceptionThrown") consoleErrors.push("exception: " + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text).slice(0, 300));
    else if (m.method === "Runtime.consoleAPICalled" && ["error", "assert"].includes(m.params.type)) consoleErrors.push("console." + m.params.type + ": " + m.params.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 300));
    else if (m.method === "Log.entryAdded" && m.params.entry.level === "error") consoleErrors.push("log: " + (m.params.entry.text || "").slice(0, 200));
  });
  await sleep(2500);
  await dismissAnr();

  // --- A. разделы старта -------------------------------------------------------
  // сид: папка-группа и пара закладок — на пустом профиле lint не видит строки
  // списка, чипы фильтров, ✎/✕ и строку закладок под адресом (duopulse-348)
  await phase("seed", async () => {
    const g = await invoke("history_group_add", { params: { name: "Море" } });
    await invoke("history_bookmark_add", { params: { url: "https://example.com/walk-a", title: "Волны у маяка", groupId: null } });
    await invoke("history_bookmark_add", { params: { url: "https://example.org/walk-b", title: "Прилив", groupId: g.id } });
    report.seed = { group: g.id };
    console.log(`  сид: папка «Море» id=${g.id}, закладок 2`);
  });

  await phase("start", async () => {
    const l = await ui.eval(lint(LINT_MIN));
    const s = await shot("01-start.png");
    report.sections.push({ page: "start", title: await ui.eval("document.title"), lint: l, inventory: await ui.eval(INVENTORY), shot: s, sheets: await visibleSheets() });
    console.log(`  старт: controls=${l.controls} unnamed=${l.unnamed.length} small=${l.smallN} overlap=${l.overlap.length} clipped=${l.clippedN} overflowX=${l.docOverflowX} | ${s}`);
  });

  await phase("menu", async () => {
    await clickId("mMenu");
    await sleep(700);
    const items = await ui.eval(`[...document.querySelectorAll('#mMenuWrap .m-menu-item')].map((b) => (b.id ? "#" + b.id + " " : "") + b.textContent.trim().slice(0, 40))`);
    const l = await ui.eval(lint(LINT_MIN));
    report.sections.push({ page: "menu", items, lint: l, shot: await shot("02-menu.png") });
    console.log(`  «⋮»: ${items.join(" | ")} | small=${l.smallN} overlap=${l.overlap.length}`);
    await closeDom();
  });

  /** Дополнительный lint внутри открытого листа (под-листы, состояния) —
   *  без скриншотов; красный — как у основного раздела. */
  const subLint = async (page) => {
    await sleep(900);
    const l = await ui.eval(lint(LINT_MIN));
    report.sections.push({ page, lint: l });
    console.log(`  ${page}: controls=${l.controls} unnamed=${l.unnamed.length} small=${l.smallN} overlap=${l.overlap.length} clipped=${l.clippedN}`);
    return l;
  };

  const openSheet = async (page, open, name, close = closeDom, extra = null) => {
    await phase(page, async () => {
      await open();
      await sleep(900);
      const l = await ui.eval(lint(LINT_MIN));
      const text = await ui.eval(`document.body.innerText.replace(/\\s+/g, " ").slice(0, 500)`);
      const s1 = await shot(`${name}.png`);
      const s2 = await fullShot(`${name}-full.png`);
      const ex = extra ? await extra(l) : null;
      await close();
      report.sections.push({ page, lint: l, ...(ex || {}), text, shot: s1, full: s2, sheets: await visibleSheets() });
      console.log(`  ${page}: controls=${l.controls} unnamed=${l.unnamed.length} small=${l.smallN} overlap=${l.overlap.length} clipped=${l.clippedN} | ${s1} | ${s2}`);
    });
  };

  await openSheet("translate", async () => { await clickId("mMenu"); await sleep(400); await clickText(/Перевести текст/); }, "03a-translate", async () => {
    await ui.eval(`document.querySelector(".m-tr-wrap .m-tr-backdrop").click(), 1`).catch(() => {});
    await sleep(400);
  });

  await openSheet("settings", async () => { await clickId("mMenu"); await sleep(400); await clickId("mSettingsOpen"); }, "03-settings", async () => { await clickId("mSettingsClose").catch(() => {}); await closeDom(); }, async () => {
    // duopulse-348: «Закрыть» — рисунок 26×26, зона ≥ 44×44, углы зоны попадают,
    // сетка ряда без изменений (кнопка в отступах листа: рамка 1 + padding 12 сверху, 14 справа)
    const menu = await ui.eval(`(() => { const r = document.querySelector("#mSettingsWrap .m-menu").getBoundingClientRect(); return { right: r.right, top: r.top }; })()`);
    const t = (await touchTargets(["#mSettingsClose"]))["#mSettingsClose"];
    const check = t && { ...t, grid: Math.abs(t.x + t.rect[0] - (menu.right - 15)) < 0.6 && Math.abs(t.y - (menu.top + 13)) < 0.6 };
    report.touch = report.touch || {};
    report.touch.settingsClose = check;
    console.log(`  «Закрыть» настроек: рисунок ${check.rect.join("×")} зона ${check.zone.join("×")} углы=${check.corners} сетка=${check.grid}`);
    // лист входа в Aila (duopulse-112) открывается над настройками — поля и
    // кнопка те же 44 px; закрывает его свой фон
    if ((await clickText(/Войти в Aila/)) !== "no-el") {
      await subLint("account-login");
      await ui.eval(`(() => { const b = document.querySelector(".m-acc-wrap .m-tr-backdrop"); if (b) b.click(); return 1; })()`);
      await sleep(500);
    }
    return { targets: { "#mSettingsClose": check } };
  });

  // закладки: лист целиком (duopulse-348 — цели поимённо), строка папки —
  // настоящим кликом по кромке пунктира, лист сортировки
  await phase("bookmarks", async () => {
    await ui.eval("window.__duopulseShowBookmarks(), 1");
    await sleep(900);
    const l = await ui.eval(lint(LINT_MIN, ["#mBookmarks .m-bm-back", "#mBookmarks .m-bm-sort", "#mBookmarks .m-bm-chip", "#mBookmarks .m-bm-chip-add", "#mBookmarks .m-bm-main", "#mBookmarks .m-bm-act"]));
    const text = await ui.eval(`document.body.innerText.replace(/\\s+/g, " ").slice(0, 500)`);
    const s1 = await shot("04-bookmarks.png");
    const s2 = await fullShot("04-bookmarks-full.png");
    // сетка ряда фильтров без изменений: «Закрыть» и «Сортировка» в отступах
    // ряда (10 px), «Сортировка» на 1 px ниже «Закрыть» (центрирование 32 в 34),
    // чипы — в 6 px под рядом
    const grid = await ui.eval(`(() => { const q = (s) => document.querySelector("#mBookmarks " + s).getBoundingClientRect(); const h = q(".m-bm-head"), b = q(".m-bm-back"), s = q(".m-bm-sort"), c = q(".m-bm-chip");
      return { backLeft: Math.abs(b.left - (h.left + 10)) < 0.6, sortRight: Math.abs(s.right - (h.right - 10)) < 0.6, sortCenter: Math.abs((s.top - b.top) - 1) < 0.6, chipsUnderRow: Math.abs(c.top - h.bottom - 6) < 0.6 }; })()`);
    report.touch = report.touch || {};
    report.touch.bookmarks = { targets: l.targets, grid };
    const tg = Object.entries(l.targets).map(([k, t]) => `${k.replace("#mBookmarks ", "")} ${t ? t.rect.join("×") + "→" + t.zone.join("×") + (t.corners ? "" : " углы-мимо") : "нет"}`);
    console.log(`  цели: ${tg.join(" | ")} | сетка ряда: ${Object.entries(grid).map(([k, v]) => k + "=" + v).join(" ")}`);
    // строка папки: кликабельна вся, включая кромку пунктира — кнопка накрывает
    // строку, и настоящий клик (CDP Input) в верхнюю кромку открывает группу
    const folder = await ui.eval(`(() => { const row = document.querySelector("#mBookmarks .m-bm-folder"); if (!row) return null; const b = row.querySelector(".m-bm-main");
      const rr = row.getBoundingClientRect(); const br = b.getBoundingClientRect(); const hit = (x, y) => { const t = document.elementFromPoint(x, y); return t === b || b.contains(t); };
      const on = document.querySelector("#mBookmarks .m-bm-chip.m-on");
      return { id: row.dataset.drop, on: on ? on.dataset.sel : null, row: [rr.width, rr.height], btn: [br.width, br.height],
        covers: br.top <= rr.top && br.bottom >= rr.bottom && br.left <= rr.left && br.right >= rr.right,
        edge: { top: hit(rr.left + rr.width / 2, rr.top + 0.5), left: hit(rr.left + 0.5, rr.top + rr.height / 2), bottom: hit(rr.left + rr.width / 2, rr.bottom - 0.5), right: hit(rr.right - 0.5, rr.top + rr.height / 2) },
        x: rr.left + rr.width / 2, y: rr.top + 0.5 }; })()`);
    if (folder) {
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
        await ui.send("Input.dispatchMouseEvent", { type, x: folder.x, y: folder.y, ...(type === "mouseMoved" ? {} : { button: "left", clickCount: 1 }) });
      }
      await sleep(900);
      folder.onAfter = await ui.eval(`(document.querySelector("#mBookmarks .m-bm-chip.m-on") || { dataset: {} }).dataset.sel || null`);
      folder.opensByEdgeClick = folder.onAfter === folder.id && folder.on !== folder.id;
      report.touch.folderRow = folder;
      console.log(`  папка: строка ${folder.row.map(Math.round).join("×")} кнопка ${folder.btn.map(Math.round).join("×")} накрывает=${folder.covers} кромки=${Object.entries(folder.edge).map(([k, v]) => k + ":" + (v ? "да" : "НЕТ")).join(" ")} | клик по кромке: «${folder.on}» → «${folder.onAfter}» (папка ${folder.id}) = ${folder.opensByEdgeClick}`);
      await ui.eval(`(() => { const c = document.querySelector('#mBookmarks .m-bm-chip[data-sel="all"]'); if (c) c.click(); return 1; })()`);
      await sleep(700);
    } else {
      report.touch.folderRow = "папка-группа не найдена";
      console.log("  папка: строка папки не найдена");
    }
    await ui.eval(`document.querySelector("#mBookmarks .m-bm-sort").click(), 1`);
    await subLint("bookmarks-sort");
    await closeDom();
    await ui.eval(`document.querySelector("#mBookmarks .m-bm-back").click(), 1`);
    await sleep(400);
    report.sections.push({ page: "bookmarks", lint: l, text, shot: s1, full: s2, sheets: await visibleSheets() });
    console.log(`  bookmarks: controls=${l.controls} unnamed=${l.unnamed.length} small=${l.smallN} overlap=${l.overlap.length} clipped=${l.clippedN} | ${s1} | ${s2}`);
  });

  // VPN: лист целиком; блок split-правил — split-режим без профиля WireGuard
  // Core не включает (нужна сессия), правило добавляем честной кнопкой (Core
  // хранит правила и без профиля) и раскрываем блок в DOM: поле правила,
  // сегмент и ✕ строки — те же 44 px (duopulse-348)
  await phase("vpn", async () => {
    await ui.eval("window.__duopulseShowVpn(), 1");
    await sleep(900);
    const l = await ui.eval(lint(LINT_MIN, [".m-vpn-switch"]));
    const text = await ui.eval(`document.body.innerText.replace(/\\s+/g, " ").slice(0, 500)`);
    const s1 = await shot("05-vpn.png");
    const s2 = await fullShot("05-vpn-full.png");
    const detail = await ui.eval(`(async () => { const i = document.querySelector(".m-vpn-rule-domain"); i.value = "example.com"; document.querySelector('.m-vpn-rule-btn[data-route="tunnel"]').click(); await new Promise((r) => setTimeout(r, 900)); document.querySelector(".m-vpn-rules-box").hidden = false; return document.querySelector(".m-vpn-detail").textContent; })()`);
    await sleep(700);
    const rules = await subLint("vpn-split-rules");
    const tg = (await touchTargets([".m-vpn-rule-domain", ".m-vpn-rule-btn", ".m-vpn-seg button", ".m-vpn-rule-del", ".m-vpn-modes button"]));
    report.touch = report.touch || {};
    report.touch.vpn = { ruleAdded: detail, switch: l.targets[".m-vpn-switch"], splitRules: tg, ruleInputHeight: tg[".m-vpn-rule-domain"] && tg[".m-vpn-rule-domain"].rect[1], ruleBtnHeight: tg[".m-vpn-rule-btn"] && tg[".m-vpn-rule-btn"].rect[1] };
    console.log(`  VPN: тумблер ${JSON.stringify(report.touch.vpn.switch)} | правило: «${detail}» поле ${report.touch.vpn.ruleInputHeight} px, кнопка ${report.touch.vpn.ruleBtnHeight} px | small=${rules.smallN} overlap=${rules.overlap.length}`);
    await ui.eval(`(() => { document.querySelector(".m-vpn-rules-box").hidden = true; document.querySelector(".m-vpn-rule-del").click(); return 1; })()`);
    await sleep(600);
    await closeDom();
    report.sections.push({ page: "vpn", lint: l, text, shot: s1, full: s2, sheets: await visibleSheets() });
    console.log(`  vpn: controls=${l.controls} unnamed=${l.unnamed.length} small=${l.smallN} overlap=${l.overlap.length} clipped=${l.clippedN} | ${s1} | ${s2}`);
  });

  await openSheet("diagnostics", async () => { await clickId("mMenu"); await sleep(400); await clickText(/Диагност/i); }, "06-diagnostics");
  await openSheet("history", async () => { await clickId("mMenu"); await sleep(400); await clickText(/Истори/i); }, "07-history");
  await openSheet("tabs", () => clickId("mTabsBtn"), "08-tabs");

  await phase("incognito", async () => {
    await ui.eval("window.__duopulseTogglePrivate(), 1");
    await sleep(900);
    const s = await shot("09-incognito-start.png");
    await ui.eval("window.__duopulseTogglePrivate(), 1");
    await sleep(600);
    report.sections.push({ page: "incognito", shot: s });
    console.log(`  инкогнито: ${s}`);
  });

  // --- B. web-оверлей ----------------------------------------------------------
  await phase("overlay", async () => {
    await dismissAnr();
    const r = await invoke("mobile_web_open", { url: `${base}/page.html?r=${Date.now()}`, incognito: false });
    await sleep(3500);
    report.overlay.open = String(r).slice(0, 200);
    report.overlay.shot = await shot("10-overlay.png");
    const nodes = dump();
    report.overlay.header = nodes.filter((n) => /content-desc="[^"]+"/.test(n) && !/class="android.webkit.WebView"/.test(n)).map((n) => attr(n, "content-desc") || attr(n, "text")).filter(Boolean).slice(0, 14);
    // лист вкладок — нативной иконкой «Вкладки» шапки, как пользователь: лист живёт
    // в UI-webview ПОД оверлеем — хук __duopulseShowTabs открывал его невидимым, а
    // «назад» закрывал сам оверлей (duopulse-346: фаза «⋮» падала без шапки).
    // Нативные иконки шапки uiautomator отдаёт классом android.view.View.
    const tabsBtn = nativeIcon(nodes, /вкладк|tabs/i);
    if (tabsBtn) tapNode(tabsBtn);
    else report.overlay.tabsTap = "иконка «Вкладки» шапки не найдена в дампе";
    await sleep(1200);
    report.overlay.tabsShot = await shot("11-overlay-tabs.png");
    // лист вкладок показан по-настоящему (нативной иконкой шапки) — DOM-lint его
    // строки: строка и её ✕ — 44 px (duopulse-348)
    await subLint("overlay-tabs");
    await adb("shell", "input", "keyevent", "4"); // «назад» закрывает лист, оверлей возвращается
    await sleep(600);
    console.log(`  оверлей: open=${report.overlay.open} | шапка: ${report.overlay.header.join(" ¦ ")}`);
  });

  await phase("overlay-menu", async () => {
    await dismissAnr();
    // оверлей возвращается «назадом» не мгновенно — ждём нативную «⋮» в дампе
    let nodes = [], btn;
    for (let i = 0; i < 8 && !btn; i++) {
      nodes = dump();
      btn = nativeIcon(nodes, /меню|⋮|menu|ещё|больше|опции|more|options/i);
      if (!btn) await sleep(700);
    }
    if (!btn) throw new Error("кнопка «⋮» шапки оверлея не найдена в uiautomator-дампе");
    tapNode(btn);
    await sleep(900);
    report.overlay.menuShot = await shot("12-overlay-menu.png");
    adb("shell", "input", "keyevent", "4");
    await sleep(500);
    console.log(`  «⋮» оверлея: «${attr(btn, "content-desc")}» → ${report.overlay.menuShot}`);
  });

  // --- C. безопасность: IPC из кросс-доменного iframe в UI-webview --------------
  await phase("ipc-iframe-probe", async () => {
    await ui.eval("window.__duopulseGoHome(), 1").catch(() => {});
    await sleep(500);
    const top = await ui.eval(`(async () => {
      const r = { hasTauriGlobal: typeof window.__TAURI__, hasInternals: typeof window.__TAURI_INTERNALS__ };
      try { r.tabs = "OK " + String(await window.__TAURI__.core.invoke("mobile_web_tabs")).slice(0, 80); } catch (e) { r.tabs = "ERR " + String(e && (e.message || e)).slice(0, 120); }
      return r;
    })()`);
    reports.length = 0;
    // отчёт iframe — двумя каналами: POST стенда и postMessage родителю (duopulse-346:
    // канал был один, и «пусто» не отличалось от «iframe не выполнил скрипт»)
    const probe = await ui.eval(`new Promise((res) => { let pm = null;
      addEventListener("message", (ev) => { if (ev.data && ev.data.dpWalkProbe) pm = ev.data.dpWalkProbe; });
      const f = document.createElement("iframe"); f.id = "walk-probe";
      f.style.cssText = "position:fixed;left:0;top:0;width:700px;height:900px;z-index:999999;border:4px solid red";
      const done = (load) => { f.remove(); res({ load, pm }); };
      f.src = ${JSON.stringify(`${base}/probe.html?r=${Date.now()}`)}; f.onload = () => setTimeout(() => done("loaded"), 3500);
      document.body.appendChild(f); setTimeout(() => done("timeout"), 12000); })`, 20000)
      .catch((e) => { report.notes.push("probe iframe: " + String(e.message).slice(0, 120)); return null; });
    await sleep(800);
    const ir = reports.slice(0, 4);
    const ip = (probe && probe.pm) || ir[ir.length - 1] || null;
    const ipcOpen = !!(ip && (ip.hasInternals === "object" || ip.hasTauriGlobal === "object" ||
      Object.entries(ip).some(([k, v]) => k.startsWith("invoke_") && String(v).startsWith("OK"))));
    report.security = { topDocument: top, iframe: probe, iframeReports: ir,
      verdict: !ip ? "нет отчёта: iframe не выполнил скрипт"
        : ipcOpen ? "IPC ДОСТУПЕН из постороннего iframe UI-webview"
        : "IPC из постороннего iframe недоступен" };
    if (ipcOpen) report.notes.push("security: " + report.security.verdict + " — " + JSON.stringify(ip).slice(0, 300));
    console.log(`  IPC из iframe: ${report.security.verdict} | top=${JSON.stringify(top)} | iframe=${JSON.stringify(ip).slice(0, 300)}`);
  });

  // --- D. память ---------------------------------------------------------------
  await phase("memory", async () => {
    await sleep(3000);
    const baseline = mem();
    const cycles = [];
    for (let c = 1; c <= 4; c++) {
      for (let i = 1; i <= 6; i++) {
        await invoke("mobile_web_open", { url: `${base}/heavy.html?i=${c}-${i}`, incognito: false }).catch((e) => report.notes.push("open: " + String(e.message).slice(0, 100)));
        await sleep(700);
      }
      await sleep(6000);
      const loaded = mem();
      await ui.eval("window.__duopulseShowTabs(), 1");
      await sleep(700);
      const closedAll = await ui.eval(`(() => { const b = document.querySelector(".m-tabs-close-all"); if (!b) return "no-button"; b.click(); return "ok"; })()`);
      await sleep(1500);
      await closeDom();
      await sleep(8000);
      const closed = mem();
      cycles.push({ cycle: c, loaded, closedAll, closed });
      console.log(`  цикл ${c}: загружено PSS=${loaded.pssMB} RSS=${loaded.rssMB} procs=${loaded.ownProcs}/${loaded.sandboxProcs} | закрыто (${closedAll}) PSS=${closed.pssMB} RSS=${closed.rssMB} procs=${closed.ownProcs}/${closed.sandboxProcs}`);
    }
    await sleep(20000);
    report.memory = { baseline, cycles, final: mem() };
    console.log(`  база PSS=${baseline.pssMB} → финал PSS=${report.memory.final.pssMB} (procs ${baseline.ownProcs}/${baseline.sandboxProcs} → ${report.memory.final.ownProcs}/${report.memory.final.sandboxProcs})`);
  });

  await phase("logcat", async () => {
    const log = adb("logcat", "-d", "-t", "4000");
    const bad = log.split("\n").filter((l) => /FATAL EXCEPTION|Fatal signal|ANR in dev\.duopulse|\sE AndroidRuntime/.test(l));
    report.console = [...new Set(consoleErrors)];
    report.crashes = bad.slice(0, 12);
    console.log(`  logcat: крашей ${bad.length} | консоль UI: ошибок ${report.console.length}`);
  });
  // lint целей касания — красный выход (duopulse-348): «small» или перекрытие
  // зон хотя бы в одном lint-разделе; цели карточки — поимённо
  const bad = report.sections.filter((s) => s.lint && (s.lint.smallN > 0 || s.lint.overlap.length > 0));
  for (const s of bad) {
    report.errors.push(`lint ${s.page}: small=${s.lint.smallN} overlap=${s.lint.overlap.length} — ${[...s.lint.small, ...s.lint.overlap].slice(0, 4).join("; ")}`);
    process.exitCode = 1;
  }
  const t348 = report.touch || {};
  const big = (t) => !!t && t.zone[0] >= LINT_MIN - 0.25 && t.zone[1] >= LINT_MIN - 0.25 && t.corners;
  // рисунок прежний: размеры сравниваются с допуском 0,5 px (вёрстка дробная — dpr 2,625 даёт 34,125)
  const drawn = (t, w, h) => !!t && Math.abs(t.rect[0] - w) < 0.5 && Math.abs(t.rect[1] - h) < 0.5;
  const bt = (t348.bookmarks && t348.bookmarks.targets) || {};
  const sort = bt["#mBookmarks .m-bm-sort"];
  const add = bt["#mBookmarks .m-bm-chip-add"];
  report.touchVerdict = {
    // «Закрыть» настроек: рисунок 26×26, зона ≥ 44×44 с углами, сетка ряда без изменений
    settingsClose: !!(big(t348.settingsClose) && drawn(t348.settingsClose, 26, 26) && t348.settingsClose.grid),
    // «Сортировка» 32×32 и «+» 34×34 — рисунок прежний, зона ≥ 44×44 с углами
    bookmarksIcons: !!(big(sort) && drawn(sort, 32, 32) && big(add) && drawn(add, 34, 34)),
    bookmarksGrid: !!(t348.bookmarks && t348.bookmarks.grid && Object.values(t348.bookmarks.grid).every(Boolean)),
    // строка папки: кнопка накрывает строку с кромками, клик по кромке открывает группу
    folderRow: !!(t348.folderRow && t348.folderRow.opensByEdgeClick && t348.folderRow.covers && Object.values(t348.folderRow.edge).every(Boolean)),
    // поле правила split и его кнопки — высота ≥ 36 px (тумблер — зона 44)
    vpnRuleField36: !!(t348.vpn && t348.vpn.ruleInputHeight >= 36 && t348.vpn.ruleBtnHeight >= 36 && big(t348.vpn.switch)),
  };
  for (const [k, ok] of Object.entries(report.touchVerdict)) if (!ok) { report.errors.push("touch: " + k); process.exitCode = 1; }
  console.log(`  цели касания (duopulse-348): ${Object.entries(report.touchVerdict).map(([k, v]) => k + "=" + v).join(" ")} | красных lint-разделов: ${bad.length}`);

} catch (e) {
  report.errors.push("fatal: " + String(e.message).slice(0, 500));
  console.log("FATAL " + String(e.message).slice(0, 400));
  process.exitCode = 1;
} finally {
  try { ui?.close(); } catch { /* n/a */ }
  try { adb("forward", "--remove", `tcp:${CDP_PORT}`); } catch { /* нет */ }
  await new Promise((res) => server.close(res));
  report.finished = new Date().toISOString();
  fs.writeFileSync(RESULT, JSON.stringify(report, null, 2));
  console.log(`отчёт: ${RESULT} | скриншоты: ${OUT_DIR}`);
}

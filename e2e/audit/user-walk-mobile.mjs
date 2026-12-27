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
//      вёрстки (безымянные кнопки, цели < 36 px, обрезанный текст), ошибки
//      консоли UI-webview.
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

const lint = (minPx) => `(() => {
  const vw = innerWidth, vh = innerHeight;
  const vis = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && cs.opacity !== "0"; };
  const name = (el) => (el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("placeholder") || (el.labels && el.labels[0] ? el.labels[0].textContent : "") || el.textContent || "").replace(/\\s+/g, " ").trim();
  const out = { vw, vh, dpr: devicePixelRatio, docOverflowX: document.documentElement.scrollWidth - vw, controls: 0, unnamed: [], small: [], clipped: [], smallN: 0, clippedN: 0 };
  for (const el of document.querySelectorAll("button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=menuitem]")) {
    if (!vis(el)) continue;
    out.controls++;
    const r = el.getBoundingClientRect();
    if (r.bottom < 0 || r.top > vh) continue;
    const nm = name(el);
    if (!nm) out.unnamed.push(el.tagName + (el.id ? "#" + el.id : "") + "." + String(el.className).slice(0, 40));
    const hr = /^(checkbox|radio)$/.test(el.type) && el.labels && el.labels[0] ? el.labels[0].getBoundingClientRect() : r;
    if (el.tagName !== "SELECT" && el.type !== "range" && (hr.width < ${minPx} || hr.height < ${minPx})) { out.smallN++; if (out.small.length < 14) out.small.push(el.tagName + (el.id ? "#" + el.id : "") + " " + Math.round(hr.width) + "x" + Math.round(hr.height) + " \\"" + nm.slice(0, 30) + "\\""); }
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

const report = { started, apk: APK, serial: SERIAL, sections: [], overlay: {}, security: {}, memory: {}, console: [], errors: [], notes: [] };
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

  // --- A. разделы старта -------------------------------------------------------
  await phase("start", async () => {
    const l = await ui.eval(lint(36));
    report.sections.push({ page: "start", title: await ui.eval("document.title"), lint: l, inventory: await ui.eval(INVENTORY), shot: await shot("01-start.png"), sheets: await visibleSheets() });
    console.log(`  старт: controls=${l.controls} unnamed=${l.unnamed.length} small=${l.smallN} clipped=${l.clippedN} overflowX=${l.docOverflowX} | ${await shot("01-start.png")}`);
  });

  await phase("menu", async () => {
    await clickId("mMenu");
    await sleep(700);
    const items = await ui.eval(`[...document.querySelectorAll('#mMenuWrap .m-menu-item')].map((b) => (b.id ? "#" + b.id + " " : "") + b.textContent.trim().slice(0, 40))`);
    report.sections.push({ page: "menu", items, shot: await shot("02-menu.png") });
    console.log(`  «⋮»: ${items.join(" | ")}`);
  });

  const openSheet = async (page, open, name, close = closeDom) => {
    await phase(page, async () => {
      await open();
      await sleep(900);
      const l = await ui.eval(lint(36));
      const text = await ui.eval(`document.body.innerText.replace(/\\s+/g, " ").slice(0, 500)`);
      const s1 = await shot(`${name}.png`);
      const s2 = await fullShot(`${name}-full.png`);
      await close();
      report.sections.push({ page, lint: l, text, shot: s1, full: s2, sheets: await visibleSheets() });
      console.log(`  ${page}: controls=${l.controls} unnamed=${l.unnamed.length} small=${l.smallN} clipped=${l.clippedN} | ${s1} | ${s2}`);
    });
  };
  await openSheet("settings", async () => { await clickId("mMenu"); await sleep(400); await clickId("mSettingsOpen"); }, "03-settings", async () => { await clickId("mSettingsClose").catch(() => {}); await closeDom(); });
  await openSheet("bookmarks", () => ui.eval("window.__duopulseShowBookmarks(), 1"), "04-bookmarks");
  await openSheet("vpn", () => ui.eval("window.__duopulseShowVpn(), 1"), "05-vpn");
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
    await adb("shell", "input", "keyevent", "4"); // «назад» закрывает лист, оверлей возвращается
    await sleep(600);
    console.log(`  оверлей: open=${report.overlay.open} | шапка: ${report.overlay.header.join(" ¦ ")}`);
  });

  await phase("overlay-menu", async () => {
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

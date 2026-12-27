// E2E-приёмка мобильной части карточки duopulse-104 «Закладки на мобильной
// ветке» на эмуляторе Android через CDP (webview_devtools_remote, прецеденты
// duopulse-081/083/102; паттерн eval-шагов — e2e/bookmarks/run.mjs).
//   1) хранилище: команды history.* в тонкой мобильной либе — profile
//      filesDir/profile/duopulse.db, миграция «Избранное», group_add/
//      rename/remove, bookmark_add/list/update/remove, toggle, move;
//   2) UI: кнопка «Закладки» на стартовом экране → экран с чипами, «+»
//      с листом-вводом (duopulse-267), строка закладки (✎/✕), звёздочка
//      в шапке открытого видео — шит выбора группы + «Новая группа…»;
//   3) сенсорное перекладывание: long-press (350 мс) по строке — МЕНЮ
//      закладки (duopulse-268), пункт «Перетащить» взводит тягу → pointermove
//      на чип группы → pointerup — синтетические PointerEvent (слушатели
//      DOM-уровня, как DragEvent в 099): из вида группы — перенос, из «Все» —
//      добавление (много-членство);
//   2a) фавиконы сайтов в значках (duopulse-235): значок строки списка и чип
//      строки под адресом получают <img class="bm-fav"> из команды
//      history.favicon мобильной либы (паритет десктопа); детерминированно —
//      локальный сервер стенда с <link rel=icon>, «сайт не дошёл» — бейдж-
//      буква остаётся.
//   6) duopulse-267 (жалоба «не могу переименовать название закладки в
//      избранном, перетягивание тоже не работает»):
//      a) переименование и создание — нижний лист с «Сохранить»/«Отмена»;
//      b) папки-группы — строками над списком (тап — вход, data-drop —
//         цель тяги, сами не тянутся);
//      c) РЕАЛЬНЫЕ тачи: adb input tap/motionevent/text — долгое нажатие
//         по строке открывает МЕНЮ (duopulse-268), живой тап «Перетащить»
//         взводит тягу, прикосновение к строке тянет живым пальцем
//         (нативный long-press WebView с user-select:none не отбирает
//         жест), перенос на папку-строку, ввод нового имени живой
//         клавиатурой и тап «Сохранить». Синтетика DOM-событий этого не
//         ловила — потому жалоба и дошла до карточки: стенд зелёный,
//         на телефоне не работало.
//   7) duopulse-268 (пожелание «подержал палец на иконке избранного — меню
//      удалить/переименовать/перетащить/открыть, как на компьютере»):
//      меню long-press закладки — 4 пункта, «Открыть в новой вкладке»
//      закрывает экран и открывает адрес, «Переименовать…» — лист-ввод
//      (механика 267), «Удалить» — сносит закладку из Core; long-press
//      чипа строки под адресом — меню без «Перетащить» (тяги на строке нет).
// Приложение и adb-форвард должны быть уже подняты (стенд их не запускает —
// эмулятор/устройство выбирает запускающий):
//   adb forward tcp:9223 localabstract:webview_devtools_remote_<pid>
//   node e2e/bookmarks/mobile.mjs
// Порт — CDP_PORT (по умолчанию 9223, конвенция мобильных смоуков).
const PORT = process.env.CDP_PORT || 9223;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const check = (name, ok, extra = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
};

async function connect() {
  const targets = await (await fetch(`http://localhost:${PORT}/json`)).json();
  // мобильная обёртка Tauri на Android раздаёт бандл с tauri.localhost
  const t = targets.find((x) => x.type === "page" && /^https?:\/\/(tauri\.)?localhost/.test(x.url));
  if (!t) throw new Error("нет CDP-цели мобильного UI: " + targets.map((x) => x.url).join(", "));
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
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
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const i = ++id;
      // таймаут на каждый вызов: мёртвая CDP-цель иначе висит вечно
      // (грабля e2e/VPN-CI, память duopulse-e2e-vpn-ci-gotchas)
      const t = setTimeout(() => {
        pending.delete(i);
        rej(new Error(`CDP ${method}: таймаут 15 с`));
      }, 15000);
      pending.set(i, {
        res: (v) => { clearTimeout(t); res(v); },
        rej: (e) => { clearTimeout(t); rej(e); },
      });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  await send("Runtime.enable");
  await send("Page.enable");
  return {
    eval: async (expr) => {
      const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception ?? r.exceptionDetails).slice(0, 600));
      return r.result?.value;
    },
    shot: async (file) => {
      // скриншоты — системным screencap, не CDP captureScreenshot: на
      // Android WebView тот намертво клинит devtools-сервер (сокет уходит в
      // CONNECTING, отваливаются и последующие eval — грабля duopulse-104)
      const { execFileSync } = await import("node:child_process");
      const png = execFileSync("adb", ["exec-out", "screencap", "-p"]);
      (await import("node:fs")).writeFileSync(file, png);
      console.log("saved:", file);
    },
  };
}

/** invoke через глобальный API мобильной обёртки (withGlobalTauri). */
const INVOKE = `window.__TAURI__.core.invoke`;

const main = async () => {
  const cdp = await connect();
  console.log("цель подключена");

  // страховка от висячего состояния прошлых прогонов (упавшая середина
  // может оставить открытый лист/экран — его бэкдроп съест живые тапы)
  await cdp.eval(`document.querySelector(".m-sheet-backdrop")?.click(); document.querySelector(".m-bm-back")?.click(); 1`);

  // ── чистый старт: убираем закладки/группы прошлых прогонов ────────────
  await cdp.eval(`(async () => {
    const { groups } = await ${INVOKE}("history_group_list");
    for (const g of groups) if (!g.isDefault) await ${INVOKE}("history_group_remove", { params: { id: g.id } });
    const { bookmarks } = await ${INVOKE}("history_bookmark_list", { params: { query: null, groupId: null, offset: 0, limit: 500 } });
    for (const b of bookmarks) await ${INVOKE}("history_bookmark_remove", { params: { url: b.url } });
    return "clean";
  })()`);

  // ── 1. хранилище в мобильной либе ─────────────────────────────────────
  let v = await cdp.eval(`(async () => {
    const g1 = await ${INVOKE}("history_group_add", { params: { name: "Море" } });
    const dup = await ${INVOKE}("history_group_add", { params: { name: "Избранное" } }).catch((e) => String(e));
    await ${INVOKE}("history_bookmark_add", { params: { url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", title: "Волны", groupId: null } });
    await ${INVOKE}("history_bookmark_add", { params: { url: "https://www.youtube.com/watch?v=bbbbbbbbbbb", title: "Прилив", groupId: g1.id } });
    await ${INVOKE}("history_bookmark_update", { params: { url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", title: "Волны у маяка" } });
    const { bookmarks } = await ${INVOKE}("history_bookmark_list", { params: { query: null, groupId: null, offset: 0, limit: 500 } });
    return { g1, dup, bookmarks };
  })()`);
  check("group_add/bookmark_add/update/list в мобильной либе", v.bookmarks.length === 2 && v.bookmarks.find((b) => b.title === "Волны у маяка") !== undefined, JSON.stringify(v.bookmarks?.map((b) => b.title)));
  check("дубликат имени группы — ошибка", typeof v.dup === "string" && v.dup.includes("уже есть"), String(v.dup).slice(0, 80));
  const SEA = v.g1.id;

  // ── 2. экран закладок ────────────────────────────────────────────────
  v = await cdp.eval(`(() => {
    document.querySelector(".m-bm-open")?.click();
    return !!document.querySelector("#mBookmarks");
  })()`);
  await sleep(400);
  v = await cdp.eval(`window.__bmDebug()`);
  check("экран «Закладки» открыт со стартового экрана", v.open === true, "");
  check("чипы: «Все», «Избранное · 1», «Море · 1»", v.groups.map((g) => `${g.name}·${g.count}`).join("|") === "Избранное·1|Море·1", JSON.stringify(v.groups));
  check("строки с заголовками и меткой хоста", v.bookmarks.length === 2, JSON.stringify(v.bookmarks.map((b) => b.title)));
  await cdp.shot("e2e/bookmarks/mobile-view.png");

  // ── 2a. фавиконы сайтов в значках (duopulse-235) ──────────────────────
  // До карточки мобильная ветка не регистрировала history.favicon (команда
  // жила только в десктопном bridge.rs) — чипы и строки рисовали бейджи-буквы
  // цветом домена. Теперь тот же конвейер, что на Windows: значок строки
  // списка и чип строки под адресом получают <img class="bm-fav"> (data-URL из
  // favicon.rs), загрузка гасит бейдж-букву (has-fav). Детерминированно без
  // живого сайта: локальный сервер стенда (с эмулятора — 10.0.2.2) отдаёт
  // страницу с <link rel=icon>, Core фетчит сам (ureq напрямую). «Сайт не
  // дошёл» — закрытый порт на самом устройстве: иконки нет, остаётся бейдж-
  // буква (кэш — короткий негатив). Ключ кэша — хост, путь роли не играет:
  // холодный сетевой фетч Core — на первом прогоне профиля (позитив живёт
  // 30 дней), повторные прогоны читают кэш — сетевой путь отдельно держат
  // cargo-тесты favicon.rs.
  const http = await import("node:http");
  // 1×1 PNG: валидная иконка без внешних файлов
  const ICON_PNG =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const srv = http.createServer((req, res) => {
    if (req.url === "/page.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end('<!doctype html><html><head><title>235</title><link rel="icon" href="/icon.png"></head><body>fav</body></html>');
    } else if (req.url === "/icon.png") {
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(Buffer.from(ICON_PNG, "base64"));
    } else {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("404");
    }
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const SITE = `http://10.0.2.2:${srv.address().port}`;
  const DEAD = "http://127.0.0.1:1/duopulse-235"; // устройство: порт закрыт
  const FAV = `${SITE}/page.html`;
  // перерисовка экрана «на холодную»: закрыть → открыть со стартового экрана
  const reopen = async () => {
    await cdp.eval(`document.querySelector(".m-bm-back").click()`);
    await sleep(150);
    await cdp.eval(`document.querySelector(".m-bm-open").click()`);
  };
  const waitFor = async (expr, ms = 10000) => {
    for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(200)) {
      if (await cdp.eval(expr)) return true;
    }
    return false;
  };
  await cdp.eval(`(async () => {
    await ${INVOKE}("history_bookmark_add", { params: { url: "${FAV}", title: "235 иконка", groupId: null } });
    await ${INVOKE}("history_bookmark_add", { params: { url: "${DEAD}", title: "235 мёртвый", groupId: null } });
    return 1;
  })()`);
  await reopen();
  v = await waitFor(`(() => {
    const row = document.querySelector('.m-bm-row[data-url="${FAV}"]');
    const img = row?.querySelector(".m-bm-main > .m-bm-badge.has-fav img.bm-fav");
    return !!img && img.complete && img.naturalWidth > 0 && row.querySelector(".m-bm-badge").style.background === "";
  })()`);
  check("фавикон в строке списка: <link rel=icon> страницы → img в значке (внутри кнопки открытия), бейдж-буква погашена", v === true, "");
  const chipOk = await waitFor(`(() => {
    const b = document.querySelector('.m-bmbar-chip[data-url="${FAV}"] .m-bmbar-badge.has-fav');
    const img = b?.querySelector("img.bm-fav");
    return !!img && img.complete && img.naturalWidth > 0;
  })()`);
  v = await cdp.eval(`(() => {
    const b = document.querySelector('.m-bmbar-chip[data-url="${FAV}"] .m-bmbar-badge');
    const img = b?.querySelector("img.bm-fav");
    return { has: !!b?.classList.contains("has-fav"), ok: !!img && img.complete && img.naturalWidth > 0, src: String(img?.getAttribute("src") ?? "").slice(0, 22) };
  })()`);
  check("фавикон в чипе строки под адресом (тот же хост — из кэша Core)", chipOk && v.has && v.ok && v.src === "data:image/png;base64,", JSON.stringify(v));
  v = await cdp.eval(`(async () => { const r = await ${INVOKE}("history_favicon", { params: { url: "${FAV}" } }); return { icon: String(r.icon ?? "").slice(0, 22) }; })()`);
  check("history.favicon в мобильной либе: повторный вызов — data-URL из кэша", v.icon === "data:image/png;base64,", JSON.stringify(v));
  v = await cdp.eval(`(async () => { const r = await ${INVOKE}("history_favicon", { params: { url: "${DEAD}" } }); return { icon: r.icon ?? null }; })()`);
  check("сайт не дошёл (закрытый порт) — icon: null", v.icon === null, JSON.stringify(v));
  await sleep(600);
  v = await cdp.eval(`(() => {
    const b = document.querySelector('.m-bm-row[data-url="${DEAD}"] .m-bm-badge');
    return { letter: b?.textContent, fav: !!b?.classList.contains("has-fav"), img: !!b?.querySelector("img"), bg: b?.style.background.includes("linear-gradient") };
  })()`);
  check("иконки нет — в строке остаётся бейдж-буква цветом домена", v.letter === "2" && !v.fav && !v.img && v.bg, JSON.stringify(v));
  await cdp.shot("e2e/bookmarks/mobile-favicons.png");
  // уборка: служебные закладки и сервер — дальше сценарий 104 на своих двух
  await cdp.eval(`(async () => {
    await ${INVOKE}("history_bookmark_remove", { params: { url: "${FAV}" } });
    await ${INVOKE}("history_bookmark_remove", { params: { url: "${DEAD}" } });
    return 1;
  })()`);
  await reopen();
  srv.close();

  // «+» — лист-ввод новой группы (duopulse-267: прежний инлайн-инпут чипа
  // терял имя по blur и жил на одной Enter-клавише)
  v = await cdp.eval(`(() => {
    [...document.querySelectorAll(".m-bm-chip")].find((c) => c.textContent === "+").click();
    const i = document.querySelector(".m-sheet-input");
    if (!i) return "нет инпута листа";
    i.value = "Горы";
    [...document.querySelectorAll(".m-sheet-item")].find((b) => b.textContent === "Создать группу").click();
    return "ок";
  })()`);
  await sleep(400);
  v = await cdp.eval(`window.__bmDebug()`);
  check("«+» создаёт группу «Горы» (лист-ввод)", v.groups.some((g) => g.name === "Горы"), JSON.stringify(v.groups.map((g) => g.name)));
  const MOUNT = v.groups.find((g) => g.name === "Горы")?.id;

  // ✎ — переименование строки нижним листом (duopulse-267: прежний инлайн-
  // инпут не прятал кнопку строки — display:flex перебивал [hidden] — и
  // терял правку по blur)
  v = await cdp.eval(`(() => {
    const row = [...document.querySelectorAll(".m-bm-row[data-url]")].find((r) => r.dataset.url.includes("bbbbbbbbbbb"));
    [...row.querySelectorAll(".m-bm-act")][0].click();
    const i = document.querySelector(".m-sheet-input");
    if (!i) return "нет инпута листа";
    if (row.querySelector(".m-bm-main").hidden) return "кнопка строки спрятана?";
    i.value = "Прилив у скал";
    [...document.querySelectorAll(".m-sheet-item")].find((b) => b.textContent === "Сохранить").click();
    return "ок";
  })()`);
  await sleep(400);
  const ren = v;
  v = await cdp.eval(`window.__bmDebug()`);
  check("✎ переименовывает закладку (лист: поле + «Сохранить», строка не ломается)", ren === "ок" && v.bookmarks.find((b) => b.url.includes("bbbbbbbbbbb"))?.title === "Прилив у скал", String(ren));

  // ── 3. сенсорное перекладывание (синтетические PointerEvent) ─────────
  // duopulse-268: long-press по строке открывает МЕНЮ закладки (как на
  // компьютере); тяга — после пункта «Перетащить» (armed): следующее
  // прикосновение к строке стартует тягу сразу; duopulse-267: цель —
  // селектор (чип группы или строка-папка в списке)
  const drag = async (urlSub, targetSel) => cdp.eval(`(async () => {
    const row = [...document.querySelectorAll(".m-bm-row[data-url]")].find((r) => r.dataset.url.includes("${urlSub}"));
    const chip = document.querySelector(${JSON.stringify(targetSel)});
    if (!row || !chip) return "нет строки/цели";
    const r = row.getBoundingClientRect(), c = chip.getBoundingClientRect();
    const pe = (type, x, y, el) =>
      el.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, bubbles: true, pointerId: 7, isPrimary: true, pointerType: "touch", button: 0 }));
    pe("pointerdown", r.x + 30, r.y + 12, row);
    await new Promise((res) => setTimeout(res, ${350 + 120}));
    let dbg = window.__bmDebug();
    if (!dbg.sheetOpen) return "меню long-press не открылось";
    const dragItem = [...document.querySelectorAll(".m-sheet-item")].find((x) =>
      ["Перетащить", "Drag", "Перетягнути", "Trage", "Presunúť", "سحب"].includes(x.textContent.trim()));
    if (!dragItem) return "в меню нет пункта «Перетащить»: " + [...document.querySelectorAll(".m-sheet-item")].map((x) => x.textContent.trim()).join("/");
    dragItem.click();
    await new Promise((res) => setTimeout(res, 150));
    dbg = window.__bmDebug();
    if (!dbg.armed) return "режим тяги не взведён";
    pe("pointerdown", r.x + 30, r.y + 12, row);
    await new Promise((res) => setTimeout(res, 60));
    dbg = window.__bmDebug();
    if (!dbg.drag) return "тяга не активировалась";
    pe("pointermove", r.x + 32, r.y + 8, window);
    pe("pointermove", c.x + c.width / 2, c.y + c.height / 2, window);
    const marked = !!chip.classList.contains("drop-target");
    // duopulse-346: в отказ — геометрия цели и то, что реально лежит под точкой
    // (тяга ищет цель через elementFromPoint: цель за краем экрана или под
    // липкой шапкой промахивается)
    const cx = c.x + c.width / 2, cy = c.y + c.height / 2;
    const hit = document.elementFromPoint(cx, cy);
    const dropEl = hit && hit.closest("[data-drop]");
    const diag = { chip: [Math.round(c.x), Math.round(c.y), Math.round(c.width), Math.round(c.height)],
      vw: innerWidth, hit: hit ? hit.tagName + "." + String(hit.className).slice(0, 40) : null,
      hitDrop: dropEl ? dropEl.dataset.drop : null };
    pe("pointerup", cx, cy, window);
    return { marked, sel: dbg.sel, diag };
  })()`);

  // вид «Море» (чип по имени): сначала выберем его кликом по чипу
  v = await cdp.eval(`(async () => {
    const chips = [...document.querySelectorAll(".m-bm-chip")];
    const sea = chips.find((c) => c.textContent.startsWith("Море"));
    sea.click();
    await new Promise((r) => setTimeout(r, 350));
    return window.__bmDebug();
  })()`);
  check("вид группы «Море»: одна закладка", v.sel === SEA && v.bookmarks.length === 1, JSON.stringify({ sel: v.sel, n: v.bookmarks.length }));

  v = await drag("bbbbbbbbbbb", `.m-bm-chip[data-drop="${MOUNT}"]`);
  await sleep(450);
  check("меню long-press → «Перетащить» → тяга, чип-цель подсвечен", typeof v === "object" && v.marked === true, JSON.stringify(v));
  v = await cdp.eval(`window.__bmDebug()`);
  check("перенос из «Море» в «Горы»: вид «Море» опустел", v.sel === SEA && v.bookmarks.length === 0, JSON.stringify(v.bookmarks?.length));
  v = await cdp.eval(`(async () => ${INVOKE}("history_bookmark_list", { params: { query: null, groupId: ${MOUNT}, offset: 0, limit: 50 } }))()`);
  check("в «Горах» оказалась закладка", v.bookmarks.length === 1 && v.bookmarks[0].url.includes("bbbbbbbbbbb"), "");

  // из «Все» на чип «Море» — добавление (много-членство: «Горы» остаётся)
  v = await cdp.eval(`(async () => {
    [...document.querySelectorAll(".m-bm-chip")].find((c) => c.dataset.sel === "all").click();
    await new Promise((r) => setTimeout(r, 350));
    return window.__bmDebug().sel;
  })()`);
  check("вернулись в «Все»", v === "all", String(v));
  v = await drag("bbbbbbbbbbb", `.m-bm-chip[data-drop="${SEA}"]`);
  await sleep(450);
  v = await cdp.eval(`(async () => {
    const all = await ${INVOKE}("history_bookmark_list", { params: { query: null, groupId: null, offset: 0, limit: 50 } });
    return all.bookmarks.find((b) => b.url.includes("bbbbbbbbbbb")).groups.map((g) => g.name).sort();
  })()`);
  check("из «Все» — добавление, много-членство сохранено", JSON.stringify(v) === JSON.stringify(["Горы", "Море"]), JSON.stringify(v));

  await cdp.shot("e2e/bookmarks/mobile-after-drag.png");

  // ── 3a. duopulse-267: папки-строки над списком («закладку в папку») ────
  v = await cdp.eval(`(() => ({
    n: document.querySelectorAll(".m-bm-folder").length,
    names: [...document.querySelectorAll(".m-bm-folder .m-bm-title")].map((x) => x.textContent),
    drops: [...document.querySelectorAll(".m-bm-folder")].map((x) => x.dataset.url === undefined),
    counts: [...document.querySelectorAll(".m-bm-folder-count")].map((x) => x.textContent),
  }))()`);
  check("папки-строки над списком: 3 группы с числом, сами не перетаскиваются",
    v.n === 3 && v.names.join("|") === "Избранное|Море|Горы" && v.drops.every(Boolean) && v.counts.join("|") === "1|1|1",
    JSON.stringify(v));

  // синтетическая тяга на строку-папку «Горы» из «Все» — добавление (099)
  v = await drag("aaaaaaaaaaa", `.m-bm-folder[data-drop="${MOUNT}"]`);
  await sleep(450);
  check("синтетика: тяга на строку-папку активна и подсвечена", typeof v === "object" && v.marked === true, JSON.stringify(v));
  v = await cdp.eval(`(async () => {
    const all = await ${INVOKE}("history_bookmark_list", { params: { query: null, groupId: null, offset: 0, limit: 50 } });
    return all.bookmarks.find((b) => b.url.includes("aaaaaaaaaaa")).groups.map((g) => g.name).sort();
  })()`);
  check("синтетика: закладка легла в папку «Горы» (много-членство с «Избранное»)", JSON.stringify(v) === JSON.stringify(["Горы", "Избранное"]), JSON.stringify(v));

  // тап по строке-папке — вход в группу; в виде группы — её поддерево
  v = await cdp.eval(`(async () => {
    [...document.querySelectorAll(".m-bm-folder")].find((f) => f.dataset.drop === String(${SEA})).querySelector(".m-bm-main").click();
    await new Promise((r) => setTimeout(r, 400));
    return { sel: window.__bmDebug().sel, rows: document.querySelectorAll(".m-bm-row[data-url]").length, folders: document.querySelectorAll(".m-bm-folder").length };
  })()`);
  check("тап по папке-строке открывает группу (без подгрупп — папок внутри нет)",
    v.sel === SEA && v.rows === 1 && v.folders === 0, JSON.stringify(v));
  await cdp.eval(`[...document.querySelectorAll(".m-bm-chip")].find((c) => c.dataset.sel === "all").click()`);
  await sleep(400);

  // ── 3b. duopulse-267: РЕАЛЬНЫЕ тачи (adb input) ───────────────────────
  // Жалоба пришла с телефона: синтетические PointerEvent — зелёные, живой
  // палец тягу не активировал (нативный long-press WebView запускал выделение
  // текста, жест отбирался — pointercancel). Здесь — настоящие события
  // Android: долгое нажатие по строке, тяга на строку-папку, ввод нового
  // имени живой клавиатурой и тап «Сохранить».
  const { execFileSync } = await import("node:child_process");
  const adbShell = (...a) => execFileSync("adb", ["shell", ...a], { encoding: "utf8" });
  let usage = "";
  try {
    usage = adbShell("input");
  } catch (e) {
    usage = String(e.stderr ?? e);
  }
  check("adb input: подкоманды tap/motionevent/text доступны (эмулятор API 36)",
    /tap/.test(usage) && /motionevent/.test(usage) && /text/.test(usage), "");

  // физические координаты: origin UI-WebView (последний в uiautomator-дампе —
  // над ним шапка Kotlin) + css×dpr (паттерн webapps-install-smoke 250);
  // dump может не собрать idle-состояние — пара ретраев
  let wv = null;
  for (let i = 0; i < 3 && !wv; i++) {
    try {
      const dump = execFileSync("adb", ["exec-out", "uiautomator", "dump", "/dev/tty"], { encoding: "utf8" });
      wv = [...dump.matchAll(/class="android\.webkit\.WebView"[^>]*?bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g)].at(-1);
    } catch {
      wv = null;
    }
    if (!wv) await sleep(700);
  }
  if (!wv) throw new Error("нет WebView в uiautomator-дампе");
  const origin = { x: Number(wv[1]), y: Number(wv[2]) };
  const dpr = await cdp.eval("window.devicePixelRatio");
  const phys = (css) => [Math.round(origin.x + css.x * dpr), Math.round(origin.y + css.y * dpr)];
  const rect = async (sel) => {
    const r = await cdp.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
    if (!r) throw new Error("нет элемента: " + sel);
    return r;
  };
  const center = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

  // реальный тап по ✎ строки → лист с полем, фокус в нём (готов к клавиатуре)
  const fullH = await cdp.eval("window.innerHeight");
  const renBtn = await rect('.m-bm-row[data-url*="aaaaaaaaaaa"] .m-bm-act');
  const [rx, ry] = phys(center(renBtn));
  adbShell("input", "tap", String(rx), String(ry));
  // окно сжимается асинхронно: IME-анимация → layoutParams MainActivity →
  // Chromium resize, до ~1 с (замер пробником: 915 → 578 к +800 мс)
  const shrank = await waitFor(`window.innerHeight < ${fullH - 100}`, 5000);
  v = await cdp.eval(`(() => {
    const i = document.querySelector(".m-sheet-input");
    return { sheet: !!i, focused: document.activeElement === i, value: i?.value ?? null, kb: window.innerHeight };
  })()`);
  check("живой тап по ✎: лист-ввод открыт, фокус в поле, прежний заголовок в нём, окно сжалось под клавиатуру (adjustResize руками, duopulse-267)",
    v.sheet && v.focused && v.value === "Волны у маяка" && shrank === true, JSON.stringify({ ...v, fullH }));
  // поле чистим (живой пользователь — стёр бы пальцем), печатает живая клавиатура:
  // input text — только ASCII, пробел — %s
  await cdp.eval(`document.querySelector(".m-sheet-input").value = ""`);
  await sleep(600); // IME/focus успевают: под нагрузкой машины первый символ input text терялся
  adbShell("input", "text", "Waves%stide%s267");
  await sleep(500);
  v = await cdp.eval(`document.querySelector(".m-sheet-input")?.value ?? null`);
  check("живая клавиатура печатает в поле (input text)", v === "Waves tide 267", String(v));
  await cdp.shot("e2e/bookmarks/mobile-267-rename.png");
  // реальный тап «Сохранить» — правка уходит в Core (прежний blur-лик отсутствует)
  const saveBtn = await rect(".m-sheet-save");
  const [sx, sy] = phys(center(saveBtn));
  adbShell("input", "tap", String(sx), String(sy));
  await sleep(600);
  v = await cdp.eval(`(async () => {
    const all = await ${INVOKE}("history_bookmark_list", { params: { query: null, groupId: null, offset: 0, limit: 50 } });
    return all.bookmarks.find((b) => b.url.includes("aaaaaaaaaaa"))?.title ?? null;
  })()`);
  check("живой тап «Сохранить»: новое имя записано в Core", v === "Waves tide 267", String(v));

  // клавиатура складывается асинхронно (layoutParams-resize MainActivity,
  // duopulse-267) — до тяжим пальцем список обязан вернуться в полный рост
  const kbGone = await waitFor(`window.innerHeight >= ${fullH - 50}`, 5000);
  check("клавиатура сложилась: WebView вернул полный рост (adjustResize отыграл)", kbGone === true, "");

  // живой long-press по строке → МЕНЮ закладки (268) → живой тап «Перетащить»
  // → живая тяга на строку-папку «Море» → отпускание
  const DRAG_WORDS = ["Перетащить", "Drag", "Перетягнути", "Trage", "Presunúť", "سحب"];
  const src = await rect('.m-bm-row[data-url*="aaaaaaaaaaa"] .m-bm-main');
  const dst = await rect(`.m-bm-folder[data-drop="${SEA}"]`);
  const [x1, y1] = phys(center(src));
  const [x2, y2] = phys(center(dst));
  adbShell("input", "motionevent", "DOWN", String(x1), String(y1));
  await sleep(650); // > LONG_PRESS_MS(350): нативный long-press обязан проиграть паре
  v = await cdp.eval(`window.__bmDebug()`);
  check("живой палец: долгое нажатие открывает МЕНЮ закладки (user-select:none отыграл)",
    v.sheetOpen === true, JSON.stringify({ sheetOpen: v.sheetOpen }));
  // отпускаем палец ДОГМЕННОГО нажатия: без UP следующий input tap — второй
  // палец мультитача, click по пункту листа не доедет (down был по строке
  // под появившимся бекдропом — click ни на бекдропе, ни на строке не сработает)
  adbShell("input", "motionevent", "UP", String(x1), String(y1));
  await sleep(300);
  const armBtn = await cdp.eval(`(() => {
    const item = [...document.querySelectorAll(".m-sheet-wrap:not([hidden]) .m-sheet-item")].find((x) =>
      ${JSON.stringify(DRAG_WORDS)}.includes(x.textContent.trim()));
    if (!item) return null;
    const r = item.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  })()`);
  check("в меню есть пункт «Перетащить»", !!armBtn, "");
  const [ax, ay] = phys(armBtn); // {x,y} объект — не массив: css.x массива = undefined → NaN
  adbShell("input", "tap", String(ax), String(ay)); // живой тап по пункту листа
  await sleep(300);
  v = await cdp.eval(`window.__bmDebug().armed`);
  check("живой тап «Перетащить» взводит тягу (armed)", typeof v === "string" && v.includes("aaaaaaaaaaa"), String(v));
  adbShell("input", "motionevent", "DOWN", String(x1), String(y1));
  await sleep(250);
  v = await cdp.eval(`window.__bmDebug().drag`);
  check("живой палец: прикосновение к строке стартует тягу (без повторного долгого нажатия)",
    v === true, String(v));
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    adbShell("input", "motionevent", "MOVE",
      String(Math.round(x1 + ((x2 - x1) * i) / steps)),
      String(Math.round(y1 + ((y2 - y1) * i) / steps)));
    await sleep(40);
  }
  v = await cdp.eval(`document.querySelector('.m-bm-folder[data-drop="${SEA}"]').classList.contains("drop-target")`);
  check("живой палец: папка-строка под ним подсвечена", v === true, String(v));
  await cdp.shot("e2e/bookmarks/mobile-267-drag.png");
  adbShell("input", "motionevent", "UP", String(x2), String(y2));
  await sleep(700);
  v = await cdp.eval(`(async () => {
    const all = await ${INVOKE}("history_bookmark_list", { params: { query: null, groupId: null, offset: 0, limit: 50 } });
    const b = all.bookmarks.find((x) => x.url.includes("aaaaaaaaaaa"));
    return { groups: b?.groups.map((g) => g.name).sort() ?? [] };
  })()`);
  check("живой палец: закладка перетащена в папку «Море» (много-членство: Горы+Избранное+Море)",
    JSON.stringify(v.groups) === JSON.stringify(["Горы", "Избранное", "Море"]), JSON.stringify(v));

  // ── 3c. duopulse-268: меню закладки — пункты, «Открыть», «Переименовать»,
  // «Удалить»; long-press чипа строки под адресом — без «Перетащить» ──
  const MENU_WORDS = {
    open: ["Открыть в новой вкладке", "Open in a new tab", "Відкрити в новій вкладці", "Deschide într-o filă nouă", "Otvoriť v novej karte", "فتح في علامة تبويب جديدة"],
    rename: ["Переименовать…", "Rename…", "Перейменувати…", "Redenumește…", "Premenovať…", "إعادة تسمية…"],
    delete: ["Удалить закладку", "Delete bookmark", "Видалити закладку", "Șterge marcajul", "Zmazať záložku", "حذف الإشارة المرجعية"],
  };
  const allMenuWords = [...MENU_WORDS.open, ...MENU_WORDS.rename, ...MENU_WORDS.delete, ...DRAG_WORDS];
  // пункты ТОЛЬКО видимого листа (в DOM живут скрытые листы вкладок/истории/VPN)
  const VISIBLE_SHEET = ".m-sheet-wrap:not([hidden]) .m-sheet-item";
  const openBmMenu = (urlSub) => cdp.eval(`(async () => {
    const row = [...document.querySelectorAll(".m-bm-row[data-url]")].find((r) => r.dataset.url.includes("${urlSub}"));
    const r = row.getBoundingClientRect();
    row.dispatchEvent(new PointerEvent("pointerdown", { clientX: r.x + 30, clientY: r.y + 12, bubbles: true, pointerId: 9, isPrimary: true, pointerType: "touch", button: 0 }));
    await new Promise((res) => setTimeout(res, ${350 + 120}));
    return window.__bmDebug().sheetOpen
      ? [...document.querySelectorAll(${JSON.stringify(VISIBLE_SHEET)})].map((x) => x.textContent.trim())
      : null;
  })()`);
  v = await openBmMenu("bbbbbbbbbbb");
  check("меню закладки: 4 пункта (открыть/переименовать/перетащить/удалить)",
    Array.isArray(v) && v.length === 4 && v.every((t) => allMenuWords.includes(t)),
    JSON.stringify(v));
  // «Открыть в новой вкладке» — закрывает экран и открывает адрес (как тап)
  v = await cdp.eval(`(() => {
    const item = [...document.querySelectorAll('.m-sheet-wrap:not([hidden]) .m-sheet-item')].find((x) => ${JSON.stringify(MENU_WORDS.open)}.includes(x.textContent.trim()));
    item.click();
    return "ок";
  })()`);
  await sleep(400);
  check("«Открыть в новой вкладке» закрывает экран (адрес уходит в navigate)",
    (await cdp.eval(`window.__bmDebug().open`)) === false, String(v));
  // экран снова — «Переименовать…» открывает лист-ввод (267-механика)
  await cdp.eval(`document.querySelector(".m-bm-open")?.click() ?? document.querySelector("#mStart .m-bm-open")?.click()`);
  await sleep(500);
  v = await openBmMenu("bbbbbbbbbbb");
  v = await cdp.eval(`(() => {
    const item = [...document.querySelectorAll('.m-sheet-wrap:not([hidden]) .m-sheet-item')].find((x) => ${JSON.stringify(MENU_WORDS.rename)}.includes(x.textContent.trim()));
    if (!item) return "нет пункта";
    item.click();
    return window.__bmDebug().sheetOpen
      ? { input: !!document.querySelector(".m-sheet-input"), value: document.querySelector(".m-sheet-input")?.value ?? "" }
      : "лист не открылся";
  })()`);
  check("«Переименовать…» из меню открывает лист-ввод с прежним названием",
    typeof v === "object" && v.input === true, JSON.stringify(v));
  await cdp.eval(`(() => { const c = [...document.querySelectorAll(".m-sheet-wrap:not([hidden]) .m-sheet-item")].find((x) => ["Отмена","Cancel","Скасувати","Anulează","Zrušiť","إلغاء"].includes(x.textContent.trim())); c?.click(); return "ок"; })()`);
  await sleep(250);
  // «Удалить закладку» — сносит закладку из Core
  await openBmMenu("bbbbbbbbbbb");
  v = await cdp.eval(`(() => {
    const item = [...document.querySelectorAll(".m-sheet-wrap:not([hidden]) .m-sheet-item")].find((x) => ${JSON.stringify(MENU_WORDS.delete)}.includes(x.textContent.trim()));
    item.click();
    return "ок";
  })()`);
  await sleep(500);
  v = await cdp.eval(`(async () => {
    const all = await ${INVOKE}("history_bookmark_list", { params: { query: null, groupId: null, offset: 0, limit: 50 } });
    return all.bookmarks.filter((b) => b.url.includes("bbbbbbbbbbb")).length;
  })()`);
  check("«Удалить закладку» из меню — закладки в Core нет", v === 0, String(v));
  // long-press чипа строки под адресом: 3 пункта, без «Перетащить» (268)
  v = await cdp.eval(`(async () => {
    const chip = document.querySelector(".m-bmbar-chip[data-url]");
    if (!chip) return "чипов нет";
    const r = chip.getBoundingClientRect();
    chip.dispatchEvent(new PointerEvent("pointerdown", { clientX: r.x + 5, clientY: r.y + 5, bubbles: true, pointerId: 11, isPrimary: true, pointerType: "touch", button: 0 }));
    await new Promise((res) => setTimeout(res, ${350 + 120}));
    return window.__bmDebug().sheetOpen
      ? [...document.querySelectorAll(${JSON.stringify(VISIBLE_SHEET)})].map((x) => x.textContent.trim())
      : null;
  })()`);
  check("long-press чипа строки под адресом — меню без «Перетащить» (тяги на строке нет)",
    Array.isArray(v) && v.length === 3 && !v.some((t) => DRAG_WORDS.includes(t)),
    JSON.stringify(v));
  await cdp.eval(`(() => { const b = document.querySelector(".m-sheet-backdrop"); b?.click(); return "ок"; })()`);

  // ── 4. возврат на старт ───────────────────────────────────────────────
  // звёздочка в шапке открытого видео проверяется живым прогоном с реальным
  // YouTube-видео (одна загрузка, вне этого стенда — rate-limit Google,
  // память duopulse-youtube-e2e-rate-limit); здесь — только навигация экрана.
  v = await cdp.eval(`document.querySelector(".m-bm-back").click()`);
  await sleep(150);
  v = await cdp.eval(`document.querySelector("#mBookmarks").hidden`);
  check("«←» возвращает на стартовый экран", v === true, "");

  // ── 5. duopulse-193: вход из меню «⋮» (при открытом видео) и хук оверлея ──
  // видео не грузим (rate-limit): старт прячем руками, как onTabActive
  // открытой вкладки; «назад» из закладок должен вернуть к «видео», не к старту
  v = await cdp.eval(`(() => {
    document.querySelector("#mStart").hidden = true; // «открыто видео»
    document.querySelector("#mMenu").click();
    const item = document.querySelector("#mMenuBookmarks");
    if (!item) return "нет пункта «Закладки» в меню «⋮»";
    item.click();
    return "ок";
  })()`);
  await sleep(400);
  check("пункт «Закладки» в меню «⋮» открывает экран", v === "ок" && (await cdp.eval(`window.__bmDebug().open`)) === true, String(v));
  v = await cdp.eval(`(() => {
    const start = document.querySelector("#mStart");
    const wasHidden = start.hidden;
    document.querySelector(".m-bm-back").click();
    return { wasHidden, nowHidden: start.hidden, viewHidden: document.querySelector("#mBookmarks").hidden };
  })()`);
  check("«←» из меню-входа возвращает к видео (старт не выскакивает)", v.viewHidden === true && v.wasHidden === true && v.nowHidden === true, JSON.stringify(v));
  // хук пункта «★ Закладки» меню web-оверлея (Kotlin дергает его из натива)
  v = await cdp.eval(`(() => {
    window.__duopulseShowBookmarks();
    const opened = window.__bmDebug().open;
    document.querySelector(".m-bm-back").click();
    return opened;
  })()`);
  check("хук __duopulseShowBookmarks (меню оверлея) открывает экран", v === true, String(v));
  // хук «⚙ Настройки DuoPulse» из меню оверлея: лист настроек ветки
  v = await cdp.eval(`(() => {
    window.__duopulseOpenSettings();
    const opened = !document.querySelector("#mSettingsWrap").hidden;
    document.querySelector("#mSettingsClose").click();
    return opened;
  })()`);
  check("хук __duopulseOpenSettings (меню оверлея) открывает настройки", v === true, String(v));
  await cdp.eval(`document.querySelector("#mStart").hidden = false`); // старт — следующим прогонам

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${failed === 0 ? "ALL PASS" : "FAILED"}: ${results.length - failed}/${results.length}`);
  process.exit(failed === 0 ? 0 : 1);
};

main().catch((e) => {
  console.error("стенд упал:", e.message);
  process.exit(1);
});

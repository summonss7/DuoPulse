// Проба адреса иконки ЖИВОЙ страницы (duopulse-310/311): выражение-выражение,
// возвращает абсолютный href лучшего тега <link rel=…> либо null (страница
// иконок не объявляет). Приоритеты — те же, что у фетчера Core
// (src-tauri/src/favicon.rs: apple-touch-icon 180 › sizes any 512 ›
// sizes N › без sizes 32), чтобы подсказка сравнивалась с тем кандидатом,
// который фетчер взял бы первым. ЕДИНЫЙ ИСТОЧНИК: десктоп включает файл
// include_str! (favicon::PROBE_JS — ExecuteScript из Core), мобильная ветка
// читает ассетом (MobileWebHelper.probeFavicon, duopulse-311), юнит-тесты —
// src/mobile/favicon-probe.test.ts. Правки — здесь, не в копиях.
(() => {
const score = (l) => {
  const rel = l.relList;
  if ([...rel].some((r) => r === "apple-touch-icon")) return 180;
  if (!rel.contains("icon")) return 0;
  const s = (l.getAttribute("sizes") || "").trim().toLowerCase();
  if (!s) return 32;
  if (s === "any") return 512;
  return Math.max(0, ...s.split(/\s+/).map((x) => parseInt(x, 10) || 0));
};
let best = null, bs = 0;
for (const l of document.querySelectorAll("link[rel][href]")) {
  const sc = score(l);
  if (sc > bs) { bs = sc; best = l; }
}
return best ? best.href : null;
})()

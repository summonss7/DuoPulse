// Синхронизация TS-клиента bridge с контрактом (задача 1.1): клиент обязан
// покрывать все команды bridge/contract.json и звать их tauri-хендлеры.
// Вместе с cargo-тестом contract_file_is_up_to_date замыкает цепочку
// Rust-типы → contract.json → TS-клиент против ручных правок и рассинхрона.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi, beforeEach } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));

const { bridge } = await import("./client");

const contract = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../bridge/contract.json", import.meta.url)), "utf8"),
) as {
  version: number;
  commands: Record<string, { handler: string }>;
  events: Record<string, unknown>;
};

// контрактное имя → [путь в клиенте, пример params]
const cases: Record<string, { path: string[]; params?: unknown }> = {
  "bridge.version": { path: ["bridge", "version"] },
  "tabs.list": { path: ["tabs", "list"] },
  "tabs.open": { path: ["tabs", "open"], params: {} },
  "tabs.set_chrome_height": { path: ["tabs", "setChromeHeight"], params: { height: 112 } },
  "tabs.close": { path: ["tabs", "close"], params: { id: "tab-1" } },
  "tabs.reopen": { path: ["tabs", "reopen"] },
  "tabs.activate": { path: ["tabs", "activate"], params: { id: "tab-1" } },
  "tabs.move": { path: ["tabs", "move"], params: { id: "tab-2", beforeId: "tab-1" } },
  "tabs.sleep": { path: ["tabs", "sleep"], params: { id: "tab-1" } },
  "tabs.wake": { path: ["tabs", "wake"], params: { id: "tab-1" } },
  "nav.navigate": { path: ["nav", "navigate"], params: { url: "https://example.com/" } },
  "nav.resolve_omnibox": { path: ["nav", "resolveOmnibox"], params: { input: "rust lang" } },
  "nav.focus_page": { path: ["nav", "focusPage"] },
  "history.search": { path: ["history", "search"], params: { query: "youtube", limit: 8 } },
  "history.visit": { path: ["history", "visit"], params: { url: "https://example.com/", title: "" } },
  "history.list": { path: ["history", "list"], params: { query: null, offset: 0, limit: 100 } },
  "history.delete_urls": {
    path: ["history", "deleteUrls"],
    params: { urls: ["https://example.com/"] },
  },
  "history.delete_range": { path: ["history", "deleteRange"], params: { fromMs: 0, toMs: 123 } },
  "history.bookmark_add": {
    path: ["history", "bookmarkAdd"],
    params: { url: "https://example.com/", title: "Example", groupId: null },
  },
  "history.bookmark_remove": {
    path: ["history", "bookmarkRemove"],
    params: { url: "https://example.com/" },
  },
  "history.bookmark_update": {
    path: ["history", "bookmarkUpdate"],
    params: { url: "https://example.com/", title: "Новое имя" },
  },
  "history.bookmark_list": {
    path: ["history", "bookmarkList"],
    params: { query: null, groupId: null, offset: 0, limit: 200 },
  },
  "history.favicon": {
    path: ["history", "favicon"],
    params: { url: "https://www.youtube.com/" },
  },
  "history.favicon_hint": {
    path: ["history", "faviconHint"],
    params: { url: "https://www.youtube.com/", hint: "https://www.youtube.com/favicon.png" },
  },
  "history.group_list": { path: ["history", "groupList"] },
  "history.group_add": {
    path: ["history", "groupAdd"],
    params: { name: "Работа" },
  },
  "history.group_move": {
    path: ["history", "groupMove"],
    params: { id: 2, parentId: 1 },
  },
  "history.group_rename": {
    path: ["history", "groupRename"],
    params: { id: 2, name: "Проекты" },
  },
  "history.group_remove": {
    path: ["history", "groupRemove"],
    params: { id: 2 },
  },
  "history.group_set_sort": {
    path: ["history", "groupSetSort"],
    params: { id: 2, sortBy: "title" },
  },
  "history.group_toggle_bookmark": {
    path: ["history", "groupToggleBookmark"],
    params: { url: "https://example.com/", groupId: 2, on: true },
  },
  "history.bookmark_move": {
    path: ["history", "bookmarkMove"],
    params: { url: "https://example.com/", groupId: 2, position: 0 },
  },
  "history.group_reorder": {
    path: ["history", "groupReorder"],
    params: { id: 2, beforeId: 3 },
  },
  "history.bmbar_reorder": {
    path: ["history", "bmbarReorder"],
    params: { urls: ["https://example.com/"] },
  },
  "passwords.list": { path: ["passwords", "list"], params: { query: null, limit: null } },
  "passwords.add": {
    path: ["passwords", "add"],
    params: { url: "https://example.com/", title: null, username: "artem", password: "x" },
  },
  "passwords.update": {
    path: ["passwords", "update"],
    params: { id: 1, url: null, title: null, username: null, password: "y" },
  },
  "passwords.remove": { path: ["passwords", "remove"], params: { id: 1 } },
  "passwords.reveal": { path: ["passwords", "reveal"], params: { id: 1 } },
  "passwords.candidate": { path: ["passwords", "candidate"] },
  "passwords.resolve_candidate": {
    path: ["passwords", "resolveCandidate"],
    params: { action: "save" },
  },
  "passwords.import_chrome": { path: ["passwords", "importChrome"], params: {} },
  "auth.pending": { path: ["auth", "pending"] },
  "auth.respond": {
    path: ["auth", "respond"],
    params: { username: "admin", password: "router" },
  },
  "aila.status": { path: ["aila", "status"] },
  "aila.login": { path: ["aila", "login"], params: { username: "artem", password: "x" } },
  "aila.logout": { path: ["aila", "logout"] },
  "aila.sync_now": { path: ["aila", "syncNow"] },
  "nav.go_back": { path: ["nav", "goBack"] },
  "nav.go_forward": { path: ["nav", "goForward"] },
  "nav.reload": { path: ["nav", "reload"] },
  "settings.get": { path: ["settings", "get"], params: { key: "proxy" } },
  "settings.set": {
    path: ["settings", "set"],
    params: {
      key: "proxy",
      value: { enabled: false, proto: "socks5", host: "127.0.0.1", port: 1080, login: null },
    },
  },
  "settings.get_all": { path: ["settings", "getAll"] },
  "settings.apply": {
    path: ["settings", "apply"],
    params: { search: { engine: "google" } },
  },
  "settings.export": {
    path: ["settings", "export"],
    params: { path: "D:\\duopulse-profile.json", includeSecrets: false },
  },
  "settings.import": {
    path: ["settings", "import"],
    params: { path: "D:\\duopulse-profile.json" },
  },
  "newtab.get_tiles": { path: ["newtab", "getTiles"] },
  "newtab.set_tiles": {
    path: ["newtab", "setTiles"],
    params: { tiles: [{ url: "https://example.com/", title: "" }], hidden: [] },
  },
  "vpn.set_enabled": { path: ["vpn", "setEnabled"], params: { on: true } },
  "vpn.status": { path: ["vpn", "status"] },
  "vpn.test_connection": { path: ["vpn", "testConnection"] },
  "vpn.import_profile": {
    path: ["vpn", "importProfile"],
    params: { path: "C:\wg\my.conf" },
  },
  "vpn.list_profiles": { path: ["vpn", "listProfiles"] },
  "vpn.remove_profile": { path: ["vpn", "removeProfile"], params: { id: "abc123" } },
  "vpn.use_profile": { path: ["vpn", "useProfile"], params: { id: null } },
  "vpn.set_mode": { path: ["vpn", "setMode"], params: { mode: "split" } },
  "vpn.get_rules": { path: ["vpn", "getRules"] },
  "vpn.add_rule": { path: ["vpn", "addRule"], params: { domain: "example.com", route: "tunnel" } },
  "vpn.remove_rule": { path: ["vpn", "removeRule"], params: { domain: "example.com" } },
  "adblock.set_enabled": { path: ["adblock", "setEnabled"], params: { site: null, on: true } },
  "adblock.status": { path: ["adblock", "status"] },
  "adblock.update_lists": { path: ["adblock", "updateLists"], params: { force: true } },
  "adblock.clear_learned": { path: ["adblock", "clearLearned"] },
  "perf.snapshot": { path: ["perf", "snapshot"] },
  "perf.save_run": {
    path: ["perf", "saveRun"],
    params: { label: "срез", metrics: { p01_ms: 402, p03_mb: 48 } },
  },
  "perf.list_runs": { path: ["perf", "listRuns"] },
  "subtitles.set_offset": { path: ["subtitles", "setOffset"], params: { offsetMs: 300 } },
  "subtitles.load_file": {
    path: ["subtitles", "loadFile"],
    params: { path: "D:\\subs\\movie.ru.srt" },
  },
  "subtitles.list_tracks": { path: ["subtitles", "listTracks"] },
  "subtitles.set_tracks": {
    path: ["subtitles", "setTracks"],
    params: { ids: ["yt:en", "ru", "es"] },
  },
  "subtitles.set_enabled": { path: ["subtitles", "setEnabled"], params: { on: true } },
  "subtitles.toggle": { path: ["subtitles", "toggle"] },
  "subtitles.set_style": {
    path: ["subtitles", "setStyle"],
    params: { style: { fontScalePct: 120, position: "top" } },
  },
  "subtitles.remove_track": {
    path: ["subtitles", "removeTrack"],
    params: { id: "yt:en+ru" },
  },
  "subtitles.translate_track": {
    path: ["subtitles", "translateTrack"],
    params: { targetLang: "ru" },
  },
  "subtitles.asr_start": { path: ["subtitles", "asrStart"] },
  "subtitles.asr_cancel": { path: ["subtitles", "asrCancel"] },
  "asr.get_settings": { path: ["asr", "getSettings"] },
  "asr.set_settings": {
    path: ["asr", "setSettings"],
    params: {
      value: {
        enabled: true,
        provider: "local",
        localModel: "base",
        localEnginePath: "",
        openaiBaseUrl: "https://api.openai.com/v1",
        openaiModel: "whisper-1",
      },
      secret: null,
    },
  },
  "asr.test": { path: ["asr", "test"] },
  "asr.prepare": { path: ["asr", "prepare"] },
  "asr.clear_cache": { path: ["asr", "clearCache"] },
  "translate.get_settings": { path: ["translate", "getSettings"] },
  "translate.set_settings": {
    path: ["translate", "setSettings"],
    params: {
      value: { enabled: true, provider: "deepl", deeplPlan: "free", libretranslateUrl: "http://localhost:5000" },
      secret: null,
    },
  },
  "translate.test": { path: ["translate", "test"], params: { text: null, targetLang: "ru" } },
  "translate.clear_cache": { path: ["translate", "clearCache"] },
  "translate.page_begin": { path: ["translate", "pageBegin"], params: { target: null } },
  "webapps.meta": { path: ["webapps", "meta"] },
  "webapps.install": {
    path: ["webapps", "install"],
    params: { name: "Сайт", desktop: true, startmenu: true },
  },
  "webapps.list": { path: ["webapps", "list"] },
  "webapps.remove": { path: ["webapps", "remove"], params: { id: "0123456789abcdef" } },
  "webapps.open": { path: ["webapps", "open"], params: { id: "0123456789abcdef" } },
  "webapps.open_ephemeral": { path: ["webapps", "openEphemeral"], params: { url: "https://example.com/", title: "Example" } },
  "updater.status": { path: ["updater", "status"] },
  "updater.check": { path: ["updater", "check"] },
  "updater.install": { path: ["updater", "install"] },
  "download.begin": {
    path: ["download", "begin"],
    params: {
      mode: "audio",
      url: "https://www.youtube.com/watch?v=abc",
      trackId: "",
      quality: "",
      audioMp3: false,
      rangeStartSec: 12,
      rangeEndSec: 95,
      dir: null,
    },
  },
  "download.cancel": { path: ["download", "cancel"], params: { jobId: 3 } },
  "download.status": { path: ["download", "status"] },
  "filedl.status": { path: ["filedl", "status"] },
  "filedl.reveal": { path: ["filedl", "reveal"], params: { id: 1 } },
  "filedl.force": { path: ["filedl", "force"], params: { id: 2 } },
  "filedl.dismiss": { path: ["filedl", "dismiss"], params: { id: 2 } },
  "filedl.permissionStatus": { path: ["filedl", "permissionStatus"] },
  "filedl.permissionResolve": { path: ["filedl", "permissionResolve"], params: { allow: true } },
  "app.restart": { path: ["app", "restart"] },
  "app.build_info": { path: ["app", "buildInfo"] },
  "docs.context": { path: ["docs", "context"], params: { label: "page-docs-1" } },
  "docs.read_chunk": { path: ["docs", "readChunk"], params: { path: "C:\\doc.docx", offset: 0 } },
  "docs.write_file": { path: ["docs", "writeFile"], params: { path: "C:\\doc.docx", data: "UEs=" } },
  "viewsource.begin": { path: ["viewsource", "begin"] },
  "viewsource.get": { path: ["viewsource", "get"], params: { label: "page-viewsource-1" } },
};

describe("bridge-клиент соответствует contract.json", () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockResolvedValue(null);
  });

  it("клиент покрывает все команды контракта (и наоборот)", () => {
    expect(Object.keys(cases).sort()).toEqual(Object.keys(contract.commands).sort());
  });

  it("каждая команда зовёт свой tauri-хендлер с параметрами словаря", () => {
    for (const [name, { path: pathSegs, params }] of Object.entries(cases)) {
      let target: unknown = bridge;
      for (const seg of pathSegs) {
        target = (target as Record<string, unknown>)[seg];
      }
      expect(typeof target, `метод ${pathSegs.join(".")} для ${name}`).toBe("function");

      if (params === undefined) {
        (target as () => unknown)();
        expect(invoke, name).toHaveBeenCalledWith(contract.commands[name].handler);
      } else {
        (target as (p: unknown) => unknown)(params);
        // команды с params-структурой получают её под ключом "params"
        expect(invoke, name).toHaveBeenCalledWith(contract.commands[name].handler, { params });
      }
    }
  });

  it("версия контракта зафиксирована (несовместимые изменения — bump + правка тут)", () => {
    expect(contract.version).toBe(16); // v16: history.favicon_hint — сверка кэша фавиконов с живой страницей web-оверлея (duopulse-311); v15: закладки в синке Aila — AilaSyncResult.bookmarks{Pulled,Applied,Pushed} (duopulse-111); v14: aila.{status,login,logout,sync_now} — аккаунт Aila и синк паролей (duopulse-110); v13: passwords.{candidate,resolve_candidate} + passwords:save_prompt (duopulse-108); v12: passwords.{list,add,update,remove,reveal} (duopulse-107); v11: источник фида updater (GitHub/Aila) — source в UpdaterConfig/UpdaterStatusResult/UpdaterCheckResult (duopulse-049); v10: события vpn:stats + vpn:route_changed, VpnWgState.pingMs (6.5); v9: vpn.{set_mode,get_rules,add_rule,remove_rule} + VpnStatusResult.routing (6.3); v8: vpn.{import_profile,list_profiles,remove_profile,use_profile} (6.2); v7: updater.{status,check,install} (5.2); v6: settings.{get_all,apply,export,import} + translate.clear_cache (5.1); v5: subtitles:translate_unavailable (4.3); v4: subtitles.translate_track + translate_progress (4.2)
  });

  it("клиент знает все события контракта (listen по имени из bridge.events)", () => {
    const eventNames = Object.values(bridge.events) as string[];
    expect(eventNames.sort()).toEqual(Object.keys(contract.events).sort());
    expect(new Set(eventNames).size).toBe(eventNames.length); // имена уникальны
  });
});

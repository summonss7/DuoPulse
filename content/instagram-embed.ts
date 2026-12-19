// Instagram без входа (duopulse-294, жалоба «ввожу строку
// https://www.instagram.com/share/… — кроме просмотреть хочу и скачать,
// сейчас даже просмотреть не могу, хочет чтоб я залогинился»; десктоп —
// паритет MobileInstagram мобильной ветки). Без сессии Instagram встречает
// login-стеной (интерстишл «X поделился роликом» → «Открыть приложение /
// Регистрация»), а серверные JSON-эндпоинты публикации закрыты. Что работает
// анонимно: страница-эмбед /<reel|p>/<код>/embed/captioned/ — показывает
// ролик, автора и подпись, адрес файла лежит прямо в <video src> (его берёт
// прямой путь загрузки: page-media → download/direct.rs, без yt-dlp), и
// oEmbed (/api/v1/oembed/?url=…) — публичный эндпоинт встраивания, по
// ЛЮБОЙ ссылке публикации (в т.ч. share/…) отдаёт permalink.
//
// Правила заворота в эмбед (иначе цикл): публикация, открытая ИЗВНЕ
// (referrer не Instagram; referrer самой share-страницы — тоже «извне»:
// её скрипт уходит на публикацию раньше нашего oEmbed-ответа), и любая
// share-ссылка. Переход по самому Instagram («View more on Instagram» из
// эмбеда) и сам эмбед — не трогаем. Куки сессии из контента не видны
// (sessionid — httpOnly): залогиненный пользователь, открывший публикацию
// извне, тоже попадает в эмбед — полная страница в клике оттуда.
//
// Чистое ядро (embedUrlFor/isShareUrl/permalinkFromOembed/
// redirectInstagram) тестируется в instagram-embed.test.ts; вызов — на
// старте бандла (duopulse-content.ts), как можно раньше.

const HOST = "instagram.com";

export function instagramHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === HOST || h.endsWith(`.${HOST}`);
}

/** Адрес эмбеда публикации (p|reel|reels|tv + shortcode); не публикация,
 *  другой сайт, уже эмбед — null. */
export function embedUrlFor(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (!instagramHost(u.hostname)) return null;
  if (u.pathname.includes("/embed")) return null;
  const m = /^\/(p|reel|reels|tv)\/([\w-]+)/.exec(u.pathname);
  if (!m) return null;
  const kind = m[1] === "reels" ? "reel" : m[1];
  return `https://www.instagram.com/${kind}/${m[2]}/embed/captioned/`;
}

/** «Поделиться» из приложения: /share/<код> — публикации в адресе нет. */
export function isShareUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return instagramHost(u.hostname) && /^\/share\/[\w-]+\/?$/.test(u.pathname);
  } catch {
    return false;
  }
}

/** Permalink публикации из html-поля ответа oEmbed
 *  (data-instgrm-permalink="https://www.instagram.com/reel/<код>/…") →
 *  адрес эмбеда; не нашёлся — null. */
export function permalinkFromOembed(html: string): string | null {
  const m = /instagram\.com\/(p|reel|tv)\/([\w-]+)/.exec(html);
  return m ? embedUrlFor(`https://www.instagram.com/${m[1]}/${m[2]}/`) : null;
}

export interface InstagramRedirectInput {
  /** Адрес документа. */
  href: string;
  /** Откуда пришли (document.referrer); пустая строка = извне. */
  referrer: string;
  /** Сетевой fetch (в тестах — фейк). */
  fetch?: typeof fetch;
  /** Сменить адрес (location.replace). */
  replace: (url: string) => void;
}

/** Решить заворот и выполнить. true — адрес сменили (share: после ответа
 *  oEmbed; промолчал — false, Instagram покажет себя как прежде). */
export async function redirectInstagram(input: InstagramRedirectInput): Promise<boolean> {
  if (isShareUrl(input.href)) {
    let embed: string | null = null;
    try {
      const doFetch = input.fetch ?? fetch;
      const r = await doFetch(
        `https://www.instagram.com/api/v1/oembed/?url=${encodeURIComponent(input.href)}`,
      );
      if (r.ok) {
        const body = (await r.json()) as { html?: unknown };
        if (typeof body.html === "string") embed = permalinkFromOembed(body.html);
      }
    } catch {
      /* сеть отказала — не мешаем странице */
    }
    if (!embed) return false;
    input.replace(embed);
    return true;
  }
  const embed = embedUrlFor(input.href);
  if (!embed) return false;
  try {
    const from = new URL(input.referrer);
    // внутри Instagram — кроме самой share-страницы (она входная)
    if (instagramHost(from.hostname) && !from.pathname.startsWith("/share/")) return false;
  } catch {
    /* без referrer — пришли извне */
  }
  input.replace(embed);
  return true;
}

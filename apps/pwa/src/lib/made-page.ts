// MADE-FILE-OPENS — a page an AI wrote, drawn inside the app. Its scripts may move its own parts and nothing more: it cannot call an
// address (this computer's Elanous included), open a window, send a form, or reach the app around it. Pictures and fonts from the
// internet stay out too; the person is told, because the same file in a browser shows them.

/** No same-origin (no storage, no app), no popups, no forms, no top navigation. */
export const MADE_PAGE_SANDBOX = 'allow-scripts';

export const MADE_PAGE_POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; "
  + "connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";

/** Links stay inside the page: «#menu» goes there (a page without an address cannot do it alone), any other link does nothing.
 *  The closed frame lets no form go, and does not even tell the page that «Send» was pressed: this tells it, so the page can answer in words. */
const LINKS = "<script>addEventListener('click',function(e){var b=e.target&&e.target.closest&&e.target.closest('button,input');if(b&&b.form&&b.type==='submit'&&!e.defaultPrevented){e.preventDefault();"
  + "if(b.form.reportValidity())b.form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));return}var a=e.target&&e.target.closest&&e.target.closest('a[href],area[href]');if(!a)return;e.preventDefault();"
  + "var h=a.getAttribute('href')||'';if(h.charAt(0)!=='#')return;var id=h.slice(1);try{id=decodeURIComponent(id)}catch(_){}"
  + "var to=id&&id!=='top'?document.getElementById(id):document.documentElement;if(to)to.scrollIntoView({behavior:'smooth'})})</script>";

/** The policy comes before anything the page wrote (only its doctype stays first, or it would be drawn by the old rules). */
export function madePageDoc(html: string): string {
  const first = /^\uFEFF?\s*(?:<!--[\s\S]*?-->\s*)*<!doctype[^>]*>/i.exec(html)?.[0] ?? '';
  return `${first}<meta http-equiv="Content-Security-Policy" content="${MADE_PAGE_POLICY}">${LINKS}${html.slice(first.length)}`;
}

/** The page wants something from the internet to look as it was meant to. */
export function wantsInternet(html: string): boolean {
  return /<(?:img|script|link|video|audio|source|iframe)\b[^>]*\b(?:src|srcset|href)\s*=\s*["']?\s*(?:https?:)?\/\//i.test(html) || /(?:url\(|@import)\s*["']?\s*(?:https?:)?\/\//i.test(html);
}

/** `styles.css`, `./img/a.png` of a page → the path among the same run's files; an address, or a path outside the folder, is null. */
export function ownPath(page: string, ref: string): string | null {
  const clean = ref.trim().split(/[?#]/)[0]!;
  if (!clean || /^[a-z][a-z0-9+.-]*:|^\/\/|\\/i.test(clean)) return null;
  let decoded: string;
  try { decoded = decodeURIComponent(clean); } catch { return null; }
  const parts = clean.startsWith('/') ? [] : page.split('/').slice(0, -1);
  for (const part of decoded.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (!parts.length) return null; parts.pop(); } else parts.push(part);
  }
  return parts.length ? parts.join('/') : null;
}

/** All own files of one page together: a home page with a dozen phone photos is drawn whole. */
const MAX_OWN_BYTES = 60 * 1024 * 1024;

const PICTURE = /\.(?:png|jpe?g|gif|webp|svg|avif|ico)$/i;
/** A picture the page may use though the run did not make it: the person's own photo in the same folder. */
export const isPicture = (path: string): boolean => PICTURE.test(path);
const TYPES: Readonly<Record<string, string>> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg',
};

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? m[1] ?? m[2] ?? m[3] ?? '' : null;
}

async function replaceEach(text: string, re: RegExp, by: (match: RegExpMatchArray) => Promise<string>): Promise<string> {
  let out = '';
  let at = 0;
  for (const m of text.matchAll(re)) {
    out += text.slice(at, m.index) + await by(m);
    at = m.index! + m[0].length;
  }
  return out + text.slice(at);
}

/**
 * A page made in several files (index.html, styles.css, script.js, pictures): its own files are put into it, because the closed frame
 * may ask for nothing. `read` gives a file of the same run, or null when the run did not make it. A file that is missing or cannot be
 * read stays as it was written.
 */
export async function withOwnFiles(html: string, page: string, read: (path: string) => Promise<Response | null>): Promise<string> {
  const seen = new Map<string, Promise<Uint8Array | null>>();
  let left = MAX_OWN_BYTES;
  const fetchOwn = async (path: string): Promise<Uint8Array | null> => {
    try {
      const response = await read(path);
      if (!response?.ok) return null;
      const body = new Uint8Array(await response.arrayBuffer());
      if (body.length > left) return null;
      left -= body.length;
      return body;
    } catch { return null; }
  };
  const bytes = (path: string | null): Promise<Uint8Array | null> => {
    if (!path) return Promise.resolve(null);
    const known = seen.get(path) ?? fetchOwn(path);
    seen.set(path, known);
    return known;
  };
  const text = async (path: string | null): Promise<string | null> => {
    const body = await bytes(path);
    return body ? new TextDecoder().decode(body) : null;
  };
  const dataUrl = async (path: string | null): Promise<string | null> => {
    const type = TYPES[path?.split('.').at(-1)?.toLowerCase() ?? ''];
    const body = type ? await bytes(path) : null;
    if (!body) return null;
    let raw = '';
    for (let i = 0; i < body.length; i += 0x8000) raw += String.fromCharCode(...body.subarray(i, i + 0x8000));
    return `data:${type};base64,${btoa(raw)}`;
  };
  const css = (sheet: string, from: string): Promise<string> => replaceEach(sheet, /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"']*))\s*\)/gi, async (m) => {
    const url = await dataUrl(ownPath(from, m[1] ?? m[2] ?? m[3] ?? ''));
    return url ? `url("${url}")` : m[0];
  });

  // The page's own <style> first, so a sheet put in below is not read twice.
  let out = await replaceEach(html, /(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, async (m) => m[1]! + await css(m[2]!, page) + m[3]!);
  out = await replaceEach(out, /<link\b[^>]*>/gi, async (m) => {
    const path = /\bstylesheet\b/i.test(attr(m[0], 'rel') ?? '') ? ownPath(page, attr(m[0], 'href') ?? '') : null;
    const sheet = await text(path);
    if (sheet === null) return m[0];
    const media = attr(m[0], 'media')?.replace(/"/g, '&quot;');
    const body = await css(sheet, path!);
    return `<style${media ? ` media="${media}"` : ''}>${body.replace(/<\/style/gi, '<\\/style')}</style>`;
  });
  out = await replaceEach(out, /<(?:img|source|video|audio)\b[^>]*>/gi, async (m) => {
    const src = attr(m[0], 'src');
    const url = src ? await dataUrl(ownPath(page, src)) : null;
    return url ? m[0].replace(/(\ssrc\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s>]+)/i, (_all, head: string) => `${head}"${url}"`) : m[0];
  });
  const late: string[] = [];
  out = await replaceEach(out, /(<script\b[^>]*>)\s*<\/script\s*>/gi, async (m) => {
    const tag = m[1]!;
    const code = await text(ownPath(page, attr(tag, 'src') ?? ''));
    if (code === null) return m[0];
    const module = /\bmodule\b/i.test(attr(tag, 'type') ?? '');
    const script = `<script${module ? ' type="module"' : ''}>${code.replace(/<\/script/gi, '<\\/script')}</script>`;
    // `defer` means nothing without an address: such a script runs where the page ends.
    if (/\sdefer\b/i.test(tag) && !module) { late.push(script); return ''; }
    return script;
  });
  if (!late.length) return out;
  const end = out.search(/<\/body\s*>/i);
  return end < 0 ? out + late.join('') : out.slice(0, end) + late.join('') + out.slice(end);
}

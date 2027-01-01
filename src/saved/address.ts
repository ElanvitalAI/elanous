/**
 * SAVED-THINGS — one web address as 갈무리 keeps it. Sign-in words and keys leave it BEFORE it is written anywhere, and the marks that
 * only say where a link was pressed (utm_…, fbclid) leave too, so the same page saved through two doors is one thing.
 */
const SECRET = /^(?:.*[_-])?(?:token|secret|password|passwd|pwd|api[_-]?key|apikey|authorization|signature|jwt|otp|credentials?)$|^(?:access|refresh|id)token$|^x-(?:amz|goog)-/i;
/** These name the page itself on many sites (`?code=005930`, `?sid=101`), so only a long value counts as a key. */
const PERHAPS = /^(?:.*[_-])?(?:key|code|state|sid|session|sessionid|ticket|sig|pass|auth|hash)$/i;
const TRAIL = /^(?:utm_.+|fbclid|gclid|dclid|msclkid|igshid|igsh|mc_cid|mc_eid|_ga|_gl|yclid|wt_mc|ref_src|ref_url|cmpid|s_cid|n_cid)$/i;
/** X puts who shared it in `s` and `t`; elsewhere those two can be the page itself. */
const X_HOST = /^(?:www\.|mobile\.)?(?:x|twitter)\.com$/i;
const YOUTUBE_HOST = /^(?:www\.|m\.|music\.)?youtube(?:-nocookie)?\.com$/i;

export type AddressKind = 'page' | 'video' | 'x';

export function youtubeId(url: URL): string | null {
  const id = url.hostname.toLowerCase() === 'youtu.be' ? url.pathname.slice(1).split('/')[0]
    : YOUTUBE_HOST.test(url.hostname) ? (url.pathname === '/watch' ? url.searchParams.get('v') : /^\/(?:shorts|live|embed)\/([^/]+)/.exec(url.pathname)?.[1]) : null;
  return id && /^[\w-]{6,20}$/.test(id) ? id : null;
}

export function xPost(url: URL): { who: string; id: string } | null {
  const found = X_HOST.test(url.hostname) ? /^\/(\w{1,20})\/(?:status|article)\/(\d{1,25})/.exec(url.pathname) : null;
  return found ? { who: found[1]!, id: found[2]! } : null;
}

/** null = not a web address. The answer never holds a user name, a password or a key. */
export function keptAddress(raw: string): { address: string; kind: AddressKind; removed: boolean } | null {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return null; }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !url.hostname || url.href.length > 4000) return null;
  const video = youtubeId(url);
  if (video) return { address: `https://www.youtube.com/watch?v=${video}`, kind: 'video', removed: false };
  const post = xPost(url);
  if (post) return { address: `https://x.com/${post.who}/status/${post.id}`, kind: 'x', removed: false };
  let removed = !!(url.username || url.password);
  url.username = ''; url.password = '';
  for (const name of [...new Set(url.searchParams.keys())]) {
    if (SECRET.test(name) || (PERHAPS.test(name) && url.searchParams.getAll(name).some((value) => value.length >= 16))) { url.searchParams.delete(name); removed = true; }
    else if (TRAIL.test(name)) url.searchParams.delete(name);
  }
  // A key can also sit behind the hash; a plain section name is where the person was reading, and the page is the same page.
  if (/[=&]/.test(url.hash)) removed = true;
  if (!/^#!?\//.test(url.hash) || /[=&]/.test(url.hash)) url.hash = '';
  if (!url.search) url.search = '';
  return { address: url.href, kind: X_HOST.test(url.hostname) ? 'x' : 'page', removed };
}

/** «Title https://…» from a share window: the address, and the words beside it. Long text with a link in it stays a note. */
export function addressInText(text: string): { address: string; beside: string } | null {
  const found = text.match(/https?:\/\/[^\s<>"'`]+/g) ?? [];
  if (found.length !== 1) return null;
  const address = found[0]!.replace(/[).,;:!?\]»」』]+$/, '');
  const beside = text.replace(found[0]!, ' ').replace(/[ \t]+/g, ' ').trim();
  return beside.length <= 300 && beside.split('\n').length <= 3 ? { address, beside } : null;
}

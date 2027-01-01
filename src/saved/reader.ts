/**
 * SAVED-THINGS — reads one saved address on the person's own computer: the page itself, never a reading service. The address guard runs on
 * every step of a redirect; a page and a picture each have a size and a time limit. What comes back is data and is stored as data.
 */
import { parse as parseHtml } from 'parse5';
import { validatePublicHttpUrl } from '../../skills/omni-crawl/src/url-safety.js';
import { keptAddress, xPost, youtubeId, type AddressKind } from './address.js';

const PAGE_BYTES = 4 * 1024 * 1024, PICTURE_BYTES = 4 * 1024 * 1024, TEXT_CHARS = 200_000, WAIT_MS = 20_000, STEPS = 5;
const AGENT = 'Mozilla/5.0 (compatible; Elanous; +https://elanous.com)';

export interface ReadThing {
  title?: string; site?: string; who?: string; length?: number; text?: string; tags?: string[]; picture?: SavedPicture;
  /** read = all we look for · part = kept, and `missing` says what did not come · none = only the address. */
  how: 'read' | 'part' | 'none';
  missing?: 'text' | 'transcript' | 'pictures' | 'page';
}
export interface SavedPicture { bytes: Uint8Array; type: PictureType }
export type PictureType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
export interface ReaderDeps {
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** null = the address may be opened. */
  guard?: (url: string) => Promise<string | null>;
  transcript?: (address: string) => Promise<string | null>;
}

/** By its first bytes, never by its name: a picture that is really a page or a drawing with a script in it is not one. */
export function pictureType(bytes: Uint8Array): PictureType | null {
  const at = (i: number, ...want: number[]): boolean => want.every((byte, n) => bytes[i + n] === byte);
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  return at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50) ? 'image/webp' : null;
}

export type SoundType = 'audio/wav' | 'audio/mp4' | 'audio/mpeg' | 'audio/ogg' | 'audio/webm';
/** Sound by its first bytes. A film can begin like a sound file, so only the sound brands of mp4 count. */
export function soundType(bytes: Uint8Array): SoundType | null {
  const word = (from: number, to: number): string => String.fromCharCode(...bytes.slice(from, to));
  if (word(0, 4) === 'RIFF' && word(8, 12) === 'WAVE') return 'audio/wav';
  if (word(4, 8) === 'ftyp' && /^M4[AB] /.test(word(8, 12))) return 'audio/mp4';
  if (word(0, 3) === 'ID3' || (bytes[0] === 0xff && (bytes[1]! & 0xe6) === 0xe2)) return 'audio/mpeg';
  if (word(0, 4) === 'OggS') return 'audio/ogg';
  return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3 && word(0, 4096).includes('A_') && !word(0, 4096).includes('V_') ? 'audio/webm' : null;
}

async function open(address: string, deps: ReaderDeps, limit: number, accept: string): Promise<{ bytes: Uint8Array; type: string; url: string } | null> {
  const guard = deps.guard ?? ((url: string) => validatePublicHttpUrl(url, { action: 'fetch', resolveDns: true }));
  const stop = AbortSignal.timeout(WAIT_MS);
  let url = address;
  for (let step = 0; step <= STEPS; step += 1) {
    if (!/^https?:\/\//i.test(url) || await guard(url)) return null;
    const answer = await (deps.fetch ?? fetch)(url, { redirect: 'manual', signal: stop, credentials: 'omit', headers: { 'user-agent': AGENT, accept, 'accept-language': 'ko,en;q=0.8' } });
    if (answer.status >= 300 && answer.status < 400) {
      const next = answer.headers.get('location');
      await answer.body?.cancel().catch(() => undefined);
      if (!next) return null;
      const there = new URL(next, url); there.username = ''; there.password = '';
      url = there.href;
      continue;
    }
    if (!answer.ok || Number(answer.headers.get('content-length') ?? 0) > limit) { await answer.body?.cancel().catch(() => undefined); return null; }
    const parts: Uint8Array[] = []; let size = 0;
    const reader = answer.body?.getReader();
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) { await reader.cancel().catch(() => undefined); return null; }
      parts.push(value);
    }
    return { bytes: Buffer.concat(parts), type: (answer.headers.get('content-type') ?? '').toLowerCase(), url };
  }
  return null;
}

function decode(bytes: Uint8Array, type: string): string {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 2048));
  const name = /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] ?? 'utf-8';
  try { return new TextDecoder(name as 'utf-8').decode(bytes); } catch { return new TextDecoder().decode(bytes); }
}

type Node = { nodeName: string; tagName?: string; value?: string; attrs?: { name: string; value: string }[]; childNodes?: Node[]; parentNode?: Node };
const attr = (node: Node, name: string): string => node.attrs?.find((one) => one.name === name)?.value ?? '';
const DROP = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'form', 'button', 'input', 'select', 'nav', 'footer', 'aside', 'dialog', 'video', 'audio', 'object', 'canvas', 'math']);
const AROUND = /(?:^|[\s_-])(?:comments?|share|sharing|social|related|recommend\w*|sidebar|breadcrumbs?|newsletter|subscribe|advert\w*|ads?|promo|cookie|popup|modal|toc|navbox|navigation|menu|mw-editsection|reference|references|reflist|catlinks|hatnote|infobox|metadata|noprint|byline|copyright|footer|sr-only|screen-reader-text)(?:$|[\s_-])/i;
const dropped = (node: Node): boolean => !!node.tagName && (DROP.has(node.tagName) || attr(node, 'aria-hidden') === 'true' || node.attrs?.some((one) => one.name === 'hidden') === true
  || /display\s*:\s*none/i.test(attr(node, 'style')) || (!['body', 'html', 'main', 'article'].includes(node.tagName) && AROUND.test(`${attr(node, 'class')} ${attr(node, 'id')}`)));
const all = (node: Node, name: string, found: Node[] = []): Node[] => { if (node.tagName === name) found.push(node); for (const child of node.childNodes ?? []) all(child, name, found); return found; };
const plain = (node: Node): string => node.nodeName === '#text' ? node.value ?? '' : dropped(node) ? '' : (node.childNodes ?? []).map(plain).join('');
const squeeze = (text: string): string => text.replace(/[\s\u00a0\u200b]+/g, ' ');

/** The part of the page that is the piece: the block whose own paragraphs hold the most words. */
function piece(body: Node): Node {
  const weight = new Map<Node, number>();
  const walk = (node: Node): void => {
    if (dropped(node)) return;
    if (['p', 'pre', 'blockquote', 'li'].includes(node.tagName ?? '')) {
      const links = all(node, 'a').reduce((sum, one) => sum + squeeze(plain(one)).length, 0), words = squeeze(plain(node)).trim().length;
      const own = Math.max(0, words - links * 2) * (node.tagName === 'li' ? 0.3 : 1);
      if (own >= 20) { let up = node.parentNode, share = own; for (let level = 0; up && level < 4; level += 1) { weight.set(up, (weight.get(up) ?? 0) + share); share *= 0.6; up = up.parentNode; } }
    }
    for (const child of node.childNodes ?? []) walk(child);
  };
  walk(body);
  const best = [...weight].sort((a, b) => b[1] - a[1])[0];
  const named = [...all(body, 'article'), ...all(body, 'main')].map((node) => [node, squeeze(plain(node)).length] as const).sort((a, b) => b[1] - a[1])[0];
  if (named && (!best || named[1] >= best[1] * 0.8)) return all(named[0], 'article').length > 3 && best ? best[0] : named[0];
  return best?.[0] ?? body;
}

const esc = (text: string): string => text.replace(/\\/g, '\\\\').replace(/([*_`[\]<>])/g, '\\$1');
function inline(node: Node, base: string): string {
  if (node.nodeName === '#text') return esc(squeeze(node.value ?? ''));
  if (dropped(node)) return '';
  const inside = (node.childNodes ?? []).map((child) => inline(child, base)).join('');
  if (node.tagName === 'br') return '\n';
  if (!inside.trim()) return inside;
  if (node.tagName === 'strong' || node.tagName === 'b') return `**${inside.trim()}** `;
  if (node.tagName === 'code') return `\`${squeeze(plain(node)).replaceAll('`', "'")}\``;
  if (node.tagName === 'a') {
    try { const to = keptAddress(new URL(attr(node, 'href'), base).href); if (to && !attr(node, 'href').startsWith('#')) return `[${inside.trim()}](${to.address.replace(/[()\s]/g, (one) => encodeURIComponent(one).replace('(', '%28').replace(')', '%29'))})`; } catch { /* words only */ }
  }
  return inside;
}
const BLOCK = new Set(['p', 'div', 'section', 'article', 'main', 'header', 'ul', 'ol', 'li', 'blockquote', 'pre', 'table', 'figure', 'figcaption', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'dl', 'dt', 'dd', 'hr', 'body', 'center']);
/** Pictures inside the piece are left out: showing them later would tell the site each time the person reads. */
function toMarkdown(node: Node, base: string): string {
  const blocks: string[] = []; let line = '';
  const end = (): void => { const text = line.replace(/ *\n */g, '\n').replace(/[ \t]+/g, ' ').trim(); if (text) blocks.push(text); line = ''; };
  const walk = (one: Node): void => {
    if (dropped(one)) return;
    const name = one.tagName ?? '';
    if (!BLOCK.has(name)) { if ((one.childNodes ?? []).some((child) => BLOCK.has(child.tagName ?? ''))) (one.childNodes ?? []).forEach(walk); else line += inline(one, base); return; }
    end();
    if (/^h[1-6]$/.test(name)) { const text = squeeze(plain(one)).trim(); if (text) blocks.push(`${'#'.repeat(Math.min(4, Math.max(2, Number(name[1]))))} ${esc(text)}`); return; }
    if (name === 'pre') { const text = plain(one).replace(/\s+$/, ''); if (text.trim()) blocks.push(`\`\`\`\n${text.replaceAll('```', "'''")}\n\`\`\``); return; }
    if (name === 'ul' || name === 'ol') {
      const rows = (one.childNodes ?? []).filter((child) => child.tagName === 'li' && !dropped(child)).map((child, i) => { const text = toMarkdown({ ...child, tagName: 'div' }, base).replace(/\n{2,}/g, '\n').replace(/\n/g, '\n  '); return text ? `${name === 'ol' ? `${i + 1}.` : '-'} ${text}` : ''; }).filter(Boolean);
      if (rows.length) blocks.push(rows.join('\n')); return;
    }
    if (name === 'blockquote') { const text = toMarkdown({ ...one, tagName: 'div' }, base); if (text) blocks.push(text.split('\n').map((row) => `> ${row}`).join('\n')); return; }
    if (name === 'table') {
      const rows = all(one, 'tr').map((row) => (row.childNodes ?? []).filter((cell) => cell.tagName === 'td' || cell.tagName === 'th').map((cell) => esc(squeeze(plain(cell)).trim()).replaceAll('|', '\\|')));
      if (rows.length > 1 && rows[0]!.length > 1 && rows.length <= 200) blocks.push([rows[0]!, rows[0]!.map(() => '---'), ...rows.slice(1)].map((cells) => `| ${cells.join(' | ')} |`).join('\n'));
      else rows.forEach((cells) => { if (cells.join('').trim()) blocks.push(cells.join(' ')); });
      return;
    }
    (one.childNodes ?? []).forEach(walk); end();
  };
  (node.childNodes ?? []).forEach(walk); end();
  return blocks.join('\n\n').replace(/\*\*\s*\*\*/g, '').replace(/ +([.,)!?])/g, '$1').trim();
}

/** «청자 - 위키백과, 우리 모두의 백과사전» is called «청자» when the page's own heading says so. */
function ownTitle(said: string, headings: string[], site: string): string {
  return headings.find((one) => one.length > 1 && one !== site && said.startsWith(one) && /^\s+[-–—|·•]\s+\S/.test(said.slice(one.length))) ?? said;
}
export function readPage(html: string, url: string): { title: string; site: string; who: string; picture: string; tags: string[]; text: string; about: string; length?: number } {
  const page = parseHtml(html) as unknown as Node;
  const metas = all(page, 'meta');
  const meta = (...names: string[]): string => { for (const name of names) { const found = metas.find((one) => (attr(one, 'property') || attr(one, 'name') || attr(one, 'itemprop')).toLowerCase() === name && attr(one, 'content').trim()); if (found) return squeeze(attr(found, 'content')).trim(); } return ''; };
  const body = all(page, 'body')[0] ?? page;
  const said = metas.filter((one) => attr(one, 'property').toLowerCase() === 'article:tag').map((one) => attr(one, 'content'));
  const words = [...said, meta('article:section'), ...meta('keywords', 'news_keywords').split(/[,;]/)].map((one) => one.trim()).filter(Boolean);
  let picture = meta('og:image:secure_url', 'og:image', 'twitter:image', 'twitter:image:src');
  try { picture = picture ? new URL(picture, url).href : ''; } catch { picture = ''; }
  const headings = all(body, 'h1').map((one) => squeeze(plain(one)).trim()), siteName = meta('og:site_name');
  const seconds = /"lengthSeconds":"(\d{1,6})"/.exec(html)?.[1];
  return {
    title: ownTitle(meta('og:title', 'twitter:title') || squeeze(all(page, 'title').map((one) => (one.childNodes ?? []).map((child) => child.value ?? '').join('')).join(' ')).trim() || headings[0] || '', headings, siteName),
    site: siteName || new URL(url).hostname.replace(/^www\./, ''), who: meta('author', 'article:author').replace(/^https?:.*/, ''),
    picture, tags: words, about: meta('og:description', 'description'),
    text: toMarkdown(piece(body), url).slice(0, TEXT_CHARS), ...(seconds ? { length: Number(seconds) } : {}),
  };
}

async function readPicture(address: string, deps: ReaderDeps): Promise<SavedPicture | undefined> {
  if (!address) return undefined;
  try {
    const got = await open(address, deps, PICTURE_BYTES, 'image/webp,image/png,image/jpeg,image/gif'), type = got && pictureType(got.bytes);
    return got && type ? { bytes: got.bytes, type } : undefined;
  } catch { return undefined; }
}
const json = async (address: string, deps: ReaderDeps): Promise<Record<string, unknown> | null> => {
  try { const got = await open(address, deps, 512 * 1024, 'application/json'); return got ? JSON.parse(decode(got.bytes, got.type)) as Record<string, unknown> : null; } catch { return null; }
};
const word = (value: unknown): string => typeof value === 'string' ? squeeze(value).trim() : '';

async function readVideo(address: string, deps: ReaderDeps): Promise<ReadThing> {
  const id = youtubeId(new URL(address))!;
  const [card, page, words] = await Promise.all([
    json(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(address)}`, deps),
    open(address, deps, PAGE_BYTES, 'text/html').then((got) => got ? readPage(decode(got.bytes, got.type), got.url) : null).catch(() => null),
    deps.transcript ? deps.transcript(address).catch(() => null) : null,
  ]);
  const title = word(card?.title) || (page?.title && page.title !== 'YouTube' ? page.title.replace(/ - YouTube$/, '') : '');
  if (!title) return { how: 'none', missing: 'page', site: 'YouTube' };
  const picture = await readPicture(word(card?.thumbnail_url) || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, deps);
  return { title, site: 'YouTube', who: word(card?.author_name) || undefined, length: page?.length, tags: page?.length ? page.tags : [], picture,
    text: words ?? '', how: words ? 'read' : 'part', ...(words ? {} : { missing: 'transcript' as const }) };
}

async function readPost(address: string, deps: ReaderDeps): Promise<ReadThing> {
  const post = xPost(new URL(address));
  const card = post ? await json(`https://publish.x.com/oembed?omit_script=1&dnt=true&url=${encodeURIComponent(address)}`, deps) : null;
  const html = typeof card?.html === 'string' ? card.html : '';
  if (!html) return { how: 'none', missing: 'page', site: 'X', ...(post ? { who: `@${post.who}` } : {}) };
  const said = all(parseHtml(html) as unknown as Node, 'p')[0];
  const text = said ? toMarkdown({ nodeName: 'div', tagName: 'div', childNodes: [said] }, address) : '';
  const words = said ? squeeze(plain(said)).trim() : '';
  const pictures = /pic\.(?:twitter|x)\.com\//.test(words);
  const who = word(card?.author_name) || `@${post!.who}`;
  const line = words.replace(/(?:https?:\/\/\S+|pic\.(?:twitter|x)\.com\/\S+)/g, '').trim();
  return { title: line ? (line.length > 70 ? `${line.slice(0, 70).trim()}…` : line) : `${who}`, site: 'X', who, text, how: text ? (pictures ? 'part' : 'read') : 'part', ...(pictures ? { missing: 'pictures' as const } : text ? {} : { missing: 'text' as const }) };
}

export async function readAddress(address: string, kind: AddressKind, deps: ReaderDeps = {}): Promise<ReadThing> {
  try {
    if (kind === 'video') return await readVideo(address, deps);
    if (kind === 'x') return await readPost(address, deps);
    const got = await open(address, deps, PAGE_BYTES, 'text/html,application/xhtml+xml,text/plain;q=0.8,image/*;q=0.5');
    if (!got) return { how: 'none', missing: 'page' };
    const type = pictureType(got.bytes);
    if (type) return { how: 'read', picture: { bytes: got.bytes, type }, site: new URL(address).hostname };
    if (/text\/(?:plain|markdown)/.test(got.type)) return { how: 'read', text: decode(got.bytes, got.type).slice(0, TEXT_CHARS), site: new URL(address).hostname };
    if (!/html/.test(got.type) && got.type) return { how: 'none', missing: 'text', site: new URL(address).hostname };
    const page = readPage(decode(got.bytes, got.type), got.url);
    const enough = page.text.replace(/[^\p{L}\p{N}]/gu, '').length >= 80;
    return { title: page.title || undefined, site: page.site, who: page.who || undefined, tags: page.tags, picture: await readPicture(page.picture, deps),
      text: enough ? page.text : page.about, how: enough ? 'read' : page.title ? 'part' : 'none', ...(enough ? {} : { missing: 'text' as const }) };
  } catch { return { how: 'none', missing: 'page' }; }
}

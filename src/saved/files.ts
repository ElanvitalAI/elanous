/** SAVED-THINGS — out and in as a folder of Markdown files Obsidian opens. No other program is needed to read what a person kept. */
import { readFileSync } from 'node:fs';
import { crc32, deflateRawSync } from 'node:zlib';
import { parse as parseYaml, stringify } from 'yaml';
import { CAME_FROM, ONE_FILE, WRITTEN, type SavedStore } from './store.js';
import { same } from './words.js';

/** The folder each kind of file goes to; Obsidian shows a picture and plays a sound from there. */
const PLACE: Record<string, string> = { picture: '사진', sketch: '손그림', sound: '음성' };
const BODY = '<!-- 갈무리 본문 -->';
const fileName = (title: string): string => title.normalize('NFC').replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 100).trim() || '이름 없음';

export function savedFiles(store: SavedStore, ids: readonly string[]): { name: string; bytes: Uint8Array }[] {
  const files: { name: string; bytes: Uint8Array }[] = [], names = new Map<string, string>(), taken = new Set<string>(), pictures = new Set<string>();
  const pieces = ids.flatMap((id) => { try { return [store.piece(id)]; } catch { return []; } });
  for (const one of pieces) {
    const base = fileName(one.title || (PLACE[one.kind] || '')); let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `${base} ${n}`;
    taken.add(name.toLowerCase()); names.set(one.id, name);
  }
  // A title with a sign a file name cannot hold still links: [[file|title]].
  const other = pieces.filter((one) => one.title && names.get(one.id) !== one.title).map((one) => [one.title, names.get(one.id)!] as const);
  const linked = (text: string): string => other.reduce((now, [title, name]) => now.replace(/\[\[([^[\]\n]{1,200})\]\]/g, (whole, inside: string) => {
    const [target, shown] = inside.split('|');
    return same(target!) === same(title) ? `[[${name}|${shown ?? inside}]]` : whole;
  }), text);
  for (const one of pieces) {
    const picture = store.picture(one.id) ?? store.sound(one.id); let shown = '';
    if (picture) {
      const short = `${PLACE[one.kind] ?? 'pictures'}/${PLACE[one.kind] ? `${names.get(one.id)!}.${picture.file.split('.').pop()!}` : picture.file.split(/[\\/]/).pop()!}`;
      if (!pictures.has(short)) { pictures.add(short); files.push({ name: short, bytes: readFileSync(picture.file) }); }
      shown = `![[${short}]]\n\n`;
    }
    const head = { title: one.title, kind: one.kind, ...(one.address ? { source: one.address } : {}), ...(one.site ? { site: one.site } : {}), ...(one.who ? { author: one.who } : {}), ...(one.kind === 'sound' && one.length ? { seconds: one.length } : {}), saved: one.savedAt, tags: one.tags.map((tag) => tag.replaceAll(' ', '_')), ...(one.summary ? { summary: one.summary } : {}) };
    const came = one.from.map((from) => `- [[${from.title.replace(/[[\]|#\n]+/g, ' ').trim()}]]${from.words ? `: ${from.words}` : ''}`);
    const text = WRITTEN.has(one.kind) ? linked(`${one.body}${came.length ? `${CAME_FROM}${came.join('\n')}` : ''}`) : `${shown}${one.note ? `${linked(one.note)}\n\n` : ''}${one.body ? `${BODY}\n\n${one.kind === 'sound' ? linked(one.body) : one.body}` : ''}`;
    files.push({ name: `${names.get(one.id)!}.md`, bytes: Buffer.from(`---\n${stringify(head)}---\n\n${text.trim()}\n`) });
  }
  return files;
}

export function savedJson(store: SavedStore, ids: readonly string[]): string {
  return JSON.stringify({ schema: 'elanous-saved/v1', things: ids.flatMap((id) => { try { const { perhaps: _perhaps, back: _back, ...one } = store.piece(id); return [one]; } catch { return []; } }) }, null, 2);
}

/** One Markdown file → one thing. A file from any other notebook is a note named by its file. */
export function bringFile(store: SavedStore, name: string, text: string, file?: Uint8Array): boolean {
  const title = name.split(/[\\/]/).pop()!.replace(/\.(?:md|markdown)$/i, '');
  const head = /^\uFEFF?---\r?\n([\s\S]{0,20000}?)\r?\n---\r?\n?/.exec(text); let said: Record<string, unknown> = {};
  try { const read: unknown = head ? parseYaml(head[1]!, { maxAliasCount: 10 }) : null; if (read && typeof read === 'object' && !Array.isArray(read)) said = read as Record<string, unknown>; } catch { /* not ours: the text stays whole */ }
  const word = (key: string): string => typeof said[key] === 'string' ? said[key] as string : '';
  const alone = ONE_FILE.has(word('kind')); if (alone && !file) return false;
  let rest = head && Object.keys(said).length ? text.slice(head[0].length) : text;
  const tags = (Array.isArray(said.tags) ? said.tags : typeof said.tags === 'string' ? said.tags.split(/[,\s]+/) : []).filter((tag): tag is string => typeof tag === 'string').map((tag) => tag.replaceAll('_', ' '));
  const source = /^https?:/i.test(word('source')) ? word('source') : '';
  let note = '';
  if (alone || source) {
    rest = rest.replace(alone ? /^\s*!\[\[[^\]]+\]\]\s*/ : /^\s*!\[\[pictures\/[^\]]+\]\]\s*/, '');
    const cut = rest.indexOf(BODY); if (cut >= 0) { note = rest.slice(0, cut); rest = rest.slice(cut + BODY.length); } else if (alone) { note = rest; rest = ''; }
  }
  return !!store.bring({ kind: alone || word('kind') === 'idea' ? word('kind') : undefined, title: word('title') || (alone ? '' : title), address: source || null, body: rest, note, summary: word('summary'), tags, at: word('saved') || (said.saved instanceof Date ? said.saved.toISOString() : ''), who: word('author'), site: word('site'), ...(typeof said.seconds === 'number' ? { length: said.seconds } : {}), ...(file && (alone || source) ? { file } : {}) }, 'files');
}

/** A plain zip: names in UTF-8, one day for all entries. */
export function zip(files: readonly { name: string; bytes: Uint8Array }[]): Uint8Array {
  const parts: Buffer[] = [], list: Buffer[] = []; let at = 0;
  for (const { name, bytes } of files) {
    const title = Buffer.from(name), packed = deflateRawSync(bytes), crc = crc32(bytes);
    const fixed = Buffer.alloc(26); fixed.writeUInt16LE(20, 0); fixed.writeUInt16LE(0x800, 2); fixed.writeUInt16LE(8, 4); fixed.writeUInt16LE(0, 6); fixed.writeUInt16LE(0x5a21, 8); fixed.writeUInt32LE(crc, 10); fixed.writeUInt32LE(packed.length, 14); fixed.writeUInt32LE(bytes.length, 18); fixed.writeUInt16LE(title.length, 22);
    parts.push(Buffer.from('PK\x03\x04', 'latin1'), fixed, title, packed);
    const tail = Buffer.alloc(14); tail.writeUInt32LE(at, 10);
    list.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), fixed, tail, title);
    at += 30 + title.length + packed.length;
  }
  const dir = Buffer.concat(list), end = Buffer.alloc(22); end.write('PK\x05\x06', 0, 'latin1'); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}

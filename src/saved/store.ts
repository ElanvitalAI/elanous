/**
 * SAVED-THINGS — 갈무리 on the person's own computer. The LIST is one table (saved.sqlite); long text is one Markdown file per thing beside
 * it (bodies/) and pictures are files (pictures/). Nothing else keeps a copy of the list. Every row already carries its version and the
 * time of each field, so the same rows can later follow the person to their other devices (내부 문서 `SAVED-THINGS`).
 */
import { Database } from 'bun:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addressInText, keptAddress } from './address.js';
import { changedAt, mergeCopies, type SavedCopy, type SavedGone, type Times } from './copy.js';
import { pictureType, soundType, type PictureType, type SoundType, type ReadThing, type SavedPicture } from './reader.js';
import { cleanTags, linkedNames, nameOf, noteTitle, renameLinks, same, tagsFor, titleWords } from './words.js';

import { SAVED_KINDS, type SavedKind, type Way, type WentTo, type SavedThing, type SavedPiece, type Reading, type CameFrom } from './types.js';
export * from './types.js';
/** What the person writes in: its words can be changed and its [[links]] count. */
export const WRITTEN: ReadonlySet<string> = new Set(['note', 'idea']);
/** Stands above the names of the sources when an idea leaves as a file. */
export const CAME_FROM = '\n\n**나온 곳**\n';
export interface SavedAsk { q?: string; kind?: string; tag?: string; sort?: 'new' | 'title'; away?: boolean; since?: string; offset?: number; limit?: number }
/** Kinds that ARE one file. Their file says who they are, so the words beside it may change freely. */
export const ONE_FILE: ReadonlySet<string> = new Set(['picture', 'sketch', 'sound']);
export interface SavedInput { address?: string; text?: string; /** Words are a note even when one address stands in them. */ asNote?: boolean; quote?: string; title?: string; picture?: { bytes: Uint8Array; name?: string; drawn?: boolean }; /** `seconds`: how long it is. */ sound?: { bytes: Uint8Array; name?: string; seconds?: number }; door?: string; at?: string; tags?: string[] }
export class SavedRefused extends Error { constructor(readonly why: 'empty' | 'not-a-picture' | 'not-a-sound' | 'too-big' | 'not-there' | 'changed-elsewhere' | 'no-room') { super(why); } }

const NOTE_CHARS = 1_000_000, PICTURE_BYTES = 20 * 1024 * 1024, SOUND_BYTES = 50 * 1024 * 1024, AWAY_DAYS = 30, START = 280;
const EXT: Record<PictureType, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
const SOUND_EXT: Record<SoundType, string> = { 'audio/wav': 'wav', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/webm': 'webm' };
const secondsOf = (value: unknown): number | null => (typeof value === 'number' && value > 0 && value < 360_000 ? Math.max(1, Math.round(value)) : null);
const COLUMNS = `id, kind, title, address, site, who, length, start, picture, summary, tags, reading, missing, note, state, saved_at, top_at, away_at, version, body_bytes, picture_bytes, body_sha, own_title, times, door`;
type Row = { id: string; kind: SavedKind; title: string; address: string | null; site: string | null; who: string | null; length: number | null; start: string; picture: string | null; summary: string | null; tags: string;
  reading: Reading; missing: string | null; note: string; state: 'here' | 'away'; saved_at: string; top_at: string; away_at: string | null; version: number; body_bytes: number; picture_bytes: number; body_sha: string; own_title: number; times: string; door: string };
const sha = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
/** Markdown signs do not belong on a card. */
export const cardText = (text: string): string => text.replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+|\|.*$)/gm, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2').replace(/\\(.)/g, '$1').replace(/[*_`~]/g, '').replace(/\s+/g, ' ').trim().slice(0, START);
const thingOf = (row: Row): SavedThing => ({ id: row.id, kind: row.kind, title: row.title, address: row.address, site: row.site, who: row.who, length: row.length, start: row.start, picture: !!row.picture && row.kind !== 'sound', summary: row.summary,
  tags: JSON.parse(row.tags) as string[], reading: row.reading, missing: row.missing, note: row.note, state: row.state, savedAt: row.saved_at, topAt: row.top_at, awayAt: row.away_at, version: row.version, bytes: row.body_bytes + row.picture_bytes });

export class SavedStore {
  private readonly db: Database;
  private last = 0;
  constructor(readonly dir: string, private readonly clock: () => Date = () => new Date()) {
    for (const one of [dir, join(dir, 'bodies'), join(dir, 'pictures'), join(dir, 'sounds')]) mkdirSync(one, { recursive: true, mode: 0o700 });
    const file = join(dir, 'saved.sqlite');
    this.db = new Database(file, { create: true, strict: true });
    chmodSync(file, 0o600);
    this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL');
    this.db.exec(`CREATE TABLE IF NOT EXISTS things (id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, address TEXT, site TEXT, who TEXT, length INTEGER, start TEXT NOT NULL DEFAULT '', picture TEXT, summary TEXT,
      tags TEXT NOT NULL DEFAULT '[]', reading TEXT NOT NULL, missing TEXT, note TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'here', saved_at TEXT NOT NULL, top_at TEXT NOT NULL, away_at TEXT, version INTEGER NOT NULL DEFAULT 1,
      body_bytes INTEGER NOT NULL DEFAULT 0, picture_bytes INTEGER NOT NULL DEFAULT 0, body_sha TEXT NOT NULL DEFAULT '', own_title INTEGER NOT NULL DEFAULT 0, times TEXT NOT NULL DEFAULT '{}', door TEXT NOT NULL DEFAULT '', opened INTEGER NOT NULL DEFAULT 0, opened_at TEXT);
      CREATE UNIQUE INDEX IF NOT EXISTS things_address ON things(address) WHERE address IS NOT NULL;
      CREATE INDEX IF NOT EXISTS things_top ON things(state, top_at DESC);
      CREATE INDEX IF NOT EXISTS things_body ON things(kind, body_sha);
      CREATE TABLE IF NOT EXISTS found (id TEXT PRIMARY KEY, words TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS links (from_id TEXT NOT NULL, name TEXT NOT NULL, shown TEXT NOT NULL, PRIMARY KEY (from_id, name));
      CREATE INDEX IF NOT EXISTS links_name ON links(name);
      CREATE TABLE IF NOT EXISTS apart (one TEXT NOT NULL, two TEXT NOT NULL, PRIMARY KEY (one, two));
      CREATE TABLE IF NOT EXISTS came (idea TEXT NOT NULL, source TEXT NOT NULL, words TEXT NOT NULL DEFAULT '', PRIMARY KEY (idea, source));
      CREATE INDEX IF NOT EXISTS came_source ON came(source);
      CREATE TABLE IF NOT EXISTS went (id TEXT NOT NULL, way TEXT NOT NULL, ref TEXT NOT NULL, title TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (id, way, ref));
      CREATE TABLE IF NOT EXISTS gone (id TEXT PRIMARY KEY, at TEXT NOT NULL, told INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS agreed (id TEXT PRIMARY KEY, version INTEGER NOT NULL, times TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS choices (name TEXT PRIMARY KEY, value TEXT NOT NULL);`);
    this.forget();
  }
  close(): void { this.db.close(); }
  /** Two saves in one millisecond still have an order. */
  private now(): string { this.last = Math.max(this.last + 1, this.clock().getTime()); return new Date(this.last).toISOString(); }
  private row(id: string): Row { const row = this.db.query(`SELECT ${COLUMNS} FROM things WHERE id = ?`).get(id) as Row | null; if (!row) throw new SavedRefused('not-there'); return row; }
  private bodyFile = (id: string): string => join(this.dir, 'bodies', `${id}.md`);
  /** `picture` of a row names its one file; a sound lies in its own folder. */
  private fileOf = (name: string): string => join(this.dir, (Object.values(SOUND_EXT) as string[]).includes(name.split('.').pop()!) ? 'sounds' : 'pictures', name);
  body(id: string): string { try { return readFileSync(this.bodyFile(id), 'utf8'); } catch { return ''; } }
  private write(file: string, bytes: string | Uint8Array): void { const part = `${file}.${randomBytes(4).toString('hex')}.part`; try { writeFileSync(part, bytes, { mode: 0o600 }); renameSync(part, file); } catch (error) { rmSync(part, { force: true }); if ((error as NodeJS.ErrnoException).code === 'ENOSPC') throw new SavedRefused('no-room'); throw error; } }

  private put(row: Row, body: string | null, fields: readonly string[], at: string): SavedThing {
    if (body !== null) { this.write(this.bodyFile(row.id), body); row.body_bytes = Buffer.byteLength(body); if (!ONE_FILE.has(row.kind)) row.body_sha = sha(body); }
    const text = body ?? this.body(row.id);
    // A first line longer than a title can be stays: the title holds only its beginning.
    row.start = cardText(WRITTEN.has(row.kind) || row.kind === 'sound' ? text.replace(/^\s*[^\n]*\n?/, (line) => line.trim().length <= 72 && same(noteTitle(line)) === same(row.title) ? '' : line) : text || row.note);
    const times = JSON.parse(row.times) as Record<string, string>; for (const field of fields) times[field] = at; row.times = JSON.stringify(times);
    row.version += 1;
    this.db.transaction(() => {
      this.db.query(`INSERT OR REPLACE INTO things (${COLUMNS}, opened, opened_at) VALUES (${COLUMNS.split(',').map(() => '?').join(', ')}, COALESCE((SELECT opened FROM things WHERE id = ?), 0), (SELECT opened_at FROM things WHERE id = ?))`)
        .run(...COLUMNS.split(',').map((name) => row[name.trim() as keyof Row] as string | number | null), row.id, row.id);
      this.db.query('INSERT OR REPLACE INTO found (id, words) VALUES (?, ?)').run(row.id, `${[row.title, row.site, row.who, row.address, row.note, row.summary, (JSON.parse(row.tags) as string[]).map((tag) => `#${tag}`).join(' '), text].filter(Boolean).join('\n').normalize('NFC').toLowerCase()}`);
      this.db.query('DELETE FROM links WHERE from_id = ?').run(row.id);
      for (const name of linkedNames(`${row.note}\n${WRITTEN.has(row.kind) || row.kind === 'sound' ? text : ''}`)) this.db.query('INSERT OR IGNORE INTO links (from_id, name, shown) VALUES (?, ?, ?)').run(row.id, same(name), name);
    })();
    return thingOf(row);
  }
  private fresh(kind: SavedKind, title: string, at: string, door: string): Row {
    return { id: `${Date.parse(at).toString(36)}${randomBytes(5).toString('hex')}`, kind, title, address: null, site: null, who: null, length: null, start: '', picture: null, summary: null, tags: '[]', reading: 'read', missing: null, note: '',
      state: 'here', saved_at: at, top_at: at, away_at: null, version: 0, body_bytes: 0, picture_bytes: 0, body_sha: '', own_title: 0, times: '{}', door: door.slice(0, 40) };
  }
  private toTop(row: Row, at: string, quote?: string): SavedThing {
    const words = quote?.trim();
    const quoted = words ? words.split('\n').map((line) => `> ${line.trim()}`).join('\n') : '';
    const add = quoted && !row.note.includes(quoted);
    if (add) row.note = row.note ? `${row.note}\n\n${quoted}` : quoted;
    row.top_at = at; row.state = 'here'; row.away_at = null;
    return this.put(row, null, ['top', 'state', ...(add ? ['note'] : [])], at);
  }

  /** One press: an address, words or a picture. The same thing again is the same thing, at the top. */
  save(input: SavedInput): { thing: SavedThing; again: boolean; read: boolean } {
    const at = input.at && Number.isFinite(Date.parse(input.at)) ? new Date(input.at).toISOString() : this.now(), door = input.door ?? '';
    const used = this.usedTags();
    if (input.picture) {
      const { bytes } = input.picture;
      if (bytes.length > PICTURE_BYTES) throw new SavedRefused('too-big');
      const type = pictureType(bytes); if (!type) throw new SavedRefused('not-a-picture');
      const name = `${sha(bytes)}.${EXT[type]}`;
      const old = this.db.query(`SELECT ${COLUMNS} FROM things WHERE kind IN ('picture', 'sketch') AND body_sha = ?`).get(name) as Row | null;
      if (old) return { thing: this.toTop(old, at, input.quote), again: true, read: false };
      const row = this.fresh(input.picture.drawn ? 'sketch' : 'picture', nameOf((input.title ?? input.picture.name ?? '').replace(/\.(?:png|jpe?g|webp|gif)$/i, '')), at, door);
      this.keepPicture(row, { bytes, type }); row.body_sha = name; row.tags = JSON.stringify(cleanTags(input.tags ?? []));
      if (input.quote?.trim()) row.note = input.quote.trim().slice(0, NOTE_CHARS);
      return { thing: this.put(row, null, [], at), again: false, read: false };
    }
    if (input.sound) {
      const { bytes } = input.sound;
      if (bytes.length > SOUND_BYTES) throw new SavedRefused('too-big');
      const type = soundType(bytes); if (!type) throw new SavedRefused('not-a-sound');
      const name = `${sha(bytes)}.${SOUND_EXT[type]}`;
      const old = this.db.query(`SELECT ${COLUMNS} FROM things WHERE kind = 'sound' AND body_sha = ?`).get(name) as Row | null;
      if (old) return { thing: this.toTop(old, at, input.quote), again: true, read: false };
      const row = this.fresh('sound', nameOf((input.title ?? input.sound.name ?? '').replace(/\.\w{2,4}$/, '')), at, door);
      this.keepSound(row, name, bytes); row.length = secondsOf(input.sound.seconds); row.own_title = row.title ? 1 : 0; row.tags = JSON.stringify(cleanTags(input.tags ?? []));
      if (input.quote?.trim()) row.note = input.quote.trim().slice(0, NOTE_CHARS);
      return { thing: this.put(row, null, [], at), again: false, read: false };
    }
    const inText = !input.address && !input.asNote && input.text ? addressInText(input.text) : null;
    const kept = input.address ? keptAddress(input.address) : inText ? keptAddress(inText.address) : null;
    if (kept) {
      const quote = [input.quote, input.address ? input.text : inText?.beside && inText.beside !== input.title ? inText.beside : ''].filter((one) => one?.trim()).join('\n');
      const old = this.db.query(`SELECT ${COLUMNS} FROM things WHERE address = ?`).get(kept.address) as Row | null;
      if (old) return { thing: this.toTop(old, at, quote), again: true, read: old.reading === 'none' || old.reading === 'waiting' };
      const url = new URL(kept.address), row = this.fresh(kept.kind, nameOf(input.title ?? '') || `${url.hostname.replace(/^www\./, '')}${decodeSafe(url.pathname === '/' ? '' : url.pathname)}`.slice(0, 120), at, door);
      row.address = kept.address; row.site = kept.kind === 'video' ? 'YouTube' : kept.kind === 'x' ? 'X' : url.hostname.replace(/^www\./, ''); row.reading = 'waiting';
      row.tags = JSON.stringify(cleanTags(input.tags ?? []));
      const words = quote.trim().slice(0, 20_000); if (words) row.note = words.split('\n').map((line) => `> ${line.trim()}`).join('\n');
      return { thing: this.put(row, null, [], at), again: false, read: true };
    }
    const text = (input.text ?? input.address ?? input.quote ?? '').replace(/\r\n?/g, '\n').normalize('NFC').trim();
    if (!text) throw new SavedRefused('empty');
    if (text.length > NOTE_CHARS) throw new SavedRefused('too-big');
    const old = this.db.query(`SELECT ${COLUMNS} FROM things WHERE kind IN ('note', 'idea') AND body_sha = ?`).get(sha(text)) as Row | null;
    if (old) return { thing: this.toTop(old, at), again: true, read: false };
    const row = this.fresh('note', nameOf(input.title ?? '') || noteTitle(text) || '메모', at, door);
    row.own_title = input.title ? 1 : 0;
    row.tags = JSON.stringify(cleanTags([...(input.tags ?? []), ...tagsFor({ title: row.title, text, used })]));
    return { thing: this.put(row, text, [], at), again: false, read: false };
  }
  private keepPicture(row: Row, picture: SavedPicture): void {
    const name = `${sha(picture.bytes)}.${EXT[picture.type]}`, file = join(this.dir, 'pictures', name);
    if (!existsSync(file)) this.write(file, picture.bytes);
    row.picture = name; row.picture_bytes = picture.bytes.length;
  }

  private keepSound(row: Row, name: string, bytes: Uint8Array): void {
    if (!existsSync(this.fileOf(name))) this.write(this.fileOf(name), bytes);
    row.picture = name; row.picture_bytes = bytes.length; row.body_sha = name;
  }

  /** One thing from a file (import, or the old scraps list). An address that is here already stays as it is. */
  bring(one: { kind?: string; title: string; address?: string | null; body: string; note?: string; summary?: string; tags?: readonly string[]; at?: string; who?: string; site?: string; length?: number; /** Its picture, or the sound of a voice memo. */ file?: Uint8Array }, door: string): SavedThing | null {
    const at = one.at && Number.isFinite(Date.parse(one.at)) ? new Date(one.at).toISOString() : this.now(), kept = one.address ? keptAddress(one.address) : null;
    const body = one.body.replace(/\r\n?/g, '\n').normalize('NFC').trim().slice(0, NOTE_CHARS);
    const type = one.file && one.file.length <= PICTURE_BYTES ? pictureType(one.file) : null, picture = type ? { bytes: one.file!, type } : null;
    if (one.kind === 'sound') {
      const heard = one.file && one.file.length <= SOUND_BYTES ? soundType(one.file) : null; if (!heard) return null;
      const name = `${sha(one.file!)}.${SOUND_EXT[heard]}`; if (this.db.query(`SELECT 1 FROM things WHERE kind = 'sound' AND body_sha = ?`).get(name)) return null;
      const row = this.fresh('sound', nameOf(one.title), at, door); this.keepSound(row, name, one.file!); row.length = secondsOf(one.length); row.own_title = row.title ? 1 : 0;
      row.tags = JSON.stringify(cleanTags(one.tags ?? [])); row.note = (one.note ?? '').trim().slice(0, NOTE_CHARS); row.summary = one.summary?.slice(0, 300) || null;
      return this.put(row, body || null, one.tags?.length ? ['tags'] : [], at);
    }
    if (one.kind === 'picture' || one.kind === 'sketch') {
      if (!picture) return null;
      const name = `${sha(picture.bytes)}.${EXT[picture.type]}`; if (this.db.query(`SELECT 1 FROM things WHERE kind IN ('picture', 'sketch') AND body_sha = ?`).get(name)) return null;
      const row = this.fresh(one.kind, nameOf(one.title), at, door); this.keepPicture(row, picture); row.body_sha = name; row.own_title = row.title ? 1 : 0;
      row.tags = JSON.stringify(cleanTags(one.tags ?? [])); row.note = (one.note ?? '').trim().slice(0, NOTE_CHARS); row.summary = one.summary?.slice(0, 300) || null;
      return this.put(row, null, one.tags?.length ? ['tags'] : [], at);
    }
    if (kept ? this.db.query('SELECT 1 FROM things WHERE address = ?').get(kept.address) : !body || this.db.query(`SELECT 1 FROM things WHERE kind IN ('note', 'idea') AND body_sha IN (?, ?)`).get(sha(body), sha(one.kind === 'idea' ? body.split(CAME_FROM)[0]!.trim() : body))) return null;
    const row = this.fresh(kept?.kind ?? (one.kind === 'idea' ? 'idea' : 'note'), nameOf(one.title) || noteTitle(body) || kept?.address || '메모', at, door);
    row.own_title = nameOf(one.title) ? 1 : 0; row.tags = JSON.stringify(cleanTags(one.tags ?? [])); row.note = (one.note ?? '').trim().slice(0, NOTE_CHARS); row.summary = one.summary?.slice(0, 300) || null; row.who = one.who?.slice(0, 80) || null;
    if (kept) { row.address = kept.address; row.site = one.site?.slice(0, 80) || (kept.kind === 'video' ? 'YouTube' : kept.kind === 'x' ? 'X' : new URL(kept.address).hostname.replace(/^www\./, '')); row.reading = body ? 'read' : 'waiting'; }
    if (kept && picture) this.keepPicture(row, picture);
    return this.put(row, body, one.tags?.length ? ['tags'] : [], at);
  }

  /** What the page said comes after the save. Words the person changed meanwhile stay theirs. */
  took(id: string, got: ReadThing): SavedThing {
    const row = this.row(id), at = this.now(), times = JSON.parse(row.times) as Record<string, string>;
    const had = row.body_bytes > 0;
    if (got.how === 'none' && had) { this.db.query(`UPDATE things SET reading = 'read' WHERE id = ?`).run(id); return this.thing(id); }
    if (got.title && !row.own_title) row.title = nameOf(got.title) || row.title;
    row.site = got.site ? nameOf(got.site, 80) : row.site; row.who = got.who ? nameOf(got.who, 80) : row.who; row.length = got.length ?? row.length;
    row.reading = got.how; row.missing = got.missing ?? null;
    if (got.picture) this.keepPicture(row, got.picture);
    const text = got.text === undefined ? null : got.text.normalize('NFC');
    if (!times.tags) row.tags = JSON.stringify(cleanTags([...(JSON.parse(row.tags) as string[]), ...tagsFor({ said: got.tags, title: row.title, text: text ?? '', used: this.usedTags(id) })], 5));
    return this.put(row, text, ['read'], at);
  }
  /** «다시»: the person asks for the page once more. */
  reread(id: string): void { this.db.query(`UPDATE things SET reading = 'waiting', missing = NULL WHERE id = ?`).run(id); }
  summed(id: string, line: string): SavedThing { const row = this.row(id); row.summary = line.replace(/\s+/g, ' ').trim().slice(0, 300) || null; return this.put(row, null, ['summary'], this.now()); }

  change(id: string, to: { title?: string; tags?: unknown[]; note?: string; body?: string; version?: number }): SavedThing {
    const row = this.row(id), at = this.now(), fields: string[] = [];
    if (to.version !== undefined && to.version !== row.version && (to.body !== undefined || to.note !== undefined)) throw new SavedRefused('changed-elsewhere');
    if ((to.body?.length ?? 0) > NOTE_CHARS || (to.note?.length ?? 0) > NOTE_CHARS) throw new SavedRefused('too-big');
    const before = row.title; let body: string | null = null;
    if (to.body !== undefined && (WRITTEN.has(row.kind) || row.kind === 'sound')) {
      body = to.body.replace(/\r\n?/g, '\n').normalize('NFC'); if (!body.trim() && WRITTEN.has(row.kind)) throw new SavedRefused('empty');
      fields.push('body'); if (!row.own_title) row.title = noteTitle(body) || row.title;
    }
    if (to.note !== undefined) { row.note = to.note.replace(/\r\n?/g, '\n').normalize('NFC').trim(); fields.push('note'); }
    if (to.title !== undefined && nameOf(to.title)) { row.title = nameOf(to.title); row.own_title = 1; fields.push('title'); }
    if (to.tags) { row.tags = JSON.stringify(cleanTags(to.tags)); fields.push('tags'); }
    const done = this.put(row, body, fields, at);
    if (same(before) !== same(row.title) && before && !this.db.query('SELECT 1 FROM things WHERE id != ? AND title = ? COLLATE NOCASE').get(id, before)) this.follow(before, row.title, at);
    return done;
  }
  private follow(from: string, to: string, at: string): void {
    for (const { from_id } of this.db.query('SELECT from_id FROM links WHERE name = ?').all(same(from)) as { from_id: string }[]) {
      const row = this.row(from_id); row.note = renameLinks(row.note, from, to);
      this.put(row, WRITTEN.has(row.kind) ? renameLinks(this.body(from_id), from, to) : null, ['body', 'note'], at);
    }
  }
  many(ids: readonly string[], act: 'away' | 'back' | 'tag' | 'untag' | 'remove', tag = ''): number {
    let count = 0; const at = this.now(), word = cleanTags([tag])[0];
    for (const id of new Set(ids)) {
      const row = this.db.query(`SELECT ${COLUMNS} FROM things WHERE id = ?`).get(id) as Row | null; if (!row) continue;
      if (act === 'remove') { if (row.state !== 'away') continue; this.drop(row); count += 1; continue; }
      if (act === 'away') { if (row.state === 'away') continue; row.state = 'away'; row.away_at = at; this.put(row, null, ['state'], at); }
      else if (act === 'back') { if (row.state === 'here') continue; row.state = 'here'; row.away_at = null; this.put(row, null, ['state'], at); }
      else { if (!word) continue; const tags = JSON.parse(row.tags) as string[]; row.tags = JSON.stringify(act === 'tag' ? cleanTags([...tags, word]) : tags.filter((one) => same(one) !== same(word))); this.put(row, null, ['tags'], at); }
      count += 1;
    }
    return count;
  }
  private drop(row: Row, at = this.now()): void {
    this.db.transaction(() => { this.db.query('INSERT OR REPLACE INTO gone (id, at, told) VALUES (?, ?, 0)').run(row.id, at); this.db.query('DELETE FROM agreed WHERE id = ?').run(row.id); for (const sql of ['DELETE FROM things WHERE id = ?', 'DELETE FROM found WHERE id = ?', 'DELETE FROM links WHERE from_id = ?']) this.db.query(sql).run(row.id); this.db.query('DELETE FROM apart WHERE one = ? OR two = ?').run(row.id, row.id); this.db.query('DELETE FROM came WHERE idea = ? OR source = ?').run(row.id, row.id); this.db.query('DELETE FROM went WHERE id = ?').run(row.id); })();
    rmSync(this.bodyFile(row.id), { force: true });
    if (row.picture && !this.db.query('SELECT 1 FROM things WHERE picture = ?').get(row.picture)) rmSync(this.fileOf(row.picture), { force: true });
  }
  /** What was put away more than 30 days ago goes for good; the page says so. */
  private forget(): void {
    const line = new Date(this.clock().getTime() - AWAY_DAYS * 86_400_000).toISOString();
    for (const row of this.db.query(`SELECT ${COLUMNS} FROM things WHERE state = 'away' AND away_at < ?`).all(line) as Row[]) this.drop(row);
  }

  private usedTags(except = ''): string[] {
    return (this.db.query(`SELECT value AS tag, COUNT(*) AS n FROM things, json_each(things.tags) WHERE state = 'here' AND things.id != ? GROUP BY value ORDER BY n DESC, value LIMIT 300`).all(except) as { tag: string }[]).map((one) => one.tag);
  }
  list(ask: SavedAsk = {}): { things: SavedThing[]; total: number; kinds: Record<string, number>; tags: { tag: string; count: number }[]; away: number; space: { things: number; bytes: number } } {
    if (ask.away) this.forget();
    const where = ['state = ?'], values: (string | number)[] = [ask.away ? 'away' : 'here'];
    for (const word of same(ask.q ?? '').split(' ').filter(Boolean).slice(0, 8)) { where.push('EXISTS (SELECT 1 FROM found WHERE found.id = things.id AND instr(found.words, ?) > 0)'); values.push(word); }
    if (ask.tag) { where.push('EXISTS (SELECT 1 FROM json_each(things.tags) WHERE value = ? COLLATE NOCASE)'); values.push(ask.tag); }
    if (ask.since && Number.isFinite(Date.parse(ask.since))) { where.push('top_at >= ?'); values.push(new Date(ask.since).toISOString()); }
    const kinds = Object.fromEntries((this.db.query(`SELECT kind, COUNT(*) AS n FROM things WHERE ${where.join(' AND ')} GROUP BY kind`).all(...values) as { kind: string; n: number }[]).map((one) => [one.kind, one.n]));
    if (ask.kind && (SAVED_KINDS as readonly string[]).includes(ask.kind)) { where.push('kind = ?'); values.push(ask.kind); }
    const total = (this.db.query(`SELECT COUNT(*) AS n FROM things WHERE ${where.join(' AND ')}`).get(...values) as { n: number }).n;
    const order = ask.away ? 'away_at DESC' : ask.sort === 'title' ? 'title COLLATE NOCASE, id' : 'top_at DESC, id DESC';
    const rows = this.db.query(`SELECT ${COLUMNS} FROM things WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...values, Math.min(200, Math.max(1, ask.limit ?? 60)), Math.max(0, ask.offset ?? 0)) as Row[];
    const sum = this.db.query(`SELECT COUNT(*) AS things, COALESCE(SUM(body_bytes + picture_bytes), 0) AS bytes, SUM(state = 'away') AS away FROM things`).get() as { things: number; bytes: number; away: number | null };
    const tags = this.db.query(`SELECT value AS tag, COUNT(*) AS count FROM things, json_each(things.tags) WHERE state = 'here' GROUP BY value ORDER BY count DESC, value LIMIT 40`).all() as { tag: string; count: number }[];
    return { things: rows.map(thingOf), total, kinds, tags, away: sum.away ?? 0, space: { things: sum.things - (sum.away ?? 0), bytes: sum.bytes } };
  }
  thing(id: string): SavedThing { return thingOf(this.row(id)); }
  /** The person opened it to read: the number behind «is anything ever opened again?». */
  opened(id: string): void { this.db.query('UPDATE things SET opened = opened + 1, opened_at = ? WHERE id = ?').run(this.now(), id); }
  openedAgain(): { things: number; opened: number } { return this.db.query(`SELECT COUNT(*) AS things, COALESCE(SUM(opened > 0), 0) AS opened FROM things WHERE state = 'here'`).get() as { things: number; opened: number }; }
  piece(id: string): SavedPiece {
    const row = this.row(id), names = this.db.query('SELECT name, shown FROM links WHERE from_id = ? ORDER BY rowid').all(id) as { name: string; shown: string }[];
    const byName = this.names();
    const links = names.map((one) => ({ name: one.shown, id: byName.get(one.name)?.id ?? null }));
    const back = (this.db.query(`SELECT things.id, title, kind FROM links JOIN things ON things.id = links.from_id WHERE links.name = ? AND state = 'here' AND things.id != ? ORDER BY top_at DESC LIMIT 100`).all(same(row.title), id) as { id: string; title: string; kind: SavedKind }[]);
    // An idea points at what it came from, so the source shows the idea too.
    const ideas = (this.db.query(`SELECT things.id, title, kind FROM came JOIN things ON things.id = came.idea WHERE came.source = ? AND state = 'here' ORDER BY top_at DESC LIMIT 100`).all(id) as { id: string; title: string; kind: SavedKind }[]).filter((one) => !back.some((other) => other.id === one.id));
    back.unshift(...ideas);
    return { ...thingOf(row), from: this.cameFrom(id), went: this.wentTo(id), body: this.body(id), links, back, perhaps: this.perhaps(row, new Set([id, ...links.map((one) => one.id ?? ''), ...back.map((one) => one.id)])) };
  }
  /** An idea the person keeps: its own words, and a line to each thing it came from. */
  keepIdea(idea: { title: string; body: string; from: readonly { id: string; words: string }[] }): SavedThing {
    const at = this.now(), row = this.fresh('idea', nameOf(idea.title) || '아이디어', at, 'ideas'); row.own_title = 1;
    const sources = idea.from.filter((one) => this.db.query('SELECT 1 FROM things WHERE id = ?').get(one.id));
    return this.db.transaction(() => {
      for (const one of sources) this.db.query('INSERT OR IGNORE INTO came (idea, source, words) VALUES (?, ?, ?)').run(row.id, one.id, one.words.slice(0, 200));
      return this.put(row, idea.body.normalize('NFC').trim().slice(0, NOTE_CHARS), [], at);
    })();
  }
  private cameFrom(id: string): CameFrom[] { return this.db.query('SELECT things.id, title, kind, who, came.words FROM came JOIN things ON things.id = came.source WHERE came.idea = ? ORDER BY came.rowid').all(id) as CameFrom[]; }
  private wentTo(id: string): WentTo[] { return this.db.query('SELECT way, ref, title, at FROM went WHERE id = ? ORDER BY at DESC LIMIT 100').all(id) as WentTo[]; }
  /** Work that began here: a chat, a drawing or development work. The same one twice is one line. */
  wentOut(id: string, way: Way, ref: string, title: string): WentTo[] {
    this.row(id); this.db.query('INSERT OR REPLACE INTO went (id, way, ref, title, at) VALUES (?, ?, ?, ?, ?)').run(id, way, ref, nameOf(title), this.now());
    return this.wentTo(id);
  }
  // ── the copy for the person's other devices (copy.ts) ──
  copy(id: string): SavedCopy {
    const row = this.row(id);
    return { v: 1, id, kind: row.kind, address: row.address, savedAt: row.saved_at, topAt: row.top_at, door: row.door, times: JSON.parse(row.times) as Times, title: row.title, ownTitle: !!row.own_title, tags: JSON.parse(row.tags) as string[], summary: row.summary, note: row.note, body: this.body(id),
      state: row.state, awayAt: row.away_at, page: { site: row.site, who: row.who, length: row.length, reading: row.reading, missing: row.missing, picture: row.picture },
      from: this.db.query('SELECT source AS id, words FROM came WHERE idea = ? ORDER BY rowid').all(id) as SavedCopy['from'], went: this.wentTo(id) };
  }
  /** What the other devices do not have yet. A page that is still being read waits until it is read. */
  toCopy(): { things: { id: string; version: number }[]; gone: SavedGone[] } {
    return { things: this.db.query(`SELECT things.id, things.version FROM things LEFT JOIN agreed ON agreed.id = things.id WHERE reading != 'waiting' AND things.version != COALESCE(agreed.version, -1) ORDER BY top_at DESC`).all() as { id: string; version: number }[],
      gone: (this.db.query('SELECT id, at FROM gone WHERE told = 0').all() as { id: string; at: string }[]).map((one) => ({ v: 1, id: one.id, gone: one.at })) };
  }
  /** The copy of exactly this version was taken over; a change made meanwhile stays to be told. */
  copied(id: string, version: number, times: Times): void { this.db.query('INSERT OR REPLACE INTO agreed (id, version, times) VALUES (?, ?, ?)').run(id, version, JSON.stringify(times)); }
  told(gone: SavedGone): void { this.db.query('UPDATE gone SET told = 1 WHERE id = ? AND at = ?').run(gone.id, gone.gone); }
  /** Something another device made. Its file must lie here first (`bringFile`). */
  takeCopy(theirs: SavedCopy | SavedGone): 'taken' | 'merged' | 'same' | 'gone' {
    const find = (sql: string, value: string): Row | null => this.db.query(`SELECT ${COLUMNS} FROM things WHERE ${sql}`).get(value) as Row | null;
    const row = find('id = ?', theirs.id), dead = this.db.query('SELECT at FROM gone WHERE id = ?').get(theirs.id) as { at: string } | null;
    if ('gone' in theirs) {
      this.follows(theirs.gone);
      if (row && changedAt(this.copy(row.id)) > theirs.gone) { this.db.query('DELETE FROM agreed WHERE id = ?').run(row.id); return 'merged'; }
      if (row) this.drop(row, theirs.gone); else this.db.query('INSERT OR IGNORE INTO gone (id, at) VALUES (?, ?)').run(theirs.id, theirs.gone);
      this.told(theirs); return row ? 'gone' : 'same';
    }
    this.follows(Object.values(theirs.times).reduce((last, at) => (at > last ? at : last), theirs.topAt));
    if (dead && !(changedAt(theirs) > dead.at)) { this.db.query('UPDATE gone SET told = 0 WHERE id = ?').run(theirs.id); return 'gone'; }
    const twin = !row && theirs.address ? find('address = ?', theirs.address) : null, here = row ?? twin, mine = here && this.copy(here.id);
    const agreed = row && this.db.query('SELECT times FROM agreed WHERE id = ?').get(row.id) as { times: string } | null;
    const one = mine ? mergeCopies(mine, theirs, twin ? null : agreed ? JSON.parse(agreed.times) as Times : {}) : theirs;
    const said = (copy: SavedCopy): string => { const { from, went, times, ...rest } = copy; return JSON.stringify([Object.entries(rest).sort(), Object.entries(rest.page).sort(), Object.entries(times).sort(), from.map((x) => x.id + x.words).sort(), went.map((x) => x.way + x.ref).sort()]); };
    const asMine = !!mine && said(one) === said(mine), asTheirs = said(one) === said(theirs);
    if (!asMine) this.lay(one, here);
    // Two saves of one address: the older one stays, and the other devices hear that the later one became it.
    if (twin) { const lost = one.id === twin.id ? theirs.id : twin.id; this.db.query('INSERT OR REPLACE INTO gone (id, at, told) VALUES (?, ?, 0)').run(lost, this.now()); }
    if (asTheirs) this.copied(one.id, this.row(one.id).version, one.times);
    else if (row) this.db.query('INSERT OR REPLACE INTO agreed (id, version, times) VALUES (?, -1, ?)').run(one.id, JSON.stringify(theirs.times));
    return asMine && asTheirs ? 'same' : asTheirs ? 'taken' : 'merged';
  }
  private lay(one: SavedCopy, here: Row | null): void {
    const row: Row = { ...(here ?? this.fresh(one.kind, one.title, one.savedAt, one.door)), id: one.id, kind: one.kind, title: one.title, address: one.address, ...one.page, summary: one.summary, tags: JSON.stringify(one.tags), note: one.note, state: one.state, saved_at: one.savedAt, top_at: one.topAt, away_at: one.awayAt, own_title: one.ownTitle ? 1 : 0, times: JSON.stringify(one.times), door: one.door };
    const file = one.page.picture ? this.fileOf(one.page.picture) : ''; row.picture_bytes = file && existsSync(file) ? statSync(file).size : 0;
    if (ONE_FILE.has(one.kind)) row.body_sha = one.page.picture ?? '';
    this.db.transaction(() => {
      const old = here && here.id !== one.id ? here : null;
      if (old) for (const sql of ['UPDATE OR IGNORE came SET source = ? WHERE source = ?', 'UPDATE OR IGNORE came SET idea = ? WHERE idea = ?', 'UPDATE OR IGNORE went SET id = ? WHERE id = ?']) this.db.query(sql).run(one.id, old.id);
      this.db.query('DELETE FROM gone WHERE id = ?').run(one.id);
      this.db.query('DELETE FROM came WHERE idea = ?').run(one.id); for (const from of one.from) this.db.query('INSERT OR IGNORE INTO came (idea, source, words) VALUES (?, ?, ?)').run(one.id, from.id, from.words);
      for (const went of one.went) this.db.query('INSERT OR REPLACE INTO went (id, way, ref, title, at) VALUES (?, ?, ?, ?, ?)').run(one.id, went.way, went.ref, went.title, went.at);
      this.put(row, one.body, [], one.topAt);
      if (old) this.drop(old); // after the other stands, so a picture both show stays
    })();
  }
  /** What is written here after another device was heard is later than what it said, also when its clock runs a little ahead. */
  private follows(at: string): void { const heard = Date.parse(at); if (heard > this.last && heard < this.clock().getTime() + 86_400_000) this.last = heard; }
  /** The file a copy names, by its name; the name is the mark of its content. */
  fileFor(name: string): Uint8Array | null { try { return readFileSync(this.fileOf(name)); } catch { return null; } }
  bringFile(name: string, bytes: Uint8Array): void {
    if (!/^[0-9a-f]{64}\.[a-z0-9]{2,4}$/.test(name) || name.slice(0, 64) !== sha(bytes) || !(pictureType(bytes) ?? soundType(bytes))) throw new Error('SAVED_FILE_INVALID');
    if (!existsSync(this.fileOf(name))) this.write(this.fileOf(name), bytes);
  }
  /** Two things with one name: the newest answers, as the list shows it first. */
  private names(): Map<string, { id: string; title: string }> {
    const names = new Map<string, { id: string; title: string }>();
    for (const one of this.db.query(`SELECT id, title FROM things WHERE state = 'here' ORDER BY top_at`).all() as { id: string; title: string }[]) if (one.title) names.set(same(one.title), one);
    return names;
  }
  /** One quiet proposal: a thing named in this one, or one that shares words of its title and tags. */
  private perhaps(row: Row, not: Set<string>): { id: string; title: string } | null {
    const apart = new Set((this.db.query('SELECT one, two FROM apart WHERE one = ? OR two = ?').all(row.id, row.id) as { one: string; two: string }[]).flatMap((one) => [one.one, one.two]));
    const text = same(`${row.title}\n${row.note}\n${this.body(row.id).slice(0, 50_000)}`), mine = new Set(titleWords(row.title)), tags = new Set((JSON.parse(row.tags) as string[]).map(same));
    let best: { id: string; title: string; score: number } | null = null;
    for (const one of this.db.query(`SELECT id, title, tags FROM things WHERE state = 'here' ORDER BY top_at DESC LIMIT 3000`).all() as { id: string; title: string; tags: string }[]) {
      if (not.has(one.id) || apart.has(one.id) || one.title.length < 3) continue;
      const score = (text.includes(same(one.title)) ? 5 : 0) + titleWords(one.title).filter((word) => mine.has(word)).length * 2 + (JSON.parse(one.tags) as string[]).filter((tag) => tags.has(same(tag))).length;
      if (score >= 3 && score > (best?.score ?? 0)) best = { id: one.id, title: one.title, score };
    }
    return best && { id: best.id, title: best.title };
  }
  join(id: string, other: string, yes: boolean): SavedThing {
    const row = this.row(id), there = this.row(other), at = this.now();
    if (!yes) { this.db.query('INSERT OR IGNORE INTO apart (one, two) VALUES (?, ?)').run(id, other); return thingOf(row); }
    const link = `[[${there.title}]]`;
    if (WRITTEN.has(row.kind)) return this.put(row, `${this.body(id).trimEnd()}\n\n${link}\n`, ['body'], at);
    row.note = row.note ? `${row.note}\n\n${link}` : link; return this.put(row, null, ['note'], at);
  }
  picture(id: string): { file: string; type: PictureType; bytes: number } | null {
    const { picture: name, kind } = this.row(id); if (!name || kind === 'sound') return null;
    const file = join(this.dir, 'pictures', name); if (!existsSync(file)) return null;
    return { file, type: (Object.keys(EXT) as PictureType[]).find((type) => name.endsWith(`.${EXT[type]}`))!, bytes: statSync(file).size };
  }
  sound(id: string): { file: string; type: SoundType; bytes: number } | null {
    const { picture: name, kind } = this.row(id); if (!name || kind !== 'sound' || !existsSync(this.fileOf(name))) return null;
    return { file: this.fileOf(name), type: (Object.keys(SOUND_EXT) as SoundType[]).find((type) => name.endsWith(`.${SOUND_EXT[type]}`))!, bytes: statSync(this.fileOf(name)).size };
  }
  waiting(): string[] { return (this.db.query(`SELECT id FROM things WHERE reading = 'waiting' AND state = 'here' ORDER BY top_at DESC LIMIT 200`).all() as { id: string }[]).map((one) => one.id); }
  ids(): string[] { return (this.db.query(`SELECT id FROM things WHERE state = 'here' ORDER BY top_at DESC`).all() as { id: string }[]).map((one) => one.id); }
  choice(name: string): string | null { return (this.db.query('SELECT value FROM choices WHERE name = ?').get(name) as { value: string } | null)?.value ?? null; }
  choose(name: string, value: string): void { this.db.query('INSERT OR REPLACE INTO choices (name, value) VALUES (?, ?)').run(name, value); }
}
function decodeSafe(path: string): string { try { return decodeURIComponent(path); } catch { return path; } }

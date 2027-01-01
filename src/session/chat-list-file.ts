// CHAT-LIST-SURVIVES-A-POWER-CUT — the list of the chats (index.json) and how a chat line gets to the disk.
//
// S: the list is replaced as a whole at every chat line. C: the replacing was not flushed. On 12-31 a Windows disk copied 25 s after a chat line held a
// list and a chat of zeros only. «Could not read» was read as «no chats», and the next new chat wrote that down: every earlier chat was gone from the
// list, with its file still there. A: a list that cannot be read is built again from the chat files and from the last list known to be on the disk.
import {
  closeSync, existsSync, fstatSync, linkSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, writeSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { flush, putFile } from '../storage/sync-file.js';
import { operationalChat, programBrief } from '../share/operational-chat.js';
import type { SerializedMessage, SessionMeta } from './index.js';
import { deriveSessionTitleFromMessages, isPlaceholderSessionTitle } from './title-sentinel.js';
import { systemChat } from './whose-chat.js';

const listPath = (root: string): string => join(root, 'index.json');
/** The last list that was flushed: a second name of the same file. It keeps what the chat files do not know: given names, projects, owners. */
const keptPath = (root: string): string => join(root, 'index.kept.json');

/** A whole chat is replaced (a shortened one): on the disk before it takes the old one's place. */
export const replaceChat = (file: string, text: string): void => { putFile(file, text); };

/** `safe: false` = a tool's own line inside a turn: the flushed list stays beside it, and the answer that follows flushes both. */
export function writeChatList(root: string, rows: readonly SessionMeta[], safe = true): void {
  const text = JSON.stringify(rows, null, 2) + '\n';
  if (!putFile(listPath(root), text, { safe })) return;
  const kept = keptPath(root), fresh = `${kept}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    linkSync(listPath(root), fresh);
    renameSync(fresh, kept);
  } catch {
    rmSync(fresh, { force: true });
    try { putFile(kept, text); } catch { /* the earlier one stays */ } // no second names on this disk: a copy of its own, flushed like the list
  }
}

/** Adds one line to a chat. What a power cut left at its end (zeros, half a line) gets a line of its own, so that it does not take the new one along. */
export function appendChatLine(file: string, line: string, safe: boolean): void {
  const fd = openSync(file, 'a+');
  try {
    const size = fstatSync(fd).size, last = Buffer.alloc(1);
    const open = size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 10;
    const bytes = Buffer.from(open ? `\n${line}` : line, 'utf8');
    for (let at = 0; at < bytes.length;) at += writeSync(fd, bytes, at);
    if (safe) flush(fd);
  } finally { closeSync(fd); }
}

type Read = { rows: SessionMeta[] } | 'missing' | 'unreadable';
function parse(path: string): Read {
  for (let tries = 0; ; tries++) {
    let text: string;
    try { text = readFileSync(path, 'utf8'); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
      if (tries >= 10) return 'unreadable';
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); // Windows: held for a moment by a virus scanner or another program
      continue;
    }
    try {
      const raw: unknown = JSON.parse(text);
      return Array.isArray(raw) ? { rows: raw.filter((m): m is SessionMeta => m && typeof m === 'object' && typeof m.id === 'string') } : 'unreadable';
    } catch { return 'unreadable'; }
  }
}

const PIECE = 256 * 1024; // not-policy: the first own words of the person stand at the beginning
const LONG = 8 * 1024 * 1024; // not-policy: one very long line (a pasted text, an answer) is read to its end, up to here
const ROLES = new Set(['user', 'assistant', 'system', 'tool']);
const rowsOf = (text: string): SerializedMessage[] => text.split('\n').flatMap((line) => {
  try { const row = JSON.parse(line) as SerializedMessage; return row && ROLES.has(row.role) ? [row] : []; } catch { return []; }
});

interface LookedChat extends Pick<SessionMeta, 'createdAt' | 'updatedAt' | 'title' | 'messageCount'> {
  readonly preview: string;
  readonly systemOrigin: boolean;
}

/** What the file of a chat itself says. Null: an empty file or nothing but zeros. Whatever holds anything else is listed, even when no line can be read. */
function lookInto(file: string): LookedChat | null {
  const fd = openSync(file, 'r');
  try {
    const stat = fstatSync(fd), piece = Buffer.allocUnsafe(Math.min(PIECE, Math.max(1, stat.size)));
    let lines = 0, at = 0, anything = false, last = 10;
    for (let got; at < stat.size && (got = readSync(fd, piece, 0, piece.length, at)) > 0; at += got) {
      const now = piece.subarray(0, got);
      anything ||= now.some((byte) => byte !== 0);
      last = now[got - 1]!;
      for (let i = now.indexOf(10); i >= 0; i = now.indexOf(10, i + 1)) lines++;
    }
    if (!anything) return null;
    const rows = (from: number, length: number): SerializedMessage[] => {
      const part = Buffer.alloc(Math.min(length, stat.size));
      let got = 0;
      for (let more; got < part.length && (more = readSync(fd, part, got, part.length - got, Math.max(0, from) + got)) > 0;) got += more;
      return rowsOf(part.subarray(0, got).toString('utf8'));
    };
    const whole = stat.size <= PIECE;
    let first = rows(0, PIECE), end = whole ? first : rows(stat.size - PIECE, PIECE);
    if (!whole && deriveSessionTitleFromMessages(first) === null) first = rows(0, LONG);
    if (!whole && !end.length) end = rows(stat.size - LONG, LONG);
    const when = (row: SerializedMessage | undefined, other: Date): string => row && typeof row.ts === 'string' && !Number.isNaN(Date.parse(row.ts)) ? row.ts : other.toISOString();
    const firstText = first.find((row) => typeof row.content === 'string' && row.content.trim())?.content ?? '';
    return {
      createdAt: when(first[0], stat.birthtimeMs > 0 ? stat.birthtime : stat.mtime), updatedAt: when(end.at(-1), stat.mtime),
      title: deriveSessionTitleFromMessages(first) ?? '(new session)', messageCount: whole ? first.length : lines + (last === 10 ? 0 : 1),
      preview: firstText,
      systemOrigin: first.some((row) => row.from?.kind === 'system'),
    };
  } finally { closeSync(fd); }
}

const metaFromLooked = (id: string, seen: LookedChat): SessionMeta => ({
  id, createdAt: seen.createdAt, updatedAt: seen.updatedAt, title: seen.title, messageCount: seen.messageCount,
  provider: 'auto', model: '', source: 'unknown', sourceSource: 'malformed', ownerUnknown: true,
});

const isProgramOrAutoFile = (id: string, seen: LookedChat): boolean =>
  seen.systemOrigin || /^\[scheduled\]/i.test(seen.title) || operationalChat({ id, title: seen.title, preview: seen.preview }) || programBrief({ source: 'cli', title: seen.title });

/** The list again, from the chat files. A chat without a file was deleted and stays away; a file the last list does not know is shown. */
export function rebuildChatList(root: string): SessionMeta[] {
  const kept = parse(keptPath(root)), known = new Map(typeof kept === 'string' ? [] : kept.rows.map((meta) => [meta.id, meta]));
  const rows: SessionMeta[] = [];
  let listed = -1; // when that list was written: a chat file that is older had nothing new since
  try { listed = statSync(keptPath(root)).mtimeMs; } catch { /* there is none */ }
  for (const name of readdirSync(root)) {
    if (!name.endsWith('.jsonl') || name.endsWith('.tombstones.jsonl')) continue;
    const id = name.slice(0, -'.jsonl'.length), file = join(root, name), meta = known.get(id);
    try {
      const stat = statSync(file);
      if (!stat.isFile()) continue;
      if (meta && stat.mtimeMs <= listed) { rows.push(meta); continue; }
      const seen = lookInto(file);
      if (meta) rows.push(seen ? { ...meta, updatedAt: seen.updatedAt > meta.updatedAt ? seen.updatedAt : meta.updatedAt, messageCount: seen.messageCount, title: isPlaceholderSessionTitle(meta.title) ? seen.title : meta.title } : meta);
      else if (seen) rows.push(metaFromLooked(id, seen));
    } catch { if (meta) rows.push(meta); }
  }
  return rows.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}

function say(root: string, why: string, chats: number, ownerless: number, ms: number, aside: string | null): void {
  try {
    const { debug } = require('../debug/log.js') as typeof import('../debug/log.js');
    debug.log('session.store', 'chat-list-rebuilt', { message: `The list of the chats was ${why}. It was built again from the chat files: ${chats} chats${ownerless ? `, ${ownerless} of them without a known owner` : ''}.`, root, chats, ownerless, ms, aside });
  } catch { /* the log never stands in the way */ }
}

/** The rows of the list of a folder that is only looked at. `complete`: the list itself was read, so a chat that is not in it is not there. */
export function lookChatList(root: string): { readonly rows: readonly SessionMeta[]; readonly complete: boolean } {
  const now = parse(listPath(root));
  if (typeof now !== 'string') return { rows: now.rows, complete: true };
  if (!existsSync(root)) return { rows: [], complete: false };
  return { rows: rebuildChatList(root), complete: false };
}

/** The rows of the list. `locked` runs its work while nobody else writes the list. */
export function readChatList(root: string, locked: <T>(work: () => T) => T): SessionMeta[] {
  const now = parse(listPath(root));
  if (typeof now !== 'string') return now.rows;
  // A computer without any chat file is really new. Looking writes nothing.
  if (now === 'missing') { try { if (!readdirSync(root).some((name) => name.endsWith('.jsonl'))) return []; } catch { return []; } }
  try {
    return locked(() => {
      const again = parse(listPath(root)); // somebody else may have repaired it meanwhile
      if (typeof again !== 'string') return again.rows;
      const from = performance.now(), rows = rebuildChatList(root);
      if (again === 'missing' && !rows.length) return rows;
      let aside: string | null = null;
      if (again === 'unreadable' && existsSync(listPath(root))) {
        aside = join(root, `index.unreadable-${new Date().toISOString().replace(/[:.]/gu, '-')}.json`);
        renameSync(listPath(root), aside);
      }
      writeChatList(root, rows);
      say(root, again, rows.length, rows.filter((meta) => meta.ownerUnknown).length, Math.round(performance.now() - from), aside && basename(aside));
      return rows;
    });
  } catch { return rebuildChatList(root); } // the folder cannot be written or is held: at least what is there is shown
}

export type MissingChatsResult =
  | { readonly ok: true; readonly count: number; readonly ids: readonly string[] }
  | { readonly ok: false; readonly error: 'unreadable' };

export type RestoreMissingChatsResult =
  | { readonly ok: true; readonly restored: number; readonly count: number; readonly ids: readonly string[] }
  | { readonly ok: false; readonly error: 'unreadable' };

function inspectMissingChats(root: string): { ok: true; listed: SessionMeta[]; missing: SessionMeta[] } | { ok: false; error: 'unreadable' } {
  const now = parse(listPath(root));
  if (now === 'unreadable') return { ok: false, error: 'unreadable' };
  const listed = typeof now === 'string' ? [] : now.rows;
  const listedIds = new Set(listed.map((m) => m.id));
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, listed, missing: [] };
    return { ok: false, error: 'unreadable' };
  }
  const kept = parse(keptPath(root));
  const known = new Map(typeof kept === 'string' ? [] : kept.rows.map((meta) => [meta.id, meta]));
  const missing: SessionMeta[] = [];
  for (const name of entries) {
    if (!name.endsWith('.jsonl') || name.endsWith('.tombstones.jsonl')) continue;
    const id = name.slice(0, -'.jsonl'.length);
    if (listedIds.has(id)) continue;
    const file = join(root, name);
    try {
      const stat = statSync(file);
      if (!stat.isFile()) continue;
      const seen = lookInto(file);
      if (!seen) continue;
      const keptMeta = known.get(id);
      if (keptMeta) {
        if (systemChat(keptMeta)) continue;
        missing.push({ ...keptMeta, updatedAt: seen.updatedAt > keptMeta.updatedAt ? seen.updatedAt : keptMeta.updatedAt, messageCount: seen.messageCount, title: isPlaceholderSessionTitle(keptMeta.title) ? seen.title : keptMeta.title });
      } else {
        if (isProgramOrAutoFile(id, seen)) continue;
        missing.push(metaFromLooked(id, seen));
      }
    } catch { /* one unreadable chat file must not block the rest */ }
  }
  return { ok: true, listed, missing };
}

/** CHATS-DROPPED-BY-AN-OLDER-VERSION-COME-BACK — count existing non-program chat files omitted from index.json without modifying the list. */
export function countMissingChats(root: string): MissingChatsResult {
  const res = inspectMissingChats(root);
  if (!res.ok) return res;
  return { ok: true, count: res.missing.length, ids: res.missing.map((m) => m.id) };
}

/** CHATS-DROPPED-BY-AN-OLDER-VERSION-COME-BACK — restore omitted non-program chat files into index.json under the index lock. */
export function restoreMissingChatsInList(root: string, locked: <T>(work: () => T) => T): RestoreMissingChatsResult {
  if (!existsSync(root)) return { ok: true, restored: 0, count: 0, ids: [] };
  return locked(() => {
    const res = inspectMissingChats(root);
    if (!res.ok) return res;
    if (res.missing.length === 0) return { ok: true, restored: 0, count: 0, ids: [] };
    const merged = [...res.listed, ...res.missing].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
    writeChatList(root, merged);
    return { ok: true, restored: res.missing.length, count: 0, ids: res.missing.map((m) => m.id) };
  });
}

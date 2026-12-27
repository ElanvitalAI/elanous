import { linkSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { parse } from 'yaml';
import { botMemoryDir } from '../seat-memory/memory-store.js';
import { looksSecret } from '../seat-memory/seat-memory.js';
import { policiesDir } from '../kit/ops-values/reader.js';
import { applyMemoryWriteGate } from '../memory-triage/write-gate.js';

export type BotNoteSource = 'chat' | 'automation' | `room:${string}` | `connection:${string}`;
export interface BotNote { id: string; text: string; source: BotNoteSource; endsAt?: string; roomOk: boolean }
export type BotTurn = { kind: 'chat' | 'automation' } | { kind: 'room'; roomId: string };
type Reason = 'expired' | 'private' | 'unreadable';
export interface BotNoteExclusion { id: string; reason: Reason }
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
function validId(id: string): boolean { return typeof id === 'string' && idPattern.test(id); }
function dir(root: string, bot: string): string {
  return botMemoryDir(bot, root);
}
function policy(): { connectionMaxDays: number; noteTextMaxChars: number } {
  const p = parse(readFileSync(join(policiesDir(), 'bot-memory.yaml'), 'utf8'));
  if (!Number.isInteger(p.connectionMaxDays) || p.connectionMaxDays < 1 || p.connectionMaxDays > 30 || !Number.isInteger(p.noteTextMaxChars) || p.noteTextMaxChars < 1) throw new Error('Invalid bot memory policy');
  return p;
}
function sourceOk(source: string): source is BotNoteSource {
  return source === 'chat' || source === 'automation' || /^(room|connection):[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(source);
}
function noteFiles(path: string): string[] {
  try { return readdirSync(path).filter(f => f.endsWith('.json')).sort(); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}
function readNote(path: string, file: string): BotNote {
    const n = JSON.parse(readFileSync(join(path, file), 'utf8')) as BotNote;
    if (!validId(n.id) || file !== `${n.id}.json` || typeof n.text !== 'string' || !sourceOk(n.source) || typeof n.roomOk !== 'boolean' || (n.endsAt !== undefined && !Number.isFinite(Date.parse(n.endsAt))) || (n.source.startsWith('connection:') && !n.endsAt)) throw new Error('Invalid bot note');
    return n;
}
/** One broken file never hides the other notes: it is left out and counted. A folder that cannot be read still throws. */
function readNotes(path: string): { notes: BotNote[]; unreadable: string[] } {
  const notes: BotNote[] = [], unreadable: string[] = [];
  for (const file of noteFiles(path)) {
    try { notes.push(readNote(path, file)); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') unreadable.push(file); }
  }
  return { notes, unreadable };
}
// An expiry observation is monotonic even if the wall clock later goes backwards.
// Separate markers preserve the note and its omission count, and survive edits and restarts.
function expiredMarker(path: string, id: string): string { return join(path, `.expired-${id}`); }
function wasExpired(path: string, id: string): boolean {
  try { readFileSync(expiredMarker(path, id)); return true; }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false; throw e; }
}
function markExpired(path: string, id: string): void {
  try { writeFileSync(expiredMarker(path, id), '', { flag: 'wx', mode: 0o600 }); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
}
function writeWhole(path: string, id: string, note: BotNote, replace: boolean): void {
  const file = join(path, `${id}.json`), temp = join(path, `.${id}.${randomUUID()}.tmp`);
  writeFileSync(temp, JSON.stringify(note), { flag: 'wx', mode: 0o600 });
  // A new note is linked into place: the whole file appears at once, and a note that is already there is never overwritten.
  try { if (replace) renameSync(temp, file); else linkSync(temp, file); }
  finally { try { unlinkSync(temp); } catch { /* moved into place */ } }
}
export async function saveBotNote(root: string, bot: string, input: { id: string; text: string; source: string; endsAt?: string; roomOk?: boolean }): Promise<void> {
  const path = dir(root, bot);
  const p = policy();
  if (!validId(input.id) || typeof input.text !== 'string' || !input.text.trim() || input.text.length > p.noteTextMaxChars || !sourceOk(input.source) || (input.roomOk !== undefined && typeof input.roomOk !== 'boolean')) throw new Error('Invalid bot note');
  if (looksSecret(input.id + '\n' + input.text)) throw new Error('Secret refused');
  // Connection-derived notes must not persist feed addresses, which belong in the vault.
  if (input.source.startsWith('connection:') && /(?:https?|webcal):\/\//i.test(input.id + '\n' + input.text)) throw new Error('Address refused');
  let endsAt = input.endsAt;
  if (endsAt !== undefined && !Number.isFinite(Date.parse(endsAt))) throw new Error('Invalid expiry');
  if (input.source.startsWith('connection:')) {
    const max = Date.now() + p.connectionMaxDays * 86400000;
    endsAt = new Date(Math.min(endsAt ? Date.parse(endsAt) : max, max)).toISOString();
  }
  applyMemoryWriteGate({ store: 'seat', origin: 'bot-memory', text: input.text, candidateName: input.id, mode: 'shadow' }, { rows: () => [] });
  mkdirSync(path, { recursive: true, mode: 0o700 });
  writeWhole(path, input.id, { id: input.id, text: input.text, source: input.source, roomOk: input.roomOk === true, ...(endsAt ? { endsAt } : {}) }, false);
}
/** A person corrects the words or says whether rooms may use the note. Where it came from and when it ends stay as they are. */
export async function editBotNote(root: string, bot: string, id: string, edit: { text?: string; roomOk?: boolean }): Promise<BotNote> {
  const path = dir(root, bot);
  if (!validId(id) || (edit.text !== undefined && (typeof edit.text !== 'string' || !edit.text.trim() || edit.text.length > policy().noteTextMaxChars)) || (edit.roomOk !== undefined && typeof edit.roomOk !== 'boolean')) throw new Error('Invalid bot note');
  if (edit.text !== undefined && looksSecret(edit.text)) throw new Error('Secret refused');
  const next = { ...readNote(path, `${id}.json`), ...(edit.text !== undefined ? { text: edit.text } : {}), ...(edit.roomOk !== undefined ? { roomOk: edit.roomOk } : {}) };
  if (next.source.startsWith('connection:') && /(?:https?|webcal):\/\//i.test(next.text)) throw new Error('Address refused');
  writeWhole(path, id, next, true);
  return next;
}
export async function recallBotNotes(root: string, bot: string, turn: BotTurn, now = new Date()) {
  if (!turn || !['chat', 'automation', 'room'].includes(turn.kind) || (turn.kind === 'room' && !validId(turn.roomId)) || !Number.isFinite(now.getTime())) throw new Error('Invalid turn');
  const notes: BotNote[] = [];
  const excluded: BotNoteExclusion[] = [];
  const read = readNotes(dir(root, bot));
  const reasons: Record<Reason, number> = { expired: 0, private: 0, unreadable: read.unreadable.length };
  for (const file of read.unreadable) excluded.push({ id: file.replace(/\.json$/, ''), reason: 'unreadable' });
  for (const note of read.notes) {
    if (wasExpired(dir(root, bot), note.id) || (note.endsAt && Date.parse(note.endsAt) <= now.getTime())) {
      markExpired(dir(root, bot), note.id);
      if (note.endsAt && Date.parse(note.endsAt) <= now.getTime()) { reasons.expired++; excluded.push({ id: note.id, reason: 'expired' }); }
      else { reasons.expired++; excluded.push({ id: note.id, reason: 'expired' }); }
    }
    else if (turn.kind === 'room' && note.source !== `room:${turn.roomId}` && !note.roomOk) { reasons.private++; excluded.push({ id: note.id, reason: 'private' }); }
    else notes.push(note);
  }
  return { notes, omitted: { count: reasons.expired + reasons.private + reasons.unreadable, reasons }, exclusions: excluded };
}
function forgetFile(path: string, file: string): number {
  try { unlinkSync(join(path, file)); return 1; } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 0; throw e; }
}
export async function forgetBotNote(root: string, bot: string, id: string): Promise<number> {
  if (!validId(id)) throw new Error('Invalid note id');
  return forgetFile(dir(root, bot), `${id}.json`);
}
export async function forgetBotConnection(root: string, bot: string, connection: string): Promise<number> {
  if (!validId(connection)) throw new Error('Invalid connection');
  const path = dir(root, bot), read = readNotes(path);
  let count = 0;
  for (const note of read.notes) if (note.source === `connection:${connection}`) count += await forgetBotNote(root, bot, note.id);
  // A broken note may hold what came from this connection, and no turn can use it: it goes too.
  for (const file of read.unreadable) count += forgetFile(path, file);
  return count;
}
export async function forgetBotMemory(root: string, bot: string): Promise<number> {
  const path = dir(root, bot);
  let count = 0;
  for (const file of noteFiles(path)) count += forgetFile(path, file);
  return count;
}

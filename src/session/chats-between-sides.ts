// WIN-WSL-CHATS-GO-BOTH-WAYS — the chats of Elanous on Windows and of Elanous in Ubuntu on the same PC, when the person moves from one to the other.
//
// It runs in Ubuntu in both directions: Ubuntu reads and writes the folder of Windows, so nothing is packed and no chat is too long. Elanous is
// stopped on both sides meanwhile. Each chat goes alone: one that cannot be moved is named at the end and stops nothing. The side it comes from is
// only read. A small record says what both sides held after the last move; without it only what the chats themselves show is used.
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync, writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { chatMark, releaseAttachments } from '../boot/attachment-keep.js';
import { putFile } from '../storage/sync-file.js';
import { lookChatList } from './chat-list-file.js';
import { listArrivedChats, sessionFile, type SessionMeta } from './index.js';
import { withSessionLock } from './session-lock.js';
import { systemChat } from './whose-chat.js';

export type Side = 'windows' | 'ubuntu';
/** One side: its folder of Elanous. The chats and the files given to them lie in it. */
export interface SidePlace { readonly side: Side; readonly dir: string }
export type NotMoved = 'full' | 'gone' | 'unreadable';
/** What the person is told. Only chats the person knows are counted; the ones deleted on the other side are not. */
export interface ChatsMoved { readonly from: Side; readonly all: number; readonly moved: number; readonly both: number; readonly failed: readonly { title: string; why: NotMoved }[] }

const chatsOf = (place: SidePlace): string => join(place.dir, 'sessions');
const shelfOf = (place: SidePlace): string => join(place.dir, 'attachments');
const HALF = '.arriving';
const RECORD = 'chats-both-sides.json';
const TOGETHER = 50; // not-policy: the list is written once for so many chats, and a cut loses no more of it
const PIECE = 1024 * 1024; // not-policy: how much of a file is in memory at a time

interface Held { id: string; sha: string; /** size and time of the file, so that an untouched chat is not read again */ stamp: string; title: string }
type Pair = Record<Side, Held>;

const code = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;
const whyNot = (error: unknown): NotMoved => code(error) === 'ENOSPC' || code(error) === 'EDQUOT' ? 'full' : code(error) === 'ENOENT' ? 'gone' : 'unreadable';
const stampOf = (file: string): string => { const { size, mtimeMs } = statSync(file); return `${size}:${mtimeMs}`; };

/** The fingerprint of a file, and of its first `first` bytes. */
function print(file: string, first = -1): { sha: string; size: number; firstSha: string | null } {
  const fd = openSync(file, 'r');
  try {
    const whole = createHash('sha256'), piece = Buffer.allocUnsafe(PIECE);
    let size = 0, firstSha = first === 0 ? whole.copy().digest('hex') : null;
    for (let got; (got = readSync(fd, piece, 0, PIECE, size)) > 0; size += got) {
      if (first > size && first <= size + got) firstSha = whole.copy().update(piece.subarray(0, first - size)).digest('hex');
      whole.update(piece.subarray(0, got));
    }
    return { sha: whole.digest('hex'), size, firstSha };
  } finally { closeSync(fd); }
}

/** Written beside its place, compared, then put there. What was half written goes. */
function copyWhole(from: string, half: string, to: string): string {
  try {
    const source = openSync(from, 'r');
    const sum = createHash('sha256');
    try {
      const target = openSync(half, 'w', 0o600);
      try {
        const piece = Buffer.allocUnsafe(PIECE);
        for (let at = 0, got; (got = readSync(source, piece, 0, PIECE, at)) > 0; at += got) {
          sum.update(piece.subarray(0, got));
          for (let put = 0; put < got;) put += writeSync(target, piece, put, got - put);
        }
        fsyncSync(target);
      } finally { closeSync(target); }
    } finally { closeSync(source); }
    const sha = sum.digest('hex');
    if (print(half).sha !== sha) throw new Error('not the same bytes');
    renameSync(half, to);
    return sha;
  } catch (error) { rmSync(half, { force: true }); throw error; }
}

function readPairs(from: SidePlace, to: SidePlace): { key: string; pairs: Pair[] } {
  const look = (place: SidePlace): { key?: unknown; pairs?: unknown } => {
    try { return JSON.parse(readFileSync(join(place.dir, RECORD), 'utf8')) as { key?: unknown }; } catch { return {}; }
  };
  const [ubuntu, windows] = from.side === 'ubuntu' ? [look(from), look(to)] : [look(to), look(from)];
  // A side that was set up anew knows nothing of the last move: then nothing counts as deleted there.
  if (typeof ubuntu.key !== 'string' || ubuntu.key !== windows.key || !Array.isArray(ubuntu.pairs)) return { key: randomUUID(), pairs: [] };
  const held = (one: unknown): boolean => !!one && ['id', 'sha', 'stamp', 'title'].every(key => typeof (one as Record<string, unknown>)[key] === 'string');
  return { key: ubuntu.key, pairs: (ubuntu.pairs as Pair[]).filter(pair => pair && held(pair.windows) && held(pair.ubuntu)) };
}

function writePairs(from: SidePlace, to: SidePlace, key: string, pairs: readonly Pair[]): void {
  for (const place of [from, to]) putFile(join(place.dir, RECORD), JSON.stringify(place.side === 'ubuntu' ? { key, pairs } : { key }) + '\n', { mode: 0o600 });
}

/** The same number each time for the same chat, so that a move cut in the middle does not make a second copy. */
function otherId(side: Side, id: string, turn: number): string {
  const hex = createHash('sha256').update(`${side}:${id}:${turn}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const safeId = (id: string): boolean => !!id && !id.startsWith('.') && !/[\\/\0<>:"|?*]/u.test(id);

const projectsOf = (place: SidePlace): Set<string> => {
  try { return new Set(readdirSync(join(place.dir, 'projects')).filter(name => name.endsWith('.yaml')).map(name => name.slice(0, -'.yaml'.length))); } catch { return new Set(); }
};

/** A chat as it stands in the list of the other side: the way in from a channel stays where the channel is. */
function arrivedMeta(meta: SessionMeta, id: string, title: string): SessionMeta {
  const { bindings, ...rest } = meta;
  const next: SessionMeta = { ...rest, id, title };
  if (id !== meta.id) {
    for (const key of ['tgChatId', 'tgThreadId', 'tgBotId', 'tgSessionKey', 'personaId'] as const) delete next[key];
    return next;
  }
  const ways = { ...(bindings?.telegram ? { telegram: bindings.telegram } : {}), ...(bindings?.discord ? { discord: bindings.discord } : {}) };
  return Object.keys(ways).length ? { ...next, bindings: ways } : next;
}

const dropHalves = (dir: string): void => {
  try { for (const name of readdirSync(dir)) if (name.endsWith(HALF)) rmSync(join(dir, name), { force: true }); } catch { /* not there yet */ }
};

export function moveChats(from: SidePlace, to: SidePlace, origin: (title: string) => string): ChatsMoved {
  const source = chatsOf(from), target = chatsOf(to), shelf = shelfOf(to);
  const arriving = lookChatList(source), local = lookChatList(target);
  mkdirSync(target, { recursive: true });
  dropHalves(target);
  dropHalves(join(shelf, '.refs'));
  const record = readPairs(from, to);
  const pairs = new Map(record.pairs.map(pair => [pair[from.side].id, pair]));
  const taken = new Map(record.pairs.map(pair => [pair[to.side].id, pair[from.side].id]));
  // A row made from the file alone knows neither name nor owner: the arriving one does.
  const known = new Set(arriving.rows.filter(meta => !meta.ownerUnknown).map(meta => meta.id)), listed = new Set(local.rows.map(meta => meta.id));
  const here = new Map(local.rows.filter(meta => !meta.ownerUnknown || !known.has(meta.id)).map(meta => [meta.id, meta]));
  const failed: { title: string; why: NotMoved }[] = [];
  const list: SessionMeta[] = [];
  const projects = projectsOf(to); // a chat of a project the other side does not have is shown without one, not hidden
  let all = 0, moved = 0, both = 0;
  const not = (meta: SessionMeta, error: unknown): void => { if (!systemChat(meta)) { all++; failed.push({ title: meta.title, why: whyNot(error) }); } };

  interface Step { meta: SessionMeta; id: string; title: string; sha: string; /** of the file there, when it stays as it is */ theirs: string; copy: boolean; split: boolean }
  const steps: Step[] = [];
  for (const meta of arriving.rows) {
    const file = sessionFile(meta.id, source);
    try {
      if (!safeId(meta.id)) throw new Error('a name the other side cannot hold');
      if (!existsSync(file)) { if (meta.messageCount > 0) not(meta, { code: 'ENOENT' }); continue; }
      const stamp = stampOf(file);
      let pair = pairs.get(meta.id);
      let id = pair?.[to.side].id ?? meta.id, split = false;
      const there = (one: string): boolean => existsSync(sessionFile(one, target));
      const was = pair?.[from.side], held = pair?.[to.side];
      const own = (): string => was?.stamp === stamp ? was.sha : print(file).sha;
      if (pair && !there(id)) {
        // Deleted there by the person: it stays away, until it goes on here. Then its new words are a chat like any other.
        // A list that could not be read says nothing about a deletion, nor does a row without its file.
        if (local.complete && !listed.has(id) && own() === was!.sha) continue;
        pair = undefined;
      }
      if (stamp.startsWith('0:') && !there(id)) continue; // a chat without a word
      let copy = false, sha = '', theirs = '', decided = false;
      if (pair && held) {
        const now = stampOf(sessionFile(id, target));
        theirs = now === held.stamp ? held.sha : print(sessionFile(id, target)).sha;
        sha = own();
        decided = sha === theirs || sha === was!.sha; // nothing new comes
      }
      for (let turn = 0; !decided; turn++) {
        if (turn > 0) { id = otherId(from.side, meta.id, turn); split = true; }
        const owner = taken.get(id);
        if (owner !== undefined && owner !== meta.id) continue; // another chat of this side has that number there
        if (!there(id)) { sha ||= own(); copy = true; break; }
        const other = sessionFile(id, target), size = statSync(other).size, mine = print(file, size), yours = print(other, mine.size);
        sha = mine.sha;
        theirs = yours.sha;
        if (sha === theirs || yours.firstSha === sha) break; // the same, or it went on there
        if (mine.firstSha === theirs) { copy = true; break; } // it went on here
        // Neither holds the other, also when one was shortened (a summary took the place of its words): both stay.
      }
      const now = here.get(id);
      const renamed = !!was && !!now && meta.title !== was.title && now.title === held!.title;
      const title = now && !renamed ? now.title : split ? origin(meta.title) : held && meta.title === was!.title ? held.title : meta.title;
      steps.push({ meta, id, title, sha, theirs, copy, split });
      if (pair && pair[to.side].id !== id) taken.delete(pair[to.side].id);
      taken.set(id, meta.id);
    } catch (error) { not(meta, error); }
  }

  const withoutFile = giveAttachments(from, to, steps.filter(step => step.copy).map(step => [step.meta.id, step.id]));
  const enlist = (): void => { if (list.length) listArrivedChats(list.splice(0), target); };
  for (const { meta, id, title, sha, theirs, copy, split } of steps) {
    const file = sessionFile(meta.id, source), place = sessionFile(id, target), fresh = !existsSync(place);
    try {
      if (withoutFile.has(meta.id)) throw withoutFile.get(meta.id);
      if (copy) withSessionLock(id, target, () => { if (copyWhole(file, place + HALF, place) !== sha) throw new Error('it changed meanwhile'); });
      const now = here.get(id);
      const projectId = projects.has(meta.projectId ?? '') ? meta.projectId : now?.projectId;
      if (copy || !now) list.push(arrivedMeta({ ...meta, projectId }, id, title));
      else if (now.title !== title) list.push({ ...now, title });
      pairs.set(meta.id, {
        [from.side]: { id: meta.id, sha, stamp: stampOf(file), title: meta.title }, [to.side]: { id, sha: copy ? sha : theirs, stamp: stampOf(place), title },
      } as Pair);
      if (list.length >= TOGETHER) enlist();
      if (!systemChat(meta)) { all++; moved++; if (split) both++; }
    } catch (error) {
      not(meta, error);
      if (copy && fresh) releaseAttachments(shelf, [`chat:${id}`]);
    }
  }
  // The files first, then the list, then the record. Cut in between, the next move finds the same chats there and only lists them.
  enlist();
  const left = [...pairs.values()].filter(pair => existsSync(sessionFile(pair.windows.id, chatsOf(from.side === 'windows' ? from : to)))
    || existsSync(sessionFile(pair.ubuntu.id, chatsOf(from.side === 'ubuntu' ? from : to))));
  writePairs(from, to, record.key, left);
  return { from: from.side, all, moved, both, failed };
}

/** The files given to the chats that come along, each with the mark of its chats in the order in which they got it. Answers with the chats whose file could not be copied. */
function giveAttachments(from: SidePlace, to: SidePlace, chats: readonly (readonly [string, string])[]): Map<string, unknown> {
  const source = shelfOf(from), target = shelfOf(to), failed = new Map<string, unknown>();
  let ids: string[];
  try { ids = readdirSync(join(source, '.refs')); } catch { return failed; } // none was ever given
  for (const id of ids) {
    if (!/^att-[0-9a-z]+-[0-9a-z]{4}$/u.test(id)) continue;
    const marks = join(source, '.refs', id);
    const born = (chat: string): number => { const stat = lstatSync(join(marks, chatMark(chat))); return stat.birthtimeMs || stat.mtimeMs; };
    const owners = chats.filter(([chat]) => existsSync(join(marks, chatMark(chat)))).sort(([a], [b]) => born(a) - born(b));
    if (!owners.length) continue;
    const put: string[] = [], refs = join(target, '.refs', id);
    try {
      for (const parts of [[id], ['terminal', id]]) {
        const folder = join(source, ...parts);
        if (!existsSync(folder)) continue;
        for (const name of readdirSync(folder)) {
          const file = join(folder, name), place = join(target, ...parts, name);
          if (!lstatSync(file).isFile() || existsSync(place)) continue;
          mkdirSync(dirname(place), { recursive: true, mode: 0o700 });
          mkdirSync(join(target, '.refs'), { recursive: true, mode: 0o700 });
          copyWhole(file, join(target, '.refs', id + HALF), place);
          put.push(place);
        }
      }
      mkdirSync(refs, { recursive: true, mode: 0o700 });
      for (const [, chat] of owners) if (!existsSync(join(refs, chatMark(chat)))) writeFileSync(join(refs, chatMark(chat)), '', { mode: 0o600 });
    } catch (error) {
      for (const [chat] of owners) failed.set(chat, error);
      for (const place of put) rmSync(place, { force: true }); // without a mark nothing would ever take it away
    }
  }
  return failed;
}

/**
 * DESIGN-CLOUD-SYNC — the documents of this computer and the member's own file space hold the same work.
 * A document is one file `design/boards/<folder>/<id>.json` (its undo steps stay here), every picture in it one file named by its content
 * under `design/pictures/`. What did not change is never sent. Nothing is deleted: a document taken away here is put away there.
 * The sign-in decides the space: a person's own (`/v1/members/files`), or, for an account of a company, the company's (`/v1/members/orgs/<org>/files`),
 * where the server gives each person a folder of their own.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import policy from '../../graphs/policies/design-sync.yaml';
import { debug } from '../debug/log.js';
import { designCloudChoice, type DesignCloudChoice } from './design-cloud-choice.js';
import type { DesignBoard } from './design-model.js';
import { createDesignStore } from './design-store.js';
import { canonical, mergeDocuments } from './design-sync-merge.js';

/** `not-there`: this server keeps no design files yet, or the member chose no address; everything stays on this computer.
 *  `ask`: the person was not asked yet; `off`: the person said no. */
export type DesignSyncState = 'ask' | 'off' | 'synced' | 'full' | 'waiting' | 'offline' | 'signed-out' | 'not-there' | 'busy';
export interface DesignSpaceUse { /** All files of the space, whatever they are. */ readonly usedBytes: number; readonly limitBytes: number; /** Of these, Design. */ readonly designBytes: number }
export interface DesignKeptBoth { readonly title: string; readonly copy: string; readonly at: string }
export interface DesignSyncAnswer {
  readonly state: DesignSyncState; readonly sent: number; readonly received: number; readonly kept: readonly DesignKeptBoth[];
  readonly use?: DesignSpaceUse; /** More room that is needed before everything is in the cloud. */ readonly needBytes?: number;
}
export type DesignSyncCall = (method: string, path: string, init?: { readonly headers?: Record<string, string>; readonly body?: Uint8Array<ArrayBuffer> }) => Promise<Response>;
export interface DesignSyncOptions {
  /** Project folders of this computer whose documents are kept in the cloud too. */
  readonly folders: readonly string[];
  /** Where a document goes whose folder this computer does not have: the folder the Design home shows. */
  readonly into: string;
  readonly stateDir: string;
  readonly call: DesignSyncCall;
  /** Between two computers of one person, no cloud: there is nothing to agree to. */
  readonly ownComputers?: true;
  readonly now?: () => Date;
}

interface Entry {
  /** Whose space holds it; another account never gets it. */
  readonly account: string;
  readonly path: string;
  /** The file in the cloud as this computer last saw it. */
  readonly sha: string;
  /** This document, and the file it lay in, at that moment. */
  readonly local: string;
  readonly file: string;
  /** Taken away on this computer. */
  readonly gone?: boolean;
}
interface State {
  docs: Record<string, Entry>;
  kept: DesignKeptBoth[];
  last?: { readonly at: string; readonly state: DesignSyncState; readonly use?: DesignSpaceUse; readonly needBytes?: number };
  /** Whose space the last look was about, when that server keeps designs. */
  account?: DesignCloudAccount;
  /** Cloud files this program could not read, by path: asked for again the next day, not at every look. */
  skip?: Record<string, string>;
}
export interface DesignCloudAccount { readonly id: string; readonly company: boolean; readonly limitBytes?: number }
interface CloudFile { readonly sha: string; readonly bytes: number }
interface Cut { readonly board: Record<string, unknown>; readonly pictures: ReadonlyMap<string, string>; readonly hash: string }

const BOARDS = 'boards/', PICTURES = 'pictures/', REF = 'elanous-picture:';
const PICTURE = /^data:image\/([a-z0-9.+-]{1,32});base64,([A-Za-z0-9+/]+={0,2})$/u, NAME = /^[0-9a-f]{64}\.[a-z0-9.-]{1,32}$/u, SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
/** Mirrors src/nexus/members/member-files-door.ts: `yes` only after the person said so. */
const AGREED = 'x-elanous-files-agreed';
const SMALL = 512; // not-policy: a picture shorter than its own name and hash is left where it is
const sha = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
const keyOf = (root: string, id: string): string => `${root}\n${id}`;
const rootOf = (key: string): string => key.slice(0, key.lastIndexOf('\n'));
const idOf = (key: string): string => key.slice(key.lastIndexOf('\n') + 1);
const boardsDir = (root: string): string => join(root, '.elanous', 'design', 'boards');
const fileOf = (root: string, id: string): string => join(boardsDir(root), `${id}.json`);
const stamp = (path: string): string | null => {
  try { const seen = statSync(path); return seen.isFile() ? `${seen.mtimeMs}:${seen.size}` : null; } catch { return null; }
};
const home = (stateDir: string): string => join(stateDir, 'design-sync');

/** The folder part of the cloud path: the same project on two computers has the same one. */
export function folderKey(root: string): string {
  const name = basename(resolve(root)).normalize('NFC');
  const plain = name.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 48);
  if (plain && plain.length === name.length) return plain;
  const mark = sha(name).slice(0, 8);
  return plain ? `${plain}-${mark}` : mark;
}

function walk(value: unknown, change: (text: string) => string): unknown {
  if (typeof value === 'string') return change(value);
  if (Array.isArray(value)) return value.map(item => walk(item, change));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, walk(item, change)]));
  return value;
}

/** The document with a name in the place of each picture. */
function cut(board: DesignBoard): Cut {
  const pictures = new Map<string, string>();
  const out = walk(board, text => {
    if (text.length < SMALL) return text;
    const [, kind, data] = PICTURE.exec(text) ?? [];
    if (!kind || !data) return text;
    const bytes = Buffer.from(data, 'base64');
    if (bytes.toString('base64') !== data) return text;
    const name = `${sha(bytes)}.${kind.replace('+', '-')}`;
    pictures.set(name, text);
    return REF + name;
  }) as Record<string, unknown>;
  return { board: out, pictures, hash: sha(canonical(out)) };
}

function namesIn(board: unknown): string[] {
  const names = new Set<string>();
  walk(board, text => {
    const name = text.startsWith(REF) ? text.slice(REF.length) : '';
    if (NAME.test(name)) names.add(name);
    return text;
  });
  return [...names];
}

function readState(stateDir: string): State {
  try {
    const read = JSON.parse(readFileSync(join(home(stateDir), 'state.json'), 'utf8')) as Partial<State>;
    return { ...read, docs: read.docs ?? {}, kept: read.kept ?? [] };
  } catch (error) {
    // An unreadable note reads as «never synced»: where the two differ, both versions are kept.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') debug.log('design.sync', 'state-unreadable', {}, { level: 'error' });
    return { docs: {}, kept: [] };
  }
}

function writeFile(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const next = `${path}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(next, text, { mode: 0o600 });
  renameSync(next, path);
}

export type DesignCloudSign = 'here' | 'cloud' | 'waiting';
export interface DesignCloudView {
  readonly signOf: (id: string) => DesignCloudSign;
  readonly state: DesignSyncState | null;
  readonly use?: DesignSpaceUse;
  readonly needBytes?: number;
  readonly kept: readonly DesignKeptBoth[];
  /** Whose cloud it is and what the person said about it; missing without a sign-in and on a server that keeps no designs. */
  readonly account?: DesignCloudAccount & { readonly choice: DesignCloudChoice };
}

/** What the Design home shows of each document, from what the last look wrote down. It asks nobody. */
export function designCloudView(stateDir: string, root: string, now: Date = new Date()): DesignCloudView {
  const state = readState(stateDir), last = state.last, folder = resolve(root);
  const account = state.account && { ...state.account, choice: designCloudChoice(stateDir, state.account.id) }, off = account && account.choice !== 'on';
  const going = !off && (last?.state === 'synced' || last?.state === 'waiting' || last?.state === 'offline');
  return {
    signOf(id) {
      const entry = state.docs[keyOf(folder, id)];
      if (!entry || entry.gone) return going ? 'waiting' : 'here';
      return entry.file === stamp(fileOf(folder, id)) ? 'cloud' : off ? 'here' : 'waiting';
    },
    ...(account ? { account } : {}),
    state: last?.state ?? null,
    ...(last?.use ? { use: last.use } : {}),
    ...(last?.state === 'full' && last.needBytes ? { needBytes: last.needBytes } : {}),
    kept: state.kept.filter(row => now.getTime() - Date.parse(row.at) < policy.kept_notice_ms),
  };
}

/** Folders whose documents this computer already keeps in the cloud. */
export const syncedDesignFolders = (stateDir: string): string[] => [...new Set(Object.keys(readState(stateDir).docs).map(rootOf))];

// ── the space ──

class Stop extends Error { constructor(readonly state: DesignSyncState) { super(state); } }
interface SpaceList { readonly files: Map<string, CloudFile>; readonly usedBytes: number; readonly limitBytes: number; readonly maxFileBytes: number }
interface Space {
  readonly account: string;
  list(): Promise<SpaceList>;
  get(path: string): Promise<Uint8Array | null>;
  /** null: another file is there now. */
  put(path: string, body: Uint8Array<ArrayBuffer>, seen: string | null): Promise<CloudFile | 'full' | null>;
}

async function json(answer: Response): Promise<Record<string, unknown>> {
  const value: unknown = await answer.json().catch(() => null);
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

async function openSpace(call: DesignSyncCall, choiceOf: (account: string) => DesignCloudChoice, about: (account: DesignCloudAccount | undefined) => void): Promise<Space> {
  const who = await call('GET', '/v1/members/org-code');
  if (who.status === 401) { about(undefined); throw new Stop('signed-out'); }
  if (!who.ok) throw new Stop('waiting');
  const account = await json(who), memberId = account.memberId;
  const orgs = Array.isArray(account.memberships) ? account.memberships as Record<string, unknown>[] : [];
  if (typeof memberId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/u.test(memberId)) throw new Stop('waiting');
  const org = orgs.find(row => row.companyLogin === true)?.orgId, company = typeof org === 'string';
  const base = company ? `/v1/members/orgs/${encodeURIComponent(org)}/files` : '/v1/members/files', prefix = 'design/';
  const at = (path: string) => `${base}/${(prefix + path).split('/').map(encodeURIComponent).join('/')}`;
  const id = company ? `${memberId}@${org}` : memberId, choice = choiceOf(id);
  /** Asked before every request: a switch turned off ends a look that is under way. */
  const ask: DesignSyncCall = async (method, path, init) => {
    if (choiceOf(id) !== choice) throw new Stop(choiceOf(id) === 'on' ? 'waiting' : 'off');
    return await call(method, path, { ...init, headers: { ...init?.headers, [AGREED]: choice === 'on' ? 'yes' : 'not-yet' } });
  };
  return {
    account: id,
    async list() {
      const answer = await ask('GET', `${base}?prefix=${encodeURIComponent(prefix)}`);
      // The sign-in was good a moment ago, so a «no» here is a server from before these files, a space that is not open, or no address yet.
      if ([401, 403, 404, 405, 409, 503].includes(answer.status)) {
        const no = await json(answer);
        if (no.error !== 'not-agreed') { about(undefined); throw new Stop('not-there'); }
        about({ id, company, ...(Number(no.limitBytes) > 0 ? { limitBytes: Number(no.limitBytes) } : {}) });
        throw new Stop('ask');
      }
      if (!answer.ok) throw new Stop('waiting');
      const body = await json(answer);
      const usedBytes = Number(body.usedBytes), limitBytes = Number(body.limitBytes), maxFileBytes = Number(body.maxFileBytes);
      if (!Array.isArray(body.files) || ![usedBytes, limitBytes, maxFileBytes].every(Number.isFinite)) { about(undefined); throw new Stop('not-there'); }
      about({ id, company, limitBytes });
      if (choice !== 'on') throw new Stop(choice);
      const rows = body.files as Record<string, unknown>[];
      const files = new Map(rows.map(row => [String(row.path).slice(prefix.length), { sha: String(row.sha256), bytes: Number(row.bytes) }]));
      return { files, usedBytes, limitBytes, maxFileBytes };
    },
    async get(path) {
      const answer = await ask('GET', at(path));
      if (answer.status === 404) return null;
      if (!answer.ok) throw new Stop('waiting');
      return new Uint8Array(await answer.arrayBuffer());
    },
    async put(path, body, seen) {
      const guard: Record<string, string> = seen ? { 'if-match': `"${seen}"` } : { 'if-none-match': '*' };
      const answer = await ask('PUT', at(path), { body, headers: { 'content-type': path.endsWith('.json') ? 'application/json' : 'application/octet-stream', ...guard } });
      if (answer.ok) return { sha: sha(body), bytes: body.byteLength };
      if (answer.status === 412) return null;
      if (answer.status === 413) return 'full';
      throw new Stop(answer.status === 401 ? 'signed-out' : 'waiting');
    },
  };
}

// ── one look ──

export async function syncDesign(options: DesignSyncOptions): Promise<DesignSyncAnswer> {
  const now = options.now ?? (() => new Date()), dir = home(options.stateDir), lock = join(dir, 'lock');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { if (Date.now() - statSync(lock).mtimeMs > policy.lock_stale_ms) rmSync(lock, { recursive: true, force: true }); } catch { /* nobody is at it */ }
  try { mkdirSync(lock); } catch { return { state: 'busy', sent: 0, received: 0, kept: [] }; }
  const ask: DesignSyncCall = async (method, path, init) => {
    try { utimesSync(lock, new Date(), new Date()); } catch { /* the lock was taken away: the hashes still guard every write */ }
    try { return await options.call(method, path, init); } catch { throw new Stop('offline'); }
  };
  const state = readState(options.stateDir), into = resolve(options.into), folders = [...new Set([into, ...options.folders.map(folder => resolve(folder))])];
  const count = { sent: 0, received: 0 }, kept: DesignKeptBoth[] = [], today = now().toISOString().slice(0, 10);
  let use: DesignSpaceUse | undefined, needBytes = 0, result: DesignSyncState = 'synced';
  const save = () => writeFile(join(dir, 'state.json'), `${JSON.stringify(state)}\n`);
  const baseFile = (key: string) => join(dir, 'base', `${sha(key)}.json`);
  const store = (root: string) => createDesignStore({ projectRoot: root });
  /** null: a broken file. It is never sent and never replaced. */
  const load = (root: string, id: string): Cut | null => { try { const board = store(root).loadBoard(id); return board && cut(board); } catch { return null; } };

  /** true: something is still to do, look again. */
  const look = async (space: Space): Promise<boolean> => {
    const cloud = await space.list();
    let used = cloud.usedBytes, again = false;
    needBytes = 0;
    const holderOf = (path: string) => Object.entries(state.docs).find(([, entry]) => entry.account === space.account && entry.path === path)?.[0];
    const skipMark = (path: string) => `${cloud.files.get(path)?.sha}:${today}`;
    const skip = (path: string) => { state.skip = { ...state.skip, [path]: skipMark(path) }; save(); };
    const bind = (key: string, path: string, cloudSha: string, held: Cut, file: string) => {
      writeFile(baseFile(key), canonical(held.board));
      state.docs[key] = { account: space.account, path, sha: cloudSha, local: held.hash, file };
      save();
    };
    /** The document of the cloud, its pictures still names. */
    const fetchDoc = async (path: string): Promise<{ board: Record<string, unknown>; sha: string } | null> => {
      if (state.skip?.[path] === skipMark(path)) return null;
      const bytes = await space.get(path);
      if (!bytes) return null;
      let read: { v?: unknown; board?: unknown } | null;
      try { read = JSON.parse(new TextDecoder().decode(bytes)) as { v?: unknown; board?: unknown } | null; } catch { read = null; /* not a document */ }
      if (read?.v === 1 && read.board && typeof read.board === 'object') return { board: read.board as Record<string, unknown>, sha: sha(bytes) };
      skip(path); // of a newer program
      return null;
    };
    const fill = async (board: Record<string, unknown>, have: ReadonlyMap<string, string>): Promise<DesignBoard | null> => {
      const pictures = new Map<string, string>();
      for (const name of namesIn(board)) {
        const here = have.get(name), bytes = here ? null : await space.get(PICTURES + name);
        if (!here && (!bytes || sha(bytes) !== name.slice(0, 64))) return null;
        pictures.set(name, here ?? `data:image/${name.slice(65).replace(/^svg-xml$/u, 'svg+xml')};base64,${Buffer.from(bytes!).toString('base64')}`);
      }
      return walk(board, text => text.startsWith(REF) ? pictures.get(text.slice(REF.length)) ?? text : text) as unknown as DesignBoard;
    };
    /** Writes only while the file is still the one we looked at. */
    const keep = (root: string, id: string, board: DesignBoard, seen: string | null): { held: Cut; file: string } | null => {
      if (stamp(fileOf(root, id)) !== seen) { again = true; return null; }
      try { store(root).saveBoard({ ...board, id }); }
      catch { debug.log('design.sync', 'not-understood', { id }); return null; }
      const held = load(root, id), file = stamp(fileOf(root, id));
      return held && file ? { held, file } : null;
    };
    /** `full`: it stays here, and nothing of it was sent. */
    const send = async (path: string, held: Cut, folder: string, seen: CloudFile | null): Promise<CloudFile | 'full' | null> => {
      const body = new TextEncoder().encode(JSON.stringify({ v: 1, folder, board: held.board }));
      const missing = [...held.pictures].filter(([name]) => !cloud.files.has(PICTURES + name))
        .map(([name, text]) => ({ name, bytes: new Uint8Array(Buffer.from(text.slice(text.indexOf(',') + 1), 'base64')) }));
      const more = body.byteLength - (seen?.bytes ?? 0) + missing.reduce((sum, { bytes }) => sum + bytes.byteLength, 0);
      if (used + more > cloud.limitBytes || [body, ...missing.map(({ bytes }) => bytes)].some(bytes => bytes.byteLength > cloud.maxFileBytes)) { needBytes += Math.max(more, 1); return 'full'; }
      for (const { name, bytes } of missing) {
        const put = await space.put(PICTURES + name, bytes, null); // null: it is there already, and its name says its content
        if (put === 'full') { needBytes += more; return 'full'; }
        cloud.files.set(PICTURES + name, { sha: name.slice(0, 64), bytes: bytes.byteLength });
        if (put) { used += bytes.byteLength; count.sent++; }
      }
      const put = await space.put(path, body, seen?.sha ?? null);
      if (put === 'full') needBytes += more;
      else if (put) { used += put.bytes - (seen?.bytes ?? 0); cloud.files.set(path, put); count.sent++; }
      else again = true;
      return put;
    };
    /** Theirs takes the place, my version becomes a document of its own; that one goes to the cloud at the next look. */
    const keepBoth = async (root: string, id: string, held: Cut, theirs: { board: Record<string, unknown>; sha: string }, path: string, seen: string): Promise<void> => {
      const full = await fill(theirs.board, held.pictures), own = await fill(held.board, held.pictures);
      if (!full || !own || stamp(fileOf(root, id)) !== seen) { again = true; return; }
      const titles = new Set(store(root).listBoards().map(row => row.title)), copyId = `board-${randomUUID().slice(0, 8)}`;
      const numbered = (n: number) => own.title + ' (' + n + ')';
      let n = 2;
      while (titles.has(numbered(n))) n++;
      const copy = numbered(n);
      if (!keep(root, copyId, { ...own, title: copy }, null)) return;
      const done = keep(root, id, full, seen);
      if (!done) { // mine is still in its own place: the copy we just made is not needed
        rmSync(fileOf(root, copyId), { force: true });
        if (!again) skip(path);
        return;
      }
      kept.push({ title: full.title, copy, at: now().toISOString() });
      state.kept = [...state.kept.filter(row => now().getTime() - Date.parse(row.at) < policy.kept_notice_ms), kept.at(-1)!];
      bind(keyOf(root, id), path, theirs.sha, done.held, done.file);
      count.received++;
      again = true;
    };

    // 1. Documents of this computer.
    for (const root of folders) {
      if (!existsSync(boardsDir(root))) continue;
      const ids = readdirSync(boardsDir(root)).filter(name => name.endsWith('.json')).map(name => name.slice(0, -5)).filter(id => SAFE_ID.test(id)).sort();
      for (const id of ids) {
        const key = keyOf(root, id), file = stamp(fileOf(root, id)), entry = state.docs[key];
        if (!file || (entry && entry.account !== space.account)) continue;
        if (!entry || entry.gone) {
          const held = load(root, id);
          if (!held) continue;
          const own = entry?.path ?? `${BOARDS}${folderKey(root)}/${id}.json`;
          // A copied folder has the same ids: the second one gets a path of its own.
          const path = !entry && holderOf(own) ? `${BOARDS}${folderKey(root)}/${id.slice(0, 80)}-${sha(root).slice(0, 8)}.json` : own, there = cloud.files.get(path) ?? null;
          if (!there || (entry && there.sha === entry.sha)) {
            const put = await send(path, held, basename(root), there);
            if (put && put !== 'full') bind(key, path, put.sha, held, file);
            continue;
          }
          const theirs = await fetchDoc(path);
          if (!theirs) continue;
          if (sha(canonical(theirs.board)) === held.hash) bind(key, path, theirs.sha, held, file);
          else await keepBoth(root, id, held, theirs, path, file);
          continue;
        }
        const there = cloud.files.get(entry.path) ?? null, touched = entry.file !== file, moved = !!there && there.sha !== entry.sha;
        if (!touched && !moved && there) continue;
        const held = load(root, id);
        if (!held) continue;
        const changed = held.hash !== entry.local;
        if (!there || (changed && !moved)) {
          const put = await send(entry.path, held, basename(root), there);
          if (put && put !== 'full') bind(key, entry.path, put.sha, held, file);
          continue;
        }
        if (!moved) { state.docs[key] = { ...entry, file }; save(); continue; } // written again with the same content
        const theirs = await fetchDoc(entry.path);
        if (!theirs) continue;
        if (!changed) {
          const board = await fill(theirs.board, held.pictures), done = board && keep(root, id, board, file);
          if (done) { bind(key, entry.path, theirs.sha, done.held, done.file); count.received++; }
          else if (!board) again = true;
          else if (!again) skip(entry.path);
          continue;
        }
        let base: unknown;
        try { base = JSON.parse(readFileSync(baseFile(key), 'utf8')); } catch { /* unknown: every difference is then a clash */ }
        const { merged, clashes } = mergeDocuments(base, held.board, theirs.board);
        const board = clashes.length ? null : await fill(merged as Record<string, unknown>, held.pictures);
        if (!clashes.length && !board) { again = true; continue; }
        const done = board && keep(root, id, board, file);
        if (done) {
          // The base is what the cloud has: what only this computer has goes out at the next look, over exactly that file.
          const cloudText = canonical(theirs.board);
          writeFile(baseFile(key), cloudText);
          state.docs[key] = { ...entry, sha: theirs.sha, local: sha(cloudText), file: '' };
          save();
          count.received++;
          again = true;
        } else if (stamp(fileOf(root, id)) === file) await keepBoth(root, id, held, theirs, entry.path, file); // or the two do not fit together
      }
    }

    // 2. A document taken away here is put away there. A folder that is not there at all says nothing about its documents.
    for (const [key, entry] of Object.entries(state.docs)) {
      const root = rootOf(key), id = idOf(key), there = cloud.files.get(entry.path);
      if (entry.account !== space.account || !there || !folders.includes(root) || !existsSync(boardsDir(root)) || stamp(fileOf(root, id))) continue;
      if (entry.gone && there.sha === entry.sha) continue;
      const theirs = await fetchDoc(entry.path);
      if (!theirs) continue;
      if (there.sha !== entry.sha && !(entry.gone && theirs.board.archivedAt)) { // somebody went on working on it, or took it back
        const board = await fill(theirs.board, new Map()), done = board && keep(root, id, board, null);
        if (done) { bind(key, entry.path, theirs.sha, done.held, done.file); count.received++; }
        continue;
      }
      const at = now().toISOString(), away = Boolean(theirs.board.archivedAt);
      const put = away ? there : await send(entry.path, { board: { ...theirs.board, archivedAt: at, updatedAt: at }, pictures: new Map(), hash: '' }, basename(root), there);
      if (put && put !== 'full') { state.docs[key] = { ...entry, sha: put.sha, gone: true }; save(); }
    }

    // 3. Documents this computer has not seen yet.
    for (const path of [...cloud.files.keys()]) {
      const [, folder] = /^boards\/([^/]+)\/[^/]+\.json$/u.exec(path) ?? [];
      if (!folder || holderOf(path)) continue;
      const theirs = await fetchDoc(path), board = theirs && await fill(theirs.board, new Map());
      if (!theirs || !board) continue;
      if (!SAFE_ID.test(board.id)) { skip(path); continue; }
      const root = folders.find(candidate => folderKey(candidate) === folder) ?? into;
      const id = stamp(fileOf(root, board.id)) || state.docs[keyOf(root, board.id)] ? `board-${randomUUID().slice(0, 8)}` : board.id;
      const done = keep(root, id, board, null);
      if (done) { bind(keyOf(root, id), path, theirs.sha, done.held, done.file); count.received++; }
      else if (!stamp(fileOf(root, id))) skip(path);
    }
    use = { usedBytes: used, limitBytes: cloud.limitBytes, designBytes: [...cloud.files.values()].reduce((sum, row) => sum + row.bytes, 0) };
    if (needBytes) needBytes = Math.max(1, used + needBytes - cloud.limitBytes);
    return again;
  };

  try {
    const space = await openSpace(ask, account => options.ownComputers ? 'on' : designCloudChoice(options.stateDir, account), account => { if (account) state.account = account; else delete state.account; });
    let again = true;
    for (let tries = 0; again && tries < policy.tries; tries++) again = await look(space);
    result = needBytes ? 'full' : again ? 'waiting' : 'synced';
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    result = error.state;
  } finally {
    const seen = use ?? state.last?.use;
    state.last = { at: now().toISOString(), state: result, ...(seen ? { use: seen } : {}), ...(needBytes ? { needBytes } : {}) };
    try { save(); } finally { rmSync(lock, { recursive: true, force: true }); }
  }
  debug.log('design.sync', 'looked', { state: result, ...count, kept: kept.length, ...(needBytes ? { needBytes } : {}) });
  // The durable board-event door carries only counts; document contents and machine paths never enter observations.
  try {
    const { recordDesignEvent } = await import('./design-events.js');
    recordDesignEvent({ operationId: `sync:${options.stateDir}:${result}:${state.last?.at ?? ''}`, action: 'docs.synced', outcome: result === 'synced' ? 'success' : 'refused', sent: count.sent, received: count.received, keptBoth: kept.length, reason: result === 'synced' ? undefined : result });
  } catch { /* syncing remains successful if observation storage is unavailable */ }
  return { state: result, ...count, kept, ...(use ? { use } : {}), ...(result === 'full' ? { needBytes } : {}) };
}

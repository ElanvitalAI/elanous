// RUNNER-SPLIT-STATE-STORE (0.4.12 P1 · G5 mechanical split from src/graph-runner/runner.ts):
// Atomic graph run state persistence, per-ledger symlink write lock, ownership-checked persistence,
// liveness check, and run directory enumeration extracted with zero behavior change.
import { createHash, randomUUID } from 'node:crypto';
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  opendirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { psProcessStartMs, START_TOLERANCE_MS } from '../../harness/harness-stop.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { isPidAlive } from '../../process/pid-liveness.js';
import type { GraphRunState } from '../runner-types.js';
import { lastJsonObject } from '../runner-primitives.js';

export type GraphRunAlive = boolean | 'unknown';

export function safeSegment(value: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) {
    throw new Error(`invalid graph run identifier: ${value}`);
  }
  return value;
}

export function graphRunPath(graphId: string, runId: string, root: string): string {
  return join(root, 'graph-runs', safeSegment(graphId), `${safeSegment(runId)}.json`);
}

export function persistGraphRun(state: GraphRunState): void {
  mkdirSync(dirname(state.statePath), { recursive: true });
  const temporary = `${state.statePath}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(state, null, 2) + '\n');
  renameSync(temporary, state.statePath);
}

/** What this computer lets the lock use. Windows refuses a plain directory link to a person without the right to make one
 *  (EPERM), a junction needs no right; and it has no `ps`, so only a missing process there means the owner is gone. */
export interface RunLockHost { platform: string; symlink: (target: string, path: string, type: 'dir' | 'junction') => void }
const liveLockHost: RunLockHost = { platform: process.platform, symlink: symlinkSync };

function lockOwnerGone(owner: { pid: number; started: number }, host: RunLockHost): boolean {
  if (host.platform === 'win32') return !isPidAlive(owner.pid);
  const start = psProcessStartMs(owner.pid);
  return start === null || Math.abs(start - owner.started) > START_TOLERANCE_MS;
}

/** A synchronous, per-ledger critical section shared by runner writes and stop/destroy. */
export function withRunWriteLock<T>(file: string, work: () => T, host: RunLockHost = liveLockHost): T {
  mkdirSync(dirname(file), { recursive: true });
  const lock = `${file}.write.lock`;
  const staged = `${lock}.${randomUUID()}.staged`;
  mkdirSync(staged);
  const until = Date.now() + 5_000;
  let acquired = false;
  try {
    writeFileSync(join(staged, 'owner.json'), JSON.stringify({ pid: process.pid, started: Date.now() - process.uptime() * 1_000 }), { flag: 'wx' });
    while (!acquired) {
      try {
        // Unlike mkdir(lock) followed by a write, publication exposes an already complete owner.
        host.symlink(staged, lock, host.platform === 'win32' ? 'junction' : 'dir');
        acquired = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        let owner: { pid: number; started: number } | undefined;
        try { owner = JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8')); } catch { /* legacy unowned directory */ }
        let stale = owner !== undefined && Number.isSafeInteger(owner.pid) && Number.isFinite(owner.started) && lockOwnerGone(owner, host);
        if (!owner && !lstatSync(lock).isSymbolicLink()) {
          // Legacy mkdir-before-owner crash: do not evict a writer still publishing its owner.
          stale = Date.now() - statSync(lock).mtimeMs >= 5_000;
        }
        if (stale) {
          try {
            if (lstatSync(lock).isSymbolicLink()) {
              const target = readlinkSync(lock);
              if (!target.startsWith(`${lock}.`) || !target.endsWith('.staged')) throw new Error('invalid graph run write lock');
              unlinkSync(lock);
              rmSync(target, { recursive: true, force: true });
            } else {
              if (owner) unlinkSync(join(lock, 'owner.json'));
              rmdirSync(lock);
            }
          } catch (cause) {
            if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause;
          }
          continue;
        }
        if (Date.now() >= until) throw new Error(`graph run write lock is held: ${file}`);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
    return work();
  } finally {
    if (acquired && existsSync(lock) && lstatSync(lock).isSymbolicLink() && readlinkSync(lock) === staged) unlinkSync(lock);
    rmSync(staged, { recursive: true, force: true });
  }
}

export function persistOwnedRun(
  state: GraphRunState,
  expected: Partial<Pick<GraphRunState, 'pid' | 'pidStartedAt' | 'stoppedAt' | 'pausedAt' | 'cancelledAt'>>,
  allowRestart = false,
): void {
  withRunWriteLock(state.statePath, () => {
    let disk: GraphRunState;
    try { disk = JSON.parse(readFileSync(state.statePath, 'utf8')) as GraphRunState; }
    catch (cause) { throw new Error(`run was removed or unreadable: ${state.graphId}/${state.runId}`, { cause }); }
    if (disk.graphId !== state.graphId || disk.runId !== state.runId || disk.pid !== expected.pid ||
        disk.pidStartedAt !== expected.pidStartedAt || disk.stoppedAt !== expected.stoppedAt ||
        disk.pausedAt !== expected.pausedAt || disk.cancelledAt !== expected.cancelledAt ||
        (disk.stoppedAt !== undefined && !allowRestart)) {
      throw new Error(`run was stopped or ownership changed: ${state.graphId}/${state.runId}`);
    }
    persistGraphRun(state);
  });
}

export function graphRunAlive(
  state: Pick<GraphRunState, 'pid' | 'pidStartedAt'>,
  processStartMs: (pid: number) => number | null = psProcessStartMs,
): GraphRunAlive {
  if (state.pid === undefined) return 'unknown';
  if (!Number.isSafeInteger(state.pid) || state.pid <= 0 || typeof state.pidStartedAt !== 'string') return false;
  const recorded = Date.parse(state.pidStartedAt);
  if (!Number.isFinite(recorded)) return false;
  try {
    const actual = processStartMs(state.pid);
    return actual !== null && Number.isFinite(actual) && Math.abs(actual - recorded) <= START_TOLERANCE_MS;
  } catch { return false; }
}

export function isDecisionClaim(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const value = raw as Record<string, unknown>;
  return typeof value.nodeId === 'string' && (value.decision === 'approved' || value.decision === 'rejected')
    && (value.outcome === undefined || value.outcome === 'waived-known-issue')
    && typeof value.decidedAt === 'string' && (value.decidedBy === undefined || typeof value.decidedBy === 'string')
    && !('graphId' in value) && !('runId' in value);
}

export type GraphRunReader = (graphId: string, runId: string, root: string, raw?: string) => GraphRunState;

function directoryNames(path: string, limit?: number): string[] {
  if (limit === undefined) return readdirSync(path);
  const dir = opendirSync(path);
  const names: string[] = [];
  try {
    while (names.length < limit) {
      const entry = dir.readSync();
      if (!entry) break;
      names.push(entry.name);
    }
    return names;
  } finally { dir.closeSync(); }
}

function readListedRun(graphId: string, file: string, root: string, readRun: GraphRunReader): GraphRunState | null {
  const runId = file.slice(0, -5);
  const bytes = readFileSync(join(root, 'graph-runs', graphId, file), 'utf8');
  const raw: unknown = JSON.parse(bytes);
  if (/^(.*\.json)\.\d+\.decision\.json$/.test(file) && isDecisionClaim(raw)) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
    (raw as Partial<GraphRunState>).graphId !== graphId || (raw as Partial<GraphRunState>).runId !== runId) throw new Error('invalid run identity');
  const state = readRun(graphId, runId, root, bytes);
  if (typeof state.startedAt !== 'string' || !Number.isFinite(Date.parse(state.startedAt)) ||
    !Array.isArray(state.path) || !state.path.every((node) => typeof node === 'string') ||
    !Array.isArray(state.nodes) || !state.nodes.every((node) => node && typeof node.nodeId === 'string' && typeof node.ok === 'boolean')) throw new Error('invalid run state');
  return state;
}

/** Match the full listing's validation and not-found semantics for a known ledger. */
export function findGraphRunWithReader(graphId: string, runId: string, readRun: GraphRunReader, root = effectiveInstanceRoot()): GraphRunState | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(graphId) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(runId)) return null;
  try { return readListedRun(graphId, `${runId}.json`, root, readRun); }
  catch { return null; }
}

export function listGraphRunsWithReader(
  readRun: GraphRunReader,
  root = effectiveInstanceRoot(),
  sample?: { entries: number; ledgers: number },
): { runs: GraphRunState[]; unreadable: number } {
  const base = join(root, 'graph-runs');
  let graphs: string[];
  try { graphs = directoryNames(base, sample?.entries); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { runs: [], unreadable: 0 };
    throw error;
  }
  const runs: GraphRunState[] = [];
  let unreadable = 0;
  let remaining = sample?.ledgers ?? Infinity;
  for (const graphId of graphs) {
    if (remaining <= 0) break;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(graphId)) continue;
    const dir = join(base, graphId);
    let files: string[];
    try {
      if (!statSync(dir).isDirectory()) continue;
      files = directoryNames(dir, sample?.entries);
    } catch { unreadable++; continue; }
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const runId = file.slice(0, -5);
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(runId)) continue;
      if (remaining-- <= 0) break;
      try {
        const state = readListedRun(graphId, file, root, readRun);
        if (state) runs.push(state);
      } catch { unreadable++; }
    }
  }
  runs.sort((a, b) => Date.parse(b.startedAt!) - Date.parse(a.startedAt!) || a.graphId.localeCompare(b.graphId) || a.runId.localeCompare(b.runId));
  return { runs, unreadable };
}

/** List one graph or locate a run across graph folders using the full listing's validation. */
export function lookupGraphRunsWithReader(
  readRun: GraphRunReader,
  root = effectiveInstanceRoot(),
  options: { graphId?: string; runId?: string; prefix?: boolean } = {},
): { runs: GraphRunState[]; unreadable: number } {
  const valid = (name: string) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name);
  if ((options.graphId !== undefined && !valid(options.graphId)) || (options.runId !== undefined && !valid(options.runId))) return { runs: [], unreadable: 0 };
  const base = join(root, 'graph-runs');
  let graphs: string[];
  try { graphs = options.graphId !== undefined ? [options.graphId] : readdirSync(base); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { runs: [], unreadable: 0 };
    throw error;
  }
  const runs: GraphRunState[] = [];
  let unreadable = 0;
  const dirs: string[] = [];
  for (const graphId of graphs) {
    if (!valid(graphId)) continue;
    try {
      if (!statSync(join(base, graphId)).isDirectory()) continue;
      dirs.push(graphId);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') unreadable++;
    }
  }
  const inspect = (graphId: string, file: string, missingIsNormal: boolean) => {
    try {
      const state = readListedRun(graphId, file, root, readRun);
      if (state) runs.push(state);
    } catch (error) {
      if (!missingIsNormal || (error as NodeJS.ErrnoException).code !== 'ENOENT') unreadable++;
    }
  };
  if (options.runId !== undefined) {
    for (const graphId of dirs) inspect(graphId, `${options.runId}.json`, true);
  }
  if (options.runId === undefined || (options.prefix && runs.length === 0)) {
    for (const graphId of dirs) {
      let files: string[];
      try { files = readdirSync(join(base, graphId)); }
      catch { unreadable++; continue; }
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        const id = file.slice(0, -5);
        if (!valid(id) || (options.runId !== undefined && (!id.startsWith(options.runId) || id === options.runId))) continue;
        inspect(graphId, file, false);
      }
    }
  }
  runs.sort((a, b) => Date.parse(b.startedAt!) - Date.parse(a.startedAt!) || a.graphId.localeCompare(b.graphId) || a.runId.localeCompare(b.runId));
  return { runs, unreadable };
}

// A private sibling directory prevents publishing the index from changing a run folder's mtime.
// Readers always treat it as a hint: malformed and unwritable indexes fall back to a scan.
const LIST_INDEX_DIR = '.list-index';
const LIST_INDEX_VERSION = 1;
export type GraphRunListRow = Pick<GraphRunState, 'graphId' | 'runId' | 'status' | 'startedAt' | 'finishedAt' | 'pid' | 'pidStartedAt' | 'dryRun' | 'path'> & { receipts: unknown[] };
type ListRow = GraphRunListRow;
type IndexedRow = { file: string; ino: number; size: number; mtime: number; row: ListRow };
type ListIndex = { version: number; dirIno: number; dirMtime: number; writtenAt: number; rows: IndexedRow[]; volatile: string[] };
const indexDigest = (payload: string) => createHash('sha256').update(payload).digest('hex');

function listRow(s: GraphRunState): ListRow {
  const receipts: unknown[] = [];
  for (const node of s.nodes) {
    if (!node.ok || !node.executed) continue;
    const output = lastJsonObject(node.output) ?? (node.output && typeof node.output === 'object' && !Array.isArray(node.output) ? node.output as Record<string, unknown> : {});
    const evidence = output.evidence;
    if (evidence && typeof evidence === 'object' && !Array.isArray(evidence) && (evidence as Record<string, unknown>).reason === 'verified-child-receipt') receipts.push(evidence);
  }
  return { graphId: s.graphId, runId: s.runId, status: s.status, startedAt: s.startedAt, finishedAt: s.finishedAt,
    pid: s.pid, pidStartedAt: s.pidStartedAt, dryRun: s.dryRun, path: s.path.length ? [s.path.at(-1)!] : [], receipts };
}

/** Short rows only; callers needing a ledger must read it by graphId/runId. */
export function listGraphRunRowsWithReader(readRun: GraphRunReader, root = effectiveInstanceRoot(), graph?: string): { runs: ListRow[]; unreadable: number } {
  const base = join(root, 'graph-runs');
  let graphs: string[];
  try { graphs = graph ? [graph] : readdirSync(base); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { runs: [], unreadable: 0 };
    return { runs: [], unreadable: 1 };
  }
  const runs: ListRow[] = [];
  let unreadable = 0;
  for (const graphId of graphs) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(graphId)) continue;
    const dir = join(base, graphId), cacheDir = join(base, LIST_INDEX_DIR), cache = join(cacheDir, graphId);
    try { if (!statSync(dir).isDirectory()) continue; }
    catch (error) { if (graph && (error as NodeJS.ErrnoException).code === 'ENOENT') continue; unreadable++; continue; }
    let index: ListIndex | undefined;
    try {
      const envelope = JSON.parse(readFileSync(cache, 'utf8')) as { payload: string; digest: string };
      if (typeof envelope.payload !== 'string' || indexDigest(envelope.payload) !== envelope.digest) throw new Error('broken index');
      const parsed = JSON.parse(envelope.payload) as ListIndex;
      if (parsed.version === LIST_INDEX_VERSION && Number.isFinite(parsed.dirIno) && Number.isFinite(parsed.dirMtime) && Number.isFinite(parsed.writtenAt) &&
        Array.isArray(parsed.rows) && Array.isArray(parsed.volatile) && parsed.volatile.every(f => typeof f === 'string') &&
        parsed.rows.every(r => r && typeof r.file === 'string' && Number.isFinite(r.ino) && Number.isFinite(r.size) && Number.isFinite(r.mtime) &&
          r.row && r.row.graphId === graphId && r.file === `${r.row.runId}.json` && typeof r.row.startedAt === 'string' &&
          Array.isArray(r.row.path) && Array.isArray(r.row.receipts) && ['done', 'failed', 'budget-exceeded', 'cancelled'].includes(r.row.status))) index = parsed;
    } catch { /* missing or broken hint */ }
    // Establish the cache directory before taking the run-folder snapshot.
    let writable = true;
    try {
      mkdirSync(cacheDir, { recursive: true });
      accessSync(cacheDir, constants.W_OK);
      if (!(statSync(cacheDir).mode & 0o222)) throw new Error('index directory not writable');
    } catch { writable = false; index = undefined; }
    let before: ReturnType<typeof statSync>;
    let scanStarted = Date.now();
    try {
      before = statSync(dir);
      if (!index && Math.floor(before.mtimeMs) === scanStarted) {
        // Cross the filesystem timestamp tick before deciding whether a snapshot can be cached.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
        scanStarted = Date.now();
        before = statSync(dir);
      }
    } catch { unreadable++; continue; }
    const fast = !!index && index.dirIno === before.ino && index.dirMtime === before.mtimeMs && Math.floor(before.mtimeMs) < Math.floor(index.writtenAt);
    let files: string[];
    try { files = fast ? index!.volatile : readdirSync(dir); } catch { unreadable++; continue; }
    const old = new Map(index?.rows.map(r => [r.file, r]) ?? []);
    const next: IndexedRow[] = fast ? [...index!.rows] : [];
    const volatile: string[] = [];
    if (fast) for (const entry of next) runs.push(entry.row);
    for (const file of files) {
      if (!file.endsWith('.json') || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(file.slice(0, -5))) continue;
      let identity: ReturnType<typeof statSync> | undefined;
      try {
        identity = statSync(join(dir, file));
        const previous = old.get(file);
        if (!fast && previous && previous.ino === identity.ino && previous.size === identity.size && previous.mtime === identity.mtimeMs) {
          next.push(previous); runs.push(previous.row); continue;
        }
        const state = readListedRun(graphId, file, root, readRun);
        if (!state) { volatile.push(file); continue; }
        const row = listRow(state); runs.push(row);
        // Pending decisions can change independently of the ledger.
        if (['done', 'failed', 'budget-exceeded', 'cancelled'].includes(state.status) && !state.pending) {
          next.push({ file, ino: identity.ino, size: identity.size, mtime: identity.mtimeMs, row });
        } else volatile.push(file);
      } catch { unreadable++; volatile.push(file); }
    }
    // A concurrent writer invalidates the snapshot. Unique temp names permit concurrent readers.
    if (writable && !fast) {
      const temp = join(cacheDir, `${randomUUID()}.tmp`);
      try {
        const after = statSync(dir);
        if (Math.floor(before.mtimeMs) < scanStarted && after.ino === before.ino && after.mtimeMs === before.mtimeMs) {
          const payload = JSON.stringify({ version: LIST_INDEX_VERSION, dirIno: before.ino, dirMtime: before.mtimeMs, writtenAt: Date.now(), rows: next, volatile });
          writeFileSync(temp, JSON.stringify({ digest: indexDigest(payload), payload }));
          renameSync(temp, cache);
        }
      } catch { try { unlinkSync(temp); } catch { /* absent */ } }
    }
  }
  runs.sort((a, b) => Date.parse(b.startedAt!) - Date.parse(a.startedAt!) || a.graphId.localeCompare(b.graphId) || a.runId.localeCompare(b.runId));
  return { runs, unreadable };
}

// Targeted counterparts of the full listing; each candidate ledger is read once.
export function findGraphRunsWithReader(
  readRun: GraphRunReader, root = effectiveInstanceRoot(),
  options: { graphId?: string; runId?: string; prefix?: boolean } = {},
): { runs: GraphRunState[]; unreadable: number } {
  const valid = (s: string) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s);
  if ((options.graphId !== undefined && !valid(options.graphId)) || (options.runId !== undefined && !valid(options.runId)))
    return { runs: [], unreadable: 0 };
  const base = join(root, 'graph-runs');
  let graphs: string[];
  try { graphs = options.graphId !== undefined ? [options.graphId] : directoryNames(base).filter(valid); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { runs: [], unreadable: 0 }; throw error; }
  const runs: GraphRunState[] = [];
  let unreadable = 0;
  const read = (graphId: string, runId: string) => {
    try {
      const state = readListedRun(graphId, `${runId}.json`, root, readRun);
      if (state) runs.push(state);
    } catch (error) { if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) unreadable++; }
  };
  if (options.runId !== undefined) for (const graphId of graphs) read(graphId, options.runId);
  if (options.runId === undefined || (options.prefix && runs.length === 0)) {
    for (const graphId of graphs) {
      let files: string[];
      try { files = directoryNames(join(base, graphId)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && (error as NodeJS.ErrnoException).code !== 'ENOTDIR') unreadable++; continue; }
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        const runId = file.slice(0, -5);
        if (!valid(runId) || (options.runId !== undefined && (!runId.startsWith(options.runId) || runId === options.runId))) continue;
        read(graphId, runId);
      }
    }
  }
  runs.sort((a, b) => Date.parse(b.startedAt!) - Date.parse(a.startedAt!) || a.graphId.localeCompare(b.graphId) || a.runId.localeCompare(b.runId));
  return { runs, unreadable };
}

export function latestGraphRunWithReader(
  graphId: string,
  readRun: GraphRunReader,
  root = effectiveInstanceRoot(),
): GraphRunState | null {
  const dir = join(root, 'graph-runs', safeSegment(graphId));
  let files: string[];
  try { files = readdirSync(dir).filter((file) => file.endsWith('.json') && !file.endsWith('.decision.json')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const latest = files.sort((a, b) => statSync(join(dir, b)).mtimeMs - statSync(join(dir, a)).mtimeMs)[0];
  return latest ? readRun(graphId, latest.slice(0, -5), root) : null;
}

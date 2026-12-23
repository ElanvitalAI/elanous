// RUNNER-SPLIT-STATE-STORE (0.4.12 P1 · G5 mechanical split from src/graph-runner/runner.ts):
// Atomic graph run state persistence, per-ledger symlink write lock, ownership-checked persistence,
// liveness check, and run directory enumeration extracted with zero behavior change.
import { randomUUID } from 'node:crypto';
import {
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
import type { GraphRunState } from '../runner-types.js';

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

/** A synchronous, per-ledger critical section shared by runner writes and stop/destroy. */
export function withRunWriteLock<T>(file: string, work: () => T): T {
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
        symlinkSync(staged, lock, 'dir');
        acquired = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        let owner: { pid: number; started: number } | undefined;
        try { owner = JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8')); } catch { /* legacy unowned directory */ }
        const ownerStart = owner && Number.isSafeInteger(owner.pid) && Number.isFinite(owner.started) ? psProcessStartMs(owner.pid) : undefined;
        let stale = ownerStart !== undefined && (ownerStart === null || Math.abs(ownerStart - owner!.started) > START_TOLERANCE_MS);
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
  state: GraphRunState,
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

export type GraphRunReader = (graphId: string, runId: string, root: string) => GraphRunState;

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
      // Decision claims are named <runId>.json.<visit>.decision.json; a run
      // may itself end in .decision, so check the ledger identity before skipping.
      const decisionParent = file.match(/^(.*\.json)\.\d+\.decision\.json$/)?.[1];
      try {
        const raw: unknown = JSON.parse(readFileSync(join(dir, file), 'utf8'));
        // Skip only a VALID decision claim (decideGraphApproval writes { nodeId, decision, decidedBy?, decidedAt });
        // anything else under a claim-like name is judged as a ledger and counts as unreadable when broken.
        if (decisionParent && isDecisionClaim(raw)) continue;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
          (raw as Partial<GraphRunState>).graphId !== graphId || (raw as Partial<GraphRunState>).runId !== runId) {
          unreadable++;
          continue;
        }
        const state = readRun(graphId, runId, root);
        if (typeof state.startedAt !== 'string' || !Number.isFinite(Date.parse(state.startedAt)) ||
          !Array.isArray(state.path) || !state.path.every((node) => typeof node === 'string') ||
          !Array.isArray(state.nodes) || !state.nodes.every((node) => node && typeof node.nodeId === 'string' && typeof node.ok === 'boolean')) {
          throw new Error('invalid run state');
        }
        runs.push(state);
      } catch { unreadable++; }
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

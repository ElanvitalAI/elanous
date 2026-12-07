import { spawnSync } from 'node:child_process';
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { isInside, type ReclaimTarget } from './judge.js';
import { defaultReadTree, defaultRemoveDir, runDiskSteward, type DiskStewardDeps, type Query } from './steward.js';

export interface RecoveryPlan {
  volume: string;
  targets: readonly (ReclaimTarget & { kind: 'worktree' | 'tmp' })[];
}

type CleanupReceipt = Query<readonly string[]> | { ok: false; error: string; reclaimed: readonly string[] };

export interface RecoveryPorts {
  readDisk(volume: string): Query<{ df: string; freeBytes: number; filesystem: string }>;
  readStatus(path: string): Query<string>;
  readAssignment(): Query<'stopped' | 'assignable'> | Promise<Query<'stopped' | 'assignable'>>;
  cleanup(targets: ReclaimTarget[]): Promise<CleanupReceipt>;
}

type Disk = Extract<ReturnType<RecoveryPorts['readDisk']>, { ok: true }>['value'];
type Assignment = 'stopped' | 'assignable';
interface Snapshot {
  disk?: Disk;
  assignment?: Assignment;
  status: Record<string, string | null>;
}

export interface RecoveryResult {
  verdict: 'pass' | 'failed' | 'unjudgeable';
  reason?: string;
  evidence: { before: Snapshot; after: Snapshot; reclaimed: readonly string[] };
}

const minimumFreeBytes = 10 * 1024 ** 3;

async function observe<T>(read: () => Query<T> | Promise<Query<T>>): Promise<Query<T>> {
  try { return await read(); }
  catch (error) { return { ok: false, error: String(error) }; }
}

export async function runDiskRecovery(plan: RecoveryPlan, ports: RecoveryPorts): Promise<RecoveryResult> {
  const before: Snapshot = { status: {} };
  const after: Snapshot = { status: {} };
  const evidence: RecoveryResult['evidence'] = { before, after, reclaimed: [] };
  const finish = (verdict: RecoveryResult['verdict'], reason?: string): RecoveryResult =>
    ({ verdict, ...(reason ? { reason } : {}), evidence });

  const stopped = await observe(ports.readAssignment);
  if (!stopped.ok) return finish('unjudgeable', `Assignment read failed: ${stopped.error}`);
  before.assignment = stopped.value;
  if (stopped.value !== 'stopped') return finish('failed', 'Assignment must be stopped before cleanup');

  const targets = plan.targets.map(target => ({ ...target, path: resolve(target.path) }));
  if (!isAbsolute(plan.volume) || plan.targets.some(t => !isAbsolute(t.path) || !['tmp', 'worktree'].includes(t.kind))
    || targets.some((t, i) => isInside(plan.volume, t.path) ||
      targets.some((other, j) => i !== j && isInside(t.path, other.path)))) {
    return finish('failed', 'Cleanup requires absolute, non-overlapping targets outside the volume root itself');
  }

  const trees = targets.filter(target => target.kind === 'worktree');
  async function snapshot(out: Snapshot, reclaimed: readonly string[]): Promise<string | undefined> {
    const disk = await observe(() => ports.readDisk(plan.volume));
    if (disk.ok) out.disk = disk.value;
    let error = disk.ok ? undefined : `df failed: ${disk.error}`;
    for (const { path } of trees) {
      if (reclaimed.includes(path)) {
        out.status[path] = null; // Confirmed removed by the steward. A dirty tree cannot be eligible.
        continue;
      }
      const status = await observe(() => ports.readStatus(path));
      if (status.ok) out.status[path] = status.value;
      else error ??= `git status failed for ${path}: ${status.error}`;
    }
    return error;
  }

  const beforeError = await snapshot(before, []);
  if (beforeError) return finish('unjudgeable', beforeError);
  const eligible = targets.filter(t => t.kind !== 'worktree' || before.status[t.path] === '');
  const cleanup: CleanupReceipt = await Promise.resolve().then(() => ports.cleanup(eligible))
    .catch((error: unknown) => ({ ok: false, error: String(error) }));
  if (cleanup.ok) evidence.reclaimed = cleanup.value;
  else if ('reclaimed' in cleanup) evidence.reclaimed = cleanup.reclaimed;
  const afterError = await snapshot(after, evidence.reclaimed);
  if (!cleanup.ok) return finish('failed', [`Cleanup failed: ${cleanup.error}`, afterError].filter(Boolean).join('; '));
  if (afterError) return finish('unjudgeable', afterError);
  if (trees.some(({ path }) => after.status[path] !== before.status[path] &&
    !(before.status[path] === '' && after.status[path] === null))) {
    return finish('failed', 'Worktree status changed during cleanup');
  }
  if (before.disk?.filesystem !== after.disk?.filesystem) return finish('unjudgeable', 'Filesystem changed during cleanup');
  if (!after.disk || !Number.isSafeInteger(after.disk.freeBytes) || after.disk.freeBytes < minimumFreeBytes) {
    return finish('failed', 'Data volume has less than 10 GiB free');
  }
  const assignment = await observe(ports.readAssignment);
  if (!assignment.ok) return finish('unjudgeable', `Assignment read failed: ${assignment.error}`);
  after.assignment = assignment.value;
  return assignment.value === 'assignable' ? finish('pass') : finish('failed', 'Assignment remains stopped');
}

/** The steward retains its live-directory, open-PR and protected-root checks. */
export async function reclaimRecoveryTargets(
  targets: ReclaimTarget[],
  deps: DiskStewardDeps = {},
): Promise<CleanupReceipt> {
  const worktrees = new Set(targets.filter(target => target.kind === 'worktree').map(target => target.path));
  const result = await runDiskSteward({ targets, apply: true, explicitTargetsOnly: true, pauseMs: 0 }, {
    ...deps,
    removeDir(path) {
      if (!worktrees.has(path)) {
        if (deps.removeDir) return deps.removeDir(path);
        try {
          const root = lstatSync(path);
          if (!root.isDirectory() || realpathSync(path) !== path) throw new Error('Scratch path changed');
          if (command('git', ['-C', path, 'rev-parse', '--git-dir']).ok) throw new Error('Scratch path is inside a checkout');
          verifyScratch(path, root.dev);
        } catch (error) { return { ok: false, error: String(error) }; }
        return defaultRemoveDir(path);
      }
      const tree = defaultReadTree(path);
      if (!tree?.commonDir || tree.mainCheckout) return { ok: false, error: 'Expected a linked worktree' };
      const ignored = command('git', ['-C', path, 'status', '--short', '--untracked-files=all', '--ignored=matching']);
      if (!ignored.ok) return ignored;
      if (ignored.value) return { ok: false, error: 'Worktree contains local files' };
      const removed = command('git', ['-C', tree.commonDir, 'worktree', 'remove', '--', path]);
      return removed.ok ? { ok: true } : removed;
    },
  });
  const reclaimed = result.entries.filter(e => e.action === 'reclaimed').map(e => e.path);
  if (result.error || result.failed) {
    const failures = result.entries.filter(e => e.action === 'failed').map(e => `${e.path}: ${e.reason}`);
    return { ok: false, error: [result.error, ...failures].filter(Boolean).join('; '), reclaimed };
  }
  return { ok: true, value: reclaimed };
}

function verifyScratch(path: string, device: number): void {
  for (const name of readdirSync(path)) {
    if (name === '.git') throw new Error('Scratch path contains a Git checkout');
    const child = join(path, name);
    const st = lstatSync(child);
    if (st.dev !== device) throw new Error('Scratch path contains another mount');
    if (st.isDirectory()) verifyScratch(child, device);
  }
}

function command(program: string, args: string[]): Query<string> {
  const r = spawnSync(program, args, { encoding: 'utf8', timeout: 120_000 });
  return r.status === 0 ? { ok: true, value: r.stdout } :
    { ok: false, error: r.stderr.trim() || String(r.error ?? `exit ${r.status}`) };
}

export function readRecoveryStatus(path: string): Query<string> {
  const root = command('git', ['-C', path, 'rev-parse', '--show-toplevel']);
  if (!root.ok) return root;
  if (root.value.trimEnd() !== path) return { ok: false, error: 'Expected the worktree root' };
  return command('git', ['-C', path, 'status', '--short', '--untracked-files=all']);
}

export function readRecoveryDisk(volume: string): Query<Disk> {
  const df = command('df', ['-h', volume]);
  if (!df.ok) return df;
  const blocks = command('df', ['-Pk', volume]);
  if (!blocks.ok) return blocks;
  const row = blocks.value.trimEnd().split('\n').at(-1);
  const parsed = /^(\S+)\s+\d+\s+\d+\s+(\d+)\s+\d+%\s+/.exec(row ?? '');
  if (!parsed) return { ok: false, error: 'Could not parse available blocks from df -Pk' };
  return { ok: true, value: { df: df.value, filesystem: parsed[1]!, freeBytes: Number(parsed[2]) * 1024 } };
}

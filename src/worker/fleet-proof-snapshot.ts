import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { capsuleBaseSyncPolicy } from './fleet-child-harness-worktree.js';
import { discardProofRows } from '../kit/principles-lint/core-edge-proof.js';

// Immutable, batch-scoped trees let the ordinary pack loader validate exactly the body's commit.
// A batch shares one tree per commit; failed reads are never replaced by the checkout.
export function createFleetProofSnapshots() {
  const snapshots = new Map<string, { root: string; dir: string }>();
  const dispose = () => {
    for (const { root, dir } of snapshots.values()) { discardProofRows(root); rmSync(dir, { recursive: true, force: true }); }
    snapshots.clear();
    process.removeListener('exit', dispose);
  };
  process.once('exit', dispose);
  sweepDeadSnapshots();
  /** Keep only the `keep` trees read last. Called between two questions, never while a tree is in use. */
  const trim = (keep: number): void => {
    for (const [key, { root, dir }] of [...snapshots].slice(0, Math.max(0, snapshots.size - keep))) {
      snapshots.delete(key); discardProofRows(root); rmSync(dir, { recursive: true, force: true });
    }
  };
  const read = (repo: string, sha: string): string => {
    if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('proof-main-unavailable: invalid commit');
    const key = `${resolve(repo)}\0${sha}`;
    const previous = snapshots.get(key);
    if (previous) { snapshots.delete(key); snapshots.set(key, previous); return previous.root; }
    const dir = mkdtempSync(join(tmpdir(), `fleet-proof-${process.pid}-`));
    const root = join(dir, 'tree');
    snapshots.set(key, { root, dir });
    try {
      mkdirSync(root);
      const options = { encoding: 'utf8' as const, timeout: capsuleBaseSyncPolicy().timeoutMs, env: { ...process.env, GIT_INDEX_FILE: join(dir, 'index'), GIT_NO_LAZY_FETCH: '1' } };
      const tree = spawnSync('git', ['-c', 'core.sparseCheckout=false', '-C', repo, 'read-tree', sha], options);
      if (tree.status !== 0) throw new Error('proof-main-unavailable: cannot read the pinned commit');
      // -f: two files whose names differ only in case are one file on a Mac; without it git refuses the second and the whole tree.
      const checkout = spawnSync('git', ['-c', 'core.sparseCheckout=false', '-C', repo, 'checkout-index', '-a', '-f', `--prefix=${root}${sep}`], options);
      if (checkout.status !== 0) throw new Error('proof-main-unavailable: cannot materialize the pinned commit');
      // An empty pack directory must not cause sceneRow to fall back to the installed checkout.
      mkdirSync(join(root, 'src/ux-sim/worlds'), { recursive: true });
      return root;
    } catch (error) {
      snapshots.delete(key);
      rmSync(dir, { recursive: true, force: true });
      throw error;
    }
  };
  return { read, trim, dispose };
}

/** A process ended by a signal leaves its tree behind; the next one takes away the trees whose process is gone. */
function sweepDeadSnapshots(): void {
  try {
    for (const name of readdirSync(tmpdir())) {
      const pid = Number(/^fleet-proof-(\d+)-/.exec(name)?.[1]);
      if (!pid) continue;
      try { process.kill(pid, 0); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') rmSync(join(tmpdir(), name), { recursive: true, force: true });
      }
    }
  } catch { /* the next process tries again */ }
}

let shared: ReturnType<typeof createFleetProofSnapshots> | undefined;
/** One set of trees for a whole process: asking about ten hosts writes the tree of a commit once, not ten times. */
export const sharedFleetProofSnapshots = (): ReturnType<typeof createFleetProofSnapshots> => shared ??= createFleetProofSnapshots();

import { constants, cpSync, lstatSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { CapsuleGit } from './fleet-child-harness-worktree.js';

export interface WorkspaceReceipt {
  rung: 'cow' | 'worktree'; snapshot: string | null; allocationMs: number;
  /** Allocated blocks, including shared extents; NOT exclusive physical usage. */
  allocatedBytes: number | null; fallback: string | null;
}
export type CloneTree = (source: string, target: string) => void;
export const cloneWorkspaceTree: CloneTree = (source, target) => {
  for (const name of readdirSync(source)) {
    if (name === '.git') continue;
    cpSync(join(source, name), join(target, name), {
      recursive: true, mode: constants.COPYFILE_FICLONE_FORCE, verbatimSymlinks: true,
    });
  }
};
function allocatedBytes(path: string): number {
  const stat = lstatSync(path);
  return stat.blocks * 512 + (stat.isDirectory()
    ? readdirSync(path).reduce((n, name) => n + allocatedBytes(join(path, name)), 0) : 0);
}

/** Registered no-checkout worktrees keep Git metadata private and use the existing salvage/GC door.
 * Snapshots are pinned to a commit, never to a moving branch. Synchronous allocation serializes writers
 * within a driver; unique snapshot paths isolate other processes. Last child removal releases the base.
 */
export function createChildWorkspaceLadder(git: CapsuleGit, clone: CloneTree = cloneWorkspaceTree) {
  const snapshots = new Map<string, { path: string; users: number; repo: string }>();
  const leases = new Map<string, string>();
  const receipts = new Map<string, WorkspaceReceipt>();
  const drop = (key: string) => {
    const s = snapshots.get(key);
    if (s && s.users === 0) { git(s.repo, ['worktree', 'remove', '--force', s.path]); snapshots.delete(key); }
  };
  return {
    receipts,
    git(cwd: string, args: readonly string[], timeout?: number, env?: Readonly<Record<string, string>>) {
      const result = git(cwd, args, timeout, env);
      if (args[0] === 'worktree' && args[1] === 'remove') {
        const path = args.at(-1)!;
        receipts.delete(path);
        const key = leases.get(path);
        if (key) { leases.delete(path); snapshots.get(key)!.users--; drop(key); }
      }
      return result;
    },
    add(repo: string, args: readonly string[], head: string) {
      const started = performance.now();
      const target = args.at(-2)!;
      const key = `${repo}\0${head}`;
      let rung: WorkspaceReceipt['rung'] = 'worktree';
      let snapshot: string | null = null;
      let fallback: string | null = null;
      // Branch ownership semantics remain Git's: branch/park allocations use the fallback rung.
      const eligible = args.includes('--detach');
      let registered = false;
      if (eligible) {
        try {
          let s = snapshots.get(key);
          if (!s) {
            const path = join(dirname(target), `snapshot-${randomUUID()}`);
            git(repo, ['worktree', 'add', '--detach', '-q', path, head]);
            s = { path, users: 0, repo }; snapshots.set(key, s);
          }
          git(repo, [...args.slice(0, 2), '--no-checkout', ...args.slice(2)]);
          registered = true;
          clone(s.path, target);
          git(target, ['read-tree', head]);
          s.users++; leases.set(target, key); snapshot = s.path; rung = 'cow';
        } catch (error) {
          if (registered) git(repo, ['worktree', 'remove', '--force', target]);
          drop(key);
          fallback = error instanceof Error ? error.name : 'clone-failed';
        }
      } else fallback = 'branch-workspace';
      if (rung === 'worktree') git(repo, args);
      let bytes: number | null = null;
      try { bytes = allocatedBytes(target); } catch { /* unknown measurement is never zero */ }
      const receipt = { rung, snapshot, allocationMs: performance.now() - started, allocatedBytes: bytes, fallback };
      receipts.set(target, receipt);
      return receipt;
    },
  };
}

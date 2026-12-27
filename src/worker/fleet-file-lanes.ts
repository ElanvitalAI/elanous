import { createHash } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLockAsync, type AsyncLockHandle } from '../storage/file-lock.js';

type Pull = { isDraft?: boolean; createdAt?: string; number?: number; state?: string | null; files?: readonly { path: string }[] };
export type FileGoal = { files?: readonly string[]; pr?: number | null };
export type FileBlocker = (goal: FileGoal) => string | undefined;

/** `openedSince` (ms) = an open PR older than this no longer keeps new work from its files: a pull request that rests for weeks held a hundred cells. */
export function fileBlocker(prs: readonly Pull[], running: ReadonlyMap<string, string>, openedSince?: number): FileBlocker {
  const open = new Map<string, Set<number | undefined>>();
  for (const pr of prs) {
    if (pr.isDraft || (pr.state && pr.state !== 'OPEN')) continue;
    if (openedSince !== undefined && pr.createdAt && Date.parse(pr.createdAt) < openedSince) continue;
    for (const { path } of pr.files ?? []) {
      const owners = open.get(path) ?? new Set();
      owners.add(pr.number);
      open.set(path, owners);
    }
  }
  return goal => {
    for (const file of goal.files ?? []) {
      if (running.has(file)) return `${file} · batch ${running.get(file)}`;
      if (goal.pr == null) for (const n of open.get(file) ?? []) {
        return `${file} · open PR #${n ?? '?'}`;
      }
    }
    return undefined;
  };
}

// Independent CLI batches share the instance lock directory across worktrees.
// Acquire the entire lane before dispatch, releasing partial sets on contention.
export function batchFileDoor(root: string, read: () => readonly Pull[]) {
  const path = (f: string) => join(root, createHash('sha256').update(f).digest('hex'));
  const prPath = (pr: number) => join(root, `pr-${pr}`);
  const snapshot = (): FileBlocker => {
    let blocked: FileBlocker;
    try { blocked = fileBlocker(read(), new Map()); }
    catch { blocked = goal => goal.files?.length ? 'waiting for open PR files' : undefined; }
    return goal => {
      if (goal.pr != null && existsSync(prPath(goal.pr))) return `PR #${goal.pr} · running batch`;
      const busy = goal.files?.find(f => existsSync(path(f)));
      return busy ? `${busy} · running batch` : blocked(goal);
    };
  };
  return { snapshot, async enter(goals: FileGoal[]): Promise<string | (() => void)> {
    const locks: AsyncLockHandle[] = [];
    const release = () => locks.forEach(lock => lock.release());
    let acquiring: string | undefined;
    try {
      const fresh = goals.filter(g => g.files?.length && g.pr == null);   // a repair never waits for the list of open PRs
      const before = fresh.length ? fresh.map(fileBlocker(read(), new Map())).find(Boolean) : undefined;
      if (before) return before;
      mkdirSync(root, { recursive: true });
      for (const pr of [...new Set(goals.flatMap(g => g.pr == null ? [] : [g.pr]))].sort((a, b) => a - b)) {
        acquiring = `PR #${pr}`;
        locks.push(await acquireLockAsync(prPath(pr), { breakDeadHolder: true, maxTries: 1 }));
      }
      for (const file of [...new Set(goals.flatMap(g => g.files ?? []))].sort()) {
        acquiring = file;
        locks.push(await acquireLockAsync(path(file), { breakDeadHolder: true, maxTries: 1 }));
      }
      acquiring = undefined;
      const reason = fresh.length ? fresh.map(fileBlocker(read(), new Map())).find(Boolean) : undefined;
      if (!reason) return release;
      release();
      return reason;
    } catch (error) {
      release();
      return acquiring && String(error).includes('timed out') ? `${acquiring} · running batch` : String(error);
    }
  } };
}

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLockAsync, type AsyncLockHandle } from '../storage/file-lock.js';

type Pull = { isDraft?: boolean; number?: number; state?: string | null; files?: readonly { path: string }[] };
export type FileGoal = { files?: readonly string[]; pr?: number | null };
export type FileBlocker = (goal: FileGoal) => string | undefined;

export function fileBlocker(prs: readonly Pull[], running: ReadonlyMap<string, string>): FileBlocker {
  const open = new Map<string, Set<number | undefined>>();
  for (const pr of prs) {
    if (pr.isDraft || (pr.state && pr.state !== 'OPEN')) continue;
    for (const { path } of pr.files ?? []) {
      const owners = open.get(path) ?? new Set();
      owners.add(pr.number);
      open.set(path, owners);
    }
  }
  return goal => {
    for (const file of goal.files ?? []) {
      if (running.has(file)) return `${file} · batch ${running.get(file)}`;
      for (const n of open.get(file) ?? []) {
        if (!n || n !== goal.pr) return `${file} · open PR #${n ?? '?'}`;
      }
    }
    return undefined;
  };
}

// Independent CLI batches share the instance lock directory across worktrees.
// Acquire the entire lane before dispatch, releasing partial sets on contention.
export function batchFileDoor(root: string, read: () => readonly Pull[]) {
  const path = (f: string) => join(root, createHash('sha256').update(f).digest('hex'));
  const snapshot = (): FileBlocker => {
    let blocked: FileBlocker;
    try { blocked = fileBlocker(read(), new Map()); }
    catch { return goal => goal.files?.length ? 'waiting for open PR files' : undefined; }
    return goal => {
      const busy = goal.files?.find(f => existsSync(path(f)));
      return busy ? `${busy} · running batch` : blocked(goal);
    };
  };
  return { snapshot, async enter(goals: FileGoal[]): Promise<string | (() => void)> {
    const locks: AsyncLockHandle[] = [];
    const release = () => locks.forEach(lock => lock.release());
    let acquiring: string | undefined;
    try {
      mkdirSync(root, { recursive: true });
      for (const file of [...new Set(goals.flatMap(g => g.files ?? []))].sort()) {
        acquiring = file;
        locks.push(await acquireLockAsync(path(file), { breakDeadHolder: true, maxTries: 1 }));
      }
      acquiring = undefined;
      const blocked = fileBlocker(read(), new Map());
      const reason = goals.map(blocked).find(Boolean);
      if (!reason) return release;
      release();
      return reason;
    } catch (error) {
      release();
      return acquiring && String(error).includes('timed out') ? `${acquiring} · running batch` : String(error);
    }
  } };
}

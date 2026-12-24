import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface RunOwner { runId: string; graph: string; person: string; at: string }

export type ProcessOwner = { pid: number; boot?: string; started?: string; here?: string };

// Names this process while it lives. A later process has another one.
const HERE = randomUUID();
const bootId = () => readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
const procFields = (pid: number) => { const stat = readFileSync(`/proc/${pid}/stat`, 'utf8'); return stat.slice(stat.lastIndexOf(')') + 2).split(' '); };

/** On Linux the identity holds the boot and the start tick, so a reused PID cannot own an old order. Mac and Windows have no /proc: the PID and this process's own name are kept. */
export function processOwner(pid: number): ProcessOwner | null {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  const mine = pid === process.pid ? { here: HERE } : {};
  if (!existsSync('/proc/sys/kernel/random/boot_id')) return { pid, ...mine };
  try {
    const boot = bootId(), started = procFields(pid)[19];
    return boot && started ? { pid, boot, started, ...mine } : null;
  } catch { return null; }
}

export function processOwnerState(owner: unknown): 'running' | 'stopped' | 'unknown' {
  if (!owner || typeof owner !== 'object') return 'unknown';
  const row = owner as Partial<ProcessOwner>;
  if (!Number.isSafeInteger(row.pid) || (row.pid ?? 0) <= 0) return 'unknown';
  if (typeof row.boot === 'string' && row.boot && typeof row.started === 'string' && row.started) {
    try { const boot = bootId(); if (!boot) return 'unknown'; if (boot !== row.boot) return 'stopped'; } catch { return 'unknown'; }
    try {
      const fields = procFields(row.pid!);
      if (!fields[19]) return 'unknown';
      return fields[19] !== row.started || fields[0] === 'Z' || fields[0] === 'X' ? 'stopped' : 'running';
    } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'stopped' : 'unknown'; }
  }
  if (typeof row.here !== 'string' || !row.here) return 'unknown';
  if (row.here === HERE) return 'running';
  if (row.pid === process.pid) return 'stopped'; // our own PID, but an earlier process wrote the order
  // No start time to compare: a dead PID is certain, a living one may still be that process. It is never ordered again by itself.
  try { process.kill(row.pid!, 0); return 'running'; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH' ? 'stopped' : 'unknown'; }
}

const validId = (id: string): boolean => /^[A-Za-z0-9_-]+$/.test(id);
const pathFor = (root: string, runId: string): string => join(root, 'run-owners', `${runId}.json`);

/** Reserve the run before starting it. Existing and unreadable rows never grant access. */
export function noteOwner(root: string, row: RunOwner): boolean {
  if (!validId(row.runId) || !row.graph || !row.person || !row.at) return false;
  try {
    mkdirSync(join(root, 'run-owners'), { recursive: true, mode: 0o700 });
    writeFileSync(pathFor(root, row.runId), JSON.stringify(row), { flag: 'wx', mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

export function mayTouch(root: string, runId: string, person: string | null): boolean {
  if (!person || !validId(runId)) return false;
  try {
    const row: unknown = JSON.parse(readFileSync(pathFor(root, runId), 'utf8'));
    if (!row || typeof row !== 'object') return false;
    const owner = row as Partial<RunOwner>;
    return owner.runId === runId && typeof owner.graph === 'string' && !!owner.graph
      && typeof owner.at === 'string' && !!owner.at && owner.person === person;
  } catch {
    return false;
  }
}

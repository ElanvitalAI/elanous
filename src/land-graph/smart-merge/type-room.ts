// CLASH-TYPE-CHECK-ROOM: one check of all types holds about 24 GB. Three solves on a 64 GB server ended each other's (12-25: 11 of 54 refusals were
// «it had no end», and the kernel's log named the checker each time). One goes at a time, and it waits for the memory other work holds.
import { readFileSync } from 'node:fs';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';

export const ROOM_KB = 26 * 1024 * 1024; // not-policy: what one check of all types was measured to hold on 12-25 (23 GB), and a little more
export const WAIT_MS = 600_000; // not-policy: as long as one check may take
const STEP_MS = 3_000; // not-policy: seconds between two looks

export interface RoomDeps { lock: string; now: () => number; sleep: (ms: number) => void; freeKb: () => number | null }
/** Memory work can still take, or null where the server does not say. */
const freeKb = (): number | null => { try { const m = /^MemAvailable:\s+(\d+) kB$/mu.exec(readFileSync('/proc/meminfo', 'utf8')); return m ? Number(m[1]) : null; } catch { return null; } };
const LIVE: RoomDeps = { lock: '/var/tmp/elanous-type-check.lock', now: Date.now, sleep: ms => { Bun.sleepSync(ms); }, freeKb }; // Pause between bounded lock and memory probes to avoid busy polling.
/** The lock of the system: it goes with the process that holds it, so nothing stale is left. Where it cannot be had (another user's file), the check goes without. */
const take = (lock: string): (() => void) | null => { try { return tryAdvisoryFileLock(lock); } catch { return () => { /* no lock here */ }; } };

/** Run one heavy check when its room is there. The wait has an end: after it the check goes anyway, and what ends early is said as before. */
export function withTypeRoom<T>(run: () => T, d: RoomDeps = LIVE): T {
  const until = d.now() + WAIT_MS; let release = take(d.lock);
  try {
    for (; !release && d.now() < until; release = take(d.lock)) d.sleep(STEP_MS); // Give the other checker time to release its lock.
    for (let free = d.freeKb(); free !== null && free < ROOM_KB && d.now() < until; free = d.freeKb()) d.sleep(STEP_MS); // Give other work time to release memory.
    return run();
  } finally { release?.(); }
}
/** A check the kernel ended in the middle, for want of memory, is tried once more. */
export function checkOnceMore<R extends { signal: NodeJS.Signals | null }>(check: () => R, d: RoomDeps = LIVE): R {
  const r = withTypeRoom(check, d);
  return r.signal === 'SIGKILL' ? withTypeRoom(check, d) : r;
}

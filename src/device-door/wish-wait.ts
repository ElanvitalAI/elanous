// A device wish that failed because the internet was away waits up to ten minutes, retries once when it returns, and survives restarts.
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { debug } from '../debug/log.js';
import { INTERNET_AWAY } from '../exec-requests/ask-model.js';
import { acquireLockAsync, acquireLockSync } from '../storage/file-lock.js';
import type { RawWork } from './what-it-sees.js';
import { guestWaitStart, guestWaitEnd, WINDOWS_SHORTAGE_NOTIFICATION, WINDOWS_SHORTAGE_WORK_ID } from './guest-wait-totals.js';

export const WISH_WAIT_LIMIT_MS = 10 * 60_000; // not-policy: ten-minute wait before an offline device wish times out
const KEPT_DONE_MOST = 50; // not-policy: keep superseded/timed-out entries while they may still appear in recent work
const STALE_UNSEEN_MS = 24 * 60 * 60_000; // not-policy: prune wishes whose run vanished after a day

export interface TrackedWish {
  readonly id: string;
  readonly device: string;
  readonly place?: string;
  readonly sayId: string;
  readonly text: string;
  readonly createdAt: number;
  waitSince?: number;
  retried?: true;
  retriedTo?: string;
  timedOut?: true;
}

const isRecord = (v: unknown): v is TrackedWish =>
  !!v && typeof v === 'object'
  && typeof (v as TrackedWish).id === 'string'
  && typeof (v as TrackedWish).device === 'string'
  && typeof (v as TrackedWish).sayId === 'string'
  && typeof (v as TrackedWish).text === 'string'
  && typeof (v as TrackedWish).createdAt === 'number';

const isWindowsComputer = (device: string): boolean => /^(?:windows(?:[ -]computer)?|win32|pc)$/iu.test(device.trim());
function hasRegisteredWindowsComputer(root: string): boolean {
  try {
    const value: unknown = JSON.parse(readFileSync(join(root, 'devices.json'), 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray((value as { devices?: unknown }).devices)) throw new Error('the device list cannot be read');
    return (value as { devices: unknown[] }).devices.some((device) => device && typeof device === 'object' && isWindowsComputer(String((device as { kind?: unknown }).kind ?? '')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export function createWishWait(root?: string) {
  const path = root ? join(root, 'device-door', 'waiting-wishes.json') : undefined;
  let memory: TrackedWish[] = [];
  const retrying = new Set<string>();

  function read(): TrackedWish[] {
    if (!path) return memory.map((w) => ({ ...w }));
    try {
      const st = lstatSync(path);
      if (!st.isFile() || (process.platform !== 'win32' && (st.mode & 0o077) !== 0)) {
        throw new Error('the waiting wishes ledger must be a private file');
      }
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as { wishes?: unknown };
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.wishes) || !parsed.wishes.every(isRecord)) {
        throw new Error('the waiting wishes ledger cannot be read');
      }
      return parsed.wishes.map((w) => ({ ...w }));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      debug.log('device-door', 'waiting-wishes-unreadable', { error: error instanceof Error ? error.message : 'unknown' }, { level: 'warn' });
      throw error;
    }
  }

  function write(wishes: readonly TrackedWish[]): void {
    if (!path) { memory = wishes.map((w) => ({ ...w })); return; }
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const temp = `${path}.${process.pid}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify({ wishes }, null, 2), { mode: 0o600 });
      renameSync(temp, path);
    } finally {
      try { unlinkSync(temp); } catch { /* already renamed */ }
    }
  }

  function withLedger<T>(fn: () => T): T {
    if (!path) return fn();
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const release = acquireLockSync(`${path}.ledger.lock`, { breakDeadHolder: true });
    try { return fn(); } finally { release(); }
  }

  function saveChanges(wishes: readonly TrackedWish[], remove = new Set<string>()): void {
    withLedger(() => {
      const updates = new Map(wishes.map((wish) => [wish.id, wish]));
      const current = read();
      const next = current.filter((wish) => !remove.has(wish.id)).map((wish) => updates.get(wish.id) ?? wish);
      const seen = new Set(current.map((wish) => wish.id));
      next.push(...wishes.filter((wish) => !seen.has(wish.id) && !remove.has(wish.id)));
      const done = next.filter((wish) => wish.retried || wish.timedOut);
      const keep = new Set(done.slice(-KEPT_DONE_MOST).map((wish) => wish.id));
      write(next.filter((wish) => (!wish.retried && !wish.timedOut) || keep.has(wish.id)));
    });
  }

  return {
    record(wish: Omit<TrackedWish, 'waitSince' | 'retried' | 'retriedTo' | 'timedOut'>): void {
      withLedger(() => {
        const wishes = read();
        if (wishes.some((w) => w.id === wish.id)) return;
        wishes.push({ ...wish });
        write(wishes);
      });
    },

    hasPending(): boolean {
      try {
        return read().some((w) => !w.retried && !w.timedOut);
      } catch {
        return true; // unread ledger must not be treated as empty
      }
    },

    async sync(o: {
      readonly work: readonly RawWork[];
      readonly now: number;
      readonly isAway: () => Promise<boolean>;
      readonly start: (text: string, device: string, place?: string) => Promise<string>;
      readonly onRetried?: (device: string, sayId: string, runId: string) => void;
    }): Promise<void> {
      if (path) mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const lock = path ? await acquireLockAsync(`${path}.sync.lock`, { breakDeadHolder: true }) : undefined;
      try {
      const wishes = read();
      if (!wishes.length) return;
      let changed = false;
      const remove = new Set<string>();

      for (const wish of wishes) {
        if (wish.retried || wish.timedOut) {
          if (!o.work.some((w) => w.id === wish.id)) { remove.add(wish.id); changed = true; }
          continue;
        }
        const w = o.work.find((x) => x.id === wish.id);
        if (!w) {
          if (o.now - wish.createdAt > STALE_UNSEEN_MS) { remove.add(wish.id); changed = true; }
          continue;
        }
        if (w.status === 'planning' || w.status === 'running') continue;
        if (w.status === 'done' || w.why !== INTERNET_AWAY) {
          if (root && wish.waitSince !== undefined) guestWaitEnd(root, wish.id, o.now);
          remove.add(wish.id); changed = true; continue;
        }

        if (wish.waitSince === undefined) {
          if (root) guestWaitStart(root, wish.id, wish.createdAt, o.now);
          wish.waitSince = o.now;
          changed = true;
          saveChanges(wishes);
        }
        // source: 내부 문서 `MANUAL-time-and-windows-2026-08-02`
        const waitLimit = isWindowsComputer(wish.device) ? 24 * 60 * 60_000 : WISH_WAIT_LIMIT_MS;
        if (o.now - wish.waitSince >= waitLimit && !isWindowsComputer(wish.device)) {
          if (root) guestWaitEnd(root, wish.id, wish.waitSince + waitLimit);
          wish.timedOut = true;
          changed = true;
          continue;
        }
        if (await o.isAway()) continue;
        if (retrying.has(wish.id)) continue;
        retrying.add(wish.id);
        try {
          if (lock && !lock.stillHeld()) throw new Error('waiting wishes sync lock lost');
          if (root) guestWaitEnd(root, wish.id, o.now);
          wish.retried = true;
          saveChanges(wishes);
          const newId = await o.start(wish.text, wish.device, wish.place);
          wish.retriedTo = newId;
          changed = true;
          if (lock && !lock.stillHeld()) throw new Error('waiting wishes sync lock lost');
          saveChanges(wishes);
          o.onRetried?.(wish.device, wish.sayId, newId);
        } finally {
          retrying.delete(wish.id);
        }
      }

      if (changed) {
        if (lock && !lock.stillHeld()) throw new Error('waiting wishes sync lock lost');
        saveChanges(wishes, remove);
      }
      } finally {
        lock?.release();
      }
    },

    view(work: readonly RawWork[], now = Date.now()): RawWork[] {
      const wishes = read();
      if (!wishes.length) return [...work];
      const superseded = new Set(wishes.filter((w) => w.retriedTo).map((w) => w.id));
      const waiting = new Set(wishes.filter((w) => w.waitSince !== undefined && !w.retried && !w.timedOut).map((w) => w.id));
      const visible = work
        .filter((w) => !superseded.has(w.id))
        .map((w) => waiting.has(w.id) && w.status === 'failed' ? { ...w, status: 'planning' as const, why: undefined } : w);
      // source: 내부 문서 `MANUAL-time-and-windows-2026-08-02`
      const shortage = root && !hasRegisteredWindowsComputer(root)
        && wishes.filter((wish) => isWindowsComputer(wish.device) && wish.waitSince !== undefined && now - wish.waitSince > 24 * 60 * 60_000 && !wish.retried && !wish.timedOut).length >= 2;
      if (!shortage || visible.some((w) => w.id === WINDOWS_SHORTAGE_WORK_ID)) return visible;
      return [...visible, { id: WINDOWS_SHORTAGE_WORK_ID, text: WINDOWS_SHORTAGE_NOTIFICATION, status: 'failed' as const, why: WINDOWS_SHORTAGE_NOTIFICATION, start: now, summary: WINDOWS_SHORTAGE_NOTIFICATION, seats: [] }];
    },
  };
}

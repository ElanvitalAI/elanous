import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface TickProgress {
  pid: number;
  startedAt: number;
  phase: string;
  enteredAt: number;
  phases: Record<string, number>;
  sub?: unknown;
  observations?: Record<string, unknown>;
}

export function readTickRecord<T>(file: string): T | undefined {
  try { return JSON.parse(readFileSync(file, 'utf8')) as T; }
  catch { return undefined; }
}

export function writeTickRecord(file: string, row: unknown, writer = 'main', beforeCommit?: () => void): void {
  const tmp = `${file}.tmp.${process.pid}.${writer}`;
  writeFileSync(tmp, JSON.stringify(row));
  beforeCommit?.();
  renameSync(tmp, file);
}

/** FULL-ROUND-IS-WATCHED: a round that was cut also writes its report, so its `at` is not the end of a full round. The cut report carries this time
 *  instead: the end of the last full round, or the start of the cut one when no full round is known. */
export function lastFullRoundAt(report: string, startedAt: number): string {
  const last = readTickRecord<{ at?: string; fullAt?: string }>(report);
  return last?.fullAt ?? last?.at ?? new Date(startedAt).toISOString();
}

export function trackTick(home: string, startedAt: number, intervalMs: number, clock: () => number) {
  const file = join(home, 'tick-progress.json');
  const report = join(home, 'last-tick.json');
  const old = readTickRecord<TickProgress>(file);
  const last = readTickRecord<{ at: string; watchdogStartedAt?: number }>(report);
  let prevKilled: { phase: string; sub?: unknown; sec: number; collectedAt?: string } | undefined;
  const collectedAt = old?.observations?.collectedAt;
  if (old && Number.isSafeInteger(old.pid) && old.pid > 0 && typeof old.phase === 'string' && Number.isFinite(old.enteredAt)) {
    try { process.kill(old.pid, 0); }
    catch (err) {
      const lastAt = Date.parse(last?.at ?? '');
      if ((err as NodeJS.ErrnoException).code === 'ESRCH' &&
          (!Number.isFinite(lastAt) || old.enteredAt >= lastAt || last?.watchdogStartedAt === old.startedAt)) {
        prevKilled = { phase: old.phase, sub: old.sub, sec: Math.max(0, ((last?.watchdogStartedAt === old.startedAt ? lastAt : clock()) - old.enteredAt) / 1000), ...(typeof collectedAt === 'string' ? { collectedAt } : {}) };
      }
    }
  }
  let current: TickProgress | undefined;
  let writtenAt = -Infinity;
  return {
    file, report, prevKilled,
    get phase() { return current?.phase; },
    mark(phase: string, phases: Record<string, number>, sub?: unknown, observations?: Record<string, unknown>) {
      const now = clock();
      const same = current?.phase === phase;
      if (same && now - writtenAt < intervalMs) return;
      current = { pid: process.pid, startedAt, phase, enteredAt: same ? current!.enteredAt : now, phases, sub, observations };
      writeTickRecord(file, current);
      writtenAt = now;
    },
    clear() { rmSync(file, { force: true }); },
  };
}

export interface WatchdogInput {
  file: string;
  report: string;
  startedAt: number;
  deadlineMs: number;
  prevKilled?: ReturnType<typeof trackTick>['prevKilled'];
  state: SharedArrayBuffer;
}

export function startTickWatchdog(input: Omit<WatchdogInput, 'state'>) {
  const state = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const worker = new Worker(new URL('./watchdog.ts', import.meta.url), { type: 'module' });
  worker.postMessage({ ...input, state: state.buffer });
  return () => {
    // The deadline winner owns the final report. Keep this process alive until its write and exit.
    if (Atomics.compareExchange(state, 0, 0, 1) === 2) Atomics.wait(state, 0, 2);
    worker.terminate();
  };
}

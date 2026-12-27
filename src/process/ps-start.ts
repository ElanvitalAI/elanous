// Process start time read from ps — the exact-PID identity check shared by harness stop and the trigger tick lock.
// Kept in its own light module so a tick that only reads its own start time does not load the harness stop chain
// (TRIGGER-TICK-RUNNER-CHAIN-CUT · TRIGGER-TICK-LOCK-SPIRAL).
import { spawnSync } from 'node:child_process';
import { SPAWN_SYNC_MAX_BUFFER } from '../util/spawn-sync-output.js';

/** `pid.json` 의 `startedAt` 은 `Date.now() − uptime` 근삿값이다 — 이만큼의 차이는 같은 프로세스로 본다. */
export const START_TOLERANCE_MS = 5_000;

// A living process cannot change its own birth. Never cache another PID or an unsuccessful read.
let ownStartMs: number | undefined;

/** macOS·Linux 공통 — UTC 시작 시각과 상태를 같은 ps 관측에서 읽는다. */
export function psProcessStartMs(pid: number): number | null {
  if (pid === process.pid && ownStartMs !== undefined) return ownStartMs;
  const r = spawnSync('ps', ['-o', 'lstart=,stat=', '-p', String(pid)], {
    encoding: 'utf8', timeout: 5_000, env: { ...process.env, TZ: 'UTC' }, maxBuffer: SPAWN_SYNC_MAX_BUFFER,
  });
  if (r.status !== 0) return null;
  const match = /^\s*((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+\w+\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})\s+(\S+)\s*$/.exec(r.stdout);
  if (!match || match[2]!.startsWith('Z')) return null;
  const ms = Date.parse(`${match[1]!} GMT`);
  if (!Number.isFinite(ms)) return null;
  if (pid === process.pid) ownStartMs = ms;
  return ms;
}

// kit/single-flight — one expensive read per state root at a time, its result reused for a TTL, and a hard wall-clock cap.
// FED-SNAPSHOT-SINGLE-FLIGHT (대표 12-02 10:3x «부하가 너무 크네요»):
//   S: mshq (18 cores) ran at load ~100 with 21 `eln fed snapshot` processes alive at once — 14 children of the eln OP TUI,
//      5 orphans, 2 from a seat script; the oldest 2 h 44 m. Each walked every seat × board × PR with per-PR git (~800% git CPU).
//   C: the caller (`timeout 90 eln fed kpi`) gave up and called again; the child survived: SIGTERM is caught by the log sink's
//      flush handler (src/mss/logging/log-store.ts installExitHandlersOnce) and a JS handler never runs while a synchronous
//      spawnSync loop holds the thread — so «give up» left the work running and every retry added one more (load → slow →
//      retry → more load).
//   Q: how does a federation read stay one process, reuse its answer, and end on time whatever its caller does?
//   A: ① a lock file under the state root (pid ⊕ dead-holder and stale-lock reclaim · storage/file-lock) — a second caller
//      waits for the running one's result or gets the last one with its age; ② the result is reused for a TTL;
//      ③ a watchdog outside the JS thread (a tiny sh) sends TERM, then KILL after a grace, to the process and its children
//      at the hard deadline. The numbers are the caller's policy (src/fed-observe/fed-observe.yaml).
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { acquireLockSync } from '../../storage/file-lock.js';

export interface SingleFlightPolicy {
  /** a result younger than this is served without running */
  readonly ttlMs: number;
  /** a second caller waits this long for the running one's result */
  readonly waitMs: number;
  /** a lock older than this is reclaimed even when its pid is alive (a wedged holder) */
  readonly staleLockMs: number;
  /** poll interval while waiting */
  readonly pollMs: number;
}

export interface Cached<T> { readonly at: number; readonly value: T }

export type FlightResult<T> =
  | { readonly source: 'cache' | 'computed' | 'waited' | 'stale'; readonly value: T; readonly ageMs: number }
  | { readonly source: 'busy'; readonly value: null; readonly ageMs: null };

export interface SingleFlightIo {
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  /** take the lock or null when someone else holds it (throws only on a filesystem fault) */
  readonly tryLock: (lockPath: string, staleLockMs: number) => (() => void) | null;
}

export const liveSingleFlightIo: SingleFlightIo = {
  now: () => Date.now(),
  sleep: (ms) => new Promise(r => setTimeout(r, ms)),
  tryLock(lockPath, staleLockMs) {
    mkdirSync(dirname(lockPath), { recursive: true });
    try {
      // 3 tries ⊕ 5 ms: a dead or stale holder is reclaimed and retaken in the same call; a live one answers «held».
      return acquireLockSync(lockPath, { staleMs: staleLockMs, breakDeadHolder: true, maxTries: 3, retryBusyMs: 5 });
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('acquireLockSync: timed out')) return null;
      throw e;
    }
  },
};

/**
 * Run `compute` unless a fresh result exists or another process is already running it.
 * `read` = the persisted result (the compute is expected to persist what `read` returns) · null = none.
 */
export async function singleFlight<T>(
  lockPath: string,
  policy: SingleFlightPolicy,
  read: () => Cached<T> | null,
  compute: () => Promise<T> | T,
  io: SingleFlightIo = liveSingleFlightIo,
): Promise<FlightResult<T>> {
  const fresh = (): Cached<T> | null => {
    const c = safeRead(read);
    return c && io.now() - c.at < policy.ttlMs ? c : null;
  };
  const hit = fresh();
  if (hit) return { source: 'cache', value: hit.value, ageMs: Math.max(0, io.now() - hit.at) };
  const started = io.now();
  for (;;) {
    const release = io.tryLock(lockPath, policy.staleLockMs);
    if (release) {
      try {
        // A holder that finished between our read and our lock already wrote a fresh result.
        const again = fresh();
        if (again) return { source: 'waited', value: again.value, ageMs: Math.max(0, io.now() - again.at) };
        return { source: 'computed', value: await compute(), ageMs: 0 };
      } finally { release(); }
    }
    if (io.now() - started >= policy.waitMs) break;
    await io.sleep(policy.pollMs);
    const done = fresh();
    if (done) return { source: 'waited', value: done.value, ageMs: Math.max(0, io.now() - done.at) };
  }
  const last = safeRead(read);
  return last ? { source: 'stale', value: last.value, ageMs: Math.max(0, io.now() - last.at) } : { source: 'busy', value: null, ageMs: null };
}

function safeRead<T>(read: () => Cached<T> | null): Cached<T> | null {
  try { const c = read(); return c && Number.isFinite(c.at) ? c : null; } catch { return null; }
}

// ── ③ the hard deadline ────────────────────────────────────────────────────────────────────────────────────────────

// The watchdog: poll the target each second (exit when it is gone); at the deadline TERM the target ⊕ its direct children,
// wait the grace, then KILL whatever is left. Plain sh ⊕ ps ⊕ kill (no pkill: exact pids only). The watchdog is itself a
// child of the target — it leaves itself out of «children» (it TERMed itself first in the deadline test).
export const DEADLINE_WATCHDOG_SH = `p=$1; t=$2; g=$3; n=0
while [ "$n" -lt "$t" ]; do sleep 1; kill -0 "$p" 2>/dev/null || exit 0; n=$((n+1)); done
kids() { ps -Ao pid=,ppid= | awk -v p="$p" -v me="$$" '$2==p && $1!=me {print $1}'; }
for k in $(kids); do kill -TERM "$k" 2>/dev/null; done; kill -TERM "$p" 2>/dev/null
sleep "$g"
for k in $(kids); do kill -KILL "$k" 2>/dev/null; done
kill -0 "$p" 2>/dev/null && kill -KILL "$p" 2>/dev/null
exit 0`;

export interface DeadlineIo {
  readonly spawn: (cmd: string, args: readonly string[]) => Pick<ChildProcess, 'pid' | 'unref' | 'kill'>;
  readonly onExit: (fn: () => void) => void;
}
const liveDeadlineIo: DeadlineIo = {
  spawn: (cmd, args) => { const c = spawn(cmd, [...args], { stdio: 'ignore', detached: true }); c.on('error', () => {}); return c; },
  onExit: (fn) => { process.once('exit', fn); },
};

/**
 * Arm the hard deadline for this process: at `deadlineMs` it (and its direct children) get TERM, KILL after `graceMs`.
 * The watchdog ends with the process (exit hook ⊕ its own liveness poll). Returns the disarm function. Fail-open (no-op).
 */
export function armHardDeadline(deadlineMs: number, graceMs: number, pid: number = process.pid, io: DeadlineIo = liveDeadlineIo): () => void {
  if (!(deadlineMs > 0)) return () => {};
  try {
    const secs = Math.max(1, Math.ceil(deadlineMs / 1000));
    const grace = Math.max(1, Math.ceil(graceMs / 1000));
    const dog = io.spawn('/bin/sh', ['-c', DEADLINE_WATCHDOG_SH, 'fed-deadline', String(pid), String(secs), String(grace)]);
    dog.unref();
    let armed = true;
    const disarm = (): void => { if (!armed) return; armed = false; try { dog.kill('SIGKILL'); } catch { /* gone */ } };
    io.onExit(disarm);
    return disarm;
  } catch { return () => {}; }
}

// ELN-DEFUNCT-REAP (0.4.7 P1 · #40491 FU) — literal & synthetic E4 verification for exact-PID defunct child reaping.
// Verifies:
//   1. Structural exact-PID guard (waitpid(-1) / waitpid(0) refused; owned RunShell/Bash/FileEngine children never stolen).
//   2. Literal 100 real tool children (RunShell + Bash) with concurrent reaper → exact exit codes preserved & <defunct> = 0.
//   3. Real execInPlace (execve same PID) with pre-exec children (both with env handoff and old-binary upgrade) → <defunct> = 0.
//   4. Synthetic E4 2h compressed repetition (24 × 5m rounds, 100 real tool children + pre-exec handoffs) → <defunct> = 0.
import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  PRE_EXEC_CHILD_PIDS_ENV,
  _resetOwnedChildPidsForTesting,
  createDefunctReaper,
  formatPreExecChildPids,
  isOwnedChildPid,
  parseDirectChildrenPs,
  parsePreExecChildPids,
  preparePreExecReap,
  readDirectChildrenFromProc,
  reapExactPid,
  registerOwnedChildPid,
  type DirectChildSnapshot,
} from './defunct-reaper.js';
import { runShell } from '../shell-primitive/runtime.js';
import { dispatchBash } from '../skills/tools/index.js';

const REPO_ROOT = resolve(import.meta.dir, '../..');

/** Raw `ps -axo ppid,stat` zombie check equivalent to `ps -axo ppid,stat | awk '$1==<pid> && $2~/Z/'`. */
function rawZombieRowsFor(parentPid: number): string[] {
  const out = execFileSync('ps', ['-axo', 'ppid,stat'], { encoding: 'utf8' });
  return out
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => {
      const parts = line.split(/\s+/u);
      return Number(parts[0]) === parentPid && /Z/u.test(parts[1] ?? '');
    });
}

afterEach(() => {
  _resetOwnedChildPidsForTesting();
});

describe('ELN-DEFUNCT-REAP pure & structural invariants', () => {
  test('parseDirectChildrenPs extracts only direct children and detects Darwin/Linux Z states', () => {
    const sample = [
      '  PID  PPID STAT',
      '10001  5000 Z',
      '10002  5000 Z+',
      '10003  5000 Zs',
      '10004  5000 S+',
      '10005  9999 Z',
      ' 5000     1 Ss+',
    ].join('\n');
    expect(parseDirectChildrenPs(sample, 5000)).toEqual([
      { pid: 10001, stat: 'Z', zombie: true },
      { pid: 10002, stat: 'Z+', zombie: true },
      { pid: 10003, stat: 'Zs', zombie: true },
      { pid: 10004, stat: 'S+', zombie: false },
    ]);
  });

  test('parsePreExecChildPids & formatPreExecChildPids keep only unique positive integer PIDs', () => {
    expect(parsePreExecChildPids(' 42, -1, 0, abc, 42, 7 , 999 ')).toEqual([7, 42, 999]);
    expect(formatPreExecChildPids([99, -5, 0, 12, 99, NaN, 1.5])).toBe('12,99');
  });

  test('reapExactPid structurally refuses pid <= 0 (indiscriminate waitpid(-1)/waitpid(0) is impossible)', () => {
    expect(reapExactPid(0)).toBe('unsupported');
    expect(reapExactPid(-1)).toBe('unsupported');
    expect(reapExactPid(-9999)).toBe('unsupported');
    expect(reapExactPid(Number.NaN)).toBe('unsupported');
  });

  test('owned RunShell/Bash child PIDs are never reaped even if observed in Z state during sweep', () => {
    const reapedCalls: number[] = [];
    const release = registerOwnedChildPid(7001);
    expect(isOwnedChildPid(7001)).toBe(true);
    let now = 10_000;
    const mockTable = new Map<number, DirectChildSnapshot>([
      [7001, { pid: 7001, stat: 'Z', zombie: true }],
      [7002, { pid: 7002, stat: 'Z+', zombie: true }],
    ]);
    const reaper = createDefunctReaper({
      parentPid: 5000,
      env: { [PRE_EXEC_CHILD_PIDS_ENV]: '7001,7002' },
      readChildren: () => [...mockTable.values()],
      reapPid: (pid) => { reapedCalls.push(pid); mockTable.delete(pid); return 'reaped'; },
      now: () => now,
      orphanZombieGraceMs: 1_000,
    });
    const first = reaper.sweep(now);
    // 7001 is owned -> skipped unconditionally (even though it appeared in env, e.g. OS PID reuse).
    // 7002 is unowned pre-exec zombie -> reaped immediately by exact PID.
    expect(first.reaped).toEqual([7002]);
    expect(first.skippedOwned).toEqual([7001]);
    expect(reapedCalls).toEqual([7002]);

    // After grace passes while 7001 is STILL owned -> still skipped.
    now += 60_000;
    const second = reaper.sweep(now);
    expect(second.reaped).toEqual([]);
    expect(second.skippedOwned).toEqual([7001]);
    expect(reapedCalls).toEqual([7002]);

    // Once released, orphan two-observation grace applies before exact-PID reap.
    release();
    expect(isOwnedChildPid(7001)).toBe(false);
    const third = reaper.sweep(now);
    expect(third.reaped).toEqual([]);
    expect(third.observedOrphans).toEqual([7001]);
    now += 1_000;
    const fourth = reaper.sweep(now);
    expect(fourth.reaped).toEqual([7001]);
    expect(reapedCalls).toEqual([7002, 7001]);
    reaper.stop();
  });

  test('preparePreExecReap reaps existing zombies and carries only live direct children into env', () => {
    const reaped: number[] = [];
    const nextEnv = preparePreExecReap(
      { PATH: '/usr/bin', [PRE_EXEC_CHILD_PIDS_ENV]: '111,222' },
      {
        parentPid: 5000,
        readChildren: () => [
          { pid: 111, stat: 'Z', zombie: true },
          { pid: 222, stat: 'S+', zombie: false },
          { pid: 333, stat: 'S', zombie: false },
          { pid: 444, stat: 'Z+', zombie: true },
        ],
        reapPid: (pid) => { reaped.push(pid); return 'reaped'; },
      },
    );
    expect(reaped).toEqual([111, 444]);
    expect(nextEnv[PRE_EXEC_CHILD_PIDS_ENV]).toBe('222,333');
    expect(nextEnv.PATH).toBe('/usr/bin');
  });
});

describe('ELN-DEFUNCT-REAP literal & synthetic E4 process verification', () => {
  test('literal: 100 real tool children (RunShell + Bash) finish with exact exit codes and 0 <defunct> children', async () => {
    const reaper = createDefunctReaper({
      intervalMs: 50,
      followupDelaysMs: [25],
      orphanZombieGraceMs: 100,
    });
    reaper.start();
    try {
      const expectedCodes = [0, 1, 7, 42] as const;
      const runShellResults: Array<{ want: number; got: number | null }> = [];
      const bashResults: Array<{ want: number; got: number | null }> = [];
      // 50 RunShell + 50 Bash = 100 real tool children (batched in groups of 10 for fast deterministic finish).
      for (let batch = 0; batch < 5; batch++) {
        const rsBatch = await Promise.all(
          Array.from({ length: 10 }, (_, idx) => {
            const want = expectedCodes[(batch * 10 + idx) % expectedCodes.length]!;
            return runShell({
              command: ['/bin/sh', '-c', `exit ${want}`],
              cwd: tmpdir(),
              approval: 'none',
              sandbox: 'off',
              timeoutMs: 10_000,
            }).then((r) => ({ want, got: r.exitCode }));
          }),
        );
        runShellResults.push(...rsBatch);

        const bashBatch = await Promise.all(
          Array.from({ length: 10 }, (_, idx) => {
            const want = expectedCodes[(batch * 10 + idx) % expectedCodes.length]!;
            return dispatchBash(
              { command: `exit ${want}` },
              { cwd: tmpdir(), maxTimeoutMs: 10_000, sandbox: 'off' },
            ).then((r) => ({ want, got: r.exitCode }));
          }),
        );
        bashResults.push(...bashBatch);
      }

      expect(runShellResults.length + bashResults.length).toBe(100);
      expect(runShellResults.every((r) => r.got === r.want)).toBe(true);
      expect(bashResults.every((r) => r.got === r.want)).toBe(true);
      reaper.sweep();
      expect(rawZombieRowsFor(process.pid)).toEqual([]);
    } finally {
      reaper.stop();
    }
  }, 60_000);

  test('literal: real execInPlace (execve same PID) with live pre-exec children reaps all to 0 <defunct> (env handoff & old-binary boot snapshot)', async () => {
    if (process.platform === 'win32') return;
    const dir = mkdtempSync(join(tmpdir(), 'eln-defunct-exec-'));
    try {
      const reaperMod = join(REPO_ROOT, 'src/tui/defunct-reaper.ts');
      const execMod = join(REPO_ROOT, 'src/tui/exec-in-place.ts');
      const postScript = join(dir, 'post-exec.ts');
      writeFileSync(postScript, `
import { execFileSync } from 'node:child_process';
import { createDefunctReaper, PRE_EXEC_CHILD_PIDS_ENV } from ${JSON.stringify(reaperMod)};

function zombies() {
  const out = execFileSync('ps', ['-axo', 'ppid,stat'], { encoding: 'utf8' });
  return out.split('\\n').map(l => l.trim()).filter(l => {
    const p = l.split(/\\s+/u);
    return Number(p[0]) === process.pid && /Z/u.test(p[1] ?? '');
  });
}

const reaped: number[] = [];
const reaper = createDefunctReaper({
  intervalMs: 40,
  followupDelaysMs: [40, 120, 250],
  orphanZombieGraceMs: 100,
  onReaped: (pids) => reaped.push(...pids),
});
const preExecInitial = [...reaper.preExecPids];
reaper.start();
await new Promise((r) => setTimeout(r, 450));
reaper.sweep();
const after = zombies();
reaper.stop();
console.log(JSON.stringify({
  pid: process.pid,
  beforePid: Number(process.env.BEFORE_EXEC_PID || '0'),
  hadEnvHandoff: Boolean(process.env[PRE_EXEC_CHILD_PIDS_ENV]),
  preExecInitialCount: preExecInitial.length,
  reapedCount: reaped.length,
  defunctAfter: after.length,
  rawZombies: after,
}));
`);

      // Case 1: execInPlace (sets ELANOUS_PRE_EXEC_CHILD_PIDS automatically)
      const preScript1 = join(dir, 'pre-exec-handoff.ts');
      writeFileSync(preScript1, `
import { execInPlace } from ${JSON.stringify(execMod)};
for (let i = 0; i < 6; i++) {
  Bun.spawn(['/bin/sh', '-c', 'sleep 0.12'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
}
const env: Record<string, string> = {};
for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') env[k] = v;
env.BEFORE_EXEC_PID = String(process.pid);
const err = execInPlace([process.execPath, ${JSON.stringify(postScript)}], env);
console.error('execInPlace failed:', err);
process.exit(2);
`);
      const out1 = execFileSync(process.execPath, [preScript1], { encoding: 'utf8', timeout: 15_000 }).trim();
      const res1 = JSON.parse(out1.split('\n').at(-1)!) as {
        pid: number; beforePid: number; hadEnvHandoff: boolean; preExecInitialCount: number; reapedCount: number; defunctAfter: number; rawZombies: string[];
      };
      expect(res1.pid).toBe(res1.beforePid);
      expect(res1.hadEnvHandoff).toBe(true);
      expect(res1.preExecInitialCount).toBeGreaterThanOrEqual(6);
      expect(res1.reapedCount).toBeGreaterThanOrEqual(6);
      expect(res1.defunctAfter).toBe(0);
      expect(res1.rawZombies).toEqual([]);

      // Case 2: Old-binary upgrade (raw execve WITHOUT ELANOUS_PRE_EXEC_CHILD_PIDS — boot snapshot must catch & reap all)
      const preScript2 = join(dir, 'pre-exec-legacy.ts');
      writeFileSync(preScript2, `
import { dlopen, FFIType, ptr } from 'bun:ffi';
for (let i = 0; i < 4; i++) {
  Bun.spawn(['/bin/sh', '-c', 'sleep 0.12'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
}
const lib = dlopen(process.platform === 'darwin' ? 'libc.dylib' : 'libc.so.6', {
  execve: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
});
const keep: Uint8Array[] = [];
const cstr = (t: string) => { const b = new TextEncoder().encode(t + '\\0'); keep.push(b); return b; };
const tbl = (xs: string[]) => { const p = new BigUint64Array(xs.length + 1); xs.forEach((x, i) => p[i] = BigInt(ptr(cstr(x)))); return p; };
const envObj: Record<string, string> = {};
for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string' && k !== 'ELANOUS_PRE_EXEC_CHILD_PIDS') envObj[k] = v;
envObj.BEFORE_EXEC_PID = String(process.pid);
const argv = [process.execPath, ${JSON.stringify(postScript)}];
const env = Object.entries(envObj).map(([k, v]) => k + '=' + v);
lib.symbols.execve(ptr(cstr(argv[0]!)), ptr(tbl(argv)), ptr(tbl(env)));
process.exit(2);
`);
      const out2 = execFileSync(process.execPath, [preScript2], { encoding: 'utf8', timeout: 15_000 }).trim();
      const res2 = JSON.parse(out2.split('\n').at(-1)!) as {
        pid: number; beforePid: number; hadEnvHandoff: boolean; preExecInitialCount: number; reapedCount: number; defunctAfter: number; rawZombies: string[];
      };
      expect(res2.pid).toBe(res2.beforePid);
      expect(res2.hadEnvHandoff).toBe(false);
      expect(res2.preExecInitialCount).toBeGreaterThanOrEqual(4);
      expect(res2.reapedCount).toBeGreaterThanOrEqual(4);
      expect(res2.defunctAfter).toBe(0);
      expect(res2.rawZombies).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  test('synthetic E4: 2h compressed TUI load (24 × 5m rounds, 100 tool children + simulated pre-execve handoffs) → 0 <defunct>', async () => {
    const ROUNDS = 24; // 24 × 5m = 120m (2h compressed)
    const FIVE_MIN_MS = 5 * 60_000;
    let simNow = 1_700_000_000_000;

    // Virtual pre-exec zombie simulation across 12 restart waves (2h compressed).
    const simChildren = new Map<number, DirectChildSnapshot>();
    const simReaped: number[] = [];
    const simReaper = createDefunctReaper({
      parentPid: 9000,
      env: {},
      readChildren: () => [...simChildren.values()],
      reapPid: (pid) => {
        simChildren.delete(pid);
        simReaped.push(pid);
        return 'reaped';
      },
      now: () => simNow,
      orphanZombieGraceMs: 5_000,
    });

    // Live reaper running over real tool children spawned during the 24 compressed rounds.
    const liveReaper = createDefunctReaper({
      intervalMs: 100,
      followupDelaysMs: [25],
      orphanZombieGraceMs: 200,
    });
    liveReaper.start();
    try {
      let realChildren = 0;
      const codes = [0, 3, 17, 42] as const;
      for (let round = 0; round < ROUNDS; round++) {
        const count = round < 4 ? 5 : 4; // 4×5 + 20×4 = 100 real tool children
        const batch = await Promise.all(
          Array.from({ length: count }, (_, idx) => {
            const want = codes[(round + idx) % codes.length]!;
            return runShell({
              command: ['/bin/sh', '-c', `exit ${want}`],
              cwd: tmpdir(),
              approval: 'none',
              sandbox: 'off',
              timeoutMs: 10_000,
            }).then((r) => ({ want, got: r.exitCode }));
          }),
        );
        expect(batch.every((b) => b.got === b.want)).toBe(true);
        realChildren += batch.length;

        // Every 2 rounds (10 virtual min), simulate an unowned zombie appearing and being reaped cleanly after grace.
        if (round % 2 === 0) {
          const fakePid = 30_000 + round;
          simChildren.set(fakePid, { pid: fakePid, stat: 'Z+', zombie: true });
          simReaper.sweep(simNow);
          simNow += 10_000;
          simReaper.sweep(simNow);
        }
        simNow += FIVE_MIN_MS;
      }

      expect(realChildren).toBe(100);
      expect(simReaped.length).toBe(12);
      expect(simChildren.size).toBe(0);
      liveReaper.sweep();
      expect(rawZombieRowsFor(process.pid)).toEqual([]);
    } finally {
      liveReaper.stop();
      simReaper.stop();
    }
  }, 60_000);
});

// ELN-TUI-TYPING-LATENCY — Linux reads its children from /proc instead of a synchronous `ps -ax` of the whole host.
describe('readDirectChildrenFromProc', () => {
  test('lists children of every thread with their state; a zombie is Z; a vanished child is skipped', () => {
    const proc = mkdtempSync(join(tmpdir(), 'fake-proc-'));
    try {
      mkdirSync(join(proc, '100', 'task', '100'), { recursive: true });
      mkdirSync(join(proc, '100', 'task', '101'), { recursive: true });
      writeFileSync(join(proc, '100', 'task', '100', 'children'), '205 201 ');
      writeFileSync(join(proc, '100', 'task', '101', 'children'), '203\n');
      mkdirSync(join(proc, '201')); writeFileSync(join(proc, '201', 'stat'), '201 (sleep) S 100 1 1');
      mkdirSync(join(proc, '205')); writeFileSync(join(proc, '205', 'stat'), '205 (odd ) name) Z 100 1 1');
      // 203 has no stat: it was reaped between the reads
      expect(readDirectChildrenFromProc(100, proc)).toEqual([
        { pid: 201, stat: 'S', zombie: false },
        { pid: 205, stat: 'Z', zombie: true },
      ]);
    } finally {
      rmSync(proc, { recursive: true, force: true });
    }
  });

  test('no children files (kernel without CONFIG_PROC_CHILDREN) → null, so the ps read runs', () => {
    const proc = mkdtempSync(join(tmpdir(), 'fake-proc-'));
    try {
      mkdirSync(join(proc, '100', 'task', '100'), { recursive: true });
      expect(readDirectChildrenFromProc(100, proc)).toBeNull();
    } finally {
      rmSync(proc, { recursive: true, force: true });
    }
  });
});

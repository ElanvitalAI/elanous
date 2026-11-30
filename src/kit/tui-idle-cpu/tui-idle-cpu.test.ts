import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  evaluateFleetIdleCpu,
  evaluateSinglePidIdleCpu,
  loadTuiIdleCpuPolicy,
  measureIdleProcessWithCpuProf,
  parseCpuProfileTopFunctions,
  parsePsCpuTimeSeconds,
  type FleetIdleSeatSample,
} from './index.js';

describe('ELN-TUI-IDLE-CPU-SPIN kit', () => {
  test('loads policy knobs from graphs/policies/tui-idle-cpu.yaml', () => {
    const policy = loadTuiIdleCpuPolicy();
    expect(policy.singlePid.observeSeconds).toBe(60);
    expect(policy.singlePid.maxCpuDeltaSeconds).toBe(1);
    expect(policy.fleetIdle.seatCount).toBe(10);
    expect(policy.fleetIdle.maxTotalCpuPercent).toBe(50);
  });

  test('parses ps cputime formats and extracts top file:line hot functions from .cpuprofile JSON', () => {
    expect(parsePsCpuTimeSeconds('0:00.42')).toBeCloseTo(0.42, 4);
    expect(parsePsCpuTimeSeconds('12:34.56')).toBeCloseTo(754.56, 4);
    expect(parsePsCpuTimeSeconds('01:02:03')).toBe(3723);
    expect(parsePsCpuTimeSeconds('1-00:00:10')).toBe(86410);
    expect(parsePsCpuTimeSeconds('')).toBeNull();

    const profile = JSON.stringify({
      nodes: [
        { id: 1, hitCount: 0, callFrame: { functionName: '(root)', url: '', lineNumber: -1, columnNumber: -1 } },
        { id: 2, hitCount: 40, callFrame: { functionName: 'refreshSidetabRows', url: 'src/tui/entry.ts', lineNumber: 2700, columnNumber: 4 } },
        { id: 3, hitCount: 10, callFrame: { functionName: 'wrapLogLines', url: 'src/tui/chat/log-view.ts', lineNumber: 147, columnNumber: 2 } },
      ],
    });
    const top = parseCpuProfileTopFunctions(profile, 2);
    expect(top).toEqual([
      { functionName: 'refreshSidetabRows', file: 'src/tui/entry.ts', line: 2701, column: 5, location: 'src/tui/entry.ts:2701', hits: 40, share: 0.8 },
      { functionName: 'wrapLogLines', file: 'src/tui/chat/log-view.ts', line: 148, column: 3, location: 'src/tui/chat/log-view.ts:148', hits: 10, share: 0.2 },
    ]);
  });

  test('failure path 1: 10 simultaneous idle seats exceeding 50% CPU sum fails; <= 50% passes; < 10 is unmeasured', () => {
    const policy = loadTuiIdleCpuPolicy();
    const makeSeats = (cpuPercent: number, count: number): FleetIdleSeatSample[] =>
      Array.from({ length: count }, (_, idx) => ({
        seat: `HAND-${String(idx + 1).padStart(2, '0')}`,
        pid: 10000 + idx,
        cpuPercent,
        cpuTime: '0:01.20',
        idle: true,
      }));

    const passing = evaluateFleetIdleCpu(makeSeats(1.2, 10), policy);
    expect(passing.verdict).toBe('PASS');
    expect(passing.totalCpuPercent).toBe(12);

    const exceeded = evaluateFleetIdleCpu(makeSeats(6.2, 10), policy);
    expect(exceeded.verdict).toBe('FAIL');
    expect(exceeded.reason).toBe('fleet-cpu-sum-exceeded');
    expect(exceeded.totalCpuPercent).toBe(62);

    const insufficient = evaluateFleetIdleCpu(makeSeats(0.5, 9), policy);
    expect(insufficient.verdict).toBe('UNMEASURED');
    expect(insufficient.reason).toBe('insufficient-idle-seats');
  });

  test('failure paths 2 & 3: detects post-restart CPU > 1s, TUI hang/exit, and profile write failure', () => {
    const policy = loadTuiIdleCpuPolicy();
    const hot = [{ functionName: '(idle)', file: 'src/tui/entry.ts', line: 2685, column: 1, location: 'src/tui/entry.ts:2685', hits: 10, share: 1 }];
    const base = {
      pid: 4242,
      wallSeconds: 60,
      cpuSecondsBefore: 1.0,
      cpuSecondsAfter: 1.35,
      alive: true,
      responsive: true,
      profilePath: '/tmp/sample.cpuprofile',
      fixLocation: 'src/tui/entry.ts:2685,4284',
      topFunctions: hot,
    };

    expect(evaluateSinglePidIdleCpu(base, policy)).toMatchObject({ verdict: 'PASS', reason: 'ok', cpuDeltaSeconds: 0.35 });
    expect(evaluateSinglePidIdleCpu({ ...base, cpuSecondsAfter: 2.45 }, policy)).toMatchObject({
      verdict: 'FAIL',
      reason: 'cpu-delta-exceeded',
      cpuDeltaSeconds: 1.45,
    });
    expect(evaluateSinglePidIdleCpu({ ...base, responsive: false }, policy)).toMatchObject({
      verdict: 'FAIL',
      reason: 'tui-hung-or-exited',
    });
    expect(evaluateSinglePidIdleCpu({ ...base, alive: false }, policy)).toMatchObject({
      verdict: 'FAIL',
      reason: 'tui-hung-or-exited',
    });
    expect(evaluateSinglePidIdleCpu({ ...base, profilePath: null, profileWriteError: 'EACCES: read-only' }, policy)).toMatchObject({
      verdict: 'UNMEASURED',
      reason: 'profile-write-failed',
      profileWriteError: 'EACCES: read-only',
    });
  });

  test('real bun --cpu-prof child produces a valid profile receipt and fails closed when profile write fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tui-idle-cpu-real-'));
    try {
      const idleScript = join(dir, 'idle-loop.ts');
      writeFileSync(idleScript, [
        'const timer = setInterval(() => {}, 500);',
        'process.on("SIGINT", () => { clearInterval(timer); process.exit(0); });',
        'process.on("SIGTERM", () => { clearInterval(timer); process.exit(0); });',
      ].join('\n'));
      const profileDir = join(dir, 'profiles');
      const passReceipt = await measureIdleProcessWithCpuProf({
        scriptArgs: [idleScript],
        cwd: dir,
        observeMs: 600,
        profileDir,
        fixLocation: 'src/tui/entry.ts:2685,4284',
      });
      expect(passReceipt.verdict).toBe('PASS');
      expect(passReceipt.alive).toBe(true);
      expect(passReceipt.cpuDeltaSeconds).toBeLessThanOrEqual(passReceipt.maxCpuDeltaSeconds);
      expect(passReceipt.profilePath).not.toBeNull();
      expect(existsSync(passReceipt.profilePath!)).toBe(true);
      expect(passReceipt.topFunctions.length).toBeGreaterThan(0);

      // Inject profile write failure: pass an existing regular file path as profileDir so mkdir fails.
      const blockingFile = join(dir, 'not-a-dir');
      writeFileSync(blockingFile, 'occupied');
      const failedWriteReceipt = await measureIdleProcessWithCpuProf({
        scriptArgs: [idleScript],
        cwd: dir,
        observeMs: 200,
        profileDir: blockingFile,
        fixLocation: 'src/tui/entry.ts:2685,4284',
      });
      expect(failedWriteReceipt.verdict).toBe('UNMEASURED');
      expect(failedWriteReceipt.reason).toBe('profile-write-failed');
      expect(failedWriteReceipt.profilePath).toBeNull();
      expect(failedWriteReceipt.profileWriteError).toBeTruthy();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

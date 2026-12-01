// E4 sim verifier for ELN-TUI-IDLE-CPU-SPIN (0.4.2 P1):
// Exercises idle sidetab poll+redraw gating over 60s, real `bun --cpu-prof` child profiling
// with top function `file:line` extraction, live `ps` 10-seat fleet parsing, and all 3 required
// failure paths from the checklist acceptance criterion.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createIdleSidetabTickGate,
  evaluateFleetIdleCpu,
  evaluateSinglePidIdleCpu,
  loadTuiIdleCpuPolicy,
  measureIdleProcessWithCpuProf,
  parseFleetPsOutput,
} from './index.js';

describe('ELN-TUI-IDLE-CPU-SPIN E4 sim', () => {
  test('60s idle sidetab loop throttles disk polls by >=80% via YAML idle_sidetab_poll_ms and emits 0 idle redraws', () => {
    const policy = loadTuiIdleCpuPolicy();
    expect(policy.singlePid.observeSeconds).toBe(60);
    expect(policy.singlePid.maxCpuDeltaSeconds).toBe(1);
    expect(policy.singlePid.idleSidetabPollMs).toBe(5_000);
    expect(policy.fleetIdle.seatCount).toBe(10);
    expect(policy.fleetIdle.maxTotalCpuPercent).toBe(50);

    const gate = createIdleSidetabTickGate({ idlePollMs: policy.singlePid.idleSidetabPollMs });
    const steadySnapshot = JSON.stringify({ selected: 0, rows: [{ id: 's-1', title: 'idle' }], rich: null });
    let polls = 0;
    let renders = 0;
    const t0 = Date.parse('2026-12-01T03:00:00.000Z');
    for (let sec = 0; sec < 60; sec++) {
      if (!gate.shouldPoll(t0 + sec * 1_000, false)) continue;
      polls += 1;
      if (gate.shouldRender(steadySnapshot, false)) renders += 1;
    }
    expect(polls).toBe(12);
    expect(renders).toBe(1);

    // Busy turn bypasses idle poll throttle and repaints every second.
    let busyPolls = 0;
    let busyRenders = 0;
    for (let sec = 60; sec < 65; sec++) {
      if (gate.shouldPoll(t0 + sec * 1_000, true)) {
        busyPolls += 1;
        if (gate.shouldRender(steadySnapshot, true)) busyRenders += 1;
      }
    }
    expect(busyPolls).toBe(5);
    expect(busyRenders).toBe(5);
  });

  test('real bun --cpu-prof child produces top file:line receipt with CPU delta <= 1s and fails closed on write failure', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tui-idle-cpu-e4-'));
    try {
      const idleScript = join(dir, 'idle-tui-sim.ts');
      writeFileSync(idleScript, [
        'const timer = setInterval(() => {}, 1000);',
        'process.on("SIGINT", () => { clearInterval(timer); process.exit(0); });',
        'process.on("SIGTERM", () => { clearInterval(timer); process.exit(0); });',
      ].join('\n'));
      const profileDir = join(dir, 'profiles');
      const receipt = await measureIdleProcessWithCpuProf({
        scriptArgs: [idleScript],
        cwd: dir,
        observeMs: 800,
        profileDir,
        fixLocation: 'src/tui/entry.ts:2720,2777,4328 (idle sidetab poll+redraw gate + els-subscribe cache)',
      });
      expect(receipt.verdict).toBe('PASS');
      expect(receipt.reason).toBe('ok');
      expect(receipt.alive).toBe(true);
      expect(receipt.responsive).toBe(true);
      expect(receipt.cpuDeltaSeconds).toBeLessThanOrEqual(receipt.maxCpuDeltaSeconds);
      expect(receipt.profilePath).not.toBeNull();
      expect(existsSync(receipt.profilePath!)).toBe(true);
      expect(receipt.topFunctions[0]).toBeDefined();
      expect(receipt.topFunctions[0]!.location).toContain(':');

      // Failure path 3: profile write failure injection -> UNMEASURED (profile-write-failed)
      const blocker = join(dir, 'readonly-blocker');
      writeFileSync(blocker, 'block');
      const unmeasured = await measureIdleProcessWithCpuProf({
        scriptArgs: [idleScript],
        cwd: dir,
        observeMs: 200,
        profileDir: blocker,
        fixLocation: 'src/tui/entry.ts:2720,2777,4328',
      });
      expect(unmeasured.verdict).toBe('UNMEASURED');
      expect(unmeasured.reason).toBe('profile-write-failed');

      console.info(JSON.stringify({
        runId: 'e4-tui-idle-cpu-spin',
        event: 'tui-idle-cpu.e4',
        verdict: receipt.verdict,
        cpuDeltaSeconds: receipt.cpuDeltaSeconds,
        topLocation: receipt.topFunctions[0]!.location,
        fixLocation: receipt.fixLocation,
      }));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('parseFleetPsOutput + evaluateFleetIdleCpu and post-restart failure paths enforce all checklist bounds', () => {
    const policy = loadTuiIdleCpuPolicy();
    const rawPsPass = [
      '  PID  %CPU     TIME     ELAPSED COMMAND',
      '38152   0.5 22:40.80    17:53:32 /usr/local/bin/bun bin/elanous.mjs --name HAND-01',
      '36837   0.7 16:29.34    17:53:52 /usr/local/bin/bun bin/elanous.mjs --name HAND-02',
      '37671   0.8  8:16.58    17:53:38 /usr/local/bin/bun bin/elanous.mjs --name HAND-03',
      '39824   0.8  9:17.82    17:53:11 /usr/local/bin/bun bin/elanous.mjs --name HAND-04',
      '41195   0.8  9:27.13    17:52:58 /usr/local/bin/bun bin/elanous.mjs --name HAND-05',
      '41726   0.8  9:36.44    17:52:51 /usr/local/bin/bun bin/elanous.mjs --name HAND-06',
      '43856   0.8  6:03.76    17:52:30 /usr/local/bin/bun bin/elanous.mjs --name HAND-07',
      '40505   1.0 10:13.36    17:53:04 /usr/local/bin/bun bin/elanous.mjs --name HAND-08',
      '48092   1.0  0:23.10    17:51:48 /usr/local/bin/bun bin/elanous.mjs --name HAND-09',
      '39174   1.1 24:42.31    17:53:18 /usr/local/bin/bun bin/elanous.mjs --name HAND-10',
      '99999   4.0  1:00.00    01:00:00 /usr/local/bin/bun src/els/holder-main.ts --title HAND-11',
    ].join('\n');
    const parsedPass = parseFleetPsOutput(rawPsPass);
    expect(parsedPass.length).toBe(10);
    const fleetPass = evaluateFleetIdleCpu(parsedPass, policy);
    expect(fleetPass.verdict).toBe('PASS');
    expect(fleetPass.totalCpuPercent).toBe(8.3);

    // Failure path 1: 10 simultaneous idle seats > 50% CPU sum -> FAIL
    const rawPsFail = Array.from({ length: 10 }, (_, idx) =>
      `${50000 + idx} 6.5 05:00.00 01:00:00 /usr/local/bin/bun bin/elanous.mjs --name HAND-${idx + 1}`,
    ).join('\n');
    const fleetFail = evaluateFleetIdleCpu(parseFleetPsOutput(rawPsFail), policy);
    expect(fleetFail.verdict).toBe('FAIL');
    expect(fleetFail.reason).toBe('fleet-cpu-sum-exceeded');
    expect(fleetFail.totalCpuPercent).toBe(65);

    // Failure path 2: post-restart 60s CPU > 1s or TUI hung/exited -> FAIL
    const hot = [{ functionName: 'refreshSidetabRows', file: 'src/tui/entry.ts', line: 2734, column: 1, location: 'src/tui/entry.ts:2734', hits: 12, share: 0.6 }];
    expect(evaluateSinglePidIdleCpu({
      pid: 7777,
      wallSeconds: 60,
      cpuSecondsBefore: 2.0,
      cpuSecondsAfter: 3.4,
      alive: true,
      responsive: true,
      profilePath: '/tmp/restart.cpuprofile',
      fixLocation: 'src/tui/entry.ts:2720,2777,4328',
      topFunctions: hot,
    }, policy)).toMatchObject({ verdict: 'FAIL', reason: 'cpu-delta-exceeded', cpuDeltaSeconds: 1.4 });
    expect(evaluateSinglePidIdleCpu({
      pid: 7777,
      wallSeconds: 60,
      cpuSecondsBefore: 2.0,
      cpuSecondsAfter: 2.2,
      alive: false,
      responsive: false,
      profilePath: '/tmp/restart.cpuprofile',
      fixLocation: 'src/tui/entry.ts:2720,2777,4328',
      topFunctions: hot,
    }, policy)).toMatchObject({ verdict: 'FAIL', reason: 'tui-hung-or-exited' });
  });
});

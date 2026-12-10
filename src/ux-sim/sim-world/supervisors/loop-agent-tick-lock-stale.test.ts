import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { probeTickLockStaleBaseline, simWorldScenarios } from './loop-agent-tick-lock-stale.js';

test(
  'LOOP-AGENT-TICK-LOCK-STALE-1 reproduces stalled brain holding lock without degraded last-tick or recovery',
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'loop-tick-lock-stale-'));
    const simDir = mkdtempSync(join(tmpdir(), 'loop-tick-lock-simcli-'));
    try {
      expect(simWorldScenarios.map((scene) => scene.id)).toEqual([
        'LOOP-AGENT-TICK-LOCK-STALE-BASELINE',
      ]);

      const verdict = await probeTickLockStaleBaseline(home, 1);
      console.log(JSON.stringify({ baselineVerdict: verdict }));

      expect(verdict.degradedLastTickWrittenOnStall).toBe(false);
      expect(verdict.nextTickRanAfterStall).toBe(false);
      expect(verdict.secondSkipped).toBe(true);
      expect(verdict.secondStaleFlag).toBe(true);
      expect(verdict.secondAgeSec).toBe(1260);
      expect(verdict.staleAlertCount).toBe(1);
      expect(verdict.c1Verdict).toBe('red');
      expect(verdict.e1YoungSkipNotStale).toBe(true);
      expect(verdict.e1NormalAfterReleaseRan).toBe(true);
      expect(verdict.e1Verdict).toBe('green');

      const simResult = await simCli(
        ['sim', 'world', 'run', 'supervisors', '--only', 'LOOP-AGENT-TICK-LOCK-STALE-BASELINE', '--seed', '1', '--engine', 'both', '--config-dir', simDir],
        { mode: 'spawn', stateRoot: simDir, configRoot: simDir, allowPaths: [['sim', 'world', 'run']], timeoutMs: 90_000 }, // 출처: 내부 문서 `ELAN-ORGANS` · CLI 실측 14s (여유 상한)
      );
      expect(simResult.exitCode, `${simResult.stdout}\n${simResult.stderr}`).toBe(0);
      const parsed = JSON.parse(simResult.stdout) as {
        ok: boolean;
        counts: { pass: number; xfail: number; regression: number };
      };
      expect(parsed.ok).toBe(true);
      expect(parsed.counts.pass).toBe(0);
      expect(parsed.counts.xfail).toBe(2);
      expect(parsed.counts.regression).toBe(0);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(simDir, { recursive: true, force: true });
    }
  },
  120_000,
);

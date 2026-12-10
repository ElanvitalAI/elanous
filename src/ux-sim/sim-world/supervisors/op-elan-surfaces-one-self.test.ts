import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { probeSurfacesBaseline, simWorldScenarios } from './op-elan-surfaces-one-self.js';

test(
  'OP-ELAN-SURFACES-ONE-SELF-1 prints origin/main C1/E1 baseline verdict via real entrypoints and simCli',
  async () => {
    const configDir = mkdtempSync(join(tmpdir(), 'op-surfaces-baseline-'));
    const simDir = mkdtempSync(join(tmpdir(), 'op-surfaces-simcli-'));
    try {
      expect(simWorldScenarios.map((scene) => scene.id)).toEqual([
        'OP-ELAN-SURFACES-ONE-SELF-BASELINE',
      ]);

      const verdict = await probeSurfacesBaseline(configDir, 1);
      console.log(JSON.stringify({ baselineVerdict: verdict }));

      expect(verdict.crownSurfaceCount).toBe(3);
      expect(verdict.crownLedgerRowCount).toBe(3);
      expect(verdict.crownReportTargetSurfaces).toEqual([]);
      expect(verdict.missingOpSubcommands).toEqual(['inbox', 'brief', 'prescribe', 'directive']);
      expect(verdict.c1Verdict).toBe('red');
      expect(verdict.e1Verdict).toBe('green');
      expect(verdict.e1OutOfConditionUnchanged).toBe(true);
      expect(verdict.purposeExitCode).toBe(0);
      expect(verdict.routineRow).toEqual({
        decision: 'direct',
        grade: 'info',
        owner: 'TRAIN-MANAGER',
        forwardedFrom: 'OP',
        reason: 'over-budget',
      });

      const simResult = await simCli(
        ['sim', 'world', 'run', 'supervisors', '--only', 'OP-ELAN-SURFACES-ONE-SELF-BASELINE', '--seed', '1', '--engine', 'both', '--config-dir', simDir],
        { mode: 'spawn', stateRoot: simDir, configRoot: simDir, allowPaths: [['sim', 'world', 'run']], timeoutMs: 90_000 }, // 출처: 내부 문서 `ELAN-COORDINATOR` · 실측 14s (부하 시 여유 상한)
      );
      expect(simResult.exitCode, `${simResult.stdout}\n${simResult.stderr}`).toBe(0);
      const parsed = JSON.parse(simResult.stdout) as {
        ok: boolean;
        counts: { pass: number; xfail: number; regression: number; wrongReasonRed?: number };
      };
      expect(parsed.ok).toBe(true);
      expect(parsed.counts.pass).toBe(0);
      expect(parsed.counts.xfail).toBe(2);
      expect(parsed.counts.regression).toBe(0);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
      rmSync(simDir, { recursive: true, force: true });
    }
  },
  120_000,
);

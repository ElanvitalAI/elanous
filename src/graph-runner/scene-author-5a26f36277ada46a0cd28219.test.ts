import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedStuckRun } from '../ux-sim/sim-world/ops/verb-research-stuck-run.js';
import { recoverStuckVerbRuns, resumeStoppedRun } from './verb-stuck-runs.js';

test('a resume returning failed is reported even though the owner is no longer stuck', async () => {
  const root = mkdtempSync(join(tmpdir(), 'research-resume-'));
  try {
    const runId = 'failed-research';
    expect(seedStuckRun(root, root, runId)).toBeNull();
    const report = await recoverStuckVerbRuns({
      root, repair: true, processStartMs: () => null,
      resume: (run, base) => resumeStoppedRun(run, base, {
        runBash: async () => ({ stdout: '', stderr: 'search unavailable', exitCode: 1 }),
      }),
    });
    expect(report.finalStates[runId]).toBe('failed');
    expect(report.stuckRemaining).toEqual([]);
    expect(report.resumed).toEqual([]);
    expect(report.failures).toMatchObject([{ runId, phase: 'resume' }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

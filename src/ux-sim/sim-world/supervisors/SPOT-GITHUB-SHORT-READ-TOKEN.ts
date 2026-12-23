import { spawnSync } from 'node:child_process';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

// Reuse the landed end-to-end proof: it injects six synthetic grant outcomes through
// liveBatchRemote, executes the actual source import, and prevents network access.
async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const proof = spawnSync(process.execPath, ['test', 'src/ux-sim/sim-world/supervisors/GOAL-SPOT-GITHUB-SHORT-READ-TOKEN-PROOF.test.ts'], {
    cwd: process.cwd(), encoding: 'utf8', timeout: 45_000,
  });
  ctx.recorder.event('spot-github-short-read-token', { status: proof.status, timedOut: (proof.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' });
  if (proof.status !== 0) return { ok: false, reason: 'spot batch proof failed', diff: (proof.stderr || proof.stdout || String(proof.error)).slice(-6000) };
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [{ id: 'SPOT-GITHUB-SHORT-READ-TOKEN', title: 'Spot source reads use a short scoped grant or golden increment', run }];

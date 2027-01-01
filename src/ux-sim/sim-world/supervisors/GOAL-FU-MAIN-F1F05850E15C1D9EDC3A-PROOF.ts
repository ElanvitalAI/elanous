import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const checks = [
  { file: 'src/ux-sim/release-sim-rig.test.ts', name: 'publish hold signals route measured auto-approval to a human before the fake publisher' },
  { file: 'src/kit/fleet-conductor/external-goal-failed-pr.test.ts', name: 'replacing a failed capsule with an existing PR keeps the failed goal pinned instead of spawning another capsule' },
  { file: 'src/worker/capsule-timeout-salvage.sim.test.ts', name: 'T4 real batch: a timed-out capsule with a pinned salvaged head continues; without it stays timeout' },
] as const;

export function passedRecoveryCheck(result: { error?: Error; status: number | null }, output: string): boolean {
  return !result.error && result.status === 0 && /\b1 pass\b/.test(output) && /\b0 fail\b/.test(output);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-F1F05850E15C1D9EDC3A-PROOF',
  title: 'Recovery approval and capsule handoff checks',
  async run(ctx) {
    for (const check of checks) {
      const pattern = `^${check.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
      const result = spawnSync(process.execPath, ['test', check.file, '-t', pattern], {
        cwd: root, encoding: 'utf8', timeout: 60_000,
      });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      ctx.recorder.event('recovery.check', { file: check.file, name: check.name, status: result.status, output });
      if (!passedRecoveryCheck(result, output)) {
        return simWorldFailure(output.slice(-4000), `check did not pass: ${check.name}; ${result.error?.message ?? result.status}`);
      }
    }
    return { ok: true };
  },
}];

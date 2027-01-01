import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import { seams } from '../../../self-implement/test-seams.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as baselineScenarios } from './goal-case-repair-9b501479-22585-2-proof.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66180-PROOF',
  title: 'Baseline evidence and harvestable outcomes coexist',
  async run(ctx) {
    const baseline = await baselineScenarios[0]!.run(ctx);
    if (!baseline.ok) return baseline;
    const path = join(ctx.universeRoot, 'harvest');
    mkdirSync(path, { recursive: true });
    let gates = 0;
    const s = seams({
      createWorktree: async ({ branch, base }) => ({ path, branch, base, resolvedBase: 'a'.repeat(40), invokedHead: 'a'.repeat(40) }),
      gate: async () => {
        gates++;
        return { passed: false, log: 'registry request ETIMEDOUT', reflectGateFacts: { introduced: 0, preexisting: 0, unknown: 1, childResponsibility: 'none' } };
      },
    });
    // source: src/self-implement/orchestrator.test.ts — fake the gate retry clock.
    s.gateEnvRetry = { attempts: 2, delayMs: 0, sleep: async () => {} };
    const result = await runSelfImplement({ feature: 'harvest after network failure', memory: false, maxReworkRounds: 2, seams: s });
    if (gates !== 3 || result.ok !== false || result.harvestable !== true || result.stage !== 'gate-failed' || result.detail !== 'gate failed on an environment deficit (network-timeout) after gate-only retries; env-deficit, harvestable — implementation kept without rework') {
      return simWorldFailure('Harvestable gate result changed', JSON.stringify({ gates, result }));
    }
    ctx.recorder.event('gate.harvestable.preserved', { preserved: true });
    return { ok: true };
  },
}];

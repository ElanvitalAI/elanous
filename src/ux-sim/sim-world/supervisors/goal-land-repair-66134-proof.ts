import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import { seams } from '../../../self-implement/test-seams.js';
import { simWorldScenarios as baselineScenarios } from './case-repair-9b501479-22585-1-c2.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66134-PROOF',
  title: 'Baseline evidence and environment harvest both survive',
  async run(ctx) {
    const baseline = await baselineScenarios[0]!.run(ctx);
    if (!baseline.ok) return baseline;
    const cwd = join(ctx.universeRoot, 'harvest');
    mkdirSync(cwd, { recursive: true });
    const s = seams({
      createWorktree: async ({ branch }) => ({ path: cwd, branch, resolvedBase: 'a'.repeat(40), invokedHead: 'a'.repeat(40) }),
      gate: async () => ({ passed: false, log: 'registry request ETIMEDOUT', reflectGateFacts: { introduced: 0, preexisting: 0, unknown: 1, childResponsibility: 'none' } }),
    });
    // source: src/self-implement/gate-env-retry.ts — fake retry clock.
    s.gateEnvRetry = { attempts: 2, delayMs: 0, sleep: async () => {} };
    const result = await runSelfImplement({ feature: 'Environment harvest fixture', memory: false, maxReworkRounds: 2, seams: s });
    if (result.ok || result.stage !== 'gate-failed' || result.harvestable !== true || result.detail !== 'gate failed on an environment deficit (network-timeout) after gate-only retries; env-deficit, harvestable — implementation kept without rework') {
      return simWorldFailure('environment harvest changed', JSON.stringify(result));
    }
    ctx.recorder.event('gate.environment.harvestable', { preserved: true });
    return { ok: true };
  },
}];

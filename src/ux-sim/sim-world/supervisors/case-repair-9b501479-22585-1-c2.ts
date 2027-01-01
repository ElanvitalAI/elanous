import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runSelfImplement, type SelfImplementGateResult } from '../../../self-implement/orchestrator.js';
import { seams } from '../../../self-implement/test-seams.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const gateFailure: SelfImplementGateResult = {
  passed: false,
  baselineFailures: [{
    file: 'src/example.test.ts',
    name: 'old failure',
    attribution: 'preexisting',
    baselinePresence: 'present',
    diagnostic: 'error: expected value sk-proj-abcdefghijklmnop',
  }],
  reflectGateFacts: { introduced: 0, preexisting: 1, unknown: 0 },
};

const expectedEvidence = 'blocked-by-baseline · failed check: preexisting: src/example.test.ts > old failure — error: expected value sk-proj-***';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-9B501479-22585-1-C2',
  title: 'Baseline stops retain actionable gate evidence',
  async run(ctx) {
    const cwd = join(ctx.universeRoot, 'round-cap');
    mkdirSync(cwd, { recursive: true });
    const result = await runSelfImplement({
      feature: 'Baseline evidence repair fixture',
      memory: false,
      maxReworkRounds: 0,
      seams: seams({
        createWorktree: async ({ branch, base }) => ({ path: cwd, branch, base, resolvedBase: 'a'.repeat(40), invokedHead: 'a'.repeat(40) }),
        gate: async () => gateFailure,
        implement: async () => ({ ok: true, summary: 'implementation complete' }),
      }),
    });
    if (result.terminationReason !== 'blocked-by-baseline') return simWorldFailure('baseline stop classification changed', JSON.stringify(result));
    if (!result.detail?.includes('blocked-by-baseline')) return simWorldFailure('baseline marker missing', JSON.stringify(result));
    if (!result.detail.includes(expectedEvidence)) return simWorldFailure('baseline failed-check evidence missing or not redacted', JSON.stringify(result));
    ctx.recorder.event('gate.baseline.actionable-detail', { marker: true, evidence: true, redacted: true });
    return { ok: true };
  },
}];

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runSelfImplement, type SelfImplementGateResult } from '../../../self-implement/orchestrator.js';
import { seams } from '../../../self-implement/test-seams.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-F3166B73-20259-1-PROOF',
  title: 'Terminal gate failure retains diagnostic evidence',
  async run(ctx) {
    const cwd = join(ctx.universeRoot, 'checkout');
    mkdirSync(cwd, { recursive: true });
    const run = (gate: SelfImplementGateResult) => runSelfImplement({
      // source: src/self-implement/orchestrator.test.ts — zero rework rounds exercises the terminal limit.
      feature: 'Repair fixture', memory: false, maxReworkRounds: 0,
      seams: seams({ createWorktree: async ({ branch, base }) => ({ path: cwd, branch, base, resolvedBase: 'a'.repeat(40), invokedHead: 'a'.repeat(40) }), gate: async () => gate }),
    });
    const introduced = await run({ passed: false, baselineFailures: [{ file: 'src/example.test.ts', name: 'new failure', attribution: 'introduced', baselinePresence: 'present', diagnostic: 'error: expected value sk-proj-abcdefghijklmnop' }] });
    if (introduced.stage !== 'gate-failed' || !introduced.detail?.includes('gate failed after 0 rework round(s)') || !introduced.detail.includes('failed check: src/example.test.ts > new failure — error: expected value sk-proj-***') || introduced.detail.includes('abcdefghijklmnop')) return simWorldFailure('introduced failure not reported and redacted with rework limit');
    const old = await run({ passed: false, baselineFailures: [{ file: 'src/example.test.ts', name: 'old failure', attribution: 'preexisting', baselinePresence: 'present', diagnostic: 'error: old value' }] });
    if (old.stage !== 'gate-failed' || !old.detail?.includes('failed check: preexisting: src/example.test.ts > old failure — error: old value')) return simWorldFailure('preexisting failure not identified', JSON.stringify(old));
    const unknown = await run({ passed: false, log: 'step terminated unexpectedly' });
    if (unknown.stage !== 'gate-failed' || !unknown.detail?.includes('gate failure detail unavailable')) return simWorldFailure('missing diagnostic not reported', JSON.stringify(unknown));
    const success = await run({ passed: true, log: 'ok' });
    if (!success.ok || success.detail?.includes('failed check:')) return simWorldFailure('successful gate changed', JSON.stringify(success));
    ctx.recorder.event('gate.failure.detail', { introduced: true, preexisting: true, unavailable: true, success: true });
    return { ok: true };
  },
}, {
  id: 'GOAL-LAND-REPAIR-64963-PROOF',
  title: 'Baseline stop keeps its sentinel alongside gate evidence',
  async run(ctx) {
    const cwd = join(ctx.universeRoot, 'baseline-checkout');
    mkdirSync(cwd, { recursive: true });
    const gate: SelfImplementGateResult = {
      passed: false,
      baselineFailures: [{ file: 'src/example.test.ts', name: 'old failure', attribution: 'preexisting', baselinePresence: 'present', diagnostic: 'error: old value' }],
      reflectGateFacts: { introduced: 0, preexisting: 1, unknown: 0 },
    };
    const result = await runSelfImplement({
      // source: src/self-implement/orchestrator.test.ts — zero rounds reaches the terminal cap.
      feature: 'Baseline repair fixture', memory: false, maxReworkRounds: 0,
      seams: seams({ createWorktree: async ({ branch, base }) => ({ path: cwd, branch, base, resolvedBase: 'a'.repeat(40), invokedHead: 'a'.repeat(40) }), gate: async () => gate }),
    });
    if (result.ok || result.stage !== 'gate-failed' || result.terminationReason !== 'blocked-by-baseline' || !result.detail?.includes('blocked-by-baseline') || !result.detail.includes('failed check: preexisting: src/example.test.ts > old failure — error: old value') || result.gate?.baselineFailures?.[0]?.diagnostic !== 'error: old value') return simWorldFailure('baseline sentinel or gate evidence lost', JSON.stringify(result));
    ctx.recorder.event('gate.baseline.compatibility', { sentinel: true, evidence: true });
    return { ok: true };
  },
}];

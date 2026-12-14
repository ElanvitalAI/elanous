import { decide, type Facts } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-45930-PROOF',
  title: 'The signing repair is admitted with a ready head and a matching green receipt',
  async run(ctx) {
    const head = 'b'.repeat(40);
    const oldHead = 'a'.repeat(40);
    const pr = {
      number: 45930, head, base: 'main', draft: false, state: 'OPEN',
      title: 'Sign concurrently with ordered writes and supervised fallback',
      author: 'fixture', files: ['src/judge-butler/body.ts', 'src/judge-butler/sign-parallel.test.ts'],
    } satisfies Facts['pr'];
    const receipt = {
      head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture',
      focused: ['src/judge-butler/sign-parallel.test.ts'],
    };
    const facts: Facts = { pr, receipt, olderReceiptHead: null, focused: { pass: 3, fail: 0 },
      hold: null, security: [], landedBefore: false };
    const admitted = decide(facts);
    const stale = decide({ ...facts, receipt: { ...receipt, head: oldHead }, olderReceiptHead: oldHead });
    const draft = decide({ ...facts, pr: { ...pr, draft: true } });
    const focusedRed = decide({ ...facts, focused: { pass: 2, fail: 1 } });
    const conflict = decide({ ...facts, receipt: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } } });
    const outcomes = { ready: admitted.action, stale: stale.cls, draft: draft.action, focusedRed: focusedRed.cls, conflict: conflict.cls };
    ctx.recorder.event('land.repair.admission', outcomes);
    return admitted.action === 'land' && stale.cls === 'stale-head' && draft.action === 'skip' &&
      focusedRed.cls === 'baseline-failing-focused' && conflict.cls === 'merge-conflict'
      ? { ok: true }
      : { ok: false, diff: JSON.stringify(outcomes) };
  },
}];

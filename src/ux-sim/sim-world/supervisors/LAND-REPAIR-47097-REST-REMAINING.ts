import { join } from 'node:path';
import { liveReviewHoldFor } from '../../../cli/land-graph-cli.js';
import { ask, inRoot, repoIn, world } from './review-budget-stops-one-pr.js';
import { createLiveReviewHold } from '../../../land-graph/review-hold.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-47097-REST-REMAINING', title: 'A capped FAIL goes to delegation',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'remaining'), pr = 55700 + ctx.seed;
    const fail = await inRoot(root, async () => {
      const fixture = world(root, pr), gate = liveReviewHoldFor(root, root, repoIn(root));
      const refused = await fixture.review();
      const admission = gate.admission(ask(pr, ['src/land-graph/review-hold.ts']), null, null);
      ctx.recorder.event('land.cap.delegation', { refusal: refused?.refusal, admission });
      return refused?.refusal === 'r1-core-closed' && !admission.admit && admission.cls === 'review-fail'
        ? { ok: true as const } : simWorldFailure(`Expected closed cap and delegation verdict: ${JSON.stringify({ refused, admission })}`);
    });
    if (!fail.ok) return fail;
    return inRoot(join(ctx.universeRoot, 'pass'), async () => {
      const passRoot = join(ctx.universeRoot, 'pass'), fixture = world(passRoot, pr + 100);
      fixture.put('e'.repeat(40), '2026-01-03T00:00:00Z', { verdict: 'pass', mustFix: [], findings: [] });
      const gate = createLiveReviewHold({ stateRoot: passRoot, configRoot: passRoot, accept: () => true,
        postLand: () => true, carries: () => ({ same: false, unmeasured: false, reason: 'changed' }),
        repairPushMark: () => false, onPostCheck: () => {} });
      const refused = await fixture.review();
      const admission = gate.admission(ask(pr + 100, ['src/agent-mission/review-loop.ts']), null, null);
      ctx.recorder.event('land.cap.pass', { refusal: refused?.refusal, admission });
      return refused?.refusal === 'r1-core-closed' && admission.admit
        ? { ok: true as const } : simWorldFailure(`Expected closed cap and carried PASS: ${JSON.stringify({ refused, admission })}`);
    });
  },
}];

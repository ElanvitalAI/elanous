import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { runLandTrain } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { liveReviewHoldFor } from '../../../cli/land-graph-cli.js';
import { ask, inRoot, repoIn, world } from './review-budget-stops-one-pr.js';
import { createLiveReviewHold } from '../../../land-graph/review-hold.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const landTrainPolicy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
const sameHead = 'c'.repeat(40);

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
      const admission = gate.admission(ask(pr + 100, ['src/agent-mission/review-loop.ts'], sameHead), null, null);
      const landedHeads: string[] = [];
      if (admission.admit) {
        await runLandTrain([{
          pr: pr + 100, head: sameHead, files: ['src/agent-mission/review-loop.ts'], changedLines: 1,
          priorRefusals: 0, receipt: 'same-head-green', reviewCleared: true,
        }], {
          now: () => Date.parse('2026-01-04T00:00:00Z'),
          main: async () => '9'.repeat(40),
          build: async (_main, cars) => ({ commit: 'd'.repeat(40), merged: [...cars], conflicts: [] }),
          check: async () => ({ verdict: 'green', detail: 'synthetic green' }),
          land: async car => { landedHeads.push(car.head); return { landed: true, detail: 'synthetic landed' }; },
          ledger: () => {},
        }, landTrainPolicy, { root: join(passRoot, 'train') });
      }
      ctx.recorder.event('land.cap.pass', { refusal: refused?.refusal, admission, pregateHead: sameHead, landedHeads });
      return refused?.refusal === 'r1-core-closed' && admission.admit && landedHeads.length === 1 && landedHeads[0] === sameHead
        ? { ok: true as const } : simWorldFailure(`Expected closed cap and same-head landing: ${JSON.stringify({ refused, admission, landedHeads })}`);
    });
  },
}];

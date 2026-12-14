import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { decideGreenIntake } from '../../../land-graph/train/green-intake.js';
import { expectedSpotGateRam, replaySpotGateRam } from '../ops/spot-gate-ram-floor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46011-PROOF',
  title: 'Spot RAM admission and same-head landing intake',
  async run(ctx) {
    const spot = await replaySpotGateRam(ctx.universeRoot);
    const pr = 46011;
    const head = 'a'.repeat(40);
    const facts: Facts = {
      pr: { number: pr, head, title: 'Spot RAM admission', base: 'main', state: 'OPEN', draft: false, author: 'fixture', files: [] },
      receipt: null, olderReceiptHead: null, focused: null, hold: null, security: [], landedBefore: false,
    };
    const conflict = decide({
      ...facts,
      receipt: {
        dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture', focused: [],
        red: { failed: [{ name: 'merge-main', exit: 1 }] },
      },
    }).cls;
    const green = { pr, head, receipt: 'fixture-receipt', at: 1 };
    const ready = { head, state: 'OPEN', draft: false, roundCap: false };
    const sameHead = decideGreenIntake(green, ready, undefined, {}, 1);
    const stale = decideGreenIntake(green, { ...ready, head: 'b'.repeat(40) }, undefined, {}, 1);
    const draft = decideGreenIntake(green, { ...ready, draft: true }, undefined, {}, 1);
    const observed = { spot, conflict, sameHead, stale, draft };
    ctx.recorder.event('land.repair.admission', observed);
    return JSON.stringify(spot) === JSON.stringify(expectedSpotGateRam) && conflict === 'merge-conflict'
      && sameHead === 'admit' && stale === 'stale-head' && draft === 'draft'
      ? { ok: true }
      : { ok: false, diff: JSON.stringify(observed) };
  },
}];

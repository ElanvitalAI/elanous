import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { loadSpotPolicy, runSpotNode, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RESOURCE-LADDER-PROOF',
  title: 'Spot demand requires sustained pressure and the approved pilot can fill its floor',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'spot-workers');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-15T01:00:00Z');
    const deps = { root: ctx.universeRoot, now, policy: loadSpotPolicy() } as SpotDeps;
    const demand = { extra: 3, why: 'host room', stageLocal: true, hold: false };
    const pressure = { at: now.toISOString(), pressureOn: true, sustained: true, why: 'sustained wait', onDemandStartAllowed: false };
    const evaluate = async (request: typeof demand | null, autoscale: typeof pressure | null) => {
      writeFileSync(join(dir, 'facts.json'), JSON.stringify({
        at: now.toISOString(), phase: request ? 'hq_local' : undefined, demand: request, autoscale,
        monthSpendUsd: 0, runRateUsd: 0, spotMonthUsd: 0, hoursLeft: 400, load: {}, leases: [],
      }));
      return (await runSpotNode('guard', deps)).outcome;
    };
    const missing = await evaluate(demand, null);
    const transient = await evaluate(demand, { ...pressure, sustained: false });
    const future = await evaluate(demand, { ...pressure, at: '2099-01-01T00:00:00Z' });
    const sustained = await evaluate(demand, pressure);
    const pilot = await evaluate(null, null);
    const observations = { missing, transient, future, sustained, pilot };
    ctx.recorder.event('resource.ladder.spot-guard', observations);
    return missing === 'none' && transient === 'none' && future === 'none'
      && sustained === 'candidates' && pilot === 'candidates'
      ? { ok: true } : { ok: false, diff: JSON.stringify(observations) };
  },
}, {
  id: 'GOAL-LAND-REPAIR-45834-PROOF',
  title: 'Landing admits the ready repair with a green same-head receipt',
  async run(ctx) {
    const head = 'b'.repeat(40);
    const oldHead = 'a'.repeat(40);
    const receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture', focused: ['src/res-graphs/spot-workers.test.ts'] };
    const facts: Facts = {
      pr: { number: 45834, head, title: 'Resource ladder spot pressure guard', base: 'main', state: 'OPEN',
        draft: false, author: 'fixture', files: ['src/res-graphs/spot-workers.ts'] },
      receipt, olderReceiptHead: null, focused: { pass: 1, fail: 0 }, hold: null, security: [], landedBefore: false,
    };
    const green = decide(facts);
    const stale = decide({ ...facts, receipt: { ...receipt, head: oldHead }, olderReceiptHead: oldHead });
    const conflict = decide({ ...facts, receipt: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } } });
    const red = decide({ ...facts, focused: { pass: 0, fail: 1 } });
    const outcomes = { green: green.action, stale: stale.cls, conflict: conflict.cls, red: red.cls };
    ctx.recorder.event('land.repair.admission', outcomes);
    return green.action === 'land' && stale.cls === 'stale-head' && conflict.cls === 'merge-conflict'
      && red.cls === 'baseline-failing-focused' ? { ok: true } : { ok: false, diff: JSON.stringify(outcomes) };
  },
}];

import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LandWorld } from '../../land-graph-world.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as interruptionScenes } from './GOAL-FAIL-STRUCT-05474086EAF12B65E4EA-658-PROOF.js';

const head = (n: number) => n.toString(16).padStart(40, '0');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-52176-PROOF',
  title: 'Stack safety and survivor recovery before same-head landing',
  async run(ctx) {
    const interruptionRoot = join(ctx.universeRoot, 'interruptions');
    mkdirSync(interruptionRoot, { recursive: true });
    const interruption = await interruptionScenes[0]!.run({ ...ctx, universeRoot: interruptionRoot });
    if (!interruption.ok) return interruption;
    const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
    const cars: Car[] = [52176, 52177, 52178].map(pr => ({
      pr, head: head(pr), files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'GREEN',
      ...(pr === 52177 ? { stackParent: 52176 } : {}),
    }));
    const checks: number[][] = [];
    const lands: number[] = [];
    const ports: TrainPorts = {
      now: () => Date.parse('2026-12-27T00:00:00Z'),
      ledger: () => {},
      main: async () => head(1),
      build: async (_main, cs) => ({ commit: head(2), merged: [...cs], conflicts: [] }),
      check: async (_commit, _main, cs) => {
        checks.push(cs.map(c => c.pr));
        return { verdict: 'green', detail: 'simulated check' };
      },
      verifyReceipt: async car => checks.length > 0 && car.pr === 52176
        ? { why: 'no GREEN receipt for current head', reboard: { to: head(3) } }
        : { head: car.head, receipt: car.receipt, reviewRequired: false },
      land: async car => { lands.push(car.pr); return { landed: true, detail: 'landed' }; },
    };
    const train = await runLandTrain(cars, ports, policy, { root: join(ctx.universeRoot, 'train') });
    if (JSON.stringify(lands) !== '[52178]' || JSON.stringify(checks) !== '[[52176,52177,52178],[52178]]'
      || !train.sentBack.some(row => row.pr === 52177 && row.why === 'stack parent #52176 left the bundle')) {
      return simWorldFailure(JSON.stringify({ lands, checks, sentBack: train.sentBack }), 'A removed parent excludes its child and independent survivors are rebuilt and checked');
    }

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 52176, head: head(52176), receiptHead: head(4), files: ['src/land-graph/train/body.ts'] });
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size !== 0) return simWorldFailure(JSON.stringify(world.ledger()), 'Stale receipt must not land');
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      if (world.lastClass(pr.number) !== 'baseline-failing-focused' || world.merges.size !== 0) return simWorldFailure(JSON.stringify(world.ledger()), 'Red receipt must not land');
      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      if (world.lastClass(pr.number) !== 'merge-conflict' || world.merges.size !== 0) return simWorldFailure(JSON.stringify(world.ledger()), 'Merge conflict must not land');
      delete world.hooks.landResult;
      await world.tick();
      if (world.lastClass(pr.number) !== 'merge-conflict' || world.merges.size !== 0) return simWorldFailure(JSON.stringify(world.ledger()), 'Conflict must remain pinned on the same head');
      pr.head = head(52179);
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size !== 0) return simWorldFailure(JSON.stringify(world.ledger()), 'Repaired head needs its own receipt');
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      if (world.merges.get(pr.number) !== 1 || world.violations.length !== 0) return simWorldFailure(JSON.stringify(world.ledger()), 'Same-head GREEN lands exactly once');
      ctx.recorder.event('land.repair.52176', { checks, lands, merges: world.merges.get(pr.number) });
      return { ok: true };
    } finally { world.dispose(); }
  },
}];

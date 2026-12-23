import { deepStrictEqual, equal } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSpotNode, type SpotFacts } from '../../../res-graphs/spot-workers.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RED-WAVE-666',
  title: 'Guardian prices an ended breach and its same-name replacement independently',
  async run(ctx) {
    const path = resourceLedgerPath(ctx.universeRoot);
    const host = 'synthetic-reused';
    const at = (hour: number) => new Date(Date.UTC(2026, 11, 15, hour));
    const declare = (hour: number, instanceType: string, declaredState: 'live' | 'off') =>
      recordWorldEvents([{
        event: 'world-actor', at: at(hour).toISOString(), by: 'sim',
        actor: { id: 'host:' + host, host, kind: 'host', mode: 'owner', registered: true,
          declaredState, meta: { tags: ['billing:fixed'], instanceType } },
      }], path);
    const rows = () => readResourceLedger(path).filter(e => e.event === 'guardian-fixed-vm')
      .map(e => [e.decision, e.instanceType, e.hourlyUsd]);
    // Rebuild the guardian from disk for every tick, including after the old VM ends.
    const tick = async (hour: number, replacement: boolean, priced = false, checkGuard = false) => {
      const world = spotWorld(ctx.universeRoot, { worldLedgerPath: path, now: at(hour) });
      try {
        world.setPressure(true);
        const d = world.deps();
        d.ratesTsv = () => priced ? 'vm\tsynthetic.old\tzone\tlinux\t4\n' : checkGuard ? 'vm\tsynthetic.other\tzone\tlinux\t3\n' : '';
        const dir = join(d.root, 'vm-roster');
        mkdirSync(dir, { recursive: true });
        const vms = replacement ? [{ host, type: 'synthetic.new', status: 'running', inMap: true, protect: false, hourlyUsd: 5 }] : [];
        writeFileSync(join(dir, 'snapshot.json'), JSON.stringify({ ts: d.now.toISOString(), vms }));
        equal((await runSpotNode('facts', d)).outcome, 'ok');
        const facts = JSON.parse(readFileSync(join(d.root, 'spot-workers/facts.json'), 'utf8')) as SpotFacts;
        const guard = checkGuard ? await runSpotNode('guard', d) : undefined;
        const candidates = checkGuard ? JSON.parse(readFileSync(join(d.root, 'spot-workers/candidates.json'), 'utf8')) as { candidates: Array<{ action: string; allowed: boolean; deny?: string }> } : undefined;
        return { facts, guard, candidates };
      } finally { world.restoreEnv(); }
    };
    if (!rows().length) {
      declare(0, 'synthetic.old', 'live');
      const blind = await tick(1, false);
      deepStrictEqual(blind.facts.fixedCostBreaches, [host]);
      equal(blind.facts.runRateUsd, null);   // no price known anywhere: the pace is unknown, as with an unreadable roster
      declare(2, 'synthetic.old', 'off');
      const ended = await tick(2, false, false, true);
      equal(ended.facts.fixedMonthUsd, 6);   // its two hours at the dearest price in the table
      equal(ended.facts.runRateUsd, 0);
      deepStrictEqual(ended.facts.fixedCostBreaches, [host]);
      equal(ended.guard?.outcome, 'candidates');
      declare(3, 'synthetic.new', 'live');
      equal((await tick(3, true)).facts.fixedMonthUsd, 10);   // the guess follows the dearest price known now ($5/h)
      const settled = await tick(3, true, true, true);
      equal(settled.facts.fixedMonthUsd, 8);
      deepStrictEqual(settled.facts.fixedCostBreaches, []);
      equal(settled.guard?.outcome, 'candidates');
    }
    // Two hours at $4, one idle hour, then one hour at $5.
    const { facts } = await tick(4, true, true);
    equal(facts.fixedHourlyUsd, 5);
    equal(facts.fixedMonthUsd, 13);
    equal(facts.monthSpendUsd, 13);
    deepStrictEqual(rows(), [
      ['unknown-cost-breach', 'synthetic.old', null],
      ['end', 'synthetic.old', null],
      ['adopt', 'synthetic.new', 5],
    ]);
    ctx.recorder.event('fixed-vm-reuse', { month: facts.monthSpendUsd, transitions: rows().length });
    return { ok: true };
  },
}];

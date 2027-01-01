import { deepStrictEqual, equal } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyFleet, liveDeps, paceUsd, runSpotNode, type SpotFacts, type SpotFleet } from '../../../res-graphs/spot-workers.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GUARDIAN-FIXED-VM-BUDGET-LEDGER-PROOF',
  title: 'External compute enters guardian pace exactly once, and an unpriced host is counted at the dearest price instead of stopping every launch',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const path = resourceLedgerPath(stateRoot);
    const world = spotWorld(stateRoot, { worldLedgerPath: path });
    try {
      const d = world.deps(), asked: string[] = [];
      d.post = (_from, _to, body) => { asked.push(body); return true; };
      d.runRateUsd = liveDeps({ input: { vars: { stateRoot, seatState: d.seatState } } }).runRateUsd;
      d.ratesTsv = () => 'vm\tsynthetic.large\tzone\tlinux\t2\n';
      const ts = d.now.toISOString();
      const dir = join(d.root, 'vm-roster');
      mkdirSync(dir, { recursive: true });
      const roster = (vms: unknown[]) => writeFileSync(join(dir, 'snapshot.json'), JSON.stringify({ ts: d.now.toISOString(), vms }));
      const declare = (host: string, tag: string, instanceType: string) => recordWorldEvents([{
        event: 'world-actor', at: new Date(+d.now - 3_600_000).toISOString(), by: 'sim',
        actor: { id: 'host:' + host, host, kind: 'host', mode: 'owner', registered: true, meta: { tags: [tag], instanceType } },
      }], path);
      const tick = async () => {
        equal((await runSpotNode('facts', d)).outcome, 'ok');
        return JSON.parse(readFileSync(join(d.root, 'spot-workers/facts.json'), 'utf8')) as SpotFacts;
      };
      const rows = () => readResourceLedger(path).filter(e => e.event === 'guardian-fixed-vm')
        .map(e => [e.host, e.decision, e.hourlyUsd]);
      roster([]);
      declare('external', 'billing:fixed', 'synthetic.large');
      declare('preemptible', 'billing:spot', 'synthetic.large');
      const facts = await tick();
      equal(paceUsd(facts, emptyFleet()), 2 + 2 * facts.hoursLeft!);
      equal(facts.fixedHourlyUsd, 2);
      equal(facts.fixedMonthUsd, 2);
      roster([{ host: 'gcp-external-1', guardianHost: 'external', provider: 'gcp', name: 'gcp-external-1', type: 'synthetic.large', inMap: true, protect: false, status: 'running', hourlyUsd: 2 }]);
      writeFileSync(join(dir, 'samples.jsonl'), JSON.stringify({ ts, host: 'gcp-external-1', guardianHost: 'external', type: 'synthetic.large', hourlyUsd: 2 }));
      const overlap = await tick();
      equal(overlap.runRateUsd, 2);
      equal(overlap.monthSpendUsd, 2);
      deepStrictEqual(rows(), [['external', 'adopt', 2]]);
      // 1 January: the fleet list held fixed server 12220634 too, and the month's pace was 414 USD too high.
      const list = join(d.root, 'spot-workers', 'fleet.json');
      const fleet = { ...emptyFleet(), workers: [{ host: 'external', market: 'on-demand', fixed: true, state: 'ready', stage: 'judge', provider: 'aws', type: 'synthetic.large', region: 'r', zone: 'z',
        offerId: 'fixed', instanceId: 'i-external', publicIp: null, tailnetIp: null, hourlyUsd: 2, roles: [], launchedAt: ts, stateAt: ts }] } as unknown as SpotFleet;
      writeFileSync(list, JSON.stringify(fleet));
      const listed = await tick();
      equal(listed.runRateUsd! + 2, 2);   // the list adds its own 2
      equal(paceUsd({ ...listed, monthSpendUsd: 2, spotMonthUsd: 0 }, fleet), 2 + 2 * listed.hoursLeft!);
      equal(listed.fixedHourlyUsd, 2);
      writeFileSync(list, JSON.stringify(emptyFleet()));
      declare('unpriced', 'billing:ondemand', 'synthetic.new');
      const breach = await tick();
      // 12-23: this PR first answered null here, and one server without a price would have stopped all buying until the month ended.
      equal(paceUsd(breach, emptyFleet()), 4 + 4 * breach.hoursLeft!);
      equal(breach.fixedGuessUsd, 2);
      equal((await tick()).monthSpendUsd, 4);
      deepStrictEqual(asked.map(b => /^Price missing: (\S+) .*\$2\/h/.exec(b)?.[1]), ['unpriced']);
      deepStrictEqual(breach.fixedCostBreaches, ['unpriced']);
      deepStrictEqual(rows().at(-1), ['unpriced', 'unknown-cost-breach', null]);
      d.ratesTsv = () => 'vm\tsynthetic.new\tzone\tlinux\t1\n';
      equal((await tick()).runRateUsd, 3);
      deepStrictEqual(rows().at(-1), ['unpriced', 'adopt', 1]);
      roster([{ host: 'gcp-external-1', guardianHost: 'external', provider: 'gcp', name: 'gcp-external-1', type: 'synthetic.large', inMap: true, protect: false, status: 'stopped', hourlyUsd: 2 }]);
      const stopped = await tick();
      equal(stopped.runRateUsd, 1);
      equal(stopped.fixedMonthUsd, 3);
      deepStrictEqual(rows().at(-1), ['external', 'end', null]);
      equal((await tick()).monthSpendUsd.toFixed(2), "3.00");
      equal(rows().length, 4);
      declare('unpriced-ended', 'billing:fixed', 'synthetic.later');
      const endedBreach = await tick();
      deepStrictEqual(endedBreach.fixedCostBreaches, ['unpriced-ended']);
      deepStrictEqual(rows().at(-1), ['unpriced-ended', 'unknown-cost-breach', null]);
      recordWorldEvents([{
        event: 'world-actor', at: ts, by: 'sim',
        actor: { id: 'host:unpriced-ended', host: 'unpriced-ended', kind: 'host', mode: 'owner', declaredState: 'off' },
      }], path);
      const endedUnpriced = await tick();
      equal(endedUnpriced.fixedMonthUsd, 5);   // its one hour at the dearest price we know
      equal(endedUnpriced.runRateUsd, 1);
      deepStrictEqual(endedUnpriced.fixedCostBreaches, ['unpriced-ended']);
      deepStrictEqual(rows().at(-1), ['unpriced-ended', 'end', null]);
      mkdirSync(join(d.root, d.policy.launchWhen.autoscaleDir), { recursive: true });
      writeFileSync(join(d.root, d.policy.launchWhen.autoscaleDir, 'candidates.json'), JSON.stringify({
        ts: d.now.toISOString(), candidates: [], pressure: { on: true, sustained: true, why: 'land wait/slot 5' },
      }));
      const guardedFacts = await tick();
      equal(guardedFacts.runRateUsd, 1);
      const guardEnded = await runSpotNode('guard', d);
      equal(guardEnded.outcome !== undefined, true);
      const denied = JSON.parse(readFileSync(join(d.root, 'spot-workers/candidates.json'), 'utf8')) as { candidates: Array<{ action: string; allowed: boolean; deny?: string }> };
      equal(denied.candidates.some(c => c.action === 'launch' && c.allowed), true, JSON.stringify(denied.candidates));
      d.ratesTsv = () => 'vm\tsynthetic.new\tzone\tlinux\t1\nvm\tsynthetic.later\tzone\tlinux\t4\n';
      const settled = await tick();
      equal(settled.fixedMonthUsd, 7);
      equal(settled.runRateUsd, 1);
      deepStrictEqual(settled.fixedCostBreaches, []);
      equal(settled.monthSpendUsd.toFixed(2), "7.00");
      equal(rows().length, 6);
      const stoppedVm = { host: 'stopped-fixed', guardianHost: 'stopped-fixed', type: 'synthetic.large', inMap: true, protect: false, status: 'stopped', hourlyUsd: 2, provider: 'gcp' };
      declare('stopped-fixed', 'billing:fixed', 'synthetic.large');
      roster([{ ...stoppedVm, status: 'running' }]);
      const beforeStart = settled.fixedMonthUsd, adopted = await tick();
      equal(adopted.fixedMonthUsd, beforeStart);   // a standby switched on now is not charged for the time it was off
      deepStrictEqual(adopted.fixedCostBreaches?.includes('stopped-fixed'), false);
      roster([stoppedVm]);
      const stoppedKnown = await tick();
      deepStrictEqual(rows().filter(r => r[0] === 'stopped-fixed').at(-1), ['stopped-fixed', 'end', null]);
      const monthAtStop = stoppedKnown.fixedMonthUsd;
      d.now = new Date(+d.now + 60 * 60_000);
      writeFileSync(join(dir, 'snapshot.json'), JSON.stringify({ ts, vms: [stoppedVm] }));
      const stale = await tick();
      equal(stale.fixedMonthUsd, monthAtStop);
      equal(stale.fixedHourlyUsd, stoppedKnown.fixedHourlyUsd);
      deepStrictEqual(stale.fixedCostBreaches, ['external']);   // back on the ledger since the roster dropped it, and its type has no price now
      deepStrictEqual(rows().filter(r => r[0] === 'stopped-fixed'), [['stopped-fixed', 'adopt', 2], ['stopped-fixed', 'end', null]]);
      d.now = new Date(+d.now + 10 * 60_000);
      roster([stoppedVm]);
      const recovered = await tick();
      // Over 70 minutes: the $1/h host and `external` at the dearest fixed price on record ($2/h). `stopped-fixed` ($2/h) accrues $0.
      equal(recovered.fixedMonthUsd!.toFixed(6), (monthAtStop! + 3 * 70 / 60).toFixed(6));
      deepStrictEqual(rows().filter(r => r[0] === 'stopped-fixed'), [['stopped-fixed', 'adopt', 2], ['stopped-fixed', 'end', null]]);
      ctx.recorder.event('fixed-vm-budget', { rows: rows() });
      return { ok: true };
    } finally { world.restoreEnv(); }
  },
}];

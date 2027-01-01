import { Command } from 'commander';
import { registerOpsValueCommands } from '../../../cli/ops-value-cli.js';
import assert from 'node:assert/strict';
import { elanousStateRoot } from '../../../autopilot/state-paths.js';
import { opsClient } from '../../../kit/ops-values/nexus-client.js';
import { showRows, resetOpsValuesMemo } from '../../../kit/ops-values/live.js';
import { handleOpsApi } from '../../../nexus/api/ops-api.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { loadSpotPolicy, rankOffers, subscribeSpotBudget } from '../../../res-graphs/spot-workers.js';
import { loadVmAutoscalePolicy } from '../../../res-graphs/vm-autoscale.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export function sceneClient(eventBus = new NexusEventBus(), valid = true, noAuth = false) {
  const bearerToken = crypto.randomUUID();
  return opsClient('http://sim.invalid', valid ? bearerToken : 'invalid', async (url, init) =>
    handleOpsApi(new Request(url, init), { bearerToken, eventBus, noAuth }));
}

export async function nexusMoneyScene(root: string) {
  const previous = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  let stop: (() => void) | undefined;
  try {
    assert.equal(elanousStateRoot(), root);
    const events: unknown[] = [];
    const bus = new NexusEventBus();
    bus.subscribe(e => events.push(e.detail), ['ops-value.changed']);
    const client = sceneClient(bus);
    const key = 'vm-budget.yaml#monthly_cap_krw';
    const write = { key, value: 2800000, by: 'CROWN', why: 'CEO «synthetic cap»' };
    const pol = loadSpotPolicy(undefined, root);
    stop = subscribeSpotBudget(root, pol);
    assert.equal(pol.budget.stageDailyCapUsd, 4000 / 30);
    const offer = pol.offers.find(o => o.market === 'spot')!;
    const input = { prices: { [offer.id]: offer.maxHourlyUsd }, onDemand: {}, hold: null, spentUsd: 2000 };
    assert.ok(rankOffers(pol, input).usable.some(x => x.offer.id === offer.id));
    await assert.rejects(sceneClient(bus, false).setOpsValue(write), /Unauthorized/);
    const reader = sceneClient(bus, false, true);
    assert.ok((await reader.showRows()).rows.some(r => r.key === key));
    await assert.rejects(reader.setOpsValue(write), /Owner credential/);
    assert.equal((await client.setOpsValue({ ...write, by: 'OP' })).ok, false);
    assert.equal(events.length, 0);
    // A money value is written only while the derived copy matches the ledger (#59344): a new ledger is synced first.
    await client.syncSnapshot();
    assert.ok((await client.setOpsValue(write)).ok);
    for (let i = 0; i < 100 && pol.budget.monthlyKrw !== write.value; i++) await Bun.sleep(10);
    assert.equal(pol.budget.stageDailyCapUsd, 2000 / 30);
    assert.equal(pol.fleet.floorDailyCapUsd, 2000 / 30);
    assert.match(rankOffers(pol, input).skipped.find(x => x.id === offer.id)?.why ?? '', /^budget:/);
    assert.equal(loadVmAutoscalePolicy(undefined, root).budget.monthlyKrw, write.value);
    assert.ok((await client.setOpsValue({ ...write, value: 4200000 })).ok);
    const down = opsClient('http://sim.invalid', '', async () => { throw Error('offline'); });
    await assert.rejects(down.unsetOpsValue(key, write.by, write.why), /Offline writes/);
    const cli = new Command();
    registerOpsValueCommands(cli, () => down);
    const exit = process.exitCode;
    try {
      process.exitCode = 0;
      await cli.parseAsync(['ops-value', 'set', key, String(write.value), '--by', write.by, '--why', write.why], { from: 'user' });
      assert.equal(process.exitCode, 2);
    } finally { process.exitCode = exit ?? 0; }
    assert.equal((await down.showRows(async () => showRows())).rows.find(r => r.key === key)?.effective, 4200000);
    assert.ok((await client.unsetOpsValue(key, write.by, write.why)).ok);
    assert.equal((await client.showRows()).rows.find(r => r.key === key)?.effective, 5600000);
    assert.deepEqual((await client.history(key, 10)).map(r => r.type), ['unset', 'set', 'set', 'rejected']);
    assert.deepEqual(events, ['PUT', 'PUT', 'DELETE'].map((operation, i) => ({ operation, key, rev: i + 2 })));
  } finally {
    stop?.();
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previous;
    resetOpsValuesMemo();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MONEY-LEDGER-NEXUS-CRUD-PROOF', title: 'Nexus budget events reach live spot admission',
  async run(ctx) {
    try { await nexusMoneyScene(ctx.universeRoot); return { ok: true }; }
    catch (error) { return simWorldFailure(String(error)); }
  },
}];

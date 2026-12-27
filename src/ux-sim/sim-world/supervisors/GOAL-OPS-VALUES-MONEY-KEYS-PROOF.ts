import { sceneClient } from './GOAL-MONEY-LEDGER-NEXUS-CRUD-PROOF.js';
import assert from 'node:assert/strict';
import { Command } from 'commander';
import { registerOpsValueCommands } from '../../../cli/ops-value-cli.js';
import { elanousStateRoot } from '../../../autopilot/state-paths.js';
import { evaluateVmBudgetGuard } from '../../../kit/agent-rights/live.js';
import { loadVmBudgetPolicy } from '../../../kit/budget-meter/vm-monthly-cap.js';
import { liveHandPoolScalePolicy } from '../../../kit/hand-pool-scale/live.js';
import { liveCaps, livePhasePolicy } from '../../../kit/op-phase/live.js';
import { loadOpsRegistry, resetOpsValuesMemo, resolveOpsValues } from '../../../kit/ops-values/reader.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { syncSnapshot } from '../../../kit/ops-values/door.js';
import { getPath } from '../../../kit/ops-values/index.js';
import { readLlmPackRaw } from '../../../kit/resource-facts/llm-pack-reader.js';
import { loadGatePoolElasticPolicy } from '../../../res-graphs/gate-pool-elastic.js';
import { loadSpotPolicy, rankOffers } from '../../../res-graphs/spot-workers.js';
import { readResBudget } from '../../../res-graphs/spend.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export async function moneyScene(root: string) {
  const previous = process.env.ELANOUS_STATE_DIR;
  const exit = process.exitCode;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    assert.equal(elanousStateRoot(), root);
    const key = 'vm-budget.yaml#monthly_cap_krw';
    const quote = 'CEO «Set the synthetic budget»';
    async function write(by: string, value: number | null, status: number, why = quote, target = key) {
      const cli = new Command();
      registerOpsValueCommands(cli, () => sceneClient());
      process.exitCode = 0;
      const args = value === null ? ['unset', target] : ['set', target, String(value)];
      await cli.parseAsync(['ops-value', ...args, '--by', by, '--why', why, '--json'], { from: 'user' });
      assert.equal(process.exitCode, status, by);
    }
    const initial = loadSpotPolicy();
    const fallback = initial.budget.monthlyKrw;
    const cap = Math.floor(fallback / 2);
    const offer = initial.offers.find(o => o.market === 'spot')!;
    const input = { prices: { [offer.id]: offer.maxHourlyUsd }, onDemand: {}, hold: null, spentUsd: cap / initial.budget.krwPerUsd };
    assert.ok(rankOffers(initial, input).usable.some(x => x.offer.id === offer.id));
    const request = `eln vm start synthetic-vm --planned-krw ${cap + 1}`;
    assert.equal(evaluateVmBudgetGuard(root, request).deny, false);
    syncSnapshot({ stateRoot: root });
    await write('CROWN', cap, 0);
    assert.equal(evaluateVmBudgetGuard(root, request).deny, true);
    await write('OP', fallback, 3);
    await write('GUARDIAN', fallback, 3);
    await write('DIRECTOR', fallback, 3, 'CEO approval');
    await write('CROWN', cap + 0.5, 3);
    await write('CROWN', 0, 3);
    await write('OP', null, 3);
    const spot = loadSpotPolicy();
    assert.match(rankOffers(spot, input).skipped.find(x => x.id === offer.id)?.why ?? '', /^budget:/);
    assert.deepEqual([spot.budget.monthlyKrw, loadVmBudgetPolicy().monthlyCapKrw,
      readResBudget()?.monthlyCapKrw, loadGatePoolElasticPolicy().monthlyBudget.capKrw,
      liveCaps(livePhasePolicy()).vm_krw_month?.value], Array(5).fill(cap));
    assert.equal(resolveOpsValues(root).rows.length, 1);
    const store = OpsValueStore.open(root, { readonly: true })!;
    try {
      const rows = store.history().reverse();
      assert.deepEqual(rows.map(r => r.type), ['set', ...Array(6).fill('rejected')]);
      assert.deepEqual([rows[0]!.by, rows[0]!.why, rows[0]!.before, rows[0]!.after], ['CROWN', quote, fallback, cap]);
    } finally { store.close(); }
    const usd = loadOpsRegistry().reg!.keys.filter(k => k.currency === 'USD');
    const account = usd.find(k => k.file === 'llm/accounts.yaml')!;
    const hands = usd.find(k => k.file === 'burst-actuators.yaml')!;
    await write('DIRECTOR', 91.5, 0, quote, account.pattern);
    await write('CROWN', 92, 0, quote, hands.pattern);
    assert.equal(getPath(readLlmPackRaw().raw!.accounts, account.path), 91.5);
    assert.equal(liveHandPoolScalePolicy().budgetUsdPerDay, 92);
    await write('DIRECTOR', null, 0);
    assert.equal(loadSpotPolicy().budget.monthlyKrw, fallback);
    return { cap, fallback, refused: 6 };
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previous;
    process.exitCode = exit ?? 0;
    resetOpsValuesMemo();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-OPS-VALUES-MONEY-KEYS-PROOF',
  title: 'CEO budget changes reach the spot guard and agent writes are audited and refused',
  async run(ctx) {
    try {
      ctx.recorder.event('ops-values.money', await moneyScene(ctx.universeRoot));
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];

// Proves FLEET-BRAIN-TIER-BY-DIFFICULTY only.
// C1·C2 → #48333 FLEET-REPAIR-CAPSULE-SHAPE · budget retry → #48342 FLEET-IMPLEMENT-BUDGET-RETRY.
import { deepEqual, equal, notEqual, ok } from 'node:assert/strict';
import { fleetLaunchGoals, parseGoalsText } from '../../../cli/fleet-cli.js';
import { brainReceiptFor, loadSupplyContract } from '../../../kit/brain-supply/index.js';
import { fleetBrainRequest } from '../../../kit/brain-supply/fleet.js';
import { resolveBrain, seedBrainEnv } from '../../../kit/brain-supply/live.js';
import { effectiveMix, loadMix, usageCurveFactor } from '../../../kit/resource-facts/llm-mix.js';
import { batchBrainPayer, batchGoalPayer, runFleetBatch, withBrainReceipt } from '../../../worker/fleet-batch.js';
import { decomposeBatchGoals } from '../../../worker/fleet-decompose-batch.js';
import { host, POLICY } from '../../../worker/fixtures/fleet-batch-policy.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-FLEET-REPAIR-CAPSULE-SHAPE-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Difficulty and subscription usage choose the capsule brain.',
  async run(ctx) {
    try {
      const contract = loadSupplyContract();
      const mix = loadMix().policy!;
      const base = mix.mix['hand-hard']!.subscription!;
      const members = Object.keys(base).filter(name => resolveBrain(name)?.billing === 'subscription');
      const cooled = members.find(name => usageCurveFactor(mix, mix.payers[name]!, 100) === 0)!;
      ok(cooled);
      const payer = mix.payers[cooled]!;
      const weights = effectiveMix(base, mix, { [payer]: usageCurveFactor(mix, payer, 100) });
      const [parsed] = parseGoalsText('[{"priority":"P0","goal":"Fix the gate"}]');
      ok(parsed);
      const goal = { goal: parsed.goal, priority: parsed.priority, id: 'sample' };
      const request = fleetBrainRequest(goal, undefined, contract, () => weights);
      equal(request.tier, 'hard');
      const receipt = async (choice: ReturnType<typeof fleetBrainRequest>) => {
        const result = await brainReceiptFor({ ...choice, who: 'simulation', what: goal.id, how_many: 1 }, contract,
          { resolve: name => resolveBrain(name), seed: seedBrainEnv, now: () => 0, ping: async () => ({ ok: true, toolCalls: 1 }) }, null);
        ok(result.ok, 'Expected a live subscription receipt');
        return result.receipt.brain.name;
      };
      const chosen = await receipt(request);
      for (const name of members) {
        const only = fleetBrainRequest(goal, undefined, contract, () => ({ [name]: 100 }));
        equal(await receipt(only), name);
      }
      ok(members.includes(chosen));
      notEqual(mix.payers[chosen], payer);
      equal(await receipt(fleetBrainRequest({ ...goal, brain: cooled }, chosen, contract)), cooled);
      for (const word of ['structural', 'implement'])
        equal(fleetBrainRequest({ id: goal.id, goal: word }, undefined, contract, () => weights).tier, 'hard');
      // An explicit route misses its ping and the brain door's order names the next one. Only the selected fallback consumes a pool slot.
      const preferred = members.find(name => !batchBrainPayer(resolveBrain(name)?.model));
      const fallback = contract.shapes.code!.ladder.find(name => batchBrainPayer(resolveBrain(name)?.model));
      ok(preferred && fallback);
      const named = { ...goal, brain: preferred };
      const result = await brainReceiptFor({ ...fleetBrainRequest(named, undefined, contract), tierLadder: [fallback], who: 'simulation', what: goal.id, how_many: 1 },
        contract, { resolve: name => resolveBrain(name), seed: seedBrainEnv, now: () => 0,
          ping: async brain => ({ ok: brain.name === fallback, toolCalls: brain.name === fallback ? 1 : 0 }) }, null);
      ok(result.ok);
      const supplied = withBrainReceipt(named, result.receipt);
      equal(supplied.brain, preferred);
      const selectedPayer = batchGoalPayer(supplied, preferred);
      ok(selectedPayer);
      equal(selectedPayer, resolveBrain(fallback)!.model.split(':')[0]);
      equal(batchGoalPayer(withBrainReceipt(goal, result.receipt)), selectedPayer);
      const unexpected = async (): Promise<never> => { throw new Error('Closed payer admitted a capsule'); };
      const batch = await runFleetBatch({ goals: [supplied], kind: 'child-harness', host: host(16), policy: POLICY,
        accountGate: { payer: selectedPayer, concurrency: 1, factor: 0 }, fleet: { spawn: unexpected, collect: unexpected, stop: unexpected } });
      const [envelope] = JSON.parse(JSON.stringify(batch)).envelopes;
      equal(envelope.state, 'refused');
      ok(envelope.summary.includes('account ' + selectedPayer + ' paced'));
      equal(envelope.brainReceipt, result.receipt.id);
      equal(envelope.selectedBrain.name, fallback);
      deepEqual(envelope.brainAttempts.map((a: { brain: string; ok: boolean }) => [a.brain, a.ok]), [[preferred, false], [fallback, true]]);
      ok(!('brainEnv' in envelope));

      // Route a supplied sub-cell and a fresh child through the same launch merge as fleet batch.
      const parent = { ...supplied, cellId: 'parent-cell' };
      const children = [
        { ...supplied, id: 'first', parent: parent.cellId },
        { id: 'second', goal: 'Implement the second part', parent: parent.cellId },
      ];
      const split = decomposeBatchGoals(children, async child => ({
        goal: child.id, terminal: 'launch', runId: id, path: [], size: null, plan: null,
        lanes: [], prs: {}, card: null, autopsy: null, summary: 'sub-cell',
      }));
      const launch = await fleetLaunchGoals([parent], [], split);
      const splitBatch = await runFleetBatch({ goals: launch, kind: 'child-harness', host: host(16), policy: POLICY,
        accountGate: { payer: selectedPayer, concurrency: 1, factor: 0 }, fleet: { spawn: unexpected, collect: unexpected, stop: unexpected } });
      const { envelopes } = JSON.parse(JSON.stringify(splitBatch));
      deepEqual(envelopes.map((e: { id: string }) => e.id), ['first', 'second']);
      for (const child of envelopes) {
        equal(child.brainReceipt, result.receipt.id);
        deepEqual(child.selectedBrain, result.receipt.brain);
        deepEqual(child.brainAttempts, result.receipt.attempts);
        ok(!('brainEnv' in child));
        ok(child.summary.includes('account ' + selectedPayer + ' paced'));
      }

      const off = { ...contract, fleet: { ...contract.fleet!, tiers: {} } };
      notEqual(fleetBrainRequest(goal, undefined, off, () => weights).tier, 'hard');

      ctx.recorder.event('fleet.repair', { chosen, tierOff: 'RED' });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'Fleet capsule contract failed', diff: error instanceof Error ? error.stack ?? error.message : String(error) }; }
  },
}];

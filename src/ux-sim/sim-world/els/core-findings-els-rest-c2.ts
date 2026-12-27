// CORE-FINDINGS-ELS-REST-C2: exercise the real fleet batch door and preserve the ELS Git-label behavior.
// Reuse the existing literal checks, not a second implementation of policy or of the prior ELS scene.
import { simWorldScenarios as fleetScenarios } from '../fleet/fleet-brain-tier-by-difficulty.js';
import { simWorldScenarios as elsScenarios } from './core-findings-els-rest-c1.js';
import { strict as assert } from 'node:assert';
import { loadLlmCatalog } from '../../../kit/resource-facts/llm-catalog.js';
import { effectiveMix, loadMix, usageCurveFactor } from '../../../kit/resource-facts/llm-mix.js';
import { fleetBrainRequest } from '../../../kit/brain-supply/fleet.js';
import { brainReceiptFor, loadSupplyContract } from '../../../kit/brain-supply/index.js';
import { resolveBrain, seedBrainEnv } from '../../../kit/brain-supply/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { proofAsks } from '../../../land-graph/train/proof-only.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-ELS-REST-C2',
  title: 'Fleet difficulty selects the subscription brain tier without regressing ELS',
  async run(ctx) {
    // The train reads the PR body, not the commit message: prove both sides of its real gate.
    const proofFacts = { names: ['CORE-FINDINGS-ELS-REST-C2'], cells: [{ id: 'CORE-FINDINGS-ELS-REST-C2', kind: 'code', owner: null }], exemptKinds: [], exemptIds: /$^/ };
    assert.equal(proofAsks({ ...proofFacts, body: '' })?.cell, 'CORE-FINDINGS-ELS-REST-C2');
    assert.equal(proofAsks({ ...proofFacts, body: 'Changes: tests only — CORE-FINDINGS-ELS-REST-C2 verifies fleet subscription routing and preserves the existing ELS Git-label behavior; this PR does not change product code.' }), null);
    const fleet = fleetScenarios.find(scene => scene.id === 'FLEET-BRAIN-TIER-BY-DIFFICULTY');
    if (!fleet) return simWorldFailure('Fleet tier scenario missing');
    const tier = await fleet.run(ctx);
    if (!tier.ok) return tier;
    // The hard row deliberately excludes some catalog routes. Synthetic membership exercises
    // every subscription without silently changing which routes the live policy permits.
    const catalog = loadLlmCatalog();
    const routes = catalog.models.flatMap(model => model.routes).filter(route => route.billing === 'subscription');
    assert.ok(routes.length > 0, 'subscription catalog must not be empty');
    const mix = loadMix().policy;
    assert.ok(mix, 'usage mix policy must be readable');
    const contract = loadSupplyContract();
    const port = { resolve: (name: string) => resolveBrain(name, catalog), seed: seedBrainEnv,
      now: () => 0, ping: async () => ({ ok: true, toolCalls: 1 }) };
    for (const route of routes) {
      // A common curve is used as synthetic quota input, not as a claim about this route's real payer.
      const policy = { ...mix, payers: { ...mix.payers, [route.name]: 'openai-codex' } };
      const base = { [route.name]: 100 };
      const open = effectiveMix(base, policy, { 'openai-codex': usageCurveFactor(mix, 'openai-codex', 0) });
      const closed = effectiveMix(base, policy, { 'openai-codex': usageCurveFactor(mix, 'openai-codex', 95) });
      const goal = { id: `subscription-${route.name}`, goal: 'Implement the feature' };
      const ask = fleetBrainRequest(goal, undefined, contract, () => open);
      assert.equal(ask.tier, 'hard', route.name);
      assert.deepEqual(ask.tierLadder, [route.name], route.name);
      const receipt = await brainReceiptFor({ ...ask, who: 'sim', what: goal.id, how_many: 1 }, contract, port, null);
      assert.ok(receipt.ok, route.name);
      assert.equal(receipt.receipt.brain.name, route.name);
      assert.equal(receipt.receipt.brain.billing, 'subscription');
      const exhausted = fleetBrainRequest(goal, undefined, contract, () => closed);
      assert.deepEqual(exhausted.tierLadder, [], route.name);
      const refusal = await brainReceiptFor({ ...exhausted, who: 'sim', what: goal.id, how_many: 1 }, contract, port, null);
      assert.equal(refusal.ok, false, route.name);
    }
    ctx.recorder.event('subscription-catalog', { routes: routes.length });
    const els = elsScenarios.find(scene => scene.id === 'CORE-FINDINGS-ELS-REST-C1');
    if (!els) return simWorldFailure('ELS C1 scenario missing');
    const previous = await els.run(ctx);
    if (!previous.ok) return previous;
    ctx.recorder.event('core-findings-els-rest-c2', { fleet: 'passed', els: 'passed' });
    return { ok: true };
  },
}];

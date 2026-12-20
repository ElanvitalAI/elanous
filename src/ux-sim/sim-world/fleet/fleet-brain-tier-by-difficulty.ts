// The fleet batch's real request and receipt path, with deterministic usage and a fake ping device.
import { deepEqual, equal, ok } from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseGoalsText } from '../../../cli/fleet-cli.js';
import { fleetBrainRequest } from '../../../kit/brain-supply/fleet.js';
import { brainReceiptFor, loadSupplyContract } from '../../../kit/brain-supply/index.js';
import { resolveBrain, seedBrainEnv } from '../../../kit/brain-supply/live.js';
import { effectiveMix, loadMix, usageCurveFactor } from '../../../kit/resource-facts/llm-mix.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-BRAIN-TIER-BY-DIFFICULTY',
  title: 'Fleet difficulty selects the subscription brain tier',
  async run(ctx) {
    try {
      const contract = loadSupplyContract();
      const mix = loadMix().policy!;
      const base = mix.mix['hand-hard']!.subscription!;
      const factors = { 'openai-codex': usageCurveFactor(mix, 'openai-codex', 95) };
      equal(factors['openai-codex'], 0);
      const weights = effectiveMix(base, mix, factors);
      const log = join(ctx.universeRoot, 'brain-pings.jsonl');
      const port = { resolve: resolveBrain, seed: seedBrainEnv, now: () => 0,
        ping: async (brain: { name: string }) => {
          appendFileSync(log, JSON.stringify({ brain: brain.name }) + '\n');
          return { ok: true, toolCalls: 1 };
        } };
      const goals = parseGoalsText(JSON.stringify([
        { id: 'one', goal: 'Fix the gate', priority: 'P0' },
        { id: 'two', goal: 'Structural repair' },
        { id: 'three', goal: 'Implement the feature' },
        { id: 'four', goal: 'Implementation work' },
      ]));
      for (const goal of goals) {
        const request = fleetBrainRequest({ ...goal, id: goal.id! }, undefined, contract, () => weights);
        equal(request.tier, 'hard');
        ok(!request.tierLadder!.includes('terra'));
        const result = await brainReceiptFor({ ...request, who: 'sim', what: goal.id!, how_many: 1 }, contract, port, null);
        ok(result.ok);
        ok(result.receipt.brain.billing === 'subscription');
        ok(result.receipt.brain.name !== 'terra');
      }
      // Each subscription member can be selected, rather than being pinned to a model literal.
      for (const name of ['terra', 'luna', 'glm', 'grok']) {
        const request = fleetBrainRequest({ id: 'candidate', goal: 'Implement' }, undefined, contract, () => ({ [name]: 100 }));
        const result = await brainReceiptFor({ ...request, who: 'sim', what: name, how_many: 1 }, contract, port, null);
        ok(result.ok);
        equal(result.receipt.brain.name, name);
      }
      const named = fleetBrainRequest({ id: 'named', goal: 'Implement', brain: 'terra' }, 'glm', contract, () => weights);
      ok('brain' in named);
      equal(named.brain, 'terra');
      const explicit = await brainReceiptFor({ ...named, who: 'sim', what: 'named', how_many: 1 }, contract, port, null);
      ok(explicit.ok);
      equal(explicit.receipt.brain.name, 'terra');
      const calls = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line).brain);
      equal(calls.length, 9);
      deepEqual(calls.slice(4), ['terra', 'luna', 'glm', 'grok', 'terra']);
      ctx.recorder.event('fleet.tier', { tier: 'hard', pings: calls.length });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'Fleet tier policy failed', diff: error instanceof Error ? error.stack ?? error.message : String(error) };
    }
  },
}];

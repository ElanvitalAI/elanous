import assert from 'node:assert/strict';
import { harnessLaunchBudgetDecision } from '../../../execution-loop/launch-gate.js';
import type { GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { conditionRest } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import { effectiveFallbackChain, normalizeFallbackChain } from '../../../oauth/fallback-chain.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-800BF83174A0AEC448E5-REST-REMAINING',
  title: 'Self-orchestrate launch checks pass the configured provider and duplicate condition answers are not proof',
  async run(ctx) {
    const indexSource = ctx.readProduct('src/index.ts');
    const wiredChecks = indexSource.match(
      /effectiveFallbackChain\(launchPolicy\.llm\?\.fallbackChain,\s*launchPolicy\.llm\?\.provider\)/gu,
    ) ?? [];
    assert.equal(wiredChecks.length, 2, 'both self-orchestrate launch checks must pass launchPolicy.llm?.provider');

    const openrouterChain = normalizeFallbackChain(undefined, 'openrouter').chain;
    assert.deepEqual(openrouterChain, ['openrouter']);
    const glmChain = normalizeFallbackChain(undefined, 'glm').chain;
    assert.deepEqual(glmChain, ['zai']);
    const effective = effectiveFallbackChain(undefined, 'openrouter');
    assert.ok(Array.isArray(effective.chain));

    const judged = harnessLaunchBudgetDecision({
      preference: {
        mode: 'auto',
        chain: openrouterChain.map((provider) => ({ provider })),
        budgetGate: { minHeadroomPercent: 0, onShortfall: 'stop' },
        source: { mode: 'inferred', chain: 'fallbackChain' },
      },
      codexCandidates: [{ name: 'team', usedPercent: 100 }],
      grokUsedPercent: 100,
      maxUsedPercent: { 'openai-codex': 95, grok: 80 },
    } as unknown as Parameters<typeof harnessLaunchBudgetDecision>[0]);
    assert.equal(judged.decision.action, 'proceed');
    assert.equal(judged.decision.provider, 'openrouter');

    const goal = {
      contract: {
        core: [{
          id: 'C1',
          claim: 'This recorded failure does not come back: src/llm-provider-any-one.test.ts > source wiring: both self-orchestrate launch checks pass the configured provider',
        }],
      },
    } as Pick<GoalRow, 'contract'>;
    assert.equal(conditionRest(goal, 'DONE_CONDITION C1 proven observed'), null);
    assert.equal(
      conditionRest(goal, 'DONE_CONDITION C1 proven observed\nDONE_CONDITION C1 proven observed'),
      'REST: REMAINING — C1: This recorded failure does not come back: src/llm-provider-any-one.test.ts > source wiring: both self-orchestrate launch checks pass the configured provider (not-measured: duplicate answers)',
    );
    assert.equal(
      conditionRest(goal, 'DONE_CONDITION C2 proven observed'),
      'REST: REMAINING — C1: This recorded failure does not come back: src/llm-provider-any-one.test.ts > source wiring: both self-orchestrate launch checks pass the configured provider (not-measured: no valid answer)',
    );
    assert.equal(
      conditionRest(goal, 'DONE_CONDITION C1 not-done still failing'),
      'REST: REMAINING — C1: This recorded failure does not come back: src/llm-provider-any-one.test.ts > source wiring: both self-orchestrate launch checks pass the configured provider (not-done: still failing)',
    );

    ctx.recorder.event('fu-main-800bf831', { wiredChecks: wiredChecks.length, duplicateAnswers: 'not-measured' });
    return { ok: true };
  },
}];

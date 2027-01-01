// Proof of the landed review-selection contract using synthetic account usage.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetLlmAccountPackCache } from '../../../kit/resource-facts/llm-accounts.js';
import { resetLlmDecisionCache } from '../../../kit/resource-facts/llm-decide.js';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';
import { handPlan, pickHandModel, type DifficultyTier } from '../../../seat/model-by-difficulty.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const envKeys = ['LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-D2E09DD9EC45992BAED4-PROOF',
  title: 'Review selection excludes GLM and gives hard an available reviewer',
  async run(ctx) {
    const saved = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
    const dir = join(ctx.universeRoot, 'review-policy');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'pack.yaml'), llmAccountsViewYaml());
    process.env.LLM_ACCOUNT_POLICY_PACK = join(dir, 'pack.yaml');
    process.env.LLM_ACCOUNT_POLICY_OVERLAY = join(dir, 'absent.yaml');
    process.env.RESOURCE_FACTS_LEDGER = join(dir, 'events.jsonl');
    process.env.ELANOUS_STATE_DIR = join(ctx.universeRoot, 'state');
    resetLlmAccountPackCache();
    resetLlmDecisionCache();
    try {
      const plan = handPlan();
      if (plan.source !== 'pack') return simWorldFailure('plan-source', `expected pack, got ${plan.source}`);
      const scenarios = [
        { name: 'open', share: (_provider: string) => 0, credits: true },
        { name: 'full', share: (_provider: string) => 1, credits: false },
        { name: 'codex-only-open', share: (provider: string) => provider === 'openai-codex' ? 0 : 1, credits: true },
        { name: 'codex-only-closed', share: (provider: string) => provider === 'openai-codex' ? 0 : 1, credits: false },
      ];
      for (const tier of ['hard', 'medium', 'easy'] as const satisfies readonly DifficultyTier[]) {
        for (const input of scenarios) {
          const result = pickHandModel(tier, input.share, { plan, use: 'review', creditsAllowed: () => input.credits, seed: `proof-${ctx.seed}-${tier}` });
          ctx.recorder.event('review-selection', { tier, input: input.name, result });
          if (result.none) {
            if (!result.note?.trim()) return simWorldFailure('missing-none-reason', `${tier}/${input.name}`);
            if (tier === 'hard' && input.name === 'open') return simWorldFailure('hard-reviewer-missing', JSON.stringify(result));
          } else {
            if (!result.model || result.provider === 'glm' || result.model.toLowerCase().includes('glm'))
              return simWorldFailure('invalid-reviewer', `${tier}/${input.name}: ${result.provider}/${result.model}`);
          }
        }
      }
      return { ok: true };
    } finally {
      for (const key of envKeys) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
      resetLlmAccountPackCache();
      resetLlmDecisionCache();
    }
  },
}];

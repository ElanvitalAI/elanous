// TEST-BACK-SHIPPED-PLAN-REVIEW-PICK — Shipped handPlan never gives a review to GLM and hard has a reviewer when budget is open.
// Keep the entrypoint aligned with the focused test and simulation pack.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetLlmAccountPackCache } from '../../../kit/resource-facts/llm-accounts.js';
import { resetLlmDecisionCache } from '../../../kit/resource-facts/llm-decide.js';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';
import { handPlan, pickHandModel, type DifficultyTier, type HandPick } from '../../../seat/model-by-difficulty.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PACK_ENV = ['LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR'] as const;
const TIERS: readonly DifficultyTier[] = ['hard', 'medium', 'easy'];
const SCENARIO_ID = 'TEST-BACK-SHIPPED-PLAN-REVIEW-PICK';

const isGlm = (m: HandPick): boolean =>
  !m.none && (m.provider === 'glm' || m.model.toLowerCase().includes('glm'));

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: SCENARIO_ID,
    title: 'Shipped handPlan never gives a review to GLM and hard has a reviewer when budget is open',
    async run(ctx) {
      const savedEnv: Record<string, string | undefined> = {};
      for (const k of PACK_ENV) savedEnv[k] = process.env[k];
      const policyDir = join(ctx.universeRoot, 'policy');
      mkdirSync(policyDir, { recursive: true });
      writeFileSync(join(policyDir, 'pack.yaml'), llmAccountsViewYaml());
      process.env.LLM_ACCOUNT_POLICY_PACK = join(policyDir, 'pack.yaml');
      process.env.LLM_ACCOUNT_POLICY_OVERLAY = join(policyDir, 'no-overlay.yaml');
      process.env.RESOURCE_FACTS_LEDGER = join(policyDir, 'events.jsonl');
      process.env.ELANOUS_STATE_DIR = join(ctx.universeRoot, 'state');
      resetLlmAccountPackCache();
      resetLlmDecisionCache();

      try {
        const plan = handPlan();
        if (plan.source !== 'pack') {
          return simWorldFailure('shipped-plan-source', `expected plan.source=pack, got ${plan.source}`);
        }

        const checkNonGlmOrReasonedNone = (label: string, m: HandPick) => {
          if (m.none) {
            if (!m.note || m.note.trim().length === 0) {
              return simWorldFailure(`${label}-none-missing-reason`, JSON.stringify(m));
            }
            return null;
          }
          if (isGlm(m)) {
            return simWorldFailure(`${label}-picked-glm`, `${m.provider}/${m.model}`);
          }
          return null;
        };

        for (const tier of TIERS) {
          const seedTag = `sim-${ctx.seed}-${tier}`;
          // C1 + U1: open budget
          const open = pickHandModel(tier, () => 0, { plan, use: 'review', creditsAllowed: () => true, seed: seedTag });
          const openErr = checkNonGlmOrReasonedNone(`open-${tier}`, open);
          if (openErr) return openErr;
          if (tier === 'hard' && (open.none || !open.model)) {
            return simWorldFailure('hard-open-no-reviewer', JSON.stringify(open));
          }

          // C1: all subscriptions full, no credits
          const full = pickHandModel(tier, () => 1, { plan, use: 'review', creditsAllowed: () => false, seed: seedTag });
          const fullErr = checkNonGlmOrReasonedNone(`full-${tier}`, full);
          if (fullErr) return fullErr;

          // E1: every subscription but codex is full (credits open & closed)
          const nonCodexOpenCredits = pickHandModel(tier, (p) => (p === 'openai-codex' ? 0 : 1), {
            plan,
            use: 'review',
            creditsAllowed: () => true,
            seed: seedTag,
          });
          const e1OpenErr = checkNonGlmOrReasonedNone(`non-codex-full-open-credits-${tier}`, nonCodexOpenCredits);
          if (e1OpenErr) return e1OpenErr;

          const nonCodexNoCredits = pickHandModel(tier, (p) => (p === 'openai-codex' ? 0 : 1), {
            plan,
            use: 'review',
            creditsAllowed: () => false,
            seed: seedTag,
          });
          const e1ClosedErr = checkNonGlmOrReasonedNone(`non-codex-full-no-credits-${tier}`, nonCodexNoCredits);
          if (e1ClosedErr) return e1ClosedErr;

          ctx.recorder.event('shipped-plan.review-pick', {
            tier,
            open: open.none ? 'none' : `${open.provider}/${open.model}`,
            full: full.none ? 'none' : `${full.provider}/${full.model}`,
            nonCodexOpenCredits: nonCodexOpenCredits.none ? 'none' : `${nonCodexOpenCredits.provider}/${nonCodexOpenCredits.model}`,
            nonCodexNoCredits: nonCodexNoCredits.none ? 'none' : `${nonCodexNoCredits.provider}/${nonCodexNoCredits.model}`,
          });
        }

        return { ok: true };
      } finally {
        for (const k of PACK_ENV) {
          if (savedEnv[k] === undefined) delete process.env[k];
          else process.env[k] = savedEnv[k];
        }
        resetLlmAccountPackCache();
        resetLlmDecisionCache();
      }
    },
  },
];

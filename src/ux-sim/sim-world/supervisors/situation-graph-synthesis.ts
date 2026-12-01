import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import {
  loadSituationSynthesisPolicy,
  SituationBudgetExceededError,
  SituationGraphRegistry,
} from '../../../graph-runner/situation-graph-synthesis.js';

const REPO = resolve(import.meta.dir, '../../../..');
const POLICY_YAML = join(REPO, 'graphs/policies/situation-graph-synthesis.yaml');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-SITUATION-GRAPH-SYNTHESIS',
    title: 'Unseen cluster -> 1 investigation graph instance -> 0 budget overruns -> ledger-only after TTL expiry',
    async run(ctx) {
      const policy = loadSituationSynthesisPolicy(POLICY_YAML);
      const registry = new SituationGraphRegistry(policy);
      const t0 = 1733011200000;

      const opened = registry.synthesizeInvestigation(
        {
          clusterId: `unseen-cluster-s${ctx.seed}`,
          summary: 'Novel cross-asset shock cluster requiring deep investigation',
          noveltyScore: 0.89,
          relationShockScore: 0.74,
          requestedCapabilities: ['firecrawl', 'omni-crawl', 'social-pulse', 'fc-dev', 'aside-read', 'omni-market'],
          seedEntities: ['currency:USDKRW', 'sector:kr-semis'],
        },
        t0,
      );
      if (!opened.opened) {
        return { ok: false, reason: 'unseen cluster failed to open investigation instance', diff: 'opened=false' };
      }

      const activeBeforeExpiry = registry.activeInstances().length;
      registry.consumeBudget(opened.instance.instanceId, { llmCalls: 5, toolCalls: 10 }, t0 + 5000);

      let overrunBlocked = false;
      try {
        registry.consumeBudget(opened.instance.instanceId, { llmCalls: 2 }, t0 + 6000);
      } catch (err) {
        overrunBlocked = err instanceof SituationBudgetExceededError;
      }

      const budgetOverruns = (opened.instance.usedLlmCalls > opened.instance.maxLlmCalls ? 1 : 0)
        + (opened.instance.usedToolCalls > opened.instance.maxToolCalls ? 1 : 0);

      registry.recordHypothesisOutput(
        opened.instance.instanceId,
        {
          hypothesisEntities: ['currency:USDKRW', 'sector:kr-semis'],
          hypothesisEdges: [{ from: 'currency:USDKRW', to: 'sector:kr-semis', relation: 'margin_shock' }],
          draftPlaybookId: `draft-s${ctx.seed}`,
        },
        t0 + 7000,
      );

      registry.reapExpired(t0 + policy.lifecycle.ttlMs);
      const activeAfterExpiry = registry.activeInstances().length;
      const ledgerActions = registry.ledger().map((e) => e.action);

      ctx.recorder.event('situation.synthesis', {
        activeBeforeExpiry,
        activeAfterExpiry,
        overrunBlocked,
        budgetOverruns,
        ledgerActions,
      });

      const ok = activeBeforeExpiry === 1
        && activeAfterExpiry === 0
        && overrunBlocked
        && budgetOverruns === 0
        && ledgerActions.includes('opened')
        && ledgerActions.includes('expired');

      return ok
        ? { ok: true }
        : {
            ok: false,
            reason: 'situation synthesis lifecycle or budget invariant failed',
            diff: JSON.stringify({ activeBeforeExpiry, activeAfterExpiry, overrunBlocked, budgetOverruns, ledgerActions }),
          };
    },
  },
];

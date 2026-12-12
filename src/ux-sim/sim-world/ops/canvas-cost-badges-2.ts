import { isDeepStrictEqual } from 'node:util';
import {
  calculateRunEventCostShares,
  estimateAutomationMonthlyCost,
} from '../../../../apps/pwa/src/components/workflows/cost-badges.js';
import { latestNodeResult } from '../../../../apps/pwa/src/components/workflows/node-run-result.js';
import type { WorkflowRunEvent } from '../../../../apps/pwa/src/nexus/client.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANVAS-COST-BADGES-2',
  title: 'Verify workflow run cost badges and the Automation monthly estimate',
  async run(ctx) {
    const nodeId = 'summarize';
    const successfulResult = {
      ok: true, output: 'summary', durationMs: 2_400,
      usage: { inputTokens: 1_200, outputTokens: 800 },
      cost: { subscriptionUsd: 0.25, apiUsd: 0.5, grantUsd: 0.25 },
    };
    const events: WorkflowRunEvent[] = [
      { type: 'node_done', nodeId, result: successfulResult },
      {
        type: 'node_done',
        nodeId,
        result: { ok: false, output: '', error: 'Retry failed', durationMs: 300 },
      },
    ];
    const completed = events.slice(0, 1);
    const result = latestNodeResult(completed, nodeId);
    const observed = {
      badges: { seconds: result?.seconds, tokens: result?.tokens, costShares: result?.costShares },
      latestRetry: latestNodeResult(events, nodeId),
      monthly: estimateAutomationMonthlyCost(20, calculateRunEventCostShares(completed)),
      monthlyAfterRetry: estimateAutomationMonthlyCost(20, calculateRunEventCostShares(events)),
    };
    const expected = {
      badges: {
        seconds: 2.4,
        tokens: 2_000,
        costShares: {
          subscriptionUsd: 0.25, apiUsd: 0.5, grantUsd: 0.25, totalUsd: 1,
          subscriptionShare: 0.25, apiShare: 0.5, grantShare: 0.25,
        },
      },
      latestRetry: { ok: false, output: '', error: 'Retry failed', durationMs: 300 },
      monthly: {
        subscriptionUsd: 5, apiUsd: 10, grantUsd: 5, totalUsd: 20,
        subscriptionShare: 0.25, apiShare: 0.5, grantShare: 0.25,
        seconds: 48, tokens: 40_000,
      },
      monthlyAfterRetry: null,
    };
    ctx.recorder.event('pwa.node-run-cost-badges', observed);
    return isDeepStrictEqual(observed, expected)
      ? { ok: true }
      : { ok: false, diff: JSON.stringify({ observed, expected }) };
  },
}];

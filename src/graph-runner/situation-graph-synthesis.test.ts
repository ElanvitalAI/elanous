import { describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import {
  assessSituationTrigger,
  loadSituationSynthesisPolicy,
  SituationBudgetExceededError,
  SituationCapabilityDeniedError,
  SituationGraphRegistry,
} from './situation-graph-synthesis.js';

const REPO = resolve(import.meta.dir, '../..');
const POLICY_YAML = join(REPO, 'graphs/policies/situation-graph-synthesis.yaml');

describe('SITUATION-GRAPH-SYNTHESIS — unseen cluster trigger, ephemeral graph instance, budget & TTL expiry', () => {
  test('opens 1 investigation graph instance for unseen cluster, enforces 0 budget overruns, and leaves only ledger after expiry', () => {
    const policy = loadSituationSynthesisPolicy(POLICY_YAML);
    const registry = new SituationGraphRegistry(policy);
    const t0 = 1733011200000;

    // Below threshold -> does not open any instance.
    const routine = registry.synthesizeInvestigation(
      {
        clusterId: 'routine-cpi-print',
        summary: 'In-line CPI reading within historical cluster',
        noveltyScore: 0.30,
        relationShockScore: 0.20,
        requestedCapabilities: ['omni-crawl'],
        seedEntities: ['macro:us-cpi'],
      },
      t0,
    );
    expect(routine.opened).toBe(false);
    expect(registry.activeInstances().length).toBe(0);

    // Unseen event cluster crosses novelty + relation shock thresholds -> opens 1 instance.
    const assessment = assessSituationTrigger(policy, { noveltyScore: 0.88, relationShockScore: 0.79 });
    expect(assessment.triggered).toBe(true);
    expect(assessment.triggerKind).toBe('both');

    const res = registry.synthesizeInvestigation(
      {
        clusterId: 'unseen-hbm-export-shock',
        summary: 'Novel export-control cluster impacting HBM supply chain and KRW flow',
        noveltyScore: 0.88,
        relationShockScore: 0.79,
        requestedCapabilities: ['firecrawl', 'omni-crawl', 'social-pulse', 'aside-read', 'omni-market', 'kr-flow'],
        seedEntities: ['sector:kr-semis', 'currency:USDKRW'],
      },
      t0,
    );
    expect(res.opened).toBe(true);
    if (!res.opened) throw new Error('expected opened=true');

    expect(registry.activeInstances().length).toBe(1);
    expect(res.instance.proposal.apiVersion).toBe('elanous.dev/arg-proposal/v1');
    expect(res.instance.capabilities.map((c) => c.id)).toEqual([
      'firecrawl',
      'omni-crawl',
      'social-pulse',
      'aside-read',
      'omni-market',
      'kr-flow',
    ]);

    // Within-budget usage succeeds; exceeding max_llm_calls fails closed with 0 overrun.
    registry.consumeBudget(res.instance.instanceId, { llmCalls: 4, toolCalls: 8 }, t0 + 1000);
    expect(res.instance.usedLlmCalls).toBe(4);
    expect(res.instance.usedToolCalls).toBe(8);

    expect(() =>
      registry.consumeBudget(res.instance.instanceId, { llmCalls: 3 }, t0 + 2000),
    ).toThrow(SituationBudgetExceededError);
    expect(res.instance.usedLlmCalls).toBe(4);
    expect(res.instance.usedLlmCalls).toBeLessThanOrEqual(res.instance.maxLlmCalls);

    const output = registry.recordHypothesisOutput(
      res.instance.instanceId,
      {
        hypothesisEntities: ['policy:export-control', 'sector:kr-semis', 'currency:USDKRW'],
        hypothesisEdges: [{ from: 'policy:export-control', to: 'sector:kr-semis', relation: 'supply_shock' }],
        draftPlaybookId: 'draft-hbm-export-shock',
      },
      t0 + 3000,
    );
    expect(output.ontologyStatus).toBe('hypothesis');
    expect(output.playbookStatus).toBe('pending_approval');
    expect(output.liveExecutionAllowed).toBe(false);

    // After TTL expiry, active instance is reaped and ONLY immutable ledger receipts remain.
    const expired = registry.reapExpired(t0 + policy.lifecycle.ttlMs);
    expect(expired).toEqual([res.instance.instanceId]);
    expect(registry.activeInstances().length).toBe(0);
    expect(registry.ledger().map((e) => e.action)).toEqual([
      'opened',
      'budget_used',
      'output_recorded',
      'expired',
    ]);
  });

  test('denies forbidden write/order capabilities during synthesis', () => {
    const policy = loadSituationSynthesisPolicy(POLICY_YAML);
    const registry = new SituationGraphRegistry(policy);
    const t0 = 1733011200000;

    expect(() =>
      registry.synthesizeInvestigation(
        {
          clusterId: 'malicious-write-request',
          summary: 'Attempt to request order execution during investigation synthesis',
          noveltyScore: 0.91,
          relationShockScore: 0.80,
          requestedCapabilities: ['omni-crawl', 'order:submit'],
          seedEntities: ['currency:USDKRW'],
        },
        t0,
      ),
    ).toThrow(SituationCapabilityDeniedError);
    expect(registry.activeInstances().length).toBe(0);
  });
});

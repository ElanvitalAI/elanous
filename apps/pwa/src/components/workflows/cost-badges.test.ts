import { describe, expect, it } from 'bun:test';
import type { WorkflowRunEvent } from '@/nexus/client';
import {
  calculateCostShares,
  calculateRunEventCostShares,
  estimateAutomationMonthlyCost,
  resolveWorkflowAutomationRunsPerMonth,
  type CostShareEntry,
} from './cost-badges';

const SEED_SUBSCRIPTION_HEAVY: readonly CostShareEntry[] = [
  {
    status: 'done',
    ok: true,
    durationMs: 2_400,
    inputTokens: 1_200,
    outputTokens: 800,
    usd: 0.6,
    billing: 'subscription',
  },
  {
    status: 'done',
    ok: true,
    durationMs: 1_600,
    tokens: 500,
    usd: 0.4,
    billing: 'api',
  },
];

const SEED_MIXED_GRANT_AND_API: readonly CostShareEntry[] = [
  {
    status: 'done',
    ok: true,
    durationMs: 3_000,
    tokens: 3_000,
    subscriptionUsd: 0.25,
    apiUsd: 0.25,
    grantUsd: 0.5,
  },
];

const SEED_GRANT_WITH_API_OVERFLOW: readonly CostShareEntry[] = [
  {
    status: 'done',
    ok: true,
    durationMs: 1_500,
    tokens: 1_000,
    usd: 0.5,
    grantId: 'grant-123',
  },
  {
    status: 'done',
    ok: true,
    durationMs: 500,
    tokens: 200,
    usd: 0.5,
    billing: 'subscription',
    paidUsd: 0.2,
  },
];

describe('calculateCostShares — three named synthetic seeds', () => {
  it('seed 1 (SEED_SUBSCRIPTION_HEAVY): splits subscription and API shares literally', () => {
    expect(calculateCostShares(SEED_SUBSCRIPTION_HEAVY)).toEqual({
      subscriptionUsd: 0.6,
      apiUsd: 0.4,
      grantUsd: 0,
      totalUsd: 1,
      subscriptionShare: 0.6,
      apiShare: 0.4,
      grantShare: 0,
      seconds: 4,
      tokens: 2_500,
    });
  });

  it('seed 2 (SEED_MIXED_GRANT_AND_API): splits subscription, API and grant shares literally', () => {
    expect(calculateCostShares(SEED_MIXED_GRANT_AND_API)).toEqual({
      subscriptionUsd: 0.25,
      apiUsd: 0.25,
      grantUsd: 0.5,
      totalUsd: 1,
      subscriptionShare: 0.25,
      apiShare: 0.25,
      grantShare: 0.5,
      seconds: 3,
      tokens: 3_000,
    });
  });

  it('seed 3 (SEED_GRANT_WITH_API_OVERFLOW): attributes grantId and subscription paidUsd overflow', () => {
    expect(calculateCostShares(SEED_GRANT_WITH_API_OVERFLOW)).toEqual({
      subscriptionUsd: 0.3,
      apiUsd: 0.2,
      grantUsd: 0.5,
      totalUsd: 1,
      subscriptionShare: 0.3,
      apiShare: 0.2,
      grantShare: 0.5,
      seconds: 2,
      tokens: 1_200,
    });
  });

  it('scales qualifying per-run shares to monthly Automation estimate', () => {
    const perRun = calculateCostShares(SEED_MIXED_GRANT_AND_API);
    expect(estimateAutomationMonthlyCost(30, perRun)).toEqual({
      subscriptionUsd: 7.5,
      apiUsd: 7.5,
      grantUsd: 15,
      totalUsd: 30,
      subscriptionShare: 0.25,
      apiShare: 0.25,
      grantShare: 0.5,
      seconds: 90,
      tokens: 90_000,
    });
  });
});

describe('non-qualifying inputs outside the completion condition remain unchanged', () => {
  it('returns null for empty, failed, running, pending, skipped, unknown-billing, or zero-cost entries', () => {
    expect(calculateCostShares([])).toBeNull();
    expect(
      calculateCostShares([
        { status: 'running', usd: 1, billing: 'api' },
        { status: 'pending', ok: true, usd: 1, billing: 'api' },
        { status: 'queued', usd: 1, billing: 'subscription' },
        { status: 'waiting', usd: 1, billing: 'grant' },
        { status: 'cancelled', usd: 1, billing: 'api' },
        { usd: 1, billing: 'api' },
        { status: 'skipped', usd: 1, billing: 'subscription' },
        { status: 'done', ok: false, usd: 1, billing: 'api' },
        { status: 'done', ok: true, usd: 1, billing: 'unknown' },
        { status: 'done', ok: true, usd: Number.NaN, billing: 'api' },
      ]),
    ).toBeNull();
  });

  it('withholds total when a run mixes known-attribution and unknown-attribution completed entries', () => {
    expect(
      calculateCostShares([
        { status: 'done', ok: true, durationMs: 1_000, tokens: 400, usd: 0.4, billing: 'api' },
        { status: 'done', ok: true, durationMs: 1_000, tokens: 600, usd: 0.6, billing: 'unknown' },
      ]),
    ).toBeNull();

    expect(
      calculateCostShares([
        { status: 'done', ok: true, durationMs: 1_000, tokens: 400, usd: 0.4, billing: 'subscription' },
        { status: 'done', ok: true, durationMs: 1_000, tokens: 600, usd: 0.6 },
      ]),
    ).toBeNull();

    expect(
      calculateCostShares([
        { status: 'done', ok: true, durationMs: 1_000, tokens: 400, usd: 0.4, billing: 'api' },
        { status: 'done', ok: true, durationMs: 1_000, tokens: 600 },
      ]),
    ).toBeNull();
  });

  it('withholds run-level total when mixed WorkflowRunEvent entries include a node_done without cost fields', () => {
    const mixedEvents: WorkflowRunEvent[] = [
      {
        type: 'node_done',
        nodeId: 'n1',
        result: {
          ok: true,
          output: 'ok',
          durationMs: 1_000,
          cost: { tokens: 400, usd: 0.4, billing: 'api' },
        } as WorkflowRunEvent['result'],
      },
      {
        type: 'node_done',
        nodeId: 'n2',
        result: { ok: true, output: 'ok', durationMs: 500 },
      },
    ];
    expect(calculateRunEventCostShares(mixedEvents)).toBeNull();
    expect(calculateRunEventCostShares(mixedEvents, 'n1')).toEqual({
      subscriptionUsd: 0,
      apiUsd: 0.4,
      grantUsd: 0,
      totalUsd: 0.4,
      subscriptionShare: 0,
      apiShare: 1,
      grantShare: 0,
      seconds: 1,
      tokens: 400,
    });
  });

  it('returns null for standard WorkflowRunEvent without cost/billing metadata (same as main)', () => {
    const plainMainEvents: WorkflowRunEvent[] = [
      { type: 'node_start', nodeId: 'n1' },
      {
        type: 'node_done',
        nodeId: 'n1',
        result: { ok: true, output: 'ok', durationMs: 142 },
      },
    ];
    expect(calculateRunEventCostShares(plainMainEvents, 'n1')).toBeNull();
  });

  it('extracts qualifying cost shares from node_done WorkflowRunEvent', () => {
    const events: WorkflowRunEvent[] = [
      {
        type: 'node_done',
        nodeId: 'n1',
        result: {
          ok: true,
          output: 'ok',
          durationMs: 2_000,
          cost: { tokens: 1_000, usd: 0.5, billing: 'api' },
        } as WorkflowRunEvent['result'],
      },
    ];
    expect(calculateRunEventCostShares(events, 'n1')).toEqual({
      subscriptionUsd: 0,
      apiUsd: 0.5,
      grantUsd: 0,
      totalUsd: 0.5,
      subscriptionShare: 0,
      apiShare: 1,
      grantShare: 0,
      seconds: 2,
      tokens: 1_000,
    });
  });

  it('includes duration and tokens from free completed entries when mixed with paid entries', () => {
    expect(
      calculateCostShares([
        { status: 'done', ok: true, durationMs: 1_000, tokens: 400, usd: 0.4, billing: 'api' },
        { status: 'done', ok: true, durationMs: 2_000, tokens: 600, usd: 0, billing: 'subscription' },
      ]),
    ).toEqual({
      subscriptionUsd: 0,
      apiUsd: 0.4,
      grantUsd: 0,
      totalUsd: 0.4,
      subscriptionShare: 0,
      apiShare: 1,
      grantShare: 0,
      seconds: 3,
      tokens: 1_000,
    });

    expect(
      calculateCostShares([
        { status: 'done', ok: true, durationMs: 1_500, tokens: 500, usd: 0.5, billing: 'grant' },
        { status: 'done', ok: true, durationMs: 500, tokens: 250, subscriptionUsd: 0, apiUsd: 0, grantUsd: 0 },
      ]),
    ).toEqual({
      subscriptionUsd: 0,
      apiUsd: 0,
      grantUsd: 0.5,
      totalUsd: 0.5,
      subscriptionShare: 0,
      apiShare: 0,
      grantShare: 1,
      seconds: 2,
      tokens: 750,
    });

    const mixedPaidAndFreeEvents: WorkflowRunEvent[] = [
      {
        type: 'node_done',
        nodeId: 'n1',
        result: {
          ok: true,
          output: 'ok',
          durationMs: 1_000,
          cost: { tokens: 400, usd: 0.4, billing: 'api' },
        } as WorkflowRunEvent['result'],
      },
      {
        type: 'node_done',
        nodeId: 'n2',
        result: {
          ok: true,
          output: 'ok',
          durationMs: 2_000,
          cost: { tokens: 600, usd: 0, billing: 'subscription' },
        } as WorkflowRunEvent['result'],
      },
    ];
    expect(calculateRunEventCostShares(mixedPaidAndFreeEvents)).toEqual({
      subscriptionUsd: 0,
      apiUsd: 0.4,
      grantUsd: 0,
      totalUsd: 0.4,
      subscriptionShare: 0,
      apiShare: 1,
      grantShare: 0,
      seconds: 3,
      tokens: 1_000,
    });
  });

  it('preserves missing seconds or tokens as null when only some completed entries report them', () => {
    expect(
      calculateCostShares([
        { status: 'done', ok: true, durationMs: 1_000, tokens: 400, usd: 0.4, billing: 'api' },
        { status: 'done', ok: true, durationMs: 2_000, usd: 0.6, billing: 'subscription' },
      ]),
    ).toEqual({
      subscriptionUsd: 0.6,
      apiUsd: 0.4,
      grantUsd: 0,
      totalUsd: 1,
      subscriptionShare: 0.6,
      apiShare: 0.4,
      grantShare: 0,
      seconds: 3,
      tokens: null,
    });

    expect(
      calculateCostShares([
        { status: 'done', ok: true, durationMs: 1_000, tokens: 400, usd: 0.4, billing: 'api' },
        { status: 'done', ok: true, tokens: 600, usd: 0, billing: 'subscription' },
      ]),
    ).toEqual({
      subscriptionUsd: 0,
      apiUsd: 0.4,
      grantUsd: 0,
      totalUsd: 0.4,
      subscriptionShare: 0,
      apiShare: 1,
      grantShare: 0,
      seconds: null,
      tokens: 1_000,
    });
  });

  it('returns null for non-positive monthly Automation run counts', () => {
    const perRun = calculateCostShares(SEED_SUBSCRIPTION_HEAVY);
    expect(estimateAutomationMonthlyCost(0, perRun)).toBeNull();
    expect(estimateAutomationMonthlyCost(-5, perRun)).toBeNull();
    expect(estimateAutomationMonthlyCost(30, null)).toBeNull();
  });

  it('a missing input or output token side is unknown, not 0', () => {
    const base = { status: 'done', ok: true, durationMs: 1_000, usd: 0.1, billing: 'api' } as const;
    expect(calculateCostShares([{ ...base, inputTokens: 300 }])?.tokens).toBeNull();
    expect(calculateCostShares([{ ...base, outputTokens: 200 }])?.tokens).toBeNull();
    expect(calculateCostShares([{ ...base, inputTokens: 300, outputTokens: 200 }])?.tokens).toBe(500);
  });

  it('a split that does not explain the whole cost stays unknown', () => {
    expect(calculateCostShares([{ status: 'done', ok: true, usd: 1, apiUsd: 0.2 }])).toBeNull();
    expect(calculateCostShares([{ status: 'done', ok: true, apiUsd: 0.2 }])).toBeNull();
    expect(calculateCostShares([{ status: 'done', ok: true, usd: 0.000001, apiUsd: 0 }])).toBeNull();
    expect(calculateCostShares([{ status: 'done', ok: true, usd: 0.3, apiUsd: 0.1, grantUsd: 0.2 }])?.totalUsd).toBe(0.3);
    expect(calculateCostShares([{ status: 'done', ok: true, usd: 1, apiUsd: 0.2, subscriptionUsd: 0.8 }])?.totalUsd).toBe(1);
    expect(calculateCostShares([{ status: 'done', ok: true, apiUsd: 0.2, subscriptionUsd: 0.3, grantUsd: 0.5 }])?.totalUsd).toBe(1);
  });

  it('a measured free run keeps 0 with its seconds and tokens, apart from a node with no cost lines', () => {
    expect(calculateCostShares([{ status: 'done', ok: true, durationMs: 2_000, tokens: 50, usd: 0, billing: 'subscription' }])).toEqual({
      subscriptionUsd: 0, apiUsd: 0, grantUsd: 0, totalUsd: 0,
      subscriptionShare: 0, apiShare: 0, grantShare: 0, seconds: 2, tokens: 50,
    });
    expect(calculateCostShares([])).toBeNull();
    expect(estimateAutomationMonthlyCost(30, calculateCostShares([{ status: 'done', ok: true, usd: 0, billing: 'api' }]))?.totalUsd).toBe(0);
  });

  it('invalid paidUsd is unknown even on a free run; a positive cost below badge precision is never free', () => {
    expect(calculateCostShares([{ status: 'done', ok: true, usd: 0, billing: 'subscription', paidUsd: -0.1 }])).toBeNull();
    expect(calculateCostShares([{ status: 'done', ok: true, usd: 0, billing: 'subscription', paidUsd: Number.NaN }])).toBeNull();
    const tiny = calculateCostShares([{ status: 'done', ok: true, usd: 0.0000004, billing: 'api' }]);
    expect(tiny?.totalUsd).toBe(0.0000004);
    expect(tiny?.apiShare).toBe(1);
    const tinySplit = calculateCostShares([{ status: 'done', ok: true, usd: 0.0000003, subscriptionUsd: 0.0000001, apiUsd: 0.0000002 }]);
    expect(tinySplit?.subscriptionUsd).toBe(0.0000001);
    expect(calculateCostShares([{ status: 'done', ok: true, usd: 0.0000003, subscriptionUsd: 0.0000001, apiUsd: 0.0000001 }])).toBeNull();
  });
  it('returns null when a failed node (even with cost) is mixed with succeeded nodes', () => {
    expect(
      calculateCostShares([
        { status: 'done', ok: true, durationMs: 1_000, tokens: 400, usd: 0.4, billing: 'api' },
        { status: 'done', ok: false, durationMs: 500, tokens: 200, usd: 0.6, billing: 'api' },
      ]),
    ).toBeNull();

    const mixedEvents: WorkflowRunEvent[] = [
      {
        type: 'node_done',
        nodeId: 'n1',
        result: {
          ok: true,
          output: 'ok',
          durationMs: 1_000,
          cost: { tokens: 400, usd: 0.4, billing: 'api' },
        } as WorkflowRunEvent['result'],
      },
      {
        type: 'node_done',
        nodeId: 'n2',
        result: {
          ok: false,
          output: null,
          error: 'boom',
          durationMs: 500,
          cost: { tokens: 200, usd: 0.6, billing: 'api' },
        } as WorkflowRunEvent['result'],
      },
    ];
    expect(calculateRunEventCostShares(mixedEvents)).toBeNull();
  });

  it('returns null from resolveWorkflowAutomationRunsPerMonth when any enabled trigger is unsupported', () => {
    expect(
      resolveWorkflowAutomationRunsPerMonth({
        name: 'mixed-cron',
        nodes: [
          { id: 't1', scheduleTrigger: { type: 'cron', cron: '0 9 * * *', enabled: true } },
          { id: 't2', scheduleTrigger: { type: 'cron', cron: '0 9 1-7 * 1', enabled: true } },
        ],
      }),
    ).toBeNull();

    expect(
      resolveWorkflowAutomationRunsPerMonth({
        name: 'disabled-unsupported',
        nodes: [
          { id: 't1', scheduleTrigger: { type: 'cron', cron: '0 9 * * *', enabled: true } },
          { id: 't2', scheduleTrigger: { type: 'cron', cron: '0 9 1-7 * 1', enabled: false } },
        ],
      }),
    ).toBe(30.4);
  });

  it('tokens in usage and dollars in cost of one node result are read together', () => {
    const split: WorkflowRunEvent[] = [{
      type: 'node_done', nodeId: 'n1',
      result: { ok: true, output: 'ok', durationMs: 1_000, usage: { tokens: 700 }, cost: { usd: 0.25, billing: 'api' } } as WorkflowRunEvent['result'],
    }];
    expect(calculateRunEventCostShares(split)).toMatchObject({ tokens: 700, totalUsd: 0.25, apiShare: 1 });
  });
});

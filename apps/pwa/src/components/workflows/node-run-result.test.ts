import { describe, expect, test } from 'bun:test';
import { formatOutput, latestNodeResult } from './node-run-result';
import type { WorkflowRunEvent } from '@/nexus/client';

const withResultMeta = (
  nodeId: string,
  result: Record<string, unknown>,
): WorkflowRunEvent => ({
  type: 'node_done',
  nodeId,
  result: result as WorkflowRunEvent['result'],
});

test('last node_done for the selected node wins; missing node is null', () => {
  const events: WorkflowRunEvent[] = [
    { type: 'node_done', nodeId: 'a', result: { ok: true, output: 'old', durationMs: 12 } },
    { type: 'node_done', nodeId: 'b', result: { ok: true, output: 'other', durationMs: 9 } },
    { type: 'node_done', nodeId: 'a', result: { ok: false, output: 0, error: 'bad', durationMs: 250 } },
  ];
  expect(latestNodeResult(events, 'a')).toEqual({ ok: false, output: 0, error: 'bad', durationMs: 250 });
  expect(latestNodeResult(events, 'missing')).toBeNull();
  expect(latestNodeResult([...events, { type: 'node_done', nodeId: 'a' }], 'a'))
    .toEqual({ ok: false, output: 0, error: 'bad', durationMs: 250 });
});

test('JSON output is pretty printed and output exceeding 4,000 characters is truncated', () => {
  expect(formatOutput({ a: 1 })).toEqual({ text: '{\n  "a": 1\n}', isJson: true, truncated: false });
  expect(formatOutput('{"a":1}')).toEqual({ text: '{\n  "a": 1\n}', isJson: true, truncated: false });
  expect(formatOutput('hello')).toEqual({ text: 'hello', isJson: false, truncated: false });
  expect(formatOutput('x'.repeat(4_000))).toEqual({ text: 'x'.repeat(4_000), isJson: false, truncated: false });
  expect(formatOutput('x'.repeat(4_001))).toEqual({ text: 'x'.repeat(4_000), isJson: false, truncated: true });
});

describe('qualifying node run results expose seconds, tokens, and cost shares', () => {
  test('exposes subscription + API overflow shares, seconds, and summed input/output tokens', () => {
    const events: WorkflowRunEvent[] = [
      withResultMeta('synth', {
        ok: true,
        output: 'draft',
        durationMs: 2_400,
        inputTokens: 1_200,
        outputTokens: 800,
        usd: 0.5,
        billing: 'subscription',
        paidUsd: 0.2,
      }),
    ];
    expect(latestNodeResult(events, 'synth')).toEqual({
      ok: true,
      output: 'draft',
      durationMs: 2_400,
      inputTokens: 1_200,
      outputTokens: 800,
      usd: 0.5,
      billing: 'subscription',
      paidUsd: 0.2,
      seconds: 2.4,
      tokens: 2_000,
      costShares: {
        subscriptionUsd: 0.3,
        apiUsd: 0.2,
        grantUsd: 0,
        totalUsd: 0.5,
        subscriptionShare: 0.6,
        apiShare: 0.4,
        grantShare: 0,
      },
    } as ReturnType<typeof latestNodeResult>);
  });

  test('exposes explicit subscription/API/grant split from nested cost and usage fields', () => {
    const events: WorkflowRunEvent[] = [
      withResultMeta('mix', {
        ok: true,
        output: { summary: 'ok' },
        durationMs: 3_000,
        usage: { tokens: 3_000 },
        cost: { subscriptionUsd: 0.25, apiUsd: 0.25, grantUsd: 0.5, usd: 1 },
      }),
    ];
    expect(latestNodeResult(events, 'mix')).toEqual({
      ok: true,
      output: { summary: 'ok' },
      durationMs: 3_000,
      usage: { tokens: 3_000 },
      cost: { subscriptionUsd: 0.25, apiUsd: 0.25, grantUsd: 0.5, usd: 1 },
      seconds: 3,
      tokens: 3_000,
      costShares: {
        subscriptionUsd: 0.25,
        apiUsd: 0.25,
        grantUsd: 0.5,
        totalUsd: 1,
        subscriptionShare: 0.25,
        apiShare: 0.25,
        grantShare: 0.5,
      },
    } as ReturnType<typeof latestNodeResult>);
  });

  test('attributes grantId cost share and preserves null seconds/tokens when measurements are absent', () => {
    const events: WorkflowRunEvent[] = [
      withResultMeta('grant-node', {
        ok: true,
        output: 'granted',
        durationMs: 1_500,
        cost: { usd: 0.5, grantId: 'grant-123' },
      }),
      withResultMeta('no-duration', {
        ok: true,
        output: 'api-only',
        tokens: 450,
        usd: 0.4,
        billing: 'api',
      }),
    ];
    expect(latestNodeResult(events, 'grant-node')).toEqual({
      ok: true,
      output: 'granted',
      durationMs: 1_500,
      cost: { usd: 0.5, grantId: 'grant-123' },
      seconds: 1.5,
      tokens: null,
      costShares: {
        subscriptionUsd: 0,
        apiUsd: 0,
        grantUsd: 0.5,
        totalUsd: 0.5,
        subscriptionShare: 0,
        apiShare: 0,
        grantShare: 1,
      },
    } as ReturnType<typeof latestNodeResult>);

    expect(latestNodeResult(events, 'no-duration')).toEqual({
      ok: true,
      output: 'api-only',
      usd: 0.4,
      billing: 'api',
      seconds: null,
      tokens: 450,
      costShares: {
        subscriptionUsd: 0,
        apiUsd: 0.4,
        grantUsd: 0,
        totalUsd: 0.4,
        subscriptionShare: 0,
        apiShare: 1,
        grantShare: 0,
      },
    } as ReturnType<typeof latestNodeResult>);
  });

  test('preserves tokens as null when only inputTokens or only outputTokens is present, while honoring explicit tokens', () => {
    const events: WorkflowRunEvent[] = [
      withResultMeta('input-only', {
        ok: true,
        output: 'in-only',
        durationMs: 1_000,
        inputTokens: 500,
        usd: 0.2,
        billing: 'api',
      }),
      withResultMeta('output-only', {
        ok: true,
        output: 'out-only',
        durationMs: 2_000,
        outputTokens: 300,
        usd: 0.2,
        billing: 'api',
      }),
      withResultMeta('explicit-total', {
        ok: true,
        output: 'explicit',
        durationMs: 1_500,
        tokens: 800,
        inputTokens: 500,
        usd: 0.2,
        billing: 'api',
      }),
    ];

    expect(latestNodeResult(events, 'input-only')?.tokens).toBeNull();
    expect(latestNodeResult(events, 'output-only')?.tokens).toBeNull();
    expect(latestNodeResult(events, 'explicit-total')?.tokens).toBe(800);
  });

  test('emits zero apiUsd share when subscription billing explicitly specifies paidUsd: 0', () => {
    const events: WorkflowRunEvent[] = [
      withResultMeta('sub-zero-paid', {
        ok: true,
        output: 'covered',
        durationMs: 1_200,
        tokens: 600,
        usd: 0.4,
        billing: 'subscription',
        paidUsd: 0,
      }),
    ];

    expect(latestNodeResult(events, 'sub-zero-paid')).toEqual({
      ok: true,
      output: 'covered',
      durationMs: 1_200,
      usd: 0.4,
      billing: 'subscription',
      paidUsd: 0,
      seconds: 1.2,
      tokens: 600,
      costShares: {
        subscriptionUsd: 0.4,
        apiUsd: 0,
        grantUsd: 0,
        totalUsd: 0.4,
        subscriptionShare: 1,
        apiShare: 0,
        grantShare: 0,
      },
    } as ReturnType<typeof latestNodeResult>);
  });
});

describe('non-qualifying node run results preserve exact main output', () => {
  test('leaves plain, failed, non-completed, unknown-billing, and unattributed results unchanged · a measured zero cost keeps a 0 badge', () => {
    const plain = { ok: true, output: 'plain', durationMs: 120 };
    const failed = { ok: false, output: '', error: 'boom', durationMs: 200, tokens: 100, usd: 0.5, billing: 'api' };
    const skipped = { ok: true, status: 'skipped', output: null, durationMs: 50, tokens: 10, usd: 0.2, billing: 'subscription' };
    const unknownBilling = { ok: true, output: 'u', durationMs: 100, tokens: 50, usd: 0.5, billing: 'unknown' };
    const zeroCost = { ok: true, output: 'z', durationMs: 100, tokens: 50, usd: 0, billing: 'api' };
    const unattributed = { ok: true, output: 'n', durationMs: 100, tokens: 50, usd: 0.5 };
    const negativeSplit = { ok: true, output: 'neg', durationMs: 100, subscriptionUsd: -0.1, apiUsd: 0.5 };

    const events: WorkflowRunEvent[] = [
      withResultMeta('plain', plain),
      withResultMeta('failed', failed),
      withResultMeta('skipped', skipped),
      withResultMeta('unknown', unknownBilling),
      withResultMeta('zero', zeroCost),
      withResultMeta('unattributed', unattributed),
      withResultMeta('negative', negativeSplit),
    ];

    expect(latestNodeResult(events, 'plain')).toEqual(plain);
    expect(latestNodeResult(events, 'failed')).toEqual(failed);
    expect(latestNodeResult(events, 'skipped')).toEqual(skipped);
    expect(latestNodeResult(events, 'unknown')).toEqual(unknownBilling);
    // A measured free run keeps its 0 badge (cost-badges: free ≠ «—»).
    expect(latestNodeResult(events, 'zero')).toEqual({
      ...zeroCost, seconds: 0.1, tokens: 50,
      costShares: { subscriptionUsd: 0, apiUsd: 0, grantUsd: 0, totalUsd: 0, subscriptionShare: 0, apiShare: 0, grantShare: 0 },
    });
    expect(latestNodeResult(events, 'unattributed')).toEqual(unattributed);
    expect(latestNodeResult(events, 'negative')).toEqual(negativeSplit);
  });

  test('latest non-qualifying node_done does not inherit cost shares from an earlier qualifying event', () => {
    const latest = { ok: false, output: '', error: 'retry failed', durationMs: 300 };
    const events: WorkflowRunEvent[] = [
      withResultMeta('a', { ok: true, output: 'first', durationMs: 1_000, tokens: 500, usd: 0.5, billing: 'api' }),
      withResultMeta('a', latest),
    ];
    const result = latestNodeResult(events, 'a');
    expect(result).toEqual(latest);
    expect('costShares' in (result ?? {})).toBe(false);
    expect('seconds' in (result ?? {})).toBe(false);
  });

  test('preserves incomplete or usd-inconsistent explicit splits as unknown without emitting costShares', () => {
    const partialWithUsd = { ok: true, output: 'p1', durationMs: 1_000, tokens: 100, subscriptionUsd: 0.25, usd: 1 };
    const partialWithoutUsd = { ok: true, output: 'p2', durationMs: 1_000, tokens: 100, subscriptionUsd: 0.25, apiUsd: 0.75 };
    const inconsistentFull = {
      ok: true,
      output: 'p3',
      durationMs: 1_000,
      tokens: 100,
      subscriptionUsd: 0.25,
      apiUsd: 0.25,
      grantUsd: 0.5,
      usd: 2,
    };
    const nestedPartialWithOuterBilling = {
      ok: true,
      output: 'p4',
      durationMs: 1_000,
      cost: { subscriptionUsd: 0.25 },
      usd: 1,
      billing: 'api',
    };

    const events: WorkflowRunEvent[] = [
      withResultMeta('partial-usd', partialWithUsd),
      withResultMeta('partial-no-usd', partialWithoutUsd),
      withResultMeta('inconsistent', inconsistentFull),
      withResultMeta('nested-partial', nestedPartialWithOuterBilling),
    ];

    expect(latestNodeResult(events, 'partial-usd')).toEqual(partialWithUsd);
    expect(latestNodeResult(events, 'partial-no-usd')).toEqual(partialWithoutUsd);
    expect(latestNodeResult(events, 'inconsistent')).toEqual(inconsistentFull);
    expect(latestNodeResult(events, 'nested-partial')).toEqual(nestedPartialWithOuterBilling);
  });

  test('subscription results: invalid paidUsd stays unknown; missing paidUsd = all subscription (no paid overflow)', () => {
    const missingPaidUsd = {
      ok: true,
      output: 'sub-missing',
      durationMs: 1_000,
      tokens: 100,
      usd: 0.5,
      billing: 'subscription',
    };
    const negativePaidUsd = {
      ok: true,
      output: 'sub-neg',
      durationMs: 1_000,
      tokens: 100,
      usd: 0.5,
      billing: 'subscription',
      paidUsd: -0.1,
    };
    const nanPaidUsd = {
      ok: true,
      output: 'sub-nan',
      durationMs: 1_000,
      tokens: 100,
      usd: 0.5,
      billing: 'subscription',
      paidUsd: Number.NaN,
    };
    const stringPaidUsd = {
      ok: true,
      output: 'sub-str',
      durationMs: 1_000,
      tokens: 100,
      usd: 0.5,
      billing: 'subscription',
      paidUsd: '0.2',
    };

    const events: WorkflowRunEvent[] = [
      withResultMeta('sub-missing', missingPaidUsd),
      withResultMeta('sub-neg', negativePaidUsd),
      withResultMeta('sub-nan', nanPaidUsd),
      withResultMeta('sub-str', stringPaidUsd),
    ];

    expect(latestNodeResult(events, 'sub-missing')).toEqual({
      ...missingPaidUsd, seconds: 1, tokens: 100,
      costShares: { subscriptionUsd: 0.5, apiUsd: 0, grantUsd: 0, totalUsd: 0.5, subscriptionShare: 1, apiShare: 0, grantShare: 0 },
    });
    expect(latestNodeResult(events, 'sub-neg')).toEqual(negativePaidUsd);
    expect(latestNodeResult(events, 'sub-nan')).toEqual(nanPaidUsd);
    expect(latestNodeResult(events, 'sub-str')).toEqual(stringPaidUsd);
  });

  test('a free subscription run with an invalid paidUsd stays unchanged (unknown), not a 0 badge', () => {
    const freeBadPaid = { ok: true, output: 'free-bad', durationMs: 1_000, tokens: 10, usd: 0, billing: 'subscription', paidUsd: -0.1 };
    const events: WorkflowRunEvent[] = [withResultMeta('free-bad', freeBadPaid)];
    expect(latestNodeResult(events, 'free-bad')).toEqual(freeBadPaid);
  });

  test('leaves subscription cost shares unknown when paid cost exceeds the total', () => {
    const inconsistent = {
      ok: true, output: 'subscription', durationMs: 1_000, tokens: 100,
      usd: 0.5, billing: 'subscription', paidUsd: 0.7,
    };
    const freeWithPaidCost = { ...inconsistent, usd: 0 };
    const events = [withResultMeta('inconsistent', inconsistent), withResultMeta('free', freeWithPaidCost)];
    expect(latestNodeResult(events, 'inconsistent')).toEqual(inconsistent);
    expect(latestNodeResult(events, 'free')).toEqual(freeWithPaidCost);
  });
});

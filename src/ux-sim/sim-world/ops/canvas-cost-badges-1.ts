// CANVAS-COST-BADGES-1 — Cost shares split per seed; outside-condition inputs stay null
// Drives the real PWA cost-badge path (calculateRunEventCostShares → estimateAutomationMonthlyCost) over a synthetic
// run log written to ctx.universeRoot, and compares against independent literals (내부 문서 `SIMKIT` §4).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  calculateRunEventCostShares,
  estimateAutomationMonthlyCost,
} from '../../../../apps/pwa/src/components/workflows/cost-badges.js';
import type { WorkflowRunEvent } from '../../../../apps/pwa/src/nexus/client.js';
import type { SimWorldScenario } from '../types.js';

type Expected = {
  readonly subscriptionUsd: number; readonly apiUsd: number; readonly grantUsd: number; readonly totalUsd: number;
  readonly subscriptionShare: number; readonly apiShare: number; readonly grantShare: number;
  readonly seconds: number | null; readonly tokens: number | null;
};

// Source: the three named seeds of apps/pwa/src/components/workflows/cost-badges.test.ts — expected values are hand-computed literals.
const SEEDS: readonly { readonly name: string; readonly results: readonly Record<string, unknown>[]; readonly runsPerMonth: number; readonly perRun: Expected; readonly monthlyTotal: number }[] = [
  {
    name: 'SEED_SUBSCRIPTION_HEAVY',
    results: [
      { ok: true, durationMs: 2_400, inputTokens: 1_200, outputTokens: 800, usd: 0.6, billing: 'subscription' },
      { ok: true, durationMs: 1_600, tokens: 500, usd: 0.4, billing: 'api' },
    ],
    runsPerMonth: 22,
    perRun: { subscriptionUsd: 0.6, apiUsd: 0.4, grantUsd: 0, totalUsd: 1, subscriptionShare: 0.6, apiShare: 0.4, grantShare: 0, seconds: 4, tokens: 2_500 },
    monthlyTotal: 22,
  },
  {
    name: 'SEED_MIXED_GRANT_AND_API',
    results: [
      { ok: true, durationMs: 3_000, cost: { subscriptionUsd: 0.25, apiUsd: 0.25, grantUsd: 0.5 }, usage: { tokens: 3_000 } },
    ],
    runsPerMonth: 30,
    perRun: { subscriptionUsd: 0.25, apiUsd: 0.25, grantUsd: 0.5, totalUsd: 1, subscriptionShare: 0.25, apiShare: 0.25, grantShare: 0.5, seconds: 3, tokens: 3_000 },
    monthlyTotal: 30,
  },
  {
    name: 'SEED_GRANT_WITH_API_OVERFLOW',
    results: [
      { ok: true, durationMs: 1_500, tokens: 1_000, usd: 0.5, grantId: 'grant-123' },
      { ok: true, durationMs: 500, tokens: 200, usd: 0.5, billing: 'subscription', paidUsd: 0.2 },
    ],
    runsPerMonth: 4,
    perRun: { subscriptionUsd: 0.3, apiUsd: 0.2, grantUsd: 0.5, totalUsd: 1, subscriptionShare: 0.3, apiShare: 0.2, grantShare: 0.5, seconds: 2, tokens: 1_200 },
    monthlyTotal: 4,
  },
];

// Source: CANVAS-COST-BADGES-1 E1 — inputs outside the completion condition give null (no badge), same as main.
const OUTSIDE: readonly { readonly name: string; readonly results: readonly Record<string, unknown>[] }[] = [
  { name: 'no-cost-fields', results: [{ ok: true, output: 'plain', durationMs: 100 }] },
  { name: 'failed-node-mixed', results: [{ ok: true, usd: 0.4, billing: 'api' }, { ok: false, usd: 0.1, billing: 'api' }] },
  { name: 'unknown-billing', results: [{ ok: true, usd: 0.4, billing: 'unknown' }] },
  { name: 'split-does-not-explain-total', results: [{ ok: true, usd: 1, subscriptionUsd: 0.25, apiUsd: 0.25, grantUsd: 0.25 }] },
];

function writeRunLog(dir: string, name: string, results: readonly Record<string, unknown>[]): WorkflowRunEvent[] {
  const file = join(dir, `${name}.jsonl`);
  const lines = results.map((result, i) => JSON.stringify({ type: 'node_done', nodeId: `${name}-n${i + 1}`, result }));
  writeFileSync(file, `${lines.join('\n')}\n`);
  return readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as WorkflowRunEvent);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CANVAS-COST-BADGES-1',
    title: 'Cost shares split per seed; outside-condition inputs stay null',
    async run(ctx) {
      const seed = SEEDS[(ctx.seed - 1) % SEEDS.length]!;
      const dir = join(ctx.universeRoot, 'runs');
      mkdirSync(dir, { recursive: true });

      const badge = calculateRunEventCostShares(writeRunLog(dir, seed.name, seed.results));
      const monthly = estimateAutomationMonthlyCost(seed.runsPerMonth, badge);
      const outside = OUTSIDE.map((o) => ({ name: o.name, got: calculateRunEventCostShares(writeRunLog(dir, o.name, o.results)) }));

      ctx.recorder.event('ops.canvas-cost-badges-1', { seed: seed.name, badge, monthlyTotal: monthly?.totalUsd ?? null, outside: outside.map((o) => [o.name, o.got]) });

      const diffs: string[] = [];
      if (JSON.stringify(badge) !== JSON.stringify(seed.perRun)) diffs.push(`${seed.name} badge ${JSON.stringify(badge)} != ${JSON.stringify(seed.perRun)}`);
      if (monthly?.totalUsd !== seed.monthlyTotal) diffs.push(`${seed.name} monthly ${monthly?.totalUsd ?? null} != ${seed.monthlyTotal}`);
      for (const o of outside) if (o.got !== null) diffs.push(`${o.name} ${JSON.stringify(o.got)} != null`);
      return diffs.length === 0 ? { ok: true } : { ok: false, reason: 'cost-shares', diff: diffs.join('; ') };
    },
  },
];

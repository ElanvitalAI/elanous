import { calculateCostShares, estimateAutomationMonthlyCost, type CostShareEntry } from '../../../../apps/pwa/src/components/workflows/cost-badges.js';
import { latestNodeResult } from '../../../../apps/pwa/src/components/workflows/node-run-result.js';
import type { WorkflowRunEvent } from '../../../../apps/pwa/src/nexus/client.js';
import type { SimWorldScenario } from '../types.js';

// Source: CANVAS-COST-BADGES contract U1 — a synthetic run with three cost lines → badge totals match;
// E1 — a node with no cost lines shows «—» (null), never a guessed 0.
const RUNS: readonly { readonly lines: readonly CostShareEntry[]; readonly total: number; readonly runsPerMonth: number }[] = [
  { lines: [
    { status: 'done', billing: 'subscription', usd: 0.5, durationMs: 1000, tokens: 1000 },
    { status: 'done', billing: 'api', usd: 0.3, durationMs: 2000, tokens: 500 },
    { status: 'done', billing: 'grant', usd: 0.2, durationMs: 500, tokens: 250 },
  ], total: 1, runsPerMonth: 22 },
  { lines: [
    { ok: true, billing: 'api', usd: 0.125, durationMs: 250, tokens: 10 },
    { ok: true, billing: 'api', usd: 0.125, durationMs: 250, tokens: 10 },
    { ok: true, billing: 'subscription', usd: 0.25, durationMs: 500, tokens: 20 },
  ], total: 0.5, runsPerMonth: 30 },
  { lines: [
    { status: 'completed', billing: 'grant', grantId: 'synthetic-grant', usd: 1.5, durationMs: 3000, tokens: 3000 },
    { status: 'completed', billing: 'subscription', usd: 0.25, durationMs: 1000, tokens: 500 },
    { status: 'completed', billing: 'api', usd: 0.25, durationMs: 1000, tokens: 500 },
  ], total: 2, runsPerMonth: 4 },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANVAS-COST-BADGES',
  title: 'Cost shares calculate for qualifying runs without changing other inputs',
  async run(ctx) {
    const run = RUNS[(ctx.seed - 1) % RUNS.length]!;
    const badge = calculateCostShares(run.lines);
    const empty = calculateCostShares([]);
    const monthly = estimateAutomationMonthlyCost(run.runsPerMonth, badge);
    // CANVAS-COST-BADGES-2: a node result carries the same badge; an unattributed result stays exactly as it was.
    const line = run.lines[0]!;
    const plain = { ok: true, output: 'plain', durationMs: line.durationMs };
    const [pricedNode, plainNode] = [`priced-${ctx.seed}`, `plain-${ctx.seed}`];
    const events = [
      { type: 'node_done', nodeId: pricedNode, result: { ok: true, output: 'priced', ...line } },
      { type: 'node_done', nodeId: plainNode, result: plain },
    ] as unknown as WorkflowRunEvent[];
    const priced = latestNodeResult(events, pricedNode);
    const single = calculateCostShares([line]);
    const nodeOk = priced?.costShares?.totalUsd === single?.totalUsd && JSON.stringify(latestNodeResult(events, plainNode)) === JSON.stringify(plain);
    const shareSum = badge ? badge.subscriptionShare + badge.apiShare + badge.grantShare : 0;
    ctx.recorder.event('pwa.canvas-cost-badges', { total: badge?.totalUsd ?? null, monthly: monthly?.totalUsd ?? null, empty });
    const ok = badge !== null
      && Math.abs(badge.totalUsd - run.total) < 1e-9
      && Math.abs(badge.subscriptionUsd + badge.apiUsd + badge.grantUsd - run.total) < 1e-9
      && Math.abs(shareSum - 1) < 1e-6
      && empty === null
      && nodeOk
      && monthly !== null && Math.abs(monthly.totalUsd - run.total * run.runsPerMonth) < 1e-6;
    return ok ? { ok: true } : { ok: false, reason: 'badge-totals', diff: JSON.stringify({ badge, monthly, empty, expectedTotal: run.total }) };
  },
}];

// SIM-WORLD supervisors · MKT-STOCK-SCREEN-GRAPH (0.4.13 P2):
// Verifies 4-predicate mapping, 2-run deterministic parity, ledger:screen-result@1 provenance
// sourceId persistence, and candidate-only panel deep-dive across seeds 1-5 on legacy & graph.
import { join } from 'node:path';
import {
  SCREEN_RESULT_LEDGER_CONTRACT,
  loadStockScreenPolicy,
  runStockScreenGraph,
  type StockScreenUniverseRow,
} from '../../../domains/stock-screen-graph.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runMktStockScreenGraph(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadStockScreenPolicy();
  const asOf = new Date(Date.UTC(2026, 11, 1, 0, ctx.seed)).toISOString();
  const ledgerPath = join(ctx.universeRoot, `screen-s${ctx.seed}.jsonl`);

  const universe: StockScreenUniverseRow[] = [
    { symbol: `WIN${ctx.seed}A`, sourceId: `src:s${ctx.seed}:a`, forwardPe: 12, relStrength60d: 0.12, foreignNetBuy20d: 10_000_000, avgDailyVolumeUsd: 20_000_000 },
    { symbol: `WIN${ctx.seed}B`, sourceId: `src:s${ctx.seed}:b`, forwardPe: 15, relStrength60d: 0.05, foreignNetBuy20d: 4_000_000, avgDailyVolumeUsd: 8_000_000 },
    { symbol: `FAIL${ctx.seed}PE`, sourceId: `src:s${ctx.seed}:c`, forwardPe: 45, relStrength60d: 0.10, foreignNetBuy20d: 5_000_000, avgDailyVolumeUsd: 10_000_000 },
    { symbol: `FAIL${ctx.seed}SRC`, sourceId: '', forwardPe: 10, relStrength60d: 0.10, foreignNetBuy20d: 5_000_000, avgDailyVolumeUsd: 10_000_000 },
  ];

  const run1 = await runStockScreenGraph({ runId: `s${ctx.seed}`, asOf, universe }, policy, {
    ledgerPath,
    runPanelDeepDive: async (cand) => ({ symbol: cand.symbol, sourceId: cand.sourceId, summary: 'ok' }),
  });
  const run2 = await runStockScreenGraph({ runId: `s${ctx.seed}`, asOf, universe }, policy, {
    runPanelDeepDive: async (cand) => ({ symbol: cand.symbol, sourceId: cand.sourceId, summary: 'ok' }),
  });

  if (run1.canonicalHash !== run2.canonicalHash) {
    return fail('non-deterministic-screen', { h1: run1.canonicalHash, h2: run2.canonicalHash });
  }
  if (run1.ledgerRow.contract !== SCREEN_RESULT_LEDGER_CONTRACT) {
    return fail('wrong-ledger-contract', run1.ledgerRow.contract);
  }
  const expectedCandidates = [`WIN${ctx.seed}A`, `WIN${ctx.seed}B`];
  if (run1.panelInvokedSymbols.join(',') !== expectedCandidates.join(',')) {
    return fail('panel-invoked-wrong-symbols', run1.panelInvokedSymbols);
  }
  if (run1.ledgerRow.sourceIds.length !== expectedCandidates.length) {
    return fail('missing-source-ids', run1.ledgerRow.sourceIds);
  }

  ctx.recorder.event('sim:mkt-stock-screen-graph', {
    seed: ctx.seed,
    engine: ctx.engine,
    canonicalHash: run1.canonicalHash,
    candidates: run1.panelInvokedSymbols,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-MKT-STOCK-SCREEN-GRAPH',
    title: 'MKT-STOCK-SCREEN-GRAPH verifies 4-predicate map, deterministic replay, ledger provenance, and candidate-only panel',
    run: runMktStockScreenGraph,
  },
];

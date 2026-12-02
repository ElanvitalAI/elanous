// MKT-STOCK-SCREEN-GRAPH (0.4.13 P2) — verifies 4-predicate map over stock universe,
// deterministic 2-run candidate parity, ledger:screen-result@1 provenance sourceId,
// and candidate-only panel deep-dive execution.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SCREEN_RESULT_LEDGER_CONTRACT,
  loadStockScreenPolicy,
  runStockScreenGraph,
  type StockScreenUniverseRow,
} from './stock-screen-graph.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const AS_OF = new Date(Date.UTC(2026, 11, 1, 0, 0)).toISOString();

const SAMPLE_UNIVERSE: readonly StockScreenUniverseRow[] = [
  { symbol: '005930.KO', sourceId: 'src:eodhd:005930', forwardPe: 11.5, relStrength60d: 0.14, foreignNetBuy20d: 35_000_000, avgDailyVolumeUsd: 420_000_000 },
  { symbol: '097950.KO', sourceId: 'src:eodhd:097950', forwardPe: 14.2, relStrength60d: 0.08, foreignNetBuy20d: 12_000_000, avgDailyVolumeUsd: 45_000_000 },
  { symbol: 'EXPENSIVE', sourceId: 'src:eodhd:exp', forwardPe: 48.0, relStrength60d: 0.20, foreignNetBuy20d: 5_000_000, avgDailyVolumeUsd: 80_000_000 },
  { symbol: 'OUTFLOW', sourceId: 'src:eodhd:out', forwardPe: 10.0, relStrength60d: -0.05, foreignNetBuy20d: -20_000_000, avgDailyVolumeUsd: 30_000_000 },
  { symbol: 'NOSOURCE', sourceId: '', forwardPe: 9.0, relStrength60d: 0.10, foreignNetBuy20d: 10_000_000, avgDailyVolumeUsd: 25_000_000 },
];

describe('MKT-STOCK-SCREEN-GRAPH — 4-predicate map, ledger:screen-result@1 & candidate-only panel', () => {
  test('replay produces byte-identical candidates across 2 runs, persists ledger row with sourceIds, and runs panel only on candidates', async () => {
    const policy = loadStockScreenPolicy();
    const dir = mkdtempSync(join(tmpdir(), 'mkt-stock-screen-'));
    temps.push(dir);
    const ledgerPath = join(dir, 'screen-results.jsonl');

    const runOnce = () =>
      runStockScreenGraph(
        { runId: 'replay-001', asOf: AS_OF, universe: SAMPLE_UNIVERSE },
        policy,
        {
          ledgerPath,
          runPanelDeepDive: async (cand) => ({
            symbol: cand.symbol,
            sourceId: cand.sourceId,
            summary: `panel-reviewed ${cand.symbol}`,
          }),
        },
      );

    const run1 = await runOnce();
    const run2 = await runOnce();

    expect(run1).toEqual(run2);
    expect(run1.canonicalHash).toBe(run2.canonicalHash);
    expect(run1.ledgerRow.contract).toBe(SCREEN_RESULT_LEDGER_CONTRACT);
    expect(run1.ledgerRow.candidates.map((c) => c.symbol)).toEqual(['005930.KO', '097950.KO']);
    expect(run1.ledgerRow.sourceIds).toEqual(['src:eodhd:005930', 'src:eodhd:097950']);

    // Panel deep-dive ran strictly on screened candidates (0 rejected stocks touched).
    expect(run1.panelInvokedSymbols).toEqual(['005930.KO', '097950.KO']);
    expect(run1.panelReviews.map((r) => r.symbol)).toEqual(['005930.KO', '097950.KO']);

    // Missing sourceId row is explicitly rejected with missing-source-id.
    const noSource = run1.ledgerRow.rejected.find((r) => r.symbol === 'NOSOURCE');
    expect(noSource?.failedPredicates).toContain('missing-source-id');

    // Ledger JSONL carries both replay rows with contract + sourceIds.
    const persisted = readFileSync(ledgerPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { contract: string; sourceIds: string[]; canonicalHash: string });
    expect(persisted.length).toBe(2);
    expect(persisted[0]!.contract).toBe(SCREEN_RESULT_LEDGER_CONTRACT);
    expect(persisted[0]!.canonicalHash).toBe(persisted[1]!.canonicalHash);
  });
});

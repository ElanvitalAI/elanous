// SIM-WORLD supervisors · WEBCHAT-MARKET-INDEX-SYMBOLS:
// Verifies broad market / index questions resolve benchmark symbols and invoke market-data nodes instead of no-symbols.
import { createEodhdDeclarations } from '../../../graph-runner/capability-providers/market-data/eodhd.js';
import { marketDataRegistry } from '../../../graph-runner/capability-providers/market-data/registry.js';
import { marketEvidence } from '../../../research/market-evidence.js';
import { resolveMarketIndexSymbols } from '../../../research/market-index-symbols.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const usSymbols = resolveMarketIndexSymbols('2027 미국 증시 전망');
  const krSymbols = resolveMarketIndexSymbols('코스피 시황 분석');
  const stockOnly = resolveMarketIndexSymbols('삼성전자 지금 시세 어때?');

  const nowMs = Date.UTC(2026, 10, 20, 3, 0, 0) + ctx.seed * 60_000;
  const barDate = new Date(nowMs - 86_400_000).toISOString().slice(0, 10);
  const registry = marketDataRegistry(
    createEodhdDeclarations({
      lookupSecret: async () => `sim-key-${ctx.seed}`,
      fetcher: async (url) => {
        const path = new URL(url).pathname;
        if (path.includes('/real-time/')) {
          return {
            ok: true,
            json: async () => ({
              code: decodeURIComponent(path.split('/').pop()!),
              timestamp: Math.floor(nowMs / 1000),
              close: 600 + ctx.seed,
            }),
          };
        }
        return {
          ok: true,
          json: async () => [
            { date: barDate, open: 595, high: 605, low: 594, close: 600 + ctx.seed, volume: 10_000_000 },
          ],
        };
      },
    }),
  );

  const marketRes = await marketEvidence(usSymbols, `q-mkt-${ctx.seed}`, {
    registry,
    now: () => nowMs,
  });

  const obs = {
    usSymbols,
    krSymbols,
    stockOnlyCount: stockOnly.length,
    invokedCount: marketRes.invokedProviderIds.length,
    evidenceCount: marketRes.evidence.length,
  };
  ctx.recorder.event('sup:webchat-market-index-symbols', obs);

  const want = {
    usSymbols: ['SPY', 'QQQ'],
    krSymbols: ['069500'],
    stockOnlyCount: 0,
    invokedCount: 2,
    evidenceCount: 4,
  };

  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'webchat-market-index-symbols-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-WEBCHAT-MARKET-INDEX-SYMBOLS',
    title:
      'Broad market and index questions resolve benchmark symbols and invoke market-data providers instead of returning no-symbols',
    run: runScene,
  },
];

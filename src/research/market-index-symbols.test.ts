import { describe, expect, test } from 'bun:test';
import { createEodhdDeclarations } from '../graph-runner/capability-providers/market-data/eodhd.js';
import { marketDataRegistry } from '../graph-runner/capability-providers/market-data/registry.js';
import { marketEvidence } from './market-evidence.js';
import {
  loadMarketIndexSymbolPolicy,
  resolveMarketIndexDetails,
  resolveMarketIndexSymbols,
} from './market-index-symbols.js';

describe('WEBCHAT-MARKET-INDEX-SYMBOLS', () => {
  test('loads declarative YAML policy cleanly', () => {
    const policy = loadMarketIndexSymbolPolicy();
    expect(policy.schema).toBe(1);
    expect(policy.maxResolvedSymbols).toBe(4);
    expect(policy.entries.some((e) => e.id === 'sp500')).toBe(true);
    expect(policy.entries.some((e) => e.id === 'kospi')).toBe(true);
  });

  test('resolves broad US/KR market and explicit index queries while leaving single-stock queries empty', () => {
    expect(resolveMarketIndexSymbols('2027 미국 증시 전망 알려줘')).toEqual(['SPY', 'QQQ']);
    expect(resolveMarketIndexSymbols('S&P 500과 나스닥 최근 흐름')).toEqual(['SPY', 'QQQ']);
    expect(resolveMarketIndexSymbols('코스피와 코스닥 수급 비교')).toEqual(['069500', '229200']);
    expect(resolveMarketIndexSymbols('다우존스 지수 흐름')).toEqual(['DIA']);
    expect(resolveMarketIndexSymbols('한국 증시 전망')).toEqual(['069500']);
    // Single-stock query without index reference must return [] so no-symbols path is preserved
    expect(resolveMarketIndexSymbols('삼성전자 지금 시세와 수급 어때?')).toEqual([]);

    const details = resolveMarketIndexDetails('2027 미국 증시 전망');
    expect(details.matches[0]?.entryId).toBe('us_market_broad');
  });

  test('resolved index symbols successfully drive marketEvidence EODHD calls (market usage > 0)', async () => {
    const symbols = resolveMarketIndexSymbols('2027 미국 증시 전망');
    expect(symbols).toEqual(['SPY', 'QQQ']);

    let fetchCount = 0;
    const nowMs = Date.UTC(2026, 10, 20, 3, 0, 0);
    const registry = marketDataRegistry(
      createEodhdDeclarations({
        lookupSecret: async () => 'test-eodhd-key',
        fetcher: async (url) => {
          fetchCount += 1;
          const path = new URL(url).pathname;
          if (path.includes('/real-time/')) {
            return {
              ok: true,
              json: async () => ({
                code: decodeURIComponent(path.split('/').pop()!),
                timestamp: Math.floor(nowMs / 1000),
                close: 605.5,
              }),
            };
          }
          return {
            ok: true,
            json: async () => [
              { date: new Date(nowMs - 86_400_000).toISOString().slice(0, 10), open: 600, high: 608, low: 599, close: 605.5, volume: 45_000_000 },
            ],
          };
        },
      }),
    );

    const res = await marketEvidence(symbols, 'q-us-market', {
      registry,
      now: () => nowMs,
    });
    expect(fetchCount).toBe(4);
    expect(res.invokedProviderIds).toEqual(['eodhd-us-quote', 'eodhd-us-ohlcv']);
    expect(res.evidence.length).toBe(4);
  });
});

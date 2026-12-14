import { expect, test } from 'bun:test';
import { MarketDataRegistry } from './market-data';

test('plugins validate and expose only raw daily bars and quotes', async () => {
  const registry = new MarketDataRegistry();
  registry.register('eodhd', { daily: async () => ({ symbol: 'ABC', bars: [{ t: '2024-01-01', o: 1, h: 3, l: 1, c: 2, v: 4, rsi: 99 }] }), quote: async () => ({ symbol: 'ABC', t: 'now', price: 2, rsi: 99 }) });
  expect(await registry.request('eodhd', 'daily', 'ABC')).toEqual({ ok: true, data: { symbol: 'ABC', bars: [{ t: '2024-01-01', o: 1, h: 3, l: 1, c: 2, v: 4 }] } });
  expect(await registry.request('eodhd', 'quote', 'ABC')).toEqual({ ok: true, data: { symbol: 'ABC', t: 'now', price: 2 } });
  registry.register('kr-flow', { daily: async () => ({ bars: [{}] }), quote: async () => ({}) });
  expect(await registry.request('kr-flow', 'daily', 'ABC')).toEqual({ ok: false, error: 'Invalid market data response', errors: ['symbol: expected requested symbol', 'bars[0].t: expected string', 'bars[0].o: expected number', 'bars[0].h: expected number', 'bars[0].l: expected number', 'bars[0].c: expected number', 'bars[0].v: expected number'] });
  expect(await registry.request('missing', 'daily', 'ABC')).toEqual({ ok: false, error: 'Unregistered market data provider' });
  expect(await registry.request(null, 'daily', 'ABC')).toEqual({ ok: false, error: 'Invalid market data request' });
});

test('rejects missing slots in adapter-provided daily bars', async () => {
  const registry = new MarketDataRegistry();
  registry.register('sparse', {
    daily: async () => ({ symbol: 'ABC', bars: [, { t: '2024-01-01', o: 1, h: 3, l: 1, c: 2, v: 4 }] }),
    quote: async () => ({}),
  });
  expect(await registry.request('sparse', 'daily', 'ABC')).toEqual({
    ok: false,
    error: 'Invalid market data response',
    errors: ['bars[0]: expected object'],
  });
});

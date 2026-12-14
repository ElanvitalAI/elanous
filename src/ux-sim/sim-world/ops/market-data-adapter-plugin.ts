import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureAdapter, MarketDataRegistry } from '../../../domains/market-data.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MARKET-DATA-ADAPTER-PLUGIN', title: 'Market data adapter contract',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'market-fixture.json');
    await writeFile(path, JSON.stringify({ '005930.KO': { daily: { symbol: '005930.KO', bars: [{ t: '2024-01-02', o: 78500, h: 79800, l: 78200, c: 79600, v: 1234 }] } } }));
    const registry = new MarketDataRegistry();
    registry.register('fixture', fixtureAdapter(path));
    registry.register('broken', { daily: async () => ({ symbol: '005930.KO', bars: [{ t: '2024-01-02', o: 1 }] }), quote: async () => ({}) });
    const actual = [await registry.request('fixture', 'daily', '005930.KO'), await registry.request('unknown', 'daily', '005930.KO'), await registry.request('broken', 'daily', '005930.KO'), await registry.request('fixture', 'daily', null)];
    const expected = [
      { ok: true, data: { symbol: '005930.KO', bars: [{ t: '2024-01-02', o: 78500, h: 79800, l: 78200, c: 79600, v: 1234 }] } },
      { ok: false, error: 'Unregistered market data provider' },
      { ok: false, error: 'Invalid market data response', errors: ['bars[0].h: expected number', 'bars[0].l: expected number', 'bars[0].c: expected number', 'bars[0].v: expected number'] },
      { ok: false, error: 'Invalid market data request' },
    ];
    ctx.recorder.event('market-data.contract', { actual });
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    return ok ? { ok: true } : { ok: false, diff: `Contract mismatch: ${JSON.stringify(actual)}`, reason: 'market data contract mismatch' };
  },
}];

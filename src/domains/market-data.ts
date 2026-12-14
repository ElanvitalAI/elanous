import { readFile } from 'node:fs/promises';

/** market-data@1 transports raw prices only; indicators belong to consumers. */
export interface MarketBar { t: string; o: number; h: number; l: number; c: number; v: number }
export interface MarketQuote { symbol: string; t: string; price: number }
export interface MarketDataAdapter {
  daily(symbol: string): Promise<unknown>;
  quote(symbol: string): Promise<unknown>;
}
export type MarketDataResult = { ok: true; data: { symbol: string; bars: MarketBar[] } | MarketQuote } | { ok: false; error: string; errors?: string[] };

/** The fixture is a JSON device, allowing the same adapter to run in isolated worlds. */
export function fixtureAdapter(path: string): MarketDataAdapter {
  const read = async (symbol: string, kind: 'daily' | 'quote') => {
    const fixtures = JSON.parse(await readFile(path, 'utf8'));
    return fixtures[symbol]?.[kind];
  };
  return { daily: symbol => read(symbol, 'daily'), quote: symbol => read(symbol, 'quote') };
}

export class MarketDataRegistry {
  private adapters = new Map<string, MarketDataAdapter>();
  register(name: string, adapter: MarketDataAdapter): void { this.adapters.set(name, adapter); }

  async request(provider: unknown, kind: unknown, symbol: unknown): Promise<MarketDataResult> {
    if (typeof provider !== 'string' || !/^[\w-]+$/.test(provider) || (kind !== 'daily' && kind !== 'quote') || typeof symbol !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(symbol)) {
      return { ok: false, error: 'Invalid market data request' };
    }
    const adapter = this.adapters.get(provider);
    if (!adapter) return { ok: false, error: 'Unregistered market data provider' };
    let response: unknown;
    try { response = await adapter[kind](symbol); } catch { return { ok: false, error: 'Market data provider failed' }; }
    const errors: string[] = [];
    const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
    const text = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
    const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
    if (!object(response)) return { ok: false, error: 'Invalid market data response', errors: ['response: expected object'] };
    if (!text(response.symbol) || response.symbol !== symbol) errors.push('symbol: expected requested symbol');
    if (kind === 'daily') {
      if (!Array.isArray(response.bars)) errors.push('bars: expected array');
      else for (const [i, bar] of response.bars.entries()) {
        if (!object(bar)) { errors.push(`bars[${i}]: expected object`); continue; }
        if (!text(bar.t)) errors.push(`bars[${i}].t: expected string`);
        for (const key of ['o', 'h', 'l', 'c', 'v']) if (!number(bar[key])) errors.push(`bars[${i}].${key}: expected number`);
      }
    } else {
      if (!text(response.t)) errors.push('t: expected string');
      if (!number(response.price)) errors.push('price: expected number');
    }
    if (errors.length) return { ok: false, error: 'Invalid market data response', errors };
    // Copy only contract fields; provider-derived analytics must not leak into the view.
    if (kind === 'daily') return { ok: true, data: { symbol, bars: (response.bars as MarketBar[]).map(({ t, o, h, l, c, v }) => ({ t, o, h, l, c, v })) } };
    return { ok: true, data: { symbol, t: response.t as string, price: response.price as number } };
  }
}

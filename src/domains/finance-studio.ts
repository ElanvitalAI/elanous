import { initEnv } from '../../skills/omni-market/src/env.js';
import { eodhd } from '../../skills/omni-market/src/providers/eodhd.js';
import { fds } from '../../skills/omni-market/src/providers/fds.js';
import type { ApiOptions, Command } from '../../skills/omni-market/src/types.js';
import type { FinanceNumber, FinanceItem, FinanceSection, FinanceStock, FinancePage } from './finance-page-types.js';
export type { FinancePage } from './finance-page-types.js';

export type FinanceCommand = 'screener' | 'news' | 'filings' | 'insider';
export type FinanceProvider = (command: FinanceCommand, symbol: string, options: ApiOptions) => Promise<{ data: unknown; source: string }>;
export interface FinanceConditions { minMarketCap?: number; maxMarketCap?: number; minDividendYield?: number }

/** Choose the actual source explicitly: EODHD screening/news/insider and FDS filings. */
export const liveFinanceProvider: FinanceProvider = async (command, symbol, options) => {
  initEnv();
  const provider = command === 'filings' ? fds : eodhd;
  if (!provider.available() || !provider.supports(command as Command, symbol)) throw new Error('Provider unavailable');
  const result = await provider.execute(command as Command, symbol, options);
  return { data: result.data, source: provider.name };
};

function numberCondition(value: unknown): value is number | undefined {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
}
export function parseFinanceConditions(value: unknown): FinanceConditions {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid conditions');
  const row = value as Record<string, unknown>;
  if (Object.keys(row).some(k => !['minMarketCap', 'maxMarketCap', 'minDividendYield'].includes(k)) ||
      !numberCondition(row.minMarketCap) || !numberCondition(row.maxMarketCap) || !numberCondition(row.minDividendYield) ||
      (row.minMarketCap !== undefined && row.maxMarketCap !== undefined && row.minMarketCap > row.maxMarketCap)) throw new Error('Invalid conditions');
  return row as FinanceConditions;
}
function text(value: unknown): string { return typeof value === 'string' ? value.trim() : ''; }
function validUrl(value: unknown): string | undefined {
  try { const url = new URL(text(value)); return ['https:', 'http:'].includes(url.protocol) ? url.href : undefined; } catch { return undefined; }
}
function finite(value: unknown, source: string, time: string): FinanceNumber | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? { value, source, time } : undefined;
}
function rows(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.some(row => !row || typeof row !== 'object' || Array.isArray(row))) throw new Error('Malformed provider response');
  return value as Record<string, unknown>[];
}

export async function gatherFinancePage(conditions: FinanceConditions, provider: FinanceProvider = liveFinanceProvider, now: () => Date = () => new Date()): Promise<FinancePage> {
  const c = parseFinanceConditions(conditions);
  const filters: (string | number)[][] = [];
  if (c.minMarketCap !== undefined) filters.push(['market_capitalization', '>=', c.minMarketCap]);
  if (c.maxMarketCap !== undefined) filters.push(['market_capitalization', '<=', c.maxMarketCap]);
  if (c.minDividendYield !== undefined) filters.push(['dividend_yield', '>=', c.minDividendYield]);
  const screen = await provider('screener', '', { filters: JSON.stringify(filters), limit: 10 });
  const observedAt = now().toISOString();
  const source = text(screen.source);
  if (!source) throw new Error('Missing screener source');
  const candidates = rows(screen.data).slice(0, 10).map(row => {
    const symbol = text(row.code).toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9.-]{0,24}$/.test(symbol)) throw new Error('Invalid screener symbol');
    return { symbol, name: text(row.name) || symbol, source, retrievedAt: observedAt, marketCap: finite(row.market_capitalization, source, observedAt), dividendYield: finite(row.dividend_yield, source, observedAt) };
  }).filter(row => (c.minMarketCap === undefined || (row.marketCap !== undefined && row.marketCap.value >= c.minMarketCap)) &&
    (c.maxMarketCap === undefined || (row.marketCap !== undefined && row.marketCap.value <= c.maxMarketCap)) &&
    (c.minDividendYield === undefined || (row.dividendYield !== undefined && row.dividendYield.value >= c.minDividendYield)));

  const section = async (command: 'news' | 'filings' | 'insider', symbol: string): Promise<FinanceSection> => {
    try {
      const result = await provider(command, symbol, { limit: 10 });
      const source = text(result.source);
      if (!source) throw new Error('Missing source');
      const retrievedAt = now().toISOString();
      const items = rows(result.data).slice(0, 10).map(row => {
        const date = text(command === 'filings' ? row.filed_date ?? row.date : row.date);
        const title = command === 'news' ? text(row.title) : command === 'filings' ? text(row.filing_type ?? row.type) : text(row.ownerName ?? row.name);
        if (!date || !Number.isFinite(Date.parse(date)) || !title) throw new Error('Incomplete provider row');
        const url = validUrl(row.link ?? row.url);
        const direction = text(row.transactionType).toLowerCase();
        const flow = direction.includes('purchase') || direction === 'p' ? 'Acquisition' : direction.includes('sale') || direction === 's' ? 'Disposal' : 'Transaction';
        const displayTitle = command === 'insider' ? `${title} — ${flow}` : title;
        const numbers = command === 'insider' ? [
          { label: 'Shares', number: finite(row.transactionShares, source, retrievedAt) },
          { label: 'Price', number: finite(row.transactionPrice, source, retrievedAt) },
        ].filter((entry): entry is { label: string; number: FinanceNumber } => entry.number !== undefined) : [];
        return { title: displayTitle, date, source, retrievedAt, ...(url ? { url } : {}), ...(numbers.length ? { numbers } : {}) };
      });
      return { status: 'ok', items };
    } catch { return { status: 'unavailable', items: [] }; }
  };
  const stocks = await Promise.all(candidates.map(async candidate => {
    const [news, filings, flows] = await Promise.all([section('news', candidate.symbol), section('filings', candidate.symbol), section('insider', candidate.symbol)]);
    return { ...candidate, news, filings, flows };
  }));
  return { stocks, observedAt };
}

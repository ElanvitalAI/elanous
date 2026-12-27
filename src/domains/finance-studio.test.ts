import { expect, test } from 'bun:test';
import { gatherFinancePage, parseFinanceConditions, type FinanceProvider } from './finance-studio.js';

const provider: FinanceProvider = async (command) => {
  if (command === 'screener') return { source: 'EODHD', data: [
    { code: 'AAA.US', name: 'Alpha', market_capitalization: 100, dividend_yield: 0.05 },
    { code: 'BBB.US', name: 'Beta', market_capitalization: 20, dividend_yield: 0.01 },
    { code: 'CCC.US', name: 'Unknown' },
  ] };
  if (command === 'news') return { source: 'EODHD', data: [{ title: 'Alpha update', date: '2026-12-20', link: 'https://example.test/news' }] };
  if (command === 'filings') return { source: 'FDS', data: [{ filing_type: 'Annual filing', filed_date: '2026-12-19', url: 'https://example.test/filing' }] };
  return { source: 'EODHD', data: [{ ownerName: 'Officer', date: '2026-12-18', transactionShares: 12, transactionPrice: 5 }] };
};

test('screen applies conditions locally and gathers sections with attributed numbers', async () => {
  // 출처: 내부 문서 `STUDIOS` §6a synthetic screening fixture
  const page = await gatherFinancePage({ minMarketCap: 50, minDividendYield: 0.03 }, provider, () => new Date('2026-12-24T12:00:00Z'));
  expect(page.stocks.map(s => s.symbol)).toEqual(['AAA.US']);
  expect(page.stocks[0]?.marketCap).toEqual({ value: 100, source: 'EODHD', time: '2026-12-24T12:00:00.000Z' });
  expect(page.stocks[0]?.news.items[0]).toMatchObject({ title: 'Alpha update', source: 'EODHD', date: '2026-12-20', retrievedAt: '2026-12-24T12:00:00.000Z' });
  expect(page.stocks[0]?.filings.items[0]).toMatchObject({ title: 'Annual filing', source: 'FDS', date: '2026-12-19', retrievedAt: '2026-12-24T12:00:00.000Z' });
  expect(page.stocks[0]?.flows.items[0]?.numbers?.[0]).toEqual({ label: 'Shares', number: { value: 12, source: 'EODHD', time: '2026-12-24T12:00:00.000Z' } });
});

test('empty, failed and malformed sources stay distinct', async () => {
  expect((await gatherFinancePage({}, async () => ({ source: 'x', data: [] }))).stocks).toEqual([]);
  await expect(gatherFinancePage({}, async () => { throw new Error('offline'); })).rejects.toThrow('offline');
  await expect(gatherFinancePage({}, async () => ({ source: 'x', data: 'unknown' }))).rejects.toThrow('Malformed');
  const partial: FinanceProvider = async command => command === 'screener' ? { source: 'x', data: [{ code: 'AAA' }] } : { source: 'x', data: [{ broken: true }] };
  const result = await gatherFinancePage({}, partial);
  expect(result.stocks[0]?.news.status).toBe('unavailable');
  expect(result.stocks[0]?.marketCap).toBeUndefined();
});

test('conditions reject bad values and preserve zero', () => {
  // 출처: 내부 문서 `STUDIOS` §6a synthetic zero-boundary fixture
  expect(parseFinanceConditions({ minMarketCap: 0 })).toEqual({ minMarketCap: 0 });
  expect(() => parseFinanceConditions({ minMarketCap: -1 })).toThrow();
  // 출처: 내부 문서 `STUDIOS` §6a synthetic reversed-bounds fixture
  expect(() => parseFinanceConditions({ minMarketCap: 5, maxMarketCap: 4 })).toThrow();
  expect(() => parseFinanceConditions({ minMarketCap: null })).toThrow();
});

test('missing sources, dates and invalid numerical data do not create invented provenance or zeros', async () => {
  const badSource: FinanceProvider = async () => ({ source: '', data: [{ code: 'AAA', market_capitalization: 5 }] });
  await expect(gatherFinancePage({}, badSource)).rejects.toThrow('Missing screener source');
  const partial: FinanceProvider = async command => {
    if (command === 'screener') return { source: 'EODHD', data: [{ code: 'AAA', market_capitalization: 'unknown', dividend_yield: null }] };
    if (command === 'news') return { source: '', data: [{ title: '42', date: '2026-12-20' }] };
    if (command === 'filings') return { source: 'FDS', data: [{ filing_type: '10-K', date: 'unknown' }] };
    return { source: 'EODHD', data: [{ ownerName: 'Officer', date: '2026-12-18', transactionShares: 0, transactionPrice: 'unknown' }] };
  };
  const result = await gatherFinancePage({}, partial, () => new Date('2026-12-24T12:00:00Z'));
  expect(result.stocks[0]?.marketCap).toBeUndefined();
  expect(result.stocks[0]?.dividendYield).toBeUndefined();
  expect(result.stocks[0]?.news.status).toBe('unavailable');
  expect(result.stocks[0]?.filings.status).toBe('unavailable');
  expect(result.stocks[0]?.flows.items[0]?.numbers).toEqual([{ label: 'Shares', number: { value: 0, source: 'EODHD', time: '2026-12-24T12:00:00.000Z' } }]);
});

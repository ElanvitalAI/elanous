import { expect, test } from 'bun:test';
import { handleFinanceStudio } from './finance-studio.js';
import type { FinanceProvider } from '../../domains/finance-studio.js';

const request = (body: string, token = 'owner') => new Request('http://localhost/v1/finance/screen', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body });
const auth = { bearerToken: 'owner' };
test('finance studio rejects unauthorized and invalid conditions without touching providers', async () => {
  const provider: FinanceProvider = async () => { throw new Error('must not call'); };
  expect((await handleFinanceStudio(request('{}', 'wrong'), auth, provider)).status).toBe(401);
  expect((await handleFinanceStudio(request('{broken'), auth, provider)).status).toBe(400);
  expect((await handleFinanceStudio(request('{"minMarketCap":null}'), auth, provider)).status).toBe(400);
});

test('parallel read requests are isolated and section failures remain visible', async () => {
  const provider: FinanceProvider = async (command, _symbol, options) => {
    if (command === 'screener') return { source: 'screen', data: [{ code: 'AAA', market_capitalization: 100 }] };
    if (command === 'news') throw new Error('timeout');
    return { source: 'source', data: [] };
  };
  const [a, b] = await Promise.all([handleFinanceStudio(request('{"minMarketCap":50}'), auth, provider), handleFinanceStudio(request('{"minMarketCap":200}'), auth, provider)]);
  const first = await a.json() as { stocks: Array<{ news: { status: string } }> };
  const second = await b.json() as { stocks: unknown[] };
  expect(first.stocks[0]?.news.status).toBe('unavailable');
  expect(second.stocks).toEqual([]);
});

test('screen provider failure is not reported as an empty success', async () => {
  const response = await handleFinanceStudio(request('{}'), auth, async () => { throw new Error('offline'); });
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: 'Screening data is unavailable. Check your market data connection and try again.' });
});

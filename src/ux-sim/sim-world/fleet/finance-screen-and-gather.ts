import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { renderFinanceResults, renderFinanceStudioLink } from '../../../../apps/pwa/src/app/finance/sim-render.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { type FinanceProvider, type FinancePage } from '../../../domains/finance-studio.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FINANCE-SCREEN-AND-GATHER',
  title: 'Finance studio screens conditions and gathers sourced information',
  async run(ctx) {
    const state = createNexusState({ nexusVersion: 'sim', phase: 'sim' });
    const eventBus = new NexusEventBus(); state.bus = eventBus;
    const calls: string[] = [];
    const provider: FinanceProvider = async (command, symbol, options) => {
      calls.push(`${command}:${symbol}`);
      if (command === 'screener') {
        assert.equal(options.filters, '[["market_capitalization",">=",50]]');
        return { source: 'EODHD', data: [{ code: '1234.KO', name: 'Alpha 7', market_capitalization: 100, dividend_yield: 0.05, pe: 77 }, { code: 'BBB.US', name: 'Beta', market_capitalization: 10 }] };
      }
      if (command === 'news') return { source: 'EODHD', data: [{ title: 'Alpha 42 rises', date: '2026-12-21', link: 'https://example.test/news', score: 88 }] };
      if (command === 'filings') return { source: 'FDS', data: [{ filing_type: '10-K', filed_date: '2026-12-20', url: 'https://example.test/filing', total: 99 }] };
      return { source: 'EODHD', data: [{ ownerName: 'Officer 8', date: '2026-12-19', transactionType: 'Sale', transactionShares: 3, transactionPrice: 5 }] };
    };
    const opts = { state, eventBus, registry: new TabRegistry(state), metaApi: { bearerToken: 'owner', featureViewer: () => ({ company: true, invited: true }) }, pluginStateRoot: join(ctx.universeRoot, 'plugins-state'), financeStudioProvider: provider, financeStudioClock: () => new Date('2026-12-24T12:00:00.000Z') };
    const request = async (path: string, init: RequestInit = {}) => routeRequest(new Request(`http://localhost${path}`, { ...init, headers: { authorization: 'Bearer owner', ...(init.headers ?? {}) } }), opts as never, {} as never, null, createDevProxyRuntimeRef());
    const studios = await request('/v1/studios');
    assert.equal(studios?.status, 200);
    const listing = await studios!.json() as { studios: { id: string; name: { en: string }; missingPacks: string[] }[] };
    const finance = listing.studios.find(row => row.id === 'finance');
    assert.ok(finance);
    assert.match(renderFinanceStudioLink(finance), /href="\/finance"/);
    // 고객 PC 에는 법률 검토 전까지 보이지 않는다(#56103).
    const outside = await routeRequest(new Request("http://localhost/v1/studios", { headers: { authorization: "Bearer owner" } }), { ...opts, metaApi: { bearerToken: "owner", featureViewer: () => ({ company: false }) } } as never as never, {} as never, null, createDevProxyRuntimeRef());
    const seen = ((await outside!.json()) as { studios: { id: string }[] }).studios;
    assert.ok(!seen.some(row => row.id === "finance"), "finance is listed for a customer");
    const response = await request('/v1/finance/screen', { method: 'POST', body: JSON.stringify({ minMarketCap: 50 }) });
    assert.equal(response?.status, 200);
    const page = await response!.json() as FinancePage;
    const html = renderFinanceResults(page);
    // C1: a person's filter controls the result; all three information categories appear together.
    assert.deepEqual(page.stocks.map(stock => stock.symbol), ['1234.KO']);
    assert.deepEqual(calls, ['screener:', 'news:1234.KO', 'filings:1234.KO', 'insider:1234.KO']);
    for (const literal of ['Alpha 42 rises', '10-K', 'Officer 8', 'Insider transaction flows']) assert.ok(html.includes(literal), literal);
    assert.ok(!html.includes('Beta'));
    // C2: check literal sources and times for screening and transaction numbers.
    const compact = html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
    for (const expected of [
      'Alpha 7 (1234.KO)Screening source: EODHD · Retrieved: 2026-12-24T12:00:00.000Z',
      'Market capitalization: 100 (Source: EODHD; retrieved: 2026-12-24T12:00:00.000Z)',
      'Dividend yield: 0.05 (Source: EODHD; retrieved: 2026-12-24T12:00:00.000Z)',
      'Alpha 42 rises — Reported: 2026-12-21 · Source: EODHD · Retrieved: 2026-12-24T12:00:00.000Z',
      '10-K — Reported: 2026-12-20 · Source: FDS · Retrieved: 2026-12-24T12:00:00.000Z',
      'Officer 8 — Disposal — Reported: 2026-12-19 · Source: EODHD · Retrieved: 2026-12-24T12:00:00.000Z',
      'Shares: 3 (Source: EODHD; retrieved: 2026-12-24T12:00:00.000Z)',
      'Price: 5 (Source: EODHD; retrieved: 2026-12-24T12:00:00.000Z)',
    ]) assert.ok(compact.includes(expected), expected);
    for (const omitted of ['77', '88', '99']) assert.ok(!compact.includes(omitted), omitted);
    // E1: flow records are facts, not instructions to transact.
    assert.ok(!/\b(buy|sell|recommend)\b/i.test(html));
    ctx.recorder.event('finance:studio', { result: 'screened-and-gathered', symbol: '1234.KO' });
    return { ok: true };
  },
}];

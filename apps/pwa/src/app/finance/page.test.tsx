import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import FinancePage from './page';
import { handleFinanceStudio } from '../../../../../src/nexus/api/finance-studio';
import type { FinanceProvider } from '../../../../../src/domains/finance-studio';

const originals = { window: globalThis.window, document: globalThis.document, act: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT };
let root: import('react-dom/client').Root;
let host: HTMLElement;
beforeEach(async () => {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true });
  host = document.getElementById('root')!;
  root = (await import('react-dom/client')).createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  Object.assign(globalThis, { window: originals.window, document: originals.document, IS_REACT_ACT_ENVIRONMENT: originals.act });
});

test('the finance page submits conditions and displays screened news, filings and flows', async () => {
  const calls: string[] = [];
  const provider: FinanceProvider = async (command, symbol) => {
    calls.push(`${command}:${symbol}`);
    if (command === 'screener') return { source: 'EODHD', data: [{ code: 'AAA', name: 'Alpha', market_capitalization: 100 }, { code: 'BBB', name: 'Beta', market_capitalization: 10 }] };
    if (command === 'news') return { source: 'EODHD', data: [{ title: 'Alpha news', date: '2026-12-21' }] };
    if (command === 'filings') return { source: 'FDS', data: [{ filing_type: 'Annual filing', filed_date: '2026-12-20' }] };
    return { source: 'EODHD', data: [{ ownerName: 'Officer', date: '2026-12-19', transactionShares: 3 }] };
  };
  let submitted = '';
  const client = { fetchResponse: async (path: string, init: RequestInit) => {
    expect(path).toBe('/v1/finance/screen'); submitted = String(init.body);
    return handleFinanceStudio(new Request(`http://local${path}`, { ...init, headers: { authorization: 'Bearer owner' } }), { bearerToken: 'owner' }, provider);
  } };
  await act(async () => root.render(createElement(DaemonContext.Provider, { value: { client } as never }, createElement(FinancePage))));
  const input = host.querySelector('input')!;
  await act(async () => { input.value = '50'; input.dispatchEvent(new window.Event('input', { bubbles: true })); input.dispatchEvent(new window.Event('change', { bubbles: true })); });
  await act(async () => { host.querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise(r => setTimeout(r, 0)); });
  expect(submitted).toBe('{"minMarketCap":50}');
  expect(host.textContent).toContain('Alpha news');
  expect(host.textContent).toContain('Annual filing');
  expect(host.textContent).toContain('Officer');
  expect(host.textContent).not.toContain('Beta');
  expect(calls).toEqual(['screener:', 'news:AAA', 'filings:AAA', 'insider:AAA']);
});

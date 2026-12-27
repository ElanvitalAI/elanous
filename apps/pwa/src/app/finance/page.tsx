'use client';

import { useState, type FormEvent } from 'react';
import { FinanceResults } from '@/components/finance-results';
import { useDaemon } from '@/components/providers/DaemonProvider';
import type { FinancePage } from '../../../../../src/domains/finance-page-types';

export default function FinancePageView() {
  const { client } = useDaemon();
  const [page, setPage] = useState<FinancePage | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError(''); setPage(null);
    try {
      const form = event.currentTarget;
      const read = (name: string) => form.querySelector<HTMLInputElement>(`input[name="${name}"]`)?.value ?? '';
      const body = Object.fromEntries([['minMarketCap', read('minMarketCap')], ['maxMarketCap', read('maxMarketCap')], ['minDividendYield', read('minDividendYield')]]
        .filter(([, value]) => value.trim() !== '').map(([key, value]) => [key, Number(value)]));
      const response = await client.fetchResponse('/v1/finance/screen', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await response.json();
      if (!response.ok) throw new Error('Screening failed');
      setPage(result as FinancePage);
    } catch { setError('Screening data is unavailable. Check your market data connection and try again.'); }
    finally { setBusy(false); }
  }
  return <main className="mx-auto max-w-4xl space-y-5 px-6 py-6">
    <h1 className="text-xl font-semibold">Finance studio</h1>
    <p>Screen stocks using your conditions and review available information. Retrieval time is when data was received, not necessarily when it was last updated. This page is informational, not investment advice.</p>
    <form onSubmit={submit} className="space-y-3 rounded border p-4">
      <label className="block">Minimum market capitalization <input name="minMarketCap" className="ml-2 rounded border px-2" type="number" min="0" /></label>
      <label className="block">Maximum market capitalization <input name="maxMarketCap" className="ml-2 rounded border px-2" type="number" min="0" /></label>
      <label className="block">Minimum dividend yield (decimal) <input name="minDividendYield" className="ml-2 rounded border px-2" type="number" min="0" step="any" /></label>
      <button className="rounded border px-3 py-1" disabled={busy}>{busy ? 'Loading…' : 'Screen stocks'}</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {page && <FinanceResults page={page} />}
  </main>;
}

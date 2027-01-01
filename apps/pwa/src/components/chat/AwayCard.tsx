'use client';
import { useEffect, useRef, useState } from 'react';
import { noticeCall } from '../../lib/notices';
import { useWords } from '../../lib/screen-words';

type Item = { key: string; name: string; url: string; at: number };
export type AwayAccount = { since: number | null; through: number; completed: Item[]; failed: Item[]; waiting: Item[] };

export function AwayCardView({ account, onSeen, error = false, busy = false }: { account: AwayAccount; onSeen: () => void; error?: boolean; busy?: boolean }) {
  const t = useWords();
  const seen = new Set<string>();
  const unique = (items: Item[]) => items.filter(item => !seen.has(item.key) && seen.add(item.key));
  const groups = [['Away: failed {count}', unique(account.failed)], ['Away: done {count}', unique(account.completed)], ['Away: waiting {count}', unique(account.waiting)]] as const;
  const total = groups.reduce((n, [, items]) => n + items.length, 0);
  if (account.since === null || account.failed.length + account.completed.length + account.waiting.length < 2) return null;
  let remaining = 6;
  return <section aria-label="While I was away" className="m-3 rounded-lg border border-border p-4">
    <h2>{t('While I was away: done {done} · failed {failed} · waiting {waiting}', { done: groups[1][1].length, failed: groups[0][1].length, waiting: groups[2][1].length })}</h2>
    {groups.map(([name, items]) => {
      const shown = items.slice(0, remaining); remaining -= shown.length;
      return items.length > 0 && <details key={name}><summary>{t(name, { count: items.length })}</summary><ul>{shown.map(item => <li key={item.key}>{item.url ? <a href={item.url}>{item.name}</a> : item.name}</li>)}</ul></details>;
    })}
    {total > 6 && <p>{t('Away: {count} more', { count: total - 6 })}</p>}
    {error && <p role="alert">{t('Could not mark as seen. Please try again.')}</p>}
    <button type="button" disabled={busy} onClick={onSeen}>{t('I saw it')}</button>
  </section>;
}

export function AwayCard({ baseUrl, token }: { baseUrl: string; token: string }) {
  const [account, setAccount] = useState<AwayAccount | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(false);
  const generation = useRef(0);
  useEffect(() => {
    if (!baseUrl || !token) return;
    let live = true;
    setAccount(null);
    const load = () => {
      const request = ++generation.current;
      void noticeCall({ baseUrl, token }, '/away').then(async response => {
        if (!response.ok) throw new Error('Away account unavailable');
        const value: unknown = await response.json();
        if (!value || typeof value !== 'object') return;
        const a = value as AwayAccount;
        if ((a.since === null || typeof a.since === 'number') && typeof a.through === 'number' && Array.isArray(a.completed) && Array.isArray(a.failed) && Array.isArray(a.waiting) && live && request === generation.current) setAccount(a);
      }).catch(() => undefined);
    };
    load();
    const onVisible = () => { if (typeof document === 'undefined' || document.visibilityState === 'visible') load(); };
    if (typeof window !== 'undefined') window.addEventListener('focus', load);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
    return () => {
      live = false;
      if (typeof window !== 'undefined') window.removeEventListener('focus', load);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
    };
  }, [baseUrl, token]);
  const seen = async () => {
    if (!account || busy) return;
    setBusy(true); setError(false);
    try {
      const response = await noticeCall({ baseUrl, token }, '/away', { through: account.through });
      if (!response.ok) throw new Error('not saved');
      generation.current++;
      setAccount(null);
    } catch { setError(true); } finally { setBusy(false); }
  };
  return account ? <AwayCardView account={account} onSeen={() => void seen()} busy={busy} error={error} /> : null;
}

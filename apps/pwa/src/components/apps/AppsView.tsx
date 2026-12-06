'use client';

// DESKTOP-APPS-FIND-RUN (대표 12-06 18:3x · DESKTOP-SHELL-REDESIGN §5h) — the desktop «Apps» screen: one search box over
// My apps · From your space · Marketplace. Run = a one-line permission confirm the first time → the app opens in a cell of
// the chat page; next times one click. Rules = src/maturity/desktop-apps.ts · words = graphs/policies/desktop-apps.yaml.

import { useEffect, useRef, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { DESKTOP_APPS, searchApps } from '@/lib/apps-client';
import type { AppRow } from '../../../../../src/maturity/desktop-apps';
import { RunnableAppCard } from './RunnableAppCard';

export interface AppsViewProps {
  /** Where the page goes after Run (tests replace it). */
  readonly go?: (url: string) => void;
}

export function AppsView({ go }: AppsViewProps) {
  const { client } = useDaemon();
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<AppRow[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'offline'>('loading');
  const asked = useRef(0);

  // A pinned app that is gone sends the person here with its name in the box (?q=…).
  useEffect(() => {
    try { const q = new URLSearchParams(window.location.search).get('q'); if (q) setQuery(q.slice(0, 100)); } catch { /* no address */ }
  }, []);

  useEffect(() => {
    const ticket = ++asked.current;
    const timer = setTimeout(() => {
      void searchApps(client, query).then((found) => {
        if (ticket !== asked.current) return;
        setRows(found);
        setState('ready');
      }).catch(() => {
        if (ticket !== asked.current) return;
        setRows([]);
        setState('offline');
      });
    }, query ? 150 : 0);
    return () => clearTimeout(timer);
  }, [client, query]);

  return (
    <main className="mx-auto w-full max-w-5xl space-y-6 px-5 py-8" data-elanous-apps>
      <header className="space-y-3">
        <h1 className="text-2xl font-semibold tracking-tight">Apps</h1>
        <input type="search" aria-label={DESKTOP_APPS.searchPlaceholder} placeholder={DESKTOP_APPS.searchPlaceholder} value={query}
          onChange={(e) => setQuery(e.target.value)} autoFocus
          className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" />
      </header>
      {state === 'loading' && <p role="status" className="text-sm text-muted-foreground">Loading apps…</p>}
      {state === 'offline' && <p role="status" className="rounded-xl border border-border bg-card p-5 text-sm text-muted-foreground">
        Elanous on this computer is not answering, so apps can’t be listed right now. Try again in a moment.</p>}
      {state === 'ready' && rows.map((row) => (
        <section key={row.id} aria-label={row.label} data-elanous-apps-row={row.id} className="space-y-2">
          <h2 className="text-sm font-semibold text-muted-foreground">{row.label}</h2>
          {row.apps.length === 0
            ? <p className="text-sm text-muted-foreground">{query.trim() ? `No apps match «${query.trim()}».` : row.empty}</p>
            : <ul className="grid gap-3 md:grid-cols-2">
              {row.apps.map((app) => (
                <li key={app.id}><RunnableAppCard app={app} {...(go ? { go } : {})} /></li>
              ))}
            </ul>}
        </section>
      ))}
    </main>
  );
}

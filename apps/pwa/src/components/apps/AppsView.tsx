'use client';

// DESKTOP-APPS-FIND-RUN (대표 12-06 18:3x · DESKTOP-SHELL-REDESIGN §5h) — the desktop «Apps» screen: one search box over
// My apps · Shared with you · Marketplace. «Paste a code or link» adds an app someone shared (PR2 · compute-grant code door). Run = a one-line permission confirm the first time → the app opens in a cell of
// the chat page; next times one click. Rules = src/maturity/desktop-apps.ts · words = graphs/policies/desktop-apps.yaml.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { DESKTOP_APPS, redeemSharedApp, searchApps } from '@/lib/apps-client';
import type { AppRow } from '../../../../../src/maturity/desktop-apps';
import { RunnableAppCard } from './RunnableAppCard';
import { mayUseFeature } from '../../../../../src/members/feature-access-rules';
import type { FeatureViewer } from '../../../../../src/members/feature-access-rules';
import { PageFrame } from '@/components/shell/PageFrame';
import { useWords } from '@/lib/screen-words';
import { useFeatureViewer } from '@/lib/use-feature-viewer';

export interface AppsViewProps {
  readonly viewer?: FeatureViewer;
  /** Where the page goes after Run (tests replace it). */
  readonly go?: (url: string) => void;
  /** The apps made in a chat: they stand first, above the search. */
  readonly first?: ReactNode;
  /** A way to the studio, on the right of the title. */
  readonly actions?: ReactNode;
}

export function AppsView({ go, viewer, first, actions }: AppsViewProps) {
  const sessionViewer = useFeatureViewer();
  viewer ??= sessionViewer;
  const t = useWords();
  const { client } = useDaemon();
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<AppRow[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'offline'>('loading');
  const asked = useRef(0);
  const [code, setCode] = useState('');
  const [redeem, setRedeem] = useState<{ state: 'idle' | 'busy' } | { state: 'done'; line: string; error: boolean }>({ state: 'idle' });
  const [reload, setReload] = useState(0);

  // A pinned app that is gone sends the person here with its name in the box (?q=…).
  useEffect(() => {
    try { const q = new URLSearchParams(window.location.search).get('q'); if (q) setQuery(q.slice(0, 100)); } catch { /* no address */ }
  }, []);

  useEffect(() => {
    const ticket = ++asked.current;
    const timer = setTimeout(() => {
      void searchApps(client, query).then((found) => {
        if (ticket !== asked.current) return;
        setRows(found.map(row => row.id === 'market' ? { ...row, apps: row.apps.filter(app => mayUseFeature(app.id, viewer).allowed) } : row));
        setState('ready');
      }).catch(() => {
        if (ticket !== asked.current) return;
        setRows([]);
        setState('offline');
      });
    }, query ? 150 : 0);
    return () => clearTimeout(timer);
  }, [client, query, reload, viewer]);

  /** A code or link someone shared → «Shared with you» (one clear line either way). */
  const add = async (): Promise<void> => {
    if (!code.trim()) return;
    setRedeem({ state: 'busy' });
    const r = await redeemSharedApp(client, code.trim());
    if (!r.ok) { setRedeem({ state: 'done', line: t(r.message), error: true }); return; }
    setCode('');
    setQuery(''); // the added app is in sight (a search left in the box would hide it)
    setRedeem({ state: 'done', line: r.app ? t('{name} was added to Shared with you.', { name: r.app.name }) : t('Added to Shared with you.'), error: false });
    setReload((n) => n + 1);
  };

  const searching = query.trim() !== '';
  /** A code or link belongs to «Shared with you», so its box stands there. */
  const codeBox = <>
    <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void add(); }} data-elanous-apps-redeem>
      <input type="text" aria-label={t(DESKTOP_APPS.redeemPlaceholder)} placeholder={t(DESKTOP_APPS.redeemPlaceholder)} value={code}
        onChange={(e) => setCode(e.target.value)} className={`${FIELD} max-w-sm`} />
      <button type="submit" disabled={redeem.state === 'busy' || !code.trim()} className="min-h-11 px-3">{t(redeem.state === 'busy' ? 'Adding…' : DESKTOP_APPS.redeemButton)}</button>
    </form>
    {redeem.state === 'done' && <p role={redeem.error ? 'alert' : 'status'} data-elanous-apps-redeem-line
      className={redeem.error ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>{redeem.line}</p>}
  </>;
  // A row with nothing in it is no heading: «Shared with you» stays for its box, and a search that finds nothing says so once.
  const shown = rows.filter((row) => row.apps.length > 0 || (row.id === 'shared' && !searching));
  return (
    <div data-elanous-apps>
      <PageFrame title={t('Apps')} width="wide" actions={actions}>
        {first}
        <input type="search" aria-label={t(DESKTOP_APPS.searchPlaceholder)} placeholder={t(DESKTOP_APPS.searchPlaceholder)} value={query}
          onChange={(e) => setQuery(e.target.value)} autoFocus className={FIELD} />
        {state === 'loading' && <p role="status" className="text-sm text-muted-foreground">{t('Loading apps…')}</p>}
        {state === 'offline' && <p role="status" className="text-sm text-muted-foreground">
          {t('Elanous on this computer is not answering, so apps can’t be listed right now. Try again in a moment.')}</p>}
        {state === 'ready' && searching && shown.length === 0 && <p role="status" className="text-sm text-muted-foreground">{t('No apps match «{text}».', { text: query.trim() })}</p>}
        {state === 'ready' && shown.map((row) => (
          <section key={row.id} aria-label={t(row.label)} data-elanous-apps-row={row.id} className="space-y-2">
            <h2 className="text-sm font-semibold">{t(row.label)}</h2>
            {row.id === 'shared' && !searching && codeBox}
            {row.apps.length === 0
              ? <p className="text-sm text-muted-foreground">{t(row.empty)}</p>
              : <ul className="grid gap-3 md:grid-cols-2">
                {row.apps.map((app) => (
                  <li key={app.id}><RunnableAppCard app={app} {...(go ? { go } : {})} />
                    {row.id === 'market' && mayUseFeature(app.id, viewer).state === 'preview' && <span className="text-xs text-muted-foreground">{t('Preview')}</span>}
                  </li>
                ))}
              </ul>}
          </section>
        ))}
      </PageFrame>
    </div>
  );
}
const FIELD = 'block min-h-11 w-full min-w-0 rounded-md border border-input bg-card px-3 text-sm focus-visible:outline-1 focus-visible:outline-offset-0';

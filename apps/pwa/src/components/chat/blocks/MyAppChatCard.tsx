'use client';

import { useEffect, useRef, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useWords } from '@/lib/screen-words';
import { actOnApp } from '@/lib/my-apps/client';
import { VersionPicture } from '@/components/my-apps/VersionPicture';
import { useMyAppWords } from '@/components/my-apps/MyAppCard';
import type { AppCard } from '../../../../../../src/app-card/card';

/** The transcript keeps only the identity; the owner-only API supplies today's card. */
export function MyAppChatCard({ id }: { id: string }) {
  const { client } = useDaemon();
  const t = useWords();
  const appWords = useMyAppWords();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState(false);
  const element = useRef<HTMLElement>(null);
  const [result, setResult] = useState<{ kind: 'loading' | 'error' } | { kind: 'found'; app: AppCard }>({ kind: 'loading' });
  useEffect(() => {
    let alive = true, visible = typeof IntersectionObserver === 'undefined', sequence = 0;
    const load = () => {
      if (!visible || document.visibilityState === 'hidden') return;
      const request = ++sequence;
      void client.fetchJson<{ app: AppCard }>(`/v1/my-apps/${encodeURIComponent(id)}`).then(({ app }) => {
        if (alive && request === sequence && app?.id === id) setResult({ kind: 'found', app });
        else if (alive && request === sequence) setResult({ kind: 'error' });
      }, () => { if (alive && request === sequence) setResult({ kind: 'error' }); });
    };
    setResult({ kind: 'loading' });
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
      visible = entries.some(entry => entry.isIntersecting);
      if (visible) load();
      else sequence++;
    });
    if (observer && element.current) observer.observe(element.current);
    else load();
    document.addEventListener('visibilitychange', load);
    const timer = window.setInterval(load, 4000);
    return () => { alive = false; observer?.disconnect(); document.removeEventListener('visibilitychange', load); window.clearInterval(timer); };
  }, [client, id]);
  return <article ref={element} data-elanous-my-app-card={id} className="my-2 max-w-md rounded-xl border border-border bg-card p-4 text-sm">
    {result.kind === 'loading' && <p role="status">{t('Loading app card…')}</p>}
    {result.kind === 'error' && <p role="alert">{t('Could not load the app card.')}</p>}
    {result.kind === 'found' && <>
      <strong>{result.app.title}</strong>
      <VersionPicture id={id} version={result.app.state === 'preview' && result.app.previewVersion ? String(result.app.previewVersion.version) : result.app.liveVersion} environment="live" />
      <p>{t('App state')}: {t(`App state: ${result.app.state}`)}</p>
      {result.app.state !== 'put-away' && <p>{t('Preview address')}: {result.app.previewAddress ?? t('Not available')}</p>}
      {result.app.state === 'put-away' && result.app.availableActions.includes('restore') && <button type="button" disabled={busy} onClick={async () => {
        if (busy) return;
        setBusy(true); setActionError(false);
        try {
          const response = await actOnApp(client, id, 'restore');
          if (!response.ok) throw new Error('Restore failed');
          const { app } = await client.fetchJson<{ app: AppCard }>(`/v1/my-apps/${encodeURIComponent(id)}`);
          if (app?.id !== id) throw new Error('Wrong app');
          setResult({ kind: 'found', app });
        } catch { setActionError(true); } finally { setBusy(false); }
      }}>{appWords('Restore')}</button>}
      {actionError && <p role="alert">{appWords('Could not complete the action. Try again later.')}</p>}
      {/* Only what was really used, in one plain line; where the numbers come from stays in the record. */}
      {result.app.instantAiUsage && 'calls' in result.app.instantAiUsage && !!result.app.instantAiUsage.calls && <p>{t('AI uses: {calls}', { calls: result.app.instantAiUsage.calls })}</p>}
      {result.app.instantAiUsage && 'unreadable' in result.app.instantAiUsage && <p data-elanous-app-usage-unreadable>{t(result.app.instantAiUsage.line)}</p>}
      {result.app.state !== 'put-away' && id.startsWith('hosted:') && <a href={`/app/apps/app/?id=${encodeURIComponent(id.slice(7))}`} className="underline">{t('Open app details')}</a>}
    </>}
  </article>;
}

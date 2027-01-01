'use client';

// DESKTOP-APPS-FIND-RUN — one app card with [Run], shared by the Apps screen and the chat (PR3 · «Open Photo Booth»).
// Run = the one-line permission confirm the first time (bound to what was shown · consentKey) → the daemon installs and
// records it → the app opens in a cell of the chat page and is pinned under Apps. Next times one click.

import { useCallback, useState } from 'react';
import { BadgeCheck } from 'lucide-react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { DESKTOP_APPS, RECENT_APPS_EVENT, openAppInCell, runApp } from '@/lib/apps-client';
import { useWords, type Words } from '@/lib/screen-words';
import type { AppCard } from '../../../../../src/maturity/desktop-apps';

export function AppIcon({ icon, name, size = 'h-10 w-10' }: { icon: string; name: string; size?: string }) {
  return icon.startsWith('https://')
    ? <img src={icon} alt="" aria-hidden="true" className={`${size} shrink-0 rounded-lg object-cover`} />
    : <span aria-hidden="true" title={name} className={`${size} flex shrink-0 items-center justify-center rounded-lg bg-muted text-xl`}>{icon}</span>;
}

function currentProjectId(): string | null {
  try { return new URLSearchParams(window.location.search).get('project'); } catch { return null; }
}

/** The line of what an app uses, each thing in the person's words. One the list does not know stays as the computer wrote it. */
export function consentWords(consent: string, t: Words): string {
  const prefix = `${DESKTOP_APPS.consentPrefix} `;
  if (!consent.startsWith(prefix)) return t(consent);
  return `${t(DESKTOP_APPS.consentPrefix)} ${consent.slice(prefix.length).split(', ').map((thing) => t(thing)).join(', ')}`;
}

export function RunnableAppCard({ app, go }: { app: AppCard; go?: (url: string) => void }) {
  const { client } = useDaemon();
  const t = useWords();
  const [confirm, setConfirm] = useState<{ consent: string; consentKey: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = useCallback(async (accept: string | null) => {
    setBusy(true);
    setError(null);
    const outcome = await runApp(client, app.id, accept);
    setBusy(false);
    if (outcome.kind === 'consent') { setConfirm({ consent: outcome.consent, consentKey: outcome.consentKey }); return; }
    if (outcome.kind === 'error') { setError(outcome.message); return; }
    setConfirm(null);
    openAppInCell(outcome.open, outcome.app.permissions, {
      storage: typeof window !== 'undefined' ? window.localStorage : null,
      projectId: currentProjectId(),
      go: go ?? ((url) => window.location.assign(url)),
      notify: () => window.dispatchEvent(new Event(RECENT_APPS_EVENT)),
    });
  }, [client, app.id, go]);

  /** Run asks the daemon first: an installed app opens at once; one that still needs consent answers its one line (409),
   *  read now — never from the card's snapshot (a chat card made before the install would otherwise ask again). */
  const onRun = (): void => { void start(null); };

  return (
    <article data-elanous-app-card={app.id} className="flex items-start gap-3 rounded-lg border border-border bg-card p-4">
      <AppIcon icon={app.icon} name={app.name} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <h3 className="break-words text-sm font-semibold">{app.name}</h3>
          {app.verified && <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground" title={t(DESKTOP_APPS.verifiedLabel)}>
            <BadgeCheck className="size-3" aria-hidden="true" />{t(DESKTOP_APPS.verifiedLabel)}</span>}
        </div>
        <p className="break-words text-xs text-muted-foreground">{app.publisher}</p>
        <p className="mt-1 break-words text-sm">{app.description}</p>
        {confirm && (
          <div role="dialog" aria-label={t('Run {name}', { name: app.name })} className="mt-2 flex flex-wrap items-center gap-2 rounded-md bg-muted px-3 py-2 text-sm">
            <span data-elanous-app-consent>{consentWords(confirm.consent, t)}</span>
            <button type="button" onClick={() => void start(confirm.consentKey)} disabled={busy}
              className="ml-auto min-h-11 rounded-md bg-primary px-3 text-[13px] font-medium text-primary-foreground">{t('Allow and run')}</button>
            <button type="button" onClick={() => setConfirm(null)} className="min-h-11 px-3">{t('Cancel')}</button>
          </div>
        )}
        {error && <p role="alert" className="mt-1 text-xs text-destructive">{t(error)}</p>}
      </div>
      {!confirm && (
        <button type="button" onClick={onRun} disabled={busy} aria-label={t('Run {name}', { name: app.name })} className="min-h-11 px-3">
          {t(busy ? 'Starting…' : 'Run')}
        </button>
      )}
    </article>
  );
}

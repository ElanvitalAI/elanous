'use client';

// DESKTOP-APPS-FIND-RUN — up to `recent.max` recently run apps pinned under Apps in the desktop side menu (this device ·
// graphs/policies/desktop-apps.yaml). One click runs the app again (already installed: no confirm) in a chat-page cell.

import { useContext, useEffect, useState } from 'react';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { RECENT_APPS_EVENT, openAppInCell, readRecentApps, runApp } from '@/lib/apps-client';
import { useWords } from '@/lib/screen-words';
import type { RecentApp } from '../../../../../src/maturity/desktop-apps';
import { AppIcon } from './RunnableAppCard';

export function PinnedApps({ onNavigate }: { onNavigate?: () => void }) {
  const daemon = useContext(DaemonContext);
  const t = useWords();
  const [apps, setApps] = useState<RecentApp[]>([]);
  useEffect(() => {
    const read = () => setApps(readRecentApps(typeof window !== 'undefined' ? window.localStorage : null));
    read();
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
    window.addEventListener(RECENT_APPS_EVENT, read);
    window.addEventListener('storage', read);
    return () => { window.removeEventListener(RECENT_APPS_EVENT, read); window.removeEventListener('storage', read); };
  }, []);
  if (!daemon || apps.length === 0) return null;
  const open = async (app: RecentApp) => {
    const outcome = await runApp(daemon.client, app.id, null);
    // Gone or asking again (it was removed): the Apps screen says why.
    if (outcome.kind !== 'opened') {
      const project = new URLSearchParams(window.location.search).get('project');
      window.location.assign(`/app/apps/?q=${encodeURIComponent(app.name)}${project ? `&project=${encodeURIComponent(project)}` : ''}`);
      return;
    }
    onNavigate?.();
    openAppInCell(outcome.open, outcome.app.permissions, {
      storage: window.localStorage,
      projectId: new URLSearchParams(window.location.search).get('project'),
      go: (url) => window.location.assign(url),
      notify: () => window.dispatchEvent(new Event(RECENT_APPS_EVENT)),
    });
  };
  return (
    <ul aria-label={t('Recent apps')} data-elanous-rail-recent-apps className="ml-6 space-y-0.5 border-l border-sidebar-border pl-2">
      {apps.map((app) => (
        <li key={app.id}>
          <button type="button" onClick={() => void open(app)} data-elanous-recent-app={app.id} title={t('Run {name}', { name: app.name })}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground">
            <AppIcon icon={app.icon} name={app.name} size="h-4 w-4 text-xs" />
            <span className="truncate">{app.name}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

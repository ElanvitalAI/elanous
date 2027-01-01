'use client';

// DESKTOP-APPS-FIND-RUN (대표 12-06 18:3x · DESKTOP-SHELL-REDESIGN §5h) — /apps = find and run apps (one search · three rows).
// The App studio (simulation and live status of hosted apps) stays one button away: on the web, and on the desktop with
// Settings → Advanced.

import { useEffect, useState } from 'react';
import { AppsView } from '@/components/apps/AppsView';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { InstantApps } from '@/components/apps/InstantApps'; import { MyAppsRow } from '@/components/my-apps/MyAppsRow';
import { InstantAppView } from '@/components/apps/InstantAppView';
import { useWords } from '@/lib/screen-words';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { AppStudio } from './AppStudio';

export default function AppsPage() {
  const t = useWords();
  const shell = useDesktopShell();
  const [studio, setStudio] = useState(false);
  const { client } = useDaemon();
  const [running, setRunning] = useState<string | null>(null);
  // ?run=translator opens it: a shortcut on a phone's home screen, or the chat beside it.
  useEffect(() => { setRunning(new URLSearchParams(window.location.search).get('run')); }, []);
  const studioShown = !shell.desktop || shell.advanced;
  if (studio && studioShown) {
    return <>
      <div className="mx-auto w-full max-w-5xl px-6 pt-6">
        <button type="button" onClick={() => setStudio(false)} className="text-sm font-medium text-link hover:underline">{`← ${t('Apps')}`}</button>
      </div>
      <AppStudio />
    </>;
  }
  if (running) return <div data-elanous-app-page className="h-[100dvh] min-h-0"><InstantAppView client={client} slug={running} newestOnOpen onClose={() => setRunning(null)} /></div>;
  return <AppsView first={<><MyAppsRow /><InstantApps onOpen={setRunning} /></>}
    actions={studioShown && <button type="button" onClick={() => setStudio(true)} className="min-h-11 px-3">{t('App studio')}</button>} />;
}

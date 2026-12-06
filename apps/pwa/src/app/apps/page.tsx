'use client';

// DESKTOP-APPS-FIND-RUN (대표 12-06 18:3x · DESKTOP-SHELL-REDESIGN §5h) — /apps = find and run apps (one search · three rows).
// The App studio (simulation and live status of hosted apps) stays one button away: on the web, and on the desktop with
// Settings → Advanced.

import { useState } from 'react';
import { AppsView } from '@/components/apps/AppsView';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { AppStudio } from './AppStudio';

export default function AppsPage() {
  const shell = useDesktopShell();
  const [studio, setStudio] = useState(false);
  const studioShown = !shell.desktop || shell.advanced;
  if (studio && studioShown) {
    return <>
      <div className="mx-auto w-full max-w-5xl px-5 pt-6">
        <button type="button" onClick={() => setStudio(false)} className="text-sm font-medium text-primary hover:underline">← Apps</button>
      </div>
      <AppStudio />
    </>;
  }
  return <>
    <AppsView />
    {studioShown && <div className="mx-auto w-full max-w-5xl px-5 pb-8">
      <button type="button" onClick={() => setStudio(true)} className="text-sm text-muted-foreground hover:text-foreground hover:underline">App studio →</button>
    </div>}
  </>;
}

'use client';

import { useEffect, useState } from 'react';
import { SkydivePermissionsCard } from './SkydivePermissionsPage';
import { PageSection } from '@/components/shell/PageFrame';
import { useWords } from '@/lib/screen-words';

/** Mac chat cannot open the native screen hand yet. Never infer its availability from OS permissions. */
export function ScreenSettingsCards({ desktop, daemonAvailable }: { desktop: boolean; daemonAvailable: boolean }) {
  const t = useWords();
  const [windows, setWindows] = useState(false);
  useEffect(() => { setWindows(typeof navigator !== 'undefined' && /Win/i.test(navigator.platform)); }, []);
  if (!desktop || !daemonAvailable || !windows) return null;
  return <div id="permissions" className="scroll-mt-4"><PageSection title={<span className="text-base">{t('Permissions')}</span>}><div className="space-y-3"><SkydivePermissionsCard /></div></PageSection></div>;
}

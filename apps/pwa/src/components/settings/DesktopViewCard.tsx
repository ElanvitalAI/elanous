'use client';

import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { useDesktopView, useDesktopViewParts } from '@/lib/use-desktop-view';
import { DESKTOP_VIEW_PARTS } from '@/lib/desktop-view';
import { useWords } from '@/lib/screen-words';
import { SettingsCard } from './SettingsCard';
import { SubscriptionMeter } from '@/components/home/SubscriptionMeter';

export function DesktopViewCard() {
  const shell = useDesktopShell();
  const [view, choose] = useDesktopView();
  const [parts, choosePart] = useDesktopViewParts();
  const names = { studios: 'Studios', usage: 'Usage', bottom: 'Bottom buttons', account: 'Account' } as const;
  const t = useWords();
  if (!shell.desktop) return null;
  return <SettingsCard title={t('View')} aria-label={t('Screen')}>
    <div role="group" aria-label={t('View')} className="flex gap-2">
      <button type="button" aria-pressed={view === 'simple'} onClick={() => choose('simple')}>{t('Simple')}</button>
      <button type="button" aria-pressed={view === 'full'} onClick={() => choose('full')}>{t('Full')}</button>
    </div>
    <fieldset className="text-sm"><legend className="mb-1 text-xs text-muted-foreground">{t('Show in Simple view')}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
      {DESKTOP_VIEW_PARTS.map(part => <label key={part} className="flex gap-2"><input type="checkbox" checked={parts[part]} onChange={event => choosePart(part, event.target.checked)} />{t(names[part])}</label>)}
      </div>
    </fieldset>
    <details className="text-sm"><summary>{t('Usage')}</summary><SubscriptionMeter /></details>
  </SettingsCard>;
}

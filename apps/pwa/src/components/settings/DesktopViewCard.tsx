'use client';

import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { useDesktopView, useDesktopViewParts } from '@/lib/use-desktop-view';
import { DESKTOP_VIEW_PARTS } from '@/lib/desktop-view';
import { useWords } from '@/lib/screen-words';

export function DesktopViewCard() {
  const shell = useDesktopShell();
  const [view, choose] = useDesktopView();
  const [parts, choosePart] = useDesktopViewParts();
  const names = { rail: 'Left rail', studios: 'Studios', usage: 'Usage', bottom: 'Bottom buttons', account: 'Account' } as const;
  const t = useWords();
  if (!shell.desktop) return null;
  return <section aria-label={t('Screen')} className="rounded border border-border bg-card p-4">
    <h2 className="text-sm font-semibold">{t('Screen')}</h2>
    <div role="group" aria-label={t('View')} className="mt-2 flex gap-2">
      <button type="button" aria-pressed={view === 'simple'} onClick={() => choose('simple')}>{t('Simple')}</button>
      <button type="button" aria-pressed={view === 'full'} onClick={() => choose('full')}>{t('Full')}</button>
    </div>
    <fieldset className="mt-3 grid gap-1 text-sm"><legend>{t('Show in Simple view')}</legend>
      {DESKTOP_VIEW_PARTS.map(part => <label key={part} className="flex gap-2"><input type="checkbox" checked={parts[part]} onChange={event => choosePart(part, event.target.checked)} />{t(names[part])}</label>)}
    </fieldset>
  </section>;
}

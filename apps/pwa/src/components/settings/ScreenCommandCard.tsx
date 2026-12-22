'use client';

import { useEffect, useState } from 'react';
import { useDesktopShell } from '../../lib/desktop-menu-tree';
import { requestScreenCommand as request } from '../../lib/screen-command';
import type { ScreenCommandView as PermissionView } from '../../lib/screen-command-view';

export function ScreenCommandCard() {
  const { desktop } = useDesktopShell();
  const [view, setView] = useState<PermissionView>();
  const [locale, setLocale] = useState<'ko' | 'en'>('en');
  useEffect(() => {
    if (!desktop || !/Mac/i.test(navigator.platform)) return;
    setLocale(navigator.language.startsWith('ko') ? 'ko' : 'en');
    const refresh = () => request('status');
    const receive = (event: Event) => {
      const next = (event as CustomEvent<PermissionView>).detail;
      setView(old => next.enabled && !next.card.length && old?.enabled ? { ...next, card: old.card } : next);
    };
    window.addEventListener('elanous-screen-command', receive);
    window.addEventListener('focus', refresh);
    refresh();
    return () => {
      window.removeEventListener('elanous-screen-command', receive);
      window.removeEventListener('focus', refresh);
    };
  }, [desktop]);
  if (!view) return null;
  const t = view.messages[locale];
  const { rows, card, enabled } = view;
  return (
    <section aria-label={t.title} className="rounded border border-border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 font-semibold">
          <input type="checkbox" checked={enabled} onChange={e => request(e.target.checked ? 'enable' : 'disable')} />
          {t.title}
        </label>
        {view.adHoc && <span className="rounded bg-muted px-2 py-1 text-xs">{t.trial}</span>}
        {enabled && <button type="button" className="ml-auto underline" aria-expanded={!!card.length}
          onClick={() => setView({ ...view, card: card.length ? [] : view.items })}>
          {card.length ? t.close : t.review}
        </button>}
      </div>
      {enabled && rows && !!card.length && <div aria-live="polite" className="mt-3 space-y-3">
        {rows['permission-reset-after-update'] && <p>{t.reset}</p>}
        {card.map(key => {
          const status = rows[key];
          return <div key={key} className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
            <div className="mr-auto"><strong>{t[key][0]}</strong><p className="text-xs text-muted-foreground">{t[key][1]}</p></div>
            <span className={`rounded px-2 py-1 text-xs ${status === 'denied' ? 'bg-amber-100 text-amber-950' : 'bg-muted'}`}>{t[status]}</span>
            {status !== 'granted' && <button type="button" className="underline" onClick={() => request(key)}>{status === 'not-determined' && !view.failed.includes(key) ? t.ask : t.open}</button>}
            {view.failed.includes(key) && <p role="alert">{t.failed}</p>}
          </div>;
        })}
        {card.some(key => rows[key] !== 'granted') && <div>
          <p>{t.guide}</p>
          <button type="button" className="mt-2 underline" onClick={() => request('retry')}>Retry setup</button>
        </div>}
        <p className="text-xs text-muted-foreground">{t.privacy}</p>
      </div>}
    </section>
  );
}

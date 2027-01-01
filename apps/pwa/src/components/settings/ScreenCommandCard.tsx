'use client';

import { useEffect, useState } from 'react';
import { useDesktopShell } from '../../lib/desktop-menu-tree';
import { requestScreenCommand as request } from '../../lib/screen-command';
import { useKorean, useWords } from '../../lib/screen-words';
import type { ScreenCommandView as PermissionView } from '../../lib/screen-command-view';
import { skydivePermissionRows } from '../../../../../src/skydive-permissions';

/** The switch. The permissions themselves stand in one place, the Skydive permissions page: here only the names of those still missing, from
 *  the same reading as that page, and the button that starts the guide. */
export function ScreenCommandCard() {
  const { desktop } = useDesktopShell();
  const words = useWords();
  const [view, setView] = useState<PermissionView>();
  const [page, setPage] = useState<Record<string, unknown>>();
  const locale = useKorean() ? 'ko' : 'en';
  useEffect(() => {
    if (!desktop || !/Mac/i.test(navigator.platform)) return;
    const refresh = () => request('status');
    const receive = (event: Event) => {
      setView((event as CustomEvent<PermissionView>).detail);
    };
    const receivePage = (event: Event) => {
      const rows = (event as CustomEvent<{ rows?: Record<string, unknown> }>).detail?.rows;
      if (rows) setPage(rows);
    };
    window.addEventListener('elanous-screen-command', receive);
    window.addEventListener('elanous-skydive-permissions', receivePage);
    window.addEventListener('focus', refresh);
    refresh();
    return () => {
      window.removeEventListener('elanous-screen-command', receive);
      window.removeEventListener('elanous-skydive-permissions', receivePage);
      window.removeEventListener('focus', refresh);
    };
  }, [desktop]);
  if (!view) return null;
  const t = view.messages[locale];
  const { rows, enabled } = view;
  const missing = page
    ? skydivePermissionRows('darwin').filter(row => page[row.id] === 'not-yet').map(row => words(row.label))
    : view.items.filter(key => rows && rows[key] !== 'granted').map(key => t[key][0]);
  return (
    <section aria-label={t.title} className="min-w-0 rounded-lg border border-border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 font-semibold">
          <input type="checkbox" checked={enabled} onChange={e => request(e.target.checked ? 'enable' : 'disable')} />
          {t.title}
        </label>
        {view.adHoc && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px]">{t.trial}</span>}
      </div>
      {rows && <div aria-live="polite" className="mt-3 space-y-3">
        {rows['permission-reset-after-update'] && <p>{t.reset}</p>}
        {missing.length > 0 && <p data-permissions-missing>{words('Not allowed yet:')} {missing.join(', ')}</p>}
        {view.failed.length > 0 && <p role="alert">{t.failed}</p>}
        {view.items.some(key => rows[key] !== 'granted') && <div>
          <p>{t.guide}</p>
          <button type="button" className="mt-2 h-8 rounded-lg border border-input bg-card px-3 text-[13px] font-medium hover:bg-muted" onClick={() => request(enabled ? 'retry' : 'enable')}>{words('Guide me through permissions')}</button>
        </div>}
        <p className="text-xs text-muted-foreground">{t.privacy}</p>
      </div>}
    </section>
  );
}

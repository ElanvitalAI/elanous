'use client';

import type { ReactNode } from 'react';
import type { ShellActivitySnapshot } from '@/components/shell/activity-snapshot';
import { useWords } from '@/lib/screen-words';

/** The sole always-visible top row on the standalone phone chat. */
export function MobileChatStatus({ activity, decisions, menu, minimal = false }: {
  activity: ShellActivitySnapshot;
  decisions: number | null;
  menu: ReactNode;
  minimal?: boolean;
}) {
  const t = useWords();
  const running = activity.kind === 'active'
    ? activity.run.progressLine || activity.run.runId
    : activity.kind === 'quiet' ? t('none') : activity.kind === 'loading' ? t('checking') : t('not known');
  if (minimal) return (
    // WEB-CHAT-MINIMAL-SURFACE (대표 11-17): the «자세히» fold was removed; the phone chat's top row is its menu alone.
    <div data-elanous-mobile-chat-status="" className="flex min-h-10 items-center justify-end border-b border-border bg-background px-3 text-xs">
      {menu}
    </div>
  );
  return (
    <div data-elanous-mobile-chat-status="" role="status" className="flex h-10 min-h-10 min-w-0 items-center gap-3 border-b border-border bg-background px-3 text-xs">
      <span className="min-w-0 flex-1 truncate" title={running}>{t('Running now')} · {running}</span>
      <span className="shrink-0">{t('Waiting for you')} · {decisions ?? '—'}</span>
      {menu}
    </div>
  );
}

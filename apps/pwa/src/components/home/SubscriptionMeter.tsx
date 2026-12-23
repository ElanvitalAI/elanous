'use client';

// DESKTOP-HOME-FIRST-SCREEN — the subscription meter at the bottom of the desktop sidebar: share left per subscription
// window, as GET /v1/usage reports it (the daemon caches 30 s). A provider that reports no window is not shown; when
// nothing reports, the meter says so instead of showing 100%.
import { useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useWords } from '@/lib/screen-words';
import { DESKTOP_MENU_TREE } from '@/lib/desktop-menu-tree';
import { STATUS_COLOR, subscriptionRows, type UsageRow } from '@/lib/desktop-home';

export function SubscriptionMeter() {
  const { client } = useDaemon();
  const t = useWords();
  const [rows, setRows] = useState<{ name: string; percent: number }[] | null>(null);
  useEffect(() => {
    let alive = true;
    void client.fetchJson<{ ok?: boolean; rows?: UsageRow[] }>('/v1/usage')
      .then((body) => { if (alive) setRows(body.ok === false ? [] : subscriptionRows(body.rows ?? [])); })
      .catch(() => { if (alive) setRows([]); });
    return () => { alive = false; };
  }, [client]);
  if (rows === null) return null;
  return (
    <div data-elanous-subscription-meter className="shrink-0 space-y-1.5 border-t border-border px-3 py-2 text-[11px] text-muted-foreground">
      {rows.length === 0 ? <p>{t('No subscription usage reported')}</p> : rows.map((row) => (
        <div key={row.name} className="flex items-center gap-2">
          <span className="w-20 truncate">{row.name}</span>
          <span className="h-1 flex-1 overflow-hidden rounded bg-muted">
            <span className="block h-full rounded" style={{
              width: `${row.percent}%`,
              background: row.percent < DESKTOP_MENU_TREE.home.lowSubscriptionPercent ? STATUS_COLOR.need : STATUS_COLOR.ok,
            }} />
          </span>
          <span className="w-8 text-right tabular-nums">{row.percent}%</span>
        </div>
      ))}
    </div>
  );
}

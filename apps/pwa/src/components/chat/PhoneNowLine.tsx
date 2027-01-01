'use client';

import { useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { surfaceForwards } from '@/lib/daemon-config';
import { openNotice, setNotices, type Notice } from '@/lib/notices';
import { useWords } from '@/lib/screen-words';

type Glance = { waits?: number; runs?: number };
const REFRESH_MS = 20_000; // not-policy: phone glance refresh interval in milliseconds

export function PhoneNowLine() {
  const { client, config } = useDaemon();
  const t = useWords();
  const [glance, setGlance] = useState<Glance | null>(null);
  const [last, setLast] = useState<Date | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  useEffect(() => {
    if (typeof window.setInterval !== 'function' || !surfaceForwards('/v1/glance')) return;
    let alive = true, generation = 0;
    const read = () => {
      if (document.visibilityState !== 'visible') return;
      const current = ++generation;
      void client.fetchJson<Glance>('/v1/glance').then((body) => {
        if (!alive || current !== generation || document.visibilityState !== 'visible') return;
        if (typeof body.waits !== 'number' || !Number.isFinite(body.waits) || body.waits < 0 || (body.runs !== undefined && (typeof body.runs !== 'number' || !Number.isFinite(body.runs) || body.runs < 0))) throw new Error('Unavailable glance');
        setGlance(body); setLast(new Date()); setUnreachable(false);
      }).catch(() => { if (alive && current === generation && document.visibilityState === 'visible') setUnreachable(true); });
    };
    const visibility = () => { if (document.visibilityState === 'visible') read(); else generation++; };
    read();
    // wait-reason: update a visible phone even when no change event arrives.
    const timer = window.setInterval(read, REFRESH_MS);
    document.addEventListener('visibilitychange', visibility);
    return () => { alive = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', visibility); };
  }, [client]);
  if (!unreachable && !glance?.waits && !glance?.runs) return null;
  const first = async () => {
    const server = { baseUrl: config.baseUrl, token: config.token };
    try {
      const list = await client.fetchJson<{ items: Notice[]; waiting: number }>('/v1/notices');
      const item = list.items.find((notice) => notice.waits && !notice.over);
      setNotices({ known: true, items: list.items, waiting: list.waiting });
      if (item && !item.answers) { openNotice(server, item); return; }
    } catch { /* Open the notice list even if the refresh failed. */ }
    setNotices({ open: true });
  };
  return <div data-el="phone.now" className="relative z-10 flex h-8 min-h-8 w-full items-center gap-1 border-b border-border bg-background px-3 text-xs text-muted-foreground">
    {unreachable ? <span role="status">{last ? t('Cannot reach the computer · last {time}', { time: new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false }).format(last) }) : t('Cannot reach the computer')}</span> : <>
      {!!glance?.waits && <button type="button" className="min-h-11 rounded px-1 hover:bg-muted" onClick={() => void first()}>{t('Decisions {n}', { n: String(glance.waits) })}</button>}
      {!!glance?.waits && !!glance.runs && <span aria-hidden="true">·</span>}
      {!!glance?.runs && <a className="inline-flex min-h-11 items-center rounded px-1 hover:bg-muted" href="/live-run">{t('Running {n}', { n: String(glance.runs) })}</a>}
    </>}
  </div>;
}

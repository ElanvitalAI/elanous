'use client';

import { useCallback, useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { PageSection } from '@/components/shell/PageFrame';
import { momentText, repeatText } from '../../../../../../src/domains/schedule-words';
import { useKorean, useWords } from '@/lib/screen-words';

interface Schedule { id: string; name: string; state: string; registryEnabled?: boolean; automation?: { title: string; rule: string; timeZone: string } | null; lastRun?: { at: string; status: string | null } | null }

/** Bot ownership comes from the persona; schedules themselves remain in the existing registry. */
export function BotAutomations({ ids }: { ids: readonly string[] }) {
  const { client } = useDaemon();
  const t = useWords();
  const korean = useKorean();
  const [rows, setRows] = useState<Schedule[] | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const read = useCallback(async () => {
    setError(false);
    try {
      const data = await client.fetchJson<{ schedules?: Schedule[] }>('/v1/schedules?includeOff=1');
      if (!Array.isArray(data.schedules)) throw new Error('invalid schedule list');
      setRows(data.schedules);
    } catch { setRows(null); setError(true); }
  }, [client]);
  useEffect(() => { void read(); }, [read]);
  async function change(id: string, action: 'enable' | 'disable') {
    if (busy) return;
    setBusy(true); setError(false);
    try {
      const result = await client.fetchJson<{ error?: string }>('/v1/schedules/action', { method: 'POST', body: JSON.stringify({ action, id }) });
      if (result.error) throw new Error(result.error);
      await read();
    } catch { setError(true); } finally { setBusy(false); }
  }
  const mine = rows?.filter(row => ids.includes(row.id)) ?? [];
  const missing = rows ? ids.filter(id => !rows.some(row => row.id === id)) : [];
  return <PageSection title={t('Automations')}>
    {error && <p role="alert" className="text-sm text-destructive">{t('Automations could not be read or changed.')} <button type="button" onClick={() => void read()}>{t('Try again')}</button></p>}
    {!rows && !error && <p role="status" className="text-sm text-muted-foreground">{t('Loading…')}</p>}
    {rows && !ids.length && <p className="text-sm text-muted-foreground">{t('This bot has no scheduled work.')}</p>}
    {missing.length > 0 && <p role="alert" className="text-sm text-destructive">{t('Some bot automations could not be found.')}</p>}
    {mine.length > 0 && <ul className="divide-y divide-border rounded-lg border border-border bg-card">{mine.map(row => {
      const on = row.registryEnabled ?? !['off', 'paused'].includes(row.state);
      const zone = row.automation?.timeZone;
      return <li key={row.id} className="flex items-center gap-3 px-4 py-3">
        <div className="min-w-0 flex-1 text-xs text-muted-foreground"><strong className="block truncate text-sm font-semibold text-foreground">{row.automation?.title ?? row.name}</strong>
          {row.automation && <p>{repeatText(row.automation.rule, korean) ?? row.automation.rule} · {zone}</p>}
          {row.lastRun && <p>{t('Last run')}: {momentText(row.lastRun.at, korean, zone)}{row.lastRun.status && row.lastRun.status !== 'ok' ? ` · ${t(row.lastRun.status === 'running' ? 'Running now' : 'The last run did not finish.')}` : ''}</p>}
          <p>{t(on ? 'On' : 'Stopped')}</p></div>
        <button type="button" disabled={busy} onClick={() => void change(row.id, on ? 'disable' : 'enable')}>{t(on ? 'Stop' : 'Start again')}</button>
      </li>;
    })}</ul>}
  </PageSection>;
}

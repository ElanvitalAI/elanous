'use client';

import { useCallback, useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useWords } from '@/lib/screen-words';

interface Schedule { id: string; name: string; state: string; registryEnabled?: boolean; automation?: { title: string; rule: string; timeZone: string } | null; lastRun?: { at: string; status: string | null } | null }

/** Bot ownership comes from the persona; schedules themselves remain in the existing registry. */
export function BotAutomations({ ids }: { ids: readonly string[] }) {
  const { client } = useDaemon();
  const t = useWords();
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
  return <section className="space-y-3"><h2>{t('Automations')}</h2>
    {error && <p role="alert">{t('Automations could not be read or changed.')} <button type="button" onClick={() => void read()}>{t('Try again')}</button></p>}
    {!rows && !error && <p role="status">{t('Loading…')}</p>}
    {rows && !ids.length && <p>{t('This bot has no scheduled work.')}</p>}
    {missing.length > 0 && <p role="alert">{t('Some bot automations could not be found.')}</p>}
    <ul>{mine.map(row => {
      const on = row.registryEnabled ?? !['off', 'paused'].includes(row.state);
      return <li key={row.id} className="rounded border p-3"><strong>{row.automation?.title ?? row.name}</strong>
        {row.automation && <p>{row.automation.rule} · {row.automation.timeZone}</p>}
        {row.lastRun && <p>{t('Last run')}: {row.lastRun.at} · {row.lastRun.status ?? ''}</p>}
        <p>{t(on ? 'On' : 'Stopped')}</p><button type="button" disabled={busy} onClick={() => void change(row.id, on ? 'disable' : 'enable')}>{t(on ? 'Stop' : 'Start again')}</button>
      </li>;
    })}</ul>
  </section>;
}

'use client';

import { useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import type { ScheduleProposal } from '../../../../../../src/domains/chat-schedule-types';

export function ScheduleCard({ initial }: { initial: ScheduleProposal }) {
  const { client } = useDaemon();
  const [proposal, setProposal] = useState(initial);
  const [scheduleId, setScheduleId] = useState<string | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [editing, setEditing] = useState(false);
  const [time, setTime] = useState(() => proposal.humanRule.match(/\d\d:\d\d/)?.[0] ?? '08:00');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeCount, setActiveCount] = useState<number | null>(null);
  const body = (p: ScheduleProposal) => ({ title: p.title, action: p.action, rule: p.rule, timezone: p.timezone });
  const confirm = async (): Promise<void> => {
    if (busy || scheduleId) return;
    setBusy(true); setError(null);
    try {
      const result = await client.fetchJson<{ id?: string; error?: string }>('/v1/schedules/confirm', { method: 'POST', body: JSON.stringify(body(proposal)) });
      if (result.error || !result.id) setError(result.error ?? 'Schedule id was not returned.');
      else {
        setScheduleId(result.id);
        try {
          const listed = await client.fetchJson<{ schedules: Array<{ enabled: boolean }> }>('/v1/schedules/action', { method: 'POST', body: JSON.stringify({ action: 'list' }) });
          setActiveCount(listed.schedules.filter(s => s.enabled).length);
        } catch { /* Confirmation already succeeded; the count is optional. */ }
      }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const saveTime = async (): Promise<void> => {
    setBusy(true); setError(null);
    const [hour, minute] = time.split(':').map(Number);
    const fields = proposal.rule.split(' ');
    fields[0] = String(minute); fields[1] = String(hour);
    try {
      const result = await client.fetchJson<{ proposal?: ScheduleProposal; error?: string }>('/v1/schedules/propose', { method: 'POST', body: JSON.stringify({ ...body(proposal), rule: fields.join(' ') }) });
      if (result.proposal) { setProposal(result.proposal); setEditing(false); }
      else setError(result.error ?? 'Could not preview the new time.');
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return <section data-elanous-schedule-card data-status={scheduleId ? 'scheduled' : cancelled ? 'cancelled' : 'proposed'} className="my-2 max-w-md rounded-lg border border-border bg-card p-3 text-sm text-card-foreground">
    <div className="font-semibold">Automation</div>
    <div className="mt-1">{proposal.title}</div>
    <div className="mt-1">When · {proposal.humanRule}</div>
    <div className="mt-1 text-muted-foreground">{proposal.actionSummary}</div>
    {!cancelled && <ol className="mt-2 list-inside list-decimal text-xs text-muted-foreground">{proposal.nextRuns.map(run => <li key={run}>{new Intl.DateTimeFormat('en-US', { timeZone: proposal.timezone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(run))}</li>)}</ol>}
    {scheduleId ? <p className="mt-2" role="status">Automation scheduled · <code>{scheduleId}</code></p> : cancelled ? <p role="status">Cancelled</p> : <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" disabled={busy} onClick={() => void confirm()}>Confirm</button>
      <button type="button" disabled={busy} onClick={() => setEditing(v => !v)}>Edit time</button>
      <button type="button" disabled={busy} onClick={() => setCancelled(true)}>Cancel</button>
    </div>}
    {editing && !cancelled && !scheduleId && <div className="mt-2 flex gap-2"><input type="time" aria-label="Schedule time" value={time} onChange={e => setTime(e.target.value)} /><button type="button" disabled={busy} onClick={() => void saveTime()}>Preview time</button></div>}
    {scheduleId && <a className="mt-2 inline-block" href="/automations">Automations{activeCount === null ? '' : ` · ${activeCount} active`}</a>}
    {error && <p className="mt-2 text-destructive" role="alert">{error}</p>}
  </section>;
}

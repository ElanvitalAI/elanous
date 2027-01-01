'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useKorean, useWords } from '@/lib/screen-words';
import { workflowText } from '../../../../../../src/ui/workflow-brand';
import { momentText, repeatText, zoneText } from '../../../../../../src/domains/schedule-words';
import type { ScheduleProposal } from '../../../../../../src/domains/chat-schedule-types';

type Listed = { id: string; enabled: boolean; command_full?: string; card?: string; cron?: string | null };
const LIST = { method: 'POST', body: JSON.stringify({ action: 'list' }) };

/** A time changed on the card gives the proposal another id. The card keeps the changed one, so a reopened chat shows it at once;
 *  the list (its `card`) has the truth for every device. */
const changedKey = (initial: ScheduleProposal) => `elanous.schedule-card.${initial.id}`;
function lastChanged(initial: ScheduleProposal): ScheduleProposal {
  try { return JSON.parse(localStorage.getItem(changedKey(initial)) ?? 'null') as ScheduleProposal | null ?? initial; } catch { return initial; }
}

/** `onChanged`: it was set, changed or stopped here (a room shows how many are on). */
export function ScheduleCard({ initial, onChanged }: { initial: ScheduleProposal; onChanged?: () => void }) {
  const { client } = useDaemon();
  const korean = useKorean();
  const words = useWords();
  const [proposal, setProposal] = useState(() => lastChanged(initial));
  const [scheduleId, setScheduleId] = useState<string | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [editing, setEditing] = useState(false);
  const [time, setTime] = useState(() => proposal.humanRule.match(/\d\d:\d\d/)?.[0] ?? '08:00');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeCount, setActiveCount] = useState<number | null>(null);
  const body = (p: ScheduleProposal) => ({ title: p.title, action: p.action, rule: p.rule, timezone: p.timezone, conversation: p.conversation });
  const said = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause)) || words('no answer from Elanous');
  const readList = async (): Promise<Listed[]> => {
    const listed = await client.fetchJson<{ schedules?: Listed[] }>('/v1/schedules/action', LIST);
    const rows = listed.schedules ?? [];
    setActiveCount(rows.filter(row => row.enabled && row.command_full?.includes('chat-schedule-')).length);
    return rows;
  };
  // A reopened chat draws this card again: what was set is read back from the automation list, so Stop is still here.
  useEffect(() => {
    let gone = false;
    void readList().then(async rows => {
      const mine = rows.find(row => row.card === initial.id) ?? rows.find(row => row.command_full?.includes(`chat-schedule-${proposal.id}`));
      if (gone || !mine) return;
      setScheduleId(mine.id); setStopped(!mine.enabled);
      // Its time was changed on another device.
      if (mine.cron && mine.cron !== proposal.rule) {
        const now = await client.fetchJson<{ proposal?: ScheduleProposal }>('/v1/schedules/propose', { method: 'POST', body: JSON.stringify({ ...body(proposal), rule: mine.cron }) });
        if (gone) return;
        if (now.proposal) { setProposal(now.proposal); setTime(now.proposal.humanRule.match(/\d\d:\d\d/)?.[0] ?? time); }
      }
    }).catch(() => { /* The card still works as a new proposal; Set gives back the same automation. */ });
    return () => { gone = true; };
    // Only when the card is drawn; after that its own buttons keep it right.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);
  /** Set, Start again, or a new time for one that is set (`replaces`). It counts as set only when the service gave its id back. */
  const register = async (p: ScheduleProposal, replaces?: string): Promise<void> => {
    const result = await client.fetchJson<{ id?: string; error?: string }>('/v1/schedules/confirm', { method: 'POST', body: JSON.stringify({ ...body(p), card: initial.id, ...(replaces ? { replaces } : {}) }) });
    if (result.error || !result.id) { setError(words('It could not be set: {why}', { why: words(result.error || 'no answer from Elanous') })); return; }
    setProposal(p); setScheduleId(result.id); setStopped(false); setEditing(false); onChanged?.();
    try { localStorage.setItem(changedKey(initial), JSON.stringify(p)); } catch { /* no storage: the card works, but a reopened chat shows the first time */ }
    try { await readList(); } catch { /* It is set; the count is optional. */ }
  };
  const confirm = async (): Promise<void> => {
    if (busy || (scheduleId && !stopped)) return;
    setBusy(true); setError(null);
    try { await register(proposal); }
    catch (e) { setError(words('It could not be set: {why}', { why: said(e) })); }
    finally { setBusy(false); }
  };
  const stop = async (): Promise<void> => {
    if (busy || !scheduleId || stopped) return;
    setBusy(true); setError(null);
    try {
      const result = await client.fetchJson<{ error?: string; disabled?: string }>('/v1/schedules/action', { method: 'POST', body: JSON.stringify({ action: 'disable', id: scheduleId }) });
      if (result.error || !result.disabled) setError(words('It could not be changed: {why}', { why: words(result.error || 'no answer from Elanous') }));
      else { setStopped(true); setEditing(false); onChanged?.(); await readList().catch(() => setActiveCount(null)); }
    } catch (e) { setError(words('It could not be changed: {why}', { why: said(e) })); }
    finally { setBusy(false); }
  };
  const saveTime = async (): Promise<void> => {
    setBusy(true); setError(null);
    const [hour, minute] = time.split(':').map(Number);
    const fields = proposal.rule.split(' ');
    fields[0] = String(minute); fields[1] = String(hour);
    try {
      const result = await client.fetchJson<{ proposal?: ScheduleProposal; error?: string }>('/v1/schedules/propose', { method: 'POST', body: JSON.stringify({ ...body(proposal), rule: fields.join(' ') }) });
      if (!result.proposal) setError(words('The time could not be changed. Try a time from 06:00 to 22:59.'));
      else if (scheduleId && result.proposal.id !== proposal.id) await register(result.proposal, scheduleId);
      else { setProposal(result.proposal); setEditing(false); }
    } catch (e) { setError(words('It could not be changed: {why}', { why: said(e) })); }
    finally { setBusy(false); }
  };
  const button = 'rounded-md border border-border px-3 py-1 text-sm hover:bg-accent disabled:opacity-50';
  return <section data-elanous-schedule-card data-status={stopped ? 'stopped' : scheduleId ? 'scheduled' : cancelled ? 'cancelled' : 'proposed'} className="my-2 max-w-md rounded-lg border border-border bg-card p-3 text-sm text-card-foreground">
    <div className="text-xs text-muted-foreground">{words('Automation')}</div>
    <div className="mt-1 font-semibold">{proposal.title}</div>
    <div className="mt-1">{words('When: {when}', { when: repeatText(proposal.rule, korean) ?? proposal.humanRule })}</div>
    <div className="mt-1 whitespace-pre-wrap text-muted-foreground">{proposal.actionSummary}</div>
    {!cancelled && !stopped && <ol className="mt-2 list-inside list-decimal text-xs text-muted-foreground">{proposal.nextRuns.map(run => <li key={run}>{momentText(run, korean, proposal.timezone)}</li>)}</ol>}
    {!cancelled && <p className="mt-1 text-xs text-muted-foreground">{words('Time zone: {zone}', { zone: zoneText(proposal.timezone, korean) })}</p>}
    {(scheduleId || cancelled) && <p className="mt-2" role="status">{words(cancelled && !scheduleId ? 'Cancelled' : stopped ? 'Automation stopped' : 'Automation scheduled')}</p>}
    {(scheduleId || !cancelled) && <div className="mt-2 flex flex-wrap gap-2">
      {!scheduleId && <button type="button" className={button} disabled={busy} onClick={() => void confirm()}>{words('Set')}</button>}
      {scheduleId && stopped && <button type="button" className={button} disabled={busy} onClick={() => void confirm()}>{words('Start again')}</button>}
      {!stopped && <button type="button" className={button} disabled={busy} onClick={() => setEditing(v => !v)}>{words('Edit time')}</button>}
      {scheduleId && !stopped && <button type="button" className={button} disabled={busy} onClick={() => void stop()}>{words('Stop')}</button>}
      {!scheduleId && <button type="button" className={button} disabled={busy} onClick={() => setCancelled(true)}>{words('Cancel')}</button>}
    </div>}
    {editing && !stopped && (scheduleId || !cancelled) && <div className="mt-2 flex gap-2"><input type="time" aria-label={words('Schedule time')} value={time} onChange={e => setTime(e.target.value)} className="rounded-md border border-border bg-background px-2 py-1" /><button type="button" className={button} disabled={busy} onClick={() => void saveTime()}>{words(scheduleId ? 'Save this time' : 'Preview time')}</button></div>}
    {!cancelled && proposal.action.kind === 'prompt' && <p className="mt-2 text-xs text-muted-foreground" data-elanous-schedule-away-hint>{workflowText('workflow.scheduleCard.awayHint', korean ? 'ko' : 'en')}</p>}
    {!cancelled && !scheduleId && <p className="mt-2 text-xs text-muted-foreground" data-elanous-schedule-stop-hint>{workflowText('workflow.scheduleCard.stopHint', korean ? 'ko' : 'en')}</p>}
    {scheduleId && <Link className="mt-2 inline-block underline" href="/automations">{activeCount === null ? words('See all automations') : words('See all automations ({count} on)', { count: activeCount })}</Link>}
    {error && <p className="mt-2 text-destructive" role="alert">{error}</p>}
  </section>;
}

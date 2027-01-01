'use client';

// Automations (user term · 대표 12-07 21:3x · internal = nexus triggers) — the desktop rail's ⏰ item (DESKTOP-RAIL-EMOJI-MENU)
// and the chat ScheduleCard's link land here. The person's own Automations first, with their title, a readable time, Stop and Delete;
// every other schedule the daemon lists stays folded below (GET /v1/schedules).
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { buttonVariants } from '@/components/ui/button';
import { EventRules } from '@/components/automations/EventRules';
import { PageFrame, PageSection } from '@/components/shell/PageFrame';
import { ProblemLine } from '@/components/shell/ProblemLine';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useKorean, useWords } from '@/lib/screen-words';
import { momentText, repeatText, zoneText } from '../../../../../src/domains/schedule-words';

interface Schedule {
  id: string; name: string; state: string; next: string[]; registryEnabled?: boolean;
  automation?: { id: string; title: string; rule: string; timeZone: string; old?: boolean; conversationGone?: boolean } | null;
  lastRun?: { at: string; status: string | null } | null;
}

export default function AutomationsPage() {
  const { client } = useDaemon();
  const korean = useKorean();
  const words = useWords();
  const [rows, setRows] = useState<Schedule[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const read = useCallback(() => client.fetchJson<{ schedules?: Schedule[] }>('/v1/schedules?includeOff=1'), [client]);
  useEffect(() => {
    let live = true;
    read()
      .then((body) => { if (live) setRows(body.schedules ?? []); })
      .catch((cause: unknown) => { if (live) setError(cause instanceof Error ? cause.message : String(cause)); });
    return () => { live = false; };
  }, [read]);
  const act = async (id: string, action: 'enable' | 'disable' | 'delete' | 'move'): Promise<void> => {
    if (busy) return;
    setBusy(true); setProblem(null);
    try {
      const done = await client.fetchJson<{ error?: string }>('/v1/schedules/action', { method: 'POST', body: JSON.stringify({ action, id, ...(action === 'delete' ? { confirm: true } : {}) }) });
      if (done.error) setProblem(done.error);
      setDeleting(null);
      setRows((await read()).schedules ?? []);
    } catch (cause) { setProblem(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  const mine = (rows ?? []).filter((row) => row.automation);
  const others = (rows ?? []).filter((row) => !row.automation && row.state !== 'off');
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  /** `running` for longer than a run may take (30 minutes) = the service ended in the middle. */
  const lastText = (row: Schedule, timeZone: string): string => {
    if (!row.lastRun) return row.automation?.old ? '' : words('It has not run yet.');
    if (row.lastRun.status === 'running' && Date.now() - Date.parse(row.lastRun.at) < 31 * 60_000) return words('Running now');
    const at = words('Last run: {when}', { when: momentText(row.lastRun.at, korean, timeZone) });
    return row.lastRun.status === 'ok' || row.lastRun.status === null ? at : `${at}. ${words('The last run did not finish.')}`;
  };
  /** Every state is said; one this page does not know is shown as the service wrote it, never as a missed run. */
  const stateText = (state: string): string =>
    state === 'live' || state === 'on' ? words('On') : state === 'firing' ? words('Running now') : state === 'off' || state === 'paused' ? words('Stopped')
      : state === 'stale' ? words('It did not run when it should') : state;
  return (
    <div data-el="automations.page">
    <PageFrame title={words('Automations')}>
      <EventRules />
      <PageSection title={words('At a set time')}>
      {error && <ProblemLine said="Automations could not be loaded. Open this screen again in a moment." raw={error} data-el="automations.error" />}
      {problem && <ProblemLine said="It could not be changed." raw={problem} data-el="automations.problem" />}
      {!error && rows === null && <p className="text-sm text-muted-foreground">{words('Loading…')}</p>}
      {rows && mine.length === 0 && <div className="space-y-3" data-el="automations.empty">
        <p className="text-sm text-muted-foreground">{words('No automations yet. Ask in the chat, for example: «Every Monday at 9, summarize my open tasks.»')}</p>
        <Link href="/chat" prefetch={false} className={buttonVariants({ variant: 'outline' })}>{words('Ask in the chat')}</Link>
      </div>}
      {mine.length > 0 && (
        <div className="space-y-2">
          <ul className="divide-y divide-border rounded-lg border border-border bg-card" data-el="automations.list">
            {mine.map((row) => {
              const { title, rule, timeZone, old, conversationGone } = row.automation!;
              const on = row.state !== 'off';
              return (
                <li key={row.id} className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm" data-el={`automations.row.${row.id}`} data-on={on}>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{title}</div>
                    <div className="text-xs text-muted-foreground">{repeatText(rule, korean) ?? words('When: {when}', { when: on && row.next[0] ? momentText(row.next[0], korean, timeZone) : '' })}</div>
                    {timeZone !== here && <div className="text-xs text-muted-foreground">{words('Time zone: {zone}', { zone: zoneText(timeZone, korean) })}</div>}
                    <div className="text-xs text-muted-foreground">{on ? (row.next[0] ? words('Next: {when}', { when: momentText(row.next[0], korean, timeZone) }) : '') : words(conversationGone ? 'Stopped: its conversation was deleted.' : 'Stopped')}</div>
                    <div className="text-xs text-muted-foreground">{lastText(row, timeZone)}</div>
                    {old && <div className="text-xs text-muted-foreground">{words('Set the old way: its answers do not come to a chat.')}</div>}
                  </div>
                  {deleting === row.id ? (
                    <>
                      <span className="text-xs">{words('Delete for good?')}</span>
                      <button type="button" disabled={busy} onClick={() => void act(row.id, 'delete')}>{words('Delete')}</button>
                      <button type="button" disabled={busy} onClick={() => setDeleting(null)}>{words('Keep')}</button>
                    </>
                  ) : (
                    <>
                      {old && <button type="button" disabled={busy} onClick={() => void act(row.id, 'move')}>{words('Move to the new way')}</button>}
                      <button type="button" disabled={busy} onClick={() => void act(row.id, on ? 'disable' : 'enable')}>{words(on ? 'Stop' : conversationGone ? 'Start again in a new chat' : 'Start again')}</button>
                      <button type="button" disabled={busy} onClick={() => setDeleting(row.id)}>{words('Delete')}</button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-muted-foreground">{words('They run while this computer is on, also with the window closed. One missed while it was off runs once, when it is on again.')}</p>
        </div>
      )}
      {others.length > 0 && (
        <details className="text-sm" data-el="automations.others">
          <summary className="cursor-pointer text-xs text-muted-foreground">{words('Other schedules on this computer ({count})', { count: others.length })}</summary>
          <ul className="mt-2 divide-y divide-border rounded-lg border border-border bg-card">
            {others.map((row) => (
              <li key={row.id} className="flex items-center gap-3 px-4 py-2 text-xs" data-el={`automations.row.${row.id}`}>
                <span className="min-w-0 flex-1 truncate">{row.name}</span>
                <span className="shrink-0 text-muted-foreground">{stateText(row.state)}</span>
                {row.next[0] && <span className="shrink-0 text-muted-foreground">{words('Next: {when}', { when: momentText(row.next[0], korean) })}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
      </PageSection>
    </PageFrame>
    </div>
  );
}

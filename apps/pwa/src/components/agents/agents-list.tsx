'use client';

// DESKTOP-AGENTS-ROUTE · the Agents screen. Asks once on open and on «Refresh» or after a stop — no poller.
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { PageSection } from '@/components/shell/PageFrame';
import { PlainError } from '@/components/shell/PlainError';
import { Button, buttonVariants } from '@/components/ui/button';
import { useWords, type Words } from '@/lib/screen-words';
import { CapsuleDetailPanel } from './capsule-detail';
import { ElanCards } from './elan-cards';
import { MyBots } from './my-bots';
import { fingerNeeded } from '@/lib/finger-needed';
import { answerAgent, fetchAgents, stopAgent } from './agents-api';
import { STOP_FAILED, STOP_SENT, agentsViewItems, answerNotice, type AgentsRowItem, type AgentsViewItems } from './agents-list-view-items';
import { openAppPage } from '@/lib/app-page';

/** No terminal of Elanous is open yet: nothing went wrong, there is just nothing to show. */
const nothingOpen = (message: string): boolean => /els-unavailable|no els server is running|els serve/iu.test(message);

/** The model writes its counts as one line («live 3 · ✋1 · stale 2»); a person reads them as words. */
const COUNT_WORDS: readonly (readonly [RegExp, string])[] = [
  [/^live (\d+)$/u, '{count} open'], [/^✋(\d+)$/u, '{count} waiting for your answer'], [/^✉(\d+)$/u, '{count} unread'],
  [/^stale (\d+)$/u, '{count} seen earlier'], [/^down (\d+)$/u, '{count} computers not answering'],
];
function countsInWords(summary: string, t: Words): string {
  return summary.split(' · ').map((part) => {
    for (const [shape, words] of COUNT_WORDS) { const found = shape.exec(part); if (found) return t(words, { count: found[1]! }); }
    return part;
  }).join(' · ');
}

export interface AgentsListProps {
  readonly onSpectate?: (spectatorPaneId: string, workerId: string) => void;
}

export function AgentsList({ onSpectate }: AgentsListProps = {}): React.ReactElement {
  const t = useWords();
  const { client, config } = useDaemon();
  const [items, setItems] = useState<AgentsViewItems | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [capsule, setCapsule] = useState<{ workerId: string; spectatorPaneId: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [elanRefresh, setElanRefresh] = useState(0);
  const loadSeqRef = useRef(0);
  const inFlightRef = useRef(false);

  const load = useCallback(async (force = false): Promise<void> => {
    if (!force && inFlightRef.current) return;
    const seq = ++loadSeqRef.current;
    inFlightRef.current = true;
    try {
      const next = agentsViewItems(await fetchAgents(client));
      if (seq === loadSeqRef.current) { setItems(next); setError(null); }
    } catch (cause) {
      if (seq === loadSeqRef.current) {
        const message = cause instanceof Error ? cause.message : String(cause);
        if (nothingOpen(message)) { setItems({ hosts: [], rows: [], summary: '' }); setError(null); } else setError(message);
      }
    } finally {
      if (seq === loadSeqRef.current) inFlightRef.current = false;
    }
  }, [client]);

  useEffect(() => { void load(true); }, [load, config.baseUrl, config.token]);

  // Live refresh: 1s while any subagent is running, 5s when idle so newly spawned subagents appear automatically.
  const hasRunningSubagents = Boolean(items?.rows.some((r) => r.subagents?.some((s) => s.color === 'green')));
  useEffect(() => {
    const timer = setInterval(() => { void load(); }, hasRunningSubagents ? 1_000 : 5_000);
    return () => clearInterval(timer);
  }, [hasRunningSubagents, load]);

  const spectate = useCallback((spectatorPaneId: string, workerId: string): void => {
    if (onSpectate) { onSpectate(spectatorPaneId, workerId); return; }
    if (typeof window !== 'undefined') openAppPage(`/nexus?tab=${encodeURIComponent(spectatorPaneId)}`);
  }, [onSpectate]);

  const stop = useCallback(async (row: AgentsRowItem): Promise<void> => {
    if (!row.stop || busy) return;
    if (!window.confirm(t('Stop {name}?', { name: row.label }))) return;
    setBusy(true); setNotice(null); setFailed(null);
    try {
      const outcome = await stopAgent(client, row.stop);
      setNotice(outcome.message ?? (outcome.ok ? STOP_SENT : STOP_FAILED));
    } catch (cause) { setFailed(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); await load(true); }
  }, [busy, client, load, t]);

  const answer = useCallback(async (row: AgentsRowItem, decision: 'approve' | 'reject'): Promise<void> => {
    if (!row.answer || busy) return;
    setBusy(true); setNotice(null); setFailed(null);
    try {
      const outcome = await answerAgent(client, { pane: row.answer.pane, approvalId: row.answer.approvalId, decision });
      setNotice(answerNotice(outcome, decision));
    } catch (cause) { if (!fingerNeeded(cause)) setFailed(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); await load(true); }
  }, [busy, client, load, t]);

  return (
    <div className="space-y-6">
      <MyBots refresh={elanRefresh} />
      <PageSection title={t('Open on your computers')} actions={(
        <Button type="button" variant="outline" onClick={() => { void load(true); setElanRefresh((value) => value + 1); }}>{t('Refresh')}</Button>
      )}>
        {items?.summary ? <p className="text-xs text-muted-foreground" data-testid="agents-summary">{countsInWords(items.summary, t)}</p> : null}
        {error ? <PlainError raw={error}>{t('Could not read the open agents. Check that Elanous is running, then press Refresh.')}</PlainError> : null}
        {failed ? <PlainError raw={failed}>{t('That did not work. Press Refresh and try again.')}</PlainError> : null}
        {notice ? <p className="text-sm text-muted-foreground" role="status">{t(notice)}</p> : null}
        {items && items.hosts.length > 0 ? (
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs" aria-label={t('Computers')}>
            {items.hosts.map((host) => (
              <li key={host.key} className={host.down ? 'text-muted-foreground' : undefined}>{host.label}</li>
            ))}
          </ul>
        ) : null}
        {items && items.rows.length === 0 && !error ? (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground" data-testid="agents-empty">
            <p>{t('No agent is open on this computer now. Open Terminal to start one.')}</p>
            <Link href="/term" className={buttonVariants({ variant: 'outline' })}>{t('Open Terminal')}</Link>
          </div>
        ) : null}
        {items && items.rows.length > 0 ? (
      <ul className="flex flex-col divide-y divide-border rounded-lg border border-border bg-card" aria-label={t('Agents')}>
        {items.rows.map((row) => (
          <li key={row.key} className={`flex flex-col px-3 py-2 text-sm${row.muted ? ' opacity-50' : ''}`}>
            <div className="flex items-center gap-3">
              <span className="w-14 shrink-0">{row.marks}</span>
              <span className="min-w-0 flex-1 truncate">{row.label}</span>
              {row.wipCount !== undefined && row.wipCount > 0 ? (
                <span className="shrink-0 rounded-full bg-sky-500/15 px-2 py-0.5 text-xs font-medium text-sky-700 dark:text-sky-300" data-testid="agent-wip" data-wip={row.wipCount}>
                  WIP {row.wipCount}
                </span>
              ) : null}
              {row.subagentBadge ? (
                <span className="shrink-0 rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300" data-testid="subagent-badge">
                  {row.subagentBadge}
                </span>
              ) : null}
              <span className="shrink-0 text-muted-foreground">{row.host}</span>
              {row.answer ? (
                <span className="flex shrink-0 items-center gap-1" title={row.answer.title}>
                  <Button type="button" variant="outline" disabled={busy} onClick={() => void answer(row, 'approve')}>{t('Approve')}</Button>
                  <Button type="button" variant="outline" disabled={busy} onClick={() => void answer(row, 'reject')}>{t('Reject')}</Button>
                </span>
              ) : null}
              {row.answerNote ? (
                <span className="flex shrink-0 items-center gap-1" title={t(row.answerNote)}>
                  <Button type="button" variant="outline" disabled>{t('Approve')}</Button>
                  <Button type="button" variant="outline" disabled>{t('Reject')}</Button>
                  <span className="text-xs text-muted-foreground">{t(row.answerNote)}</span>
                </span>
              ) : null}
              {row.stop ? (
                <Button type="button" variant="outline" disabled={busy} onClick={() => void stop(row)}>{t('Stop')}</Button>
              ) : null}
            </div>
            {row.subagents && row.subagents.length > 0 ? (
              <ul className="mt-1 flex flex-col gap-1 pl-8" aria-label={t('Helpers')}>
                {row.subagents.map((sub) => (
                  <li key={sub.workerId}>
                    <button
                      type="button"
                      data-state={sub.state}
                      data-collapsed={sub.collapsed ? 'true' : 'false'}
                      title={sub.failureReason ? `${sub.state}: ${sub.failureReason}` : sub.state}
                      className={`max-w-full text-left text-xs hover:underline ${sub.collapsed ? 'block truncate ' : ''}${
                        sub.color === 'red'
                          ? 'text-destructive'
                          : sub.color === 'green'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : sub.color === 'yellow'
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-muted-foreground'
                      }`}
                      onClick={() => setCapsule(sub)}
                    >
                      ↳ {sub.line}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
        ) : null}
      </PageSection>
      {capsule && <CapsuleDetailPanel key={capsule.workerId} workerId={capsule.workerId}
        onClose={() => setCapsule(null)} onWatch={() => spectate(capsule.spectatorPaneId, capsule.workerId)} />}
      <ElanCards refresh={elanRefresh} />
    </div>
  );
}

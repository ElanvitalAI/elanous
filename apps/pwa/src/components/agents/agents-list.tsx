'use client';

// DESKTOP-AGENTS-ROUTE · the Agents screen. Asks once on open and on «Refresh» or after a stop — no poller.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { CapsuleDetailPanel } from './capsule-detail';
import { ElanCards } from './elan-cards';
import { answerAgent, fetchAgents, stopAgent } from './agents-api';
import { STOP_FAILED, STOP_SENT, agentsViewItems, answerNotice, type AgentsRowItem, type AgentsViewItems } from './agents-list-view-items';

export interface AgentsListProps {
  readonly onSpectate?: (spectatorPaneId: string, workerId: string) => void;
}

export function AgentsList({ onSpectate }: AgentsListProps = {}): React.ReactElement {
  const { client, config } = useDaemon();
  const [items, setItems] = useState<AgentsViewItems | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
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
      if (seq === loadSeqRef.current) setError(cause instanceof Error ? cause.message : String(cause));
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
    if (typeof window !== 'undefined') window.location.assign(`/nexus?tab=${encodeURIComponent(spectatorPaneId)}`);
  }, [onSpectate]);

  const stop = useCallback(async (row: AgentsRowItem): Promise<void> => {
    if (!row.stop || busy) return;
    if (!window.confirm(`Stop ${row.label}?`)) return;
    setBusy(true);
    try {
      const outcome = await stopAgent(client, row.stop);
      setNotice(outcome.message ?? (outcome.ok ? STOP_SENT : STOP_FAILED));
    } catch (cause) { setNotice(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); await load(true); }
  }, [busy, client, load]);

  const answer = useCallback(async (row: AgentsRowItem, decision: 'approve' | 'reject'): Promise<void> => {
    if (!row.answer || busy) return;
    setBusy(true);
    try {
      const outcome = await answerAgent(client, { pane: row.answer.pane, approvalId: row.answer.approvalId, decision });
      setNotice(answerNotice(outcome, decision));
    } catch (cause) { setNotice(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); await load(true); }
  }, [busy, client, load]);

  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-center gap-3">
        <h1 className="text-lg font-semibold">Agents</h1>
        <span className="text-sm text-muted-foreground" data-testid="agents-summary">{items?.summary ?? ''}</span>
        <button type="button" className="ml-auto rounded border px-2 py-1 text-sm" onClick={() => { void load(true); setElanRefresh((value) => value + 1); }}>Refresh</button>
      </div>
      {error ? <p className="text-sm text-red-600" role="alert">{error}</p> : null}
      {notice ? <p className="text-sm text-muted-foreground" role="status">{notice}</p> : null}
      <ul className="flex flex-wrap gap-2 text-sm" aria-label="hosts">
        {(items?.hosts ?? []).map((host) => (
          <li key={host.key} className={host.down ? 'rounded border px-2 py-0.5 text-muted-foreground' : 'rounded border px-2 py-0.5'}>{host.label}</li>
        ))}
      </ul>
      <ul className="flex flex-col divide-y rounded border" aria-label="agents">
        {(items?.rows ?? []).map((row) => (
          <li key={row.key} className={`flex flex-col px-3 py-2 text-sm${row.muted ? ' opacity-50' : ''}`}>
            <div className="flex items-center gap-3">
              <span className="w-14 shrink-0">{row.marks}</span>
              <span className="min-w-0 flex-1 truncate">{row.label}</span>
              {row.wipCount !== undefined && row.wipCount > 0 ? (
                <span className="shrink-0 rounded bg-sky-500/15 px-1.5 py-0.5 text-xs font-medium text-sky-700" data-testid="agent-wip" data-wip={row.wipCount}>
                  WIP {row.wipCount}
                </span>
              ) : null}
              {row.subagentBadge ? (
                <span className="shrink-0 rounded bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700" data-testid="subagent-badge">
                  {row.subagentBadge}
                </span>
              ) : null}
              <span className="shrink-0 text-muted-foreground">{row.host}</span>
              {row.answer ? (
                <span className="flex shrink-0 items-center gap-1" title={row.answer.title}>
                  <button type="button" className="rounded border px-2 py-0.5" disabled={busy} onClick={() => void answer(row, 'approve')}>Approve</button>
                  <button type="button" className="rounded border px-2 py-0.5" disabled={busy} onClick={() => void answer(row, 'reject')}>Reject</button>
                </span>
              ) : null}
              {row.answerNote ? (
                <span className="flex shrink-0 items-center gap-1" title={row.answerNote}>
                  <button type="button" className="rounded border px-2 py-0.5" disabled>Approve</button>
                  <button type="button" className="rounded border px-2 py-0.5" disabled>Reject</button>
                  <span className="text-xs text-muted-foreground">{row.answerNote}</span>
                </span>
              ) : null}
              {row.stop ? (
                <button type="button" className="shrink-0 rounded border px-2 py-0.5" disabled={busy} onClick={() => void stop(row)}>Stop</button>
              ) : null}
            </div>
            {row.subagents && row.subagents.length > 0 ? (
              <ul className="mt-1 flex flex-col gap-1 pl-8" aria-label="subagents">
                {row.subagents.map((sub) => (
                  <li key={sub.workerId}>
                    <button
                      type="button"
                      data-state={sub.state}
                      data-collapsed={sub.collapsed ? 'true' : 'false'}
                      title={sub.failureReason ? `${sub.state}: ${sub.failureReason}` : sub.state}
                      className={`max-w-full text-left text-xs hover:underline ${sub.collapsed ? 'block truncate ' : ''}${
                        sub.color === 'red'
                          ? 'text-red-600'
                          : sub.color === 'green'
                            ? 'text-emerald-600'
                            : sub.color === 'yellow'
                              ? 'text-amber-600'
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
      {capsule && <CapsuleDetailPanel key={capsule.workerId} workerId={capsule.workerId}
        onClose={() => setCapsule(null)} onWatch={() => spectate(capsule.spectatorPaneId, capsule.workerId)} />}
      <ElanCards refresh={elanRefresh} />
    </div>
  );
}

'use client';

// DESKTOP-AGENTS-ROUTE · the Agents screen. Asks once on open and on «Refresh» or after a stop — no poller.
import { useCallback, useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { answerAgent, fetchAgents, stopAgent } from './agents-api';
import { STOP_FAILED, STOP_SENT, agentsViewItems, answerNotice, type AgentsRowItem, type AgentsViewItems } from './agents-list-view-items';

export function AgentsList(): React.ReactElement {
  const { client, config } = useDaemon();
  const [items, setItems] = useState<AgentsViewItems | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    try { setItems(agentsViewItems(await fetchAgents(client))); setError(null); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  }, [client]);

  useEffect(() => { void load(); }, [load, config.baseUrl, config.token]);

  const stop = useCallback(async (row: AgentsRowItem): Promise<void> => {
    if (!row.stop || busy) return;
    if (!window.confirm(`Stop ${row.label}?`)) return;
    setBusy(true);
    try {
      const outcome = await stopAgent(client, row.stop);
      setNotice(outcome.message ?? (outcome.ok ? STOP_SENT : STOP_FAILED));
    } catch (cause) { setNotice(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); await load(); }
  }, [busy, client, load]);

  const answer = useCallback(async (row: AgentsRowItem, decision: 'approve' | 'reject'): Promise<void> => {
    if (!row.answer || busy) return;
    setBusy(true);
    try {
      const outcome = await answerAgent(client, { pane: row.answer.pane, approvalId: row.answer.approvalId, decision });
      setNotice(answerNotice(outcome, decision));
    } catch (cause) { setNotice(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); await load(); }
  }, [busy, client, load]);

  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-center gap-3">
        <h1 className="text-lg font-semibold">Agents</h1>
        <span className="text-sm text-muted-foreground" data-testid="agents-summary">{items?.summary ?? ''}</span>
        <button type="button" className="ml-auto rounded border px-2 py-1 text-sm" onClick={() => void load()}>Refresh</button>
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
          <li key={row.key} className={`flex items-center gap-3 px-3 py-2 text-sm${row.muted ? ' opacity-50' : ''}`}>
            <span className="w-14 shrink-0">{row.marks}</span>
            <span className="min-w-0 flex-1 truncate">{row.label}</span>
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
          </li>
        ))}
      </ul>
    </div>
  );
}

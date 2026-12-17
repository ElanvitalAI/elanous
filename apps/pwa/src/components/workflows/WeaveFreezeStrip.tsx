'use client';

// WEAVE-FREEZE-APPEND (PWA wiring) — the run-end strip on the Weave head, served by the daemon's freeze door
// (GET/POST /v1/graphs/<id>/v2/freeze/<runId>). The daemon rebuilds the strip and the proposal from the run ledger; this
// component only renders the view model (weave-freeze.ts) and sends choices. [적용] sends back the exact proposal text
// it was shown (`confirm`) — the daemon re-folds and refuses a mismatch — and only appears for a person.
import { useCallback, useEffect, useState } from 'react';
import type { NexusClient, WeaveFreezeDoorResponse } from '@/nexus/client';
import type { FreezeProposal } from '../../../../../src/graph-v2/author/weave-freeze-types';
import { applyButton, freezeStripView } from './weave-freeze';

export type WeaveFreezeClient = Pick<NexusClient, 'getWeaveFreeze' | 'postWeaveFreeze'>;

interface WeaveFreezeStripProps {
  graphId: string;
  runId: string;
  client: WeaveFreezeClient;
  /** The viewer; a supervisor or an Elan sees the proposal but never [적용]. */
  viewer?: { kind: 'person' | 'elan' | 'supervisor' };
  /** After [적용]: the new active version (the editor reloads it). */
  onApplied?: (hash: string) => void;
}

type State =
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; strip: Extract<WeaveFreezeDoorResponse, { choice: 'strip' }>['strip']; refused: Array<{ eventId: string; reason: string }> }
  | { phase: 'done'; message: string };

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function WeaveFreezeStrip({ graphId, runId, client, viewer = { kind: 'person' }, onApplied }: WeaveFreezeStripProps) {
  const [state, setState] = useState<State>({ phase: 'loading' });
  const [proposal, setProposal] = useState<FreezeProposal | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setState({ phase: 'loading' });
    setProposal(null);
    client.getWeaveFreeze(graphId, runId).then(
      (answer) => { if (live) setState(answer.choice === 'strip' ? { phase: 'ready', strip: answer.strip, refused: answer.refused } : { phase: 'error', message: 'unexpected answer' }); },
      (error: unknown) => { if (live) setState({ phase: 'error', message: message(error) }); },
    );
    return () => { live = false; };
  }, [client, graphId, runId]);

  const choose = useCallback(async (choice: 'once' | 'discard' | 'freeze' | 'apply') => {
    if (busy) return;
    setBusy(true);
    try {
      const answer = await client.postWeaveFreeze(graphId, runId, choice === 'apply' ? { choice, confirm: proposal?.nextYaml ?? '' } : { choice });
      if (answer.choice === 'freeze') setProposal(answer.proposal);
      else if (answer.choice === 'once') setState({ phase: 'done', message: '이번 런에만 두었습니다 — 정본은 그대로입니다.' });
      else if (answer.choice === 'discard') setState({ phase: 'done', message: `버렸습니다 — 같은 변경 ${answer.tombstones}건은 다음 런에 «버린 적 있음» 으로 보입니다.` });
      else if (answer.choice === 'apply') { setState({ phase: 'done', message: `굳혔습니다 — 판 ${answer.hash.slice(0, 12)} (#${answer.seq}).` }); onApplied?.(answer.hash); }
    } catch (error) {
      setState({ phase: 'error', message: message(error) });
    } finally {
      setBusy(false);
    }
  }, [busy, client, graphId, onApplied, proposal, runId]);

  if (state.phase === 'loading') return <p role="status" className="px-3 py-2 text-xs text-text-tertiary">런 변경을 읽는 중…</p>;
  if (state.phase === 'error') return <p role="alert" className="px-3 py-2 text-xs text-error">{state.message}</p>;
  if (state.phase === 'done') return <p role="status" className="px-3 py-2 text-xs text-success">{state.message}</p>;
  const refusedList = state.refused.length > 0 && (
    <ul role="alert" aria-label="접지 못한 런 사건" className="px-3 py-1 text-xs text-error">
      {state.refused.map((item) => <li key={item.eventId}>{`${item.eventId}: ${item.reason}`}</li>)}
    </ul>
  );
  if (!state.strip) {
    return refusedList || <p className="px-3 py-2 text-xs text-text-tertiary">이 런은 위브를 바꾸지 않았습니다.</p>;
  }
  const view = freezeStripView(state.strip);
  const apply = proposal ? applyButton(proposal, viewer) : null;
  return (
    <section aria-label="런 끝 변경" className="border-b border-border px-3 py-2 text-xs">
      <strong>{view.title}</strong>
      <ul>{view.rows.map((row) => (
        <li key={row.eventId} className="border-l-2 border-dashed border-purple-500 pl-2" title={row.why}>
          {row.text}{row.discardedBefore ? ' · 버린 적 있음' : ''}
        </li>
      ))}</ul>
      <div className="mt-1 flex gap-2">
        {view.buttons.map((button) => (
          <button key={button.choice} type="button" disabled={busy} onClick={() => void choose(button.choice)}
            className={`rounded-md border border-border px-2 py-1 ${button.primary ? 'font-semibold' : ''} disabled:opacity-50`}>
            {button.label}
          </button>
        ))}
      </div>
      {refusedList}
      {proposal && (
        <div aria-label="굳히기 제안" className="mt-1">
          {/* The exact text [적용] confirms — what the person reads is what the daemon must have folded. */}
          <pre aria-label="제안 본문" className="max-h-48 overflow-auto rounded bg-surface-elevated p-2 text-[10px]">{proposal.nextYaml}</pre>
          {proposal.issues.length > 0 && <ul role="alert">{proposal.issues.map((issue, index) => <li key={index}>{`${issue.check} · ${issue.path}: ${issue.message}`}</li>)}</ul>}
          {apply?.visible && (
            <button type="button" disabled={busy || !apply.enabled} title={apply.reason} onClick={() => void choose('apply')}
              className="mt-1 rounded-md bg-primary px-2 py-1 text-primary-foreground disabled:opacity-50">적용</button>
          )}
        </div>
      )}
    </section>
  );
}

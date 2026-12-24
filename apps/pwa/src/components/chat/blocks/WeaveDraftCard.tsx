'use client';

// CANVAS-CHAT-TO-CANVAS — the Weave draft the chat drew (`author_weave` · src/graph-v2/author/chat-weave.ts).
// A small read-only canvas (the same WorkflowGraph the Weave editor uses — no new screen) · node count · the five checks ·
// [Open in Weave] (the editor opens this draft by id) · a failed draft = red line + reasons + «고쳐 줘» (one retry, §7a).
// Nothing is applied or run here: applying is the canvas's own door and a person's click.
import { useState } from 'react';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { WorkflowGraph } from '@/components/workflows/WorkflowGraph';
import { workflowText } from '../../../../../../src/ui/workflow-brand';
import type { WeaveDraftCard as WeaveDraft } from '../../../../../../src/graph-v2/author/chat-weave-types';
import { weaveDraftHref } from '../../../../../../src/graph-v2/author/weave-draft-href';
import { weaveDraftFromOutput } from '@/lib/rich-widgets';

export const WEAVE_CHECK_ORDER = ['schema', 'lint', 'cap', 'scope', 'dryRun'] as const;

export { weaveDraftHref };

export function WeaveCardChoice({ choice, onDraft }: { choice: import('../../../../../../src/graph-v2/author/chat-weave-types').WeaveCardChoice; onDraft?: (draft: WeaveDraft) => void }) {
  const daemon = useOptionalDaemon();
  const [draft, setDraft] = useState<WeaveDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const select = async (nodeId: string) => {
    if (!daemon || busy) return;
    setBusy(true); setError(null);
    try {
      const result = await daemon.client.fetchJson<unknown>('/v1/graphs/author/chat', {
        method: 'POST', body: JSON.stringify({ request: choice.request, draftId: choice.draftId, cardName: choice.cardName, nodeId }),
      });
      const next = weaveDraftFromOutput(result);
      if (next) { if (onDraft) onDraft(next); else setDraft(next); }
      else setError((result as { error?: string } | null)?.error ?? 'No draft came back.');
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  if (draft) return <WeaveDraftCard initial={draft} />;
  return <section data-weave-card-choice className="my-2 rounded-lg border border-border p-3 text-sm">
    <p>Which card?</p>
    {choice.nodes.map(node => <button type="button" key={node.id} disabled={!daemon || busy} onClick={() => void select(node.id)}
      className="mr-2 mt-2 rounded border border-border px-2 py-1">{node.label ?? node.id} ({node.id})</button>)}
    {error && <p role="alert">{error}</p>}
  </section>;
}

export function WeaveDraftCard({ initial }: { initial: WeaveDraft }) {
  const daemon = useOptionalDaemon();
  const [draft, setDraft] = useState(initial);
  const [retried, setRetried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fix = async (): Promise<void> => {
    if (busy || retried || !daemon) return;
    setBusy(true); setError(null);
    try {
      const result = await daemon.client.fetchJson<unknown>('/v1/graphs/author/chat', { method: 'POST', body: JSON.stringify({ request: draft.request, fix: draft.reasons }) });
      // The one retry (§7a) is spent once the author answered; a transport failure before that leaves it available.
      setRetried(true);
      const next = weaveDraftFromOutput(result);
      if (next) setDraft(next);
      else setError((result as { error?: string } | null)?.error ?? 'No draft came back.');
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return <section data-elanous-weave-draft-card data-draft-id={draft.draftId} data-status={draft.applicable ? 'ready' : 'failed'}
    className="my-2 max-w-xl rounded-lg border border-border bg-card p-3 text-sm text-card-foreground">
    <div className="flex items-baseline justify-between gap-2">
      <div className="font-semibold">{workflowText('workflow.chatCard.title')}{draft.graphId ? <span className="ml-2 font-mono text-xs text-muted-foreground">{draft.graphId}</span> : null}</div>
      <div className="text-xs text-muted-foreground" data-weave-node-count={draft.nodeCount}>{workflowText('workflow.chatCard.nodes', undefined, { count: draft.nodeCount })}</div>
    </div>
    <div className="mt-1 text-muted-foreground">{draft.request}</div>
    {draft.draftYaml.trim() && <div className="mt-2 h-56 overflow-hidden rounded border border-border" data-weave-mini-canvas>
      <WorkflowGraph yaml={draft.draftYaml} editable={false} />
    </div>}
    <ul className="mt-2 flex flex-wrap gap-1 text-xs" aria-label="checks">
      {WEAVE_CHECK_ORDER.map(name => {
        const check = draft.checks[name];
        return <li key={name} data-weave-check={name} data-pass={check.pass ? 'true' : 'false'} title={check.reason}
          className={check.pass ? 'rounded border border-border px-1.5 py-0.5' : 'rounded border border-destructive px-1.5 py-0.5 text-destructive'}>
          {check.pass ? '✓' : '✕'} {name}
        </li>;
      })}
    </ul>
    {draft.live ? (
      <p data-weave-live className="mt-1 text-xs text-muted-foreground">
        {workflowText('workflow.chatCard.live', undefined, { cost: draft.live.costUsd.toFixed(2), accounts: draft.live.accounts.join(', ') })}
      </p>
    ) : null}
    {!draft.applicable && <div role="alert" className="mt-2 text-destructive">
      <div>{workflowText('workflow.chatCard.failed')}</div>
      <ul className="mt-1 list-inside list-disc text-xs">{draft.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
    </div>}
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {draft.draftYaml.trim() && <a data-weave-open href={weaveDraftHref(draft.draftId)} className="rounded-md border border-border px-2 py-1 text-xs">{workflowText('workflow.chatCard.open')}</a>}
      {!draft.applicable && daemon && <button type="button" data-weave-fix disabled={busy || retried} onClick={() => void fix()} className="rounded-md border border-border px-2 py-1 text-xs">{workflowText('workflow.chatCard.fix')}</button>}
    </div>
    <p className="mt-2 text-xs text-muted-foreground">{workflowText('workflow.chatCard.applyHint')}</p>
    {error && <p className="mt-2 text-destructive" role="alert">{error}</p>}
  </section>;
}

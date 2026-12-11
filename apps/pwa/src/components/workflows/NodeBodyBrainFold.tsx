'use client';

// CANVAS-NODE-BODY-BRAIN — the «몸·두뇌» fold shared by the workflow node editor and the v2 canvas node panel.
import { useState } from 'react';
import {
  NODE_EFFORTS,
  resolveNodeBodyBrain,
  setNodeBodyBrain,
  type BodyBrainChoice,
  type BodyBrainPolicy,
  type ElanPortsLike,
  type RoutedBrain,
} from './node-body-brain';

/** CANVAS-NODE-BODY-BRAIN — what the «몸·두뇌» fold inherits from and may offer. Every name comes from the caller
 *  (host-registry roles · the LLM catalog · the brain door) — the inspector names no host and no model on its own. */
export interface NodeBodyBrainContext {
  elan?: ElanPortsLike | null;
  policy?: BodyBrainPolicy | null;
  /** The pace router's answer for this node; absent = «Auto (정책 기본)». */
  routed?: RoutedBrain | null;
  roles?: readonly string[];
  models?: readonly string[];
}

/** CANVAS-NODE-BODY-BRAIN (WORKFLOW-CANVAS §6) — body · brain · effort with «노드 / 엘란에서 받음 / 정책 기본», the Auto
 *  brain's routed pick and its one «why» line. A pick lands in the node's `with:` at once (Auto = key removed). */
export function NodeBodyBrainFold({ node, context, onPick }: {
  node: Record<string, unknown>;
  context?: NodeBodyBrainContext;
  onPick: (choice: BodyBrainChoice) => void;
}) {
  const view = resolveNodeBodyBrain({ node, elan: context?.elan, policy: context?.policy, routed: context?.routed });
  const [pickError, setPickError] = useState<string | null>(null);
  const pick = (choice: BodyBrainChoice) => {
    try { setNodeBodyBrain(node, choice); setPickError(null); onPick(choice); } catch (error) { setPickError(error instanceof Error ? error.message : String(error)); }
  };
  const ownWith = (node.with && typeof node.with === 'object' ? node.with : {}) as { body?: { role?: string }; brain?: { model?: string; effort?: string } };
  const roles = [...new Set([...(context?.roles ?? []), ...(ownWith.body?.role ? [ownWith.body.role] : [])])];
  const models = [...new Set([...(context?.models ?? []), ...(ownWith.brain?.model ? [ownWith.brain.model] : [])])];
  const row = (name: string, label: string, inherited: string, control: React.ReactNode, testId: string) => (
    <div className="flex flex-wrap items-center gap-2 text-[11px]" data-testid={testId}>
      <span className="w-10 text-text-tertiary">{name}</span>
      {control}
      <span className="font-mono text-text-primary">{label}</span>
      <span className="rounded bg-surface px-1 text-[10px] text-text-tertiary">{inherited}</span>
    </div>
  );
  return (
    <details className="md:col-span-2 rounded-md border border-border px-2 py-1" data-testid="node-body-brain">
      <summary className="cursor-pointer text-[10px] uppercase tracking-wide text-text-tertiary">몸·두뇌</summary>
      <div className="mt-1 flex flex-col gap-1">
        {row('몸', view.body.label, view.body.inherited, (
          <select aria-label="몸" value={ownWith.body?.role ?? 'auto'} className="rounded border border-border bg-surface text-[11px]"
            onChange={(e) => pick({ body: e.target.value === 'auto' ? 'auto' : { role: e.target.value } })}>
            <option value="auto">Auto</option>
            {roles.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        ), 'node-body')}
        {row('두뇌', view.brain.label, view.brain.inherited, (
          <select aria-label="두뇌" value={ownWith.brain?.model ?? 'auto'} className="rounded border border-border bg-surface text-[11px]"
            onChange={(e) => pick({ model: e.target.value })}>
            <option value="auto">Auto</option>
            {models.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        ), 'node-brain')}
        {view.brain.why && <p className="pl-12 text-[10px] text-text-tertiary" data-testid="node-brain-why">왜: {view.brain.why}</p>}
        {row('effort', view.effort.label, view.effort.inherited, (
          <select aria-label="effort" value={ownWith.brain?.effort ?? 'auto'} className="rounded border border-border bg-surface text-[11px]"
            onChange={(e) => pick({ effort: e.target.value as BodyBrainChoice['effort'] })}>
            <option value="auto">Auto</option>
            {NODE_EFFORTS.map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
        ), 'node-effort')}
        {view.issues.map((issue) => <p key={issue} role="note" className="text-[10px] text-warning">{issue}</p>)}
        {pickError && <p role="alert" className="text-[10px] text-error">{pickError}</p>}
      </div>
    </details>
  );
}

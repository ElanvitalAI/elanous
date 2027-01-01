'use client';

import { useEffect, useRef, useState } from 'react';
import { parse as parseYamlDoc } from 'yaml';
import { scopeChip as createGraphScopeChip, outsideScopeCount, checkScope, canonicalScope, type ScopeChip as GraphScopeChip } from '../../../../../src/graph-v2/author/scope-lock';
export { scopeChip as canvasScopeChip, outsideScopeCount as canvasScopeOutsideCount } from '../../../../../src/graph-v2/author/scope-lock';
import { isUndo } from '@/lib/undo-words';
import { useWords } from '@/lib/screen-words';
import { useQuietSurface } from '@/lib/quiet-surface';
import { KoreanDictation } from '@/components/chat/KoreanDictation';
import { toYaml, type CanvasGraph } from './graph-canvas-model';
import type { GraphWizardSteps } from '@/nexus/client';
import {
  WIZARD_EXAMPLES, WIZARD_UNSUPPORTED, askWizard, baseReasonLine, draftStatusLine, mergeWizardGraph, userMovedNodes, wizardPhase, wizardRequest,
  type WizardClient, type WizardDiff, type WizardTurn,
} from './graph-wizard';

/** GRAPH-WIZARD — the «말로 만들기» chat docked to the canvas (대표 10-08: «채팅창이 뜨고 거기에 원하는 것을
 *  발화를 쭉 치면 원하는 노드와 간선이 쭉 만들어진다»). Each message sends the current canvas YAML and the
 *  recent turns; the reply replaces the canvas in place, and every applied turn keeps the canvas it replaced
 *  so «되돌리기» can put it back. */

type Message =
  | { id: number; role: 'user'; text: string; chip?: ScopeChip; undone?: boolean }
  | {
    id: number; role: 'assistant'; text: string; tone: 'ok' | 'warn' | 'error';
    status?: string; issues?: string[]; parseError?: string; baseLine?: string;
    /** The canvas before this turn was applied — present only when the turn changed the canvas. */
    before?: CanvasGraph | null; after?: CanvasGraph; beforeSteps?: GraphWizardSteps; afterSteps?: GraphWizardSteps; beforeLabels?: Record<string, string>; applied?: boolean; undone?: boolean; prompt?: string;
    /** The user message this answers — undo greys out (and drops from `history`) the whole turn. */
    userId?: number; scopeNodeIds?: readonly string[];
    /** The wizard's own last layout before this turn — undo puts it back so «did the user move nodes» stays true. */
    laidBefore?: CanvasGraph | null;
    /** Said once when «undo» follows a request that changed nothing; the next «undo» takes back the change before it. */
    changedNothing?: true;
  };

/** The canvas as it stood before an undo, and the content the undo left. */
type Taken = { id: number; snapshot: CanvasSnapshot; left: string; labels: Record<string, string>; laid: CanvasGraph | null; messageIds: readonly number[] };
/** Cards and lines without their places: moving a card is not a change of content. */
const contentOf = (graph: CanvasGraph | null | undefined) => canonicalScope({ nodes: (graph?.nodes ?? []).map(({ x: _x, y: _y, ...node }) => node), edges: graph?.edges ?? [] });

type NewMessage = Message extends infer M ? M extends Message ? Omit<M, 'id'> : never : never;

export interface CanvasSnapshot { graph: CanvasGraph; yaml: string; selectedNodeIds?: readonly string[]; steps?: GraphWizardSteps }
type ScopeChip = GraphScopeChip;
/** How long a scoped remake waits for its own restore to reach the canvas (one render), and how often it looks. */
const RESTORE_WAIT_MS = 2_000; // 출처: 내부 문서 `WORKFLOW-CANVAS` §7c — 되돌리기 → 다시 만들기 · 한 번의 렌더면 충분, 상한은 멈춤 방지
const RESTORE_POLL_MS = 10;

const FIX_PROMPT = '검증 오류를 고쳐줘';

/** Reverse only values still equal to the wizard's result; later hand edits win. */
function reverseTurn(before: any, after: any, current: any): any {
  if (canonicalScope(current) === canonicalScope(after)) return before;
  if (Array.isArray(before) && Array.isArray(after) && Array.isArray(current)
    && [...before, ...after, ...current].every(item => item && typeof item === 'object' && typeof item.id === 'string')) {
    const ids = new Set([...before, ...after, ...current].map(item => item.id));
    return [...ids].map(id => reverseTurn(before.find(item => item.id === id), after.find(item => item.id === id), current.find(item => item.id === id))).filter(item => item !== undefined);
  }
  if (before && after && current && typeof before === 'object' && typeof after === 'object' && typeof current === 'object'
    && !Array.isArray(before) && !Array.isArray(after) && !Array.isArray(current)) {
    const result: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(before), ...Object.keys(after), ...Object.keys(current)])) {
      const value = reverseTurn(before[key], after[key], current[key]);
      if (value !== undefined) result[key] = value;
    }
    return result;
  }
  return current;
}

export function GraphWizardChat({
  client, current, laid, onApply, onRestore, initialPrompt, packId, className = '',
}: {
  client: WizardClient;
  /** The canvas as it stands right now (null/empty → the first message creates). */
  current: () => CanvasSnapshot | null;
  /** The canvas as it stood right after the last wizard turn/undo (from the canvas itself). Without it the chat
   *  remembers what it sent — enough when nothing transforms the layout in between. */
  laid?: () => CanvasGraph | null;
  /** `autoLayout` — the whole graph was laid out afresh (the canvas may turn it for a phone-width view). */
  /** `labels` — v2 Korean node names (absent on older daemons). */
  onApply: (graph: CanvasGraph, added: WizardDiff, autoLayout?: boolean, labels?: Record<string, string>, steps?: GraphWizardSteps) => void;
  /** `steps` — the wizard steps of the turn the canvas goes back to (none when it goes back to before any).
   *  `labels` — the card names from before that turn. */
  onRestore: (graph: CanvasGraph | null, steps?: GraphWizardSteps, labels?: Record<string, string>) => void;
  /** Sent once on mount — the prompt typed on the entry card before the canvas opened. */
  initialPrompt?: string;
  packId?: string;
  className?: string;
}) {
  const t = useWords();
  const [messages, setMessages] = useState<Message[]>([]);
  /** What each undo took away, newest last, so it can be put back. A new change from the wizard empties it. */
  const [taken, setTaken] = useState<readonly Taken[]>([]);
  const [input, setInput] = useState('');
  const [pending, setPending] = useState<{ startedAt: number; controller: AbortController } | null>(null);
  /** The one request slot, taken synchronously when a turn starts — and by a scoped remake from the moment it starts
   *  waiting for its restore (`pending` is set then too). `pending` (state) is stale inside a closure captured before
   *  the re-render (a remake's delayed send, two submits in one render), so every guard reads this ref. */
  const inFlight = useRef(false);
  const busy = pending !== null;
  const [elapsed, setElapsed] = useState(0);
  const [collapsed, setCollapsed] = useState(false);
  const [voiceError, setVoiceError] = useState('');
  const voiceScope = useRef<readonly string[]>([]);
  const nextId = useRef(1);
  const listRef = useRef<HTMLOListElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const sentInitial = useRef(false);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  /** The graph as the wizard last laid it out — when the canvas still matches it, the next turn re-lays it all. */
  const lastLaid = useRef<CanvasGraph | null>(null);
  /** The card names on the canvas now. Each turn keeps the ones from before it, so undo puts them back too. */
  const labelsNow = useRef<Record<string, string>>({});
  const handPlaced = useRef(false);
  // The install banner (and any other chrome that would cover the canvas) waits while the chat is open.
  useQuietSurface('graph-wizard');

  useEffect(() => {
    if (!pending) return;
    setElapsed(0);
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - pending.startedAt) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [pending]);

  useEffect(() => {
    const list = listRef.current;
    if (list && typeof list.scrollTo === 'function') list.scrollTo({ top: list.scrollHeight });
  }, [messages, pending, collapsed]);

  function push(message: NewMessage) {
    const id = nextId.current++;
    setMessages((all) => [...all, { ...message, id } as Message]);
    return id;
  }

  /** `base` overrides the live canvas when the caller just restored one (React has not re-rendered yet). */
  /** `held` = the caller (a scoped remake) already holds the slot and its `pending` controller; send releases it. */
  async function send(raw: string, base?: CanvasSnapshot | null, before?: number, held?: AbortController) {
    const prompt = raw.trim();
    if (inFlight.current && !held) return;
    if (!held && base === undefined && isUndo(prompt)) {
      setInput('');
      const target = [...messagesRef.current].reverse().find((message): message is Extract<Message, { role: 'assistant' }> => message.role === 'assistant' && !!message.applied && !message.undone);
      // The turn that made this canvas, changed by hand since: going back would throw the person's own work away. Say so.
      const now = current();
      // The last request was refused, failed or cancelled: undoing the change before it would surprise the person (it can empty the canvas).
      const asked = messagesRef.current.filter((message) => message.role === 'user' && !message.undone).at(-1);
      const lastChangedNothing = !!asked && !messagesRef.current.some((message) => message.id > asked.id && message.role === 'assistant' && (message.applied || message.changedNothing));
      if (target && lastChangedNothing)
        push({ role: 'assistant', text: t('Your last request did not change the canvas, so there is nothing to undo. To take back the change before it, say undo once more.'), tone: 'warn', changedNothing: true });
      else if (target?.after && !target.before && now && (contentOf(now.graph) !== contentOf(target.after) || userMovedNodes(laid ? laid() : lastLaid.current, now.graph)))
        push({ role: 'assistant', text: t('You changed this by hand after I made it, so I left it alone. To clear the whole canvas, press the undo button on that answer.'), tone: 'warn' });
      // Every part that turn changed was changed again by hand: going back would do nothing, so do not claim it did.
      else if (target?.after && now && contentOf(target.before) !== contentOf(target.after)
        && contentOf(reverseTurn(target.before ?? null, target.after, now.graph) as CanvasGraph | null) === contentOf(now.graph))
        push({ role: 'assistant', text: t('You changed the same part by hand after that, so there was nothing left for me to undo.'), tone: 'warn' });
      else if (target) { undo(target.id, true); push({ role: 'assistant', text: t('Undone.'), tone: 'ok' }); }
      else push({ role: 'assistant', text: t('Nothing to undo.'), tone: 'warn' });
      return;
    }
    const release = () => { inFlight.current = false; setPending(null); };
    if (held?.signal.aborted) { release(); push({ role: 'assistant', text: '취소했습니다 — 캔버스는 그대로입니다.', tone: 'warn' }); return; }
    if (!prompt) {
      if (held) release();
      push({ role: 'assistant', text: '무엇을 만들지 한 줄로 적어 주세요.', tone: 'warn' });
      return;
    }
    const snapshot = base !== undefined ? base : current();
    const empty = !snapshot || snapshot.graph.nodes.length === 0;
    // Undone turns are not part of the conversation any more — the canvas no longer reflects them.
    const turns: WizardTurn[] = messagesRef.current
      .filter((message) => !message.undone && (before === undefined || message.id < before))
      .map((message) => ({ role: message.role, text: message.text }));
    let chip: ScopeChip | undefined;
    try { if (snapshot?.selectedNodeIds?.length) chip = createGraphScopeChip(snapshot.yaml, snapshot.selectedNodeIds); }
    catch (error) { if (held) release(); push({ role: 'assistant', text: `범위 검사 실패: ${error instanceof Error ? error.message : String(error)}`, tone: 'error' }); return; }
    const userId = push({ role: 'user', text: prompt, ...(chip ? { chip } : {}) });
    setInput('');
    const controller = held ?? new AbortController();
    inFlight.current = true;
    if (!held) setPending({ startedAt: Date.now(), controller });
    try {
      const outcome = await askWizard(client, { ...wizardRequest(chip ? `${prompt}\n선택 범위 노드: ${chip.nodeIds.join(', ')}\nYAML:\n${chip.yaml}\n경계 간선: ${JSON.stringify(chip.boundaryEdges)}\n범위 밖 노드, 간선, 정책을 변경하지 마세요.` : prompt, empty ? null : snapshot!.yaml, turns), ...(packId ? { packId } : {}) }, controller.signal);
      if (outcome.kind === 'cancelled') { push({ role: 'assistant', text: '취소했습니다 — 캔버스는 그대로입니다.', tone: 'warn' }); return; }
      if (outcome.kind === 'unsupported') { push({ role: 'assistant', text: WIZARD_UNSUPPORTED, tone: 'error' }); return; }
      if (outcome.kind === 'empty') { push({ role: 'assistant', text: '무엇을 만들지 한 줄로 적어 주세요.', tone: 'warn' }); return; }
      if (outcome.kind === 'error') { push({ role: 'assistant', text: `만들기 실패: ${outcome.message}`, tone: 'error' }); return; }
      let previous = empty ? null : snapshot!.graph;
      const laidBefore = laid ? laid() : lastLaid.current;
      if (outcome.graph && chip && snapshot) {
        try {
          const latest = current();
          // «Same canvas» = same graph content and steps. A remake's base was serialized before the restore rendered,
          // so compare the parsed graph (no change at all, even with an empty selection) rather than YAML bytes.
          const sameCanvas = !!latest && canonicalScope(parseYamlDoc(snapshot.yaml)) === canonicalScope(parseYamlDoc(latest.yaml))
            && canonicalScope(latest.steps ?? {}) === canonicalScope(snapshot.steps ?? {});
          if (!sameCanvas) { push({ role: 'assistant', text: '요청 중 캔버스가 바뀌어 적용을 거부했습니다. 다시 요청해 주세요.', tone: 'error' }); return; }
          previous = latest!.graph;
          // A step of a node outside the selection is part of the scope lock too: a reply that changes one is refused.
          const outsideSteps = outcome.steps ? [...new Set([...Object.keys(snapshot.steps ?? {}), ...Object.keys(outcome.steps)])]
            .filter(id => !chip!.nodeIds.includes(id)
              && canonicalScope(outcome.steps![id]) !== canonicalScope(snapshot.steps?.[id])) : [];
          const count = outsideScopeCount(snapshot.yaml, outcome.yaml, chip.nodeIds) + outsideSteps.length;
          const projectedYaml = toYaml(outcome.graph);
          const projectedCount = outsideScopeCount(snapshot.yaml, projectedYaml, chip.nodeIds) + outsideSteps.length;
          if (count || projectedCount) {
            const details = [...new Set([...checkScope(snapshot.yaml, outcome.yaml, chip.nodeIds).reasons.slice(1),
              ...checkScope(snapshot.yaml, projectedYaml, chip.nodeIds).reasons.slice(1), ...outsideSteps.map(id => `step:${id}`)])];
            const names = [...new Set(details.filter(reason => /^(node|step):/.test(reason)).map(reason => reason.replace(/^(node|step):/, '')))]
              .map(id => `«${labelsNow.current[id] ?? outcome.labels?.[id] ?? id}»`);
            push({ role: 'assistant', text: `고른 카드 말고 ${names.length ? names.join(', ') : '카드 사이의 연결'}도 바꾸려 해서 적용하지 않았습니다. 함께 바꾸려면 그 카드도 고르거나, 선택을 풀고 다시 말해 주세요.`, tone: 'error' }); return;
          }
        } catch (error) { push({ role: 'assistant', text: `범위 검사 실패: ${error instanceof Error ? error.message : String(error)}`, tone: 'error' }); return; }
      }
      let appliedSteps = outcome.steps;
      if (chip && snapshot) {
        appliedSteps = snapshot.steps;
        if (outcome.steps) {
          const scoped: GraphWizardSteps = { ...snapshot.steps };
          for (const id of chip.nodeIds) {
            if (outcome.steps[id]) scoped[id] = outcome.steps[id];
            else delete scoped[id];
          }
          appliedSteps = Object.keys(scoped).length ? scoped : undefined;
        }
      }
      let appliedGraph: CanvasGraph | undefined;
      const beforeLabels = labelsNow.current;
      // A reply that says «I cannot do that» comes back with the same graph: nothing was applied, so «undo» has nothing to take back.
      const unchanged = !!outcome.graph && !!previous && contentOf(outcome.graph) === contentOf(previous)
        && canonicalScope(appliedSteps ?? {}) === canonicalScope(snapshot?.steps ?? {})
        && canonicalScope({ ...beforeLabels, ...outcome.labels }) === canonicalScope(beforeLabels);
      if (outcome.graph && !unchanged) {
        // Cards placed by hand stay put for every later turn, not only the next one.
        const keepPositions = !!previous?.nodes.length && (handPlaced.current || userMovedNodes(laidBefore, previous) || (!!chip && userMovedNodes(snapshot?.graph ?? null, previous)));
        handPlaced.current = keepPositions;
        const merged = mergeWizardGraph(previous, outcome.graph, { keepPositions });
        appliedGraph = merged.graph;
        onApply(merged.graph, merged.added, !keepPositions, outcome.labels, appliedSteps);
        labelsNow.current = { ...beforeLabels, ...outcome.labels };
        setTaken([]);
        // Phone widths: fold the sheet to its one-line bar so the canvas — the point of the turn — is visible.
        if (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 1023.98px)').matches) setCollapsed(true);
        lastLaid.current = merged.graph;
      }
      push({
        role: 'assistant',
        text: outcome.summary ?? (empty ? '그래프 초안을 만들었습니다.' : '그래프를 고쳤습니다.'),
        tone: outcome.ok ? 'ok' : outcome.graph ? 'warn' : 'error',
        status: draftStatusLine(outcome),
        ...(baseReasonLine(outcome) ? { baseLine: baseReasonLine(outcome)! } : {}),
        ...(outcome.issues.length ? { issues: outcome.issues } : {}),
        ...(outcome.parseError ? { parseError: outcome.parseError } : {}),
        ...(appliedGraph ? { before: previous, after: appliedGraph, beforeLabels, ...(snapshot?.steps ? { beforeSteps: snapshot.steps } : {}), ...(appliedSteps ? { afterSteps: appliedSteps } : {}), applied: true, laidBefore } : {}),
        prompt, userId, ...(chip ? { scopeNodeIds: chip.nodeIds } : {}),
      });
    } finally {
      release();
    }
  }

  function undo(id: number, preserveManual = false) {
    const target = messagesRef.current.find((message) => message.id === id);
    if (!target || target.role !== 'assistant' || !target.applied || target.undone) return;
    const live = preserveManual ? current() : null;
    const graph = target.after && live ? reverseTurn(target.before ?? null, target.after, live.graph) as CanvasGraph | null : target.before ?? null;
    const steps = live ? reverseTurn(target.beforeSteps, target.afterSteps, live.steps) as GraphWizardSteps | undefined : target.beforeSteps;
    const snapshot = current();
    const labels = labelsNow.current;
    const laidNow = lastLaid.current;
    labelsNow.current = target.beforeLabels ?? {};
    onRestore(graph, steps, labelsNow.current);
    lastLaid.current = target.laidBefore ?? null;
    // Undoing a turn also undoes every later turn — the canvas is back to before it, and the conversation too.
    const from = target.userId ?? id;
    if (snapshot) setTaken((all) => [...all, { id, snapshot, left: contentOf(graph), labels, laid: laidNow, messageIds: messagesRef.current.filter((message) => message.id >= from && !message.undone).map((message) => message.id) }]);
    setMessages((all) => all.map((message) => message.id >= from ? { ...message, undone: true } : message));
  }

  /** Take an undo back: the canvas, its steps, its names and that part of the conversation return as they were. */
  function putBack() {
    const last = taken.at(-1);
    if (!last || inFlight.current) return;
    if (contentOf(current()?.graph) !== last.left) {
      push({ role: 'assistant', text: t('You changed the canvas after the undo, so I left it alone.'), tone: 'warn' });
      return;
    }
    labelsNow.current = last.labels;
    onRestore(last.snapshot.graph, last.snapshot.steps, last.labels);
    lastLaid.current = last.laid;
    const back = new Set(last.messageIds);
    setMessages((all) => all.map((message) => back.has(message.id) ? { ...message, undone: false } : message));
    setTaken((all) => all.slice(0, -1));
  }

  function remake(id: number) {
    if (inFlight.current) return;
    const target = messagesRef.current.find((message) => message.id === id);
    if (!target || target.role !== 'assistant' || !target.prompt) return;
    const base = target.applied ? (target.before ? { graph: target.before, yaml: toYaml(target.before), ...(target.scopeNodeIds ? { selectedNodeIds: target.scopeNodeIds } : {}), ...(target.beforeSteps ? { steps: target.beforeSteps } : {}) } : null) : undefined;
    undo(id);
    const extra = input.trim();
    const prompt = extra ? `${target.prompt}\n추가 지시: ${extra}` : target.prompt;
    // A scoped remake checks «same canvas» when its reply lands, so start it only once the restore has reached the
    // canvas (bounded wait) — otherwise the not-yet-restored canvas reads as a concurrent edit and the remake is refused.
    if (!base?.selectedNodeIds?.length) { void send(prompt, base, target.userId ?? id); return; }
    const restoredDoc = canonicalScope(parseYamlDoc(base.yaml));
    // The slot is taken now — `pending` shows (with «취소») while the restore lands, and nothing else may start.
    const controller = new AbortController();
    inFlight.current = true;
    setPending({ startedAt: Date.now(), controller });
    void (async () => {
      try {
        for (let waited = 0; waited < RESTORE_WAIT_MS && !controller.signal.aborted; waited += RESTORE_POLL_MS) {
          const now = current();
          if (now && canonicalScope(parseYamlDoc(now.yaml)) === restoredDoc) break;
          await new Promise(resolve => setTimeout(resolve, RESTORE_POLL_MS));
        }
      } finally {
        await send(prompt, base, target.userId ?? id, controller);
      }
    })();
  }

  function fixAgain() {
    setInput(FIX_PROMPT);
    inputRef.current?.focus();
  }

  useEffect(() => {
    if (!initialPrompt || sentInitial.current) return;
    sentInitial.current = true;
    void send(initialPrompt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPrompt]);

  const activeSnapshot = current();
  let activeChip: ScopeChip | undefined;
  try { if (activeSnapshot?.selectedNodeIds?.length) activeChip = createGraphScopeChip(activeSnapshot.yaml, activeSnapshot.selectedNodeIds); } catch { /* The send path reports invalid selections. */ }
  const latestText = [...messages].reverse().find((message) => message.role === 'assistant')?.text ?? '';
  const latestApplied = [...messages].reverse().find((message) => message.role === 'assistant' && message.applied && !message.undone)?.id;

  function hearVoice(text: string) {
    if (inFlight.current) { setVoiceError('Wait for the current edit before speaking again.'); return; }
    if (isUndo(text)) { void send(text); return; }
    const snapshot = current();
    if (!snapshot || voiceScope.current.length !== 1 || !snapshot.graph.nodes.some(node => node.id === voiceScope.current[0])) {
      setVoiceError('Select one card and try speaking again.');
      return;
    }
    // Use the live graph but the card pointed at when recording started, even if the pointer moved since.
    void send(text, { ...snapshot, selectedNodeIds: voiceScope.current });
  }

  return (
    <aside aria-label="말로 만들기" data-testid="graph-wizard-chat"
      className={`flex min-h-0 shrink-0 flex-col border-border bg-background ${collapsed ? '' : 'max-lg:h-[38vh]'} max-lg:border-t lg:h-auto lg:w-[360px] lg:shrink-0 lg:border-l ${className}`}>
      <header className="flex items-center gap-2 border-b border-border px-3 py-2 text-sm">
        <strong className="shrink-0">말로 만들기</strong>
        {collapsed && latestText
          ? <span data-testid="wizard-collapsed-line" className="min-w-0 truncate text-xs text-muted-foreground lg:hidden">{latestText}</span>
          : null}
        <span className={`text-xs text-muted-foreground ${collapsed && latestText ? 'max-lg:hidden' : ''}`}>말하면 노드와 간선이 생깁니다</span>
        <button type="button" onClick={() => setCollapsed((value) => !value)} aria-expanded={!collapsed}
          className="ml-auto shrink-0 whitespace-nowrap rounded px-2 py-0.5 text-xs text-muted-foreground hover:bg-muted lg:hidden">{collapsed ? '펼치기' : '접기'}</button>
      </header>
      <div className={`flex min-h-0 flex-1 flex-col ${collapsed ? 'max-lg:hidden' : ''}`}>
        {activeChip && <details data-testid="active-scope-chip" className="border-b border-border px-3 py-1 text-xs"><summary>선택 범위: {activeChip.nodeIds.join(', ')}</summary><pre>{activeChip.yaml}</pre><pre>{JSON.stringify(activeChip.boundaryEdges, null, 2)}</pre></details>}
        <ol ref={listRef} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-2 text-sm" aria-live="polite">
          {messages.length === 0 && (
            <li className="text-xs text-muted-foreground">
              <p>만들고 싶은 일을 한 줄로 적으세요. 이어서 말하면 지금 그래프를 고칩니다.</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {WIZARD_EXAMPLES.map((example) => (
                  <button key={example} type="button" onClick={() => { void send(t(example)); }} disabled={busy}
                    className="rounded-full border border-border px-2.5 py-1 text-left text-foreground hover:bg-muted disabled:opacity-50">{t(example)}</button>
                ))}
              </div>
            </li>
          )}
          {messages.map((message) => message.role === 'user' ? (
            <li key={message.id} data-role="user" className={`max-w-[85%] self-end whitespace-pre-wrap break-words rounded-lg bg-primary/15 px-3 py-1.5 text-foreground ${message.undone ? 'opacity-50 line-through decoration-muted-foreground/60' : ''}`}>{message.text}{message.chip && <details data-testid="scope-chip"><summary>선택 범위: {message.chip.nodeIds.join(', ')}</summary><pre>{message.chip.yaml}</pre><pre>{JSON.stringify(message.chip.boundaryEdges, null, 2)}</pre></details>}</li>
          ) : (
            <li key={message.id} data-role="assistant" data-tone={message.tone}
              className={`rounded-lg border px-3 py-1.5 ${message.undone ? 'opacity-50' : ''} ${message.tone === 'ok' ? 'border-emerald-500/40' : message.tone === 'warn' ? 'border-amber-500/40' : 'border-red-500/40'}`}>
              <p className={message.tone === 'error' ? 'text-red-500' : 'text-foreground'}>{message.text}</p>
              {message.status && <p data-testid="wizard-status" className={`mt-0.5 text-xs ${message.tone === 'ok' ? 'text-emerald-500' : 'text-amber-500'}`}>{message.tone === 'ok' ? '✓ ' : '✗ '}{message.status}</p>}
              {message.baseLine && <p data-testid="wizard-base" className="mt-0.5 text-xs text-muted-foreground">{message.baseLine}</p>}
              {message.parseError && <p className="mt-0.5 text-xs text-red-500">초안을 캔버스에 올리지 못했습니다: {message.parseError}</p>}
              {message.issues && (
                <ul data-testid="wizard-issues" className="mt-1 list-disc pl-5 text-xs text-red-500">
                  {message.issues.map((issue, index) => <li key={index}>{issue}</li>)}
                </ul>
              )}
              {message.undone && <p className="mt-0.5 text-xs text-muted-foreground">되돌림</p>}
              <div className="mt-1 flex flex-wrap gap-1.5 text-xs">
                {message.applied && !message.undone && (
                  <button type="button" onClick={() => undo(message.id)} disabled={busy}
                    title={message.id === latestApplied ? '이 답 전의 캔버스로' : '이 답과 그 뒤의 답을 모두 되돌립니다'}
                    className="rounded border border-border px-2 py-0.5 hover:bg-muted disabled:opacity-50">되돌리기</button>
                )}
                {message.undone && message.id === taken.at(-1)?.id && (
                  <button type="button" onClick={putBack} disabled={busy}
                    className="rounded border border-border px-2 py-0.5 hover:bg-muted disabled:opacity-50">{t('Put it back')}</button>
                )}
                {message.prompt && !message.undone && (
                  <button type="button" onClick={() => remake(message.id)} disabled={busy}
                    title="이 답을 되돌리고 같은 말(+ 입력창의 추가 지시)로 다시 만듭니다"
                    className="rounded border border-border px-2 py-0.5 hover:bg-muted disabled:opacity-50">다시 만들기</button>
                )}
                {message.issues && !message.undone && (
                  <button type="button" onClick={fixAgain} disabled={busy}
                    className="rounded border border-amber-500/50 px-2 py-0.5 text-amber-500 hover:bg-amber-500/10 disabled:opacity-50">고쳐서 다시</button>
                )}
              </div>
            </li>
          ))}
          {pending && (
            <li role="status" data-testid="wizard-pending" className="rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground">
              <div className="flex items-center gap-2">
                <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-primary" />
                <span data-testid="wizard-phase" className="text-foreground">{wizardPhase(elapsed)}</span>
                <span className="tabular-nums">{elapsed}초</span>
                <button type="button" onClick={() => pending.controller.abort()} className="ml-auto rounded border border-border px-2 py-0.5 text-foreground hover:bg-muted">취소</button>
              </div>
              {/* An estimate, not a measurement: the API answers once (usually 10–30 s) — the bar never reaches the end by itself. */}
              <div className="mt-1.5 h-1 overflow-hidden rounded bg-muted" aria-hidden>
                <div className="h-full rounded bg-primary transition-[width] duration-1000 ease-linear" style={{ width: `${Math.min(92, Math.round(100 * (1 - Math.exp(-elapsed / 15))))}%` }} />
              </div>
            </li>
          )}
        </ol>
        <form className="flex items-end gap-2 border-t border-border px-3 py-2"
          onSubmit={(event) => { event.preventDefault(); void send(input); }}>
          <textarea ref={inputRef} aria-label="만들고 싶은 일" value={input} rows={2} placeholder="예: 매일 아침 AI 뉴스 요약해서 텔레그램으로"
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(input); } }}
            className="min-h-[2.5rem] flex-1 resize-none rounded border border-border bg-background px-2 py-1.5 text-sm text-foreground" />
          <KoreanDictation disabled={busy} label="Edit card by voice" language={typeof navigator === 'undefined' ? 'en-US' : navigator.language || 'en-US'} onStart={() => {
            voiceScope.current = [...(current()?.selectedNodeIds ?? [])];
            setVoiceError('');
          }} onTranscript={hearVoice} />
          {voiceError && <span role="status" className="text-xs">{voiceError}</span>}
          <button type="submit" disabled={busy}
            className="rounded bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50">만들기</button>
        </form>
      </div>
    </aside>
  );
}

/** The prominent «말로 만들기» entry above the graph list — one line, example chips, «만들기». */
export function GraphWizardEntry({ onStart }: { onStart: (prompt: string) => void }) {
  const t = useWords();
  const [text, setText] = useState('');
  const [hint, setHint] = useState<string | null>(null);
  function start(value: string) {
    if (!value.trim()) { setHint(t('Write in one line what to make.')); return; }
    setHint(null);
    onStart(value.trim());
  }
  return (
    <section aria-label={t('Make it by saying it')} data-testid="graph-wizard-entry" className="border-b border-border bg-primary/5 px-4 py-3">
      <h2 className="text-sm font-semibold">{t('Make it by saying it')}</h2>
      <p className="text-xs text-muted-foreground">{t('Say what you want done and a first graph appears. Go on talking to change it.')}</p>
      <form className="mt-2 flex flex-col gap-2 min-[640px]:flex-row min-[640px]:items-end" onSubmit={(event) => { event.preventDefault(); start(text); }}>
        <textarea aria-label={t('What to make')} value={text} rows={2} onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); start(text); } }}
          placeholder={t('For example: {example}', { example: t(WIZARD_EXAMPLES[1]!) })}
          className="min-h-[2.5rem] flex-1 resize-none rounded border border-border bg-background px-2 py-1.5 text-sm text-foreground" />
        <button type="submit" className="rounded bg-primary px-4 py-2 text-sm text-primary-foreground">{t('Create')}</button>
      </form>
      {hint && <p role="status" className="mt-1 text-xs text-amber-500">{hint}</p>}
      <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
        {WIZARD_EXAMPLES.map((example) => (
          <button key={example} type="button" onClick={() => start(t(example))}
            className="rounded-full border border-border px-2.5 py-1 hover:bg-muted">{t(example)}</button>
        ))}
      </div>
    </section>
  );
}

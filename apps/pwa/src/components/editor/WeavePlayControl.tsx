'use client';

// WEAVE-PLAY-CANVAS — the weave toolbar's Play: [▶ 플레이] [⏭ 여기부터] [⏸ 여기서 멈춤] · 가정 세트 · «sim» · «0원» · [엣지 N].
// Controlled: the session lives in GraphEditor (shared with WeavePlayPanel); node colours go out through the same
// `onStatus` path as «데모 실행» (GraphRunControl) — no second overlay channel.
import { useEffect, useRef, useState } from 'react';
import type { NodeRunStatus } from '@/components/workflows/run-status-helpers';
import { compareWeavePlayAb, getWeavePlayAssumptions, playWeave, type WeavePlayClient } from '@/lib/weave-play-api';
import { CHAOS_CARD_MIME, type GraphCanvasContext } from './GraphCanvasEditor';
import { activeSet, canvasStatusOf, emptySession, phaseOf, playRequest, playStatusLine, resultOf, type PlayIntent, type WeavePlaySession } from './weave-play-model';

const CHAOS_CARDS = [
  { id: 'chaos.cos-down', label: 'Captain offline' },
  { id: 'chaos.trigger-tick-holder-hung', label: 'Trigger stalled' },
  { id: 'chaos.loop-agent-killed', label: 'Loop agent stopped' },
] as const;

let epochs = 0;
/** A fresh graph epoch (never reused in this page). */
export function nextEpoch(): number { return ++epochs; }

export type SessionUpdate = (update: (session: WeavePlaySession) => WeavePlaySession) => void;

/** Why Play cannot start (null = it can). A draft is fine — the canvas sends what is drawn. */
export function playBlockedReason(context: Pick<GraphCanvasContext, 'graphId' | 'valid'>): string | null {
  if (!context.graphId) return '그래프 id 가 있어야 플레이할 수 있습니다';
  if (!context.valid) return '검증을 통과해야 플레이할 수 있습니다';
  return null;
}

/** One Play round trip — shared by the toolbar and the panel's «바꾸고 이어 돌리기». `live()` is asked when the answer
 *  lands: the caller is still mounted and the canvas is still on the same graph epoch (A → B → A is a new epoch). A late
 *  answer neither touches the session nor paints the canvas. */
export async function runPlay(client: WeavePlayClient, graphId: string, epoch: number, request: Parameters<typeof playWeave>[2],
  onSession: SessionUpdate, onStatus: (status: Record<string, NodeRunStatus> | undefined) => void, live: () => boolean): Promise<void> {
  const mine = (s: WeavePlaySession) => s.graphId === graphId && s.epoch === epoch;
  onSession((s) => (mine(s) ? { ...s, phase: { kind: 'playing', request }, shown: null, comparison: undefined, abReceipt: undefined, ...(request.yaml ? { playedYaml: request.yaml } : {}) } : s));
  const phase = phaseOf(await playWeave(client, graphId, request));
  if (!live()) return;
  onSession((s) => {
    if (!mine(s)) return s;
    const chaos = resultOf(phase)?.chaos;
    return { ...s, phase, ...(chaos ? { chaosTimeline: { cards: [...(s.chaosTimeline?.cards ?? []), ...chaos.cards], selfHealPct: chaos.selfHealPct } } : {}) };
  });
  const result = resultOf(phase);
  onStatus(result ? canvasStatusOf(result) : undefined);
}

/** Two full Plays of one draft. Keep refusals attributable to their requested set. */
export async function runPlayAB(client: WeavePlayClient, graphId: string, epoch: number,
  yaml: string, doc: NonNullable<WeavePlaySession['doc']>, sets: readonly [string, string],
  onSession: SessionUpdate, onStatus: (status: Record<string, NodeRunStatus> | undefined) => void,
  live: () => boolean, edgeCount = 0, seed = 1): Promise<void> {
  if (sets[0] === sets[1] || sets.some(name => !doc.sets.some(set => set.name === name))) return;
  const mine = (s: WeavePlaySession) => s.graphId === graphId && s.epoch === epoch;
  const request = { yaml, universe: 'sim' as const, assumptions: doc };
  onSession(s => mine(s) ? { ...s, phase: { kind: 'playing', request }, comparison: undefined, abReceipt: undefined, shown: null, playedYaml: yaml } : s);
  const comparison: Array<NonNullable<WeavePlaySession['comparison']>[number]> = [];
  for (const set of sets) {
    if (!live()) return;
    const response = await playWeave(client, graphId, { ...request, set });
    if (!live()) return;
    comparison.push({ set, response });
  }
  const abReceipt = comparison.every(row => row.response.ok)
    ? await compareWeavePlayAb(client, graphId, { yaml, assumptions: doc, sets, seeds: [seed], edgeCount })
    : { ok: false as const, error: 'A Play failed; no A/B receipt is available' };
  if (!live()) return;
  const phase = phaseOf(comparison[1]!.response);
  onSession(s => mine(s) ? { ...s, phase, comparison, abReceipt } : s);
  const result = resultOf(phase);
  onStatus(result ? canvasStatusOf(result) : undefined);
}

export function WeavePlayControl({ context, client, session, onSession, onStatus }: {
  context: GraphCanvasContext;
  client: WeavePlayClient;
  session: WeavePlaySession;
  onSession: SessionUpdate;
  onStatus: (status: Record<string, NodeRunStatus> | undefined) => void;
}): React.ReactNode {
  const graphRef = useRef<string | null>(null);
  // Epochs are global (module counter) so a remounted control never reuses an older epoch number.
  const epochRef = useRef(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // A different graph: drop the last Play and read that graph's assumption sets.
  useEffect(() => {
    if (graphRef.current === context.graphId) return;
    const first = graphRef.current === null;
    graphRef.current = context.graphId;
    const epoch = nextEpoch();
    epochRef.current = epoch;
    onSession(() => emptySession(context.graphId, epoch));
    if (!first) onStatus(undefined);
    if (!context.graphId) return;
    let stop = false;
    void getWeavePlayAssumptions(client, context.graphId).then((read) => {
      if (stop) return;
      onSession((s) => (s.graphId !== context.graphId || s.epoch !== epoch ? s : {
        ...s, doc: read.doc, docError: read.ok ? null : read.error, set: s.set || read.doc.default || read.doc.sets[0]?.name || '',
      }));
    });
    return () => { stop = true; };
  }, [context.graphId, client, onSession, onStatus]);

  const [compareSet, setCompareSet] = useState('');
  const [monkey, setMonkey] = useState('chaos.cos-down');
  const blocked = playBlockedReason(context);
  const busy = session.phase.kind === 'playing';
  const set = activeSet(session)?.name ?? session.set;
  const alternatives = (session.doc?.sets ?? []).filter(s => s.name !== set);
  const setB = alternatives.find(s => s.name === compareSet)?.name ?? alternatives[0]?.name ?? '';
  const nodes = context.graph?.nodes ?? [];
  const target = nodes.some((node) => node.id === session.target) ? session.target : '';
  const last = resultOf(session.phase);
  const dropBusy = useRef(false);
  const start = (extra: Partial<PlayIntent>) => {
    const request = playRequest({ graphId: context.graphId, yaml: context.yaml, set, ...extra });
    const epoch = epochRef.current;
    return runPlay(client, context.graphId, epoch, request, onSession, onStatus, () => mounted.current && epochRef.current === epoch);
  };
  const off = busy || blocked !== null;
  useEffect(() => context.registerChaosDrop?.((node, card) => {
    if (off || dropBusy.current || !nodes.some(n => n.id === node) || !CHAOS_CARDS.some(c => c.id === card)) return;
    dropBusy.current = true;
    void start({ chaosCards: [{ node, monkey: card }] }).finally(() => { dropBusy.current = false; });
  }));
  const timeline = session.chaosTimeline;
  const line = playStatusLine(session.phase);
  const tone = session.phase.kind === 'done' ? 'text-emerald-700 dark:text-emerald-400'
    : session.phase.kind === 'failed' || session.phase.kind === 'refused' ? 'text-red-700 dark:text-red-400'
      : session.phase.kind === 'paused' || session.phase.kind === 'needs-human' ? 'text-amber-700 dark:text-amber-400' : 'text-sky-700 dark:text-sky-400';
  const btn = 'rounded border px-2.5 py-1 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50';
  return <span data-el="weave.play.control" className="flex min-w-0 flex-wrap items-center gap-2">
    <button type="button" data-el="weave.play.run" onClick={() => start({})} disabled={off}
      title={blocked ?? '가정 세트로 sim 우주에서 돌립니다 — 외부 효과 0 · 토큰 0원'}
      className={`${btn} border-violet-600/60 bg-violet-600/10 text-violet-800 dark:text-violet-300`}>▶ 플레이 (Play)</button>
    <button type="button" data-el="weave.play.ab.run" disabled={off || !setB} className={`${btn} border-border`}
      onClick={() => {
        const epoch = epochRef.current;
        if (session.doc) void runPlayAB(client, context.graphId, epoch, context.yaml, session.doc, [set, setB],
          onSession, onStatus, () => mounted.current && epochRef.current === epoch, session.edgeCount, session.edgeSeed);
      }}>▶ Play A/B</button>
    <select data-el="weave.play.ab.set" aria-label="Assumption set B" value={setB} disabled={busy || !setB}
      onChange={event => setCompareSet(event.target.value)} className="rounded border border-border bg-background px-1.5 py-1 text-xs">
      {!setB && <option value="">Add a second assumption set</option>}
      {alternatives.map(s => <option key={s.name} value={s.name}>B · {s.name}</option>)}
    </select>
    <select data-el="weave.play.target" aria-label="플레이 대상 노드" value={target} disabled={busy || nodes.length === 0}
      onChange={(event) => { const value = event.target.value; onSession((s) => ({ ...s, target: value })); }}
      className="rounded border border-border bg-background px-1.5 py-1 text-xs">
      <option value="">노드 고르기</option>
      {nodes.map((node) => <option key={node.id} value={node.id}>{node.id}</option>)}
    </select>
    <div aria-label="Chaos cards" className="flex flex-wrap gap-1">
      {CHAOS_CARDS.map(card => <button key={card.id} type="button" data-el={`weave.play.card.${card.id}`} draggable={!off} disabled={off}
        onDragStart={event => { event.dataTransfer.setData(CHAOS_CARD_MIME, card.id); event.dataTransfer.effectAllowed = 'copy'; }}
        className={`${btn} border-border`} title="Drag this chaos card onto a node">{card.label}</button>)}
    </div>
    {target && <>
      <select data-el="weave.play.monkey" aria-label="Chaos card" value={monkey} disabled={busy}
        onChange={(event) => setMonkey(event.target.value)} className="rounded border border-border bg-background px-1.5 py-1 text-xs">
        {CHAOS_CARDS.map(card => <option key={card.id} value={card.id}>{card.label}</option>)}
      </select>
      <button type="button" data-el="weave.play.chaos" disabled={off} className={`${btn} border-border`}
        onClick={() => start({ chaosCards: [{ node: target, monkey }] })}>Run chaos drill</button>
    </>}
    {timeline && <div role="status" data-el="weave.play.chaos.result" className="text-xs">
      <strong className="text-2xl">Training self-heal {timeline.selfHealPct}%</strong>
      {timeline.cards.map((card, index) => <div key={`${card.node}:${card.drill}:${index}`} className={card.verdict === 'PASS' ? 'text-emerald-700' : 'text-red-700'}>
        {card.node} · {card.monkey} · {card.verdict} · Injection → Detection: {card.detectedBy ?? 'unknown'} → Healing: {card.healedBy ?? 'unknown'} → MTTR: {card.mttrMin == null ? 'unknown' : `${card.mttrMin} min`}
      </div>)}
    </div>}
    {target && <button type="button" data-el="weave.play.from" disabled={off}
      onClick={() => start({ from: target, recordedPlayId: last?.playId ?? null })}
      title={last ? `${target} 부터 — 앞 노드 출력은 지난 플레이(${last.playId})에서` : `${target} 부터 — 앞 노드 출력은 가정 세트의 스텁에서`}
      className={`${btn} border-border`}>⏭ 여기부터</button>}
    {target && <button type="button" data-el="weave.play.stop-before" disabled={off} onClick={() => start({ stopBefore: target })}
      title={`${target} 앞에서 멈춥니다 — 멈춘 노드의 값을 바꿔 이어 돌릴 수 있습니다(sim)`} className={`${btn} border-border`}>⏸ 여기서 멈춤</button>}
    <select data-el="weave.play.set" aria-label="가정 세트(Assumptions)" value={set} disabled={busy || !session.doc}
      onChange={(event) => { const value = event.target.value; onSession((s) => ({ ...s, set: value })); }}
      className="rounded border border-border bg-background px-1.5 py-1 text-xs">
      {(session.doc?.sets ?? []).map((s) => <option key={s.name} value={s.name}>가정 세트 · {s.name}</option>)}
    </select>
    <span data-el="weave.play.universe" title="M0 은 sim 우주만 — test/live 는 M2" className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold">sim</span>
    <span data-el="weave.play.cost" title="가짜 경계 · 녹화 재생 — 진짜 공급자 0" className="rounded-full bg-emerald-600/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">0원</span>
    <span className="inline-flex items-center gap-1" data-el="weave.play.edges">
      <button type="button" data-el="weave.play.edges.run" disabled={off}
        onClick={() => start({ edges: { count: session.edgeCount, seed: session.edgeSeed } })}
        title="엣지 시나리오(Edge scenarios) — 노드 실패·시간 초과·불안정 경계·빈 트리거·시계 어긋남"
        className={`${btn} border-border`}>엣지 {session.edgeCount}</button>
      <input type="number" min={1} aria-label="엣지 시나리오 수" value={session.edgeCount} disabled={busy}
        onChange={(event) => { const n = Number(event.target.value); if (Number.isFinite(n) && n > 0) onSession((s) => ({ ...s, edgeCount: Math.floor(n) })); }}
        className="w-12 rounded border border-border bg-background px-1 py-0.5 text-xs" />
      <input type="number" aria-label="엣지 시드" value={session.edgeSeed} disabled={busy}
        onChange={(event) => { const n = Number(event.target.value); if (Number.isFinite(n)) onSession((s) => ({ ...s, edgeSeed: Math.floor(n) })); }}
        className="w-12 rounded border border-border bg-background px-1 py-0.5 text-xs" />
    </span>
    {blocked && session.phase.kind === 'idle' && <span className="text-xs text-muted-foreground">{blocked}</span>}
    {session.docError && <span className="text-xs text-muted-foreground" data-el="weave.play.set-error">가정 세트 · {session.docError}</span>}
    {line && <span role={session.phase.kind === 'refused' ? 'alert' : 'status'} aria-live="polite" data-el="weave.play.status"
      className={`text-xs font-semibold ${tone}`}>{line}</span>}
  </span>;
}

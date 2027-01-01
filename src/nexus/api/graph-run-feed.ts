// CANVAS-RUN-OVERLAY feed (0.4.12 · 내부 문서 `WORKFLOW-CANVAS` §9 · WEAVE-DYNAMIC-ELAN §2b · §3b) — the read-only
// door the weave canvas's run overlay reads.
//
// S: the run overlay (apps/pwa/src/components/workflows/run-overlay.ts · #45427) draws badges from a run ledger, but the
//    canvas had no way to get one — RunGraphView took `runs` from its caller and no caller had them.
// C: everything already exists on disk: the graph runner's run states (`listGraphRuns`) and each run's event ledger
//    (`<root>/graph-runs/<graph>/<run>.events.jsonl` — node-arrival · node-leave with visit · outcome · next node, each on
//    the run's own sequence). Reading them must not write, must not touch logs.db, and stays behind the operator gate
//    the editor «run» door uses (a run's outputs can carry anything a node printed — only the projection leaves here).
// Q: one pure projection from (run state, run events) to the overlay's ledger shape, and two GET routes around it?
// A: `graphRunFeedLedger(state, events)` — node-arrival → node-enter · node-leave → node-exit (+ edge-taken to the next
//    node) on the ledger's own sequence; run-scoped ARG facts from the state (applied growth → node-added · rewired edges →
//    edge-rerouted · adaptive skips → node-skipped); map evidence (doneCount/totalItems) → `maps`; organ unit calls →
//    `organRefs` ({ organ, gen } — the PWA folds that organ's organ-event@1 lines with the same `foldStage`, never here).
//      GET /v1/graphs/<id>/run-feed            → { id, runs: [{ runId, status, startedAt, finishedAt, graphVersion }] }
//      GET /v1/graphs/<id>/run-feed/<runId>    → { id, ledger }
//
// 세 얼굴: 관측 = `elanous logs --category nexus.run-feed` (served · refused · unreadable) / 판단 근거 = the run state ⊕ its
//          event ledger only (no timing guess: the exit word = the node record's declared outcome, else the leave line's
//          outcome or reason, else the record's ok) / 수복과 인계 = an
//          unreadable event ledger serves the state's facts and says `eventsUnreadable: true`; nothing is ever written.
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { graphRunEventLedgerPath, readRequiredGraphRunEvents } from '../../graph-runner/graph-run-event-ledger.js';
import type { GraphEvent } from '../../graph-runner/graph-events.js';
import { lookupGraphRuns, readGraphRun, type GraphRunState } from '../../graph-runner/runner.js';
import { lastJsonObject } from '../../graph-runner/runner-primitives.js';
import type { RunStep } from '../../self-implement/run-step-types.js';
import { debug } from '../../debug/log.js';
import { jsonResponse } from './json-response.js';
import type { QualityResult, QualityStep } from '../../kit/quality/index.js';

const QUALITY_NAMES: readonly QualityStep[] = ['findings', 'tested', 'breaks', 'unsteady'];

/** Read only a result actually returned by a quality@1 unit, never a similar-looking node. */
function qualityResult(state: GraphRunState): { node: string; result: QualityResult | null } | null {
  const call = state.unitCalls?.slice().reverse().find(c => c.unit === 'quality' && c.version === 1);
  if (!call) return null;
  const rec = state.nodes.slice().reverse().find(n => n.nodeId === call.node);
  const output = rec && outputOf(rec);
  const result = output?.result as Partial<QualityResult> | undefined;
  if (!result || !['good', 'repair', 'unmeasured'].includes(String(result.verdict)) || typeof result.why !== 'string'
    || !Array.isArray(result.unmeasured) || !result.unmeasured.every(s => QUALITY_NAMES.includes(s)) || !result.steps
    || !QUALITY_NAMES.every(s => { const r = result.steps?.[s]; return r && ['good', 'bad', 'unmeasured'].includes(r.status) && typeof r.why === 'string' && (r.n === undefined || Number.isSafeInteger(r.n) && r.n >= 0); })) return { node: call.node, result: null };
  return { node: call.node, result: result as QualityResult };
}

export interface GraphRunFeedSummary {
  readonly runId: string;
  readonly status: GraphRunState['status'];
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly graphVersion: string | null;
  readonly quality?: { node: string; result: QualityResult | null };
}

/** The overlay's ledger (apps/pwa run-overlay.ts `RunOverlayLedger`) minus the folded stages — the PWA adds those. */
export interface GraphRunFeedLedger {
  readonly runId: string;
  readonly graphId: string;
  readonly graphVersion: string | null;
  readonly status: GraphRunState['status'];
  readonly startedAt: string | null;
  readonly steps: RunStep[];
  readonly maps: Record<string, { done: number; total: number }>;
  readonly roads: Record<string, { road: 'api' | 'browser' | 'screen'; reason: string }>;
  readonly organRefs: Record<string, { organ: string; gen: number }>;
  readonly eventsUnreadable: boolean;
  readonly eventsMissing?: boolean;
  readonly stageLines: Record<string, Array<Record<string, unknown>>>;
  readonly graphWarnings?: GraphRunState['graphWarnings'];
  readonly quality: Array<{ node: string; result: unknown }>;
}

export interface GraphRunFeedDeps {
  readonly root?: string;
  /** Newest runs listed (absent = every run of the graph; the request may narrow it with `?limit=`). */
  readonly limit?: number;
}

const ID = '([A-Za-z0-9][A-Za-z0-9._-]*)';
const LIST_RE = new RegExp(`^/v1/graphs/${ID}/run-feed$`);
const RUN_RE = new RegExp(`^/v1/graphs/${ID}/run-feed/${ID}$`);
const ORGAN_RUN_RE = /^organ:([a-z][a-z0-9-]*)#g(\d+)$/u;

export function isGraphRunFeedRoute(pathname: string): boolean {
  return LIST_RE.test(pathname) || RUN_RE.test(pathname);
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const seqOfEventId = (eventId: string): number | null => {
  const n = Number(eventId.split(':').at(-1));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

function outputOf(rec: GraphRunState['nodes'][number]): Record<string, unknown> | undefined {
  return lastJsonObject(rec.output) ?? (rec.output && typeof rec.output === 'object' && !Array.isArray(rec.output) ? rec.output as Record<string, unknown> : undefined);
}

/** Pure: newest-first summaries of one graph's runs. */
export function graphRunFeedList(runs: readonly GraphRunState[], graphId: string, limit?: number): GraphRunFeedSummary[] {
  return runs.filter((r) => r.graphId === graphId)
    .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? '') || b.runId.localeCompare(a.runId))
    .slice(0, limit === undefined ? undefined : Math.max(1, limit))
    .map((r) => ({ runId: r.runId, status: r.status, startedAt: r.startedAt ?? null, finishedAt: r.finishedAt ?? null,
      graphVersion: r.graphExtensionLedger?.graphHash ?? null, ...(qualityResult(r) ? { quality: qualityResult(r)! } : {}) }));
}

/** Pure: (run state, run event ledger) → the overlay ledger. Seqs are the ledger's own; state facts sit at their event seq. */
export function graphRunFeedLedger(state: GraphRunState, events: readonly GraphEvent[], eventsUnreadable = false): GraphRunFeedLedger {
  const steps: RunStep[] = [];
  const recordsBy = new Map<string, GraphRunState['nodes']>();
  for (const rec of state.nodes) recordsBy.set(rec.nodeId, [...(recordsBy.get(rec.nodeId) ?? []), rec]);
  const leaves = new Map<string, number>();
  const sorted = [...events].sort((a, b) => a.sequence - b.sequence);
  for (const e of sorted) {
    const node = str(e.data?.nodeId) ?? str(e.source.nodeId);
    if (!node) continue;
    const ts = e.emittedAt;
    if (e.type === 'node-arrival') {
      const visit = typeof e.data?.visit === 'number' && e.data.visit > 0 ? e.data.visit : 1;
      steps.push({ seq: e.sequence, ts, type: 'node-enter', node, visit });
    } else if (e.type === 'node-leave') {
      const n = leaves.get(node) ?? 0;
      leaves.set(node, n + 1);
      const rec = recordsBy.get(node)?.[n];
      // The routed word (rework · ok · needs-human …) is the node's own declared outcome in its record; the leave line
      // carries ok/fail (or why the visit ended: budget-exceeded …).
      const declared = rec ? str(outputOf(rec)?.outcome) : null;
      const outcome = declared ?? str(e.data?.outcome) ?? str(e.data?.reason) ?? (rec ? (rec.ok ? 'pass' : 'fail') : null);
      if (!outcome) continue;
      const reason = str(e.data?.reason);
      steps.push({ seq: e.sequence, ts, type: 'node-exit', node, outcome, ...(reason && reason !== outcome ? { reason } : {}) });
      // Visit diagnostics explain the stop; lifecycle markers are not diagnostics.
      const diagnosticReason = str(rec?.reason) ?? str(rec?.error) ?? str(rec ? outputOf(rec)?.reason : null)
        ?? (reason && !['terminal', 'no-outgoing-edge'].includes(reason) ? reason : null);
      const step = steps[steps.length - 1]!;
      if (diagnosticReason && (diagnosticReason !== outcome || !str(e.data?.outcome))) Object.assign(step, { reason: diagnosticReason });
      else delete (step as { reason?: string }).reason;
      const next = str(e.data?.nextNodeId);
      if (next) steps.push({ seq: e.sequence, ts, type: 'edge-taken', from: node, to: next, via: 'outcome' });
    }
  }
  // Run-scoped ARG facts kept on the state (their eventId carries the ledger sequence they belong to).
  const lastSeq = sorted.at(-1)?.sequence ?? 0;
  const seqAt = (at: string | undefined): number => {
    if (!at) return lastSeq;
    let s = 0;
    for (const e of sorted) { if (e.emittedAt <= at) s = e.sequence; else break; }
    return s;
  };
  for (const g of state.growthEvents ?? []) {
    if (g.phase !== 'applied' || !g.nodeId) continue;
    steps.push({ seq: seqAt(g.at), ts: g.at, type: 'node-added', node: g.nodeId, kind: g.kind ?? 'agent', decider: 'growth', reason: g.reason ?? `${g.from} → ${g.outcome}` });
  }
  for (const r of state.adaptiveRewiredEdges ?? []) {
    const seq = seqOfEventId(r.eventId) ?? lastSeq;
    steps.push({ seq, ts: sorted.find((e) => e.sequence === seq)?.emittedAt ?? '', type: 'edge-rerouted', from: r.from, outcome: r.on, to: r.to, was: r.previousTo, decider: r.subscriberId, reason: r.rationale });
  }
  for (const s of state.adaptiveSkippedNodes ?? []) {
    const seq = seqOfEventId(s.eventId) ?? lastSeq;
    steps.push({ seq, ts: sorted.find((e) => e.sequence === seq)?.emittedAt ?? '', type: 'node-skipped', node: s.nodeId, reason: s.rationale });
  }
  // stable: same-seq exit stays before its edge; state facts after the ledger lines of their seq
  const order = new Map(steps.map((s, i) => [s, i] as const));
  steps.sort((a, b) => a.seq - b.seq || order.get(a)! - order.get(b)!);

  const maps: Record<string, { done: number; total: number }> = {};
  const roads: GraphRunFeedLedger['roads'] = {};
  const organRefs: Record<string, { organ: string; gen: number }> = {};
  const stageLines: Record<string, Array<Record<string, unknown>>> = {};
  for (const e of sorted) {
    if (e.type !== 'stage.event' || !e.source.nodeId || typeof e.data?.type !== 'string') continue;
    (stageLines[e.source.nodeId] ??= []).push({ ...e.data, organ: state.runId, gen: 1, seq: e.sequence, at: e.emittedAt });
  }
  for (const rec of state.nodes) {
    const out = outputOf(rec);
    const ev = out?.evidence && typeof out.evidence === 'object' ? out.evidence as Record<string, unknown> : null;
    delete roads[rec.nodeId];
    const road = ev?.road && typeof ev.road === 'object' ? ev.road as Record<string, unknown> : null;
    if (road && (road.road === 'api' || road.road === 'browser' || road.road === 'screen') && typeof road.reason === 'string')
      roads[rec.nodeId] = { road: road.road, reason: road.reason };
    if (ev && typeof ev.totalItems === 'number' && typeof ev.doneCount === 'number') maps[rec.nodeId] = { done: ev.doneCount, total: ev.totalItems };
    if (ev && typeof ev.organ === 'string' && typeof ev.generation === 'number') organRefs[rec.nodeId] = { organ: ev.organ, gen: ev.generation };
  }
  for (const call of state.unitCalls ?? []) {
    const m = ORGAN_RUN_RE.exec(call.childRunId);
    if (m) organRefs[call.node] = { organ: m[1]!, gen: Number(m[2]) };
  }
  // Only recorded quality@1 calls qualify; a failed/missing node output stays unavailable.
  const qualityNodes = [...new Set((state.unitCalls ?? []).filter(call => call.unit === 'quality' && call.version === 1).map(call => call.node))];
  const quality = qualityNodes.map(node => {
    const record = [...state.nodes].reverse().find(rec => rec.nodeId === node);
    return { node, result: record ? outputOf(record)?.result ?? null : null };
  });
  return {
    runId: state.runId, graphId: state.graphId, graphVersion: state.graphExtensionLedger?.graphHash ?? null, status: state.status,
    startedAt: state.startedAt ?? null, steps, maps, roads, organRefs, eventsUnreadable, stageLines, quality,
    ...(state.graphWarnings?.length ? { graphWarnings: state.graphWarnings } : {}),
  };
}

/** GET /v1/graphs/<id>/run-feed[/<runId>] — the caller applies the operator gate first. Null = not this door. */
export function handleGraphRunFeed(method: string, pathname: string, deps: GraphRunFeedDeps = {}, search = ''): Response | null {
  const list = LIST_RE.exec(pathname);
  const one = list ? null : RUN_RE.exec(pathname);
  if (!list && !one) return null;
  if (method !== 'GET') return jsonResponse({ error: 'method-not-allowed' }, 405);
  const root = deps.root ?? effectiveInstanceRoot();
  if (list) {
    const { runs, unreadable } = lookupGraphRuns(root, { graphId: list[1]! });
    const asked = Number(new URLSearchParams(search).get('limit'));
    const out = graphRunFeedList(runs, list[1]!, deps.limit ?? (Number.isSafeInteger(asked) && asked > 0 ? asked : undefined));
    debug.log('nexus.run-feed', 'list', { graphId: list[1], runs: out.length, unreadable });
    return jsonResponse({ id: list[1], runs: out, unreadable });
  }
  const [, graphId, runId] = one!;
  let state: GraphRunState;
  try { state = readGraphRun(graphId!, runId!, root); } catch (error) {
    const missing = error != null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT';
    debug.log('nexus.run-feed', missing ? 'not-found' : 'unreadable', { graphId, runId });
    return jsonResponse({ error: missing ? 'not-found' : 'unreadable', id: graphId, runId }, missing ? 404 : 500);
  }
  if (state.graphId !== graphId) return jsonResponse({ error: 'not-found', id: graphId, runId }, 404);
  let events: GraphEvent[] = [];
  let unreadable = false;
  let missing = false;
  try { events = readRequiredGraphRunEvents(graphRunEventLedgerPath(root, graphId!, runId!)); }
  catch (error) {
    if (error != null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') missing = true;
    else unreadable = true;
  }
  const ledger = { ...graphRunFeedLedger(state, events, unreadable), eventsMissing: missing };
  debug.log('nexus.run-feed', 'run', { graphId, runId, steps: ledger.steps.length, eventsUnreadable: unreadable, eventsMissing: missing });
  return jsonResponse({ id: graphId, ledger });
}

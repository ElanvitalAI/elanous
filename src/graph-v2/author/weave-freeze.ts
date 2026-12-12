// WEAVE-FREEZE-APPEND (0.4.13 P1 · 내부 문서 `WEAVE-DYNAMIC-ELAN` §2a·§2b·§2c) — «이번 것을 정본으로 굳히기».
//
// S: during a run an ARG supervisor may add nodes and reroute edges (run ledger steps `node-added` · `edge-rerouted` ·
//    RunStep in src/self-implement/run-step-types.ts). They live only in the run-local version (§2a ①: the run keeps its
//    own version hash; graph.yaml is never touched by a run).
// C: a good adaptation is lost when the run ends; an automatic write-back would let a supervisor rewrite the canon.
// Q: how does the run's growth come back to the weave — visibly, idempotently, scoped, and only by a person's hand?
// A: runLocalWeave() folds the append events into the run-local v2 doc (one eventId = one change · a replay is
//    `already-appended`) → freezeStrip() = «이 런에서 생긴 변경 N» (run-local − canon) → three choices:
//    once (default · nothing changes) · discard (tombstone: the same change is flagged on later runs) · freeze = a
//    PROPOSAL through the CANVAS-EDIT-DIFF gate (apply checks ⊕ a freeze scope lock: only the appended nodes and the
//    edges the events named) — applyFreeze() applies it only for a person (대표 §9-2 recommendation · supervisors 0),
//    one ledger row whose why carries `promoted_from: [runId]`.
//
// 세 얼굴: 관측 = one category `weave.freeze { runId, changes, choice }` (debug line per choice) ⊕ the apply ledger row /
//          판단 근거 = the append events ⊕ the apply checks ⊕ the scope lock / 수복과 인계 = a refused proposal says why
//          (check id · path); a discard leaves a tombstone so the next run's identical change is shown as discarded.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse, parseDocument } from 'yaml';
import { debug } from '../../debug/log.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import type { RunStep } from '../../self-implement/run-step-types.js';
import { applyCanvasEdit, DEFAULT_APPLY_CHECKS, diffGraphV2, type ApplyHistoryOptions, type ApplyIssue, type CanvasApplyResult } from './apply-history.js';

type NodeAdded = Extract<RunStep, { type: 'node-added' }>;
type EdgeRerouted = Extract<RunStep, { type: 'edge-rerouted' }>;

/** One ARG append event as the run ledger carries it, with its idempotency key (graphId, runId, eventId). */
export interface WeaveAppendEvent {
  readonly graphId: string;
  readonly runId: string;
  readonly eventId: string;
  readonly step: NodeAdded | EdgeRerouted;
}

/** The run ledger's step list (ARG «V» data contract · RunStep) → append events. The idempotency key is the step's
 *  trigger event id when it carries one (`trigger: "<id>"` or `{ eventId }`), else its ledger seq. Other step types
 *  (priority · unit expand/collapse) are views, not structure — skipped. */
export function appendEventsFromRunSteps(graphId: string, runId: string, steps: readonly RunStep[]): WeaveAppendEvent[] {
  const out: WeaveAppendEvent[] = [];
  for (const step of steps) {
    if (step.type !== 'node-added' && step.type !== 'edge-rerouted') continue;
    const trigger: unknown = 'trigger' in step ? step.trigger : undefined;
    const eventId = typeof trigger === 'string' && trigger ? trigger
      : trigger && typeof trigger === 'object' && typeof (trigger as { eventId?: unknown }).eventId === 'string' ? (trigger as { eventId: string }).eventId
      : `seq-${step.seq}`;
    out.push({ graphId, runId, eventId, step });
  }
  return out;
}

export type FreezeChange =
  | { readonly kind: 'node-added'; readonly eventId: string; readonly node: string; readonly type: string; readonly reason: string; readonly by: string }
  /** `was: ''` = a new edge (no previous target). Outcome '' = the plain `to` edge. */
  | { readonly kind: 'edge-rerouted'; readonly eventId: string; readonly from: string; readonly outcome: string; readonly was: string; readonly to: string; readonly reason: string; readonly by: string };

export interface RunLocalWeave {
  readonly graphId: string;
  readonly runId: string;
  readonly canonYaml: string;
  readonly runLocalYaml: string;
  readonly changes: readonly FreezeChange[];
  /** Events delivered again with the same eventId (applied once). */
  readonly alreadyAppended: readonly string[];
  /** Events refused while folding (another run · another graph · a target that does not exist …). */
  readonly refused: readonly { readonly eventId: string; readonly reason: string }[];
}

type Doc = { nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>>; graph?: { id?: unknown } } & Record<string, unknown>;

function docOf(yaml: string): Doc {
  const doc = parse(yaml) as Doc | null;
  if (!doc || !Array.isArray(doc.nodes) || !Array.isArray(doc.edges)) throw new Error('weave-freeze: a graph/v2 doc with nodes and edges is required');
  return doc;
}

export function weaveIdOf(yaml: string): string {
  const id = docOf(yaml).graph?.id;
  if (typeof id !== 'string' || !id) throw new Error('weave-freeze: graph.id missing');
  return id;
}

/** Edge triples (from · outcome · to) — plain `to` = outcome '', a map edge = one triple per outcome. */
function triples(edges: readonly Record<string, unknown>[]): Array<{ from: string; outcome: string; to: string }> {
  const out: Array<{ from: string; outcome: string; to: string }> = [];
  for (const edge of edges) {
    const from = String(edge.from);
    if (typeof edge.to === 'string') out.push({ from, outcome: '', to: edge.to });
    if (edge.map && typeof edge.map === 'object') for (const [outcome, to] of Object.entries(edge.map as Record<string, unknown>)) out.push({ from, outcome, to: String(to) });
  }
  return out;
}

function reroute(doc: Doc, change: Extract<FreezeChange, { kind: 'edge-rerouted' }>): string | null {
  const ids = new Set(doc.nodes.map((n) => String(n.id)));
  const terminals = new Set(Array.isArray(doc.terminal) ? (doc.terminal as unknown[]).map(String) : []);
  if (!ids.has(change.from)) return `no node ${change.from}`;
  if (!ids.has(change.to) && !terminals.has(change.to)) return `no target ${change.to}`;
  if (change.outcome === '') {
    const edge = doc.edges.find((e) => e.from === change.from && typeof e.to === 'string');
    if (change.was === '') { if (edge) return `${change.from} already has a plain edge`; doc.edges.push({ from: change.from, to: change.to }); return null; }
    if (!edge || edge.to !== change.was) return `${change.from} → ${change.was} is not in the run-local weave`;
    edge.to = change.to;
    return null;
  }
  const edge = doc.edges.find((e) => e.from === change.from && e.map && typeof e.map === 'object');
  const map = edge?.map as Record<string, unknown> | undefined;
  if (change.was === '') {
    if (map && change.outcome in map) return `${change.from}:${change.outcome} already routed`;
    if (map) map[change.outcome] = change.to; else doc.edges.push({ from: change.from, on: 'outcome', map: { [change.outcome]: change.to } });
    return null;
  }
  if (!map || map[change.outcome] !== change.was) return `${change.from}:${change.outcome} → ${change.was} is not in the run-local weave`;
  map[change.outcome] = change.to;
  return null;
}

/** Fold the run's append events into its run-local weave. Same eventId twice = one change (`already-appended`). */
export function runLocalWeave(canonYaml: string, runId: string, events: readonly WeaveAppendEvent[]): RunLocalWeave {
  const graphId = weaveIdOf(canonYaml);
  const doc = docOf(canonYaml);
  const seen = new Map<string, string>();
  const changes: FreezeChange[] = [];
  const alreadyAppended: string[] = [];
  const refused: Array<{ eventId: string; reason: string }> = [];
  for (const event of events) {
    if (event.graphId !== graphId || event.runId !== runId) { refused.push({ eventId: event.eventId, reason: `event of ${event.graphId}/${event.runId}` }); continue; }
    const identity = JSON.stringify(event.step.type === 'node-added'
      ? { t: event.step.type, node: event.step.node, kind: event.step.kind }
      : { t: event.step.type, from: event.step.from, outcome: event.step.outcome, was: event.step.was, to: event.step.to });
    const prior = seen.get(event.eventId);
    if (prior !== undefined) {
      if (prior !== identity) refused.push({ eventId: event.eventId, reason: 'append identity conflict: the same eventId carries a different change' });
      else alreadyAppended.push(event.eventId);
      continue;
    }
    const step = event.step;
    if (step.type === 'node-added') {
      if (doc.nodes.some((n) => n.id === step.node)) { refused.push({ eventId: event.eventId, reason: `node ${step.node} already exists` }); continue; }
      doc.nodes.push({ id: step.node, type: step.kind });
      changes.push({ kind: 'node-added', eventId: event.eventId, node: step.node, type: step.kind, reason: step.reason, by: step.decider });
    } else {
      const change: FreezeChange = { kind: 'edge-rerouted', eventId: event.eventId, from: step.from, outcome: step.outcome, was: step.was, to: step.to, reason: step.reason, by: step.decider };
      const problem = reroute(doc, change);
      if (problem) { refused.push({ eventId: event.eventId, reason: problem }); continue; }
      changes.push(change);
    }
    seen.set(event.eventId, identity);
  }
  // Only nodes/edges are rewritten — every other key (and its comments) stays as the canon text has it.
  const text = parseDocument(canonYaml);
  text.set('nodes', text.createNode(doc.nodes));
  text.set('edges', text.createNode(doc.edges));
  return { graphId, runId, canonYaml, runLocalYaml: changes.length ? text.toString({ lineWidth: 0 }) : canonYaml, changes, alreadyAppended, refused };
}

// ── tombstones (discard) ──────────────────────────────────────────────────────────────────────────────────────────

const tombstonePath = (opts: ApplyHistoryOptions) => join(opts.root ?? effectiveInstanceRoot(), 'weave-freeze', 'tombstones.jsonl');
/** The change without its event id / reason — what «the same change on a later run» means. */
export function changeSignature(graphId: string, change: FreezeChange): string {
  return JSON.stringify(change.kind === 'node-added' ? [graphId, change.kind, change.node, change.type] : [graphId, change.kind, change.from, change.outcome, change.was, change.to]);
}
function readTombstones(opts: ApplyHistoryOptions): Set<string> {
  const path = tombstonePath(opts);
  if (!existsSync(path)) return new Set();
  const out = new Set<string>();
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    try { if (line.trim()) out.add((JSON.parse(line) as { signature: string }).signature); } catch { /* skip */ }
  }
  return out;
}

// ── strip · choices ───────────────────────────────────────────────────────────────────────────────────────────────

export interface FreezeStrip {
  readonly graphId: string;
  readonly runId: string;
  readonly title: string;
  readonly changes: readonly (FreezeChange & { readonly discardedBefore: boolean })[];
  readonly choices: readonly ['once', 'freeze', 'discard'];
  readonly defaultChoice: 'once';
}

/** The run-end strip «이 런에서 생긴 변경 N» — null when the run changed nothing. */
export function freezeStrip(local: RunLocalWeave, opts: ApplyHistoryOptions = {}): FreezeStrip | null {
  if (!local.changes.length) return null;
  const tombs = readTombstones(opts);
  return {
    graphId: local.graphId, runId: local.runId, title: `이 런에서 생긴 변경 ${local.changes.length}`,
    changes: local.changes.map((c) => ({ ...c, discardedBefore: tombs.has(changeSignature(local.graphId, c)) })),
    choices: ['once', 'freeze', 'discard'], defaultChoice: 'once',
  };
}

const observe = (choice: string, local: RunLocalWeave, extra: Record<string, unknown> = {}) =>
  debug.log('weave.freeze', choice, { runId: local.runId, graphId: local.graphId, changes: local.changes.length, choice, ...extra });

/** [이번만] — nothing changes (observation only). */
export function chooseOnce(local: RunLocalWeave): { readonly choice: 'once' } {
  observe('once', local);
  return { choice: 'once' };
}

/** [버리기] — a tombstone per change so a later run's identical change shows as discarded. The canon is untouched. */
export function chooseDiscard(local: RunLocalWeave, by: string, opts: ApplyHistoryOptions = {}): { readonly choice: 'discard'; readonly tombstones: number } {
  const path = tombstonePath(opts);
  mkdirSync(dirname(path), { recursive: true });
  const at = (opts.now ?? (() => new Date().toISOString()))();
  for (const change of local.changes) appendFileSync(path, `${JSON.stringify({ signature: changeSignature(local.graphId, change), runId: local.runId, eventId: change.eventId, by, at })}\n`);
  observe('discard', local, { tombstones: local.changes.length });
  return { choice: 'discard', tombstones: local.changes.length };
}

export interface FreezeProposal {
  readonly choice: 'freeze';
  readonly graphId: string;
  readonly runId: string;
  readonly baseYaml: string;
  readonly nextYaml: string;
  readonly issues: readonly ApplyIssue[];
  /** True when the apply checks and the scope lock pass — the [적용] button is enabled for a person. */
  readonly applicable: boolean;
}

/** Freeze scope lock: next may differ from canon only by the appended nodes and the edges the events named. */
export function checkFreezeScope(local: RunLocalWeave, nextYaml: string): ApplyIssue[] {
  const issues: ApplyIssue[] = [];
  const key = (t: { from: string; outcome: string; to: string }) => `${t.from}\u0000${t.outcome}\u0000${t.to}`;
  const canon = docOf(local.canonYaml); const next = docOf(nextYaml);
  const appended = new Set(local.changes.filter((c) => c.kind === 'node-added').map((c) => (c as { node: string }).node));
  for (const key of new Set([...Object.keys(canon), ...Object.keys(next)])) {
    if (key === 'nodes' || key === 'edges') continue;
    if (JSON.stringify(canon[key]) !== JSON.stringify(next[key])) issues.push({ check: 'freeze-scope', path: key, message: `${key} changed — a freeze carries only the run's appended nodes and edges` });
  }
  const canonNodes = new Map(canon.nodes.map((n) => [String(n.id), JSON.stringify(n)]));
  const nextNodes = new Map(next.nodes.map((n) => [String(n.id), JSON.stringify(n)]));
  for (const [id, body] of canonNodes) {
    if (!nextNodes.has(id)) issues.push({ check: 'freeze-scope', path: `nodes[${id}]`, message: 'a freeze never removes a canon node' });
    else if (nextNodes.get(id) !== body) issues.push({ check: 'freeze-scope', path: `nodes[${id}]`, message: 'a freeze never edits a canon node' });
  }
  for (const id of nextNodes.keys()) if (!canonNodes.has(id) && !appended.has(id)) issues.push({ check: 'freeze-scope', path: `nodes[${id}]`, message: 'not a node this run appended' });
  // Exactly what the events named: the rerouted slot (from · outcome) AND its new target; an appended node exactly as added.
  const reroutes = local.changes.filter((c): c is Extract<FreezeChange, { kind: 'edge-rerouted' }> => c.kind === 'edge-rerouted');
  const named = new Set(reroutes.map((c) => `${c.from}\u0000${c.outcome}`));
  const namedTarget = new Set(reroutes.map((c) => key({ from: c.from, outcome: c.outcome, to: c.to })));
  const addedBody = new Map(local.changes.filter((c): c is Extract<FreezeChange, { kind: 'node-added' }> => c.kind === 'node-added').map((c) => [c.node, JSON.stringify({ id: c.node, type: c.type })]));
  for (const [id, body] of nextNodes) if (addedBody.has(id) && addedBody.get(id) !== body) issues.push({ check: 'freeze-scope', path: `nodes[${id}]`, message: 'an appended node differs from what the run added' });
  const before = new Set(triples(canon.edges).map(key)); const after = new Set(triples(next.edges).map(key));
  for (const t of triples(next.edges)) {
    if (before.has(key(t))) continue;
    if (namedTarget.has(key(t))) continue;
    issues.push({ check: 'freeze-scope', path: `edges[${t.from}:${t.outcome || 'to'}]`, message: 'an edge the run did not add or reroute' });
  }
  for (const t of triples(canon.edges)) {
    if (after.has(key(t)) || named.has(`${t.from}\u0000${t.outcome}`)) continue;
    issues.push({ check: 'freeze-scope', path: `edges[${t.from}:${t.outcome || 'to'}]`, message: 'a canon edge the run did not reroute is missing' });
  }
  return issues;
}

/** [굳히기] — a PROPOSAL through the CANVAS-EDIT-DIFF gate (apply checks ⊕ freeze scope lock). Nothing is applied here.
 *  The proposal is always the run-local weave folded from the events; a run whose fold refused any event (identity
 *  conflict · another run · a missing target) is partial and is not proposed. */
export function chooseFreeze(local: RunLocalWeave): FreezeProposal {
  return proposeFreeze(local, local.runLocalYaml);
}

/** The checks for a candidate next text (exported for tests that tamper with it — production passes the run-local text). */
export function proposeFreeze(local: RunLocalWeave, nextYaml: string): FreezeProposal {
  const diff = diffGraphV2(parse(local.canonYaml), parse(nextYaml));
  const ctx = { graphId: local.graphId, baseYaml: local.canonYaml, nextYaml, diff };
  const partial: ApplyIssue[] = local.refused.map((r) => ({ check: 'freeze-events', path: r.eventId, message: `run is partial — ${r.reason}` }));
  const issues = [...partial, ...checkFreezeScope(local, nextYaml), ...DEFAULT_APPLY_CHECKS.flatMap((check) => check.run(ctx))];
  observe('freeze', local, { proposed: true, applicable: issues.length === 0, issues: issues.length });
  return { choice: 'freeze', graphId: local.graphId, runId: local.runId, baseYaml: local.canonYaml, nextYaml, issues, applicable: issues.length === 0 };
}

export type FreezeActor = { readonly kind: 'person'; readonly id: string } | { readonly kind: 'elan' | 'supervisor'; readonly id: string };

export type ApplyFreezeResult =
  | { readonly ok: true; readonly apply: Extract<CanvasApplyResult, { ok: true; changed: true }> }
  | { readonly ok: false; readonly error: 'person_only' | 'not_applicable' | 'apply_failed'; readonly detail: string };

/** [적용] — a person only (대표 §9-2: freeze apply = the weave owner). One ledger row with `promoted_from: [runId]`.
 *  The proposal is re-derived here from the run's events (never trusted from the caller): a proposal object whose
 *  text differs from the run-local fold is refused. */
export function applyFreeze(local: RunLocalWeave, offered: Pick<FreezeProposal, 'nextYaml'>, actor: FreezeActor, why: string, opts: ApplyHistoryOptions = {}): ApplyFreezeResult {
  if (actor.kind !== 'person') return { ok: false, error: 'person_only', detail: `freeze apply is a person's action — ${actor.kind} ${actor.id} may only propose` };
  const proposal = chooseFreeze(local);
  if (offered.nextYaml !== proposal.nextYaml) return { ok: false, error: 'not_applicable', detail: 'the offered proposal is not the run-local fold of this run' };
  if (!proposal.applicable) return { ok: false, error: 'not_applicable', detail: proposal.issues.map((i) => `${i.check}: ${i.message}`).join(' · ') };
  const apply = applyCanvasEdit({ baseYaml: proposal.baseYaml, nextYaml: proposal.nextYaml, by: `person:${actor.id}`, why: `${why} · promoted_from: [${proposal.runId}]` }, opts);
  if (!apply.ok || !apply.changed) return { ok: false, error: 'apply_failed', detail: apply.ok ? 'no execution change' : ('detail' in apply ? apply.detail : apply.issues.map((i) => i.message).join(' · ')) };
  debug.log('weave.freeze', 'applied', { runId: proposal.runId, graphId: proposal.graphId, choice: 'freeze', toHash: apply.hash, by: actor.id });
  return { ok: true, apply };
}

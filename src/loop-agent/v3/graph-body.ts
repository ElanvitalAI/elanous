// LOOP-AGENT-DEMOTE (대표 11-29 10:5x «책임지는 사람이 아무도 없다는 건 많다는 것» · LOOP-GRAPH-CORE D17·D18) — a demoted loop
// agent is a GRAPH, not an agent.
//
// S: 15 loop agents were registered; 8 failed the admission tests (KPI that does not change behaviour · action ladder ≤ 1 ·
//    no authority needed · the same outcome already kept by another unit). Each still had an identity (agent.yaml soul · voice ·
//    memory hooks · level ladder · its own L0 escalation), so one outcome had two «owners» and in practice none.
// C: D18 — identity lives in ONE place (agent.yaml v3) and only for the supervisors that stay; a graph names its supervisor
//    with `supervisors:` and never repeats the identity. A demoted unit keeps only what is deterministic: its body (the
//    sensor + its reversible actions) and its numbers.
// A: `graphs/triggers/<graph>.yaml` with its own `loop:` head (trigger · owner · goal · failure — no `from_agent`), a
//    `supervisors:` primary that names the owner loop agent (whose agent.yaml `supervises:` names this graph and the KPI it
//    keeps), and a `body:` block (the body id/kind · subject · KPI · rights · policies). This module is the ONE shared door
//    that runs any such graph (`eln loop body <graph> tick`): no per-graph TS, no soul, no voice, no lesson learning.
//
// 세 얼굴: 관측 = the tick report → <stateRoot>/loop-agents/<body id>/last-tick.json (the trigger's goal file · the owner's
//   kpi_rollup reads it) ⊕ the heartbeat loop:<body id> / 판단 근거 = the graph's `body:` numbers (the body reads them through
//   pv()) / 수복과 인계 = a breach lasting escalate_after_min → one card to the trigger owner (loop.owner) · an unreadable graph
//   or a missing body throws here → the trigger's goal deadline → the registry's exception card to the same owner.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { parseCard, type AgentCard } from '../card.js';
import { DEFAULT_TICK_GRAPH, type TickGraph, type TickReport } from '../runtime.js';
import { createWorkerWatchBody, liveWorkerWatchDeps, parseWorkersTarget, type WorkersTarget, type WorkerWatchDeps } from './worker-watch-kind.js';
import type { AgentBody, AgentPorts } from '../runtime.js';

const ID_RE = /^[a-z][a-z0-9-]{0,62}$/u;
const REF_RE = /^loop:([a-z][a-z0-9-]*)@([1-9]\d*)$/u;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export const triggersRoot = (root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'triggers');

export interface GraphBody {
  readonly workers?: WorkersTarget;
  /** the trigger graph id (graphs/triggers/<graphId>.yaml) */
  readonly graphId: string;
  readonly file: string;
  /** the body's kind (`<id>.observe` → src/loop-agent/bodies/<id>.ts · or a shared body kind such as fleet-audit.observe) */
  readonly kind: string;
  /** the owner loop agent (the `supervisors:` primary) — its agent.yaml `supervises:` names this graph */
  readonly owner: { readonly agent: string; readonly version: number };
  /** the v2-shell card the body runs under (no soul · no voice) */
  readonly card: AgentCard;
}

/** Read and validate a demoted graph's `body:` block. Throws with the reason (the registry's goal deadline reports it). */
export function readGraphBody(graphId: string, dir = triggersRoot()): GraphBody {
  if (!ID_RE.test(graphId)) throw new Error(`graph body: ${JSON.stringify(graphId)} is not a graph id`);
  const file = join(dir, `${graphId}.yaml`);
  if (!existsSync(file)) throw new Error(`graph body ${graphId}: no ${file}`);
  const doc = readGraphFile(file) as unknown;
  if (!isObj(doc) || doc.graph_id !== graphId) throw new Error(`graph body ${graphId}: graph_id ≠ file name`);
  const loop = isObj(doc.loop) ? doc.loop : {};
  if (loop.from_agent !== undefined) throw new Error(`graph body ${graphId}: a from_agent shim is a loop agent, not a graph body`);
  const owner = typeof loop.owner === 'string' ? loop.owner.toUpperCase() : '';
  if (!/^[A-Z][A-Z0-9_-]{0,63}$/u.test(owner)) throw new Error(`graph body ${graphId}: loop.owner (the escalation seat) is required`);
  const sups = Array.isArray(doc.supervisors) ? doc.supervisors.filter(isObj) : [];
  const primary = sups.filter(s => s.role === 'primary');
  const m = primary.length === 1 && typeof primary[0]!.ref === 'string' ? REF_RE.exec(primary[0]!.ref) : null;
  if (!m) throw new Error(`graph body ${graphId}: supervisors: needs exactly one primary loop:<id>@N (the owner supervisor)`);
  const b = isObj(doc.body) ? doc.body : null;
  if (!b) throw new Error(`graph body ${graphId}: no body: block`);
  const id = typeof b.id === 'string' ? b.id : '';
  if (!ID_RE.test(id)) throw new Error(`graph body ${graphId}: body.id is required (the state home loop-agents/<id>)`);
  const kind = typeof b.kind === 'string' ? b.kind : '';
  if (!kind) throw new Error(`graph body ${graphId}: body.kind is required`);
  for (const k of ['soul', 'voice', 'memory', 'levels', 'identity', 'wake']) {
    if (b[k] !== undefined) throw new Error(`graph body ${graphId}: body.${k} is identity — a demoted graph has none (D18: identity only in agent.yaml)`);
  }
  // the v2-shell card shape (src/loop-agent/card.ts parseCard) — the L0 is the trigger owner, the voice is off
  const card = parseCard(JSON.stringify({
    runtime: 'v2', id, address: typeof b.address === 'string' ? b.address : id.toUpperCase(), supervisor: owner,
    soul: { name: typeof loop.title === 'string' ? loop.title.split(' — ')[0]!.replace(` (${id})`, '').trim() || id : id }, // the line prefix «[name]» as before
    subject: b.subject, goal: b.goal, kpi: b.kpi, done_when: b.done_when, rights: b.rights,
    heartbeat_every_min: b.heartbeat_every_min, escalate_after_min: b.escalate_after_min,
    voice: { per_hour_max: 0, role: 'coordinator' }, policies: b.policies,
  }), '', `graph body ${graphId}`);
  return { graphId, file, kind, owner: { agent: m[1]!, version: Number(m[2]) }, card,
    ...(b.workers === undefined ? {} : { workers: parseWorkersTarget(b.workers) }) };
}

/** The demoted tick: the shell's default step graph without the learn step (lesson learning is the owner supervisor's memory) —
 *  derived from DEFAULT_TICK_GRAPH so the step order has one definition (every edge into learn goes to learn's own next). */
export function withoutLearn(base: TickGraph): TickGraph {
  const drop = new Set(base.nodes.filter(n => n.step === 'learn').map(n => n.node_id));
  const after = (id: string): string => { let cur = id; for (let i = 0; i < 10 && drop.has(cur); i++) cur = base.edges.find(e => e.from === cur)?.map.ok ?? cur; return cur; };
  return {
    entry: after(base.entry), terminal: base.terminal,
    nodes: base.nodes.filter(n => !drop.has(n.node_id)),
    edges: base.edges.filter(e => !drop.has(e.from)).map(e => ({ from: e.from, map: Object.fromEntries(Object.entries(e.map).map(([k, v]) => [k, after(v)])) })),
  };
}

/** `eln loop body <graph> tick` — run one tick of a demoted graph body and write its goal file. */
export async function graphBodyTick(graphId: string, opts: { stateRoot?: string; dir?: string; now?: Date; body?: AgentBody; ports?: AgentPorts; workerWatch?: WorkerWatchDeps } = {}): Promise<{ gb: GraphBody; report: TickReport }> {
  const gb = readGraphBody(graphId, opts.dir);
  const { liveStateRoot, livePorts } = await import('../live.js');
  const { loadBodyForKind } = await import('../registry.js');
  const { tickAgent } = await import('../runtime.js');
  const { agentHome, rotateCaseLedger } = await import('../memory.js');
  const stateRoot = opts.stateRoot ?? liveStateRoot();
  const now = opts.now ?? new Date();
  const live = opts.ports ? null : livePorts(gb.card, { stateRoot, llm: false });
  const ports = opts.ports ?? live!;
  try {
    const rotateMb = gb.card.policies?.cases_rotate_mb;
    if (rotateMb !== undefined) rotateCaseLedger(ports.memory.root, rotateMb * 1_048_576);
    const base: AgentBody = gb.workers
      ? { observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} }
      : opts.body ?? await loadBodyForKind(gb.kind, { stateRoot, card: gb.card });
    const watch = gb.workers ? createWorkerWatchBody(base, gb.workers, opts.workerWatch ?? liveWorkerWatchDeps(gb.card, ports, stateRoot)) : null;
    const body: AgentBody = watch ? { ...watch, async observe(ctx) {
      const observation = await watch.observe(ctx);
      return { ...observation, kpi: observation.subjects.length };
    } } : base;
    const report = await tickAgent(gb.card, body, ports, now, { graph: GRAPH_BODY_TICK, ...(gb.card.policies ? { policies: gb.card.policies } : {}) });
    mkdirSync(agentHome(stateRoot, gb.card.id), { recursive: true });
    writeFileSync(join(agentHome(stateRoot, gb.card.id), 'last-tick.json'), JSON.stringify({ ...report, graph: graphId, supervisedBy: `loop:${gb.owner.agent}@${gb.owner.version}` }));
    return { gb, report };
  } finally { live?.close(); }
}

/** The tick graph every demoted body runs (observe → act → judge → finish). */
export const GRAPH_BODY_TICK: TickGraph = withoutLearn(DEFAULT_TICK_GRAPH);

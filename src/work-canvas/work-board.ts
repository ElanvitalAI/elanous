// DESKTOP-WORK-CANVAS — the Kanban board of one organ run, folded from its organ-event@1 lines (pure · no clock but `now`).
//   columns   To do · Doing · Review · Needs you · Done (graphs/policies/work-canvas.yaml board.columns)
//   cards     one per work unit (organ.formed nodes ⊕ any node that starts without being declared)
//   owner     the department's Elan (organ.formed depts · member.joined) — or the person while a human.needed is open
//   Needs you a waiting ask is one decision (DESKTOP-HITL-CARD · src/work-canvas/hitl.ts): its card carries the decision
//             (id · options · default · deadline · tier) and is keyed by the decision id when the ask has one — the same id
//             the inline tile card, the rail badge, the OS notification, the phone push and Telegram show
//   kind      the event's nodeKind, else the node's tool through board.toolKind (marked derived), else unit (derived)
// Only the latest generation (gen) of the organ is shown: a re-formed organ starts a new board.

import { artifactRef, type OrganDept, type OrganEvent, type OrganNodeDecl } from './organ-event.js';
import type { BoardColumnId, CardStatus, NodeKind, WorkCanvasPolicy } from './work-policy.js';
import { checkItemsOf } from './elan-stage.js';

export interface BoardOwner {
  readonly kind: 'elan' | 'human' | 'agent';
  readonly id: string;
  readonly name: string;
  readonly dept: string | null;
  readonly deptLabel: string | null;
  readonly color: string;
}

export interface BoardCardLog { readonly seq: number; readonly at: string; readonly type: string; readonly text: string }

export interface BoardDecision {
  readonly id: string;
  readonly options: readonly { readonly key: string; readonly label: string }[];
  readonly default: string | null;
  readonly dueAt: string | null;
  readonly tier: string | null;
}

export interface BoardCard {
  /** The work unit id — or, while the unit waits on a decision, that decision's id (one decision, one id everywhere). */
  readonly id: string;
  /** The work unit (organ node) this card is. */
  readonly node: string;
  /** The open decision while status = needs-you and the ask was raised in the decision ledger. */
  readonly decision: BoardDecision | null;
  readonly label: string;
  readonly dept: string | null;
  readonly owner: BoardOwner;
  readonly kind: NodeKind;
  readonly kindDerived: boolean;
  readonly status: CardStatus;
  readonly column: BoardColumnId;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  readonly elapsedMs: number | null;
  /** The latest progress / done / failed note. */
  readonly note: string | null;
  /** The open question while status = needs-you. */
  readonly ask: string | null;
  readonly deps: readonly string[];
  /** Inputs: the units it waited on and the hand-offs it received. */
  readonly inputs: readonly { readonly from: string; readonly text: string; readonly artifact: string | null }[];
  /** Outputs: artifact ids it produced, in order. */
  readonly artifacts: readonly string[];
  readonly log: readonly BoardCardLog[];
  readonly lastSeq: number;
}

export type OrganEnd = 'finished' | 'failed' | 'needs-you';
/** The end a runner wrote into `organ.dissolved` («failed: …», «needs-you: …» · src/copilot/organ-bridge.ts); anything else = finished. */
export function organEnd(reason: unknown): OrganEnd {
  const word = typeof reason === 'string' ? /^(failed|needs-you):/.exec(reason)?.[1] : undefined;
  return word === 'failed' || word === 'needs-you' ? word : 'finished';
}

export interface WorkBoard {
  readonly organ: string;
  readonly gen: number;
  readonly title: string;
  readonly goal: string | null;
  readonly project: string | null;
  readonly captain: string | null;
  readonly depts: Readonly<Record<string, { label: string; color: string; elan: string | null }>>;
  readonly columns: readonly { readonly id: BoardColumnId; readonly label: string; readonly cards: readonly BoardCard[]; readonly total: number }[];
  readonly progress: { readonly done: number; readonly total: number };
  /** The organ's checklist (newest status per check · ok null = not checked yet) — the same shape as the stage's StageCheckItem. */
  readonly checks: readonly { readonly id: string; readonly label: string; readonly ok: boolean | null; readonly detail: string | null }[];
  readonly dissolved: boolean;
  /** How it ended: a run that made nothing, or stopped at a question, is not «Finished» (organEnd). */
  readonly end: OrganEnd | null;
  readonly startedAt: string | null;
  readonly lastAt: string | null;
  readonly lastSeq: number;
}

interface Mutable {
  id: string; label: string; dept: string | null; tool: string | null; kind: NodeKind | null; declared: boolean;
  status: CardStatus; startedAt: string | null; endedAt: string | null; note: string | null; ask: string | null; askWho: string | null; decision: BoardDecision | null;
  deps: string[]; inputs: { from: string; text: string; artifact: string | null }[]; artifacts: string[]; log: BoardCardLog[]; lastSeq: number;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/** The decision a `human.needed` line carries (stamped by the store · src/work-canvas/hitl.ts), or null. */
function decisionOf(e: OrganEvent): BoardDecision | null {
  const id = str(e.decisionId);
  if (!id) return null;
  const options = Array.isArray(e.options)
    ? (e.options as unknown[]).flatMap((o) => {
      const r = o && typeof o === 'object' ? (o as Record<string, unknown>) : null;
      const key = str(r?.key);
      const label = str(r?.label);
      return key && label ? [{ key, label }] : [];
    })
    : [];
  return { id, options, default: str(e.default), dueAt: str(e.dueAt), tier: str(e.tier) };
}

export function latestGeneration(events: readonly OrganEvent[]): number {
  return events.reduce((g, e) => Math.max(g, e.gen ?? 1), 0) || 1;
}

export function workBoard(all: readonly OrganEvent[], policy: WorkCanvasPolicy, now: Date): WorkBoard {
  const gen = latestGeneration(all);
  const events = all.filter((e) => (e.gen ?? 1) === gen).slice().sort((a, b) => a.seq - b.seq);
  const organ = events[0]?.organ ?? all[0]?.organ ?? '';
  let title = organ;
  let goal: string | null = null;
  let project: string | null = null;
  let captain: string | null = null;
  let dissolved = false;
  let end: OrganEnd | null = null;
  const deptsRaw: Record<string, OrganDept> = {};
  const members = new Map<string, { name: string; dept: string | null; role: string | null }>();
  const nodes = new Map<string, Mutable>();
  const checks = new Map<string, { id: string; label: string; ok: boolean | null; detail: string | null }>();

  const node = (id: string, dept: string | null): Mutable => {
    let n = nodes.get(id);
    if (!n) {
      n = { id, label: id, dept, tool: null, kind: null, declared: false, status: 'waiting', startedAt: null, endedAt: null, note: null, ask: null, askWho: null, decision: null, deps: [], inputs: [], artifacts: [], log: [], lastSeq: 0 };
      nodes.set(id, n);
    }
    if (!n.dept && dept) n.dept = dept;
    return n;
  };
  const log = (n: Mutable, e: OrganEvent, text: string | null) => {
    n.lastSeq = e.seq;
    if (text) n.log.push({ seq: e.seq, at: e.at, type: e.type, text: text.slice(0, policy.board.logTextMax) });
  };
  /** node.progress may name only its department: it belongs to that department's running unit (the latest started). */
  const runningIn = (dept: string | null): Mutable | null => {
    let found: Mutable | null = null;
    for (const n of nodes.values()) if (n.dept === dept && (n.status === 'running' || n.status === 'verifying')) found = n;
    return found;
  };

  for (const e of events) {
    const nodeId = str(e.node);
    const dept = str(e.dept);
    switch (e.type) {
      case 'goal.received':
        goal = str(e.goal) ?? goal;
        project = str(e.project) ?? project;
        break;
      case 'organ.formed': {
        title = str(e.title) ?? title;
        captain = str(e.captain) ?? captain;
        const depts = e.depts && typeof e.depts === 'object' ? (e.depts as Record<string, OrganDept>) : {};
        Object.assign(deptsRaw, depts);
        for (const decl of Array.isArray(e.nodes) ? (e.nodes as OrganNodeDecl[]) : []) {
          if (!decl || typeof decl.id !== 'string') continue;
          const n = node(decl.id, str(decl.dept));
          n.declared = true;
          n.label = str(decl.label) ?? n.label;
          n.tool = str(decl.tool);
          n.deps = Array.isArray(decl.deps) ? decl.deps.filter((d): d is string => typeof d === 'string') : [];
          const kinds = policy.board.kinds as readonly string[];
          if (decl.nodeKind && kinds.includes(decl.nodeKind)) n.kind = decl.nodeKind as NodeKind;
          else if (n.tool && kinds.includes(n.tool)) n.kind = n.tool as NodeKind;
        }
        break;
      }
      case 'member.joined': {
        const m = e.member && typeof e.member === 'object' ? (e.member as Record<string, unknown>) : null;
        const id = str(m?.id);
        if (id) members.set(id, { name: str(m?.name) ?? id, dept: str(m?.dept), role: str(m?.role) });
        break;
      }
      case 'captain.elected': {
        const m = e.member && typeof e.member === 'object' ? (e.member as Record<string, unknown>) : null;
        captain = str(m?.id) ?? str(e.member) ?? captain;
        break;
      }
      case 'node.started': {
        if (!nodeId) break;
        const n = node(nodeId, dept);
        if (!n.declared) n.label = str(e.note) ?? n.label;
        if (e.nodeKind && (policy.board.kinds as readonly string[]).includes(e.nodeKind)) n.kind = e.nodeKind as NodeKind;
        n.status = 'running';
        n.startedAt ??= e.at;
        n.endedAt = null;
        log(n, e, str(e.note) ?? 'started');
        break;
      }
      case 'node.progress': {
        const n = nodeId ? node(nodeId, dept) : runningIn(dept);
        if (!n) break;
        n.note = str(e.note) ?? n.note;
        log(n, e, str(e.note));
        break;
      }
      case 'node.done': {
        if (!nodeId) break;
        const n = node(nodeId, dept);
        n.status = 'done';
        n.startedAt ??= e.at;
        n.endedAt = e.at;
        n.note = str(e.note) ?? n.note;
        n.ask = null;
        n.decision = null;
        log(n, e, str(e.note) ?? 'done');
        break;
      }
      case 'node.failed': {
        if (!nodeId) break;
        const n = node(nodeId, dept);
        n.status = 'failed';
        n.startedAt ??= e.at;
        n.endedAt = e.at;
        n.note = str(e.note) ?? n.note;
        log(n, e, str(e.note) ?? 'failed');
        break;
      }
      case 'human.needed': {
        if (!nodeId) break;
        const n = node(nodeId, dept);
        n.status = 'needs-you';
        n.startedAt ??= e.at;
        n.ask = str(e.ask) ?? str(e.say) ?? 'Waiting for you';
        n.askWho = str(e.who);
        n.decision = decisionOf(e);
        if (!n.kind && !n.declared) n.kind = 'human';
        log(n, e, n.ask);
        break;
      }
      case 'human.replied': {
        if (!nodeId) break;
        const n = node(nodeId, dept);
        // A step that only asked the person is done once answered; an Elan's own step resumes.
        if (n.status === 'needs-you') n.status = n.kind === 'human' && !n.declared ? 'done' : 'running';
        if (n.status === 'done') n.endedAt = e.at;
        n.ask = null;
        n.decision = null;
        log(n, e, str(e.text) ? `${str(e.who) ?? 'person'}: ${str(e.text)}` : 'answered');
        break;
      }
      case 'artifact.produced': {
        const ref = artifactRef(e.artifact);
        if (!nodeId || !ref) break;
        const n = node(nodeId, dept);
        if (!n.artifacts.includes(ref.id)) n.artifacts.push(ref.id);
        log(n, e, `produced ${ref.title ?? ref.id}`);
        break;
      }
      case 'handoff':
      case 'signal.sent': {
        if (!nodeId) break;
        const n = node(nodeId, dept);
        const ref = artifactRef(e.artifact);
        n.inputs.push({ from: str(e.from) ?? '', text: str(e.text) ?? '', artifact: ref?.id ?? null });
        log(n, e, str(e.text));
        break;
      }
      case 'consistency-check': case 'checks.declared': case 'check.result': {
        // the same items, identity and label rule as the stage's checklist (elan-stage.ts checkItemsOf) — one list on both screens
        for (const c of checkItemsOf(e as unknown as Record<string, unknown>) ?? []) checks.set(c.id ?? c.label, { id: c.id ?? c.label, label: c.label, ok: c.ok, detail: c.detail ?? null });
        break;
      }
      case 'organ.dissolved':
        dissolved = true;
        end = organEnd((e as unknown as { reason?: unknown }).reason);
        break;
      default:
        break;
    }
  }

  const depts: Record<string, { label: string; color: string; elan: string | null }> = {};
  for (const [id, d] of Object.entries(deptsRaw)) depts[id] = { label: str(d?.label) ?? id, color: str(d?.color) ?? policy.board.fallbackColor, elan: str(d?.elan) };
  const elanOf = (dept: string | null): { id: string; name: string } | null => {
    if (!dept) return null;
    const declared = depts[dept]?.elan;
    if (declared) return { id: declared, name: members.get(declared)?.name ?? declared };
    for (const [id, m] of members) if (m.dept === dept) return { id, name: m.name };
    return null;
  };

  const columnOf = (status: CardStatus): BoardColumnId => policy.board.columns.find((c) => c.status.includes(status))!.id;
  const nowMs = now.getTime();
  const cards: BoardCard[] = [...nodes.values()].map((n) => {
    const toolKind = n.tool ? policy.board.toolKind[n.tool] : undefined;
    const kind: NodeKind = n.kind ?? toolKind ?? 'unit';
    const kindDerived = n.kind === null;
    const status: CardStatus = n.status === 'running' && policy.board.reviewKinds.includes(kind) ? 'verifying' : n.status;
    const elan = elanOf(n.dept);
    const color = (n.dept && depts[n.dept]?.color) || policy.board.fallbackColor;
    const owner: BoardOwner = status === 'needs-you'
      ? { kind: 'human', id: n.askWho ?? 'you', name: n.askWho ?? 'You', dept: n.dept, deptLabel: n.dept ? depts[n.dept]?.label ?? n.dept : null, color }
      : { kind: elan ? 'elan' : 'agent', id: elan?.id ?? n.dept ?? 'agent', name: elan?.name ?? (n.dept ? depts[n.dept]?.label ?? n.dept : 'Agent'), dept: n.dept, deptLabel: n.dept ? depts[n.dept]?.label ?? n.dept : null, color };
    const start = n.startedAt ? Date.parse(n.startedAt) : NaN;
    const end = n.endedAt ? Date.parse(n.endedAt) : nowMs;
    return {
      id: status === 'needs-you' && n.decision ? n.decision.id : n.id,
      node: n.id,
      decision: status === 'needs-you' ? n.decision : null,
      label: n.label,
      dept: n.dept,
      owner,
      kind,
      kindDerived,
      status,
      column: columnOf(status),
      startedAt: n.startedAt,
      endedAt: n.endedAt,
      elapsedMs: Number.isFinite(start) ? Math.max(0, end - start) : null,
      note: n.note,
      ask: n.ask,
      deps: n.deps,
      inputs: n.inputs,
      artifacts: n.artifacts,
      log: n.log,
      lastSeq: n.lastSeq,
    };
  });

  const max = policy.board.cardsPerColumnMax;
  const columns = policy.board.columns.map((c) => {
    const inColumn = cards.filter((card) => card.column === c.id);
    // Doing / Review: the latest moved first. To do: declared order. Done: the latest finished first.
    if (c.id !== 'todo') inColumn.sort((a, b) => b.lastSeq - a.lastSeq);
    return { id: c.id, label: c.label, cards: inColumn.slice(0, max), total: inColumn.length };
  });

  return {
    organ,
    gen,
    title,
    goal,
    project,
    captain: captain ? members.get(captain)?.name ?? captain : null,
    depts,
    columns,
    progress: { done: cards.filter((c) => c.status === 'done').length, total: cards.length },
    checks: [...checks.values()],
    dissolved,
    end: dissolved ? end : null,
    startedAt: events[0]?.at ?? null,
    lastAt: events[events.length - 1]?.at ?? null,
    lastSeq: events[events.length - 1]?.seq ?? 0,
  };
}

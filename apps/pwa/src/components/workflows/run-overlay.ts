// CANVAS-RUN-OVERLAY (0.4.12 · 내부 문서 `WORKFLOW-CANVAS` §9 ⊕ WEAVE-DYNAMIC-ELAN.md §2b · §3b) — the run overlay
// of a weave as a pure projection of the run ledger (no DOM).
//
// S: the weave canvas drew the graph but not the run — which node is running, which one bounced back and how often, which
//    one waits for a person, how far a map got — and a run's own growth (nodes a supervisor appended mid-run) was invisible.
// C: the source is one: the run ledger's projected steps (src/self-implement/run-step-types.ts `RunStep` — the ARG «V» data
//    contract) ⊕ the facts it recorded (map evidence `doneCount/totalItems`) ⊕ for organ nodes the stage the organ-event@1
//    reducer already folded (`foldStage`). The canvas reads; it recomputes nothing and never writes the graph (§3a 한 방향).
// Q: one function from (ledger, cut seq) to node badges · edge badges · appended nodes · organ badges · the version pin?
// A: `runOverlay(ledger, { currentVersion, uptoSeq })`. Replay = the same function with a smaller `uptoSeq` (the step slider);
//    a past run on an older graph version is drawn on that version (`pickRunGraph`) with a «새 초안 있음» banner.
//
// 세 얼굴: 관측 = every badge carries the seq of the ledger line that set it (`seq`) / 판단 근거 = the ledger steps only (an
//          outcome word table below — no guess from timing) / 수복과 인계 = an unknown outcome word is «done» with the word
//          shown as is; steps past the cut are ignored; an organ without a folded stage shows no organ badge (not zeros).
import type { RunStep } from '../../../../../src/self-implement/run-step-types';
import type { StageState } from '../../../../../src/work-canvas/elan-stage';

export type OverlayNodeState = 'waiting' | 'running' | 'done' | 'rework' | 'needs-human' | 'blocked' | 'failed' | 'skipped';

/** The run ledger as the overlay reads it (the step projection ⊕ facts the ledger recorded beside it). */
export interface RunOverlayLedger {
  readonly graphWarnings?: readonly { readonly path: string; readonly message: string }[];
  readonly runId: string;
  readonly graphId?: string | null;
  /** The graph version the run was pinned to (`RunStepProjection.graph.version`). */
  readonly graphVersion: string | null;
  /** The run's own status line (running · done · failed · awaiting-approval …) — absent = read from the steps only. */
  readonly status?: string | null;
  readonly startedAt?: string | null;
  readonly eventsUnreadable?: boolean;
  readonly steps: readonly RunStep[];
  /** Map nodes: the map evidence the node recorded (`doneCount` / `totalItems`). */
  readonly maps?: Readonly<Record<string, { readonly done: number; readonly total: number }>>;
  readonly roads?: Readonly<Record<string, { readonly road: 'api' | 'browser' | 'screen'; readonly reason: string }>>;
  /** Organ nodes: node id → the stage `foldStage` folded from that organ's organ-event@1 lines (the run's end). */
  readonly organs?: Readonly<Record<string, StageState>>;
  /** Replay: the organ's stage folded up to a ledger seq (the caller folds the organ's own lines by time) — without it a
   *  replay cut before the end shows no organ badge rather than the end state. */
  readonly organAt?: (node: string, uptoSeq: number) => StageState | null;
}

export interface AppendedNode {
  readonly node: string;
  readonly kind: string;
  /** 1-based order of appends in this run → the «+k» seq badge. */
  readonly order: number;
  readonly badge: string;
  readonly seq: number;
  readonly ts: string;
  /** The why card: who decided · why · from what source. */
  readonly who: string;
  readonly why: string;
  readonly source: string | null;
}

export interface ReroutedEdge {
  readonly from: string; readonly outcome: string; readonly to: string; readonly was: string;
  readonly who: string; readonly why: string; readonly seq: number;
}

export interface OrganBadge {
  readonly organ: string | null;
  readonly gen: number;
  readonly elans: number;
  readonly captain: string | null;
  /** Open questions to a person (tiles with an ask). */
  readonly asks: number;
  /** Recoveries in flight (tiles under the run doctor's halo). */
  readonly recoveries: number;
  readonly done: number;
  readonly phase: StageState['phase'];
}

export interface NodeBadge {
  readonly road?: { readonly road: 'api' | 'browser' | 'screen'; readonly reason: string };
  readonly node: string;
  readonly state: OverlayNodeState;
  readonly visits: number;
  /** Automatic retries of THIS node: re-entries that follow its own rework exit (rework · retry · send-back) — the node said
   *  «again» and the ledger shows it actually ran again. A rework exit not (yet) followed by a re-entry is a rework state, not
   *  a retry; a re-entry sent by another node's rework is a revisit. */
  readonly retries: number;
  /** Every re-entry (visits − 1), whatever sent it back — shown as «재방문», never called a retry. */
  readonly revisits: number;
  readonly outcome: string | null;
  /** The diagnostic recorded for the current visit, not a reason inferred from a different visit. */
  readonly reason?: string | null;
  readonly enteredAt: string | null;
  readonly map: { readonly done: number; readonly total: number } | null;
  readonly appended: AppendedNode | null;
  readonly organ: OrganBadge | null;
  readonly skippedReason: string | null;
  /** The ledger seq that last changed this badge. */
  readonly seq: number;
}

export interface EdgeBadge { readonly from: string; readonly to: string; readonly exit: string; readonly seq: number }

export interface RunOverlay {
  readonly runId: string;
  readonly graphVersion: string | null;
  /** The run ran on an older version than the one open now → draw that version, banner «새 초안 있음». */
  readonly newerDraft: boolean;
  /** The cut (inclusive) and the newest seq in the ledger. */
  readonly upto: number;
  readonly lastSeq: number;
  readonly finished: boolean;
  readonly nodes: Readonly<Record<string, NodeBadge>>;
  readonly edges: readonly EdgeBadge[];
  readonly appended: readonly AppendedNode[];
  readonly rerouted: readonly ReroutedEdge[];
}

const NEEDS_HUMAN = new Set(['needs-human', 'needs_human', 'hitl', 'human', 'awaiting-approval', 'awaiting_approval', 'blocked-human']);
const FAILED = new Set(['fail', 'failed', 'error', 'budget-exceeded', 'aborted', 'cancelled', 'crashed']);
const REWORK = new Set(['rework', 'retry', 'send-back']);
const RUN_FINISHED = new Set(['done', 'failed', 'budget-exceeded', 'cancelled', 'aborted', 'completed', 'succeeded']);

/** Pure: which class an exit word belongs to (the overlay's only judgement — a word table, not a guess). */
export function outcomeState(outcome: string): OverlayNodeState {
  const o = outcome.trim().toLowerCase();
  if (NEEDS_HUMAN.has(o)) return 'needs-human';
  if (o === 'blocked') return 'blocked';
  if (FAILED.has(o)) return 'failed';
  if (REWORK.has(o)) return 'rework';
  return 'done';
}

/** Pure: the organ box badge — numbers read off the folded stage (no second reducer). */
export function organBadge(stage: StageState): OrganBadge {
  const tiles = stage.order.map((id) => stage.tiles[id]).filter((t): t is NonNullable<typeof t> => t !== undefined);
  return {
    organ: stage.organ, gen: stage.gen, elans: tiles.length,
    captain: stage.captain ? stage.tiles[stage.captain]?.name ?? stage.captain : null,
    asks: tiles.filter((t) => t.ask !== null).length,
    recoveries: tiles.filter((t) => t.doctor).length,
    done: tiles.filter((t) => t.status === 'done').length,
    phase: stage.phase,
  };
}

/** Pure: the seqs a replay slider stops at (every ledger step, in order). */
export function replayStops(ledger: RunOverlayLedger): number[] {
  return [...new Set(ledger.steps.map((s) => s.seq))].sort((a, b) => a - b);
}

/** Pure: the overlay at `uptoSeq` (default = the whole ledger). */
export function runOverlay(ledger: RunOverlayLedger, opts: { currentVersion?: string | null; uptoSeq?: number } = {}): RunOverlay {
  const sorted = [...ledger.steps].sort((a, b) => a.seq - b.seq);
  const lastSeq = sorted.at(-1)?.seq ?? 0;
  const upto = opts.uptoSeq ?? lastSeq;
  const steps = sorted.filter((s) => s.seq <= upto);
  const whole = upto >= lastSeq;
  const status = (ledger.status ?? '').toLowerCase();
  // Some callers have only the projected steps. A final non-rework exit is the
  // step-only evidence that the run completed; an open node or a rework exit
  // must remain unfinished until a later step or an explicit status says so.
  const lastStep = steps.at(-1);
  const inferredFinished = !status && lastStep?.type === 'node-exit' && outcomeState(lastStep.outcome) === 'done';
  const finished = whole && (RUN_FINISHED.has(status) || inferredFinished);

  type Mut = { visits: number; retries: number; outcome: string | null; reason: string | null; open: boolean; enteredAt: string | null; skipped: string | null; seq: number; reworked: boolean; again: boolean };
  const acc = new Map<string, Mut>();
  const get = (node: string): Mut => {
    let m = acc.get(node);
    if (!m) { m = { visits: 0, retries: 0, outcome: null, reason: null, open: false, enteredAt: null, skipped: null, seq: 0, reworked: false, again: false }; acc.set(node, m); }
    return m;
  };
  const lastExit = new Map<string, string>();
  const edgeBy = new Map<string, EdgeBadge>();
  const appended: AppendedNode[] = [];
  const rerouted: ReroutedEdge[] = [];
  for (const s of steps) {
    switch (s.type) {
      case 'node-enter': {
        const m = get(s.node);
        if (m.again) { m.retries++; m.again = false; } // its own rework exit, then it really ran again
        m.visits = Math.max(m.visits + 1, s.visit); m.open = true; m.outcome = null; m.reason = null; m.enteredAt = s.ts; m.skipped = null; m.seq = s.seq;
        break;
      }
      case 'node-exit': {
        const m = get(s.node);
        m.open = false; m.outcome = s.outcome; m.reason = s.reason?.trim() || null; m.seq = s.seq;
        if (outcomeState(s.outcome) === 'rework') { m.reworked = true; m.again = true; }
        lastExit.set(s.node, s.outcome);
        break;
      }
      case 'node-skipped': {
        const m = get(s.node);
        m.skipped = s.reason; m.seq = s.seq;
        break;
      }
      case 'edge-taken':
        edgeBy.set(`${s.from}\u0000${s.to}`, { from: s.from, to: s.to, exit: lastExit.get(s.from) ?? s.via, seq: s.seq });
        break;
      case 'node-added':
        appended.push({ node: s.node, kind: s.kind, order: appended.length + 1, badge: `+${appended.length + 1}`, seq: s.seq, ts: s.ts,
          who: s.decider, why: s.reason, source: s.source ?? null });
        break;
      case 'edge-rerouted':
        rerouted.push({ from: s.from, outcome: s.outcome, to: s.to, was: s.was, who: s.decider, why: s.reason, seq: s.seq });
        break;
      default:
        break;
    }
  }

  const appendedBy = new Map(appended.map((a) => [a.node, a] as const));
  const names = new Set<string>([...acc.keys(), ...appended.map((a) => a.node), ...(whole ? Object.keys(ledger.maps ?? {}) : []), ...Object.keys(ledger.organs ?? {})]);
  const nodes: Record<string, NodeBadge> = {};
  for (const node of names) {
    const m = acc.get(node);
    let state: OverlayNodeState = 'waiting';
    if (m?.skipped !== null && m?.skipped !== undefined) state = 'skipped';
    else if (m?.open) {
      state = whole && (FAILED.has(status) || NEEDS_HUMAN.has(status) || status === 'blocked') ? outcomeState(status) : 'running';
    } else if (m?.outcome) state = outcomeState(m.outcome);
    const map = ledger.maps?.[node] ?? null;
    const stage = whole ? ledger.organs?.[node] : ledger.organAt?.(node, upto) ?? undefined;
    nodes[node] = {
      node, state, ...(whole && ledger.roads?.[node] ? { road: ledger.roads[node] } : {}), visits: m?.visits ?? 0, retries: m?.retries ?? 0, revisits: Math.max(0, (m?.visits ?? 0) - 1), outcome: m?.outcome ?? (m?.open && whole && state !== 'running' ? status : null),
      enteredAt: m?.enteredAt ?? null, map: map && whole ? { done: map.done, total: map.total } : null,
      appended: appendedBy.get(node) ?? null, organ: stage ? organBadge(stage) : null, skippedReason: m?.skipped ?? null, ...(m?.reason ? { reason: m.reason } : {}),
      seq: m?.seq ?? appendedBy.get(node)?.seq ?? 0,
    };
  }
  const current = opts.currentVersion ?? null;
  return {
    runId: ledger.runId, graphVersion: ledger.graphVersion,
    newerDraft: ledger.graphVersion !== null && current !== null && ledger.graphVersion !== current,
    upto, lastSeq, finished, nodes, edges: [...edgeBy.values()].sort((a, b) => a.seq - b.seq), appended, rerouted,
  };
}

/** Pure: the graph to draw a run on — the version it was pinned to when known; else the open one (still bannered). */
export function pickRunGraph<G>(ledger: Pick<RunOverlayLedger, 'graphVersion'>, versions: Readonly<Record<string, G>>, current: G, currentVersion: string | null):
  { graph: G; pinned: boolean; newerDraft: boolean } {
  const v = ledger.graphVersion;
  const newerDraft = v !== null && currentVersion !== null && v !== currentVersion;
  if (v !== null && Object.hasOwn(versions, v)) return { graph: versions[v]!, pinned: true, newerDraft };
  return { graph: current, pinned: v !== null && v === currentVersion, newerDraft };
}

/** Pure: an organ node opens the Elan stage of that organ and generation (zoom 2 · §3b). */
export function organStageTarget(overlay: RunOverlay, node: string): { node: string; organ: string; gen: number } | null {
  const o = overlay.nodes[node]?.organ;
  return o && o.organ ? { node, organ: o.organ, gen: o.gen } : null;
}

export const OVERLAY_MARK: Record<OverlayNodeState, { mark: string; label: string }> = {
  waiting: { mark: '○', label: '대기' },
  running: { mark: '●', label: '도는 중' },
  done: { mark: '✓', label: 'done' },
  rework: { mark: '↺', label: 'rework' },
  'needs-human': { mark: '✋', label: 'needs-human' },
  blocked: { mark: '⛔', label: 'blocked' },
  failed: { mark: '✗', label: 'failed' },
  skipped: { mark: '⤼', label: '건너뜀' },
};

/** Explain a stop without inventing a diagnostic when the ledger did not record one. */
export function stoppedReason(b: NodeBadge): string | null {
  if (!['failed', 'blocked', 'needs-human', 'skipped'].includes(b.state)) return null;
  const reason = b.state === 'skipped' ? b.skippedReason : b.reason;
  const text = reason?.trim();
  if (!text) return 'No reason was recorded.';
  const known: Record<string, string> = {
    'budget-exceeded': 'The run exceeded its budget.',
    'awaiting-approval': 'The run is waiting for approval.',
    'awaiting-growth-approval': 'The run is waiting for approval to add nodes.',
    'graph-precondition-blocked': 'A graph precondition was not met.',
    'pre-dispatch-validation-failed': 'The node did not pass validation.',
    'cancelled': 'The run was cancelled.',
    'execution-failed': 'The node could not complete.',
  };
  return known[text.toLowerCase()] ?? text;
}

/** Pure: the one-line node badge («✓ done · ↺ 2 자동 재시도 · map 12/40»). */
export function nodeBadgeText(b: NodeBadge): string {
  const parts = [`${OVERLAY_MARK[b.state].mark} ${OVERLAY_MARK[b.state].label}`];
  if (b.state === 'failed' || b.state === 'blocked' || b.state === 'needs-human' || b.state === 'skipped' || b.state === 'rework') {
    const outcome = b.outcome?.trim().toLowerCase();
    const explanation = b.state === 'skipped' ? b.skippedReason?.trim()
      : b.reason?.trim() || (outcome === 'budget-exceeded' ? 'The run exceeded its budget'
      : outcome === 'cancelled' ? 'The run was cancelled'
      : outcome === 'aborted' ? 'The run was aborted'
      : outcome === 'crashed' ? 'The run crashed'
      : b.state === 'needs-human' ? 'Waiting for a person'
      : b.state === 'rework' ? 'Returned for another attempt'
      : null);
    parts.push(explanation || 'No reason recorded');
  }
  if (b.retries > 0) parts.push(`↺ ${b.retries} 자동 재시도`);
  if (b.revisits > 0) parts.push(`재방문 ${b.revisits}`);
  if (b.map) parts.push(`map ${b.map.done}/${b.map.total}`);
  return parts.join(' · ');
}

/** Pure: the organ box badge line («엘란 4 · 캡틴 리드 · 세대 2 · ✋ 1 · 회복 2»). */
export function organBadgeText(o: OrganBadge): string {
  return [`엘란 ${o.elans}`, o.captain ? `캡틴 ${o.captain}` : null, `세대 ${o.gen}`, o.asks ? `✋ ${o.asks}` : null, o.recoveries ? `회복 ${o.recoveries}` : null]
    .filter(Boolean).join(' · ');
}

// WEAVE-PLAY (0.4.13 · 내부 문서 `WEAVE-PLAY` §3·§4·§5·§6) — the wire between the daemon's Play door and the canvas.
// Shared verbatim by the core PR (src/graph-v2/play/** ⊕ src/nexus/api/weave-play-api.ts) and the canvas PR
// (apps/pwa/src/components/editor/WeavePlay*.tsx). Types ⊕ the route table only.
import type { RunStep } from '../../self-implement/run-step-types';
import type { SimKitAbVerdict } from '../../ux-sim/simkit/ab-verdict';

export interface PlayAbReceipt {
  readonly schema: 'simkit-ab@1';
  readonly verdict: SimKitAbVerdict;
  readonly axes: { readonly a: Readonly<Record<string, number>>; readonly b: Readonly<Record<string, number>>;
    readonly input: Readonly<Record<string, number>>; readonly bNewFailures: readonly string[] };
  readonly decision: { readonly choice: string | null; readonly rationale: string; readonly matchedRule: string | null; readonly inputHash: string };
  readonly digest: string;
}
export interface PlayAbRequest {
  readonly yaml: string;
  readonly assumptions: PlayAssumptionsDoc;
  readonly sets: readonly [string, string];
  readonly seeds: readonly number[];
  readonly edgeCount: number;
}
export type PlayAbResponse = { readonly ok: true; readonly receipt: PlayAbReceipt } | { readonly ok: false; readonly error: string };

/** M0 plays only in the sim universe (fake boundary · network 0 · secrets 0 · tokens 0). test/live = M2. */
export type PlayUniverse = 'sim';

/** One faked answer at the boundary: keyed by node id (wins) or by capability contract id (e.g. `notify.channel@1`). */
export interface PlayStub {
  readonly ok?: boolean;
  readonly outcome?: string;
  readonly result?: unknown;
  /** Simulated latency on the fake clock (never a wall-clock sleep). */
  readonly delayMs?: number;
}

export interface SimGridEvent {
  readonly node: string;
  readonly device: string;
  readonly kind: 'vm' | 'pod' | 'spot';
  readonly phase: 'leased' | 'warning' | 'reclaimed' | 'pod-death' | 'timeout' | 'released';
  readonly at: string;
  readonly evidence?: string;
}

export interface SimGridSnapshot {
  readonly events: readonly SimGridEvent[];
  readonly activeLeases: number;
  readonly costUsd: number;
}

/** A named set of assumptions — everything that goes INTO a Play, in one place (대표 06:4x «가정·변수 쉽게 통제»). */
export interface PlayAssumptionSet {
  readonly name: string;
  readonly seed?: number;
  /** Fake clock start (ISO). */
  readonly clock?: string;
  /** Trigger payload the Play starts with. */
  readonly trigger?: Record<string, unknown>;
  readonly stubs?: Readonly<Record<string, PlayStub>>;
  /** Boundary key (node id or contract id) → how many calls fail before it answers (a flaky outside service). */
  readonly failFirst?: Readonly<Record<string, number>>;
  /** LLM-shaped nodes: replay a recorded cassette or answer with a deterministic stub. Never a live call. */
  readonly llm?: 'replay' | 'stub';
  /** Grid devices available to Play. Device names are local to the assumption set. */
  readonly grid?: Readonly<Record<string, { readonly state: 'up' | 'down' | 'slow' | 'reclaimed'; readonly latencyMs?: number; readonly kind?: 'vm' | 'pod' | 'spot'; readonly preset?: string }>>;
  readonly budgetUsd?: number;
  /** Node id → `with:` overrides applied for this set only (never written to the graph). */
  readonly vars?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

/** `simkit-assumptions@1` — the SimKit-common assumption-set shape (BOUNDARY.md · owned by Weave Play · read by Elan Sim). For a weave it is `<graph>.play.yaml`, sitting beside the graph like `<graph>.layout.yaml`; never part of the graph's version hash. */
export interface PlayAssumptionsDoc {
  readonly apiVersion: 'elanous.dev/simkit-assumptions/v1';
  /** `<graph id>` the sets belong to. */
  readonly graph: string;
  readonly default?: string;
  readonly sets: readonly PlayAssumptionSet[];
}

/** A live edit: change one node's `with:` values and continue the paused Play from that node. */
export interface PlayOverride {
  readonly node: string;
  readonly with: Readonly<Record<string, unknown>>;
  /** Free text «why» kept on the intervention row. */
  readonly why?: string;
}

export interface ChaosCard { readonly node: string; readonly monkey: string }

/** Each comparison side selects a draft YAML or a published version ("active" selects the current version). */
export type PlayComparisonSide = ({ readonly yaml: string; readonly version?: never } | { readonly version: string; readonly yaml?: never }) & {
  readonly set: PlayAssumptionSet;
  readonly recipes?: string;
};
export interface PlayComparisonRequest {
  readonly a: PlayComparisonSide;
  readonly b: PlayComparisonSide;
  readonly seeds: readonly number[];
  readonly edgeCount: number;
}

export interface PlayRequest {
  /** The kept screen draft whose recording is used for this Play. */
  readonly weaveDraftId?: string;
  readonly chaosCards?: readonly ChaosCard[];
  /** A draft text to play (unsaved canvas). Absent = the stored active version of the graph id in the path. */
  readonly yaml?: string;
  readonly universe?: PlayUniverse;
  /** Assumption set name (from the stored `.play.yaml` or `assumptions` below). Absent = doc default → built-in «기본». */
  readonly set?: string;
  /** Inline assumptions (unsaved panel edits). */
  readonly assumptions?: PlayAssumptionsDoc;
  /** Partial Play: start AT this node. Upstream outputs come from `recordedPlayId` (a past Play) or the set's stubs. */
  readonly from?: string;
  readonly recordedPlayId?: string;
  /** Breakpoint: pause BEFORE this node (status `paused` · `pausedAt`). */
  readonly stopBefore?: string;
  /** Continue a paused Play (same playId) — optionally with a live edit on the paused node. */
  readonly continuePlayId?: string;
  readonly override?: PlayOverride;
  /** Also generate and run N edge scenarios from this seed (pass-rate table). */
  readonly edges?: { readonly count: number; readonly seed: number };
}

/** Reference to the design artifact produced by a generation stub. */
export interface PlayDesignRef {
  readonly mediaRef?: string;
  readonly boardId?: string;
  readonly frameId?: string;
  readonly projectId?: string;
  readonly reason?: string;
}

/** What a Play produced at the boundary, shaped for the output widget. */
export interface PlayOutput {
  readonly kind: 'message' | 'web' | 'terminal' | 'design' | 'json';
  readonly node: string;
  readonly contract?: string;
  readonly title: string;
  /** Plain text / HTML (web, sandboxed iframe srcdoc) / ANSI-stripped text (terminal) / JSON text. */
  readonly body: string;
  readonly design?: PlayDesignRef;
}

/** A live edit recorded in the Play ledger («개입» row) — replay compares before/after. */
export interface PlayIntervention {
  readonly seq: number;
  readonly node: string;
  readonly by: string;
  readonly at: string;
  readonly before: Readonly<Record<string, unknown>>;
  readonly after: Readonly<Record<string, unknown>>;
  readonly why?: string;
}

export interface PlayResult {
  /** Advice for a real run; Play itself uses only simulated boundaries. */
  readonly advice?: string;
  readonly chaos?: {
    readonly cards: readonly (ChaosCard & { readonly drill: string; readonly verdict: 'PASS' | 'FAIL'; readonly detectedBy: string | null; readonly healedBy: string | null; readonly mttrMin: number | null })[];
    readonly selfHealPct: number;
  };
  readonly playId: string;
  readonly runId: string;
  readonly graphId: string;
  readonly graphHash: string;
  readonly universe: PlayUniverse;
  readonly set: string;
  readonly status: 'done' | 'failed' | 'paused' | 'needs-human';
  readonly pausedAt?: string;
  /** The paused node's current `with:` values (live-edit «before» · present only when status = paused). */
  readonly pausedWith?: Readonly<Record<string, unknown>>;
  readonly from?: string;
  /** Run-ledger steps — feed straight into `runOverlay()` (badges · replay slider). */
  readonly steps: readonly RunStep[];
  readonly outputs: readonly PlayOutput[];
  readonly interventions: readonly PlayIntervention[];
  /** Always 0 in sim (fake boundary) — shown so the user sees «0원 Play». */
  readonly costUsd: number;
  readonly grid?: SimGridSnapshot;
  readonly llmCalls: { readonly replayed: number; readonly stubbed: number; readonly live: 0 };
}

export type EdgeAxis = 'node-fail' | 'node-timeout' | 'flaky-boundary' | 'empty-trigger' | 'clock-skew';

export interface EdgeRow {
  readonly id: string;
  readonly seed: number;
  readonly axis: EdgeAxis;
  readonly target: string;
  readonly status: PlayResult['status'];
  readonly invariants: {
    /** Ended in a declared terminal or `needs-human` — never a throw or a hang. */
    readonly settled: boolean;
    /** No node visited more than its declared cap. */
    readonly visitsWithinCap: boolean;
    /** Each outside-effect boundary call at most once per idempotency key. */
    readonly effectsOnce: boolean;
  };
  readonly pass: boolean;
  readonly playId: string;
  /** A failed row: why its Play was refused or threw — the same text `GET …/play/<playId>` returns. */
  readonly error?: string;
}

export interface EdgeRepairProposal {
  readonly scenario: string;
  readonly target: string;
  readonly playId: string;
  readonly suggestion: string;
}

export interface EdgeReport {
  /** Completion robustness differs from the invariant pass rate (a safe stop can pass). */
  readonly robustness?: { readonly completed: number; readonly total: number; readonly label: string };
  readonly repairs?: readonly EdgeRepairProposal[];
  readonly count: number;
  readonly seed: number;
  readonly passed: number;
  /** passed / count, 0..1. */
  readonly rate: number;
  readonly rows: readonly EdgeRow[];
}

export type PlayResponse =
  | { readonly ok: true; readonly play: PlayResult; readonly edges?: EdgeReport; readonly liveFirstFiringWindow?: { readonly start: string; readonly end: string } | null }
  | { readonly ok: false; readonly error: string; readonly lines?: readonly string[] };

/** Routes (owner-auth /v1 gate):
 *  POST /v1/graphs/<id>/play                 body PlayRequest → PlayResponse
 *  GET  /v1/graphs/<id>/play/assumptions     → PlayAssumptionsDoc (empty doc with one «기본» set when none stored)
 *  PUT  /v1/graphs/<id>/play/assumptions     body PlayAssumptionsDoc → { ok: true } (validated · stored beside the graph)
 *  GET  /v1/graphs/<id>/play/<playId>        → PlayResponse (a past Play — replay / partial-play source) */
export const WEAVE_PLAY_ROUTES = {
  compare: (id: string) => `/v1/graphs/${encodeURIComponent(id)}/play/compare`,
  compareAb: (id: string) => `/v1/graphs/${encodeURIComponent(id)}/play/compare-ab`,
  compareAv: (id: string) => `/v1/graphs/${encodeURIComponent(id)}/play/compare-av`,
  play: (id: string) => `/v1/graphs/${encodeURIComponent(id)}/play`,
  assumptions: (id: string) => `/v1/graphs/${encodeURIComponent(id)}/play/assumptions`,
  get: (id: string, playId: string) => `/v1/graphs/${encodeURIComponent(id)}/play/${encodeURIComponent(playId)}`,
} as const;

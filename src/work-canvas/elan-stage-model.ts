import type { StageCheckItem } from './elan-stage-checks.js';

export type BodyKind = string;
export type TileStatus = 'joining' | 'idle' | 'running' | 'needs-you' | 'rework' | 'failed' | 'stopped' | 'done' | 'down';
export type StagePhase = 'chat' | 'bloomed' | 'dissolved';
export type EffectKind =
  | 'goal' | 'bloom' | 'join' | 'crown' | 'fly' | 'pulse' | 'flash' | 'ripple' | 'ask' | 'reply' | 'checks' | 'beam'
  | 'divide' | 'autopsy' | 'shelf' | 'done' | 'collapse' | 'decision' | 'shake'
  // Elan ↔ Elan interactions (ELAN-STAGE-UX §8a · 대표 12-06 18:0x «엘란 사이에 인터랙션이 잘 보여야»): each comes only from a line's from/to.
  | 'handoff' | 'question' | 'answer' | 'reject' | 'wait' | 'signal';

/** Every effect kind, in the order of graphs/policies/elan-stage.yaml `grammar.kinds` (ELAN-STAGE-UX §8 정식화). */
export const EFFECT_KINDS: readonly EffectKind[] = [
  'goal', 'bloom', 'join', 'crown', 'fly', 'pulse', 'flash', 'ripple', 'ask', 'reply', 'checks', 'beam', 'divide', 'autopsy', 'shelf',
  'done', 'collapse', 'decision', 'shake', 'handoff', 'question', 'answer', 'reject', 'wait', 'signal',
];

/** The interaction kinds (§8a): an Elan ↔ Elan line with from/to → one of these (assign keeps its `fly` card). */
export const INTERACTION_KINDS: readonly EffectKind[] = ['fly', 'handoff', 'question', 'answer', 'reject', 'wait', 'signal'];

export interface StagePolicy {
  readonly tiles: { membersMax: number; focusKeys: number; lastLineMax: number; tickerMax: number; progress: { start: number; step: number; cap: number } };
  readonly bodies: { labels: Readonly<Record<string, string>>; fromRoute: Readonly<Record<string, string>>; captain: string };
  readonly effects: {
    burstPerSecond: number; keep: number; staggerMs: number; rippleRings: number;
    pulse: { base: number; perLog2: number; minSize: number; maxSize: number };
    durationsMs: Readonly<Record<string, number>>;
  };
  /** The page's read loop: a failed read waits this long before the next one. */
  readonly feed: { retryMs: number };
  /** The stage ⇄ Work link (graphs/policies/elan-stage.yaml `link`). */
  readonly link: { sideMinWidthPx: number; sideWidthPct: number; flashMs: number; embedQuery: Readonly<Record<string, string>> };
  readonly colors: { fail: string; ask: string; ok: string; doctor: string; down: string; captainGlow: string; fallback: string };
  /** The visual grammar's switches and its DOM motions (graphs/policies/elan-stage.yaml `grammar` · ELAN-STAGE-UX §8). */
  readonly grammar: {
    kinds: Readonly<Record<EffectKind, boolean>>;
    petals: { fromScale: number; staggerMs: number };
    foldBack: { toScale: number };
    shake: { px: number };
    assignChipsMax: number;
    decisionLabelMax: number;
    summaryChipsMax: number;
    /** Elan ↔ Elan interactions (§8a): which signal.sent `kind`s are a question · an answer · a wait, and the text caps. */
    interactions: {
      timelineMax: number;
      wiresMax: number;
      labelMax: number;
      questionKinds: readonly string[];
      answerKinds: readonly string[];
      waitKinds: readonly string[];
    };
  };
  /** The node kind table of the Work board (graphs/policies/work-canvas.yaml board.kinds · board.toolKind). */
  readonly nodeKinds: { kinds: readonly string[]; toolKind: Readonly<Record<string, string>> };
}

export interface StageTile {
  readonly id: string;
  readonly name: string;
  readonly captain: boolean;
  readonly dept: string | null;
  readonly deptLabel: string | null;
  readonly color: string;
  readonly body: { kind: BodyKind; label: string; derived: boolean } | null;
  readonly brain: string | null;
  readonly node: string | null;
  readonly nodeLabel: string | null;
  readonly nodeKind: string | null;
  readonly nodeKindDerived: boolean;
  readonly status: TileStatus;
  /** `at` of the line that started the current node (elapsed = stage clock − since). */
  readonly since: string | null;
  /** `at` of the line that ended the current node (done · failed) — elapsed stops there. */
  readonly until: string | null;
  readonly progress: number;
  readonly lastLine: string | null;
  /** A question waiting for the person (human.needed) — the «?» orbit stays while this is set. */
  readonly ask: string | null;
  /** The node the open ask belongs to (the decision ledger finds the ask by organ ⊕ node — the tile's inline decision card). */
  readonly askNode: string | null;
  /** Run doctor halo (autopsy). */
  readonly doctor: boolean;
  /** The tile this one divided from (scale-out). */
  readonly parent: string | null;
  readonly seq: number;
}

export interface StageEffect {
  readonly id: number;
  readonly seq: number;
  readonly kind: EffectKind;
  readonly from?: string;
  readonly to?: string;
  /** Several targets (broadcast pulse · beams). */
  readonly ids?: readonly string[];
  readonly red?: boolean;
  readonly color?: string;
  readonly size?: number;
  readonly label?: string;
  /** The checks of a `checks` sweep — the ONE checklist contract (COPILOT-ABSORB ③ · #43075): the stage's canvas sweep, the
   *  captain tile's checklist and the Work board's Review list all read this shape. ok: true = passed (lit) · false = failed ·
   *  null = not checked yet (a pending check never sweeps; it only shows on the lists). id = the check's own id when the line has one. */
  readonly items?: readonly StageCheckItem[];
  /** assign: how many tasks the card carries (one chip each, up to grammar.assignChipsMax). */
  readonly chips?: number;
  /** Lines folded into this effect (burst). */
  readonly count: number;
  /** The second (event `at`, to the second) the effect started in — bursts fold only within it. */
  readonly second: string;
}

/**
 * A standing line between two Elans (§8a) — drawn as a static line until the reducer removes it: a wait (dashed, from the
 * waiting Elan to the one it waits on · gone when what it waited on is done or handed over) · an open question (a bubble on a
 * curve) · an answered question (a solid line). Each keeps the seq of the line that made it.
 */
export interface StageWire {
  readonly kind: 'wait' | 'question' | 'answer';
  readonly from: string;
  readonly to: string;
  readonly seq: number;
  readonly label: string;
  /** wait: the nodes waited on (the wire goes when none is left) and the waiting nodes. */
  readonly on?: readonly string[];
  readonly nodes?: readonly string[];
}

/** One Elan ↔ Elan interaction for the stage's timeline line (newest last · grammar.interactions.timelineMax). */
export interface StageInteraction {
  readonly seq: number;
  readonly kind: EffectKind;
  readonly from: string;
  /** null = to every Elan of the organ (a broadcast signal). */
  readonly to: string | null;
  /** What passed, without the names («booth-v2.png handed over») — interactionText() puts the names in front. */
  readonly what: string;
}


export interface StageArtifact { readonly id: string; readonly title: string; readonly kind: string | null; readonly by: string | null; readonly color: string; readonly seq: number }

export interface StageState {
  readonly organ: string | null;
  readonly gen: number;
  readonly phase: StagePhase;
  readonly title: string | null;
  readonly goal: string | null;
  readonly captain: string | null;
  readonly tiles: Readonly<Record<string, StageTile>>;
  /** Captain first, then the members in the order they joined. */
  readonly order: readonly string[];
  readonly depts: Readonly<Record<string, { label: string | null; color: string | null; elan: string | null }>>;
  readonly nodes: Readonly<Record<string, { label: string | null; dept: string | null; tool: string | null; nodeKind: string | null }>>;
  /** node → the Elan that holds it (assign · node.started). */
  readonly owners: Readonly<Record<string, string>>;
  readonly effects: readonly StageEffect[];
  readonly nextEffect: number;
  readonly lastSeq: number;
  /** The newest `at` seen — the stage clock (a replay keeps the run's own times). */
  readonly clock: string | null;
  readonly artifacts: readonly StageArtifact[];
  readonly summary: string | null;
  readonly lesson: string | null;
  /** A failed check is open: the captain's next handoff to an Elan is the send-back to the maker. */
  readonly sendBack: boolean;
  /** The labels of the failed checks the open send-back answers (its one-line reason). */
  readonly failedChecks: readonly string[];
  /** Standing interaction lines (waits · questions · answers). */
  readonly wires: readonly StageWire[];
  /** The last Elan ↔ Elan interactions, newest last. */
  readonly interactions: readonly StageInteraction[];
  /** The organ's checklist now (consistency-check lines folded by mergeChecks) — the captain tile shows it (COPILOT-ABSORB ③). */
  readonly review: readonly StageCheckItem[];
  readonly ticker: readonly { seq: number; type: string; who: string | null; text: string }[];
  readonly burst: { second: string; counts: Readonly<Record<string, number>> };
}

export type StageLine = { readonly seq?: number; readonly at?: string; readonly organ?: string; readonly gen?: number; readonly type?: string; readonly [k: string]: unknown };

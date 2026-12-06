// DESKTOP-ELAN-STAGE — the Elan stage as one pure reducer (내부 문서 `ELAN-STAGE-UX` §2 · §4).
//
// S: an organ that forms for a chat writes organ-event@1 lines (src/kit/elan-organ/events.ts); the Work view folds them into a
//    board, but the chat itself showed nothing of the Elans, their bodies or what passes between them.
// C: the stage has to be honest (every movement = one real line · calm when idle) and testable without a browser — the swarm
//    mock (seat-state/OP/elan-stage-ux) kept its state inside DOM nodes and timers.
// Q: one function from (stage, line) to the next stage — tiles, their badges, and the effects to draw?
// A: `reduceStage(state, line, policy)`. Tiles carry name · department colour · body badge · brain badge · node ⊕ node kind ·
//    status · since · last line. Effects are an id-ordered list a renderer consumes once (pulse · fly · ask · ripple · beam ·
//    divide · autopsy …); the reducer folds bursts (> burstPerSecond of one kind in one second) into a count. No imports: the
//    page (apps/pwa) and the sim scene both run this same file.
//
// 세 얼굴: 관측 = `stage.ticker` (the last lines as type · who · text) / 판단 근거 = each tile keeps the seq of the line that last
//          changed it (`seq`) / 수복과 인계 = an unknown type changes no tile but stays on the ticker; a new gen restarts the stage.

export type BodyKind = string;
export type TileStatus = 'joining' | 'idle' | 'running' | 'needs-you' | 'rework' | 'failed' | 'done' | 'down';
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

/** One check of the shared checklist (see StageEffect.items). */
export interface StageCheckItem { readonly id?: string; readonly label: string; readonly ok: boolean | null; readonly detail?: string | null }

/** The identity of a check on every checklist (stage · Work board): its id, else its label. */
export function checkKey(c: { readonly id?: string | null; readonly label: string }): string {
  return c.id ?? `label:${c.label}`;
}

/** Pure: the checks one organ line carries, in the ONE checklist shape — every line kind that speaks of checks folds here, so
 *  the stage and the Work board read them the same way: `consistency-check` (checks[] · the copilot bridge, the KD replay) ·
 *  `checks.declared` (ELAN-STAGE-LIVE-RUN mission folder: every check, not checked yet) · `check.result` (one check's result).
 *  null = the line is not about checks. */
export function checkItemsOf(line: { readonly type?: unknown; readonly [k: string]: unknown }): StageCheckItem[] | null {
  const s = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
  const item = (c: Record<string, unknown>, id: unknown, okRaw: unknown): StageCheckItem => {
    const label = s(c.label) ?? s(id) ?? 'check';
    const detail = s(c.detail);
    return { id: checkKey({ id: s(id), label }), label, ok: okRaw === true ? true : okRaw === null ? null : false, ...(detail ? { detail } : {}) };
  };
  const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((c): c is Record<string, unknown> => !!c && typeof c === 'object' && !Array.isArray(c)) : []);
  if (line.type === 'consistency-check') return list(line.checks).map((c) => item(c, c.id, c.ok));
  if (line.type === 'checks.declared') return list(line.checks).map((c) => item(c, c.id, null));
  if (line.type === 'check.result') return [item(line as Record<string, unknown>, line.check, line.ok)];
  return null;
}

/** Pure: the newest status per check (checkKey) — a later line replaces an earlier one, new checks join at the end. */
export function mergeChecks(prev: readonly StageCheckItem[], next: readonly StageCheckItem[]): StageCheckItem[] {
  const key = checkKey;
  const out = [...prev];
  for (const c of next) {
    const i = out.findIndex((p) => key(p) === key(c));
    if (i >= 0) out[i] = c; else out.push(c);
  }
  return out;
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

/** Pure: «Design» for the tile «Design Elan» (an Elan with no name yet: its id without «elan-»). */
export function shortName(state: Pick<StageState, 'tiles'>, id: string | null): string {
  if (!id) return 'all';
  const n = state.tiles[id]?.name ?? id;
  if (n !== id) return n.endsWith(' Elan') ? n.slice(0, -5) : n;
  const bare = id.replace(/^elan-/u, '');
  return bare.charAt(0).toUpperCase() + bare.slice(1);
}

/** Pure: one timeline line — «Design → Promo: booth-v2.png handed over» · «Promo ⋯ Design: waits for …» · «Captain → all: …». */
export function interactionText(state: Pick<StageState, 'tiles'>, i: StageInteraction): string {
  const a = shortName(state, i.from);
  if (i.to === null) return `${a} → all: ${i.what}`;
  if (i.to === i.from) return `${a}: ${i.what}`;
  return `${a} ${i.kind === 'wait' ? '⋯' : '→'} ${shortName(state, i.to)}: ${i.what}`;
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

export function initialStage(): StageState {
  return {
    organ: null, gen: 0, phase: 'chat', title: null, goal: null, captain: null, tiles: {}, order: [], depts: {}, nodes: {}, owners: {},
    effects: [], nextEffect: 1, lastSeq: 0, clock: null, artifacts: [], summary: null, lesson: null, sendBack: false, failedChecks: [], wires: [], interactions: [], review: [], ticker: [],
    burst: { second: '', counts: {} },
  };
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const cut = (s: string | null, n: number): string | null => (s === null ? null : s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Pure: pulse dot size for a line of this length (policy.effects.pulse). */
export function pulseSize(text: string | null, p: StagePolicy['effects']['pulse']): number {
  const v = p.base + Math.log2((text ?? '').length + 2) * p.perLog2;
  return Math.round(Math.max(p.minSize, Math.min(p.maxSize, v)) * 100) / 100;
}

/** Pure: the brain words of a route like `acp:claude-code · claude:claude-sonnet-5` (structured `brain` wins). */
export function brainOf(line: StageLine): { route: string; model: string | null } | null {
  const b = obj(line.brain);
  if (b && str(b.route)) return { route: b.route as string, model: str(b.model) };
  if (typeof line.brain === 'string' && line.brain) return { route: line.brain, model: null };
  // node.progress notes of the KD driver end in «(acp:<agent> · <family>:<model>)».
  const note = str(line.note);
  if (!note || !note.endsWith(')')) return null;
  const open = note.lastIndexOf('(');
  if (open < 0) return null;
  const parts = note.slice(open + 1, -1).split('·').map((p) => p.trim()).filter(Boolean);
  if (!parts.length || !parts[0]!.includes(':')) return null;
  const model = parts[1] ? parts[1].slice(parts[1].indexOf(':') + 1) : null;
  return { route: parts[0]!, model };
}

function bodyFor(policy: StagePolicy, explicit: unknown, route: string | null, captain: boolean): StageTile['body'] {
  const label = (k: string) => policy.bodies.labels[k] ?? k;
  const named = str(explicit);
  if (named && policy.bodies.labels[named]) return { kind: named, label: label(named), derived: false };
  if (route) {
    const scheme = route.split(':')[0]!;
    const k = policy.bodies.fromRoute[scheme];
    if (k) return { kind: k, label: label(k), derived: true };
  }
  if (captain) return { kind: policy.bodies.captain, label: label(policy.bodies.captain), derived: true };
  return null;
}

function kindFor(policy: StagePolicy, line: StageLine, decl: StageState['nodes'][string] | undefined): { kind: string; derived: boolean } {
  const kinds = policy.nodeKinds.kinds;
  const own = str(line.nodeKind) ?? decl?.nodeKind ?? null;
  if (own && kinds.includes(own)) return { kind: own, derived: false };
  const tool = decl?.tool ?? null;
  if (tool && kinds.includes(tool)) return { kind: tool, derived: false };
  const mapped = tool ? policy.nodeKinds.toolKind[tool] : undefined;
  return { kind: mapped ?? 'unit', derived: true };
}

/** Pure: which members show as tiles and how many fold into the «+N» group tile. */
export function visibleTiles(state: StageState, policy: StagePolicy): { shown: string[]; folded: string[] } {
  const members = state.order.filter((id) => id !== state.captain);
  const shown = [...(state.captain && state.tiles[state.captain] ? [state.captain] : []), ...members.slice(0, policy.tiles.membersMax)];
  return { shown, folded: members.slice(policy.tiles.membersMax) };
}

/** Pure: elapsed ms of a tile's current node against the stage clock (null when it has none). */
export function tileElapsedMs(tile: StageTile, clock: string | null): number | null {
  if (!tile.since || !clock) return null;
  const ms = Date.parse(tile.until ?? clock) - Date.parse(tile.since);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

/** A line the page draws without motion (§8a): the standing wires, and — under reduce-motion — the recent interactions too. */
export interface StaticWire {
  readonly key: string;
  readonly kind: EffectKind;
  readonly from: string;
  /** null with `ids` = radial lines to those Elans (a signal to the organ). */
  readonly to: string | null;
  readonly ids?: readonly string[];
  readonly label: string;
  readonly seq: number;
  readonly dashed: boolean;
  readonly red: boolean;
  /** A speech bubble at the curve's middle (an open question). */
  readonly bubble: boolean;
}

/**
 * Pure: the static interaction lines of a stage. Always the standing wires (a wait = dashed · an open question = a bubble on a
 * curve · an answer = solid); with `recent` (the OS reduce-motion setting) also the last interactions of the timeline as still
 * lines (a handoff · a red send-back arrow with its reason · radial signal lines · an assign card) instead of motion. A kind
 * switched off in grammar.kinds draws no line here either.
 */
export function stageWires(state: StageState, policy: StagePolicy, opts: { recent: boolean }): StaticWire[] {
  const on = (k: EffectKind) => policy.grammar.kinds[k] !== false;
  const out: StaticWire[] = [];
  const has = (id: string | null) => !!id && !!state.tiles[id];
  // Every open wire stays in the state; the page shows the newest grammar.interactions.wiresMax of them.
  for (const w of state.wires.slice(-policy.grammar.interactions.wiresMax)) {
    if (!on(w.kind) || !has(w.from) || !has(w.to)) continue;
    out.push({ key: `w${w.seq}:${w.kind}`, kind: w.kind, from: w.from, to: w.to, label: w.label, seq: w.seq, dashed: w.kind !== 'answer', red: false, bubble: w.kind === 'question' });
  }
  if (opts.recent) {
    for (const i of state.interactions) {
      if (i.kind === 'question' || i.kind === 'answer' || i.kind === 'wait' || !on(i.kind) || !has(i.from)) continue;
      const label = i.what;
      if (i.to === null) {
        const ids = state.order.filter((id) => id !== i.from && state.tiles[id]?.status !== 'down');
        out.push({ key: `i${i.seq}:${i.kind}`, kind: i.kind, from: i.from, to: null, ids, label, seq: i.seq, dashed: false, red: false, bubble: false });
      } else if (has(i.to)) out.push({ key: `i${i.seq}:${i.kind}`, kind: i.kind, from: i.from, to: i.to, label, seq: i.seq, dashed: false, red: i.kind === 'reject', bubble: false });
    }
  }
  return out;
}

/** Pure: fold a whole log (a replay · a page of the store). */
export function foldStage(lines: readonly StageLine[], policy: StagePolicy, from: StageState = initialStage()): StageState {
  let s = from;
  for (const l of lines) s = reduceStage(s, l, policy);
  return s;
}

/** Pure: the next stage after one organ-event@1 line. */
export function reduceStage(prev: StageState, line: StageLine, policy: StagePolicy): StageState {
  const type = str(line.type);
  const seq = typeof line.seq === 'number' ? line.seq : prev.lastSeq + 1;
  if (!type || seq <= prev.lastSeq) return prev;
  const gen = typeof line.gen === 'number' ? line.gen : 1;
  // A new generation of the organ (or another organ) starts the stage over.
  let base = prev;
  if ((prev.organ && str(line.organ) && line.organ !== prev.organ) || (prev.gen && gen > prev.gen)) base = { ...initialStage() };

  const tiles: Record<string, StageTile> = { ...base.tiles };
  let order = [...base.order];
  let depts = base.depts;
  let nodes = base.nodes;
  const owners: Record<string, string> = { ...base.owners };
  const effects: StageEffect[] = [...base.effects];
  let nextEffect = base.nextEffect;
  let { phase, title, goal, captain, summary, lesson, sendBack, failedChecks } = base;
  let wires = [...base.wires];
  let interactions = base.interactions;
  let artifacts = base.artifacts;
  let review = base.review ?? [];
  const at = str(line.at);
  const clock = at && (!base.clock || at > base.clock) ? at : base.clock;
  const second = (at ?? '').slice(0, 19);
  const counts: Record<string, number> = base.burst.second === second ? { ...base.burst.counts } : {};
  const max = policy.tiles.lastLineMax;
  const prog = policy.tiles.progress;

  const colorOf = (id: string | null | undefined): string => (id && tiles[id]?.color) || policy.colors.fallback;
  const effect = (e: Omit<StageEffect, 'id' | 'seq' | 'count' | 'second'>): void => {
    // A kind switched off in the grammar draws nothing (the tile colours and the ticker still change).
    if (policy.grammar.kinds[e.kind] === false) return;
    counts[e.kind] = (counts[e.kind] ?? 0) + 1;
    if (counts[e.kind]! > policy.effects.burstPerSecond) {
      for (let i = effects.length - 1; i >= 0; i -= 1) {
        if (effects[i]!.kind === e.kind && effects[i]!.second === second) { effects[i] = { ...effects[i]!, count: effects[i]!.count + 1 }; return; }
      }
    }
    effects.push({ ...e, id: nextEffect, seq, count: 1, second });
    nextEffect += 1;
  };
  const deptElan = (dept: string | null): string | null => {
    if (!dept) return null;
    const d = depts[dept];
    if (d?.elan) return d.elan;
    return order.find((id) => tiles[id]?.dept === dept) ?? null;
  };
  /** The Elan a node line belongs to: its own `elan`, the node's holder, else its department's Elan. */
  const elanOf = (l: StageLine): string | null => {
    const own = str(l.elan) ?? str(l.member);
    if (own && tiles[own]) return own;
    const node = str(l.node);
    if (node && owners[node] && tiles[owners[node]!]) return owners[node]!;
    return deptElan(str(l.dept) ?? (node ? nodes[node]?.dept ?? null : null));
  };
  const put = (id: string, patch: Partial<StageTile>): void => {
    const t = tiles[id];
    if (t) tiles[id] = { ...t, ...patch, seq };
  };
  const ensure = (id: string, init: { name?: string | null; dept?: string | null; captain?: boolean; body?: unknown; parent?: string | null }): StageTile => {
    const have = tiles[id];
    const dept = init.dept ?? have?.dept ?? null;
    const isCaptain = init.captain ?? have?.captain ?? false;
    const d = dept ? depts[dept] : undefined;
    const t: StageTile = {
      id, name: init.name ?? have?.name ?? id, captain: isCaptain, dept, deptLabel: d?.label ?? have?.deptLabel ?? null,
      color: d?.color ?? have?.color ?? (init.parent ? tiles[init.parent]?.color : null) ?? policy.colors.fallback,
      body: bodyFor(policy, init.body, null, isCaptain) ?? have?.body ?? null, brain: have?.brain ?? null,
      node: have?.node ?? null, nodeLabel: have?.nodeLabel ?? null, nodeKind: have?.nodeKind ?? null, nodeKindDerived: have?.nodeKindDerived ?? false,
      status: have?.status ?? 'joining', since: have?.since ?? null, until: have?.until ?? null, progress: have?.progress ?? 0, lastLine: have?.lastLine ?? null,
      ask: have?.ask ?? null, askNode: have?.askNode ?? null, doctor: have?.doctor ?? false, parent: init.parent ?? have?.parent ?? null, seq,
    };
    tiles[id] = t;
    if (!order.includes(id)) order = isCaptain ? [id, ...order] : [...order, id];
    return t;
  };
  const live = (except?: string | null): string[] => order.filter((id) => id !== except && tiles[id]?.status !== 'down');
  const ix = policy.grammar.interactions;
  /** One Elan ↔ Elan interaction on the timeline (it is there even when its effect kind is switched off, like the ticker). */
  const interact = (kind: EffectKind, from: string, to: string | null, what: string): void => {
    interactions = [...interactions, { seq, kind, from, to, what: cut(what, max) ?? '' }].slice(-ix.timelineMax);
  };
  const wire = (w: Omit<StageWire, 'seq'>): void => {
    // A wait between the same two Elans gathers its nodes (one dashed line, every node still waited on kept).
    const prev = w.kind === 'wait' ? wires.find((x) => x.kind === 'wait' && x.from === w.from && x.to === w.to) : undefined;
    const merged = prev ? { ...w, on: [...new Set([...(prev.on ?? []), ...(w.on ?? [])])], nodes: [...new Set([...(prev.nodes ?? []), ...(w.nodes ?? [])])] } : w;
    wires = [...wires.filter((x) => !(x.kind === w.kind && x.from === w.from && x.to === w.to) && !(w.kind === 'answer' && x.kind === 'question' && x.from === w.from && x.to === w.to)), { ...merged, seq }];
    // Open questions and waits stay until answered / resolved (the page shows the newest grammar.interactions.wiresMax);
    // only closed lines (answers) are trimmed here.
    const answers = wires.filter((x) => x.kind === 'answer');
    if (answers.length > ix.wiresMax) { const drop = new Set(answers.slice(0, answers.length - ix.wiresMax)); wires = wires.filter((x) => !drop.has(x)); }
  };
  /** A node is done (or handed over · or its waiting node started): the waits on it shrink, an empty wait goes. */
  const unwait = (pred: (w: StageWire) => boolean, node: string | null, side: 'on' | 'nodes'): void => {
    wires = wires.flatMap((w) => {
      if (w.kind !== 'wait' || !pred(w)) return [w];
      if (node === null) return [];
      const left = (w[side] ?? []).filter((n) => n !== node);
      if (left.length === (w[side] ?? []).length) return [w];
      return left.length ? [{ ...w, [side]: left }] : [];
    });
  };
  const itemOf = (l: StageLine): string => cut((str(l.artifact) ?? str(l.text) ?? '').split('/').pop() ?? '', 34) ?? '';

  const text = str(line.text) ?? str(line.note) ?? str(line.say);
  let who: string | null = null;

  switch (type) {
    case 'goal.received':
      goal = str(line.goal) ?? text;
      effect({ kind: 'goal', label: cut(goal, max) ?? undefined });
      break;
    case 'organ.formed': {
      title = str(line.title);
      const raw = obj(line.depts) ?? {};
      const nextDepts: Record<string, { label: string | null; color: string | null; elan: string | null }> = {};
      for (const [k, v] of Object.entries(raw)) {
        const d = obj(v) ?? {};
        nextDepts[k] = { label: str(d.label), color: str(d.color), elan: str(d.elan) };
      }
      depts = nextDepts;
      const nextNodes: Record<string, StageState['nodes'][string]> = {};
      for (const n of Array.isArray(line.nodes) ? line.nodes : []) {
        const o = obj(n);
        const id = o ? str(o.id) : null;
        if (o && id) nextNodes[id] = { label: str(o.label), dept: str(o.dept), tool: str(o.tool), nodeKind: str(o.nodeKind) };
      }
      nodes = nextNodes;
      phase = 'bloomed';
      // Every declared department Elan gets its tile now (joining); member.joined then lights it.
      for (const [k, d] of Object.entries(depts)) {
        if (!d.elan) continue;
        const isCaptain = k === 'captain' || (obj(raw[k])?.captain === true);
        if (isCaptain) captain = d.elan;
        ensure(d.elan, { dept: k, captain: isCaptain, name: null });
      }
      effect({ kind: 'bloom', ids: [...order] });
      break;
    }
    case 'member.joined': {
      const m = obj(line.member);
      const id = m ? str(m.id) : str(line.member);
      if (!id) break;
      const isCaptain = m?.role === 'captain' || id === captain;
      if (isCaptain && !captain) captain = id;
      const dept = (m ? str(m.dept) : null) ?? (isCaptain ? Object.keys(depts).find((k) => depts[k]?.elan === id) ?? null : Object.keys(depts).find((k) => depts[k]?.elan === id) ?? null);
      if (phase === 'chat') phase = 'bloomed';
      ensure(id, { name: m ? str(m.name) : null, dept, captain: isCaptain, body: m?.body ?? line.body });
      put(id, { status: tiles[id]!.status === 'joining' ? 'idle' : tiles[id]!.status });
      who = id;
      effect({ kind: 'join', to: id, color: colorOf(id) });
      break;
    }
    case 'captain.elected': {
      const id = str(line.member);
      if (!id) break;
      if (captain && captain !== id && tiles[captain]) tiles[captain] = { ...tiles[captain]!, captain: false };
      captain = id;
      ensure(id, { captain: true });
      order = [id, ...order.filter((x) => x !== id)];
      put(id, { status: 'running', lastLine: cut(str(line.why), max) });
      who = id;
      effect({ kind: 'crown', to: id, color: colorOf(id) });
      break;
    }
    case 'assign': {
      const from = str(line.from);
      const to = str(line.to);
      const tasks = Array.isArray(line.tasks) ? line.tasks.filter((t): t is string => typeof t === 'string') : [];
      if (!to) break;
      ensure(to, {});
      for (const t of tasks) owners[t] = to;
      put(to, { lastLine: cut(`assigned ${tasks.length === 1 ? nodes[tasks[0]!]?.label ?? tasks[0] : `${tasks.length} tasks`}`, max) });
      who = from;
      const what = tasks.length === 1 ? cut(nodes[tasks[0]!]?.label ?? tasks[0]!, 40)! : `${tasks.length} tasks`;
      effect({ kind: 'fly', from: from ?? undefined, to, color: colorOf(to), label: what, chips: tasks.length });
      if (from) interact('fly', from, to, from === to ? `keeps ${what}` : `${what} assigned`);
      break;
    }
    case 'node.started': {
      const id = elanOf(line);
      const node = str(line.node);
      if (!id) break;
      if (node) { owners[node] = id; unwait((w) => w.from === id, node, 'nodes'); }
      const decl = node ? nodes[node] : undefined;
      const k = kindFor(policy, line, decl);
      const brain = brainOf(line);
      const body = bodyFor(policy, line.body, brain?.route ?? null, tiles[id]?.captain ?? false);
      put(id, {
        status: 'running', node, nodeLabel: decl?.label ?? node, nodeKind: k.kind, nodeKindDerived: k.derived, since: at, until: null, progress: prog.start,
        lastLine: cut(text, max), ...(brain ? { brain: brain.model ?? brain.route } : {}),
        ...(body && (!tiles[id]?.body || tiles[id]!.body!.derived) ? { body } : {}),
      });
      who = id;
      break;
    }
    case 'node.progress': {
      const id = elanOf(line);
      if (!id) break;
      const t = tiles[id]!;
      const brain = brainOf(line);
      const body = brain ? bodyFor(policy, null, brain.route, t.captain) : null;
      put(id, {
        status: t.status === 'idle' || t.status === 'joining' || t.status === 'done' ? 'running' : t.status,
        progress: Math.min(prog.cap, Math.round((Math.max(t.progress, prog.start) + prog.step) * 100) / 100),
        lastLine: cut(text, max), ...(brain ? { brain: brain.model ?? brain.route } : {}),
        ...(body && (!t.body || t.body.derived) ? { body } : {}),
      });
      who = id;
      break;
    }
    case 'node.done': {
      const id = elanOf(line);
      if (!id) break;
      put(id, { status: 'done', progress: 1, until: at, lastLine: cut(text, max) ?? tiles[id]!.lastLine });
      if (str(line.node)) unwait((w) => w.to === id, str(line.node), 'on');
      who = id;
      effect({ kind: 'done', to: id, color: policy.colors.ok });
      break;
    }
    case 'node.failed': {
      const id = elanOf(line);
      if (!id) break;
      put(id, { status: 'failed', until: at, lastLine: cut(text, max) });
      who = id;
      effect({ kind: 'ripple', to: id, red: true, color: policy.colors.fail });
      break;
    }
    case 'signal.sent': {
      const from = str(line.from);
      const to = str(line.to);
      if (!from) break;
      who = from;
      if (from && tiles[from]) put(from, { lastLine: cut(text ? `⟶ ${text}` : null, max) ?? tiles[from]!.lastLine });
      // a person's steer / stop (eln elan steer · stop — ELAN-STAGE-LIVE-RUN) shows on the Elan it reached (its tile is the Elan id
      // once it started, the slot before)
      const reached = (line.kind === 'steer' || line.kind === 'stop') ? [str(line.elan), to, str(line.slot)].find((id) => id && tiles[id]) ?? null : null;
      if (reached && !(from && tiles[from])) put(reached, { lastLine: cut(`${line.kind === 'steer' ? 'Steer' : 'Stop'} from ${str(line.who) ?? from}: ${text ?? ''}`, max) });
      const size = pulseSize(text, policy.effects.pulse);
      const sk = str(line.kind);
      const label = cut(text ?? sk ?? '', ix.labelMax) ?? '';
      if (reached) effect({ kind: 'pulse', from, to: reached, color: colorOf(from), size });
      else if (to && tiles[to] && to !== from && sk && ix.questionKinds.includes(sk)) {
        // An Elan asks another: a one-line bubble on a curve between the two; it stays until the answer comes back.
        effect({ kind: 'question', from, to, color: colorOf(from), label });
        wire({ kind: 'question', from, to, label });
        interact('question', from, to, `asks «${label}»`);
      } else if (to && tiles[to] && to !== from && sk && ix.answerKinds.includes(sk)) {
        // The answer: the open question between the two becomes a solid line.
        effect({ kind: 'answer', from, to, color: colorOf(from), label });
        wire({ kind: 'answer', from: to, to: from, label });
        interact('answer', from, to, `answers «${label}»`);
      } else if (to && tiles[to] && to !== from && sk && ix.waitKinds.includes(sk)) {
        // A dependency: a dashed line from the waiting Elan to the one it waits on, until that is done or handed over.
        const on = Array.isArray(line.on) ? line.on.filter((n): n is string => typeof n === 'string') : str(line.on) ? [line.on as string] : [];
        const waiting = Array.isArray(line.nodes) ? line.nodes.filter((n): n is string => typeof n === 'string') : str(line.node) ? [line.node as string] : [];
        effect({ kind: 'wait', from, to, color: colorOf(from), label });
        wire({ kind: 'wait', from, to, label, on, nodes: waiting });
        interact('wait', from, to, `waits for ${on.length ? on.map((n) => nodes[n]?.label ?? n).join(', ') : label}`);
      } else if (to && tiles[to]) effect({ kind: 'pulse', from, to, color: colorOf(from), size });
      else if (to !== 'organ') {
        // No addressee, or one with no tile (a role · a door): nothing honest to draw a line to — the ticker still says it.
      } else if (tiles[from]) {
        // To the organ: radial lines from the sender to every live Elan, with the signal's name on a chip.
        const clause = (text ?? '').split(/\s[—·(]/u)[0]!.trim();
        const name = cut(sk ? (clause && clause !== sk ? `${sk} · ${clause}` : sk) : clause || 'signal', 32) ?? 'signal';
        effect({ kind: 'signal', from, ids: live(from), color: colorOf(from), label: name });
        interact('signal', from, null, name);
      } else effect({ kind: 'pulse', from, ids: live(from), color: colorOf(from), size }); // to the organ from a sender with no tile (a door · a role)
      break;
    }
    case 'handoff': {
      const from = str(line.from);
      const to = str(line.to);
      if (!from || !to) break;
      ensure(to, {});
      who = from;
      const item = itemOf(line);
      // What it waited on arrived: the receiver's wait on the sender lets go of the dependency this handoff carries
      // (`fromNode` — the sender's node); every other dependency keeps the dashed line. A handoff that names no sender node
      // clears nothing (node.done of the dependency still does).
      // The receiving node must be one of the wait's waiting nodes (an unrelated delivery of the same item clears nothing).
      const carried = str(line.fromNode);
      const into = str(line.node);
      if (carried && into) unwait((w) => w.from === to && w.to === from && (w.nodes ?? []).includes(into), carried, 'on');
      if (sendBack && from === captain && to !== from) {
        // The send-back of an open failed check: a red return arrow from the reviewer to the maker with its one-line reason,
        // the maker's tile asks for rework and shakes once.
        sendBack = false;
        const reason = cut(failedChecks.length ? failedChecks.join(' · ') : text ?? 'sent back', ix.labelMax) ?? 'sent back';
        failedChecks = [];
        // The send-back names the rework unit (the board queues its card in «To do»): the tile points at it too.
        const rework = str(line.node);
        if (rework) owners[rework] = to;
        put(to, { status: 'rework', lastLine: cut(text ? `✗ ${text}` : null, max), ...(rework ? { node: rework, nodeLabel: nodes[rework]?.label ?? rework } : {}) });
        effect({ kind: 'reject', from, to, red: true, color: policy.colors.fail, label: reason });
        effect({ kind: 'ripple', to, red: true, color: policy.colors.fail });
        // The maker's tile shakes once when the red arrow lands (the rejection bounces back).
        effect({ kind: 'shake', from, to, red: true, color: policy.colors.fail });
        interact('reject', from, to, `sent back — ${reason}`);
      } else if (from === to) {
        // A handoff inside one Elan (step to step): the item turns over its own tile.
        put(to, { lastLine: cut(text ? `↻ ${text}` : null, max) ?? tiles[to]!.lastLine });
        effect({ kind: 'handoff', from, to, color: colorOf(from), label: item });
        interact('handoff', from, to, `${item} → its next step`);
      } else {
        // Between two Elans: the item flies along the line to the receiver, which pulses when it lands.
        put(to, { lastLine: cut(text ? `⇠ ${text}` : null, max) ?? tiles[to]!.lastLine });
        effect({ kind: 'handoff', from, to, color: colorOf(from), label: item });
        interact('handoff', from, to, `${item} handed over`);
      }
      break;
    }
    case 'artifact.produced': {
      const a = obj(line.artifact) ?? (str(line.artifact) ? { id: line.artifact } : null);
      const id = elanOf(line) ?? captain;
      if (!a || !str(a.id)) break;
      const art: StageArtifact = { id: a.id as string, title: str(a.title) ?? (a.id as string), kind: str(a.kind), by: id ? tiles[id]?.name ?? id : null, color: colorOf(id), seq };
      artifacts = [...artifacts.filter((x) => x.id !== art.id), art];
      if (id) put(id, { lastLine: cut(`▣ ${art.title}`, max) });
      who = id;
      effect({ kind: 'shelf', from: id ?? undefined, color: art.color, label: cut(art.title, 40)!, ids: [art.id] });
      break;
    }
    case 'human.needed': {
      const id = elanOf(line) ?? captain;
      if (!id) break;
      const ask = str(line.ask) ?? text ?? 'Needs you';
      put(id, { status: 'needs-you', ask: cut(ask, max), askNode: str(line.node) ?? tiles[id]?.node ?? null });
      who = id;
      effect({ kind: 'ask', to: id, color: policy.colors.ask });
      break;
    }
    case 'human.replied': {
      const id = elanOf(line) ?? captain;
      if (!id) break;
      put(id, { status: 'running', ask: null, askNode: null, lastLine: cut(text ? `you: ${text}` : null, max) });
      who = id;
      effect({ kind: 'reply', to: id, color: colorOf(id) });
      break;
    }
    case 'consistency-check': case 'checks.declared': case 'check.result': {
      const all = checkItemsOf(line) ?? [];
      review = mergeChecks(review, all);
      // A check not run yet (ok: null) only lists; the sweep, the send-back and the captain's line are the checks that ran.
      const items = all.filter((c) => c.ok !== null);
      if (!items.length) break;
      const failed = items.filter((c) => !c.ok);
      if (failed.length) { sendBack = true; failedChecks = [...failedChecks, ...failed.map((c) => c.label)]; }
      if (captain) put(captain, { lastLine: cut(items.map((c) => `${c.ok ? '✓' : '✗'} ${c.label}`).join(' · '), max) });
      who = captain;
      // One sweep of checks per second: later lines in the same second join the sweep instead of starting a new one.
      let merged = false;
      for (let i = effects.length - 1; i >= 0; i -= 1) {
        const e = effects[i]!;
        if (e.kind === 'checks' && e.second === second && second) {
          effects[i] = { ...e, items: [...(e.items ?? []), ...items], count: e.count + 1 };
          merged = true;
          break;
        }
      }
      if (!merged) effect({ kind: 'checks', to: captain ?? undefined, items });
      const maker = str(line.maker);
      if (failed.length && maker && tiles[maker]) effect({ kind: 'ripple', from: captain ?? undefined, to: maker, red: true, color: policy.colors.fail });
      break;
    }
    case 'conflict-resolved': {
      if (!captain) break;
      put(captain, { lastLine: cut(text ? `decision: ${text}` : null, max) });
      who = captain;
      effect({ kind: 'ripple', to: captain, color: colorOf(captain) });
      // The captain's decision card: red while a failed check is open (its send-back follows), the captain's colour otherwise.
      effect({
        kind: 'decision', to: captain, red: sendBack, color: sendBack ? policy.colors.fail : colorOf(captain),
        label: cut(text ?? str(line.check) ?? 'decision', policy.grammar.decisionLabelMax) ?? undefined,
      });
      break;
    }
    case 'aggregate': {
      if (!captain) break;
      const into = obj(line.into);
      const ids = live(captain).filter((id) => id !== captain);
      put(captain, { status: 'running', node: 'aggregate', nodeLabel: str(into?.title) ?? 'aggregate', since: at, until: null, progress: prog.cap, lastLine: cut(`aggregate ← ${ids.length} Elans`, max) });
      who = captain;
      effect({ kind: 'beam', to: captain, ids, color: policy.colors.captainGlow });
      break;
    }
    case 'scale.out': {
      const from = str(line.from);
      const m = obj(line.member);
      const id = m ? str(m.id) : str(line.member);
      if (!from || !id || !tiles[from]) break;
      const parent = tiles[from]!;
      ensure(id, { name: (m ? str(m.name) : null) ?? `${parent.name} · 2`, dept: parent.dept, parent: from, body: m?.body ?? line.body });
      put(id, { status: 'idle' });
      put(from, { lastLine: cut(text ? `⇉ ${text}` : null, max) ?? parent.lastLine });
      who = from;
      effect({ kind: 'divide', from, to: id, color: parent.color });
      break;
    }
    case 'member.left': {
      // a slot that never got its Elan (the door refused) leaves the stage; one that worked stays as it ended
      const id = str(line.member) ?? (obj(line.member) ? str(obj(line.member)!.id) : null);
      const t = id ? tiles[id] : undefined;
      if (!id || !t || t.captain) break;
      if (t.status === 'idle' || t.status === 'joining') {
        delete tiles[id];
        order = order.filter((x) => x !== id);
        for (const [node, owner] of Object.entries(owners)) if (owner === id) delete owners[node];
      }
      break;
    }
    case 'member.down': {
      const id = str(line.member) ?? (obj(line.member) ? str(obj(line.member)!.id) : null);
      if (!id || !tiles[id]) break;
      put(id, { status: 'down', lastLine: cut(text, max) });
      who = id;
      effect({ kind: 'ripple', to: id, color: policy.colors.down });
      break;
    }
    case 'autopsy': {
      const id = str(line.member) ?? (obj(line.member) ? str(obj(line.member)!.id) : null);
      if (!id || !tiles[id]) break;
      put(id, { status: 'down', doctor: true, lastLine: cut(text ? `autopsy: ${text}` : null, max) });
      who = id;
      effect({ kind: 'autopsy', to: id, color: policy.colors.doctor });
      if (captain && captain !== id) effect({ kind: 'pulse', from: id, to: captain, color: policy.colors.doctor, size: policy.effects.pulse.minSize });
      break;
    }
    case 'shared':
      if (str(line.from) && tiles[str(line.from)!]) {
        // Shared out (memory · a link): radial lines from the sharer to every live Elan with the target on a chip.
        const from = str(line.from)!;
        const name = cut(`shared · ${(str(line.target) ?? text ?? '').replace(/^https?:\/\//u, '').split('/')[0]}`, 28) ?? 'shared';
        put(from, { lastLine: cut(`shared → ${str(line.target) ?? text ?? ''}`, max) });
        who = from;
        effect({ kind: 'signal', from, ids: live(from), color: policy.colors.ok, label: name });
        interact('signal', from, null, name);
      }
      // No sharer on the line: nothing is drawn (no guessed sharer) — the ticker still says it.
      break;
    case 'organ.dissolved':
      phase = 'dissolved';
      summary = str(line.text) ?? str(line.reason) ?? str(line.say);
      sendBack = false;
      failedChecks = [];
      wires = [];
      effect({ kind: 'collapse', to: captain ?? undefined, ids: [...order] });
      break;
    case 'memory.saved':
      lesson = str(line.lesson);
      break;
    default:
      break;
  }

  const ticker = [...base.ticker, { seq, type, who, text: cut(text, max) ?? '' }].slice(-policy.tiles.tickerMax);
  return {
    organ: str(line.organ) ?? base.organ, gen: Math.max(base.gen, gen), phase, title, goal, captain, tiles, order, depts, nodes, owners,
    effects: effects.slice(-policy.effects.keep), nextEffect, lastSeq: seq, clock, artifacts, summary, lesson, sendBack, failedChecks, wires, interactions, review, ticker,
    burst: { second, counts },
  };
}

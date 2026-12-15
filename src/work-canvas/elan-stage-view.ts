import type { EffectKind, StageInteraction, StagePolicy, StageState, StageTile } from './elan-stage-model.js';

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

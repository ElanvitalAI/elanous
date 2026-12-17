import { useEffect, useState } from 'react';
import { readStageEffects, STAGE_EFFECTS_EVENT } from '@/lib/elan-stage-client';
import { ctr, edge, interactionPath, type FxPoint, type FxRect } from '@/lib/elan-stage-fx';
import type { StageEffect, StagePolicy, StageState, StaticWire } from '../../../../../src/work-canvas/elan-stage';

/**
 * The tile half of the visual grammar (ELAN-STAGE-UX §8), only for effects that came from a real line and only with motion
 * on (the caller returns before this under Effects off / reduce-motion): bloom/join = the tile opens from the captain's corner
 * (grammar.petals · once per tile) · shake = the send-back's maker shakes when the red return arrow lands (grammar.shake) ·
 * collapse = the member tiles fold back into the captain tile (grammar.foldBack). Web Animations only — nothing loops.
 */
export function tileMotions(effects: readonly StageEffect[], policy: StagePolicy, tiles: ReadonlyMap<string, HTMLElement>, captain: string | null, petaled: Set<string>, running: Animation[] = []): number {
  const g = policy.grammar;
  const d = policy.effects.durationsMs;
  let started = 0;
  const animate = (el: HTMLElement | undefined, frames: Keyframe[], opts: KeyframeAnimationOptions): void => {
    if (!el || typeof el.animate !== 'function') return;
    const a = el.animate(frames, opts);
    // Kept so Effects off / reduce-motion can cancel a motion already under way.
    if (a) { running.push(a); a.onfinish = () => { const i = running.indexOf(a); if (i >= 0) running.splice(i, 1); }; }
    started += 1;
  };
  let petal = 0;
  const cap = captain ? tiles.get(captain) : undefined;
  for (const e of effects) {
    if (e.kind === 'bloom' || e.kind === 'join') {
      for (const id of e.kind === 'bloom' ? e.ids ?? [] : e.to ? [e.to] : []) {
        const el = tiles.get(id);
        if (petaled.has(id) || !el) continue;
        petaled.add(id);
        // From the captain's corner: a member tile starts over the captain tile's top-left, small, and opens into place.
        const c = id !== captain ? cap?.getBoundingClientRect() : undefined;
        const r = c ? el.getBoundingClientRect() : undefined;
        const from = c && r ? `translate(${c.left - r.left}px, ${c.top - r.top}px) scale(${g.petals.fromScale})` : `scale(${g.petals.fromScale})`;
        animate(el, [{ transformOrigin: 'top left', transform: from, opacity: 0 }, { transformOrigin: 'top left', transform: 'none', opacity: 1 }],
          { duration: d.join, delay: petal * g.petals.staggerMs, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' });
        petal += 1;
      }
    } else if (e.kind === 'shake' && e.to) {
      const px = g.shake.px;
      animate(tiles.get(e.to), [
        { transform: 'translateX(0)' }, { transform: `translateX(${-px}px)` }, { transform: `translateX(${px}px)` },
        { transform: `translateX(${-px / 2}px)` }, { transform: 'translateX(0)' },
      ], { duration: d.shake, delay: d.reject / 2 }); // when the red return arrow reaches the maker (lib/elan-stage-fx.ts reject)
    } else if (e.kind === 'collapse') {
      const c = cap?.getBoundingClientRect();
      for (const id of e.ids ?? []) {
        const el = tiles.get(id);
        if (!el || id === captain || !c) continue;
        const r = el.getBoundingClientRect();
        animate(el, [
          { transformOrigin: 'top left', transform: 'none', opacity: 1 },
          { transformOrigin: 'top left', transform: `translate(${c.left - r.left}px, ${c.top - r.top}px) scale(${g.foldBack.toScale})`, opacity: 0 },
        ], { duration: d.collapse, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' });
      }
    }
  }
  return started;
}

export function usePrefersReducedMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduce(mq.matches);
    const on = (e: MediaQueryListEvent) => setReduce(e.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return reduce;
}

export function useStageEffectsPref(): boolean {
  const [on, setOn] = useState(true);
  useEffect(() => {
    setOn(readStageEffects());
    if (typeof window === 'undefined') return;
    const sync = () => setOn(readStageEffects());
    window.addEventListener(STAGE_EFFECTS_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener(STAGE_EFFECTS_EVENT, sync); window.removeEventListener('storage', sync); };
  }, []);
  return on;
}

const svgPath = (P: readonly FxPoint[]): string => `M${P[0]!.x},${P[0]!.y} C${P[1]!.x},${P[1]!.y} ${P[2]!.x},${P[2]!.y} ${P[3]!.x},${P[3]!.y}`;
/** An arrowhead at the curve's end, pointing the way the curve arrives. */
const headAt = (P: readonly FxPoint[], size: number): string => {
  const tip = P[3]!;
  const a = Math.atan2(tip.y - P[2]!.y, tip.x - P[2]!.x);
  const l = { x: tip.x - size * Math.cos(a - 0.45), y: tip.y - size * Math.sin(a - 0.45) };
  const r = { x: tip.x - size * Math.cos(a + 0.45), y: tip.y - size * Math.sin(a + 0.45) };
  return `M${tip.x},${tip.y} L${l.x},${l.y} L${r.x},${r.y} Z`;
};
const mid = (P: readonly FxPoint[]): FxPoint => ({ x: (P[0]!.x + 3 * P[1]!.x + 3 * P[2]!.x + P[3]!.x) / 8, y: (P[0]!.y + 3 * P[1]!.y + 3 * P[2]!.y + P[3]!.y) / 8 });

function WireLabel({ at, text, color, red }: { at: FxPoint; text: string; color: string; red?: boolean }) {
  // One line; the width follows the text (11px UI font ≈ 6.3px a character), cut by the policy's labelMax upstream.
  const w = Math.min(280, text.length * 6.3 + 16);
  return (
    <g>
      <rect x={at.x - w / 2} y={at.y - 10} width={w} height={20} rx={10} fill={red ? '#fff1f0' : '#ffffff'} stroke={color} strokeOpacity={0.75} />
      <text x={at.x} y={at.y + 4} textAnchor="middle" fontSize={11} fill={red ? color : '#1b1f2e'}>{text}</text>
    </g>
  );
}

/**
 * The still half of the interaction grammar (ELAN-STAGE-UX §8a): standing wires (a wait = dashed · an open question = a bubble
 * on a curve · an answer = solid) and, under reduce-motion, the recent interactions as still lines. Pure SVG from the stage
 * state and the tiles' rects — nothing moves, nothing loops.
 */
export function WireLayer({ wires, rects, state, policy }: { wires: readonly StaticWire[]; rects: Readonly<Record<string, FxRect>>; state: StageState; policy: StagePolicy }) {
  const colorOf = (id: string) => state.tiles[id]?.color ?? policy.colors.fallback;
  return (
    <svg aria-hidden data-elanous-stage-wires={wires.length} className="pointer-events-none absolute inset-0 h-full w-full overflow-visible">
      {wires.map((w) => {
        const a = rects[w.from];
        if (!a) return null;
        const color = w.red ? policy.colors.fail : colorOf(w.from);
        const common = { 'data-elanous-stage-wire': w.kind, 'data-from': w.from, 'data-to': w.to ?? 'all', 'data-seq': w.seq } as const;
        if (w.to === null) {
          const c = ctr(a);
          return (
            <g key={w.key} {...common}>
              {(w.ids ?? []).map((id) => { const r = rects[id]; if (!r) return null; const p = edge(a, ctr(r)); const q = edge(r, c); return <line key={id} x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke={color} strokeOpacity={0.55} strokeWidth={1.5} />; })}
              <WireLabel at={{ x: c.x, y: a.y - 12 }} text={`◉ ${w.label}`} color={color} />
            </g>
          );
        }
        const b = rects[w.to];
        if (!b) return null;
        const P = interactionPath(a, w.to === w.from ? null : b, w.kind === 'reject' ? -0.25 : w.kind === 'question' || w.kind === 'answer' ? 0.3 : 0.15);
        const m = mid(P);
        const dash = w.kind === 'wait' ? '6 5' : w.bubble ? '4 4' : undefined;
        const label = w.kind === 'wait' ? `⋯ ${w.label}` : w.kind === 'question' ? `? ${w.label}` : w.kind === 'answer' ? `↩ ${w.label}` : w.kind === 'reject' ? `✗ ${w.label}` : w.label;
        return (
          <g key={w.key} {...common}>
            <path d={svgPath(P)} fill="none" stroke={color} strokeOpacity={w.dashed ? 0.75 : 0.85} strokeWidth={w.red ? 2.6 : w.kind === 'answer' ? 2.2 : 1.8} strokeDasharray={dash} />
            {w.kind !== 'question' && w.to !== w.from && <path d={headAt(P, w.red ? 11 : 8)} fill={color} />}
            {/* A standing wait stays a quiet dashed line (its words: the hover title and the timeline) — many waits at once must not bury the stage. */}
            {w.kind === 'wait' ? <title>{label}</title> : <WireLabel at={{ x: m.x, y: m.y + (w.red ? 16 : -14) }} text={label} color={color} red={w.red} />}
          </g>
        );
      })}
    </svg>
  );
}

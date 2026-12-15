'use client';

// DESKTOP-ELAN-STAGE (내부 문서 `ELAN-STAGE-UX` §2 · §4 · 대표 12-04 01:02 · 05:37) — the chat blooms into an Elan stage.
//
// When an organ forms for the open chat's project, the conversation moves into the captain tile and the member Elans open
// as tiles beside it (auto-tiling · ⌘1–9 focus · ⌘⇧T fold). Each tile: name · department colour · body badge · brain badge ·
// current node ⊕ node-kind badge · status · elapsed · last line. One canvas over the tiles draws what passes between them
// (lib/elan-stage-fx.ts), only from real organ-event@1 lines. When the organ dissolves the stage folds back into the chat and
// its artifacts stay on the Work shelf.
//
// Light by design: one long-poll at a time (the organs list until an organ of this project appears, then that organ's
// events) — woken by the daemon's append, never a polling loop; requestAnimationFrame runs only while an effect is alive.
// Motion follows Settings → «Effects» and the OS «reduce motion»; without motion the tiles still change colour and a
// one-line event strip says what happened.
//
// 세 얼굴: 관측 = debugLog('desktop.stage', { organ, seq, effects, drawn }) per page · data-elanous-stage-* attributes /
//          판단 근거 = the ticker (type · who · text of the last lines) / 수복과 인계 = a failed read shows «stale» on the stage
//          and the next wait resumes from the last seq it saw.

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { StatusDot } from '@/components/home/StatusDot';
import { CheckList } from '@/components/work/CheckList';
import { StageBadge } from '@/components/stage/StageShared';
import { HitlCardFor } from '@/components/hitl/HitlCard';
import { useHitlDecisionFor } from '@/components/hitl/hitl-store';
import { debugLog } from '@/lib/debug';
import { onStageLink, postStageLink, stageWorkUrl, type StageLink } from '@/lib/stage-link';
import { OrganStageSelection } from './OrganRunCard';
import { useIsDesktopApp } from './use-stage-link';
import { elapsedLabel, type OrganSummary } from '@/lib/work-canvas';
import {
  nodeKindWord, organMoves, readStageEffects, stageApi, stageKey, stageOrganToFollow, stageMotion, STAGE_EFFECTS_EVENT, tileElapsed, tileStatusWord,
} from '@/lib/elan-stage-client';
import { createStageFx, ctr, edge, interactionPath, type FxLayout, type FxPoint, type FxRect, type StageFx } from '@/lib/elan-stage-fx';
import {
  foldStage, initialStage, interactionText, stageWires, visibleTiles, type StageEffect, type StagePolicy, type StageState, type StageTile, type StaticWire,
} from '../../../../../src/work-canvas/elan-stage';

interface StageFeed { state: StageState; policy: StagePolicy | null; animateFrom: number; lastLineAt: number; stale: boolean }

/**
 * One subscription per stage: the organs list (long-poll) → the organ of this project → its events (long-poll).
 * DESKTOP-SIDE-PANEL-WORK: inside the desktop app (`organLink`) the list is read even with no project, and every organ start /
 * end on it goes out as a «live» / «dissolved» link — the side panel's Work tab follows real organs, not only this chat's bloom.
 */
function useStageFeed(project: string | null, organLink: ((link: StageLink) => void) | null, selected: string | null, enabled: boolean): StageFeed {
  const client = useOptionalDaemon()?.client;
  const [feed, setFeed] = useState<StageFeed>({ state: initialStage(), policy: null, animateFrom: 1, lastLineAt: 0, stale: false });
  useEffect(() => {
    if (!enabled || !client || (!project && !organLink && !selected)) return;
    const ac = new AbortController();
    (async () => {
      const policy = (await stageApi.policy(client)).policy;
      setFeed((f) => ({ ...f, policy }));
      let version: number | null = null;
      let first = true;
      let closed: { organ: string; after: number; state: StageState } | null = null;
      let seen: Map<string, boolean> | null = null;
      let closedAt: string | null = null;
      // A failed read waits feed.retryMs before the next one (the daemon restarting · the network gone) — never a tight loop.
      const pause = () => new Promise<void>((done) => { const t = setTimeout(done, policy.feed.retryMs); ac.signal.addEventListener('abort', () => { clearTimeout(t); done(); }); });
      while (!ac.signal.aborted) {
        let list;
        try { list = await stageApi.organs(client, version, ac.signal); }
        catch (e) {
          if (ac.signal.aborted) return;
          setFeed((f) => ({ ...f, stale: true }));
          debugLog('desktop.stage', { error: e instanceof Error ? e.message : String(e) });
          await pause();
          continue;
        }
        version = list.version;
        if (organLink) {
          const moves = organMoves(seen, list.organs);
          seen = moves.seen;
          for (const o of moves.started) organLink({ kind: 'live', organ: o });
          for (const o of moves.dissolved) organLink({ kind: 'dissolved', organ: o });
          if (moves.started.length || moves.dissolved.length) debugLog('desktop.stage', { started: moves.started, dissolved: moves.dissolved });
        }
        const target = selected ? list.organs.find(o => o.organ === selected) : null;
        const organ: OrganSummary | null | undefined = selected && !target?.dissolved ? target : stageOrganToFollow(list.organs, project, closed ? { organ: closed.organ, lastAt: closedAt } : null);
        // An organ already running when the chat opened is caught up without replaying its old movements.
        const catchUp = first;
        first = false;
        // Lines a dissolved organ's runner appended after our last empty read (memory.saved) wake the list: fold that tail.
        const tail = closed && list.organs.find((o) => o.organ === closed!.organ && o.dissolved && (o.lastSeq ?? 0) > closed!.after);
        if (!organ && tail && closed) {
          try {
            const read = await stageApi.events(client, closed.organ, closed.after, ac.signal);
            if (read.events.length) {
              const s = foldStage(read.events, policy, closed.state);
              closed = { organ: closed.organ, after: read.lastSeq, state: s };
              setFeed((f) => ({ ...f, state: s, policy, lastLineAt: Date.now(), stale: false }));
            }
          } catch (e) {
            if (ac.signal.aborted) return;
            debugLog('desktop.stage', { organ: closed.organ, error: e instanceof Error ? e.message : String(e) });
          }
          continue;
        }
        if (!organ) continue;
        let after = 0;
        let state = initialStage();
        let page = 0;
        while (!ac.signal.aborted) {
          let read;
          try { read = await stageApi.events(client, organ.organ, after, ac.signal); }
          catch (e) {
            if (ac.signal.aborted) return;
            setFeed((f) => ({ ...f, stale: true }));
            debugLog('desktop.stage', { organ: organ.organ, error: e instanceof Error ? e.message : String(e) });
            await pause();
            continue;
          }
          if (read.events.length) {
            state = foldStage(read.events, policy, state);
            after = read.lastSeq;
            const s = state;
            const from = catchUp && page === 0 ? s.nextEffect : undefined;
            setFeed((f) => ({ state: s, policy, animateFrom: from ?? (f.state.organ === s.organ ? f.animateFrom : 1), lastLineAt: Date.now(), stale: false }));
            debugLog('desktop.stage', { organ: organ.organ, seq: s.lastSeq, phase: s.phase, effects: s.nextEffect - 1 });
            page += 1;
          }
          // A dissolved organ answers at once (done): read the lines its runner still appends (memory.saved) until a page is empty.
          if (read.done && !read.events.length) break;
          // CUSTOMER-A-REHEARSAL-1208 D5 — an organ that never dissolves (its runner died) must not hold the stage: a newer run of
          // this project takes it (the person's own pick stays). Checked on a quiet page (no new lines for one long-poll), so a
          // working organ costs no extra read.
          if (!selected && !read.done && !read.events.length) {
            try {
              const now = await stageApi.organs(client, null, ac.signal);
              const newer = stageOrganToFollow(now.organs, project, { organ: organ.organ, lastAt: organ.lastAt });
              if (newer && newer.organ !== organ.organ) { version = null; break; }
            } catch { /* the next page re-checks */ }
          }
        }
        closed = { organ: organ.organ, after, state };
        closedAt = organ.lastAt;
      }
    })().catch((e) => { if (!ac.signal.aborted) { setFeed((f) => ({ ...f, stale: true })); debugLog('desktop.stage', { error: e instanceof Error ? e.message : String(e) }); } });
    return () => ac.abort();
  }, [client, project, organLink, selected, enabled]);
  return feed;
}

/** Inside the desktop app an organ start / end goes out as the console line the desktop relays to the side panel. */
const desktopOrganLink = (link: StageLink): void => postStageLink(link, { desktop: true });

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

function usePrefersReducedMotion(): boolean {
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

function useStageEffectsPref(): boolean {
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

function Badge({ children, title, tone = 'muted' }: { children: ReactNode; title?: string; tone?: 'muted' | 'strong' }) {
  return <StageBadge title={title} tone={tone === 'strong' ? 'accent' : 'neutral'}>{children}</StageBadge>;
}

/**
 * The asking tile: the open decision of this Elan's node (DESKTOP-HITL-CARD · organ ⊕ node) as the one decision card —
 * answering it writes the decision ledger, every other surface closes and the Elan resumes. Until the ledger has the
 * decision (or outside a daemon) the tile keeps the plain «?» question.
 */
function TileAsk({ tile, organ, motion }: { tile: StageTile; organ: string | null; motion: boolean }) {
  const decision = useHitlDecisionFor(organ, tile.askNode);
  if (decision && organ && tile.askNode) {
    return <div data-elanous-stage-ask data-decision={decision.id} className="mx-2.5 mt-2"><HitlCardFor organ={organ} node={tile.askNode} /></div>;
  }
  return (
    <div data-elanous-stage-ask className="mx-2.5 mt-2 flex items-start gap-2 rounded border border-[var(--status-need,#e2412f)] px-2 py-1.5 text-xs">
      <span aria-hidden className={`relative mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--status-need,#e2412f)] text-[10px] font-bold text-white ${motion ? 'animate-pulse' : ''}`}>?</span>
      <span className="line-clamp-3">{tile.ask}</span>
    </div>
  );
}

function Tile({ tile, state, lastLineAt, focused, linked = false, onPoint, motion, children, tileRef, grow = false, readOnly = false }: {
  tile: StageTile; state: StageState; lastLineAt: number; focused: boolean; linked?: boolean; onPoint?: () => void; motion: boolean; children?: ReactNode; tileRef: (el: HTMLElement | null) => void; grow?: boolean; readOnly?: boolean;
}) {
  const word = tileStatusWord(tile.status);
  const kind = nodeKindWord(tile);
  const elapsed = tileElapsed(tile, state, lastLineAt ? Date.now() - lastLineAt : 0);
  const border = tile.status === 'needs-you' || tile.status === 'rework' || tile.status === 'failed' ? 'var(--status-need, #e2412f)' : tile.status === 'done' ? 'var(--status-ok, #1f9d6a)' : undefined;
  return (
    <section
      ref={tileRef}
      tabIndex={-1}
      aria-label={`${tile.name} · ${word.label}`}
      data-elanous-stage-tile={tile.id}
      data-status={tile.status}
      data-captain={tile.captain ? '' : undefined}
      data-linked={linked ? '' : undefined}
      onClick={onPoint}
      className={`relative flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border bg-card ${grow ? 'flex-1' : ''} outline-none transition-[border-color,opacity] duration-300 ${focused || linked ? 'ring-2 ring-primary' : ''} ${tile.status === 'down' ? 'opacity-60 grayscale' : ''} ${tile.status === 'joining' ? 'opacity-70' : ''}`}
      style={{ borderColor: border, borderTop: `3px solid ${tile.color}` }}
    >
      <header className="flex items-start gap-2 px-2.5 pt-2">
        <span className="mt-1"><StatusDot status={word.dot} label={word.label} /></span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <h3 className="truncate text-[13px] font-semibold">{tile.captain ? '♛ ' : ''}{tile.name}</h3>
            <span className="truncate text-[11px] text-muted-foreground">{tile.deptLabel ?? ''}</span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {tile.body && <Badge title={tile.body.derived ? 'Body derived from the brain route' : 'Body reported by the organ'}>{tile.body.label}{tile.body.derived ? '*' : ''}</Badge>}
            {tile.brain && <Badge title="Brain">{tile.brain}</Badge>}
            {kind && <Badge tone="strong" title={tile.nodeKindDerived ? 'Kind derived from the node tool' : 'Node kind'}>{kind}</Badge>}
          </div>
        </div>
        <span className="shrink-0 text-right text-[11px] text-muted-foreground">
          <span className="block">{word.label}</span>
          {elapsed !== null && <span className="block tabular-nums">{elapsedLabel(elapsed)}</span>}
        </span>
      </header>
      {tile.nodeLabel && <p className="truncate px-2.5 pt-1 text-xs" data-elanous-stage-node>▸ {tile.nodeLabel}</p>}
      <div className="mx-2.5 mt-1 h-1 overflow-hidden rounded bg-muted"><i className="block h-full transition-[width] duration-500" style={{ width: `${Math.round(tile.progress * 100)}%`, background: tile.color }} /></div>
      {tile.ask && <TileAsk tile={tile} organ={readOnly ? null : state.organ} motion={motion} />}
      {children ?? <p className="mt-auto truncate px-2.5 pb-2 pt-1 font-mono text-[11px] text-muted-foreground" data-elanous-stage-last>{tile.lastLine ?? ''}</p>}
      {tile.doctor && <span data-elanous-stage-doctor className="absolute right-2 top-2 rounded-full border border-dashed border-[#6b4bd0] px-1.5 text-[10px] text-[#6b4bd0]">Run doctor</span>}
    </section>
  );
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

/**
 * The chat, bloomed when its project has a working organ. `children` = the conversation (it continues inside the captain tile).
 */
export function ElanStage({ project, children, replay }: {
  project: string | null;
  children?: ReactNode;
  replay?: { state: StageState; policy: StagePolicy };
}) {
  const desktop = useIsDesktopApp();
  const [selection, setSelection] = useState<{ project: string | null; stageRef: string } | null>(null);
  // CUSTOMER-A 예행 4 — the «Organ dissolved» summary sat over the top of the conversation for every later answer; the owner closes
  // it (the run card in the conversation and the Work shelf keep the artifacts). Closed per organ — a new run shows its own.
  const [closedSummary, setClosedSummary] = useState<string | null>(null);
  const feed = useStageFeed(project, desktop ? desktopOrganLink : null, selection?.project === project ? selection.stageRef : null, !replay);
  const { state, policy, animateFrom, lastLineAt, stale } = replay
    ? { ...replay, animateFrom: replay.state.nextEffect, lastLineAt: 0, stale: false }
    : feed;
  const reduceMotion = usePrefersReducedMotion();
  const effectsOn = useStageEffectsPref();
  const motion = !replay && stageMotion(effectsOn, reduceMotion);
  const [folded, setFolded] = useState(false);
  const [focus, setFocus] = useState<number | null>(null);
  const [collapsing, setCollapsing] = useState(false);
  // DESKTOP-ELAN-STAGE ⇄ Work: the same run on the Work board (browser: beside the tiles · desktop: the side panel's Work tab).
  const workFrame = useRef<HTMLIFrameElement>(null);
  const [wide, setWide] = useState(false);
  const [linked, setLinked] = useState<string | null>(null);
  const [, tick] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const shelf = useRef<HTMLDivElement>(null);
  const tiles = useRef(new Map<string, HTMLElement>());
  const fx = useRef<StageFx | null>(null);
  // The DOM half of the grammar (petals · shake · fold back): each effect id moves its tiles once.
  const moved = useRef(new Set<number>());
  const petaled = useRef(new Set<string>());
  const animations = useRef<Animation[]>([]);
  const motionsOf = useRef<string | null>(null);
  const raf = useRef<number | null>(null);

  const bloomed = !!replay || state.phase === 'bloomed' || collapsing;
  // §8a: the standing interaction wires (and under reduce-motion the recent interactions as still lines). Effects off = none.
  const wires = useMemo(() => (policy && effectsOn ? stageWires(state, policy, { recent: reduceMotion }) : []), [state, policy, effectsOn, reduceMotion]);
  const [wireRects, setWireRects] = useState<Record<string, FxRect>>({});
  const shown = useMemo(() => (policy ? visibleTiles(state, policy) : { shown: [], folded: [] }), [state, policy]);
  const members = useMemo(() => shown.shown.filter((id) => id !== state.captain), [shown, state.captain]);

  // The fold back into one chat: the tiles stay for the collapse effect, then the conversation is alone again.
  useEffect(() => {
    if (replay || state.phase !== 'dissolved' || !policy) return;
    setCollapsing(true);
    const t = setTimeout(() => setCollapsing(false), motion ? policy.effects.durationsMs.collapse : 0);
    return () => clearTimeout(t);
  }, [state.phase, policy, motion, replay]);

  // Elapsed ticks once a second only while some tile is running (no ticking when the organ is quiet or gone).
  const running = state.order.some((id) => state.tiles[id]?.status === 'running' || state.tiles[id]?.status === 'needs-you');
  useEffect(() => {
    if (replay || !running || state.phase !== 'bloomed') return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [running, state.phase, replay]);

  const rectOf = useCallback((el: Element | null): FxRect | null => {
    const host = root.current;
    if (!el || !host) return null;
    const a = host.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return null;
    return { x: r.left - a.left, y: r.top - a.top, w: r.width, h: r.height };
  }, []);

  // The wires follow the tiles: measured after each change of the wires (and on resize) — a still layer, no frame loop.
  useEffect(() => {
    if (!wires.length || typeof window === 'undefined') return;
    const measure = () => {
      const next: Record<string, FxRect> = {};
      for (const [id, el] of tiles.current) { const r = rectOf(el); if (r) next[id] = r; }
      setWireRects((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    measure();
    window.addEventListener('resize', measure);
    // The stage or a tile can change size without the window (a side panel · the chat growing): follow them too.
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    if (ro && root.current) { ro.observe(root.current); for (const el of tiles.current.values()) ro.observe(el); }
    return () => { window.removeEventListener('resize', measure); ro?.disconnect(); };
  }, [wires, rectOf, folded, wide, members]);

  // With the Work pane beside the tiles, the fly lands on its shelf (the pane's bottom band, policy-free: the Work page's footer).
  const workShelfRect = useCallback((): FxRect | null => {
    const r = rectOf(workFrame.current);
    if (!r) return null;
    const band = Math.min(r.h, (workFrame.current?.contentDocument?.querySelector('[data-elanous-work-shelf]') as HTMLElement | null)?.offsetHeight ?? 0);
    return band > 0 ? { x: r.x, y: r.y + r.h - band, w: r.w, h: band } : r;
  }, [rectOf]);

  const draw = useCallback(() => {
    raf.current = null;
    const c = canvas.current;
    const host = root.current;
    const f = fx.current;
    if (!c || !host || !f) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const w = host.clientWidth;
    const h = host.clientHeight;
    const dpr = Math.min(2, window.devicePixelRatio || 1); // the mock's DPR cap
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    const layout: FxLayout = {
      stage: { x: 0, y: 0, w, h }, captain: state.captain, members,
      tile: (id) => rectOf(tiles.current.get(id) ?? null), shelf: workShelfRect() ?? rectOf(shelf.current),
    };
    if (f.frame(ctx, layout, performance.now(), { w, h, dpr })) raf.current = requestAnimationFrame(draw);
  }, [state.captain, members, rectOf, workShelfRect]);

  // New effects → the canvas (only with motion; the first page of an organ already running is not replayed).
  useEffect(() => {
    if (!policy) return;
    fx.current ??= createStageFx(policy);
    if (!motion || !bloomed) {
      fx.current.clear();
      // Effects off / reduce-motion mid-motion: the tile motions under way stop too.
      for (const a of animations.current.splice(0)) a.cancel();
      return;
    }
    const fresh = state.effects.filter((e) => e.id >= animateFrom);
    if (!fresh.length) return;
    const t0 = performance.now();
    fx.current.push(fresh, t0);
    // Effect ids start over with a new organ (or gen): clear what was moved before this generation's first effects.
    const generation = `${state.organ ?? ''}:${state.gen}`;
    if (motionsOf.current !== generation) { motionsOf.current = generation; moved.current.clear(); petaled.current.clear(); }
    tileMotions(fresh.filter((e) => !moved.current.has(e.id)), policy, tiles.current, state.captain, petaled.current, animations.current);
    for (const e of fresh) moved.current.add(e.id);
    if (raf.current === null && typeof requestAnimationFrame === 'function') raf.current = requestAnimationFrame(draw);
    debugLog('desktop.stage', { organ: state.organ, type: fresh[fresh.length - 1]!.kind, queued: fresh.length, drawn: Math.round(performance.now() - t0) });
  }, [state.effects, policy, motion, bloomed, animateFrom, draw, state.organ, state.gen, state.captain]);
  useEffect(() => () => { for (const a of animations.current.splice(0)) a.cancel(); }, []);
  useEffect(() => () => { if (raf.current !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf.current); }, []);

  const send = useCallback((link: StageLink) => {
    if (!replay) postStageLink(link, { to: workFrame.current?.contentWindow ?? null, desktop });
  }, [desktop, replay]);
  // The Work pane beside the tiles: only in a browser window wide enough (the desktop has its own Work tab).
  useEffect(() => {
    if (!policy || desktop || typeof window === 'undefined') return;
    const measure = () => setWide(window.innerWidth >= policy.link.sideMinWidthPx);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [policy, desktop]);
  // Live: the Work side opens on this organ (desktop: the right panel's Work tab opens by itself).
  useEffect(() => {
    if (state.phase === 'bloomed' && state.organ) send({ kind: 'live', organ: state.organ });
  }, [state.phase, state.organ, state.gen, send]);
  // The shelf fly lands → the same artifact lights on the Work shelf (after the fly, or at once without motion).
  useEffect(() => {
    if (!policy || !state.organ) return;
    const organ = state.organ;
    const landed = state.effects.filter((e) => e.id >= animateFrom && e.kind === 'shelf' && e.ids?.length);
    if (!landed.length) return;
    const t = setTimeout(() => { for (const e of landed) send({ kind: 'artifact', organ, ref: e.ids![0]! }); }, motion ? policy.effects.durationsMs.shelf : 0);
    return () => clearTimeout(t);
  }, [state.effects, state.organ, policy, animateFrom, motion, send]);
  // A Work card was clicked → its Elan's tile lights (and takes focus).
  useEffect(() => onStageLink((link) => {
    if (link.kind !== 'focus' || link.from !== 'work' || link.organ !== state.organ) return;
    setLinked(link.elan);
    tiles.current.get(link.elan)?.focus({ preventScroll: false });
  }), [state.organ]);
  useEffect(() => {
    if (!linked || !policy) return;
    const t = setTimeout(() => setLinked(null), policy.link.flashMs);
    return () => clearTimeout(t);
  }, [linked, policy]);
  const point = (tile: StageTile) => () => { if (state.organ) send({ kind: 'focus', organ: state.organ, elan: tile.id, node: tile.node, from: 'stage' }); };

  // ⌘1…⌘9 focus · ⌘⇧T fold/unfold.
  useEffect(() => {
    if (!bloomed || !policy || typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent) => {
      const k = stageKey(e, policy.tiles.focusKeys);
      if (!k) return;
      e.preventDefault();
      if (k.kind === 'toggle') { setFolded((v) => !v); return; }
      const id = shown.shown[k.index];
      if (!id) return;
      setFolded(false);
      setFocus(k.index);
      tiles.current.get(id)?.focus({ preventScroll: false });
      const t = state.tiles[id];
      if (t && state.organ) send({ kind: 'focus', organ: state.organ, elan: t.id, node: t.node, from: 'stage' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [bloomed, policy, shown, state.tiles, state.organ, send]);

  const tileRef = (id: string) => (el: HTMLElement | null) => { if (el) tiles.current.set(id, el); else tiles.current.delete(id); };
  // Beside the Work pane the tiles take at most two columns.
  const cols = members.length <= 1 ? 'grid-cols-1' : members.length <= 4 || (wide && !desktop) ? 'grid-cols-2' : 'grid-cols-3';
  const captain = state.captain ? state.tiles[state.captain] : undefined;

  const openRun = (stageRef: string) => {
    setSelection({ project, stageRef });
    setFolded(false);
  };
  if (!bloomed || !policy || !captain) {
    return (
      <OrganStageSelection.Provider value={openRun}>
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {state.phase === 'dissolved' && state.organ && closedSummary !== state.organ && (
          <div data-elanous-stage-summary className="mx-4 mt-3 shrink-0 rounded-lg border border-border bg-card px-3 py-2 text-sm">
            <div className="flex items-center gap-2"><StatusDot status="ok" label="Done" /><b>Organ dissolved</b><span className="min-w-0 flex-1 truncate text-muted-foreground">{state.summary ?? ''}</span>
              <button type="button" data-elanous-stage-summary-close aria-label="Close the organ summary" title="Close"
                className="shrink-0 rounded px-1.5 text-muted-foreground hover:bg-muted" onClick={() => setClosedSummary(state.organ)}>×</button></div>
            <p className="mt-1 text-xs text-muted-foreground">
              {state.artifacts.length} artifact{state.artifacts.length === 1 ? '' : 's'} on the{' '}
              <Link href={`/work?organ=${encodeURIComponent(state.organ)}`} className="underline">Work shelf</Link>
              {state.lesson ? ` · Lesson saved: ${state.lesson}` : ''}
            </p>
            {state.artifacts.length > 0 && (
              <div data-elanous-stage-summary-chips className="mt-1.5 flex flex-wrap gap-1">
                {[...state.artifacts].reverse().slice(0, policy?.grammar.summaryChipsMax ?? 0).map((a) => (
                  <span key={a.id} className="inline-flex max-w-[16rem] items-center truncate rounded border border-border px-1.5 py-0.5 text-[11px]" style={{ borderLeft: `3px solid ${a.color}` }}>▣ {a.title}</span>
                ))}
              </div>
            )}
          </div>
        )}
        {children}
      </div>
      </OrganStageSelection.Provider>
    );
  }

  const ticker = state.ticker[state.ticker.length - 1];
  return (
    <OrganStageSelection.Provider value={openRun}>
    <div ref={root} data-elanous-elan-stage={state.organ ?? ''} data-phase={state.phase} data-folded={folded ? '' : undefined} className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5 text-xs">
        <span className="rounded-full border border-border px-2 py-0.5 font-medium">{state.title ?? state.organ} · g{state.gen} · {state.order.length} Elans</span>
        {stale && <span data-elanous-stage-stale className="text-[var(--status-need,#e2412f)]">stale — reconnecting</span>}
        <span className="min-w-0 flex-1 truncate text-muted-foreground" data-elanous-stage-ticker>{!motion && ticker ? `${ticker.type}${ticker.who ? ` · ${state.tiles[ticker.who]?.name ?? ticker.who}` : ''} · ${ticker.text}` : state.title ?? ''}</span>
        <span className="shrink-0 text-muted-foreground"><kbd>⌘⇧T</kbd> {folded ? 'unfold' : 'fold'} · <kbd>⌘1–{Math.min(policy.tiles.focusKeys, shown.shown.length)}</kbd> focus</span>
      </div>
      {folded ? (
        <>
          <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border px-3 py-1.5 text-xs" data-elanous-stage-dots>
            {shown.shown.map((id) => { const t = state.tiles[id]!; const w = tileStatusWord(t.status); return <span key={id} className="inline-flex items-center gap-1"><StatusDot status={w.dot} label={w.label} />{t.name}</span>; })}
          </div>
          {children}
        </>
      ) : (
        <div className="flex min-h-0 flex-1 gap-2 p-2">
          <div className="flex min-h-0 w-[34%] min-w-[280px] flex-col">
            <Tile grow readOnly={!!replay} tile={captain} state={state} lastLineAt={lastLineAt} focused={focus === 0} linked={linked === captain.id} motion={motion} tileRef={tileRef(captain.id)}>
              {/* COPILOT-ABSORB ③ — the captain's review = the organ's checks, lit as rounds pass them (the shared CheckList). */}
              <CheckList items={state.review} compact surface="stage" />
              <div className="mt-1 flex min-h-0 flex-1 flex-col border-t border-border" data-elanous-stage-chat>{children}</div>
            </Tile>
          </div>
          <div className={`grid min-h-0 flex-1 auto-rows-fr gap-2 ${cols}`}>
            {members.map((id, i) => (
              <Tile key={id} readOnly={!!replay} tile={state.tiles[id]!} state={state} lastLineAt={lastLineAt} focused={focus === i + 1} linked={linked === id} onPoint={point(state.tiles[id]!)} motion={motion} tileRef={tileRef(id)} />
            ))}
            {shown.folded.length > 0 && (
              <section data-elanous-stage-group className="flex items-center justify-center rounded-lg border border-dashed border-border text-sm text-muted-foreground">
                +{shown.folded.length} more Elans
              </section>
            )}
          </div>
          {!replay && wide && state.organ && (
            <iframe
              ref={workFrame}
              title="Work"
              src={stageWorkUrl(state.organ, policy.link.embedQuery)}
              data-elanous-stage-work={state.organ}
              className="min-h-0 shrink-0 rounded-lg border border-border bg-background"
              style={{ width: `${policy.link.sideWidthPct}%` }}
            />
          )}
        </div>
      )}
      {state.interactions.length > 0 && (
        <div data-elanous-stage-timeline className="flex shrink-0 items-center gap-3 overflow-x-auto border-t border-border px-3 py-1 text-[11px] text-muted-foreground">
          <span className="mr-auto shrink-0 font-medium text-foreground">Between Elans</span>
          {state.interactions.map((i) => (
            <span key={i.seq} data-seq={i.seq} data-kind={i.kind} title={interactionText(state, i)} className={`inline-flex min-w-0 max-w-[22rem] shrink-0 items-center gap-1 ${i.kind === 'reject' ? 'text-[var(--status-need,#e2412f)]' : ''}`}>
              <i aria-hidden className="inline-block h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: i.kind === 'reject' ? policy.colors.fail : state.tiles[i.from]?.color ?? policy.colors.fallback }} />
              <span className="truncate">{interactionText(state, i)}</span>
            </span>
          ))}
        </div>
      )}
      <div ref={shelf} data-elanous-stage-shelf className="flex shrink-0 items-center gap-2 overflow-x-auto border-t border-border px-3 py-1.5 text-xs">
        <Link href={`/work?organ=${encodeURIComponent(state.organ ?? '')}`} className="shrink-0 font-medium underline">Work shelf · {state.artifacts.length}</Link>
        {[...state.artifacts].reverse().map((a) => (
          <span key={a.id} className="inline-flex shrink-0 items-center gap-1 rounded border border-border px-1.5 py-0.5" style={{ borderLeft: `3px solid ${a.color}` }}>{a.title}</span>
        ))}
      </div>
      {!folded && wires.length > 0 && <WireLayer wires={wires} rects={wireRects} state={state} policy={policy} />}
      <canvas ref={canvas} aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" data-elanous-stage-fx />
    </div>
    </OrganStageSelection.Provider>
  );
}

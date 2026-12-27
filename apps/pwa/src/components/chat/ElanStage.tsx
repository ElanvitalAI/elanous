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
import { StatusDot } from '@/components/home/StatusDot';
import { CheckList } from '@/components/work/CheckList';
import { StageBadge } from '@/components/stage/StageShared';
import { HitlCardFor } from '@/components/hitl/HitlCard';
import { useHitlDecisionFor } from '@/components/hitl/hitl-store';
import { debugLog } from '@/lib/debug';
import { onStageLink, postStageLink, stageWorkUrl, type StageLink } from '@/lib/stage-link';
import { OrganStageSelection } from './OrganRunCard';
import { useIsDesktopApp } from './use-stage-link';
import { elapsedLabel } from '@/lib/work-canvas';
import {
  nodeKindWord, stageKey, stageMotion, tileElapsed, tileStatusWord,
} from '@/lib/elan-stage-client';
import { createStageFx, type FxLayout, type FxRect, type StageFx } from '@/lib/elan-stage-fx';
import {
  interactionText, stageWires, visibleTiles, type StagePolicy, type StageState, type StageTile,
} from '../../../../../src/work-canvas/elan-stage';
import { organEnd } from '../../../../../src/work-canvas/work-board';
import { useWords } from '@/lib/screen-words';
import { tileMotions, usePrefersReducedMotion, useStageEffectsPref, WireLayer } from './ElanStageEffects';
import { useStageFeed } from './use-elan-stage-feed';

export { tileMotions, WireLayer } from './ElanStageEffects';

/** Inside the desktop app an organ start / end goes out as the console line the desktop relays to the side panel. */
const desktopOrganLink = (link: StageLink): void => postStageLink(link, { desktop: true });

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
  const words = useWords();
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
  // A peer union has no captain: its first actual member occupies the lead position without a crown.
  const lead = state.captain ?? shown.shown[0] ?? null;
  const members = useMemo(() => shown.shown.filter((id) => id !== lead), [shown, lead]);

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
  const captain = lead ? state.tiles[lead] : undefined;

  const openRun = (stageRef: string) => {
    setSelection({ project, stageRef });
    setFolded(false);
  };
  if (!bloomed || !policy || !captain) {
    return (
      <OrganStageSelection.Provider value={openRun}>
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {/* A goal's run (copilot-…) has its own card in the chat, in the person's words (GoalRunCard). */}
        {state.phase === 'dissolved' && state.organ && !state.organ.startsWith('copilot-') && closedSummary !== state.organ && (
          <div data-elanous-stage-summary className="mx-4 mt-3 shrink-0 rounded-lg border border-border bg-card px-3 py-2 text-sm">
            <div className="flex items-center gap-2"><StatusDot status={organEnd(state.summary) === 'finished' ? 'ok' : 'need'} label="Done" /><b>{organEnd(state.summary) === 'finished' ? 'Organ dissolved' : words(organEnd(state.summary) === 'failed' ? 'Not finished' : 'Waiting for your answer')}</b><span className="min-w-0 flex-1 truncate text-muted-foreground">{organEnd(state.summary) === 'finished' ? state.summary ?? '' : ''}</span>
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

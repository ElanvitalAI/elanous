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
import { useDaemon } from '@/components/providers/DaemonProvider';
import { StatusDot } from '@/components/home/StatusDot';
import { HitlCardFor } from '@/components/hitl/HitlCard';
import { useHitlDecisionFor } from '@/components/hitl/hitl-store';
import { debugLog } from '@/lib/debug';
import { onStageLink, postStageLink, stageWorkUrl, type StageLink } from '@/lib/stage-link';
import { useIsDesktopApp } from './use-stage-link';
import { elapsedLabel } from '@/lib/work-canvas';
import {
  nodeKindWord, organForChat, readStageEffects, stageApi, stageKey, stageMotion, STAGE_EFFECTS_EVENT, tileElapsed, tileStatusWord,
} from '@/lib/elan-stage-client';
import { createStageFx, type FxLayout, type FxRect, type StageFx } from '@/lib/elan-stage-fx';
import { foldStage, initialStage, visibleTiles, type StagePolicy, type StageState, type StageTile } from '../../../../../src/work-canvas/elan-stage';

interface StageFeed { state: StageState; policy: StagePolicy | null; animateFrom: number; lastLineAt: number; stale: boolean }

/** One subscription per stage: the organs list (long-poll) → the organ of this project → its events (long-poll). */
function useStageFeed(project: string | null): StageFeed {
  const { client } = useDaemon();
  const [feed, setFeed] = useState<StageFeed>({ state: initialStage(), policy: null, animateFrom: 1, lastLineAt: 0, stale: false });
  useEffect(() => {
    if (!project) return;
    const ac = new AbortController();
    (async () => {
      const policy = (await stageApi.policy(client)).policy;
      setFeed((f) => ({ ...f, policy }));
      let version: number | null = null;
      let first = true;
      let closed: { organ: string; after: number; state: StageState } | null = null;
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
        const organ = organForChat(list.organs, project);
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
        }
        closed = { organ: organ.organ, after, state };
      }
    })().catch((e) => { if (!ac.signal.aborted) { setFeed((f) => ({ ...f, stale: true })); debugLog('desktop.stage', { error: e instanceof Error ? e.message : String(e) }); } });
    return () => ac.abort();
  }, [client, project]);
  return feed;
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
  return (
    <span title={title} className={`inline-flex max-w-full items-center truncate rounded border border-border px-1 text-[10.5px] font-medium ${tone === 'strong' ? 'text-foreground' : 'text-muted-foreground'}`}>
      {children}
    </span>
  );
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

function Tile({ tile, state, lastLineAt, focused, linked = false, onPoint, motion, children, tileRef, grow = false }: {
  tile: StageTile; state: StageState; lastLineAt: number; focused: boolean; linked?: boolean; onPoint?: () => void; motion: boolean; children?: ReactNode; tileRef: (el: HTMLElement | null) => void; grow?: boolean;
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
      {tile.ask && <TileAsk tile={tile} organ={state.organ} motion={motion} />}
      {children ?? <p className="mt-auto truncate px-2.5 pb-2 pt-1 font-mono text-[11px] text-muted-foreground" data-elanous-stage-last>{tile.lastLine ?? ''}</p>}
      {tile.doctor && <span data-elanous-stage-doctor className="absolute right-2 top-2 rounded-full border border-dashed border-[#6b4bd0] px-1.5 text-[10px] text-[#6b4bd0]">Run doctor</span>}
    </section>
  );
}

/**
 * The chat, bloomed when its project has a working organ. `children` = the conversation (it continues inside the captain tile).
 */
export function ElanStage({ project, children }: { project: string | null; children: ReactNode }) {
  const feed = useStageFeed(project);
  const { state, policy, animateFrom, lastLineAt, stale } = feed;
  const reduceMotion = usePrefersReducedMotion();
  const effectsOn = useStageEffectsPref();
  const motion = stageMotion(effectsOn, reduceMotion);
  const [folded, setFolded] = useState(false);
  const [focus, setFocus] = useState<number | null>(null);
  const [collapsing, setCollapsing] = useState(false);
  // DESKTOP-ELAN-STAGE ⇄ Work: the same run on the Work board (browser: beside the tiles · desktop: the right panel's Work tab).
  const desktop = useIsDesktopApp();
  const workFrame = useRef<HTMLIFrameElement>(null);
  const [wide, setWide] = useState(false);
  const [linked, setLinked] = useState<string | null>(null);
  const [, tick] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const shelf = useRef<HTMLDivElement>(null);
  const tiles = useRef(new Map<string, HTMLElement>());
  const fx = useRef<StageFx | null>(null);
  const raf = useRef<number | null>(null);

  const bloomed = state.phase === 'bloomed' || collapsing;
  const shown = useMemo(() => (policy ? visibleTiles(state, policy) : { shown: [], folded: [] }), [state, policy]);
  const members = useMemo(() => shown.shown.filter((id) => id !== state.captain), [shown, state.captain]);

  // The fold back into one chat: the tiles stay for the collapse effect, then the conversation is alone again.
  useEffect(() => {
    if (state.phase !== 'dissolved' || !policy) return;
    setCollapsing(true);
    const t = setTimeout(() => setCollapsing(false), motion ? policy.effects.durationsMs.collapse : 0);
    return () => clearTimeout(t);
  }, [state.phase, policy, motion]);

  // Elapsed ticks once a second only while some tile is running (no ticking when the organ is quiet or gone).
  const running = state.order.some((id) => state.tiles[id]?.status === 'running' || state.tiles[id]?.status === 'needs-you');
  useEffect(() => {
    if (!running || state.phase !== 'bloomed') return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [running, state.phase]);

  const rectOf = useCallback((el: Element | null): FxRect | null => {
    const host = root.current;
    if (!el || !host) return null;
    const a = host.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return null;
    return { x: r.left - a.left, y: r.top - a.top, w: r.width, h: r.height };
  }, []);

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
    if (!motion || !bloomed) { fx.current.clear(); return; }
    const fresh = state.effects.filter((e) => e.id >= animateFrom);
    if (!fresh.length) return;
    const t0 = performance.now();
    fx.current.push(fresh, t0);
    if (raf.current === null && typeof requestAnimationFrame === 'function') raf.current = requestAnimationFrame(draw);
    debugLog('desktop.stage', { organ: state.organ, type: fresh[fresh.length - 1]!.kind, queued: fresh.length, drawn: Math.round(performance.now() - t0) });
  }, [state.effects, policy, motion, bloomed, animateFrom, draw, state.organ]);
  useEffect(() => () => { if (raf.current !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf.current); }, []);

  const send = useCallback((link: StageLink) => postStageLink(link, { to: workFrame.current?.contentWindow ?? null, desktop }), [desktop]);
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

  if (!bloomed || !policy || !captain) {
    return (
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {state.phase === 'dissolved' && state.organ && (
          <div data-elanous-stage-summary className="mx-4 mt-3 shrink-0 rounded-lg border border-border bg-card px-3 py-2 text-sm">
            <div className="flex items-center gap-2"><StatusDot status="ok" label="Done" /><b>Organ dissolved</b><span className="truncate text-muted-foreground">{state.summary ?? ''}</span></div>
            <p className="mt-1 text-xs text-muted-foreground">
              {state.artifacts.length} artifact{state.artifacts.length === 1 ? '' : 's'} on the{' '}
              <Link href={`/work?organ=${encodeURIComponent(state.organ)}`} className="underline">Work shelf</Link>
              {state.lesson ? ` · Lesson saved: ${state.lesson}` : ''}
            </p>
          </div>
        )}
        {children}
      </div>
    );
  }

  const ticker = state.ticker[state.ticker.length - 1];
  return (
    <div ref={root} data-elanous-elan-stage={state.organ ?? ''} data-phase={state.phase} data-folded={folded ? '' : undefined} className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5 text-xs">
        <span className="rounded-full border border-border px-2 py-0.5 font-medium">Organ {state.organ} · g{state.gen} · {state.order.length} Elans</span>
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
            <Tile grow tile={captain} state={state} lastLineAt={lastLineAt} focused={focus === 0} linked={linked === captain.id} motion={motion} tileRef={tileRef(captain.id)}>
              <div className="mt-1 flex min-h-0 flex-1 flex-col border-t border-border" data-elanous-stage-chat>{children}</div>
            </Tile>
          </div>
          <div className={`grid min-h-0 flex-1 auto-rows-fr gap-2 ${cols}`}>
            {members.map((id, i) => (
              <Tile key={id} tile={state.tiles[id]!} state={state} lastLineAt={lastLineAt} focused={focus === i + 1} linked={linked === id} onPoint={point(state.tiles[id]!)} motion={motion} tileRef={tileRef(id)} />
            ))}
            {shown.folded.length > 0 && (
              <section data-elanous-stage-group className="flex items-center justify-center rounded-lg border border-dashed border-border text-sm text-muted-foreground">
                +{shown.folded.length} more Elans
              </section>
            )}
          </div>
          {wide && state.organ && (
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
      <div ref={shelf} data-elanous-stage-shelf className="flex shrink-0 items-center gap-2 overflow-x-auto border-t border-border px-3 py-1.5 text-xs">
        <Link href={`/work?organ=${encodeURIComponent(state.organ ?? '')}`} className="shrink-0 font-medium underline">Work shelf · {state.artifacts.length}</Link>
        {[...state.artifacts].reverse().map((a) => (
          <span key={a.id} className="inline-flex shrink-0 items-center gap-1 rounded border border-border px-1.5 py-0.5" style={{ borderLeft: `3px solid ${a.color}` }}>{a.title}</span>
        ))}
      </div>
      <canvas ref={canvas} aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" data-elanous-stage-fx />
    </div>
  );
}

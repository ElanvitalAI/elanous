'use client';

// DESIGN-DOC-CANVAS — a `.canvas` file drawn: groups, cards and arrows. A card of a document shows it small and a press opens its tab. Cards
// are moved and added; only those places are changed in the file. Pan with a finger or the wheel, zoom with two fingers or Ctrl+wheel.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import Link from 'next/link';
import { FilePlus2, Maximize2, Minus, Plus } from 'lucide-react';
import { list, read, write, type DocRow, type DocViewProps } from '@/lib/design/design-docs-client';
import { withProject } from '@/lib/design/design-project';
import { DOC_BAR_MAIN, DocBar, DocReadOnly } from '@/lib/design/doc-bar';
import { dropDraft, keepDraft, readDraft } from '@/lib/design/doc-drafts';
import { addNodes, canvasColour, laneNodes, lived, readCanvas, trimmedLanes, writeCanvas, type Canvas, type CanvasNode } from '@/lib/design/json-canvas';
import { useWords } from '@/lib/screen-words';
import { LABEL_HIGH, LETTERS, linksOf, ownLines, restLines } from '@/lib/design/map-lines';
import { setName } from '@/lib/design/map-names';
import { docEditable } from '../../../../../../src/design/docs/doc-kinds';
import { CanvasCard } from './CanvasCard';
import { MapAsLanes } from './MapAsLanes';
import { appendCanvasItem, deleteCanvasItem, moveCanvasNode, resizeCanvasNode } from '@/lib/design/json-canvas-edit';

const LEAST = 0.15;
const MOST = 2.5;
const NARROW = 640; // not-policy: the width below which a screen is a phone (DESIGN.md «Phone»)
const PHONE_FLOOR = 0.5;
const WIDE_FLOOR = 0.3;
const INSIDE_LEAST = 0.3; // not-policy: below this a card shows only its name
/** A size in the map that is never smaller than `screen` pixels as it is seen. */
const legible = (own: number, screen: number, k: number): number => Math.max(own, screen / k);
const DRAGGED = 6; // not-policy: a finger that rests moves a little
const NUDGE = 20; // not-policy: one press of an arrow key
const CARD = { width: 320, height: 220 } as const;
const within = (k: number): number => Math.min(MOST, Math.max(LEAST, k));
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

interface View { readonly x: number; readonly y: number; readonly k: number }
type Gesture =
  | { readonly kind: 'none' }
  | { readonly kind: 'pan'; readonly from: { x: number; y: number }; readonly view: View; moved: boolean }
  | { readonly kind: 'card'; readonly id: string; readonly from: { x: number; y: number }; readonly at: { x: number; y: number }; moved: boolean }
  | { readonly kind: 'pinch'; readonly apart: number; readonly middle: { x: number; y: number }; readonly view: View };

export default function JsonCanvasDoc({ client, path, onDirty, onOpen }: DocViewProps) {
  const t = useWords();
  const editable = docEditable(path) && !client.lookOnly;
  const [state, setState] = useState<'loading' | 'ready' | 'gone' | 'broken' | 'failed'>('loading');
  const [text, setText] = useState('');
  const [note, setNote] = useState<'changed' | 'unsaved' | null>(null);
  const [saving, setSaving] = useState(false);
  const [round, setRound] = useState(0);
  const [view, setView] = useState<View>({ x: 16, y: 16, k: 1 });
  const [live, setLive] = useState<{ id: string; x: number; y: number } | null>(null);
  const [choose, setChoose] = useState<readonly DocRow[] | null>(null);
  /** The card whose lines are shown; none at rest. */
  const [chosen, setChosen] = useState<string | null>(null);
  const [headings, setHeadings] = useState<Readonly<Record<string, string>>>({});
  const [surface, setSurface] = useState<HTMLDivElement | null>(null);
  const [showMap, setShowMap] = useState(false);
  const [followId, setFollowId] = useState('');
  const [followLane, setFollowLane] = useState<{ id: string } | null>(null);
  const disk = useRef({ text: '', version: '' });
  const typed = useRef('');
  const history = useRef<string[]>([]);
  const [linkFrom, setLinkFrom] = useState<{ id: string; side: string } | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const fitted = useRef(false);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<Gesture>({ kind: 'none' });

  useEffect(() => {
    let alive = true;
    setState('loading'); setNote(null); fitted.current = false; history.current = []; setChosen(null); setLinkFrom(null); setShowMap(false); setFollowId(''); setFollowLane(null);
    void read(client, path).then((got) => {
      if (!alive) return;
      if (!got.ok || got.text === undefined) { setState(!got.ok && got.reason === 'gone' ? 'gone' : 'broken'); return; }
      const draft = client.lookOnly ? null : readDraft(path); // one who only looks has nothing unsaved
      const mine = draft && draft.text !== got.text && readCanvas(draft.text) ? draft : null;
      if (draft && !mine) dropDraft(path);
      disk.current = { text: got.text, version: mine ? mine.version : got.version };
      typed.current = mine ? mine.text : got.text;
      setText(typed.current); onDirty(mine !== null);
      if (mine && mine.version !== got.version) setNote('changed');
      setState(readCanvas(typed.current) ? 'ready' : 'broken');
    }, () => { if (alive) setState('failed'); });
    return () => { alive = false; };
  }, [client, path, round, onDirty]);

  const canvas: Canvas | null = state === 'ready' ? readCanvas(text) : null;

  const change = (next: string, record = true): void => {
    if (next === typed.current) return;
    if (record) history.current.push(typed.current);
    typed.current = next; setText(next);
    const dirty = next !== disk.current.text;
    onDirty(dirty);
    if (dirty) keepDraft(path, { text: next, version: disk.current.version }); else dropDraft(path);
  };

  const undo = (): void => { const previous = history.current.pop(); if (previous !== undefined) change(previous, false); };
  const edit = (next: Record<string, unknown>): void => { if (canvas && next !== canvas.raw) change(`${JSON.stringify(next, null, '\t')}\n`); };
  const idFor = (): string => globalThis.crypto.randomUUID();

  const save = async (): Promise<void> => {
    if (saving || typed.current === disk.current.text) return;
    const sent = typed.current;
    setSaving(true); setNote(null);
    try {
      const done = await write(client, path, sent, disk.current.version);
      if (!done.ok) { setNote(done.reason === 'changed' ? 'changed' : 'unsaved'); return; }
      disk.current = { text: sent, version: done.version };
      const more = typed.current !== sent;
      if (more) keepDraft(path, { text: typed.current, version: done.version }); else dropDraft(path);
      onDirty(more);
    } catch { setNote('unsaved'); } finally { setSaving(false); }
  };

  /** `readable` keeps the cards large enough to read and starts at the left; without it the whole map is shown. */
  const fit = useCallback((nodes: readonly CanvasNode[], readable = false, head = 0): boolean => {
    const width = surface?.clientWidth ?? 0, height = surface?.clientHeight ?? 0;
    if (!width || !height || !nodes.length) return false;
    const left = Math.min(...nodes.map((n) => n.x)), top = Math.min(...nodes.map((n) => n.y)) - head;
    const wide = Math.max(...nodes.map((n) => n.x + n.width)) - left, high = Math.max(...nodes.map((n) => n.y + n.height)) - top;

    const floor = !readable ? LEAST : width < NARROW ? PHONE_FLOOR : WIDE_FLOOR;
    const k = within(Math.max(floor, Math.min(1, (width - 32) / wide, (height - 72) / high)));
    setView({ k, x: (wide * k > width - 32 ? 16 : (width - wide * k) / 2) - left * k, y: 16 - top * k });
    return true;
  }, [surface]);

  // The whole map is seen first, once the tab has a size.
  useEffect(() => {
    if (fitted.current || !surface || !canvas) return;
    if (!canvas.nodes.length || fit(lived(trimmedLanes(canvas.nodes)), true, restLines(canvas.nodes, canvas.edges).head)) fitted.current = true;
  });

  // A chosen card's names lie under the cards it passes: when they would be below the screen, step back until they are seen, but never so far
  // that a card loses what is written on it. The chosen card stays on the screen.
  useEffect(() => {
    const width = surface?.clientWidth ?? 0, height = surface?.clientHeight ?? 0;
    const node = canvas?.nodes.find((one) => one.id === chosen);
    if (!node || !canvas || !width || !height) return;
    const own = ownLines(trimmedLanes(canvas.nodes), canvas.edges, node.id, view.k);
    const low = Math.max(0, ...own.flatMap((line) => (line.label ? [line.label.box.y + line.label.box.height] : [])));
    if (!low || view.y + low * view.k <= height - 56) return;
    const k = within(Math.max(INSIDE_LEAST, Math.min(view.k, (height - 72) / (low + 24))));
    const middle = view.x + (node.x + node.width / 2) * view.k;
    setView({ k, x: Math.min(Math.max(middle, 60), width - 60) - (node.x + node.width / 2) * k, y: 16 });
  }, [chosen]); // eslint-disable-line react-hooks/exhaustive-deps -- once for a choice; the person may then move as they like
  const local = (event: { clientX: number; clientY: number }): { x: number; y: number } => {
    const box = surface?.getBoundingClientRect?.();
    return { x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) };
  };
  const zoomAt = useCallback((factor: number, middle: { x: number; y: number }): void => {
    setView((now) => {
      const k = within(now.k * factor);
      return { k, x: middle.x - (middle.x - now.x) * (k / now.k), y: middle.y - (middle.y - now.y) * (k / now.k) };
    });
  }, []);

  useEffect(() => {
    if (!surface) return;
    const wheel = (event: WheelEvent): void => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) zoomAt(Math.exp(-event.deltaY / 200), local(event));
      else setView((now) => ({ ...now, x: now.x - event.deltaX, y: now.y - event.deltaY }));
    };
    surface.addEventListener('wheel', wheel, { passive: false });
    return () => surface.removeEventListener('wheel', wheel);
  });

  const down = (event: PointerEvent): void => {
    const target = event.target as Element;
    if (target.closest?.('[data-tools]')) return;
    const here = local(event);
    pointers.current.set(event.pointerId, here);
    surface?.setPointerCapture?.(event.pointerId);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
      setLive(null);
      gesture.current = { kind: 'pinch', apart: Math.hypot(a.x - b.x, a.y - b.y) || 1, middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, view };
      return;
    }
    const id = (target.closest?.('[data-node]')?.getAttribute('data-node') ?? target.closest?.('[data-group]')?.getAttribute('data-group'));
    const node = id ? canvas?.nodes.find((one) => one.id === id) : undefined;
    gesture.current = node ? { kind: 'card', id: node.id, from: here, at: { x: node.x, y: node.y }, moved: false } : { kind: 'pan', from: here, view, moved: false };
  };
  const move = (event: PointerEvent): void => {
    if (!pointers.current.has(event.pointerId)) return;
    const here = local(event);
    pointers.current.set(event.pointerId, here);
    const now = gesture.current;
    if (now.kind === 'pinch' && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
      const k = within(now.view.k * (Math.hypot(a.x - b.x, a.y - b.y) / now.apart));
      const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      setView({ k, x: middle.x - (now.middle.x - now.view.x) * (k / now.view.k), y: middle.y - (now.middle.y - now.view.y) * (k / now.view.k) });
    } else if (now.kind === 'pan') {
      if (Math.hypot(here.x - now.from.x, here.y - now.from.y) >= DRAGGED) now.moved = true;
      setView({ ...now.view, x: now.view.x + here.x - now.from.x, y: now.view.y + here.y - now.from.y });
    } else if (now.kind === 'card') {
      if (!now.moved && Math.hypot(here.x - now.from.x, here.y - now.from.y) < DRAGGED) return;
      now.moved = true;
      if (editable) setLive({ id: now.id, x: now.at.x + (here.x - now.from.x) / view.k, y: now.at.y + (here.y - now.from.y) / view.k });
    }
  };
  const up = (event: PointerEvent): void => {
    if (!pointers.current.delete(event.pointerId)) return;
    const now = gesture.current;
    gesture.current = { kind: 'none' };
    if (now.kind === 'pan' && !now.moved && event.type === 'pointerup') setChosen(null);
    if (now.kind !== 'card' || !canvas) return;
    const node = canvas.nodes.find((one) => one.id === now.id);
    if (!now.moved) {
      if (event.type !== 'pointerup' || !node) return;
      // The first press shows the card's lines, the next opens it; a card without lines opens at once.
      if (chosen !== node.id && (editable || linksOf(canvas.edges, node.id).length)) { setChosen(node.id); return; }
      if (node.file && !node.file.startsWith('board:')) onOpen(node.file, node.subpath);
      return;
    }
    if (live && event.type === 'pointerup') edit(moveCanvasNode(canvas.raw, live.id, live.x, live.y));
    setLive(null);
  };

  const keys = (event: KeyboardEvent, node: CanvasNode): void => {
    if (event.key === ' ') { event.preventDefault(); setChosen((was) => (was === node.id ? null : node.id)); return; }
    if (event.key === 'Escape') { setChosen(null); return; }
    if (event.key === 'Enter' && node.file && !node.file.startsWith('board:')) { onOpen(node.file, node.subpath); return; }
    const by = { ArrowLeft: [-NUDGE, 0], ArrowRight: [NUDGE, 0], ArrowUp: [0, -NUDGE], ArrowDown: [0, NUDGE] }[event.key];
    if (by && editable && canvas) { event.preventDefault(); edit(moveCanvasNode(canvas.raw, node.id, node.x + by[0]!, node.y + by[1]!)); }
  };

  const add = (file: string): void => {
    setChoose(null);
    if (!canvas) return;
    const middle = { x: ((surface?.clientWidth ?? 0) / 2 - view.x) / view.k, y: ((surface?.clientHeight ?? 0) / 2 - view.y) / view.k };
    let x = Math.round(middle.x - CARD.width / 2), y = Math.round(middle.y - CARD.height / 2);
    // Not exactly on a card that is there.
    while (canvas.nodes.some((n) => Math.abs(n.x - x) < NUDGE && Math.abs(n.y - y) < NUDGE)) { x += NUDGE * 2; y += NUDGE * 2; }
    change(addNodes(canvas, [{ id: idFor(), type: 'file', file, x, y, ...CARD }]));
  };

  const addKind = (type: 'text' | 'group'): void => {
    if (!canvas) return;
    const x = Math.round(((surface?.clientWidth ?? 0) / 2 - view.x) / view.k - CARD.width / 2);
    const y = Math.round(((surface?.clientHeight ?? 0) / 2 - view.y) / view.k - CARD.height / 2);
    const id = idFor();
    edit(appendCanvasItem(canvas.raw, 'nodes', { id, type, x, y, ...CARD, ...(type === 'text' ? { text: '' } : { label: '' }) }));
    setChosen(id);
  };
  const connect = (id: string, side: string): void => {
    if (!canvas) return;
    if (!linkFrom) { setLinkFrom({ id, side }); return; }
    if (linkFrom.id !== id) edit(appendCanvasItem(canvas.raw, 'edges', { id: idFor(), fromNode: linkFrom.id, fromSide: linkFrom.side, toNode: id, toSide: side }));
    setLinkFrom(null);
  };

  if (state === 'loading') return <p className="p-4 text-sm text-muted-foreground">{t('Opening the file…')}</p>;
  if (state === 'gone') return <p className="p-4 text-sm text-muted-foreground">{t('This file is not there any more.')}</p>;
  if (state !== 'ready' || !canvas) return (
    <div role="alert" className="space-y-2 p-4">
      <p className="text-sm">{t(state === 'failed' ? 'The file could not be read. Try again.' : 'This file cannot be read as a map. The file is as it was.')}</p>
      <button type="button" onClick={() => setRound((n) => n + 1)}>{t('Read again')}</button>
    </div>
  );

  const nodes = trimmedLanes(canvas.nodes.map((node) => (live?.id === node.id ? { ...node, x: live.x, y: live.y } : node)));
  const rest = restLines(nodes, canvas.edges);
  const shownWide = surface?.clientWidth ?? 0;
  const own = chosen ? ownLines(nodes, canvas.edges, chosen, view.k, shownWide ? { left: -view.x / view.k, right: (shownWide - view.x) / view.k } : undefined) : [];
  const chosenFile = canvas.nodes.find((node) => node.id === chosen)?.file;
  const lanes = canvas.nodes.filter((node) => node.type === 'group' && node.id.startsWith('lane-')).sort((a, b) => a.x - b.x);
  const hasLanes = lanes.length > 0;
  const followIds = [...new Set(canvas.edges.flatMap((edge) => (edge.label ?? '').split(',').map((id) => id.trim()).filter((id) => id && !id.startsWith('+'))))].sort();
  const followed = new Set(followId ? canvas.edges.filter((edge) => (edge.label ?? '').split(',').some((id) => id.trim() === followId)).flatMap((edge) => [edge.fromNode, edge.toNode]) : []);
  const dirty = text !== disk.current.text;
  const tool = 'flex size-11 shrink-0 items-center justify-center rounded-md border-0 bg-transparent hover:bg-muted sm:size-8';
  const nameFor = (file: string): string => { const word = setName(file); return word ? t(word) : headings[file] ?? nameOf(file); };
  const centre = (): { x: number; y: number } => ({ x: (surface?.clientWidth ?? 0) / 2, y: (surface?.clientHeight ?? 0) / 2 });
  return (
    <div data-el="design.docs.canvas" className="flex h-full min-h-0 flex-col" onKeyDown={(event) => {
      if (editable && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); undo(); }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void save(); }
    }}>
      <DocBar>
        {!editable && <DocReadOnly />}
        {editable && (dirty || saving) && <>
          <span className="whitespace-nowrap text-xs text-muted-foreground max-sm:sr-only" aria-live="polite">{t(saving ? 'Saving…' : 'Not saved')}</span>
          <button type="button" data-el="design.docs.save" disabled={saving} onClick={() => void save()} className={DOC_BAR_MAIN}>{t('Save')}</button>
        </>}
      </DocBar>
      {note && <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-muted px-3 py-2 text-sm">
        <p className="min-w-0 flex-1">{t(note === 'changed' ? 'The file changed after you opened it, so it was not saved.' : 'It could not be saved. Your change is still here. Try again.')}</p>
        {note === 'changed' && <button type="button" data-el="design.docs.reload" onClick={() => { dropDraft(path); onDirty(false); setRound((n) => n + 1); }}>{t('Drop my change and open the new file')}</button>}
      </div>}
      {hasLanes && <div className="sm:hidden"><button type="button" data-el="design.docs.map.toggle" onClick={() => { fitted.current = false; setShowMap((was) => !was); }} className="p-3">{t(showMap ? 'Show lanes' : 'Show map')}</button></div>}
      {hasLanes && followIds.length > 0 && <div className="flex flex-wrap items-center gap-2 border-b border-border p-2">
        <label>{t('Follow an ID')} <select data-el="design.docs.map.follow" value={followId} onChange={(event) => { setFollowId(event.target.value); setFollowLane(null); }} className="rounded border border-border bg-background p-2">
          <option value="">{t('Choose an ID')}</option>{followIds.map((id) => <option key={id} value={id}>{id}</option>)}
        </select></label>
        {followId && lanes.map((lane) => <button type="button" key={lane.id} data-follow-lane={lane.id} className="rounded border border-border p-2" onClick={() => {
          setFollowLane({ id: lane.id });
          if (surface && (showMap || surface.clientWidth >= NARROW)) fit([lane], true);
        }}>{lane.label}</button>)}
      </div>}
      {hasLanes && !showMap && <MapAsLanes nodes={canvas.nodes} onOpen={onOpen} activeLane={followLane} highlighted={followed} />}
      <div ref={setSurface} data-el="design.docs.canvas.surface" className={`relative min-h-0 flex-1 select-none overflow-hidden bg-muted ${hasLanes && !showMap ? 'hidden sm:block' : ''}`} style={{ touchAction: 'none' }}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        <div className="absolute left-0 top-0 size-0 origin-top-left" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
          {nodes.filter((node) => node.type === 'group').map((node) => (
            <div key={node.id} data-group={node.id} tabIndex={0} onKeyDown={(event) => keys(event, node)} className="absolute rounded-lg border border-border bg-background/60"
              style={{ left: node.x, top: node.y, width: node.width, height: node.height, borderColor: canvasColour(node.color) }}>
              {node.label && <p className="truncate px-3 py-1 font-semibold leading-tight text-muted-foreground" style={{ fontSize: legible(16, 13, view.k) }}>{node.label}</p>}
            </div>
          ))}
          <svg className="absolute left-0 top-0 size-px overflow-visible">
            <defs><marker id="canvas-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="context-stroke" /></marker></defs>
            {rest.lines.map((line) => (
              <g key={line.id} {...(line.lanes ? { 'data-lane-line': line.id } : { 'data-edge': line.id })} className="text-muted-foreground" opacity={chosen ? 0.12 : 0.7}>
                <path d={line.d} data-tools onClick={() => { setSelectedEdge(line.id); setChosen(null); }} style={{ pointerEvents: 'stroke', cursor: 'pointer' }} fill="none" stroke={canvasColour(line.color) ?? 'currentColor'} strokeWidth={Math.max(1, 1 / view.k)}
                  markerStart={line.start ? 'url(#canvas-arrow)' : undefined} markerEnd={line.end ? 'url(#canvas-arrow)' : undefined} />
              </g>
            ))}
            {own.map((line) => (
              <g key={`own-${line.id}`} data-own-edge={line.id} className="text-primary">
                <path d={line.d} fill="none" stroke={canvasColour(line.color) ?? 'currentColor'} strokeWidth={Math.max(2, 2 / view.k)} strokeLinejoin="round"
                  markerStart={line.start ? 'url(#canvas-arrow)' : undefined} markerEnd={line.end ? 'url(#canvas-arrow)' : undefined} />
              </g>
            ))}
          </svg>
          {nodes.filter((node) => node.type !== 'group').map((node) => (
            <div key={node.id} data-node={node.id} tabIndex={0} role={node.file ? 'button' : 'note'} aria-label={node.file ?? node.url ?? node.text ?? node.id}
              onKeyDown={(event) => keys(event, node)}
              aria-pressed={chosen === node.id}
              className={`absolute flex cursor-grab flex-col rounded-lg border border-border bg-card shadow-sm ${chosen === node.id ? 'ring-4 ring-primary' : followed.has(node.id) ? 'ring-2 ring-primary' : ''}`}
              style={{ left: node.x, top: node.y, width: node.width, height: node.height, borderColor: canvasColour(node.color) }}>
              {editable && (chosen === node.id || linkFrom) && (['top', 'right', 'bottom', 'left'] as const).map((side) => <button key={side} type="button" data-tools data-connect={side} aria-label={t('Connect from this side')} onClick={() => connect(node.id, side)} className="absolute z-10 size-4 rounded-full border border-primary bg-card" style={{ top: side === 'top' ? 0 : side === 'bottom' ? '100%' : '50%', left: side === 'left' ? 0 : side === 'right' ? '100%' : '50%', transform: 'translate(-50%, -50%)' }} />)}
              {node.file?.startsWith('board:')
                ? <p className="p-2 text-sm"><Link href={withProject(`/design/board?id=${encodeURIComponent(node.file.slice(6))}`) as never} data-tools className="font-semibold underline underline-offset-4">{t('Design board')}</Link></p>
                : node.file ? <>
                  <p className="shrink-0 truncate px-2 pt-1 font-semibold leading-tight" style={{ fontSize: legible(15, 12, view.k) }}>{nameFor(node.file)}</p>
                  {view.k >= INSIDE_LEAST && <p data-file className="shrink-0 truncate px-2 pb-1 leading-tight text-muted-foreground" style={{ fontSize: legible(11, 9, view.k) }}>{nameOf(node.file)}</p>}
                  {view.k >= INSIDE_LEAST && <CanvasCard client={client} path={node.file} size={legible(12, 9, view.k)} onName={(name) => setHeadings((was) => (was[node.file!] === name ? was : { ...was, [node.file!]: name }))} />}
                </> : <p className="overflow-hidden whitespace-pre-wrap break-words p-2 leading-tight" style={{ fontSize: legible(13, 11, view.k) }}>{node.text ?? node.url ?? ''}</p>}
            </div>
          ))}
          {own.map((line) => line.label && (
            <span key={line.id} data-edge-label={line.id} className="pointer-events-none absolute flex items-center justify-center overflow-hidden whitespace-nowrap rounded bg-background text-foreground shadow-sm"
              style={{ left: line.label.box.x, top: line.label.box.y, width: line.label.box.width, height: line.label.box.height, fontSize: LETTERS / view.k, lineHeight: `${LABEL_HIGH / view.k}px` }}>{line.label.text}</span>
          ))}
        </div>
        {canvas.nodes.length === 0 && <div data-tools className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
          <p className="text-sm text-muted-foreground">{t('This map is empty.')}</p>
          {editable && <button type="button" data-el="design.docs.canvas.lanes" onClick={() => { fitted.current = false; change(addNodes(canvas, laneNodes())); }}>{t('Lay out the seven places')}</button>}
        </div>}
        {editable && chosen && canvas.nodes.find((n) => n.id === chosen) && (() => {
          const node = canvas.nodes.find((n) => n.id === chosen)!;
          return <div data-tools className="absolute left-2 top-2 flex flex-wrap gap-2 rounded-md bg-card p-2">
            {(node.type === 'text' || node.type === 'group') && <label>{t(node.type === 'text' ? 'Card text' : 'Group name')}<input value={node.type === 'text' ? node.text ?? '' : node.label ?? ''} onChange={(event) => { const value = event.target.value; const raw = canvas.raw; edit({ ...raw, nodes: (raw.nodes as unknown[]).map((item) => item === node ? { ...node, [node.type === 'text' ? 'text' : 'label']: value } : item) }); }} /></label>}
            <label>{t('Width')}<input type="number" value={node.width} onChange={(event) => edit(resizeCanvasNode(canvas.raw, node.id, Number(event.target.value), node.height))} /></label>
            <label>{t('Height')}<input type="number" value={node.height} onChange={(event) => edit(resizeCanvasNode(canvas.raw, node.id, node.width, Number(event.target.value)))} /></label>
          </div>;
        })()}
        {choose && <div data-tools data-el="design.docs.canvas.choose" className="absolute inset-x-2 bottom-16 mx-auto max-h-[60%] max-w-sm overflow-auto rounded-lg border border-border bg-card p-1 shadow-md">
          {choose.length === 0 && <p className="p-2 text-sm text-muted-foreground">{t('Every document is on the map.')}</p>}
          {choose.map((file) => <button key={file.path} type="button" data-add={file.path} onClick={() => add(file.path)} className="block h-auto min-h-11 w-full truncate rounded-md border-0 bg-transparent px-2 py-1 text-left text-sm hover:bg-muted sm:min-h-8">{file.path}</button>)}
        </div>}
        <div data-tools className="absolute inset-x-0 bottom-2 mx-auto flex w-max items-center gap-1 rounded-lg border border-border bg-card p-1 shadow-md">
          {chosenFile && !chosenFile.startsWith('board:') && <button type="button" data-el="design.docs.canvas.open" className={`${tool} w-auto px-3 text-[13px] sm:w-auto`} onClick={() => onOpen(chosenFile, canvas.nodes.find((node) => node.id === chosen)?.subpath)}>{t('Open')}</button>}
          {editable && <><button type="button" data-el="design.docs.canvas.text" onClick={() => addKind('text')}>{t('Add text card')}</button><button type="button" data-el="design.docs.canvas.group" onClick={() => addKind('group')}>{t('Add group')}</button><button type="button" data-el="design.docs.canvas.undo" onClick={undo}>{t('Undo')}</button>{(chosen || selectedEdge) && <button type="button" data-el="design.docs.canvas.delete" onClick={() => { edit(deleteCanvasItem(canvas.raw, selectedEdge ? 'edges' : 'nodes', selectedEdge ?? chosen!)); setChosen(null); setSelectedEdge(null); }}>{t('Delete')}</button>}</>}
          {editable && <button type="button" data-el="design.docs.canvas.add" className={tool} aria-label={t('Add a card')} title={t('Add a card')} aria-pressed={choose !== null}
            onClick={() => { if (choose) { setChoose(null); return; } void list(client).then((all) => setChoose(all.files.filter((f) => f.path !== path && !canvas.nodes.some((n) => n.file === f.path))), () => setChoose([])); }}>
            <FilePlus2 aria-hidden className="size-4" /></button>}
          <button type="button" className={tool} aria-label={t('Smaller')} onClick={() => zoomAt(0.8, centre())}><Minus aria-hidden className="size-4" /></button>
          <span className="w-10 text-center text-[13px] tabular-nums">{Math.round(view.k * 100)}%</span>
          <button type="button" className={tool} aria-label={t('Larger')} onClick={() => zoomAt(1.25, centre())}><Plus aria-hidden className="size-4" /></button>
          <button type="button" className={tool} aria-label={t('See all of it')} title={t('See all of it')} onClick={() => fit(trimmedLanes(canvas.nodes), false, restLines(canvas.nodes, canvas.edges).head)}><Maximize2 aria-hidden className="size-4" /></button>
        </div>
      </div>
    </div>
  );
}

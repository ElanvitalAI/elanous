'use client';

// DESIGN-FREE-CANVAS (CEO 12-28: «the work we just did with Figma, in Elanous Design») — the board as one big table: drafts side by side,
// layers on the left, their values on the right, and a line to say what you want. The page, `eln design` at headquarters and the
// assistant send the same steps (src/design/canvas-ops.ts); the page asks every moment whether somebody else changed the board.
import { createElement, useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { Check, Copy, Eye, EyeOff, FileText, Frame as FrameIcon, ImagePlus, LayoutGrid, Lock, LockOpen, MapPin, Maximize2, Minus, Plus, RectangleHorizontal, Redo2, ScanSearch, Send, Shapes, Smile, Stamp, Trash2, Type, Undo2 } from 'lucide-react';
import { randomId } from '@/lib/random-id';
import { usePhoneWidth } from '@/lib/phone-look';
import { useWords } from '@/lib/screen-words';
import { registerDesignNotesBoard } from '@/lib/live-eyes/design-notes';
import { askWhereTo } from '@/lib/share-into';
import { asScreen } from '@/lib/design/as-screen';
import { inMessages, isBoardPicture, keepPictures, pictureChoice, type KeptPicture } from '@/lib/design/bring-pictures';
import { bringPdf } from '@/lib/design/design-docs-client';
import { DOCUMENT_CHOICE, documentKind, pastedDocument, readDocuments, type BroughtDocument } from '@/lib/design/bring-documents';
import { designStudioHref } from '@/lib/design/design-boards-client';
import type { DocsClient } from '@/lib/design/design-docs-client';
import { withProject } from '@/lib/design/design-project';
import { checkDrawing } from '../../../../../src/design/canvas-check';
import { applyCanvasOps, cornersOf, framePlaces, pageOf, svgToShape, withPlaces, type CanvasOp, type NewLayer } from '../../../../../src/design/canvas-ops';
import { alignSteps, around, moveSteps, outermost, pickAt, placed, sizeSteps, spreadSteps, touchedBy, wayTo, type AlignHow, type Rect } from '../../../../../src/design/canvas-pick';
import { asideSteps, deviceOf, fitSteps, isScreenName, screenName, type DeviceScreen } from '../../../../../src/design/device-frames';
import { picturePlaces } from '../../../../../src/design/picture-places';
import { mainsOf } from '../../../../../src/design/design-parts';
import { embedName, embedOf, embedSize, type EmbedRef } from '../../../../../src/design/embeds/embed-ref';
import { laidOf, surfaceAlong } from '../../../../../src/design/embeds/laid';
import { boxOf, goodCorners, type Corners } from '../../../../../src/design/embeds/on-surface';
import { inTheirWords, layOutWish, makeItRealWish } from '../../../../../src/design/canvas-ask';
import { drawFrame, frameSvg, isFreeFrame, type DrawNode, type DesignShape } from '../../../../../src/design/free-canvas';
import { type DesignBoard, type DesignFrame, type DesignLayer } from '../../../../../src/design/design-model';
import type { WireframeScreen } from '../../../../../src/design/wireframe-kit';
import { boardColours, recolour } from '../../../../../src/design/colour-kit';
import { DrawingCheckPanel } from './DrawingCheckPanel';
import { FramePreview } from './DesignCanvasEditor';
import { drawsInside, EmbedOnBoard } from './embeds/EmbedOnBoard';
import { EmbedFields, EmbedPanel } from './embeds/EmbedPanel';
import { EmbedSheet, type ViewerFor } from './embeds/EmbedSheet';
import { IconPanel } from './IconPanel';
import { CornerHandles, LaidFields, useLaidPictures } from './LaidOn';
import { repairs } from '../../../../../src/design/canvas-check';
import { OwnName, pagesOf, PagesPanel } from './PagesPanel';
import { PartsPanel } from './PartsPanel';
import { PhoneBar, type Sheet } from './PhoneBar';
import { PhoneLinkButton } from './PhoneLinkButton';
import { NotePin, NotesPanel, type NoteWork } from './NotesPanel';
import { placeOf } from '../../../../../src/design/drawing-notes';
import { OwnParts, PART_INK, PartLink, PartMark } from './PartLink';
import { DeviceChoice, PictureBox, ScreenMenu } from './FramePanel';
import { FrameFields, LayerFields, OnBoard, type LayerChange } from './StudioFields';
import { WordsInPlace } from './WordsInPlace';

export type LiveBoard = DesignBoard & { readonly revision?: string };
export interface StudioDoor {
  /** null = nobody changed it. */
  look(since?: string): Promise<LiveBoard | null>;
  change(ops: readonly CanvasOp[]): Promise<LiveBoard>;
  ask(text: string, frame?: string, layer?: string, page?: string): Promise<{ readonly say: string; readonly board: LiveBoard; readonly made: readonly string[] }>;
  undo(): Promise<LiveBoard>;
  redo?(): Promise<LiveBoard>;
  picture(frame: string): Promise<readonly string[]>;
  /** The documents of the board's project. Left out where nobody may read or write files: by a web link. */
  readonly docs?: DocsClient;
  /** The documents that stand on the boards are opened and written here; none is put on a board (the outside door of a headquarters). */
  readonly docsStay?: boolean;
  /** The project the board belongs to; '' = the person's own folder. */
  readonly project?: string;
  uploadAsset?(name: string, dataUrl: string): Promise<{ readonly asset: string; readonly dataUrl: string; readonly width: number; readonly height: number }>;
}

const LOOK_MS = 1200; // not-policy: how fast another hand's change shows
const ZOOM_MIN = 0.05, ZOOM_MAX = 8; // not-policy: the range a person can still work in
const SNAP_PX = 6; // not-policy: how near on the screen an edge catches
const STILL_PX = 3; // not-policy: a press is never quite still
const NO_ROOM = '(max-width: 767px)'; // the lists at both sides need the width of a tablet
const NARROW = 480; // not-policy: a board as wide as a phone keeps a small edge around the drawing
const PIN = 22; // not-policy: marks of several notes on one thing stand side by side
const nice = (n: number): number => Math.round(n * 10) / 10; // not-policy: a tenth of a point is finer than the eye
const BESIDE = 16; // not-policy: a copy that can be seen beside its original
type Picked = { readonly frame: string; readonly layer?: string; readonly layers?: readonly string[] } | null;
type View = { readonly x: number; readonly y: number; readonly zoom: number };
type Edge = -1 | 0 | 1;
type Drag = { readonly kind: 'pan' | 'move' | 'size' | 'corner' | 'frame' | 'around'; readonly x: number; readonly y: number; readonly from: View; /** The box that is moved or sized, on its frame. */ readonly at?: Rect; readonly edge?: readonly [Edge, Edge]; /** One corner of the surface a picture lies on. */ readonly corner?: { readonly layer: string; readonly n: number; readonly of: Corners }; /** ⌥: copies go along and the originals stay. */ readonly copy?: boolean; /** What a press without a move picks. */ readonly tap?: () => void };
/** What the hand shows before it lets go. */
type Live = { readonly kind: 'steps'; readonly steps: readonly CanvasOp[]; readonly box: Rect; readonly copy?: boolean } | { readonly kind: 'frame'; readonly x: number; readonly y: number } | { readonly kind: 'around'; readonly box: Rect };
type SnapGuide = { readonly axis: 'x' | 'y'; readonly at: number };
const LAYERS = 'application/x-elanous-layers';

const selectedIds = (p: Picked): readonly string[] => (p?.layers?.length ? p.layers : p?.layer ? [p.layer] : []);

/** Catches the edges and middles of what stands beside the moved box, and of the frame. `sides` names the edges that move. */
function snap(frame: DesignFrame, moving: readonly string[], box: Rect, near: number, sides: { readonly x: readonly number[]; readonly y: readonly number[] }): { dx: number; dy: number; guides: readonly SnapGuide[] } {
  const depth = Math.max(0, wayTo(frame.layers, moving[0] ?? '').length - 1);
  const others = placed(frame).filter((p) => !p.layer.hidden && p.inside.length <= depth && !moving.includes(p.id) && !p.inside.some((id) => moving.includes(id))).map((p) => p.box);
  const axis = (at: 'x' | 'y', size: 'w' | 'h', whole: number): { delta: number; guide?: number } => {
    let best = near, found: { delta: number; guide?: number } = { delta: 0 };
    for (const part of sides[at]) for (const target of [0, whole / 2, whole, ...others.flatMap((b) => [b[at], b[at] + b[size] / 2, b[at] + b[size]])]) {
      const delta = target - (box[at] + box[size] * part);
      if (Math.abs(delta) < best) { best = Math.abs(delta); found = { delta, guide: target }; }
    }
    return found;
  };
  const x = axis('x', 'w', frame.width), y = axis('y', 'h', frame.height);
  return { dx: x.delta, dy: y.delta, guides: [...(x.guide !== undefined ? [{ axis: 'x', at: x.guide } as const] : []), ...(y.guide !== undefined ? [{ axis: 'y', at: y.guide } as const] : [])] };
}

/** The box after its edge or corner went by dx, dy; `keep` holds its proportions. */
function sized(at: Rect, [ex, ey]: readonly [Edge, Edge], dx: number, dy: number, keep: boolean): Rect {
  let w = Math.max(1, at.w + ex * dx), h = Math.max(1, at.h + ey * dy);
  if (keep && ex && ey) { const by = Math.max(w / at.w, h / at.h); w = at.w * by; h = at.h * by; }
  w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
  return { x: ex < 0 ? at.x + at.w - w : at.x, y: ey < 0 ? at.y + at.h - h : at.y, w, h };
}

/** A layer as another document can take it: its look, not its names. */
/** A copy of an original stays tied to it, as with ⌘D. */
const asNew = (l: DesignLayer, tied = false): NewLayer => ({ name: l.name, kind: l.kind, tokenRefs: l.tokenRefs, ...(tied || l.main ? { of: l.id } : l.of !== undefined ? { of: l.of } : {}), ...(l.text !== undefined ? { text: l.text } : {}), ...(l.at ? { at: l.at } : {}), ...(l.style ? { style: l.style } : {}), ...(l.shape ? { shape: l.shape } : {}), ...(surfaceAlong(l) ?? (l.imageSrc ? { imageSrc: l.imageSrc } : {})), ...(l.children?.length ? { children: l.children.map((c) => asNew(c, tied || l.main === true)) } : {}) });
/** A document goes along by its name and its project, never by its words: the computer copies the file when it is put into another project. */
const carried = (l: DesignLayer, project: string): NewLayer => { const ref = embedOf(l); return ref ? { name: l.name, ...(l.at ? { at: l.at } : {}), ...(l.style ? { style: l.style } : {}), embed: { kind: ref.kind, doc: ref.path, from: project } } : l.children?.length ? { ...asNew({ ...l, children: [] }), children: l.children.map((c) => carried(c, project)) } : asNew(l); };
const hasEmbed = (l: DesignLayer): boolean => embedOf(l) !== null || (l.children?.some(hasEmbed) ?? false);
const atHome = (l: NewLayer, project: string): NewLayer => ({ ...l, ...(l.embed?.from === project ? { embed: { kind: l.embed.kind, doc: l.embed.doc } } : {}), ...(l.children ? { children: l.children.map((c) => atHome(c, project)) } : {}) });
const alone = ({ of: _of, ...l }: NewLayer): NewLayer => ({ ...l, ...(l.children ? { children: l.children.map(alone) } : {}) }); // in another document there is no original to follow

/** A name nobody else gives in the same moment: the page goes on with the layer it just made. */
const fresh = (what: string): string => `${what}-${randomId().replace(/[^a-z0-9]/giu, '').slice(0, 8).toLowerCase()}`;
const camel = (name: string): string => name.replace(/-([a-z])/gu, (_, c: string) => c.toUpperCase());
function toElement(node: DrawNode, key: string | number, press?: (id: string, event: ReactPointerEvent) => void, /** What stands on top of a layer's own drawing. */ over?: (id: string) => ReactNode): ReactNode {
  const attrs: Record<string, unknown> = { key };
  for (const [name, value] of Object.entries(node.attrs)) if (name !== 'xmlns') attrs[name.startsWith('aria-') || name.startsWith('data-') ? name : camel(name)] = value;
  if (node.style) attrs.style = node.style;
  if (node.tag === 'img') return createElement(node.tag, attrs);
  if (node.layerId) { attrs['data-layer-id'] = node.layerId; attrs.onPointerDown = (event: ReactPointerEvent) => press?.(node.layerId!, event); }
  const top = node.layerId ? over?.(node.layerId) : undefined;
  return createElement(node.tag, attrs, node.text ?? [...(node.kids?.map((kid, i) => toElement(kid, i, press, over)) ?? []), ...(top ? [top] : [])]);
}

export function DesignStudio({ board: first, door, onLeave, leaveHref, leaveWords = 'All drawings', takeWish, viewers }: { readonly board: LiveBoard; readonly door: StudioDoor;
  /** Shows a document of the board large, to read and write it. */ readonly viewers?: ViewerFor;
  /** What was asked on the Design home for this board: drawn once, when the board opens. */ readonly takeWish?: (board: string) => string;
  /** By a web link: back to the drawings of the link, or nowhere (null). Left out: the Design home of the app. */ readonly onLeave?: (() => void) | null;
  /** Where the default back link returns when `onLeave` is omitted (preserves project/space context). */ readonly leaveHref?: string; readonly leaveWords?: string }) {
  const t = useWords();
  const [board, setBoard] = useState<LiveBoard>(first);
  const [picked, setPicked] = useState<Picked>(first.frames[0] ? { frame: first.frames[0].id } : null);
  const [view, setView] = useState<View>({ x: 40, y: 60, zoom: 0.5 });
  const [live, setLive] = useState<Live | null>(null);
  const [over, setOver] = useState<{ readonly frame: string; readonly layer: string } | null>(null);
  const [writing, setWriting] = useState<{ readonly frame: string; readonly layer: string } | null>(null);
  const space = useRef(false);
  const [guides, setGuides] = useState<readonly SnapGuide[]>([]);
  const [showParts, setShowParts] = useState(false);
  const [note, setNote] = useState(''), [stretched, setStretched] = useState<string | null>(null);
  const [bringing, setBringing] = useState<{ readonly n: number; readonly of: number } | null>(null);
  const [talk, setTalk] = useState<ReadonlyArray<{ readonly who: 'me' | 'it'; readonly text: string }>>([]);
  const [wish, setWish] = useState('');
  const [busy, setBusy] = useState(false);
  const phone = usePhoneWidth(NO_ROOM), [sheet, setSheet] = useState<Sheet | null>(null); // on a phone one of them stands under the board
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const boardRef = useRef(board); boardRef.current = board;
  const pickedRef = useRef(picked); pickedRef.current = picked;
  const overRef = useRef(over); overRef.current = over;
  const waiting = useRef(0);
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const drag = useRef<Drag | null>(null);
  const stage = useRef<HTMLDivElement | null>(null);
  const files = useRef<HTMLInputElement | null>(null);
  const imageFiles = useRef<HTMLInputElement | null>(null), logoFiles = useRef<HTMLInputElement | null>(null);
  const [iconOpen, setIconOpen] = useState(false);
  const docs = viewers && door.docs, puts = docs && !door.docsStay, documentFiles = useRef<HTMLInputElement | null>(null), liveDocs = Boolean(docs) && !phone && drawsInside();
  /** Which document: a new part, or another one in the place of a chosen part. */
  const [choosing, setChoosing] = useState<{ readonly frame: string; readonly layer: string } | 'new' | null>(null), [openDoc, setOpenDoc] = useState<string | null>(null);
  const [screensOpen, setScreensOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [noting, setNoting] = useState(false), [openNote, setOpenNote] = useState<string>(), [work, setWork] = useState<NoteWork & { readonly back?: number; readonly revision?: string }>();

  const [openPage, setOpenPage] = useState<string>();
  const page = pageOf(board, { page: openPage }), pageRef = useRef(page); pageRef.current = page;
  const frames = useMemo(() => board.frames.filter((f) => pageOf(board, f) === page), [board, page]);
  const checks = useMemo(() => (checking ? frames.filter(isFreeFrame).map((f) => checkDrawing(board, f.id)) : []), [board, checking, frames]);
  // Notes of this page, and those whose place is gone: nobody else would show them.
  const notes = (board.layerNotes ?? []).filter((n) => { const at = placeOf(board.frames, n); return !at || pageOf(board, at.frame) === page; }), waitingNotes = notes.filter((n) => n.status === 'open');
  const wrong = checks.reduce((sum, c) => sum + c.faults.length, 0);
  const onPage = { ...((board.pages?.length ?? 0) > 1 ? { page } : {}) };
  const places = useMemo(() => new Map(framePlaces(board).map((p) => [p.id, p])), [board]);
  const frame = board.frames.find((f) => f.id === picked?.frame) ?? null;
  const pickedLayers = selectedIds(picked);
  const chosen = frame ? pickedLayers.flatMap((id) => wayTo(frame.layers, id).slice(-1)) : [];
  const layer = chosen.find((l) => l.id === picked?.layer);
  /** The document the chosen part shows, or the first one of this page. */
  const standing = (layer && embedOf(layer)?.path) ?? frames.flatMap((f) => [...embedsIn(f.layers).values()])[0]?.ref.path;
  const whole = frame ? around(outermost(frame, pickedLayers).filter((p) => !p.layer.locked).map((p) => p.box)) : null;
  const lang = typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('ko') ? 'ko' : 'en';
  const why = (error: unknown): string => (error instanceof Error ? error.message : String(error));

  /** Shown at once, sent in order; a refused step brings back the board as it is kept. */
  const send = useCallback((ops: readonly CanvasOp[]): readonly string[] => {
    let made: readonly string[] = [];
    try {
      const next = applyCanvasOps(boardRef.current, ops, new Date().toISOString());
      made = next.made;
      const shown = { ...next.board, revision: boardRef.current.revision };
      boardRef.current = shown; setBoard(shown); setNote('');
    } catch (error) { setNote(why(error)); return made; }
    waiting.current += 1;
    line.current = line.current.then(() => door.change(ops)).then(
      (saved) => { waiting.current -= 1; if (waiting.current === 0) { boardRef.current = saved; setBoard(saved); } },
      async (error: unknown) => { waiting.current -= 1; setNote(why(error)); const kept = await door.look().catch(() => null); if (kept) { boardRef.current = kept; setBoard(kept); } },
    );
    return made;
  }, [door]);

  useEffect(() => registerDesignNotesBoard({
    place: () => {
      const selected = pickedRef.current, hovered = overRef.current;
      return selected?.layer ? { frameId: selected.frame, layerId: selected.layer }
        : hovered ? { frameId: hovered.frame, layerId: hovered.layer } : null;
    },
    add: async (at, text) => {
      const id = crypto.randomUUID();
      waiting.current += 1;
      const saved = line.current.then(() => door.change([{ op: 'add-note', id, frame: at.frameId, layer: at.layerId, text }]));
      line.current = saved.then((kept) => { waiting.current -= 1; if (waiting.current === 0) { boardRef.current = kept; setBoard(kept); } }, () => { waiting.current -= 1; });
      const kept = await saved;
      if (!kept.layerNotes?.some((note) => note.id === id)) throw new Error('The note was not saved');
      return { id, ...at, text };
    },
    remove: async (id) => {
      waiting.current += 1;
      const saved = line.current.then(() => door.change([{ op: 'remove-note', note: id }]));
      line.current = saved.then((kept) => { waiting.current -= 1; if (waiting.current === 0) { boardRef.current = kept; setBoard(kept); } }, () => { waiting.current -= 1; });
      const kept = await saved;
      if (kept.layerNotes?.some((note) => note.id === id)) throw new Error('The note was not removed');
    },
  }), [door]);

  useEffect(() => {
    let live = true, timer: ReturnType<typeof setTimeout>;
    const look = async (): Promise<void> => {
      if (waiting.current === 0 && !drag.current && document.visibilityState !== 'hidden') {
        const kept = await door.look(boardRef.current.revision).catch(() => null);
        if (live && kept && waiting.current === 0 && !drag.current) { boardRef.current = kept; setBoard(kept); }
      }
      if (live) timer = setTimeout(() => void look(), LOOK_MS); // the next look comes only after this one ended
    };
    timer = setTimeout(() => void look(), LOOK_MS); // the first look: the board was just read
    return () => { live = false; clearTimeout(timer); };
  }, [door]);

  const fit = useCallback((id?: string): void => {
    const box = stage.current?.getBoundingClientRect();
    const here = new Set(boardRef.current.frames.filter((f) => pageOf(boardRef.current, f) === pageRef.current).map((f) => f.id));
    const all = framePlaces(boardRef.current).filter((p) => (id === undefined ? here.has(p.id) : p.id === id));
    if (!box?.width || all.length === 0) return;
    const x = Math.min(...all.map((p) => p.x)), y = Math.min(...all.map((p) => p.y));
    const w = Math.max(...all.map((p) => p.x + p.w)) - x, h = Math.max(...all.map((p) => p.y + p.h)) - y;
    const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.min((box.width - (box.width < NARROW ? 32 : 80)) / w, (box.height - (box.width < NARROW ? 56 : 110)) / h)));
    setView({ zoom, x: (box.width - w * zoom) / 2 - x * zoom, y: (box.height - h * zoom) / 2 - y * zoom + 10 });
  }, []);
  /** On a phone what opens under the board takes room from it: the screen that is worked on is shown whole in the room that is left. */
  const openSheet = (one: Sheet | null): void => { setSheet(one); if (one !== 'layers') setShowParts(false); again.current = true; };
  const again = useRef(false);
  useEffect(() => { fit(); }, [phone, fit]);
  useEffect(() => { if (again.current) { again.current = false; fit(picked?.frame); } }, [sheet, fit, picked?.frame]);
  /** A screen that got another size is shown whole, once it stands on the board. */
  const refit = useRef<string | null>(null);
  useEffect(() => { if (refit.current) { fit(refit.current); refit.current = null; } }, [board, fit]);
  const count = `${page} ${frames.length}`, seen = useRef('');
  useEffect(() => { if (seen.current !== count) { seen.current = count; fit(); } }, [count, fit]); // a new draft comes into sight

  const zoomAt = useCallback((factor: number, px?: number, py?: number): void => {
    const box = stage.current?.getBoundingClientRect();
    setView((v) => {
      const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, v.zoom * factor)), cx = px ?? (box?.width ?? 0) / 2, cy = py ?? (box?.height ?? 0) / 2;
      return { zoom, x: cx - ((cx - v.x) * zoom) / v.zoom, y: cy - ((cy - v.y) * zoom) / v.zoom };
    });
  }, []);
  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const wheel = (event: WheelEvent): void => { // not React's: a passive listener could not stop the page from zooming
      event.preventDefault();
      const box = element.getBoundingClientRect(), part = !event.ctrlKey && !event.metaKey && (event.target as Element).closest?.('[data-layer-id]')?.getAttribute('data-layer-id');
      if (part && selectedIds(pickedRef.current).includes(part)) { // the text of a chosen document is read on; everywhere else the wheel moves the board
        const page = [...element.querySelectorAll('[data-embed-scroll]')].find((one) => one.getAttribute('data-embed-scroll') === part);
        if (page && page.scrollHeight > page.clientHeight) { page.scrollTop += event.deltaY; return; }
      }
      if (event.ctrlKey || event.metaKey) zoomAt(Math.exp(-event.deltaY / 200), event.clientX - box.left, event.clientY - box.top);
      else setView((v) => ({ ...v, x: v.x - event.deltaX, y: v.y - event.deltaY }));
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [zoomAt]);

  const begin = (kind: Drag['kind'], event: ReactPointerEvent, more: Pick<Drag, 'at' | 'edge' | 'corner' | 'copy' | 'tap'> = {}): void => {
    event.stopPropagation();
    stage.current?.setPointerCapture?.(event.pointerId);
    drag.current = { kind, x: event.clientX, y: event.clientY, from: view, ...more };
    setOver(null);
  };
  const choose = (frameId: string, ids: readonly string[]): void => setPicked(ids.length ? { frame: frameId, layer: ids.at(-1)!, layers: ids } : { frame: frameId });
  const selectLayer = (frameId: string, id: string, shiftKey: boolean): void => {
    if (!shiftKey || picked?.frame !== frameId) { choose(frameId, [id]); return; }
    choose(frameId, !pickedLayers.includes(id) ? [...pickedLayers, id] : pickedLayers.length > 1 ? pickedLayers.filter((x) => x !== id) : pickedLayers);
  };
  /** The middle button or the space bar moves the board, whatever lies under the pointer. */
  const hand = (event: ReactPointerEvent): boolean => event.button === 1 || space.current;
  const press = (hit: string, frameId: string, event: ReactPointerEvent): void => {
    if (hand(event) || event.button !== 0) return; // the stage takes it
    const now = (): DesignFrame => boardRef.current.frames.find((one) => one.id === frameId)!, mine = picked?.frame === frameId ? pickedLayers : [];
    const deep = event.metaKey || event.ctrlKey, id = pickAt(now(), hit, mine, deep ? 'deepest' : 'plain'), has = deep ? mine.includes(id) : wayTo(now().layers, hit).some((l) => mine.includes(l.id));
    // A finger looks around until something is chosen; what is chosen moves with it.
    if (event.pointerType === 'touch' && !has) { begin('pan', event, { tap: () => choose(frameId, [id]) }); return; }
    if (event.shiftKey) { selectLayer(frameId, id, true); event.stopPropagation(); return; }
    const ids = has ? mine : [id];
    if (!has) choose(frameId, ids);
    const box = around(outermost(now(), ids).filter((p) => !p.layer.locked).map((p) => p.box));
    if (box) begin('move', event, { at: box, copy: event.altKey, ...(has && mine.length > 1 ? { tap: () => choose(frameId, [id]) } : {}) }); else event.stopPropagation();
  };
  /** The thin line around what a press would take. */
  const lookAt = (f: DesignFrame, event: ReactPointerEvent): void => {
    const hit = (event.target as Element).closest?.('[data-layer-id]')?.getAttribute('data-layer-id');
    const id = hit ? pickAt(f, hit, picked?.frame === f.id ? pickedLayers : [], event.metaKey || event.ctrlKey ? 'deepest' : 'plain') : undefined;
    if (over?.layer !== id || (id && over?.frame !== f.id)) setOver(id ? { frame: f.id, layer: id } : null);
  };
  /** A second press goes one step into a group; on words it writes in them. */
  const twice = (event: MouseEvent): void => {
    const at = document.elementFromPoint?.(event.clientX, event.clientY) ?? (event.target as Element), hit = // the stage holds the pointer, so the event names the stage
      at.closest?.('[data-layer-id]')?.getAttribute('data-layer-id'), id = at.closest?.('[data-frame-id]')?.getAttribute('data-frame-id');
    const f = board.frames.find((one) => one.id === id), last = f && hit ? wayTo(f.layers, hit).at(-1) : undefined;
    if (!f || !last) return;
    const doc = docs && embedOf(last);
    if (doc) { choose(f.id, [last.id]); setOpenDoc(doc.path); return; }
    if (writable(last)) { choose(f.id, [last.id]); setWriting({ frame: f.id, layer: last.id }); } else choose(f.id, [pickAt(f, last.id, picked?.frame === f.id ? pickedLayers : [], 'deeper')]);
  };
  const onBoard = (event: { readonly clientX: number; readonly clientY: number }): { x: number; y: number } => { const box = stage.current!.getBoundingClientRect(); return { x: (event.clientX - box.left - view.x) / view.zoom, y: (event.clientY - box.top - view.y) / view.zoom }; };
  /** Two fingers: the point between them stays under them. */
  const pinch = (event: ReactPointerEvent): boolean => {
    const all = fingers.current;
    if (!all.has(event.pointerId) || all.size !== 2) return false;
    const [a, b] = [...all.values()] as [{ x: number; y: number }, { x: number; y: number }], box = stage.current!.getBoundingClientRect();
    const was = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, far: Math.hypot(a.x - b.x, a.y - b.y) };
    all.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const [c, d] = [...all.values()] as [{ x: number; y: number }, { x: number; y: number }], is = { x: (c.x + d.x) / 2, y: (c.y + d.y) / 2, far: Math.hypot(c.x - d.x, c.y - d.y) };
    setView((v) => ({ ...v, x: v.x + is.x - was.x, y: v.y + is.y - was.y }));
    if (was.far > 0) zoomAt(is.far / was.far, is.x - box.left, is.y - box.top);
    return true;
  };
  const down = (event: ReactPointerEvent): void => {
    if (event.pointerType !== 'touch') return;
    fingers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (fingers.current.size === 2) { drag.current = null; setLive(null); event.stopPropagation(); }
  };
  const lift = (event: ReactPointerEvent): void => { fingers.current.delete(event.pointerId); };
  const move = (event: ReactPointerEvent): void => {
    if (pinch(event)) return;
    if (fingers.current.has(event.pointerId)) fingers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const d = drag.current;
    if (!d) return;
    const dx = event.clientX - d.x, dy = event.clientY - d.y;
    if (d.kind === 'pan') { setView({ ...d.from, x: d.from.x + dx, y: d.from.y + dy }); return; }
    if (d.kind === 'around') {
      if (Math.hypot(dx, dy) < STILL_PX && !live) return;
      const a = onBoard({ clientX: d.x, clientY: d.y }), b = onBoard(event);
      setLive({ kind: 'around', box: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) } });
      return;
    }
    if (d.kind === 'corner' && d.corner && frame) {
      const { layer: id, n, of } = d.corner, to = of.map((p, i) => (i === n ? { x: nice(p.x + dx / view.zoom), y: nice(p.y + dy / view.zoom) } : p)) as unknown as Corners;
      if ((dx || dy) && goodCorners(to)) setLive({ kind: 'steps', box: boxOf(to), steps: [{ op: 'lay-on', frame: frame.id, layer: id, corners: to }] }); // over the other corners it stays where it last could be
      return;
    }
    if (!d.at) return;
    const mx = Math.round(dx / view.zoom), my = Math.round(dy / view.zoom), near = SNAP_PX / view.zoom;
    if (mx === 0 && my === 0 && !live) return;
    if (d.kind === 'frame') { setLive({ kind: 'frame', x: d.at.x + mx, y: d.at.y + my }); return; }
    if (!frame) return;
    if (d.kind === 'move') {
      const flat = event.shiftKey && Math.abs(mx) > Math.abs(my), upright = event.shiftKey && !flat; // Shift keeps it on one line
      const to = { ...d.at, x: d.at.x + (upright ? 0 : mx), y: d.at.y + (flat ? 0 : my) }, caught = snap(frame, pickedLayers, to, near, { x: [0, 0.5, 1], y: [0, 0.5, 1] });
      const box = { ...to, x: Math.round(to.x + caught.dx), y: Math.round(to.y + caught.dy) };
      setGuides(caught.guides); setLive({ kind: 'steps', box, copy: d.copy, steps: moveSteps(frame, pickedLayers, box.x - d.at.x, box.y - d.at.y) });
      return;
    }
    const edge = d.edge ?? [1, 1], keep = event.shiftKey || outermost(frame, pickedLayers).every((p) => p.layer.shape !== undefined);
    const plain = sized(d.at, edge, mx, my, keep), side = (e: Edge): readonly number[] => (e === 0 ? [] : [e < 0 ? 0 : 1]);
    const caught = keep ? { dx: 0, dy: 0, guides: [] } : snap(frame, pickedLayers, plain, near, { x: side(edge[0]), y: side(edge[1]) });
    const box = keep ? plain : sized(d.at, edge, mx + caught.dx, my + caught.dy, false);
    setGuides(caught.guides); setLive({ kind: 'steps', box, steps: sizeSteps(frame, pickedLayers, d.at, box) });
  };
  const end = (event: ReactPointerEvent): void => {
    const d = drag.current, to = live;
    drag.current = null; setLive(null); setGuides([]);
    if (!d) return;
    if (!to) { if (Math.hypot(event.clientX - d.x, event.clientY - d.y) < STILL_PX) d.tap?.(); return; }
    if (to.kind === 'frame') { if (picked) send([{ op: 'set-frame', frame: picked.frame, at: { x: to.x, y: to.y } }]); return; }
    if (to.kind === 'steps') {
      if (to.copy && picked) { const made = send(to.steps.flatMap((s) => (s.op === 'set-layer' ? [{ op: 'copy-layer', frame: s.frame, layer: s.layer, id: fresh('layer'), at: { x: s.at!.x!, y: s.at!.y! } } as const] : []))); if (made.length) choose(picked.frame, made); } // copied and moved in one step: one undo
      else if (to.steps.length) send(to.steps);
      return;
    }
    const { box } = to, before = event.shiftKey && picked ? pickedLayers : [];
    const met = frames.filter((f) => { const p = places.get(f.id)!; return box.x < p.x + p.w && box.x + box.w > p.x && box.y < p.y + p.h && box.y + box.h > p.y; });
    for (const f of [...met.filter((one) => one.id === picked?.frame), ...met]) {
      const p = places.get(f.id)!, ids = touchedBy(f, { ...box, x: box.x - p.x, y: box.y - p.y });
      if (ids.length) { choose(f.id, f.id === picked?.frame ? [...new Set([...before, ...ids])] : ids); return; }
    }
    if (!event.shiftKey) setPicked(met[0] ? { frame: met[0].id } : null);
  };

  const undo = async (): Promise<void> => {
    await line.current;
    try { const kept = await door.undo(); boardRef.current = kept; setBoard(kept); setNote(''); } catch (error) { setNote(why(error)); }
  };
  const redo = async (): Promise<void> => {
    await line.current;
    try { const kept = await door.redo?.(); if (kept) { boardRef.current = kept; setBoard(kept); setNote(''); } } catch (error) { setNote(why(error)); }
  };
  const addScreen = (screen: WireframeScreen | Pick<DeviceScreen, 'id' | 'label' | 'device' | 'width' | 'height'>): void => {
    const made = send([{ op: 'add-frame', id: fresh(screen.id), ...onPage, title: screenName(t(screen.label), board.frames.map((f) => f.title)), device: screen.device, width: screen.width, height: screen.height }]);
    if (made[0]) setPicked({ frame: made[0] });
  };
  const addPart = (partId: string, at?: { x: number; y: number }, targetFrameId?: string): void => {
    const targetId = targetFrameId ?? frame?.id;
    if (!targetId) { setNote(t('Choose a frame first')); return; }
    const made = send([{ op: 'add-part', frame: targetId, part: partId, ...(at ? { at } : {}), lang }]);
    if (made[0]) setPicked({ frame: targetId, layer: made[0], layers: [made[0]] });
  };
  /** A copy of an original in the middle of the chosen screen. */
  const addOwn = (from: string, id: string): void => {
    const main = frames.find((f) => f.id === from), at = main && placed(main).find((p) => p.id === id)?.box;
    if (!frame || !at) { setNote(t('Choose a frame first')); return; }
    const made = send([{ op: 'copy-layer', frame: from, layer: id, id: fresh('copy'), to: frame.id, at: { x: Math.max(0, Math.round((frame.width - at.w) / 2)), y: Math.max(0, Math.round((frame.height - at.h) / 2)) } }]);
    if (made.length) choose(frame.id, made);
  };
  const dropPart = (event: DragEvent<HTMLDivElement>): void => {
    const partId = event.dataTransfer?.getData('application/x-elanous-part');
    if (!partId) return;
    event.preventDefault();
    const box = stage.current?.getBoundingClientRect();
    if (!box) { addPart(partId); return; }
    const bx = (event.clientX - box.left - view.x) / view.zoom, by = (event.clientY - box.top - view.y) / view.zoom;
    const hit = boardRef.current.frames.find((f) => { const p = places.get(f.id); return p && bx >= p.x && bx <= p.x + p.w && by >= p.y && by <= p.y + p.h; });
    const target = hit ?? frame;
    if (!target) { setNote(t('Choose a frame first')); return; }
    const p = places.get(target.id)!;
    addPart(partId, { x: Math.max(0, Math.round(bx - p.x)), y: Math.max(0, Math.round(by - p.y)) }, target.id);
  };
  const alignSelected = (how: AlignHow): void => { const steps = frame ? alignSteps(frame, pickedLayers, how) : []; if (steps.length) send(steps); };
  const spaceSelected = (axis: 'x' | 'y', gap?: number): void => { const steps = frame ? spreadSteps(frame, pickedLayers, axis, gap) : []; if (steps.length) send(steps); };
  const groupSelected = (): void => {
    if (!frame || pickedLayers.length < 2) return;
    const made = send([{ op: 'group-layers', frame: frame.id, layers: pickedLayers, id: fresh('group'), name: t('Group of {n}', { n: pickedLayers.length }) }]);
    if (made[0]) choose(frame.id, [made[0]]);
  };
  const ungroupSelected = (): void => {
    if (!frame) return;
    const groups = outermost(frame, pickedLayers).filter((p) => p.layer.children?.length), made = groups.length ? send(groups.map((p) => ({ op: 'ungroup-layer', frame: frame.id, layer: p.id }))) : [];
    if (made.length) choose(frame.id, made);
  };
  /** One change for every chosen layer, as one step back. */
  const eachChosen = (change: (one: DesignLayer) => LayerChange | null): void => {
    if (!frame) return;
    const steps = chosen.flatMap((one): CanvasOp[] => { const next = change(one); return next ? [{ op: 'set-layer', frame: frame.id, layer: one.id, ...next }] : []; });
    if (steps.length) send(steps);
  };
  const orderSelected = (to: 'forward' | 'backward'): void => {
    if (!frame || pickedLayers.length === 0) return;
    const row = placed(frame).filter((p) => pickedLayers.includes(p.id)).map((p) => p.id), ids = row.length ? row : pickedLayers;
    send((to === 'forward' ? [...ids].reverse() : ids).map((id) => ({ op: 'order-layer', frame: frame.id, layer: id, to })));
  };
  /** Copies beside, or right on, their originals; the answer names them. */
  const copies = (from: DesignFrame, ids: readonly string[], away: number): readonly string[] => {
    const all = outermost(from, ids);
    return all.length ? send(all.map((p) => ({ op: 'copy-layer', frame: from.id, layer: p.id, id: fresh('layer'), at: { x: p.layer.at!.x + away, y: p.layer.at!.y + away } }))) : [];
  };
  const inClipboard = (event: ClipboardEvent, away: boolean): void => {
    if (!frame || pickedLayers.length === 0 || (event.target as HTMLElement).closest('input,textarea')) return;
    const all = outermost(frame, pickedLayers);
    event.preventDefault();
    event.clipboardData.setData(LAYERS, JSON.stringify({ board: board.id, frame: frame.id, layers: all.map((p) => (!door.docsStay && hasEmbed(p.layer) ? (l: DesignLayer) => carried(l, door.project ?? '') : asNew)({ ...p.layer, at: { ...p.layer.at!, x: p.box.x, y: p.box.y } })) }));
    event.clipboardData.setData('text/plain', all.map((p) => p.layer.text ?? p.layer.name).join('\n'));
    if (away) { send(all.map((p) => ({ op: 'remove-layer', frame: frame.id, layer: p.id }))); choose(frame.id, []); }
  };
  const paste = (event: ClipboardEvent): void => {
    if ((event.target as HTMLElement).closest('input,textarea')) return;
    const kept = event.clipboardData?.getData?.(LAYERS), pictures = [...(event.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/') || isBoardPicture(f));
    if (kept) {
      event.preventDefault();
      if (!frame) { setNote(t('Choose a frame first')); return; }
      const got = JSON.parse(kept) as { board?: string; frame: string; layers: NewLayer[] }, away = got.frame === frame.id ? BESIDE : 0;
      const made = send(got.layers.map((l) => ({ op: 'add-layer', frame: frame.id, layer: { ...atHome(got.board === board.id ? l : alone(l), door.project ?? ''), id: fresh('layer'), at: { ...l.at, x: (l.at?.x ?? 0) + away, y: (l.at?.y ?? 0) + away } } })));
      if (made.length) choose(frame.id, made);
    } else if (pictures.length) { event.preventDefault(); void bringImages(pictures); }
    else {
      const written = [...(event.clipboardData?.files ?? [])].filter((f) => documentKind(f)), text = event.clipboardData?.getData?.('text/plain') ?? '';
      if (written.length) { event.preventDefault(); void bringFiles(written); return; }
      const one = puts && text.trim() ? pastedDocument(text) : null;
      if (one) { event.preventDefault(); bringDocuments([{ ...one, name: one.name || t('Pasted text') }]); }
    }
  };
  const add = (what: 'frame' | 'text' | 'box'): void => {
    if (what === 'frame') { const made = send([{ op: 'add-frame', id: fresh('draft'), ...onPage, title: `${t('Draft')} ${frames.length + 1}`, ...(frame ? { width: frame.width, height: frame.height } : {}) }]); if (made[0]) setPicked({ frame: made[0] }); return; }
    if (!frame) { setNote(t('Choose a frame first')); return; }
    const made = send([{ op: 'add-layer', frame: frame.id, layer: what === 'text' ? { id: fresh('text'), text: t('Text'), style: { font: 'Pretendard SemiBold 32', color: '#111111' } } : { id: fresh('box'), name: t('Box'), kind: 'container', style: { fill: '#d9dee8', radius: 12 } } }]);
    if (made[0]) { choose(frame.id, [made[0]]); if (what === 'text') setWriting({ frame: frame.id, layer: made[0] }); }
  };
  const bring = async (file: File | undefined): Promise<void> => {
    if (!file || !frame) { if (!frame) setNote(t('Choose a frame first')); return; }
    try {
      const shape = svgToShape(await file.text());
      const made = send([{ op: 'add-layer', frame: frame.id, layer: { id: fresh('drawing'), name: file.name.replace(/\.svg$/iu, ''), shape } }]);
      if (made[0]) setPicked({ frame: frame.id, layer: made[0] });
    } catch (error) { setNote(why(error)); }
  };
  /** A logo comes onto the photo of the chosen frame, flat in its middle, and its four corners can be pulled at once. */
  const bringLogo = async (file: File | undefined): Promise<void> => {
    if (!file || bringing) return;
    if (!frame) { setNote(t('Bring in the photo first, then the logo.')); return; }
    const { kept, left } = await keepPictures([file], door.uploadAsset ?? (async (_name, dataUrl) => ({ dataUrl, width: 240, height: 180 })), () => setBringing({ n: 1, of: 1 })), p = kept[0];
    setBringing(null);
    if (!p) { setNote(left.map((one) => t(one.why)).join(' · ')); return; }
    const by = Math.min(frame.width / p.width, frame.height / p.height) / 2, w = Math.max(1, Math.round(p.width * by)), h = Math.max(1, Math.round(p.height * by)), x = Math.round((frame.width - w) / 2), y = Math.round((frame.height - h) / 2); // not-policy: half of the photo, a person then pulls the corners
    const made = send([{ op: 'add-layer', frame: frame.id, layer: { id: fresh('logo'), name: p.name || t('Logo'), kind: 'image', imageSrc: p.dataUrl, at: { x, y, w, h }, surface: {} } }]);
    if (made.length) choose(frame.id, made);
  };
  /** Into the frame they are let go over or the chosen one; beside all frames each becomes a screen of its own, and notes and new parts go on top. */
  const bringImages = async (files: readonly File[], spot?: { readonly frame?: DesignFrame; readonly x: number; readonly y: number }): Promise<void> => {
    if (files.length === 0 || bringing) return;
    const into = spot ? spot.frame : frame;
    const { kept, left } = await keepPictures(files, door.uploadAsset ?? (async (_name, dataUrl) => ({ dataUrl, width: 240, height: 180 })), (n) => setBringing({ n, of: files.length }));
    setBringing(null);
    const picture = (p: KeptPicture, at: Rect): NewLayer => ({ id: fresh('image'), name: p.name || t('Picture'), kind: 'image', imageSrc: p.dataUrl, at, style: { fit: 'cover' } });
    const at = into ? picturePlaces(into, kept, spot && { x: spot.x, y: spot.y }) : [];
    const ops = kept.map((p, i): CanvasOp => {
      if (into) return { op: 'add-layer', frame: into.id, layer: picture(p, at[i]!) };
      const size = asScreen(p), here = spot && kept.length === 1 && !frames.some((f) => { const o = places.get(f.id)!; return spot.x < o.x + o.w && spot.x + size.width > o.x && spot.y < o.y + o.h && spot.y + size.height > o.y; });
      return { op: 'add-frame', id: fresh('draft'), ...onPage, title: p.name || t('Picture'), ...size, ...(here ? { at: { x: Math.round(spot.x), y: Math.round(spot.y) } } : {}), layers: [picture(p, { x: 0, y: 0, w: size.width, h: size.height })] };
    });
    const made = inMessages(ops, (_op) => kept[ops.indexOf(_op)]!.dataUrl.length).flatMap((some) => send(some));
    if (made.length) { if (into) choose(into.id, made); else setPicked({ frame: made[0]! }); }
    if (left.length) setNote(left.map((one) => (files.length > 1 ? `${one.name}: ` : '') + t(one.why)).join(' · '));
  };
  /** Into the frame they are let go over or the chosen one; beside all frames each becomes a sheet of its own. */
  const bringDocuments = (all: readonly (BroughtDocument | { readonly kind: EmbedRef['kind']; readonly doc: string })[], spot?: { readonly frame?: DesignFrame; readonly x: number; readonly y: number }): void => {
    if (all.length === 0) return;
    const into = spot ? spot.frame : frame, names = all.map((one) => ('doc' in one ? embedName(one.doc) : one.name)), sizes = all.map((one) => embedSize(one.kind, into ?? undefined));
    const at = into ? picturePlaces(into, sizes, spot && { x: spot.x, y: spot.y }) : [];
    const part = (i: number, box: Rect): NewLayer => ({ id: fresh('document'), name: names[i]!, at: box, embed: all[i]! });
    const made = send(all.map((_one, i): CanvasOp => into ? { op: 'add-layer', frame: into.id, layer: part(i, at[i]!) }
      : { op: 'add-frame', id: fresh('draft'), ...onPage, title: names[i]!, ...sizes[i]!, layers: [part(i, { x: 0, y: 0, w: sizes[i]!.width, h: sizes[i]!.height })] }));
    if (made.length) { if (into) choose(into.id, made); else setPicked({ frame: made[0]! }); }
  };
  /** Pictures as pictures, written files as documents; what is neither is named. */
  const bringFiles = async (files: readonly File[], spot?: { readonly frame?: DesignFrame; readonly x: number; readonly y: number }): Promise<void> => {
    const written = files.filter((f) => documentKind(f)), others = files.filter((f) => !documentKind(f));
    if (others.length) await bringImages(others, spot);
    if (!written.length) return;
    if (!puts) { setNote(t('Documents are put on a board and written on the computer the board belongs to.')); return; }
    const { kept, left } = await readDocuments(written);
    const standing: ((typeof kept)[number] | { readonly kind: 'pdf'; readonly doc: string })[] = [], unsent: { readonly name: string; readonly why: string }[] = [...left];
    for (const one of kept) {
      if (!one.file) { standing.push(one); continue; }
      try { standing.push({ kind: 'pdf', doc: await bringPdf(docs, one.name, one.file) }); } catch { unsent.push({ name: one.file.name, why: 'The file could not be read. Try again.' }); }
    }
    bringDocuments(standing, spot);
    if (unsent.length) setNote(unsent.map((one) => `${one.name}: ${t(one.why)}`).join(' · '));
  };
  const newDocument = async (): Promise<void> => {
    setChoosing(null);
    bringDocuments([{ kind: 'markdown', name: t('New document'), text: `# ${t('New document')}\n` }]);
    await line.current;
    const id = selectedIds(pickedRef.current).at(-1), at = boardRef.current.frames.find((f) => f.id === pickedRef.current?.frame), made = at && (id ? wayTo(at.layers, id).at(-1) : at.layers[0]), ref = made && embedOf(made);
    if (ref?.seen) setOpenDoc(ref.path);
  };
  const dropImages = (event: DragEvent<HTMLDivElement>, files: readonly File[]): void => {
    event.preventDefault();
    const p = onBoard(event), hit = frames.find((f) => { const at = places.get(f.id)!; return p.x >= at.x && p.x <= at.x + at.w && p.y >= at.y && p.y <= at.y + at.h; }), at = hit && places.get(hit.id)!;
    void bringFiles(files, hit && at ? { frame: hit, x: p.x - at.x, y: p.y - at.y } : p);
  };
  const pickIcon = (name: string, shape: DesignShape): void => {
    if (!frame) { setNote(t('Choose a frame first')); return; }
    const made = send([{ op: 'add-layer', frame: frame.id, layer: { id: fresh('icon'), name, shape, at: { x: 24, y: 24, w: 32, h: 32 } } }]);
    if (made[0]) setPicked({ frame: frame.id, layer: made[0] });
    setIconOpen(false);
  };
  const remove = (): void => {
    if (!picked) return;
    const all = frame ? outermost(frame, pickedLayers).map((p) => p.id) : [], ids = all.length ? all : pickedLayers;
    send(ids.length ? ids.map((id) => ({ op: 'remove-layer', frame: picked.frame, layer: id })) : [{ op: 'remove-frame', frame: picked.frame }]);
    setPicked(ids.length ? { frame: picked.frame } : null);
  };
  const copy = (): void => {
    if (!picked || !frame) return;
    if (pickedLayers.length) { const made = copies(frame, pickedLayers, BESIDE); if (made.length) choose(frame.id, made); return; }
    const made = send([{ op: 'copy-frame', frame: picked.frame, id: fresh('draft') }]);
    if (made[0]) setPicked({ frame: made[0] });
  };
  /** Out of the group to the group itself, then to the frame, then to nothing. */
  const oneUp = (): void => {
    if (!picked?.layer || !frame) { setPicked(null); return; }
    const up = wayTo(frame.layers, picked.layer).at(-2);
    choose(frame.id, up ? [up.id] : []);
  };
  const oneIn = (): void => { if (!frame || !layer) return; const doc = docs && embedOf(layer); if (doc) setOpenDoc(doc.path); else if (layer.children?.length) choose(frame.id, layer.children.map((l) => l.id)); else if (writable(layer)) setWriting({ frame: frame.id, layer: layer.id }); };
  const keys = (event: KeyboardEvent): void => {
    const at = event.target as HTMLElement;
    if (at.closest('input,textarea,select')) return;
    const command = event.metaKey || event.ctrlKey, step = event.shiftKey ? 10 : 1, key = event.key.toLowerCase(), onButton = Boolean(at.closest('button,a')); // not-policy: ten at once with Shift, as in other drawing tools
    const by = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, [number, number]>)[event.key];
    const does = (act: () => void): void => { event.preventDefault(); act(); };
    if (command) {
      if (key === 'z') does(() => void (event.shiftKey ? redo() : undo()));
      else if (key === 'd') does(copy);
      else if (key === 'g') does(event.shiftKey ? ungroupSelected : groupSelected);
      else if (key === 'a' && frame) does(() => choose(frame.id, frame.layers.filter((l) => l.at && !l.hidden && !l.locked).map((l) => l.id)));
      else if (key === ']' || key === '[') does(() => orderSelected(key === ']' ? 'forward' : 'backward'));
    } else if (event.key === ' ') { if (!onButton) does(() => { space.current = true; }); }
    else if (event.key === 'Backspace' || event.key === 'Delete') does(remove);
    else if (event.key === 'Escape') oneUp();
    else if (event.key === 'Enter') { if (!onButton) does(oneIn); }
    else if (by && frame && pickedLayers.length) does(() => { const steps = moveSteps(frame, pickedLayers, by[0], by[1]); if (steps.length) send(steps); });
  };
  const askBoard = async (text: string, targetFrame?: string, targetLayer?: string, keepInput = false, /** What the person pressed, when the words to the AI are ours. */ shown = text): Promise<string | null> => {
    if (!text.trim() || busy) return null;
    setBusy(true);
    if (keepInput) setWish('');
    setTalk((all) => [...all, { who: 'me', text: shown }]);
    try {
      await line.current;
      const answer = await door.ask(text, targetFrame, targetLayer, onPage.page);
      boardRef.current = answer.board; setBoard(answer.board);
      const drawn = answer.board.frames.find((f) => f.id === answer.made[0]);
      if (drawn) { setOpenPage(pageOf(answer.board, drawn)); setPicked({ frame: drawn.id }); }
      setTalk((all) => [...all, { who: 'it', text: answer.say }]);
      return answer.say;
    } catch (error) {
      setTalk((all) => [...all, { who: 'it', text: t('It did not work: {why}', { why: t(why(error)) }) }]);
      if (keepInput) setWish(text);
      return null;
    } finally { setBusy(false); }
  };
  useEffect(() => { const asked = takeWish?.(first.id); if (asked) void askBoard(asked, undefined, undefined, true); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const say = async (): Promise<void> => { await askBoard(wish.trim(), picked?.frame, picked?.layer, true); };
  /** The AI arranges a stretched screen; the offer stays when it could not. */
  const layOut = async (f: DesignFrame): Promise<void> => { if (null !== await askBoard(`${layOutWish(f)} ${inTheirWords(t('Arrange it for this size'))}`, f.id, undefined, false, t('Arrange it for this size'))) setStretched(null); };
  const makeItReal = async (targetFrame: string): Promise<void> => { await askBoard(`${makeItRealWish(targetFrame)} ${inTheirWords(t('Make it real'))}`, targetFrame, undefined, false, t('Make it real')); };

  const notesOn = noting && (!phone || sheet === 'notes');
  const showNotes = (on: boolean, id?: string): void => { setNoting(on); setOpenNote(id); if (on) setChecking(false); openSheet(on ? 'notes' : null); };
  const goToNote = (id: string): void => { const one = notes.find((n) => n.id === id), at = one && placeOf(board.frames, one); setOpenNote(id); if (at) choose(at.frame.id, at.layer ? [at.layer.id] : []); };
  /** The note stays open when it could not be done, or when the drawing did not change by it. */
  const doNote = async (id: string): Promise<void> => {
    const one = notes.find((n) => n.id === id), at = one && placeOf(board.frames, one), before = JSON.stringify(boardRef.current.frames);
    if (!one || !at) return;
    setWork({ note: id, at: 'doing' });
    const said = await askBoard(one.text, at.frame.id, at.layer?.id), kept = boardRef.current;
    if (said === null || JSON.stringify(kept.frames) === before) { setWork({ note: id, at: 'left', says: said ?? undefined }); return; }
    const marked = kept.layerNotes?.find((n) => n.id === id)?.status !== 'open'; // the assistant may have finished it in the same step
    if (!marked) { send([{ op: 'set-note', note: id, done: true }]); await line.current; }
    setWork({ note: id, at: 'done', says: said, back: marked ? 1 : 2, revision: boardRef.current.revision });
  };
  /** Takes back what the assistant drew for a note, and the note is open again. */
  const undoNote = async (): Promise<void> => { const steps = work?.back ?? 0; setWork(undefined); for (let i = 0; i < steps; i += 1) await undo(); };

  const tool = (label: string, icon: ReactNode, act: () => void, off = false): ReactNode => (
    <button type="button" title={label} aria-label={label} disabled={off} onClick={act} className="rounded-md p-2 hover:bg-accent disabled:opacity-40">{icon}</button>
  );
  const laidNow = useLaidPictures();
  const colours = useMemo(() => ({ used: boardColours(board), onEverywhere: (from: string, to: string) => { send(recolour(boardRef.current, from, to)); } }), [board, send]);

  const originals = new Set(mainsOf(board.frames).map((m) => m.layer.id));
  const rows = (f: DesignFrame, layers: readonly DesignLayer[], depth: number): ReactNode => [...layers].reverse().map((l) => {
    const on = picked?.frame === f.id && pickedLayers.includes(l.id);
    return (
      <li key={l.id}>
        <div className={`group flex items-center rounded-md pr-1 ${on ? 'bg-accent font-medium' : 'hover:bg-accent/50'}`} style={{ paddingLeft: 8 + depth * 12 }}>
          {(l.main || originals.has(l.of ?? '')) && <PartMark layer={l} />}<button type="button" data-el="design.studio.layer" data-layer-id={l.id} aria-pressed={on} onClick={(event: MouseEvent) => selectLayer(f.id, l.id, event.shiftKey)} className={`min-w-0 flex-1 truncate py-1 text-left ${l.hidden ? 'opacity-50' : ''}`}>{l.name}</button>
          <button type="button" title={l.hidden ? t('Show layer') : t('Hide layer')} aria-label={l.hidden ? t('Show layer') : t('Hide layer')} onClick={() => send([{ op: 'set-layer', frame: f.id, layer: l.id, hidden: !l.hidden }])} className={`p-1 ${l.hidden ? '' : 'opacity-0 focus:opacity-100 group-hover:opacity-100'}`}>{l.hidden ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}</button>
          <button type="button" title={l.locked ? t('Unlock layer') : t('Lock layer')} aria-label={l.locked ? t('Unlock layer') : t('Lock layer')} onClick={() => send([{ op: 'set-layer', frame: f.id, layer: l.id, locked: !l.locked }])} className={`p-1 ${l.locked ? '' : 'opacity-0 focus:opacity-100 group-hover:opacity-100'}`}>{l.locked ? <Lock className="h-3.5 w-3.5" /> : <LockOpen className="h-3.5 w-3.5" />}</button>
        </div>
        {l.children?.length ? <ul>{rows(f, l.children, depth + 1)}</ul> : null}
      </li>
    );
  });

  const making = (
    <>
        <button type="button" data-el="design.studio.add-frame" title={t('Add a frame')} aria-label={t('Add a frame')} aria-expanded={screensOpen} onClick={() => { setScreensOpen((open) => !open); setIconOpen(false); }} className={`rounded-md p-2 hover:bg-accent ${screensOpen ? 'bg-accent' : ''}`}><FrameIcon className="h-4 w-4" /></button>
        {tool(t('Add text'), <Type className="h-4 w-4" />, () => add('text'))}
        {tool(t('Add a box'), <RectangleHorizontal className="h-4 w-4" />, () => add('box'))}
        <button type="button" data-el="design.studio.parts-toggle" title={t('Parts')} aria-label={t('Parts')} aria-pressed={showParts} onClick={() => setShowParts((v) => !v)} className={`rounded-md p-2 hover:bg-accent ${showParts ? 'bg-accent' : ''}`}><LayoutGrid className="h-4 w-4" /></button>
        {tool(t('Add a picture'), <ImagePlus className="h-4 w-4" />, () => imageFiles.current?.click())}
        {docs && !puts && standing && <button type="button" data-el="design.studio.open-document" onClick={() => setOpenDoc(standing)} className="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-2 text-sm font-medium hover:bg-accent max-sm:min-h-11"><FileText className="h-4 w-4" />{t('Open and write')}</button>}
        {puts && <button type="button" data-el="design.studio.document" title={t('Put a document on the board')} aria-label={t('Put a document on the board')} aria-expanded={choosing !== null} onClick={() => { setChoosing((was) => (was ? null : 'new')); setIconOpen(false); setScreensOpen(false); }} className={`rounded-md p-2 hover:bg-accent ${choosing ? 'bg-accent' : ''}`}><FileText className="h-4 w-4" /></button>}
        <button type="button" data-el="design.studio.place-logo" title={t('Put a logo on the photo')} aria-label={t('Put a logo on the photo')} onClick={() => logoFiles.current?.click()} className="rounded-md p-2 hover:bg-accent"><Stamp className="h-4 w-4" /></button>
        {tool(t('Add an icon'), <Smile className="h-4 w-4" />, () => { setIconOpen((open) => !open); setScreensOpen(false); })}
        {tool(t('Bring in an SVG drawing'), <Shapes className="h-4 w-4" />, () => files.current?.click())}
    </>
  );
  const saying = bringing ? <span role="status" data-el="design.studio.bringing" className="text-xs text-muted-foreground">{t('Bringing in picture {n} of {of}…', bringing)}</span>
    : note && <span role="status" className={`text-xs text-destructive ${phone ? '' : 'max-w-96 truncate'}`} title={note}>{note}</span>;
  const under = (one: Sheet): string => `order-2 ${sheet === one ? 'flex' : 'hidden'} border-t`;

  return (
    <div data-el="design.studio" className="relative flex h-full min-h-0 flex-col bg-background text-foreground" onKeyDown={keys} onKeyUp={(event) => { if (event.key === ' ') space.current = false; }}
      onCopy={(event) => inClipboard(event, false)} onCut={(event) => inClipboard(event, true)} onPaste={paste}>
      <header className={`flex items-center border-b border-border ${phone ? 'px-1 py-0.5' : 'flex-wrap gap-1 px-3 py-1.5'}`}>
        {onLeave === undefined ? <Link href={(leaveHref || withProject('/design')) as never} data-el="design.studio.leave" aria-label={t(leaveWords)} title={t(leaveWords)} className="mr-1 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-accent">←</Link>
          : onLeave && <button type="button" data-el="design.studio.leave" aria-label={t(leaveWords)} title={t(leaveWords)} onClick={onLeave} className="mr-1 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-accent">←</button>}
        <h1 data-el="design.studio.title" className={`text-sm font-semibold ${phone ? 'min-w-0 flex-1 truncate' : 'mr-3 max-w-64'}`}><OwnName name={board.title} label={t('Rename this document')} onKeep={(title) => send([{ op: 'set-board', title }])} /></h1>
        {!phone && making}
        <input ref={imageFiles} type="file" multiple accept={pictureChoice()} data-el="design.studio.picture-choice" className="hidden" onChange={(event) => { void bringImages([...(event.currentTarget.files ?? [])]); event.currentTarget.value = ''; }} />
        <input ref={logoFiles} type="file" accept={pictureChoice()} data-el="design.studio.logo-choice" className="hidden" onChange={(event) => { void bringLogo(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />
        {puts && <input ref={documentFiles} type="file" multiple accept={DOCUMENT_CHOICE} data-el="design.studio.document-choice" className="hidden" onChange={(event) => { void bringFiles([...(event.currentTarget.files ?? [])]); event.currentTarget.value = ''; }} />}
        <input ref={files} type="file" accept=".svg,image/svg+xml" className="hidden" onChange={(event) => { void bring(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />
        {!phone && <span className="mx-1 h-5 w-px bg-border" />}
        <button type="button" data-el="design.studio.undo" title={t('Undo')} aria-label={t('Undo')} onClick={() => void undo()} className="rounded-md p-2 hover:bg-accent"><Undo2 className="h-4 w-4" /></button>
        {door.redo && <button type="button" data-el="design.studio.redo" title={t('Redo')} aria-label={t('Redo')} onClick={() => void redo()} className="rounded-md p-2 hover:bg-accent"><Redo2 className="h-4 w-4" /></button>}
        {!phone && tool(t('Duplicate'), <Copy className="h-4 w-4" />, copy, !picked)}
        {!phone && tool(t('Delete'), <Trash2 className="h-4 w-4" />, remove, !picked)}
        <span className="ml-auto" />
        {!phone && saying}
        <button type="button" data-el="design.studio.check" title={t('Check this page')} aria-label={t('Check this page')} aria-pressed={checking} onClick={() => { setChecking(!checking); setNoting(false); openSheet(checking ? null : 'check'); }}
          className={`flex items-center gap-1 rounded-md p-2 hover:bg-accent ${checking ? 'bg-accent' : ''}`}><ScanSearch className="h-4 w-4" />{checking && <span className="text-xs tabular-nums">{wrong}</span>}</button>
        <button type="button" data-el="design.studio.notes-toggle" title={t('Notes')} aria-label={t('Notes')} aria-pressed={notesOn} onClick={() => showNotes(!notesOn)}
          className={`flex items-center gap-1 rounded-md p-2 hover:bg-accent ${notesOn ? 'bg-accent' : ''}`}><MapPin className="h-4 w-4" />{waitingNotes.length > 0 && <span className="text-xs tabular-nums">{waitingNotes.length}</span>}</button>
        {onLeave === undefined && tool(t('Send to a chat or a room…'), <Send className="h-4 w-4" />, () => { const one = frame ?? frames[0]; askWhereTo({ items: [{ kind: 'design', title: board.title, href: designStudioHref(board.id), ...(one ? { svg: frameSvg(board, one) } : {}) }] }); })}
        {onLeave === undefined && <PhoneLinkButton board={board.id} />}
        {!phone && <>{tool(t('Zoom out'), <Minus className="h-4 w-4" />, () => zoomAt(0.8))}
        <span className="w-12 text-center text-xs tabular-nums">{Math.round(view.zoom * 100)}%</span>
        {tool(t('Zoom in'), <Plus className="h-4 w-4" />, () => zoomAt(1.25))}</>}
        {tool(t('Show everything'), <Maximize2 className="h-4 w-4" />, () => fit())}
      </header>
      {screensOpen && <ScreenMenu like={frame} onClose={() => setScreensOpen(false)} onAdd={(screen) => { setScreensOpen(false); if (screen) addScreen(screen); else add('frame'); }} />}
      {iconOpen && <IconPanel onPick={pickIcon} onClose={() => setIconOpen(false)} />}
      {puts && choosing && <EmbedPanel docs={docs} onClose={() => setChoosing(null)} {...(choosing === 'new' ? { onFile: () => { setChoosing(null); documentFiles.current?.click(); }, onNew: () => void newDocument() } : {})}
        onPick={(doc, kind) => { setChoosing(null); if (choosing === 'new') bringDocuments([{ kind, doc }]); else send([{ op: 'set-embed', frame: choosing.frame, layer: choosing.layer, doc }]); }} />}
      {docs && viewers && openDoc && <EmbedSheet key={openDoc} docs={docs} viewers={viewers} path={openDoc} onClose={(unsaved) => { setOpenDoc(null); setNote(unsaved ? t('Not saved yet. Your text is here again when you open the document.') : ''); stage.current?.focus(); }} />}
      <div className={`relative flex min-h-0 flex-1 ${phone ? 'flex-col' : ''}`}>
        <nav aria-label={t('Layers')} data-el="design.studio.layers" className={`overflow-auto border-border p-2 text-sm ${phone ? `${under('layers')} h-2/5 flex-col` : 'w-60 shrink-0 border-r'}`}>
          <PagesPanel board={board} page={page} onOpen={(id) => { setOpenPage(id); setPicked(null); }} send={send} />
          {frames.map((f) => (
            <section key={f.id} className="mb-2">
              <button type="button" data-el="design.studio.frame-row" aria-pressed={picked?.frame === f.id && !picked.layer} onClick={() => { setPicked({ frame: f.id }); fit(f.id); }}
                className={`flex w-full items-center gap-1.5 truncate rounded-md px-2 py-1 text-left font-medium ${picked?.frame === f.id && !picked.layer ? 'bg-accent' : 'hover:bg-accent/50'}`}>
                <FrameIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /><span className="truncate">{f.title}</span>{f.picked && <Check className="ml-auto h-3.5 w-3.5 shrink-0 text-emerald-600" />}
              </button>
              <ul>{rows(f, f.layers, 1)}</ul>
            </section>
          ))}
        </nav>
        {showParts && <PartsPanel under={phone} lang={lang} own={<OwnParts board={board} onAdd={addOwn} />} onAddScreen={addScreen} onAddPart={(id) => addPart(id)} />}
        <div ref={stage} role="application" aria-label={t('Drawing board')} tabIndex={0} data-el="design.studio.stage" className="relative min-h-0 min-w-0 flex-1 touch-none select-none overflow-hidden bg-muted/60 outline-none"
          onDoubleClick={twice} onPointerLeave={() => setOver(null)}
          onPointerDown={(event) => { if (hand(event)) begin('pan', event); else if (event.pointerType === 'touch') begin('pan', event, { tap: () => setPicked(null) }); else if (event.button === 0) begin('around', event, { tap: () => { if (!event.shiftKey) setPicked(null); } }); }} onPointerDownCapture={down} onPointerUpCapture={lift} onPointerCancelCapture={lift} onPointerMove={move} onPointerUp={end} onPointerCancel={end}
          onDragOver={(event) => { if (event.dataTransfer?.types.includes('application/x-elanous-part') || event.dataTransfer?.types.includes('Files')) event.preventDefault(); }}
          onDrop={(event) => { const dropped = [...(event.dataTransfer?.files ?? [])]; if (dropped.length) dropImages(event, dropped); else dropPart(event); }}>
          {frames.length === 0 && <p className="absolute inset-0 grid place-items-center p-8 text-center text-muted-foreground">{t('An empty board. Say what you want on the right, or add a frame.')}</p>}
          <div style={{ position: 'absolute', transformOrigin: '0 0', transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}>
            {frames.map((f) => {
              const place = places.get(f.id)!, mine = picked?.frame === f.id;
              const at = mine && live?.kind === 'frame' ? live : place;
              const moved = mine && live?.kind === 'steps' ? withPlaces(f, live.steps) : f, writes = writing?.frame === f.id ? placed(f).find((p) => p.id === writing.layer) : undefined;
              const both = mine && live?.kind === 'steps' && live.copy ? { ...f, layers: [...f.layers, ...outermost(moved, pickedLayers).map((p) => ({ ...p.layer, at: { ...p.layer.at!, x: p.box.x, y: p.box.y } }))] } : moved; // ⌥: the original stays in sight
              const shown = writes ? { ...moved, layers: silent(moved.layers, writes.id) } : both, boxes = mine ? placed(moved).filter((p) => pickedLayers.includes(p.id)) : [];
              const hover = over?.frame === f.id && !live && !writes ? placed(f).find((p) => p.id === over.layer && !(mine && pickedLayers.includes(p.id))) : undefined;
              const hold = !mine || writes ? null : live?.kind === 'steps' ? live.box : whole, thin = (boxes.length > 1 ? 1 : 2) / view.zoom;
              return (
                <section key={f.id} data-el="design.studio.frame" data-frame-id={f.id} aria-label={f.title} style={{ position: 'absolute', left: at.x, top: at.y, width: f.width, height: f.height }}>
                  <button type="button" onPointerDown={(event) => { if (hand(event)) return; setPicked({ frame: f.id }); begin('frame', event, { at: { x: place.x, y: place.y, w: f.width, h: f.height } }); }}
                    style={{ position: 'absolute', bottom: '100%', left: 0, transformOrigin: '0 100%', transform: `scale(${1 / view.zoom})`, maxWidth: Math.max(24, f.width * view.zoom) }}
                    title={f.title} className={`cursor-grab overflow-hidden text-ellipsis whitespace-nowrap pb-1.5 text-left text-xs ${mine ? 'font-semibold text-sky-600' : 'text-muted-foreground'}`}>{f.picked ? '✓ ' : ''}{f.title}{f.note ? ` · ${f.note}` : ''}</button>
                  <div style={{ width: f.width, height: f.height, overflow: 'hidden', boxShadow: mine ? `0 0 0 ${2 / view.zoom}px #0ea5e9` : `0 0 0 ${1 / view.zoom}px rgba(0,0,0,.12)` }} 
                    onPointerMove={(event) => { if (!drag.current && event.pointerType !== 'touch') lookAt(f, event); }}
                    onPointerDown={(event) => { if (event.button === 0 && !hand(event)) begin(event.pointerType === 'touch' ? 'pan' : 'around', event, { tap: () => { if (!event.shiftKey) setPicked({ frame: f.id }); } }); }}>
                    {isFreeFrame(f) ? toElement(drawFrame(board, laidNow(shown), f.id), f.id, (id, event) => press(id, f.id, event), docs && ((parts) => (id: string) => { const one = parts.get(id); return one && <EmbedOnBoard key={`document-${id}`} docs={docs} embed={one.ref} id={id} w={one.layer.at!.w} h={one.layer.at!.h} live={liveDocs} />; })(embedsIn(shown.layers))) : <FramePreview board={board} frame={f} selectedId={mine ? picked.layer ?? null : null} onSelect={(id) => choose(f.id, [id])} maxWidth={f.width} />}
                  </div>
                  {mine && guides.map((g, gi) => (
                    <div key={`${g.axis}-${gi}`} data-el="design.studio.snap-line" style={g.axis === 'x'
                      ? { position: 'absolute', left: g.at, top: 0, width: Math.max(1, 1 / view.zoom), height: f.height, background: '#2563eb', pointerEvents: 'none' }
                      : { position: 'absolute', left: 0, top: g.at, width: f.width, height: Math.max(1, 1 / view.zoom), background: '#2563eb', pointerEvents: 'none' }} />
                  ))}
                  {[...new Set(checks.find((c) => c.frame === f.id)?.faults.map((x) => x.layer))].map((id) => {
                    const box = placed(moved).find((p) => p.id === id)?.box;
                    return box && <div key={`fault-${id}`} data-el="design.studio.fault" data-layer-id={id} style={{ position: 'absolute', left: box.x, top: box.y, width: box.w, height: box.h, outline: `${1.5 / view.zoom}px dashed #d97706`, pointerEvents: 'none' }} />;
                  })}
                  {hover && <div data-el="design.studio.over" data-layer-id={hover.id} style={{ ...lying(hover.box, hover.layer.at?.rotate), outline: `${1.5 / view.zoom}px solid #7dd3fc` }} />}
                  {boxes.map(({ id, box, layer: one }) => <div key={id} data-el="design.studio.selection" data-layer-id={id} style={{ ...lying(box, one.at?.rotate), outline: laidOf(one) ? 'none' : `${thin}px solid ${one.main || one.of !== undefined ? PART_INK : '#0ea5e9'}` }} />)}
                  {boxes.map(({ id }) => { const on = cornersOf(moved, id); return on && <CornerHandles key={`on-${id}`} corners={on as Corners} zoom={view.zoom} finger={phone} pulled={boxes.length === 1 && !writes ? (n, event) => begin('corner', event, { corner: { layer: id, n, of: on as Corners } }) : undefined} />; })}
                  {hold && !(boxes.length === 1 && laidOf(boxes[0]!.layer)) && <Handles box={hold} zoom={view.zoom} turned={boxes.length === 1 ? boxes[0]!.layer.at?.rotate : undefined} several={boxes.length > 1} label={t('Drag to resize')} onHold={(edge, event) => begin('size', event, { at: hold, edge })} />}
                  {!live && waitingNotes.map((note, i) => {
                    if (note.frameId !== f.id) return null;
                    const box = note.layerId === f.id ? { x: 0, y: 0, w: f.width } : placed(moved).find((p) => p.id === note.layerId)?.box, before = waitingNotes.slice(0, i).filter((n) => n.frameId === f.id && n.layerId === note.layerId).length;
                    return box && <NotePin key={note.id} n={i + 1} x={box.x + box.w - (before * PIN) / view.zoom} y={box.y} zoom={view.zoom} on={note.id === openNote} text={note.text} onOpen={() => { showNotes(true, note.id); goToNote(note.id); }} />;
                  })}
                  {writes && <WordsInPlace board={board} place={writes} zoom={view.zoom} onDone={(text) => { setWriting(null); stage.current?.focus(); if (text !== null && text !== (writes.layer.text ?? '')) send([{ op: 'set-layer', frame: f.id, layer: writes.id, text }]); }} />}
                </section>
              );
            })}
            {live?.kind === 'around' && <div data-el="design.studio.around" style={{ ...lying(live.box), background: 'rgba(14,165,233,.12)', outline: `${1 / view.zoom}px solid #0ea5e9` }} />}
          </div>
        </div>
        <aside className={`flex-col border-border text-sm ${phone ? `order-2 border-t ${sheet === null || sheet === 'layers' ? 'hidden' : 'flex'} ${sheet === 'say' ? 'max-h-1/2' : 'h-2/5'}` : 'flex w-80 shrink-0 border-l'}`}>
          {checking && (!phone || sheet === 'check') && <DrawingCheckPanel checks={checks} frames={frames} chosen={picked?.layer} onClose={() => { setChecking(false); if (phone) openSheet(null); }} onRepair={(faults) => { const steps = repairs(boardRef.current, faults); if (steps.length) send(steps); else setNote(t('There is no room for this repair without a new fault. Change it by hand.')); }}
            onGo={(f, id) => { setPicked({ frame: f, layer: id, layers: [id] }); fit(f); }} />}
          {notesOn && <NotesPanel frames={board.frames} notes={notes} target={layer?.name ?? frame?.title} open={openNote} busy={busy} onClose={() => showNotes(false)}
            onAdd={(text) => { if (!frame) return; const id = fresh('note'); send([{ op: 'add-note', id, frame: frame.id, ...(layer ? { layer: layer.id } : {}), text }]); setOpenNote(id); }} onGo={(one) => goToNote(one.id)}
            onDone={(one, done) => send([{ op: 'set-note', note: one.id, done }])} onRemove={(one) => send([{ op: 'remove-note', note: one.id }])} onAsk={(one) => void doNote(one.id)}
            work={work} onUndo={work?.at === 'done' && work.revision === board.revision ? () => void undoNote() : undefined} />}
          <div data-el="design.studio.props" className={`min-h-0 flex-1 space-y-3 overflow-auto p-3 ${phone ? (sheet !== 'values' ? 'hidden' : '') : noting ? 'hidden' : ''}`}><OnBoard.Provider value={colours}>
            {layer && frame && chosen.length === 1 && <PartLink board={board} frame={frame} layer={layer} onSend={(ops) => send(ops)} onGo={(f, id) => { setOpenPage(pageOf(board, frames.find((one) => one.id === f) ?? board.frames.find((one) => one.id === f)!)); choose(f, [id]); refit.current = f; }} />}
            {docs && layer && frame && chosen.length === 1 && embedOf(layer) && <EmbedFields key={layer.id} docs={docs} embed={embedOf(layer)!} onOpen={() => setOpenDoc(embedOf(layer)!.path)} {...(puts ? { onOther: () => setChoosing({ frame: frame.id, layer: layer.id }), onHere: () => send([{ op: 'set-embed', frame: frame.id, layer: layer.id, doc: embedOf(layer)!.path }]) } : {})} />}
            {layer && frame ? <LayerFields key={`${frame.id}:${pickedLayers.join(' ')}`} frame={frame} layers={chosen} onEach={eachChosen} onAlign={alignSelected} onSpread={spaceSelected} onOrder={orderSelected}
              onMain={() => send([{ op: 'make-main', frame: frame.id, layer: layer.id }])} onGroup={groupSelected} onUngroup={ungroupSelected} onRecolour={(from, to) => { const steps = recolour(boardRef.current, from, to, pickedLayers); if (steps.length) send(steps); }}
              surface={chosen.length === 1 && layer.kind === 'image' && layer.imageSrc && !embedOf(layer) ? <LaidFields frame={frame.id} layer={layer} send={send} /> : undefined} />
              : frame ? <FrameFields key={frame.id} frame={frame} busy={busy} onSet={(set) => send([{ op: 'set-frame', frame: frame.id, ...set }])} onPick={() => send([{ op: 'pick-frame', frame: frame.id }])}
                onMakeReal={() => void makeItReal(frame.id)}
                device={<DeviceChoice frame={frame} busy={busy} {...(stretched === frame.id ? { onLayOut: () => void layOut(frame) } : {})} onFit={(to) => { setStretched(to.body !== 'phone' && to.width > frame.width && frame.layers.length > 0 ? frame.id : null); const was = deviceOf(frame), named = was && isScreenName(frame.title, t(was.label)); send([...asideSteps(framePlaces(board).filter((p) => frames.some((f) => f.id === p.id)), frame.id, to), ...fitSteps(frame, to), ...(named ? [{ op: 'set-frame' as const, frame: frame.id, title: screenName(t(to.label), board.frames.filter((f) => f.id !== frame.id).map((f) => f.title)) }] : [])]); refit.current = frame.id; }} />} />
                : <p className="text-muted-foreground">{t('Choose a draft or a layer to change it.')}</p>}</OnBoard.Provider>
            {!layer && <PictureBox board={board} frame={frame} frames={frames} onNote={setNote}>{frame && <button type="button" data-el="design.studio.picture-files" onClick={() => { void line.current.then(() => door.picture(frame!.id)).then((made) => setTalk((all) => [...all, { who: 'it', text: t('Saved: {files}', { files: made.join(' · ') }) }]), (error: unknown) => setNote(why(error))); }} className="w-full rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent">{t('Save PNG, SVG and HTML in the project')}</button>}</PictureBox>}
            {frame && !layer && (board.pages?.length ?? 0) > 1 && <label className="block text-xs text-muted-foreground">{t('Page')}
              <select data-el="design.studio.frame-page" value={page} onChange={(event) => { const to = event.target.value; send([{ op: 'move-frame-to-page', frame: frame.id, page: to }]); setOpenPage(to); }} className="mt-0.5 w-full rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground">
                {pagesOf(board, t('Page {n}', { n: 1 })).map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select></label>}
          </div>
          <div data-el="design.studio.talk" className={`flex-col border-t border-border p-3 ${phone ? (sheet === 'say' ? 'flex min-h-0' : 'hidden') : 'flex max-h-[45%]'}`}>
            <div className="min-h-0 space-y-2 overflow-auto" aria-live="polite">
              {talk.map((one, i) => <p key={i} className={one.who === 'me' ? 'ml-6 rounded-lg bg-accent px-3 py-2' : 'mr-4 whitespace-pre-wrap py-1'}>{one.text}</p>)}
              {busy && <p className="py-1 text-muted-foreground">{t('Drawing…')}</p>}
            </div>
            <form className="mt-2 flex items-end gap-2" onSubmit={(event) => { event.preventDefault(); void say(); }}>
              <textarea data-el="design.studio.wish" aria-label={t('Say what to draw or change')} rows={2} value={wish} onChange={(event) => setWish(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void say(); } }}
                placeholder={t('Say what to draw or change')} className="min-w-0 flex-1 resize-none rounded-lg border border-border bg-background p-2" />
              <button type="submit" disabled={busy || !wish.trim()} className="rounded-lg bg-primary px-3 py-2 text-primary-foreground disabled:opacity-40">{t('Draw')}</button>
            </form>
          </div>
        </aside>
      </div>
      {phone && (note || bringing) && <div className="border-t border-border px-3 py-1">{saying}</div>}
      {phone && <PhoneBar sheet={sheet} onSheet={openSheet} making={making} onCopy={picked ? copy : undefined} onRemove={picked ? remove : undefined} />}
    </div>
  );
}

/** The documents among these layers, by the name of their layer. */
function embedsIn(layers: readonly DesignLayer[], into = new Map<string, { readonly layer: DesignLayer; readonly ref: EmbedRef }>()): ReadonlyMap<string, { readonly layer: DesignLayer; readonly ref: EmbedRef }> {
  for (const l of layers) { const ref = l.at && embedOf(l); if (ref) into.set(l.id, { layer: l, ref }); if (l.children) embedsIn(l.children, into); }
  return into;
}
const writable = (l: DesignLayer): boolean => (l.kind === 'text' || l.kind === 'button' || l.kind === 'input') && !l.children?.length && !l.locked && l.at !== undefined;
/** The same layers, one of them without its words: they are being written on top. */
const silent = (layers: readonly DesignLayer[], id: string): readonly DesignLayer[] => layers.map((l) => (l.id === id ? { ...l, text: '' } : l.children ? { ...l, children: silent(l.children, id) } : l));
const lying = (box: Rect, rotate?: number): CSSProperties => ({ position: 'absolute', left: box.x, top: box.y, width: box.w, height: box.h, ...(rotate ? { transform: `rotate(${rotate}deg)` } : {}), pointerEvents: 'none' });

const EDGES: ReadonlyArray<readonly [Edge, Edge, string]> = [[0, -1, 'ns-resize'], [1, 0, 'ew-resize'], [0, 1, 'ns-resize'], [-1, 0, 'ew-resize'], [-1, -1, 'nwse-resize'], [1, -1, 'nesw-resize'], [-1, 1, 'nesw-resize'], [1, 1, 'nwse-resize']];
const SIDES_FROM = 40; // not-policy: smaller things keep their corners free of the side handles
/** What is chosen can be pulled at its corners and sides, and says its size. Something turned is pulled at its last corner only. */
function Handles({ box, zoom, turned, several, label, onHold }: { readonly box: Rect; readonly zoom: number; readonly turned?: number; readonly several: boolean; readonly label: string; readonly onHold: (edge: readonly [Edge, Edge], event: ReactPointerEvent) => void }) {
  const dot = 9 / zoom, reach = 14 / zoom, half = reach / 2; // not-policy: sizes on the screen, whatever the zoom
  const place = ([ex, ey]: readonly [Edge, Edge]): CSSProperties => ({
    ...(ex ? { width: ey ? reach : half, left: (ex < 0 ? 0 : box.w) - (ey ? half : half / 2) } : { left: half, right: half }),
    ...(ey ? { height: ex ? reach : half, top: (ey < 0 ? 0 : box.h) - (ex ? half : half / 2) } : { top: half, bottom: half }),
  });
  const shown = EDGES.filter(([ex, ey]) => (turned ? ex === 1 && ey === 1 : ex && ey ? true : (ex ? box.h : box.w) * zoom > SIDES_FROM));
  return (
    <div data-el="design.studio.hold" style={{ ...lying(box, turned), ...(several ? { outline: `${2 / zoom}px solid #0ea5e9` } : {}) }}>
      {shown.map(([ex, ey, cursor]) => (
        <span key={`${ex}${ey}`} data-el="design.studio.handle" data-edge={`${ex},${ey}`} aria-label={label} role="img" onPointerDown={(event) => onHold([ex, ey], event)} style={{ position: 'absolute', cursor, pointerEvents: 'auto', display: 'grid', placeItems: 'center', ...place([ex, ey]) }}>
          {ex !== 0 && ey !== 0 && <i style={{ width: dot, height: dot, background: '#fff', border: `${1.5 / zoom}px solid #0ea5e9`, borderRadius: 2 / zoom }} />}</span>))}
      <span data-el="design.studio.hold-size" className="rounded bg-sky-600 px-1.5 text-[11px] tabular-nums text-white" style={{ position: 'absolute', left: '50%', top: '100%', whiteSpace: 'nowrap', transformOrigin: '50% 0', transform: `translate(-50%, ${8 / zoom}px) scale(${1 / zoom})` }}>{Math.round(box.w)} × {Math.round(box.h)}</span>
    </div>
  );
}

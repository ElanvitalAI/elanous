'use client';

// ED2 canvas editor v0 (ELANOUS-DESIGN.md §3 ED2 · Figma xq2 24:65) — layers · frame preview · property panel.
//
// Pure props: the page owns loading and the save call (`onSave`), so a test can drive real edits without a daemon.
// Every edit goes through apps/desktop/src/design/layer-style-edit.ts — the same function the design store's
// `edit-layer-style` mutation and the SimKit scene use. No external editing engine.
//
// ⛔ Fill takes a theme token first (`tokenRefs.fill`); a raw HEX is written only when «HEX 덮어쓰기» is ticked.
// ⛔ A refused value shows one line and changes nothing (no preview change, no save).
// Saves run one at a time and only the newest board is sent next — a late answer never undoes a newer edit.
// Out of scope here: the «디자인 엘란» chat box under the panel (follow-up).

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { useUnsavedEdit } from '@/lib/unsaved-edit';
import { buildDesignSourceMap, DESIGN_DEVICES, DESIGN_DEVICE_SPECS, DESIGN_IMAGE_MAX_BYTES, isDesignImageSrc, switchDesignDevice, type DesignBoard, type DesignDevice, type DesignFrame, type DesignLayer } from '../../../../../src/design/design-model';
import {
  applyLayerStyleEdit,
  createLatestWinsSaver,
  findDesignLayer,
  layerLayout,
  framePaint,
  layerPaint,
  layerStyleFieldText,
  parseLayerStyleInput,
  resolveLayerVisual,
  type LatestWinsSaver,
  type LayerStyleProp,
} from '../../../../../src/design/layer-style-edit';
import {
  DESIGN_SPLIT_MODES,
  SPLIT_MODE_SHOWS,
  browserElementToLayer,
  layerToBrowserElement,
  loadSplitMode,
  splitModeKey,
  saveSplitMode,
  type BrowserElementRef,
  type DesignBrowserBridge,
  type DesignSplitMode,
  type SplitModeStorage,
} from '../../../../../src/design/browser-split';

import { X } from 'lucide-react';
import { browserShelf, useKeptDrawing, type DrawingShelf } from '../../lib/design/kept-drawing';
import { placeOf } from '../../../../../src/design/drawing-notes';
import { changeLayerNote, exportDesignFrame, requestDesignEdit, rereadDesignLayer, undoDesignBoard, type DesignApplyClient, type DesignNoteRequest } from '../../lib/design/design-boards-client';

import { applyProposedEdits, parseProposal, type ProposedEdit } from '../../../../../src/design/propose-edit';
import { screenWords, useKorean, useWords } from '../../lib/screen-words';
import { DesignApplyCard } from './DesignApplyCard';
import { DesignPictureBrush } from './DesignPictureBrush';
import { RemovedTargetNotes } from './RemovedTargetNotes';
import {
  designBrowserTarget, designBrowserTargets, designLayerForBrowserPick, readDesignBrowserLayout,
} from '../../../../desktop/src/design/live-preview';

type WithoutRevision<T> = T extends unknown ? Omit<T, 'revision'> : never;
type DesignNoteRequestWithoutRevision = WithoutRevision<DesignNoteRequest>;

export interface DesignCanvasEditorProps {
  board: DesignBoard;
  frameId: string;
  applyClient?: DesignApplyClient;
  /** Persist the board. Resolve with the stored board (or nothing). Rejections show «저장 실패». */
  onSave: (board: DesignBoard) => Promise<DesignBoard | void> | DesignBoard | void;
  /** Clock for `updatedAt` on edits (tests pin it). */
  now?: () => string;
  /** ED5: where the view (canvas only · side by side · browser only) is remembered. Default: the page's localStorage. */
  storage?: SplitModeStorage | null;
  /** Where a drawing that is not saved yet is kept. Default: the store of this browser. */
  shelf?: DrawingShelf | null;
  /** ED5: the Elanous browser beside the canvas. Absent = the browser views say it is not connected. */
  browser?: DesignBrowserBridge;
}

export type { DesignBrowserBridge };

const MODE_LABEL: Record<DesignSplitMode, string> = { canvas: 'Canvas only', split: 'Side by side', browser: 'Browser only' };

function pageStorage(): SplitModeStorage | null {
  try { return typeof window !== 'undefined' ? (window.localStorage ?? null) : null; } catch { return null; }
}

type SaveState = 'clean' | 'dirty' | 'saving' | 'saved' | 'error';

const FIELDS: ReadonlyArray<{ prop: LayerStyleProp; label: string; placeholder: string }> = [
  { prop: 'text', label: 'Text content', placeholder: 'Visible text' },
  { prop: 'fill', label: 'Fill', placeholder: 'e.g. --accent' },
  { prop: 'color', label: 'Text color', placeholder: 'e.g. #2563EB' },
  { prop: 'radius', label: 'Corners', placeholder: 'e.g. 8' },
  { prop: 'padding', label: 'Padding', placeholder: 'e.g. 16 · 24' },
  { prop: 'font', label: 'Font', placeholder: 'e.g. Pretendard SemiBold 14' },
  { prop: 'variant', label: 'Variant', placeholder: 'e.g. primary' },
];

const editNames: Readonly<Record<string, readonly [en: string, ko: string]>> = {
  color: ['text colour', 'text colour'], fill: ['background', 'background'], radius: ['corners', 'corners'], font: ['font', 'font'], variant: ['variant', 'variant'],
};

/** The colour on the canvas now, when it comes from the theme and not from the layer itself. */
function shownNow(board: DesignBoard, frameId: string, edit: ProposedEdit): string | null {
  const layers = board.frames.find(f => f.id === frameId)?.layers;
  const layer = layers && findDesignLayer(layers, edit.layerId);
  return layer && (edit.property === 'color' || edit.property === 'fill') ? layerPaint(board, layer)[edit.property] ?? null : null;
}

/** What the person reads when a change in words did not work: never the checker's own text. */
export function editTroubleWords(why: string, korean: boolean): string {
  if (why === 'Describe a change') return screenWords("Say what to change, for example: make the title blue.", korean);
  if (why === 'Could not get a proposal') return screenWords("The AI could not be reached. Try again in a moment, or check the AI connection in Settings.", korean);
  if (why.startsWith('The board changed')) return screenWords("The board has changed since. Preview the change again.", korean);
  if (why === 'Nothing to undo') return screenWords("There is nothing to undo.", korean);
  if (why === 'Could not undo') return screenWords("The change could not be undone. Try again in a moment.", korean);
  if (why.startsWith('Resolve the current edit')) return screenWords("Fix the value below first.", korean);
  return screenWords("That change could not be made. Say it again with what to change: background, text colour, corners or font.", korean);
}

const SAVE_LABEL: Record<SaveState, string> = {
  clean: 'Saved',
  dirty: 'Not saved',
  saving: 'Saving…',
  saved: 'Saved',
  error: 'Save failed',
};

function firstLayerId(layers: readonly DesignLayer[]): string | null {
  for (const l of layers) {
    if (l.kind !== 'container') return l.id;
    const inner = l.children?.length ? firstLayerId(l.children) : null;
    if (inner) return inner;
  }
  return layers[0]?.id ?? null;
}

export function DesignCanvasEditor({ board: initialBoard, frameId, onSave, now, applyClient, storage, browser, shelf }: DesignCanvasEditorProps) {
  const [board, setBoard] = useState<DesignBoard>(initialBoard);
  const modeStorage = storage === undefined ? pageStorage() : storage;
  const { id: boardId, projectId } = initialBoard;
  const readMode = useCallback(() => {
    try {
      if (modeStorage && modeStorage.getItem(splitModeKey(boardId)) === null) {
        return readDesignBrowserLayout(modeStorage, projectId);
      }
    } catch { /* Storage may be disabled. */ }
    return loadSplitMode(modeStorage, boardId);
  }, [boardId, projectId, modeStorage]);
  const [mode, setModeState] = useState<DesignSplitMode>(readMode);
  // The remembered view follows the board: another board opens in ITS last view.
  useEffect(() => { setModeState(readMode()); }, [readMode]);
  const setMode = (next: DesignSplitMode) => { setModeState(next); saveSplitMode(modeStorage, boardId, next); };
  // One line about the canvas ↔ browser link (why a selection could not follow), cleared by the next selection that links.
  const [linkNote, setLinkNote] = useState<string | null>(null);
  // Is the desktop main on the other end of the browser bridge? (A bridge without the notion — a fake — is always connected.)
  const [connected, setConnected] = useState<boolean>(() => browser?.connected ?? true);
  useEffect(() => {
    setConnected(browser?.connected ?? true);
    return browser?.onConnected?.(setConnected);
  }, [browser]);
  // The native browser fills this column while a browser view is on (the bridge reports its rect to the desktop).
  const [browserSlot, setBrowserSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!browser?.mount || !browserSlot) return;
    browser.mount(browserSlot);
    return () => browser.mount?.(null);
  }, [browser, browserSlot]);
  const frame: DesignFrame | undefined = board.frames.find((f) => f.id === frameId);
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const f = initialBoard.frames.find((x) => x.id === frameId);
    return f ? firstLayerId(f.layers) : null;
  });
  // One refused field at a time; only that field fixing or replacing its value clears it (another field's blur does not).
  const [refusal, setRefusal] = useState<{ readonly prop: LayerStyleProp; readonly reason: string; readonly code: string } | null>(null);
  const clearRefusalFor = (prop: LayerStyleProp) => setRefusal((r) => (r && r.prop !== prop ? r : null));
  // null = follow the selected layer (HEX mode when its fill is a stored HEX override); true/false = the person ticked it.
  const [hexChoice, setHexChoice] = useState<boolean | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('clean');
  const [imageError, setImageError] = useState('');
  const imageRead = useRef(0);
  useUnsavedEdit(saveState !== 'clean' && saveState !== 'saved');
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState('');
  const [rereading, setRereading] = useState(false);
  const [rereadNote, setRereadNote] = useState('');
  const [editedPropsByLayer, setEditedPropsByLayer] = useState<Record<string, readonly LayerStyleProp[]>>({});
  const chatInput = useRef<HTMLInputElement | null>(null);
  const [chatBusy, setChatBusy] = useState(false);
  const [chatNote, setChatNote] = useState('');
  const [noteResult, setNoteResult] = useState<readonly string[]>([]);
  const momentInput = useRef<HTMLInputElement | null>(null);
  const korean = useKorean();
  const t = useWords();
  const [proposal, setProposal] = useState<{ frameId: string; edits: ProposedEdit[]; line: string } | null>(null);
  const inputs = useRef<Partial<Record<LayerStyleProp, HTMLInputElement | null>>>({});
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  const saverRef = useRef<LatestWinsSaver<DesignBoard> | null>(null);
  if (!saverRef.current) {
    saverRef.current = createLatestWinsSaver<DesignBoard>(async (b) => {
      const saved = await onSaveRef.current(b);
      const revision = (saved as (DesignBoard & { revision?: string }) | void)?.revision;
      if (revision !== undefined) setBoard((current) => current.id === b.id && (current as DesignBoard & { revision?: string }).revision === (b as DesignBoard & { revision?: string }).revision ? { ...current, revision } : current);
      return saved;
    }, {
      rebasePending: (pending, saved) => {
        const revision = (saved as DesignBoard & { revision?: string }).revision;
        return revision === undefined ? pending : { ...pending, revision };
      },
      onAccepted: (saved) => { setBoard(saved); setSaveState('saved'); },
      onSuperseded: (saved) => {
        const revision = (saved as DesignBoard & { revision?: string }).revision;
        if (revision !== undefined) setBoard((current) => ({ ...current, revision }));
      },
      onError: () => setSaveState('error'),
    });
  }

  useEffect(() => {
    imageRead.current++;
    setBoard(initialBoard); setSaveState('clean'); setRefusal(null); setImageError(''); setEditedPropsByLayer({});
    return () => { imageRead.current++; };
  }, [initialBoard]);

  const [ownShelf] = useState(() => (shelf === undefined ? browserShelf() : shelf));
  const kept = useKeptDrawing({
    saved: initialBoard, board, unsaved: saveState === 'dirty' || saveState === 'saving' || saveState === 'error', stored: saveState === 'saved', shelf: ownShelf,
    show: (next, edited) => { saverRef.current!.noteEdit(); boardRef.current = next; setBoard(next); setRefusal(null); setProposal(null); setSaveState(edited ? 'dirty' : 'clean'); },
  });

  // Another frame (or a selection that no longer exists in it) → select that frame's first layer.
  const selectedInFrame = frame && selectedId ? findDesignLayer(frame.layers, selectedId) : null;
  useEffect(() => {
    if (frame && !selectedInFrame) { setSelectedId(firstLayerId(frame.layers)); setRefusal(null); setHexChoice(null); }
  }, [frame, selectedInFrame]);

  const layer = selectedInFrame;
  const dataEl = layer?.dataEl;
  const mapping = dataEl && applyClient ? buildDesignSourceMap(board)[dataEl] : undefined;
  const canApply = mapping?.source && mapping.frameId === frameId && mapping.layerId === layer?.id;
  const browserSelectors = useMemo(() => frame && [...new Set(designBrowserTargets(frame.layers).map(({ target }) => target.selector))], [frame]);

  const selectLayer = (id: string) => {
    imageRead.current++;
    setImageError('');
    setSelectedId(id);
    setRefusal(null);
    setHexChoice(null);
  };
  const shows = SPLIT_MODE_SHOWS[mode];
  const frameIdNow = frame?.id ?? '';
  const layerIdNow = layer?.id ?? null;
  const target = layerIdNow ? layerToBrowserElement(board, frameIdNow, layerIdNow) : null;
  const linked = target?.ok ? target : designBrowserTarget(layer);
  const selector = linked?.selector ?? null;
  const targetUrl = linked?.url;
  const targetRefusal = target && !target.ok && !linked ? target.reason : null;

  // Canvas → browser: a selection made here outlines the same element in the browser; no link → say why.
  useEffect(() => {
    browser?.highlight(shows.browser ? selector : null, shows.browser ? targetUrl : undefined);
    setLinkNote(shows.browser ? targetRefusal : null);
  }, [layerIdNow, frameIdNow, shows.browser, browser, connected, selector, targetUrl, targetRefusal]);

  // Browser → canvas: a pick in the browser selects its layer (same frame only); no link → say why, keep the selection.
  const boardRef = useRef(board);
  boardRef.current = board;
  useEffect(() => {
    if (!shows.browser || !browser) return;
    return browser.onElementSelected((el) => {
      const hit = browserElementToLayer(boardRef.current, el);
      if (!hit.ok) {
        const currentFrame = boardRef.current.frames.find((f) => f.id === frameIdNow);
        const id = currentFrame && el.selector && el.url
          ? designLayerForBrowserPick(currentFrame.layers, { selector: el.selector, url: el.url, matches: el.matches })
          : null;
        if (id) { selectLayer(id); setLinkNote(null); }
        else setLinkNote(hit.reason);
        return;
      }
      if (hit.frameId !== frameIdNow) { setLinkNote('That element belongs to another frame of this board'); return; }
      setLinkNote(null);
      // The selection effect above then outlines the same element again (idempotent), so no echo guard is needed.
      selectLayer(hit.layerId);
    });
  }, [shows.browser, browser, frameIdNow]);
  useEffect(() => () => { if (targetUrl) void browser?.preview?.(null, {}, targetUrl); }, [browser, board, selectedId, mode, targetUrl]);
  const explicitHex = hexChoice ?? Boolean(layer?.style?.fill);
  const tokenNames = useMemo(() => Object.keys(board.themeTokens).sort(), [board.themeTokens]);

  if (!frame) {
    return (
      <div data-el="design.canvas.missing" role="status" className="p-6 text-sm text-muted-foreground">
        {t('Frame not found ({id})', { id: frameId })}
        <RemovedTargetNotes board={board} />
      </div>
    );
  }

  const apply = (prop: LayerStyleProp, text: string) => {
    if (!layer) return;
    if ((prop === 'text' ? text : text.trim()) === layerStyleFieldText(board, layer, prop) && !(prop === 'fill' && explicitHex !== Boolean(layer.style?.fill))) {
      clearRefusalFor(prop);
      return;
    }
    const parsed = parseLayerStyleInput(board, prop, text, { explicitHex: prop === 'fill' && explicitHex });
    if (!parsed.ok) { setRefusal({ prop, reason: parsed.reason, code: parsed.code }); return; }
    const applied = applyLayerStyleEdit(board, frame.id, layer.id, parsed.value, now?.() ?? new Date().toISOString());
    if (!applied.ok) { setRefusal({ prop, reason: applied.reason, code: applied.code }); return; }
    clearRefusalFor(prop);
    if (prop === 'fill') setHexChoice(null);
    saverRef.current!.noteEdit();
    setEditedPropsByLayer((prev) => {
      const existing = prev[layer.id] ?? [];
      return existing.includes(prop) ? prev : { ...prev, [layer.id]: [...existing, prop] };
    });
    setBoard(applied.value);
    setSaveState('dirty');
  };

  const chooseImage = (file: File | undefined) => {
    const request = ++imageRead.current;
    setImageError('');
    if (!file || !layer || layer.kind !== 'image') return;
    if (file.type !== 'image/png' || file.size === 0 || file.size > DESIGN_IMAGE_MAX_BYTES) {
      setImageError('Choose a PNG image no larger than 8 MB.');
      return;
    }
    const targetBoard = board.id, targetFrame = frame.id, targetLayer = layer.id;
    const reader = new FileReader();
    reader.onerror = () => { if (request === imageRead.current) setImageError('Could not read the image.'); };
    reader.onload = () => {
      if (request !== imageRead.current || boardRef.current.id !== targetBoard) return;
      if (!isDesignImageSrc(reader.result)) { setImageError('Could not read a valid PNG image.'); return; }
      const imageSrc = reader.result;
      let changed = false;
      const patch = (layers: readonly DesignLayer[]): DesignLayer[] => layers.map(item => {
        if (item.id === targetLayer && item.kind === 'image') { changed = true; return { ...item, imageSrc }; }
        return item.children ? { ...item, children: patch(item.children) } : item;
      });
      const current = boardRef.current;
      const frames = current.frames.map(item => item.id === targetFrame ? { ...item, layers: patch(item.layers) } : item);
      if (!changed) return;
      const next = { ...current, frames, updatedAt: now?.() ?? new Date().toISOString() };
      saverRef.current!.noteEdit();
      boardRef.current = next;
      setBoard(next);
      setSaveState('dirty');
    };
    reader.readAsDataURL(file);
  };

  const switchDevice = (device: DesignDevice) => {
    if (device === board.activeDevice && frame.device === device) return;
    const next = switchDesignDevice(board, device, { updatedAt: now?.() ?? new Date().toISOString() });
    saverRef.current!.noteEdit();
    setBoard(next);
    setSaveState('dirty');
  };

  const submit = (prop: LayerStyleProp) => (e: FormEvent) => {
    e.preventDefault();
    apply(prop, inputs.current[prop]?.value ?? '');
  };

  const save = () => {
    if (refusal) return; // a refused value is on screen: write nothing until it is fixed or replaced
    setSaveState('saving');
    saverRef.current!.request(board);
  };

  const propose = async (event: FormEvent, targetLayerId?: string) => {
    event.preventDefault();
    const chatText = chatInput.current?.value ?? '';
    if (!applyClient || chatBusy) return;
    if (!chatText.trim()) { setChatNote('Describe a change'); return; }
    setProposal(null); setChatNote(''); setChatBusy(true);
    try {
      const response = await requestDesignEdit(applyClient, boardId, frameId, chatText, targetLayerId);
      if (!response || typeof response !== 'object') throw new Error('Invalid proposal');
      const data = response as { ok?: unknown; edits?: unknown; contrast?: { line?: unknown } };
      if (data.ok !== true || !Array.isArray(data.edits) || typeof data.contrast?.line !== 'string') throw new Error('Invalid proposal');
      const raw = data.edits as ProposedEdit[];
      const parsed = parseProposal(JSON.stringify({ edits: raw.map((e) => ({ layerId: e.layerId, property: e.property, value: e.after })) }), boardRef.current, frameId);
      if (!parsed.ok || parsed.edits.some((e, i) => e.before !== raw[i]?.before || e.after !== raw[i]?.after || (targetLayerId !== undefined && e.layerId !== targetLayerId))) throw new Error('The board changed; request a new preview');
      setProposal({ frameId, edits: parsed.edits, line: data.contrast.line });
    } catch (error) { setChatNote(error instanceof Error ? error.message : 'Could not get a proposal'); }
    finally { setChatBusy(false); }
  };
  const changeNote = async (request: DesignNoteRequestWithoutRevision) => {
    if (!applyClient || chatBusy || (saveState !== 'clean' && saveState !== 'saved')) return;
    const asked = boardRef.current as DesignBoard & { revision?: string };
    if (!asked.revision) { setChatNote('Save the board before changing notes'); return; }
    setChatBusy(true); setChatNote(''); setNoteResult([]);
    try {
      const result = await changeLayerNote(applyClient, boardId, { ...request, revision: asked.revision });
      const saved = result.board as DesignBoard & { revision?: string };
      if (boardRef.current !== asked) {
        setBoard(current => ({ ...current, ...(saved.revision ? { revision: saved.revision } : {}) }));
        setChatNote('The board changed while the note was running; reload before saving');
        return;
      }
      boardRef.current = saved; setBoard(saved); setSaveState('saved');
      const lines = result.edits?.map(edit => `${edit.layerId}.${edit.property}: ${String(edit.before ?? 'unset')} → ${String(edit.after)}`)
        ?? result.executions?.map(execution => `${execution.noteId}: ${execution.ok ? execution.edits.map(edit => `${edit.property} ${String(edit.before ?? 'unset')} → ${String(edit.after)}`).join(', ') : `failed — ${execution.why ?? 'Unknown reason'}`}`)
        ?? [];
      setNoteResult(lines);
      if ((request.action === 'add-layer-note' || request.action === 'add-moment-note') && chatInput.current) chatInput.current.value = '';
      if (request.action === 'add-moment-note' && momentInput.current) momentInput.current.value = '';
      if (result.why) setChatNote(result.why);
    } catch (error) { setChatNote(error instanceof Error ? error.message : 'Could not change note'); }
    finally { setChatBusy(false); }
  };
  /** The store keeps the versions of a board in its file, so this also works after a restart. Only a saved board can go back. */
  const undoSaved = async () => {
    if (!applyClient || saveState === 'dirty' || saveState === 'saving') return;
    const asked = boardRef.current as DesignBoard & { revision?: string };
    setProposal(null); setChatNote(''); setSaveState('saving');
    try {
      const previous: DesignBoard & { revision?: string } = await undoDesignBoard(applyClient, boardId, asked.revision);
      if (boardRef.current !== asked) { // changed by hand while the answer was on its way: that work stays, and it can be saved
        setBoard({ ...boardRef.current, ...(previous.revision ? { revision: previous.revision } : {}) } as DesignBoard);
        setChatNote('The board changed since');
        return;
      }
      boardRef.current = previous;
      setBoard(previous); setRefusal(null); setSaveState('saved');
    } catch (error) { setChatNote(error instanceof Error ? error.message : ''); setSaveState('clean'); }
  };
  const applyProposal = () => {
    if (!proposal || proposal.frameId !== frameId || refusal) { setChatNote('Resolve the current edit before applying'); return; }
    const result = applyProposedEdits(boardRef.current, frameId, proposal.edits, now?.() ?? new Date().toISOString());
    if (!result.ok) { setChatNote(result.why); return; }
    saverRef.current!.noteEdit();
    boardRef.current = result.board;
    setBoard(result.board); setProposal(null); setChatNote(''); setSaveState('saving');
    saverRef.current!.request(result.board);
  };

  const columns = mode === 'canvas' ? 'md:grid-cols-[220px_minmax(0,1fr)_300px]'
    : mode === 'split' ? 'md:grid-cols-[220px_minmax(0,1fr)_minmax(0,1fr)_300px]' : 'md:grid-cols-[220px_minmax(0,1fr)_300px]';
  return (
    <div className="flex h-full min-h-[480px] flex-col"
      data-design-browser-selectors={shows.browser ? JSON.stringify(browserSelectors) : undefined}>
    {kept.state && <div role="status" data-el="design.canvas.kept" data-state={kept.state} className="flex flex-wrap items-center gap-2 border-t border-border bg-accent px-4 py-1.5 text-sm">
      <span className="min-w-0 flex-1">{t(kept.state === 'back' ? 'Your unsaved drawing is back.' : kept.state === 'aside' ? 'This is the last saved drawing.' : 'There is an unsaved drawing. The saved one changed after it.')}</span>
      <button type="button" data-el="design.canvas.kept.swap" onClick={kept.swap} className="rounded-md border border-border bg-background px-2 py-0.5 text-xs hover:bg-muted">{t(kept.state === 'back' ? 'Back to the last saved one' : 'Show the unsaved one')}</button>
      <button type="button" data-el="design.canvas.kept.close" title={t('Close')} aria-label={t('Close')} onClick={kept.dismiss} className="rounded-md p-1 hover:bg-muted"><X className="h-4 w-4" aria-hidden /></button>
    </div>}
    <div role="group" aria-label={t('View')} data-el="design.canvas.view" className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-2">
      {DESIGN_SPLIT_MODES.map((m) => (
        <button key={m} type="button" data-el={`design.canvas.view.${m}`} aria-pressed={mode === m} onClick={() => setMode(m)}
          className="rounded border border-border bg-background px-3 py-1 text-sm aria-pressed:ring-2 aria-pressed:ring-primary">
          {t(MODE_LABEL[m])}
        </button>
      ))}
      {linkNote && <span data-el="design.canvas.link-note" role="status" className="text-xs text-muted-foreground">{linkNote}</span>}
    </div>
    <div data-el="design.canvas.editor" data-view={mode} className={`grid min-h-0 min-w-0 flex-1 grid-cols-1 overflow-y-auto md:overflow-y-hidden ${columns} border-t border-border`}>
      <nav data-el="design.canvas.layers" aria-label={t('Layers')} className="overflow-auto border-r border-border p-3">
        <h2 className="mb-2 text-sm font-semibold">{t('Layers')}</h2>
        <ul role="tree" className="space-y-0.5 text-sm">
          <LayerTree layers={frame.layers} depth={0} selectedId={selectedId} onSelect={selectLayer} />
        </ul>
      </nav>

      {shows.canvas && (
      <section data-el="design.canvas.stage" aria-label={t('Canvas')} className="flex flex-col items-center gap-4 overflow-auto bg-muted/40 p-8">
        <div role="group" aria-label={t('Device frame')} className="flex gap-2">
          {DESIGN_DEVICES.map((device) => (
            <button key={device} type="button" data-el={`design.canvas.device.${device}`}
              aria-pressed={frame.device === device} onClick={() => switchDevice(device)}
              className="rounded border border-border bg-background px-3 py-1 text-sm aria-pressed:ring-2 aria-pressed:ring-primary">
              {DESIGN_DEVICE_SPECS[device].label}
            </button>
          ))}
        </div>
        <FramePreview board={board} frame={frame} selectedId={selectedId} onSelect={selectLayer} />
      </section>
      )}

      {shows.browser && (
        <section ref={setBrowserSlot} data-el="design.canvas.browser" aria-label={t('Browser')} className="relative flex flex-col items-center justify-center gap-2 border-l border-border bg-background p-4 text-sm text-muted-foreground">
          {browser && connected
            ? <p data-el="design.canvas.browser.status">{t('Browser connected — selected elements are highlighted in both views.')}</p>
            : <p data-el="design.canvas.browser.status" role="status">{browser ? t('Connecting to the browser… (available in the Elanous desktop app only)') : t('Browser not connected. Open a page in the Elanous Browser tab.')}</p>}
        </section>
      )}

      <aside data-el="design.canvas.props" aria-label={t('Properties')} className="space-y-3 overflow-auto border-l border-border p-4">
        {applyClient && <section aria-label={t('Edit with chat')} className="space-y-2">
          <form onSubmit={propose} className="space-y-2">
            <label htmlFor="design-chat-edit">{t('Describe a change')}</label>
            <input id="design-chat-edit" data-el="design.chat.input" ref={chatInput} className="w-full border border-border bg-background p-2" />
            <button type="submit" data-el="design.chat.propose" disabled={chatBusy} className="rounded border border-border px-2 py-1">{chatBusy ? t('Thinking…') : t('Preview change')}</button>{' '}
            <button type="button" data-el="design.chat.layer-note" disabled={chatBusy || !layer} onClick={(event) => { if (layer) void propose(event, layer.id); }} className="rounded border border-border px-2 py-1">Preview note for selected layer</button>
          </form>
          <button type="button" data-el="design.note.add" disabled={chatBusy || !layer || (saveState !== 'clean' && saveState !== 'saved')} onClick={() => { if (layer) void changeNote({ action: 'add-layer-note', frameId, layerId: layer.id, text: chatInput.current?.value ?? '' }); }} className="rounded border border-border px-2 py-1">Save note on selected layer</button>
          <div className="flex items-center gap-2"><label htmlFor="design-note-moment">Moment (seconds)</label><input id="design-note-moment" data-el="design.note.moment" ref={momentInput} type="number" min="0" step="0.1" className="w-20 border border-border bg-background p-1" /><button type="button" data-el="design.note.add-moment" disabled={chatBusy || (saveState !== 'clean' && saveState !== 'saved')} onClick={() => void changeNote({ action: 'add-moment-note', momentSeconds: Number(momentInput.current?.value), text: chatInput.current?.value ?? '' })} className="rounded border border-border px-2 py-1">Save note at moment</button></div>
          <button type="button" data-el="design.note.all" disabled={chatBusy || (saveState !== 'clean' && saveState !== 'saved') || ![...(board.layerNotes ?? []), ...(board.momentNotes ?? [])].some(note => note.status === 'open')} onClick={() => void changeNote({ action: 'execute-all-notes' })} className="rounded border border-border px-2 py-1">Do all notes</button>
          {(board.layerNotes ?? []).filter(note => (note.frameId === frameId || !placeOf(board.frames, note)) && note.status === 'open').map(note => <div key={note.id} data-el="design.note.open"><span>{note.text}</span> <span>({note.layerId})</span> {!placeOf(board.frames, note) && <span>{t('Layer was removed.')}</span>} {note.failureReason && <span role="alert">Failed: {note.failureReason}</span>} <button type="button" disabled={chatBusy || (saveState !== 'clean' && saveState !== 'saved')} onClick={() => void changeNote({ action: 'execute-layer-note', noteId: note.id })} className="rounded border border-border px-2 py-1">Do note</button></div>)}
          {(board.momentNotes ?? []).map(note => <div key={note.id} data-el="design.note.open"><span>{note.text}</span> <span>(moment {note.momentSeconds}s · {note.status})</span> {!board.timeline?.cuts.some(cut => cut.id === note.cutId) && note.status === 'open' && <span>{t('Cut was removed.')}</span>} {note.failureReason && <span role="alert">Failed: {note.failureReason}</span>} <button type="button" disabled={chatBusy || (saveState !== 'clean' && saveState !== 'saved')} onClick={() => void changeNote({ action: 'change-moment-note', noteId: note.id, text: chatInput.current?.value ?? '' })} className="rounded border border-border px-2 py-1">Replace note with text above</button> {note.status === 'open' && <button type="button" disabled={chatBusy || (saveState !== 'clean' && saveState !== 'saved')} onClick={() => void changeNote({ action: 'execute-moment-note', noteId: note.id })} className="rounded border border-border px-2 py-1">Do note</button>}</div>)}
          {noteResult.length > 0 && <div data-el="design.note.result" role="status">{noteResult.map((line, index) => <p key={`${index}:${line}`}>Before → after: {line}</p>)}</div>}
          {chatNote && <p role="alert">{editTroubleWords(chatNote, korean)}</p>}
          <button type="button" data-el="design.chat.undo" disabled={saveState === 'dirty' || saveState === 'saving'} onClick={() => void undoSaved()} className="rounded border border-border px-2 py-1 disabled:opacity-50">{t('Undo the last change')}</button>
          {proposal && proposal.frameId === frameId && <div data-el="design.chat.preview" className="space-y-2">
            {proposal.edits.map((edit) => <p key={`${edit.layerId}:${edit.property}`}>{(frame && findDesignLayer(frame.layers, edit.layerId)?.name) ?? edit.layerId} · {(editNames[edit.property] ? t(editNames[edit.property]![0]) : undefined) ?? edit.property}: {String(edit.before ?? shownNow(board, frameId, edit) ?? t('unset'))} → {String(edit.after)}</p>)}
            <p role="status">{proposal.line}</p>
            <button type="button" data-el="design.chat.apply" onClick={applyProposal} className="rounded border border-border px-2 py-1">{t('Apply')}</button>{' '}
            <button type="button" data-el="design.chat.cancel" onClick={() => { setProposal(null); setChatNote(''); }} className="rounded border border-border px-2 py-1">{t('Cancel')}</button>
          </div>}
        </section>}
        <h2 className="text-sm font-semibold" data-el="design.canvas.props.title">
          {t('Properties')}{layer ? ` — ${layer.name}` : ''}
        </h2>
        {layer ? (
          <>
            {layer.kind === 'image' && <div className="space-y-1">
              <label htmlFor="design-canvas-image">Picture (PNG, up to 8 MB)</label>
              <input id="design-canvas-image" data-el="design.canvas.image" type="file" accept="image/png" onChange={(event) => { chooseImage(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />
              {imageError && <p role="alert">{imageError}</p>}
              {layer.imageSrc && <DesignPictureBrush key={`${board.id}:${frame.id}:${layer.id}:${layer.imageSrc}`} source={layer.imageSrc} client={applyClient} onEdited={(image, original) => {
                const current = boardRef.current;
                if (current.id !== board.id) return;
                let changed = false;
                const patch = (layers: readonly DesignLayer[]): DesignLayer[] => layers.map(item => {
                  if (item.id === layer.id && item.kind === 'image' && item.imageSrc === original) { changed = true; return { ...item, imageSrc: image }; }
                  return item.children ? { ...item, children: patch(item.children) } : item;
                });
                const frames = current.frames.map(item => item.id === frame.id ? { ...item, layers: patch(item.layers) } : item);
                if (!changed) return;
                const next = { ...current, frames, updatedAt: now?.() ?? new Date().toISOString() };
                saverRef.current!.noteEdit(); boardRef.current = next; setBoard(next); setSaveState('dirty');
              }} />}
            </div>}
            {(layer.kind === 'text' || layer.kind === 'button') && (
              <p data-el="design.canvas.brush-guidance" className="text-xs text-muted-foreground">
                {layer.kind === 'text'
                  ? 'Text layers are not images and cannot be painted. Use Text content, Text color and Font below to change them.'
                  : 'Buttons are not images and cannot be painted. Use Text content, Fill, Text color and Corners below to change them.'}
              </p>
            )}
            {layer.kind === 'image' && <DesignPictureBrush key={layer.id} image={layer.imageData} client={applyClient} onChange={(before, after) => {
              const current = boardRef.current;
              const currentFrame = current.frames.find(f => f.id === frameId);
              const currentLayer = currentFrame && findDesignLayer(currentFrame.layers, layer.id);
              if (!currentLayer || currentLayer.imageData !== before) return;
              const replace = (layers: readonly DesignLayer[]): readonly DesignLayer[] => layers.map(item => item.id === layer.id ? { ...item, imageData: after } : item.children ? { ...item, children: replace(item.children) } : item);
              const next = { ...current, updatedAt: now?.() ?? new Date().toISOString(), frames: current.frames.map(f => f.id === frameId ? { ...f, layers: replace(f.layers) } : f) };
              saverRef.current!.noteEdit(); boardRef.current = next; setBoard(next); setSaveState('dirty');
            }} />}
            {FIELDS.map(({ prop, label, placeholder }) => {
              const text = layerStyleFieldText(board, layer, prop);
              return (
                <form key={prop} onSubmit={submit(prop)} className="grid grid-cols-[64px_minmax(0,1fr)] items-center gap-2">
                  <label htmlFor={`design-canvas-${prop}`} className="text-xs text-muted-foreground">{t(label)}</label>
                  <input
                    key={`${layer.id}:${prop}:${text}`}
                    id={`design-canvas-${prop}`}
                    data-el={`design.canvas.prop.${prop}`}
                    ref={(el) => { inputs.current[prop] = el; }}
                    defaultValue={text}
                    placeholder={t(placeholder)}
                    list={prop === 'fill' && !explicitHex ? 'design-canvas-tokens' : undefined}
                    onBlur={(e) => apply(prop, e.currentTarget.value)}
                    className="h-8 rounded-md border border-border bg-background px-2 text-sm placeholder:italic placeholder:text-muted-foreground/50"
                  />
                </form>
              );
            })}
            <datalist id="design-canvas-tokens">
              {tokenNames.map((t) => <option key={t} value={t} />)}
            </datalist>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                data-el="design.canvas.prop.fill-hex"
                checked={explicitHex}
                onChange={(e) => setHexChoice(e.currentTarget.checked)}
              />
              {t('Override fill with HEX (instead of token)')}
            </label>
            <FillSource board={board} layer={layer} />
          </>
        ) : (
          <p className="text-sm text-muted-foreground">{t('Select a layer.')}</p>
        )}
        {refusal && (
          <p data-el="design.canvas.refusal" role="alert" className="text-xs text-destructive">{(() => {
            const label = t(FIELDS.find(field => field.prop === refusal.prop)?.label ?? refusal.prop);
            const detail = t(({ 'not-number': 'Not a number', negative: 'Negative values are not allowed', 'not-hex': 'Not a HEX colour', 'unknown-token': 'Token not found in the theme', 'bad-padding': 'Enter one or two numbers for vertical and horizontal padding', 'bad-text': 'This value cannot be used', 'no-layer': 'The layer or frame was not found' } as Record<string, string>)[refusal.code] ?? 'This value cannot be used');
            const value = refusal.reason.match(/\(([^()]*)\)$/u)?.[1];
            return `${label}: ${detail}${value === undefined ? '' : ` (${value === '빈 값' ? t('empty value') : value})`}`;
          })()}</p>
        )}
        <div className="flex flex-wrap items-center gap-3 pt-2">
          <button
            type="button"
            data-el="design.canvas.save"
            onClick={save}
            disabled={refusal !== null || saveState === 'clean' || saveState === 'saved'}
            className="h-8 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-50"
          >
            {t('Save')}
          </button>
          <span data-el="design.canvas.save-status" role="status" className="text-xs text-muted-foreground">{t(SAVE_LABEL[saveState])}</span>
          {applyClient && (
            <button
              type="button"
              data-el="design.canvas.export"
              disabled={exporting || (saveState !== 'clean' && saveState !== 'saved')}
              onClick={async () => {
                setExporting(true); setExportNote('');
                const result = await exportDesignFrame(applyClient, board.id, frame.id);
                setExportNote(result.ok ? t('Exported {files}', { files: result.files.join(' · ') }) : t('Export failed — {reason}', { reason: result.reason }));
                setExporting(false);
              }}
              className="h-8 rounded-md border px-3 text-sm disabled:opacity-50"
            >
              {t('Export (PNG·SVG·HTML)')}
            </button>
          )}
        </div>
        {exportNote && <p data-el="design.canvas.export-status" role="status" className="break-all text-xs text-muted-foreground">{exportNote}</p>}
        {(!applyClient || !canApply) && (
          <div className="space-y-1">
            <button type="button" disabled data-el="design.canvas.apply.unavailable" aria-describedby="design-apply-unavailable-reason" className="rounded-md border border-border px-2 py-1 text-sm opacity-50">Review code diff</button>
            <p id="design-apply-unavailable-reason" role="status" className="text-xs text-muted-foreground">{!applyClient ? 'Connect a project to apply changes to code.' : 'Link this layer to a CSS rule to apply changes.'}</p>
          </div>
        )}
        {applyClient && layer && dataEl && canApply && (
          <div>
            <button type="button" data-el="design.canvas.reread" className="rounded-md border px-2 py-1 text-sm disabled:opacity-50"
              disabled={rereading || refusal !== null || (saveState !== 'clean' && saveState !== 'saved')}
              onClick={async () => {
                const original = board;
                setRereading(true); setRereadNote('');
                const result = await rereadDesignLayer(applyClient, board.id, dataEl);
                if (boardRef.current !== original) setRereadNote(t('The board changed. Save it and try again.'));
                else if (!result.ok) setRereadNote(t('Could not read CSS: {reason}', { reason: result.reason }));
                else {
                  const remote = buildDesignSourceMap(result.board)[dataEl];
                  const remoteFrame = result.board.frames.find(item => item.id === frameId);
                  const remoteLayer = remoteFrame && findDesignLayer(remoteFrame.layers, layer.id);
                  const radius = remoteLayer?.style?.radius;
                  if (!remote || JSON.stringify(remote.source) !== JSON.stringify(mapping?.source) || remote.frameId !== frameId || remote.layerId !== layer.id || typeof radius !== 'number') {
                    setRereadNote(t('The layer mapping changed. Reload the board and try again.'));
                  } else {
                    const updated = applyLayerStyleEdit(original, frameId, layer.id, { prop: 'radius', value: radius }, now?.() ?? new Date().toISOString());
                    if (!updated.ok) setRereadNote(t('Could not read CSS: {reason}', { reason: updated.reason }));
                    else { saverRef.current!.noteEdit(); setBoard(updated.value); setSaveState('dirty'); setRereadNote(t('Read from CSS. Save the board to keep it.')); }
                  }
                }
                setRereading(false);
              }}>{t('Read from code')}</button>
            {rereadNote && <p role="status">{rereadNote}</p>}
          <DesignApplyCard
            key={JSON.stringify([board.id, frame.id, layer.id, mapping?.source])}
            preview={browser?.preview ? () => (selector && targetUrl ? browser.preview!(selector, layerCssProperties(board, layer), targetUrl) : Promise.resolve(false)) : undefined}
            clearPreview={browser?.preview && targetUrl ? () => browser.preview!(null, {}, targetUrl) : undefined}
            refreshComputed={browser?.refreshComputed && selector && targetUrl ? async () => {
              const properties = Object.keys(layerCssPropertiesForEdits(board, layer, editedPropsByLayer[layer.id]));
              const values: string[] = [];
              for (const property of properties) {
                const value = await browser.refreshComputed!(selector, property, targetUrl);
                if (!value) return null;
                values.push(value);
              }
              return values.length ? values.join(' · ') : null;
            } : undefined}
            client={applyClient}
            boardId={board.id}
            dataEl={dataEl}
            properties={layerCssPropertiesForEdits(board, layer, editedPropsByLayer[layer.id])}
            disabled={refusal !== null}
          />
          </div>
        )}
      </aside>
    </div>
    </div>
  );

}

function FillSource({ board, layer }: { board: DesignBoard; layer: DesignLayer }) {
  const t = useWords();
  const v = resolveLayerVisual(board, layer);
  const text = v.fillSource === 'hex'
    ? t('HEX override {fill}{token}', { fill: v.fill ?? '', token: v.fillToken ? t(' (over token {token})', { token: v.fillToken }) : '' })
    : v.fillSource === 'token' ? t('Token {token} = {fill}', { token: v.fillToken ?? '', fill: v.fill ?? '' }) : t('No fill');
  return <p data-el="design.canvas.fill-source" className="text-xs text-muted-foreground">{text}</p>;
}

function LayerTree({ layers, depth, selectedId, onSelect }: {
  layers: readonly DesignLayer[]; depth: number; selectedId: string | null; onSelect: (id: string) => void;
}) {
  return (
    <>
      {layers.map((l) => (
        <li key={l.id} role="treeitem" aria-selected={l.id === selectedId}>
          <button
            type="button"
            data-el="design.canvas.layer"
            data-layer-id={l.id}
            aria-pressed={l.id === selectedId}
            onClick={() => onSelect(l.id)}
            style={{ paddingLeft: 8 + depth * 12 }}
            className={`w-full rounded-md py-1 pr-2 text-left ${l.id === selectedId ? 'bg-accent font-medium' : 'hover:bg-accent/50'}`}
          >
            {l.name}
          </button>
          {l.children?.length ? (
            <ul role="group">
              <LayerTree layers={l.children} depth={depth + 1} selectedId={selectedId} onSelect={onSelect} />
            </ul>
          ) : null}
        </li>
      ))}
    </>
  );
}

const CSS_PROPS_BY_STYLE_PROP: Partial<Record<LayerStyleProp, readonly string[]>> = {
  fill: ['background'],
  color: ['color'],
  radius: ['border-radius'],
  padding: ['padding'],
  font: ['font-family'],
  variant: ['font-weight', 'font-size'],
};

function layerCssPropertiesForEdits(
  board: DesignBoard,
  layer: DesignLayer,
  editedProps?: readonly LayerStyleProp[],
): Record<string, string> {
  const all = layerCssProperties(board, layer);
  if (!editedProps?.length) return all;
  const allowed = new Set(editedProps.flatMap((prop) => CSS_PROPS_BY_STYLE_PROP[prop] ?? []));
  if (allowed.size === 0) return all;
  return Object.fromEntries(Object.entries(all).filter(([key]) => allowed.has(key)));
}

function layerCssProperties(board: DesignBoard, layer: DesignLayer): Record<string, string> {
  return Object.fromEntries(Object.entries(layerCss(board, layer)).map(([key, value]) => [
    key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`),
    typeof value === 'number' && key !== 'fontWeight' ? `${value}px` : String(value),
  ]));
}

function layerCss(board: DesignBoard, layer: DesignLayer): CSSProperties {
  const v = resolveLayerVisual(board, layer);
  return {
    ...(v.fill ? { background: v.fill } : {}),
    ...(layer.style?.color ? { color: layer.style.color } : {}),
    ...(v.radius !== null ? { borderRadius: v.radius } : {}),
    ...(v.padding ? { padding: `${v.padding[0]}px ${v.padding[1]}px` } : {}),
    ...(v.fontFamily ? { fontFamily: v.fontFamily } : {}),
    ...(v.fontWeight !== null ? { fontWeight: v.fontWeight } : {}),
    ...(v.fontSize !== null ? { fontSize: v.fontSize } : {}),
  };
}

const PREVIEW_MAX_WIDTH = 560;

export function FramePreview({ board, frame, selectedId = null, onSelect, maxWidth = PREVIEW_MAX_WIDTH, maxHeight = Infinity }: {
  board: DesignBoard; frame: DesignFrame; selectedId?: string | null; onSelect?: (id: string) => void;
  maxWidth?: number; maxHeight?: number;
}) {
  const scale = Math.min(1, maxWidth / frame.width, maxHeight / frame.height);
  return (
    <div style={{ width: frame.width * scale, height: frame.height * scale }}>
      <div
        data-el="design.canvas.frame"
        data-frame-id={frame.id}
        style={{ width: frame.width, height: frame.height, transform: `scale(${scale})`, transformOrigin: 'top left', ...framePaint(board) }}
        className="overflow-hidden shadow-sm ring-1 ring-border"
      >
        {frame.layers.map((l) => <PreviewLayer key={l.id} board={board} layer={l} selectedId={selectedId} onSelect={onSelect} pins={frame.playtestPins ?? []} />)}
        {(frame.playtestPins ?? []).filter((pin) => pin.layerId === null).map((pin, index) => <PlaytestPinMarker key={index} pin={pin} />)}
      </div>
    </div>
  );
}

function PlaytestPinMarker({ pin }: { pin: import('../../../../../src/design/playtest-pins').PlaytestPin }) {
  const [open, setOpen] = useState(false);
  return <span className="relative inline-block"><button type="button" aria-label={`Problem: ${pin.say}`} onClick={(event) => { event.stopPropagation(); setOpen(!open); }}>📍</button>{open && <span role="note">{pin.say} Step: {pin.step}</span>}</span>;
}

function PreviewLayer({ board, layer, selectedId, onSelect, pins }: {
  board: DesignBoard; layer: DesignLayer; selectedId: string | null; onSelect?: (id: string) => void; pins: readonly import('../../../../../src/design/playtest-pins').PlaytestPin[];
}) {
  const selected = layer.id === selectedId;
  // Same paint as the frame export (layerPaint): foreground colour and single-line body text, so preview = export.
  const paint = layerPaint(board, layer);
  let body: ReactNode = null;
  if (layer.kind === 'image' && layer.imageSrc) {
    body = <img src={layer.imageSrc} alt={layer.name} style={{ display: 'block', maxWidth: '100%', height: 'auto', opacity: layer.style?.opacity, mixBlendMode: layer.style?.blend }} />;
  } else if (layer.children?.length) {
    body = layer.children.map((c) => <PreviewLayer key={c.id} board={board} layer={c} selectedId={selectedId} onSelect={onSelect} pins={pins} />);
  } else if (layer.kind === 'image' && layer.imageData) {
    body = <img src={layer.imageData} alt={layer.name} style={{ maxWidth: '100%', height: 'auto', opacity: layer.style?.opacity, mixBlendMode: layer.style?.blend }} />;
  } else if (paint.text !== null) {
    body = paint.text;
  }
  // Box layout (column · gap · padding · fixed height · clip) comes from layerLayout — the same contract the frame export draws.
  const box = layerLayout(layer);
  const base = layer.kind === 'button' ? 'flex items-center justify-center font-medium' : layer.kind === 'input' ? 'rounded-md border border-neutral-300' : '';
  const boxCss: CSSProperties = {
    boxSizing: 'border-box', fontFamily: paint.fontFamily, fontWeight: paint.fontWeight,
    fontSize: paint.fontSize, lineHeight: `${paint.lineHeight}px`,
    padding: `${box.padding[0]}px ${box.padding[1]}px`,
    ...(box.column ? { display: 'flex', flexDirection: 'column', alignItems: 'stretch', justifyContent: 'flex-start', gap: box.gap } : {}),
    ...(paint.radius !== null ? { borderRadius: paint.radius } : {}),
    ...(layer.kind === 'input' && board.themeTokens[layer.tokenRefs.border ?? ''] ? { borderColor: board.themeTokens[layer.tokenRefs.border!] } : {}),
    ...(box.height !== null ? { height: box.height } : {}),
    ...(box.clip ? { whiteSpace: 'nowrap', overflow: 'hidden' } : {}),
  };
  return (
    <div
      data-el="design.canvas.preview-layer"
      data-layer-id={layer.id}
      onClick={onSelect ? (e) => { e.stopPropagation(); onSelect(layer.id); } : undefined}
      style={{ ...layerCss(board, layer), ...boxCss, color: paint.color }}
      className={`${base} ${selected ? 'outline outline-2 outline-offset-2 outline-sky-500' : ''}`}
    >
      {body}
      {pins.filter((pin) => pin.layerId === layer.id).map((pin, index) => <PlaytestPinMarker key={index} pin={pin} />)}
    </div>
  );
}

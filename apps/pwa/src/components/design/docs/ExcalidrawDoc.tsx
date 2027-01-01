'use client';

// DESIGN-DOC-EXCALIDRAW — a `.excalidraw` file of the project, looked at and drawn on. It is saved by itself a moment after each change, and only
// what was changed is written (lib/design/excalidraw-file.ts). Nothing comes from the internet: fonts are ours, links and embedded pages stay shut.
import '@excalidraw/excalidraw/index.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ExcalidrawImperativeAPI, ExcalidrawInitialDataState, LibraryItems } from '@excalidraw/excalidraw/types';
import { StickyNote } from 'lucide-react';
import { useKorean, useWords } from '@/lib/screen-words';
import { askDrawing, read, write, type DocViewProps } from '@/lib/design/design-docs-client';
import { library, type Lib } from '@/lib/design/excalidraw-package';
import { DocBar } from '@/lib/design/doc-bar';
import { useFingerFirst } from '@/lib/draw/finger-first';
import { usePageDark } from '@/lib/draw/page-dark';
import { drawingDrafts, dropDrawing, keepDrawing, type DrawingDraft } from '@/lib/design/doc-drafts-idb';
import { saveDrawingBeside } from '@/lib/design/mermaid-to-drawing';
import { applyDrawingOps } from '../../../../../../src/design/docs/excalidraw-ops';
import { DraftOffer } from './DraftOffer';
import { DrawingSayLine } from './DrawingSayLine';
import { makeUmlLibrary } from './uml-library';
import { StickyCanvas } from './board/StickyCanvas';
import { Connectors, type ConnectorNote } from './board/Connectors';
import { createSticky, isSticky } from '@/lib/design/board-sticky';
import { connectNotes } from '@/lib/design/board-connect';
import { readDrawing, writeDrawing, type BoardNow, type DrawingFile, type Thing } from '@/lib/design/excalidraw-file';

const SAVE_AFTER_MS = 900; // not-policy: a stroke or a word is finished
const KEEP_EVERY_MS = 400; // not-policy: how much drawing a crash may cost
const TRY_AGAIN_MS = 5000; // not-policy: the program was away for a moment
const BARS = { side: 12, top: 88, bottom: 76 } as const; // not-policy: the room the tools of the package take, in pixels

const READ_PX = 16; // not-policy: letters of this size are read without zooming
/** The families of the package by their number: a word is measured in the letters it is drawn with. */
const LETTERS: Readonly<Record<number, string>> = { 1: 'Virgil', 2: 'Helvetica', 3: 'Cascadia', 5: 'Excalifont', 6: 'Nunito', 7: 'Lilita One', 8: 'Comic Shanns' };
let paper: CanvasRenderingContext2D | null | undefined;
const measure = (line: string, size: number, family: number): number => {
  paper ??= document.createElement('canvas').getContext('2d');
  if (!paper) return line.length * size;
  paper.font = `${size}px ${LETTERS[family] ?? 'Excalifont'}, sans-serif`;
  return paper.measureText(line).width;
};

const SHAPES = 'elanous.pwa.excalidrawShapes';
/** The shapes a person keeps for the next drawing: in this browser, for every drawing. */
const shapes = (): LibraryItems => { try { const kept: unknown = JSON.parse(localStorage.getItem(SHAPES) ?? '[]'); return Array.isArray(kept) ? kept as LibraryItems : []; } catch { return []; } };
const keepShapes = (items: LibraryItems): void => { try { localStorage.setItem(SHAPES, JSON.stringify(items)); } catch { /* this browser keeps nothing: they stay until the page goes */ } };

type Seen =
  | { readonly at: 'opening' }
  | { readonly at: 'no'; readonly words: string; readonly text?: string }
  | { readonly at: 'open'; readonly lib: Lib; readonly start: ExcalidrawInitialDataState; readonly turn: number };
type Trouble = 'changed' | 'too-large' | 'again';

const NOT_OPEN: Readonly<Record<string, string>> = { gone: 'This drawing is no longer there.', 'too-large': 'This drawing is too large to open here.' };
const TROUBLE: Readonly<Record<Trouble, string>> = {
  changed: 'Somebody changed this file meanwhile. Your drawing is not saved yet.',
  'too-large': 'The drawing is too large to be saved.',
  again: 'The drawing could not be saved. It is tried again.',
};
const look = (appState: object): Record<string, unknown> => {
  const { viewBackgroundColor, gridSize, gridStep, gridModeEnabled } = appState as Record<string, unknown>;
  return { viewBackgroundColor, gridSize, gridStep, gridModeEnabled };
};
const boardOf = (elements: readonly unknown[], appState: object, files: object): BoardNow =>
  ({ elements: elements as readonly Thing[], appState: look(appState), files: files as Record<string, unknown> });
/** Cheap sign that something is other than a moment ago: the package calls for every move of the pointer. */
const markOf = (board: BoardNow): string => {
  let sum = board.elements.length;
  for (const one of board.elements) sum = (sum * 31 + Number(one.version) * 7 + Number(one.versionNonce)) % 2147483647;
  return [sum, Object.keys(board.files).length, ...Object.values(board.appState)].join('|');
};

/** One file, one board: another path starts anew. */
export default function ExcalidrawDoc(props: DocViewProps) {
  return <Drawing key={props.path} {...props} />;
}

function Drawing({ client, path, onDirty, onOpen }: DocViewProps) {
  const t = useWords(), korean = useKorean(), dark = usePageDark();
  const [seen, setSeen] = useState<Seen>({ at: 'opening' }), [trouble, setTrouble] = useState<Trouble | null>(null), [note, setNote] = useState(''), [pending, setPending] = useState(false);
  const [offer, setOffer] = useState<{ readonly draft: DrawingDraft; readonly other: boolean } | null>(null), [offering, setOffering] = useState(false);
  /** The file, the board right after opening, and the board as the package last told it (kept here: the package empties its own when it goes). */
  const file = useRef<DrawingFile | null>(null), opened = useRef<BoardNow | null>(null), last = useRef<BoardNow | null>(null);
  const version = useRef(''), kept = useRef(''), mark = useRef(''), touched = useRef(false), turn = useRef(0), shown = useRef(0);
  const api = useRef<ExcalidrawImperativeAPI | null>(null), lib = useRef<Lib | null>(null);
  const connectorSnapshot = useRef<{ notes: Set<string>; arrows: Map<string, string[]> }>({ notes: new Set(), arrows: new Map() });
  const finger = useFingerFirst(() => api.current);
  const keeping = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), saving = useRef<Promise<void> | null>(null), stuck = useRef<Trouble | null>(null);
  const dirty = useRef(onDirty), stickyDraft = useRef(false), newNote = useRef<(() => void) | null>(null); dirty.current = onDirty;

  /** A drawing on its way is written even when the tab is closed; only one that could not be written would be lost, and closing asks about that. */
  const say = useCallback((unsaved: boolean, why: Trouble | null = null): void => { setPending(unsaved); setTrouble(why); dirty.current(why !== null || stickyDraft.current); }, []);

  const settle = useCallback((board: BoardNow): void => {
    last.current = board; opened.current = structuredClone(board); mark.current = markOf(board);
    kept.current = writeDrawing(file.current!, opened.current, opened.current);
  }, []);
  /** The whole drawing in the window. What is written next is large enough to be read at the size that is shown. */
  const fit = useCallback((lib: Lib): void => {
    const board = api.current;
    if (!board) return;
    const things = board.getSceneElements(), { width, height } = board.getAppState();
    if (!things.length || !width || !height) return;
    // The package's own fit steps by tenths, which leaves a phone half empty.
    const [left, top, right, bottom] = lib.getCommonBounds(things), high = height - BARS.top - BARS.bottom;
    const zoom = Math.max(0.1, Math.min(1, (width - BARS.side * 2) / Math.max(1, right - left), high / Math.max(1, bottom - top)));
    const currentItemFontSize = Math.max(20, Math.ceil(READ_PX / zoom / 4) * 4); // not-policy: 20 is the size of the package
    board.updateScene({ appState: { currentItemFontSize, zoom: { value: zoom } as never, scrollX: width / 2 / zoom - (left + right) / 2, scrollY: (BARS.top + high / 2) / zoom - (top + bottom) / 2 }, captureUpdate: lib.CaptureUpdateAction.NEVER });
  }, []);
  /** The whole drawing is seen first; a finger moves the paper until a tool is chosen, so that looking around changes nothing. */
  const show = useCallback((lib: Lib): void => {
    const board = api.current;
    if (!board || shown.current === turn.current) return;
    shown.current = turn.current;
    requestAnimationFrame(() => {
      if (touched.current || !board.getSceneElements().length) return;
      fit(lib);
      if (window.matchMedia?.('(pointer: coarse)').matches) board.setActiveTool({ type: 'hand' });
    });
  }, [fit]);
  /** The text the file would have now; null while nothing is open. */
  const textNow = useCallback((): string | null =>
    (file.current && opened.current && last.current ? writeDrawing(file.current, opened.current, last.current) : null), []);

  /** What is not in the file yet stays in this browser, for when the app goes away in the middle of a stroke. */
  const keep = useCallback((): void => {
    clearTimeout(keeping.current); keeping.current = undefined;
    const text = textNow();
    if (!client.lookOnly && touched.current && text !== null && text !== kept.current) void keepDrawing(path, text, version.current);
  }, [client, path, textNow]);

  const open = useCallback(async (): Promise<void> => {
    const mine = ++turn.current;
    clearTimeout(timer.current);
    try {
      const [loaded, got, drafts] = await Promise.all([library(), read(client, path), client.lookOnly ? [] : drawingDrafts(path)]); // one who only looks has nothing unsaved
      if (mine !== turn.current) return;
      if (!got.ok) { setSeen({ at: 'no', words: NOT_OPEN[got.reason] ?? 'The drawing could not be opened.' }); return; }
      const drawing = readDrawing(got.text ?? '');
      if (!drawing) { setSeen({ at: 'no', words: 'This file cannot be opened as a drawing. The file is as it was.', text: got.text ?? '' }); return; }
      lib.current = loaded;
      // The package renders iframe elements as live srcdoc even with validateEmbeddable=false.
      // Show them as inert embeddables instead; writeDrawing compares against this restored view
      // and retains the original type and all other fields in the person's file.
      const safe = drawing.elements.map((element) => element.type === 'iframe' ? { ...element, type: 'embeddable' } : element);
      const things = loaded.restoreElements(structuredClone(safe) as never, null, { repairBindings: true });
      const appState = { ...drawing.appState, viewBackgroundColor: drawing.appState.viewBackgroundColor ?? '#ffffff' };
      file.current = drawing; version.current = got.version; touched.current = false; stuck.current = null;
      settle(boardOf(things, appState, drawing.files));
      // One that says the same as the file was saved after all.
      const left = drafts.filter((one) => one.text !== got.text);
      for (const one of drafts) if (one.text === got.text) void dropDrawing(path, one.version);
      setOffer(left[0] ? { draft: left[0], other: left[0].version !== got.version } : null);
      setNote(''); say(false);
      const keptShapes = shapes();
      const keptIds = new Set(keptShapes.map((item) => item?.id));
      const libraryItems = [...keptShapes, ...makeUmlLibrary(loaded.convertToExcalidrawElements).filter((item) => !keptIds.has(item.id))];
      setSeen({ at: 'open', lib: loaded, turn: mine, start: { elements: things, appState: look(appState) as never, files: structuredClone(drawing.files) as never, scrollToContent: true, libraryItems } });
    } catch { if (mine === turn.current) setSeen({ at: 'no', words: 'The drawing could not be opened.' }); }
  }, [client, path, say, settle]);

  const save = useCallback(async (over = false): Promise<void> => {
    clearTimeout(timer.current);
    while (saving.current) await saving.current;
    const text = textNow(), mine = turn.current;
    if (client.lookOnly || text === null || (stuck.current === 'changed' && !over)) return;
    if (text === kept.current) { stuck.current = null; say(false); return; }
    const run = (async () => {
      try {
        if (over) { const there = await read(client, path); if (there.ok) version.current = there.version; }
        const done = await write(client, path, text, version.current);
        if (done.ok) { void dropDrawing(path, version.current); version.current = done.version; kept.current = text; stuck.current = null; } else stuck.current = done.reason === 'changed' || done.reason === 'too-large' ? done.reason : 'again';
      } catch { stuck.current = 'again'; }
    })();
    saving.current = run; await run; saving.current = null;
    if (mine !== turn.current) return;
    const same = !stuck.current && textNow() === kept.current;
    say(!same, stuck.current);
    if (stuck.current === 'again') timer.current = setTimeout(() => void save(), TRY_AGAIN_MS); // wait-reason: the program was away; the drawing is still in this window
    else if (!stuck.current && !same) timer.current = setTimeout(() => void save(), SAVE_AFTER_MS); // wait-reason: drawn on while it was saved
  }, [client, path, say, textNow]);

  const changed = useCallback((elements: readonly unknown[], appState: object, files: object): void => {
    if (!file.current) return;
    if (client.lookOnly) { if (!(appState as { isLoading?: boolean }).isLoading && lib.current) show(lib.current); return; }
    let board = boardOf(elements, appState, files);
    if (path.endsWith('.board.excalidraw')) {
      const notes = new Set(board.elements.filter(isSticky).map(one => one.id));
      const previous = connectorSnapshot.current;
      const removed = new Set([...previous.notes].filter(id => !notes.has(id)));
      const arrows = new Map<string, string[]>();
      for (const one of board.elements) {
        if (one.type !== 'arrow' || one.isDeleted === true) continue;
        const ends = [one.startBinding, one.endBinding].flatMap(binding => {
          const id = (binding as { elementId?: unknown } | null)?.elementId;
          return typeof id === 'string' ? [id] : [];
        });
        arrows.set(one.id, ends);
      }
      connectorSnapshot.current = { notes, arrows };
      const gone = new Set([...previous.arrows].filter(([, ends]) => ends.some(id => removed.has(id))).map(([id]) => id));
      if (touched.current && gone.size && api.current && lib.current) {
        const next = board.elements.map(one => {
          if (gone.has(one.id) && one.isDeleted !== true) return { ...one, isDeleted: true, version: Number(one.version) + 1 };
          if (!Array.isArray(one.boundElements)) return one;
          const bound = one.boundElements.filter((item: { id?: unknown } | null) => typeof item?.id !== 'string' || !gone.has(item.id));
          return bound.length === one.boundElements.length ? one : { ...one, boundElements: bound, version: Number(one.version) + 1 };
        });
        board = boardOf(next, appState, files);
        api.current.updateScene({ elements: next as never, captureUpdate: lib.current.CaptureUpdateAction.IMMEDIATELY });
      }
    }
    // Before the person did anything the package is still settling (fonts, sizes, order): that is how the board opened.
    if (!touched.current) {
      if (markOf(board) !== mark.current) settle(board);
      if (!(appState as { isLoading?: boolean }).isLoading && lib.current) show(lib.current);
      return;
    }
    last.current = board;
    const now = markOf(board);
    if (now === mark.current) return;
    mark.current = now;
    keeping.current ??= setTimeout(keep, KEEP_EVERY_MS); // wait-reason: not for every move of the pointer
    if (stuck.current !== 'changed') say(textNow() !== kept.current, stuck.current);
    clearTimeout(timer.current); timer.current = setTimeout(() => void save(), SAVE_AFTER_MS); // wait-reason: the person is still drawing
  }, [client, keep, path, save, say, settle, show, textNow]);

  /** A sentence of the person: the steps are put on the drawing as it is when they arrive, all of them one undo. */
  const saySo = useCallback(async (words: string): Promise<{ said: string; failed?: boolean }> => {
    await save();
    if (stuck.current) return { said: t('Save the drawing first.'), failed: true };
    const mine = turn.current, answer = await askDrawing(client, path, words).catch(() => null), board = api.current, pack = lib.current;
    if (!answer || !board || !pack || mine !== turn.current) return { said: t('The AI did not answer. Your drawing is as it was.'), failed: true };
    if (!answer.ok) return { said: t(answer.reason === 'not-drawn' ? 'Nothing was drawn. Say it in other words.' : 'The AI did not answer. Your drawing is as it was.'), failed: true };
    const now = board.getSceneElementsIncludingDeleted() as unknown as readonly Thing[], change = applyDrawingOps(now, answer.ops, { measure }), next = new Map(change.elements.map((one) => [one.id, one]));
    const gone = now.filter((one) => !next.has(one.id)).map((one) => ({ ...one, isDeleted: true, version: Number(one.version) + 1, versionNonce: Math.floor(Math.random() * 2 ** 31) }));
    if (answer.ops.length) {
      touched.current = true;
      board.updateScene({ elements: [...change.elements, ...gone] as never, captureUpdate: pack.CaptureUpdateAction.IMMEDIATELY });
      const { width, height, zoom, scrollX, scrollY } = board.getAppState(), fresh = change.made.flatMap(([, id]) => next.get(id) ?? []);
      const seen = (one: Thing): boolean => { const [left, top, right, bottom] = pack.getCommonBounds([one] as never), at = (x: number, scroll: number): number => (x + scroll) * zoom.value; return at(left, scrollX) >= 0 && at(top, scrollY) >= BARS.top && at(right, scrollX) <= width && at(bottom, scrollY) <= height - BARS.bottom; };
      if (!fresh.every(seen)) fit(pack);
    }
    const left = change.refused.length;
    return { said: `${answer.say}${left ? ` ${t('{n} steps could not be done: something they name is not in the drawing.', { n: left })}` : ''}` };
  }, [client, fit, path, save, t]);

  // Closing the tab writes what the last moment did not, unless the person was asked and let it go.
  useEffect(() => { void open(); return () => { clearTimeout(keeping.current); if (!stuck.current) void save(); }; }, [open, save]);
  /** The unsaved drawing goes into the file it was started from; when that is another one now, into a file of its own. */
  const goOn = async (): Promise<void> => {
    if (!offer) return;
    setOffering(true);
    try {
      if (offer.other) { const made = await saveDrawingBeside(client, path, offer.draft.text); await dropDrawing(path, offer.draft.version); setOffer(null); onOpen(made); } else {
        const done = await write(client, path, offer.draft.text, offer.draft.version);
        if (done.ok) await dropDrawing(path, offer.draft.version);
        await open(); // it was changed in this very moment: the offer comes again, as two drawings
      }
    } catch { setNote('The drawing could not be saved. Try again.'); }
    setOffering(false);
  };
  const letGo = async (): Promise<void> => { if (offer) { setOffering(true); await dropDrawing(path, offer.draft.version); await open(); setOffering(false); } };
  useEffect(() => {
    const hide = (): void => { if (document.visibilityState === 'hidden') { keep(); void save(); } };
    // Another program or window may have written the file: with nothing unsaved here, the board shows the new one.
    const back = async (): Promise<void> => {
      const clean = (): boolean => !stickyDraft.current && !saving.current && file.current !== null && textNow() === kept.current;
      if (!clean()) return;
      const there = await read(client, path).catch(() => null);
      if (there?.ok && there.version !== version.current && clean()) void open();
    };
    const focus = (): void => { void back(); };
    const leave = (event: BeforeUnloadEvent): void => { const text = textNow(); if (!client.lookOnly && (stickyDraft.current || (text !== null && text !== kept.current))) { keep(); void save(); event.preventDefault(); } };
    window.addEventListener('beforeunload', leave);
    document.addEventListener('visibilitychange', hide); window.addEventListener('focus', focus);
    return () => { window.removeEventListener('beforeunload', leave); document.removeEventListener('visibilitychange', hide); window.removeEventListener('focus', focus); };
  }, [client, keep, open, path, save, textNow]);

  if (seen.at !== 'open') {
    return <div className="flex h-full min-h-0 flex-col gap-3 p-6 text-sm text-muted-foreground"><p data-el="design.docs.excalidraw.state">{t(seen.at === 'opening' ? 'Opening the drawing…' : seen.words)}</p>{seen.at === 'no' && seen.text !== undefined && <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all">{seen.text}</pre>}</div>;
  }
  const notes = path.endsWith('.board.excalidraw') && client.lookOnly !== true && offer === null;
  const { Excalidraw, MainMenu } = seen.lib, touch = (): void => { touched.current = true; };
  const noteAt = (clientX: number, clientY: number): ConnectorNote | null => {
    const board = api.current;
    if (!board) return null;
    const state = board.getAppState(), zoom = state.zoom.value;
    const x = (clientX - state.offsetLeft) / zoom - state.scrollX;
    const y = (clientY - state.offsetTop) / zoom - state.scrollY;
    const item = [...board.getSceneElements()].reverse().find(one => isSticky(one as unknown as Thing) && x >= one.x && x <= one.x + one.width && y >= one.y && y <= one.y + one.height);
    if (!item) return null;
    return { id: item.id, left: (item.x + state.scrollX) * zoom + state.offsetLeft, top: (item.y + state.scrollY) * zoom + state.offsetTop, width: item.width * zoom, height: item.height * zoom };
  };
  const joinNotes = (from: string, to: string | null, clientX: number, clientY: number): void => {
    const board = api.current, pack = lib.current;
    if (!board || !pack || stuck.current) throw new Error('not-ready');
    let elements = board.getSceneElementsIncludingDeleted() as unknown as readonly Thing[];
    if (!to) {
      const state = board.getAppState();
      const x = (clientX - state.offsetLeft) / state.zoom.value - state.scrollX;
      const y = (clientY - state.offsetTop) / state.zoom.value - state.scrollY;
      if (elements.some(one => one.isDeleted !== true && typeof one.x === 'number' && typeof one.y === 'number' && typeof one.width === 'number' && typeof one.height === 'number' && x >= one.x && x <= one.x + one.width && y >= one.y && y <= one.y + one.height)) throw new Error('not-empty');
      const source = elements.find(one => one.id === from);
      const by = (source?.customData as { elanous?: { by?: unknown } } | undefined)?.elanous?.by;
      if (typeof by !== 'string' || !by.trim()) throw new Error('missing-author');
      const made = createSticky(elements, t('New note'), by, { x, y });
      elements = made.elements;
      to = made.id;
    }
    elements = connectNotes(elements, from, to);
    touched.current = true;
    board.updateScene({ elements: elements as never, captureUpdate: pack.CaptureUpdateAction.IMMEDIATELY });
    changed(elements, board.getAppState(), board.getFiles());
  };
  return (
    <div data-el="design.docs.excalidraw" className="flex h-full min-h-0 flex-col" onPointerDownCapture={touch} onPasteCapture={touch} onDropCapture={touch}
      onKeyDownCapture={(event) => { touch(); if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 's') { event.preventDefault(); event.stopPropagation(); void save(); } }}>
      {pending && <DocBar><span className="whitespace-nowrap text-xs text-muted-foreground" aria-live="polite">{t(trouble ? 'Not saved' : 'Saving…')}</span></DocBar>}
      {offer && <DraftOffer at={offer.draft.at} other={offer.other} busy={offering} onGoOn={() => { void goOn(); }} onLetGo={() => { void letGo(); }} />}
      {(trouble || note) && (
        <div role="status" data-el="design.docs.excalidraw.note" className="flex flex-wrap items-center gap-2 border-b border-border bg-muted px-3 py-2 text-[13px]">
          <span className="min-w-0 flex-1">{t(trouble ? TROUBLE[trouble] : note)}</span>
          {trouble === 'changed' && <>
            <button type="button" data-el="design.docs.excalidraw.theirs" onClick={() => { void open(); }} className="h-8 rounded-lg border border-input bg-card px-3 font-medium">{t('Open the changed file')}</button>
            <button type="button" data-el="design.docs.excalidraw.mine" onClick={() => { void save(true); }} className="h-8 rounded-lg bg-foreground px-3 font-medium text-background">{t('Keep my drawing')}</button>
          </>}
        </div>
      )}
      <div className={`${finger.className} relative flex min-h-0 flex-1 flex-col`} {...finger.on}>
        <StickyCanvas disabled={!notes}
          onDraft={(value) => { stickyDraft.current = value; dirty.current(value || stuck.current !== null); }}
          starter={newNote}
          point={(x, y) => {
            const state = api.current?.getAppState();
            return state ? { x: (x - state.offsetLeft) / state.zoom.value - state.scrollX, y: (y - state.offsetTop) / state.zoom.value - state.scrollY } : null;
          }}
          add={(texts, author, place) => {
            const board = api.current, pack = lib.current;
            if (!board || !pack || stuck.current || !texts.length) throw new Error('not-ready');
            let elements = board.getSceneElementsIncludingDeleted() as unknown as readonly Thing[];
            let id = '';
            for (const text of texts) {
              const made = createSticky(elements, text, author, id ? { beside: id } : place);
              elements = made.elements;
              id = made.id;
            }
            const box = elements.find((one) => one.id === id);
            if (!box) throw new Error('not-ready');
            touched.current = true;
            board.updateScene({ elements: elements as never, captureUpdate: pack.CaptureUpdateAction.IMMEDIATELY });
            changed(elements, board.getAppState(), board.getFiles());
            // source: src/design/docs/excalidraw-ops.ts (APART is the gap used by `beside`).
            return { id, width: (Number(box.width) + 120) * board.getAppState().zoom.value };
          }}>
        <Connectors disabled={!notes} noteAt={noteAt} join={joinNotes}>
        <Excalidraw key={seen.turn} initialData={seen.start} excalidrawAPI={(board) => { api.current = board; }} onChange={changed} onLibraryChange={keepShapes}
          name={path.slice(path.lastIndexOf('/') + 1).replace(/\.excalidraw$/u, '')} langCode={korean ? 'ko-KR' : 'en'} theme={dark ? 'dark' : 'light'} viewModeEnabled={client.lookOnly === true || offer !== null}
          aiEnabled={false} validateEmbeddable={() => true}
          renderEmbeddable={(element) => <div className="flex h-full w-full flex-col items-center justify-center overflow-hidden border border-border bg-muted p-2 text-center text-xs text-muted-foreground"><span>{t('A web page in the drawing is not shown here.')}</span>{element.link && <span className="max-w-full break-all">{element.link}</span>}</div>}
          onLinkOpen={(_element, event) => { event.preventDefault(); setNote('Links inside a drawing are not opened here.'); }}
          UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, export: false, toggleTheme: false, saveAsImage: true } }}>
          <MainMenu>
            {notes && <><MainMenu.Item icon={<StickyNote aria-hidden="true" />} shortcut="N" onSelect={() => newNote.current?.()}>{t('Sticky note')}</MainMenu.Item><MainMenu.Separator /></>}
            <MainMenu.DefaultItems.SaveAsImage /><MainMenu.DefaultItems.SearchMenu /><MainMenu.DefaultItems.Help />
            <MainMenu.Separator /><MainMenu.DefaultItems.ChangeCanvasBackground />
          </MainMenu>
        </Excalidraw>
        </Connectors>
        </StickyCanvas>
      </div>
      {!client.lookOnly && !client.alone && !offer && <DrawingSayLine onSay={saySo} />}
    </div>
  );
}

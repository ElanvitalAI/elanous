'use client';

// DESIGN-KEEPS-ITSELF — a drawing that is not saved yet is kept in this browser's own store (IndexedDB: a drawing with pictures is too large
// for localStorage), a moment after each edit and when the page goes away. It never writes to the project: saving stays a press of the person.
import { useCallback, useEffect, useRef, useState } from 'react';
import { atTheDoor } from '../outside-storage';
import { validateDesignBoard, type DesignBoard } from '../../../../../src/design/design-model';

export interface KeptDrawing { readonly board: DesignBoard; /** The saved version the edits began from. */ readonly base: string | null; readonly at: string }
export interface DrawingShelf { get(key: string): Promise<KeptDrawing | null>; put(key: string, drawing: KeptDrawing): Promise<void>; drop(key: string): Promise<void> }

const NAME = 'elanous-unsaved-drawings', STORE = 'drawings';

/** On somebody else's computer a drawing stays in the page only. */
const inThisPage = new Map<string, KeptDrawing>();
const pageShelf: DrawingShelf = { get: async (key) => inThisPage.get(key) ?? null, put: async (key, drawing) => { inThisPage.set(key, drawing); }, drop: async (key) => { inThisPage.delete(key); } };

/** The store of this browser; null where there is none (private windows of some browsers, a page drawn without a window). */
export function browserShelf(): DrawingShelf | null {
  if (atTheDoor()) return pageShelf;
  let factory: IDBFactory | undefined;
  try { factory = typeof window === 'undefined' ? undefined : window.indexedDB; } catch { return null; }
  if (!factory) return null;
  const db = new Promise<IDBDatabase>((resolve, reject) => {
    const open = factory.open(NAME, 1);
    open.onupgradeneeded = () => { open.result.createObjectStore(STORE); };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error ?? new Error('the store of this browser did not open'));
  });
  db.catch(() => {}); // each use says it again
  const use = <T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest): Promise<T> => db.then((open) => new Promise<T>((resolve, reject) => {
    const all = open.transaction(STORE, mode), asked = act(all.objectStore(STORE));
    all.oncomplete = () => resolve(asked.result as T);
    all.onerror = () => reject(all.error); all.onabort = () => reject(all.error);
  }));
  return {
    get: async (key) => (await use<KeptDrawing | undefined>('readonly', (store) => store.get(key))) ?? null,
    put: (key, drawing) => use('readwrite', (store) => store.put(drawing, key)),
    drop: (key) => use('readwrite', (store) => store.delete(key)),
  };
}

const revisionOf = (board: DesignBoard): string | null => (board as DesignBoard & { revision?: string }).revision ?? null;
const bare = (board: DesignBoard): string => { const { revision: _r, updatedAt: _u, ...own } = board as DesignBoard & { revision?: string }; return JSON.stringify(own); };
const SOON_MS = 700; // not-policy: a crash costs less than a second of work, typing does not write at every letter

/** `back`: the unsaved drawing is on the screen. `aside`: the saved one is, and the unsaved one can be brought. `newer`: like aside, because the saved one changed since. */
export type KeptState = 'back' | 'aside' | 'newer';

export function useKeptDrawing({ saved, board, unsaved, stored, shelf, show }: {
  readonly saved: DesignBoard; readonly board: DesignBoard;
  /** The board holds edits that are not in the project. */ readonly unsaved: boolean;
  /** The board on the screen was just written to the project. */ readonly stored: boolean;
  readonly shelf: DrawingShelf | null;
  /** Puts a board on the screen: with edits, or as it is saved. */ readonly show: (board: DesignBoard, edited: boolean) => void;
}): { readonly state: KeptState | null; readonly swap: () => void; readonly dismiss: () => void } {
  const key = `${saved.projectId}\n${saved.id}`, [state, setState] = useState<KeptState | null>(null);
  const found = useRef<KeptDrawing | null>(null), looked = useRef(false), now = useRef({ board, unsaved, base: revisionOf(saved) }), due = useRef<ReturnType<typeof setTimeout> | null>(null);
  now.current = { board, unsaved, base: revisionOf(board) ?? revisionOf(saved) };
  const showRef = useRef(show); showRef.current = show;

  const keep = useCallback((): void => {
    if (due.current) { clearTimeout(due.current); due.current = null; }
    if (!shelf || !looked.current || !now.current.unsaved) return;
    void shelf.put(key, { board: now.current.board, base: now.current.base, at: new Date().toISOString() }).catch(() => {}); // a full or closed store: the page still says «not saved»
  }, [shelf, key]);

  useEffect(() => {
    looked.current = false; found.current = null; setState(null);
    if (!shelf) return;
    let live = true;
    void shelf.get(key).catch(() => null).then((kept) => {
      if (!live) return;
      looked.current = true;
      const checked = kept ? validateDesignBoard(kept.board) : null;
      if (!kept || !checked?.ok || kept.board.id !== saved.id || bare(checked.board) === bare(saved)) { if (kept) void shelf.drop(key).catch(() => {}); if (now.current.unsaved) keep(); return; }
      found.current = { ...kept, board: { ...checked.board, ...(revisionOf(saved) ? { revision: revisionOf(saved) } : {}) } as DesignBoard };
      if (now.current.unsaved || kept.base !== revisionOf(saved)) { setState('newer'); return; } // the screen is not changed under the person's hands, nor over a newer saved version
      setState('back'); showRef.current(found.current.board, true);
    });
    return () => { live = false; };
  }, [shelf, key, saved, keep]);

  useEffect(() => {
    if (!unsaved) return;
    if (due.current) clearTimeout(due.current);
    due.current = setTimeout(keep, SOON_MS);
  }, [board, unsaved, keep]);
  useEffect(() => { if (stored && shelf) { if (due.current) { clearTimeout(due.current); due.current = null; } found.current = null; setState(null); void shelf.drop(key).catch(() => {}); } }, [stored, board, shelf, key]);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const leaving = (): void => { if (due.current) keep(); }, hidden = (): void => { if (document.visibilityState === 'hidden') leaving(); };
    window.addEventListener('pagehide', leaving); document.addEventListener('visibilitychange', hidden);
    return () => { window.removeEventListener('pagehide', leaving); document.removeEventListener('visibilitychange', hidden); leaving(); };
  }, [keep]);

  /** From the unsaved drawing to the saved one and back; nothing is thrown away while the page is open. */
  const swap = useCallback((): void => {
    if (state === 'back') {
      found.current = { board: now.current.board, base: now.current.base, at: new Date().toISOString() };
      if (due.current) { clearTimeout(due.current); due.current = null; }
      setState('aside'); showRef.current(saved, false);
    } else if (found.current) { setState('back'); showRef.current(found.current.board, true); }
  }, [state, saved]);
  /** The person goes on with what is on the screen; what was put aside is let go. */
  const dismiss = useCallback((): void => { if (state !== 'back') { found.current = null; if (!now.current.unsaved) void shelf?.drop(key).catch(() => {}); } setState(null); }, [state, shelf, key]);
  return { state, swap, dismiss };
}

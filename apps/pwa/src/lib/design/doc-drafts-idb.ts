// DOCS-EXCALIDRAW-DRAFT-SURVIVES — a drawing that is not in its file yet stays in this browser (IndexedDB: it can be far larger than what doc-drafts.ts
// keeps). A draft belongs to a project, a path and the version of the file it was started from: over another version it is never written.
import { atTheDoor } from '../outside-storage';
import { withProject } from './design-project';

export interface DrawingDraft {
  readonly key: string;
  readonly text: string;
  /** The file as it was when this was drawn. */
  readonly version: string;
  readonly at: number;
}
const BASE = 'elanous-drawing-drafts', STORE = 'drafts';
/** The same path in another project or space is another drawing. */
const start = (path: string): string => `${withProject('')}\n${path}\n`;

let opened: Promise<IDBDatabase> | undefined;
function base(): Promise<IDBDatabase> {
  return opened ??= new Promise<IDBDatabase>((done, fail) => {
    const asked = globalThis.indexedDB.open(BASE, 1);
    asked.onupgradeneeded = () => { asked.result.createObjectStore(STORE, { keyPath: 'key' }); };
    asked.onsuccess = () => { asked.result.onclose = () => { opened = undefined; }; done(asked.result); };
    asked.onerror = () => fail(asked.error);
  }).catch((error: unknown) => { opened = undefined; throw error; });
}
// One after another: a draft that was let go must not come back from a slower writing before it.
let last: Promise<unknown> = Promise.resolve();
function turn<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const next = last.then(async () => {
    const work = (await base()).transaction(STORE, mode);
    return new Promise<T>((done, fail) => {
      const asked = run(work.objectStore(STORE));
      work.oncomplete = () => done(asked.result);
      work.onerror = () => fail(work.error); work.onabort = () => fail(work.error);
    });
  });
  last = next.catch(() => undefined);
  return next;
}

/** Behind the outside door the computer may be somebody else's: a draft stays in the page only. */
const inThisPage = new Map<string, DrawingDraft>();

/** false = this browser could not keep it (full, or storage is off). */
export const keepDrawing = async (path: string, text: string, version: string): Promise<boolean> => {
  const draft: DrawingDraft = { key: `${start(path)}${version}`, text, version, at: Date.now() };
  if (atTheDoor()) { inThisPage.set(draft.key, draft); return true; }
  return turn('readwrite', (store) => store.put(draft)).then(() => true, () => false);
};

/** The drafts of a drawing, the newest first. */
export const drawingDrafts = (path: string): Promise<readonly DrawingDraft[]> =>
  (atTheDoor() ? Promise.resolve([...inThisPage.values()]) : turn<DrawingDraft[]>('readonly', (store) => store.getAll())).then((all) => all.filter((one) => one.key.startsWith(start(path))).sort((a, b) => b.at - a.at), () => []);

export const dropDrawing = async (path: string, version: string): Promise<void> => atTheDoor() ? void inThisPage.delete(`${start(path)}${version}`) : turn('readwrite', (store) => store.delete(`${start(path)}${version}`)).then(() => undefined, () => undefined);
/** The person closed the drawing and let everything go. */
export const dropDrawings = async (path: string): Promise<void> => { for (const one of await drawingDrafts(path)) await dropDrawing(path, one.version); };

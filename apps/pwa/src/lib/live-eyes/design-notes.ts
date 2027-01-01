// The open board owns its own persistence; the live conversation only holds a place and asks it to save or discard a note.
export interface NotePlace { readonly frameId: string; readonly layerId: string }
export interface LiveDesignNote extends NotePlace { readonly id: string; readonly text: string }
export interface DesignNotesBoard {
  place(): NotePlace | null;
  add(place: NotePlace, text: string): Promise<LiveDesignNote>;
  remove(id: string): Promise<void>;
}
export interface DesignNotesView { readonly notes: readonly LiveDesignNote[]; readonly needsPlace: boolean; readonly error: boolean }

let board: DesignNotesBoard | null = null;
let view: DesignNotesView = { notes: [], needsPlace: false, error: false };
const listeners = new Set<(view: DesignNotesView) => void>();
const publish = (next: DesignNotesView): void => { view = next; for (const listener of listeners) listener(view); };
let sequence = Promise.resolve();

export function registerDesignNotesBoard(next: DesignNotesBoard): () => void {
  board = next;
  publish({ notes: [], needsPlace: false, error: false });
  return () => { if (board === next) { board = null; publish({ notes: [], needsPlace: false, error: false }); } };
}
export function designNotesPlace(): { board: DesignNotesBoard; place: NotePlace | null } | null {
  return board ? { board, place: board.place() } : null;
}
export function subscribeDesignNotes(listener: (view: DesignNotesView) => void): () => void {
  listeners.add(listener); listener(view); return () => { listeners.delete(listener); };
}
export function saveDesignRemark(target: ReturnType<typeof designNotesPlace>, text: string): void {
  const sentence = text.trim();
  if (!target || !sentence || board !== target.board) return;
  if (/^(?:아니\s*)?(?:그건|그거|그것|마지막(?:\s*메모)?)(?:은|을|는|를)?\s*(?:빼|빼줘|빼\s*줘|지워|삭제해)[\s.!?]*$/u.test(sentence)) { discardLastDesignNote(); return; }
  if (!target.place) { publish({ ...view, needsPlace: true, error: false }); return; }
  const { board: owner, place } = target;
  sequence = sequence.then(async () => {
    if (board !== owner) return;
    try {
      const note = await owner.add(place, sentence);
      if (board === owner) publish({ notes: [...view.notes, note], needsPlace: false, error: false });
    } catch { if (board === owner) publish({ ...view, error: true }); }
  });
}
export function discardDesignNote(id: string): void {
  const owner = board;
  if (!owner) return;
  sequence = sequence.then(async () => {
    if (board !== owner || !view.notes.some((note) => note.id === id)) return;
    try {
      await owner.remove(id);
      if (board === owner) publish({ ...view, notes: view.notes.filter((note) => note.id !== id), error: false });
    } catch { if (board === owner) publish({ ...view, error: true }); }
  });
}
export function discardLastDesignNote(): void {
  // Resolve the last id after earlier saves have settled, not when the speech arrives.
  sequence = sequence.then(async () => {
    const owner = board, last = view.notes.at(-1);
    if (!owner || !last) return;
    try {
      await owner.remove(last.id);
      if (board === owner) publish({ ...view, notes: view.notes.filter((note) => note.id !== last.id), error: false });
    } catch { if (board === owner) publish({ ...view, error: true }); }
  });
}

// DRAW-INTO-THE-CHAT — the one call that opens the drawing sheet of the desktop and the browser, and gives back a picture. The sheet itself stands
// in the shell (components/draw/DrawHost.tsx), so the chat under it stays as it is. The drawing lies inside the PNG: opened again it can go on.
import { randomId } from '../random-id';

export interface DrawAsk {
  /** A picture to draw on, or a sketch made here before (it opens as it was drawn). None: an empty sheet. */
  readonly on?: { readonly picture: Blob; readonly name?: string };
  /** Shapes that stand on the sheet from the beginning. */
  readonly elements?: readonly unknown[];
  /** The picture was only just taken: it may go along with nothing drawn on it. */
  readonly fresh?: boolean;
  /** The person first picks a part of the window (of the screen, in a plain browser) and draws on that. */
  readonly area?: boolean;
}
export interface Drawn { readonly file: File }
export interface DrawJob { readonly id: string; readonly ask: DrawAsk; readonly done: (drawn: Drawn | null) => void }
/** The names say to the AI what it sees (src/boot/hand-drawn.ts). */
export const DRAWING_NAME = 'hand-drawing.png', MARKS_NAME = 'hand-marks.png', AREA_NAME = 'screen-part.png';

type Host = (job: DrawJob) => void;
const DOOR = '__elanousDraw';
type Doored = Window & { [DOOR]?: Host };
let busy = false;

/** The shell says that it can show a sheet. */
export function hostDrawings(host: Host): () => void {
  (window as Doored)[DOOR] = host;
  return () => { if ((window as Doored)[DOOR] === host) delete (window as Doored)[DOOR]; };
}
/** The chat may stand in a narrow part of the window (its own frame): the sheet then opens in the whole window. */
function host(): Host | null {
  try { const top = window.top as Doored | null; if (top?.[DOOR]) return top[DOOR]!; } catch { /* another site around us: ours is the outermost */ }
  return (window as Doored)[DOOR] ?? null;
}
export const canOpenDrawing = (): boolean => typeof window !== 'undefined' && host() !== null;

/** null: closed without attaching, or a sheet is open already. */
export async function openDrawing(ask: DrawAsk = {}): Promise<Drawn | null> {
  const show = typeof window === 'undefined' ? null : host();
  if (!show || busy) return null;
  busy = true;
  try {
    const drawn = await new Promise<Drawn | null>((done) => show({ id: randomId(), ask, done }));
    // Made in another frame, a file is not one of ours to the code that sends it.
    return drawn ? { file: new File([await drawn.file.arrayBuffer()], drawn.file.name, { type: drawn.file.type }) } : null;
  } finally { busy = false; }
}

/** Puts a file into the message box that is on the page, as if it were dropped there. false: there is none. */
export function attachDrawing(file: File): boolean {
  const box = [...document.querySelectorAll<HTMLTextAreaElement>('[data-hq-capture-chat] textarea')].find((one) => !one.disabled && one.getClientRects().length > 0);
  if (!box) return false;
  const given = new DataTransfer();
  given.items.add(file);
  for (const type of ['dragenter', 'dragover', 'drop']) box.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: given }));
  box.focus();
  return true;
}

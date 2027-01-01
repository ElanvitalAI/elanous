// CHAT-DRAWING — a drawing for a message: on empty paper, or on a picture. In the phone app its own editor opens over the page (Apple's pens); elsewhere the
// sheet of lib/draw. Both give finished pictures back, and nothing else happens: they wait in the message box like any file until the person sends it.
import { isDesktopUserAgent } from './desktop-menu-tree';
import { phoneDiary, switchedOff } from './phone-diary';
import type { AttachmentMeta } from './upload-attachment';

/** `area`: a part of the window is taken first (a computer only). */
export interface DrawAsk { readonly on?: { readonly picture: Blob; readonly name?: string }; readonly area?: boolean }
export interface Drawing { readonly files: readonly File[]; readonly send?: boolean }
type Sheet = { openDrawing(ask: DrawAsk): Promise<{ file: File } | null> };

/** The sheet for a computer. Its module is loaded on the press. */
const sheet: (() => Promise<Sheet>) | null = () => import('./draw/open-drawing');

interface FromPhone { readonly id: string; readonly send?: boolean; readonly pictures: readonly { readonly data: string; readonly kind: 'drawing' | 'marks' }[] | null }
type Wish = { act: 'draw'; id: string; picture?: string; name?: string } | { act: 'draw-over' };
type Phone = { webkit?: { messageHandlers?: { elanousPhone?: { postMessage(wish: Wish): void } } }; elanousDrawn?: (said: FromPhone) => boolean };
const phone = (): Phone => window as unknown as Phone;

/** The app marks its pages only when it has the editor. */
export const phoneDraws = (): boolean => typeof document !== 'undefined' && document.documentElement?.hasAttribute?.('data-phone-draw') === true
  && !!phone().webkit?.messageHandlers?.elanousPhone;
export const canDraw = (): boolean => !switchedOff('draw') && (phoneDraws() || sheet !== null);
/** A part of the window can be taken: the desktop app hands its own window over, a browser shows the system's picker. */
export const canTakeArea = (): boolean => !phoneDraws() && sheet !== null
  && (isDesktopUserAgent(navigator.userAgent) || typeof navigator.mediaDevices?.getDisplayMedia === 'function');

const START = { drawing: 'hand-drawing', marks: 'hand-marks' } as const;
/** The computer tells the AI by this name what it looks at. */
export const isDrawn = (name: string | undefined): boolean => /^hand-(?:drawing|marks)(?:-\d+)?\.png$/.test(name ?? '');
const kindOf = (name: string | undefined, otherwise: 'drawing' | 'marks'): 'drawing' | 'marks' => name?.startsWith(START.drawing) ? 'drawing' : otherwise;
/** The first free name, so that the pages of one message can be told apart. */
export function handName(kind: 'drawing' | 'marks', taken: ReadonlySet<string>): string {
  for (let n = 1; ; n++) { const name = `${START[kind]}${n > 1 ? `-${n}` : ''}.png`; if (!taken.has(name)) return name; }
}

const letters = async (picture: Blob): Promise<string> => {
  const bytes = new Uint8Array(await picture.arrayBuffer());
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
};
const bytesOf = (data: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0));

const waiting = new Map<string, { names: ReadonlySet<string>; on?: string; done: (drawing: Drawing | null) => void }>();
let late: ((drawing: Drawing) => void) | null = null, latest = 0;
function drawn(said: FromPhone): boolean {
  const asked = waiting.get(said.id);
  if (!asked && !late) return false;
  const taken = new Set(asked?.names ?? []);
  const files = (said.pictures ?? []).map(({ data, kind }, at) => {
    const name = handName(at === 0 ? kindOf(asked?.on, kind) : kind, taken);
    taken.add(name);
    return new File([bytesOf(data)], name, { type: 'image/png' });
  });
  waiting.delete(said.id);
  phoneDiary()?.end('draw', files.length ? 'done' : 'stopped');
  const drawing = files.length ? { files, ...(said.send ? { send: true } : {}) } : null;
  if (asked) asked.done(drawing); else if (drawing) late?.(drawing);
  return true;
}
/** A drawing that was begun before this page was loaded: the app was put away meanwhile and shows it again by itself. */
export function takeLateDrawings(take: (drawing: Drawing) => void): () => void {
  if (!phoneDraws()) return () => {};
  late = take; phone().elanousDrawn = drawn;
  return () => { if (late === take) late = null; };
}

/** null: closed without a drawing. `names`: those that already wait in this message. */
export async function openDrawing(ask: DrawAsk, names: ReadonlySet<string> = new Set()): Promise<Drawing | null> {
  if (!phoneDraws()) {
    const one = await (await sheet?.())?.openDrawing(ask);
    return one ? { files: [names.has(one.file.name) ? new File([one.file], handName(kindOf(one.file.name, 'marks'), names), { type: one.file.type }) : one.file] } : null;
  }
  const id = `draw-${Date.now()}-${++latest}`, picture = ask.on ? await letters(ask.on.picture) : undefined;
  phone().elanousDrawn = drawn;
  phoneDiary()?.begin('draw');
  return new Promise((done) => {
    waiting.set(id, { names, ...(ask.on?.name ? { on: ask.on.name } : {}), done });
    try { phone().webkit!.messageHandlers!.elanousPhone!.postMessage({ act: 'draw', id, ...(picture ? { picture } : {}), ...(ask.on?.name ? { name: ask.on.name } : {}) }); } catch { waiting.delete(id); done(null); }
  });
}
/** The message is gone: the app forgets the drawings it kept for changing them. */
export function drawingsSent(): void {
  if (phoneDraws()) try { phone().webkit!.messageHandlers!.elanousPhone!.postMessage({ act: 'draw-over' }); } catch { /* the app went away */ }
}

/** A waiting file that was drawn on: the one before it is kept until the message is sent. */
export interface Drawn extends AttachmentMeta { readonly before?: AttachmentMeta }
export const before = (one: AttachmentMeta): AttachmentMeta | undefined => (one as Drawn).before;
/** What a sent-up drawing changes in the row: it takes the place of the picture it was drawn on, else it comes last, its pages in their order. */
export interface DrawnPlace { readonly page: number; readonly instead?: string; readonly set: string }
const places = new WeakMap<AttachmentMeta, DrawnPlace>();
export function placeDrawn(row: readonly AttachmentMeta[], meta: AttachmentMeta, at: DrawnPlace): AttachmentMeta[] {
  const old = at.instead ? row.findIndex((one) => one.id === at.instead) : -1;
  const mine: Drawn = old >= 0 ? { ...meta, before: before(row[old]!) ?? row[old]! } : { ...meta };
  places.set(mine, at);
  if (old >= 0) return row.map((one, n) => n === old ? mine : one);
  // Pages go up side by side: the second may arrive before the first.
  const after = row.findIndex((one) => { const its = places.get(one); return its?.set === at.set && its.page > at.page; });
  return after < 0 ? [...row, mine] : [...row.slice(0, after), mine, ...row.slice(after)];
}
export const undrawn = (row: readonly AttachmentMeta[], id: string): AttachmentMeta[] => row.map((one) => one.id === id ? before(one) ?? one : one);
export function oneEarlier(row: readonly AttachmentMeta[], id: string): AttachmentMeta[] {
  const at = row.findIndex((one) => one.id === id);
  return at < 1 ? [...row] : [...row.slice(0, at - 1), row[at]!, row[at - 1]!, ...row.slice(at + 1)];
}

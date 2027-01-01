// LOOK-AT-THIS (내부 문서 `APP-CAPTURE` §이거 봐) — what the page and the desktop window say to each other, and where the card stands.
// The window takes the picture; the page keeps it in memory. Only `sendShared` (lib/share-into.ts) sends, after the person's press.
import { randomId } from './random-id';

/** The key or the menu was pressed. The page writes into `answer`: `take:<id>` = take a picture for this id · `done` = nothing to take. */
export const LOOK_EVENT = 'elanous:look';
/** The window's answer for one id: a picture, or why there is none. */
export const LOOK_PICTURE_EVENT = 'elanous:look-picture';
/** Our own button: held or pressed, and let go. */
export const LOOK_BUTTON_EVENT = 'elanous:look-button';
export type LookButtonStep = 'press' | 'release';
/** The browser fills the window and the card needs a place: the page that holds the browser writes `given` and makes it smaller, so that the
 *  website stays on the screen and in the pictures. Nobody answers = the browser steps aside as before. */
export const LOOK_ROOM_EVENT = 'elanous:look-room';
export type LookRoom = 'beside' | 'below';
export interface LookRoomAsk { readonly want: boolean; given?: LookRoom }
const ROOM = { width: 392, page: 560, height: '45vh' }; // not-policy: the card with its margins, and the least width a website keeps beside it
/** Beside the website where there is width for both, else under it. */
export const roomIn = (width: number): LookRoom => (width - ROOM.width >= ROOM.page ? 'beside' : 'below');
export const roomStyle = (room: LookRoom | null): { paddingRight?: number; paddingBottom?: string } | undefined => (room === 'beside' ? { paddingRight: ROOM.width } : room === 'below' ? { paddingBottom: ROOM.height } : undefined);
export const roomCard = (room: LookRoom): { right: number; bottom: number; maxHeight?: string } => ({ right: 16, bottom: 16, ...(room === 'below' ? { maxHeight: `calc(${ROOM.height} - 32px)` } : {}) });

export type LookWhy = 'private' | 'secret-page' | 'other-window' | 'too-big' | 'failed';
export interface Box { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export interface LookPicture { readonly id: string; readonly over: readonly Box[]; readonly file?: File; readonly why?: LookWhy; readonly view?: { readonly id: string; readonly title: string } }

const WHY: Readonly<Record<LookWhy, string>> = {
  private: 'A private window is never taken. You can still ask with words.',
  'secret-page': 'A screen with your keys is never taken. You can still ask with words.',
  'other-window': 'This app cannot yet read secret fields in another app’s window, so no picture is taken. You can still ask with words.',
  'too-big': 'The picture is too large to send. Make the window smaller and press again.',
  failed: 'The screen could not be taken. You can still ask with words.',
};
export const whyWords = (why: LookWhy): string => WHY[why];

const isBox = (box: unknown): box is Box => !!box && typeof box === 'object' && ['x', 'y', 'width', 'height'].every((key) => Number.isFinite((box as Record<string, unknown>)[key]));

/** Reads the window's answer. Anything else is no answer. The name says nothing about the screen. */
export function lookPictureOf(detail: unknown): LookPicture | null {
  const from = detail as { id?: unknown; over?: unknown; why?: unknown; file?: { mime?: unknown; base64?: unknown }; view?: { id?: unknown; title?: unknown } } | null;
  if (!from || typeof from.id !== 'string') return null;
  const over = Array.isArray(from.over) ? from.over.filter(isBox) : [];
  const { mime, base64 } = from.file ?? {};
  if ((mime === 'image/png' || mime === 'image/jpeg') && typeof base64 === 'string') {
    try {
      const file = new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], mime === 'image/png' ? 'screen.png' : 'screen.jpg', { type: mime });
      const view = from.view && typeof from.view.id === 'string' && /^\d{1,16}$/.test(from.view.id) && typeof from.view.title === 'string' && from.view.title.length <= 200 ? { id: from.view.id, title: from.view.title } : undefined;
      return { id: from.id, over, file, ...(view ? { view } : {}) };
    } catch { /* said below */ }
  }
  return { id: from.id, over, why: typeof from.why === 'string' && Object.hasOwn(WHY, from.why) ? from.why as LookWhy : 'failed' };
}

export const newLookId = (): string => `look-${randomId()}`.slice(0, 64);
/** Asks the desktop window for one picture of itself (apps/desktop/src/features/look). */
export function askForPicture(id: string): void { window.open(`elanous://look/${id}`, '_blank'); }

const GAP = 16; // the page's own margin
/** The corner of the page where nothing native stands in front of the card · null = there is none, so the browser has to step aside. */
export function freeCorner(page: { readonly width: number; readonly height: number }, card: { readonly width: number; readonly height: number }, over: readonly Box[]): { readonly left: number; readonly top: number } | null {
  const left = GAP, right = page.width - card.width - GAP, top = GAP, bottom = page.height - card.height - GAP;
  const free = (x: number, y: number): boolean => x >= 0 && y >= 0 && over.every((box) => x + card.width <= box.x || box.x + box.width <= x || y + card.height <= box.y || box.y + box.height <= y);
  for (const [x, y] of [[right, bottom], [left, bottom], [right, top], [left, top]] as const) if (free(x, y)) return { left: x, top: y };
  return null;
}

/** The chat box the person has in front of them, if there is one on this page. */
export const chatOnPage = (): boolean => [...document.querySelectorAll<HTMLElement>('[data-hq-capture-chat] textarea')].some((box) => box.getClientRects().length > 0);

/** The last answer of a saved chat, after the line the person sent. */
export function answerAfter(messages: readonly { readonly role: string; readonly content: string }[], sentAfter: number): string {
  const recent = messages.slice(sentAfter);
  let lastQuestion = -1;
  for (let i = recent.length - 1; i >= 0; i -= 1) if (recent[i]?.role === 'user') { lastQuestion = i; break; }
  return recent.slice(lastQuestion + 1).filter((message) => message.role === 'assistant' && message.content.trim()).at(-1)?.content.trim() ?? '';
}

// CAPTURE-THEN-DRAW — the picture a part is taken from: our own window in the app (its password and code fields are black already,
// apps/desktop/src/features/look), and what the person picks in the system's own window in a plain browser.
import { isDesktopUserAgent } from '../desktop-menu-tree';
import { askForPicture, LOOK_PICTURE_EVENT, lookPictureOf, newLookId } from '../look-at-this';

const WAIT_MS = 6000; // not-policy: the window has answered by then, or it will not
export type Taken = { readonly picture: Blob } | { readonly why: 'closed' | 'secret-page' | 'failed' };

function ofWindow(): Promise<Taken> {
  const id = newLookId();
  return new Promise((done) => {
    const over = (taken: Taken): void => { clearTimeout(late); window.removeEventListener(LOOK_PICTURE_EVENT, hear); done(taken); };
    const hear = (event: Event): void => {
      const came = lookPictureOf((event as CustomEvent<unknown>).detail);
      if (came?.id === id) over(came.file ? { picture: came.file } : { why: came.why === 'secret-page' ? 'secret-page' : 'failed' });
    };
    const late = setTimeout(() => over({ why: 'failed' }), WAIT_MS); // wait-reason: a window that gives no picture must not keep the person waiting
    window.addEventListener(LOOK_PICTURE_EVENT, hear);
    askForPicture(id);
  });
}

async function ofScreen(): Promise<Taken> {
  let stream: MediaStream;
  try { stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }); } catch (error) { return { why: (error as Error).name === 'NotAllowedError' ? 'closed' : 'failed' }; }
  try {
    const film = document.createElement('video');
    film.srcObject = stream; film.muted = true;
    await film.play();
    const paper = document.createElement('canvas');
    paper.width = film.videoWidth; paper.height = film.videoHeight;
    paper.getContext('2d')!.drawImage(film, 0, 0);
    const picture = await new Promise<Blob | null>((done) => paper.toBlob(done, 'image/png'));
    return picture ? { picture } : { why: 'failed' };
  } catch { return { why: 'failed' }; } finally { for (const track of stream.getTracks()) track.stop(); }
}
export const takePicture = (): Promise<Taken> => (isDesktopUserAgent(navigator.userAgent) ? ofWindow() : ofScreen());

export interface Part { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
/** The rectangle between two points of the shown picture, in the picture's own pixels; null when it is only a press. */
export function partOf(from: { readonly x: number; readonly y: number }, to: { readonly x: number; readonly y: number }, shown: Part, real: { readonly width: number; readonly height: number }): Part | null {
  const inside = (n: number, start: number, size: number): number => Math.min(size, Math.max(0, n - start));
  const [ax, bx] = [inside(from.x, shown.x, shown.width), inside(to.x, shown.x, shown.width)].sort((a, b) => a - b) as [number, number];
  const [ay, by] = [inside(from.y, shown.y, shown.height), inside(to.y, shown.y, shown.height)].sort((a, b) => a - b) as [number, number];
  const LEAST = 8; // not-policy: less than this on the screen was a press, not a rectangle
  if (bx - ax < LEAST || by - ay < LEAST) return null;
  const wide = real.width / shown.width, high = real.height / shown.height;
  return { x: Math.round(ax * wide), y: Math.round(ay * high), width: Math.round((bx - ax) * wide), height: Math.round((by - ay) * high) };
}
export async function cut(picture: Blob, part: Part): Promise<Blob> {
  const seen = await createImageBitmap(picture, part.x, part.y, part.width, part.height), paper = document.createElement('canvas');
  paper.width = part.width; paper.height = part.height;
  paper.getContext('2d')!.drawImage(seen, 0, 0);
  seen.close();
  return new Promise((done, no) => paper.toBlob((blob) => (blob ? done(blob) : no(new Error('no picture'))), 'image/png'));
}

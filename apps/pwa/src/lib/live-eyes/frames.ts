// LIVE-EYES-TALK — the pictures of a live talk. Each one is taken by the desktop window the way «Look at This» takes its one picture, with
// passwords, codes and cards black (apps/desktop/src/features/look). A window that gives none sends a grey plate, so the service cannot go on
// from an old picture. The source is one function: another chosen window can take its place later.
import { askForPicture, LOOK_PICTURE_EVENT, lookPictureOf, type LookWhy } from '../look-at-this';
import { randomId } from '../random-id';

/** The mark of a picture of a live talk: the desktop window takes it without touching the keys and the front window. */
export const LIVE_ID = 'live-';
export type Seen = { readonly file: File; readonly view?: { readonly id: string; readonly title: string } } | { readonly why: LookWhy };
export type Source = () => Promise<Seen>;
const ANSWER_MS = 4000; // not-policy: a window that does not answer in this time shows nothing

export const ownWindow: Source = () => new Promise((done) => {
  const id = `${LIVE_ID}${randomId()}`.slice(0, 64);
  const finish = (seen: Seen): void => { clearTimeout(late); window.removeEventListener(LOOK_PICTURE_EVENT, came); done(seen); };
  const came = (event: Event): void => { const got = lookPictureOf((event as CustomEvent<unknown>).detail); if (got?.id === id) finish(got.file ? { file: got.file, ...(got.view ? { view: got.view } : {}) } : { why: got.why ?? 'failed' }); };
  const late = setTimeout(() => finish({ why: 'failed' }), ANSWER_MS); // wait-reason: the desktop window takes the picture; one that is busy must not hold up the next one
  window.addEventListener(LOOK_PICTURE_EVENT, came);
  askForPicture(id);
});

const EDGE = 1600; // not-policy: the service makes pictures smaller anyway; small print goes by the sharp one
export interface Frames { readonly track: MediaStreamTrack; /** The last picture that left, as sharp as it was taken. */ last(): File | null; pause(on: boolean): void; stop(): void }

/** Pictures one after the other; the next is asked for only when the last one is there. */
export function startFrames(source: Source, everyMs: number, changed: (seen: Seen | 'paused', preview?: string) => void): Frames {
  const canvas = document.createElement('canvas'); canvas.width = 1280; canvas.height = 720;
  const paint = canvas.getContext('2d')!;
  const stream = canvas.captureStream(0), track = stream.getVideoTracks()[0]!;
  if ('contentHint' in track) track.contentHint = 'text';
  let last: File | null = null, on = true, paused = false, generation = 0, timer: ReturnType<typeof setTimeout> | undefined;
  const retry = (): void => { if (on) timer = setTimeout(() => { void round(); }, 0); }; // wait-reason: discard a capture from before a pause and request a fresh one
  const out = (): void => (track as MediaStreamTrack & { requestFrame?(): void }).requestFrame?.();
  const grey = (send = true): void => { last = null; paint.fillStyle = '#8b95a1'; paint.fillRect(0, 0, canvas.width, canvas.height); if (send) out(); };
  const round = async (): Promise<void> => {
    const began = Date.now(), started = generation;
    if (!paused) {
      const seen = await source().catch((): Seen => ({ why: 'failed' }));
      if (!on) return;
      if (started !== generation) { retry(); return; }
      if ('why' in seen) { grey(); if (!paused) changed(seen); }
      else {
        try {
          const picture = await createImageBitmap(seen.file), over = Math.max(1, Math.max(picture.width, picture.height) / EDGE);
          if (!on) { picture.close(); return; }
          if (started !== generation) { picture.close(); retry(); return; }
          // Even numbers: the video encoder wants them.
          const width = Math.round(picture.width / over / 2) * 2, height = Math.round(picture.height / over / 2) * 2;
          if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
          if (paused) grey();
          else { paint.drawImage(picture, 0, 0, width, height); const preview = canvas.toDataURL('image/png'); last = seen.file; out(); changed(seen, preview); }
          picture.close();
        } catch { if (!on) return; if (started !== generation) { retry(); return; } grey(); if (!paused) changed({ why: 'failed' }); }
      }
    }
    if (on) timer = setTimeout(() => { void round(); }, Math.max(0, everyMs - (Date.now() - began))); // wait-reason: the pace of the pictures, from the policy file
  };
  void round();
  return { track, last: () => last, pause(now) { if (paused === now || !on) return; if (paused !== now) generation++; paused = now; if (now) { grey(false); changed('paused'); } }, stop() { on = false; clearTimeout(timer); last = null; track.stop(); } };
}

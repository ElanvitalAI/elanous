// One picture the person was looking at in the chat, on one screen of the house, until he takes it down (ANSWER-ON-A-NEAR-SCREEN).
// Only the owner's own page reaches this (house-devices.ts). The picture comes from that page, drawn anew there as a JPEG: what stands on the screen is
// what he pressed on, and nothing hidden in the file goes along. It lives in memory only; no log and no notice names it.
import type { Device } from './device-list.js';

export const PICTURE_MOST = 700_000; // not-policy: letters of one JPEG as text; an Apple screen takes 1 MB in one message
const JPEG = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/u, NAME = /^[\w-]{1,64}$/u;
export type ShowAnswer = 'shown' | 'asleep' | 'confirmation' | 'not-allowed' | 'resting';

const takes = (d: Device): boolean => !d.outside && ['lg', 'samsung', 'appletv'].includes(d.kind) && d.may.includes('see') && d.answers;

export function createShowAnswer(o: {
  /** The devices that have a line now. */ readonly here: () => readonly Device[];
  /** One message to a device, whatever it may read. False: it is not here. */ readonly tell: (device: string, m: Record<string, unknown>) => boolean;
  /** All screens rest. */ readonly paused?: () => boolean;
}) {
  const shown = new Map<string, string>();
  const screens = (): Device[] => o.here().filter(takes);
  const end = (screen: string): boolean => { o.tell(screen, { k: 'show' }); return shown.delete(screen); };
  return {
    /** The screens that can take a picture now, and the id of the one that stands there. */
    screens: () => screens().map(({ id, name, shared }) => ({ id, name, shared, ...(shown.has(id) ? { shows: shown.get(id)! } : {}) })),
    show(screen: string, picture: { readonly id: string; readonly src: string }, confirmed: boolean): ShowAnswer {
      const device = screens().find((d) => d.id === screen);
      if (!device) return 'asleep';
      if (o.paused?.()) return 'resting';
      if (!NAME.test(picture.id) || picture.src.length > PICTURE_MOST || !JPEG.test(picture.src)) return 'not-allowed';
      if (device.shared && !confirmed) return 'confirmation';
      if (!o.tell(screen, { k: 'show', picture: picture.src })) return 'asleep';
      shown.set(screen, picture.id);
      return 'shown';
    },
    /** Only what stands there: a late press does not take down the picture that came after it. */
    takeDown: (screen: string, id: string): boolean => shown.get(screen) === id && end(screen),
    /** A new line begins with an empty glass. */ back: (screen: string): void => { shown.delete(screen); },
    /** A screen that went away, or may no longer show answers, forgets; a rest takes everything down. */
    looked(): void {
      if (!shown.size) return;
      const still = o.paused?.() ? new Set<string>() : new Set(screens().map((d) => d.id));
      for (const id of [...shown.keys()]) if (!still.has(id)) end(id);
    },
  };
}

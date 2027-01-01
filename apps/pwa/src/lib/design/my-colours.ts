// The colours a person kept, and the pipette that reads any point of the screen. One place for the drawing board, the chat and the app menu.
import { readColour } from '../../../../../src/design/colour-kit';

const KEY = 'elanous.design.my-colours.v1', MOST = 36; // not-policy: three rows of the panel
export const COLOUR_PICKED_EVENT = 'elanous:colour-picked'; // the app menu «Pick a Colour» says it (apps/desktop/src/features/colour-pick)

export function myColours(): readonly string[] {
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(kept) ? [...new Set(kept.map((one) => (typeof one === 'string' ? readColour(one) : null)).filter((one): one is string => one !== null))].slice(0, MOST) : [];
  } catch { return []; }
}
function keep(colours: readonly string[]): readonly string[] {
  try { window.localStorage.setItem(KEY, JSON.stringify(colours)); } catch { /* no room or no storage: they stay for this page only */ }
  return colours;
}
export const keepColour = (hex: string): readonly string[] => { const one = readColour(hex); return one ? keep([one, ...myColours().filter((old) => old !== one)].slice(0, MOST)) : myColours(); };
export const dropColour = (hex: string): readonly string[] => keep(myColours().filter((old) => old !== readColour(hex)));

type Dropper = new () => { open(): Promise<{ sRGBHex: string }> };
export const canPickFromScreen = (): boolean => typeof window !== 'undefined' && typeof (window as unknown as { EyeDropper?: Dropper }).EyeDropper === 'function';
/** null: the person pressed Escape. Only a press starts it, and only the one colour comes back, never the picture under it. */
export async function pickFromScreen(): Promise<string | null> {
  const Pipette = (window as unknown as { EyeDropper?: Dropper }).EyeDropper;
  if (!Pipette) return null;
  try { return readColour((await new Pipette().open()).sRGBHex); } catch (error) { if ((error as { name?: string } | null)?.name === 'AbortError') return null; throw error; }
}

import type { Rect, ScreenFrame } from './screen-ledger-policy.js';

/** What this file needs of a masked screen, spelled out here so it depends on no desktop source. */
interface MaskedScreen {
  readonly blocked: boolean;
  readonly masked: readonly { readonly rect: Rect }[];
  readonly frame: ScreenFrame;
}

/** A visible response is evidence of progress, not proof of the task's semantic goal. */
export interface ScreenStepVerification {
  status: 'changed' | 'unchanged' | 'unavailable';
  comparedPixels: number;
  changedPixels: number;
}

export const unavailableScreenStep = (): ScreenStepVerification =>
  ({ status: 'unavailable', comparedPixels: 0, changedPixels: 0 });

/** Compare only pixels visible in BOTH captures. Mask changes cannot manufacture progress. */
export function verifyScreenStep(before: MaskedScreen, after: MaskedScreen): ScreenStepVerification {
  const a = before.frame, b = after.frame;
  const valid = (f: typeof a) => Number.isSafeInteger(f.width) && Number.isSafeInteger(f.height)
    && f.width > 0 && f.height > 0 && f.pixels.length === f.width * f.height * 4;
  if (before.blocked || after.blocked || !a.app || a.app !== b.app || !valid(a) || !valid(b))
    return unavailableScreenStep();
  if (a.windowId !== b.windowId) {
    // A known new foreground window of the same app is a response; missing identity is not evidence.
    if (!a.windowId || !b.windowId) return unavailableScreenStep();
    return { status: 'changed', comparedPixels: 0, changedPixels: 0 };
  }
  if (JSON.stringify(a.inputGeometry) !== JSON.stringify(b.inputGeometry)
    || a.width !== b.width || a.height !== b.height) return unavailableScreenStep();
  const masks = [...before.masked, ...after.masked];
  let comparedPixels = 0, changedPixels = 0;
  for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) {
    if (masks.some(({ rect: [x0, y0, x1, y1] }) => x >= x0 && x < x1 && y >= y0 && y < y1)) continue;
    comparedPixels++;
    const i = (y * a.width + x) * 4;
    if (a.pixels[i] !== b.pixels[i] || a.pixels[i + 1] !== b.pixels[i + 1]
      || a.pixels[i + 2] !== b.pixels[i + 2]) changedPixels++;
  }
  return { status: !comparedPixels ? 'unavailable' : changedPixels ? 'changed' : 'unchanged', comparedPixels, changedPixels };
}

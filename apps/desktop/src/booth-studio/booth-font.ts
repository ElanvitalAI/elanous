import type { TextPolicy } from './panel-text.js';

/** Wait only briefly: a missing or unreadable local face must never block the studio. */
export async function waitForBoothFont(fonts: Pick<FontFaceSet, 'load'>, policy: TextPolicy): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve().then((): Promise<FontFace[]> => fonts.load(`${policy.titleWeight} ${policy.fontMinPx}px '${policy.fontFamilies[0]}'`)),
      new Promise<void>((resolve: () => void): void => { timer = setTimeout(resolve, policy.fontLoadTimeoutMs); }), // the longest the window waits for its font
    ]);
  } catch { /* CSS falls back to the remaining families. */ }
  finally { if (timer !== undefined) clearTimeout(timer); }
}

// DESKTOP-SIDE-PANEL-WORK (대표 12-06 18:0x «오른쪽이 작업대인가?») — the desktop's two words, said once on the first screen:
// the centre is the Workbench (the cell grid: the chat cell where organ tiles bloom ⊕ terminal cells) and the right is the
// Side panel (Browser · Files · Work). Shown once per install (localStorage), dismissable. Product text is English.

export const WORKBENCH_HINT = 'Centre = your workbench · Right = tools and work status';
export const WORKBENCH_HINT_KEY = 'elanous.desktop.workbenchHintSeen';

type HintStorage = Pick<Storage, 'getItem' | 'setItem'>;

/**
 * Whether to show the hint now — true only the first time; that first look is remembered at once, so it never comes back
 * (dismissing only hides it sooner). No storage (private mode) = not shown: a hint that returns on every load is noise.
 */
export function takeWorkbenchHint(storage: HintStorage | null): boolean {
  if (!storage) return false;
  try {
    if (storage.getItem(WORKBENCH_HINT_KEY)) return false;
    storage.setItem(WORKBENCH_HINT_KEY, '1');
    return true;
  } catch { return false; }
}

// kit/recipe-book/live — RECIPE-REACH: the recipe line every actor's next input carries, from the saved fed snapshot
// (eln fed snapshot → <snapshots>/latest.json) ⊕ the door's own text. Fail-open: an unreadable snapshot / book → the door line or ''.
import { recipeReachLine, snapshotSignals, type LiveSignal } from './index.js';

/** The live signals now (fed snapshot top blocker ⊕ anomaly rules) · [] when unread. */
export function liveSignals(dir?: string): LiveSignal[] {
  try {
    const d = dir ?? (require('../../fed-observe/fed-observe-cli.js') as typeof import('../../fed-observe/fed-observe-cli.js')).snapshotDir();
    return snapshotSignals(d);
  } catch { return []; }
}

/** The reach line for a door: recipes for the live signals ⊕ `text` · none → the door line when `door`. */
export function liveRecipeReachLine(o: { text?: string; door?: boolean; dir?: string } = {}): string {
  return recipeReachLine(liveSignals(o.dir), { ...(o.text !== undefined ? { text: o.text } : {}), ...(o.door ? { door: true } : {}) });
}

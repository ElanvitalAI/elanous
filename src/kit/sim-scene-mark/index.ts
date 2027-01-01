// SCENE-HAS-NO-REVIEW-WINDOW: one mark for «a sim scene is running now», set by the sim kernel and read by product
// policy loaders that would otherwise read a wall-clock window (land-review-hold absence delegation). Imports nothing.

const MARK = Symbol.for('elanous.sim-scene');
const marks = globalThis as Record<symbol, unknown>;

/** True while the sim kernel runs a scene. */
export function inSimScene(): boolean {
  return Number(marks[MARK] ?? 0) > 0;
}

/** Run one scene with the mark set (nested runs count up and down). */
export async function withSimSceneMark<T>(run: () => Promise<T>): Promise<T> {
  marks[MARK] = Number(marks[MARK] ?? 0) + 1;
  try { return await run(); } finally { marks[MARK] = Math.max(0, Number(marks[MARK] ?? 1) - 1); }
}

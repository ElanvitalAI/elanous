import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { simWorldScenarios as recoveryScenes } from './goal-elan-gap-judge-butler-01a155674f8a7caa-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-A158D73D50278A2C20C27364-PROOF',
  title: 'Recovery moves review waiting and preserves unrelated work',
  async run(ctx) {
    const events: Array<{ kind: string; data: Readonly<Record<string, unknown>> | undefined }> = [];
    const recorder = { ...ctx.recorder, event(kind: string, data?: Readonly<Record<string, unknown>>) {
      events.push({ kind, data });
      ctx.recorder.event(kind, data);
    } };
    const scene = recoveryScenes.find(row => row.id === 'GOAL-ELAN-GAP-JUDGE-BUTLER-01A155674F8A7CAA-PROOF');
    if (!scene) return { ok: false, diff: 'Recovery scene is missing' };
    // This cell pins the historically failing seed regardless of the outer SimKit seed.
    const result = await scene.run({ ...ctx, seed: 2, recorder });
    if (!result.ok) return result;
    try {
      deepStrictEqual(events.filter(e => e.kind === 'review-recovery.missing').map(e => e.data), [
        { mode: 'pinned', waiting: 9, organ: 'review-loop-recovery' },
      ]);
      deepStrictEqual(events.filter(e => e.kind === 'review-recovery.refired').map(e => e.data), [
        { mode: 'incident', before: 9, after: 8, started: [51200] },
        { mode: 'synthetic', before: 11, after: 10, started: [51200] },
      ]);
      deepStrictEqual(events.filter(e => e.kind === 'review-recovery.unrelated-pr').map(e => e.data), [
        { mode: 'incident', pr: 99999, intact: true },
        { mode: 'synthetic', pr: 99999, intact: true },
      ]);
      strictEqual(result.ok, true);
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) };
    }
  },
}];

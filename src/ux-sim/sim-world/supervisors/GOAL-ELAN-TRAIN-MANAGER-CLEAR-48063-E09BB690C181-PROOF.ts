// SIM-WORLD supervisors · GOAL-ELAN-TRAIN-MANAGER-CLEAR-48063-E09BB690C181-PROOF:
// Review of #48063 found that the `script` fault only lost the reply of a script that had already succeeded. This proof runs the
// #48063 proof (Parallels deploy scene and train admission of the repaired green head). It also requires the deploy scene to
// record a script that really failed: a plain error with no transient text, followed by a restore to the suspended base snapshot.
import assert from 'node:assert/strict';
import { simWorldScenarios as repair } from './GOAL-LAND-REPAIR-48063-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ELAN-TRAIN-MANAGER-CLEAR-48063-E09BB690C181-PROOF',
  title: 'A real guest script failure restores the snapshot and the repaired #48063 head still boards the train',
  async run(ctx) {
    const restores: Record<string, unknown>[] = [];
    const recorder = Object.create(ctx.recorder) as typeof ctx.recorder;
    Object.defineProperty(recorder, 'event', {
      value(kind: string, data?: Readonly<Record<string, unknown>>) {
        if (kind === 'ops.prl-restore' && data) restores.push({ ...data });
        ctx.recorder.event(kind, data);
      },
    });
    const result = await repair.find(s => s.id === 'GOAL-LAND-REPAIR-48063-PROOF')!.run({ ...ctx, recorder });
    if (!result.ok) return result;
    assert.deepEqual(restores.map(r => r.fault), ['timeout', 'denied', 'script', 'script-lost', 'exhausted']);
    assert.deepEqual(restores.find(r => r.fault === 'script'), { fault: 'script', error: 'guest script', state: 'suspended' });
    return { ok: true };
  },
}];

import { expect, test } from 'bun:test';
import { simWorldScenarios } from './sim-world/supervisors/goal-land-repair-67183-proof.js';

test('PR 67183 proof: a release board opens as the drawing', async () => {
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual(['GOAL-LAND-REPAIR-67183-PROOF']);
  expect(await simWorldScenarios[0]!.run({ recorder: { event() {} } } as never)).toEqual({ ok: true });
});

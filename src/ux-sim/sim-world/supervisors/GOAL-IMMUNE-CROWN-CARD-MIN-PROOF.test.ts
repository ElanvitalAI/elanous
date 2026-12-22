import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-IMMUNE-CROWN-CARD-MIN-PROOF.js';

for (const scene of simWorldScenarios) {
  test('supervisors/' + scene.id, async () => {
    expect(await scene.run({} as SimWorldScenarioContext)).toEqual({ ok: true });
  });
}

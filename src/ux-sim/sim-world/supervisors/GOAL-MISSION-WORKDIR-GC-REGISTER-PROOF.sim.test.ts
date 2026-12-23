import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-MISSION-WORKDIR-GC-REGISTER-PROOF.js';

for (const scene of simWorldScenarios) {
  test(scene.id, async () => {
    expect(await scene.run({} as never)).toEqual({ ok: true });
  }, 30_000);
}

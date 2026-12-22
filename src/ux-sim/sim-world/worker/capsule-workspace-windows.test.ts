import { test, expect } from 'bun:test';
import { simWorldScenarios } from './GOAL-CAPSULE-WORKSPACE-WINDOWS-PROOF.js';
for (const scene of simWorldScenarios) test(scene.id, async () => {
  expect(await scene.run({} as never)).toEqual({ ok: true });
});

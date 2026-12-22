import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-CAPSULE-WORKTREE-BASE-SYNC-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';
for (const scene of simWorldScenarios) test(scene.id, async () => {
  expect(await scene.run({} as SimWorldScenarioContext)).toEqual({ ok: true });
}, 30000);

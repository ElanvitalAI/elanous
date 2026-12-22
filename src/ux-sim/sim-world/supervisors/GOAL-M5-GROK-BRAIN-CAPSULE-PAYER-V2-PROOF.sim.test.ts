import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-M5-GROK-BRAIN-CAPSULE-PAYER-V2-PROOF.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const ctx = { universeRoot: tmpdir(), recorder: { event() {} } };
  expect(await scene.run(ctx as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
}, 90_000);

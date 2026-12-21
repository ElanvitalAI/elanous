import { applyStageSlotsOverrides } from '../../../kit/stage-slots/knob.js';
import { liveStageSlotsPolicy } from '../../../kit/stage-slots/live.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-STAGE-SLOTS-RUNTIME-OVERRIDE-DOOR-PROOF.js';

const scenario = simWorldScenarios[0]!;
test(scenario.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'override-scene-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await scenario.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('a temporary floor respects a lower phase ceiling', () => {
  const policy = liveStageSlotsPolicy();
  const base = policy.stages.test!;
  const row = { actor: 'OP', stage: 'test', reason: 'refill', floor: base.ceiling,
    at: new Date(0).toISOString(), expiresAt: new Date(1000).toISOString() };
  const active = applyStageSlotsOverrides(policy, [row], new Date(0), { test: base.floor + 1 });
  expect(active.stages.test!.floor).toBe(base.floor + 1);
});

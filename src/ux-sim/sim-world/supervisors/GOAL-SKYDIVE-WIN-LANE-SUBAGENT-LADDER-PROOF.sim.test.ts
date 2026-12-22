import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSkydiveRun } from '../../../rtcu/skydive-lane.js';
import { exercise, simWorldScenarios } from './GOAL-SKYDIVE-WIN-LANE-SUBAGENT-LADDER-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

async function isolated(body: (ctx: SimWorldScenarioContext) => Promise<unknown>) {
  const universeRoot = mkdtempSync(join(tmpdir(), 'skydive-proof-'));
  try { return await body({ universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}
for (const scene of simWorldScenarios) test(scene.title, () => isolated(async ctx => {
  expect(await scene.run(ctx)).toEqual({ ok: true });
}));
for (const mode of ['stop', 'unknown', 'denied', 'verify-failed'] as const)
  test(`stops without replay: ${mode}`, () => isolated(ctx => exercise(ctx, mode)));

test('invalid planner output never enters the device queue', async () => {
  const input = { id: 'invalid', task: 'Fill the form', os: 'windows' as const };
  for (const lines of [[], [''], Array(65).fill('click 1 2')]) {
    await expect(createSkydiveRun(input, { plan: async () => lines, verify: async () => true })).rejects.toThrow('Invalid screen plan');
  }
});

test('mutation: bypassing device OS routing makes the same happy scene RED', () => isolated(async ctx => {
  const mutant: typeof createSkydiveRun = async (...args) => {
    const run = await createSkydiveRun(...args);
    return { ...run, pull: worker => run.pull({ ...worker, tags: ['os:windows'] }) };
  };
  await expect(exercise(ctx, 'happy', mutant)).rejects.toThrow();
}));

import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createOfficeRolloutEntry, validateRolloutPlan } from '../../../domains/office-rollout-card';
import { simWorldScenarios } from './office-rollout-admin-card';
const expectations = JSON.parse(readFileSync(new URL('../../worlds/expect/desktop/office-rollout-admin-card.json', import.meta.url), 'utf8'));
for (const scene of simWorldScenarios) test(scene.id, async () => {
  expect(expectations.entries[`desktop/${scene.id}`].expect).toBe('green');
  expect(await scene.run({ recorder: { event() {} } } as never)).toEqual({ ok: true });
});
for (const seed of [1, 2, 3]) test(`proof scene seed ${seed}`, async () => {
  const scene = simWorldScenarios.find(s => s.id === 'GOAL-OFFICE-ROLLOUT-ADMIN-CARD-PROOF')!;
  expect(await scene.run({ seed, recorder: { event() {} } } as never)).toEqual({ ok: true });
});
test('invalid plans and unknown plan actions cannot start a rollout', async () => {
  expect(() => validateRolloutPlan({ targets: [] })).toThrow();
  const entry = createOfficeRolloutEntry({ readPlan: async () => { throw new Error('unavailable'); }, startOnce: async () => { throw new Error('must not start'); } });
  await expect(entry.preview()).rejects.toThrow('unavailable');
  await expect(entry.decide('unknown', 'start')).rejects.toThrow('preview again');
});

test('plan revisions cannot reuse an approved id, and an ambiguous start is not retried', async () => {
  const plan = { id: '00000000-0000-4000-8000-000000000002', targets: [{ handle: 'fixture-target', reachable: true }], expectedMinutes: 1, humanSteps: [] };
  let calls = 0;
  const entry = createOfficeRolloutEntry({ readPlan: async () => plan, startOnce: async () => { calls++; throw new Error('lost response'); } });
  await entry.preview();
  await expect(entry.decide(plan.id, 'start')).rejects.toThrow('lost response');
  await expect(entry.decide(plan.id, 'start')).rejects.toThrow('lost response');
  expect(calls).toBe(1);
  plan.expectedMinutes++;
  await expect(entry.preview()).rejects.toThrow('new plan id');
});

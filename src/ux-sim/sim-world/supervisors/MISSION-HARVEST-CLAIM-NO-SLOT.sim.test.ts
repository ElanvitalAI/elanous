import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './mission-harvest-claim-slot-dedup.js';

const id = 'MISSION-HARVEST-CLAIM-NO-SLOT';
test(`supervisors/${id}`, async () => {
  const scene = simWorldScenarios.find(s => s.id === id)!;
  const recorder = { event(name: string, data: unknown) { console.log(name, JSON.stringify(data)); } };
  expect(await scene.run({ universeRoot: tmpdir(), seed: 1, recorder } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
});

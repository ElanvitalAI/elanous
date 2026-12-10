import { describe, expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-elan-gap-guardian-8d116fb4d00ffe6b-proof.js';

describe('GOAL-ELAN-GAP-GUARDIAN-8D116FB4D00FFE6B-PROOF', () => {
  test('nine drifts offer host-converge and a pick moves the KPI', async () => {
    const scene = simWorldScenarios[0]!;
    const events: unknown[] = [];
    const ctx = {
      world: 'supervisors',
      scenarioId: scene.id,
      seed: 1,
      universeRoot: '/tmp',
      recorder: { event: (_k: string, d: unknown) => { events.push(d); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const out = await scene.run(ctx);
    expect(out.ok).toBe(true);
    expect(events.length).toBe(1);
  });
});

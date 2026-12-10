import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { observeMissingLabel, simWorldScenarios } from './pr-label-missing-nonblocking.js';

const SEEDS = [1, 2, 3] as const;

test('PR-LABEL-MISSING-NONBLOCKING opens a draft with no labels across three seeds', async () => {
  const direct = await observeMissingLabel();
  expect(direct.opened).toBe(true);
  expect(direct.number).toBe(44870);
  expect(direct.outsideHeld).toBe(true);
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual(['PR-LABEL-MISSING-NONBLOCKING']);
  for (const seed of SEEDS) {
    const events: Array<{ kind: string; data: unknown }> = [];
    const ctx = {
      world: 'supervisors',
      scenarioId: 'PR-LABEL-MISSING-NONBLOCKING',
      seed,
      engine: 'legacy',
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events[0]?.kind).toBe('pr-label-missing');
  }
});

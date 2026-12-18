import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { saveWhileBusy, simWorldScenarios } from './atelier-byok-keys.js';
import type { SimWorldScenarioContext } from '../types.js';

test('both BYOK scenes complete across all seeds', async () => {
  const pack = readFileSync('src/ux-sim/worlds/packs/desktop/atelier-byok-keys.yaml', 'utf8');
  const expected = JSON.parse(readFileSync('src/ux-sim/worlds/expect/desktop/atelier-byok-keys.json', 'utf8'));
  for (const scene of simWorldScenarios) {
    expect(expected.entries[`desktop/${scene.id}`]?.expect).toBe('green');
    expect(pack).toContain(`id: ${scene.id}`);
    for (const seed of [1, 2, 3]) {
      const events: { name: string; pass: boolean }[] = [];
      const result = await scene.run({
        seed, recorder: { event: (_event: string, payload: typeof events[number]) => events.push(payload) },
      } as unknown as SimWorldScenarioContext);
      expect(events.length).toBeGreaterThan(0);
      if (scene.id.endsWith('-EDGES')) {
        expect(events).toContainEqual({ name: 'vault write failure reaches renderer and preserves prior key', pass: true });
        expect(events).toContainEqual({ name: 'overlapping saves serialize and reach vault', pass: true });
      }
      expect(events.filter(event => !event.pass)).toEqual([]);
      expect(result).toEqual({ ok: true });
    }
  }
});

test('E3: saveWhileBusy is deterministic across 10 consecutive runs', async () => {
  for (let run = 0; run < 10; run++) {
    expect(await saveWhileBusy()).toBe(true);
  }
});

test('BYOK edge scene observes write failure and overlapping saves', async () => {
  const scene = simWorldScenarios.find(item => item.id.endsWith('-EDGES'))!;
  const events: { name: string; pass: boolean }[] = [];
  const result = await scene.run({ seed: 1, recorder: { event: (_: string, payload: typeof events[number]) => events.push(payload) } } as unknown as SimWorldScenarioContext);
  expect(events).toContainEqual({ name: 'vault write failure reaches renderer and preserves prior key', pass: true });
  expect(events).toContainEqual({ name: 'overlapping saves serialize and reach vault', pass: true });
  expect(result).toEqual({ ok: true });
});

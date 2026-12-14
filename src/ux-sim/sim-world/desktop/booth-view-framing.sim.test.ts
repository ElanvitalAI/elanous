import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { simWorldScenarios } from './booth-view-framing.js';

const root = join(import.meta.dir, '../../../..');
const modulePath = 'src/ux-sim/sim-world/desktop/booth-view-framing.ts';
const ids = ['BOOTH-VIEW-FRAMING', 'BOOTH-VIEW-FRAMING-EDGES', 'BOOTH-VIEW-FRAMING-EVENT'];

test('desktop framing scene shards register the three real scenarios', () => {
  const pack = parse(readFileSync(join(root, 'src/ux-sim/worlds/packs/desktop/booth-view-framing.yaml'), 'utf8'));
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/desktop/booth-view-framing.json'), 'utf8'));
  expect(pack).toEqual({ schema: 1, world: 'desktop', scenarios: ids.map(id => ({ id, module: modulePath })) });
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(ids);
  expect(Object.keys(expected.entries)).toEqual(ids.map(id => `desktop/${id}`));
  for (const id of ids) expect(expected.entries[`desktop/${id}`].expect).toBe('green');
});

for (const scene of simWorldScenarios) {
  for (const seed of [1, 2, 3]) {
    test(`${scene.id} seed ${seed}`, async () => {
      const events: unknown[] = [];
      const result = await scene.run({ seed, universeRoot: root, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
      expect(result).toEqual({ ok: true });
      expect(events.length).toBeGreaterThan(0);
    });
  }
}

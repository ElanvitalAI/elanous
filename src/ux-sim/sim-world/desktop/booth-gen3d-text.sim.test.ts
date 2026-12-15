import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios } from './booth-gen3d-text.js';

const ids = ['BOOTH-GEN3D-TEXT', 'BOOTH-GEN3D-TEXT-EDGES', 'BOOTH-GEN3D-TEXT-EVENT'];
const root = join(import.meta.dir, '../../../..');

test('the three scenes are registered in their desktop shards', () => {
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/desktop/booth-gen3d-text.yaml'), 'utf8');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/desktop/booth-gen3d-text.json'), 'utf8'));
  expect(simWorldScenarios.map(s => s.id)).toEqual(ids);
  for (const id of ids) {
    expect(pack).toContain(`id: ${id}`);
    expect(expected.entries[`desktop/${id}`]?.expect).toBe('green');
  }
});

for (const scene of simWorldScenarios) {
  const seeds = [1, 2, 3]; // Source: Text scene contract requires three seeds.
  test.each(seeds)(`${scene.id} seed %i`, async (seed: number) => {
    const events: unknown[] = [];
    const result = await scene.run({
      seed, universeRoot: root, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) },
    } as never);
    expect(result).toEqual({ ok: true });
    expect(events.length).toBeGreaterThan(0); // Source: A successful scene must emit an event.
  });
}

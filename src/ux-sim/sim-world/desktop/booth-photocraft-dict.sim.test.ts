import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { simWorldScenarios } from './booth-photocraft-dict.js';
import pack from '../../worlds/packs/desktop/booth-photocraft-dict.yaml';
import expected from '../../worlds/expect/desktop/booth-photocraft-dict.json';

const ids = ['BOOTH-PHOTOCRAFT-DICT', 'BOOTH-PHOTOCRAFT-DICT-REFUSE', 'BOOTH-PHOTOCRAFT-DICT-EVENT'];

test('all contract scenes are registered in the desktop shard', () => {
  expect(pack.world).toBe('desktop');
  expect(pack.scenarios).toEqual(ids.map(id => ({ id, module: 'src/ux-sim/sim-world/desktop/booth-photocraft-dict.ts' })));
  expect(Object.keys(expected.entries)).toEqual(ids.map(id => `desktop/${id}`));
  expect(Object.values(expected.entries).map(entry => entry.expect)).toEqual(['green', 'green', 'green']);
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(ids);
});

for (const scene of simWorldScenarios) {
  test(scene.id + ' passes for three seeds', async () => {
    for (const seed of [1, 2, 3]) {
      const events: string[] = [];
      const result = await scene.run({
        seed, universeRoot: join(import.meta.dir, '../../../..'),
        recorder: { event: (name: string) => events.push(name) },
      } as never);
      expect(result).toEqual({ ok: true });
      expect(events).toContain('desktop.check');
    }
  });
}

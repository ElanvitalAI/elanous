import { expect, test } from 'bun:test';
import type { SimWorldPack } from '../types.js';
import { simWorldScenarios } from './booth-gen3d-photo.js';
import pack from '../../worlds/packs/desktop/booth-gen3d-photo.yaml';
import expected from '../../worlds/expect/desktop/booth-gen3d-photo.json';

for (const scene of simWorldScenarios) {
  test(scene.id, async () => {
    expect((pack as SimWorldPack).scenarios.map(item => item.id)).toContain(scene.id);
    expect(expected.entries[`desktop/${scene.id}` as keyof typeof expected.entries]?.expect).toBe('green');
    for (const seed of [1, 2, 3]) {
      const events: unknown[] = [];
      const result = await scene.run({ seed, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
      expect(result).toEqual({ ok: true });
      expect(events.length).toBeGreaterThan(0);
    }
  });
}

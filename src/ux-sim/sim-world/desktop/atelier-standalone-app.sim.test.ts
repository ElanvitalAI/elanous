import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios } from './atelier-standalone-app.js';

test('standalone app shard runs the real shell and studio for three seeds', async () => {
  const root = join(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/desktop/atelier-standalone-app.yaml'), 'utf8');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/desktop/atelier-standalone-app.json'), 'utf8')) as { entries: Record<string, { expect: string }> };
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['ATELIER-STANDALONE-APP']);
  for (const scene of simWorldScenarios) {
    expect(pack).toContain(`id: ${scene.id}`);
    expect(expected.entries[`desktop/${scene.id}`]?.expect).toBe('green');
    for (const seed of [1, 2, 3]) {
      const events: unknown[] = [];
      const result = await scene.run({ seed, universeRoot: root, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
      expect(result).toEqual({ ok: true });
      expect(events.length).toBeGreaterThan(0);
    }
  }
});

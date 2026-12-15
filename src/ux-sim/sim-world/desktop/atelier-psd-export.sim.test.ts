import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios } from './atelier-psd-export.js';

test('two scenes match their shards and run for three seeds', async () => {
  const root = join(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/desktop/atelier-psd-export.yaml'), 'utf8');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/desktop/atelier-psd-export.json'), 'utf8')) as { entries: Record<string, { expect: string }> };
  expect(simWorldScenarios.map(s => s.id)).toEqual(['ATELIER-PSD-EXPORT', 'ATELIER-PSD-EXPORT-EDGES']);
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

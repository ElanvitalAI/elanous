import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './pavilion-concept-3up.js';

test('both desktop scenes match the shards and pass for three seeds', async () => {
  const root = join(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/desktop/pavilion-concept-3up.yaml'), 'utf8');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/desktop/pavilion-concept-3up.json'), 'utf8')) as { entries: Record<string, { expect: string }> };
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['PAVILION-CONCEPT-3UP', 'PAVILION-CONCEPT-3UP-UNDO-EDITS', 'PAVILION-CONCEPT-3UP-EDGES']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'concept-3up-'));
  try {
    for (const scene of simWorldScenarios) {
      expect(pack).toContain(`id: ${scene.id}`);
      expect(expected.entries[`desktop/${scene.id}`]?.expect).toBe('green');
      for (const seed of [1, 2, 3]) {
        const events: unknown[] = [];
        const result = await scene.run({ seed, universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
        expect(result).toEqual({ ok: true });
        expect(events.length).toBeGreaterThan(0);
      }
    }
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30_000);

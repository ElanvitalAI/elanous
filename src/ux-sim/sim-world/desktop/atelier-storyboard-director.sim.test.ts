import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './atelier-storyboard-director.js';

test('desktop/ATELIER-STORYBOARD-DIRECTOR matches shards and passes for three seeds', async () => {
  const root = join(import.meta.dir, '../../../..');
  const universe = await mkdtemp(join(tmpdir(), 'atelier-storyboard-director-sim-'));
  try {
    const pack = await readFile(join(root, 'src/ux-sim/worlds/packs/desktop/atelier-storyboard-director.yaml'), 'utf8');
    const expected = JSON.parse(
      await readFile(join(root, 'src/ux-sim/worlds/expect/desktop/atelier-storyboard-director.json'), 'utf8'),
    );
    expect(simWorldScenarios.map((scene) => scene.id)).toEqual(['ATELIER-STORYBOARD-DIRECTOR']);
    for (const scene of simWorldScenarios) {
      expect(pack).toContain(`id: ${scene.id}`);
      expect(expected.entries[`desktop/${scene.id}`]?.expect).toBe('green');
      for (const seed of [1, 2, 3]) {
        const events: unknown[] = [];
        const result = await scene.run({
          seed,
          universeRoot: universe,
          recorder: { event: (_name: string, data: unknown) => events.push(data) },
        } as never);
        expect(result).toEqual({ ok: true });
        expect(events.length).toBeGreaterThan(0);
      }
    }
  } finally {
    await rm(universe, { recursive: true, force: true });
  }
});

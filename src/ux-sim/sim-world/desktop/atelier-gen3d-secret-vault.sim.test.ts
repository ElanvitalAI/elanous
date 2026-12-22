import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './atelier-gen3d-secret-vault.js';

test('vault scene matches its shards and passes the three contract seeds', async () => {
  const pack = await readFile(new URL('../../worlds/packs/desktop/atelier-gen3d-secret-vault.yaml', import.meta.url), 'utf8');
  const expected = JSON.parse(await readFile(new URL('../../worlds/expect/desktop/atelier-gen3d-secret-vault.json', import.meta.url), 'utf8'));
  const [scene] = simWorldScenarios;
  expect(pack).toContain(`id: ${scene.id}`);
  expect(expected.entries[`desktop/${scene.id}`]?.expect).toBe('green');
  const universeRoot = await mkdtemp(join(tmpdir(), 'atelier-vault-sim-'));
  try {
    for (const seed of [1, 2, 3]) { // Source: goal contract proof budget
      const events: unknown[] = [];
      const ctx = { seed, universeRoot, recorder: { event: (_name: string, data: unknown) => events.push(data) } };
      expect(await scene.run(ctx as never)).toEqual({ ok: true });
      expect(events).toEqual([
        { calls: 1, singleRead: true, missingRead: true },
        { singleRead: true, missingRead: true, protectedAtRest: true, authorizedJob: true, converted: true, privateOutput: true },
      ]);
    }
  } finally {
    await rm(universeRoot, { recursive: true, force: true });
  }
});

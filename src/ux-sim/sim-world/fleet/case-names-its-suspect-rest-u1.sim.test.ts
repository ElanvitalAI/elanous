import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('CASE-NAMES-ITS-SUSPECT-REST-U1 plays as a fleet scene with two seeds', async () => {
  const id = 'CASE-NAMES-ITS-SUSPECT-REST-U1';
  expect(loadSimWorldPack('fleet', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === id)).toBe(true);
  const seedResults: { seed: number; ok: boolean; actual: string | undefined }[] = [];
  for (const seed of [1, 2]) {
    const root = mkdtempSync(join(tmpdir(), `case-names-its-suspect-rest-u1-s${seed}-`));
    try {
      const result = await runSimWorlds({
        worldId: 'fleet',
        only: id,
        engine: 'legacy',
        seed,
        stateRoot: root,
        runId: `case-names-its-suspect-rest-u1-s${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      seedResults.push({ seed, ok: result.ok, actual: result.scenarios[0]?.actual });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  expect(seedResults).toEqual([{ seed: 1, ok: true, actual: 'pass' }, { seed: 2, ok: true, actual: 'pass' }]);
}, 180_000);

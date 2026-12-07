import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('GCP3-UPDATE-SEAT-HANG: a silent update helper produces a lesson that a successful probe clears', async () => {
  const scenario = 'GCP3-UPDATE-SEAT-HANG';
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === scenario)).toBe(true);
  const table = readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json'));
  expect(table.entries[`supervisors/${scenario}`]?.expect).toBe('green');

  const stateRoot = mkdtempSync(join(tmpdir(), 'sim-update-seat-hang-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', only: scenario, engine: 'both', seed: 1,
      stateRoot, runId: 'update-seat-hang', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios).toHaveLength(2);
    for (const row of result.scenarios) {
      expect(row).toMatchObject({ scenario, actual: 'pass', verdict: 'pass' });
    }
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const id = 'GOAL-FU-MAIN-FEFBE5C74A949ECC8206-PROOF';

test('recovery proof is registered and runs through the real world kernel', async () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === id)).toBe(true);
  expect(readSimWorldExpectTable(join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json')).entries[`supervisors/${id}`]?.expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'fu-main-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: id, engine: 'both', seed: 1, stateRoot: root, runId: 'recovery-proof', expectBaseFile: null, isolate: 'sandbox' });
    expect(result.scenarios).toHaveLength(2);
    for (const row of result.scenarios) {
      if (row.actual !== 'pass') throw new Error(readFileSync(join(row.dir, 'events.jsonl'), 'utf8') || JSON.stringify(row));
      expect(row).toMatchObject({ scenario: id, actual: 'pass', verdict: 'pass' });
    }
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000);

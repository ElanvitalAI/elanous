import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const id = 'GOAL-FU-MAIN-436EB71E057E5D7E640B-PROOF';

test('supervisors proof is registered and runs the real scene', async () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === id)).toBe(true);
  expect(readSimWorldExpectTable(join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json')).entries[`supervisors/${id}`]?.expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'fu-main-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: id, engine: 'legacy', seed: 1,
      stateRoot: root, runId: 'fu-main-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({ scenario: id, actual: 'pass', verdict: 'pass' });
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);

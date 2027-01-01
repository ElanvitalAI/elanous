import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const ID = 'FU-MAIN-FC3B0C92DCCB4865AD5D-REST-REMAINING';

test('the ledger-busy remaining scene is registered and passes on both engines', async () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios).toContainEqual({
    id: ID,
    module: `src/ux-sim/sim-world/supervisors/${ID}.ts`,
  });
  const expectDoc = JSON.parse(readFileSync(join(SIM_WORLD_PACK_ROOT, `expect/supervisors/${ID}.json`), 'utf8')) as {
    entries: Record<string, { expect: string }>;
  };
  expect(expectDoc.entries[`supervisors/${ID}`]?.expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'spot-ledger-busy-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: ID, engine: 'both', seed: 1,
      stateRoot: root, runId: 'proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120000);

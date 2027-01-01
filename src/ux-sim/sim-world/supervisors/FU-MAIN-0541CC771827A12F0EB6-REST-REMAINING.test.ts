import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('the remaining repair scene is registered and runs both simulator engines', async () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios).toContainEqual({
    id: 'FU-MAIN-0541CC771827A12F0EB6-REST-REMAINING',
    module: 'src/ux-sim/sim-world/supervisors/FU-MAIN-0541CC771827A12F0EB6-REST-REMAINING.ts',
  });
  const doc = JSON.parse(readFileSync(join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/FU-MAIN-0541CC771827A12F0EB6-REST-REMAINING.json'), 'utf8'));
  expect(doc.entries['supervisors/FU-MAIN-0541CC771827A12F0EB6-REST-REMAINING'].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'remaining-device-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'FU-MAIN-0541CC771827A12F0EB6-REST-REMAINING',
      engine: 'both', seed: 1, stateRoot: root, runId: 'proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120000);

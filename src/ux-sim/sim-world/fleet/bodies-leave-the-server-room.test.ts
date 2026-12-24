import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const scene = 'BODIES-LEAVE-THE-SERVER-ROOM';

test('the scene is registered in the fleet pack and expectation table', () => {
  expect(loadSimWorldPack('fleet', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === scene)).toBe(true);
  const table = readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json'));
  expect(table.entries[`fleet/${scene}`]?.expect).toBe('green');
});

test('both sim engines run the shipped scripts in temporary universes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'server-room-'));
  try {
    const result = await runSimWorlds({ worldId: 'fleet', only: scene, engine: 'both', seed: 1,
      stateRoot: root, runId: 'server-room', expectBaseFile: null, isolate: 'inline' });
    expect(result.ok).toBe(true);
    expect(result.scenarios).toHaveLength(2);
    for (const row of result.scenarios) expect(row).toMatchObject({ scenario: scene, actual: 'pass', verdict: 'pass' });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-63389-PROOF.js';

test('the registered repair scene runs the real host sanity tick and its no-repair replay', async () => {
  const id = 'GOAL-LAND-REPAIR-63389-PROOF';
  const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
  expect(pack.scenarios.some(s => s.id === id)).toBe(true);
  expect(readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json')).entries[`supervisors/${id}`]?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-63389-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as never)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);

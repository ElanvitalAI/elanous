import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-FU-MAIN-6C1DC854F04EFDAA4F5C-PROOF.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import type { SimWorldScenarioContext } from '../types.js';

const id = 'GOAL-FU-MAIN-6C1DC854F04EFDAA4F5C-PROOF';
test('scene and expectation are registered', () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === id)).toBe(true);
  expect(readSimWorldExpectTable(join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json')).entries[`supervisors/${id}`]?.expect).toBe('green');
});
test('focused test and fleet paths', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fu-main-proof-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, scenarioId: id, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

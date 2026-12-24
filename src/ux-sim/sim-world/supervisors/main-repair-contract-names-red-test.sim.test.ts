import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { simWorldScenarios } from './main-repair-contract-names-red-test.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { readSimWorldExpectTable } from '../expect-load.js';
test('the requested scenarios have pack and expectation entries', () => {
  const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
  const table = readSimWorldExpectTable(join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'));
  for (const scene of simWorldScenarios) {
    expect(pack.scenarios.some(row => row.id === scene.id)).toBe(true);
    expect(table.entries[`supervisors/${scene.id}`]?.expect).toBe('green');
  }
});
for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-repair-contract-'));
  try { expect(await scene.run({ universeRoot: root, seed: 1, recorder: { event() {} } } as never)).toEqual({ ok: true }); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

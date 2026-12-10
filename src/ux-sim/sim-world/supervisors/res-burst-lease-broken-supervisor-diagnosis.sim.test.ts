import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './res-burst-lease-broken-supervisor-diagnosis.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('SIM-WORLD supervisors shard: RES-BURST-LEASE-BROKEN-SUPERVISOR-DIAGNOSIS', () => {
  test('pack and expect shard register supervisors/RES-BURST-LEASE-BROKEN-SUPERVISOR-DIAGNOSIS as green', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual([
      'RES-BURST-LEASE-BROKEN-SUPERVISOR-DIAGNOSIS',
    ]);
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(
      pack.scenarios.some((s) => s.id === 'RES-BURST-LEASE-BROKEN-SUPERVISOR-DIAGNOSIS'),
    ).toBe(true);
    const expectTable = readSimWorldExpectTable(EXPECT_PATH);
    expect(
      expectTable.entries['supervisors/RES-BURST-LEASE-BROKEN-SUPERVISOR-DIAGNOSIS']?.expect,
    ).toBe('green');
  });

  for (const seed of [1, 2, 3]) {
    test(`seed ${seed} passes on both engines`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-burst-diag-s${seed}-`));
      try {
        const res = await runSimWorlds({
          worldId: 'supervisors',
          only: 'RES-BURST-LEASE-BROKEN-SUPERVISOR-DIAGNOSIS',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `burst-diag-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(res.ok).toBe(true);
        expect(res.scenarios).toHaveLength(2);
        for (const row of res.scenarios) {
          expect(row).toMatchObject({
            scenario: 'RES-BURST-LEASE-BROKEN-SUPERVISOR-DIAGNOSIS',
            actual: 'pass',
            verdict: 'pass',
          });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});

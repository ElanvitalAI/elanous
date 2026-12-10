import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './guardian-host-ledger-tags-nexus.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('SIM-WORLD supervisors shard: GUARDIAN-HOST-LEDGER-TAGS-NEXUS', () => {
  test('pack and expect shard register supervisors/GUARDIAN-HOST-LEDGER-TAGS-NEXUS as green', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['GUARDIAN-HOST-LEDGER-TAGS-NEXUS']);
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some((s) => s.id === 'GUARDIAN-HOST-LEDGER-TAGS-NEXUS')).toBe(true);
    const expectTable = readSimWorldExpectTable(EXPECT_PATH);
    expect(expectTable.entries['supervisors/GUARDIAN-HOST-LEDGER-TAGS-NEXUS']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3]) {
    test(`seed ${seed} passes on both engines`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-host-ledger-nexus-s${seed}-`));
      try {
        const res = await runSimWorlds({
          worldId: 'supervisors',
          only: 'GUARDIAN-HOST-LEDGER-TAGS-NEXUS',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `host-ledger-nexus-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(res.ok).toBe(true);
        expect(res.scenarios).toHaveLength(2);
        for (const row of res.scenarios) {
          expect(row).toMatchObject({
            scenario: 'GUARDIAN-HOST-LEDGER-TAGS-NEXUS',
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

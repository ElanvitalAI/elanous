// SIM-WORLD supervisors test for SUP-RES-OPS-SCRIPTS-ABSORB (seeds 1..5 · both engines legacy + graph).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './res-ops-scripts-absorb.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('SUP-RES-OPS-SCRIPTS-ABSORB sim-world', () => {
  test('scene list is literal and registered green in supervisors baseline', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-RES-OPS-SCRIPTS-ABSORB']);
    const table = readSimWorldExpectTable(EXPECT_PATH);
    expect(table.entries['supervisors/SUP-RES-OPS-SCRIPTS-ABSORB']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} · both engines (legacy + graph) pass with persisted summary`, async () => {
      const root = mkdtempSync(join(tmpdir(), `res-ops-sim-s${seed}-`));
      try {
        const result = await runSimWorlds({
          worldId: 'supervisors',
          only: 'SUP-RES-OPS-SCRIPTS-ABSORB',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `res-ops-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(result.ok).toBe(true);
        expect(result.scenarios).toHaveLength(2);
        for (const row of result.scenarios) {
          expect(row).toMatchObject({ scenario: 'SUP-RES-OPS-SCRIPTS-ABSORB', actual: 'pass', verdict: 'pass' });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});

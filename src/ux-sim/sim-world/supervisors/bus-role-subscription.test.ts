// SIM-WORLD supervisors test for SUP-BUS-ROLE-SUBSCRIPTION (seeds 1..5 · both engines legacy + graph).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './bus-role-subscription.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');

describe('SUP-BUS-ROLE-SUBSCRIPTION sim-world', () => {
  test('scene list is literal and registered green in supervisors baseline', () => {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-BUS-ROLE-SUBSCRIPTION']);
    const table = readSimWorldExpectTable(EXPECT_PATH);
    expect(table.entries['supervisors/SUP-BUS-ROLE-SUBSCRIPTION']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} · both engines (legacy + graph) pass with persisted summary`, async () => {
      const root = mkdtempSync(join(tmpdir(), `bus-role-sim-s${seed}-`));
      try {
        const result = await runSimWorlds({
          worldId: 'supervisors',
          only: 'SUP-BUS-ROLE-SUBSCRIPTION',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `bus-role-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(result.ok).toBe(true);
        expect(result.scenarios).toHaveLength(2);
        for (const row of result.scenarios) {
          expect(row).toMatchObject({ scenario: 'SUP-BUS-ROLE-SUBSCRIPTION', actual: 'pass', verdict: 'pass' });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});

import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { auditMonolithicSupervisorHotFiles, buildExpectShardDocument } from '../shard-registry.js';
import { simWorldScenarios } from './sim-supervisor-ops-graphs-shard.js';

const EXPECT_PATH = join(import.meta.dir, '../../worlds/sim-world-expect.json');
const REPO_ROOT = resolve(import.meta.dir, '../../../..');

describe('SIM-WORLD supervisors shard: SIM-SUPERVISOR-OPS-GRAPHS-SHARD', () => {
  test('auto-discovers supervisors/SIM-SUPERVISOR-OPS-GRAPHS-SHARD with zero pack YAML and zero edits to ops-graphs.ts', () => {
    expect(simWorldScenarios.map(s => s.id)).toEqual(['SIM-SUPERVISOR-OPS-GRAPHS-SHARD']);
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.find(s => s.id === 'SIM-SUPERVISOR-OPS-GRAPHS-SHARD')).toEqual({
      id: 'SIM-SUPERVISOR-OPS-GRAPHS-SHARD',
      module: 'src/ux-sim/sim-world/supervisors/sim-supervisor-ops-graphs-shard.ts',
    });
    const expectTable = readSimWorldExpectTable(EXPECT_PATH);
    expect(expectTable.entries['supervisors/SIM-SUPERVISOR-OPS-GRAPHS-SHARD']?.expect).toBe('green');
  });

  test('buildExpectShardDocument derives greenSince automatically and auditMonolithicSupervisorHotFiles enforces ops-graphs.ts freeze', () => {
    const doc = buildExpectShardDocument({
      world: 'supervisors',
      id: 'SUP-EXAMPLE-SHARD',
      expect: 'green',
      reason: 'verified standalone shard',
      now: new Date('2026-12-01T12:00:00Z'),
    });
    expect(doc.entries['supervisors/SUP-EXAMPLE-SHARD']).toEqual({
      expect: 'green',
      greenSince: '2026-12-01 SUP-EXAMPLE-SHARD',
      reason: 'verified standalone shard',
    });

    const audit = auditMonolithicSupervisorHotFiles(REPO_ROOT);
    expect(audit.ok).toBe(true);
    expect(audit.opsGraphsCount).toBe(audit.opsGraphsMax);
    expect(audit.violations).toEqual([]);
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed} passes on both engines`, async () => {
      const root = mkdtempSync(join(tmpdir(), `sim-ops-graphs-shard-s${seed}-`));
      try {
        const res = await runSimWorlds({
          worldId: 'supervisors',
          only: 'SIM-SUPERVISOR-OPS-GRAPHS-SHARD',
          engine: 'both',
          seed,
          stateRoot: root,
          runId: `ops-graphs-shard-s${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(res.ok).toBe(true);
        expect(res.scenarios).toHaveLength(2);
        for (const row of res.scenarios) {
          expect(row).toMatchObject({ scenario: 'SIM-SUPERVISOR-OPS-GRAPHS-SHARD', actual: 'pass', verdict: 'pass' });
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});

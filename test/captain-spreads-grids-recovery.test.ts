import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../src/ux-sim/sim-world/kernel.js';

test('CAPTAIN-SPREADS-GRIDS-RECOVERY preserves completed work and ordered writers on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'captain-recovery-'));
  try {
    const packRoot = resolve(import.meta.dir, '../src/ux-sim/worlds');
    for (const engine of ['legacy', 'graph'] as const) {
      const result = await runSimWorldPackInProcess({
        world: 'fleet', seed: 1, engine, only: 'CAPTAIN-SPREADS-GRIDS-RECOVERY',
        packRoot, runDir: join(runDir, engine),
        expectFile: join(packRoot, 'expect/fleet/captain-spreads-grids-recovery.json'),
        expectBaseFile: null,
      });
      expect(result.rows, JSON.stringify(result.rows)).toEqual([expect.objectContaining({
        scenario: 'CAPTAIN-SPREADS-GRIDS-RECOVERY', engine,
        expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null,
      })]);
    }
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
// source: #66663
}, 480_000);

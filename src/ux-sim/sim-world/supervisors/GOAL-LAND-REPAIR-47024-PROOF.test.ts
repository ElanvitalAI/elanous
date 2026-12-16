import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = join(import.meta.dir, '../../worlds');
for (const [world, only, shard] of [
  ['supervisors', 'APP-BUILD-TOOLS-IN-DAEMON-TURN', 'APP-BUILD-TOOLS-IN-DAEMON-TURN'],
  ['supervisors', 'GOAL-LAND-REPAIR-47024-PROOF', 'GOAL-LAND-REPAIR-47024-PROOF'],
] as const) {
  test(`${only} passes on both engines`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'daemon-land-'));
    try {
      const result = await runSimWorldPackInProcess({
        world, only, packRoot, runDir, seed: 1, engine: 'both',
        expectFile: join(packRoot, 'expect', world, shard + '.json'), expectBaseFile: null,
      });
      expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
        ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
      ]);
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  });
}

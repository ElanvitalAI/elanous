import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('BRD scenes preserve both registrations and run on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-brd-brain-'));
  const packRoot = join(import.meta.dir, '../../worlds');
  try {
    for (const [world, id, shard] of [
      ['ops', 'BRD-BRAIN', 'ops/brd-brain.json'],
      ['supervisors', 'BRD-BRAIN-SUPERVISOR', 'supervisors/brd-brain.json'],
      ['supervisors', 'GOAL-LAND-REPAIR-49637-PROOF', 'supervisors/GOAL-LAND-REPAIR-49637-PROOF.json'],
    ]) {
      const { rows } = await runSimWorldPackInProcess({
        world: world!, packRoot, expectFile: join(packRoot, 'expect', shard!),
        only: id!, engine: 'both', seed: 1, expectBaseFile: null, runDir: join(root, id!),
      });
      expect(rows.map(row => [row.engine, row.scenario, row.verdict, row.diffFirstLine])).toEqual([
        ['legacy', id, 'pass', null], ['graph', id, 'pass', null],
      ]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

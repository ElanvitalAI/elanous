import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('landing repair proves readback and handling through the supervisor world', async () => {
  const root = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'land-61217-'));
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: root, only: 'GOAL-LAND-REPAIR-61217-PROOF', seed: 1,
      engine: 'legacy', expectFile: join(root, 'expect/supervisors/goal-land-repair-61217-proof.json'), expectBaseFile: null, runDir });
    expect(out.rows.map(row => [row.scenario, row.actual, row.verdict])).toEqual([['GOAL-LAND-REPAIR-61217-PROOF', 'pass', 'pass']]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 180_000);

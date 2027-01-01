import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('both review queue paths survive failures and retry in both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-59316-'));
  const packRoot = join(import.meta.dir, '..', '..', 'worlds');
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only: 'GOAL-LAND-REPAIR-59316-PROOF', seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect', 'supervisors', 'goal-land-repair-59316-proof.json'), expectBaseFile: null, runDir });
    expect(result.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120_000);

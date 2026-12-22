import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('chaos catalogue rejects missing and unknown antigen metadata at the real load boundary', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'immune-chaos-id-'));
  const packRoot = join(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', only: 'GOAL-IMMUNE-CHAOS-ARMY-SHARED-ID-PROOF',
      packRoot, runDir, seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/immune-chaos-army-shared-id.json'), expectBaseFile: null,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 60_000);

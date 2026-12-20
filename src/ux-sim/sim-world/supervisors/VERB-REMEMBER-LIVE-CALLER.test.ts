import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('CLI receipt lessons require approval to cross runs', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'remember-scene-'));
  const packRoot = join(import.meta.dir, '../../worlds');
  const only = 'VERB-REMEMBER-LIVE-CALLER';
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', only, packRoot, runDir, seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors', only + '.json'), expectBaseFile: null,
    });
    expect(rows.map(row => row.actual === 'pass' ? row.engine : row)).toEqual(['legacy', 'graph']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});

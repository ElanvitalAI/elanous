import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('clone command proof runs through both engines against pinned expectation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-63861-'));
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: join(import.meta.dir, '../../worlds'),
      only: 'GOAL-LAND-REPAIR-63861-PROOF', seed: 1, engine: 'both', expectBaseFile: null,
      expectFile: join(import.meta.dir, '../../worlds/expect/supervisors/land-repair-63861.json'), runDir: root });
    expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

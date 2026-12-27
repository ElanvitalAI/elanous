import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');
const id = 'GOAL-LAND-REPAIR-53634-PROOF';
test('result-card repair and land tick require a green same-head receipt', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-53634-'));
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only: id, seed: 1,
      engine: 'both', runDir, expectFile: join(packRoot, 'expect/supervisors', `${id}.json`), expectBaseFile: null });
    expect(out.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});

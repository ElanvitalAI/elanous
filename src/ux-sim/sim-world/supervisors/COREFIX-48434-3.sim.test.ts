import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('retry without a receipt routes the current failure', async () => {
  const root = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'corefix-scene-'));
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: root, only: 'COREFIX-48434-3', seed: 1,
      engine: 'both', expectFile: join(root, 'expect/supervisors/COREFIX-48434-3.json'), expectBaseFile: null, runDir });
    expect(out.rows.filter(r => r.actual !== 'pass').map(r => [r.engine, r.diffFirstLine])).toEqual([]);
    expect(out.rows.map(r => r.engine)).toEqual(['legacy', 'graph']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});

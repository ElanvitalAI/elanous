import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const root = resolve(import.meta.dir, '../../worlds');
const id = 'FU-MAIN-953A6C001ACFE27AA8F7-REST-REMAINING';
test('registered slot wait scene passes on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-slot-wait-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot: root, only: id, seed: 1, engine: 'both',
      expectFile: join(root, 'expect/supervisors', `${id}.json`), expectBaseFile: null, runDir,
    });
    expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});

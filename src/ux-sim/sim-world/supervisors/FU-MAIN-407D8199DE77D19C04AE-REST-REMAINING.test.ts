import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const id = 'FU-MAIN-407D8199DE77D19C04AE-REST-REMAINING';
const root = resolve(import.meta.dir, '../../worlds');
test('closed recording scene passes on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'record-scene-'));
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot: root, only: id, seed: 1, engine: 'both', expectFile: join(root, 'expect/supervisors', `${id}.json`), expectBaseFile: null, runDir });
    expect(out.rows.map(r => ({ engine: r.engine, actual: r.actual, verdict: r.verdict, diff: r.diffFirstLine }))).toEqual([
      { engine: 'legacy', actual: 'pass', verdict: 'pass', diff: null },
      { engine: 'graph', actual: 'pass', verdict: 'pass', diff: null },
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});

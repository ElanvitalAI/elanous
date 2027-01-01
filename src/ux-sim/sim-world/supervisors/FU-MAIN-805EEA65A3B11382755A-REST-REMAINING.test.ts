import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

import { simWorldScenarios } from './FU-MAIN-805EEA65A3B11382755A-REST-REMAINING.js';
import type { SimWorldScenarioContext } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');

test('the core verb scenario returns a promise with the actual outcome', async () => {
  const ctx = { recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
  const result = simWorldScenarios[0]!.run(ctx);
  expect(result).toBeInstanceOf(Promise);
  expect(await result).toEqual({ ok: true });
});
test('the core verb scene passes both engines against its checked-in expectation', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'core-verb-scene-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot: join(root, 'src/ux-sim/worlds'),
      only: 'FU-MAIN-805EEA65A3B11382755A-REST-REMAINING', seed: 1, engine: 'both',
      expectFile: join(root, 'src/ux-sim/worlds/expect/supervisors/FU-MAIN-805EEA65A3B11382755A-REST-REMAINING.json'),
      expectBaseFile: null, runDir,
    });
    expect(out.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});

import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const repo = resolve(import.meta.dir, '../../../..');
const worlds = join(repo, 'src/ux-sim/worlds');

test('supervisors/OPENROUTER-USAGE-ORDINARY-KEY', async () => {
  const scratch = join(repo, '.elanous-test');
  mkdirSync(scratch, { recursive: true });
  const runDir = mkdtempSync(join(scratch, 'sim-openrouter-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot: worlds, only: 'OPENROUTER-USAGE-ORDINARY-KEY',
      seed: 1, engine: 'both', expectFile: join(worlds, 'expect/supervisors/openrouter-usage-ordinary-key.json'),
      expectBaseFile: null, runDir,
    });
    expect(result.rows.map((row) => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual([
      'legacy:pass:pass', 'graph:pass:pass',
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

import { test } from 'bun:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { cases, exerciseOfficeRollout } from './GOAL-OFFICE-ELANOUS-ROLLOUT-PROOF.js';
for (const scene of cases) test(`office rollout entry: ${scene}`, () => exerciseOfficeRollout(scene));
// Run the full SimKit in its own process; do not pull its whole dependency graph into the changed-file TS program.
test('registered office pack and expect rows pass on both engines', async () => {
  await promisify(execFile)(process.execPath, ['--eval', `
    import assert from 'node:assert/strict';
    import { mkdtempSync, rmSync } from 'node:fs';
    import { tmpdir } from 'node:os';
    import { join, resolve } from 'node:path';
    import { runSimWorldPackInProcess } from './src/ux-sim/sim-world/kernel.ts';
    const runDir = mkdtempSync(join(tmpdir(), 'office-rollout-pack-'));
    const packRoot = resolve('src/ux-sim/worlds');
    try {
      for (const scene of ${JSON.stringify(cases)}) {
        const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot,
          only: 'OFFICE-ROLLOUT-' + scene.toUpperCase(), seed: 1, engine: 'both',
          expectFile: join(packRoot, 'expect/supervisors/GOAL-OFFICE-ELANOUS-ROLLOUT-PROOF.json'),
          expectBaseFile: null, runDir: join(runDir, scene) });
        assert.deepEqual(result.rows.map(row => row.engine + ':' + row.actual + ':' + row.verdict), ['legacy:pass:pass', 'graph:pass:pass']);
      }
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  `], { cwd: resolve(import.meta.dir, '../../../..'), env: process.env, timeout: 30000 });
}, 35000);

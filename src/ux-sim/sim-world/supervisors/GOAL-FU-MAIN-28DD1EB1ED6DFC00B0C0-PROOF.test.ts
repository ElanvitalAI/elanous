import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const root = resolve(import.meta.dir, '../../../..');
const packRoot = join(root, 'src/ux-sim/worlds');
const id = 'GOAL-FU-MAIN-28DD1EB1ED6DFC00B0C0-PROOF';

test('the recorded desktop scene passes through the registered supervisor pack', async () => {
  const runDir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'tour-recovery-proof-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: id, seed: 1, engine: 'legacy',
      expectFile: join(packRoot, `expect/supervisors/${id}.json`), expectBaseFile: null, runDir,
    });
    expect(result.rows.map(row => [row.scenario, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      [id, 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30000);

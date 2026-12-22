import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('recovery backlog proof uses the CLI and persisted board', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'recovery-backlog-'));
  const packRoot = join(import.meta.dir, '../../worlds');
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors',
      only: 'GOAL-IMMUNE-FU-RECOVERY-BACKLOG-SWEEP-PROOF', engine: 'graph', seed: 1,
      packRoot, expectFile: join(packRoot, 'sim-world-expect.json'), expectBaseFile: null, runDir });
    expect(result.rows.map(({ actual, verdict }) => [actual, verdict])).toEqual([['pass', 'pass']]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 60_000);

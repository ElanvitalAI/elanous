import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const id = 'GOAL-WIN-TERMINAL-SHELL-NEEDS-GIT-BASH-PROOF';
test(id, async () => {
  const packRoot = join(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'win-terminal-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', only: id, seed: 1, engine: 'both', packRoot, runDir,
      expectFile: join(packRoot, 'expect/supervisors', id + '.json'), expectBaseFile: null,
    });
    if (out.rows.some(r => r.actual !== 'pass')) console.error(out.rows);
    expect(out.rows.map(r => [r.engine, r.actual, r.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});

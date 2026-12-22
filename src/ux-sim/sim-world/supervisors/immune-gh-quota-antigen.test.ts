import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simWorldScenarios } from './immune-gh-quota-antigen.js';
import { runSimWorldPackInProcess } from '../kernel.js';

for (const { id } of simWorldScenarios) test(id, async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'immune-gh-proof-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: id, seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/immune-gh-quota-antigen.json'), expectBaseFile: null, runDir,
    });
    expect(out.rows.map(r => [r.engine, r.actual, r.verdict, r.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});

import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runSimWorldPackInProcess } from '../kernel.js';

test('machine bundle follows signing across both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'machine-scenes-'));
  const only = 'GOAL-JUDGE-SIGN-SIM-UNIVERSE-ONLY-PROOF', packRoot = join(import.meta.dir, '../../worlds');
  try {
    const out = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only, seed: 1, engine: 'both', runDir,
      expectFile: join(packRoot, 'expect/supervisors', only + '.json'), expectBaseFile: null });
    expect(out.rows.map(r => r.verdict === 'pass' ? 'pass' : r.diffFirstLine)).toEqual(['pass', 'pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});

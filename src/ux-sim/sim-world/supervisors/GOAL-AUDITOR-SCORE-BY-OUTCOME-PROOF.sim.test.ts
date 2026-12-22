import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

for (const suffix of ['', '-stale-host-loss', '-deadline-retry']) test(`outcome auditor real entry: ${suffix || 'core'}`, async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'auditor-outcomes-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const r = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only: 'GOAL-AUDITOR-SCORE-BY-OUTCOME-PROOF' + suffix, seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/GOAL-AUDITOR-SCORE-BY-OUTCOME-PROOF.json'), expectBaseFile: null, runDir });
    expect(r.rows.length).toBe(2);
    expect(r.rows.map(x => x.verdict === 'pass' ? 'pass' : JSON.stringify(x))).toEqual(['pass', 'pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 60000);

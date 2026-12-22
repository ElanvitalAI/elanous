import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('M2 close counts distinct remote host names through the real parity check', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'm2-close-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const r = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only: 'GOAL-M5-HETERO-M2-6BODY-CLOSE-PROOF', seed: 1, engine: 'graph',
      expectFile: join(packRoot, 'expect/supervisors/GOAL-M5-HETERO-M2-6BODY-CLOSE-PROOF.json'), expectBaseFile: null, runDir });
    expect(r.rows.map(x => x.verdict === 'pass' ? 'pass' : JSON.stringify(x))).toEqual(['pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 60000);

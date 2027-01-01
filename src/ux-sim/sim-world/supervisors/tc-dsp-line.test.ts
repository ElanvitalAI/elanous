import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('TC prescription goes through the board and DSP to a fleet body; review starts', async () => {
  const packRoot = join(import.meta.dir, '../../worlds');
  for (const seed of [1, 2]) {
    const runDir = mkdtempSync(join(tmpdir(), 'tc-dsp-line-'));
    try {
      const out = await runSimWorldPackInProcess({ world: 'supervisors', only: 'DISPATCH-RUNNER-CONSUMES-BRAIN-PICK', seed, engine: 'legacy', runDir, packRoot,
        expectFile: join(packRoot, 'expect/supervisors/DISPATCH-RUNNER-CONSUMES-BRAIN-PICK.json'), expectBaseFile: null });
      expect(out.rows).toMatchObject([{ actual: 'pass', verdict: 'pass' }]);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  }
}, 30_000);

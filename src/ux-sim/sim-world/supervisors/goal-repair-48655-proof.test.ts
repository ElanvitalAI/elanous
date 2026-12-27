import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('listed dispatch replays the first lease after an interrupted organ pass', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'dispatch-retry-'));
  const packRoot = join(import.meta.dir, '../../worlds');
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', only: 'GOAL-REPAIR-48655-PROOF', seed: 1, engine: 'legacy', runDir, packRoot,
      expectFile: join(packRoot, 'expect/supervisors/DISPATCH-RUNNER-CONSUMES-BRAIN-PICK.json'), expectBaseFile: null,
    });
    expect(out.rows).toMatchObject([{ actual: 'pass', verdict: 'pass' }]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});

import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('MAIN-RED-WAVE-653: crash after saveScaleState resumes or reports not-run reason (twice in same folder)', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'main-red-wave-653-'));
  const packRoot = join(import.meta.dir, '../../worlds');
  try {
    for (const _run of [1, 2]) {
      const out = await runSimWorldPackInProcess({
        world: 'supervisors', only: 'MAIN-RED-WAVE-653', seed: 1, engine: 'legacy', runDir, packRoot,
        expectFile: join(packRoot, 'expect/supervisors/MAIN-RED-WAVE-653.json'), expectBaseFile: null,
      });
      expect(out.rows).toMatchObject([{ actual: 'pass', verdict: 'pass' }]);
    }
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});

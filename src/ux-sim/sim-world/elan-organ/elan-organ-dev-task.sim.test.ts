import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('stage 4 done-when passes through the registered SimKit pack', async () => {
  const root = mkdtempSync(join(tmpdir(), 'elan-organ-dev-task-'));
  try {
    const { rows, events } = await runSimWorldPackInProcess({
      world: 'elan-organ', only: 'ELAN-ORGAN-DEV-TASK', engine: 'legacy', seed: 1,
      runDir: root, packRoot: SIM_WORLD_PACK_ROOT, expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'), expectBaseFile: null,
    });
    expect({ rows, events }).toMatchObject({ rows: [{ scenario: 'ELAN-ORGAN-DEV-TASK', verdict: 'pass' }] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

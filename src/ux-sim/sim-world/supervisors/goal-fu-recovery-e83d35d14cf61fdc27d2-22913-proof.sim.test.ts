import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('win office up uses --clipboard-mode off proof runs in both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-recovery-22913-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot: join(import.meta.dir, '../../worlds'),
      only: 'GOAL-FU-RECOVERY-E83D35D14CF61FDC27D2-22913-PROOF',
      seed: 1,
      engine: 'both',
      expectBaseFile: null,
      expectFile: join(import.meta.dir, '../../worlds/expect/supervisors/goal-fu-recovery-e83d35d14cf61fdc27d2-22913-proof.json'),
      runDir: root,
    });
    expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

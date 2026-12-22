import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

for (const engine of ['legacy', 'graph'] as const) {
  test(`IMMUNE-OUTPUT-DROP-SUSPECT live door and joint ledger: ${engine}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'immune-output-drop-'));
    try {
      const { rows } = await runSimWorldPackInProcess({ world: 'supervisors',
        only: 'GOAL-IMMUNE-OUTPUT-DROP-SUSPECT-PROOF', runDir: root, seed: 1, engine,
        packRoot: SIM_WORLD_PACK_ROOT, expectBaseFile: null,
        expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/immune-output-drop-suspect.json') });
      expect(rows.map(r => [r.verdict, r.diffFirstLine])).toEqual([['pass', null]]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

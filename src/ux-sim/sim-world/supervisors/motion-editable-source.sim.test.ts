import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { ALL_RECIPES } from '../../../video-pipeline/walk-line.js';

test('MOTION-EDITABLE-SOURCE: registered live recipe and token-edit SimKit proof', async () => {
  expect(ALL_RECIPES['motion-editable-deliver']).toBeFunction();
  const parent = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'motion-source-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/GOAL-MOTION-EDITABLE-SOURCE-PROOF', seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    if (result.receipt.verdict !== 'green') throw new Error(JSON.stringify(result.receipt));
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
});

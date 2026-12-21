import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

// Resolve each pack independently so a direct module import cannot hide a broken registration.
test.each([
  ['desktop/PRL-TRANSPORT-DEPLOY-RETRY', 'PRL-TRANSPORT-DEPLOY-RETRY'],
  ['PRL-TRANSPORT-DEPLOY-RETRY', 'PRL-TRANSPORT-DEPLOY-RETRY'],
  ['ops/PRL-DEPLOY-LOST-REPLIES', 'PRL-DEPLOY-LOST-REPLIES'],
  ['supervisors/GOAL-LAND-REPAIR-48063-PROOF', 'GOAL-LAND-REPAIR-48063-PROOF'],
])('SimKit runs %s through the registered pack', async (ref, scene) => {
  const parent = mkdtempSync(join(tmpdir(), 'prl-deploy-intake-'));
  try {
    const { receipt } = await runSimKit({
      ref,
      seeds: [1],
      isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true },
      parent,
      publish: () => null,
      sourceHead: null,
    });
    expect(receipt.scenes).toEqual([scene]);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(receipt.verdict).toBe('green');
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 30_000);

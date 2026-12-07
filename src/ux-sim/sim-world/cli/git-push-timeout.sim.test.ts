import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('push-timeout done-when scene confirms no eager world dependency in both engines', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'simkit-push-timeout-'));
  try {
    const result = await runSimKit({
      ref: 'cli/git-push-timeout', seeds: [1], isolate: 'inline', parent,
      // This source inspection scene opens no sockets.
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null, sourceHead: null,
    });
    expect(result.receipt.scenes).toEqual(['CHAIN-CUT-UX-SIM-WORLD-5']);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.runs.map(({ verdicts }) => verdicts)).toEqual([{ legacy: 'pass', graph: 'pass' }]);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

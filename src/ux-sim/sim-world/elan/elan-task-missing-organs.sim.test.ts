import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('a synthetic task failure is visible on the missing-organs command line', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'simkit-task-missing-organs-'));
  try {
    const run = await runSimKit({
      ref: 'elan/elan-task-missing-organs', seeds: [1], isolate: 'inline',
      parent, publish: () => null, sourceHead: null,
      // This scene uses subprocess pipes and never binds a port.
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    if (run.receipt.verdict !== 'green') console.error([...run.receipt.events, ...run.receipt.why].join('\n'));
    expect(run.receipt.scenes).toEqual(['ELAN-TASK-MISSING-ORGANS']);
    expect(run.receipt.verdict).toBe('green');
    expect(run.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 30_000);

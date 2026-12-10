import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('SimKit verifies recurring incident notification delivery within the dedupe window', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-incident-notif-'));
  try {
    const result = await runSimKit({
      ref: 'incident-notifications/recurrence-delivery',
      seeds: [1],
      isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true },
      parent,
      publish: () => null,
      sourceHead: null,
    });
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.scenes).toEqual(['RECURRENCE-DELIVERY']);
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

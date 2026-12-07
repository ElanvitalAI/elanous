import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('browser fleet delivers ten remote visits and screenshots to its desktop subscriber', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'simkit-browser-fleet-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'browser-world/browser-fleet', seeds: [1], engine: 'both', isolate: 'inline',
      parent, publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(graphStatus).toBe('done');
    expect(receipt.scenes).toEqual(['ELANOUS-BROWSER-FLEET-RUN']);
    expect(receipt.verdict).toBe('green');
    expect(receipt.totals.metrics).toMatchObject({ visits: 20, screenshots: 20, cloudVisits: 0, localMemoryDeltaMiB: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

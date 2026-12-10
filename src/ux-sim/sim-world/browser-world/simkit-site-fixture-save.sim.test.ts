import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('site fixture scenes run on both engines', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'site-fixture-sim-'));
  try {
    const { graphStatus, receipt } = await runSimKit({ ref: 'browser-world/simkit-site-fixture-save', seeds: [1], engine: 'both', isolate: 'inline', parent, publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect(graphStatus).toBe('done');
    expect(receipt.scenes).toEqual(['SIMKIT-SITE-FIXTURE-SAVE', 'SIMKIT-SITE-FIXTURE-OVERSIZE', 'SIMKIT-SITE-FIXTURE-REMOTE-LEFT', 'SIMKIT-SITE-FIXTURE-EVENT']);
    expect(receipt.verdict).toBe('green');
  } finally { rmSync(parent, { recursive: true, force: true }); }
});

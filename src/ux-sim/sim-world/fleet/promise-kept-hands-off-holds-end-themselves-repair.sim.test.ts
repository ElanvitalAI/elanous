import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('scheduled maintenance holds release on the real land tick path', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-hold-repair-'));
  try {
    const result = await runSimKit({ ref: 'fleet/PROMISE-KEPT-HANDS-OFF-HOLDS-END-THEMSELVES', seeds: [1], onlyScenes: ['PROMISE-KEPT-HANDS-OFF-HOLDS-END-THEMSELVES'], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.runs[0]?.status).toBe('pass');
    expect(result.receipt.runs[0]?.firstDiff).toBeNull();
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);

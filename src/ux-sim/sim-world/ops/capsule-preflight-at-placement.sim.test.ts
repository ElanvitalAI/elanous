import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('capsule preflight protects placement, attempts and yield', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'capsule-preflight-'));
  try {
    const result = await runSimKit({ ref: 'ops/CAPSULE-PREFLIGHT-AT-PLACEMENT', seeds: [1], isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
  } finally { rmSync(parent, { recursive: true, force: true }); }
});

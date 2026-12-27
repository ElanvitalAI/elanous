import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const id = 'INSTALL-ONLY-WHAT-STARTS-WITHOUT-WEB-PACKAGES';
test('the rail uses the last startable commit and accepts its repair', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'start-scene-'));
  try {
    const result = await runSimKit({ ref: `supervisors/${id}`, seeds: [1], engine: 'both', isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true }, publish: () => null, sourceHead: null });
    expect(result.receipt.scenes).toEqual([id]);
    expect(result.receipt.verdict).toBe('green');
  } finally { rmSync(parent, { recursive: true, force: true }); }
});

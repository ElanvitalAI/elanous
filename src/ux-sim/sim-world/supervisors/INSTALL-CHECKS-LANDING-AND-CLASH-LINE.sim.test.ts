import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const scene = 'INSTALL-CHECKS-LANDING-AND-CLASH-LINE';
test('install checks through SimKit', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'install-checks-'));
  try {
    const result = await runSimKit({ ref: `supervisors/${scene}`, seeds: [1], engine: 'both', isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true }, publish: () => null, sourceHead: null });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.scenes).toEqual([scene]);
  } finally { rmSync(parent, { recursive: true, force: true }); }
});

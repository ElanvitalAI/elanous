import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const scenario of ['UPDATE-FAILURE-NO-INSTALL-ETA', 'arm64-auto-host-ledger', 'prl-target-architecture', 'S58-008-SCENES']) {
  test(`supervisors/${scenario} runs its registered scene`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 's58-008-'));
    try {
      const result = await runSimWorlds({ stateRoot, runId: 'proof', worldId: 'supervisors', only: scenario, seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null });
      expect(result.scenarios).toEqual([expect.objectContaining({ scenario, actual: 'pass', verdict: 'pass' })]);
      expect(result.ok).toBe(true);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  }, 120_000);
}

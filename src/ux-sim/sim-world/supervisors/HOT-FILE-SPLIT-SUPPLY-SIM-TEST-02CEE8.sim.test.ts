// HOT-FILE-SPLIT-SUPPLY-SIM-TEST-02CEE8 — the scene through the real kernel, from this checkout: the supply split's structure
// receipt (splitStructureReceipt · policy.yaml split_receipt) ⊕ the unchanged review split ⊕ the deferred before→after measurement.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('HOT-FILE-SPLIT-SUPPLY-SIM-TEST-02CEE8 passes on three seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'supply-split-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({
        worldId: 'supervisors', seed, engine: 'legacy', only: 'HOT-FILE-SPLIT-SUPPLY-SIM-TEST-02CEE8',
        stateRoot: root, runId: `supply-split-${seed}`, expectBaseFile: null, isolate: 'inline',
      });
      if (!result.ok) throw new Error(JSON.stringify(result.scenarios));
      expect(result.scenarios.map((row) => row.verdict)).toEqual(['pass']);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

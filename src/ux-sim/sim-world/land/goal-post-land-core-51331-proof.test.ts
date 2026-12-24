import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { harvestBrainProof } from './goal-post-land-core-51331-proof.js';

for (const name of ['partial row and event', 'gateway row and event', 'preflight row and event', 'only eligible receipts', 'no reported brain']) {
  test(name, () => {
    const root = mkdtempSync(join(tmpdir(), 'harvest-brain-proof-'));
    try { expect(harvestBrainProof(root).filter(failure => failure.startsWith(`${name}:`))).toEqual([]); }
    finally { rmSync(root, { recursive: true, force: true }); }
  });
}

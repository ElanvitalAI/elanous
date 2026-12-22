import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { staleClampProof } from './GOAL-IMMUNE-STALE-CLAMP-HEAL-PROOF.js';

for (const variant of ['expired', 'renewed', 'boundary', 'corrupt'] as const) {
  test(`live stale-clamp treatment: ${variant}`, () => {
    const root = mkdtempSync(join(tmpdir(), 'immune-clamp-'));
    try { expect(staleClampProof(root, variant)).toEqual({ ok: true }); }
    finally { rmSync(root, { recursive: true, force: true }); }
  });
}

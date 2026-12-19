import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proveRotation } from '../ux-sim/sim-world/supervisors/GOAL-RES-STATE-QUICK-DB-AND-ROTATE-PROOF.js';

test('current readers resume from disk and survive checkpoint rotation with a racing patch', () => {
  const root = mkdtempSync(join(tmpdir(), 'quick-state-'));
  try {
    const proof = proveRotation(root);
    expect(Object.entries(proof).filter(([, ok]) => !ok)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

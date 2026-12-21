import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { cutScene } from './GOAL-WARM-POOL-KEEPER-PROOF.js';

test('S9 through HEAL and GUARDIAN graphs, disabled mutation is RED', async () => {
  const root = mkdtempSync('/tmp/warm-keeper-');
  try {
    await cutScene(root);
    await expect(cutScene(root, false)).rejects.toThrow('cut minus sixty');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resourceScene } from './GOAL-FLEET-COMMON-RESOURCE-CHECK-PROOF.js';
for (const edge of ['ready', 'withdraw', 'stale'] as const) test(`fleet common resource: ${edge}`, () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-common-'));
  try {
    resourceScene(root, edge);
    if (edge !== 'ready') expect(() => resourceScene(root, edge, false)).toThrow('the next fleet tick');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

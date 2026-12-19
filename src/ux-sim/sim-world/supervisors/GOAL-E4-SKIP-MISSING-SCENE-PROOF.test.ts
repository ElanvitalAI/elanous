import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { missingScene } from '../../../kit/jud-loop-e4/scene-missing.js';
import { exercise } from './GOAL-E4-SKIP-MISSING-SCENE-PROOF.js';

test('five E4 wakes across restarts leave one unsigned receipt and one TC request, then reopen', async () => {
  const root = mkdtempSync(join(tmpdir(), 'e4-missing-'));
  try {
    expect(await exercise(root, 1)).toEqual({
      first: { runs: 1, breakerOpen: false, supply: 1, receipts: 1, verdict: 'scene-missing', counted: 0, signs: 0 },
      newHead: 'scene-missing', supplied: 'door-failed', supply: 2,
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('bare Bun message and missing scene module qualify, unrelated errors stay failures', () => {
  expect(missingScene('Test filter had no matches')).toEqual({});
  expect(missingScene('Cannot find module "./src/ux-sim/sim-world/a/proof.ts"')).toEqual({ path: 'src/ux-sim/sim-world/a/proof.ts' });
  expect(missingScene('Missing scene path: src/ux-sim/sim-world/a/proof.ts')).toEqual({ path: 'src/ux-sim/sim-world/a/proof.ts' });
  expect(missingScene("Cannot find module 'dependency' from 'src/a.test.ts'")).toBeNull();
  expect(missingScene('ENOENT: missing config.json')).toBeNull();
  expect(missingScene('Assertion failed in src/a.test.ts')).toBeNull();
});

import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lastGoodScene } from './GOAL-RAIL-PLACE-ON-LAST-GOOD-VERSION-PROOF.js';
for (const edge of ['proof', 'nothing-proven', 'broken-version', 'gateway', 'no-small-goal', 'not-its-fault', 'one-slow-brain', 'graph-goal', 'graph-goal-floor', 'revived-goal'] as const) test('last-good: ' + edge, async () => {
  const root = mkdtempSync(join(tmpdir(), 'last-good-'));
  try { await lastGoodScene(root, edge); } finally { rmSync(root, { recursive: true, force: true }); }
});

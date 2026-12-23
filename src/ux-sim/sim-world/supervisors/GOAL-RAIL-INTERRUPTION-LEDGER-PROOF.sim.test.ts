import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'bun:test';
import { interruptionScene } from './GOAL-RAIL-INTERRUPTION-LEDGER-PROOF.js';

for (const edge of ['clean', 'cut', 'unmeasured', 'unchecked'] as const) test('rail interruption: ' + edge, async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-interruption-'));
  try { await interruptionScene(root, edge); } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

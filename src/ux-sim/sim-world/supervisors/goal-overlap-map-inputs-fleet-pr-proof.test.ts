import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replay } from './goal-overlap-map-inputs-fleet-pr-proof.js';

test('GOAL-OVERLAP-MAP-INPUTS-FLEET-PR-PROOF', async () => {
  const root = mkdtempSync(join(tmpdir(), 'overlap-fleet-'));
  try { await replay(root); } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

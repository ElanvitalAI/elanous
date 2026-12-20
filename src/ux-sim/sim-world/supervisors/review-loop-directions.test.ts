import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proveDirections } from './GOAL-REVIEW-LOOP-ELAN-BODY-DOORS-PROOF.js';

test('REVIEW-LOOP direction and repair lifecycle', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-directions-'));
  try { await proveDirections(root); } finally { rmSync(root, { recursive: true, force: true }); }
});

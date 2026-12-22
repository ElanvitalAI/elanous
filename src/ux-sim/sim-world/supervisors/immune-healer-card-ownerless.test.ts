import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proveOwnerless } from './GOAL-IMMUNE-HEALER-CARD-OWNERLESS-PROOF.js';

test('ownerless chaos is assigned once through the live entry; failed delivery retries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'immune-card-ownerless-'));
  try { await proveOwnerless(root); } finally { rmSync(root, { recursive: true, force: true }); }
});

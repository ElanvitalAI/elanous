import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proveBinding } from './GOAL-FAIL-STRUCT-02242DCE78E3490DE767-172-PROOF.js';

test('native Codex login warnings route once to GUARDIAN with no new cell', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lease-172-'));
  try { await proveBinding(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
});

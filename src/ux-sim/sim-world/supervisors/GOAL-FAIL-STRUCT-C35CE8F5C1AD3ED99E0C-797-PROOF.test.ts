import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proveBinding } from './GOAL-FAIL-STRUCT-C35CE8F5C1AD3ED99E0C-797-PROOF.js';

test('repeated bundle observations preserve capacity and only real repeats promote', () => {
  const root = mkdtempSync(join(tmpdir(), 'binding-'));
  try { proveBinding(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
});

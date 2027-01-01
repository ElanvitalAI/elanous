import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { skippedWorld, missingRefWorld } from './GOAL-LANDING-AUDIT-SKIP-NOT-REFUSAL-PROOF.js';
for (const [name, scene] of Object.entries({ skippedWorld, missingRefWorld })) test(name, () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-audit-proof-'));
  try { scene(root); } finally { rmSync(root, { recursive: true, force: true }); }
});

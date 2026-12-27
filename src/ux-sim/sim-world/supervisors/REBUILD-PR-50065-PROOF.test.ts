import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rebuildBodyCostScene } from './REBUILD-PR-50065-PROOF.js';

test('measured fleet admission and fallback boundaries', () => {
  const root = mkdtempSync(join(tmpdir(), 'rebuild-body-cost-'));
  try { rebuildBodyCostScene(root); } finally { rmSync(root, { recursive: true, force: true }); }
});

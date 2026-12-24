import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exercise } from './same-check-fails-everywhere.js';

test('correlated clock failures raise one incident at half the fleet', async () => {
  const root = mkdtempSync(join(tmpdir(), 'same-check-'));
  try { await exercise(root); } finally { rmSync(root, { recursive: true, force: true }); }
});

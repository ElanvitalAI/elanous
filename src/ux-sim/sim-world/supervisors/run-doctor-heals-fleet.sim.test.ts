import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exercise } from './goal-case-repair-2c8faa52-4297-1-proof.js';

test('repeated no-change repair preserves the body reason, goal and cause', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-reason-'));
  try { await exercise(root, 'Blocked by a missing migration'); } finally { rmSync(root, { recursive: true, force: true }); }
});

test('repeated no-change repair does not invent an empty body reason', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-empty-'));
  try { await exercise(root, ''); } finally { rmSync(root, { recursive: true, force: true }); }
});

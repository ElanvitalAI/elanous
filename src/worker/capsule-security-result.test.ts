import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exerciseLargeListing } from '../ux-sim/sim-world/supervisors/goal-case-repair-bcfbdfd7-13032-1-proof.js';

test('large Git listings reach security classification and Git failures refuse export', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-security-test-'));
  try { exerciseLargeListing(root); } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

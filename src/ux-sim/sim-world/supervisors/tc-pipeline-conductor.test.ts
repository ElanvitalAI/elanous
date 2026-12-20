import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exercise, exerciseMeasurement } from './tc-pipeline-conductor.js';

test('GOAL-TC-PIPELINE-CONDUCTOR-PROOF', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tc-conductor-'));
  try { await exercise(root); } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('GOAL-TC-CONDUCTOR-UNMEASURED-HOLD-PROOF', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tc-conductor-'));
  try { await exerciseMeasurement(root); } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

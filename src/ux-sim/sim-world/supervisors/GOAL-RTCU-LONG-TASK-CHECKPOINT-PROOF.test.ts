import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-RTCU-LONG-TASK-CHECKPOINT-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('RTCU-LONG-TASK-CHECKPOINT: interruption, resume once, changed prefix and uncertain input', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rtcu-checkpoint-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { replayUpgrade, simWorldScenarios } from './GOAL-TRAIN-CULPRIT-REBOARD-AFTER-HANDOFF-PROOF.js';

test('serve excludes same-head culprits and drops across handoff and crash, then boards a push', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-reboard-'));
  try { await replayUpgrade(root); }
  finally { rmSync(root, { recursive: true, force: true }); }
});

// A filesystem failure at the real ledger boundary occurs before A can retire.
test('scenario reports an early A failure instead of waiting for retirement', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-reboard-failure-'));
  mkdirSync(join(root, 'train.jsonl'));
  const ctx = { universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const outcome = await Promise.race([
      simWorldScenarios[0]!.run(ctx),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('scenario stuck waiting for retirement')), 500); }),
    ]);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.diff).toContain('EISDIR');
  } finally {
    if (timer) clearTimeout(timer);
    rmSync(root, { recursive: true, force: true });
  }
});

import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the classic ratchet accepts the relocated ledger and rejects deletion of its canonical path', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'classic-ratchet-ctr4-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'release',
      runId: 'test-classic-ratchet-ctr4-stale',
      only: 'CLASSIC-RATCHET-CTR4-STALE',
      seed: 1,
      engine: 'graph',
      stateRoot,
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(summary.scenarios.map(({ actual, verdict, diffFirstLine }) => ({ actual, verdict, diffFirstLine })))
      .toEqual([{ actual: 'pass', verdict: 'pass', diffFirstLine: null }]);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

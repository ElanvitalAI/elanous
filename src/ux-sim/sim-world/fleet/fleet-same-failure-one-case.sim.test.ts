import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('same failure case scene, seed 1', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fleet-same-failure-one-case-'));
  try {
    const result = await runSimWorlds({
      worldId: 'fleet',
      seed: 1,
      engine: 'legacy',
      only: 'FLEET-SAME-FAILURE-ONE-CASE',
      stateRoot,
      runId: 'fleet-same-failure-one-case-seed-1',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map((row) => [row.engine, row.scenario, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'FLEET-SAME-FAILURE-ONE-CASE', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 180_000);

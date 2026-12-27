import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('ops/LOOP-OK-FROM-PRIMARY-KPI checks real coordinator last-ticks on seeds 1..3', async () => {
  const root = mkdtempSync(join(tmpdir(), 'loop-primary-kpi-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({ worldId: 'ops', only: 'LOOP-OK-FROM-PRIMARY-KPI', seed, engine: 'legacy',
        stateRoot: root, runId: `loop-primary-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.scenario, row.verdict, row.observedReason, row.diffFirstLine])).toEqual([
        ['LOOP-OK-FROM-PRIMARY-KPI', 'pass', null, null],
      ]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

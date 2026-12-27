import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('supervisors/OPEN-FINDINGS-CLOSED-LOOP-OK-FROM-PRIMARY-KPI verifies real last-tick.json kpiOk across two seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'open-findings-loop-kpi-'));
  try {
    for (const seed of [1, 2]) {
      const result = await runSimWorlds({
        worldId: 'supervisors',
        only: 'OPEN-FINDINGS-CLOSED-LOOP-OK-FROM-PRIMARY-KPI',
        seed,
        engine: 'legacy',
        stateRoot: root,
        runId: `open-findings-loop-kpi-${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.scenario, row.verdict, row.observedReason, row.diffFirstLine])).toEqual([
        ['OPEN-FINDINGS-CLOSED-LOOP-OK-FROM-PRIMARY-KPI', 'pass', null, null],
      ]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

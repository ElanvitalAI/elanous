import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('supervisors/KPI-OK-NEEDS-EVERY-PRIMARY-MEASURED writes real locked tick verdicts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'all-primary-kpis-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({ worldId: 'supervisors', only: 'KPI-OK-NEEDS-EVERY-PRIMARY-MEASURED', seed,
        engine: 'legacy', stateRoot: root, runId: `primary-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.scenario, row.verdict, row.observedReason, row.diffFirstLine])).toEqual([
        ['KPI-OK-NEEDS-EVERY-PRIMARY-MEASURED', 'pass', null, null],
      ]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

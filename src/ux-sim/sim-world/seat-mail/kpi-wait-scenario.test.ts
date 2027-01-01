import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('WATCH-KPI-METRIC-COND done-when scene', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'kpi-wait-'));
  try {
    const result = await runSimWorlds({
      worldId: 'seat-mail', only: 'WATCH-KPI-METRIC-COND-SEAT-MAIL', engine: 'both', seed: 1,
      stateRoot: universeRoot, runId: 'kpi-wait', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios).toHaveLength(2);
    for (const row of result.scenarios) {
      expect(row).toMatchObject({ scenario: 'WATCH-KPI-METRIC-COND-SEAT-MAIL', verdict: 'pass' });
    }
    expect(result.ok).toBe(true);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

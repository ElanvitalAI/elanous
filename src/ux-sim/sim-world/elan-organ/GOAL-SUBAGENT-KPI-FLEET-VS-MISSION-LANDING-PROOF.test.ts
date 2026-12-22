import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const id of ['SUBAGENT-KPI-NATIVE-PATH', 'SUBAGENT-KPI-DUPLICATE-PROVENANCE', 'GOAL-SUBAGENT-KPI-FLEET-VS-MISSION-LANDING-PROOF', 'SUBAGENT-KPI-MISSING-PROVENANCE', 'SUBAGENT-KPI-WINDOW-BOUNDARY']) {
  test(id, async () => {
    const root = mkdtempSync(join(tmpdir(), 'landing-kpi-'));
    try {
      const result = await runSimWorlds({ worldId: 'elan-organ', only: id, engine: 'both', seed: 1,
        runId: 'landing-kpi', stateRoot: root, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(r => [r.engine, r.verdict, r.diffFirstLine])).toEqual([
        ['legacy', 'pass', null], ['graph', 'pass', null],
      ]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
}

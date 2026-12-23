import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './subagent-kpi-share-promotion.js';

test.each(simWorldScenarios.map(s => s.id))('%s through fed KPI entry', async only => {
  const root = mkdtempSync(join(tmpdir(), 'subagent-kpi-'));
  try {
    const result = await runSimWorlds({ worldId: 'elan-organ', only, engine: 'both', seed: 1,
      runId: 'capsule-kpi', stateRoot: root, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(r => [r.scenario, r.engine, r.verdict, r.diffFirstLine])).toEqual([
      [only, 'legacy', 'pass', null], [only, 'graph', 'pass', null],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

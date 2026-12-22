import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './GOAL-TRAIN-MANAGER-SWEEP-BUDGET-PROOF.js';
for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'sweep-budget-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: scene.id, engine: 'legacy', seed: 1,
      stateRoot: root, runId: scene.id, expectBaseFile: null, isolate: 'inline' });
    if (!result.ok) console.error(JSON.stringify(result.scenarios));
    expect(result.scenarios.map(r => r.actual)).toEqual(['pass']);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

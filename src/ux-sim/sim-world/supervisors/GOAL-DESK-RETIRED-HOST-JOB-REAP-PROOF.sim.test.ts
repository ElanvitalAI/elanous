import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './GOAL-DESK-RETIRED-HOST-JOB-REAP-PROOF.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'desk-retired-reap-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: scene.id, engine: 'both', seed: 1,
      stateRoot: universeRoot, runId: scene.id, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(r => r.actual)).toEqual(['pass', 'pass']);
    expect(result.ok).toBe(true);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);

import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './child-harness-7verbs.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'seven-verbs-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: scene.id, runId: scene.id, seed: 1,
      engine: 'both', stateRoot, isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict]), JSON.stringify(result.scenarios)).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

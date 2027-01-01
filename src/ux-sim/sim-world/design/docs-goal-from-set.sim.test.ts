import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('DOCS-GOAL-FROM-SET runs on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'docs-goal-sim-'));
  try {
    const result = await runSimWorlds({ worldId: 'design', seed: 1, engine: 'both', only: 'DOCS-GOAL-FROM-SET', stateRoot: root, runId: 'docs-goal', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => `${row.scenario}@${row.engine}:${row.verdict}`).sort()).toEqual([
      'DOCS-GOAL-FROM-SET@graph:pass', 'DOCS-GOAL-FROM-SET@legacy:pass',
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);

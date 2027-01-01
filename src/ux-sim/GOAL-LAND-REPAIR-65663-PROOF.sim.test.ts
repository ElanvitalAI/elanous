import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('the ChatLayout ACP unmount and waiting-goal proof scene runs through both simulation engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-65663-'));
  try {
    const run = await runSimWorlds({
      stateRoot: root,
      runId: 'land-repair-65663',
      worldId: 'supervisors',
      only: 'GOAL-LAND-REPAIR-65663-PROOF',
      seed: 1,
      engine: 'both',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(run.scenarios.map((row) => row.diffFirstLine)).toEqual([null, null]);
    expect(run.scenarios.map((row) => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
    expect(run.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000); // source: #65663

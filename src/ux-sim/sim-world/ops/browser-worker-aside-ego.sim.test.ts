import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('BROWSER-WORKER-ASIDE-EGO sim scene passes its registered expectation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-browser-worker-aside-ego-'));
  try {
    const result = await runSimWorlds({
      worldId: 'ops',
      seed: 1,
      engine: 'both',
      only: 'BROWSER-WORKER-ASIDE-EGO',
      stateRoot: root,
      runId: 'browser-worker-aside-ego',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map((row) => [row.scenario, row.engine, row.verdict])).toEqual([
      ['BROWSER-WORKER-ASIDE-EGO', 'legacy', 'pass'],
      ['BROWSER-WORKER-ASIDE-EGO', 'graph', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

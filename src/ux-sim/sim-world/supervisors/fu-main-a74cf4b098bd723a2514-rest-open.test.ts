import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the registered supervisor scene runs the atelier panel kinds one-policy regression', async () => {
  const root = mkdtempSync(join(tmpdir(), 'atelier-panel-kinds-scene-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      only: 'FU-MAIN-A74CF4B098BD723A2514-REST-OPEN',
      seed: 1,
      engine: 'legacy',
      runId: 'proof',
      stateRoot: root,
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([['legacy', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 150_000);

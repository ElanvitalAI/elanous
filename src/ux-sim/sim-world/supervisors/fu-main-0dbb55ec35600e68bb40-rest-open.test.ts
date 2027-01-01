import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the registered supervisor scene runs the placement doors real hold observations regression', async () => {
  const root = mkdtempSync(join(tmpdir(), 'placement-hold-scene-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      only: 'FU-MAIN-0DBB55EC35600E68BB40-REST-OPEN',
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

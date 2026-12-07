import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('CEO-TG-TO-ELS-OP-LIVE records the synthetic cutover and recovery', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ceo-sim-'));
  try {
    const result = await runSimWorlds({
      worldId: 'els', seed: 1, engine: 'graph', only: 'CEO-TG-TO-ELS-OP-LIVE',
      stateRoot: root, runId: 'ceo-tg-op', expectBaseFile: null, isolate: 'inline',
    });
    if (!result.ok) throw new Error(JSON.stringify(result.scenarios));

    expect(result.scenarios.map(row => [row.scenario, row.verdict])).toEqual([
      ['CEO-TG-TO-ELS-OP-LIVE', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

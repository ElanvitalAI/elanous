import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const id = 'GOAL-LAND-REPAIR-65791-PROOF';

test('foreground dispatch keeps streamed output when the text observer throws', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-65791-'));
  try {
    const result = await runSimWorlds({
      stateRoot: root,
      runId: 'land-repair-65791',
      worldId: 'supervisors',
      only: id,
      seed: 1,
      engine: 'both',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

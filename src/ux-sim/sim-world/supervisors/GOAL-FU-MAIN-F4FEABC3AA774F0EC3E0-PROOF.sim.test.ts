import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('subagent-code-member recovery runs the fixed and repair-removed tests through the registered scene', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-f4fe-proof-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const only = 'GOAL-FU-MAIN-F4FEABC3AA774F0EC3E0-PROOF';
    const summary = await runSimWorlds({
      worldId: 'supervisors',
      seed: 1,
      engine: 'both',
      only,
      expectBaseFile: null,
      runId: 'fu-main-f4fe-proof',
      stateRoot,
      packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'),
      isolate: 'inline',
    });
    expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict, diffFirstLine }) => [scenario, engine, expected, actual, verdict, diffFirstLine])).toEqual([
      [only, 'legacy', 'green', 'pass', 'pass', null],
      [only, 'graph', 'green', 'pass', 'pass', null],
    ]);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);

import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('GOAL-FU-RECOVERY-8B5F16EF0D2D478157F6-257-PROOF passes on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-recovery-257-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      seed: 1,
      engine: 'both',
      only: 'GOAL-FU-RECOVERY-8B5F16EF0D2D478157F6-257-PROOF',
      stateRoot,
      runId: 'fu-recovery-257',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map((s) => [s.engine, s.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120000);

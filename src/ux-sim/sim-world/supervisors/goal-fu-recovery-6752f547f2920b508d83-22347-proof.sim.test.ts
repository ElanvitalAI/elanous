import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('GOAL-LAND-REPAIR-65911-PROOF passes on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-recovery-22347-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      seed: 1,
      engine: 'both',
      only: 'GOAL-LAND-REPAIR-65911-PROOF',
      stateRoot,
      runId: 'fu-recovery-22347',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map((s) => [s.engine, s.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120000);

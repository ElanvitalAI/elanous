import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';

const id = 'GOAL-FU-MAIN-ED53FFA1D86A4A74CEB8-PROOF';

test('the recovery proof is registered and runs the reported test in both engines', async () => {
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-ed53ffa1-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot, runId: 'proof', expectBaseFile: null, isolate: 'sandbox', packKillMs: 30_000 });
    expect(result.scenarios.map(s => [s.engine, s.verdict]), JSON.stringify(result.scenarios)).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 90_000);

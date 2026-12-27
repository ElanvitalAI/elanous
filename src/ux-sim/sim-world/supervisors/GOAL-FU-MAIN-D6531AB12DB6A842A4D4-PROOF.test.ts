import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('the recovery proof runs SUBAGENT-HARVEST-PR-REFUSED through the supervisor world', async () => {
  const id = 'GOAL-FU-MAIN-D6531AB12DB6A842A4D4-PROOF';
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === id)).toBe(true);
  const root = mkdtempSync(join(tmpdir(), 'fu-main-subagent-harvest-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      only: id,
      engine: 'legacy',
      seed: 1,
      stateRoot: root,
      runId: 'subagent-harvest-proof',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({ scenario: id, actual: 'pass', verdict: 'pass' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);

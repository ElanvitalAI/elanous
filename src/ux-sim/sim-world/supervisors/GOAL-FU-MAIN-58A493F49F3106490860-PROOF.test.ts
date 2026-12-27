import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('the recovery proof runs the named test through the supervisor world', async () => {
  const id = 'GOAL-FU-MAIN-58A493F49F3106490860-PROOF';
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === id)).toBe(true);
  const root = mkdtempSync(join(tmpdir(), 'fu-main-58a493-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      only: id,
      engine: 'legacy',
      seed: 1,
      stateRoot: root,
      runId: 'fu-main-58a493-proof',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios).toHaveLength(1);
    expect(result.scenarios[0]).toMatchObject({ scenario: id, actual: 'pass', verdict: 'pass' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);

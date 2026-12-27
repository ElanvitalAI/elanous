import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const id = 'GOAL-FU-MAIN-4E2622A5CF08F83DF079-PROOF';
test('the registered recovery scene checks the refusal, synthetic regression and real graph proof', async () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(row => row.id === id)).toBe(true);
  const root = mkdtempSync(join(tmpdir(), 'proof-only-recovery-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: id, engine: 'legacy', seed: 1, stateRoot: root, runId: 'proof-only-recovery', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(({ scenario, expected, actual, verdict }) => [scenario, expected, actual, verdict])).toEqual([[id, 'green', 'pass', 'pass']]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000);

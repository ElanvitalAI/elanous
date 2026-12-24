import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('timeout cleanup recovery retries the capsule and harvests an open PR', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-bc99291-proof-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const only = 'GOAL-FU-MAIN-BC99291DD4C298BB69C6-PROOF';
    const expectFile = join(packRoot, 'expect/supervisors', `${only}.json`);
    const summary = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only,
      expectBaseFile: null, runId: 'fu-main-bc99291-proof', stateRoot, packRoot, expectFile, isolate: 'inline' });
    expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict }) => [scenario, engine, expected, actual, verdict])).toEqual([
      [only, 'legacy', 'green', 'pass', 'pass'],
      [only, 'graph', 'green', 'pass', 'pass'],
    ]);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120000);

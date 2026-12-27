import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the recorded judge-main-red infra-error regression runs in both simulator engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-proof-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const only = 'GOAL-FU-MAIN-7861B6FCE5576717F16A-PROOF';
    const summary = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only,
      expectBaseFile: null, runId: 'fu-main-proof', stateRoot, packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict }) => [scenario, engine, expected, actual, verdict])).toEqual([
      [only, 'legacy', 'green', 'pass', 'pass'],
      [only, 'graph', 'green', 'pass', 'pass'],
    ]);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);

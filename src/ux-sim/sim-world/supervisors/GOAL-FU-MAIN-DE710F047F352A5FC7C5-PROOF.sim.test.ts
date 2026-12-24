import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('main failure and updated salvage contract are exercised by the recovery proof', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-de710-proof-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const only = 'GOAL-FU-MAIN-DE710F047F352A5FC7C5-PROOF';
    const summary = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only,
      expectBaseFile: null, runId: 'fu-main-de710-proof', stateRoot, packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict }) => [scenario, engine, expected, actual, verdict])).toEqual([
      [only, 'legacy', 'green', 'pass', 'pass'],
    ]);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 300_000);

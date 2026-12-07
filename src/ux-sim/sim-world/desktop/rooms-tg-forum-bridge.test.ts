import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('ROOMS-TG-FORUM-BRIDGE done-when scene', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'rooms-tg-sim-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop', seed: 1, engine: 'legacy', only: 'ROOMS-TG-FORUM-BRIDGE',
      expectBaseFile: null, stateRoot, runId: 'rooms-tg-contract', isolate: 'inline',
    });
    expect(result.scenarios.map(({ scenario, verdict, observedReason, diffFirstLine }) => ({ scenario, verdict, observedReason, diffFirstLine })))
      .toEqual([expect.objectContaining({ scenario: 'ROOMS-TG-FORUM-BRIDGE', verdict: 'pass' })]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

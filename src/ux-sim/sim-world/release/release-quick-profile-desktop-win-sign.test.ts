import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('quick Windows release rejects incomplete receipts and failed feed writes before retry', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'quick-win-'));
  try {
    const { scenarios } = await runSimWorlds({
      worldId: 'release', only: 'RELEASE-QUICK-PROFILE-DESKTOP-WIN-SIGN',
      runId: 'quick-win', seed: 1, engine: 'graph', stateRoot, isolate: 'inline', expectBaseFile: null,
    });
    expect(scenarios.map(({ verdict, diffFirstLine }) => ({ verdict, diffFirstLine })))
      .toEqual([{ verdict: 'pass', diffFirstLine: null }]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);

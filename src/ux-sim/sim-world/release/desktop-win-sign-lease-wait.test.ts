import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the Windows signing lease is waited for, and a failed signature holds only the Windows steps until a resume', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'win-sign-lease-'));
  try {
    const { scenarios } = await runSimWorlds({
      worldId: 'release', only: 'DESKTOP-WIN-SIGN-LEASE-WAIT',
      runId: 'win-sign-lease', seed: 1, engine: 'graph', stateRoot, isolate: 'inline', expectBaseFile: null,
    });
    expect(scenarios.map(({ verdict, diffFirstLine }) => ({ verdict, diffFirstLine })))
      .toEqual([{ verdict: 'pass', diffFirstLine: null }]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);

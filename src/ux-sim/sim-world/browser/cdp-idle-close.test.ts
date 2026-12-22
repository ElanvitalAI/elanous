import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('an unused Chrome is closed and abandoned profiles go', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'cdp-idle-'));
  try {
    const result = await runSimWorlds({ worldId: 'browser', seed: 1, engine: 'both', only: 'CDP-IDLE-CLOSE', stateRoot, runId: 'cdp-idle', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);

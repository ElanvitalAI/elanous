import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('land repair 54553 proof keeps both rebuild queue paths green', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-54553-'));
  try {
    const result = await runSimWorlds({ stateRoot, runId: 'proof', worldId: 'supervisors', only: 'COREFIX-48142', seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios).toEqual([expect.objectContaining({ scenario: 'COREFIX-48142', verdict: 'pass' })]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30000);

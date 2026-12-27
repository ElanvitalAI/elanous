import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('registered server scene exercises the real entrypoint with a synthetic barrier', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'heal-52273-'));
  try {
    const result = await runSimWorlds({ stateRoot, runId: 'proof', worldId: 'supervisors', only: 'LAND-REPAIR-52273-REST-REMAINING-REST-REMAINING-REST-REMAINING', seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios).toEqual([expect.objectContaining({ scenario: 'LAND-REPAIR-52273-REST-REMAINING-REST-REMAINING-REST-REMAINING', verdict: 'pass' })]);
    expect(result.ok).toBe(true);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30000);

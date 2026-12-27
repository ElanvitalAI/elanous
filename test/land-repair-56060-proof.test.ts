import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('CHECK-BOX-MAC-WATCH runs a normal mocked-Mac check and preserves its exit code', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-56060-'));
  try {
    const summary = await runSimWorlds({
      stateRoot, runId: 'land-repair-56060', worldId: 'supervisors',
      only: 'CHECK-BOX-MAC-WATCH', seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null,
    });
    expect(summary.scenarios).toEqual([expect.objectContaining({
      scenario: 'CHECK-BOX-MAC-WATCH', expected: 'green', verdict: 'pass', diffFirstLine: null,
    })]);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30_000);

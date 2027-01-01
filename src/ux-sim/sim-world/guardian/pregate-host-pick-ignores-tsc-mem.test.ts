import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds as runRegisteredSimWorlds } from '../kernel.js';

// Translate the original test's historical selector without altering engine results.
const runSimWorlds: typeof runRegisteredSimWorlds = options =>
  runRegisteredSimWorlds({ ...options, only: 'GUARDIAN-PREGATE-WAITS-FOR-TSC-MEM' });

test('guardian renamed registration runs on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'sim-pregate-renamed-'));
  try {
    const result = await runRegisteredSimWorlds({ worldId: 'guardian', seed: 1, engine: 'both', only: 'GUARDIAN-PREGATE-WAITS-FOR-TSC-MEM', stateRoot, runId: 'pregate-renamed', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.scenario, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'GUARDIAN-PREGATE-WAITS-FOR-TSC-MEM', 'pass', null],
      ['graph', 'GUARDIAN-PREGATE-WAITS-FOR-TSC-MEM', 'pass', null],
    ]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60_000);

for (const seed of [1, 2, 3, 4, 5]) {
  test(`guardian/PREGATE-HOST-PICK-IGNORES-TSC-MEM passes both engines seed ${seed}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'sim-pregate-room-'));
    try {
      const result = await runSimWorlds({ worldId: 'guardian', seed, engine: 'both', only: 'PREGATE-HOST-PICK-IGNORES-TSC-MEM', stateRoot, runId: `pregate-room-s${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(row => [row.engine, row.scenario, row.verdict, row.observedReason])).toEqual([
        ['legacy', 'GUARDIAN-PREGATE-WAITS-FOR-TSC-MEM', 'pass', null],
        ['graph', 'GUARDIAN-PREGATE-WAITS-FOR-TSC-MEM', 'pass', null],
      ]);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  }, 60_000);
}

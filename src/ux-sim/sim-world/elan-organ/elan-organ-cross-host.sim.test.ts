import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('ELAN-ORGAN-CROSS-HOST proves captain failover and writer lease recovery through SimKit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-organ-cross-host-'));
  try {
    const result = await runSimWorlds({
      worldId: 'elan-organ', only: 'ELAN-ORGAN-CROSS-HOST', engine: 'both',
      seed: 1, runId: 'cross-host', stateRoot: root, expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.scenario, row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['ELAN-ORGAN-CROSS-HOST', 'legacy', 'pass', null],
      ['ELAN-ORGAN-CROSS-HOST', 'graph', 'pass', null],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.each([1, 2])('M5-CROSS-HOST-LEASE-RECLAIM recovers once (seed %i)', async seed => {
  const root = mkdtempSync(join(tmpdir(), 'sim-organ-expiry-'));
  const only = 'M5-CROSS-HOST-LEASE-RECLAIM';
  try {
    const result = await runSimWorlds({
      worldId: 'elan-organ', only, engine: 'both', seed, runId: 'expiry',
      stateRoot: root, expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.scenario, row.engine, row.verdict, row.diffFirstLine])).toEqual([
      [only, 'legacy', 'pass', null],
      [only, 'graph', 'pass', null],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { checkCell } from './elan-organ-cross-host.js';

test('cell check reports every failing part on one line', () => {
  expect(checkCell([
    { part: 'C1.1', event: 'reclaim', expect: 1, observed: 0 },
    { part: 'E1.1', event: 'election', expect: 1, observed: 1 },
    { part: 'U1.1', event: 'members', expect: 5, observed: 4 },
  ])).toEqual({ ok: false, diff: 'C1.1 reclaim: expected 1, observed 0\u2028U1.1 members: expected 5, observed 4' });
});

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
}, 60_000);

test.each([1, 2, 3])('M5-CROSS-HOST-LEASE-RECLAIM recovers once (seed %i)', async seed => {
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
}, 60_000);

test('registered cross-host lease reclaim scene runs with its green expectation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-registered-expiry-'));
  try {
    const result = await runSimWorlds({
      worldId: 'elan-organ', only: 'M5-CROSS-HOST-LEASE-RECLAIM', engine: 'both',
      seed: 3, runId: 'registered-expiry', stateRoot: root, expectBaseFile: null, isolate: 'inline',
      expectFile: join(import.meta.dir, '../../worlds/expect/elan-organ/elan-organ-cross-host.json'),
    });
    expect(result.scenarios.map(row => [row.scenario, row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['M5-CROSS-HOST-LEASE-RECLAIM', 'legacy', 'pass', null],
      ['M5-CROSS-HOST-LEASE-RECLAIM', 'graph', 'pass', null],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

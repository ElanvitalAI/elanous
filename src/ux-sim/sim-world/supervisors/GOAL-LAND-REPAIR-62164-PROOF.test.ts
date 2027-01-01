import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { findHostPathLiterals } from '../../../../scripts/ratchets/host-path-literals.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the sealed work disk literal is rejected while the actual probe passes', () => {
  const file = 'src/kit/resource-facts/capacity.ts';
  const source = readFileSync(new URL('../../../kit/resource-facts/capacity.ts', import.meta.url), 'utf8');
  const line = source.split('\n').find(row => row.startsWith('export const WORK_DISK_FREE_KB ='));
  expect(line).toBeDefined();
  const baseline = source.replace(line!, '');
  const sealed = source.replace(line!, 'export const WORK_DISK_FREE_KB = `d="$HOME/fleet-work"`;');
  expect(findHostPathLiterals('', [], { [file]: { before: baseline, after: source } })).toEqual([]);
  expect(findHostPathLiterals('', [], { [file]: { before: baseline, after: sealed } })).toEqual([
    expect.objectContaining({ file, text: '$HOME/fleet-work' }),
  ]);
});

test('land repair proof runs the disk and path checks', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-62164-'));
  try {
    const summary = await runSimWorlds({ worldId: 'supervisors', runId: 'land-repair-62164', only: 'GOAL-LAND-REPAIR-62164-PROOF', seed: 1, engine: 'graph', stateRoot, isolate: 'inline', expectBaseFile: null });
    expect(summary.scenarios.map(({ actual, verdict }) => ({ actual, verdict }))).toEqual([{ actual: 'pass', verdict: 'pass' }]);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60000);

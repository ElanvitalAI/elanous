import { expect, test } from 'bun:test';
import { emptyCheckpointState, pruneCheckpoints } from './spot-checkpoint-hq.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';

test('supervisors proof runs through the simulation kernel', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-64200-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../ux-sim/worlds');
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only: 'GOAL-LAND-REPAIR-64200-PROOF',
      expectBaseFile: null, runId: 'land-repair-64200', stateRoot, packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    expect(result.scenarios.map(s => [s.scenario, s.expected, s.actual, s.verdict])).toEqual([
      ['GOAL-LAND-REPAIR-64200-PROOF', 'green', 'pass', 'pass'],
    ]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30000);

test('PR 64200 checkpoint behaviour works with main\'s newer behaviour', () => {
  const state = emptyCheckpointState();
  for (const goal of ['case', 'proof', 'other']) state.goals[goal] = {
    goal, host: 'host', ref: `refs/kept/${goal}`, head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    base: null, reason: null, at: '2026-12-27T00:00:00Z',
  };
  const ledger = { batches: {}, goals: {
    case: { status: 'carded' },
    proof: { status: 'carded', cls: 'missing-proof-evidence' },
    other: { status: 'carded' },
  } };
  expect(pruneCheckpoints(state, ledger, new Set(['case']))).toEqual(['other']);
  expect(Object.keys(state.goals).sort()).toEqual(['case', 'proof']);
  expect(pruneCheckpoints(state, ledger, new Set(['case']))).toEqual([]);
  expect(Object.keys(state.goals).sort()).toEqual(['case', 'proof']);
  const released = { batches: {}, goals: {
    case: { status: 'carded' },
    proof: { status: 'carded', cls: 'missing-proof-evidence', doctored: [{ cause: 'missing-proof-evidence', way: 'partial' }] },
  } };
  expect(pruneCheckpoints(state, released, new Set(['case']))).toEqual(['proof']);
  expect(pruneCheckpoints(state, released)).toEqual(['case']);
});

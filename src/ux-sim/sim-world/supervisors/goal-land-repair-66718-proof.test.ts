import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { fleetHandoffEvidence } from './land-repair-50119-fleet-handoff.js';

test('fleet handoff preserves the PR behavior alongside newer main behavior', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-repair-66718-'));
  try {
    const result = await runSimKit({ ref: 'supervisors/GOAL-LAND-REPAIR-66718-PROOF', seeds: [1],
      engine: 'both', isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true },
      parent, publish: () => null, sourceHead: null });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.scenes).toEqual(['GOAL-LAND-REPAIR-66718-PROOF']);
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
// source: #66718
}, 300_000);

test('independent handoffs preserve both cleanup records on sequential and concurrent runs', async () => {
  const expected: Awaited<ReturnType<typeof fleetHandoffEvidence>> = {
    calls: ['subagent', 'child:L2b:false'], state: 'done',
    left: ['/cow (busy)', '/worktree (locked)'], worktreesLeft: 2,
    promotedFrom: 'L2b', attemptBurned: false,
  };
  expect(await fleetHandoffEvidence(tmpdir())).toEqual(expected);
  expect(await fleetHandoffEvidence(tmpdir())).toEqual(expected);
  const concurrent = await Promise.all([fleetHandoffEvidence(tmpdir()), fleetHandoffEvidence(tmpdir())]);
  expect(concurrent).toEqual([expected, expected]);
});

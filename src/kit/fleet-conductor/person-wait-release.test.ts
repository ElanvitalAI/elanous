import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeDeps, makeGoal } from '../../ux-sim/sim-world/fleet/person-wait-frees-seat.js';
import { readLedger, runConductorNode, saveLedger, type Ledger } from './graph-nodes.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../worker/spot-checkpoint.js';
import { pauseGoalForPerson } from './person-wait.js';

test('unavailable checkpoints do not stop harvesting the blocked goal or its batchmate', async () => {
  for (const failure of ['missing-ref', 'fetch-failed', 'no-policy'] as const) {
    const dir = mkdtempSync(join(tmpdir(), 'person-wait-harvest-'));
    try {
      const state = { hosts: ['spot-paid-1'], launched: [], releasedPaid: [], nowMs: Date.UTC(2026, 11, 25) };
      const fixture = makeDeps(dir, state);
      const d = failure === 'no-policy' ? fixture : { ...fixture, checkpoint: loadSpotCheckpointPolicy(spotCheckpointPolicyPath(process.cwd())) };
      d.ports.fetchCheckpoints = () => failure === 'fetch-failed' ? { ok: false, detail: 'offline' } : { ok: true, refs: [] };
      const at = d.now.toISOString();
      const blocked = makeGoal('G', 'placed', at, { host: 'spot-paid-1', batch: 'b' });
      blocked.goal = `Choose the region?\n${blocked.goal}`;
      const ledger: Ledger = {
        goals: { G: blocked, H: makeGoal('H', 'placed', at, { host: 'spot-paid-1', batch: 'b' }) },
        batches: { b: { id: 'b', host: 'spot-paid-1', market: 'spot', goals: ['G', 'H'], at, state: 'placed', account: 'sim-acct', executionPath: 'capsule', hostClass: 'spot' } },
        pregates: {}, hostHolds: {},
      };
      saveLedger(d, ledger);
      d.ports.readBatch = () => JSON.stringify({ plan: { slots: { slots: 2 } }, envelopes: [
        { id: 'G', state: 'blocked', summary: 'blocked on decision: Choose the region?' },
        { id: 'H', state: 'done', summary: 'work completed' },
      ] });
      await runConductorNode('harvest', d);
      await runConductorNode('harvest', d);
      const after = readLedger(d);
      expect(after.batches.b?.state).toBe('harvested');
      expect(after.goals.G?.status).not.toBe('placed');
      expect(after.goals.H?.status).not.toBe('placed');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('a missing paid-server release hook is not reported as a released server', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'person-wait-release-'));
  try {
    const state = { hosts: ['spot-paid-1'], launched: [], releasedPaid: [], nowMs: Date.UTC(2026, 11, 25) };
    const fixture = makeDeps(dir, state);
    const { releasePaidServer: _unused, ...ports } = fixture.ports;
    const d = { ...fixture, ports };
    const at = d.now.toISOString();
    const ledger: Ledger = {
      goals: { G: makeGoal('G', 'placed', at, { host: 'spot-paid-1', batch: 'b' }) },
      batches: { b: { id: 'b', host: 'spot-paid-1', market: 'spot', goals: ['G'], at, state: 'placed', account: 'sim-acct', executionPath: 'capsule', hostClass: 'spot' } },
      pregates: {}, hostHolds: {},
    };
    saveLedger(d, ledger);
    const result = await pauseGoalForPerson(d, 'G', { question: 'Choose the region?' });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.freedPaidServer).toBeNull();
    expect(readLedger(d).goals.G?.status).toBe('waiting-person');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

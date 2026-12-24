import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyLaunchResult, askCutOffLaunches, launchFilePath, loadFleetConductorPolicy, nodePlace, readLedger, reconcileLaunchingBatches, runPendingLaunches, type ConductorPorts, type GoalRow, type LaunchJob } from '../../../kit/fleet-conductor/graph-nodes.js';
import { readFileSync } from 'node:fs';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-52071-PROOF', title: 'A refused mission preserves prior failure attribution',
  async run(ctx) {
    for (const mode of ['refused', 'accepted', 'deferred-refused', 'deferred-accepted', 'interrupted', 'uncertain'] as const) {
      const accepted = mode === 'accepted' || mode === 'deferred-accepted';
      const deferred = mode !== 'refused' && mode !== 'accepted';
      const dir = join(ctx.universeRoot, mode, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const now = new Date('2026-12-23T00:00:00Z');
      const goal: GoalRow = { id: 'EDIT', title: 'Edit', version: 'sim', kind: 'implement', world: 'ops', priority: 'P0', route: 'goal', done: '', why: '', status: 'verified', attempts: 1, at: now.toISOString(), triedHosts: [], stage: 'S2', reason: 'host/disk', owner: 'GUARDIAN', goal: 'Edit the file.' };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { EDIT: goal }, batches: {}, pregates: {} }));
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));
      const loaded = loadFleetConductorPolicy();
      const policy = { ...loaded, yield: { ...loaded.yield, explorationShare: 0, forcedCapsule: false } };
      let calls = 0;
      const ports = { hosts: () => ['fixture-one'], preemptible: () => false, githubLogin: () => true,
        missionAvailable: () => ({ door: 'native', why: 'authenticated' }), accountPin: () => ({ account: null, why: 'sim' }),
        launchMission: () => { calls++; return accepted ? { ok: true, id: 'mission-1' } : { ok: false, notStarted: true, detail: 'refused' }; },
        readMission: () => mode === 'interrupted' ? { nothing: true } : mode === 'uncertain' ? { unreachable: 'timeout' } : { status: 'running', id: 'mission-1' },
        launch: () => { throw new Error('unexpected capsule'); },
      } as unknown as ConductorPorts;
      const d = { dir, now, runId: 'sim', policy, ports, deferLaunch: deferred };
      const out = nodePlace(d);
      if (deferred) {
        const jobs = out.queuedLaunches as LaunchJob[];
        assert.equal(jobs.length, 1);
        const job = jobs[0]!;
        assert.equal(readLedger(d).goals.EDIT!.status, 'placed');
        if (mode === 'interrupted' || mode === 'uncertain') {
          // Reload the persisted reservation, then ask the host after the launch owner has timed out.
          const later = { ...d, now: new Date(now.getTime() + (policy.placement.launchTimeoutSec + 120) * 1000), ports: { ...ports, clock: () => now.getTime() + (policy.placement.launchTimeoutSec + 120) * 1000 } };
          const asked = askCutOffLaunches(later);
          reconcileLaunchingBatches(asked, readLedger(asked));
          assert.equal(calls, 0);
        } else {
          // The persisted job is what a restarted launcher reads, not a reconstructed answer.
          const stored = JSON.parse(readFileSync(launchFilePath(d, job.batchId), 'utf8')) as LaunchJob;
          const round = await runPendingLaunches(d, [stored]);
          assert.equal(round.open.length, 0);
          assert.equal(calls, 1, 'the real mission entrance must call the fake device');
          assert.equal(applyLaunchResult(d, stored, { ok: false, notStarted: true, detail: 'duplicate' }), 'stale');
        }
      } else assert.equal(calls, 1, 'the real mission entrance must call the fake device');
      const row = readLedger(d).goals.EDIT!;
      const expectPrior = !accepted && mode !== 'uncertain';
      assert.deepEqual([row.stage, row.reason, row.owner], expectPrior ? ['S2', 'host/disk', 'GUARDIAN'] : [undefined, undefined, undefined], mode);
      assert.equal(row.status, accepted || mode === 'uncertain' ? 'placed' : 'verified', mode);
    }
    return { ok: true };
  },
}];

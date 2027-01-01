// GOAL-FU-RECOVERY-17808180CE7C0CDFC556-5571-PROOF — placement yields ordinary goals after repair time
// CAUSE: src/kit/fleet-conductor/graph-nodes.ts — the native repair-turn could replace the lead after chosenRepair was set, so repair preparation time was charged as ordinary work and the remaining free seat stayed behind place-time.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = 1_000_000;
const goal = (id: string, kind: string): GoalRow => ({
  id, version: 'sim', kind, world: 'ops', priority: 'P0', title: id, done: 'done', route: 'goal', why: '', status: 'verified', attempts: 0,
  at: new Date(NOW).toISOString(), triedHosts: [], goal: `Do ${id}`,
});

function makeWorld(root: string, repairTurn = false) {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const repair = goal('LAND-REPAIR-38', 'land-repair');
  const ordinary = goal('ORDINARY-5571', 'implement');
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [repair.id]: repair, [ordinary.id]: ordinary }, batches: {}, pregates: {} }));
  if (repairTurn) {
    // A previous feature turn makes repair due while the shared queue starts with ordinary work.
    const prior = { id: 'prior-feature', host: 'host-a', goals: ['prior'], goalKinds: { prior: 'implement' }, at: new Date(NOW - 60_000).toISOString(), state: 'done', account: null, executionPath: 'capsule' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [ordinary.id]: ordinary, [repair.id]: repair }, batches: { [prior.id]: prior }, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'fu-recovery-proof', paths: { local: {}, spot: {} }, limited: {} }));
  }
  let clock = NOW;
  const launched: string[] = [];
  const batches: string[][] = [];
  let doorReads = 0;
  const ports: ConductorPorts = {
    hosts: () => repairTurn ? ['host-a', 'host-b'] : ['host-a'],
    ...(repairTurn ? { missionAvailable: () => { doorReads++; return { door: 'native' }; }, launchMission: () => ({ ok: false, detail: 'unexpected mission' }) } : {}),
    // The native turn has one seat on each of two servers: a seat for two would let both goals start together, and nothing would wait for the time.
    resourceRoom: (_host: string, used: number) => { const cap = repairTurn ? 1 : 4; return { cap, left: Math.max(0, cap - used), slots: cap }; },
    ...(repairTurn ? { poolSpots: () => [{ host: 'host-a', open: true }, { host: 'host-b', open: true }] } : {}),
    batchHost: (hostname: string) => ({ hostname, cpus: 64, load1: 1, totalRamMb: 524288, freeRamMb: 500000 }),
    preemptible: () => false,
    throughput: () => ({ lands: null, target: null }),
    boards: () => [],
    accountPin: () => ({ account: null, why: 'simulated host' }),
    mail: () => true,
    prView: () => ({ state: 'OPEN', isDraft: true, head: 'a'.repeat(40), branch: 'fleet/land-repair-38', title: 'fleet: repair 38', labels: [] }),
    openPrs: () => [{ number: 38, state: 'OPEN', isDraft: true, headRefOid: 'a'.repeat(40), headRefName: 'fleet/land-repair-38', baseRefName: 'main', title: 'fleet: repair 38', body: '', labels: [], files: [] }],
    launch: (_host: string, _batch: string, rows: readonly { id: string }[]) => {
      batches.push(rows.map(row => row.id));
      launched.push(...rows.map(row => row.id));
      clock += 9_500; // repair preparation consumes most of the ten-second focused budget
      if (repairTurn) clock += 1_000; // launch latency takes the pass beyond the budget
      return { ok: true, detail: 'started' };
    },
  } as unknown as ConductorPorts;
  const policy = loadFleetConductorPolicy();
  const focusedPolicy = {
    ...policy,
    mix: { ...policy.mix, featureShare: repairTurn ? 0.5 : 0 },
    placement: { ...policy.placement, placeBudgetSec: 10 },
    refill: { ...policy.refill, otherShare: 0.4 },
    ...(repairTurn ? { yield: { ...policy.yield, explorationShare: 0, forcedCapsule: true } } : {}),
  };
  const deps: ConductorDeps = { dir, ports, policy: focusedPolicy, now: new Date(NOW), runId: 'fu-recovery-proof', deferLaunch: false };
  const restore = Date.now;
  Date.now = () => clock;
  return { dir, deps, launched, batches, doorReads: () => doorReads, restore, ordinary, repair };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-17808180CE7C0CDFC556-5571-PROOF',
  title: 'Placement yields ordinary goals after repair time',
  async run(ctx) {
    const w = makeWorld(ctx.universeRoot);
    try {
      const out = nodePlace(w.deps);
      const ledger = readLedger(w.deps);
      assert.equal(out.outcome, 'placed');
      assert.deepEqual(w.launched, ['LAND-REPAIR-38', 'ORDINARY-5571'], JSON.stringify({ out, ledger, launched: w.launched }));
      assert.equal(ledger.goals[w.repair.id]?.status, 'placed');
      assert.equal(ledger.goals[w.ordinary.id]?.status, 'placed');
      assert.equal((out.left as number | undefined) ?? 0, 0);
      // Run the native repair-turn separately; preserve the original scene and its checks.
      w.restore();
      rmSync(join(ctx.universeRoot, 'loop-agents'), { recursive: true, force: true });
      const turn = makeWorld(ctx.universeRoot, true);
      try {
        const turnOut = nodePlace(turn.deps);
        const turnLedger = readLedger(turn.deps);
        assert.deepEqual(turn.batches, [[turn.repair.id], [turn.ordinary.id]], `expected separate repair then ordinary launches; observed ${JSON.stringify({ batches: turn.batches, out: turnOut })}`);
        assert.ok(turn.doorReads() > 0, 'native mission door must be inspected');
        assert.equal(turnLedger.goals[turn.repair.id]?.status, 'placed');
        assert.equal(turnLedger.goals[turn.ordinary.id]?.status, 'placed', 'ordinary goal must use the reserved time after repair');
        assert.equal(turnOut.left, 0, 'no goal should remain behind place-time');
      } finally { turn.restore(); }
      ctx.recorder.event('fu-recovery-17808180ce7c0cdfc556-5571.green', {
        hold: 'place-time', repair: w.repair.id, ordinary: w.ordinary.id, launched: w.launched,
      });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`place-time remained after repair work: ${String(error).replace(/\s+/gu, ' ')}`, 'GOAL-FU-RECOVERY-17808180CE7C0CDFC556-5571-PROOF');
    } finally {
      Date.now = w.restore;
      rmSync(join(ctx.universeRoot, 'loop-agents'), { recursive: true, force: true });
    }
  },
}];

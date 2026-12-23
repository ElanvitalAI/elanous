// HOST-WORK-COUNTED-TOGETHER · test universe: the shipped server picker over the desk's job files and the fleet's ledger.
// S: the desk and the fleet both pick a server by its load. C: a reading does not show a start for 90 s, and each lane added only its own
//    starts, so checks and missions filled one idle server together (12-23 08:42: a 14-core server at 618 %). Q: does the picker add both?
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileDeskStore, type Job } from '../../../kit/gate-desk/index.js';
import { deskRoot } from '../../../kit/gate-desk/paths.js';
import { fleetResourceRoom, gatePlacement, type PlacementRoom, type RunningBody } from '../../../kit/gate-desk/placement.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { judgeReadiness, loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HOST-WORK-COUNTED-TOGETHER-PROOF', title: 'Checks and missions just placed on one server are counted together',
  async run(ctx) {
    try {
      const now = Date.now(), gib = 2 ** 20, at = (min: number) => new Date(now - min * 60_000).toISOString();
      const checks = { epoch: '1', tailnet: 'ok', bun: '1', node: 'v99.0.0', git: 'git', repo: '/source', modules: '/source', native: 'ok',
        root_free_kb: String(120 * gib), disk_free_kb: String(120 * gib), mem_total_kb: String(64 * gib), root_scratch: 'ok', data_disk: 'ok', gate_mirror: 'ok', gate_runtime: 'ok',
        pty_spawn: 'ok', work_tree: 'true', git_name: 'worker', git_email: 'worker@example.invalid', worker_identity: 'ok', impl_role: 'ok', gate_role: 'ok', relay_status: 'ok', unheld: 'ok', tailnet_name: 'ok' };
      const readiness = { ...judgeReadiness(checks, loadReadinessPolicy(), 0), at: at(1), repoLagH: 0 };
      const fact = { host: 'server-a', roles: ['gate', 'test-shard', 'hand'], tags: ['role:gate', 'role:test-shard', 'role:hand'], paid: false, paidApproved: false, hq: false, health: 'healthy',
        registryHealth: 'ready', priority: 1, ncpu: 14, note: null, source: 'ledger', load1: 2, memAvailGb: 60, diskFreeMb: 400 * 1024, loadAt: at(1), readiness,
        capability: healMeasurements(readiness, null) } as unknown as HostFact;
      const state = ctx.universeRoot, fleetDir = join(state, 'loop-agents', 'fleet-conductor');
      type Work = { checks?: number; missions?: number; host?: string; startedMin?: number };
      /** Ask the picker for one more check, or for one more mission of the fleet, on a server whose last reading was idle. */
      const place = ({ checks: n = 0, missions = 0, host = 'server-a', startedMin = 0 }: Work): RunningBody[] => {
        rmSync(deskRoot(state), { recursive: true, force: true }); mkdirSync(fleetDir, { recursive: true });
        const desk = fileDeskStore(deskRoot(state), () => now);
        for (let i = 0; i < n; i++) desk.write({ schema: 1, key: `check-${i}`, kind: 'pregate-light', by: 'OP', params: {}, status: 'running', attempt: 1,
          submittedAt: at(20), queuedAt: at(20), updatedAt: at(startedMin), host, startedAt: at(startedMin) } satisfies Job);
        const goals = Array.from({ length: missions }, (_, i) => `goal-${i}`);
        writeFileSync(join(fleetDir, 'ledger.json'), JSON.stringify({ goals: {}, batches: missions
          ? { one: { id: 'one', host, goals, state: 'placed', at: at(startedMin), resourceBody: 'child-harness' } } : {} }));
        return goals.map(() => ({ body: 'child-harness', at: at(startedMin) }));
      };
      const ask = (work: Work, asker: 'desk' | 'fleet' = 'desk') => {
        const bodies = place(work);
        const rooms: Record<string, PlacementRoom> = {};
        const order = gatePlacement(now, { event: () => {} }, state, { facts: [fact], slots: null, evidence: [fact] })(asker === 'desk'
          ? { action: 'gate-pregate', kind: 'pregate', purpose: 'pregate', candidates: [{ host: 'server-a', free: 9 }], rooms }
          : { action: 'fleet-goal', kind: 'fleet-batch', purpose: 'ta-launch', body: 'child-harness', candidates: [{ host: 'server-a', inflight: bodies.length, bodies }], rooms });
        return order.length ? 'taken' : `${rooms['server-a']?.why}: ${rooms['server-a']?.detail ?? ''}`;
      };
      const seen = {
        idle: ask({}), fourChecks: ask({ checks: 4 }), fourMissions: ask({ missions: 4 }), both: ask({ checks: 4, missions: 4 }),
        // edges: the reading already shows them · the same work on another server
        settled: ask({ checks: 4, missions: 4, startedMin: 10 }), elsewhere: ask({ checks: 4, missions: 4, host: 'server-b' }),
        // the fleet hears about the checks, and its own missions are charged once
        fleetIdle: ask({}, 'fleet'), fleetOwn: ask({ missions: 4 }, 'fleet'), fleetAfterChecks: ask({ checks: 5 }, 'fleet'),
      };
      // The fleet's own entry with only a count (no body list): the four missions are charged once, so the room is the one the list gives.
      const four = place({ missions: 4 }), room = (listed: boolean) => fleetResourceRoom('server-a', 4, 'child-harness', now, state,
        { facts: [fact], slots: null, evidence: [fact] }, { event: () => {} }, listed ? four : undefined);
      const counted = { byCount: room(false).left, byList: room(true).left };
      // Two paid fixed servers read idle and one may be the fallback. The first in order just got the work, so the idle peer takes the check.
      const fixed = ['server-a', 'server-b'].map((host, i) => ({ ...fact, host, priority: i + 1, paid: true, paidApproved: true, tags: [...fact.tags!, 'billing:ondemand'] }) as HostFact);
      const fallback = (work: Work) => { place(work); return gatePlacement(now, { event: () => {} }, state, { facts: fixed, slots: null, evidence: fixed })(
        { action: 'gate-pregate', kind: 'pregate', purpose: 'pregate', candidates: fixed.map(f => ({ host: f.host, free: 9 })) }); };
      const fixedPicks = { idle: fallback({}), afterWork: fallback({ checks: 4, missions: 4 }) };
      // The fleet asks the same: the first in order is full of the fleet's own missions, so the idle peer is the fallback and takes the next one.
      const fleetFallback = (missions: number) => { const bodies = place({ missions }); return gatePlacement(now, { event: () => {} }, state, { facts: fixed, slots: null, evidence: fixed })(
        { action: 'fleet-goal', kind: 'fleet-batch', purpose: 'pregate', body: 'child-harness', candidates: fixed.map((f, i) => ({ host: f.host, free: 9, ...(i ? { inflight: 0, bodies: [] } : { inflight: bodies.length, bodies }) })) }); };
      const fleetPicks = { idle: fleetFallback(0), full: fleetFallback(9) };
      ctx.recorder.event('host.work.together', { ...seen, counted, fixedPicks, fleetPicks });
      const taken = Object.entries(seen).filter(([, v]) => v === 'taken').map(([k]) => k);
      assert.deepEqual(taken, ['idle', 'fourChecks', 'fourMissions', 'settled', 'elsewhere', 'fleetIdle', 'fleetOwn'], JSON.stringify(seen));
      assert.match(seen.both, /^overloaded: .*14 cores just placed/u, JSON.stringify(seen));
      assert.ok(counted.byCount > 0 && counted.byCount === counted.byList, JSON.stringify(counted));
      assert.deepEqual(fixedPicks, { idle: ['server-a'], afterWork: ['server-b'] });
      assert.deepEqual(fleetPicks, { idle: ['server-a'], full: ['server-b'] });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];

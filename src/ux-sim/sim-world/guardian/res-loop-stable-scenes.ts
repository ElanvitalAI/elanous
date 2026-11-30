// SIM-WORLD guardian · RES-LOOP-STABLE (0.4.2 P0).
// Verifies the autonomous resource-kingdom closed loop over 24h virtual clock, all 4 required failure paths
// (read-fail · write-fail · concurrent pressure · loop restart), and empty/large input edges (0 human · 0 violations).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadResLoopPolicy, loadResLoopStateStrict, resLoopEventsPath, resLoopStatePath, runResLoopTick,
  type ResLoopBoundary,
} from '../../../res-graphs/res-loop-stable.js';
import type { VmDemandSignal } from '../../../res-graphs/vm-actuator-one.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-01T00:00:00.000Z');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

const calmDemand: VmDemandSignal = {
  waiters: 0, localFreeSlots: 4, avgLoadPerCpu: 0.2, sustainMin: 0,
  burstActive: false, burstWantsVmUp: false, gateWaitMin: 0, landQueue: 0, minutesToCut: null,
};
const highDemand: VmDemandSignal = {
  waiters: 5, localFreeSlots: 0, avgLoadPerCpu: 1.6, sustainMin: 20,
  burstActive: true, burstWantsVmUp: true, gateWaitMin: 15, landQueue: 8, minutesToCut: 45,
};

function makeFakeBoundary(opts: {
  readonly passingHosts?: readonly string[];
  readonly startDelayMs?: number;
} = {}): {
  readonly boundary: ResLoopBoundary;
  readonly running: Set<string>;
  readonly startCalls: string[];
  readonly stopCalls: string[];
  readonly verified: string[];
} {
  const running = new Set<string>();
  const startCalls: string[] = [];
  const stopCalls: string[] = [];
  const verified: string[] = [];
  const passing = new Set(opts.passingHosts ?? []);
  const boundary: ResLoopBoundary = {
    async status(host) { return running.has(host) ? 'running' : 'stopped'; },
    async start(host, _leaseId, _reason) {
      if (opts.startDelayMs) await new Promise((r) => setTimeout(r, opts.startDelayMs));
      startCalls.push(host);
      running.add(host);
      return { ok: true, detail: `started ${host}` };
    },
    async realWork(host) {
      return running.has(host)
        ? { passed: true, exit: 0, summary: `real-work pass on ${host}` }
        : { passed: false, exit: 1, summary: `${host} not running` };
    },
    async stopVm(host) {
      stopCalls.push(host);
      running.delete(host);
      return { ok: true, detail: `stopped ${host}` };
    },
    async verifyNewHost(host) {
      verified.push(host);
      if (passing.has(host)) return { ok: true, detail: `real-work pass on ${host}`, slots: 2 };
      return { ok: false, detail: `real-work failed on ${host}` };
    },
  };
  return { boundary, running, startCalls, stopCalls, verified };
}

export const resLoopStableScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RES-LOOP-STABLE-24H',
    title: '24h virtual clock: pressure rise -> VM start 1 -> idle -> VM stop 1 -> new host real-work PASS -> enroll & route (0 human · 0 policy violations)',
    async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
      const policy = loadResLoopPolicy();
      const root = join(ctx.universeRoot, 'res-loop-24h');
      mkdirSync(root, { recursive: true });
      const goodHost = `sim-host-ok-${ctx.seed}`;
      const badHost = `sim-host-bad-${ctx.seed}`;
      const vmPool = [`sim-vm-${ctx.seed}-a`, `sim-vm-${ctx.seed}-b`];
      const fake = makeFakeBoundary({ passingHosts: [goodHost] });

      const ticksTotal = Math.floor((policy.resLoop.horizonHours * 60) / policy.resLoop.tickIntervalMin);
      const pressureTick = 2 + (ctx.seed % 4);
      const newHostTick = 20 + (ctx.seed % 6);
      const routeTick = newHostTick + 2;

      let badRouted = 0;
      let goodRouted = 0;
      for (let i = 0; i < ticksTotal; i++) {
        const now = new Date(T0 + i * policy.resLoop.tickIntervalMin * 60_000);
        const isPressure = i === pressureTick;
        const newHosts = i === newHostTick ? [{ host: badHost, slots: 2 }, { host: goodHost, slots: 2 }] : [];
        const tasks = i === routeTick ? [{ id: `t-${ctx.seed}-1` }, { id: `t-${ctx.seed}-2` }] : [];
        const res = await runResLoopTick({
          root, now, policy, boundary: fake.boundary,
          demand: isPressure ? highDemand : calmDemand,
          vmPool, newHosts, tasks, holder: `sim-24h-s${ctx.seed}-t${i}`,
        });
        if (!res.ok) return fail('tick-failed', { tick: i, res });
        for (const r of res.routed) {
          if (r.host === badHost) badRouted++;
          if (r.host === goodHost) goodRouted++;
        }
      }

      const finalState = loadResLoopStateStrict(root);
      const eventLines = readFileSync(resLoopEventsPath(root), 'utf8').trim().split('\n').length;
      ctx.recorder.event('guardian:res-loop-stable-24h', {
        seed: ctx.seed,
        ticks: finalState.stats.ticks,
        starts: finalState.stats.starts,
        stops: finalState.stats.stops,
        enrollments: finalState.stats.enrollments,
        enrollRejections: finalState.stats.enrollRejections,
        routed: finalState.stats.routed,
        goodRouted,
        badRouted,
        humanInterventions: finalState.stats.humanInterventions,
        policyViolations: finalState.stats.policyViolations,
        activeVmsEnd: Object.keys(finalState.activeVms).length,
        eventLines,
      });

      if (finalState.stats.ticks !== ticksTotal) return fail('ticks', finalState.stats);
      if (finalState.stats.starts !== 1 || fake.startCalls.length !== 1) return fail('starts', { stats: finalState.stats, startCalls: fake.startCalls });
      if (finalState.stats.stops !== 1 || fake.stopCalls.length !== 1) return fail('stops', { stats: finalState.stats, stopCalls: fake.stopCalls });
      if (finalState.stats.enrollments !== 1 || finalState.stats.enrollRejections !== 1) return fail('enroll', finalState.stats);
      if (goodRouted !== 2 || badRouted !== 0) return fail('routing', { goodRouted, badRouted });
      if (finalState.stats.humanInterventions !== 0 || finalState.stats.policyViolations !== 0) return fail('violations', finalState.stats);
      if (Object.keys(finalState.activeVms).length !== 0) return fail('active-left', finalState.activeVms);
      return { ok: true };
    },
  },
  {
    id: 'RES-LOOP-STABLE-FAULTS',
    title: 'failure paths: state read fail · state write fail · concurrent pressure · loop restart all fail closed with durable records and 0 duplicate starts',
    async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
      const policy = loadResLoopPolicy();
      const now = new Date(T0 + ctx.seed * 60_000);
      const vmPool = [`sim-vm-f-${ctx.seed}`];

      // 1) State read failure (corrupt res-loop-state.json) → fail closed: 0 enroll, 0 route, read-failed recorded.
      const readRoot = join(ctx.universeRoot, 'fault-read');
      mkdirSync(readRoot, { recursive: true });
      writeFileSync(resLoopStatePath(readRoot), '{corrupt-json');
      const readFake = makeFakeBoundary({ passingHosts: ['sim-host-r'] });
      const readRes = await runResLoopTick({
        root: readRoot, now, policy, boundary: readFake.boundary,
        demand: highDemand, vmPool,
        newHosts: [{ host: 'sim-host-r', slots: 2 }], tasks: [{ id: 'tr-1' }], holder: `fault-read-s${ctx.seed}`,
      });

      // 2) State write failure → fail closed: write-failed, not falsely PASS/enrolled/routed.
      const writeRoot = join(ctx.universeRoot, 'fault-write');
      mkdirSync(writeRoot, { recursive: true });
      const writeFake = makeFakeBoundary({ passingHosts: ['sim-host-w'] });
      const writeRes = await runResLoopTick({
        root: writeRoot, now, policy, boundary: writeFake.boundary,
        demand: calmDemand, vmPool,
        newHosts: [{ host: 'sim-host-w', slots: 2 }], tasks: [{ id: 'tw-1' }], holder: `fault-write-s${ctx.seed}`,
        writeState: () => { throw new Error('EIO: simulated state disk write failure'); },
      });

      // 3) Concurrent pressure (3 simultaneous ticks) → lock serializes, exactly 1 VM start, 0 duplicates.
      const concRoot = join(ctx.universeRoot, 'fault-concurrent');
      mkdirSync(concRoot, { recursive: true });
      const concFake = makeFakeBoundary({ startDelayMs: 25 });
      const concOuts = await Promise.all([0, 1, 2].map((k) => runResLoopTick({
        root: concRoot, now, policy, boundary: concFake.boundary,
        demand: highDemand, vmPool, tasks: [{ id: `tc-${k}` }], holder: `fault-conc-s${ctx.seed}-${k}`,
      })));
      const concBlocked = concOuts.filter((o) => o.duplicateBlocked).length;
      const concStarts = concOuts.reduce((acc, o) => acc + o.started.length, 0);

      // 4) Loop restart: start VM in first phase, discard in-memory state, resume from disk → stop + enroll + route.
      const restRoot = join(ctx.universeRoot, 'fault-restart');
      mkdirSync(restRoot, { recursive: true });
      const restHost = `sim-host-restart-${ctx.seed}`;
      const restFake = makeFakeBoundary({ passingHosts: [restHost] });
      const r1 = await runResLoopTick({
        root: restRoot, now, policy, boundary: restFake.boundary,
        demand: highDemand, vmPool, holder: `restart-1-s${ctx.seed}`,
      });
      // Fresh tick after restart: idle tick 1 stamps idleSince; idle tick 2 (+30m) stops VM & enrolls new host; tick 3 routes.
      const r2 = await runResLoopTick({
        root: restRoot, now: new Date(now.getTime() + 15 * 60_000), policy, boundary: restFake.boundary,
        demand: calmDemand, vmPool, holder: `restart-2-s${ctx.seed}`,
      });
      const r3 = await runResLoopTick({
        root: restRoot, now: new Date(now.getTime() + 45 * 60_000), policy, boundary: restFake.boundary,
        demand: calmDemand, vmPool, newHosts: [{ host: restHost, slots: 2 }], holder: `restart-3-s${ctx.seed}`,
      });
      const r4 = await runResLoopTick({
        root: restRoot, now: new Date(now.getTime() + 60 * 60_000), policy, boundary: restFake.boundary,
        demand: calmDemand, vmPool, tasks: [{ id: 'tr-after-restart' }], holder: `restart-4-s${ctx.seed}`,
      });
      const restFinal = loadResLoopStateStrict(restRoot);

      ctx.recorder.event('guardian:res-loop-stable-faults', {
        seed: ctx.seed,
        readPhase: readRes.phase,
        readEnrolled: readRes.enrolled.length,
        writePhase: writeRes.phase,
        writeEnrolled: writeRes.enrolled.length,
        concStarts,
        concStartCalls: concFake.startCalls.length,
        concBlocked,
        restartStarts: restFinal.stats.starts,
        restartStops: restFinal.stats.stops,
        restartEnrollments: restFinal.stats.enrollments,
        restartRouted: restFinal.stats.routed,
        restartViolations: restFinal.stats.policyViolations,
      });

      if (readRes.ok || readRes.phase !== 'read-failed' || readRes.enrolled.length !== 0 || readRes.routed.length !== 0) return fail('read-fail', readRes);
      if (writeRes.ok || writeRes.phase !== 'write-failed' || writeRes.enrolled.length !== 0 || writeRes.routed.length !== 0) return fail('write-fail', writeRes);
      if (concStarts !== 1 || concFake.startCalls.length !== 1 || concBlocked !== 2) return fail('concurrent', { concStarts, calls: concFake.startCalls, concBlocked });
      if (!r1.ok || !r2.ok || !r3.ok || !r4.ok) return fail('restart-ticks', { r1, r2, r3, r4 });
      if (restFinal.stats.starts !== 1 || restFinal.stats.stops !== 1 || restFinal.stats.enrollments !== 1 || restFinal.stats.routed !== 1 || restFinal.stats.policyViolations !== 0) {
        return fail('restart-stats', restFinal.stats);
      }
      return { ok: true };
    },
  },
  {
    id: 'RES-LOOP-STABLE-EDGES',
    title: 'edge inputs: empty input (clean no-op, 0 violations) and large input (12 candidate hosts + 40 tasks + 6 VMs capped at max_concurrent_vms, 0 violations)',
    async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
      const policy = loadResLoopPolicy();
      const now = new Date(T0 + ctx.seed * 60_000);

      // 1) Empty input
      const emptyRoot = join(ctx.universeRoot, 'edge-empty');
      mkdirSync(emptyRoot, { recursive: true });
      const emptyFake = makeFakeBoundary();
      const emptyRes = await runResLoopTick({
        root: emptyRoot, now, policy, boundary: emptyFake.boundary,
        demand: calmDemand, vmPool: [], newHosts: [], tasks: [], holder: `edge-empty-s${ctx.seed}`,
      });

      // 2) Large input: 12 candidate hosts (8 passing, 4 failing), 6 VMs, 40 tasks across 3 pressure ticks
      const largeRoot = join(ctx.universeRoot, 'edge-large');
      mkdirSync(largeRoot, { recursive: true });
      const goodHosts = Array.from({ length: 8 }, (_, i) => `sim-big-ok-${ctx.seed}-${i}`);
      const badHosts = Array.from({ length: 4 }, (_, i) => `sim-big-bad-${ctx.seed}-${i}`);
      const vmPool = Array.from({ length: 6 }, (_, i) => `sim-big-vm-${ctx.seed}-${i}`);
      const largeFake = makeFakeBoundary({ passingHosts: goodHosts });
      const allCands = [...goodHosts, ...badHosts].map((host) => ({ host, slots: 3 }));
      const tasks = Array.from({ length: 40 }, (_, i) => ({ id: `big-task-${ctx.seed}-${i}` }));

      const l1 = await runResLoopTick({
        root: largeRoot, now, policy, boundary: largeFake.boundary,
        demand: highDemand, vmPool, newHosts: allCands, tasks, holder: `edge-large-1-s${ctx.seed}`,
      });
      const l2 = await runResLoopTick({
        root: largeRoot, now: new Date(now.getTime() + 15 * 60_000), policy, boundary: largeFake.boundary,
        demand: highDemand, vmPool, holder: `edge-large-2-s${ctx.seed}`,
      });
      const l3 = await runResLoopTick({
        root: largeRoot, now: new Date(now.getTime() + 30 * 60_000), policy, boundary: largeFake.boundary,
        demand: highDemand, vmPool, holder: `edge-large-3-s${ctx.seed}`,
      });
      const largeState = loadResLoopStateStrict(largeRoot);

      ctx.recorder.event('guardian:res-loop-stable-edges', {
        seed: ctx.seed,
        emptyOk: emptyRes.ok,
        emptyStats: emptyRes.stats,
        largeActiveVms: Object.keys(largeState.activeVms).length,
        largeStarts: largeState.stats.starts,
        largeEnrollments: largeState.stats.enrollments,
        largeRejections: largeState.stats.enrollRejections,
        largeRouted: l1.routed.length,
        largeUnrouted: l1.unroutedTaskIds.length,
        largeViolations: largeState.stats.policyViolations,
      });

      if (!emptyRes.ok || emptyRes.stats?.starts !== 0 || emptyRes.stats?.routed !== 0 || emptyRes.stats?.policyViolations !== 0) {
        return fail('empty-edge', emptyRes);
      }
      if (!l1.ok || !l2.ok || !l3.ok) return fail('large-ticks', { l1, l2, l3 });
      // Capped at max_concurrent_vms = 2 even across 3 pressure ticks with 6 VMs available.
      if (Object.keys(largeState.activeVms).length !== policy.resLoop.maxConcurrentVms) return fail('vm-cap', largeState.activeVms);
      if (largeState.stats.enrollments !== 8 || largeState.stats.enrollRejections !== 4) return fail('large-enroll', largeState.stats);
      // 8 enrolled hosts * 2 verified slots (16) + 1 active VM * 4 slots (4) = 20 routed, 20 unrouted cleanly, 0 bad-host routes.
      if (l1.routed.length !== 20 || l1.unroutedTaskIds.length !== 20 || l1.routed.some((r) => badHosts.includes(r.host))) {
        return fail('large-routing', { routed: l1.routed.length, unrouted: l1.unroutedTaskIds.length });
      }
      if (largeState.stats.policyViolations !== 0 || largeState.stats.humanInterventions !== 0) return fail('large-violations', largeState.stats);
      return { ok: true };
    },
  },
];

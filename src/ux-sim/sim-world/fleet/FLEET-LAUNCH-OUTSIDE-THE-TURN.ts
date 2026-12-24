// ONE-FLEET-LAUNCH-ROUND — the place node decides who gets which goal while it holds the ledger, and starts the bodies after it has let the ledger go.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  launchFilePath,
  loadFleetConductorPolicy,
  nodeCheckpoint,
  nodePlace,
  readLedger,
  runConductorNode,
  runLaunchFile,
  saveLedger,
  type BatchRow,
  type ConductorDeps,
  type ConductorPorts,
  type Ledger,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { parse } from 'yaml';
import { nodeRefill } from '../../../kit/fleet-conductor/refill.js';
import { claimShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { parseSpotCheckpointPolicy } from '../../../worker/spot-checkpoint.js';
import { turnHolder } from '../../../kit/fleet-conductor/turn.js';
import { launchOwnerPath, ownLaunch } from '../../../kit/fleet-conductor/launch-owner.js';
import { goal } from './fleet-place-in-two-minutes.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'FLEET-LAUNCH-OUTSIDE-THE-TURN';
const T0 = Date.parse('2026-12-23T08:00:00Z');

function readEvents(dir: string): Array<Record<string, unknown>> {
  const p = join(dir, 'events.jsonl');
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>);
}

export function makeWorld(root: string, name: string, hosts: string[], ledger: Ledger) {
  const dir = join(root, name, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger, null, 1));
  let nowMs = T0;
  let maxConcurrent = 0;
  let active = 0;
  const activePerHost = new Map<string, number>();
  let maxPerHost = 0;
  const launched: Array<{ host: string; batchId: string; goals: string[] }> = [];
  const waiters = new Map<string, { resolve: (r: { ok: boolean; detail: string }) => void; host: string }>();
  let refuseHosts = new Set<string>();
  const unsureHosts = new Set<string>(), lentTo: Array<{ host: string; batch: string }> = [];
  let readBatchFn: ConductorPorts['readBatch'] = () => null;
  let drainFn: NonNullable<ConductorPorts['drain']> = () => null;
  let machineEndedFn: NonNullable<ConductorPorts['machineEnded']> = () => false;

  const ports: Partial<ConductorPorts> = {
    clock: () => nowMs,
    hosts: (_purpose, r) => (r ? r.candidates.map(c => c.host) : hosts),
    resourceRoom: (_h, inflight) => ({ cap: 1, left: Math.max(0, 1 - inflight), slots: 1 }),
    batchHost: () => ({ hostname: 'h', cpus: 16, load1: 1, totalRamMb: 131072, freeRamMb: 120000 }),
    preemptible: () => false,
    throughput: () => ({ lands: null, target: null }),
    boards: () => [],
    accountPin: () => ({ account: null, why: 'sim' }),
    mail: () => true,
    brain: async () => 'brief',
    readBatch: (...a) => readBatchFn(...a),
    drain: h => drainFn(h),
    machineEnded: (h, at) => machineEndedFn(h, at),
    endedBatches: async () => [],
    borrow: (host, batch) => {
      const had = lentTo.find(x => x.host === host);
      if (had) return `lent to ${had.batch}`;
      if (batch && host.startsWith('pool')) lentTo.push({ host, batch });
      return null;
    },
    launch: (async (host: string, batchId: string, goals: Array<{ id: string }>) => {
      launched.push({ host, batchId, goals: goals.map(g => g.id) });
      active++;
      maxConcurrent = Math.max(maxConcurrent, active);
      const hc = (activePerHost.get(host) ?? 0) + 1;
      activePerHost.set(host, hc);
      maxPerHost = Math.max(maxPerHost, hc);
      try {
        if (refuseHosts.has(host)) return { ok: false, detail: `No space left on device on ${host}` };
        if (unsureHosts.has(host)) return { ok: false, unsure: true, detail: 'connection lost' };
        return await new Promise<{ ok: boolean; detail: string }>(resolve => {
          waiters.set(batchId, { resolve, host });
        });
      } finally {
        active--;
        activePerHost.set(host, (activePerHost.get(host) ?? 1) - 1);
      }
    }) as unknown as ConductorPorts['launch'],
  };

  const base = loadFleetConductorPolicy();
  const policy = { ...base, placement: { ...base.placement, launchConcurrency: 6 } };
  const deps = (runId = 'sim-1'): ConductorDeps => ({
    dir, now: new Date(nowMs), liveNow: () => new Date(nowMs), runId, policy, ports: ports as ConductorPorts,
  });

  return {
    dir,
    deps,
    advanceMs: (ms: number) => { nowMs += ms; },
    setRefuse: (hs: string[]) => { refuseHosts = new Set(hs); },
    setReadBatch: (fn: ConductorPorts['readBatch']) => { readBatchFn = fn; },
    setDrain: (fn: NonNullable<ConductorPorts['drain']>) => { drainFn = fn; },
    setMachineEnded: (fn: NonNullable<ConductorPorts['machineEnded']>) => { machineEndedFn = fn; },
    waiters,
    launched,
    unsureHosts,
    lentTo,
    stats: () => ({ maxConcurrent, maxPerHost, active }),
    resolveAll: (ms = 90_000) => {
      nowMs += ms;
      for (const [id, w] of [...waiters]) {
        waiters.delete(id);
        w.resolve({ ok: true, detail: 'started' });
      }
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Launches run side by side outside the ledger turn while harvest, refill, and checkpoint proceed',
  async run(ctx) {
    const root = ctx.universeRoot;

    // C1: Three batches for three hosts, each launch takes 90s; turn is free during launches, harvest writes while they run, and all 3 run side by side.
    {
      const doneBatch: BatchRow = { id: 'b-done', host: 'h1', goals: ['G0'], at: new Date(T0 - 600_000).toISOString(), state: 'placed', account: null };
      const ledger: Ledger = {
        goals: {
          G0: goal('G0', 'placed', 'b-done') as never,
          G1: goal('G1', 'verified') as never,
          G2: goal('G2', 'verified') as never,
          G3: goal('G3', 'verified') as never,
        },
        batches: { 'b-done': doneBatch },
        pregates: {},
      };
      const w = makeWorld(root, 'c1', ['h1', 'h2', 'h3'], ledger);
      w.setReadBatch((_h, id) => (id === 'b-done' ? JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'G0', state: 'done' }] }) : null));
      // Finish G0 in harvest first? No, test harvest *during* the 3 launches! First free h1/h2/h3 by having G0 on h0 (or harvest G0 while h1/h2/h3 launch).
      // Use h1/h2/h3 for G1/G2/G3 and b-done on h0:
      ledger.batches['b-done']!.host = 'h0';
      (ledger.goals.G0 as { host?: string }).host = 'h0';
      saveLedger(w.deps(), ledger);

      const refillP = nodeRefill(w.deps('refill-c1'), []);
      // Wait until all 3 launches are in flight
      for (let i = 0; i < 20 && w.waiters.size < 3; i++) await new Promise(r => setTimeout(r, 10));
      assert.equal(w.waiters.size, 3, `all 3 launches should run side by side: ${JSON.stringify(readEvents(w.dir))}`);
      assert.equal(w.stats().maxConcurrent, 3);
      assert.equal(turnHolder(w.deps()), null, 'ledger turn must be free while launches run');

      // Check launch files exist with mode 0600 and launching ticket is on each batch
      const midLedger = readLedger(w.deps());
      for (const bid of w.waiters.keys()) {
        assert.ok(midLedger.batches[bid]?.launching?.id, 'batch has launching ticket');
        const lf = launchFilePath(w.deps(), bid);
        assert.equal(existsSync(lf), true, 'launch file exists');
        assert.equal(statSync(lf).mode & 0o777, 0o600, 'launch file is mode 0600');
      }

      // Harvest writes its result while the 3 launches are still running
      const hOut = await runConductorNode('harvest', w.deps('harvest-c1'));
      assert.ok(hOut.outcome === 'ok' || hOut.outcome === 'failures', `harvest outcome: ${JSON.stringify(hOut)}`);
      assert.equal(readLedger(w.deps()).batches['b-done']?.state, 'harvested');

      w.resolveAll(90_000);
      const res = await refillP;
      assert.equal(res.outcome, 'placed');
      const endLedger = readLedger(w.deps());
      for (const bid of Object.keys(endLedger.batches).filter(id => id !== 'b-done')) {
        assert.equal(endLedger.batches[bid]?.launching, undefined, 'launching cleared after settle');
        assert.equal(existsSync(launchFilePath(w.deps(), bid)), false, 'launch file removed after settle');
      }
      const evs = readEvents(w.dir);
      const placedEvs = evs.filter(e => e.kind === 'placed');
      assert.equal(placedEvs.length, 3);
      for (const e of placedEvs) assert.equal(e.tookMs, 90_000, 'placed event records launch duration');
      const placeTick = evs.find(e => e.kind === 'place-tick');
      assert.equal(typeof placeTick?.turnMs, 'number');
      assert.ok((placeTick!.turnMs as number) < 10_000, 'place turn held under 10s');
    }

    // C2: A refused launch returns goals to verified with host in triedHosts and host held, and next refill places on another host.
    {
      const ledger: Ledger = { goals: { G1: goal('G1', 'verified') as never }, batches: {}, pregates: {} };
      const w = makeWorld(root, 'c2', ['h1', 'h2'], ledger);
      w.setRefuse(['h1']);
      const r1 = await nodeRefill(w.deps('refill-c2-1'), []);
      assert.equal(r1.outcome, 'none');
      const l1 = readLedger(w.deps());
      assert.equal(l1.goals.G1?.status, 'verified');
      assert.ok(l1.goals.G1?.triedHosts.includes('h1'));
      assert.ok(l1.hostHolds?.h1, 'h1 is held');
      assert.ok(readEvents(w.dir).some(e => e.kind === 'launch-failed' && e.host === 'h1'));

      w.setRefuse([]);
      w.advanceMs(1000);
      const r2P = nodeRefill(w.deps('refill-c2-2'), []);
      for (let i = 0; i < 20 && w.waiters.size < 1; i++) await new Promise(r => setTimeout(r, 10));
      w.resolveAll(10_000);
      const r2 = await r2P;
      assert.equal(r2.outcome, 'placed');
      const placed = Object.values(readLedger(w.deps()).batches).find(b => b.state === 'placed');
      assert.equal(placed?.host, 'h2');
    }

    // E1: Process dies after body started and before result was written -> next pass finds running body and starts no second one.
    {
      const bId = 'b-e1';
      const ledger: Ledger = {
        goals: { G1: goal('G1', 'placed', bId) as never },
        batches: {
          [bId]: {
            id: bId, host: 'h1', goals: ['G1'], at: new Date(T0).toISOString(), state: 'placed', account: null,
            launching: { id: 't-dead', run: 'dead-run', pid: 999999, at: new Date(T0).toISOString() },
          },
        },
        pregates: {},
      };
      const w = makeWorld(root, 'e1', ['h1'], ledger);
      w.setReadBatch(() => null); // running on host
      await runConductorNode('place', w.deps('place-e1'));
      assert.equal(w.launched.length, 0, 'must not start a second body');
      const l = readLedger(w.deps());
      assert.equal(l.batches[bId]?.state, 'placed');
      assert.equal(l.batches[bId]?.launching, undefined);
      assert.ok(readEvents(w.dir).some(e => e.kind === 'placed' && e.batch === bId));
    }

    // E2: Refill and whole-round place at the same time while launches run -> every goal started once, no host exceeds seats.
    {
      const ledger: Ledger = {
        goals: {
          G1: goal('G1', 'verified') as never,
          G2: goal('G2', 'verified') as never,
        },
        batches: {},
        pregates: {},
      };
      const w = makeWorld(root, 'e2', ['h1', 'h2'], ledger);
      const refillP = nodeRefill(w.deps('refill-e2'), []);
      const placeP = runConductorNode('place', w.deps('place-e2'));
      for (let i = 0; i < 30 && w.waiters.size < 2; i++) await new Promise(r => setTimeout(r, 10));
      w.resolveAll(5_000);
      await Promise.all([refillP, placeP]);
      assert.equal(w.launched.length, 2, 'each goal started once');
      assert.equal(w.stats().maxPerHost, 1, 'never two launches at once to one host');
    }

    // E3: Server is taken back while its launch runs -> checkpoint takes goal back, goal goes on elsewhere once, late result changes nothing.
    {
      const ledger: Ledger = { goals: { G1: goal('G1', 'verified') as never }, batches: {}, pregates: {} };
      const w = makeWorld(root, 'e3', ['h1', 'h2'], ledger);
      const refillP = nodeRefill(w.deps('refill-e3-1'), []);
      for (let i = 0; i < 20 && w.waiters.size < 1; i++) await new Promise(r => setTimeout(r, 10));
      const [firstBatchId] = [...w.waiters.keys()];
      assert.ok(firstBatchId);
      const launchingHost = readLedger(w.deps()).batches[firstBatchId]!.host;
      w.setDrain(h => (h === launchingHost ? { host: launchingHost, signal: 'interrupt', at: T0 + 1000, time: new Date(T0 + 5000).toISOString() } : null));
      w.setMachineEnded(h => h === launchingHost);

      // Checkpoint runs while launch is in flight
      const ckptPolicy = parseSpotCheckpointPolicy(parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/spot-checkpoint.yaml'), 'utf8'))).policy!;
      nodeCheckpoint({ ...w.deps('ckpt-e3'), checkpoint: ckptPolicy,
        ports: { ...w.deps('ckpt-e3').ports, fetchCheckpoints: () => ({ ok: true, refs: [] }) } });
      const mid = readLedger(w.deps());
      assert.equal(mid.batches[firstBatchId]?.state, 'lost');
      assert.equal(mid.goals.G1?.status, 'verified');
      assert.equal(mid.goals.G1?.why, 'infra_interrupted');

      // Late launch result arrives after checkpoint took the goal back -> must change nothing
      w.resolveAll(30_000);
      await refillP;
      const afterLate = readLedger(w.deps());
      assert.equal(afterLate.batches[firstBatchId]?.state, 'lost');
      assert.equal(afterLate.goals.G1?.status, 'verified');

      // Next place/refill places G1 on the other host once
      const refill2P = runConductorNode('place', w.deps('place-e3-2'));
      for (let i = 0; i < 20 && w.waiters.size < 1; i++) await new Promise(r => setTimeout(r, 10));
      w.resolveAll(5_000);
      const r2 = await refill2P;
      assert.equal(r2.outcome, 'placed');
      const placed = Object.values(readLedger(w.deps()).batches).find(b => b.state === 'placed');
      assert.equal(placed?.host, launchingHost === 'h1' ? 'h2' : 'h1');
    }

    const reserved = (id: string, over: Partial<BatchRow> = {}): Ledger => ({ pregates: {},
      goals: { G1: goal('G1', 'placed', id) as never },
      batches: { [id]: { id, host: 'h1', goals: ['G1'], at: new Date(T0).toISOString(), state: 'placed', account: null, launching: { id: 't', run: 'dead-run', pid: 999999, at: new Date(T0).toISOString() }, ...over } } });
    const started = async (w: ReturnType<typeof makeWorld>, run: Promise<unknown>, n: number) => {
      for (let i = 0; i < 100 && w.waiters.size < n; i++) await new Promise(r => setTimeout(r, 10));
      w.resolveAll(5_000);
      await run;
    };

    // O1: The process that reserved died, but its starter lives. Nobody else starts the goal while the starter may still do it; after its time the goal comes back.
    {
      const w = makeWorld(root, 'o1', ['h1', 'h2'], reserved('b-o1'));
      w.setReadBatch(() => ({ died: 'prelaunch' }));
      assert.equal(ownLaunch(w.deps(), 'b-o1', process.pid), true, 'the starter owns the start');
      await runConductorNode('place', w.deps('place-o1'));
      assert.equal(w.launched.length, 0, 'a goal with a living starter must not start elsewhere');
      assert.equal(readLedger(w.deps()).goals.G1?.batch, 'b-o1');
      w.advanceMs(3_600_000);
      await started(w, runConductorNode('place', w.deps('place-o1-late')), 1);
      assert.equal(w.launched.length, 1, 'after its time the goal starts once');
      assert.equal(readLedger(w.deps()).batches['b-o1']?.state, 'refused');
    }

    // O2: The process that reserved died before anything started. The seat and the goal come back, the goal starts once, and a starter that comes up late starts nothing.
    {
      const w = makeWorld(root, 'o2', ['h1', 'h2'], reserved('b-o2'));
      w.setReadBatch((_h, id) => (id === 'b-o2' ? { died: 'prelaunch' } : null));
      const old = launchFilePath(w.deps(), 'b-o2');
      mkdirSync(join(old, '..'), { recursive: true });
      writeFileSync(old, JSON.stringify({ ticket: { id: 't' }, batchId: 'b-o2', host: 'h1', capsuleArgs: { host: 'h1', batchId: 'b-o2', goals: [{ id: 'G1' }], env: {}, kind: 'subagent' } }));
      const run = runConductorNode('place', w.deps('place-o2'));
      for (let i = 0; i < 100 && w.waiters.size < 1; i++) await new Promise(r => setTimeout(r, 10));
      const late = await runLaunchFile(w.deps('late'), old);
      assert.equal(late.ok, false);
      assert.equal(late.unsure, true);
      await started(w, run, 1);
      assert.equal(w.launched.length, 1, 'the goal starts once');
      assert.notEqual(w.launched[0]!.batchId, 'b-o2');
      assert.equal(existsSync(launchOwnerPath(w.deps(), 'b-o2')), false, 'the late starter leaves no owner behind');
      const l = readLedger(w.deps());
      assert.equal(l.batches['b-o2']?.state, 'refused', 'the seat is free again');
      assert.equal(l.goals.G1?.status, 'placed');
    }

    // O2b: The same for a mission: a server without a trace of the start gives the goal back at once, not at the mission's deadline.
    {
      const w = makeWorld(root, 'o2b', ['h1', 'h2'], reserved('b-o2b', { executionPath: 'mission' }));
      const d = w.deps('place-o2b');
      const run = runConductorNode('place', { ...d, ports: { ...d.ports, readMission: () => ({ status: 'running', nothing: true }) } });
      await started(w, run, 1);
      assert.equal(readLedger(w.deps()).batches['b-o2b']?.state, 'refused');
      assert.equal(w.launched.length, 1, 'the goal starts once');
    }

    // O3: The connection broke during the start. The body may run, so the goal does not go elsewhere; the next pass finds it on its server.
    {
      const w = makeWorld(root, 'o3', ['h1', 'h2'], { goals: { G1: goal('G1', 'verified') as never }, batches: {}, pregates: {} });
      w.unsureHosts.add('h1'); w.unsureHosts.add('h2');
      await nodeRefill(w.deps('refill-o3'), []);
      const mid = readLedger(w.deps()), id = mid.goals.G1!.batch!;
      assert.equal(mid.goals.G1?.status, 'placed');
      assert.ok(mid.batches[id]?.launching, 'the reservation stays');
      await nodeRefill(w.deps('refill-o3-2'), []);
      assert.equal(w.launched.length, 1, 'the goal starts once');
      const end = readLedger(w.deps());
      assert.equal(end.batches[id]?.state, 'placed');
      assert.equal(end.batches[id]?.launching, undefined);
    }

    // O4: The server is silent. It is asked again until the time is up; then the batch is an ordinary one and the rules for a lost server hold.
    {
      const w = makeWorld(root, 'o4', ['h1'], reserved('b-o4'));
      w.setReadBatch(() => ({ unreachable: 'timed out' }));
      await runConductorNode('place', w.deps('place-o4'));
      assert.ok(readLedger(w.deps()).batches['b-o4']?.launching, 'a silent server keeps the reservation');
      w.advanceMs(3_600_000);
      await runConductorNode('place', w.deps('place-o4-late'));
      const b = readLedger(w.deps()).batches['b-o4'];
      assert.equal(b?.state, 'placed');
      assert.equal(b?.launching, undefined);
      assert.equal(w.launched.length, 0);
    }

    // O5: One slow server costs only its own start. The pass ends, the next one works, and the result is written when it comes.
    {
      const w = makeWorld(root, 'o5', ['h1', 'h2'], { goals: { G1: goal('G1', 'verified') as never }, batches: {}, pregates: {} });
      const base = w.deps('refill-o5'), quick = (run: string): ConductorDeps => ({ ...w.deps(run), policy: { ...base.policy, refill: { ...base.policy.refill, launchWaitSec: 0.05 } } });
      const r = await nodeRefill(quick('refill-o5'), []);
      assert.deepEqual((r as { open?: string[] }).open?.length, 1, 'the pass ended before its start did');
      const l = readLedger(w.deps());
      l.goals.G2 = goal('G2', 'verified') as never;
      saveLedger(w.deps(), l);
      await nodeRefill(quick('refill-o5-2'), []);
      assert.equal(w.waiters.size, 2, 'the next pass starts the next goal beside it');
      w.resolveAll(5_000);
      for (let i = 0; i < 100 && Object.values(readLedger(w.deps()).batches).some(b => b.launching); i++) await new Promise(res => setTimeout(res, 20));
      const end = readLedger(w.deps());
      assert.equal(Object.values(end.batches).filter(b => b.state === 'placed' && !b.launching).length, 2);
      assert.deepEqual(w.launched.map(x => x.goals[0]).sort(), ['G1', 'G2']);
    }

    // O6: A warm spot is lent when the goal is reserved, not when it starts, so nobody else gets it meanwhile.
    {
      const w = makeWorld(root, 'o6', ['pool-1'], { goals: { G1: goal('G1', 'verified') as never }, batches: {}, pregates: {} });
      const run = nodeRefill(w.deps('refill-o6'), []);
      for (let i = 0; i < 100 && w.waiters.size < 1; i++) await new Promise(r => setTimeout(r, 10));
      assert.deepEqual(w.lentTo, [{ host: 'pool-1', batch: w.launched[0]?.batchId }]);
      await started(w, run, 1);
    }

    // Req 8: claimShipRound takes over stale claim even if pid is alive, and refuses younger claim.
    {
      const shipDir = join(root, 'ship-claim');
      mkdirSync(shipDir, { recursive: true });
      let nowMs = T0;
      const base = { dir: shipDir, policy: { ship: { loopSec: 600, ticketStaleSec: 840 } }, ports: { clock: () => nowMs } };
      const c1 = claimShipRound({ ...base, runId: 'ship-1' });
      assert.equal(c1.ok, true);
      // Younger claim (500s < 1440s) with alive pid is NOT taken
      nowMs = T0 + 500_000;
      const c2 = claimShipRound({ ...base, runId: 'ship-2' });
      assert.equal(c2.ok, false);
      // Older claim (1500s > 1440s) with alive pid IS taken over
      nowMs = T0 + 1_500_000;
      const c3 = claimShipRound({ ...base, runId: 'ship-3' });
      assert.equal(c3.ok, true);
      if (c3.ok) c3.release();
    }

    // Req 9: hold('repair-share', ...) only when repairs.row.leased >= requested.
    {
      const ledger: Ledger = {
        goals: {
          R1: { ...goal('R1', 'verified'), kind: 'repair', pr: 101 } as never,
          R2: { ...goal('R2', 'verified'), kind: 'repair', pr: 102 } as never,
        },
        batches: {},
        pregates: {},
      };
      const w = makeWorld(root, 'repair-share', ['h1'], ledger);
      // h1 has 1 seat: R1 is placed (leased=1), R2 waits (requested >= 1? Let's check: with 1 seat, h1 is full -> R2 should be held by host-room, not repair-share if leased < requested)
      nodePlace(w.deps('place-rs'));
      const ev = readEvents(w.dir).find(e => e.kind === 'place-tick');
      const holds = (ev?.holds as Array<{ code: string }> | undefined) ?? [];
      assert.equal(holds.some(h => h.code === 'repair-share'), false, 'repair-share must not fire when host-room ended the tick');
    }

    return { ok: true };
  },
}];

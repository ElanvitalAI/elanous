import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { cachedSlotProbe, createTscSlotReserve, reserveKindOf } from '../../../land-graph/land-checks-remote.js';
import { individualLane } from '../../../land-graph/train/individual.js';
import { loadLandTrainPolicyFile, runShard, type LivePaths } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

// Eight cars all prefer the same eight-core spot, as at 07:50. The probe stays cached while they run.
export async function replay(ctx: SimWorldScenarioContext, capacities: readonly number[], mirror = true, verifyRoom = false, markerAware = false) {
  const root = join(ctx.universeRoot, `slots-${ctx.engine}-${capacities.length}-${mirror}`);
  mkdirSync(root, { recursive: true });
  const paths = { stateRoot: root, ledgerFile: join(root, 'train.jsonl'), tools: root, repo: root } as LivePaths;
  const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
  const slots = { memReserveGb: 16, memReserveGateSpotGb: 8, memGb: { tsc: 30, isolation: 3 }, probeCacheSec: 60 };
  const hosts: HostFact[] = capacities.map((cap, i) => ({
    host: `spot-${i}`, roles: ['gate'], preemptible: true, paid: false, paidApproved: true,
    hq: false, health: 'healthy', priority: i, ncpu: 8, load1: i, loadAt: new Date().toISOString(),
    memAvailGb: 8 + cap * 30, readiness: { at: new Date().toISOString(), verdict: 'ready', failed: [], passed: mirror ? ['base', 'gate_mirror', 'pty_spawn'] : ['base', 'pty_spawn'] },
    note: null, source: 'ledger', guardian: { capacity: { memGb: 8 + cap * 30 } },
  }));
  const ranked = hosts.map(h => h.host);
  const probeCalls: Record<string, number> = {};
  const probe = cachedSlotProbe(async host => {
    probeCalls[host] = (probeCalls[host] ?? 0) + 1;
    const cap = capacities[ranked.indexOf(host)]!;
    const kb = (8 + cap * 30) * 1048576;
    // An unrelated compiler occupies one slot; no reservation marker is counted in this cached sample.
    if (markerAware) {
      const total = (8 + (cap + 1) * 30) * 1048576;
      return { status: 0, stdout: `${total}\n${kb}\n1\n0\n`, countedIds: [], markerAware: true };
    }
    return { status: 0, stdout: `${kb}\n${kb}\n0\n0\n` };
  }, 60);
  const reserve = createTscSlotReserve({ probe, slots, hostKind: h => reserveKindOf(hosts.find(x => x.host === h)) });
  const active: Record<string, number> = Object.fromEntries(ranked.map(h => [h, 0]));
  const peak: Record<string, number> = { ...active };
  const dispatches: string[] = [];
  const reservationAtDispatch: number[] = [];
  let checksStarted = 0;
  let checksStartedAtFirstReturn = 0;
  let sentAfterFirstReturn = 0;
  const now = 1_000_000;
  const lane = individualLane({
    now: () => now, ledger: () => {},
    history: () => [{ at: new Date(now - policy.individual!.stallMs - 1000).toISOString(), event: 'train.landed' }],
    main: async () => 'main-0',
    build: async (base, cars) => ({ merged: [...cars], conflicts: [], commit: `${base}+${cars[0]!.head}` }),
    fast: {
      cut: () => false,
      async check(commit, main, cars, signal, excluded) {
        checksStarted++;
        const result = await runShard(paths, policy, 'tsc', { host: '', spot: true }, commit, main, cars, undefined, undefined, {
          fast: true, timeoutMs: 600_000, signal, excluded, gates: ranked, resources: { facts: [{ ...hosts[0]!, host: 'other-spot', priority: -1 }, ...hosts], ranked, slots }, slotReserve: reserve,
          execute: async (_cmd, args, opts) => {
            if (markerAware) opts.onStarted?.();
            const host = args[args.indexOf('--hosts') + 1]!;
            dispatches.push(host);
            if (checksStartedAtFirstReturn) sentAfterFirstReturn++;
            reservationAtDispatch.push(reserve.inFlight(host));
            active[host] = (active[host] ?? 0) + 1;
            peak[host] = Math.max(peak[host] ?? 0, active[host]!);
            await new Promise(resolve => setTimeout(resolve, 15));
            if (!checksStartedAtFirstReturn) checksStartedAtFirstReturn = checksStarted;
            active[host]!--;
            return { rc: 0, out: 'TSC_PREFLIGHT result=passed fast=complete' };
          },
        });
        return { ...result, verdict: result.verdict === 'preempted' ? 'unmeasured' : result.verdict };
      },
      async post() {},
    },
    verifyReceipt: async c => ({ reviewRequired: false, receipt: c.receipt, head: c.head }),
    land: async (_c, r) => ({ landed: true, detail: 'merged', mergeSha: `merge-${r.commit}` }),
  }, root);
  const cars: Car[] = Array.from({ length: 8 }, (_, i) => {
    const pr = i + 1, head = pr.toString(16).padStart(40, 'a');
    const receipt = join(root, 'PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-sim`);
    mkdirSync(receipt, { recursive: true });
    writeFileSync(join(receipt, 'receipt.json'), JSON.stringify({ pr, head, status: 'GATES_PASS_REVIEW_REQUIRED' }));
    return { pr, head, receipt, files: [`src/part-${pr}.ts`], changedLines: 1, priorRefusals: 0 };
  });
  const selected = lane.select(cars, policy);
  // A simulation watchdog prevents a broken reservation release from hanging the scene for the 600s product budget.
  const result = await lane.runner(() => false)(selected, { pickPolicy: policy, signal: AbortSignal.timeout(5000) });
  const reservationsAfter = ranked.map(h => reserve.inFlight(h));
  const room: { host: string; acquired: number; held: number; afterRelease: number; extraAccepted: boolean }[] = [];
  if (verifyRoom) for (const [i, host] of ranked.entries()) {
    const held: Array<() => void> = [];
    for (let n = 0; n < capacities[i]!; n++) {
      const slot = await reserve.acquire([host], { timeoutMs: 100 });
      if (!slot.ok) break;
      held.push(slot.release);
    }
    const count = reserve.inFlight(host);
    const extra = await reserve.acquire([host], { timeoutMs: 30 });
    if (extra.ok) extra.release();
    for (const release of held) release();
    room.push({ host, acquired: held.length, held: count, afterRelease: reserve.inFlight(host), extraAccepted: extra.ok });
  }
  const throws: { host: string; thrown: string; dispatched: string; acquired: number; afterRelease: number; held: number; extraAccepted: boolean; atDispatch: number }[] = [];
  if (verifyRoom) for (const [i, host] of ranked.entries()) {
    let thrown = '', dispatched = '', atDispatch = 0;
    try {
      await runShard(paths, policy, 'tsc', { host, spot: true }, 'throw-commit', 'main-0', [cars[0]!], undefined, undefined, {
        fast: true, timeoutMs: 1000, gates: [host], resources: { facts: [{ ...hosts[0]!, host: 'other-spot', priority: -1 }, ...hosts], ranked: [host], slots }, slotReserve: reserve,
        execute: async (_cmd, args, opts) => { if (markerAware) opts.onStarted?.(); dispatched = args[args.indexOf('--hosts') + 1]!; atDispatch = reserve.inFlight(dispatched); throw new Error('simulated check failure'); },
      });
    } catch (error) { thrown = error instanceof Error ? error.message : String(error); }
    const held: Array<() => void> = [];
    for (let n = 0; n < capacities[i]!; n++) {
      const slot = await reserve.acquire([host], { timeoutMs: 100 });
      if (!slot.ok) break;
      held.push(slot.release);
    }
    const count = reserve.inFlight(host);
    const extra = await reserve.acquire([host], { timeoutMs: 30 });
    if (extra.ok) extra.release();
    for (const release of held) release();
    throws.push({ host, thrown, dispatched, acquired: held.length, afterRelease: reserve.inFlight(host), held: count, extraAccepted: extra.ok, atDispatch });
  }
  return { selected: selected.length, landed: result.landed.length, dispatches, peak, active, probeCalls, checksStarted, checksStartedAtFirstReturn, sentAfterFirstReturn, reservationAtDispatch, reservationsAfter, room, throws };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-INDIVIDUAL-HOST-SLOT-RESERVE',
  title: 'Individual train checks respect measured host slots',
  async run(ctx) {
    const one = await replay(ctx, [4], true, true);
    const two = await replay(ctx, [2, 2], true, true);
    const noMirror = await replay(ctx, [4], false);
    const uneven = await replay(ctx, [1, 7], true, true);
    ctx.recorder.event('individual.host-slots', { one, two, noMirror, uneven });
    const checks: { label: string; expected: unknown; observed: unknown }[] = [];
    const equal = (label: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) checks.push({ label, expected, observed });
    };
    // Four slots and eight cars: the other four find no slot at first and can leave only after a check came back.
    equal('E1 cars that found no slot at first and left after one came free', 4, one.sentAfterFirstReturn);
    for (const [name, run, caps] of [['one', one, [4]], ['two', two, [2, 2]]] as const) {
      // U1: the exported individualLane starts all eight real runShard checks before any return.
      equal('whole result', [8, 8], [run.checksStarted, run.checksStartedAtFirstReturn]);
      equal(`E1 slots still held after every check came back (${name})`, caps.map(() => 0), run.reservationsAfter);
      equal('whole result', [8, 8, 8], [run.selected, run.landed, run.dispatches.length]);
      equal(`E1 cars sent out while slots were free (${name})`, 8, run.dispatches.length);
      // C1: eight ready cars, on eight-core hosts, fit each measured cap.
      equal('whole result', [8, 8, 8], [run.selected, run.landed, run.dispatches.length]);
      equal(`C1 ${name} peak per host`, caps, caps.map((_, i) => run.peak[`spot-${i}`]));
      equal(`U1 ${name} peak per host`, caps, caps.map((_, i) => run.peak[`spot-${i}`]));
      // E1: the 60-second cached observation is shared, reservations exist at dispatch and are released.
      equal(`E1 ${name} peak while cached`, caps, caps.map((_, i) => run.peak[`spot-${i}`]));
      equal(`E1 slot questions sent to each server in one round (${name})`, caps.map(() => 1), caps.map((_, i) => run.probeCalls[`spot-${i}`]));
      equal(`E1 ${name} reserved at each dispatch`, 8, run.reservationAtDispatch.filter(n => n > 0).length);
      equal(`E1 ${name} active after return`, caps.map(() => 0), caps.map((_, i) => run.active[`spot-${i}`]));
      for (const [i, cap] of caps.entries()) {
        const host = `spot-${i}`;
        const room = run.room[i];
        const thrown = run.throws[i];
        equal(`E1 ${name} ${host} full capacity reacquired and released`, [host, cap, cap, false, 0], room ? [room.host, room.acquired, room.held, room.extraAccepted, room.afterRelease] : null);
        equal(`E1 ${name} ${host} throwing shard releases slot`, [host, host, 'simulated check failure', cap, 0], thrown ? [thrown.host, thrown.dispatched, thrown.thrown, thrown.acquired, thrown.afterRelease] : null);
      }
    }
    // Half of the cars name the server with one slot first; the other server has room for all of them.
    equal('E1 cars being checked before any came back, on a server with 1 slot and one with 7', [1, 7], [uneven.peak['spot-0'], uneven.peak['spot-1']]);
    for (const [i, cap] of [1, 7].entries()) {
      const host = `spot-${i}`;
      const room = uneven.room[i];
      equal(`E1 uneven ${host} full capacity reacquired and released`, [host, cap, cap, false, 0], room ? [room.host, room.acquired, room.held, room.extraAccepted, room.afterRelease] : null);
    }
    equal('whole result', [8, 0, 0, 0], [noMirror.selected, noMirror.landed, noMirror.dispatches.length, Object.keys(noMirror.probeCalls).length]);
    if (checks.length) {
      const ordered = [...checks].sort((a, b) => Number(a.label === 'whole result') - Number(b.label === 'whole result'));
      const first = ordered[0]!;
      return { ok: false, reason: `${first.label}: expected ${JSON.stringify(first.expected)}, observed ${JSON.stringify(first.observed)}`, diff: ordered.map(check => `${check.label}: expected ${JSON.stringify(check.expected)}, observed ${JSON.stringify(check.observed)}`).join('. ') + '.' };
    }
    const ok = one.selected === 8 && one.landed === 8 && one.dispatches.length === 8
      && one.peak['spot-0'] === 4 && one.active['spot-0'] === 0 && one.probeCalls['spot-0'] === 1
      && two.selected === 8 && two.landed === 8 && two.dispatches.length === 8
      && two.peak['spot-0'] === 2 && two.peak['spot-1'] === 2
      && two.active['spot-0'] === 0 && two.active['spot-1'] === 0
      && two.probeCalls['spot-0'] === 1 && two.probeCalls['spot-1'] === 1;
    return ok ? { ok: true } : { ok: false, reason: `whole result: expected eight finished checks and measured host caps, observed ${JSON.stringify({ one, two })}`, diff: `whole result: expected eight finished checks and measured host caps, observed ${JSON.stringify({ one, two })}` };
  },
}];

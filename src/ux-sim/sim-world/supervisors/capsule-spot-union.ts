import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { captainReadyRoom, guardianCaptainRemote } from '../../../kit/elan-organ/captain-readiness.js';
import { liveReadinessGate } from '../../../kit/host-readiness/index.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { BatchEnvelope, BatchRemoteDispatch } from '../../../worker/fleet-batch.js';
import type { LiveElanHandle, LiveElanRequest } from '../../../kit/elan-organ/live.js';
import type { SimWorldScenario } from '../types.js';

// These scenes prove placement/fencing only. They do not claim CODE aggregation, a PR, or a live spot run.
const modes = ['PROOF', 'RECLAIM', 'BUSY', 'STALE', 'BUNDLE', 'RACE'] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = modes.map(mode => ({
  id: `GOAL-CAPSULE-FLEET-SPOT-MULTIHOST-UNION-LIVE-${mode}`,
  title: `Captain common-readiness placement: ${mode.toLowerCase()}`,
  async run(ctx) {
    const world = parse(readFileSync(join(import.meta.dir, 'capsule-spot-union.facts.yaml'), 'utf8')) as {
      startedAt: string; captain: string; hosts: string[]; brain: string; base: string; branch: string; slots: number;
    };
    const now = Date.parse(world.startedAt);
    const gate = liveReadinessGate(now);
    assert.ok(gate.contract);
    // Synthetic guardian sweep: all declared capabilities pass. Expected exclusions below are independent assertions.
    const passed = [...gate.contract.checks.keys()];
    const hosts: HostFact[] = world.hosts.map(host => ({
      host, roles: ['hand'], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 1,
      ncpu: null, note: null, preemptible: true, source: 'ledger', tags: ['role:hand', 'billing:spot'],
      state: 'active', registryHealth: 'ready',
      readiness: { verdict: 'ready', at: world.startedAt, passed, failed: [], repoLagH: 0 },
      capability: Object.fromEntries([...gate.contract!.checks].map(([id, probe]) => [id,
        { ok: true, at: world.startedAt, last_pass: world.startedAt, probe, detail: 'synthetic sweep' }])),
    }));
    if (mode === 'STALE') hosts[0] = { ...hosts[0]!, registryHealthRevision: 2,
      readiness: { ...hosts[0]!.readiness!, probeHealthRevision: 1 } };
    if (mode === 'BUNDLE') hosts[0] = { ...hosts[0]!, capability: {} };
    const brains = { maxAgeS: 60, skewS: 0, rows: world.hosts.map(host => ({ host, provider: 'agy', account: '*', factAccount: '*',
      signedIn: true, signinAt: world.startedAt, lastOkAt: world.startedAt, lastFail: null, hold: null })) };
    const rawRoom = () => ({ slots: Object.fromEntries(world.hosts.map(h => [h, mode === 'BUSY' ? 0 : world.slots])), skipped: [] });
    const room = () => captainReadyRoom(rawRoom(), { hosts }, 'fleet-goal', brains, now, gate);
    if (mode === 'STALE' || mode === 'BUNDLE') {
      assert.equal(room().slots[world.hosts[0]!], undefined);
      assert.equal(Object.keys(room().slots).length, world.hosts.length - 1);
      assert.ok(room().skipped.some(s => s.startsWith(world.hosts[0]!)));
      const mission = captainReadyRoom(rawRoom(), { hosts }, 'mission', brains, now, gate);
      assert.equal(mission.slots[world.hosts[0]!], undefined);
      if (mode === 'BUNDLE') {
        const required = gate.contract.bundles!.get('B-MISSION')!.requires;
        const fleet = gate.contract.bundles!.get('B-FLEET')!;
        const subagent = gate.contract.bodies!.kinds.get('subagent')!.requires;
        const missionOnly = required.find(id => ![...fleet.requires, ...fleet.alternative, ...subagent].includes(id));
        assert.ok(missionOnly);
        const capability = { ...(hosts[1]!.capability as Record<string, unknown>) };
        delete capability[missionOnly]; hosts[1] = { ...hosts[1]!, capability };
        assert.equal(room().slots[world.hosts[1]!], world.slots);
        assert.equal(captainReadyRoom(rawRoom(), { hosts }, 'mission', brains, now, gate).slots[world.hosts[1]!], undefined);
      }
      ctx.recorder.event('union.admission', { mode, room: room(), mission });
      return { ok: true };
    }
    const dispatches: { host: string; branch: string }[] = [];
    const pending: (() => void)[] = [];
    let fence: (() => void) | undefined;
    let fenced = false;
    let reclaimNow: (() => void) | undefined;
    let enteredFence!: () => void;
    const fenceEntered = new Promise<void>(resolve => { enteredFence = resolve; });
    let reclaim = mode === 'RECLAIM';
    const remote: BatchRemoteDispatch = {
      leaseMs: 1, // Synthetic fence; the scene releases it explicitly, without wall-clock timing.
      ready: async () => { throw Error('Direct readiness probe is forbidden'); },
      async run(host, goal) {
        assert.equal(goal.base, world.base);
        assert.equal(goal.pr, undefined);
        assert.ok(goal.branch && !dispatches.some(d => d.branch === goal.branch));
        dispatches.push({ host, branch: goal.branch! });
        if (reclaim) { reclaim = false; await new Promise<void>(resolve => { reclaimNow = resolve; });
          return { state: 'lost', detail: 'synthetic spot reclaim' }; }
        await new Promise<void>(resolve => pending.push(resolve));
        return { state: 'finished', envelope: { state: 'done', summary: 'synthetic member end' } as BatchEnvelope };
      },
    };
    let race = mode === 'RACE';
    const guarded = guardianCaptainRemote(remote, () => {
      if (race) { race = false; return { slots: {}, skipped: ['synthetic concurrent claim'] }; }
      return room();
    });
    const start = captainCodeStart(async () => { throw Error('No local fallback'); }, {
      code: () => true, source: () => ({ branch: world.branch, base: world.base }), localHost: world.captain,
      room, remote: guarded, sleep: async () => { await new Promise<void>(resolve => { fence = resolve; enteredFence(); }); fenced = true; },
    });
    const req = (id: string): LiveElanRequest => ({ organ: 'union', lease: id, role: 'make', lane: null,
      template: 'code', units: [{ id, goal: `Union slice ${id}` }], goal: `One union / ${id}`,
      brain: { model: world.brain, declared: world.brain, grade: null, route: world.brain,
        family: world.brain, channel: 'native', skipped: [] } });
    if (mode === 'BUSY' || mode === 'RACE') {
      const refused = await start(req('waiting'));
      assert.ok('refused' in refused && refused.busy);
      assert.equal(dispatches.length, 0);
      if (mode === 'RACE') {
        const retry = await start(req('waiting'));
        assert.ok('done' in retry);
        assert.equal(retry.host, world.hosts[0]); // A temporary readiness race must not poison this host for the run.
        pending.splice(0).forEach(resolve => resolve());
        await retry.done;
      }
      ctx.recorder.event('union.queue', { mode, refused });
      return { ok: true };
    }
    const handles: LiveElanHandle[] = [];
    for (let i = 0; i < world.hosts.length * world.slots; i++) {
      const result = await start(req(`slice-${i}`));
      assert.ok('done' in result);
      handles.push(result);
    }
    let lostSettled = false;
    const lost = handles[0]!.done.catch(error => { lostSettled = true; assert.match(String(error), /pod-vanished/); });
    const counts = world.hosts.map(h => dispatches.filter(d => d.host === h).length);
    // Contract fixture: three spots, two members each; reclaim excludes the lost spot from subsequent placements.
    if (mode === 'PROOF') {
      assert.deepEqual(counts, [2, 2, 2]);
      assert.ok('refused' in await start(req('overflow')));
    } else {
      assert.ok(reclaimNow); reclaimNow(); await fenceEntered;
      assert.equal(lostSettled, false);
      assert.ok(fence);
      fence(); await lost;
      assert.ok(fenced);
    }
    pending.splice(0).forEach(resolve => resolve());
    await Promise.all(handles.slice(mode === 'RECLAIM' ? 1 : 0).map(h => h.done));
    if (mode === 'RECLAIM') {
      const retry = await start(req('slice-0'));
      assert.ok('done' in retry);
      assert.notEqual(retry.host, handles[0]!.host);
      pending.splice(0).forEach(resolve => resolve()); await retry.done;
    }
    ctx.recorder.event('union.placements', { mode, dispatches, fenced });
    return { ok: true };
  },
}));

// CHECK-ROOM-NOT-TWICE · the shipped slot count of the desk over synthetic servers.
import assert from 'node:assert/strict';
import { deskHostSlots } from '../../../kit/gate-desk/host-slots.js';
import { hostBatchLimit, typecheckKeepGb } from '../../../kit/gate-desk/placement.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { resolveGateRemoteSettings } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHECK-ROOM-NOT-TWICE', title: 'A check is not asked to keep room for a second type check beside itself',
  async run(ctx) {
    try {
      const now = Date.now(), at = new Date(now - 60_000).toISOString();
      const spot = (ramGiB: number, ncpu: number, roles = ['gate', 'test']) => ({ host: 'server-a', roles, tags: roles.map(r => 'role:' + r), paid: true, paidApproved: true, hq: false,
        health: 'healthy', registryHealth: 'ready', priority: 1, ncpu, note: null, source: 'ledger', load1: 1, memAvailGb: ramGiB - 3, loadAt: at, preemptible: true,
        spotProfile: { tailnetIp: null, ramGiB }, guardian: { capacity: { cores: ncpu } } }) as unknown as HostFact;
      const cap = (f: HostFact) => deskHostSlots(resolveGateRemoteSettings(undefined), now, { event: () => {}, open: () => [] }, [f]).capOf('server-a');
      // One check counts with its type part (21 GiB) and the others at what they need beside it (11). The numbers never add up to more than the server has.
      const seen = { small: cap(spot(30, 8)), usual: cap(spot(62, 16)), fewCores: cap(spot(62, 8)), lessMemory: cap(spot(48, 16)), big: cap(spot(124, 16)) };
      // A body that may start a type check of its own still leaves room for it.
      const big = { ncpu: 16, memAvailGb: 40, preemptible: false, spotProfile: { tailnetIp: null, ramGiB: 62 } };
      const bodies = hostBatchLimit({ batches_max: 50, body_gib: { 'codex-mission': 2 } }, big, 12, 'codex-mission', 0);
      ctx.recorder.event('check.room', { ...seen, bodies });
      assert.equal(seen.small, 1, 'one check fits in 30 GiB: ' + JSON.stringify(seen));
      assert.equal(seen.usual, 3, 'three checks fit in 62 GiB with 16 cores: ' + JSON.stringify(seen));
      assert.equal(seen.fewCores, 2, '8 cores carry two: ' + JSON.stringify(seen));
      assert.equal(seen.lessMemory, 2, 'a third one would not fit beside a type part: ' + JSON.stringify(seen));
      assert.ok(seen.big >= 3 && 21 + (seen.big - 1) * 11 < 124, JSON.stringify(seen));
      assert.equal(bodies, Math.floor((40 - typecheckKeepGb(big)) / 2));
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];

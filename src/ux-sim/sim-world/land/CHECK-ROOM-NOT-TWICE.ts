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
      // One type check is counted at 21 GiB: the biggest use measured. The numbers below never add up to more than the server has.
      const seen = { small: cap(spot(30, 8)), usual: cap(spot(62, 16)), big: cap(spot(124, 16)) };
      // A body that may start a type check of its own still leaves room for it.
      const big = { ncpu: 16, memAvailGb: 40, preemptible: false, spotProfile: { tailnetIp: null, ramGiB: 62 } };
      const bodies = hostBatchLimit({ batches_max: 50, body_gib: { 'codex-mission': 2 } }, big, 12, 'codex-mission', 0);
      ctx.recorder.event('check.room', { ...seen, bodies });
      assert.equal(seen.small, 1, 'one check fits in 30 GiB: ' + JSON.stringify(seen));
      assert.equal(seen.usual, 2, 'two checks fit in 62 GiB: ' + JSON.stringify(seen));
      assert.ok(seen.big >= 2 && seen.big * 21 < 124, JSON.stringify(seen));
      assert.equal(bodies, Math.floor((40 - typecheckKeepGb(big)) / 2));
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];

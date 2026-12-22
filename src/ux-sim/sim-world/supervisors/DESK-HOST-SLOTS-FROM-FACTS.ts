import { liveDeskStore, liveRoom } from '../../../kit/gate-desk/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { resolveGateRemoteSettings } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESK-HOST-SLOTS-FROM-FACTS',
  title: 'Desk slot pool follows guardian measurements and reports defaults',
  async run(ctx) {
    const now = Date.parse('2026-12-22T05:10:00Z');
    const host = `sim-${ctx.seed}`;
    const events: Record<string, unknown>[] = [];
    const store = { ...liveDeskStore(ctx.universeRoot), event(row: Record<string, unknown>) {
      events.push(row);
      ctx.recorder.event('desk', row);
    } };
    // 12-22 incident, small CPU, RAM pressure, very large host, empty registry and missing RAM.
    const cases = [
      [8, 60, null, 4], [8, 60, 3, 3], [8, 60, 8, 4], [3, 128, null, 3],
      [8, 25, null, 1], [8, 20, null, 0], [256, 1024, null, 8],
      [null, null, null, 2], [8, null, 1, 1],
      [8, null, null, 4, 'fresh'], [8, null, null, 2, 'stale'],
      [null, 60, null, 2, 'no-cores'], [8, 60, null, 4, 'spot'], [8, 60, null, 4, 'guardian'],
      // 12-22 16:07: the RAM a spot reports sits in its profile, and a 30 GB spot had no slot for any job.
      [8, 30, null, 1, 'profile'], [8, 60, null, 4, 'profile'], [8, 15, null, 0, 'profile'],
    ] as const;
    const failures = [];
    for (const [ncpu, memGb, override, expected, mode] of cases) {
      events.length = 0;
      const facts: HostFact[] = ncpu == null && memGb == null ? [] : [{ host, ncpu: mode === 'guardian' ? null : ncpu,
        guardian: { capacity: mode === 'profile' ? { cores: ncpu, memAvailGb: memGb } : { memGb, cores: mode === 'guardian' ? ncpu : undefined } },
        ...(mode === 'profile' ? { spotProfile: { tailnetIp: null, ramGiB: memGb! } } : {}),
        preemptible: mode === 'spot' || mode === 'profile', memAvailGb: mode === 'fresh' || mode === 'stale' ? 60 : null,
        loadAt: new Date(mode === 'stale' ? 0 : now).toISOString(),
        roles: mode === 'spot' || mode === 'profile' ? ['gate'] : ['hand'], priority: 1, health: 'healthy', paid: false, paidApproved: true, hq: false, source: 'ledger', note: null }];
      const settings = resolveGateRemoteSettings(override ? { hostCaps: { [host]: override } } : {}, {} as NodeJS.ProcessEnv);
      const laneHosts = [{ host, ncpu: ncpu ?? 8, load1: 0.1, capacity: null, active: 0, ok: true, why: '' }];
      const [row] = liveRoom('cheap-check', now, ctx.universeRoot, store, {}, { laneHosts, facts, settings });
      const actual = row?.slotCap ?? 0;
      const defaults = events.filter(e => e.ev === 'host-slots-defaulted' && e.host === host);
      const sample = { mode, ncpu, memGb, override, expected, actual, free: row?.free, defaults };
      ctx.recorder.event('room', sample);
      if (actual !== expected || (expected === 4 && (row?.free ?? 0) <= 2)
        || defaults.length !== Number(ncpu == null || (memGb == null && mode !== 'fresh'))
        || defaults.some(e => e.slotCap !== expected)) failures.push(sample);
    }
    return failures.length ? simWorldFailure(JSON.stringify(failures), 'desk slot cap or fallback event') : { ok: true };
  },
}];

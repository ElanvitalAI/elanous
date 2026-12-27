import { liveDeskStore, liveRoom } from '../../../kit/gate-desk/live.js';
import { placementPolicy } from '../../../kit/gate-desk/placement.js';
import { reserveGbFor } from '../../../land-graph/land-checks-remote.js';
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
    const slots = placementPolicy().slots;
    if (!slots) return simWorldFailure('The slot policy is missing: expected a policy, observed none.');
    const size = (n: number, spot = false) => {
      const reserve = reserveGbFor(slots, spot ? 'gate-spot' : 'permanent');
      return reserve + (n + 0.5) * slots.memGb.tsc;
    };
    const cases = [
      [8, size(4), null, 4], [8, size(4), 3, 3], [8, size(4), 8, 4], [3, size(4), null, 3],
      [8, size(1), null, 1], [8, size(0), null, 0], [256, size(12), null, 8],
      [null, null, null, 2], [8, null, 1, 1],
      [8, null, null, 4, 'fresh'], [8, null, null, 2, 'stale'],
      [null, size(4), null, 2, 'no-cores'], [8, size(4, true), null, 4, 'spot'], [8, size(4), null, 4, 'guardian'],
      [8, size(1, true), null, 1, 'profile'], [8, size(4, true), null, 4, 'profile'], [8, size(0, true), null, 0, 'profile'],
    ] as const;
    const failures: { mode?: string; ncpu: number | null; memGb: number | null; expected: number; actual: number; free?: number; defaults: Record<string, unknown>[] }[] = [];
    for (const [ncpu, memGb, override, expected, mode] of cases) {
      events.length = 0;
      const facts: HostFact[] = ncpu == null && memGb == null ? [] : [{ host, ncpu: mode === 'guardian' ? null : ncpu,
        guardian: { capacity: mode === 'profile' ? { cores: ncpu, memAvailGb: memGb } : { memGb, cores: mode === 'guardian' ? ncpu : undefined } },
        ...(mode === 'profile' ? { spotProfile: { tailnetIp: null, ramGiB: memGb! } } : {}),
        preemptible: mode === 'spot' || mode === 'profile', memAvailGb: mode === 'fresh' || mode === 'stale' ? size(4) : null,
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
    if (failures.length) {
      const events = (f: typeof failures[number]) => Number(f.ncpu == null || (f.memGb == null && f.mode !== 'fresh'));
      const at = (f: typeof failures[number]) => `on a new host (${f.mode ?? 'measured'}, ${f.ncpu ?? 'unknown'} cores, ${f.memGb ?? 'unknown'} GB)`;
      const seats = failures.find(f => f.actual !== f.expected), free = failures.find(f => f.actual === f.expected && f.expected === 4 && (f.free ?? 0) <= 2);
      const count = failures.find(f => f.defaults.length !== events(f)), cap = failures.find(f => f.defaults.some(e => e.slotCap !== f.expected));
      return simWorldFailure([
        seats && `C1 U1 desk seats ${at(seats)}: expected ${seats.expected}, observed ${seats.actual}.`,
        free && `C1 U1 free desk seats ${at(free)}: expected more than 2, observed ${free.free ?? 0}.`,
        count && `C1 E1 host-slots-defaulted events ${at(count)}: expected ${events(count)}, observed ${count.defaults.length}.`,
        cap && `C1 E1 seats named by the host-slots-defaulted event ${at(cap)}: expected ${cap.expected}, observed ${JSON.stringify(cap.defaults.map(e => e.slotCap))}.`,
      ].filter(Boolean).join('\u2028'));
    }
    return { ok: true };
  },
}];

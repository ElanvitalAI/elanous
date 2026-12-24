import { dispatchOnce, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveRoom, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { placementPolicy, typecheckKeepGb } from '../../../kit/gate-desk/placement.js';
import { reserveGbFor } from '../../../land-graph/land-checks-remote.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { resolveGateRemoteSettings } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50461', title: 'Desk respects global and host caps',
  async run(ctx) {
    const now = Date.parse('2026-12-22T05:10:00Z'), host = `sim-${ctx.seed}`;
    const slots = placementPolicy().slots;
    if (!slots) return simWorldFailure('C1: slot policy is missing: expected policy, observed none.');
    const reserve = reserveGbFor(slots, 'permanent');
    let mem = reserve + 4.5 * slots.memGb.tsc;
    for (let i = 0; i < 30; i++) mem = Math.max(reserve, typecheckKeepGb({ spotProfile: { tailnetIp: null, ramGiB: mem } })) + 4.5 * slots.memGb.tsc;
    const fact: HostFact = { host, ncpu: 8, guardian: { capacity: { cores: 8, memGb: mem } },
      memAvailGb: null, loadAt: new Date(now).toISOString(), roles: ['hand'], priority: 1,
      health: 'healthy', paid: false, paidApproved: true, hq: false, source: 'ledger', note: null };
    const events: Record<string, unknown>[] = [];
    const store = { ...liveDeskStore(ctx.universeRoot), event(row: Record<string, unknown>) { events.push(row); ctx.recorder.event('desk', row); } };
    const laneHosts = [{ host, ncpu: 8, load1: 0.1, capacity: null, active: 0, ok: true, why: '' }];
    const room = (settings: ReturnType<typeof resolveGateRemoteSettings>, facts: readonly HostFact[]) =>
      liveRoom('cheap-check', now, ctx.universeRoot, store, {}, { laneHosts, facts, settings });
    const settings = (hostCap: number, hostCaps = {}) => resolveGateRemoteSettings({ hostCap, hostCaps }, {} as NodeJS.ProcessEnv);
    const failures: string[] = [];
    const check = (part: string, name: string, expected: unknown, actual: unknown) => {
      if (expected !== actual) failures.push(`${part}: ${name}: expected ${expected}, observed ${actual}.`);
    };
    check('C1', 'global cap 1 with measured capacity 4', 1, room(settings(1), [fact])[0]?.slotCap);
    const automatic = resolveGateRemoteSettings({}, {} as NodeJS.ProcessEnv);
    check('C1', 'new host without hostCaps gets calculated capacity', 4, room(automatic, [fact])[0]?.slotCap);
    events.length = 0;
    check('C1', 'new host without facts gets fallback capacity', 2, room(automatic, [])[0]?.slotCap);
    check('C1', 'new host without facts emits default event', 1, events.filter(e => e.ev === 'host-slots-defaulted' && e.host === host && e.slotCap === 2).length);
    check('E1', 'ordinary measured capacity 4 with global cap 8', 4, room(settings(8), [fact])[0]?.slotCap);
    check('E1', 'explicit global cap 2 with measured capacity 4', 2, room(settings(2), [fact])[0]?.slotCap);
    check('E1', 'host cap 3 with global cap 8', 3, room(settings(8, { [host]: 3 }), [fact])[0]?.slotCap);
    check('E1', 'host cap 3 overrides global cap 1', 3, room(settings(1, { [host]: 3 }), [fact])[0]?.slotCap);
    events.length = 0;
    check('E1', 'missing facts fall back to global cap 1', 1, room(settings(1), [])[0]?.slotCap);
    check('E1', 'missing facts emit default event at cap 1', 1, events.filter(e => e.ev === 'host-slots-defaulted' && e.host === host && e.slotCap === 1).length);
    const kinds = loadJobKinds();
    submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: '1', head: 'a'.repeat(40), main: 'b'.repeat(40) } }, now);
    let tickCap: number | undefined;
    const report = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'sim-hq', alive: () => true, kill: () => {},
      room: lane => { if (lane !== 'cheap-check') return []; const rows = room(settings(1), [fact]); tickCap = rows[0]?.slotCap; return rows; },
      registryHosts: () => new Set([host]), launch: () => process.pid });
    check('U1', 'dispatch tick uses global cap 1', 1, tickCap);
    check('U1', 'dispatch tick launches through measured host', 1, report.launched.filter(x => x.host === host).length);
    const autoStore = liveDeskStore(`${ctx.universeRoot}/automatic`);
    submit(autoStore, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: '2', head: 'a'.repeat(40), main: 'b'.repeat(40) } }, now);
    let autoCap: number | undefined;
    const autoReport = dispatchOnce(autoStore, kinds, { nowMs: now, runnerHost: 'sim-hq', alive: () => true, kill: () => {},
      room: lane => { if (lane !== 'cheap-check') return []; const rows = liveRoom(lane, now, ctx.universeRoot, autoStore, {}, { laneHosts, facts: [fact], settings: automatic }); autoCap = rows[0]?.slotCap; return rows; },
      registryHosts: () => new Set([host]), launch: () => process.pid });
    check('U1', 'dispatch tick calculates capacity for new host without hostCaps', 4, autoCap);
    check('U1', 'automatic dispatch launches on measured host', 1, autoReport.launched.filter(x => x.host === host).length);
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
}];

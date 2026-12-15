import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { submit } from '../../../kit/gate-desk/index.js';
import { capacityLedgerPath, liveDeskStore, liveScaleTick, loadJobKinds, readCapRows } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESK-ROOM-BY-KIND-TAGS',
    title: 'Desk capacity follows each job kind’s required host tags',
    async run(ctx) {
      const now = Date.UTC(2026, 11, 15);
      const kinds = loadJobKinds();
      const add = (root: string, kind: string, params: Record<string, string>) =>
        submit(liveDeskStore(root), kinds, { kind, by: 'SIM', params }, now).job;
      const sim = (root: string, pr: number) => add(root, 'sim-scene', { world: 'ops', scene: 'fixture', pr: String(pr), head: 'a'.repeat(40) });
      const tick = (root: string, at: number, hosts: readonly { host: string; free: number; tags: string[] }[], duringTick = () => {}) =>
        liveScaleTick(root, { nowMs: at }, {
          room: (lane) => lane === 'test-run' ? hosts : [],
          laneCap: (lane) => { if (lane === 'test-run') duringTick(); return null; },
        });
      const demand = (report: ReturnType<typeof tick>, jobKind?: string) => {
        const row = report.lanes.find((l) => l.lane === 'test-run' && l.jobKind === jobKind);
        return row && { queued: row.queued, room: row.room, running: row.running, need: row.needSlots, action: row.action };
      };
      const verify = (id: string, actual: unknown, expected: unknown) => {
        ctx.recorder.event('desk.capacity', { id, actual });
        return isDeepStrictEqual(actual, expected) ? null
          : { ok: false as const, reason: id, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}` };
      };

      const mixed = join(ctx.universeRoot, 'mixed-desk');
      for (let pr = 1; pr <= 8; pr++) sim(mixed, pr);
      for (let i = 1; i <= 9; i++) add(mixed, 'e4-evidence', { cell: `cell-${i}`, build: 'abc' });
      add(mixed, 'pr-facts', { pr: '70', head: 'a'.repeat(40), old: 'none', policy: 'fixture' });
      const hosts = [
        { host: 'untagged', free: 7, tags: [] as string[] },
        { host: 'capable', free: 2, tags: ['capability:userns'] },
        { host: 'excluded', free: 1, tags: ['capability:userns', 'capability:no-userns'] },
      ];

      ctx.recorder.step('C1: each tagged kind has its own room and need');
      const first = tick(mixed, now, hosts, () => hosts[0]!.tags.push('capability:userns'));
      const c1 = verify('C1', [demand(first, 'sim-scene'), demand(first, 'e4-evidence')], [
        { queued: 8, room: 2, running: 0, need: 2, action: 'over' },
        { queued: 9, room: 2, running: 0, need: 1, action: 'over' },
      ]);
      if (c1) return c1;

      ctx.recorder.step('E1: full room for untagged work and newly tagged host visible next tick');
      const next = tick(mixed, now + 60_000, hosts);
      const e1 = verify('E1', [demand(first, 'pr-facts'), demand(next, 'sim-scene'), demand(next, 'e4-evidence')], [
        { queued: 1, room: 10, running: 0, need: -9, action: 'steady' },
        { queued: 8, room: 9, running: 0, need: -5, action: 'steady' },
        { queued: 9, room: 9, running: 0, need: -6, action: 'steady' },
      ]);
      if (e1) return e1;

      ctx.recorder.step('U1: ten incompatible free hosts and two busy capable hosts');
      const blocked = join(ctx.universeRoot, 'blocked-desk');
      const busyHosts = [
        { host: 'busy-a', free: 1, tags: ['capability:userns'] },
        { host: 'busy-b', free: 1, tags: ['capability:userns'] },
      ];
      busyHosts.forEach(({ host }, i) => {
        const job = sim(blocked, i + 1);
        liveDeskStore(blocked).write({ ...job, host, status: 'running', startedAt: new Date(now).toISOString() });
      });
      for (let pr = 3; pr <= 42; pr++) sim(blocked, pr);
      const u1Hosts = [...busyHosts, ...Array.from({ length: 10 }, (_, i) => ({ host: `free-${i}`, free: 1, tags: [] }))];
      const report = tick(blocked, now, u1Hosts);
      tick(blocked, now + 60_000, u1Hosts);
      const requests = readCapRows(capacityLedgerPath(blocked)).flatMap((row) => row.type === 'request' ? [{
        lane: row.lane, kind: row.kind, jobKind: row.jobKind, tag: row.requiredHostTag, slots: row.slots, why: row.why,
      }] : []);
      const u1 = verify('U1 and E1 blocked line', [demand(report, 'sim-scene'), requests], [
        { queued: 40, room: 0, running: 2, need: 18, action: 'sim-scene: blocked on capability capability:userns · 40 queued' },
        [{ lane: 'test-run', kind: 'scale-up', jobKind: 'sim-scene', tag: 'capability:userns', slots: 4,
          why: 'sim-scene: blocked on capability capability:userns · 40 queued' }],
      ]);
      if (u1) return u1;

      ctx.recorder.step('C1 (r1 core): busy capable hosts already cover the queue → normal wait, no paid scale-up');
      const covered = join(ctx.universeRoot, 'covered-desk');
      busyHosts.forEach(({ host }, i) => {
        const job = sim(covered, i + 1);
        liveDeskStore(covered).write({ ...job, host, status: 'running', startedAt: new Date(now).toISOString() });
      });
      sim(covered, 3);
      const coveredReport = tick(covered, now, u1Hosts);
      const coveredRequests = readCapRows(capacityLedgerPath(covered)).filter((row) => row.type === 'request').length;
      const c1b = verify('C1 covered queue stays steady', [demand(coveredReport, 'sim-scene'), coveredRequests], [
        { queued: 1, room: 0, running: 2, need: -1, action: 'steady' },
        0,
      ]);
      return c1b ?? { ok: true };
    },
  },
];

import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decideCapacity, leasedRoom, parseCapLedger, type LeaseFact } from '../../../kit/gate-desk/capacity.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { capacityLedgerPath, deskRoot, liveDeskStore, liveScaleTick, loadCapacityPolicy, loadJobKinds } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-DESK-SCALE-UP-NOT-FOLLOWING',
  title: 'Pregate demand of 26 slots reaches the guardian on the next desk tick',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'desk');
    const store = liveDeskStore(root);
    const kinds = loadJobKinds();
    const policy = loadCapacityPolicy();
    const start = Date.parse('2026-12-18T08:33:00Z');
    const minute = 60_000;
    const enqueue = (pr: number) => submit(store, kinds, {
      kind: 'pregate-light', by: 'SIM', params: { pr: String(pr), head: 'a'.repeat(40) },
    }, start - 20 * minute).job;
    // Synthetic 5.5-minute history and 31 overdue jobs reproduce the observed +26.
    store.write({ ...enqueue(57), status: 'done', startedAt: '2026-12-18T08:14:00Z', endedAt: '2026-12-18T08:19:30Z' });
    for (let pr = 1; pr <= 31; pr++) enqueue(pr);

    const ledger = capacityLedgerPath(root);
    const leases: LeaseFact[] = [];
    const candidates = Array.from({ length: 14 }, (_, i) => ({ host: 'spot-' + i, lanes: ['pregate'], ratePerHourUsd: 1 }));
    const grants: number[] = [];
    let extra: Array<{ host: string; free: number }> = [];
    const tick = (m: number) => {
      const report = liveScaleTick(root, { scaleSlotsMax: 27, nowMs: start + m * minute }, {
        room: lane => lane === 'pregate' ? [{ host: 'base', free: 5 }, ...extra] : [], laneCap: () => null,
      });
      const lane = report.lanes.find(l => l.lane === 'pregate' && !l.jobKind)!;
      ctx.recorder.event('desk.pregate', { at: report.at, lane, requests: report.requested });
      return { report, lane };
    };
    const first = tick(0);
    if (first.lane.queued !== 31 || first.lane.room !== 5 || first.lane.needSlots !== 26 ||
        first.lane.action !== 'over' || first.report.requested.length) return { ok: false, diff: JSON.stringify(first) };

    // Keep the workload constant. Only active leases can remove the shortfall.
    for (let m = 1; m <= 62; m++) {
      const { report, lane } = tick(m);
      if (m === 1 && (report.requested.length !== 1 || lane.action !== 'scale-up +4'))
        return { ok: false, diff: 'Missing next-tick pregate request: ' + JSON.stringify(lane) };
      if (m === 12) {
        const saved = JSON.parse(readFileSync(join(deskRoot(root), 'last-scale.json'), 'utf8'));
        if (saved.at !== '2026-12-18T08:45:00.000Z' || lane.room !== 9 || lane.needSlots !== 22 || lane.held !== 8)
          return { ok: false, diff: JSON.stringify(saved) };
      }
      const rows = parseCapLedger(readFileSync(ledger, 'utf8'));
      const nowMs = start + m * minute;
      const decision = decideCapacity({ rows, policy, nowMs, candidates, leases, failures: [], planCapSlots: 27,
        spend: { estKrw: 0, capKrw: 1000000, usdKrw: 1400 } }, {
        requestLease(host) {
          const id = 'lease-' + host;
          leases.push({ id, host, state: 'active', at: report.at });
          return id;
        },
        releaseLease() { throw new Error('Unexpected release'); },
        card() { throw new Error('Unexpected escalation within budget'); },
      });
      for (const r of decision.responses) grants.push(r.grantedSlots);
      appendFileSync(ledger, decision.rows.map(r => JSON.stringify(r)).join('\n') + '\n');
      extra = leasedRoom(decision.room, 'pregate', new Set());
    }
    const requests = parseCapLedger(readFileSync(ledger, 'utf8')).filter(r => r.type === 'request');
    const { lane, report } = tick(63);
    const observed = { requests: requests.map(r => [r.at, r.lane, r.kind, r.slots]), grants, room: lane.room,
      need: lane.needSlots, pending: report.pending, action: lane.action };
    ctx.recorder.event('guardian.pregate', observed);
    const firstAsk = requests[0];
    if (firstAsk?.at !== '2026-12-18T08:34:00.000Z' || firstAsk.reason.needSlots !== 26 ||
        requests.some(r => r.kind !== 'scale-up' || r.lane !== 'pregate') ||
        requests.map(r => r.slots).join() !== '4,4,4,4,4,4,2' || grants.join() !== '4,4,4,4,4,4,2' ||
        lane.room !== 31 || lane.needSlots !== 0 || report.pending !== 0 || lane.action !== 'steady')
      return { ok: false, diff: JSON.stringify(observed) };
    return { ok: true };
  },
}];

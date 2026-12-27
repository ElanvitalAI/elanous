// DESK-ASK-WHEN-SHORT — The scene that DESK-ASK-WHEN-SHORT promised is written
// 칸: DESK-ASK-WHEN-SHORT · SCENE-WRITE-DESK-ASK-WHEN-SHORT
// Reviewed landed change: #51549 @ c1b8728841 — src/kit/gate-desk/capacity.ts `planScale`:
//   `else if (room > 0 && needSlots <= room && (!urgentPregate || refusedWithRoom))`
// S: when a short job leaves a few slots free (room > 0) while more slots are missing (needSlots > room),
//    the desk previously concluded «over · dispatcher underfill with usable room» and stopped asking for hosts.
// Q: does the shipped desk tick (liveScaleTick) request scale-up when free room > 0 and needSlots > room,
//    repeat the ask after a refusal when needSlots > room, and still hold back when needSlots <= room?
// A: drive liveScaleTick against synthetic jobs and ledger rows in an isolated temp dir under ctx.universeRoot,
//    cleaning up in finally so a mid-run failure leaves no state behind and re-running in the same process passes.
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parseCapLedger, type ResponseRow } from '../../../kit/gate-desk/capacity.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { capacityLedgerPath, liveDeskStore, liveScaleTick, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MIN = 60_000;
const START = Date.parse('2026-12-23T06:27:00Z');

function setupDesk(root: string, queued: number, freeRoom: number) {
  const store = liveDeskStore(root);
  const kinds = loadJobKinds();
  const enqueue = (pr: number) =>
    submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: String(pr), head: 'a'.repeat(40) } }, START - 20 * MIN).job;
  // Seed a 5-minute completed run so estMax = 5 min (deterministic, matches est_default_min).
  store.write({ ...enqueue(900), status: 'done', startedAt: '2026-12-23T06:00:00Z', endedAt: '2026-12-23T06:05:00Z' });
  for (let pr = 1; pr <= queued; pr++) enqueue(pr);
  const tick = (atMs: number) => {
    const report = liveScaleTick(
      root,
      { scaleSlotsMax: 35, nowMs: atMs },
      { room: (lane) => (lane === 'pregate' ? [{ host: 'synthetic-gate', free: freeRoom }] : []), laneCap: () => null },
    );
    return { report, lane: report.lanes.find((l) => l.lane === 'pregate' && !l.jobKind) };
  };
  const ledger = () => {
    try { return parseCapLedger(readFileSync(capacityLedgerPath(root), 'utf8')); } catch { return []; }
  };
  return { tick, ledger };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESK-ASK-WHEN-SHORT',
    title: 'The scene that DESK-ASK-WHEN-SHORT promised is written',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'desk-ask-when-short-'));
      try {
        // C1 & U1 (non-urgent demand: needSlots = 3 > room = 1):
        // With 4 queued jobs and 1 free seat (needSlots = 3 < stepMaxSlots = 4, so urgentPregate is false),
        // the desk must still request capacity after scale_up_after_min (3 min) instead of folding into underfill.
        const shortNonUrgent = setupDesk(join(root, 'non-urgent'), 4, 1);
        const nu0 = shortNonUrgent.tick(START);
        if (nu0.lane?.room !== 1 || nu0.lane?.needSlots !== 3 || nu0.lane?.action !== 'over' || nu0.report.requested.length !== 0) {
          return simWorldFailure(`C1/U1 initial tick mismatch: ${JSON.stringify(nu0)}`, 'C1/U1 initial observation');
        }
        const nu1 = shortNonUrgent.tick(START + 3 * MIN);
        const nuReq = shortNonUrgent.ledger().find((row) => row.type === 'request');
        if (
          nu1.report.requested.length !== 1 ||
          nu1.lane?.action !== 'scale-up +3' ||
          nu1.report.requested[0]?.lane !== 'pregate' ||
          nu1.report.requested[0]?.kind !== 'scale-up' ||
          nu1.report.requested[0]?.slots !== 3 ||
          nuReq?.reason.room !== 1 ||
          nuReq?.reason.needSlots !== 3
        ) {
          return simWorldFailure(
            `C1/U1 failed: expected scale-up +3 when room=1 < needSlots=3, got action=${nu1.lane?.action} requested=${JSON.stringify(nu1.report.requested)}`,
            'C1/U1 capacity expansion requested when available seats < required',
          );
        }

        // E1 (pinned event): 30 queued jobs with 3 free seats (needSlots = 27 > room = 3).
        // After a guardian refusal, the desk must NOT abandon the ask into underfill once cooldown (10 min) passes.
        const shortRefused = setupDesk(join(root, 'refused-short'), 30, 3);
        const r0 = shortRefused.tick(START);
        if (r0.lane?.room !== 3 || r0.lane?.needSlots !== 27 || r0.report.requested.length !== 0) {
          return simWorldFailure(`E1 initial tick mismatch: ${JSON.stringify(r0)}`, 'E1 initial observation');
        }
        const r1 = shortRefused.tick(START + 1 * MIN);
        if (r1.report.requested.length !== 1 || r1.lane?.action !== 'scale-up +4') {
          return simWorldFailure(`E1 first ask mismatch: ${JSON.stringify(r1)}`, 'E1 first scale-up request');
        }
        const firstAsk = shortRefused.ledger().find((row) => row.type === 'request');
        if (!firstAsk) {
          return simWorldFailure('E1 missing persisted request row in capacity.jsonl', 'E1 persisted request');
        }
        const refusal: ResponseRow = {
          v: 1,
          id: 'synthetic-refusal-1',
          at: new Date(START + 1 * MIN).toISOString(),
          by: 'GUARDIAN',
          why: 'catalog-empty',
          type: 'response',
          requestId: firstAsk.id,
          requestKind: 'scale-up',
          lane: 'pregate',
          decision: 'refused',
          grantedSlots: 0,
          hosts: [],
          leaseIds: [],
          costEstKrw: 0,
        };
        appendFileSync(capacityLedgerPath(join(root, 'refused-short')), `${JSON.stringify(refusal)}\n`);

        const r2 = shortRefused.tick(START + 12 * MIN);
        const r2Req = shortRefused.ledger().filter((row) => row.type === 'request')[1];
        if (
          r2.report.requested.length !== 1 ||
          r2.lane?.action !== 'scale-up +4' ||
          r2Req?.reason.room !== 3 ||
          r2Req?.reason.needSlots !== 27
        ) {
          return simWorldFailure(
            `E1 failed: abandoned scale-up after refusal with room=3 < needSlots=27 (action=${r2.lane?.action})`,
            'E1 scale-up not abandoned after refusal when room < needSlots',
          );
        }

        // Negative boundary: when room >= needSlots (8 queued, 5 free -> needSlots = 3 <= room = 5),
        // the desk must treat it as underfill with usable room and ask for no hosts.
        const underfill = setupDesk(join(root, 'underfill'), 8, 5);
        underfill.tick(START);
        const u1 = underfill.tick(START + 3 * MIN);
        if (u1.report.requested.length !== 0 || u1.lane?.action !== 'over · dispatcher underfill with usable room') {
          return simWorldFailure(
            `Underfill boundary mismatch: expected no request and underfill action, got ${JSON.stringify(u1)}`,
            'Underfill boundary when needSlots <= room',
          );
        }

        ctx.recorder.event('gate-desk.ask-when-short', {
          nonUrgentAction: nu1.lane.action,
          nonUrgentRoom: nu1.lane.room,
          nonUrgentNeed: nu1.lane.needSlots,
          refusedRetryAction: r2.lane.action,
          refusedRetryRoom: r2.lane.room,
          refusedRetryNeed: r2.lane.needSlots,
          underfillAction: u1.lane.action,
        });
        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];

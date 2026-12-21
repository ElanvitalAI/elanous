// GOAL-GATE-DESK-SCALE-UP-NOT-FOLLOWING-PROOF — GATE-DESK-SCALE-UP-NOT-FOLLOWING (cell SCENE-AUTHOR-C72ED2185194C7A9F357E23B).
// 칸: GATE-DESK-SCALE-UP-NOT-FOLLOWING · SCENE-AUTHOR-C72ED2185194C7A9F357E23B
// Reviewed landed change: #48198 @ f09a0138c9f6b7528377b47d53bee30461e751c5 (git show) — capacity.ts `urgentPregate`:
//   a pregate lane with a full step of need that is still over on the NEXT tick requests capacity without waiting scale_up_after_min.
// S: 12-18 pregate need +26 (room 5) stayed «over» with no scale-up request row.
// Q: does an over-capacity pregate decision produce ONE scale-up request on the next desk tick, answered by the guardian inside
//    the standing approval (no OP card), and does it hold at the boundaries (duplicate tick · unanswered ask · empty queue)?
// REAL path: submit → liveScaleTick (the desk tick entry) → decideCapacity (guardian) over synthetic jobs/ledger rows.
// Literal expectations · no ssh · no LLM · no shadow mode.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCapLedger } from '../../../kit/gate-desk/capacity.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { capacityLedgerPath, liveDeskStore, liveScaleTick, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldScenarios as opsScenarios } from '../ops/gate-desk-scale-up-not-following.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const MIN = 60_000;
const START = Date.parse('2026-12-18T08:33:00Z');

function desk(ctx: SimWorldScenarioContext, name: string, queued: number) {
  const root = join(ctx.universeRoot, name);
  const store = liveDeskStore(root);
  const kinds = loadJobKinds();
  const enqueue = (pr: number) => submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: String(pr), head: 'a'.repeat(40) } }, START - 20 * MIN).job;
  if (queued > 0) store.write({ ...enqueue(900), status: 'done', startedAt: '2026-12-18T08:14:00Z', endedAt: '2026-12-18T08:19:30Z' });
  for (let pr = 1; pr <= queued; pr++) enqueue(pr);
  const tick = (atMs: number) => {
    const report = liveScaleTick(root, { scaleSlotsMax: 27, nowMs: atMs }, { room: l => l === 'pregate' ? [{ host: 'base', free: 5 }] : [], laneCap: () => null });
    return { report, lane: report.lanes.find(l => l.lane === 'pregate' && !l.jobKind) };
  };
  const asks = () => {
    try { return parseCapLedger(readFileSync(capacityLedgerPath(root), 'utf8')).filter(r => r.type === 'request'); } catch { return []; }
  };
  return { tick, asks };
}

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GATE-DESK-SCALE-UP-NOT-FOLLOWING-PROOF',
  title: 'Over-capacity pregate decision requests scale-up on the next desk tick within standing approval, once',
  async run(ctx) {
    // ① end-to-end: need +26 → request on the next tick → guardian grants within budget (an OP card would throw) → room recovers
    const main = await opsScenarios[0]!.run(ctx);
    if (!main.ok) return main;

    // ② duplicate / unanswered boundary: the next tick asks once; a repeat tick and a later tick with the ask unanswered add none
    const dup = desk(ctx, 'dup', 31);
    const t0 = dup.tick(START);
    if (t0.lane?.needSlots !== 26 || t0.lane.action !== 'over' || t0.report.requested.length || dup.asks().length) return fail('first over tick must only observe', t0);
    const t1 = dup.tick(START + MIN);
    if (t1.report.requested.length !== 1 || t1.lane?.action !== 'scale-up +4' || dup.asks().length !== 1) return fail('next tick must request +4 once', t1);
    const again = dup.tick(START + MIN + 30_000);
    const later = dup.tick(START + 5 * MIN);
    if (again.report.requested.length || later.report.requested.length || dup.asks().length !== 1 || later.report.pending !== 1)
      return fail('a repeat or unanswered tick must not stack a second request', { again: again.report.requested, later: later.report.requested, asks: dup.asks().length, pending: later.report.pending });

    // ③ empty boundary: no queued work → never a scale-up request
    const empty = desk(ctx, 'empty', 0);
    for (const m of [0, 1, 2, 5]) {
      const t = empty.tick(START + m * MIN);
      if (t.report.requested.length) return fail('an empty queue must not request capacity', t.report.requested);
    }
    if (empty.asks().length) return fail('an empty queue must leave no request rows', empty.asks().length);
    return { ok: true };
  },
}];

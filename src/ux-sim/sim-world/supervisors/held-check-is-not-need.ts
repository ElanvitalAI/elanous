import { readFileSync } from 'node:fs';
import { parseCapacityPolicy, planScale, type ScaleState } from '../../../kit/gate-desk/capacity.js';
import { parseJobKinds, type Job } from '../../../kit/gate-desk/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** 12-24 21:56 KST: 55 checks in line, 54 of them of pull requests with a land hold, 4 places free, 11 running. The desk had asked for servers for 800 minutes. */
export function replayHeldNeed() {
  const text = readFileSync(new URL('../../../../graphs/policies/job-kinds.yaml', import.meta.url), 'utf8');
  const kinds = parseJobKinds(text); const policy = parseCapacityPolicy(text);
  const now = Date.parse('2026-12-24T12:56:00Z');
  const at = (min: number) => new Date(now - min * 60_000).toISOString();
  const job = (pr: number, over: Partial<Job> = {}): Job => ({ schema: 1, key: `pregate-light-${pr}`, kind: 'pregate-light', by: 'land-graph-rehome', status: 'queued',
    attempt: 1, params: { pr: String(pr), head: 'a'.repeat(40) }, submittedAt: at(300), queuedAt: at(300), updatedAt: at(300), ...over });
  const machine = Array.from({ length: 54 }, (_, n) => job(100 + n));
  const heldPrs = new Set(machine.map((j) => Number(j.params.pr)));
  const overSince: ScaleState = { lanes: { pregate: { overSince: now - 800 * 60_000, emptySince: null }, 'pregate:pregate-light': { overSince: now - 800 * 60_000, emptySince: null } } };
  const tick = (jobs: Job[], held?: ReadonlySet<number>) => {
    const plan = planScale({ jobs, kinds, policy, room: { pregate: 4 }, hostRoom: { pregate: 4 }, capRoom: { pregate: 12 }, rows: [], state: overSince, nowMs: now, ...(held ? { held } : {}) });
    const lane = plan.lanes.find((l) => l.lane === 'pregate' && !l.jobKind)!;
    return { asked: plan.requests.filter((r) => r.lane === 'pregate').length, queued: lane.queued, waiting: lane.heldWaiting ?? 0, oldest: lane.oldestAgeMin };
  };
  const free = job(900, { queuedAt: at(2) });
  return {
    before: tick([...machine, free]),
    after: tick([...machine, free], heldPrs),
    // the hold ended on all of them: the line is a need again
    released: tick([...machine, free], new Set()),
    // somebody asked for these checks by hand: they run although a hold stands
    askedByHand: tick(machine.map((j) => ({ ...j, by: 'reader' })), heldPrs),
    // the check of a landed head runs too
    landed: tick(machine.map((j) => ({ ...j, params: { ...j.params, merged: 'true' } })), heldPrs),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HELD-CHECK-IS-NOT-NEED',
  title: 'A check that waits for a land hold asks for no server, and is a need again when the hold ends',
  async run(ctx) {
    const r = replayHeldNeed();
    ctx.recorder.event('gate-desk.held-need', r);
    const ok = r.before.asked === 1 && r.before.queued === 55
      && r.after.asked === 0 && r.after.queued === 1 && r.after.waiting === 54 && r.after.oldest === 2
      && [r.released, r.askedByHand, r.landed].every((x) => x.asked === 1 && x.waiting === 0);
    return ok ? { ok: true } : simWorldFailure(JSON.stringify(r), 'held checks and the need for servers');
  },
}];

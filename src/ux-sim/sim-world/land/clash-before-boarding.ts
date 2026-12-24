// CLASH-BEFORE-BOARDING. S: a GREEN PR waits hours in the queue while main moves. Q: what if main has changed the same lines by then? It boarded, held one of the
// 24 places the train looks at, and was found out in the departure: 9 of 23 cars on 12-24 10:33 to 11:33, and 92 of the 280 PRs that could board at 11:40.
// A: the head is merged with today's main before it may board. A clash stands parked with its files named, the next PR takes the place, repair is asked for
// so many at a time, and a main that moves on brings the PR back by itself.
// Real: resolve, the queue, the failure inbox, the individual lane, the merge step. Given: GitHub's answer, the check, the land command.
import type { SimWorldScenario } from '../types.js';
import { serve, world } from './canary-doors.js';

const DOC = 50504, TEST = 50505, ALSO = 50601, WHY = 'review hold (queued): merge conflict with main: ';
async function run(root: string) {
  const w = await world(root, '100', { [ALSO]: 'docs/also.md' }); w.setNow('system_share_pct', 100); w.setNow('individual.clash_repairs', 1); w.clash(DOC); w.clash(ALSO);
  const one = async (again: boolean) => {
    const r = await serve(w, [DOC, ALSO, TEST], { repair: true, lane: 'individual', again }), of = (event: string) => r.events.filter(e => e.event === event);
    return { merged: r.merged, left: r.left, checked: r.checks, rode: of('train.take').flatMap(e => e.prs as number[]), parked: [...new Set(of('train.parked').map(e => `${e.pr} ${e.why}`))].sort(),
      repair: of('train.clash-repair').map(e => [e.pr, !!e.id, e.error ?? '']) };
  };
  const first = await one(false); w.clash(DOC, true); return { first, mainMovedOn: await one(true) };
}
const WANT = { first: { merged: String(TEST), left: `${DOC},${ALSO}`, checked: [TEST], rode: [TEST], parked: [`${DOC} ${WHY}docs/notes/one.md`, `${ALSO} ${WHY}docs/also.md`], repair: [[DOC, true, '']] },
  mainMovedOn: { merged: `${DOC},${TEST}`, left: String(ALSO), checked: [DOC], rode: [DOC], parked: [`${ALSO} ${WHY}docs/also.md`], repair: [] } };
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'CLASH-BEFORE-BOARDING', title: 'A PR that main has moved against takes no place in the train and comes back by itself', async run(ctx) {
  const got = await run(ctx.universeRoot); ctx.recorder.event('land.clash', got);
  return JSON.stringify(got) === JSON.stringify(WANT) ? { ok: true } : { ok: false, reason: 'the clash boarded, or the wrong PR left', diff: JSON.stringify({ got, want: WANT }) };
} }];

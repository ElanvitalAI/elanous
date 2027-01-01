// CLASH-BEFORE-BOARDING. S: a GREEN PR waits hours in the queue while main moves. Q: what if main has changed the same lines by then? It boarded, held one of the
// 24 places the train looks at, and was found out in the departure: 9 of 23 cars on 12-24 10:33 to 11:33, and 92 of the 280 PRs that could board at 11:40.
// A: the head is merged with today's main before it may board. A clash stands parked with its files named, the next PR takes the place, repair is asked for
// so many at a time, and a main that moves on brings the PR back by itself.
// Real: resolve, the queue, the failure inbox, the individual lane, the merge step. Given: GitHub's answer, the check, the land command.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { resolveCars } from '../../../land-graph/train/live.js';
import type { SimWorldScenario } from '../types.js';
import { serve, world } from './canary-doors.js';
import { regateWorld } from './GOAL-TRAIN-QUEUE-RESOLUTION-CLAIM-BUSY-PROOF.js';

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
/** 12-29 10:39: 17 of the 32 PRs that waited for a new check no longer merged with main. Main takes the file of the PR, then takes its line away again, then writes
 *  it once more while the new check waits. Real: resolve, git, the desk's book, the way out to repair. */
async function newCheck(root: string) {
  const pr = 71905, w = await regateWorld(join(root, 'new-check'), pr), store = liveDeskStore(w.paths.stateRoot), rows: Record<string, unknown>[] = [];
  const git = (...a: string[]) => execFileSync('git', ['-C', w.paths.repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.test', ...a], { encoding: 'utf8' }).trim();
  const base = git('rev-parse', 'HEAD^'), rehome = rehomeDesk(store, loadJobKinds(), 10, () => ({ stranded: false, why: 'available' }));
  git('checkout', '-q', '--detach', base); writeFileSync(join(w.paths.repo, 'b.ts'), 'export const b = 2;\n'); git('add', 'b.ts'); git('commit', '-qm', 'main takes the file');
  const theirs = git('rev-parse', 'HEAD'), look = async (main: string) => {
    git('update-ref', 'refs/remotes/origin/main', main); rows.length = 0;
    const r = await resolveCars([pr], w.paths, w.d, undefined, () => null, { ledger: e => { rows.push(e); }, rehome });
    return { waits: r.skipped.map(s => `${s.wait} ${s.why.split(' (')[0]}`), checks: store.list().length, repair: rows.filter(e => e.event === 'train.clash-repair').map(e => [e.pr, !!e.id]) };
  };
  return { clashes: await look(theirs), mainMovedOn: await look(base), clashesWhileItWaits: await look(theirs) };
}
const CLASHES = 'clash-with-main merge conflict with main: b.ts';
const NEW_CHECK = { clashes: { waits: [CLASHES], checks: 0, repair: [[71905, true]] }, mainMovedOn: { waits: ['receipt-regate re-gate in flight'], checks: 1, repair: [] },
  clashesWhileItWaits: { waits: [CLASHES], checks: 1, repair: [] } };
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'CLASH-BEFORE-BOARDING', title: 'A PR that main has moved against takes no place in the train and comes back by itself', async run(ctx) {
  const got = await run(ctx.universeRoot); ctx.recorder.event('land.clash', got);
  return JSON.stringify(got) === JSON.stringify(WANT) ? { ok: true } : { ok: false, reason: 'the clash boarded, or the wrong PR left', diff: JSON.stringify({ got, want: WANT }) };
} }, { id: 'CLASH-BEFORE-A-NEW-CHECK', title: 'A PR that no longer merges with main goes to repair and is asked no new check, and is asked one when main has moved on', async run(ctx) {
  const got = await newCheck(ctx.universeRoot); ctx.recorder.event('land.clash-new-check', got);
  return JSON.stringify(got) === JSON.stringify(NEW_CHECK) ? { ok: true } : { ok: false, reason: 'a new check was asked for a clash, or none for a head that merges', diff: JSON.stringify({ got, want: NEW_CHECK }) };
} }];

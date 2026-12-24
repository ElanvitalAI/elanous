// READ-HEAD-LANDS-BY-SYSTEM. S: a PR on a path a person reads was merged by hand, also after DIRECTOR had read that very head. Q: may the system merge it?
// A: only that head, only on DIRECTOR's own row, only while the row stands, never on a path that stays with a person. Every row below is one way to be wrong.
// Real: the kinds, the rulings file, the saved review, the queue, the merge step under its lock. Given: GitHub's answer, the check, the land command.
import { appendFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setHold } from '../../../land-graph/land-graph.js';
import { systemTakes } from '../../../land-graph/train/live.js';
import type { SimWorldScenario } from '../types.js';
import { serve, world } from './canary-doors.js';

const READ = 50601, DESKTOP = 50602, UNREAD = 50603, MOVED = 50604, OTHER_HAND = 50605, VOIDED = 50606, GATE = 50607, SECRET = 50608, UPDATE = 50609, BLOCKED = 50610, HELD = 50611, NO_REVIEW = 50612, SHORT = 50613, NO_KIND = 50614;
const FILES: Record<number, string> = { [READ]: 'src/llm/relay-one.ts', [DESKTOP]: 'apps/desktop/src/shell/one.ts', [UNREAD]: 'src/llm/relay-two.ts', [MOVED]: 'src/llm/relay-three.ts', [OTHER_HAND]: 'src/llm/relay-four.ts',
  [VOIDED]: 'src/llm/relay-five.ts', [GATE]: 'src/land-graph/one.ts', [SECRET]: 'src/kit/secrets/one.ts', [UPDATE]: 'apps/desktop/src/updater/one.ts', [BLOCKED]: 'src/llm/relay-six.ts', [HELD]: 'src/llm/relay-seven.ts',
  [NO_REVIEW]: 'src/llm/relay-eight.ts', [SHORT]: 'src/llm/relay-nine.ts', [NO_KIND]: 'rows.tsv' };
async function open(root: string) {
  mkdirSync(root, { recursive: true }); const w = await world(root, '100', FILES);
  w.setNow('system_share_pct', 100); await w.set('system_lands.named', 'docs,tests,source');
  const rulings = join(dirname(w.paths.seatState), 'seats', 'OP', 'DECISIONS-OP.tsv'), reviews = join(w.paths.stateRoot, 'review-results');
  mkdirSync(dirname(rulings), { recursive: true }); writeFileSync(rulings, ''); cpSync(join(w.dir, 'config', 'review-results'), reviews, { recursive: true });
  const row = (pr: number, end = 'EDGE', by = 'DIRECTOR', digits = 12) => appendFileSync(rulings, ['2026-12-24T02:00:00Z', `REVIEW-${pr}-${end}`, `@${w.heads.get(pr)!.slice(0, digits)} Read all.`, by, by].join('\t') + '\n');
  return { ...w, row, review: (pr: number) => join(reviews, `pr-${pr}-${w.heads.get(pr)!.slice(0, 12)}.json`) };
}
async function run(root: string) {
  const w = await open(join(root, 'all'));
  for (const pr of [READ, DESKTOP, MOVED, VOIDED, GATE, SECRET, UPDATE, BLOCKED, HELD, NO_REVIEW, NO_KIND]) w.row(pr);
  w.row(OTHER_HAND, 'EDGE', 'a43d'); w.row(UNREAD, 'PROOF-OK'); w.row(VOIDED, 'EDGE-VOID', 'OP'); w.row(SHORT, 'EDGE', 'DIRECTOR', 10);
  w.push(MOVED, 'one more commit');
  const after = JSON.parse(readFileSync(w.review(READ), 'utf8')) as Record<string, unknown>;
  writeFileSync(w.review(MOVED), JSON.stringify({ ...after, pr: String(MOVED), headCommit: w.heads.get(MOVED) }));
  writeFileSync(w.review(BLOCKED), JSON.stringify({ ...after, pr: String(BLOCKED), headCommit: w.heads.get(BLOCKED), securityFindings: ['one'] })); writeFileSync(w.review(NO_REVIEW), '{');
  setHold(w.paths.stateRoot, HELD, 'wait', 'OP');
  const all = Object.keys(FILES).map(Number), r = await serve(w, all);
  const got: Record<string, unknown> = { merged: r.merged, noted: r.events.filter(e => e.event === 'train.read-head-landed').map(e => e.pr).sort(), person: all.filter(pr => r.has('train.needs-person', pr)) };
  // the word is taken back while the PR waits for the merge lock, and the switch
  const late = await open(join(root, 'late')); late.row(READ); got.voidAtTheLock = (await serve(late, [READ], { atLock: () => late.row(READ, 'EDGE-VOID') })).merged;
  // READ-HEAD-WAKES: the reading comes after the PR was set aside for a person, either before its check (a hold) or after it (for good)
  for (const asks of [true, false]) {
    const w2 = await open(join(root, `wakes-${asks}`)), share = () => systemTakes(w2.paths, READ, w2.heads.get(READ)!.slice(0, 12)), before = share();
    const r2 = await serve(w2, [READ, GATE], { asks, opens: true, opensOn: asks ? 'train.parked' : 'train.needs-person', open: () => { w2.row(READ); w2.row(GATE); return true; } });
    got[asks ? 'wokenFromHold' : 'wokenForGood'] = [before, r2.merged, share(), r2.events.filter(e => e.event === 'train.unpark').map(e => `${e.pr} ${e.why}`).sort().join()];
  }
  const off = await open(join(root, 'off')); off.row(READ); off.setNow('system_lands.read.on', 0); got.off = (await serve(off, [READ])).merged;
  return got;
}
const WOKEN = ['person: the system may not land protected', String(READ), '', `${READ} its reading is on file,${GATE} its reading is on file`];
const WANT = { merged: `${READ},${DESKTOP}`, noted: [READ, DESKTOP], person: [UNREAD, MOVED, OTHER_HAND, VOIDED, GATE, SECRET, UPDATE, BLOCKED, NO_REVIEW, SHORT, NO_KIND], voidAtTheLock: '', wokenFromHold: WOKEN, wokenForGood: WOKEN, off: '' };
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'READ-HEAD-LANDS-BY-SYSTEM', title: 'The system merges the very head DIRECTOR read, and nothing else of that kind', async run(ctx) {
  const got = await run(ctx.universeRoot); ctx.recorder.event('land.read-head', got);
  return JSON.stringify(got) === JSON.stringify(WANT) ? { ok: true } : { ok: false, reason: 'the system merges another set of PRs', diff: JSON.stringify({ got, want: WANT }) };
} }];
